'use strict';

// WHICH GEMINI SESSIONS HAVE A PERMISSION REQUEST UP, for the ones nobody has open: an open
// window reads its own screen. agy's status line says so (`tool_confirmation_pending`), and
// Harbor's record of that line (gemini-status-tee.cjs) is rewritten with it. The folder is
// watched, so nothing is asked on a clock; while agy works the line is redrawn about three
// times a second, and a burst of writes is read once. The folder also holds thousands of
// Claude's records, which are passed over by name.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const FILE = /^gemini-([0-9a-f-]{36})\.json$/i;

function createGeminiWaits({ contextDir, onChange = () => {}, watch = fs.watch, readFile = (file) => fsp.readFile(file, 'utf8'), readdir = fsp.readdir, everyMs = 300 } = {}) {
  const known = new Map(); // conversation id -> { waits, atMs }
  const pending = new Set();
  let watcher = null;
  let timer = null;
  let closed = false;
  let flushing = Promise.resolve();

  const read = async (id) => {
    try {
      const record = JSON.parse(await readFile(path.join(contextDir, `gemini-${id}.json`)));
      return { waits: record.tool_confirmation_pending === true, atMs: Number(record.writtenAtMs) || 0 };
    } catch (error) {
      return error.code === 'ENOENT' ? { waits: false, atMs: 0 } : null; // null: not readable just now, so nothing changes
    }
  };
  const flush = async () => {
    const ids = [...pending];
    pending.clear();
    const changed = [];
    for (const id of ids) {
      const now = await read(id);
      if (!now) continue;
      if (Boolean(known.get(id)?.waits) !== now.waits) changed.push(id);
      known.set(id, now);
    }
    if (changed.length && !closed) onChange(changed);
  };
  const soon = () => {
    if (timer || closed) return;
    timer = setTimeout(() => { timer = null; flushing = flushing.then(flush, flush); }, everyMs);
    timer.unref?.();
  };
  const note = (name) => {
    const id = FILE.exec(String(name || ''))?.[1];
    if (id) { pending.add(id); soon(); }
  };

  return {
    async start() {
      if (closed) return;
      await fsp.mkdir(contextDir, { recursive: true });
      watcher = watch(contextDir, { persistent: false }, (_event, name) => note(name));
      watcher.on?.('error', () => { watcher?.close?.(); watcher = null; });
      for (const name of await readdir(contextDir)) note(name);
    },
    get: (id) => known.get(id) || null,
    settled: () => flushing,
    close() {
      closed = true;
      clearTimeout(timer);
      watcher?.close?.();
    },
  };
}

module.exports = { createGeminiWaits };
