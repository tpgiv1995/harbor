'use strict';

// `bin/ai --provider gemini` (2026-11-23): Google's Antigravity CLI as Harbor's fourth session provider. The argv is read
// with HARBOR_AI_DRY_RUN=1 (nothing starts and nothing is written), against a stand-in binary named by HARBOR_AGY_BIN,
// a config file naming a scratch cache folder, and a scratch USERPROFILE: no real agy, config or profile is touched.
// The last spec checks every flag bin/ai passes against the REAL installed agy's own `--help`, skipped where it is absent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { sessiondChildEnv, parseAi } = require('../../../bin/harbor-bin.cjs');
const { settingsPathFor } = require('../../src/main/providers/gemini-launch.js');
const { resolveGeminiConfigSync } = require('../../src/main/providers/gemini-config.js');

const AI = path.join(__dirname, '../../../bin/ai');
const CONV = '32fe68ca-b177-4dba-86f4-6272f59c04b9';

const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'harbor-gemini-argv-'));
process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* going away anyway */ } });
const cacheDir = path.join(root, 'cache');
const config = path.join(root, 'config.json');
fs.writeFileSync(config, JSON.stringify({ paths: { cacheDir } }));
const fakeAgy = path.join(root, 'tools', 'agy.exe');
fs.mkdirSync(path.dirname(fakeAgy), { recursive: true });
fs.writeFileSync(fakeAgy, '');
const profile = path.join(root, 'profile');
fs.mkdirSync(profile, { recursive: true });
const work = path.join(root, 'work');
fs.mkdirSync(work, { recursive: true });

const run = (args, env = {}, cwd = work) => execFileSync(process.execPath, [AI, ...args], {
  cwd,
  env: {
    ...process.env, HARBOR_AI_DRY_RUN: '1', HARBOR_CONFIG_FILE: config, HARBOR_AGY_BIN: fakeAgy,
    USERPROFILE: profile, HOME: profile, ...env,
  },
  encoding: 'utf8', windowsHide: true,
}).trim();
const fails = (args, env) => { try { run(args, env); } catch (error) { return `${error.stderr || ''}${error.message}`; } return null; };

// Brain folder under a scratch profile with one conversation answered on a model.
function seedConversation(home, id, model) {
  const dir = path.join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'transcript_full.jsonl'), `${[
    { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\nhi\n</USER_REQUEST>' },
    { step_index: 1, type: 'PLANNER_RESPONSE', model, content: 'ok' },
  ].map((l) => JSON.stringify(l)).join('\n')}\n`);
}

const SETTINGS = (cwd) => settingsPathFor(cwd, cacheDir);
// commandString quotes what shells would split; compare on the argv instead of the quoting.
const words = (text) => text.match(/'[^']*'|\S+/g).map((w) => w.replace(/^'|'$/g, ''));

test('a new Gemini launch is agy with the permission bypass, the per-folder settings file, and nothing else', () => {
  assert.deepEqual(words(run(['--provider', 'gemini'])), [
    fakeAgy, '--dangerously-skip-permissions', '--settings', SETTINGS(work),
  ]);
});

test('a family goes with --effort beside it; a slug goes alone; Default sends neither', () => {
  const tail = (args) => words(run(['--provider', 'gemini', ...args])).slice(4);
  assert.deepEqual(tail(['--model', 'gemini-4-hydrogen', '--effort', 'low']), ['--model', 'gemini-4-hydrogen', '--effort', 'low']);
  assert.deepEqual(tail(['--model', 'gemini-4-hydrogen-low']), ['--model', 'gemini-4-hydrogen-low']);
  assert.deepEqual(tail(['--model', 'gemini-4-hydrogen-low', '--effort', 'low']), ['--model', 'gemini-4-hydrogen-low'], 'the same effort is not a conflict');
  assert.deepEqual(tail(['--effort', 'xhigh']), ['--effort', 'xhigh'], 'effort alone moves agy\'s default family');
  assert.deepEqual(tail([]), []);
});

test('a slug plus a DIFFERENT --effort is refused loudly: agy would silently start its Neon High default', () => {
  const message = fails(['--provider', 'gemini', '--model', 'gemini-4-hydrogen-low', '--effort', 'xhigh']);
  assert.match(message, /already carries the effort low, which conflicts with --effort xhigh/);
  assert.match(message, /pass the family gemini-4-hydrogen with --effort/);
});

test('the initial prompt is -i (interactive), never --prompt, which agy treats as --print and exits after one answer', () => {
  const out = words(run(['--provider', 'gemini', '--model', 'gemini-4-hydrogen', '--effort', 'low', 'say hello']));
  assert.deepEqual(out.slice(-2), ['-i', 'say hello']);
  assert.equal(out.includes('--prompt'), false);
  assert.equal(out.includes('-p'), false);
  assert.equal(out.includes('--print'), false);
});

test('a resume names the conversation with --conversation, and anything not a conversation id is refused', () => {
  seedConversation(profile, CONV, 'gemini-4-hydrogen-low');
  const out = words(run(['--provider', 'gemini', '--resume-id', CONV]));
  assert.deepEqual(out.slice(4, 6), ['--conversation', CONV]);
  assert.match(fails(['--provider', 'gemini', '--resume-id', 'not-a-conversation']), /is not a conversation id/);
  assert.match(fails(['--provider', 'claude', '--resume-id', CONV]), /codex\/cursor\/gemini only/);
});

test('a resume reopens on the model the conversation last answered with, from the profile agy will run under', () => {
  seedConversation(profile, CONV, 'gemini-4-hydrogen-low');
  assert.deepEqual(words(run(['--provider', 'gemini', '--resume-id', CONV])).slice(4), ['--conversation', CONV, '--model', 'gemini-4-hydrogen-low']);
  // Named flags win over the recovery.
  assert.deepEqual(words(run(['--provider', 'gemini', '--resume-id', CONV, '--model', 'gemini-4-neon', '--effort', 'high'])).slice(4),
    ['--conversation', CONV, '--model', 'gemini-4-neon', '--effort', 'high']);
  // A conversation with no record yet names no model at all, said by omission.
  const other = '11111111-2222-4333-8444-555555555555';
  assert.deepEqual(words(run(['--provider', 'gemini', '--resume-id', other])).slice(4), ['--conversation', other]);
});

test('--home names another Google account: its own folder on the command line, and its conversations found there', () => {
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(elsewhere, { recursive: true });
  const id = '99999999-8888-4777-8666-555555555555';
  seedConversation(elsewhere, id, 'gemini-4-carbon-high');
  assert.deepEqual(words(run(['--provider', 'gemini', '--resume-id', id, '--home', elsewhere])), [
    fakeAgy, `--gemini_dir=${path.join(elsewhere, '.gemini')}`, '--dangerously-skip-permissions', '--settings', SETTINGS(work),
    '--conversation', id, '--model', 'gemini-4-carbon-high',
  ]);
  // The user's own folder is the sign-in agy already has, so naming it changes nothing.
  assert.deepEqual(words(run(['--provider', 'gemini', '--home', profile])), words(run(['--provider', 'gemini'])));
  // Without --home the same id is searched under the user's own profile, where it is not.
  assert.deepEqual(words(run(['--provider', 'gemini', '--resume-id', id])).slice(4), ['--conversation', id]);
  assert.match(fails(['--provider', 'gemini', '--home', 'nonsense']), /names neither a gemini profile nor a config home/);
});

// What the status record of a conversation says (gemini-status-tee.cjs).
function seedRecord(id, record) {
  const dir = path.join(profile, '.cache', 'harbor', 'context');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `gemini-${id}.json`), typeof record === 'string' ? record : JSON.stringify(record));
}
const agy16 = path.join(root, 'tools', '1.6.4', 'agy.exe');
fs.mkdirSync(path.dirname(agy16), { recursive: true });
fs.writeFileSync(agy16, '');
const modern = (args) => words(run(['--provider', 'gemini', ...args], { HARBOR_AGY_BIN: agy16 }));
const file = (mode) => settingsPathFor(work, cacheDir, true, mode);

test('each permission mode has its flag and a settings file of its own; Ask is the settings file alone', () => {
  for (const [mode, flags] of [['auto', ['--mode', 'auto']], ['accept-edits', ['--mode', 'accept-edits']], ['ask', []], ['plan', ['--mode', 'plan']], ['full', ['--dangerously-skip-permissions']]]) {
    assert.deepEqual(modern(['--permission', mode]), [agy16, '--no-server', ...flags, '--settings', file(mode)], mode);
  }
  assert.deepEqual(modern([]), modern(['--permission', 'full']), 'full access stays the default');
  assert.equal(new Set(['auto', 'accept-edits', 'ask', 'plan', 'full'].map(file)).size, 5);
  assert.match(fails(['--provider', 'gemini', '--permission', 'read-only']), /unknown --permission read-only \(auto, accept-edits, ask, plan, full\)/);
  assert.match(fails(['--provider', 'gemini', '--search']), /--search is codex only/);
});

test('more folders go along, each as a full path', () => {
  assert.deepEqual(modern(['--permission', 'ask', '--add-dir', root, '--add-dir', profile]).slice(-4), ['--add-dir', root, '--add-dir', profile]);
  assert.match(fails(['--provider', 'gemini', '--add-dir', 'relative']), /--add-dir needs a full path/);
});

test('a resume comes back in the mode the session was in, and never in a wider one', () => {
  const id = '22222222-3333-4444-8555-666666666666';
  const flagsOf = (argv) => argv.slice(2, argv.indexOf('--settings') + 2);
  seedRecord(id, { conversation_id: id, permission: 'accept-edits' });
  assert.deepEqual(flagsOf(modern(['--resume-id', id])), ['--mode', 'accept-edits', '--settings', file('accept-edits')]);
  seedRecord(id, { conversation_id: id, permission: 'ask' });
  assert.deepEqual(flagsOf(modern(['--resume-id', id])), ['--settings', file('ask')]);
  assert.deepEqual(flagsOf(modern(['--resume-id', id, '--permission', 'plan'])), ['--mode', 'plan', '--settings', file('plan')], 'a picked mode wins');
  seedRecord(id, '{"conversation_id":');
  assert.deepEqual(flagsOf(modern(['--resume-id', id])), ['--settings', file('ask')], 'a record nobody can read');
  // Nothing kept: the mode new sessions start in, which is full access unless Preferences says otherwise.
  seedRecord(id, { conversation_id: id });
  assert.deepEqual(flagsOf(modern(['--resume-id', id])), ['--dangerously-skip-permissions', '--settings', file('full')]);
});

test('another effort for a closed session keeps its model', () => {
  seedConversation(profile, CONV, 'gemini-4-hydrogen-low');
  assert.deepEqual(modern(['--resume-id', CONV, '--effort', 'high']).slice(-6), ['--conversation', CONV, '--model', 'gemini-4-hydrogen', '--effort', 'high']);
});

test('an agy without modes is told apart from one that has them: only full access starts on it', () => {
  const old = path.join(root, 'tools', '1.5.14', 'agy.exe');
  fs.mkdirSync(path.dirname(old), { recursive: true });
  fs.writeFileSync(old, '');
  assert.match(fails(['--provider', 'gemini', '--permission', 'ask'], { HARBOR_AGY_BIN: old }), /too old to choose permissions/);
  assert.match(run(['--provider', 'gemini'], { HARBOR_AGY_BIN: old }), /--dangerously-skip-permissions/);
});

test('without agy installed the launch says so instead of failing on a bare name', () => {
  const message = fails(['--provider', 'gemini'], { HARBOR_AGY_BIN: path.join(root, 'nope', 'agy.exe') });
  assert.match(message, /Gemini's CLI \(agy\) was not found/);
});

test('the dry run writes nothing: the per-folder settings file appears only on a real launch', () => {
  run(['--provider', 'gemini']);
  assert.equal(fs.existsSync(SETTINGS(work)), false);
  assert.equal(fs.existsSync(path.join(cacheDir, 'gemini')), false);
});

test('the daemon allowlist passes a Gemini pane its USERPROFILE override, no self-update and the context dir, and only to Gemini panes', () => {
  const source = { USERPROFILE: 'D:\\other-root', HARBOR_CONTEXT_DIR: 'D:\\ctx', CLAUDE_CONFIG_DIR: 'D:\\claude', HARBOR_GEMINI_PERMISSION: 'ask', HARBOR_GEMINI_LAUNCH_ID: 'unique' };
  const gemini = sessiondChildEnv(source, { agent: 'gemini' });
  assert.equal(gemini.USERPROFILE, 'D:\\other-root');
  assert.equal(gemini.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  assert.equal(gemini.HARBOR_CONTEXT_DIR, 'D:\\ctx');
  assert.equal(gemini.HARBOR_GEMINI_PERMISSION, 'ask', 'the status record learns the mode from it');
  const claude = sessiondChildEnv(source, { agent: 'claude' });
  assert.equal(claude.AGY_CLI_DISABLE_AUTO_UPDATE, undefined, 'the allowlist keeps other variables out of every other child');
  assert.equal(claude.HARBOR_CONTEXT_DIR, undefined);
  assert.equal(gemini.HARBOR_GEMINI_LAUNCH_ID, 'unique');
  assert.equal(claude.HARBOR_GEMINI_LAUNCH_ID, undefined);
  assert.equal(gemini.HOME, claude.HOME, 'HOME is untouched: agy ignores it, so a Gemini pane never moves it');
  assert.notEqual(claude.USERPROFILE, 'D:\\other-root', 'another provider\'s child never follows a Gemini root');
  // Another Google account travels to the pane whole: its folder, and what makes agy read the sign-in in it.
  const second = sessiondChildEnv({ ...source, HARBOR_GEMINI_HOME: 'D:\\second', SSH_CONNECTION: 'anything' }, { agent: 'gemini' });
  assert.equal(second.HARBOR_GEMINI_HOME, 'D:\\second');
  assert.match(second.SSH_CONNECTION, /^127\.0\.0\.1 /);
  assert.equal(gemini.HARBOR_GEMINI_HOME, undefined);
  assert.equal(gemini.SSH_CONNECTION, undefined, 'the first account must never look for a sign-in file');
  assert.equal(sessiondChildEnv({ HARBOR_GEMINI_HOME: 'D:\\second' }, { agent: 'claude' }).HARBOR_GEMINI_HOME, undefined);
  // No override: the pane runs under the profile Harbor itself runs under (USERPROFILE unchanged).
  assert.equal(sessiondChildEnv({}, { agent: 'gemini' }).USERPROFILE, process.env.USERPROFILE);
});

test('the unknown-provider message and the help text name gemini', () => {
  assert.match(fails(['--provider', 'nothing']), /unknown provider: nothing/);
  const help = execFileSync(process.execPath, [AI, '--help'], { env: { ...process.env, HARBOR_CONFIG_FILE: config }, encoding: 'utf8', windowsHide: true });
  assert.match(help, /--provider claude\|codex\|cursor\|gemini/);
  assert.throws(() => parseAi(['--provider', 'gemini', '--effort']), /--effort requires a value/);
});

test('a launch inside a workspace-pool slot is refused for gemini as for the others', () => {
  const lanes = path.join(root, 'lanes');
  const slot = path.join(root, 'pool', 'repo1', 'slot-01');
  fs.mkdirSync(slot, { recursive: true });
  fs.mkdirSync(lanes, { recursive: true });
  fs.writeFileSync(path.join(lanes, 'registry.json'), JSON.stringify({
    repos: { repo1: { id: 'repo1', canonical: path.join(root, 'repo1'), slots: [{ id: 'slot-01', path: slot, lane: 'lane-a', generation: 1 }] } },
    lanes: { 'lane-a': { id: 'lane-a', state: 'running' } }, sessions: {},
  }));
  const result = spawnSync(process.execPath, [AI, '--provider', 'gemini'], {
    cwd: slot, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HARBOR_AI_DRY_RUN: '1', HARBOR_CONFIG_FILE: config, HARBOR_AGY_BIN: fakeAgy, HARBOR_LANES_DIR: lanes, USERPROFILE: profile },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /does not start sessions in workspace-pool slot/);
});

test('every flag bin/ai passes is one the REAL agy defines', (t) => {
  const real = resolveGeminiConfigSync({ env: { ...process.env, HARBOR_AGY_BIN: undefined } });
  if (!real) return t.skip('agy is not installed here; this spec checks the flags against its own --help');
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'harbor-agy-help-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const help = spawnSync(real.bin, ['--help'], {
    encoding: 'utf8', windowsHide: true, timeout: 30000, cwd: scratch,
    env: { ...process.env, USERPROFILE: scratch, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
  });
  const text = `${help.stdout}${help.stderr}`;
  for (const flag of ['--dangerously-skip-permissions', '--settings', '--conversation', '--model', '--effort', '-i', '--mode', '--add-dir', '--no-server']) {
    assert.ok(new RegExp(`(^|\\s)${flag}(\\s|,)`, 'm').test(text), `this agy does not define ${flag}, which bin/ai passes`);
  }
  assert.match(text, /--mode\s.*\(accept-edits, auto, plan\)/, 'the modes bin/ai names; a new one here is one to look at');
  assert.match(text, /--prompt\s+Alias for --print/, '--prompt is --print, which is why a pane uses -i');
});

test('with nothing configured, the program looked for on PATH is agy, not the provider\'s name', () => {
  const env = { ...process.env, HARBOR_CONFIG_FILE: config, USERPROFILE: profile, HOME: profile };
  delete env.HARBOR_GEMINI_BIN;
  const lib = JSON.stringify(path.join(__dirname, '../../../bin/harbor-bin.cjs'));
  const said = execFileSync(process.execPath, ['-e', `process.stdout.write(require(${lib}).providerBin('gemini'))`], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(said, 'agy');
});

test('a server-capable pin runs standalone for both new and resumed panes', () => {
  const bin = path.join(root, '1.6.4', 'agy.exe');
  fs.mkdirSync(path.dirname(bin));
  fs.writeFileSync(bin, '');
  for (const extra of [[], ['--resume-id', CONV]]) {
    const args = words(run(['--provider', 'gemini', ...extra], { HARBOR_AGY_BIN: bin }));
    assert.ok(args.includes('--no-server'));
    assert.notEqual(args[args.indexOf('--settings') + 1], SETTINGS(work), 'older panes need a compatible file');
  }
});

test('resume maps the status label through the selected account in the configured cache', () => {
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const { folderKey } = require('../../src/main/providers/gemini-config.js');
  const label = 'Orchestrator (Neon)';
  seedRecord(id, { home: profile, conversation_id: id, model: { display_name: label } });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'gemini-models.json'), JSON.stringify({ rows: [],
    accounts: { [folderKey(profile)]: [{ label, id: 'gemini-pro-orchestrator-neon' }] } }));
  assert.deepEqual(words(run(['--provider', 'gemini', '--resume-id', id])).slice(-2), ['--model', 'gemini-pro-orchestrator-neon']);
});

test('a reopen restores approved folders only where allowed, with replacement and removal', () => {
  const id = '44444444-3333-4444-8555-666666666666';
  const contextDir = path.join(profile, '.cache', 'harbor', 'context');
  const { keepPermissionOfPane } = require('../../src/main/providers/gemini-launch.js');
  keepPermissionOfPane(id, modern(['--permission', 'auto', '--add-dir', root]), { contextDir });
  const dirs = (...args) => {
    const argv = modern(['--resume-id', id, ...args]);
    return argv.filter((_, i) => argv[i - 1] === '--add-dir');
  };
  assert.deepEqual(dirs(), [root]);
  assert.deepEqual(dirs('--permission', 'ask'), [root]);
  assert.deepEqual(dirs('--permission', 'plan'), []);
  assert.deepEqual(dirs('--permission', 'full'), []);
  assert.deepEqual(dirs('--add-dir', profile), [profile]);
  assert.deepEqual(dirs('--clear-dirs'), []);
});

test('outside Gemini owner must release this exact conversation before resume', () => {
  const { assertGeminiIdle } = require('../../../bin/harbor-bin.cjs');
  const listing = 'Saved conversations: 2\n' + CONV + '  512.0 KB  2026-12-31 17:35  active  idle';
  assert.throws(() => assertGeminiIdle(CONV, listing), /running elsewhere/);
  assert.doesNotThrow(() => assertGeminiIdle(CONV, listing.replace('active  idle', 'idle  active')));
  assert.doesNotThrow(() => assertGeminiIdle(CONV, ''), 'no word of it is no reason to keep a person out of their own chat');
});

test('pasting a Gemini resume runs the selected launcher under PowerShell, including spaces and apostrophes', {
  skip: process.platform !== 'win32',
}, () => {
  const { resumeCommandForProfile } = require('../../src/renderer/profiles.cjs');
  const cwd = path.join(root, "one's project");
  const configHome = path.join(root, "team's home");
  fs.mkdirSync(cwd);
  fs.mkdirSync(configHome);
  seedRecord(CONV, { permission: 'plan' });
  const invocation = require('../../src/main/script-exec.js').scriptInvocation(AI);
  const line = resumeCommandForProfile(null, [], CONV, undefined, { platform: 'win32', configHome, invocation, cwd }, 'gemini');
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$env:PATH = ''; $env:ELECTRON_RUN_AS_NODE = 'prior'; " + line + "; if ($env:ELECTRON_RUN_AS_NODE -ne 'prior') { exit 2 }"], {
    cwd: root, encoding: 'utf8', windowsHide: true, env: {
      ...process.env, HARBOR_AI_DRY_RUN: '1', HARBOR_CONFIG_FILE: config, HARBOR_AGY_BIN: agy16,
      USERPROFILE: profile, HOME: profile,
    },
  });
  assert.equal(output.trim(), run(['--provider', 'gemini', '--here', '--resume-id', CONV, '--home', configHome], { HARBOR_AGY_BIN: agy16 }, cwd));
  assert.ok(output.includes(settingsPathFor(cwd, cacheDir, true, 'plan')));
});
