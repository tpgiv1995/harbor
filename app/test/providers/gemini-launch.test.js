'use strict';

// What a Gemini pane needs on disk before agy starts (2026-11-23): the status-line wrapper at a space-free path, the
// per-folder settings file for `--settings`, a sweep of old tee files, and the model a resume reopens on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  prepareGeminiLaunch, settingsPathFor, wrapperPathFor, wrapperText, pruneTeeFiles, lastGeminiModel, lastGeminiPermission,
  keepLaunchedPermission, keepPermissionOfPane, ownToolPermission, folderKey, CMD_SAFE,
} = require('../../src/main/providers/gemini-launch.js');

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'gemini-launch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const CONV = '32fe68ca-b177-4dba-86f4-6272f59c04b9';

test('one settings file per working folder, whatever the case or trailing slash', () => {
  const cache = path.join(path.sep, 'cache');
  assert.equal(settingsPathFor('C:\\Work\\Demo', cache), settingsPathFor('c:\\work\\demo\\', cache));
  assert.notEqual(settingsPathFor('C:\\work\\one', cache), settingsPathFor('C:\\work\\two', cache));
  assert.match(path.basename(settingsPathFor('C:\\x', cache)), /^settings-[0-9a-f]{12}\.json$/);
  assert.equal(folderKey('C:\\a'), folderKey('c:\\a'));
});

test('on Windows the settings name the wrapper as the status line and trust only this folder', (t) => {
  const cache = tmp(t);
  const cwd = path.join(cache, 'work');
  const result = prepareGeminiLaunch({ cwd, cacheDir: cache, execPath: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\app dir\\tee.cjs', electron: false, platform: 'win32' });
  assert.equal(result.statusLine, true);
  assert.equal(result.settingsFile, settingsPathFor(cwd, cache));
  const settings = JSON.parse(fs.readFileSync(result.settingsFile, 'utf8'));
  assert.deepEqual(settings.trustedWorkspaces, [cwd]);
  assert.equal(settings.showFeedbackSurvey, false, 'agy\'s feedback survey would replace the prompt box after a turn and refuse every send');
  assert.deepEqual(settings.statusLine, { type: 'command', command: wrapperPathFor(cache) });
  assert.equal(CMD_SAFE.test(settings.statusLine.command), true, 'the command agy hands to cmd /c holds no space');
  // The paths WITH spaces live inside the wrapper, which cmd reads as a script, not as a command line.
  const text = fs.readFileSync(wrapperPathFor(cache), 'utf8');
  assert.match(text, /"C:\\Program Files\\nodejs\\node\.exe" "C:\\app dir\\tee\.cjs"/);
  assert.equal(text.includes('ELECTRON_RUN_AS_NODE'), false, 'plain node needs no switch');
  assert.equal(text.includes('\r\n'), true, 'a .cmd file is written with CRLF');
});

test('under Electron the wrapper sets ELECTRON_RUN_AS_NODE for its own child only', () => {
  const text = wrapperText({ execPath: 'C:\\apps\\harbor.exe', script: 'C:\\x\\tee.cjs', electron: true });
  assert.match(text, /set "ELECTRON_RUN_AS_NODE=1"\r\n"C:\\apps\\harbor\.exe" "C:\\x\\tee\.cjs"/);
});

test('the Windows command runs the tee from a path with spaces', (t) => {
  const cacheDir = path.join(tmp(t), 'cache folder');
  const result = prepareGeminiLaunch({ cwd: cacheDir, cacheDir, platform: 'win32' });
  const { command } = JSON.parse(fs.readFileSync(result.settingsFile)).statusLine;
  assert.equal(command, 'call "' + wrapperPathFor(cacheDir) + '"');
  if (process.platform === 'win32') {
    const run = require('node:child_process').spawnSync('cmd.exe', ['/d', '/c', command], {
      windowsVerbatimArguments: true, windowsHide: true, input: '{"agent_state":"idle"}', encoding: 'utf8',
      env: { ...process.env, HARBOR_CONTEXT_DIR: cacheDir },
    });
    assert.equal(run.stdout.trim(), '? for shortcuts', run.stderr);
  }
});

for (const platform of ['darwin', 'linux']) test(platform + ' executes the quoted status command in a shell', (t) => {
  const cacheDir = tmp(t);
  const result = prepareGeminiLaunch({ cwd: cacheDir, cacheDir, platform, electron: true,
    execPath: '/a b/node', script: "/x/y'z.cjs" });
  const { command } = JSON.parse(fs.readFileSync(result.settingsFile)).statusLine;
  assert.equal(command, "ELECTRON_RUN_AS_NODE=1 '/a b/node' '/x/y'\\''z.cjs'");
  assert.equal(fs.existsSync(wrapperPathFor(cacheDir)), false);
  const script = path.join(cacheDir, "print it's status.cjs");
  fs.writeFileSync(script, 'console.log(process.env.ELECTRON_RUN_AS_NODE, JSON.parse(require("fs").readFileSync(0)).value)');
  const real = prepareGeminiLaunch({ cwd: cacheDir, cacheDir, platform, electron: true, script });
  const line = JSON.parse(fs.readFileSync(real.settingsFile)).statusLine.command;
  const shell = process.platform === 'win32' ? 'sh.exe' : '/bin/sh';
  const run = require('node:child_process').spawnSync(shell, ['-c', line], {
    windowsHide: true, input: '{"value":"live"}', encoding: 'utf8',
  });
  assert.equal(run.stdout?.trim(), '1 live', run.error?.message || run.stderr);
});

test('a second launch rewrites nothing when nothing changed, and rewrites a wrapper whose interpreter moved', (t) => {
  const cache = tmp(t);
  const args = { cwd: path.join(cache, 'w'), cacheDir: cache, execPath: 'C:\\n\\node.exe', script: 'C:\\s.cjs', electron: false, platform: 'win32' };
  prepareGeminiLaunch(args);
  const first = fs.statSync(wrapperPathFor(cache)).mtimeMs;
  const settingsFirst = fs.statSync(settingsPathFor(args.cwd, cache)).mtimeMs;
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(wrapperPathFor(cache), past, past);
  fs.utimesSync(settingsPathFor(args.cwd, cache), past, past);
  prepareGeminiLaunch(args);
  assert.equal(fs.statSync(wrapperPathFor(cache)).mtimeMs, past.getTime(), 'unchanged wrapper untouched');
  assert.equal(fs.statSync(settingsPathFor(args.cwd, cache)).mtimeMs, past.getTime(), 'unchanged settings untouched');
  assert.ok(first >= 0 && settingsFirst >= 0);
  prepareGeminiLaunch({ ...args, execPath: 'D:\\moved\\node.exe' });
  assert.match(fs.readFileSync(wrapperPathFor(cache), 'utf8'), /D:\\moved\\node\.exe/);
});

test('tee files nobody has written for two weeks are swept, nothing else is', (t) => {
  const dir = tmp(t);
  const now = Date.now();
  const make = (name, ageMs) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, '{}');
    const when = new Date(now - ageMs);
    fs.utimesSync(file, when, when);
    return file;
  };
  const DAY = 24 * 3600 * 1000;
  const oldTee = make(`gemini-${CONV}.json`, 20 * DAY);
  const oldTemp = make(`gemini-${CONV}.json.tmp-123`, 20 * DAY);
  const freshTee = make('gemini-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.json', 1 * DAY);
  const claudeTee = make('11111111-2222-4333-8444-555555555555.json', 90 * DAY);
  const other = make('gemini-notes.json', 90 * DAY);
  const asks = make('gemini-bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee.json', 90 * DAY);
  fs.writeFileSync(asks, '{"permission":"ask"}');
  fs.utimesSync(asks, new Date(now - 90 * DAY), new Date(now - 90 * DAY));
  assert.equal(pruneTeeFiles(dir, { now }), 2);
  assert.equal(fs.existsSync(asks), true, 'without its record a session that asks would come back with full access');
  assert.equal(fs.existsSync(oldTee), false);
  assert.equal(fs.existsSync(oldTemp), false);
  for (const kept of [freshTee, claudeTee, other]) assert.equal(fs.existsSync(kept), true, `${path.basename(kept)} is not a stale gemini tee`);
  assert.equal(pruneTeeFiles(path.join(dir, 'missing'), { now }), 0);
});

function writeTranscript(root, lines) {
  const dir = path.join(root, 'brain', CONV, '.system_generated', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'transcript_full.jsonl'), `${lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`);
}

test('a resume reopens on the model the conversation last answered with', (t) => {
  const root = tmp(t);
  writeTranscript(root, [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\nhi\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', content: 'a' },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', content: 'result' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-low', content: 'b' },
    { step_index: 4, source: 'MODEL', type: 'GENERIC', model: 'gemini-not-this-one', content: 'result' },
  ]);
  assert.equal(lastGeminiModel(root, CONV), 'gemini-4-hydrogen-low', 'the newest PLANNER_RESPONSE wins');
});

test('nothing readable means no model is named, never a guess', (t) => {
  const root = tmp(t);
  assert.equal(lastGeminiModel(root, CONV), null, 'no transcript');
  writeTranscript(root, [{ step_index: 0, type: 'USER_INPUT', content: 'x' }, '{torn']);
  assert.equal(lastGeminiModel(root, CONV), null, 'no answer yet');
  writeTranscript(root, [{ step_index: 1, type: 'PLANNER_RESPONSE', model: 'claude-opus-5-5-low', content: 'x' }]);
  assert.equal(lastGeminiModel(root, CONV), null, 'only gemini- slugs are ever passed to --model');
});

test('a long record at the tail does not hide an older model: the read is bounded and skips the cut head line', (t) => {
  const root = tmp(t);
  const big = { step_index: 9, type: 'GENERIC', content: 'x'.repeat(5000) };
  writeTranscript(root, [{ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-low', content: 'a' }, big, big]);
  assert.equal(lastGeminiModel(root, CONV, { maxBytes: 4000 }), null, 'outside the window it is simply not found');
  assert.equal(lastGeminiModel(root, CONV), 'gemini-4-neon-low');
});

// 2026-11-26: an orchestrator's steps run on other models, so the newest step's slug reopened "Orchestrator (Neon)" as plain
// Gemini 4 Hydrogen (XHigh). The model agy's status line named (Harbor's tee) wins, mapped through the cached model list.
test('a resume reopens on the model the session was given, not the one its last step ran on', (t) => {
  const root = tmp(t);
  const ctx = path.join(root, 'ctx');
  fs.mkdirSync(ctx);
  const modelsFile = path.join(root, 'gemini-models.json');
  fs.writeFileSync(modelsFile, JSON.stringify({ rows: [
    { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  ] }));
  writeTranscript(root, [
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-xhigh', content: 'a', created_at: '2026-11-26T06:50:00Z' },
    { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-xhigh', content: 'b', created_at: '2026-11-26T06:56:55Z' },
  ]);
  const tee = (writtenAt) => fs.writeFileSync(path.join(ctx, `gemini-${CONV}.json`), JSON.stringify({
    conversation_id: CONV, model: { id: 'Orchestrator (Neon)', display_name: 'Orchestrator (Neon)', effort: null },
    writtenAt, writtenAtMs: Date.parse(writtenAt),
  }));
  const opts = { contextDir: ctx, modelsFile };
  assert.equal(lastGeminiModel(root, CONV, opts), 'gemini-4-hydrogen-xhigh', 'no tee: the newest step, as before');
  tee('2026-11-26T06:57:26Z');
  assert.equal(lastGeminiModel(root, CONV, opts), 'gemini-pro-orchestrator-neon');
  tee('2026-11-26T05:00:00Z');
  assert.equal(lastGeminiModel(root, CONV, opts), 'gemini-4-hydrogen-xhigh', 'a tee long older than the steps is stale');
  tee('2026-11-26T06:57:26Z');
  assert.equal(lastGeminiModel(root, CONV, { contextDir: ctx, modelsFile: path.join(root, 'none.json') }), 'gemini-4-hydrogen-xhigh', 'a label with no id in the list cannot be launched');
});

test('a modern launch overrides Agent View and the server without changing the legacy file', t => {
  const cacheDir = tmp(t);
  const legacy = prepareGeminiLaunch({ cwd: cacheDir, cacheDir });
  const modern = prepareGeminiLaunch({ cwd: cacheDir, cacheDir, standalone: true });
  const read = launch => JSON.parse(fs.readFileSync(launch.settingsFile, 'utf8'));
  assert.equal(read(modern).agentViewOnStart, false);
  assert.equal(read(modern).sharedServer, 'off');
  assert.equal(read(legacy).agentViewOnStart, undefined);
});

test('the launch settings of a mode that asks outrank an account set to never ask', (t) => {
  const cacheDir = tmp(t);
  const settings = (permission) => JSON.parse(fs.readFileSync(prepareGeminiLaunch({ cwd: 'C:\\work\\demo', cacheDir, standalone: true, permission }).settingsFile, 'utf8'));
  // Measured on 1.6.4: an account's own toolPermission "always-proceed" left Ask asking nothing without this.
  for (const mode of ['auto', 'accept-edits', 'ask', 'plan']) assert.equal(settings(mode).toolPermission, 'request-review', mode);
  assert.equal(settings('ask').agentMode, '', 'without it agy starts in Auto');
  assert.equal('agentMode' in settings('auto'), false, 'its flag says it');
  assert.equal('toolPermission' in settings('full'), false);
  // "strict" asks for more than any mode here, so an account that has it keeps it, in a file of its own.
  const strict = prepareGeminiLaunch({ cwd: 'C:\\work\\demo', cacheDir, standalone: true, permission: 'ask', own: 'strict' }).settingsFile;
  assert.equal(JSON.parse(fs.readFileSync(strict, 'utf8')).toolPermission, 'strict');
  assert.equal(settings('ask').toolPermission, 'request-review');
  const stateDir = tmp(t);
  assert.equal(ownToolPermission(stateDir), null);
  fs.writeFileSync(path.join(stateDir, 'settings.json'), '{"toolPermission":"strict"}');
  assert.equal(ownToolPermission(stateDir), 'strict');
  assert.deepEqual(settings(undefined), settings('full'));
});

test('where no status line runs, the mode a session was launched in is kept all the same', (t) => {
  const contextDir = tmp(t);
  const at = (argv) => { keepPermissionOfPane(CONV, argv, { contextDir }); return lastGeminiPermission(CONV, { contextDir }); };
  assert.equal(at(['agy', '--dangerously-skip-permissions', '--settings', 'x.json']), 'full');
  assert.equal(fs.readdirSync(contextDir).length, 1);
  assert.equal(at(['agy', '--mode', 'plan', '--settings', 'x-plan.json']), 'plan');
  assert.equal(at(['agy', '--settings', settingsPathFor('/work', '/cache', true, 'ask')]), 'ask');
  assert.equal(at(['agy', '--settings', settingsPathFor('/work', '/cache', true, 'ask', 'strict')]), 'ask');
  assert.equal(at(undefined), 'ask', 'a pane whose command is not known says nothing');
  // The record of the status line knows more: Shift+Tab, too.
  fs.writeFileSync(path.join(contextDir, `gemini-${CONV}.json`), JSON.stringify({ permission: 'auto', launchMs: Date.now() }));
  assert.equal(lastGeminiPermission(CONV, { contextDir }), 'auto');
  fs.rmSync(path.join(contextDir, `gemini-${CONV}.json`));
  keepLaunchedPermission(CONV, 'full', { contextDir });
  assert.equal(lastGeminiPermission(CONV, { contextDir }), 'full', 'reopened with full access');
});

test('the newest successful launch wins until its own status arrives', (t) => {
  const contextDir = tmp(t);
  const mode = () => lastGeminiPermission(CONV, { contextDir });
  const tee = (permission, launchMs) => fs.writeFileSync(path.join(contextDir, 'gemini-' + CONV + '.json'),
    JSON.stringify({ permission, launchMs, writtenAtMs: 9999 }));
  tee('full', 10);
  keepLaunchedPermission(CONV, 'plan', { contextDir, launchMs: 20 });
  assert.equal(mode(), 'plan');
  tee('ask', 20);
  assert.equal(mode(), 'ask');
  keepLaunchedPermission(CONV, 'full', { contextDir, launchMs: 30 });
  assert.equal(mode(), 'full');
});

test('failure to install the status command tells the launcher which file was unavailable', t => {
  const cacheDir = tmp(t);
  fs.writeFileSync(path.join(cacheDir, 'gemini'), '');
  assert.throws(() => prepareGeminiLaunch({ cacheDir, cwd: cacheDir, platform: 'win32' }), /live status is unavailable.*statusline.cmd/);
});

test('workspace trust separates POSIX case and folds Windows case', () => {
  assert.notEqual(folderKey('/work/App', 'linux'), folderKey('/work/app', 'linux'));
  assert.equal(folderKey('/work/App/./', 'linux'), folderKey('/work/App', 'linux'));
  assert.equal(folderKey('D:/Work/App', 'win32'), folderKey('d:/work/app/', 'win32'));
});
