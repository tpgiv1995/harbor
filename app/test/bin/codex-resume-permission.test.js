'use strict';

// A CODEX SESSION RESUMES IN THE PERMISSION MODE IT RAN IN. Every resume used to
// pass the bypass flag, so a read-only session came back with full access. The
// rollouts here are synthetic, in the shape codex 0.160.0 to 0.177.3 writes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync, execFile } = require('node:child_process');
const { createLaunchActions } = require('../../src/main/actions/launch.js');
const { lastCodexPolicy, readCodexResumePermission } = require('../../src/main/providers/codex-resume-settings.js');
const { codexPermissionFromPolicy } = require('../../src/shared/codex-permission.cjs');
const { codexFolderSandboxArgs } = require('../../../bin/harbor-bin.cjs');

const AI = path.join(__dirname, '../../../bin/ai');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-codex-permission-'));
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
const EMPTY_CONFIG = path.join(ROOT, 'config.json');
fs.writeFileSync(EMPTY_CONFIG, '{}');
let homes = 0;
// A home that has chosen its Windows sandbox, so the flags read the same on every
// platform; what a home that never did gets has its own test.
const newHome = (config = '[windows]\nsandbox = "elevated"\n') => {
  const dir = path.join(ROOT, `home-${homes += 1}`);
  fs.mkdirSync(dir);
  if (config) fs.writeFileSync(path.join(dir, 'config.toml'), config);
  return dir;
};
let ids = 0;
const newId = () => `01a14000-0000-7000-8000-${String(ids += 1).padStart(12, '0')}`;

const env = (home, extra = {}) => ({
  ...process.env, HARBOR_AI_DRY_RUN: '1', HARBOR_CONFIG_FILE: EMPTY_CONFIG, CODEX_HOME: home, HARBOR_CODEX_VERSION: '0.155.1', ...extra,
});
const argv = (args, home, extra) => execFileSync(process.execPath, [AI, '--provider', 'codex', ...args], {
  env: env(home, extra), encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
}).trim();
const refusal = (args, home, extra) => {
  try { argv(args, home, extra); } catch (error) { return { stdout: String(error.stdout), stderr: String(error.stderr).trim() }; }
  return assert.fail(`expected bin/ai to refuse: ${args.join(' ')}`);
};

const FLAGS = {
  auto: '--approve-for-me',
  ask: '-a on-request -s workspace-write -c approvals_reviewer=user',
  'read-only': '-a on-request -s read-only -c approvals_reviewer=user',
  full: '--dangerously-bypass-approvals-and-sandbox',
  'read-only-never': '-a never -s read-only -c approvals_reviewer=user',
  'write-never': '-a never -s workspace-write -c approvals_reviewer=user',
  'full-ask': '-a on-request -s danger-full-access -c approvals_reviewer=user',
};
const turn = (sandbox, reviewer = 'user', approval = 'on-request') => ({
  type: 'turn_context', payload: { cwd: '/tmp/fixture', model: 'gpt-6-sol', effort: 'high', approval_policy: approval, approvals_reviewer: reviewer, sandbox_policy: { type: sandbox } },
});
const settings = (thread) => ({ type: 'event_msg', payload: { type: 'thread_settings_applied', thread_id: 't', thread_settings: { model: 'gpt-6-luna', ...thread } } });
const MANAGED = (access) => ({ type: 'managed', file_system: { type: 'restricted', entries: [{ path: { type: 'special', value: { kind: 'root' } }, access: 'read' }, ...(access ? [{ path: { type: 'path', value: '/tmp/fixture' }, access }] : [])] }, network: 'restricted' });

function writeRollout(home, id, rows, { padding = 0, compressed = false, archived = false } = {}) {
  const dir = archived ? path.join(home, 'archived_sessions') : path.join(home, 'sessions', '2026', '10', '15');
  fs.mkdirSync(dir, { recursive: true });
  const lines = [{ type: 'session_meta', payload: { id, cwd: '/tmp/fixture', base_instructions: 'x'.repeat(20000) } }];
  for (const row of rows) {
    lines.push(row);
    // Tool output that merely quotes a record is never one.
    lines.push({ type: 'response_item', payload: { type: 'function_call_output', output: `{"type":"turn_context","payload":{"sandbox_policy":{"type":"danger-full-access"}}} ${'y'.repeat(padding)}` } });
  }
  const text = `${lines.map((line) => JSON.stringify({ timestamp: '2026-10-15T10:00:00Z', ...line })).join('\n')}\n`;
  const file = path.join(dir, `rollout-2026-10-15T10-00-00-${id}.jsonl${compressed ? '.zst' : ''}`);
  fs.writeFileSync(file, compressed ? zlib.zstdCompressSync(Buffer.from(text)) : text);
  return file;
}

test('--permission composes the flag set codex accepts for each mode, full access by default', () => {
  const home = newHome();
  assert.equal(argv([], home), `codex ${FLAGS.full}`);
  for (const [mode, flags] of Object.entries(FLAGS)) {
    assert.equal(argv(['--permission', mode, '--model', 'gpt-6-sol', 'hello'], home), `codex ${flags} --model gpt-6-sol hello`);
    // The pane controls land straight after the permission flags, whatever shape those take.
    assert.equal(
      argv(['--permission', mode, '--model', 'gpt-6-sol', 'hello'], home, { HARBOR_CODEX_VERSION: '0.157.0' }),
      `codex ${flags} --no-daemon -c tui.fullscreen_transcript=false --model gpt-6-sol hello`,
    );
  }
  assert.match(refusal(['--permission', 'yolo'], home).stderr, /unknown --permission yolo/);
  assert.throws(() => execFileSync(process.execPath, [AI, '--permission', 'full'], { env: env(home), stdio: 'pipe', windowsHide: true }), /codex (?:and gemini )?only/);
});

test('a resume comes back in the mode the session last ran in, and names no model or effort', () => {
  const home = newHome();
  for (const [mode, rows] of [
    ['full', [turn('danger-full-access', 'user', 'never')]],
    ['auto', [turn('workspace-write', 'auto_review')]],
    ['ask', [turn('read-only'), turn('workspace-write')]],
    ['read-only', [turn('danger-full-access', 'user', 'never'), turn('read-only')]],
    ['read-only-never', [turn('read-only', 'user', 'never')]],
    ['write-never', [turn('workspace-write', 'auto_review', 'never')]],
    ['full-ask', [turn('danger-full-access')]],
    // The newest turn is the one that counts, readable or not.
    ['read-only', [turn('danger-full-access', 'user', 'never'), { type: 'turn_context', payload: { cwd: '/tmp/fixture', approval_policy: 'never' } }]],
  ]) {
    const id = newId();
    writeRollout(home, id, rows);
    assert.equal(argv(['--resume-id', id], home), `codex resume ${FLAGS[mode]} ${id}`, mode);
    assert.equal(argv(['--resume-id', id, 'carry on'], home), `codex resume ${FLAGS[mode]} ${id} 'carry on'`, `${mode} with a prompt`);
    assert.equal(argv(['--resume-id', id, '--permission', 'auto'], home), `codex resume ${FLAGS.auto} ${id}`, 'a named mode wins');
  }
});

test('on Windows a home that never chose a sandbox is given one, or codex makes the folder read-only', () => {
  const NAMED = ['-c', 'windows.sandbox=unelevated'];
  const args = (permission, config, platform = 'win32') => codexFolderSandboxArgs({ permission, codexHome: newHome(config), platform });
  for (const mode of ['auto', 'ask', 'write-never']) {
    assert.deepEqual(args(mode, null), NAMED, mode);
    assert.deepEqual(args(mode, 'model = "gpt-6-sol"\n[projects."C:\\\\windows"]\ntrust_level = "trusted"\n'), NAMED, `${mode}: a folder called windows is not a setting`);
    for (const chosen of ['[windows]\nsandbox = "elevated"\n', 'windows.sandbox = "elevated"\n', 'windows = { sandbox = "elevated" }\n', '[features]\nelevated_windows_sandbox = true\n',
      '[ "windows" ] # mine\r\nsandbox = \'elevated\' # yes\r\n', 'features = { experimental_windows_sandbox = true, other = false }\n']) {
      assert.deepEqual(args(mode, chosen), [], chosen);
    }
    for (const silent of ['# windows.sandbox = "elevated"\n', '[windows]\n', '[windows]\n# sandbox = "elevated"\nother = 1\n', '[profiles.spare.windows]\nsandbox = "elevated"\n',
      'elevated_windows_sandbox = true\n', '[features]\nelevated_windows_sandbox = false\n', 'notes = """\n[windows]\nsandbox = "elevated"\n"""\n', '[windows]\nsandbox = ""\n']) {
      assert.deepEqual(args(mode, silent), NAMED, silent);
    }
    assert.deepEqual(args(mode, null, 'darwin'), []);
  }
  for (const mode of ['full', 'read-only', 'read-only-never', 'full-ask']) assert.deepEqual(args(mode, null), [], mode);
  if (process.platform === 'win32') assert.equal(argv(['--permission', 'ask'], newHome(null)), `codex ${FLAGS.ask} ${NAMED.join(' ')}`);
});

test('a resume names a model, an effort or a mode only when the caller did', () => {
  const home = newHome();
  const id = newId();
  writeRollout(home, id, [turn('read-only')]);
  assert.equal(
    argv(['--resume-id', id, '--model', 'gpt-6-sol', '--effort', 'high'], home),
    `codex resume ${FLAGS['read-only']} --model gpt-6-sol -c model_reasoning_effort=high ${id}`,
    'the mode is still the recorded one',
  );
});

test('web search and extra folders are codex launch choices, and a folder needs its full path', () => {
  const home = newHome();
  const extra = path.join(ROOT, 'extra folder');
  assert.equal(argv(['--permission', 'ask', '--search', '--add-dir', extra, '--add-dir', `${extra} 2`, 'hello'], home),
    `codex ${FLAGS.ask} --search --add-dir '${extra}' --add-dir '${extra} 2' hello`);
  assert.match(refusal(['--add-dir', 'relative'], home).stderr, /--add-dir needs a full path/);
  assert.match(refusal(['--add-dir', '--search'], home).stderr, /requires a value, got the flag/);
  for (const flag of [['--search'], ['--add-dir', ROOT]]) {
    assert.throws(() => execFileSync(process.execPath, [AI, ...flag], { env: env(home), stdio: 'pipe', windowsHide: true }), /codex (?:and gemini )?only/);
  }
});

test('a mode changed after the last turn is the mode the session comes back in', () => {
  const home = newHome();
  for (const [mode, thread] of [
    ['read-only', { approval_policy: 'on-request', approvals_reviewer: 'user', permission_profile: MANAGED() }],
    ['ask', { cwd: '/tmp/fixture', approval_policy: 'on-request', approvals_reviewer: 'user', permission_profile: MANAGED('write') }],
    ['full', { approval_policy: 'never', approvals_reviewer: 'user', permission_profile: { type: 'disabled' }, active_permission_profile: { id: ':danger-full-access' } }],
  ]) {
    const id = newId();
    writeRollout(home, id, [turn(mode === 'full' ? 'read-only' : 'danger-full-access', 'user', 'never'), settings(thread)]);
    assert.equal(argv(['--resume-id', id], home), `codex resume ${FLAGS[mode]} ${id}`, mode);
  }
  // A settings row that only changes the model says nothing about permissions.
  const id = newId();
  writeRollout(home, id, [turn('read-only'), settings({ reasoning_effort: 'low' })]);
  assert.equal(argv(['--resume-id', id], home), `codex resume ${FLAGS['read-only']} ${id}`);
});

test('the preferences in config.json reach a launch, and a resume keeps the mode it ran in', () => {
  const home = newHome();
  const config = path.join(home, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ preferences: { claudeAutoMode: true, codexAutoMode: true } }));
  const on = { HARBOR_CONFIG_FILE: config };
  assert.equal(argv([], home, on), `codex ${FLAGS.auto}`);
  assert.equal(argv(['--permission', 'full'], home, on), `codex ${FLAGS.full}`);
  assert.equal(
    execFileSync(process.execPath, [AI], { env: env(home, { ...on, HARBOR_CLAUDE_BIN: 'claude' }), encoding: 'utf8', windowsHide: true }).trim(),
    'claude --permission-mode auto --allow-dangerously-skip-permissions',
  );
  const id = newId();
  writeRollout(home, id, [turn('danger-full-access', 'user', 'never')]);
  assert.equal(argv(['--resume-id', id], home, on), `codex resume ${FLAGS.full} ${id}`);
  const unused = newId();
  writeRollout(home, unused, []);
  assert.equal(argv(['--resume-id', unused], home, on), `codex resume ${FLAGS.auto} ${unused}`, 'nothing recorded: the default for a new session');
});

test('a resume is never wider than what the record says', () => {
  const special = (kind, access) => ({ path: { type: 'special', value: { kind } }, access });
  const folder = (value, access) => ({ path: { type: 'path', value }, access });
  const managed = (...entries) => ({ type: 'managed', file_system: { entries } });
  const all = special('root', 'read');
  for (const [record, mode] of [
    [{ sandboxPolicy: { type: 'danger-full-access' }, approvalPolicy: 'never' }, 'full'],
    [{ sandboxPolicy: { type: 'danger-full-access' }, approvalPolicy: 'on-request' }, 'full-ask'],
    [{ sandboxPolicy: { type: 'danger-full-access' }, approvalPolicy: 'untrusted' }, 'ask'],
    [{ sandboxPolicy: { type: 'danger-full-access' } }, 'ask'],
    [{ sandboxPolicy: { type: 'workspace-write' }, approvalPolicy: 'never' }, 'write-never'],
    [{ sandboxPolicy: { type: 'workspace-write' }, approvalPolicy: 'untrusted', approvalsReviewer: 'auto_review' }, 'ask'],
    [{ sandboxPolicy: { type: 'workspace-write' } }, 'ask'],
    [{ sandboxPolicy: { type: 'read-only' }, approvalPolicy: 'never' }, 'read-only-never'],
    [{ sandboxPolicy: { type: 'some-new-sandbox' }, approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' }, 'read-only'],
    [{ sandboxPolicy: { type: 'external-sandbox' }, approvalPolicy: 'never' }, 'read-only'],
    [{ activeProfile: { id: ':workspace' }, approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' }, 'auto'],
    [{ activeProfile: { id: 'a-named-profile' }, approvalPolicy: 'never' }, 'read-only'],
    [{ activeProfile: { id: 'a-named-profile' }, permissionProfile: managed(all, folder('/x', 'read')), approvalPolicy: 'on-request' }, 'read-only'],
    [{ activeProfile: { id: ':danger-full-access' }, permissionProfile: managed(all), approvalPolicy: 'never' }, 'read-only-never'],
    [{ activeProfile: { id: ':read-only' }, permissionProfile: managed(all, special('project_roots', 'write')), approvalPolicy: 'on-request' }, 'ask'],
    [{ cwd: 'C:\\Work\\App', permissionProfile: managed(all, folder('c:/work/app/', 'write')), approvalPolicy: 'on-request' }, 'ask'],
    // A turn names its sandbox beside the profile: the narrower one counts, whichever that is.
    [{ cwd: '/work/app', sandboxPolicy: { type: 'workspace-write' }, permissionProfile: managed(all, folder('/work/app/reports', 'write')), approvalPolicy: 'never' }, 'read-only-never'],
    [{ sandboxPolicy: { type: 'read-only' }, permissionProfile: { type: 'disabled' }, approvalPolicy: 'never' }, 'read-only-never'],
    [{ sandboxPolicy: { type: 'workspace-write' }, permissionProfile: managed(all, special('project_roots', 'write')), approvalPolicy: 'never' }, 'write-never'],
    [{ sandboxPolicy: { type: 'workspace-write' }, permissionProfile: managed(folder('/work/app', 'write')), approvalPolicy: 'never' }, null],
    [{ sandboxPolicy: { type: 'danger-full-access' }, permissionProfile: { type: 'managed' }, approvalPolicy: 'never' }, 'read-only'],
    // One folder inside the project, as Codex names it, is not the project.
    [{ permissionProfile: managed(all, { path: { type: 'special', value: { kind: 'project_roots', subpath: 'reports' } }, access: 'write' }), approvalPolicy: 'on-request' }, 'read-only'],
    // Writing one other folder is not writing the project.
    [{ cwd: '/work/app', permissionProfile: managed(all, folder('/work/app/out', 'write')), approvalPolicy: 'never' }, 'read-only-never'],
    // A profile that keeps something from being read is narrower than any flag.
    [{ permissionProfile: managed(all, special('project_roots', 'write'), folder('/secrets', 'none')), approvalPolicy: 'on-request' }, null],
    [{ permissionProfile: managed(folder('/work/app', 'read')), approvalPolicy: 'never' }, null],
    [{ permissionProfile: { type: 'disabled' }, approvalPolicy: 'never' }, 'full'],
    [{ permissionProfile: { type: 'managed' } }, 'read-only'],
    [{}, 'read-only'],
  ]) assert.equal(codexPermissionFromPolicy(record), mode, JSON.stringify(record));
});

test('compressed and archived sessions resume in their own mode too', { skip: !zlib.zstdCompressSync && 'this node has no zstd' }, () => {
  const home = newHome();
  for (const options of [{ compressed: true }, { archived: true }, { archived: true, compressed: true }]) {
    const id = newId();
    writeRollout(home, id, [turn('danger-full-access'), turn('read-only')], { ...options, padding: 5000 });
    assert.equal(argv(['--resume-id', id], home), `codex resume ${FLAGS['read-only']} ${id}`, JSON.stringify(options));
  }
});

test('the newest record is found whatever the window size, however far back it is', async () => {
  const home = newHome();
  const file = writeRollout(home, newId(), [turn('danger-full-access'), turn('read-only')], { padding: 5000 });
  for (const chunkBytes of [1, 64, 1000, 4096, 5100, 1 << 20]) {
    assert.equal((await lastCodexPolicy(file, { chunkBytes })).sandboxPolicy.type, 'read-only', `read ${chunkBytes} bytes at a time`);
  }
});

test('a session whose record cannot be found or read is refused in one line, unless a mode is named', async () => {
  const home = newHome();
  const missing = newId();
  const out = refusal(['--resume-id', missing], home);
  assert.equal(out.stdout, '', 'no command line is produced');
  assert.match(out.stderr, new RegExp(`^ai: cannot resume codex session ${missing}: there is no rollout for it under `));
  assert.equal(out.stderr.split('\n').length, 1, 'the app shows the last stderr line');
  assert.equal(argv(['--resume-id', missing, '--permission', 'read-only'], home), `codex resume ${FLAGS['read-only']} ${missing}`);

  const corrupt = newId();
  fs.mkdirSync(path.join(home, 'sessions', '2026', '10', '15'), { recursive: true });
  fs.writeFileSync(path.join(home, 'sessions', '2026', '10', '15', `rollout-2026-10-15T10-00-00-${corrupt}.jsonl.zst`), 'not zstd at all');
  assert.match(refusal(['--resume-id', corrupt], home).stderr, new RegExp(`^ai: cannot resume codex session ${corrupt}: its rollout .* could not be read`));

  // Opened and never used: nothing was recorded, so the launch default stands.
  const unused = newId();
  writeRollout(home, unused, []);
  assert.equal(await readCodexResumePermission(unused, home), null);
  assert.equal(argv(['--resume-id', unused], home), `codex resume ${FLAGS.full} ${unused}`);
});

test('a change that names only the approvals is kept beside the sandbox of the turn before it', () => {
  const home = newHome();
  for (const options of [{}, ...(zlib.zstdCompressSync ? [{ compressed: true }] : [])]) {
    const id = newId();
    writeRollout(home, id, [turn('danger-full-access', 'user', 'never'), settings({ approval_policy: 'on-request' })], options);
    assert.equal(argv(['--resume-id', id], home), `codex resume ${FLAGS['full-ask']} ${id}`);
    const reviewer = newId();
    writeRollout(home, reviewer, [turn('read-only', 'auto_review', 'never'), settings({ approvals_reviewer: 'user' })], options);
    assert.equal(argv(['--resume-id', reviewer], home), `codex resume ${FLAGS['read-only-never']} ${reviewer}`);
    const tightened = newId();
    writeRollout(home, tightened, [turn('danger-full-access', 'user', 'never'), settings({ permission_profile: MANAGED() }), settings({ approval_policy: 'on-request' })], options);
    assert.equal(argv(['--resume-id', tightened], home), `codex resume ${FLAGS['read-only']} ${tightened}`);
  }
});

test('a session that ran and left no readable record comes back asking; a profile no flag can repeat is refused', () => {
  const home = newHome();
  const id = newId();
  writeRollout(home, id, [{ type: 'event_msg', payload: { type: 'user_message', message: 'hi' } }, { type: 'event_msg', payload: { type: 'task_complete' } }]);
  assert.equal(argv(['--resume-id', id], home), `codex resume ${FLAGS['read-only']} ${id}`);
  // However the record is spelled, and whatever kind it is: something happened.
  const messages = [{ type: 'response_item', payload: { type: 'message', role: 'user', content: [] } }];
  for (const write of [(row) => JSON.stringify(row), (row) => JSON.stringify(row, null, 1).replace(/\n\s*/g, ' ')]) {
    const quiet = newId();
    const file = writeRollout(home, quiet, []);
    fs.appendFileSync(file, `\n${messages.map(write).join('\n')}\n`);
    assert.equal(argv(['--resume-id', quiet], home), `codex resume ${FLAGS['read-only']} ${quiet}`);
  }
  // A newest turn cut short says nothing readable, so the older, wider one must not answer for it.
  const torn = newId();
  fs.appendFileSync(writeRollout(home, torn, [turn('danger-full-access', 'user', 'never')]), '\n{"type":"turn_context","payload":{"sandbox_pol');
  assert.equal(argv(['--resume-id', torn], home), `codex resume ${FLAGS['read-only']} ${torn}`);
  const narrow = newId();
  const entries = [{ path: { type: 'path', value: '/tmp/fixture' }, access: 'read' }];
  writeRollout(home, narrow, [settings({ approval_policy: 'never', permission_profile: { type: 'managed', file_system: { type: 'restricted', entries } } })]);
  assert.match(refusal(['--resume-id', narrow], home).stderr, /a permission profile of its own, which no flag can repeat.*--permission/);
});

test('the reason reaches the window that asked for the resume', async () => {
  const home = newHome();
  const missing = newId();
  const actions = createLaunchActions({
    profiles: [{ id: 'codex-home', provider: 'codex', configHome: home }],
    execFile: (command, args, options, callback) => execFile(command, args, { ...options, windowsHide: true, env: env(home) }, callback),
  });
  await assert.rejects(
    actions.resumeProviderSession({ provider: 'codex', cwd: home, id: missing, configHome: home }),
    new RegExp(`cannot resume codex session ${missing}: there is no rollout`),
  );
});
