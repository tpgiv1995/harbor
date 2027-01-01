'use strict';

const fs = require('node:fs');
const { Readable } = require('node:stream');
const { createZstdDecompress } = require('node:zlib');

const sizes = new Map();
const compressed = file => file.endsWith('.jsonl.zst');

function rolloutName(names, id) {
  return names.find(name => name.endsWith(id + '.jsonl'))
    || names.find(name => name.endsWith(id + '.jsonl.zst'));
}

// The recorder uses offsets in the uncompressed JSONL. Decode on demand and
// keep only the current chunk. No extracted copy is left in the user's home.
async function* decodedRange(file, start = 0, end = Infinity) {
  // For a whole log the default 16 KB output chunks put thousands of
  // extra callbacks between a search pick and its first visible words.
  const size = 512 * 1024;
  const decoder = createZstdDecompress({ chunkSize: size });
  const input = fs.createReadStream(file, { highWaterMark: size });
  input.on('error', err => decoder.destroy(err));
  input.pipe(decoder);
  let position = 0;
  try {
    for await (const chunk of decoder) {
      const next = position + chunk.length;
      if (next > start && position <= end) {
        yield chunk.subarray(Math.max(0, start - position), Math.min(chunk.length, end + 1 - position));
      }
      if (next > end) break;
      position = next;
    }
  } finally {
    input.destroy();
    decoder.destroy();
  }
}

function rolloutStream(file, options = {}) {
  if (!compressed(file)) return fs.createReadStream(file, options);
  const stream = Readable.from(decodedRange(file, options.start, options.end), {objectMode: false});
  if (options.encoding) stream.setEncoding(options.encoding);
  return stream;
}

async function rolloutStat(file) {
  const stat = await fs.promises.stat(file);
  if (!compressed(file)) return stat;
  const cached = sizes.get(file);
  if (cached?.bytes === stat.size && cached.mtimeMs === stat.mtimeMs && cached.ctimeMs === stat.ctimeMs && cached.ino === stat.ino) return { ...stat, size: cached.size };
  let size = 0;
  for await (const chunk of decodedRange(file)) size += chunk.length;
  rememberSize(file, stat, size);
  return { ...stat, size };
}

function rememberSize(file, stat, size) {
  if (sizes.size >= 256) sizes.delete(sizes.keys().next().value);
  sizes.set(file, { bytes: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, ino: stat.ino, size });
}

// For a reader that widens its window backwards, which would decode a packed log
// again from the first byte at every step. The widest window it may ask for,
// ending at `end`, is decoded in one pass and served from memory. A read before
// the window decodes as openRollout does.
async function openRolloutTail(file, maxBytes, end = Infinity) {
  if (!compressed(file)) return fs.promises.open(file, 'r');
  const stat = await fs.promises.stat(file);
  const chunks = [];
  let held = 0;
  let total = 0;
  for await (const chunk of decodedRange(file, 0, end - 1)) {
    chunks.push(chunk);
    held += chunk.length;
    total += chunk.length;
    while (held - chunks[0].length >= maxBytes) held -= chunks.shift().length;
  }
  const window = Buffer.concat(chunks, held).subarray(Math.max(0, held - maxBytes));
  const windowStart = total - window.length;
  if (end === Infinity) rememberSize(file, stat, total);
  let before = null;
  return {
    stat: async () => (end === Infinity ? { ...stat, size: total } : rolloutStat(file)),
    close: async () => { await before?.close(); },
    async read(buffer, offset, length, position) {
      if (position < windowStart) {
        before ||= await openRollout(file);
        return before.read(buffer, offset, length, position);
      }
      const from = Math.min(window.length, position - windowStart);
      return { bytesRead: window.copy(buffer, offset, from, from + length), buffer };
    },
  };
}

async function openRollout(file) {
  if (!compressed(file)) return fs.promises.open(file, 'r');
  let iterator, pending, cursor;
  const close = async () => { await iterator?.return(); iterator = pending = null; };
  return {
    stat: () => rolloutStat(file), close,
    async read(buffer, offset, length, position) {
      // The prefix check asks for a series of later byte ranges.
      // Advance from here instead of decoding everything before each.
      if (!iterator || position < cursor) {
        await close();
        cursor = position;
        iterator = decodedRange(file, position);
      }
      let bytesRead = 0;
      while (bytesRead < length) {
        if (!pending?.length) pending = (await iterator.next()).value;
        if (!pending) break;
        if (cursor < position) {
          const skip = Math.min(position - cursor, pending.length);
          pending = pending.subarray(skip);
          cursor += skip;
          continue;
        }
        const count = pending.copy(buffer, offset + bytesRead, 0, Math.min(length - bytesRead, pending.length));
        pending = pending.subarray(count);
        bytesRead += count;
      }
      cursor += bytesRead;
      return { bytesRead, buffer };
    },
  };
}
// Tool manifests precede the first user event and can be larger than the
// entire rail head budget. Identify their envelope before buffering the row;
// keep the existing byte/line limits for the records that can supply a title.
async function* titleHead(file, remaining) {
  const declarations = /^\s*\{[^{}]*"type"\s*:\s*"response_item"\s*,\s*"payload"\s*:\s*\{\s*"type"\s*:\s*"additional_tools"/;
  let prefix = Buffer.alloc(0);
  let skip = null;
  const stream = rolloutStream(file);
  try {
    for await (const chunk of stream) {
      let at = 0;
      while (at < chunk.length) {
        const newline = chunk.indexOf(10, at);
        const end = newline < 0 ? chunk.length : newline + 1;
        if (skip === null) {
          const take = Math.min(end - at, 512 - prefix.length);
          prefix = Buffer.concat([prefix, chunk.subarray(at, at + take)]);
          at += take;
          if (prefix.length < 512 && newline < 0) continue;
          skip = declarations.test(prefix.toString('utf8'));
          if (!skip) {
            yield prefix.subarray(0, remaining);
            remaining -= prefix.length;
            if (remaining <= 0) return;
          }
          prefix = Buffer.alloc(0);
        }
        if (!skip && end > at) {
          yield chunk.subarray(at, Math.min(end, at + remaining));
          remaining -= end - at;
          if (remaining <= 0) return;
        }
        at = end;
        if (newline >= 0) skip = null;
      }
    }
    if (prefix.length && !declarations.test(prefix.toString('utf8'))) yield prefix.subarray(0, remaining);
  } finally {
    stream.destroy();
  }
}

function codexTitleStream(file, maxBytes) {
  return Readable.from(titleHead(file, maxBytes), {objectMode: false});
}

module.exports = { rolloutName, rolloutStream, rolloutStat, openRollout, openRolloutTail, codexTitleStream };
