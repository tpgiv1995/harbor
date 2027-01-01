'use strict';

// The two scans Harbor's window waits on resume from disk instead of starting
// cold on every launch (2026-10-09: 12.5s + 13s of a 75s launch). Each proof
// is two-sided: a file's bytes are changed while its size and mtime are kept,
// so a scan that TRUSTED the cache still reports the old content (it did not
// read the file) while a cold scan reports the new content (the file really
// changed). A moved stamp or a foreign format must fall back to reading.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { READER, createProviderHistory } = require('../../src/main/providers/provider-history.js');
const { savedRows } = require('../support/saved-rows.js');
const { createScanner } = require('../../src/main/providers/delegations-worker.js');
const { createDelegationIndex } = require('../../src/main/providers/delegations.js');
const bg = require('../../src/main/providers/background-tasks.js');

const CODEX_ID = '019f8250-89cc-73d3-9c1a-30007bced9ff';
const STAMP_S = 1_700_000_000; // a round mtime, so restoring it is exact

function tmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRollout(file, prompt) {
  fs.writeFileSync(file, [
    JSON.stringify({ timestamp: '2026-07-21T01:35:28.639Z', type: 'session_meta', payload: { session_id: CODEX_ID, cwd: '/home/user/dev/widget', originator: 'codex_exec' } }),
    JSON.stringify({ timestamp: '2026-07-21T01:35:30.000Z', type: 'event_msg', payload: { type: 'user_message', message: prompt } }),
  ].join('\n'));
  fs.utimesSync(file, STAMP_S, STAMP_S);
}

test('codex/cursor rows come from the saved head facts when the file is unchanged, and from the file when it moved', async (t) => {
  const dir = tmp(t, 'harbor-facts-cache-');
  const codexRoot = path.join(dir, 'codex-sessions');
  const day = path.join(codexRoot, '2026', '07', '21');
  fs.mkdirSync(day, { recursive: true });
  const rollout = path.join(day, `rollout-2026-07-21T01-35-28-${CODEX_ID}.jsonl`);
  const saved = savedRows(path.join(dir, 'catalog.db'));
  const launch = (kept = saved, how = 'listSessions') => createProviderHistory({ codexRoot, cursorRoot: path.join(dir, 'none'), metadataFile: path.join(dir, 'meta.json'), saved: kept })[how]()
    .then((rows) => rows.find((row) => row.id === CODEX_ID));

  writeRollout(rollout, 'Fix the flaky widget test.');
  assert.equal((await launch()).title, 'Fix the flaky widget test.', 'first launch reads the file');
  assert.equal(saved.of(rollout).facts.firstUser, 'Fix the flaky widget test.', 'and saves what it read');

  // Same length, same mtime, different words.
  writeRollout(rollout, 'Fix the flaky gadget test.');
  assert.equal((await launch(null)).title, 'Fix the flaky gadget test.', 'control: the file really changed');
  assert.equal((await launch()).title, 'Fix the flaky widget test.', 'a fresh launch trusted the saved facts and never read the file');

  fs.utimesSync(rollout, STAMP_S + 60, STAMP_S + 60);
  assert.equal((await launch()).title, 'Fix the flaky gadget test.', 'a moved mtime is a reread');

  // What was saved comes without asking the file, even when that is gone; the look finds out.
  fs.rmSync(rollout);
  assert.equal((await launch(saved, 'listSaved')).title, 'Fix the flaky gadget test.');
  assert.equal(await launch(), undefined);
  assert.equal(saved.of(rollout), null, 'and it is forgotten');
});

const readerEdited = () => {
  const { status } = require('node:child_process').spawnSync('git', ['diff', '--quiet', 'HEAD', '--', 'src/main/providers', 'src/shared/claude-turn-state.cjs'], { cwd: path.join(__dirname, '..', '..'), windowsHide: true, stdio: 'ignore' });
  return status === 1; // 1: edited. Anything else (no git, an exported copy) is held to it.
};
test('the catalog imports unchanged stage 1 head facts without a background reread', async (t) => {
  const dir = tmp(t, 'harbor-facts-import-');
  const codexRoot = path.join(dir, 'sessions');
  const file = path.join(codexRoot, '2026', '07', '21', `rollout-2026-07-21T01-35-28-${CODEX_ID}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeRollout(file, 'widget');
  const { size, mtimeMs } = fs.statSync(file);
  const saved = savedRows(path.join(dir, 'catalog.db'));
  // The two reader fingerprints before the move, for CRLF and LF checkouts.
  const crlf = fs.readFileSync(require.resolve('../../src/main/providers/provider-history.js'), 'utf8').includes('\r\n');
  saved.save({ put: [{ provider: 'codex', id: CODEX_ID, path: file, size, mtimeMs,
    format: `${crlf ? '1491d28f2cab1809' : 'de855f9475efa9c4'}:written`,
    facts: { cwd: '/home/user/dev/widget', firstUser: 'widget', lineage: null } }], gone: [] });
  const provider = createProviderHistory({ codexRoot, cursorRoot: path.join(dir, 'none'), metadataFile: path.join(dir, 'meta.json'), saved });
  t.after(() => provider.close());
  const [row] = await provider.listSessions();
  assert.equal(row.title, 'widget');
  // Edits that are not committed are another reader, and read again by right. Then the reader as committed is held to it by
  // its fingerprint: skipping it let an edit pass every run in such a copy and stop at the public gate (2026-12-29).
  if (readerEdited()) {
    const hash = require('node:crypto').createHash('sha1');
    const providers = path.join(__dirname, '..', '..', 'src', 'main', 'providers');
    for (const file of READER) {
      const { status, stdout } = require('node:child_process').spawnSync('git', ['show', `HEAD:./${path.basename(file)}`],
        { cwd: path.dirname(path.join(providers, file)), windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
      assert.equal(status, 0, file);
      hash.update(stdout);
    }
    assert.equal(require('../../src/main/providers/provider-fact-formats.js')[hash.digest('hex').slice(0, 16)], 'de855f9475efa9c4',
      'the committed reader has a new fingerprint: list it in provider-fact-formats.js if it stores the same facts');
    return;
  }
  assert.deepEqual(await provider.migrateEntries(), { changed: 0, remaining: 0 });
  assert.ok(!row.unread);
});

test('what another release read is shown, and read again in the background', async (t) => {
  const dir = tmp(t, 'harbor-facts-release-');
  const codexRoot = path.join(dir, 'codex-sessions');
  const day = path.join(codexRoot, '2026', '07', '21');
  fs.mkdirSync(day, { recursive: true });
  const rollout = path.join(day, `rollout-2026-07-21T01-35-28-${CODEX_ID}.jsonl`);
  writeRollout(rollout, 'As this release reads it.');
  const { size, mtimeMs } = fs.statSync(rollout);
  const saved = savedRows(path.join(dir, 'catalog.db'));
  saved.save({ put: [{ provider: 'codex', id: CODEX_ID, path: rollout, size, mtimeMs, format: 'another release', facts: { cwd: 'C:\\synthetic\\project', firstUser: 'As it was read before', lineage: null, isInternalSession: false } }], gone: [] });
  const provider = createProviderHistory({ codexRoot, cursorRoot: path.join(dir, 'none'), metadataFile: path.join(dir, 'meta.json'), saved });
  t.after(() => provider.close());
  assert.equal((await provider.listSessions())[0].firstPrompt, 'As it was read before');
  assert.deepEqual(await provider.migrateEntries(8), { changed: 1, remaining: 0 });
  assert.equal((await provider.listSessions())[0].firstPrompt, 'As this release reads it.');
  assert.deepEqual([saved.of(rollout).facts.firstUser, saved.of(rollout).mtimeMs], ['As this release reads it.', mtimeMs]);
});

const stamp = (n) => new Date(100000 + n * 1000).toISOString();
const launchLines = () => [
  { type: 'assistant', timestamp: stamp(0), message: { content: [{ type: 'tool_use', id: 'tool', name: 'Bash', input: { description: 'Long build', command: 'npm run build' } }] } },
  { type: 'user', timestamp: stamp(1), message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'Command running in background with ID: old.' }] } },
].map((row) => JSON.stringify(row)).join('\n') + '\n';
const doneLine = () => {
  const text = '<task-notification><task-id>old</task-id><status>completed</status><summary>done</summary></task-notification>';
  return `${JSON.stringify({ type: 'queue-operation', timestamp: stamp(5), operation: 'enqueue', content: text, attachment: { type: 'queued_command', prompt: text }, message: { content: text } })}\n`;
};
// The prefix overwritten in place with blanks of the same length: the launch
// is gone from the bytes, so only a scan that RESUMED past it still knows it.
const blankPrefix = (file, length) => {
  const fd = fs.openSync(file, 'r+');
  fs.writeSync(fd, Buffer.alloc(length - 1, 0x20), 0, length - 1, 0);
  fs.closeSync(fd);
};

test('the fold cache of the version before remains usable', async (t) => {
  const dir = tmp(t, 'harbor-compatible-cache-');
  const transcript = path.join(dir, 'background.jsonl'); const cacheFile = path.join(dir, 'fold.json');
  const prefix = launchLines(); fs.writeFileSync(transcript, prefix);
  const first = createScanner(); await first(transcript); await first.save(cacheFile);
  const cached = JSON.parse(fs.readFileSync(cacheFile)); cached.format = 'da8a47743f347015'; fs.writeFileSync(cacheFile, JSON.stringify(cached));
  blankPrefix(transcript, Buffer.byteLength(prefix)); fs.appendFileSync(transcript, doneLine());
  const second = createScanner(); second.load(cacheFile);
  assert.equal((await second(transcript)).state.tasks.old?.status, 'completed', 'IPC changes do not invalidate unchanged background folds');
});

test('the background fold resumes from its saved offset in a new scanner, and a foreign format starts over', async (t) => {
  const dir = tmp(t, 'harbor-fold-cache-');
  const file = path.join(dir, 'parent.jsonl');
  const cacheFile = path.join(dir, 'background-fold.json');
  const prefix = launchLines();
  fs.writeFileSync(file, prefix);

  const first = createScanner();
  assert.equal(bg.backgroundSnapshot((await first(file)).state).outstanding[0].id, 'old');
  await first.save(cacheFile);

  blankPrefix(file, Buffer.byteLength(prefix));
  fs.appendFileSync(file, doneLine());

  const cold = createScanner();
  assert.equal(Object.keys((await cold(file)).state.tasks).length, 0, 'control: the launch is gone from the bytes');

  const resumed = createScanner();
  resumed.load(cacheFile);
  const tasks = (await resumed(file)).state.tasks;
  assert.equal(tasks.old?.status, 'completed', 'resumed past the blanked prefix and folded only the appended notice');

  const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  saved.format = 'produced-by-other-code';
  fs.writeFileSync(cacheFile, JSON.stringify(saved));
  const foreign = createScanner();
  foreign.load(cacheFile);
  assert.equal(Object.keys((await foreign(file)).state.tasks).length, 0, 'a foreign format is never trusted');
});

test('through the real worker: a second index with the same cache file resumes where the first stopped', async (t) => {
  const dir = tmp(t, 'harbor-fold-worker-');
  const file = path.join(dir, 'parent.jsonl');
  const cacheFile = path.join(dir, 'background-fold.json');
  const prefix = launchLines();
  fs.writeFileSync(file, prefix);
  const row = { id: 'parent', path: file, lastActive: new Date().toISOString() };

  const first = createDelegationIndex({}, { cacheFile });
  assert.equal((await first.scan([row])).parents[0].background.outstanding[0].id, 'old');
  // The worker replies first and saves after; wait for the file.
  for (let i = 0; i < 100 && !fs.existsSync(cacheFile); i += 1) await new Promise((r) => setTimeout(r, 20));
  first.close();
  assert.ok(fs.existsSync(cacheFile), 'the worker saved its fold');

  blankPrefix(file, Buffer.byteLength(prefix));
  fs.appendFileSync(file, doneLine());

  const second = createDelegationIndex({}, { cacheFile });
  let tasks;
  try {
    tasks = (await second.scan([row])).parents[0].background.tasks;
    // Let its own post-reply save land before the directory is removed.
    const savedAt = fs.statSync(cacheFile).mtimeMs;
    for (let i = 0; i < 100 && fs.statSync(cacheFile).mtimeMs === savedAt; i += 1) await new Promise((r) => setTimeout(r, 20));
  } finally {
    second.close();
  }
  assert.equal(tasks.find((task) => task.id === 'old')?.status, 'completed', 'the new worker resumed from the saved offset');
});
