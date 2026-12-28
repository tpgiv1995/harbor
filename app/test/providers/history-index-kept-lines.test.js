'use strict';

// The rail's line for a session is kept beside its entry (history-index.js, 2026-12-26),
// a change inside the refresh floor is answered when the floor is up, a file that will not
// answer keeps its row, and one session is looked for by its name before everything is read.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createHistoryIndex } = require('../../src/main/providers/history-index.js');
const { createHistoryProvider } = require('../../src/main/providers/history.js');

const FLAGS = ['--all', '--with-first-prompt', '--with-cwd', '--with-path', '--with-entrypoint', '--with-meta'];
const ids = Array.from({ length: 6 }, (_, i) => `${i}1111111-2222-4333-8444-555555555555`);
const line = (text, more) => `${JSON.stringify({ type: 'user', entrypoint: 'cli', timestamp: new Date().toISOString(), cwd: 'C:\\dev\\thing', message: { role: 'user', content: [{ type: 'text', text }] }, ...more })}\n`;

function setup(t, options = {}) {
  const tmp = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-kept-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const projectsDir = path.join(tmp, 'projects');
  const cacheDir = path.join(tmp, 'cache');
  const dir = path.join(projectsDir, 'C--dev-thing');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(cacheDir);
  const fileOf = (id) => path.join(dir, `${id}.jsonl`);
  const write = (id, text, at) => { fs.writeFileSync(fileOf(id), text); if (at) fs.utimesSync(fileOf(id), new Date(at), new Date(at)); };
  ids.forEach((id, i) => write(id, line(`prompt ${i}`), Date.now() - (ids.length - i) * 60_000));
  let now = 1_000_000;
  const base = { projectsDir, cacheDir, home: tmp, refreshFloorMs: 0, now: () => now, readOnly: true };
  const index = createHistoryIndex({ ...base, ...options });
  // What an index with nothing kept answers to the same question.
  const plain = () => createHistoryIndex(base).run(['emit', ...FLAGS]).trimEnd().split('\n');
  return { tmp, dir, projectsDir, cacheDir, fileOf, write, index, plain, later: (ms) => { now += ms; } };
}

test('kept lines are the lines a fresh index makes, through a change, a title, a removal and an entrypoint', (t) => {
  const at = setup(t);
  let cursor = null;
  const ask = () => { at.later(1_000); const answer = at.index.emitDelta(FLAGS, cursor); cursor = answer.cursor; return answer; };
  assert.deepEqual(ask().changed, at.plain());
  assert.deepEqual(ask().changed, [], 'nothing changed, nothing is sent');
  fs.appendFileSync(at.fileOf(ids[2]), line('a later prompt'));
  const moved = ask();
  assert.equal(moved.changed.length, 1);
  assert.equal(moved.ids[0], ids[2]);
  assert.deepEqual(at.index.run(['emit', ...FLAGS]).trimEnd().split('\n'), at.plain());
  // A generated title is written into the entry it belongs to.
  fs.writeFileSync(path.join(at.cacheDir, 'session-titles.json'), JSON.stringify({ v: 1, titles: { [ids[4]]: 'A made title' } }));
  const named = ask();
  assert.equal(named.changed.length, 1);
  assert.match(named.changed[0], /A made title/);
  fs.rmSync(at.fileOf(ids[0]));
  assert.equal(ask().ids.length, ids.length - 1);
  assert.deepEqual(at.index.run(['emit', ...FLAGS]).trimEnd().split('\n'), at.plain());
  // The background migration fills in an entrypoint an older cache did not have.
  const entry = Object.values(at.index.refreshIndex()).find((item) => item.id === ids[3]);
  delete entry.entrypoint;
  assert.equal(ask().changed.length, 1);
  at.index.migrateEntries();
  assert.match(ask().changed[0], /\tcli\t/);
});

test('a change inside the floor is told once the floor is up, once', async (t) => {
  let told = 0;
  const at = setup(t, { refreshFloorMs: 60, now: Date.now, onStale: () => { told += 1; } });
  at.index.noteChanged([]);
  at.index.refreshIndex();
  at.index.refreshIndex();
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(told, 0, 'nothing was reported');
  at.index.refreshIndex();
  fs.appendFileSync(at.fileOf(ids[1]), line('inside the floor'));
  at.index.noteChanged([path.join('C--dev-thing', `${ids[1]}.jsonl`)]);
  const size = () => Object.values(at.index.refreshIndex()).find((item) => item.id === ids[1]).sz;
  assert.notEqual(size(), fs.statSync(at.fileOf(ids[1])).size);
  at.index.refreshIndex();
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(told, 1);
  assert.equal(size(), fs.statSync(at.fileOf(ids[1])).size);
});

test('a file or folder that will not answer keeps its rows; one that is gone does not', (t) => {
  let refuse = null;
  const guard = (name) => (target, ...rest) => {
    if (refuse && String(target).startsWith(refuse)) throw Object.assign(new Error('held'), { code: 'EPERM' });
    return fs[name](target, ...rest);
  };
  const at = setup(t, { fs: { ...fs, statSync: guard('statSync'), readdirSync: guard('readdirSync') } });
  const rows = () => { at.later(1_000); return Object.keys(at.index.refreshIndex()).length; };
  assert.equal(rows(), ids.length);
  refuse = at.fileOf(ids[1]);
  assert.equal(rows(), ids.length, 'a walk');
  at.index.noteChanged([path.join('C--dev-thing', `${ids[1]}.jsonl`)]);
  assert.equal(rows(), ids.length, 'a named file');
  refuse = at.dir;
  at.index.noteChanged(['C--dev-thing']);
  assert.equal(rows(), ids.length, 'a named folder');
  refuse = null;
  fs.rmSync(at.fileOf(ids[1]));
  assert.equal(rows(), ids.length - 1, 'it is asked again without a new event');
});

test('one session the saved index does not know is found by its name, without a walk or a write', (t) => {
  const reads = [];
  const counting = { ...fs, writeFileSync: (target, ...rest) => { reads.push(`write ${target}`); return fs.writeFileSync(target, ...rest); } };
  const at = setup(t, { fs: counting, readOnly: false, now: Date.now });
  const young = 'a1111111-2222-4333-8444-555555555555';
  at.write(young, line('started a minute ago'));
  const meta = JSON.parse(at.index.run(['meta', young]));
  assert.deepEqual([meta.id, meta.firstPrompt, meta.path], [young, 'started a minute ago', at.fileOf(young)]);
  assert.deepEqual(reads, []);
  assert.throws(() => at.index.run(['meta', 'b1111111-2222-4333-8444-555555555555']), /not found/);
});

test('a watch that dies or was never there is armed again, and everything is looked at once', async (t) => {
  const made = [];
  let present = false;
  const noted = [];
  const provider = createHistoryProvider({
    projectsPath: 'unused', debounceMs: 5, rearmMs: 20,
    historyIndex: { noteChanged: async (names) => { noted.push(names); }, close: async () => {} },
    watchFactory: () => { if (!present) throw Object.assign(new Error('no folder'), { code: 'ENOENT' }); const w = new EventEmitter(); w.close = () => {}; made.push(w); return w; },
  });
  t.after(() => provider.close());
  const errors = [];
  let changes = 0;
  provider.on('watch-error', (error) => errors.push(error.code || error.message));
  provider.on('history-changed', () => { changes += 1; });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await wait(50);
  assert.equal(made.length, 0);
  present = true;
  await wait(60);
  assert.equal(made.length, 1);
  assert.deepEqual(noted.at(-1), [null]);
  const before = changes;
  made[0].emit('error', new Error('overrun'));
  await wait(60);
  assert.equal(made.length, 2);
  assert.ok(changes > before);
  assert.ok(errors.includes('overrun'));
  provider.close();
  made[1].emit('error', new Error('after close'));
  await wait(40);
  assert.equal(made.length, 2, 'a closed provider arms nothing');
});

// 2026-12-26, the review of the list above.
test('a transcript replaced by a longer one is read from its start', (t) => {
  const at = setup(t);
  at.index.refreshIndex();
  const other = path.join(at.tmp, 'other.jsonl');
  fs.writeFileSync(other, line('another conversation altogether') + line('x'.repeat(4000)));
  fs.renameSync(other, at.fileOf(ids[1]));
  at.later(1_000);
  const prompt = () => { at.later(1_000); return Object.values(at.index.refreshIndex()).find((item) => item.id === ids[1]).first_prompt; };
  assert.equal(prompt(), 'another conversation altogether');
});

test('a title made inside the floor shows at once, and a titles file that is held keeps the titles', (t) => {
  let held = false;
  const at = setup(t, { refreshFloorMs: 10_000, fs: { ...fs, readFileSync: (target, ...rest) => {
    if (held && String(target).endsWith('session-titles.json')) throw Object.assign(new Error('held'), { code: 'EBUSY' });
    return fs.readFileSync(target, ...rest);
  } } });
  const titles = (text) => fs.writeFileSync(path.join(at.cacheDir, 'session-titles.json'), JSON.stringify({ v: 1, titles: { [ids[4]]: text } }));
  const title = () => at.index.run(['emit', ...FLAGS]).split('\n').find((row) => row.includes(ids[4]));
  assert.match(title(), /prompt 4/);
  titles('A made title');
  assert.match(title(), /A made title/, 'without waiting for the floor');
  held = true;
  titles('A later title, longer');
  assert.match(title(), /A made title/);
  held = false;
  assert.match(title(), /A later title, longer/);
});

test('a file that will not answer is asked again without an event, later each time', (t) => {
  let refuse = true;
  let told = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const at = setup(t, { onStale: () => { told += 1; } });
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (target, ...rest) => {
    if (refuse && String(target).includes(ids[1])) throw Object.assign(new Error('held'), { code: 'EBUSY' });
    return open(target, ...rest);
  });
  at.index.noteChanged([]);
  at.index.refreshIndex();
  t.mock.timers.tick(9_999);
  assert.equal(told, 0);
  t.mock.timers.tick(1);
  assert.equal(told, 1);
  at.later(20_000);
  at.index.refreshIndex();
  t.mock.timers.tick(10_000);
  assert.equal(told, 1, 'the second wait is longer');
  t.mock.timers.tick(10_000);
  assert.equal(told, 2);
  refuse = false;
  at.later(20_000);
  assert.ok(Object.values(at.index.refreshIndex()).some((item) => item.id === ids[1]));
  t.mock.timers.tick(700_000);
  assert.equal(told, 2, 'nothing is outstanding');
});

test('a save that failed is still owed when the index closes', (t) => {
  let fail = true;
  const at = setup(t, { readOnly: false, now: Date.now, log: () => {}, fs: { ...fs, renameSync: (...args) => {
    if (fail) { fail = false; throw Object.assign(new Error('held'), { code: 'EIO' }); }
    return fs.renameSync(...args);
  } } });
  at.index.refreshIndex();
  assert.equal(fs.existsSync(path.join(at.cacheDir, 'index.json')), false);
  assert.equal(at.index.flush(), true);
  assert.equal(fs.existsSync(path.join(at.cacheDir, 'index.json')), true);
  assert.equal(at.index.flush(), false, 'nothing left to save');
});

test('the app does not look through every folder for an id it does not know', (t) => {
  let scans = 0;
  const at = setup(t, { resident: true, now: Date.now, fs: { ...fs, readdirSync: (...args) => { scans += 1; return fs.readdirSync(...args); } } });
  at.index.refreshIndex();
  at.index.noteChanged([]);
  const ask = () => assert.throws(() => at.index.run(['meta', 'b1111111-2222-4333-8444-555555555555']), /not found/);
  ask();
  const before = scans;
  for (let i = 0; i < 5; i += 1) ask();
  assert.equal(scans, before);
});

test('the long wait for one held file never holds up a new change', (t) => {
  let told = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const at = setup(t, { refreshFloorMs: 3_000, onStale: () => { told += 1; } });
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (target, ...rest) => {
    if (String(target).includes(ids[1])) throw Object.assign(new Error('held'), { code: 'EBUSY' });
    return open(target, ...rest);
  });
  at.index.noteChanged([]);
  for (let i = 0; i < 5; i += 1) { at.index.refreshIndex(); at.later(200_000); t.mock.timers.tick(200_000); }
  at.index.refreshIndex(); // the next look at the held file is minutes away
  told = 0;
  at.later(1_000);
  fs.appendFileSync(at.fileOf(ids[2]), line('new'));
  at.index.noteChanged([path.join('C--dev-thing', `${ids[2]}.jsonl`)]);
  at.index.refreshIndex();
  t.mock.timers.tick(2_000);
  assert.equal(told, 1);
});

// A restore, or a move to another disk: the same sizes and times under new identities.
// Taken for other files, the start read 180 GB again before the window opened.
test('transcripts that came back from a backup are not read again', (t) => {
  const at = setup(t);
  at.index.refreshIndex();
  for (const id of ids) {
    const { mtime, ino } = fs.statSync(at.fileOf(id));
    fs.copyFileSync(at.fileOf(id), `${at.fileOf(id)}.copy`);
    fs.utimesSync(`${at.fileOf(id)}.copy`, mtime, mtime);
    fs.renameSync(`${at.fileOf(id)}.copy`, at.fileOf(id));
    assert.notEqual(fs.statSync(at.fileOf(id)).ino, ino);
  }
  const opened = t.mock.method(fs, 'openSync');
  at.later(1_000);
  assert.equal(Object.keys(at.index.refreshIndex()).length, ids.length);
  assert.equal(opened.mock.callCount(), 0);
});
