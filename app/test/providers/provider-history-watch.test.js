'use strict';

// The provider stores' watches and links (provider-history.js, 2026-12-26): a watch that
// dies is armed again and followed by one walk, a log that will not answer keeps its row,
// and two programs that remember a link at the same moment both keep theirs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createProviderHistory } = require('../../src/main/providers/provider-history.js');
const { savedRows } = require('../support/saved-rows.js');
const { until } = require('../support/until.js');
const { createDelegationIndex } = require('../../src/main/providers/delegations.js');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const idOf = (n) => `019f837d-0000-7000-8000-00000000000${n}`;

function setup(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-provider-watch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'codex');
  const day = path.join(home, 'sessions', '2026', '07', '21');
  fs.mkdirSync(day, { recursive: true });
  const fileOf = (n) => path.join(day, `rollout-2026-07-21T01-35-28-${idOf(n)}.jsonl`);
  const add = (n) => fs.writeFileSync(fileOf(n), [{ type: 'session_meta', payload: { id: idOf(n), cwd: 'C:/x' } },
    { type: 'event_msg', payload: { type: 'user_message', message: `Job ${n}` } }].map((row) => JSON.stringify(row)).join('\n') + '\n');
  add(1);
  const watches = [];
  const options = {
    homedir: dir, codexRoots: [{ root: path.join(home, 'sessions'), profileId: 'a', configHome: home }], cursorRoot: path.join(dir, 'cursor'),
    metadataFile: path.join(dir, 'links.json'), debounceMs: 5, rearmMs: 20,
    watchFactory: (target, _options, listener) => { const watcher = new EventEmitter(); watcher.close = () => {}; watches.push({ target, watcher, listener }); return watcher; },
  };
  const make = () => { const history = createProviderHistory(options); t.after(() => history.close()); return history; };
  return { dir, day, options, fileOf, add, watches, make, sessions: path.join(home, 'sessions') };
}

test('a store whose watch dies is watched again, and what came in between is listed', async (t) => {
  const at = setup(t);
  const history = at.make();
  history.start();
  const list = async () => (await history.listSessions()).map((row) => row.title).sort();
  assert.deepEqual(await list(), ['Job 1']);
  const watching = () => at.watches.filter((entry) => entry.target === at.sessions);
  assert.equal(watching().length, 1);
  let told = 0;
  history.emitter.on('changed', () => { told += 1; });
  watching()[0].watcher.emit('error', new Error('overrun'));
  at.add(2);
  await until(() => watching().length > 1 && told > 0, 'armed again, and said so');
  assert.equal(watching().length, 2);
  assert.deepEqual(await list(), ['Job 1', 'Job 2']);
  // From here on only what is reported is asked, as before the loss.
  at.add(3);
  assert.deepEqual(await list(), ['Job 1', 'Job 2']);
  watching()[1].listener('change', path.relative(at.sessions, at.fileOf(3)));
  assert.deepEqual(await list(), ['Job 1', 'Job 2', 'Job 3']);
  history.close();
  watching()[1].watcher.emit('error', new Error('after close'));
  await wait(60);
  assert.equal(watching().length, 2);
});

test('a log that will not answer keeps its row until it does', async (t) => {
  const at = setup(t);
  at.options.retryMs = 20;
  const history = at.make();
  history.start();
  assert.equal((await history.listSessions()).length, 1);
  const stat = fsp.stat;
  let code = 'EPERM';
  t.mock.method(fsp, 'stat', (target, ...rest) => (code && String(target) === at.fileOf(1) ? Promise.reject(Object.assign(new Error('held'), { code })) : stat(target, ...rest)));
  const event = at.watches.find((entry) => entry.target === at.sessions).listener;
  event('change', path.relative(at.sessions, at.fileOf(1)));
  const again = new Promise((resolve) => { history.emitter.once('changed', resolve); });
  assert.equal((await history.listSessions()).length, 1);
  assert.equal(history.isDue(), false, 'not at every refresh');
  code = 'ENOENT';
  await again;
  assert.equal((await history.listSessions()).length, 0, 'asked again without another event, and gone');
});

test('a folder that will not list during a walk keeps its sessions', async (t) => {
  const at = setup(t);
  at.options.retryMs = 20;
  const history = at.make();
  history.start();
  assert.equal((await history.listSessions()).length, 1);
  const readdir = fsp.readdir;
  let code = 'EACCES';
  t.mock.method(fsp, 'readdir', (target, ...rest) => (code && String(target) === at.day ? Promise.reject(Object.assign(new Error('held'), { code })) : readdir(target, ...rest)));
  const event = at.watches.find((entry) => entry.target === at.sessions).listener;
  event('rename', null);
  const again = new Promise((resolve) => { history.emitter.once('changed', resolve); });
  assert.equal((await history.listSessions()).length, 1);
  code = null;
  fs.rmSync(at.fileOf(1));
  await again;
  assert.equal((await history.listSessions()).length, 0);
});

test('links remembered by two programs both stay, and a damaged file is set aside', async (t) => {
  const at = setup(t);
  const [desktop, phone] = [at.make(), at.make()];
  // Both have read the empty file.
  assert.equal(await desktop.rememberedLinkFor(idOf(1)), null);
  assert.equal(await phone.rememberedLinkFor(idOf(1)), null);
  await Promise.all([desktop.rememberLink({ id: idOf(1), provider: 'codex', cwd: 'C:/one' }), phone.rememberLink({ id: idOf(2), provider: 'codex', cwd: 'C:/two' })]);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(at.options.metadataFile, 'utf8'))).sort(), [idOf(1), idOf(2)]);
  fs.writeFileSync(at.options.metadataFile, '{ broken');
  assert.equal(await at.make().rememberedLinkFor(idOf(1)), null);
  await desktop.rememberLink({ id: idOf(3), provider: 'codex' });
  const aside = fs.readdirSync(at.dir).find((name) => name.endsWith('.damaged'));
  assert.equal(fs.readFileSync(path.join(at.dir, aside), 'utf8'), '{ broken');
});

test('what the background pass read is on the disk when Harbor has closed', async (t) => {
  const at = setup(t);
  const cacheFile = path.join(at.dir, 'fold.json');
  const index = createDelegationIndex({ homes: [], contextCacheDir: at.dir }, { cacheFile });
  const rows = (n) => [{ id: idOf(1), provider: 'codex', path: at.fileOf(1), lastWriteMs: n, lineage: { kind: 'exec', parentThreadId: idOf(9) }, delegatedBy: idOf(9) },
    { id: idOf(9), provider: 'codex', path: at.fileOf(9), lastWriteMs: n }];
  at.add(9);
  await index.scan(rows(1), [idOf(9)]);
  await until(() => fs.existsSync(cacheFile), 'the first pass is written');
  const saved = () => JSON.parse(fs.readFileSync(cacheFile, 'utf8')).files[at.fileOf(9)].offset;
  const before = saved();
  fs.appendFileSync(at.fileOf(9), `${JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(), payload: { type: 'task_started' } })}\n`);
  await index.scan(rows(2), [idOf(9)]);
  await wait(100);
  assert.equal(saved(), before, 'not every pass writes');
  await index.close();
  assert.equal(saved(), fs.statSync(at.fileOf(9)).size);
  assert.deepEqual(fs.readdirSync(at.dir).filter((name) => name.endsWith('.tmp')), []);
});

// 2026-12-26, the review of the stores above.
test('a first line that would not be read is never saved as a session without a parent', async (t) => {
  const at = setup(t);
  at.options.saved = savedRows(path.join(at.dir, 'catalog.db'));
  fs.writeFileSync(at.fileOf(1), [{ type: 'session_meta', payload: { id: idOf(1), cwd: 'C:/x', source: { subagent: { thread_spawn: { parent_thread_id: idOf(9) } } } } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Job 1' } }].map((row) => JSON.stringify(row)).join('\n') + '\n');
  const open = fsp.open;
  let held = true;
  t.mock.method(fsp, 'open', (target, ...rest) => (held && String(target) === at.fileOf(1) ? Promise.reject(Object.assign(new Error('held'), { code: 'EBUSY' })) : open(target, ...rest)));
  const history = at.make();
  history.start();
  assert.equal((await history.listSessions())[0].lineage, null, 'not known yet');
  held = false;
  assert.equal((await history.listSessions())[0].delegatedBy, idOf(9), 'read again without an event');
  await history.close();
  assert.equal((await at.make().listSessions())[0].delegatedBy, idOf(9), 'and that is what was saved');
});

test('a folder that would not list is walked again without an event', async (t) => {
  const at = setup(t);
  at.options.retryMs = 20;
  const history = at.make();
  history.start();
  await history.listSessions();
  const readdir = fsp.readdir;
  let held = true;
  t.mock.method(fsp, 'readdir', (target, ...rest) => (held && String(target) === at.day ? Promise.reject(Object.assign(new Error('held'), { code: 'EACCES' })) : readdir(target, ...rest)));
  at.add(2);
  t.mock.timers.enable({ apis: ['setTimeout'] }); // the retry comes when this test says so
  at.watches.find((entry) => entry.target === at.sessions).listener('rename', null);
  t.mock.timers.tick(5); // what the event itself reports
  assert.equal((await history.listSessions()).length, 1);
  held = false;
  // An ordinary listing meanwhile owes nothing, and settles nothing either.
  assert.equal((await history.listSessions()).length, 1);
  let told = 0;
  history.emitter.on('changed', () => { told += 1; });
  t.mock.timers.tick(20);
  assert.ok(told > 0, 'asked for again');
  assert.deepEqual((await history.listSessions()).map((row) => row.title).sort(), ['Job 1', 'Job 2']);
});

test('a listing still running when Harbor closes arms no watch', async (t) => {
  const at = setup(t);
  const history = at.make();
  const stat = fsp.stat;
  const gate = Promise.withResolvers();
  t.mock.method(fsp, 'stat', async (...args) => { await gate.promise; return stat(...args); });
  history.start();
  const list = history.listSessions();
  const armed = at.watches.length;
  const closed = history.close();
  fs.mkdirSync(at.options.cursorRoot);
  gate.resolve();
  await list;
  await closed;
  await wait(40);
  assert.equal(at.watches.length, armed);
});

test('a link one program remembers is seen by the other at its next listing', async (t) => {
  const at = setup(t);
  const [desktop, phone] = [at.make(), at.make()];
  await phone.listSessions();
  await desktop.rememberLink({ id: idOf(1), provider: 'codex', cwd: 'C:/one', profileId: 'b' });
  assert.equal((await phone.rememberedLinkFor(idOf(1)))?.profileId, 'b');
});
