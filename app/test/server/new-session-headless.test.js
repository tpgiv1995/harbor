'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { WebSocket } = require('ws');
const { composeServer } = require('../../src/server/compose.js');
const { AI_BIN } = require('../../src/main/actions/launch.js');
const { scriptInvocation } = require('../../src/main/script-exec.js');

function call(url, method, payload) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('error', reject);
    ws.once('open', () => ws.send(JSON.stringify({ id: 1, method, payload })));
    ws.once('message', (bytes) => {
      const message = JSON.parse(bytes);
      ws.close();
      resolve(message);
    });
  });
}

async function fixture(t, { fakeLaunch = true } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'harbor-new-session-headless-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const recent = path.join(root, 'recent-project');
  const older = path.join(root, 'older-project');
  await Promise.all([recent, older].map((folder) => fs.mkdir(folder, { recursive: true })));
  const launches = [];
  // Config homes are INJECTED via a config file this fixture writes, never
  // discovered from whatever `~/.claude*` directories happen to exist on the
  // machine running the test. Without this, composeServer's config store sees
  // no prior install under a fresh userDataDir and falls back to the SCHEMA's
  // single 'personal' seed, so 'team' silently resolved to the default
  // profile everywhere except the author's own machine (see
  // test/actions/launch.test.js for the same rule stated at length).
  const profiles = [
    { id: 'personal', label: 'Personal', letter: 'P', color: '#437FFE', provider: 'claude', configHome: path.join(root, '.claude'), email: null, isDefault: true },
    { id: 'team', label: 'Team', letter: 'T', color: '#D68A5A', provider: 'claude', configHome: path.join(root, '.claude-team'), email: null, isDefault: false },
  ];
  const configFile = path.join(root, 'config.json');
  await fs.writeFile(configFile, JSON.stringify({ profiles }, null, 2));
  const sidebar = {
    emitter: new EventEmitter(),
    async start() {},
    close() {},
    getState: () => ({
      model: {
        projects: [
          { sessions: [{ cwd: recent, lastActiveMs: 20 }, { cwd: recent, lastActiveMs: 10 }] },
          { sessions: [{ cwd: older, lastActiveMs: 5 }, { cwd: null, lastActiveMs: 1 }] },
        ],
      },
    }),
    getSessionMeta: async id => ({ cwd: recent, ...(['gemini', 'codex'].includes(id) ? { provider: id } : {}) }),
  };
  const env = {
    ...process.env,
    HARBOR_NO_DAEMON_START: '1',
    HARBOR_NO_USAGE_FETCH: '1',
    HARBOR_TAILNET_LOGINS: 'none',
    HARBOR_CONTEXT_DIR: path.join(root, 'context'),
    HARBOR_SESSIOND_DIR: path.join(root, 'sessiond'),
    HARBOR_ARTIFACTS_ROOTS: path.join(root, 'artifacts'),
    HARBOR_ARTIFACTS_CACHE: path.join(root, 'artifacts-index.json'),
    HARBOR_TASKS_FILE: path.join(root, 'tasks.json'),
    HARBOR_E2E_FAKE_LAUNCH: fakeLaunch ? '1' : '0',
  };
  await Promise.all([
    fs.mkdir(env.HARBOR_CONTEXT_DIR, { recursive: true }),
    fs.mkdir(env.HARBOR_ARTIFACTS_ROOTS, { recursive: true }),
  ]);
  const composed = await composeServer({
    userDataDir: path.join(root, 'user-data'),
    configFile,
    env,
    sidebar,
    artifacts: { async list() { return { ok: true, artifacts: [] }; }, isServable() { return false; } },
    icons: { async list() { return { icons: {} }; }, watch() {}, async filePathFor() { return null; }, mimeFor() { return null; } },
    tasks: { read: async () => ({}), mutate: async () => ({}), subscribe() {}, close() {} },
    terminalBridge: {
      emitter: new EventEmitter(), async start() {}, close() {}, sendInput: async () => ({ ok: true }),
    },
    sessionSend: {
      emitter: new EventEmitter(),
      send: async () => ({ ok: true }),
      getMenu: async () => null,
      answerMenu: async () => ({ ok: true }),
      getQueueState: () => ({ count: 0 }),
      cancelQueued: () => ({ ok: true }),
    },
    onFakeLaunch: (record) => launches.push(record),
  });
  t.after(() => composed.close());
  const address = await composed.listen({ host: '127.0.0.1', port: 0 });
  const url = `ws://127.0.0.1:${address.port}/ws`;
  return { composed, url, recent, older, launches, root, profiles };
}

test('headless new-session options and candidate folders are available without a native dialog', async (t) => {
  // Gemini is offered only where agy resolves, so this spec names the machine: no agy first (the three older
  // providers alone), then a stand-in agy file (Gemini appears, as the fourth tab). Never the real install.
  const previous = process.env.HARBOR_AGY_BIN;
  t.after(() => { if (previous === undefined) delete process.env.HARBOR_AGY_BIN; else process.env.HARBOR_AGY_BIN = previous; });
  process.env.HARBOR_AGY_BIN = path.join(os.tmpdir(), 'harbor-no-such-agy', 'agy.exe');
  const h = await fixture(t);
  const options = (await call(h.url, 'new-session:options')).result;
  assert.deepEqual(Object.keys(options.providers), ['claude', 'codex', 'cursor']);
  const stand = path.join(h.root, 'agy.exe');
  await fs.writeFile(stand, '');
  process.env.HARBOR_AGY_BIN = stand;
  const withGemini = (await call(h.url, 'new-session:options')).result;
  assert.deepEqual(Object.keys(withGemini.providers), ['claude', 'codex', 'cursor', 'gemini']);
  assert.equal(withGemini.providers.gemini.bin, stand);
  // The Opus favourite launches the newest Opus the CLI runs (claude-opus-5-6 by full id on
  // CLI 2.1.321) and keeps the alias for a live switch.
  assert.equal(options.providers.claude.models.some(({ value, liveValue }) => (liveValue || value) === 'opus'), true);
  assert.deepEqual(await h.composed.router.call('new-session:folder'), [h.recent, h.older]);
});

test('authenticated new-session launches a candidate folder with the selected provider argv, while anonymous is refused', async (t) => {
  const h = await fixture(t);
  const payload = { account: 'team', folder: h.recent, provider: 'codex', model: 'gpt-5.6-sol', effort: 'xhigh' };

  const anonymous = await call(h.url, 'new-session', payload);
  assert.match(anonymous.error, /authentication required.*new-session/);
  assert.equal(h.launches.length, 0);

  const allowed = await call(`${h.url}?token=${h.composed.token}`, 'new-session', payload);
  assert.equal(allowed.error, undefined);
  // Homes are provider-scoped since the provider-keeper work: a CLAUDE config
  // home is never forwarded to a codex launch (bin/ai would have exported it
  // as the child's CODEX_HOME, pointing codex at a directory that is not a
  // codex home). With no codex profile configured for this account, the argv
  // carries no --home and codex uses its own default home.
  const logicalArgv = [
    '--provider', 'codex', '--model', 'gpt-5.6-sol', '--effort', 'xhigh',
  ];
  assert.deepEqual(allowed.result.argv, logicalArgv);
  assert.equal(allowed.result.cwd, h.recent);
  assert.deepEqual(h.launches[0].argv, scriptInvocation(AI_BIN, logicalArgv).args);
  assert.equal(h.launches[0].options.cwd, h.recent);
});

test('headless new-session refuses a non-candidate folder and the same launch succeeds for a candidate', async (t) => {
  const h = await fixture(t);
  const payload = { account: 'personal', provider: 'claude', model: 'opus', effort: 'xhigh' };
  const refused = await call(`${h.url}?token=${h.composed.token}`, 'new-session', {
    ...payload,
    folder: path.join(h.older, 'not-indexed'),
  });
  assert.match(refused.error, /not a candidate project folder/);
  assert.equal(h.launches.length, 0);

  const allowed = await call(`${h.url}?token=${h.composed.token}`, 'new-session', { ...payload, folder: h.older });
  assert.equal(allowed.error, undefined);
  assert.equal(h.launches.length, 1);
});

test('a non-default profile still refuses a real launch, while fake launch accepts the same candidate', async (t) => {
  const blocked = await fixture(t, { fakeLaunch: false });
  await assert.rejects(
    blocked.composed.router.call('new-session', { folder: blocked.recent, provider: 'claude' }),
    /refusing to launch a real session.*isolated profile/,
  );
  assert.equal(blocked.launches.length, 0);

  const allowed = await fixture(t, { fakeLaunch: true });
  await assert.doesNotReject(
    allowed.composed.router.call('new-session', { folder: allowed.recent, provider: 'claude' }),
  );
  assert.equal(allowed.launches.length, 1);
});

test('phone access settings survive the authenticated socket and reach bin/ai on launch and resume', async t => {
  const h = await fixture(t);
  const url = h.url + '?token=' + h.composed.token;
  for (const provider of ['gemini', 'codex']) {
    const payload = { provider, folder: h.recent, permission: 'ask', addDirs: [h.older], search: provider === 'codex' };
    const launched = await call(url, 'new-session', payload);
    assert.deepEqual(launched.result?.argv, ['--provider', provider, '--permission', 'ask',
      ...(provider === 'codex' ? ['--search'] : []), '--add-dir', h.older]);
    const invalid = await call(url, 'new-session', { ...payload, permission: 'unknown' });
    assert.match(invalid.error, /permission mode/);
    const reopened = await call(url, 'resume-session', { id: provider, overrides: {
      permission: 'auto', model: 'selected', effort: 'low', ...(provider === 'gemini' ? { addDirs: [h.older] } : {}),
    } });
    assert.deepEqual(reopened.result?.argv, ['--provider', provider, '--resume-id', provider, '--model', 'selected',
      '--effort', 'low', '--permission', 'auto', ...(provider === 'gemini' ? ['--add-dir', h.older] : [])]);
  }
  assert.equal(h.launches.length, 4);
});
