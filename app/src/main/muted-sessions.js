'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { replaceStoreFile } = require('./store-lock.js');

// The sessions whose notifications a person switched off with a window's bell.
// State, not a cache, so it lives beside config.json like session names do:
// `{ "v": 1, "muted": ["<session id>", ...] }`.
const MAX_MUTED = 500;

function parse(text) {
  try {
    const raw = JSON.parse(text);
    if (Array.isArray(raw?.muted)) return raw.muted.filter((id) => typeof id === 'string' && id).slice(-MAX_MUTED);
  } catch { /* not JSON: nothing is muted */ }
  return [];
}

function createMutedSessions({ file }) {
  // Null while the file cannot be read: that is unknown, not "nothing is muted", so
  // nothing is written over it and the next use reads it again.
  let ids = null;
  try { ids = parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error?.code === 'ENOENT') ids = []; }
  const known = async () => {
    ids ??= await fsp.readFile(file, 'utf8').then(parse, (error) => { if (error?.code === 'ENOENT') return []; throw error; });
    return ids;
  };
  let turn = Promise.resolve();
  let last = turn;
  return {
    has: (sessionId) => Boolean(ids?.includes(sessionId)),
    // In force only once it is on disk, so the bell and the next start agree.
    set(sessionId, muted) {
      const work = turn.then(async () => {
        if (typeof sessionId !== 'string' || !sessionId) return;
        const next = [...(await known()).filter((id) => id !== sessionId), ...(muted ? [sessionId] : [])].slice(-MAX_MUTED);
        const temporary = `${file}.${process.pid}.tmp`;
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(temporary, `${JSON.stringify({ v: 1, muted: next })}\n`);
        await replaceStoreFile(temporary, file);
        ids = next;
      });
      turn = work.catch(() => {});
      last = work;
      return work;
    },
    // Asked straight after set(), it waits for that change and fails when it did.
    list() {
      const change = last;
      last = turn;
      return change.then(async () => [...await known()]);
    },
  };
}

module.exports = { createMutedSessions, MAX_MUTED };
