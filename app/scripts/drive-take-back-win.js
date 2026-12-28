#!/usr/bin/env node
'use strict';

// LIVE PROOF of "Take back" with a picture against the REAL Claude Code CLI, in
// an ISOLATED daemon (relocated store, its own cwd, never the user's daemon). A
// message with a picture and one without wait behind a running 45 s command;
// both must come back whole, the box must end empty, and the next message must
// not carry the picture along.
//
// Usage (from app/, Windows):
//   ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe scripts/drive-take-back-win.js
// Needs a signed-in claude; costs a few tiny haiku turns. The probe session's
// transcript is deleted afterwards so it never reaches the rail.

const { execPath: guiNodeExec } = require('../test/support/gui-node.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { SessionClient } = require('../src/daemon/client.js');
const { snapshotFromSessions } = require('../src/main/session-daemon/client.js');
const { claudeProjectDir } = require('../src/main/session-send.js');

const { createSessionSend, createLinkRegistry } = require('../src/main/session-send.js');

const DAEMON = path.join(__dirname, '../src/daemon/daemon.js');
const CLAUDE = process.env.HARBOR_PROBE_CLAUDE
  || path.win32.normalize(path.join(process.env.APPDATA || '', 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tmp = fs.realpathSync.native(os.tmpdir());
const store = fs.mkdtempSync(path.join(tmp, 'harbor-take-back-proof-'));
const cwd = fs.mkdtempSync(path.join(tmp, 'harbor-take-back-cwd-'));
const socketPath = path.join(store, 'daemon.sock');
const sendLogFile = path.join(store, 'send-log.jsonl');

// Teardown runs on EVERY exit (see drive-ask-sheet-win.js for why): the store
// names a job namespace and the daemon watches this pid.
const cleanup = { client: null, daemon: null, paneId: null, transcriptDir: null };
async function teardown() {
  const { client, daemon, paneId, transcriptDir } = cleanup;
  if (client && paneId) { try { await client.request('terminate', { id: paneId, signal: 'SIGKILL' }); } catch { /* gone */ } }
  if (client) client.close();
  if (daemon && daemon.exitCode === null) {
    daemon.kill('SIGTERM');
    await Promise.race([new Promise((resolve) => daemon.once('exit', resolve)), sleep(5000)]);
  }
  await sleep(500);
  for (const dir of [store, cwd, transcriptDir].filter(Boolean)) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* best effort */ }
  }
}

async function main() {
  const daemon = spawn(guiNodeExec, [DAEMON], {
    windowsHide: true,
    env: {
      ...process.env,
      HARBOR_SESSIOND_DIR: store,
      HARBOR_SESSIOND_SOCKET: socketPath,
      HARBOR_NO_DAEMON_START: '1',
      HARBOR_SESSIOND_PARENT_PID: String(process.pid),
      HARBOR_SESSIOND_JOB_NAMESPACE: `harbor-take-back-proof-${process.pid}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  cleanup.daemon = daemon;
  let stderr = '';
  daemon.stderr.on('data', (chunk) => { stderr += chunk; });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { const probe = new SessionClient({ socketPath }); const r = await probe.request('health'); probe.close(); if (r.ok) break; } catch { /* not yet */ }
    if (Date.now() > deadline) throw new Error(`daemon never answered: ${stderr}`);
    await sleep(50);
  }
  const client = new SessionClient({ socketPath });
  cleanup.client = client;
  const childEnv = {};
  for (const key of ['SystemRoot', 'PATH', 'PATHEXT', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'PROGRAMFILES', 'ProgramData', 'CLAUDE_CONFIG_DIR']) {
    if (process.env[key]) childEnv[key] = process.env[key];
  }
  const claudeSession = randomUUID();
  const spawned = await client.request('spawn', {
    argv: [CLAUDE, '--session-id', claudeSession, '--model', 'haiku', '--effort', 'low', '--permission-mode', 'bypassPermissions'],
    cwd,
    env: childEnv,
    cols: 120,
    rows: 60,
  });
  const paneId = spawned.id;
  cleanup.paneId = paneId;
  const transcript = path.join(claudeProjectDir(cwd), `${claudeSession}.jsonl`);
  cleanup.transcriptDir = path.dirname(transcript);
  console.log(`spawned pane ${paneId}, claude session ${claudeSession}`);

  const readScreen = async (lines, source) => {
    const screen = await client.request('screen', { id: paneId, scrollback: lines });
    const text = String(source === 'visible' ? screen.visible : screen.text).split('\n');
    while (text.length && !text.at(-1).trim()) text.pop();
    return text.slice(-lines).join('\n');
  };
  const until = async (fn, ms, what) => {
    const t = Date.now() + ms;
    while (Date.now() < t) { const v = await fn(); if (v) return v; await sleep(400); }
    throw new Error(what);
  };
  const idle = async () => until(async () => {
    const s = await readScreen(200, 'visible');
    return /❯/u.test(s) && !/Loading|esc to interrupt/iu.test(s) ? s : null;
  }, 60_000, 'composer never came up idle');
  await idle();

  const written = [];
  const acks = []; // the daemon's answer to every key, so a refused one fails the proof
  const send = createSessionSend({
    // The daemon's own list, as the app reads it: Send now asks it whose pane this is.
    snapshot: async () => snapshotFromSessions((await client.request('list')).sessions, os.homedir()),
    readPane: async (_id, lines = 16, source) => readScreen(lines, source),
    terminalBridge: {
      getState: () => ({ controlledPaneId: paneId }),
      requestFocusPane: async () => ({ ok: true }),
      sendInput: (_id, text) => {
        written.push(text);
        acks.push(client.request('input', { id: paneId, text }));
        return { ok: true };
      },
      ensureDialogSize: async () => ({ ok: true }),
    },
    launchActions: { resumeSession: async () => {} },
    getSessionMeta: async () => ({ cwd, path: transcript }),
    links: createLinkRegistry(),
    projectLabelForCwd: () => 'proof',
    sleep,
    setXClipboardImage: async () => {},
    captureDir: path.join(store, 'unrecognized-dialogs'),
    sendLogFile,
  });
  const pane = { paneId, workspaceId: paneId };
  const key = (text) => client.request('input', { id: paneId, text });
  const failures = [];
  const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); if (!ok) failures.push(name); };

  await key('Use the Bash tool, in the foreground (never set run_in_background; this is a timing test), to run exactly: ping -n 45 127.0.0.1 > nul 2>&1; echo first-done . Then reply FIRST.');
  await sleep(500);
  await key('\r');
  // The command itself, not the hooks a session runs when it starts ("running SessionStart hooks").
  // An Enter pressed while the program still starts is lost: press it again while the words stand in the box.
  await until(async () => {
    const s = await readScreen(60, 'visible');
    if (/⎿\s+Running…/u.test(s)) return true;
    if (/❯ Use the Bash tool/u.test(s.slice(s.lastIndexOf('❯')))) { await key('\r'); await sleep(2500); }
    return false;
  }, 90_000, 'the command never started')
    .catch(async (error) => { console.log(await readScreen(60, 'visible')); throw error; });
  await sleep(5000);
  // A real picture and words, sent through Harbor, and words alone after it.
  const picture = path.join(store, 'picture.png');
  fs.copyFileSync(path.join(__dirname, '../build/icon.png'), picture);
  const words = 'Say what colour this picture is.';
  const sent = [await send.send({ sessionId: claudeSession, text: words, images: [picture], pane, provider: 'claude' }).catch((e) => ({ ok: false, reason: e.message })),
    await send.send({ sessionId: claudeSession, text: 'And then say PINEAPPLE.', pane, provider: 'claude' }).catch((e) => ({ ok: false, reason: e.message }))];
  check('both messages went into the queue', sent.every((one) => one.ok), JSON.stringify(sent));
  await sleep(1500);
  const before = await readScreen(60, 'visible');
  check('Claude shows the picture waiting', /\[Image #\d+\]/.test(before), '');
  const back = await send.takeBack({ sessionId: claudeSession, pane });
  check('the words and the picture come back', back.ok && JSON.stringify([back.texts, back.images]) === JSON.stringify([[words, 'And then say PINEAPPLE.'], [picture]]), JSON.stringify(back));
  await sleep(1200);
  const after = await readScreen(60, 'visible');
  check('nothing waits any more and the box is empty', !/to send now/i.test(after) && !/PINEAPPLE|\[Image #/.test(after.split('\n').slice(-12).join('\n')), after.split('\n').slice(-8).join(' / ').slice(0, 300));
  // What is typed next must not carry the old picture along.
  await idle();
  await until(async () => /FIRST/.test(fs.readFileSync(transcript, 'utf8').split('\n').filter((l) => l.includes('"assistant"')).join('')) , 90_000, 'the first turn never ended');
  await sleep(1500);
  const again = await send.send({ sessionId: claudeSession, text: 'Reply with only the word MANGO.', pane, provider: 'claude' });
  await until(async () => /MANGO/.test(fs.readFileSync(transcript, 'utf8').split('\n').filter((l) => l.includes('"type":"assistant"')).join('')), 40_000, 'no answer to the next message');
  const said = fs.readFileSync(transcript, 'utf8').split('\n').filter((l) => l.includes('MANGO') && l.includes('"type":"user"')).join('');
  check('the next message carries no picture', again.ok && !/"type":"image"/.test(said), '');
  if (failures.length) { console.log(`\nPROOF FAILED: ${failures.join('; ')}`); process.exitCode = 1; } else console.log('\nPROOF OK');
}

main()
  .catch((error) => { console.error(`PROOF ERROR: ${error.stack || error.message}`); process.exitCode = 1; })
  .finally(teardown);
