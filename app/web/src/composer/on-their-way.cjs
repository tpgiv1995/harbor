'use strict';

// Messages on their way when their box was left: conversation -> { watch, box, over, done } (Composer.jsx submit). The next box of
// that conversation takes one over and goes on watching what is written there, so that the answer clears the sent words wherever
// they stand by then, and never the same words written anew. A new chat can get its lasting id in between, so names are followed.
const left = new Map();
const names = new Map(); // a name a chat had before -> the one it has now

function nameOf(id) {
  for (const seen = new Set(); names.has(id) && !seen.has(id);) { seen.add(id); id = names.get(id); }
  return id;
}
function leave(id, own) { left.set(nameOf(id), own); }
function take(id) {
  const own = left.get(id) || null;
  left.delete(id);
  return own;
}
// The conversation that still has `own` when no box of it is open, or null.
function end(own) {
  for (const [id, other] of left) if (other === own) { left.delete(id); return id; }
  return null;
}
// This is what a chat is called now. A Gemini window that is rewound to its beginning goes by its pane once more.
function current(id) { names.delete(id); }
function rename(from, to) {
  current(to);
  names.set(from, to);
  const own = take(from);
  if (own) left.set(to, own);
}

const waiting = () => [...left.keys()];

module.exports = { leave, take, end, current, rename, waiting };
