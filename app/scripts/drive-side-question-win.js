#!/usr/bin/env node
'use strict';

// LIVE PROOF of the side question (Claude's /btw, src/main/side-question.js)
// against the REAL Claude Code CLI in an ISOLATED daemon (relocated store, its
// own cwd, never the user's daemon). A question is asked beside the
// conversation: the answer must come back whole, a long one over more than one
// window too, the panel must be closed afterwards, the prompt box empty, and
// nothing of it may be in the conversation.
//
// Usage (from app/, Windows):
//   ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe scripts/drive-side-question-win.js
// HARBOR_DRIVE_COLS=80 shows the panel instead of the side chat,
// HARBOR_PROBE_CLAUDE=<claude.exe> runs it against another build, and
// HARBOR_DRIVE_CAPTURE=<file> keeps the panel's screens. Needs a signed-in
// claude; costs a few tiny haiku turns.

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
const { createSideQuestion, readPanel } = require('../src/main/side-question.js');
const { sideChat } = require('../src/main/side-chat.js');

const DAEMON = path.join(__dirname, '../src/daemon/daemon.js');
const CLAUDE = process.env.HARBOR_PROBE_CLAUDE
  || path.win32.normalize(path.join(process.env.APPDATA || '', 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tmp = fs.realpathSync.native(os.tmpdir());
const store = fs.mkdtempSync(path.join(tmp, 'harbor-side-proof-'));
const cwd = fs.mkdtempSync(path.join(tmp, 'harbor-side-cwd-'));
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
      HARBOR_SESSIOND_JOB_NAMESPACE: `harbor-side-proof-${process.pid}`,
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
    // Wide opens the side chat, narrow the panel (src/main/side-chat.js).
    cols: Number(process.env.HARBOR_DRIVE_COLS || 120),
    rows: 24,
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

  await key('Reply with only the word PEAR.');
  await sleep(800);
  await until(async () => {
    const s = await readScreen(60, 'visible');
    if (/●\s*PEAR/u.test(s)) return true;
    // An Enter pressed while the program still starts is lost: press it again while the words stand in the box.
    if (/❯\s+Reply with only/u.test(s.slice(s.lastIndexOf('❯')))) { await key('\r'); await sleep(2500); }
    return false;
  }, 90_000, 'the first message was never answered')
    .catch(async (error) => { console.log(await readScreen(60, 'visible')); throw error; });
  await idle();
  await sleep(1500);
  const said = (word) => lines().split('\n').some((l) => { try { const r = JSON.parse(l); return r.type === 'assistant' && (r.message?.content || []).some((b) => b.type === 'text' && b.text.includes(word)); } catch { return false; } });
  const lines = () => { try { return fs.readFileSync(transcript, 'utf8'); } catch { return ''; } };
  const screens = [];
  const watch = setInterval(async () => {
    try {
      const s = await readScreen(60, 'visible');
      if (/\/btw /.test(s) && s !== screens.at(-1)) screens.push(s);
    } catch { /* closing */ }
  }, 700);
  const side = createSideQuestion({ sessionSend: send });
  for (const [name, text, good] of [
    ['a short answer', 'Which word did you just reply with? Answer with that word alone.', (r) => /PEAR/.test(r.answer) && !r.partial],
    ['an answer longer than the window', 'Which are the 50 states of the USA? One per line as "- Name", in alphabetical order, nothing else.',
      (r) => !r.partial && r.answer.split('\n').filter((l) => /^\s*[-•*] [A-Z]/.test(l)).length === 50 && /Alabama[^]*Kentucky[^]*Wyoming\s*$/.test(r.answer)],
  ]) {
    const began = Date.now();
    const result = await side.ask({ sessionId: claudeSession, paneId, text });
    check(name, result.ok && good(result), `${((Date.now() - began) / 1000).toFixed(1)} s, ${JSON.stringify({ ...result, answer: result.answer.slice(0, 60) + (result.answer.length > 60 ? `... ${result.answer.length} characters` : '') })}`);
    await sleep(1000);
    const after = await readScreen(60, 'visible');
    check('  the panel is closed and the prompt box is empty', !readPanel(after) && !sideChat(after) && !/\/btw/.test(after.slice(after.lastIndexOf('❯'))));
    if (!result.ok) console.log(after.split('\n').filter((l) => l.trim()).slice(-14).join('\n'));
  }
  // A person's own /btw leaves the chat open with the keyboard in it: the next
  // message must reach the conversation all the same.
  await key('/btw What is two plus two? Answer with one word. ');
  await sleep(900);
  await key('\r');
  await sleep(4000);
  const wide = Boolean(sideChat(await readScreen(60, 'visible'))?.keyboard);
  if (wide) {
    const errors = [];
    send.emitter.on('status', (p) => { if (p.status === 'error') errors.push(p.error || p.message || JSON.stringify(p)); });
    await send.send({ sessionId: claudeSession, text: 'Reply with only the word MELON.', pane });
    await until(async () => errors.length || said('MELON'), 60_000, 'no answer in the conversation').catch(() => {});
    const asked = lines().split('\n').filter((l) => /"type":"user"/.test(l) && /only the word MELON/.test(l)).length;
    check('a message sent while the side chat has the keyboard reaches the conversation once', !errors.length && asked === 1 && said('MELON'), JSON.stringify({ asked, errors }));
  } else await key('\x1b');
  clearInterval(watch);
  if (process.env.HARBOR_DRIVE_CAPTURE) fs.writeFileSync(process.env.HARBOR_DRIVE_CAPTURE, screens.join('\n=====\n'));
  check('nothing of it is in the conversation', !lines().split('\n').some((l) => /"type":"(?:user|assistant)"/.test(l) && /Which are the 50 states|Which word did you just/.test(l)));
  if (failures.length) { console.log(`\nPROOF FAILED: ${failures.join('; ')}`); process.exitCode = 1; } else console.log('\nPROOF OK');
}

main()
  .catch((error) => { console.error(`PROOF ERROR: ${error.stack || error.message}`); process.exitCode = 1; })
  .finally(teardown);
