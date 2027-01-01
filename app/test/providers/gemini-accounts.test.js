'use strict';

// SEVERAL GOOGLE ACCOUNTS FOR GEMINI (2026-12-31). agy keeps one sign-in per Windows user in Credential Manager; a Gemini
// profile on a folder of its own keeps its sign-in, its conversations and its settings there instead. What must hold:
// the second account never runs on the first one's sign-in, and the first one runs exactly as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  geminiAccountRoot, geminiAccountArgs, setGeminiAccount, geminiChildEnv,
} = require('../../src/main/providers/gemini-config.js');
const { geminiStoresFor, geminiStoreRoot } = require('../../src/main/providers/gemini-store.js');
const { createPlanUsageProvider } = require('../../src/main/providers/plan-usage.js');
const { newSessionOptions } = require('../../src/main/providers/capabilities.js');
const { teeHome } = require('../../src/main/providers/gemini-status-tee.cjs');

const HOME = path.resolve(os.tmpdir(), 'someone');
const SECOND = path.join(HOME, '.gemini-second');

test('the user\'s own folder is the shared sign-in; any other folder is an account of its own', () => {
  assert.equal(geminiAccountRoot(null, { home: HOME }), null);
  assert.equal(geminiAccountRoot('', { home: HOME }), null);
  assert.equal(geminiAccountRoot(HOME, { home: HOME }), null);
  assert.equal(geminiAccountRoot(HOME + path.sep, { home: HOME }), null);
  assert.equal(geminiAccountRoot(SECOND, { home: HOME }), SECOND);
  if (process.platform === 'win32') assert.equal(geminiAccountRoot(HOME.toUpperCase(), { home: HOME }), null, 'Windows folders match in any case');
});

test('an account runs on its own folder and sign-in file, with the user\'s real folder left alone', () => {
  assert.deepEqual(geminiAccountArgs(null), []);
  assert.deepEqual(geminiAccountArgs(SECOND), [`--gemini_dir=${path.join(SECOND, '.gemini')}`]);
  const env = setGeminiAccount({ USERPROFILE: HOME }, SECOND);
  assert.equal(env.HARBOR_GEMINI_HOME, SECOND);
  assert.ok(env.SSH_CONNECTION, 'what makes agy read the sign-in file instead of Credential Manager');
  assert.equal(env.USERPROFILE, HOME, 'git, ssh and npm inside the session still find their settings');
});

test('the first account started from inside a session of the second one drops the second one\'s marks', () => {
  const inside = setGeminiAccount({ PATH: 'x' }, SECOND);
  assert.deepEqual(setGeminiAccount({ ...inside }, null), { PATH: 'x' });
  assert.equal(geminiChildEnv(inside).SSH_CONNECTION, undefined);
  // A real SSH session is not Harbor's to change.
  assert.equal(setGeminiAccount({ SSH_CONNECTION: '10.0.0.2 5 10.0.0.1 22' }, null).SSH_CONNECTION, '10.0.0.2 5 10.0.0.1 22');
});

test('the status record of an account points at the account\'s own conversations', () => {
  assert.equal(teeHome({ USERPROFILE: HOME }), HOME);
  assert.equal(teeHome({ USERPROFILE: HOME, HARBOR_GEMINI_HOME: SECOND }), SECOND);
});

test('conversations of the first account carry its plan once it has one', () => {
  const profiles = [
    { id: 'gemini', provider: 'gemini', configHome: HOME },
    { id: 'gemini-second', provider: 'gemini', configHome: SECOND },
  ];
  assert.deepEqual(geminiStoresFor({ homedir: HOME, profiles }), [
    { root: geminiStoreRoot(HOME), profileId: 'gemini', configHome: HOME },
    { root: geminiStoreRoot(SECOND), profileId: 'gemini-second', configHome: SECOND },
  ]);
  assert.deepEqual(geminiStoresFor({ homedir: HOME, profiles: [] }), [{ root: geminiStoreRoot(HOME), profileId: null, configHome: HOME }]);
});

test('the renderer gets the profile root, while bin/ai selects the CLI state folder', () => {
  const options = newSessionOptions({
    providers: {}, profiles: [
      { id: 'gemini', label: 'Gemini', letter: 'G', provider: 'gemini', configHome: HOME },
      { id: 'gemini-second', label: 'Second', letter: 'S', provider: 'gemini', configHome: SECOND },
    ],
  }, { env: {}, homedir: () => HOME, platform: process.platform, resolveGemini: () => ({ bin: 'agy', agyHome: null }) });
  const [first, second] = options.profilesByProvider.gemini;
  assert.equal(first.configHome, HOME);
  assert.equal(second.configHome, SECOND);
});

const USAGE = (left) => JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [
  { window: 'weekly', remaining_fraction: left, reset_time: '2027-01-02T22:27:01Z' }] }] } } });
function usage(t, { profiles, answer }) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'gemini-accounts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const agy = path.join(root, 'agy.exe');
  fs.writeFileSync(agy, '');
  const calls = [];
  const provider = createPlanUsageProvider({
    home: root, env: { HARBOR_AGY_BIN: agy }, platform: 'win32', now: () => Date.parse('2026-12-31T06:30:00Z'), profiles: profiles(root),
    usageProvider: { getUsage: async () => ({}) },
    runGeminiUsage: async (bin, agyHome, account) => { calls.push(account); return answer(account); },
  });
  return { root, calls, plans: async () => (await provider.getPlans()).plans.filter((plan) => plan.provider === 'gemini') };
}

test('every account is a row of its own, read with its own sign-in', async (t) => {
  const run = usage(t, {
    profiles: (root) => [
      { id: 'gemini', label: 'Gemini', provider: 'gemini', configHome: root },
      { id: 'gemini-second', label: 'Gemini Second', provider: 'gemini', configHome: path.join(root, 'second'), email: 'second@example.com' },
    ],
    answer: (account) => ({ error: null, stdout: USAGE(account ? 1 : 0.004) }),
  });
  const rows = await run.plans();
  assert.deepEqual(rows.map((row) => [row.id, row.label, row.email, Math.round(row.windows[0].usedPct)]), [
    ['gemini:default', 'Gemini', null, 100],
    ['gemini:gemini-second', 'Gemini Second', 'second@example.com', 0],
  ]);
  assert.deepEqual(new Set(run.calls), new Set([null, path.join(run.root, 'second')]));
});

test('an account nobody signed in says so by name, and never shows the first one\'s numbers', async (t) => {
  const run = usage(t, {
    profiles: (root) => [
      { id: 'gemini', label: 'Gemini', provider: 'gemini', configHome: root },
      { id: 'gemini-second', label: 'Gemini Second', provider: 'gemini', configHome: path.join(root, 'second') },
    ],
    answer: (account) => (account ? { error: null, stdout: '', signedOut: true } : { error: null, stdout: USAGE(0.5) }),
  });
  const [, second] = await run.plans();
  assert.equal(second.signedOut, true);
  assert.equal(second.unavailable, true);
  assert.deepEqual(second.windows, []);
  assert.match(second.reason, /^Gemini Second is signed out/);
});

test('one profile on another folder and none on the user\'s own is one row, not two', async (t) => {
  const run = usage(t, {
    profiles: (root) => [{ id: 'gemini', label: 'Gemini', provider: 'gemini', configHome: path.join(root, 'only') }],
    answer: () => ({ error: null, stdout: USAGE(0.5) }),
  });
  assert.deepEqual((await run.plans()).map((row) => row.id), ['gemini:gemini']);
});

test('a closed chat from the original store keeps its account in Connections and on resume', async t => {
  const { createAccountsProvider } = require('../../src/main/providers/accounts.js');
  const { createGeminiConnections } = require('../../src/main/providers/gemini-mcp.js');
  const { buildProviderResumeArgv } = require('../../src/main/actions/launch.js');
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'gemini-owner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profiles = [{ id: 'second', provider: 'gemini', isDefault: true, configHome: path.join(root, 'second') }];
  const [store] = geminiStoresFor({ homedir: root, profiles });
  const meta = { provider: 'gemini', profileId: store.profileId, configHome: store.configHome };
  const accounts = createAccountsProvider({ profiles, homedir: () => root, history: { sessionMeta: async () => meta } });
  const file = path.join(root, '.gemini', 'config', 'mcp_config.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = disabled => fs.writeFileSync(file, JSON.stringify({ mcpServers: { tiny: { command: 'tiny', disabled } } }));
  write(false);
  const connections = createGeminiConnections({
    resolveContext: async ({ sessionId }) => {
      const { home, account } = await accounts.resolveSession(sessionId, { profileId: 'second' });
      assert.equal(home, root);
      assert.equal(account, null);
      return { account: geminiAccountRoot(home, { home: root }), geminiDir: path.join(home, '.gemini'), plugins: [] };
    },
    run: async (ctx, args) => {
      assert.deepEqual([...geminiAccountArgs(ctx.account), ...args], ['mcp', 'disable', 'tiny']);
      write(true);
      return { ok: true };
    },
  });
  assert.equal((await connections.list({ sessionId: 'chat' })).groups[0].servers[0].name, 'tiny');
  assert.equal((await connections.act({ sessionId: 'chat', name: 'tiny', action: 'disable' })).ok, true);
  assert.deepEqual(buildProviderResumeArgv({ provider: 'gemini', id: 'chat', detectedHome: meta.configHome, profiles }).slice(-2), ['--home', root]);
  meta.profileId = 'second';
  assert.equal((await accounts.resolveSession('chat')).account, null, 'a reused profile id cannot override the store');
});

test('Windows account paths and server names never pass through a command interpreter', async () => {
  const { runAgyCommand, geminiLoginStatus } = require('../../src/main/providers/gemini-config.js');
  const calls = [];
  const options = { platform: 'win32', account: 'C:/R&D', env: {}, args: ['mcp', 'disable', 'A&B'],
    execFile: async (file, args) => { calls.push([file, ...args]); return {}; } };
  for (const bin of ['agy.cmd', 'agy.bat']) {
    const result = await runAgyCommand({ ...options, bin });
    assert.match(result.reason || '', /agy\.exe/);
    assert.equal(await geminiLoginStatus({ ...options, bin }), 'unknown');
  }
  assert.deepEqual(calls, []);
  await runAgyCommand({ ...options, bin: 'agy.exe' });
  assert.deepEqual(calls, [['agy.exe', ...geminiAccountArgs(options.account), ...options.args]]);
});
