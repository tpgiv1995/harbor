'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { createProviderHistory, formatLocal, mungeCwd } = require('../../src/main/providers/provider-history.js');

const CODEX_ID = '019f8250-89cc-73d3-9c1a-30007bced9ff';
const CURSOR_ID = '4692b1ae-1af9-4147-879c-65c0b0b48ca2';

async function buildFixtureRoots() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-history-'));
  const codexRoot = path.join(dir, 'codex-sessions');
  const cursorRoot = path.join(dir, 'cursor-projects');

  // Codex rollout in the dated layout, session_meta first (real shape).
  const codexDay = path.join(codexRoot, '2026', '07', '21');
  await fs.mkdir(codexDay, { recursive: true });
  const rollout = [
    JSON.stringify({ timestamp: '2026-07-21T01:35:28.639Z', type: 'session_meta', payload: { session_id: CODEX_ID, cwd: '/home/user/dev/widget', originator: 'codex_exec' } }),
    JSON.stringify({ timestamp: '2026-07-21T01:35:29.000Z', type: 'turn_context', payload: { model: 'gpt-5.6-sol' } }),
    JSON.stringify({ timestamp: '2026-07-21T01:35:30.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'Fix the flaky widget test.' } }),
  ].join('\n');
  await fs.writeFile(path.join(codexDay, `rollout-2026-07-21T01-35-28-${CODEX_ID}.jsonl`), rollout);

  // Cursor transcript in the munged-project layout.
  const munged = mungeCwd('/home/user/dev/widget');
  const cursorDir = path.join(cursorRoot, munged, 'agent-transcripts', CURSOR_ID);
  await fs.mkdir(cursorDir, { recursive: true });
  const cursorLines = [
    JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: '<timestamp>x</timestamp>\n<user_query>\nReview the widget auth flow.\n</user_query>' }] } }),
    JSON.stringify({ role: 'assistant', message: { content: [{ type: 'text', text: 'Looking now.' }] } }),
  ].join('\n');
  await fs.writeFile(path.join(cursorDir, `${CURSOR_ID}.jsonl`), cursorLines);

  // Noise that must not become rows: a non-uuid dir, a non-rollout file.
  await fs.mkdir(path.join(cursorRoot, munged, 'agent-transcripts', 'not-a-uuid'), { recursive: true });
  await fs.writeFile(path.join(codexDay, 'notes.txt'), 'not a rollout');

  return { dir, codexRoot, cursorRoot };
}

test('lists codex and cursor sessions in harbor-index row shape', async () => {
  const { dir, codexRoot, cursorRoot } = await buildFixtureRoots();
  const providerHistory = createProviderHistory({
    codexRoot,
    cursorRoot,
    projectLabelForCwd: (cwd) => (cwd ? cwd.split('/').pop() : null),
  });

  const rows = await providerHistory.listSessions({ knownCwds: ['/home/user/dev/widget'] });
  assert.equal(rows.length, 2);

  const codex = rows.find((r) => r.provider === 'codex');
  assert.equal(codex.id, CODEX_ID);
  assert.equal(codex.cwd, '/home/user/dev/widget', 'cwd from session_meta');
  assert.equal(codex.project, 'widget');
  assert.equal(codex.title, 'Fix the flaky widget test.');
  assert.match(codex.lastActive, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/, 'harbor-index local format');

  const cursor = rows.find((r) => r.provider === 'cursor');
  assert.equal(cursor.id, CURSOR_ID);
  assert.equal(cursor.cwd, '/home/user/dev/widget', 'cwd unmunged from knownCwds');
  assert.equal(cursor.project, 'widget');
  assert.equal(cursor.title, 'Review the widget auth flow.', 'user_query framing stripped by the real parser');

  // metaFor: the transcript-open resolver.
  assert.deepEqual(providerHistory.metaFor(CODEX_ID), {
    provider: 'codex',
    cwd: '/home/user/dev/widget',
    path: path.join(codexRoot, '2026', '07', '21', `rollout-2026-07-21T01-35-28-${CODEX_ID}.jsonl`),
  });
  assert.equal(providerHistory.metaFor('unknown-id'), null);

  await fs.rm(dir, { recursive: true, force: true });
});

test('cursor cwd recovery matches the run-collapsing munge Windows paths produce', async () => {
  // Cursor's real munge collapses every RUN of non-alphanumerics to one dash:
  // C:\dev\.orch\widget-lane -> C-dev-orch-widget-lane. Until 2026-08-23 the
  // unmunge map was keyed with Claude's per-character munge (C--dev--orch-...),
  // which no Windows cwd ever produces, so every cursor row on a Windows
  // machine listed with cwd null and its munged dir name as its project.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-history-'));
  const cursorRoot = path.join(dir, 'cursor-projects');
  const cursorDir = path.join(cursorRoot, 'C-dev-orch-widget-lane', 'agent-transcripts', CURSOR_ID);
  await fs.mkdir(cursorDir, { recursive: true });
  await fs.writeFile(
    path.join(cursorDir, `${CURSOR_ID}.jsonl`),
    JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: 'Port the lane.' }] } }),
  );

  const providerHistory = createProviderHistory({ codexRoot: path.join(dir, 'codex-sessions'), cursorRoot });
  const rows = await providerHistory.listSessions({ knownCwds: ['C:\\dev\\.orch\\widget-lane'] });
  const cursor = rows.find((r) => r.provider === 'cursor');
  assert.equal(cursor.cwd, 'C:\\dev\\.orch\\widget-lane', 'Windows cwd unmunged from knownCwds');

  assert.equal(mungeCwd('C:\\dev\\.orch\\widget-lane'), 'C-dev-orch-widget-lane');
  // A dotted username is the point of this fixture, not whose it is.
  assert.equal(mungeCwd('/home/ada.lovelace/dev/widget'), 'home-ada-lovelace-dev-widget');

  await fs.rm(dir, { recursive: true, force: true });
});

test('an unmatchable cursor project still lists, labeled by its munged dir, cwd null', async () => {
  const { dir, codexRoot, cursorRoot } = await buildFixtureRoots();
  const providerHistory = createProviderHistory({ codexRoot, cursorRoot });
  const rows = await providerHistory.listSessions({ knownCwds: [] });
  const cursor = rows.find((r) => r.provider === 'cursor');
  assert.equal(cursor.cwd, null, 'never a guessed cwd');
  assert.equal(cursor.project, 'home-user-dev-widget', 'honest munged label');
  await fs.rm(dir, { recursive: true, force: true });
});

// 2026-12-30: a folder no Claude or Codex session was ever in had only its munged name, so
// Harbor could neither open it nor see that it was scratch.
test('a cursor project says its own folder when no other session names it', async () => {
  const { dir, codexRoot, cursorRoot } = await buildFixtureRoots();
  const note = path.join(cursorRoot, 'home-user-dev-widget', '.workspace-trusted');
  await fs.writeFile(note, JSON.stringify({ trustedAt: 'x', workspacePath: '/home/user/dev/widget', trustMethod: 'cli-flag' }));
  const list = async (knownCwds) => (await createProviderHistory({ codexRoot, cursorRoot }).listSessions({ knownCwds })).find((r) => r.provider === 'cursor');
  assert.deepEqual([(await list([])).cwd, (await list([])).project], ['/home/user/dev/widget', 'widget']);
  for (const broken of ['{"workspacePath": 7}', '{', '']) {
    await fs.writeFile(note, broken);
    assert.equal((await list([])).cwd, null, `never a guess from ${broken}`);
  }
  await fs.rm(dir, { recursive: true, force: true });
});

// 2026-12-30: five test runs in folders deleted since stood in the rail as projects.
test('a cursor project whose folder is deleted is marked, one whose folder is there is not', async () => {
  const { dir, codexRoot, cursorRoot } = await buildFixtureRoots();
  const note = path.join(cursorRoot, 'home-user-dev-widget', '.workspace-trusted');
  const row = async (workspacePath, knownCwds = []) => {
    await fs.writeFile(note, JSON.stringify({ workspacePath }));
    return (await createProviderHistory({ codexRoot, cursorRoot }).listSessions({ knownCwds })).find((r) => r.provider === 'cursor');
  };
  const { mergeSidebarModel, filterProjects } = require('../../src/shared/sidebar-model.cjs');
  const shown = (r) => filterProjects(mergeSidebarModel({ historySessions: [r] }), {}).projects.length;
  const gone = await row(path.join(dir, 'deleted'));
  const there = await row(dir);
  assert.deepEqual([gone.folderGone, there.folderGone], [true, undefined]);
  assert.equal(gone.cwd, path.join(dir, 'deleted'), 'and it still says where it was');
  assert.equal(shown({ ...gone, project: 'widget', cwd: 'C:\\dev\\widget' }), 0);
  assert.equal(shown({ ...there, project: 'widget', cwd: 'C:\\dev\\widget' }), 1);
  if (process.platform === 'win32') {
    assert.equal((await row('/home/user/dev/widget')).folderGone, undefined, 'another computer');
    const free = [...'QXYZ'].find((d) => !require('node:fs').existsSync(`${d}:\\`));
    if (free) assert.equal((await row(`${free}:\\dev\\widget`)).folderGone, undefined, 'a drive that is not plugged in');
  }
  await fs.rm(dir, { recursive: true, force: true });
});

test('missing provider roots produce empty lists, not errors', async () => {
  const providerHistory = createProviderHistory({
    codexRoot: '/nonexistent/codex',
    cursorRoot: '/nonexistent/cursor',
  });
  assert.deepEqual(await providerHistory.listSessions({}), []);
});

test('formatLocal round-trips through the sidebar date parser', () => {
  const { parseLocalDateTime } = require('../../src/shared/date-roll.cjs');
  const now = Date.now();
  const parsed = parseLocalDateTime(formatLocal(now));
  assert.ok(Math.abs(parsed.getTime() - now) < 61_000, 'minute precision');
});

test('configured Codex homes are all scanned and retain owning profile metadata', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-homes-'));
  const homes = [path.join(dir, 'codex-a'), path.join(dir, 'codex-b')];
  const ids = [CODEX_ID, '019f8250-89cc-73d3-9c1a-30007bced900'];
  for (let i = 0; i < homes.length; i += 1) {
    const day = path.join(homes[i], 'sessions', '2026', '08', String(29 + i));
    await fs.mkdir(day, { recursive: true });
    await fs.writeFile(path.join(day, `rollout-stamp-${ids[i]}.jsonl`), [
      JSON.stringify({ timestamp: new Date().toISOString(), type: 'session_meta', payload: { cwd: `/work/${i}` } }),
      JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'user_message', message: `home ${i}` } }),
    ].join('\n'));
  }
  const history = createProviderHistory({
    homedir: dir,
    cursorRoot: path.join(dir, 'no-cursor'),
    metadataFile: path.join(dir, 'metadata.json'),
    profiles: homes.map((configHome, i) => ({ id: `codex-${i}`, provider: 'codex', configHome })),
  });
  const rows = await history.listSessions();
  assert.deepEqual(rows.map((row) => [row.id, row.profileId, row.configHome]), [
    [ids[0], 'codex-0', homes[0]],
    [ids[1], 'codex-1', homes[1]],
  ]);
  await fs.rm(dir, { recursive: true, force: true });
});

test('keeper-linked Cursor cwd survives provider-history reconstruction without asserting liveness', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-metadata-'));
  const cursorRoot = path.join(dir, 'cursor-projects');
  const transcript = path.join(cursorRoot, 'unrecoverable-project', 'agent-transcripts', CURSOR_ID, `${CURSOR_ID}.jsonl`);
  await fs.mkdir(path.dirname(transcript), { recursive: true });
  await fs.writeFile(transcript, JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: 'Remember cwd' }] } }));
  const options = { codexRoot: path.join(dir, 'no-codex'), cursorRoot, metadataFile: path.join(dir, 'metadata.json') };
  const first = createProviderHistory(options);
  await first.rememberKeeperIdentity({ id: CURSOR_ID, provider: 'cursor', cwd: 'C:\\dev\\durable-cursor' });
  const rebuilt = createProviderHistory(options);
  const row = (await rebuilt.listSessions({ knownCwds: [] }))[0];
  assert.equal(row.cwd, 'C:\\dev\\durable-cursor');
  assert.equal(Object.hasOwn(row, 'live'), false);
  assert.equal(Object.hasOwn(row, 'isLive'), false);
  await fs.rm(dir, { recursive: true, force: true });
});

test('rail titles skip attachment framing and read past a large Codex metadata record', async () => {
  const { dir, codexRoot, cursorRoot } = await buildFixtureRoots();
  try {
    const file = path.join(codexRoot, '2026', '07', '21', `rollout-2026-07-21T01-35-28-${CODEX_ID}.jsonl`);
    const meta = { type: 'session_meta', payload: { cwd: '/home/user/dev/widget', instructions: 'x'.repeat(300000) } };
    const prompt = { type: 'event_msg', payload: { type: 'user_message', message: '# Files mentioned by the user:\n\n## screenshot.png\nImage attachment: true\n\n## My request:\nMake the sidebar easier to read\n<image name="Image #1">' } };
    await fs.writeFile(file, [meta, prompt].map(x => JSON.stringify(x)).join('\n'));
    const history = createProviderHistory({ codexRoot, cursorRoot });
    const row = (await history.listSessions({})).find(r => r.provider === 'codex');
    assert.equal(row.title, 'Make the sidebar easier to read');
    assert.equal(row.isInternalSession, false);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('guardian sessions are identified by metadata and get a readable searchable title', async () => {
  const { dir, codexRoot, cursorRoot } = await buildFixtureRoots();
  try {
    const file = path.join(codexRoot, '2026', '07', '21', `rollout-2026-07-21T01-35-28-${CODEX_ID}.jsonl`);
    const meta = { type: 'session_meta', payload: { cwd: '/home/user/dev/widget', source: { subagent: { other: 'guardian' } } } };
    const prompt = { type: 'event_msg', payload: { type: 'user_message', message: 'The following is the Codex agent history\nuser: Fix the sidebar\n>>> TRANSCRIPT START' } };
    await fs.writeFile(file, [meta, prompt].map(x => JSON.stringify(x)).join('\n'));
    const row = (await createProviderHistory({ codexRoot, cursorRoot }).listSessions({})).find(r => r.provider === 'codex');
    assert.equal(row.isInternalSession, true);
    assert.equal(row.title, 'Action review: Fix the sidebar');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Codex native names override prompt titles and refresh when only the name index changes', async () => {
  const { dir, codexRoot, cursorRoot } = await buildFixtureRoots();
  try {
    const index = path.join(dir, 'session_index.jsonl');
    const history = createProviderHistory({ codexRoot, cursorRoot });
    await fs.writeFile(index, JSON.stringify({ id: CODEX_ID, thread_name: 'Exact Codex name', updated_at: '2026-09-29' }) + '\n');
    assert.equal((await history.listSessions({})).find(r => r.provider === 'codex').title, 'Exact Codex name');
    await fs.appendFile(index, JSON.stringify({ id: CODEX_ID, thread_name: 'Renamed in Codex', updated_at: '2026-09-30' }) + '\n');
    assert.equal((await history.listSessions({})).find(r => r.provider === 'codex').title, 'Renamed in Codex');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a compressed Codex rollout keeps its rail title, folder and readable transcript', async t => {
  const { dir, codexRoot, cursorRoot } = await buildFixtureRoots();
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const plain = path.join(codexRoot,'2026','07','21','rollout-2026-07-21T01-35-28-' + CODEX_ID + '.jsonl');
  const archived = plain + '.zst';
  const contents = await fs.readFile(plain, 'utf8') + '\n';
  await fs.writeFile(archived, require('node:zlib').zstdCompressSync(contents));
  await fs.unlink(plain);
  const history = createProviderHistory({codexRoot,cursorRoot,homedir:dir});
  const row = (await history.listSessions()).find(r => r.id === CODEX_ID);
  assert.equal(row?.title,'Fix the flaky widget test.');
  assert.equal(row.cwd,'/home/user/dev/widget');
  const {readTailLines} = require('../../src/main/providers/transcript.js');
  assert.match((await readTailLines(row.path)).join('\n'), /Fix the flaky widget test/);
  const provider = require('../../src/main/providers/transcript.js').createTranscriptProvider({
    getSessionMeta: async () => row, contextCacheDir: dir, providerHome: dir,
    watchFactory: () => ({on() {}, close() {}}),
  });
  t.after(() => provider.closeAll());
  const updates = [];
  provider.emitter.on('update', update => updates.push(update));
  assert.equal((await provider.open(CODEX_ID, {provider:'codex'})).ok, true);
  assert.ok(updates.some(u => u.replace?.some(b => b.text === row.title)));
  const answer = JSON.stringify({type:'event_msg',payload:{type:'agent_message',message:'Resumed.'}}) + '\n';
  await fs.writeFile(plain, contents + answer);
  await fs.unlink(archived);
  await provider.refresh(CODEX_ID);
  assert.ok(updates.some(u => u.append?.some(b => b.text === 'Resumed.')));
  await fs.writeFile(archived, require('node:zlib').zstdCompressSync(contents + answer));
  await fs.unlink(plain);
  await provider.refresh(CODEX_ID);
  assert.equal(updates.flatMap(u => u.append || []).filter(b => b.text === 'Resumed.').length, 1);
});

test('incremental tool declarations do not consume the Codex rail title budget', async t => {
  const {dir,codexRoot,cursorRoot} = await buildFixtureRoots();
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const file = path.join(codexRoot,'2026','07','21','rollout-2026-07-21T01-35-28-'+CODEX_ID+'.jsonl');
  const [meta,...body] = (await fs.readFile(file,'utf8')).split('\n');
  const tools = JSON.stringify({type:'response_item',payload:{type:'additional_tools',tools:[{description:'a'.repeat(5 * 1024 * 1024)}]}});
  await fs.writeFile(file,[meta,tools,...body].join('\n'));
  const history = createProviderHistory({codexRoot,cursorRoot,homedir:dir});
  const row = (await history.listSessions()).find(row => row.id === CODEX_ID);
  assert.equal(row.firstPrompt,'Fix the flaky widget test.');
});

// Codex keeps its log open, and Windows leaves the file's time at the moment it was opened.
// A session at work for hours stood in the lists as hours old (2027-01-01).
test('a Codex session was last active when its last line says, not when Windows says its log was written', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-history-written-'));
  const codexRoot = path.join(dir, 'codex-sessions');
  const day = path.join(codexRoot, '2026', '07', '21');
  await fs.mkdir(day, { recursive: true });
  const file = path.join(day, `rollout-2026-07-21T01-35-28-${CODEX_ID}.jsonl`);
  const opened = new Date('2026-07-21T01:35:28.000Z');
  const line = (timestamp, payload, type = 'event_msg') => `${JSON.stringify({ timestamp, type, payload })}\n`;
  const write = async (text) => { await fs.appendFile(file, text); await fs.utimes(file, opened, opened); };
  await write(line('2026-07-21T01:35:28.639Z', { session_id: CODEX_ID, cwd: '/home/user/dev/widget', originator: 'codex-tui' }, 'session_meta')
    + line('2026-07-21T01:35:30.000Z', { type: 'user_message', message: 'Fix the flaky widget test.' }));
  const { savedRows } = require('../support/saved-rows.js');
  const saved = savedRows(path.join(dir, 'catalog.db'));
  const open = () => createProviderHistory({ codexRoot, cursorRoot: path.join(dir, 'none'), metadataFile: path.join(dir, 'meta.json'), saved });
  const history = open();
  t.after(() => { history.close(); return fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const look = async (from = history, how = 'listSessions') => (await from[how]()).find((row) => row.id === CODEX_ID);

  // Four and a half hours on, in the same file, with the same file time.
  await write(line('2026-07-21T06:05:00.000Z', { type: 'token_count' }));
  let row = await look();
  assert.equal(row.lastWriteMs, Date.parse('2026-07-21T06:05:00.000Z'));
  assert.equal(row.lastActive, formatLocal(Date.parse('2026-07-21T06:05:00.000Z')));
  assert.equal(row.title, 'Fix the flaky widget test.');
  assert.equal(history.codexLogs()[0].mtimeMs, opened.getTime(), 'who keeps what it read under the size and time of the file gets that time');

  // One line longer than the first look back, then half a line: the last whole time counts.
  await write(line('2026-07-21T07:00:00.000Z', { type: 'item_completed', item: { text: 'x'.repeat(300_000) } }) + '{"timestamp":"2026-07-2');
  row = await look();
  assert.equal(row.lastWriteMs, Date.parse('2026-07-21T07:00:00.000Z'));

  // A start shows the same before it asks one file.
  const next = open();
  t.after(() => next.close());
  assert.equal((await look(next, 'listSaved')).lastWriteMs, Date.parse('2026-07-21T07:00:00.000Z'));

  // A file time after the last line stands, as it always did.
  const later = new Date('2026-07-22T00:00:00.000Z');
  await fs.utimes(file, later, later);
  row = await look(open());
  assert.equal(row.lastWriteMs, later.getTime());
  assert.ok(!('fileMs' in row));
});

test('a Codex row an earlier Harbor saved without that time is read again in the background', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'provider-history-rewritten-'));
  const codexRoot = path.join(dir, 'codex-sessions');
  const day = path.join(codexRoot, '2026', '07', '21');
  await fs.mkdir(day, { recursive: true });
  const file = path.join(day, `rollout-2026-07-21T01-35-28-${CODEX_ID}.jsonl`);
  await fs.writeFile(file, [
    JSON.stringify({ timestamp: '2026-07-21T01:35:28.639Z', type: 'session_meta', payload: { session_id: CODEX_ID, cwd: '/home/user/dev/widget' } }),
    JSON.stringify({ timestamp: '2026-07-21T06:05:00.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'widget' } })].join('\n'));
  const opened = new Date('2026-07-21T01:35:28.000Z');
  await fs.utimes(file, opened, opened);
  const { size, mtimeMs } = await fs.stat(file);
  const { FACTS_FORMAT } = require('../../src/main/providers/provider-history.js');
  const { savedRows } = require('../support/saved-rows.js');
  const saved = savedRows(path.join(dir, 'catalog.db'));
  saved.save({ put: [{ provider: 'codex', id: CODEX_ID, path: file, size, mtimeMs, format: FACTS_FORMAT,
    facts: { cwd: '/home/user/dev/widget', firstUser: 'widget', lineage: null } }], gone: [] });
  const history = createProviderHistory({ codexRoot, cursorRoot: path.join(dir, 'none'), metadataFile: path.join(dir, 'meta.json'), saved });
  t.after(() => { history.close(); return fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  assert.equal((await history.listSessions())[0].lastWriteMs, opened.getTime(), 'what was saved is shown first');
  assert.equal((await history.migrateEntries()).changed, 1);
  assert.equal((await history.listSessions())[0].lastWriteMs, Date.parse('2026-07-21T06:05:00.000Z'));
});
