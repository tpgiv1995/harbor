'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { groupJobs, trayHeadline, filtersFor, filterGroups } = require('../../src/renderer/stage/background-jobs.cjs');

const MIN = 60_000;
const HOUR = 60 * MIN;
// Built from local parts, so "7:40 PM" reads the same in every time zone.
const NOW = new Date(2026, 11, 25, 19, 0, 0).getTime();

const job = (id, agoMs, extra = {}) => ({ id, kind: 'command', description: `Job ${id}`, startedMs: NOW - agoMs, lastSignalMs: NOW - agoMs, dueMs: null, ...extra });
const session = (id, jobs, extra = {}) => ({
  id, project: 'demo', title: `Session ${id}`, isLive: true, working: false,
  background: { outstanding: jobs, lastTurnEndMs: NOW - MIN, lastSignalMs: NOW - MIN },
  ...extra,
});
const quietFor = (ms, jobs, extra) => session('q', jobs, { background: { outstanding: jobs, lastTurnEndMs: NOW - ms, lastSignalMs: NOW - ms }, ...extra });
const build = (...sessions) => groupJobs(sessions, { now: NOW });
const only = (model) => model.groups[0].jobs[0];

test('one running job says what it is, how long, and nothing it does not know', () => {
  const model = build(session('a', [job('1', 14 * MIN, { description: 'Run the rail tests' })]));
  assert.equal(model.count, 1);
  assert.equal(model.forgotten, 0);
  const [group] = model.groups;
  assert.deepEqual([group.id, group.project, group.title, group.state, group.canAsk], ['a', 'demo', 'Session a', 'idle', true]);
  const row = only(model);
  assert.deepEqual(
    [row.id, row.kind, row.icon, row.name, row.since, row.sinceText, row.meta, row.note, row.state],
    ['1', 'command', 'command', 'Run the rail tests', NOW - 14 * MIN, '14 min', 'Command, 14 min', '', 'running'],
  );
});

test('sessions with no background, nothing outstanding, or no rows at all give an empty tray', () => {
  for (const sessions of [undefined, null, [], [{ id: 'a', isLive: true }], [session('a', [])], [{ id: 'b', background: {} }]]) {
    assert.deepEqual(groupJobs(sessions, { now: NOW }), { count: 0, forgotten: 0, groups: [] });
  }
  assert.deepEqual(trayHeadline(build()), { main: 'Nothing is running in the background.', aside: '' });
});

test('a recurring schedule is inventory, not something running', () => {
  assert.equal(build(session('a', [job('1', MIN, { kind: 'cron', blocking: false })])).count, 0);
});

test('a job of a session that is not live is forgotten, however young, and cannot be asked', () => {
  const model = build(session('a', [job('1', 2 * MIN)], { isLive: false }));
  assert.equal(model.groups[0].state, 'ended');
  assert.equal(model.groups[0].canAsk, false);
  assert.deepEqual([only(model).state, only(model).note], ['forgotten', 'Its session has ended']);
  assert.equal(model.forgotten, 1);
});

test('a live session that cannot be written to keeps its jobs and loses the ask button', () => {
  const model = build(session('a', [job('1', 2 * MIN)], { canAsk: false }));
  assert.equal(model.groups[0].canAsk, false);
  assert.equal(only(model).state, 'running');
});

test('old is forgotten only past 6 hours AND a session quiet for 2', () => {
  const state = (age, quiet, extra) => only(build(quietFor(quiet, [job('1', age)], extra))).state;
  assert.equal(state(6 * HOUR + MIN, 2 * HOUR), 'forgotten');
  assert.equal(state(6 * HOUR, 3 * HOUR), 'running', 'exactly 6 hours is not more than 6');
  assert.equal(state(9 * HOUR, 2 * HOUR - MIN), 'running', 'the session still does things');
  assert.equal(state(5 * HOUR, 5 * HOUR), 'running', 'quiet but not old');
  assert.equal(state(9 * HOUR, 5 * HOUR, { working: true }), 'running', 'a turn is running now');
  assert.equal(only(build(quietFor(3 * HOUR + 10 * MIN, [job('1', 9 * HOUR)]))).note, 'Its session has done nothing for 3 h 10 min');
});

test('the latest of the three session clocks counts, and no clock at all accuses nothing', () => {
  const jobs = [job('1', 9 * HOUR)];
  const clocks = (background) => only(build(session('a', jobs, { background: { outstanding: jobs, ...background } }))).state;
  assert.equal(clocks({ lastSignalMs: NOW - 5 * HOUR, lastTurnEndMs: NOW - MIN }), 'running');
  assert.equal(clocks({ lastSignalMs: NOW - 5 * HOUR, lastInTurnMs: NOW - MIN }), 'running');
  assert.equal(clocks({ lastSignalMs: NOW - 5 * HOUR }), 'forgotten');
  assert.equal(clocks({}), 'running');
});

test('a wakeup says when it wakes, or that the time has passed or is not known', () => {
  const at = (h, m) => new Date(2026, 11, 25, h, m, 0).getTime();
  const wake = (dueMs) => only(build(session('a', [job('1', 3 * MIN, { kind: 'wakeup', dueMs })])));
  assert.deepEqual([wake(at(19, 40)).state, wake(at(19, 40)).note, wake(at(19, 40)).meta], ['due', 'Wakes at 7:40 PM', 'Wakeup, 3 min']);
  assert.equal(wake(at(18, 50)).note, 'Was due at 6:50 PM');
  assert.deepEqual([wake(null).state, wake(null).note], ['running', 'Wake time not known']);
});

test('a wakeup whose session ended is forgotten, not due', () => {
  const row = only(build(session('a', [job('1', MIN, { kind: 'wakeup', dueMs: NOW + HOUR })], { isLive: false })));
  assert.deepEqual([row.state, row.note], ['forgotten', 'Its session has ended']);
});

test('agents and commands that dispatched one are helpers', () => {
  const [a, d] = build(session('a', [job('1', 2 * MIN, { kind: 'agent' }), job('2', MIN, { delegated: true })])).groups[0].jobs;
  assert.deepEqual([a.state, a.icon, a.meta], ['helper', 'helper', 'Helper, 2 min']);
  assert.deepEqual([d.state, d.icon, d.meta], ['helper', 'helper', 'Helper, 1 min']);
});

test('a job with no description of its own is named by its kind', () => {
  // The tracker writes the tool's name when the launch had no description.
  const cases = [
    ['command', 'Bash', 'A command'], ['command', 'PowerShell', 'A command'], ['command', '', 'A command'], ['bash', '  ', 'A command'],
    ['monitor', 'Monitor', 'A watcher'], ['agent', 'Agent', 'A helper'], ['agent', 'Task', 'A helper'], ['workflow', 'Workflow', 'A workflow'],
    ['wakeup', 'ScheduleWakeup', 'A wakeup'], ['wakeup', '<<autonomous-loop-dynamic>>', 'A wakeup'],
    ['mcp', 'mcp__chrome__browser_resize', 'A call to chrome'], ['teleport', undefined, 'A job'],
  ];
  for (const [kind, description, name] of cases) {
    assert.equal(only(build(session('a', [job('1', MIN, { kind, description })]))).name, name, `${kind} ${description}`);
  }
  assert.equal(only(build(session('a', [job('1', MIN, { description: 'Watch\n  the   build' })]))).name, 'Watch the build');
});

test('a start time that is missing is said, not guessed', () => {
  const row = only(build(session('a', [job('1', 0, { startedMs: 0, kind: 'teleport' })])));
  assert.deepEqual([row.since, row.sinceText, row.meta, row.share, row.state, row.icon], [null, '', 'Job, start time not known', null, 'running', 'job']);
});

test('lengths of time are written to the minute', () => {
  const text = (ago) => only(build(session('a', [job('1', ago)]))).sinceText;
  assert.equal(text(20_000), 'under 1 min');
  assert.equal(text(14 * MIN + 59_000), '14 min');
  assert.equal(text(2 * HOUR + 5 * MIN), '2 h 05 min');
  assert.equal(text(3 * 24 * HOUR + HOUR), '3 days');
});

test('the same description twice in a session is one row, and still two jobs', () => {
  const model = build(session('a', [job('1', 2 * MIN, { description: 'Run tests' }), job('2', 30 * MIN, { description: 'Run tests' })]), session('b', [job('3', MIN, { description: 'Run tests' })]));
  assert.equal(model.count, 3);
  assert.equal(model.groups[1].jobs.length, 1);
  const row = model.groups[1].jobs[0];
  assert.deepEqual([row.id, row.ids, row.times, row.sinceText, row.meta], ['2', ['2', '1'], 2, '30 min', 'Command, 30 min, 2 of these']);
});

test('nameless jobs, other kinds and jobs in another state are never folded together', () => {
  const rows = (jobs) => build(quietFor(3 * HOUR, jobs)).groups[0].jobs.length;
  assert.equal(rows([job('1', MIN, { description: 'Bash' }), job('2', MIN, { description: 'Bash' })]), 2);
  assert.equal(rows([job('1', MIN, { description: 'x' }), job('2', MIN, { description: 'x', kind: 'monitor' })]), 2);
  assert.equal(rows([job('1', MIN, { description: 'x' }), job('2', 9 * HOUR, { description: 'x' })]), 2, 'one of them looks forgotten');
});

test('groups with something forgotten come first, then the newest; inside a group the oldest first', () => {
  const model = build(
    session('old', [job('1', 5 * HOUR)]),
    session('new', [job('2', 40 * MIN), job('3', MIN), job('4', 2 * HOUR), job('9', 0, { startedMs: 0 })]),
    session('gone', [job('5', 8 * HOUR)], { isLive: false }),
  );
  assert.deepEqual(model.groups.map((g) => g.id), ['gone', 'new', 'old']);
  assert.deepEqual(model.groups[1].jobs.map((j) => j.id), ['4', '2', '3', '9']);
});

test('one shared scale: the longest job fills the bar', () => {
  const model = build(session('a', [job('1', HOUR)]), session('b', [job('2', 4 * HOUR)]));
  const share = Object.fromEntries(model.groups.flatMap((g) => g.jobs).map((j) => [j.id, j.share]));
  assert.deepEqual(share, { 1: 0.25, 2: 1 });
});

test('a working session is said to be working', () => {
  assert.equal(build(session('a', [job('1', MIN)], { working: true })).groups[0].state, 'working');
});

test('the headline counts jobs and says how many look forgotten', () => {
  const ended = (n) => session('e', Array.from({ length: n }, (_, i) => job(`e${i}`, MIN)), { isLive: false });
  assert.deepEqual(trayHeadline(build(session('a', [job('1', MIN)]))), { main: '1 running in the background', aside: '' });
  assert.deepEqual(trayHeadline(build(ended(1))), { main: '1 running in the background', aside: '1 looks forgotten' });
  assert.deepEqual(trayHeadline(build(ended(2), session('a', [job('1', MIN)]))), { main: '3 running in the background', aside: '2 look forgotten' });
});

const many = (n) => Array.from({ length: n }, (_, i) => job(`c${i}`, (i + 1) * MIN));

test('a filter appears only past 12 jobs, with only the choices that would show something', () => {
  assert.deepEqual(filtersFor(build(session('a', many(12)))), []);
  assert.deepEqual(filtersFor(build(session('a', many(13)))).map((f) => f.label), ['All', 'Commands']);
  const mixed = build(
    session('a', [...many(10), job('h', MIN, { kind: 'agent' }), job('w', MIN, { kind: 'monitor' })]),
    session('b', [job('d', MIN, { delegated: true })], { isLive: false }),
  );
  assert.deepEqual(filtersFor(mixed).map((f) => [f.key, f.label]), [['all', 'All'], ['forgotten', 'Forgotten'], ['commands', 'Commands'], ['helpers', 'Helpers'], ['watchers', 'Watchers']]);
});

test('a filter keeps matching rows, drops empty groups, and a choice that matches nothing shows all', () => {
  const model = build(session('a', [job('h', MIN, { kind: 'agent' }), job('c', 2 * MIN)]), session('b', [job('w', MIN, { kind: 'wakeup', dueMs: NOW + HOUR })]));
  const ids = (key) => filterGroups(model, key).flatMap((g) => g.jobs.map((j) => j.id)).sort();
  assert.deepEqual(ids('helpers'), ['h']);
  assert.deepEqual(ids('commands'), ['c']);
  assert.deepEqual(ids('watchers'), ['w']);
  assert.equal(filterGroups(model, 'helpers').length, 1);
  assert.deepEqual(ids('all'), ['c', 'h', 'w']);
  assert.deepEqual(ids('forgotten'), ['c', 'h', 'w'], 'the last forgotten job finished while the filter was on');
});

test('the request to stop names the job so the agent can find it', () => {
  const [one] = build(session('a', [job('b1', 14 * MIN, { description: 'Run the tests' })])).groups[0].jobs;
  assert.equal(one.ask, 'Please stop this background command: "Run the tests" (id b1, running 14 min).');
  const [two] = build(session('a', [job('b1', MIN, { description: 'x' }), job('b2', 2 * MIN, { description: 'x' })])).groups[0].jobs;
  assert.equal(two.ask, 'Please stop these 2 background commands: "x" (ids b2, b1).');
  const [wake] = build(session('a', [job('wakeup:t1', MIN, { kind: 'wakeup', description: '/loop check', dueMs: NOW + HOUR })])).groups[0].jobs;
  assert.equal(wake.ask, 'Please cancel this scheduled wakeup: "/loop check".');
});
