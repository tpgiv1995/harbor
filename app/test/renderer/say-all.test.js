'use strict';

// One message to several open sessions (2027-01-01): src/renderer/stage/say-all.cjs. Who is listed, who is ticked,
// what the button says and what happens to each. scripts/drive-say-all-win.js drives the real panel.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const say = require('../../src/renderer/stage/say-all.cjs');

const NOW = Date.now();
const session = (id, extra = {}) => ({
  id, project: 'workshop', title: `Title of ${id}`, cwd: 'C:/example/workshop', provider: 'claude', isLive: true,
  paneId: `p-${id}`, lastActiveMs: NOW - 60_000, ...extra,
});
const list = (rows, extra = {}) => say.roster({
  sessions: new Map(rows.map((row) => [row.id, row])),
  kind: 'wifi',
  paneOf: (row) => (row.paneId ? { paneId: row.paneId } : null),
  now: NOW,
  ...extra,
});
const job = (extra = {}) => ({ id: 'j1', kind: 'agent', description: 'Check the index', startedMs: NOW - 60_000, ...extra });
const memory = () => {
  const held = new Map();
  return { held, getItem: (k) => held.get(k) ?? null, setItem: (k, v) => held.set(k, String(v)), removeItem: (k) => held.delete(k) };
};

test('workers are never listed: headless, orchestration, and another agent\'s read-only child', () => {
  const { open, closed } = list([
    session('mine'),
    session('batch', { isChildTask: true }),
    session('headless', { entrypoint: 'sdk-cli' }),
    session('run-folder', { cwd: 'C:/dev/app/docs/orchestration/run', project: 'run' }),
    session('worktree', { cwd: 'C:/dev/.orch/app/slot-1' }),
    session('helper', { delegatedBy: 'mine' }),
    session('gone-worker', { paneId: null, isLive: false, isChildTask: true }),
  ], { tiles: [{ sessionId: 'gone-worker' }, { sessionId: 'batch' }] });
  assert.deepEqual(open.map((row) => row.id), ['mine']);
  assert.deepEqual(closed, []);
});

test('a session a person pinned, and an interactive child they type into, are ordinary sessions', () => {
  const { open } = list([
    session('pinned', { entrypoint: 'sdk-cli', railPromoted: true }),
    session('typed-into', { delegatedBy: 'x', isLiveInteractive: true }),
  ]);
  assert.deepEqual(open.map((row) => row.id).sort(), ['pinned', 'typed-into']);
});

test('windows on the stage come first in their order; one window is one row', () => {
  const { open } = list([
    session('old', { lastActiveMs: NOW - 900_000 }),
    session('second'),
    session('first'),
    session('pane:p-first', { paneId: 'p-first' }),
    session('new'),
  ], { tiles: [{ sessionId: 'second', slot: 1 }, { sessionId: 'first', slot: 0 }] });
  assert.deepEqual(open.map((row) => row.id), ['first', 'second', 'new', 'old']);
});

test('what has no window is not open: sleeping, closed or outside, and only what is on the stage or was told', () => {
  const off = (id, extra) => session(id, { paneId: null, isLive: false, ...extra });
  const rows = [session('mine'), off('asleep', { dormant: true }), off('shut'), off('outside'), off('long-ago'), off('told-one')];
  const tiles = ['mine', 'asleep', 'shut', 'outside'].map((sessionId, slot) => ({ sessionId, slot }));
  const told = { at: NOW, sessions: [{ id: 'told-one', paneId: 'p-old' }] };
  const outside = (row) => row.id === 'outside';
  assert.deepEqual(list(rows, { tiles, told, outside }).closed.map((row) => `${row.id} ${row.why}`),
    ['asleep Sleeping', 'shut Closed', 'outside Running outside Harbor']);
  assert.deepEqual(list(rows, { tiles, told, outside, kind: 'back' }).closed.map((row) => row.id), ['asleep', 'shut', 'outside', 'told-one']);
});

test('each row says what it is doing, and why it could not take a message', () => {
  const rows = [
    session('working'), session('asks'), session('jobs', { background: { outstanding: [job()] } }),
    session('finished'), session('ready'), session('quiet'), session('held'),
  ];
  const { open } = list(rows, {
    headerOf: (row) => (row.id === 'working' || row.id === 'asks' ? { working: true } : { working: false, processAlive: true }),
    lightOf: (row) => ({ finished: { kind: 'ready', unseen: true }, quiet: { kind: 'asleep' } }[row.id] || { kind: 'ready' }),
    blocked: (row) => row.id === 'asks',
    elsewhere: (pane) => pane.paneId === 'p-held',
  });
  const by = Object.fromEntries(open.map((row) => [row.id, row]));
  assert.deepEqual(Object.fromEntries(open.map((row) => [row.id, `${row.state.light} ${row.state.label}`])), {
    working: 'running Working', asks: 'blocked Needs you', jobs: 'running Waiting on 1 agent',
    finished: 'ready Finished', ready: 'ready Ready', quiet: 'asleep Idle', held: 'ready Ready',
  });
  assert.equal(by.asks.skip, 'A question is open in its window');
  assert.equal(by.held.skip, 'Another client controls its terminal');
  assert.equal(by.working.skip, null);
});

test('losing wifi starts with who is working or has jobs, and a server that never ends is not a job', () => {
  const { open } = list([
    session('working'), session('idle'), session('jobs', { background: { outstanding: [job()] } }),
    session('server', { background: { outstanding: [job({ kind: 'command', command: 'npm run dev', standing: true })] } }),
  ], { headerOf: (row) => ({ working: row.id === 'working', processAlive: true }) });
  assert.deepEqual(say.defaultTicks('wifi', open, { sessions: [{ id: 'idle' }] }).sort(), ['p-jobs', 'p-working']);
});

test('I\'m back starts with who was told, by id or by window; with no record, the same rule as losing wifi', () => {
  const { open } = list([session('a'), session('b'), session('c')], { headerOf: (row) => ({ working: row.id === 'c' }) });
  const told = { sessions: [{ id: 'a', paneId: 'p-gone' }, { id: 'pane:p-b', paneId: 'p-b' }] };
  assert.deepEqual(say.defaultTicks('back', open, told).sort(), ['p-a', 'p-b']);
  assert.deepEqual(say.defaultTicks('back', open, null), ['p-c']);
  assert.deepEqual(say.defaultTicks('back', open, { sessions: [{ id: 'elsewhere' }] }), [], 'a record of others ticks nobody');
});

test('the told record holds one trip: added to until I\'m back or an hour passes', () => {
  const store = memory();
  assert.equal(say.loadTold(store), null);
  let record = say.addTold(null, { id: 'a', paneId: '1' }, NOW);
  record = say.addTold(record, { id: 'b', paneId: '2' }, NOW + 5000);
  record = say.addTold(record, { id: 'a', paneId: '1' }, NOW + 9000);
  assert.deepEqual(record.sessions.map((one) => one.id), ['b', 'a']);
  assert.deepEqual(say.addTold(say.answerTold(record), { id: 'c', paneId: '3' }, NOW + 10_000).sessions.map((one) => one.id), ['c']);
  assert.deepEqual(say.addTold(record, { id: 'd', paneId: '4' }, NOW + say.SAME_TRIP_MS + 10_000).sessions.map((one) => one.id), ['d']);
  say.saveTold(record, store);
  assert.deepEqual(say.loadTold(store), record);
  store.setItem('harbor-say-all.told', 'not json');
  assert.equal(say.loadTold(store), null);
});

test('an edited message is remembered for its own button; the usual words and an emptied box are not stored', () => {
  const store = memory();
  assert.equal(say.loadText('wifi', store), say.KINDS.wifi.text);
  say.saveText('wifi', 'Stop now.', store);
  assert.equal(say.loadText('wifi', store), 'Stop now.');
  assert.equal(say.loadText('back', store), say.KINDS.back.text);
  say.saveText('wifi', '   ', store);
  assert.equal(say.loadText('wifi', store), say.KINDS.wifi.text);
  say.saveText('wifi', say.KINDS.wifi.text, store);
  assert.equal(store.held.size, 0);
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
  assert.equal(say.loadText('back', broken), say.KINDS.back.text);
  say.saveText('back', 'x', broken);
});

test('the button counts with the right singular and a thousands separator', () => {
  assert.equal(say.sendLabel(9), 'Send to 9 sessions');
  assert.equal(say.sendLabel(1), 'Send to 1 session');
  assert.equal(say.sendLabel(0), 'Send to 0 sessions');
  assert.equal(say.sendLabel(1063), 'Send to 1,063 sessions');
});

const reports = () => {
  const seen = new Map();
  return { seen, report: (key, outcome) => seen.set(key, outcome) };
};

test('sends go one at a time, in order; a refusal is named and the rest still go; nothing goes twice', async () => {
  const log = [];
  const { seen, report } = reports();
  await say.sendInTurn(['a', 'b', 'c', 'd', 'e'], {
    skip: (key) => (key === 'b' ? 'A question is open in its window' : null),
    send: async (key) => {
      log.push(`start ${key}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      log.push(`end ${key}`);
      if (key === 'c') return { ok: false, reason: 'Claude\'s prompt already has text in it' };
      if (key === 'd') throw new Error('the daemon did not answer');
      if (key === 'e') return { ok: true, cancelled: true };
      return { ok: true };
    },
    report,
    pause: () => new Promise(() => {}),
  });
  assert.deepEqual(log, ['start a', 'end a', 'start c', 'end c', 'start d', 'end d', 'start e', 'end e']);
  assert.deepEqual(Object.fromEntries(seen), {
    a: { state: 'sent' },
    b: { state: 'skipped', reason: 'A question is open in its window' },
    c: { state: 'skipped', reason: 'Claude\'s prompt already has text in it' },
    d: { state: 'skipped', reason: 'the daemon did not answer' },
    e: { state: 'skipped', reason: 'Removed from its waiting messages before it was typed' },
  });
});

test('a slow one does not hold the others, and is still reported when it answers', async () => {
  let finish;
  const started = [];
  const { seen, report } = reports();
  const run = say.sendInTurn(['slow', 'next'], {
    skip: () => null,
    send: (key) => { started.push(key); return key === 'slow' ? new Promise((resolve) => { finish = resolve; }) : { ok: true }; },
    report,
    pause: async () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(started, ['slow', 'next']);
  assert.equal(seen.get('next').state, 'sent');
  assert.equal(seen.get('slow').state, 'sending');
  finish({ ok: true });
  await run;
  assert.equal(seen.get('slow').state, 'sent');
});

test('Stop leaves the ones not yet started unsent and says so', async () => {
  let stop = false;
  const sent = [];
  const { seen, report } = reports();
  await say.sendInTurn(['a', 'b'], {
    skip: () => null, send: (key) => { sent.push(key); stop = true; return { ok: true }; }, stopped: () => stop, report,
  });
  assert.deepEqual(sent, ['a']);
  assert.deepEqual(seen.get('b'), { state: 'skipped', reason: 'Stopped before it was sent' });
});

test('a box that holds words is named in one plain line', async () => {
  const said = [];
  await say.sendInTurn(['a'], { skip: () => null, report: (key, outcome) => said.push(outcome), send: async () => ({ ok: false, reason: "Claude's prompt already has text or an attachment in it that is not this message, so Harbor typed and sent nothing" }) });
  assert.equal(said.at(-1).reason, 'Something is already typed in its box. Send or clear it there first');
});
