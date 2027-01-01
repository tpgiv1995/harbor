'use strict';

const fs = require('node:fs/promises');
const { records } = require('./records.cjs');

function version(stat) {
  return { identity: stat.dev + '-' + stat.ino, bytes: Number(stat.size), modified: Number(stat.mtimeNs) / 1e6 };
}

async function edge(file, offset) {
  if (!offset) return '';
  const handle = await fs.open(file, 'r');
  try {
    const size = Math.min(128, offset);
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await handle.read(bytes, 0, size, offset - size);
    if (bytesRead !== size) throw Error('Conversation changed while being read');
    return require('node:crypto').createHash('sha256').update(bytes).digest('base64');
  } finally { await handle.close(); }
}

// No transaction spans a file read. Each batch advances the watermark
// in the very same commit as its postings. Resume even a single huge file.
async function updateLog(index, log, { pace, save, signal, dates } = {}) {
  const { path: file, sessionId, provider } = log;
  const packed = file.endsWith('.zst');
  const stat = await fs.stat(file, { bigint: true });
  if (!stat.isFile()) throw Error('Not a log');
  const source = { path: file, sessionId, provider, ...version(stat) };
  const was = index.get(sessionId);
  const same = was && was.path === file && was.provider === provider && was.identity === source.identity;
  const unchanged = same && source.bytes === was.bytes && source.modified === was.modified;
  if (unchanged && was.complete) return { bytes: 0, messages: 0 };
  const append = !packed && same && source.bytes > was.bytes && await edge(file, was.offset) === was.tail;
  const when = provider === 'cursor' ? await (dates || require('./cursor-times.cjs').cursorTimes())(log, pace) : null;
  let reset = Boolean(was && !(unchanged || append));
  let offset = was && !reset ? was.offset : 0;
  let bytes = 0, messages = 0, chars = 0, rows = [], flushed = 0;
  async function publish(complete) {
    const tail = packed ? '' : await edge(file, offset);
    const item = { source: { ...source, offset, complete, tail }, reset, rows };
    if (save) await save(item, chars);
    else index.commit([item]);
    reset = false;
    chars = 0;
    flushed = bytes;
    rows = [];
  }
  if (source.bytes && (packed || offset < source.bytes)) {
    for await (const piece of records(file, provider, offset, source.bytes, pace)) {
      if (signal?.aborted) return { bytes, messages, interrupted: true };
      bytes += piece.bytes;
      offset = piece.offset;
      for (const row of piece.rows) {
        if (when && row.at == null && row.text) row.at = when(row);
        rows.push(row);
        if (row.text) { chars += row.text.length; messages++; }
      }
      if (chars >= 512 * 1024 || bytes - flushed >= 32 * 1024 * 1024) await publish(false);
    }
  }
  const end = version(await fs.stat(file, { bigint: true }));
  if (source.identity !== end.identity || end.bytes < source.bytes || (end.modified !== source.modified && end.bytes === source.bytes)) {
    throw Error('Conversation changed while being read');
  }
  await publish(true);
  return { bytes, messages };
}

module.exports = { updateLog, version };
