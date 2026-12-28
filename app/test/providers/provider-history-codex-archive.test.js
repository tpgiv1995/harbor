'use strict';

// Archived Codex chats on the rail, and which writes in a Codex home refresh it.
// Every record below is SYNTHETIC, in the real record shapes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createProviderHistory } = require('../../src/main/providers/provider-history.js');

const noZstd = typeof zlib.zstdCompressSync !== 'function' && 'runtime has no zstd';
const ACTIVE_ID = '019f8250-89cc-73d3-9c1a-30007bced9ff';
const ARCHIVED_ID = '019f4d0b-373e-7102-969b-2b45933cbdfb';

const rollout = (id, prompt) => [
  { timestamp: '2026-07-10T12:20:08.000Z', type: 'session_meta', payload: { id, timestamp: '2026-07-10T12:20:08.000Z', cwd: '/home/user/dev/widget', originator: 'codex_cli_rs' } },
  { timestamp: '2026-07-10T12:20:09.000Z', type: 'event_msg', payload: { type: 'user_message', message: prompt } },
].map((row) => JSON.stringify(row)).join('\n');
const fileFor = (id) => `rollout-2026-07-10T12-20-08-${id}.jsonl`;

function fixture(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'provider-codex-archive-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, '.codex');
  const day = path.join(home, 'sessions', '2026', '07', '10');
  const archive = path.join(home, 'archived_sessions');
  fs.mkdirSync(day, { recursive: true });
  const provider = createProviderHistory({
    codexRoots: [{ root: path.join(home, 'sessions'), profileId: null, configHome: home }],
    cursorRoot: path.join(dir, 'none'),
    metadataFile: path.join(dir, 'cache', 'provider-session-metadata.json'),
    ...extra,
  });
  t.after(() => provider.close());
  return { home, day, archive, provider };
}

const until = async (check, ms = 5000) => {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return true;
};

test('an archived chat lists with its flag and its own name, and a copy that is still active wins', { skip: noZstd }, async (t) => {
  const { home, day, archive, provider } = fixture(t);
  fs.mkdirSync(archive);
  fs.writeFileSync(path.join(archive, `${fileFor(ARCHIVED_ID)}.zst`), zlib.zstdCompressSync(Buffer.from(rollout(ARCHIVED_ID, 'Archived spike.'))));
  fs.writeFileSync(path.join(archive, fileFor(ACTIVE_ID)), rollout(ACTIVE_ID, 'Stale archived copy.'));
  fs.writeFileSync(path.join(archive, 'notes.txt'), 'not a session');
  fs.writeFileSync(path.join(day, fileFor(ACTIVE_ID)), rollout(ACTIVE_ID, 'Active prompt.'));
  fs.writeFileSync(path.join(home, 'session_index.jsonl'), `${JSON.stringify({ id: ARCHIVED_ID, thread_name: 'Named spike', updated_at: '2026-07-11T00:00:00Z' })}\n`);

  assert.equal(provider.codexLogs(), null, 'nothing is claimed before the first listing');
  // The second pass answers from memory; both say the same.
  for (let pass = 0; pass < 2; pass += 1) {
    const rows = await provider.listSessions({});
    assert.deepEqual(rows.map((row) => [row.id, row.title, row.archived]).sort(), [
      [ARCHIVED_ID, 'Named spike', true],
      [ACTIVE_ID, 'Active prompt.', undefined],
    ]);
  }
  assert.equal(provider.metaFor(ACTIVE_ID).path, path.join(day, fileFor(ACTIVE_ID)));
  const logs = provider.codexLogs();
  assert.deepEqual(logs.map((log) => log.sessionId).sort(), [ARCHIVED_ID, ACTIVE_ID]);
  assert.ok(logs.every((log) => log.size === fs.statSync(log.file).size));
});

test('a chat archived while Harbor runs moves on the rail instead of vanishing, with no archive folder there at first', async (t) => {
  const { day, archive, provider } = fixture(t, { debounceMs: 30 });
  const live = path.join(day, fileFor(ACTIVE_ID));
  fs.writeFileSync(live, rollout(ACTIVE_ID, 'Active prompt.'));
  provider.start();
  assert.deepEqual((await provider.listSessions({})).map((row) => row.archived), [undefined]);

  fs.mkdirSync(archive);
  fs.renameSync(live, path.join(archive, fileFor(ACTIVE_ID)));
  let rows = [];
  assert.ok(await until(async () => { rows = await provider.listSessions({}); return rows[0]?.archived; }), 'listed as archived');
  assert.equal(rows.length, 1);

  // And back again, now that both folders are watched.
  fs.renameSync(path.join(archive, fileFor(ACTIVE_ID)), live);
  assert.ok(await until(async () => { rows = await provider.listSessions({}); return rows.length === 1 && !rows[0].archived; }), 'listed as active again');
});

test("Codex's own database writes do not refresh the rail; a rename and an archived chat do", async (t) => {
  const listeners = new Map();
  const { home, archive, provider } = fixture(t, {
    debounceMs: 1,
    watchFactory: (dir, _options, listener) => { listeners.set(dir, listener); return { close() {}, on() {} }; },
  });
  fs.mkdirSync(archive);
  let changed = 0;
  provider.emitter.on('changed', () => { changed += 1; });
  provider.start();
  const fires = async (dir, name) => {
    changed = 0;
    listeners.get(dir)('change', name);
    await new Promise((resolve) => setTimeout(resolve, 25));
    return changed;
  };
  for (const name of ['logs_2.sqlite', 'logs_2.sqlite-wal', 'state_5.sqlite', 'models_cache.json', 'config.toml']) assert.equal(await fires(home, name), 0, name);
  for (const name of ['session_index.jsonl', 'sessions', 'archived_sessions', null]) assert.equal(await fires(home, name), 1, String(name));
  assert.equal(await fires(archive, fileFor(ARCHIVED_ID)), 1);
  assert.equal(await fires(archive, 'something.tmp'), 0);
});

test('a sessions folder that appears later is watched from then on', async (t) => {
  const watched = [];
  const { home, provider } = fixture(t, {
    debounceMs: 1,
    watchFactory: (dir, _options, listener) => {
      if (!fs.existsSync(dir)) throw new Error('ENOENT');
      watched.push([path.basename(dir), listener]);
      return { close() {}, on() {} };
    },
  });
  fs.rmSync(path.join(home, 'sessions'), { recursive: true });
  provider.start();
  // The codex folders only: the absent cursor root has its parent watched too.
  const codexFolders = () => watched.map(([name]) => name).filter((name) => name === '.codex' || name === 'sessions');
  assert.deepEqual(codexFolders(), ['.codex']);
  fs.mkdirSync(path.join(home, 'sessions'));
  watched[0][1]('rename', 'sessions');
  watched[0][1]('change', 'sessions');
  assert.deepEqual(codexFolders(), ['.codex', 'sessions'], 'once');
});

test('the rail hears of a change after quiet, and within the ceiling while writes never stop', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let write;
  const { provider } = fixture(t, {
    debounceMs: 5000,
    maxWaitMs: 30_000,
    watchFactory: (dir, _options, listener) => { if (path.basename(dir) === 'sessions') write = () => listener('change', path.join('2026', '07', '10', fileFor(ACTIVE_ID))); return { close() {}, on() {} }; },
  });
  let fired = 0;
  provider.emitter.on('changed', () => { fired += 1; });
  provider.start();
  write();
  t.mock.timers.tick(4999);
  assert.equal(fired, 0);
  t.mock.timers.tick(1);
  assert.equal(fired, 1);
  for (let second = 0; second < 95; second += 1) { write(); t.mock.timers.tick(1000); }
  assert.equal(fired, 4, 'once every 30 seconds under a write a second');
});
