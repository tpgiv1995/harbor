'use strict';

// A refresh after the first full walk re-checks only the logs the watchers
// reported (2026-11-01: every refresh walked about 6,400 codex and cursor
// logs, in the desktop and again in the phone server, while agents wrote).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { createProviderHistory, mungeCwd } = require('../../src/main/providers/provider-history.js');

const IDS = {
  a: '019f8250-89cc-73d3-9c1a-30007bced9f1',
  b: '019f8250-89cc-73d3-9c1a-30007bced9f2',
  c: '019f8250-89cc-73d3-9c1a-30007bced9f3',
  cursor1: '4692b1ae-1af9-4147-879c-65c0b0b48ca1',
  cursor2: '4692b1ae-1af9-4147-879c-65c0b0b48ca2',
};

function rolloutText(id, prompt) {
  return [
    JSON.stringify({ timestamp: '2026-07-21T01:35:28.639Z', type: 'session_meta', payload: { session_id: id, cwd: '/home/user/dev/widget', originator: 'codex_exec' } }),
    JSON.stringify({ timestamp: '2026-07-21T01:35:30.000Z', type: 'event_msg', payload: { type: 'user_message', message: prompt } }),
  ].join('\n');
}

function cursorText(prompt) {
  return JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: `<user_query>\n${prompt}\n</user_query>` }] } });
}

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-history-inc-'));
  const codexRoot = path.join(dir, 'codex-home', 'sessions');
  const cursorRoot = path.join(dir, 'cursor-projects');
  const metadataFile = path.join(dir, 'provider-session-metadata.json');
  const day = path.join(codexRoot, '2026', '07', '21');
  await fs.mkdir(day, { recursive: true });
  const project = mungeCwd('/home/user/dev/widget');
  const rollout = (id) => path.join(day, `rollout-2026-07-21T01-35-28-${id}.jsonl`);
  const cursorFile = (id) => path.join(cursorRoot, project, 'agent-transcripts', id, `${id}.jsonl`);
  await fs.writeFile(rollout(IDS.a), rolloutText(IDS.a, 'First task.'));
  await fs.mkdir(path.dirname(cursorFile(IDS.cursor1)), { recursive: true });
  await fs.writeFile(cursorFile(IDS.cursor1), cursorText('Review the auth flow.'));
  return { dir, codexRoot, cursorRoot, metadataFile, day, project, rollout, cursorFile };
}

// Captures each watcher's listener so a test can report events by hand.
function fakeWatchers({ refuse = [] } = {}) {
  const listeners = new Map();
  const factory = (dir, _opts, listener) => {
    if (refuse.includes(dir)) throw new Error(`cannot watch ${dir}`);
    listeners.set(dir, listener);
    return { on() {}, close() {} };
  };
  const report = (dir, relative) => listeners.get(dir)('rename', relative);
  return { factory, report };
}

const options = (f, watchFactory) => ({
  codexRoot: f.codexRoot,
  cursorRoot: f.cursorRoot,
  metadataFile: f.metadataFile,
  debounceMs: 60_000,
  projectLabelForCwd: (cwd) => (cwd ? cwd.split('/').pop() : null),
  ...(watchFactory ? { watchFactory } : {}),
});

const KNOWN = ['/home/user/dev/widget'];

async function fullListing(f) {
  return createProviderHistory(options(f)).listSessions({ knownCwds: KNOWN });
}

test('after the first walk, a refresh with nothing reported reads no log', async (t) => {
  const f = await fixture();
  const w = fakeWatchers();
  const history = createProviderHistory(options(f, w.factory));
  history.start();
  t.after(() => history.close());
  const first = await history.listSessions({ knownCwds: KNOWN });
  assert.equal(first.length, 2);
  const stat = t.mock.method(fs, 'stat');
  const second = await history.listSessions({ knownCwds: KNOWN });
  const statted = stat.mock.calls.map((call) => String(call.arguments[0]));
  assert.deepStrictEqual(statted.filter((file) => !file.endsWith('session_index.jsonl') && !file.endsWith('provider-session-metadata.json')), [], 'only the title index and the links are checked');
  assert.deepStrictEqual(second, first);
});

test('reported new, changed and deleted logs list exactly as a fresh full walk does', async (t) => {
  const f = await fixture();
  const w = fakeWatchers();
  const history = createProviderHistory(options(f, w.factory));
  history.start();
  t.after(() => history.close());
  await history.listSessions({ knownCwds: KNOWN });

  const rel = (file, root) => path.relative(root, file);
  await fs.writeFile(f.rollout(IDS.b), rolloutText(IDS.b, 'Second task.'));
  w.report(f.codexRoot, rel(f.rollout(IDS.b), f.codexRoot));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await fs.appendFile(f.rollout(IDS.a), `\n${JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'done' } })}`);
  w.report(f.codexRoot, rel(f.rollout(IDS.a), f.codexRoot));
  await fs.rm(path.dirname(f.cursorFile(IDS.cursor1)), { recursive: true });
  w.report(f.cursorRoot, rel(f.cursorFile(IDS.cursor1), f.cursorRoot));
  await fs.mkdir(path.dirname(f.cursorFile(IDS.cursor2)), { recursive: true });
  await fs.writeFile(f.cursorFile(IDS.cursor2), cursorText('Add the export button.'));
  w.report(f.cursorRoot, rel(f.cursorFile(IDS.cursor2), f.cursorRoot));
  w.report(f.cursorRoot, path.join(f.project, 'worker.log')); // churn: lists nothing

  const incremental = await history.listSessions({ knownCwds: KNOWN });
  assert.deepStrictEqual(incremental, await fullListing(f));
  assert.deepStrictEqual(incremental.map((row) => row.id).sort(), [IDS.a, IDS.b, IDS.cursor2].sort());
});

test('an unreported log stays unseen until a nameless event forces a full walk', async (t) => {
  const f = await fixture();
  const w = fakeWatchers();
  const history = createProviderHistory(options(f, w.factory));
  history.start();
  t.after(() => history.close());
  await history.listSessions({ knownCwds: KNOWN });
  await fs.writeFile(f.rollout(IDS.c), rolloutText(IDS.c, 'Third task.'));
  const before = await history.listSessions({ knownCwds: KNOWN });
  assert.ok(!before.some((row) => row.id === IDS.c), 'incremental mode really skips unreported files');
  w.report(f.codexRoot, null);
  const after = await history.listSessions({ knownCwds: KNOWN });
  assert.ok(after.some((row) => row.id === IDS.c));
  assert.deepStrictEqual(after, await fullListing(f));
});

test('a new day folder brings in its sessions', async (t) => {
  const f = await fixture();
  const w = fakeWatchers();
  const history = createProviderHistory(options(f, w.factory));
  history.start();
  t.after(() => history.close());
  await history.listSessions({ knownCwds: KNOWN });
  const nextDay = path.join(f.codexRoot, '2026', '07', '22');
  await fs.mkdir(nextDay, { recursive: true });
  await fs.writeFile(path.join(nextDay, `rollout-2026-07-22T01-00-00-${IDS.c}.jsonl`), rolloutText(IDS.c, 'Next day.'));
  w.report(f.codexRoot, path.join('2026', '07', '22'));
  const rows = await history.listSessions({ knownCwds: KNOWN });
  assert.ok(rows.some((row) => row.id === IDS.c));
});

test('a root that cannot be watched keeps every refresh a full walk', async (t) => {
  const f = await fixture();
  const w = fakeWatchers({ refuse: [f.cursorRoot] });
  const history = createProviderHistory(options(f, w.factory));
  history.start();
  t.after(() => history.close());
  await history.listSessions({ knownCwds: KNOWN });
  await fs.mkdir(path.dirname(f.cursorFile(IDS.cursor2)), { recursive: true });
  await fs.writeFile(f.cursorFile(IDS.cursor2), cursorText('Unwatched root.'));
  const rows = await history.listSessions({ knownCwds: KNOWN });
  assert.ok(rows.some((row) => row.id === IDS.cursor2));
});

test('without started watchers every listing is a full walk (tests and one-shot callers)', async () => {
  const f = await fixture();
  const history = createProviderHistory(options(f));
  await history.listSessions({ knownCwds: KNOWN });
  await fs.writeFile(f.rollout(IDS.c), rolloutText(IDS.c, 'One-shot.'));
  const rows = await history.listSessions({ knownCwds: KNOWN });
  assert.ok(rows.some((row) => row.id === IDS.c));
});

// A provider folder that is not there is not a watch that failed (2026-12-25).
// Counted as one, a machine with no cursor, or a codex home that has never held
// a session, walked and statted every log of every provider on every refresh.

// As fakeWatchers, refusing what the real watcher refuses: a folder that is not there.
function presentWatchers() {
  const listeners = new Map();
  const factory = (dir, _opts, listener) => {
    if (!require('node:fs').existsSync(dir)) throw new Error(`cannot watch ${dir}`);
    listeners.set(dir, listener);
    return { on() {}, close() {} };
  };
  return { factory, listeners, report: (dir, relative) => listeners.get(dir)('rename', relative) };
}

async function manyRollouts(f, count) {
  const ids = [];
  for (let i = 0; i < count; i += 1) {
    const id = `019f8250-89cc-73d3-9c1a-${String(i).padStart(12, '0')}`;
    await fs.writeFile(f.rollout(id), rolloutText(id, `Task ${i}.`));
    ids.push(id);
  }
  return ids;
}

const logStats = (stat) => stat.mock.calls.map((call) => String(call.arguments[0])).filter((file) => file.endsWith('.jsonl') && !file.endsWith('session_index.jsonl'));

test('an absent cursor folder costs an unchanged refresh no walk of the codex logs', async (t) => {
  const f = await fixture();
  await fs.rm(f.cursorRoot, { recursive: true });
  await manyRollouts(f, 40);
  const w = presentWatchers();
  const history = createProviderHistory(options(f, w.factory));
  history.start();
  t.after(() => history.close());
  const first = await history.listSessions({ knownCwds: KNOWN });
  const stat = t.mock.method(fs, 'stat');
  for (let i = 0; i < 3; i += 1) assert.deepStrictEqual(await history.listSessions({ knownCwds: KNOWN }), first);
  assert.equal(logStats(stat).length, 0);
});

test('a cursor folder that appears is told of, and only it is walked', async (t) => {
  const f = await fixture();
  await fs.rm(f.cursorRoot, { recursive: true });
  await manyRollouts(f, 3);
  const w = presentWatchers();
  const history = createProviderHistory({ ...options(f, w.factory), debounceMs: 5 });
  history.start();
  t.after(() => history.close());
  await history.listSessions({ knownCwds: KNOWN });

  await fs.mkdir(path.dirname(f.cursorFile(IDS.cursor2)), { recursive: true });
  await fs.writeFile(f.cursorFile(IDS.cursor2), cursorText('First run of cursor.'));
  let told = false;
  history.emitter.once('changed', () => { told = true; });
  w.report(path.dirname(f.cursorRoot), path.basename(f.cursorRoot));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(told, 'the parent folder reports it, so the rail refreshes');

  const stat = t.mock.method(fs, 'stat');
  const rows = await history.listSessions({ knownCwds: KNOWN });
  assert.ok(rows.some((row) => row.id === IDS.cursor2));
  assert.deepStrictEqual(logStats(stat), [f.cursorFile(IDS.cursor2)]);
  stat.mock.restore();
  assert.deepStrictEqual(rows, await fullListing(f));
  // Watched from here on, like any other root.
  await fs.writeFile(f.cursorFile(IDS.cursor1), cursorText('Second chat.')).catch(async () => {
    await fs.mkdir(path.dirname(f.cursorFile(IDS.cursor1)), { recursive: true });
    await fs.writeFile(f.cursorFile(IDS.cursor1), cursorText('Second chat.'));
  });
  w.report(f.cursorRoot, path.relative(f.cursorRoot, f.cursorFile(IDS.cursor1)));
  assert.ok((await history.listSessions({ knownCwds: KNOWN })).some((row) => row.id === IDS.cursor1));
});

test('a codex home that does not exist yet costs nothing, and is found at the next listing', async (t) => {
  const f = await fixture();
  await manyRollouts(f, 3);
  const later = path.join(f.dir, 'later', 'codex-home');
  const w = presentWatchers();
  const history = createProviderHistory({
    ...options(f, w.factory),
    codexRoot: undefined,
    codexRoots: [
      { root: f.codexRoot, profileId: 'codex', configHome: path.dirname(f.codexRoot) },
      { root: path.join(later, 'sessions'), profileId: 'codex-2', configHome: later },
    ],
  });
  history.start();
  t.after(() => history.close());
  await history.listSessions({ knownCwds: KNOWN });
  const stat = t.mock.method(fs, 'stat');
  await history.listSessions({ knownCwds: KNOWN });
  assert.equal(logStats(stat).length, 0);

  // No folder above it exists either, so no watcher can report it: the next
  // listing looks.
  const day = path.join(later, 'sessions', '2026', '07', '21');
  await fs.mkdir(day, { recursive: true });
  const file = path.join(day, `rollout-2026-07-21T01-35-28-${IDS.b}.jsonl`);
  await fs.writeFile(file, rolloutText(IDS.b, 'On the second account.'));
  stat.mock.resetCalls();
  const rows = await history.listSessions({ knownCwds: KNOWN });
  assert.equal(rows.find((row) => row.id === IDS.b)?.profileId, 'codex-2');
  assert.deepStrictEqual(logStats(stat), [file]);
  assert.ok(w.listeners.has(path.join(later, 'sessions')), 'watched from here on');
  assert.ok(w.listeners.has(later), 'and its home, for renames and the archive');
});

test('a cursor chat of a folder ending in punctuation gets its folder back', async (t) => {
  const f = await fixture();
  const cwd = '/home/user/dev/demo-';
  const file = path.join(f.cursorRoot, 'home-user-dev-demo', 'agent-transcripts', IDS.cursor2, `${IDS.cursor2}.jsonl`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, cursorText('In the demo folder.'));
  const history = createProviderHistory(options(f));
  t.after(() => history.close());
  const rows = await history.listSessions({ knownCwds: [...KNOWN, cwd] });
  assert.equal(rows.find((row) => row.id === IDS.cursor2).cwd, cwd);
});

test('a day change with 200 logs checks the new file and its next line, not the whole store', async t => {
  const f = await fixture();
  await manyRollouts(f, 199);
  const w = presentWatchers();
  const history = createProviderHistory(options(f, w.factory));
  history.start();
  t.after(async () => { await history.close(); await fs.rm(f.dir, { recursive: true, force: true }); });
  const list = () => history.listSessions({ knownCwds: KNOWN });
  await list();
  const report = (file, type) => w.listeners.get(f.codexRoot)(type, path.relative(f.codexRoot, file));
  const stat = t.mock.method(fs, 'stat');
  const file = f.rollout(IDS.b);
  await fs.writeFile(file, rolloutText(IDS.b, 'New'));
  report(f.day, 'change'); // the only notice
  const added = await list();
  const createChecks = logStats(stat).length;
  stat.mock.resetCalls();
  await fs.appendFile(file, '\n{}');
  await fs.utimes(file, new Date(), new Date(Date.now() + 3000));
  report(file, 'change');
  report(f.day, 'rename');
  const appended = await list();
  const appendChecks = logStats(stat).length;
  assert.equal(added.length, 202);
  assert.deepStrictEqual(appended, await fullListing(f));
  assert.deepStrictEqual([createChecks, appendChecks], [1, 1]);
});

test('folder-only changes agree with a full walk through moves, a restore, a refusal and a missed append', async t => {
  const f = await fixture();
  const w = presentWatchers();
  const history = createProviderHistory(options(f, w.factory));
  history.start();
  t.after(async () => { await history.close(); await fs.rm(f.dir, { recursive: true, force: true }); });
  const list = () => history.listSessions({ knownCwds: KNOWN });
  const check = async (dir, root = f.codexRoot) => {
    w.listeners.get(root)('change', path.relative(root, dir));
    assert.deepStrictEqual(await list(), await fullListing(f));
  };
  await list();
  const staging = path.join(f.dir, 'incoming');
  const year = path.join(f.codexRoot, '2025');
  const day = path.join(year, '11', '01');
  await fs.mkdir(staging);
  const name = path.basename(f.rollout(IDS.c));
  await fs.writeFile(path.join(staging, name), rolloutText(IDS.c, 'Old'));
  await fs.mkdir(path.dirname(day), { recursive: true });
  await fs.rename(staging, day);
  await check(year);
  await fs.rename(day, staging);
  await check(path.dirname(day));
  await fs.rename(staging, day);
  await check(path.dirname(day));
  await fs.appendFile(f.rollout(IDS.a), '\n{}');
  await fs.utimes(f.rollout(IDS.a), new Date(), new Date(Date.now() + 5000));
  await check(f.day);
  await fs.rm(f.rollout(IDS.a));
  await check(f.day);
  const project = path.join(f.cursorRoot, f.project);
  await fs.mkdir(path.dirname(f.cursorFile(IDS.cursor2)));
  await fs.writeFile(f.cursorFile(IDS.cursor2), cursorText('Added'));
  await check(project, f.cursorRoot);
  await fs.rm(project, { recursive: true });
  await check(project, f.cursorRoot);
  const readdir = fs.readdir;
  const blocked = t.mock.method(fs, 'readdir', (dir, ...args) => dir === day
    ? Promise.reject(Object.assign(new Error('busy'), { code: 'EACCES' })) : readdir(dir, ...args));
  w.report(f.codexRoot, path.relative(f.codexRoot, day));
  assert.equal((await list()).length, 1);
  assert.ok(blocked.mock.calls.some(c => c.arguments[0] === f.codexRoot), 'refusal forces a full walk');
  blocked.mock.restore();
  await fs.rm(year, { recursive: true });
  await check(year);
});

test('a replacement sessions root is discovered from the home event alone', async t => {
  const f = await fixture();
  const w = presentWatchers();
  const history = createProviderHistory(options(f, w.factory));
  history.start();
  t.after(async () => { await history.close(); await fs.rm(f.dir, { recursive: true, force: true }); });
  const list = () => history.listSessions({ knownCwds: KNOWN });
  await list();
  const old = w.listeners.get(f.codexRoot);
  await fs.rename(f.codexRoot, path.join(f.dir, 'gone'));
  await fs.mkdir(f.day, { recursive: true });
  await fs.writeFile(f.rollout(IDS.b), rolloutText(IDS.b, 'Replacement'));
  w.report(path.dirname(f.codexRoot), 'sessions');
  assert.deepStrictEqual((await list()).map(r => r.id).sort(), [IDS.b, IDS.cursor1].sort());
  assert.notEqual(w.listeners.get(f.codexRoot), old);
  const oldCursor = w.listeners.get(f.cursorRoot);
  await fs.rename(f.cursorRoot, path.join(f.dir, 'old-projects'));
  await fs.mkdir(f.cursorRoot);
  w.report(path.dirname(f.cursorRoot), path.basename(f.cursorRoot));
  assert.deepStrictEqual((await list()).map(r => r.id), [IDS.b]);
  assert.notEqual(w.listeners.get(f.cursorRoot), oldCursor);
});
