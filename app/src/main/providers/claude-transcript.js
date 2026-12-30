'use strict';

// How ONE Claude transcript is read for the lists: its head and its tail, never the whole
// of it. Moved out of history-index.js as it was (2026-12-26), for the catalog to share.

const fs = require('node:fs');
const { readClaudeTitles } = require('./native-session-titles.cjs');
const { isApiRequestRecordBytes, isApiRequestRecordLine } = require('./claude-request-records.js');
const { dropSentFrom } = require('../../shared/sent-from.cjs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/;
const NOISE_PREFIXES = [
  '<command-name>', '<command-message>', '<local-command-stdout', '<system-reminder',
  '<task-notification', '[SYSTEM NOTIFICATION', 'Caveat: The messages below',
  '[Request interrupted',
];
const SETTINGS_COMMANDS = new Set([
  '/effort', '/model', '/fast', '/config', '/permissions', '/theme',
  '/statusline', '/compact', '/clear', '/resume',
]);
const HEAD_LINE_CAP = 400;
const HEAD_BYTE_CAP = 2_000_000;
const HEAD_READ_CAP = 32 * 1024 * 1024;
const TAIL_BYTES = 65_536;
const PROJECT_LABEL_WIDTH = 26;
const TITLE_MAX = 110;
// The first `limit` code points, counted the way Array.from counts them (a
// surrogate pair is one, a lone surrogate is one), without building an array
// of one-character strings: the rail parses about 12,000 prompts of up to
// 1,200 characters on every history refresh, in two processes (2026-11-06).
function codePointSlice(value, limit) {
  if (value.length <= limit) return value;
  let end = 0;
  for (let count = 0; count < limit && end < value.length; count += 1) {
    const unit = value.charCodeAt(end);
    if (unit >= 0xd800 && unit <= 0xdbff && end + 1 < value.length) {
      const next = value.charCodeAt(end + 1);
      end += next >= 0xdc00 && next <= 0xdfff ? 2 : 1;
    } else {
      end += 1;
    }
  }
  return value.slice(0, end);
}

function codePointLength(value) {
  // No u flag: in unicode mode a surrogate PAIR is one code point and never
  // matches a lone-surrogate class, so every emoji took the fast path and
  // counted as two.
  if (!/[\uD800-\uDBFF]/.test(value)) return value.length;
  let length = 0;
  for (const unused of value) length += 1;
  return length;
}

function padCodePoints(value, width) {
  const length = Array.from(value).length;
  return length >= width ? value : `${value}${' '.repeat(width - length)}`;
}

function cleanText(value, limit) {
  let text = String(value).replace(/\s+/gu, ' ').trim();
  if (codePointLength(text) > limit) text = `${codePointSlice(text, limit - 1)}…`;
  return text;
}

function jsonObject(line) {
  // A Claude Code request copy is never a prompt, title or timestamp source,
  // and parsing one is most of a tail window's cost.
  if (isApiRequestRecordLine(line)) return null;
  try {
    const value = JSON.parse(line);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function extractUserText(obj) {
  if (obj.type !== 'user' || obj.isSidechain || obj.isMeta) return null;
  const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
  const { content } = message;
  let text = null;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    const item = content.find((candidate) => candidate && typeof candidate === 'object' && candidate.type === 'text');
    if (item) text = item.text;
  }
  if (typeof text !== 'string' || !text.trim()) return null;
  const leading = text.trimStart();
  return NOISE_PREFIXES.some((prefix) => leading.startsWith(prefix)) ? null : dropSentFrom(text) || null;
}

function splitLines(text) {
  const lines = text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function scanHeadLines(file, visit) {
  const parts = [];
  const fd = fs.openSync(file, 'r');
  let characters = 0;
  let lineCount = 0;
  let stopped = false;
  let bytesRead = 0;
  try {
    // The caps below count conversation; HEAD_READ_CAP bounds the read itself.
    while (!stopped && bytesRead < HEAD_READ_CAP) {
      const chunk = Buffer.allocUnsafe(256 * 1024);
      const count = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (!count) break;
      bytesRead += count;
      let start = 0;
      while (start < count) {
        const index = chunk.indexOf(0x0a, start);
        if (index < 0 || index >= count) break;
        parts.push(chunk.subarray(start, index + 1));
        const buffer = parts.length === 1 ? parts[0] : Buffer.concat(parts);
        // A stored request copy is skipped as bytes and spends none of the caps: a
        // large one ahead of the first message hid the message behind it.
        if (isApiRequestRecordBytes(buffer)) {
          parts.length = 0;
          start = index + 1;
          continue;
        }
        let line = buffer.toString('utf8');
        if (line.endsWith('\r\n')) line = `${line.slice(0, -2)}\n`;
        lineCount += 1;
        characters += codePointLength(line);
        parts.length = 0;
        start = index + 1;
        if (visit(line) || lineCount >= HEAD_LINE_CAP || characters > HEAD_BYTE_CAP) {
          stopped = true;
          break;
        }
      }
      if (!stopped && start < count) parts.push(chunk.subarray(start, count));
    }
    if (!stopped && parts.length) {
      const buffer = parts.length === 1 ? parts[0] : Buffer.concat(parts);
      visit(buffer.toString('utf8'));
    }
  } finally {
    fs.closeSync(fd);
  }
}

function readTail(file, size, window) {
  const start = Math.max(0, size - window);
  const length = size - start;
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, length, start);
  } finally {
    fs.closeSync(fd);
  }
  let slice = buffer;
  if (start > 0) {
    const newline = buffer.indexOf(0x0a);
    slice = newline < 0 ? Buffer.alloc(0) : buffer.subarray(newline + 1);
  }
  return splitLines(slice.toString('utf8'));
}

function parseTranscript(file, previous) {
  let entrypoint = null;
  let cwd = null;
  let start = null;
  let summary = null;
  let firstPrompt = null;
  let commandName = null;
  scanHeadLines(file, (line) => {
    const obj = jsonObject(line);
    if (!obj) return false;
    if (entrypoint === null && typeof obj.entrypoint === 'string') entrypoint = obj.entrypoint;
    if (cwd === null && obj.cwd) cwd = obj.cwd;
    if (start === null && obj.timestamp) start = obj.timestamp;
    if (summary === null && obj.type === 'summary' && obj.summary) summary = obj.summary;
    if (firstPrompt === null) {
      const candidate = extractUserText(obj);
      if (candidate) firstPrompt = candidate;
    }
    if (obj.type === 'user' && (commandName === null || SETTINGS_COMMANDS.has(commandName.split(/\s+/u)[0]))) {
      const message = obj.message && typeof obj.message === 'object' ? obj.message : {};
      let raw = '';
      if (typeof message.content === 'string') raw = message.content;
      else if (Array.isArray(message.content)) {
        raw = message.content
          .filter((item) => item && typeof item === 'object' && item.type === 'text')
          .map((item) => typeof item.text === 'string' ? item.text : '')
          .join(' ');
      }
      const command = raw.match(/<command-name>(\/[^<]+)<\/command-name>/u);
      if (command) {
        let candidate = command[1].trim();
        const args = raw.match(/<command-args>([^<]*)<\/command-args>/u);
        if (args && args[1].trim()) candidate = `${candidate} ${args[1].trim()}`;
        if (commandName === null || !SETTINGS_COMMANDS.has(candidate.split(/\s+/u)[0])) commandName = candidate;
      }
    }
    return Boolean(cwd && start && firstPrompt);
  });

  let last = null;
  const recent = [];
  const size = fs.statSync(file).size;
  for (const window of [TAIL_BYTES, 1_048_576]) {
    const tail = readTail(file, size, window);
    for (let index = tail.length - 1; index >= 0; index -= 1) {
      const obj = jsonObject(tail[index]);
      if (!obj) continue;
      if (last === null && obj.timestamp) last = obj.timestamp;
      if (summary === null && obj.type === 'summary' && obj.summary) summary = obj.summary;
      if (recent.length < 3) {
        const candidate = extractUserText(obj);
        if (candidate) recent.push(cleanText(candidate, 240));
      }
      if (last && summary && recent.length >= 3) break;
    }
    if (last || size <= window) break;
  }
  recent.reverse();
  const native = readClaudeTitles(file, previous);
  // A /rename and the compaction summary are the session's own name. Claude's
  // ai-title only stands in for the first prompt: Harbor's titler, which
  // retitles a session as it deepens, still names it (applyTitles below).
  // An orchestration worker keeps its BATCH TITLE: prompt as its name: the
  // child-task rule reads the title, and an ai-title would hide the worker in
  // the rail.
  const batchWorker = /^\s*BATCH TITLE:/u.test(String(firstPrompt || ''));
  const nativeName = native.native_title || native.native_summary;
  const title = nativeName || summary || (batchWorker ? null : native.native_ai_title) || firstPrompt || commandName;
  return {
    cwd,
    entrypoint,
    start,
    last,
    ...native,
    title: nativeName || (title ? cleanText(title, TITLE_MAX) : null),
    first_prompt: firstPrompt ? cleanText(firstPrompt, 1200) : null,
    command: commandName ? cleanText(commandName, TITLE_MAX) : null,
    recent,
  };
}

function parseTimestamp(value) {
  if (!value) return null;
  const ms = Date.parse(String(value));
  return Number.isNaN(ms) ? null : new Date(ms);
}

function formatNumber(value, width) {
  return String(value).padStart(width, '0');
}

function formatDate(date, includeDate = true) {
  const datePart = `${formatNumber(date.getFullYear(), 4)}-${formatNumber(date.getMonth() + 1, 2)}-${formatNumber(date.getDate(), 2)}`;
  const timePart = `${formatNumber(date.getHours(), 2)}:${formatNumber(date.getMinutes(), 2)}`;
  return includeDate ? `${datePart} ${timePart}` : timePart;
}

function entryLastDate(entry) {
  return parseTimestamp(entry.last) || new Date(entry.mt * 1000);
}

const TO_ESCAPE = /[\\\t\n\r]/;
function escapeColumn(value) {
  const text = String(value);
  if (!TO_ESCAPE.test(text)) return text; // nearly all of them
  return text.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

// Metadata uses the same columns, escaped losslessly. No second copy
// of the prompt/title/path and no JSON parser per row on main.
function metaLine(entry, file, last, label) {
  return [entry.id, formatDate(last), label, entry.title || '', entry.first_prompt || '', entry.cwd || '', file,
    entry.entrypoint || '', entry.start || '', entry.mt ? entry.mt * 1000 : '', entry.title == null ? '0' : '1']
    .map(escapeColumn).join('\t');
}

module.exports = {
  UUID_RE, PROJECT_LABEL_WIDTH, TITLE_MAX, codePointSlice, padCodePoints, cleanText, jsonObject,
  extractUserText, splitLines, scanHeadLines, parseTranscript, parseTimestamp, formatDate, entryLastDate, metaLine,
};
