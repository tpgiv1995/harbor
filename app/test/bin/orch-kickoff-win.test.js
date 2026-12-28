'use strict';
const { execPath: guiNodeExec } = require('../support/gui-node.js');

// A REAL WIN32 KICKOFF. The command string both Orch kickoffs build is run as
// [$SHELL || '/bin/bash', '-lc', string], which starts nothing on Windows, and
// every spec of it stopped at the string. This one goes all the way: an
// isolated session daemon, the real kickoff, the real launch action, bin/ai,
// and a stand-in CLI that prints what it was started with.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { SessionClient } = require('../../src/daemon/client.js');
const { SessionDaemonClient } = require('../../src/main/session-daemon/client.js');
const { createLaunchActions } = require('../../src/main/actions/launch.js');
const { checkExecuteMutex, createOrchestrationActions } = require('../../src/main/actions/orchestration.js');
const { realTmpDir } = require('../support/real-tmpdir.js');

const DAEMON = path.resolve(__dirname, '../../src/daemon/daemon.js');
const LAUNCHER = path.resolve(__dirname, '../../../bin/ai');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('Execute starts the CLI in a real Windows pane', { skip: process.platform !== 'win32', timeout: 90_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-orch-kick-'));
  const socketPath = path.join(dir, 'daemon.sock');
  const configHome = path.join(dir, 'home', '.claude');
  const projectRoot = path.join(dir, 'proj');
  fs.mkdirSync(configHome, { recursive: true });
  fs.mkdirSync(projectRoot);
  // The npm shim shape bin/ai resolves to the script behind it.
  const claude = path.join(dir, 'claude.cmd');
  fs.writeFileSync(claude, '@"%dp0%\\standin.js" %*\r\n');
  fs.writeFileSync(path.join(dir, 'standin.js'), "console.log('STANDIN', process.argv.slice(2).join(' '), 'END'); setTimeout(() => {}, 60000);\n");
  const env = {
    HARBOR_SESSIOND_DIR: dir,
    HARBOR_SESSIOND_SOCKET: socketPath,
    HARBOR_NO_DAEMON_START: '1',
    HARBOR_CLAUDE_BIN: claude,
    HARBOR_CONFIG_FILE: path.join(dir, 'config.json'),
  };
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const profiles = [{ id: 'team', configHome, isDefault: true }];
  const daemon = spawn(guiNodeExec, [DAEMON], { windowsHide: true, env: process.env, stdio: 'ignore' });
  const raw = new SessionClient({ socketPath });
  let paneId = null;
  t.after(async () => {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    if (paneId) { try { await raw.request('terminate', { id: paneId, signal: 'SIGKILL' }); } catch { /* gone */ } }
    raw.close();
    if (daemon.exitCode === null) { daemon.kill(); await new Promise((resolve) => daemon.once('exit', resolve)); }
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a dying pane may still hold it */ }
  });
  for (let i = 0; i < 100; i += 1) {
    try { if ((await raw.request('health')).ok) break; } catch { /* starting */ }
    await sleep(100);
  }
  const launch = createLaunchActions({ execFile: (file, args, options, done) => execFile(file, args, { ...options, windowsHide: true }, done), profiles });
  const actions = createOrchestrationActions({
    controlClient: new SessionDaemonClient({ env: process.env, socketPath }),
    config: {
      profiles,
      orchestration: { launcher: LAUNCHER, researchCommand: '/orchestrate-research', executionCommand: '/orchestrate-execution' },
    },
    host: { launchSession: (request) => launch.newSession(request) },
  });
  const launched = await actions.kickoffExecute({ projectRoot, projectLabel: 'proj' });
  const { sessions } = await raw.request('list');
  assert.equal(sessions.length, 1);
  paneId = sessions[0].id;
  assert.equal(sessions[0].agent_session, launched.sessionId);
  const { snapshot } = await new SessionDaemonClient({ env: process.env, socketPath }).snapshot();
  assert.equal(checkExecuteMutex({ projectLabel: 'none', projectRoot, terminalState: snapshot, queue: { batches: [] } }).blocked, true, 'the pane it started blocks a second Execute');
  let text = '';
  for (let i = 0; i < 120 && !/END/.test(text); i += 1) {
    await sleep(250);
    const screen = await raw.request('screen', { id: paneId }).catch((error) => ({ text: error.message }));
    text = typeof screen === 'string' ? screen : screen.text || JSON.stringify(screen);
  }
  assert.match(text.replace(/\s+/g, ' '), /STANDIN .*\/orchestrate-execution END/, `the stand-in never ran: ${text}`);
});
