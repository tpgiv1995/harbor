#!/usr/bin/env node
'use strict';

// LIVE PROOF of "Send now" against the REAL Claude Code CLI in an ISOLATED
// daemon (relocated store, its own cwd, never the user's daemon). A message is
// queued behind a running 45 s command; sessionSend.sendNow must hand it over
// long before that command ends, must refuse while a draft sits in the prompt
// box, and must refuse once nothing is queued.
//
// Usage (from app/, Windows):
//   ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe scripts/drive-send-now-win.js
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
const store = fs.mkdtempSync(path.join(tmp, 'harbor-send-now-proof-'));
const cwd = fs.mkdtempSync(path.join(tmp, 'harbor-send-now-cwd-'));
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
      HARBOR_SESSIOND_JOB_NAMESPACE: `harbor-send-now-proof-${process.pid}`,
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
    if (/⎿\s+(?:Running…|\$ ping)|ctrl\+b to run in background/iu.test(s)) return true;
    if (/❯\s+Use the Bash tool/u.test(s.slice(s.lastIndexOf('❯')))) { await key('\r'); await sleep(2500); }
    return false;
  }, 90_000, 'the command never started')
    .catch(async (error) => { console.log(await readScreen(60, 'visible')); throw error; });
  await sleep(5000);
  const started = Date.now();
  await key('Now reply with only the word PINEAPPLE.');
  await sleep(500);
  await key('\r');
  const queued = await until(async () => { const s = await readScreen(60, 'visible'); return /to send now/iu.test(s) ? s : null; }, 15_000, 'the CLI never showed its send-now hint');
  if (process.env.HARBOR_DRIVE_CAPTURE) fs.writeFileSync(process.env.HARBOR_DRIVE_CAPTURE, `${queued}\n`);
  console.log(queued.split('\n').filter((l) => l.trim()).join('\n'));

  await key('a draft that must stay');
  await sleep(1200);
  let result = await send.sendNow({ sessionId: claudeSession, pane });
  let screen = await readScreen(60, 'visible');
  check('a draft in the box: refused, nothing pressed, the draft is still there', !result.ok && /unsent text/.test(result.reason) && !written.length && /a draft that must stay/.test(screen), result.reason);
  for (let i = 0; i < 'a draft that must stay'.length; i += 1) await key('\x7f');
  await sleep(1200);

  result = await send.sendNow({ sessionId: claudeSession, pane });
  await Promise.all(acks);
  check('Send now with an empty box', result.ok, JSON.stringify({ result, written }));
  const records = () => fs.readFileSync(transcript, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const said = (word) => records().some((r) => r.type === 'assistant' && (r.message?.content || []).some((b) => b.type === 'text' && b.text.includes(word)));
  const taken = await until(async () => {
    try { return said('PINEAPPLE'); } catch { return false; }
  }, 40_000, 'the queued message was never answered').catch(() => false);
  const took = Math.round((Date.now() - started) / 1000);
  check('the queued message was answered before the 45 s command could end', taken && took < 35, `${took} s after it was queued`);

  await idle();
  await sleep(2000);
  written.length = 0;
  result = await send.sendNow({ sessionId: claudeSession, pane });
  check('nothing queued: refused, nothing pressed', !result.ok && /nothing to send now/.test(result.reason) && !written.length, result.reason);
  const kinds = fs.readFileSync(transcript, 'utf8').split('\n').filter((l) => /queue-operation|queued_command|interrupted/.test(l)).map((l) => { const r = JSON.parse(l); return [r.type, r.operation, r.reason, r.attachment?.type, /interrupted/.test(l) ? 'interrupted' : null].filter(Boolean).join(' '); });
  console.log(`transcript: ${kinds.join(' | ')}`);

  // The command that was running when the chord went in must have carried on in
  // the background to its own end, not been cut off.
  const all = () => records();
  const call = all().flatMap((r) => (Array.isArray(r.message?.content) ? r.message.content : [])).find((c) => c.type === 'tool_use' && /ping -n 45/.test(c.input?.command || ''));
  const answer = all().find((r) => Array.isArray(r.message?.content) && r.message.content.some((c) => c.type === 'tool_result' && c.tool_use_id === call?.id));
  const task = answer?.toolUseResult?.backgroundTaskId;
  check('the command was started in the foreground', Boolean(call) && call.input?.run_in_background !== true, JSON.stringify(call?.input || null));
  check('and it was the delivery that moved it to the background', answer?.toolUseResult?.backgroundedToDeliverMessage === true, JSON.stringify(answer?.toolUseResult || null).slice(0, 300));
  check('the running command moved to the background, not interrupted', Boolean(task) && !answer.toolUseResult.interrupted, JSON.stringify(answer?.toolUseResult || null).slice(0, 300));
  const ended = task && await until(async () => {
    const line = fs.readFileSync(transcript, 'utf8').split('\n').find((l) => l.includes(task) && /<status>/.test(l));
    return line ? /<status>(\w+)/.exec(line)[1] : null;
  }, 70_000, 'the background command never reported its end').catch((error) => error.message);
  check('and it ran to its end', ended === 'completed', String(ended));
  if (failures.length) { console.log(`\nPROOF FAILED: ${failures.join('; ')}`); process.exitCode = 1; } else console.log('\nPROOF OK');
}

main()
  .catch((error) => { console.error(`PROOF ERROR: ${error.stack || error.message}`); process.exitCode = 1; })
  .finally(teardown);
