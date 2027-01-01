'use strict';

// THE FILES A GEMINI CONVERSATION WROTE, READ OFF ITS OWN RECORD (brain/<id>/.system_generated/logs/transcript_full.jsonl).
// A model step names the tools it calls; each result is a later step of its own, with the number answerIndex gives, and it can
// stand ahead of its call. A write counts only when that result says it succeeded. An image agy draws has its path in the
// result. A rewind appends a prompt with an old number: what was written from there on no longer counts. A file a COMMAND
// wrote is not in the record as one, so it is not named here.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { answerIndex, geminiFile, geminiResult } = require('./gemini-turns.js');

const WRITERS = new Set(['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']);
const DRAWN_RE = /^Generated image is saved at:?\s*[\x60"']?(.+?\.(?:png|jpe?g|webp|gif))[\x60"']?\.?\s*$/gim;
const MAX_OPEN = 200;
const partial = Symbol('unfinished line'); // Never write tool output into the disk index.

function pictures(record) {
  const paths = new Set();
  for (const item of Array.isArray(record.media) ? record.media : []) {
    const file = item?.uri;
    if (typeof file === 'string' && path.isAbsolute(file) && !/^[\\/]{2}/.test(file) && /\.(png|jpe?g|webp|gif)$/i.test(file)) paths.add(file);
  }
  for (const match of String(record.content || '').matchAll(DRAWN_RE)) paths.add(match[1]);
  return [...paths];
}

// agy can write the receipt before its call. Keep just its number and any output names.
function stepFiles(record, open, early = open.early ??= [], confirm = () => {}) {
  const files = [];
  const pair = ([index, name, file], images) => {
    if (!images) return;
    for (const named of name === 'generate_image' ? images : [file]) {
      if (named) { files.push(named); confirm(named, index); }
    }
  };
  const take = (list, index) => {
    const at = list.findIndex(([step]) => step === index);
    return at < 0 ? null : list.splice(at, 1)[0];
  };
  if (record.type === 'USER_INPUT') {
    open.length = early.length = 0;
  } else if (record.type === 'PLANNER_RESPONSE' && Array.isArray(record.tool_calls)) {
    record.tool_calls.forEach((call, place) => {
      const index = answerIndex(record, place);
      if (index == null) return;
      take(open, index);
      const receipt = take(early, index);
      if (!WRITERS.has(call?.name) && call?.name !== 'generate_image') return;
      const pending = [index, call.name, geminiFile(call.args || {})];
      if (receipt) pair(pending, receipt[1]);
      else open.push(pending);
    });
  } else if (record.type === 'GENERIC' && Number.isInteger(record.step_index) && record.status !== 'RUNNING') {
    const pending = take(open, record.step_index);
    const done = record.status === 'DONE' && !geminiResult(record).failed;
    if (done) {
      const images = pictures(record);
      if (pending) pair(pending, images);
      else early.push([record.step_index, images]);
    }
  }
  for (const list of [open, early]) if (list.length > MAX_OPEN) list.splice(0, list.length - MAX_OPEN);
  return files;
}

// A rewrite can preserve the newline at the old offset. The bytes before it are checked too, and a few places all through what
// was read: agy 1.6.7 only appends, so this is for a record something else put there.
const PLACES = 16;
async function stamp(handle, end) {
  const hash = createHash('sha256');
  const take = async (from, length) => {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, from);
    if (bytesRead !== length) throw new Error('Gemini record changed during read');
    hash.update(buffer);
  };
  const tail = Math.min(4096, end);
  const before = end - tail;
  const each = Math.min(1024, Math.ceil(before / PLACES));
  for (let i = 0; i < PLACES && each; i += 1) await take(Math.floor(((before - each) * i) / (PLACES - 1)), each);
  await take(end - tail, tail);
  return hash.digest('hex');
}

function locateGemini(entry, cwd, keep, remember) {
  const candidates = new Set();
  for (const [name] of entry.writes) {
    const full = path.isAbsolute(name) ? name : cwd && path.resolve(cwd, name);
    if (full && keep(full)) remember(candidates, full);
  }
  return { ...entry, cwd, candidates: [...candidates] };
}

async function parseGeminiRecord(file, { prior, cwd, keep = () => true, remember, limit = 2000, budget = Infinity, size }) {
  const handle = await fs.promises.open(file, 'r');
  try {
    size ??= (await handle.stat()).size;
    const saved = prior?.[partial];
    if (!prior?.writes || size < prior.size || prior.stamp !== await stamp(handle, prior.parsedBytes)
      || (saved && saved.stamp !== await stamp(handle, saved.end))) prior = null;
    const tail = prior?.[partial];
    let parsedBytes = prior?.parsedBytes || 0;
    let startMs = prior?.startMs || null;
    let chunks = tail ? tail.chunks.slice() : [];
    let offset = tail?.end ?? parsedBytes;
    const from = offset;
    const end = Math.min(size, offset + budget);
    const open = [...(prior?.open || [])], early = [...(prior?.early || [])];
    const writes = new Map(prior?.writes), dropped = new Set(prior?.dropped);
    function confirm(name, index) {
      dropped.delete(name);
      if (!keep(name) || writes.has(name)) return;
      writes.set(name, index);
      if (writes.size > limit) writes.delete(writes.keys().next().value);
    }
    function line(bytes) {
      let record;
      try { record = JSON.parse(bytes.toString()); } catch { return; }
      if (!record) return;
      startMs ??= Date.parse(record.created_at) || null;
      // 1.6.7 appends a replacement prompt with the abandoned branch's first number.
      if (record.type === 'USER_INPUT' && Number.isInteger(record.step_index)) {
        for (const [name, index] of writes) if (index >= record.step_index) { writes.delete(name); dropped.add(name); }
      }
      stepFiles(record, open, early, confirm);
    }
    if (offset < end) {
      const stream = handle.createReadStream({ start: offset, end: end - 1, autoClose: false });
      for await (const chunk of stream) {
        let start = 0;
        for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, start)) {
          const last = chunk.subarray(start, i);
          if (chunks.length) { chunks.push(last); line(Buffer.concat(chunks)); chunks = []; }
          else line(last);
          start = i + 1;
          parsedBytes = offset + start;
        }
        if (start < chunk.length) chunks.push(chunk.subarray(start));
        offset += chunk.length;
      }
    }
    const entry = { writes: [...writes], dropped: [...dropped].slice(-MAX_OPEN), open, early, startMs, parsedBytes, full: true,
      stamp: await stamp(handle, parsedBytes), more: offset < size };
    if (offset !== end) throw new Error('Gemini record truncated');
    if (chunks.length) entry[partial] = { chunks, end: offset, stamp: await stamp(handle, offset) };
    entry.readBytes = offset - from;
    return locateGemini(entry, cwd || prior?.cwd || null, keep, remember);
  } finally { await handle.close(); }
}

module.exports = { parseGeminiRecord, stepFiles, locateGemini };
