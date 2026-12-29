'use strict';

// KEYS REACH A TERMINAL IN THE ORDER THEY WERE TYPED. Each is a message of its own, and
// each waits until it is known that it may be written (sidebar-bridge.js, `sure`). One that
// waits longer let the next one pass. So the keys of one pane go one after the other, and
// when one is refused those already waiting behind it are refused with it: a word without
// its first letters is worse than none.
function createInTurn() {
  const lines = new Map(); // key -> { last, waiting, refused }
  return (key, work, { refusedBy = (result) => result?.ok === false, refusal = (result) => result } = {}) => {
    const line = lines.get(key) || { last: null, waiting: 0, round: 0, why: null };
    lines.set(key, line);
    const { round } = line;
    line.waiting += 1;
    const mine = (async () => {
      const before = line.last;
      if (before) await before;
      if (line.round !== round) return refusal(line.why);
      const result = await work();
      if (refusedBy(result)) { line.round += 1; line.why = result; }
      return result;
    })();
    const done = mine.then(() => {}, () => {}).then(() => { line.waiting -= 1; if (!line.waiting) lines.delete(key); });
    line.last = done;
    return mine;
  };
}

module.exports = { createInTurn };
