'use strict';

// HOW OFTEN EACH COMMAND IS TYPED (2027-01-01), for the order of the Commands list. Claude and Codex both keep every
// typed prompt in <home>/history.jsonl, one JSON line each, so the order is right from the first day and counts what
// was typed in a terminal too. Only names and times are kept here, in memory; no prompt leaves this file.
//
// 17 MB over nineteen homes took 0.1 s whole. It is read once, a megabyte at a time so nothing waits for it, and after
// that only what was added.

const fsp = require('node:fs/promises');
const path = require('node:path');

const DAYS = 90;
const CHUNK = 1024 * 1024;
const TYPED = /(?:^|[\s`(])[/$]([a-z0-9][\w.:-]*)/gi;

const base = (name) => String(name).replace(/^[/$]/, '').toLowerCase();

// One prompt counts a command once, however often it says it. The mark at the end of a sentence is not its name.
function typedIn(text) {
  return new Set([...String(text || '').matchAll(TYPED)].map((match) => match[1].replace(/[.:-]+$/, '').toLowerCase()));
}

function createCommandUses({ homes, now = Date.now, floorMs = 30_000, log = () => {} }) {
  const files = new Map(); // path -> { ino, offset, uses: Map(name -> [ms]) }
  let reading = null;
  let readAt = -Infinity;

  async function readOn(file) {
    let handle;
    try { handle = await fsp.open(file, 'r'); } catch { files.delete(file); return; }
    try {
      const { ino, size } = await handle.stat();
      let state = files.get(file);
      if (!state || state.ino !== ino || size < state.offset) files.set(file, state = { ino, offset: 0, uses: new Map() });
      let length = CHUNK;
      while (state.offset < size) {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(Math.min(length, size - state.offset)), 0, undefined, state.offset);
        const end = buffer.subarray(0, bytesRead).lastIndexOf(10) + 1;
        if (!end) { // a line longer than the chunk, or one still being written
          if (bytesRead < length) break;
          length *= 2;
          continue;
        }
        length = CHUNK;
        for (const line of buffer.toString('utf8', 0, end).split('\n')) {
          if (!/[/$][a-z0-9]/i.test(line)) continue;
          let row;
          try { row = JSON.parse(line); } catch { continue; }
          const at = Number(row?.timestamp) || Number(row?.ts) * 1000;
          if (!(at > 0)) continue;
          for (const name of typedIn(row.display ?? row.text)) {
            if (!state.uses.has(name)) state.uses.set(name, []);
            state.uses.get(name).push(at);
          }
        }
        state.offset += end;
      }
    } finally { await handle.close(); }
  }

  async function read() {
    for (const home of new Set(homes().filter(Boolean).map((dir) => path.resolve(dir)))) {
      await readOn(path.join(home, 'history.jsonl')).catch((error) => log(`command uses: ${error.message}`));
    }
    readAt = now();
  }

  return {
    async counts() {
      if (now() - readAt >= floorMs) await (reading ||= read().finally(() => { reading = null; }));
      const since = now() - DAYS * 24 * 60 * 60 * 1000;
      return (name) => {
        const times = [...files.values()].flatMap((file) => file.uses.get(base(name)) || []);
        return { recent: times.filter((at) => at >= since).length, all: times.length };
      };
    },
  };
}

module.exports = { createCommandUses, typedIn, base };
