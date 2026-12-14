'use strict';

// Control intents (src/main/control-intent.js): a local process opens a Claude
// pane with an opening prompt, or types into a live one, through the
// single-instance channel. Text travels by an owner-only file that is read once
// and unlinked; the profile is checked strictly; the outcome lands in a result
// file the caller polls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseSecondInstanceArgs, buildSecondInstancePayload } = require('../../src/main/lifecycle.js');
const {
  MAX_TEXT_BYTES,
  isControlIntent,
  validIntentId,
  readControlFile,
  writeResult,
  resolveProfile,
  launchSettings,
  createControlIntents,
} = require('../../src/main/control-intent.js');

const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const OTHER_SESSION = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const PROFILES = [
  { id: 'personal', provider: 'claude', isDefault: true },
  { id: 'work', provider: 'claude' },
  { id: 'team', provider: 'claude' },
  { id: 'codex', provider: 'codex' },
];
// What capabilities.newSessionOptions hands the renderer for a three-account config.
const OPTIONS = {
  providers: {
    claude: { enabled: true, defaultModel: 'default', profiles: PROFILES.filter((p) => p.provider === 'claude'), defaultProfile: 'personal' },
    codex: { enabled: true, profiles: PROFILES.filter((p) => p.provider === 'codex') },
  },
  defaults: { provider: 'claude', model: 'opus', effort: 'xhigh' },
};

function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'harbor-control-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'control');
  const cwd = path.join(root, 'project');
  fs.mkdirSync(cwd);
  return { root, dir, cwd };
}

function writeText(dir, name, text, mode = 0o600) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, name);
  fs.writeFileSync(file, text, { mode });
  fs.chmodSync(file, mode);
  return file;
}

function readResult(dir, id) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'results', `${id}.json`), 'utf8'));
}

// A fake launchNewSession that reveals a pane and "sends" the command the way
// index.js does, recording what it was given.
function fakeDeps(overrides = {}) {
  const calls = { launches: [], sends: [] };
  const deps = {
    profiles: () => PROFILES,
    newSessionOptions: () => OPTIONS,
    launchNewSession: async (args) => {
      calls.launches.push(args);
      const sessionId = `11111111-2222-4333-8444-${String(calls.launches.length).padStart(12, '0')}`;
      setImmediate(() => args.onRevealed({ sessionId, paneId: `pane-${calls.launches.length}`, error: null }));
      return { argv: ['--home', '/x'], sessionId, cwd: args.cwd };
    },
    listPanes: async () => [
      { pane_id: 'p-live', workspace_id: 'w1', agent: 'claude', agent_session: { kind: 'id', value: SESSION }, cwd: '/proj' },
      { pane_id: 'p-dead', workspace_id: 'w1', agent: 'claude', agent_session: { kind: 'id', value: OTHER_SESSION }, exited: true },
    ],
    isDelegated: () => false,
    send: async (payload) => { calls.sends.push(payload); return { ok: true, paneId: payload.pane.paneId }; },
    log: () => {},
    ...overrides,
  };
  return { deps, calls };
}

function controller(dir, deps) {
  const intents = createControlIntents({ dir, launchGapMs: 0 });
  intents.bind(deps);
  return intents;
}

// ---- flag parsing ---------------------------------------------------------

test('a control new-session parses its flags in the equals form', () => {
  const parsed = parseSecondInstanceArgs([
    'electron', '.', '--new-session', '--home=work', '--cwd=/Users/x/proj', '--model=sonnet', '--effort=high',
    '--prompt-file=/c/brief', '--intent-id=abcd1234', '--no-focus-steal',
  ]);
  assert.deepEqual(parsed, {
    action: 'new-session', home: 'work', cwd: '/Users/x/proj', noFocusSteal: true,
    control: { missing: [], model: 'sonnet', effort: 'high', promptFile: '/c/brief', intentId: 'abcd1234' },
  });
  assert.equal(isControlIntent(parsed), true);
});

test('a control new-session parses its flags in the space form (own argv)', () => {
  const parsed = buildSecondInstancePayload([
    'electron', '.', '--new-session', '--home', 'team', '--cwd', '/p', '--prompt-file', '/c/b', '--intent-id', 'abcdefgh',
  ]);
  assert.equal(parsed.home, 'team');
  assert.equal(parsed.cwd, '/p');
  assert.equal(parsed.control.promptFile, '/c/b');
  assert.equal(parsed.control.intentId, 'abcdefgh');
  assert.equal(parsed.control.model, null);
  assert.deepEqual(parsed.control.missing, []);
});

test('a control flag with no value is reported missing, and a control launch has no default folder', () => {
  const parsed = parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', '--model', '--prompt-file=', '--intent-id=abcdefgh']);
  assert.deepEqual(parsed.control.missing, ['--model', '--prompt-file']);
  assert.equal(parsed.cwd, null);
  const noHome = parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=', '--cwd=/p', '--intent-id=abcdefgh']);
  assert.deepEqual(noHome.control.missing, ['--home']);
});

test('a plain chord new-session is unchanged and is not a control intent', () => {
  const parsed = parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', '--cwd=/p']);
  assert.deepEqual(parsed, { action: 'new-session', home: 'work', cwd: '/p', noFocusSteal: false });
  assert.equal(isControlIntent(parsed), false);
  assert.equal(isControlIntent({ action: 'focus' }), false);
});

test('--send parses both forms and reports a missing value', () => {
  assert.deepEqual(parseSecondInstanceArgs(['electron', '.', '--send', `--session=${SESSION}`, '--text-file=/c/t', '--intent-id=abcdefgh']), {
    action: 'send', missing: [], session: SESSION, textFile: '/c/t', intentId: 'abcdefgh', noFocusSteal: false,
  });
  const space = buildSecondInstancePayload(['electron', '.', '--send', '--session', SESSION, '--text-file', '/c/t', '--no-focus-steal']);
  assert.equal(space.session, SESSION);
  assert.equal(space.textFile, '/c/t');
  assert.equal(space.noFocusSteal, true);
  const missing = parseSecondInstanceArgs(['electron', '.', '--send', '--session', '--text-file=/c/t']);
  assert.deepEqual(missing.missing, ['--session']);
  assert.equal(isControlIntent(missing), true);
});

test('--send together with --new-session is refused as ambiguous', () => {
  const parsed = parseSecondInstanceArgs(['electron', '.', '--send', '--new-session', '--intent-id=abcdefgh']);
  assert.equal(parsed.action, 'invalid');
  assert.equal(isControlIntent(parsed), true);
});

test('intent ids are 8-64 of [A-Za-z0-9_-]', () => {
  assert.equal(validIntentId('abcd_123-XY'), true);
  assert.equal(validIntentId('a'.repeat(64)), true);
  assert.equal(validIntentId('short'), false);
  assert.equal(validIntentId('a'.repeat(65)), false);
  assert.equal(validIntentId('../../etc/x'), false);
  assert.equal(validIntentId('abcdefgh.json'), false);
  assert.equal(validIntentId(null), false);
});

// ---- text file rules ------------------------------------------------------

// Windows has no POSIX modes (a writable file reads 0666) and needs a
// privilege for symlinks; the control dir there is private by its ACL.
const POSIX = process.platform !== 'win32';
const POSIX_ONLY = { skip: !POSIX && 'POSIX file modes and symlinks' };

test('a valid text file is read once and unlinked', async (t) => {
  const { dir } = tmpRoot(t);
  const file = writeText(dir, 'brief', 'hello\nworld ✓');
  assert.equal(await readControlFile(file, { dir }), 'hello\nworld ✓');
  assert.equal(fs.existsSync(file), false);
  if (POSIX) assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
});

test('the control dir is created 0700 when missing', POSIX_ONLY, async (t) => {
  const { dir } = tmpRoot(t);
  await assert.rejects(readControlFile(path.join(dir, 'nothing'), { dir }), { code: 'BAD_TEXT_FILE' });
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
});

test('a text file outside the control dir is refused and left alone', async (t) => {
  const { root, dir } = tmpRoot(t);
  fs.mkdirSync(dir, { mode: 0o700 });
  const outside = writeText(root, 'outside', 'secret');
  await assert.rejects(readControlFile(outside, { dir }), { code: 'BAD_TEXT_FILE', message: /directly in/ });
  assert.equal(fs.existsSync(outside), true);
  const nested = writeText(path.join(dir, 'sub'), 'deep', 'x');
  await assert.rejects(readControlFile(nested, { dir }), { code: 'BAD_TEXT_FILE' });
  await assert.rejects(readControlFile(path.join(dir, '..', 'outside'), { dir }), { code: 'BAD_TEXT_FILE' });
  await assert.rejects(readControlFile('relative/brief', { dir }), { code: 'BAD_TEXT_FILE', message: /absolute/ });
});

test('a symlink in the control dir is refused, unlinked, and its target untouched', POSIX_ONLY, async (t) => {
  const { root, dir } = tmpRoot(t);
  fs.mkdirSync(dir, { mode: 0o700 });
  const target = writeText(root, 'target', 'not yours');
  const link = path.join(dir, 'link');
  fs.symlinkSync(target, link);
  await assert.rejects(readControlFile(link, { dir }), { code: 'BAD_TEXT_FILE', message: /symlink/ });
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'not yours');
});

test('a text file with group/other bits is refused and unlinked', POSIX_ONLY, async (t) => {
  const { dir } = tmpRoot(t);
  for (const mode of [0o644, 0o640, 0o604, 0o400, 0o700]) {
    const file = writeText(dir, `m${mode.toString(8)}`, 'x', mode);
    await assert.rejects(readControlFile(file, { dir }), { code: 'BAD_TEXT_FILE', message: /mode/ });
    assert.equal(fs.existsSync(file), false, `mode ${mode.toString(8)} unlinked`);
  }
});

test('a text file owned by another user is refused and unlinked', async (t) => {
  const { dir } = tmpRoot(t);
  const file = writeText(dir, 'brief', 'x');
  // The file belongs to the test's uid; expecting a different uid is the mock.
  const stranger = fs.statSync(file).uid + 1;
  const dirUid = fs.statSync(dir).uid;
  const fakeFs = { ...require('node:fs/promises'), lstat: async (p) => {
    const stat = await require('node:fs/promises').lstat(p);
    if (p === file || p === fs.realpathSync(file)) return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid: stranger });
    return stat;
  } };
  await assert.rejects(readControlFile(file, { dir, fs: fakeFs, uid: dirUid }), { code: 'BAD_TEXT_FILE', message: /owned/ });
  assert.equal(fs.existsSync(file), false);
});

test('an oversize, non-UTF-8 or blank text file is refused and unlinked', async (t) => {
  const { dir } = tmpRoot(t);
  const big = writeText(dir, 'big', 'x'.repeat(MAX_TEXT_BYTES + 1));
  await assert.rejects(readControlFile(big, { dir }), { code: 'BAD_TEXT_FILE', message: /over/ });
  assert.equal(fs.existsSync(big), false);
  const exact = writeText(dir, 'exact', 'y'.repeat(MAX_TEXT_BYTES));
  assert.equal((await readControlFile(exact, { dir })).length, MAX_TEXT_BYTES);
  const binary = writeText(dir, 'bin', Buffer.from([0xff, 0xfe, 0x00]));
  await assert.rejects(readControlFile(binary, { dir }), { code: 'BAD_TEXT_FILE', message: /UTF-8/ });
  assert.equal(fs.existsSync(binary), false);
  const blank = writeText(dir, 'blank', '  \n');
  await assert.rejects(readControlFile(blank, { dir }), { code: 'BAD_TEXT_FILE', message: /empty/ });
});

// ---- profile, folder, model/effort ----------------------------------------

test('the profile is matched exactly, never the default', () => {
  assert.equal(resolveProfile('team', PROFILES).id, 'team');
  assert.throws(() => resolveProfile('dve', PROFILES), { code: 'UNKNOWN_PROFILE' });
  assert.throws(() => resolveProfile('DEV', PROFILES), { code: 'UNKNOWN_PROFILE' });
  assert.throws(() => resolveProfile(null, PROFILES), { code: 'MISSING_PROFILE' });
  assert.throws(() => resolveProfile('codex', PROFILES), { code: 'NOT_CLAUDE_PROFILE' });
});

test('model/effort default to the configured newSessionDefaults, and given ones pass through', () => {
  assert.deepEqual(launchSettings({ account: 'work', options: OPTIONS }), { model: 'opus', effort: 'xhigh' });
  assert.deepEqual(launchSettings({ account: 'work', options: OPTIONS, model: 'sonnet' }), { model: 'sonnet', effort: 'xhigh' });
  assert.deepEqual(launchSettings({ account: 'work', options: OPTIONS, model: 'claude-opus-5-5[1m]', effort: 'max' }), { model: 'claude-opus-5-5[1m]', effort: 'max' });
  // A codex default never leaks a codex model into a Claude launch.
  const codexDefault = { ...OPTIONS, defaults: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' } };
  assert.equal(launchSettings({ account: 'work', options: codexDefault }).model === 'gpt-6.1-sol', false);
  assert.throws(() => launchSettings({ model: '--dangerously-skip-permissions' }), { code: 'BAD_MODEL' });
  assert.throws(() => launchSettings({ model: 'opus', effort: 'x high' }), { code: 'BAD_EFFORT' });
});

// ---- new-session end to end (injected launch) -----------------------------

test('new-session launches the exact profile with defaults and types the prompt via the command route', async (t) => {
  const { dir, cwd } = tmpRoot(t);
  const brief = writeText(dir, 'brief-1', 'Read the runbook and report.');
  const { deps, calls } = fakeDeps();
  const intents = controller(dir, deps);
  await intents.handle(parseSecondInstanceArgs([
    'electron', '.', '--new-session', '--home=work', `--cwd=${cwd}`, `--prompt-file=${brief}`, '--intent-id=intent-0001', '--no-focus-steal',
  ]));
  assert.equal(calls.launches.length, 1);
  const launch = calls.launches[0];
  assert.equal(launch.account, 'work');
  assert.equal(launch.cwd, cwd);
  assert.equal(launch.provider, 'claude');
  assert.equal(launch.model, 'opus');
  assert.equal(launch.effort, 'xhigh');
  // The prompt is the typed first message, never an argv positional.
  assert.equal(launch.command, 'Read the runbook and report.');
  assert.equal(launch.prompt, undefined);
  assert.equal('permission' in launch, false);
  assert.equal(fs.existsSync(brief), false);
  const result = readResult(dir, 'intent-0001');
  assert.deepEqual(result, {
    ok: true, action: 'new-session', cwd, profile: 'work', model: 'opus', effort: 'xhigh',
    paneId: 'pane-1', sessionId: '11111111-2222-4333-8444-000000000001', promptDelivered: true,
  });
  const resultsDir = path.join(dir, 'results');
  if (POSIX) {
    assert.equal(fs.statSync(resultsDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(resultsDir, 'intent-0001.json')).mode & 0o777, 0o600);
  }
  assert.deepEqual(fs.readdirSync(resultsDir), ['intent-0001.json']); // no temp file left
});

test('new-session without a prompt launches with no command and passes model/effort through', async (t) => {
  const { dir, cwd } = tmpRoot(t);
  const { deps, calls } = fakeDeps();
  await controller(dir, deps).handle(parseSecondInstanceArgs([
    'electron', '.', '--new-session', '--home=personal', `--cwd=${cwd}`, '--model=sonnet', '--effort=low', '--intent-id=intent-0002',
  ]));
  assert.equal(calls.launches[0].command, null);
  assert.equal(calls.launches[0].model, 'sonnet');
  assert.equal(calls.launches[0].effort, 'low');
  const result = readResult(dir, 'intent-0002');
  assert.equal(result.ok, true);
  assert.equal(result.promptDelivered, false);
});

test('an unknown profile is refused with a result, nothing launches, and the brief is still consumed', async (t) => {
  const { dir, cwd } = tmpRoot(t);
  const brief = writeText(dir, 'brief-2', 'hello');
  const { deps, calls } = fakeDeps();
  await controller(dir, deps).handle(parseSecondInstanceArgs([
    'electron', '.', '--new-session', '--home=dve', `--cwd=${cwd}`, `--prompt-file=${brief}`, '--intent-id=intent-0003',
  ]));
  assert.equal(calls.launches.length, 0);
  assert.equal(fs.existsSync(brief), false);
  const result = readResult(dir, 'intent-0003');
  assert.equal(result.ok, false);
  assert.equal(result.action, 'new-session');
  assert.equal(result.code, 'UNKNOWN_PROFILE');
  assert.match(result.error, /^UNKNOWN_PROFILE: no profile with id "dve"/);
});

test('a codex profile, a missing folder and a relative folder are refused', async (t) => {
  const { dir, cwd } = tmpRoot(t);
  const { deps, calls } = fakeDeps();
  const intents = controller(dir, deps);
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=codex', `--cwd=${cwd}`, '--intent-id=intent-0004']));
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', `--cwd=${cwd}/nope`, '--intent-id=intent-0005']));
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', '--cwd=rel/dir', '--intent-id=intent-0006']));
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', '--intent-id=intent-0007']));
  assert.equal(calls.launches.length, 0);
  assert.equal(readResult(dir, 'intent-0004').code, 'NOT_CLAUDE_PROFILE');
  assert.equal(readResult(dir, 'intent-0005').code, 'BAD_CWD');
  assert.equal(readResult(dir, 'intent-0006').code, 'BAD_CWD');
  assert.equal(readResult(dir, 'intent-0007').code, 'BAD_CWD');
});

test('a bad prompt file or a missing flag value refuses the launch', async (t) => {
  const { dir, cwd } = tmpRoot(t);
  const loose = writeText(dir, 'loose', 'x', 0o644);
  const { deps, calls } = fakeDeps();
  const intents = controller(dir, deps);
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', `--cwd=${cwd}`, `--prompt-file=${loose}`, '--intent-id=intent-0008']));
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', `--cwd=${cwd}`, '--model', '--intent-id=intent-0009']));
  assert.equal(calls.launches.length, 0);
  assert.equal(readResult(dir, 'intent-0008').code, 'BAD_TEXT_FILE');
  assert.equal(readResult(dir, 'intent-0009').code, 'MISSING_VALUE');
});

test('a failed prompt delivery is reported with the pane it opened', async (t) => {
  const { dir, cwd } = tmpRoot(t);
  const brief = writeText(dir, 'brief-3', 'go');
  const { deps } = fakeDeps({
    launchNewSession: async (args) => {
      setImmediate(() => args.onRevealed({ sessionId: SESSION, paneId: 'pane-x', error: new Error('claude did not become ready') }));
      return { sessionId: SESSION };
    },
  });
  await controller(dir, deps).handle(parseSecondInstanceArgs([
    'electron', '.', '--new-session', '--home=work', `--cwd=${cwd}`, `--prompt-file=${brief}`, '--intent-id=intent-0010',
  ]));
  const result = readResult(dir, 'intent-0010');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'PROMPT_SEND_FAILED');
  assert.equal(result.paneId, 'pane-x');
  assert.equal(result.sessionId, SESSION);
});

test('a launch whose pane never appears, or that throws, is reported', async (t) => {
  const { dir, cwd } = tmpRoot(t);
  const intents = controller(dir, fakeDeps({
    launchNewSession: async (args) => { setImmediate(() => args.onRevealed({ error: new Error('the new pane did not appear') })); return { sessionId: SESSION }; },
  }).deps);
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', `--cwd=${cwd}`, '--intent-id=intent-0011']));
  assert.equal(readResult(dir, 'intent-0011').code, 'PANE_NOT_FOUND');
  assert.equal(readResult(dir, 'intent-0011').sessionId, SESSION);
  const throwing = controller(dir, fakeDeps({ launchNewSession: async () => { throw new Error('bin/ai exited 1'); } }).deps);
  await throwing.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', `--cwd=${cwd}`, '--intent-id=intent-0012']));
  assert.match(readResult(dir, 'intent-0012').error, /^LAUNCH_FAILED: bin\/ai exited 1/);
});

test('control launches run one at a time, spaced past the double-click window', async (t) => {
  const { dir, cwd } = tmpRoot(t);
  const order = [];
  let clock = 0;
  const waits = [];
  const { deps } = fakeDeps({
    launchNewSession: async (args) => {
      order.push(`start ${args.model}`);
      setImmediate(() => { order.push(`revealed ${args.model}`); args.onRevealed({ sessionId: SESSION, paneId: `p-${args.model}` }); });
      return { sessionId: SESSION };
    },
  });
  const intents = createControlIntents({ dir, launchGapMs: 3500, now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; } });
  intents.bind(deps);
  await Promise.all([
    intents.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', `--cwd=${cwd}`, '--model=opus', '--intent-id=intent-0013'])),
    intents.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', `--cwd=${cwd}`, '--model=sonnet', '--intent-id=intent-0014'])),
  ]);
  assert.deepEqual(order, ['start opus', 'revealed opus', 'start sonnet', 'revealed sonnet']);
  assert.deepEqual(waits, [3500]);
});

test('intents that arrive before bind wait for it', async (t) => {
  const { dir, cwd } = tmpRoot(t);
  const intents = createControlIntents({ dir, launchGapMs: 0 });
  const done = intents.handle(parseSecondInstanceArgs(['electron', '.', '--new-session', '--home=work', `--cwd=${cwd}`, '--intent-id=intent-0015']));
  const { deps, calls } = fakeDeps();
  intents.bind(deps);
  await done;
  assert.equal(calls.launches.length, 1);
  assert.equal(readResult(dir, 'intent-0015').ok, true);
});

// ---- send -----------------------------------------------------------------

test('send types the text into the live pane holding the session', async (t) => {
  const { dir } = tmpRoot(t);
  const text = writeText(dir, 'msg-1', 'please also check the logs');
  const { deps, calls } = fakeDeps();
  await controller(dir, deps).handle(parseSecondInstanceArgs([
    'electron', '.', '--send', `--session=${SESSION.toUpperCase()}`, `--text-file=${text}`, '--intent-id=intent-0101',
  ]));
  assert.deepEqual(calls.sends, [{
    sessionId: SESSION, text: 'please also check the logs', pane: { paneId: 'p-live', workspaceId: 'w1' }, provider: 'claude',
  }]);
  assert.equal(fs.existsSync(text), false);
  assert.deepEqual(readResult(dir, 'intent-0101'), {
    ok: true, action: 'send', sessionId: SESSION, paneId: 'p-live', cwd: '/proj', profile: null, model: null, effort: null,
  });
});

test('send refuses a session with no live pane (never a resume), and a malformed id', async (t) => {
  const { dir } = tmpRoot(t);
  const { deps, calls } = fakeDeps();
  const intents = controller(dir, deps);
  const unknown = '9b2d6f3e-1111-4222-8333-444455556666';
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--send', `--session=${unknown}`, `--text-file=${writeText(dir, 'a', 'x')}`, '--intent-id=intent-0102']));
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--send', `--session=${OTHER_SESSION}`, `--text-file=${writeText(dir, 'b', 'x')}`, '--intent-id=intent-0103']));
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--send', '--session=not-a-uuid', `--text-file=${writeText(dir, 'c', 'x')}`, '--intent-id=intent-0104']));
  assert.equal(calls.sends.length, 0);
  assert.equal(readResult(dir, 'intent-0102').code, 'UNKNOWN_SESSION');
  assert.equal(readResult(dir, 'intent-0103').code, 'UNKNOWN_SESSION'); // its pane exited
  assert.equal(readResult(dir, 'intent-0104').code, 'BAD_SESSION');
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name !== 'results'), []); // every text file consumed
});

test('send refuses a delegated agent with the renderer IPC message', async (t) => {
  const { dir } = tmpRoot(t);
  const { deps, calls } = fakeDeps({ isDelegated: (id) => id === SESSION });
  await controller(dir, deps).handle(parseSecondInstanceArgs(['electron', '.', '--send', `--session=${SESSION}`, `--text-file=${writeText(dir, 'd', 'x')}`, '--intent-id=intent-0105']));
  assert.equal(calls.sends.length, 0);
  const result = readResult(dir, 'intent-0105');
  assert.equal(result.code, 'DELEGATED');
  assert.equal(result.error, 'DELEGATED: Delegated agents are read-only. Send instructions to their parent session.');
});

test('send reports a refused delivery and a non-Claude pane', async (t) => {
  const { dir } = tmpRoot(t);
  const refused = controller(dir, fakeDeps({ send: async () => ({ ok: false, reason: 'composer is busy' }) }).deps);
  await refused.handle(parseSecondInstanceArgs(['electron', '.', '--send', `--session=${SESSION}`, `--text-file=${writeText(dir, 'e', 'x')}`, '--intent-id=intent-0106']));
  assert.equal(readResult(dir, 'intent-0106').error, 'SEND_FAILED: composer is busy');
  assert.equal(readResult(dir, 'intent-0106').paneId, 'p-live');
  const codexPane = controller(dir, fakeDeps({
    listPanes: async () => [{ pane_id: 'p-c', agent: 'codex', agent_session: { kind: 'id', value: SESSION } }],
  }).deps);
  await codexPane.handle(parseSecondInstanceArgs(['electron', '.', '--send', `--session=${SESSION}`, `--text-file=${writeText(dir, 'f', 'x')}`, '--intent-id=intent-0107']));
  assert.equal(readResult(dir, 'intent-0107').code, 'NOT_CLAUDE_SESSION');
});

test('send without a text file, or with an invalid intent id, is refused', async (t) => {
  const { dir } = tmpRoot(t);
  const { deps, calls } = fakeDeps();
  const intents = controller(dir, deps);
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--send', `--session=${SESSION}`, '--intent-id=intent-0108']));
  assert.equal(readResult(dir, 'intent-0108').code, 'MISSING_VALUE');
  // A bad intent id cannot name a result file: nothing is written, nothing is sent.
  const file = writeText(dir, 'g', 'x');
  await intents.handle(parseSecondInstanceArgs(['electron', '.', '--send', `--session=${SESSION}`, `--text-file=${file}`, '--intent-id=../escape']));
  assert.equal(calls.sends.length, 0);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'results')), ['intent-0108.json']);
});

test('an ambiguous intent writes a refusal', async (t) => {
  const { dir } = tmpRoot(t);
  const { deps, calls } = fakeDeps();
  await controller(dir, deps).handle(parseSecondInstanceArgs(['electron', '.', '--send', '--new-session', '--intent-id=intent-0109']));
  assert.equal(calls.launches.length + calls.sends.length, 0);
  assert.equal(readResult(dir, 'intent-0109').code, 'BAD_ARGS');
});

// ---- result file ----------------------------------------------------------

test('writeResult refuses a bad intent id and replaces an existing result atomically', async (t) => {
  const { dir } = tmpRoot(t);
  assert.equal(await writeResult('../../x', { ok: true }, { dir }), null);
  assert.equal(fs.existsSync(path.join(dir, 'results')), false);
  const file = await writeResult('same-id-01', { ok: false }, { dir });
  await writeResult('same-id-01', { ok: true }, { dir });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ok: true });
  if (POSIX) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['same-id-01.json']);
});
