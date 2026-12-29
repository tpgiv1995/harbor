'use strict';

// The catalog in its thread, through the door the app uses (history.js): the same rows in
// the same order as the list before it, told of changes without being asked, and a thread
// that dies or hangs costs neither the rows nor the quit.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createCatalogThread, lookIn } = require('../../src/main/providers/catalog-thread.js');
const { createHistoryIndex } = require('../../src/main/providers/history-index.js');
const { createHistoryProvider, parseEmitTsv } = require('../../src/main/providers/history.js');

const uuid = (n) => `${String(n).padStart(8, '0')}-1111-4222-8333-444444444444`;
const until = async (what, why) => { for (let i = 0; i < 400; i += 1) { if (await what()) return; await new Promise((resolve) => setTimeout(resolve, 10)); } assert.fail(`never: ${why}`); };

function setup(t) {
  const home = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-catalog-thread-'));
  const projectsDir = path.join(home, '.claude', 'projects');
  const cacheDir = path.join(home, '.cache');
  fs.mkdirSync(projectsDir, { recursive: true });
  const ends = [];
  t.after(async () => { for (const end of ends) await end(); fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  let clock = Date.parse('2026-12-20T10:00:00Z');
  return {
    cacheDir, projectsDir, ends,
    options: { home, projectsDir, cacheDir, profiles: [], tempDir: path.join(home, 'temp') },
    say(n, text) {
      clock += 60_000;
      const folder = path.join(projectsDir, `p${n % 3}`);
      fs.mkdirSync(folder, { recursive: true });
      const file = path.join(folder, `${uuid(n)}.jsonl`);
      fs.appendFileSync(file, `${JSON.stringify({ type: 'user', timestamp: new Date(clock).toISOString(), cwd: `C:\\dev\\p${n % 3}`, message: { role: 'user', content: text } })}\n`);
      fs.utimesSync(file, new Date(clock), new Date(clock));
      return file;
    },
    old: () => parseEmitTsv(createHistoryIndex({ projectsDir, cacheDir: path.join(home, 'old'), refreshFloorMs: 0})
      .run(['emit', '--all', '--with-first-prompt', '--with-cwd', '--with-path', '--with-entrypoint', '--with-meta'])),
  };
}

test('through the provider: the rows of the list before it, in its order, as files change', async (t) => {
  const at = setup(t);
  for (let n = 1; n <= 7; n += 1) at.say(n, `prompt ${n}\twith a tab, a \\ and 😀`);
  const provider = createHistoryProvider({ projectsPath: at.projectsDir, cacheDir: at.cacheDir, profiles: [], debounceMs: 20 });
  at.ends.push(() => provider.close());
  let told = 0;
  provider.on('history-changed', () => { told += 1; });
  let rows = await provider.listSessions();
  if (!provider.isComplete()) { await until(() => told > 0, 'it says that everything was looked at'); rows = await provider.listSessions(); }
  assert.equal(provider.isComplete(), true);
  assert.deepEqual(rows, at.old());
  for (const change of [() => at.say(3, 'moves to the top'), () => at.say(20, 'a new one'), () => fs.rmSync(path.join(at.projectsDir, 'p1', `${uuid(4)}.jsonl`)), () => fs.rmSync(path.join(at.projectsDir, 'p2'), { recursive: true })]) {
    const before = told;
    change();
    await until(() => told > before, 'it tells of the change');
    await until(async () => JSON.stringify(await provider.listSessions()) === JSON.stringify(at.old()), 'the same rows');
  }
  assert.equal((await provider.sessionMeta(uuid(3))).firstPrompt, 'prompt 3 with a tab, a \\ and 😀');
  await assert.rejects(provider.sessionMeta(uuid(99)), /not found/);
});

test('a thread that dies takes its open questions with it; the next one has every row', async (t) => {
  const at = setup(t);
  for (let n = 1; n <= 4; n += 1) at.say(n, `prompt ${n}`);
  const log = [];
  let told = 0;
  const thread = createCatalogThread({ ...at.options, onChanged: () => { told += 1; }, onLog: (line) => log.push(line) });
  at.ends.push(() => thread.close());
  await thread.changes(null); // the first question starts it
  await until(() => told > 0, 'looked at');
  const first = await thread.changes(null);
  assert.equal(first.changed.length, 4);
  const { Worker } = require('node:worker_threads');
  let target = null;
  const { postMessage } = Worker.prototype;
  Worker.prototype.postMessage = new Proxy(postMessage, { apply(real, self, args) { target = self; return Reflect.apply(real, self, args); } });
  t.after(() => { Worker.prototype.postMessage = postMessage; });
  await thread.changes(first.cursor);
  const open = thread.changes(first.cursor).catch((error) => error);
  const before = told;
  await target.terminate();
  assert.match(String((await open)?.message || 'answered in time'), /thread ended|answered in time/);
  await until(() => told > before, 'main is told to ask again');
  const again = await thread.changes(first.cursor);
  assert.deepEqual([again.full, again.changed.length], [true, 4]);
  assert.match(log.join('\n'), /thread ended/);
});

test('closing saves, frees the file, and refuses what comes later', async (t) => {
  const at = setup(t);
  at.say(1, 'one');
  let told = 0;
  const thread = createCatalogThread({ ...at.options, onChanged: () => { told += 1; } });
  await thread.changes(null); // the first question starts it
  await until(() => told > 0, 'looked at');
  await Promise.all([thread.close(), thread.close()]);
  await assert.rejects(thread.changes(null), /closed/);
  const names = fs.readdirSync(at.cacheDir);
  assert.deepEqual(names.filter((name) => /-wal|-shm/.test(name)), []);
  const next = createCatalogThread(at.options);
  at.ends.push(() => next.close());
  assert.equal((await next.changes(null)).changed.length, 1, 'known before a file is read');
});

// The patience of these two counts from the question on, the thread's own start included: a busy computer needs a second for it.
test('a thread that is caught in something is given up; one that takes long but still replies is not', async (t) => {
  const at = setup(t);
  const file = path.join(at.cacheDir, 'thread.js');
  fs.mkdirSync(at.cacheDir, { recursive: true });
  // `changes` never ends in the first thread; `preview` is slow and the thread stays awake.
  fs.writeFileSync(file, `const { parentPort } = require('node:worker_threads'); const fs = require('node:fs');
    parentPort.on('message', ({ id, method }) => {
      if (method === 'alive') { parentPort.postMessage({}); return; }
      if (method === 'preview') { setTimeout(() => parentPort.postMessage({ id, result: 'slow' }), 2500); return; }
      if (method === 'changes' && !fs.existsSync(__filename + '.seen')) { fs.writeFileSync(__filename + '.seen', ''); for (;;) { /* caught */ } }
      parentPort.postMessage({ id, result: 'fine' });
    });`);
  const log = [];
  const thread = createCatalogThread({ ...at.options, threadFile: file, stuckMs: 1000, onLog: (line) => log.push(line) });
  at.ends.push(() => thread.close());
  assert.equal(await thread.preview('x'), 'slow');
  assert.deepEqual(log, []);
  await assert.rejects(Promise.all([thread.changes(null), thread.meta('x')]), /it said nothing/);
  assert.equal(await thread.changes(null), 'fine', 'another one answers');
  assert.equal(log.length, 1);
});

test('a thread that replies and never answers is given up as well', async (t) => {
  const at = setup(t);
  const file = path.join(at.cacheDir, 'thread.js');
  fs.mkdirSync(at.cacheDir, { recursive: true });
  fs.writeFileSync(file, `const { parentPort } = require('node:worker_threads');
    parentPort.on('message', ({ id, method }) => { if (method === 'alive') parentPort.postMessage({}); else if (method !== 'changes') parentPort.postMessage({ id, result: 'fine' }); });`);
  const thread = createCatalogThread({ ...at.options, threadFile: file, stuckMs: 500, onLog() {} });
  at.ends.push(() => thread.close());
  const first = thread.changes(null);
  assert.equal(await thread.meta('x'), 'fine');
  await assert.rejects(first, /was not answered/);
});

// A Codex folder that takes its time kept the first message to a new Claude conversation
// waiting for five seconds, and then refused it.
test('only the files of the program that runs are asked; without knowing it, all of them', async () => {
  const asked = [];
  const catalog = { look: (ids) => { asked.push(['claude', ids]); return Object.fromEntries(ids.map((id) => [id, { state: id === 'a' ? 'known' : 'absent' }])); } };
  const others = { lookAt: async (ids) => { asked.push(['others', ids]); return Object.fromEntries(ids.map((id) => [id, { state: 'unknown' }])); } };
  const states = (answer) => Object.fromEntries(Object.entries(answer).map(([id, { state }]) => [id, state]));
  assert.deepEqual(states(await lookIn(catalog, others, ['a', 'new', 'c'], {}, { programs: { new: 'claude', c: 'codex' } })), { a: 'known', new: 'absent', c: 'unknown' });
  assert.deepEqual(asked, [['claude', ['a', 'new']], ['others', ['c']], ['claude', ['a', 'new']]], 'Claude\'s once more: the others may have taken their time');
  assert.deepEqual(states(await lookIn(catalog, others, ['new'], {})), { new: 'unknown' });
  assert.deepEqual(states(await lookIn(catalog, null, ['new'], {}, { programs: { new: 'codex' } })), { new: 'absent' });
});
