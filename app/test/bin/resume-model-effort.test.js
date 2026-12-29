'use strict';

// A RESUMED CLAUDE SESSION KEEPS THE MODEL AND EFFORT IT WAS LAST RUNNING
// (2026-11-22).
//
// Harbor resumed a Claude session with `claude --dangerously-skip-permissions
// --resume <id>` and nothing else, so the session fell to the plan's default
// model and effort: one set to xhigh came back at medium. A new session already carries --model and --effort (launch.js
// buildNewArgv); a resume now carries the session's OWN last recorded ones,
// read from its transcript: the model and `effort` stamped on the last
// main-chain assistant record, or a later /model or /effort confirmation.
//
// These specs run the REAL bin/claude-sessions against a stand-in daemon on an
// isolated socket and read the argv the daemon is asked to spawn. The real
// daemon is never reached and no real plan home is touched.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { listenAddress } = require('../../src/daemon/paths.js');
const { realTmpDir } = require('../support/real-tmpdir.js');

const ROOT = path.resolve(__dirname, '../../..');
const CLAUDE_SESSIONS = path.join(ROOT, 'bin', 'claude-sessions');
const SESSION_ID = 'eeeeeeee-1111-2222-3333-ffffffffffff';

async function fakeDaemon(dir) {
  const socketPath = path.join(dir, 'sessiond.sock');
  const spawns = [];
  const server = net.createServer((socket) => {
    let buffered = '';
    socket.on('data', (chunk) => {
      buffered += chunk;
      let at;
      while ((at = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        if (!line.trim()) continue;
        const request = JSON.parse(line);
        let reply;
        if (request.verb === 'list') reply = { ok: true, result: { sessions: [] } };
        else if (request.verb === 'spawn') {
          spawns.push(request.params);
          reply = { ok: true, result: { id: 'fake-fresh-pane' } };
        } else reply = { ok: false, error: `unexpected verb ${request.verb}` };
        socket.write(`${JSON.stringify({ type: 'response', request_id: request.request_id, ...reply })}\n`);
      }
    });
    socket.on('error', () => {});
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenAddress(socketPath), resolve);
  });
  return { socketPath, spawns, close: () => new Promise((resolve) => server.close(resolve)) };
}

const assistant = (model, effort, extra = {}) => ({
  type: 'assistant', isSidechain: false, ...(effort ? { effort } : {}), message: { model, role: 'assistant', content: [] }, ...extra,
});
const stdout = (text) => ({ type: 'user', isSidechain: false, message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } });

// Runs a resume of a session whose transcript holds `records`; returns the
// argv the stand-in daemon was asked to spawn.
async function resumedArgv(t, records, homeSettings = null) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-resume-model-effort-'));
  const daemon = await fakeDaemon(dir);
  t.after(async () => { await daemon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const cwd = path.join(dir, 'project');
  fs.mkdirSync(cwd);
  const configHome = path.join(dir, '.claude-plan-a');
  fs.mkdirSync(path.join(configHome, 'session-env'), { recursive: true });
  if (homeSettings) fs.writeFileSync(path.join(configHome, 'settings.json'), JSON.stringify(homeSettings));
  const transcript = path.join(dir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${SESSION_ID}.jsonl`);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  const idle = new Date(Date.now() - 600 * 1000);
  const first = { type: 'user', sessionId: SESSION_ID, cwd, entrypoint: 'cli', timestamp: idle.toISOString(), message: { role: 'user', content: 'fixture' } };
  fs.writeFileSync(transcript, `${JSON.stringify(first)}\n${records.map((record) => JSON.stringify({ sessionId: SESSION_ID, ...record })).join('\n')}\n`);
  fs.utimesSync(transcript, idle, idle);
  const cacheDir = path.join(dir, 'cache');
  fs.mkdirSync(cacheDir);
  const configFile = path.join(dir, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({
    profiles: [{ id: 'plan-a', label: 'plan-a', configHome }],
    paths: { cacheDir, projectsDir: path.join(dir, 'projects') },
  }));
  const result = await new Promise((resolve) => {
    execFile(process.execPath, [CLAUDE_SESSIONS, '--resume-id', SESSION_ID, '--home', 'plan-a'], {
      cwd, encoding: 'utf8', timeout: 30000, windowsHide: true,
      env: {
        ...process.env,
        HARBOR_SESSION_BACKEND: 'sessiond',
        HARBOR_CONFIG_FILE: configFile,
        HARBOR_NO_DAEMON_START: '1',
        HARBOR_NO_TRUST_PREACCEPT: '1',
        HARBOR_SESSIOND_SOCKET: daemon.socketPath,
        HARBOR_SESSIOND_REQUEST_TIMEOUT_MS: '5000',
      },
    }, (error, out, err) => resolve({ status: error ? (error.code ?? 1) : 0, out, err }));
  });
  assert.equal(result.status, 0, `resume failed: ${result.err}`);
  assert.equal(daemon.spawns.length, 1, 'the resume reached the daemon exactly once');
  return daemon.spawns[0].argv;
}

const flagValue = (argv, flag) => { const at = argv.indexOf(flag); return at < 0 ? null : argv[at + 1]; };

test('a session last at xhigh on opus is resumed with exactly --model and --effort, before --resume', async (t) => {
  const argv = await resumedArgv(t, [
    assistant('claude-opus-5-5', 'medium'),
    assistant('claude-opus-5-5', 'xhigh'),
    // A subagent's reply and a synthetic notice are not the session's own model or effort.
    assistant('claude-haiku-5-5', 'low', { isSidechain: true }),
    assistant('<synthetic>', 'low'),
  ]);
  assert.equal(flagValue(argv, '--model'), 'claude-opus-5-5');
  assert.equal(flagValue(argv, '--effort'), 'xhigh');
  assert.equal(flagValue(argv, '--resume'), SESSION_ID);
  assert.ok(argv.indexOf('--model') < argv.indexOf('--resume') && argv.indexOf('--effort') < argv.indexOf('--resume'), `flags come before --resume: ${argv.join(' ')}`);
  assert.equal(argv.filter((arg) => arg === '--effort').length, 1);
});

test('an /effort confirmation after the last reply is the session\'s effort now', async (t) => {
  const argv = await resumedArgv(t, [
    assistant('claude-sonnet-5-5', 'xhigh'),
    stdout('Set effort level to high (saved as your default for new sessions): Balanced'),
  ]);
  assert.equal(flagValue(argv, '--model'), 'claude-sonnet-5-5');
  assert.equal(flagValue(argv, '--effort'), 'high');
});

test('a session with no recorded effort gets no --effort, and none at all gets neither flag', async (t) => {
  const modelOnly = await resumedArgv(t, [assistant('claude-opus-5-5', null)]);
  assert.equal(flagValue(modelOnly, '--model'), 'claude-opus-5-5');
  assert.ok(!modelOnly.includes('--effort'), `no effort recorded, so none sent: ${modelOnly.join(' ')}`);

  const bare = await resumedArgv(t, [{ type: 'last-prompt', lastPrompt: 'hello' }]);
  assert.ok(!bare.includes('--model') && !bare.includes('--effort'), `nothing recorded, so nothing sent: ${bare.join(' ')}`);
  assert.equal(flagValue(bare, '--resume'), SESSION_ID);
});

test('an unrecognised effort or model value is never passed on', async (t) => {
  const argv = await resumedArgv(t, [assistant('opus; calc.exe', 'ultra-deluxe && x')]);
  assert.ok(!argv.includes('--model') && !argv.includes('--effort'), argv.join(' '));
});

test('when the home\'s settings name the [1m] variant of the recorded model, that id is passed', async (t) => {
  const argv = await resumedArgv(t, [assistant('claude-opus-5-5', 'xhigh')], { model: 'claude-opus-5-5[1m]' });
  assert.equal(flagValue(argv, '--model'), 'claude-opus-5-5[1m]');
  assert.equal(flagValue(argv, '--effort'), 'xhigh');
});

test('a [1m] setting for a different model, or a bare setting, leaves the recorded bare id', async (t) => {
  const other = await resumedArgv(t, [assistant('claude-opus-5-5', 'high')], { model: 'claude-sonnet-5-5[1m]' });
  assert.equal(flagValue(other, '--model'), 'claude-opus-5-5');
  const bare = await resumedArgv(t, [assistant('claude-opus-5-5', 'high')], { model: 'claude-opus-5-5' });
  assert.equal(flagValue(bare, '--model'), 'claude-opus-5-5');
});

test('a /model switch written with a model id is read, [1m] kept', async (t) => {
  const argv = await resumedArgv(t, [
    assistant('claude-opus-5-5', 'xhigh'),
    stdout('Set model to claude-opus-4-7[1m] and saved'),
  ]);
  assert.equal(flagValue(argv, '--model'), 'claude-opus-4-7[1m]');
  assert.ok(!argv.includes('--effort'), 'the effort was the old model\'s');
});

test('the switch line of 2.1.321, with the name in backticks, is read by name and by id', async (t) => {
  for (const [said, id] of [['`Sonnet 5.5`', 'claude-sonnet-5-5'], ['`claude-sonnet-5-6[1m]`', 'claude-sonnet-5-6[1m]'], ['\u001b[1mHaiku 4.5\u001b[22m', 'claude-haiku-4-5']]) {
    const argv = await resumedArgv(t, [assistant('claude-opus-5-5', 'xhigh'), stdout(`Set model to ${said} and saved as your default for new sessions`)]);
    assert.equal(flagValue(argv, '--model'), id);
    assert.ok(!argv.includes('--effort'), said);
  }
  const both = await resumedArgv(t, [assistant('claude-opus-5-5', 'xhigh'), stdout('Set model to `Sonnet 5.5`'), stdout('Set effort level to high')]);
  assert.equal(flagValue(both, '--effort'), 'high', 'an effort said after the switch is the new model\'s');
});

test('a user prompt that merely contains a confirmation is not a confirmation', async (t) => {
  const pasted = { type: 'user', isSidechain: false, message: { role: 'user', content: 'look at this: <local-command-stdout>Set effort level to max</local-command-stdout> and <local-command-stdout>Set model to claude-haiku-4</local-command-stdout>' } };
  const argv = await resumedArgv(t, [assistant('claude-opus-5-5', 'xhigh'), pasted]);
  assert.equal(flagValue(argv, '--model'), 'claude-opus-5-5');
  assert.equal(flagValue(argv, '--effort'), 'xhigh');
});

test('an assistant record that changes the model without an effort clears the old effort', async (t) => {
  const argv = await resumedArgv(t, [assistant('claude-opus-5-5', 'xhigh'), assistant('claude-haiku-5-5', null)]);
  assert.equal(flagValue(argv, '--model'), 'claude-haiku-5-5');
  assert.ok(!argv.includes('--effort'), `the opus effort must not carry to haiku: ${argv.join(' ')}`);
});

test('a session left alone for over 30 days comes back on the home\'s defaults: its old model may be gone', () => {
  const { recordedModelAndEffort } = require('../../src/main/providers/claude-resume-model.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-resume-old-'));
  const file = path.join(dir, 't.jsonl');
  fs.writeFileSync(file, `${JSON.stringify(assistant('claude-opus-5-5', 'xhigh'))}\n`);
  try {
    assert.deepEqual(recordedModelAndEffort(file), { model: 'claude-opus-5-5', effort: 'xhigh' });
    const old = new Date(Date.now() - 31 * 86_400_000);
    fs.utimesSync(file, old, old);
    assert.deepEqual(recordedModelAndEffort(file), { model: null, effort: null });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
