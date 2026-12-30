'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const {
  createHistoryProvider,
  parseEmitTsv,
} = require('../../src/main/providers/history.js');
const { until } = require('../support/until.js');

test('parseEmitTsv returns structured sessions, trims projects, reads first prompt and cwd', () => {
  const rows = parseEmitTsv([
    '11111111-1111-1111-1111-111111111111\t2026-07-17 01:30\tproject-one\tFirst prompt\tthe full first prompt text\t/home/you/dev/project-one',
    '22222222-2222-2222-2222-222222222222\t2026-07-16 23:00\t~\tHome task\t\t',
  ].join('\n'));
  assert.deepEqual(rows, [
    { id: '11111111-1111-1111-1111-111111111111', lastActive: '2026-07-17 01:30', project: 'project-one', title: 'First prompt', firstPrompt: 'the full first prompt text', cwd: '/home/you/dev/project-one' },
    { id: '22222222-2222-2222-2222-222222222222', lastActive: '2026-07-16 23:00', project: '~', title: 'Home task', firstPrompt: null, cwd: null },
  ]);
});

test('the rows are what the catalog knew plus what changed, newest first', async () => {
  const line = (id, title, lastMs) => [id, '2026-07-17 01:30', 'alpha', title, 'a prompt', '/x/alpha', `/x/${id}.jsonl`, 'cli', '', '1000', '1', lastMs].join('\t');
  const answers = [
    { cursor: { number: 1 }, full: true, complete: false, changed: [line('a', 'first', 30), line('b', 'second', 20), line('c', 'third', 10)], gone: [] },
    { cursor: { number: 2 }, full: false, complete: true, changed: [line('c', 'third again', 40), line('d', 'new', 25)], gone: ['b'] },
    { cursor: { number: 1 }, full: true, complete: true, changed: [line('z', 'another thread', 5)], gone: [] },
  ];
  const asked = [];
  const provider = createHistoryProvider({ catalog: { changes: async (cursor) => { asked.push(cursor); return answers.shift(); } }, watchFactory: () => ({ close() {} }) });
  const titles = async () => (await provider.listSessions()).map((row) => row.title);
  assert.equal(provider.isComplete(), false);
  assert.deepEqual(await titles(), ['first', 'second', 'third']);
  assert.equal(provider.isComplete(), false);
  assert.deepEqual(await titles(), ['third again', 'first', 'new']);
  assert.equal(provider.isComplete(), true);
  assert.deepEqual(await titles(), ['another thread']);
  assert.deepEqual(asked, [null, { number: 1 }, { number: 2 }]);
});

test('one session and its preview are asked of the catalog by id', async () => {
  const provider = createHistoryProvider({
    catalog: { meta: async (id) => ({ id, home: 'team' }), preview: async (id) => `Preview of ${id}\n` },
    watchFactory: () => ({ close() {} }),
  });
  assert.equal((await provider.sessionMeta('abc')).home, 'team');
  assert.equal(await provider.sessionPreview('abc'), 'Preview of abc\n');
});

test('the catalog is told once after a burst and can be closed', async () => {
  let watcher;
  const fakeWatcher = new EventEmitter();
  fakeWatcher.close = () => { fakeWatcher.closed = true; };
  const noted = []; // the catalog says when something came of them; the names are what goes out
  const provider = createHistoryProvider({
    catalog: { noteChanged: async (names) => { noted.push(names); }, close: async () => {} },
    debounceMs: 15,
    watchFactory: (_path, cb) => {
      watcher = fakeWatcher;
      fakeWatcher.on('change', cb);
      return fakeWatcher;
    },
  });
  watcher.emit('change');
  watcher.emit('change');
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(noted.length, 1);
  provider.close();
  assert.equal(fakeWatcher.closed, true);
});

// A TRAILING DEBOUNCE WITH A CEILING (2026-10-21 audit). Each write reset the
// 5 s timer, so a session writing about once a second froze the rail's history
// for as long as it worked: the audit drove 60 s of one-second writes through
// the real provider and got zero events. Two-sided: the busy stream refreshes
// on the ceiling, and a quiet one still settles once, after the debounce.
test('a stream of writes that never pauses still reaches the catalog within the ceiling', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  let onChange = null;
  const noted = []; // the catalog says when something came of them; the names are what goes out
  const provider = createHistoryProvider({
    catalog: { noteChanged: async (names) => { noted.push(names); }, close: async () => {} },
    watchFactory: (_path, cb) => { onChange = cb; return { close() {} }; },
    now: () => clock,
  });
  const advance = (ms) => { clock += ms; t.mock.timers.tick(ms); };

  for (let i = 0; i < 60; i += 1) { onChange(); advance(1000); }
  assert.equal(noted.length, 2, 'a minute of one-second writes refreshes on the 30 s ceiling, twice');

  onChange();
  advance(4999);
  assert.equal(noted.length, 2, 'a lone write still waits out the trailing debounce');
  advance(1);
  assert.equal(noted.length, 3);
  advance(60_000);
  assert.equal(noted.length, 3, 'and settles once, not on a timer of its own');
  provider.close();
});

test('a watch that dies or was never there is armed again, and everything is looked at once', async (t) => {
  const made = [];
  let present = false;
  const noted = [];
  const provider = createHistoryProvider({
    projectsPath: 'unused', debounceMs: 5, rearmMs: 20,
    catalog: { noteChanged: async (names) => { noted.push(names); }, close: async () => {} },
    watchFactory: () => { if (!present) throw Object.assign(new Error('no folder'), { code: 'ENOENT' }); const w = new EventEmitter(); w.close = () => {}; made.push(w); return w; },
  });
  t.after(() => provider.close());
  const errors = [];
  provider.on('watch-error', (error) => errors.push(error.code || error.message));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await wait(50);
  assert.equal(made.length, 0);
  present = true;
  await until(() => made.length && noted.length, 'the folder is watched and looked at');
  assert.equal(made.length, 1);
  assert.deepEqual(noted.at(-1), [null]);
  const before = noted.length;
  made[0].emit('error', new Error('overrun'));
  await until(() => made.length > 1 && noted.length > before, 'watched again, and everything looked at');
  assert.equal(made.length, 2);
  assert.ok(errors.includes('overrun'));
  provider.close();
  made[1].emit('error', new Error('after close'));
  await wait(40);
  assert.equal(made.length, 2, 'a closed provider arms nothing');
});
test('held names survive the debounce, an uncertain watch, overflow and a failed drain', async t => {
  const calls = [];
  const watcher = Object.assign(new EventEmitter(), { close() {} });
  let fail = false;
  const provider = createHistoryProvider({
    watchFactory: (_, cb) => { watcher.on('change', cb); return watcher; },
    debounceMs: 5, heldLimit: 2, rearmMs: 60000,
    catalog: {
      noteChanged: async () => assert.fail('the debounce escaped the hold'),
      async drain(names) { calls.push(names); if (fail) throw new Error('thread ended'); },
    },
  });
  t.after(() => provider.close());
  const report = name => watcher.emit('change', 'change', name);
  report('a');
  provider.hold();
  report('a');
  await new Promise(resolve => setTimeout(resolve, 25));
  await provider.flush();
  assert.deepEqual(calls.pop(), ['a']);
  for (const batch of [['a', null, 'b'], ['a', 'b', 'c', 'd']]) {
    batch.forEach(report);
    await provider.flush();
    assert.deepEqual(calls.pop(), [null]);
  }
  fail = true;
  report('b');
  await assert.rejects(provider.flush(), /thread ended/);
  fail = false;
  await provider.flush();
  assert.deepEqual(calls.pop(), ['b']);
  report('a');
  watcher.emit('error', new Error('lost'));
  for (let n = 0; n < 2; n++) {
    await provider.flush();
    assert.deepEqual(calls.pop(), [null], 'no rearm yet, the gap is still open');
  }
});
