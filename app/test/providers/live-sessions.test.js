'use strict';
// What live Claude sessions are doing, from the CLI's own status files. Synthetic
// files in the shape Claude Code 2.1.321 writes; no real session is read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createLiveSessions, parseLiveSession } = require('../../src/main/providers/live-sessions.js');
const { mergeSidebarModel } = require('../../src/shared/sidebar-model.cjs');
const { runStateCue } = require('../../src/shared/session-run-state.cjs');
const { railStatus } = require('../../src/renderer/sidebar/rail-status.cjs');

const NOW = 1_760_000_000_000;
const file = (pid, sessionId, status, extra = {}) => ({ pid, sessionId, entrypoint: 'cli', kind: 'interactive', status, updatedAt: NOW, statusUpdatedAt: NOW, ...extra });

function setup(t, homes = ['a']) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-live-sessions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folders = homes.map((home) => {
    const sessions = path.join(dir, home, 'sessions');
    fs.mkdirSync(sessions, { recursive: true });
    return sessions;
  });
  const watched = new Map();
  const changes = [];
  const dead = new Set();
  const live = createLiveSessions({
    homes: homes.map((home) => path.join(dir, home)),
    debounceMs: 1,
    now: () => NOW + 1000,
    isAlive: (pid) => !dead.has(pid),
    watch: (folder, _options, listener) => { watched.set(folder, listener); return { on() {}, close: () => watched.delete(folder) }; },
    onChange: (ids) => changes.push(ids),
  });
  t.after(() => live.close());
  const put = (folder, entry) => {
    const name = `${entry.pid}.json`;
    fs.writeFileSync(path.join(folder, name), JSON.stringify(entry));
    watched.get(folder)?.('change', name);
  };
  const settled = async (count) => {
    for (let n = 0; n < 400 && changes.length < count; n += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(changes.length, count, JSON.stringify(changes));
  };
  return { dir, folders, live, watched, changes, dead, put, settled };
}

test('a status file is read for what it says, and anything else is nothing', () => {
  const parse = (value) => parseLiveSession(typeof value === 'string' ? value : JSON.stringify(value));
  assert.deepEqual(parse(file(12, 's', 'waiting', { waitingFor: 'permission prompt' })),
    { pid: 12, sessionId: 's', entrypoint: 'cli', status: 'blocked', waitingFor: 'permission prompt', updatedAt: NOW });
  assert.equal(parse(file(12, 's', 'busy', { waitingFor: 'old' })).waitingFor, null);
  assert.deepEqual(['busy', 'shell', 'idle'].map((status) => parse(file(12, 's', status)).status), ['working', 'idle', 'idle']);
  for (const value of ['', '{', 'null', '[]', file(12, 's', 'dreaming'), file('12', 's', 'busy'), file(1, 's', 'busy'), file(12, '', 'busy')]) {
    assert.equal(parse(value), null, JSON.stringify(value));
  }
});

test('sessions already running are listed, a change is told once, and a dead process says nothing', async (t) => {
  const { folders: [sessions], live, changes, dead, put, settled } = setup(t);
  put(sessions, file(11, 'one', 'busy'));
  fs.writeFileSync(path.join(sessions, '11.abc.key'), 'not a status file');
  await live.start();
  await settled(1);
  assert.deepEqual([changes[0], live.get('one').status], [['one'], 'working']);
  put(sessions, file(11, 'one', 'busy', { updatedAt: NOW + 5 })); // rewritten, nothing new
  put(sessions, file(12, 'two', 'waiting', { waitingFor: 'input needed' }));
  await settled(2);
  assert.deepEqual([changes[1], live.get('two').waitingFor], [['two'], 'input needed']);
  // /clear: the same process now holds another session.
  put(sessions, file(11, 'three', 'idle'));
  await settled(3);
  assert.deepEqual([changes[2].sort(), live.get('one'), live.get('three').status], [['one', 'three'], null, 'idle']);
  assert.deepEqual(live.get('three').held, ['one'], 'and says which it held before');
  dead.add(12);
  assert.equal(live.get('two'), null, 'its file outlived it');
  put(sessions, file(13, 'four', 'idle', { updatedAt: NOW - 3 * 24 * 3600_000 }));
  await settled(4);
  assert.equal(live.get('four'), null, 'a file nobody touched for days is not believed');
});

test('homes that share one folder are watched once, and the newest file speaks for a session in two', async (t) => {
  const { dir, folders, live, put, settled } = setup(t, ['a', 'b']);
  fs.mkdirSync(path.join(dir, 'c'));
  fs.symlinkSync(folders[0], path.join(dir, 'c', 'sessions'), 'junction');
  const seen = [];
  const shared = createLiveSessions({
    homes: ['a', 'c', 'missing'].map((home) => path.join(dir, home)),
    watch: (folder) => { seen.push(folder); return { close() {} }; },
  });
  await shared.start();
  assert.deepEqual(seen, [folders[0]]);
  shared.close();
  await live.start();
  put(folders[0], file(21, 'moved', 'idle', { updatedAt: NOW - 10 }));
  put(folders[1], file(22, 'moved', 'busy'));
  await settled(1);
  assert.equal(live.get('moved').status, 'working');
});

test('the rail says what a session outside Harbor is doing, and a pane here speaks for itself', () => {
  const row = { id: 's', title: 'T', project: 'p', cwd: '/w', lastActive: new Date(NOW).toISOString() };
  const lightOf = (outside, livePanes = []) => {
    const model = mergeSidebarModel({ historySessions: [row], livePanes, outsideStatus: () => outside, now: NOW });
    const session = model.projects.flatMap((project) => project.sessions)[0];
    return { session, light: railStatus({ runState: runStateCue(session, undefined, undefined, NOW) }) };
  };
  assert.equal(lightOf(null).light.label, 'Not running');
  assert.deepEqual(lightOf({ status: 'working', waitingFor: null }).light, { kind: 'running', label: 'Working in a window outside Harbor', detail: null, unseen: false });
  assert.deepEqual(lightOf({ status: 'blocked', waitingFor: 'permission prompt' }).light, { kind: 'blocked', label: 'Waiting on your answer in a window outside Harbor', detail: null, unseen: false });
  assert.equal(lightOf({ status: 'idle', waitingFor: null }).light.label, 'Ready in a window outside Harbor');
  const pane = { pane_id: 'p1', workspace_id: 'w', agent: 'claude', agent_session: { kind: 'id', value: 's' }, cwd: '/w' };
  const { session, light } = lightOf({ status: 'blocked', waitingFor: null }, [pane]);
  assert.deepEqual([session.outside, light.kind], [null, 'ready']);
});

test('a session in a pane here that stopped on a dialog needs an answer, on every device', () => {
  const { runStateCue } = require('../../src/shared/session-run-state.cjs');
  assert.equal(runStateCue({ isLive: true, waits: true }, undefined, undefined).kind, 'blocked');
  assert.equal(runStateCue({ isLive: true, waits: true }, undefined, { working: true }).kind, 'blocked');
  assert.equal(runStateCue({ isLive: true, waits: false }, undefined, { working: true }).kind, 'running');
});

const until = async (check) => {
  for (let n = 0; n < 400 && !check(); n += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  return check();
};

test('a home whose first session starts after launch is followed from that moment', async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-live-first-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'new-home');
  fs.mkdirSync(home);
  const watched = new Map();
  const live = createLiveSessions({
    homes: [home], debounceMs: 1, now: () => NOW + 1000, isAlive: () => true,
    watch: (folder, _options, listener) => { watched.set(folder, listener); return { on() {}, close: () => watched.delete(folder) }; },
  });
  t.after(() => live.close());
  await live.start();
  assert.deepEqual([...watched.keys()], [home], 'the home is watched until the folder is made');
  watched.get(home)('change', 'history.jsonl');
  const sessions = path.join(home, 'sessions');
  fs.mkdirSync(sessions);
  fs.writeFileSync(path.join(sessions, '31.json'), JSON.stringify(file(31, 'first', 'busy')));
  watched.get(home)('rename', 'sessions');
  assert.ok(await until(() => live.get('first')?.status === 'working'));
  assert.deepEqual([...watched.keys()], [sessions], 'and then only the folder');
});

test('a slow earlier read never replaces a newer status', async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-live-order-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sessions = path.join(dir, 'a', 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const target = path.join(sessions, '41.json');
  fs.writeFileSync(target, JSON.stringify(file(41, 'one', 'busy')));
  const reads = [];
  let listener = null;
  const live = createLiveSessions({
    homes: [path.join(dir, 'a')], debounceMs: 1, now: () => NOW + 1000, isAlive: () => true,
    watch: (_folder, _options, fn) => { listener = fn; return { on() {}, close() {} }; },
    readFile: (name) => new Promise((resolve) => { const text = fs.readFileSync(name, 'utf8'); reads.push(() => resolve(text)); }),
  });
  t.after(() => live.close());
  await live.start();
  assert.ok(await until(() => reads.length === 1));
  fs.writeFileSync(target, JSON.stringify(file(41, 'one', 'waiting')));
  listener('change', '41.json');
  await new Promise((resolve) => setTimeout(resolve, 40));
  // Whatever is pending is answered newest first: the order that used to lose.
  for (let n = 0; n < 5; n += 1) {
    while (reads.length) reads.pop()();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(live.get('one')?.status, 'blocked');
});

test('a file caught half written keeps what it last said, and a removed one says nothing', async (t) => {
  const { folders: [sessions], live, watched, changes, put, settled } = setup(t);
  put(sessions, file(51, 'one', 'busy'));
  await live.start();
  await settled(1);
  fs.writeFileSync(path.join(sessions, '51.json'), '{"pid":51,"sessi');
  watched.get(sessions)('change', '51.json');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(live.get('one')?.status, 'working');
  assert.equal(changes.length, 1);
  fs.rmSync(path.join(sessions, '51.json'));
  watched.get(sessions)('rename', '51.json');
  await settled(2);
  assert.equal(live.get('one'), null);
});
