'use strict';

// HOW ONE TURN SPENT ITS TIME, from the steps already in the window: what ran
// when, for how long, and whether a turn that is still going is moving or has
// gone quiet. Pure functions over the parsed blocks; nothing here reads a file,
// asks a process or keeps a clock. The header and island share one deadline.

const KIND_OF = {
  Edited: 'change', Wrote: 'change', Deleted: 'change', Renamed: 'change', NotebookEdit: 'change',
  Ran: 'command',
  Read: 'read', Viewed: 'read', Listed: 'read', Searched: 'read', Globbed: 'read',
  'Searched web': 'web', Fetched: 'web',
  Delegated: 'helper',
};
const KIND_WORDS = {
  change: ['change', 'changes'],
  command: ['command', 'commands'],
  read: ['read', 'reads'],
  web: ['page', 'pages'],
  helper: ['helper', 'helpers'],
  other: ['other step', 'other steps'],
};
const KINDS = Object.freeze(Object.keys(KIND_WORDS));
const kindOf = (block) => KIND_OF[block.verb] || 'other';

const at = (value) => { const ms = Date.parse(value); return Number.isFinite(ms) ? ms : null; };

// A message that opens a turn: the person's or another session's. One still
// waiting in the queue has not opened anything yet.
const opensTurn = (block) => block.kind === 'user' && !block.steer && !(block.queued && block.queueState === 'waiting');

// The conversation cut into turns, oldest first: { key, startMs, endMs, steps, events, lastKey }.
// A step's end is when its result was written; without one (a program that keeps
// no such time) it is taken to end where the next thing began.
function turnsOf(blocks) {
  const turns = [];
  let turn = null;
  const open = (key, startMs) => { turn = { key, startMs, endMs: startMs, steps: [], events: [], lastKey: key }; turns.push(turn); };
  for (const block of blocks || []) {
    const ms = at(block.deliveredTs) ?? at(block.ts);
    if (opensTurn(block)) { open(block.key, ms); if (ms !== null) turn.events.push({ ms, kind: 'message', key: block.key }); continue; }
    if (block.kind === 'user' || block.kind === 'edits' || block.kind === 'tasks') continue;
    if (!turn) open(block.key, ms);
    turn.lastKey = block.key;
    if (ms === null) continue;
    if (turn.startMs === null) turn.startMs = ms;
    if (block.kind !== 'action') {
      if (block.kind === 'assistant' && !block.pictureOf) turn.events.push({ ms, kind: 'words', key: block.key });
      if (block.kind === 'progress') turn.events.push({ ms, kind: 'progress', key: block.key });
      turn.endMs = Math.max(turn.endMs ?? ms, ms);
      continue;
    }
    const end = at(block.endTs);
    const kind = kindOf(block);
    const failed = block.status === 'err' && !block.refused;
    turn.steps.push({ key: block.key, block, kind, startMs: ms, endMs: end, running: block.status === 'run', failed });
    turn.events.push({ ms, kind, key: block.key, failed });
    if (end !== null) turn.events.push({ ms: end, kind: 'result', key: block.key });
    turn.endMs = Math.max(turn.endMs ?? ms, end ?? ms);
  }
  for (const one of turns) {
    one.events.sort((a, b) => a.ms - b.ms);
    for (const step of one.steps) {
      if (step.endMs !== null || step.running) continue;
      let lo = 0, hi = one.events.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (one.events[mid].ms <= step.startMs) lo = mid + 1;
        else hi = mid;
      }
      const next = one.events[lo];
      step.endMs = next ? next.ms : Math.max(step.startMs, one.endMs ?? step.startMs);
      step.guessed = true;
    }
  }
  return turns;
}

function countKinds(steps) {
  const counts = {};
  for (const step of steps) counts[step.kind] = (counts[step.kind] || 0) + 1;
  return KINDS.filter((kind) => counts[kind]).map((kind) => ({ kind, count: counts[kind], label: `${counts[kind]} ${KIND_WORDS[kind][counts[kind] === 1 ? 0 : 1]}` }));
}

const PULSE_SPAN_MS = 10 * 60_000;
const PULSE_LEAST_MS = 60_000;
const QUIET_FLOOR_MS = 90_000;
const COMMAND_FLOOR_MS = 5 * 60_000;
const ENOUGH = 6;

function usualGap(turns) {
  const gaps = [];
  for (const turn of turns) for (let i = 1; i < turn.events.length; i += 1) gaps.push(turn.events[i].ms - turn.events[i - 1].ms);
  if (gaps.length < ENOUGH) return null;
  gaps.sort((a, b) => a - b);
  return gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * 0.9))];
}

// The turn in progress. `state`:
//   moving   something happened within the time this session usually leaves
//   command  a step is running and that explains the silence
//   long     that step has run far longer than any before it in this window
//   quiet    nothing is running and nothing has happened for longer than usual
// "Longer than usual" is this window's own record (nine in ten gaps), never less
// than a minute and a half, because a model that thinks is silent too.
function runPulse(blocks, nowMs) {
  const turns = turnsOf(blocks);
  const turn = turns[turns.length - 1];
  if (!turn || turn.startMs === null || !turn.events.length) return null;
  const last = turn.events[turn.events.length - 1].ms;
  const now = Math.max(nowMs, last);
  const quietMs = now - last;
  const running = turn.steps.filter((step) => step.running);
  const usual = usualGap(turns);
  let longestStep = 0;
  for (const one of turns) for (const step of one.steps) if (!step.running) longestStep = Math.max(longestStep, step.endMs - step.startMs);
  const helper = running.some((step) => step.kind === 'helper');
  const limit = running.length ? Math.max(COMMAND_FLOOR_MS, 3 * longestStep) : Math.max(QUIET_FLOOR_MS, 3 * (usual || 0));
  const quietAt = helper ? null : last + limit + 1;
  const state = running.length ? (!helper && quietMs > limit ? 'long' : 'command') : quietMs > limit ? 'quiet' : 'moving';
  const span = Math.min(PULSE_SPAN_MS, Math.max(PULSE_LEAST_MS, now - turn.startMs));
  const from = now - span;
  return {
    state,
    startMs: turn.startMs,
    span,
    quietMs, lastMs: last, quietAt,
    usualMs: usual,
    longestStepMs: longestStep || null,
    runningStep: running.length ? running[running.length - 1].block : null,
    runningCount: running.length,
    ticks: turn.events.filter((event) => event.kind !== 'result' && event.ms >= from).map((event) => ({ key: event.key, kind: event.kind, failed: Boolean(event.failed), x: (event.ms - from) / span })),
    quietFrom: Math.max(0, (last - from) / span),
    kinds: countKinds(turn.steps),
  };
}

// "4 s", "1 min 20 s", "2 h 05 min": the way the parts write a length of time.
function spell(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 100) return 'under 0.1 s';
  if (ms < 9950) return `${(ms / 1000).toFixed(1).replace(/\.0$/, '')} s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
  const m = Math.round(s / 60);
  const hours = Math.floor(m / 60).toLocaleString();
  return m % 60 ? `${hours} h ${String(m % 60).padStart(2, '0')} min` : `${hours} h`;
}

const SAID_AFTER_MS = 10_000;

// What the pulse says beside its tape, in one short sentence.
function pulseLine(pulse) {
  if (!pulse) return '';
  const quiet = spell(pulse.quietMs);
  if (pulse.state === 'quiet') return `Quiet for ${quiet}, longer than usual`;
  if (pulse.state === 'long') return `Running for ${quiet}${pulse.longestStepMs ? `. The longest before it took ${spell(pulse.longestStepMs)}` : ''}`;
  if (pulse.quietMs < SAID_AFTER_MS) return '';
  return pulse.state === 'command' ? `Running for ${quiet}` : `Last step ${quiet} ago`;
}

module.exports = { KINDS, KIND_WORDS, kindOf, turnsOf, runPulse, pulseLine, spell };
