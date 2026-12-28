'use strict';

// WHEN EACH SESSION WAS LAST LOOKED AT, for the "New since you looked" line and the button
// that leads to it. Looking means its window is selected AND Harbor has the keyboard: with
// another program in front nobody is reading, whatever window was left selected (2026-12-28:
// the line came only after a click into a window, so a busy session stood there without it).
// Pure, and its own record: the "finished" marks in the rail keep unseen-completions.cjs.
//
//   active  the session being looked at, or null
//   times   id -> ms of the last look; null is "no line until it has been left again"

// Sessions whose button is on offer right now: their new part has not been reached.
const offered = new Set();

const start = (store) => ({ active: null, times: new Map(Object.entries(store?.seen || {})) });

// `away`: Harbor lost the keyboard, the window stays selected. What was new and not reached
// yet is still new when the person is back, so the time stays.
function look(state, id, now, { away = false, waiting = offered } = {}) {
  const next = id || null;
  if (state.active === next) return state;
  const times = new Map(state.times);
  if (state.active && !(away && waiting.has(state.active) && times.get(state.active) != null)) times.set(state.active, now);
  return { active: next, times };
}

// A message went out, or the marks were cleared: nothing before now is new.
function answered(state, ids, now) {
  const times = new Map(state.times);
  for (const id of ids) times.set(id, state.active === id ? null : now);
  return { ...state, times };
}

const sinceFor = (state, id) => state.times.get(id) ?? undefined;

// The first new message may stand before the oldest one that is loaded: everything loaded is
// new then, and the file holds more. `at` is where the loaded part becomes whole (earlier.cjs).
function startsEarlier(rows, firstKey, { at, more }) {
  if (!more || !(at >= 0) || !firstKey) return false;
  const first = rows.findIndex((row) => row.key === firstKey);
  return first >= 0 && first <= at;
}

module.exports = { offered, start, look, answered, sinceFor, startsEarlier };
