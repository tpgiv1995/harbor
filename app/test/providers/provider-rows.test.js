'use strict';

// The Codex, Cursor and Gemini sessions out of the catalog's thread (provider-rows.js):
// saved rows first, only what changed after that, and every row that changes while its
// own file does not (CATALOG.md, "What changes a row while its transcript does not").

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createProviderHistory, mungeCwd } = require('../../src/main/providers/provider-history.js');
const { createHistoryProvider } = require('../../src/main/providers/history.js');
const { createProviderHistoryClient, createProviderRows, rowsOfFacts } = require('../../src/main/providers/provider-rows.js');

const uuid = (n) => `${String(n).padStart(8, '0')}-1111-4222-8333-444444444444`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, why) => { for (let i = 0; i < 500; i += 1) { if (await what()) return; await wait(10); } assert.fail(`never: ${why}`); };

function stores(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-provider-rows-'));
  const ends = [];
  t.after(async () => { for (const end of ends) await end(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const write = (file, lines, when) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`); if (when) fs.utimesSync(file, when, when); return file; };
  const at = {
    dir, ends,
    options: { codexRoots: ['one', 'two'].map((name) => ({ root: path.join(dir, name, 'sessions'), profileId: name, configHome: path.join(dir, name) })), cursorRoot: path.join(dir, 'cursor'), geminiRoots: [path.join(dir, 'gemini')], metadataFile: path.join(dir, 'links.json') },
    codex: (n, prompt, home = 'one', source = 'cli') => write(path.join(dir, home, 'sessions', '2026', '12', '26', `rollout-2026-12-26T10-00-00-${uuid(n)}.jsonl`),
      [{ type: 'session_meta', payload: { id: uuid(n), cwd: 'C:\\dev\\thing', source } }, { type: 'event_msg', payload: { type: 'user_message', message: prompt } }]),
    cursor: (n, prompt, cwd) => write(path.join(dir, 'cursor', mungeCwd(cwd), 'agent-transcripts', uuid(n), `${uuid(n)}.jsonl`), [{ role: 'user', message: { content: [{ type: 'text', text: prompt }] } }]),
    gemini: (n, prompt, when) => write(path.join(dir, 'gemini', 'brain', uuid(n), '.system_generated', 'logs', 'transcript_full.jsonl'),
      [{ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-26T10:00:00Z', content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>` }], when),
    app(more) {
      const history = createHistoryProvider({ projectsPath: path.join(dir, 'claude'), cacheDir: path.join(dir, 'cache'), profiles: [], debounceMs: 20, providers: { ...at.options, debounceMs: 20, ...more } });
      ends.push(() => history.close());
      const app = { history, others: history.providerHistory, told: 0, end: () => history.close() };
      history.on('history-changed', () => { app.told += 1; });
      return app;
    },
    // What the code answers when it walks everything itself.
    async walked(knownCwds = []) {
      const list = createProviderHistory({ ...at.options, projectLabelForCwd: (cwd) => require('../../src/shared/project-label.cjs').projectLabelForCwd(cwd) });
      try { return await list.listSessions({ knownCwds }); } finally { list.close(); }
    },
  };
  fs.mkdirSync(path.join(dir, 'claude'));
  return at;
}

test('the rows, their order and their details are what a walk of everything gives, as files change', async (t) => {
  const at = stores(t);
  for (let n = 1; n <= 4; n += 1) at.codex(n, `job ${n}`, n % 2 ? 'one' : 'two', n === 3 ? { subagent: { thread_spawn: { parent_thread_id: uuid(1), agent_nickname: 'Pebble' } } } : 'cli');
  at.cursor(5, 'a cursor chat', 'C:\\dev\\known');
  at.gemini(6, 'an old headless run', new Date('2026-12-01'));
  fs.writeFileSync(path.join(at.dir, 'one', 'session_index.jsonl'), `${JSON.stringify({ id: uuid(1), thread_name: 'Named by me' })}\n`);
  const app = at.app();
  const same = async () => JSON.stringify(await app.others.listSessions({ knownCwds: ['C:\\dev\\known'] })) === JSON.stringify(await at.walked(['C:\\dev\\known']));
  await until(async () => { await app.others.listSessions({ knownCwds: ['C:\\dev\\known'] }); return app.others.isComplete(); }, 'everything was looked at');
  await until(same, 'the same rows');
  const rows = await app.others.listSessions();
  assert.deepEqual(rows.map((row) => row.provider), ['codex', 'codex', 'codex', 'codex', 'cursor', 'gemini']);
  assert.equal(rows.find((row) => row.id === uuid(1)).title, 'Named by me');
  for (const change of [() => at.codex(7, 'a new one', 'two'), () => fs.rmSync(at.codex(2, 'x', 'two')), () => at.codex(4, 'another opening', 'two'),
    () => fs.appendFileSync(path.join(at.dir, 'one', 'session_index.jsonl'), `${JSON.stringify({ id: uuid(1), thread_name: 'Named again' })}\n`)]) {
    const before = app.told;
    change();
    await until(() => app.told > before, 'it tells of the change');
    await until(same, 'the same rows again');
  }
  const meta = app.others.metaFor(uuid(7));
  assert.deepEqual([meta.provider, meta.profileId, meta.cwd], ['codex', 'two', 'C:\\dev\\thing']);
  const [log] = app.others.codexLogs().filter((entry) => entry.sessionId === uuid(7));
  const stat = fs.statSync(log.file);
  assert.deepEqual([log.size, log.mtimeMs], [stat.size, stat.mtimeMs]);
});

test('the next start answers before it has asked one file, and finds out what happened meanwhile', async (t) => {
  const at = stores(t);
  at.codex(1, 'first');
  const gone = at.codex(2, 'second', 'two');
  const one = at.app();
  await until(async () => (await one.others.listSessions()).length === 2 && one.others.isComplete(), 'both');
  await one.end();
  fs.rmSync(gone);
  at.codex(3, 'third');
  const two = at.app();
  const saved = await two.others.listSessions();
  assert.deepEqual([saved.map((row) => row.title), two.others.isComplete()], [['first', 'second'], false]);
  await until(() => two.told > 0, 'it says there is more');
  await until(async () => JSON.stringify((await two.others.listSessions()).map((row) => row.title)) === '["first","third"]', 'what is there now');
  assert.equal(two.others.isComplete(), true);
});

test('a Gemini run that just ended leaves the rail when its grace is over, with no event', async (t) => {
  const at = stores(t);
  at.gemini(1, 'a headless run', new Date(Date.now() - 19_200));
  const app = at.app();
  await until(async () => { await app.others.listSessions(); return app.others.isComplete(); }, 'looked at');
  assert.equal((await app.others.listSessions())[0].headless, false, 'it may be one somebody just typed into');
  const before = app.told;
  await until(() => app.told > before, 'it is worked out again by itself');
  assert.equal((await app.others.listSessions())[0].headless, true);
});

test('a Cursor chat gets its folder when another session or a pane names it', async (t) => {
  const at = stores(t);
  at.cursor(1, 'in a folder a pane has', 'C:\\dev\\from-pane');
  at.cursor(2, 'in a folder a Claude session has', 'C:\\dev\\from-claude');
  fs.mkdirSync(path.join(at.dir, 'claude', 'p'));
  fs.writeFileSync(path.join(at.dir, 'claude', 'p', `${uuid(9)}.jsonl`), `${JSON.stringify({ type: 'user', cwd: 'C:\\dev\\from-claude', timestamp: '2026-12-26T10:00:00Z', message: { role: 'user', content: 'x' } })}\n`);
  const app = at.app();
  const cwds = async (panes) => Object.fromEntries((await app.others.listSessions({ knownCwds: panes })).map((row) => [row.id, row.cwd]));
  await until(async () => (await app.history.listSessions()).length === 1 && Object.keys(await cwds([])).length === 2 && app.others.isComplete(), 'all there');
  await until(async () => (await cwds([]))[uuid(2)] === 'C:\\dev\\from-claude', 'told by the session');
  assert.equal((await cwds([]))[uuid(1)], null, 'honestly unknown');
  await until(async () => (await cwds(['C:\\dev\\from-pane']))[uuid(1)] === 'C:\\dev\\from-pane', 'told by the pane');
  const row = (await app.others.listSessions()).find((item) => item.id === uuid(1));
  assert.match(row.project, /from-pane/, 'and it is grouped there');
  await until(async () => (await cwds([]))[uuid(1)] === null, 'and not when no pane is there any more');
  at.cursor(3, 'in a folder only a Codex session has', 'C:\\dev\\thing');
  at.codex(4, 'a Codex session');
  await until(async () => (await cwds([]))[uuid(3)] === 'C:\\dev\\thing', 'told by a Codex session');
});

test('a copy of a Codex session that changed behind another comes back as it is, not as it was', async (t) => {
  const at = stores(t);
  const active = at.codex(1, 'typed by hand');
  const archived = path.join(at.dir, 'one', 'archived_sessions', path.basename(active));
  fs.mkdirSync(path.dirname(archived), { recursive: true });
  const app = at.app();
  const kind = async () => (await app.others.listSessions()).map((row) => row.lineage?.kind || 'cli').join();
  fs.renameSync(active, archived);
  await until(async () => { await kind(); return app.others.isComplete() && await kind() === 'cli'; }, 'the archived one');
  fs.copyFileSync(archived, active);
  await until(async () => (await app.others.listSessions()).every((row) => !row.archived), 'the dated one counts');
  fs.writeFileSync(archived, fs.readFileSync(archived, 'utf8').replace('"source":"cli"', '"source":"exec"').replace('typed by hand', 'run by a program'));
  await wait(150); // the change is reported, and a listing passes it by
  await app.others.listSessions();
  fs.rmSync(active);
  await until(async () => (await app.others.listSessions())[0]?.archived, 'the archived one again');
  const [row] = await app.others.listSessions();
  assert.deepEqual([row.lineage?.kind, row.title], ['exec', 'run by a program']);
});

test('names and links that would not be read for a moment stay, and are asked again', async (t) => {
  const at = stores(t);
  at.codex(1, 'first');
  const index = path.join(at.dir, 'one', 'session_index.jsonl');
  const name = (title) => fs.writeFileSync(index, `${JSON.stringify({ id: uuid(1), thread_name: title })}\n`);
  name('Named by me');
  const list = createProviderHistory({ ...at.options, debounceMs: 10 });
  t.after(() => list.close());
  const title = async () => (await list.listSessions())[0].title;
  assert.equal(await title(), 'Named by me');
  name('Named again by me');
  const { readFile } = fs.promises;
  t.mock.method(fs.promises, 'readFile', async (file, ...rest) => { if (String(file) === index) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return readFile(file, ...rest); }, { times: 1 });
  assert.equal(await title(), 'Named by me');
  assert.equal(await title(), 'Named again by me');
});

test('a store that came after the start, and a file whose program never lets go of it, are found at the next refresh', async (t) => {
  const at = stores(t);
  at.codex(1, 'first');
  const app = at.app({ debounceMs: 600_000, maxWaitMs: 600_000, rearmMs: 600_000 });
  await until(async () => { await app.others.listSessions(); return app.others.isComplete(); }, 'looked at');
  at.gemini(2, 'typed into agy', new Date());
  await until(async () => (await app.others.listSessions()).length === 2, 'the Gemini store');
});

test('a Gemini store that cannot be watched is walked instead', async (t) => {
  const at = stores(t);
  at.gemini(1, 'first', new Date());
  const { watchPath } = require('../../src/main/watch-path.js');
  const list = createProviderHistory({ ...at.options, watchFactory: (dir, ...rest) => { if (dir === path.join(at.dir, 'gemini')) throw new Error('no watch'); return watchPath(dir, ...rest); } });
  t.after(() => list.close());
  list.start();
  assert.equal((await list.listSessions()).length, 1);
  at.gemini(2, 'second', new Date());
  assert.equal(list.isDue(), true);
  assert.equal((await list.listSessions()).length, 2);
});

test('a session is looked at before it is written to: what kind it is, from its file', async (t) => {
  const at = stores(t);
  const run = at.codex(1, 'a machine\'s run', 'one', 'exec');
  const format = 'of the version before';
  const facts = path.join(at.dir, 'facts.json');
  const stat = fs.statSync(run);
  fs.writeFileSync(facts, JSON.stringify({ format, files: { [run]: { size: stat.size, mtimeMs: stat.mtimeMs, facts: { cwd: 'C:\\dev\\thing', firstUser: 'a machine\'s run' } } } }));
  const app = at.app({ factsFile: facts });
  const first = await app.others.listSessions();
  assert.deepEqual([first[0].lineage, first[0].unread], [null, true], 'the version before did not write down what kind it is');
  const answer = await app.history.look([uuid(1)], {}, { far: true });
  assert.deepEqual([answer[uuid(1)].state, answer[uuid(1)].row.lineage.kind, answer[uuid(1)].row.unread], ['known', 'exec', undefined]);
  assert.equal(app.others.currentRows()[0].lineage.kind, 'exec', 'main has it at once');
  await until(async () => (await app.history.look([uuid(2)], {}))[uuid(2)].state === 'absent', 'there is none, once all were listed');
  await until(async () => (await app.others.listSessions())[0].lineage?.kind === 'exec', 'and the list says so too');
});

// What a listing may decide about all of them it decides only from one that came to its end.
test('a list that keeps failing is never called whole; its sessions are asked one by one meanwhile', async (t) => {
  const log = [];
  let failing = true;
  let migrated = 0;
  const known = { id: uuid(1), path: 'C:\\x\\1', provider: 'codex' };
  const rows = createProviderRows({ rows: () => [], save() {}, knownCwds: () => [], askAgainMs: 5, log: (line) => log.push(line), onChanged() {}, createList: () => ({
    emitter: new EventEmitter(), start() {}, close: async () => {}, startBackgroundMigration() { migrated += 1; }, nextLookMs: () => null, isDue: () => false, sizeOf: () => 1, rankOf: () => 0,
    listSaved: async () => [known], reported: () => null, listSessions: async () => { if (failing) throw new Error('no'); return [known]; }, askNow: async (row) => row }) });
  t.after(() => rows.close());
  let answer = await rows.providers(null);
  assert.deepEqual([answer.complete, answer.changed.length], [false, 1]);
  await until(() => log.length >= 4, 'four tries');
  answer = await rows.providers(answer.cursor);
  assert.deepEqual([answer.complete, migrated], [false, 0]);
  assert.deepEqual(Object.values(await rows.lookAt([uuid(1), uuid(2)])).map(({ state }) => state), ['known', 'unknown']);
  failing = false;
  await until(async () => { answer = await rows.providers(answer.cursor); return answer.complete; }, 'the first whole one');
  assert.equal(migrated, 1, 'rows of an older reader are read again after that one');
  assert.equal((await rows.lookAt([uuid(2)]))[uuid(2)].state, 'absent');
});

test('a look at one session reads its file as it is, before any listing and while it is held', async (t) => {
  const at = stores(t);
  const file = at.codex(1, 'by a person');
  const before = at.app();
  await until(async () => { await before.others.listSessions(); return before.others.isComplete(); }, 'saved');
  await before.end();
  at.codex(1, 'a machine\'s run, begun while Harbor was closed', 'one', 'exec');
  const list = createProviderHistory({ ...at.options });
  t.after(() => list.close());
  // As the saved list has it, and before anything was listed.
  const was = { id: uuid(1), path: file, provider: 'codex', lineage: null, title: 'by a person' };
  assert.equal((await list.askNow(was)).lineage.kind, 'exec');
  at.codex(1, 'a machine\'s run again, and longer', 'one', 'exec');
  const open = fs.promises.open;
  let held = true;
  t.mock.method(fs.promises, 'open', (target, ...rest) => (held && String(target) === file ? Promise.reject(Object.assign(new Error('held'), { code: 'EBUSY', syscall: 'open' })) : open(target, ...rest)));
  assert.equal((await list.askNow(was)).unread, true);
  assert.equal((await list.listSessions())[0].unread, true, 'and the list says so');
  held = false;
  assert.deepEqual([(await list.askNow(was)).unread, (await list.listSessions())[0].unread], [undefined, undefined]);
  fs.rmSync(file);
  assert.equal(await list.askNow(was), null);
});

test('a broken packed log is read, and says nothing: it holds nobody up', async (t) => {
  const at = stores(t);
  const file = at.codex(1, 'x');
  fs.writeFileSync(`${file}.zst`, 'not packed at all');
  fs.rmSync(file);
  const list = createProviderHistory({ ...at.options });
  t.after(() => list.close());
  const [row] = await list.listSessions();
  assert.deepEqual([row.id, row.unread], [uuid(1), undefined]);
});

test('a store that will not be watched is walked every half minute, with nobody asking', async (t) => {
  const at = stores(t);
  at.codex(1, 'first');
  const archive = path.join(at.dir, 'two', 'archived_sessions');
  fs.mkdirSync(archive, { recursive: true });
  at.gemini(4, 'typed into agy', new Date());
  const never = [path.join(at.dir, 'one', 'sessions'), archive, path.join(at.dir, 'gemini')];
  const { watchPath } = require('../../src/main/watch-path.js');
  const list = createProviderHistory({ ...at.options, debounceMs: 5, rearmMs: 30, watchFactory: (dir, ...rest) => { if (never.includes(dir)) throw new Error('no watch'); return watchPath(dir, ...rest); } });
  t.after(() => list.close());
  let rows = [];
  list.emitter.on('changed', async () => { rows = await list.listSessions(); });
  list.start();
  await list.listSessions();
  at.codex(2, 'second');
  fs.copyFileSync(at.codex(3, 'third', 'three'), path.join(archive, `rollout-2026-12-26T10-00-00-${uuid(3)}.jsonl`));
  at.gemini(5, 'typed into agy too', new Date());
  await until(() => rows.length === 5, 'all of them');
});

test('a names file that would not be read is asked again, though nothing about it changes', async (t) => {
  const at = stores(t);
  at.codex(1, 'first');
  const list = createProviderHistory({ ...at.options, retryMs: 20, debounceMs: 5 });
  t.after(() => list.close());
  list.start();
  await list.listSessions();
  const names = path.join(at.dir, 'one', 'session_index.jsonl');
  const { readFile } = fs.promises;
  let held = true;
  t.mock.method(fs.promises, 'readFile', (target, ...rest) => (held && String(target) === names ? Promise.reject(Object.assign(new Error('held'), { code: 'EBUSY', syscall: 'open' })) : readFile(target, ...rest)));
  fs.writeFileSync(names, `${JSON.stringify({ id: uuid(1), thread_name: 'Named by me' })}\n`);
  assert.equal((await list.listSessions())[0].title, 'first');
  assert.equal(list.isDue(), false, 'not at every refresh');
  held = false;
  let told = false; // the watch may report the file too, and then nothing is due
  list.emitter.on('changed', () => { told ||= list.isDue(); });
  await until(() => told, 'by itself');
  assert.equal((await list.listSessions())[0].title, 'Named by me');
  await wait(50);
  assert.equal(list.isDue(), false);
});

test('a catalog request consumes folder-only changes before the watch debounce', async (t) => {
  const at = stores(t);
  const day = path.dirname(at.codex(1, 'first'));
  const project = path.dirname(path.dirname(path.dirname(at.cursor(2, 'second', at.dir))));
  const listeners = new Map();
  const named = [];
  const rows = createProviderRows({ ...at.options, debounceMs: 600_000,
    watchFactory(dir, options, listener) { listeners.set(dir, listener); return { on() {}, close() {} }; },
    rows: () => [], save() {}, knownCwds: () => [at.dir], log: assert.fail, onChanged() {}, onNamed: id => named.push(id) });
  t.after(() => rows.close());
  const client = createProviderHistoryClient(rows);
  await until(async () => (await client.listSessions()).length === 2 && client.isComplete(), 'listed');
  at.codex(3, 'third');
  at.cursor(4, 'fourth', at.dir);
  const root = at.options.codexRoots[0].root;
  listeners.get(root)('change', path.relative(root, day));
  listeners.get(at.options.cursorRoot)('rename', path.basename(project));
  assert.deepEqual(await client.listSessions(), await at.walked([at.dir]));
  assert.deepEqual(client.codexLogs().map(log => log.sessionId), [uuid(1), uuid(3)]);
  // The next caller can also be the write guard, before any rail refresh.
  assert.equal((await rows.lookAt([uuid(5)]))[uuid(5)].state, 'absent');
  at.codex(5, 'new task', 'one', 'exec');
  listeners.get(root)('rename', path.relative(root, day));
  listeners.get(root)('change', path.relative(root, day));
  assert.deepEqual(named, [uuid(5)], 'clear just the cached absence, once');
  const answer = (await rows.lookAt([uuid(5)]))[uuid(5)];
  assert.equal(answer.state, 'known');
  assert.equal(answer.row.lineage.kind, 'exec');
});

test('a catalog request during a listing waits for the pass that consumes its change', async t => {
  const emitter = new EventEmitter();
  let due = false, passes = 0;
  const paused = Promise.withResolvers();
  const rows = createProviderRows({ rows: () => [], save() {}, knownCwds: () => [], log: assert.fail, onChanged() {},
    createList: () => ({
      emitter, start() {}, close() {}, startBackgroundMigration() {}, nextLookMs: () => null,
      isDue: () => due, sizeOf: () => 1, rankOf: () => 0, listSaved: async () => [],
      async listSessions() {
        const changed = due;
        due = false;
        if (++passes === 2) await paused.promise;
        if (changed) await new Promise(resolve => setImmediate(resolve));
        return changed ? [{ id: uuid(1), path: 'log', provider: 'codex' }] : [];
      },
    }) });
  t.after(() => rows.close());
  await until(async () => (await rows.providers()).complete, 'listed');
  emitter.emit('changed');
  due = true;
  const answer = rows.providers();
  await new Promise(resolve => setImmediate(resolve));
  paused.resolve();
  assert.equal((await answer).changed[0]?.id, uuid(1));
  assert.equal(passes, 3);
});

test('a listing takes with it what was reported before it: no second one for that', async (t) => {
  const at = stores(t);
  at.codex(1, 'first');
  const listeners = new Map();
  const list = createProviderHistory({ ...at.options, debounceMs: 40, rearmMs: 600_000, watchFactory: (dir, _options, listener) => { listeners.set(dir, listener); return { on() {}, close() {} }; } });
  t.after(() => list.close());
  list.start();
  await list.listSessions();
  await wait(80);
  let told = 0;
  list.emitter.on('changed', () => { told += 1; });
  const root = at.options.codexRoots[0].root;
  const report = (file) => listeners.get(root)('change', path.relative(root, file));
  report(at.codex(2, 'second'));
  assert.equal(list.isDue(), true);
  assert.equal((await list.listSessions()).length, 2);
  await wait(120);
  assert.equal(told, 0);
  report(at.codex(3, 'third'));
  await until(() => told === 1, 'what comes later is told');
});

test('a home taken out of the settings keeps its saved rows, unseen, for when it comes back', async (t) => {
  const at = stores(t);
  at.codex(1, 'first');
  at.codex(2, 'second', 'two');
  const [all] = [at.options.codexRoots];
  const start = async () => { const app = at.app(); await until(async () => { await app.others.listSessions(); return app.others.isComplete(); }, 'listed'); return app; };
  await (await start()).end();
  at.options.codexRoots = [all[0]];
  const one = await start();
  assert.deepEqual(one.others.currentRows().map((row) => row.id), [uuid(1)]);
  await one.end();
  const { openCatalog, catalogFile } = require('../../src/main/providers/catalog-store.js');
  const store = openCatalog({ file: catalogFile(path.join(at.dir, 'cache'), path.join(at.dir, 'claude')) });
  assert.equal([...store.otherRows()].length, 2);
  store.close();
});

test('a refresh for any reason brings what these stores reported, before their own timer', async (t) => {
  const at = stores(t);
  at.codex(1, 'first');
  const app = at.app({ debounceMs: 600_000, maxWaitMs: 600_000 });
  await until(async () => { await app.others.listSessions(); return app.others.isComplete(); }, 'looked at');
  const before = app.told;
  at.codex(2, 'second');
  await until(async () => (await app.others.listSessions()).length === 2, 'the new one');
  await wait(50);
  assert.equal(app.told, before, 'whoever asked has the answer and is not called again');
});

test('a link to a session is kept and read through the thread', async (t) => {
  const at = stores(t);
  const app = at.app();
  assert.equal(await app.others.rememberedLinkFor(uuid(1)), null);
  await app.others.rememberLink({ id: uuid(1), provider: 'codex', cwd: 'C:\\dev\\x' });
  assert.equal((await app.others.rememberedLinkFor(uuid(1))).cwd, 'C:\\dev\\x');
  at.cursor(2, 'a chat nobody can place', 'C:\\dev\\linked');
  await until(async () => (await app.others.listSessions()).length === 1 && app.others.isComplete(), 'there');
  const before = app.told;
  await app.others.rememberLink({ id: uuid(2), provider: 'cursor', cwd: 'C:\\dev\\linked' });
  await until(() => app.told > before, 'its place is told, with nothing else happening');
  assert.equal((await app.others.listSessions())[0].cwd, 'C:\\dev\\linked');
  await assert.rejects(app.others.rememberKeeperIdentity({ id: uuid(1), provider: 'claude' }), /codex\/cursor\/gemini/);
});

// One listing at a time, a failed one again, and a missed answer costs nothing.
test('only changes cross, a listing that failed is made again, and whoever missed an answer gets everything', async (t) => {
  const row = (n, title) => ({ id: uuid(n), path: `C:\\x\\${n}`, title, provider: 'codex' });
  let answer = [row(1, 'one'), row(2, 'two')];
  let running = 0;
  const emitter = new EventEmitter();
  const log = [];
  let told = 0;
  let invalidations = 0;
  const rows = createProviderRows({ rows: () => [], save() {}, knownCwds: () => [], log: (line) => log.push(line), onChanged: () => { told += 1; }, createList: () => ({
    emitter, invalidate() { invalidations++; }, start() {}, close: async () => {}, startBackgroundMigration() {}, nextLookMs: () => null, isDue: () => false, sizeOf: () => 1, rankOf: () => 0, listSaved: async () => [],
    listSessions: async () => { running += 1; assert.equal(running, 1, 'one at a time'); await wait(5); running -= 1; if (answer instanceof Error) throw answer; return answer.map((item) => ({ ...item })); },
  }) });
  t.after(() => rows.close());
  const first = await rows.providers(null);
  assert.deepEqual([first.changed.length, first.complete], [0, false]);
  await until(() => told === 1, 'told');
  const second = await rows.providers(first.cursor);
  assert.deepEqual([second.full, second.changed.length, second.complete], [false, 2, true]);
  emitter.emit('changed');
  await wait(30);
  assert.equal(told, 1, 'a look that found nothing new says nothing');
  answer = [row(1, 'one'), row(2, 'two, changed'), row(3, 'three')];
  for (let i = 0; i < 5; i += 1) emitter.emit('changed');
  await until(() => told >= 2, 'told again');
  await wait(30);
  const third = await rows.providers(second.cursor);
  assert.deepEqual([third.changed.map((item) => item.title), third.gone], [['two, changed', 'three'], []]);
  answer = [row(3, 'three')];
  const before = told;
  emitter.emit('changed');
  await until(() => told > before, 'told of the ones gone');
  assert.deepEqual((await rows.providers(third.cursor)).gone, ['C:\\x\\1', 'C:\\x\\2']);
  assert.deepEqual((await rows.providers(third.cursor)).changed.map((item) => item.title), ['three'], 'an old number: everything');
  answer = new Error('the disk is away');
  emitter.emit('changed');
  await until(() => log.length, 'said');
  assert.match(log[0], /the disk is away.*trying again/);
  assert.equal(invalidations, 0);
  await assert.rejects(rows.providers(null, [], true), /did not refresh/);
  assert.equal(invalidations, 1, 'a failed forced pass may have consumed the held reports');
  answer = [row(4, 'retry')];
  assert.equal((await rows.providers(null, [], true)).changed[0].title, 'retry');
});

test('main\'s end keeps the order, hands out copies, and starts afresh with another thread', async () => {
  const row = (file, more) => ({ id: file, path: file, provider: 'codex', lastWriteMs: 7, ...more });
  const answers = [
    { full: true, complete: true, changed: [row('b'), row('Z'), row('a')], sizes: [1, 2, 3], ranks: [1, 0, 1], gone: [], cursor: 1 },
    { full: false, complete: true, changed: [row('Z', { title: 'new' })], sizes: [9], ranks: [0], gone: [], cursor: 2 },
    { full: false, complete: true, changed: [row('0')], sizes: [4], ranks: [1], gone: ['a'], cursor: 3 },
    { full: true, complete: false, changed: [row('q')], sizes: [4], ranks: [0], gone: [], cursor: 1 },
    { full: false, complete: true, changed: [row('b')], sizes: [1], ranks: [1], gone: [], cursor: 2 },
  ];
  const client = createProviderHistoryClient({ providers: async () => answers.shift() });
  assert.equal(client.codexLogs(), null);
  const ids = async () => (await client.listSessions()).map((item) => item.id);
  assert.deepEqual(await ids(), ['Z', 'a', 'b']);
  const rows = await client.listSessions();
  assert.deepEqual([rows.map((item) => item.id), rows[0].title], [['Z', 'a', 'b'], 'new']);
  rows[0].title = 'the bridge writes on its rows';
  assert.equal(client.codexLogs()[0].size, 9);
  assert.deepEqual(await ids(), ['Z', '0', 'b']);
  assert.equal(client.metaFor('a'), null);
  assert.deepEqual(await ids(), ['q', 'Z', '0', 'b'], 'it has not asked every file yet: what is known stays');
  assert.deepEqual([client.isComplete(), client.codexLogs()], [false, null], 'and nobody may drop what is missing from it');
  assert.deepEqual(await ids(), ['q', 'b']);
});

test('a helper\'s log of Gemini belongs to the conversation that began it, in its folder', async () => {
  const row = (id, more) => ({ id, path: `${id}.jsonl`, provider: 'gemini', lastWriteMs: 7, ...more });
  const rows = [row('chat', { cwd: 'C:\\work' }), row('helper', { nativeParent: 'chat' }), row('deep', { nativeParent: 'helper' }), row('lost', { nativeParent: 'deleted' }),
    row('one', { nativeParent: 'two' }), row('two', { nativeParent: 'one' }), row('other', { provider: 'codex' })];
  const client = createProviderHistoryClient({ providers: async () => ({ full: true, complete: true, changed: rows, sizes: rows.map(() => 5), ranks: rows.map(() => 0), gone: [], cursor: 1 }) });
  assert.equal(client.geminiLogs(), null, 'nothing is dropped before every file was asked');
  await client.listSessions();
  const logs = Object.fromEntries(client.geminiLogs().map(({ file, sessionId, cwd, size, mtimeMs }) => [file, { sessionId, cwd, size, mtimeMs }]));
  for (const id of ['chat', 'helper', 'deep']) assert.deepEqual(logs[`${id}.jsonl`], { sessionId: 'chat', cwd: 'C:\\work', size: 5, mtimeMs: 7 }, id);
  assert.deepEqual(logs['lost.jsonl'], { sessionId: 'lost', cwd: null, size: 5, mtimeMs: 7 });
  assert.equal(logs['other.jsonl'], undefined);
  assert.ok(logs['one.jsonl'] && logs['two.jsonl'], 'two that name each other end the walk');
});

test('the file of the version before is taken over, each entry under its own provider', (t) => {
  const { dir } = stores(t);
  const file = path.join(dir, 'facts.json');
  const entry = (firstUser) => ({ size: 5, mtimeMs: 1798285256076.1758, facts: { cwd: null, firstUser, lineage: null, isInternalSession: false } });
  const names = [path.join(dir, 'brain', uuid(1), '.system_generated', 'logs', 'transcript_full.jsonl'), path.join(dir, 'p', 'agent-transcripts', uuid(2), `${uuid(2)}.jsonl`), path.join(dir, `rollout-2026-12-26T10-00-00-${uuid(3)}.jsonl.zst`)];
  fs.writeFileSync(file, JSON.stringify({ format: 'abc', files: { ...Object.fromEntries(names.map((name, i) => [name, entry(`p${i}`)])), 'C:\\nothing.txt': entry('x'), [`${names[1]}x`]: { size: 'x' } } }));
  assert.deepEqual([...rowsOfFacts(file)].map((row) => [row.provider, row.sessionId, row.first, row.lastMs, row.reader]),
    [['gemini', uuid(1), 'p0', 1798285256076.1758, 'abc'], ['cursor', uuid(2), 'p1', 1798285256076.1758, 'abc'], ['codex', uuid(3), 'p2', 1798285256076.1758, 'abc']]);
  assert.deepEqual([...rowsOfFacts(path.join(dir, 'none.json'))], []);
});

// The third review of the code (2026-12-26): the answer that began first came last.
test('a listing that began before a look does not undo it', async (t) => {
  const at = stores(t);
  const file = at.codex(1, 'by a person');
  const list = createProviderHistory({ ...at.options });
  let hold = null;
  const rows = createProviderRows({ rows: () => [], save() {}, knownCwds: () => [], log: assert.fail, onChanged() {}, createList: () => ({ ...list, listSessions: async (options) => { const listed = await list.listSessions(options); await hold; return listed; } }) });
  t.after(() => rows.close());
  let answer = await rows.providers(null);
  await until(async () => { answer = await rows.providers(answer.cursor); return answer.complete; }, 'listed');
  let release = null;
  hold = new Promise((resolve) => { release = resolve; });
  at.codex(1, 'by a person, and more of it');
  rows.folders(); // no Cursor chat waits for a folder: nothing
  const slow = rows.rememberLink({ id: uuid(9), provider: 'codex', cwd: 'C:\\x' }); // a listing begins, and reads the person's
  await slow;
  await wait(50);
  at.codex(1, 'a machine\'s run now, in the same file', 'one', 'exec');
  const { [uuid(1)]: found } = await rows.lookAt([uuid(1)]);
  assert.equal(found.row.lineage.kind, 'exec');
  release();
  await wait(100);
  assert.equal((await rows.lookAt([uuid(1)]))[uuid(1)].row.lineage.kind, 'exec');
  assert.equal((await rows.providers(null)).changed.find((row) => row.path === file).lineage.kind, 'exec');
});

test('a conversation folder that identifies a new log invalidates an absent answer at once', async (t) => {
  const at = stores(t);
  at.cursor(1, 'first', at.dir);
  at.gemini(2, 'second');
  const named = [], listeners = new Map();
  const rows = createProviderRows({ ...at.options, debounceMs: 600_000,
    watchFactory(dir, options, listener) { listeners.set(dir, listener); return { on() {}, close() {} }; },
    rows: () => [], save() {}, knownCwds: () => [], log: assert.fail, onChanged() {}, onNamed: id => named.push(id) });
  t.after(() => rows.close());
  await until(async () => (await rows.providers()).complete, 'listed');
  const ids = [uuid(3), uuid(4)];
  assert.deepEqual(Object.values(await rows.lookAt(ids)).map(item => item.state), ['absent', 'absent']);
  const cursor = at.options.cursorRoot;
  const gemini = at.options.geminiRoots[0];
  listeners.get(cursor)('rename', path.relative(cursor, path.dirname(at.cursor(3, 'third', at.dir))));
  at.gemini(4, 'fourth', new Date('2026-01-01'));
  listeners.get(gemini)('change', path.join('brain', uuid(4)));
  assert.deepEqual(named, ids);
  const answer = await rows.lookAt(ids);
  assert.equal(answer[uuid(3)].row.title, 'third');
  assert.equal(answer[uuid(4)].row.title, 'fourth');
  assert.equal(answer[uuid(4)].row.headless, true);
});

test('a log that was only reported is asked too; and it is told that there is one now', async (t) => {
  const at = stores(t);
  at.codex(1, 'first');
  const named = [];
  const rows = createProviderRows({ ...at.options, debounceMs: 600_000, rows: () => [], save() {}, knownCwds: () => [], log: assert.fail, onChanged() {}, onNamed: (id) => named.push(id) });
  t.after(() => rows.close());
  let answer = await rows.providers(null);
  await until(async () => { answer = await rows.providers(answer.cursor); return answer.complete; }, 'listed');
  assert.equal((await rows.lookAt([uuid(2)]))[uuid(2)].state, 'absent');
  at.codex(2, 'a machine\'s run, begun just now', 'one', 'exec');
  await until(() => named.includes(uuid(2)), 'named at once');
  assert.equal((await rows.lookAt([uuid(2)]))[uuid(2)].row.lineage.kind, 'exec');
});

test('a log that is gone and was not reported is found out by the look at it', async (t) => {
  const at = stores(t);
  at.codex(1, 'first');
  const gone = at.codex(2, 'second');
  const rows = createProviderRows({ ...at.options, watchFactory: () => ({ close() {}, on() {} }), rows: () => [], save() {}, knownCwds: () => [], log: assert.fail, onChanged() {} });
  t.after(() => rows.close());
  let answer = await rows.providers(null);
  await until(async () => { answer = await rows.providers(answer.cursor); return answer.complete; }, 'listed');
  fs.rmSync(gone);
  assert.equal((await rows.lookAt([uuid(2)]))[uuid(2)].state, 'absent');
  assert.equal((await rows.lookAt([uuid(1)]))[uuid(1)].state, 'known');
});
test('a held provider watch keeps the names without listing, even on a folder report', async t => {
  const at = stores(t);
  at.codex(1, 'initial');
  const listeners = new Map();
  const list = createProviderHistory({ ...at.options, debounceMs: 5,
    watchFactory(dir, options, listener) { listeners.set(dir, listener); return { on() {}, close() {} }; },
  });
  let scans = 0;
  const rows = createProviderRows({ rows: () => [], save() {}, knownCwds: () => [], log: assert.fail, onChanged() {},
    createList: () => ({ ...list, listSessions(options) { scans++; return list.listSessions(options); } }),
  });
  at.ends.push(() => rows.close());
  await rows.start();
  await until(async () => (await rows.providers()).complete, 'initial listing');
  rows.hold(true);
  const before = scans;
  const root = at.options.codexRoots[0].root;
  const file = at.codex(2, 'new');
  listeners.get(root)('change', path.relative(root, file));
  listeners.get(root)('rename', path.relative(root, path.dirname(file)));
  await wait(50);
  assert.equal(scans, before);
  assert.equal((await rows.providers(null, [], true)).changed.length, 2);
  assert.equal(scans, before + 1);
  rows.hold(false);
  listeners.get(root)('change', path.relative(root, at.codex(3, 'again')));
  await until(() => scans > before + 1, 'ordinary reporting resumes');
});
test('a held overflow or nameless event cannot be narrowed by a later named report', async t => {
  const at = stores(t);
  const listeners = new Map();
  const list = createProviderHistory({ ...at.options, heldLimit: 1,
    watchFactory(dir, opts, listener) { listeners.set(dir, listener); return { on() {}, close() {} }; },
  });
  at.ends.push(() => list.close());
  const root = at.options.codexRoots[0].root;
  at.codex(1, 'initial');
  list.start();
  await list.listSessions();
  list.hold(true);
  const report = n => listeners.get(root)('change', path.relative(root, at.codex(n, 'change')));
  at.codex(2, 'not reported');
  report(3);
  report(4);
  report(5);
  assert.equal((await list.listSessions()).length, 5);
  at.codex(6, 'not reported');
  listeners.get(root)('change', null);
  report(7);
  assert.equal((await list.listSessions()).length, 7);
});
