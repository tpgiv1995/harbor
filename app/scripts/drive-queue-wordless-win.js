#!/usr/bin/env node
'use strict';

// LIVE PROOF, against the REAL Claude Code CLI in an ISOLATED daemon, that a
// message Claude queues WITHOUT ITS WORDS is not reported lost (2026-12-28).
// Claude leaves the words out of its queue record while its prompt hooks have not
// seen the message: here a slow prompt hook holds a turn at its start, and a
// second message is sent into that gap, as happens for a moment at every turn's
// start and for the whole of a compaction. The send must end without an error, the
// window must show the message waiting with its words, and once Claude reads it
// there must be one bubble and nothing left waiting.
//
// Usage (from app/, Windows):
//   ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe scripts/drive-queue-wordless-win.js
//   HARBOR_DRIVE_SRC=<app/src>   the same drive against another copy of the source
// Needs a signed-in claude; costs three tiny haiku turns. The probe session's
// transcript is deleted afterwards so it never reaches the rail.

const { execPath: guiNodeExec } = require('../test/support/gui-node.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { SessionClient } = require('../src/daemon/client.js');
const { snapshotFromSessions } = require('../src/main/session-daemon/client.js');

const SRC = path.resolve(process.env.HARBOR_DRIVE_SRC || path.join(__dirname, '../src'));
const { createSessionSend, createLinkRegistry, claudeProjectDir } = require(path.join(SRC, 'main/session-send.js'));
const { TranscriptParser } = require(path.join(SRC, 'main/providers/transcript.js'));

const DAEMON = path.join(__dirname, '../src/daemon/daemon.js');
const CLAUDE = process.env.HARBOR_PROBE_CLAUDE
  || path.win32.normalize(path.join(process.env.APPDATA || '', 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'));
const HOOK_MS = 14_000; // how long the slow hook holds a turn at its start
process.env.HARBOR_CONFIRM_TIMEOUT_MS = '6000'; // the check's own limit ends well inside that
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tmp = fs.realpathSync.native(os.tmpdir());
const store = fs.mkdtempSync(path.join(tmp, 'harbor-wordless-proof-'));
const cwd = fs.mkdtempSync(path.join(tmp, 'harbor-wordless-cwd-'));
const socketPath = path.join(store, 'daemon.sock');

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
  console.log(`source under test: ${SRC}`);
  const daemon = spawn(guiNodeExec, [DAEMON], {
    windowsHide: true,
    env: {
      ...process.env,
      HARBOR_SESSIOND_DIR: store,
      HARBOR_SESSIOND_SOCKET: socketPath,
      HARBOR_NO_DAEMON_START: '1',
      HARBOR_SESSIOND_PARENT_PID: String(process.pid),
      HARBOR_SESSIOND_JOB_NAMESPACE: `harbor-wordless-proof-${process.pid}`,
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
  // Slow for one prompt only: the turn the message under test is sent into.
  const hook = path.join(store, 'slow-hook.cjs');
  fs.writeFileSync(hook, `let s = ''; process.stdin.on('data', (c) => { s += c; }).on('end', () => { if (s.includes('MANGO')) setTimeout(() => {}, ${HOOK_MS}); });`);
  const settings = path.join(store, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: `node "${hook.replace(/\\/g, '/')}"`, timeout: 60 }] }] },
  }));
  const claudeSession = randomUUID();
  const spawned = await client.request('spawn', {
    argv: [CLAUDE, '--session-id', claudeSession, '--model', 'haiku', '--effort', 'low', '--permission-mode', 'bypassPermissions', '--settings', settings],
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
    while (Date.now() < t) { const v = await fn(); if (v) return v; await sleep(300); }
    console.log(await readScreen(60, 'visible'));
    throw new Error(what);
  };
  await until(async () => {
    const s = await readScreen(200, 'visible');
    return /❯/u.test(s) && !/Loading|esc to interrupt/iu.test(s) ? s : null;
  }, 60_000, 'composer never came up idle');
  await sleep(1500);

  const statuses = [];
  const send = createSessionSend({
    snapshot: async () => snapshotFromSessions((await client.request('list')).sessions, os.homedir()),
    readPane: async (_id, lines = 16, source) => readScreen(lines, source),
    terminalBridge: {
      getState: () => ({ controlledPaneId: paneId }),
      requestFocusPane: async () => ({ ok: true }),
      sendInput: (_id, text) => { client.request('input', { id: paneId, text }).catch(() => {}); return { ok: true }; },
      ensureDialogSize: async () => ({ ok: true }),
    },
    launchActions: { resumeSession: async () => {} },
    getSessionMeta: async () => ({ cwd, path: transcript }),
    links: createLinkRegistry(),
    projectLabelForCwd: () => 'proof',
    sleep,
    captureDir: path.join(store, 'unrecognized-dialogs'),
    sendLogFile: path.join(store, 'send-log.jsonl'),
  });
  send.emitter.on('status', (value) => { statuses.push(value); console.log(`  status: ${value.phase}${value.detail ? ` (${value.detail})` : ''}`); });
  const pane = { paneId, workspaceId: paneId };
  const records = () => {
    try { return fs.readFileSync(transcript, 'utf8').split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } }); } catch { return []; }
  };
  const failures = [];
  const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); if (!ok) failures.push(name); };

  const words = 'Reply with only the word PINEAPPLE.';
  const answered = (word) => records().some((r) => r.type === 'assistant' && JSON.stringify(r.message?.content || '').includes(word));
  // A new session writes no transcript before its first turn.
  await send.send({ sessionId: claudeSession, text: 'Reply with only the word LIME.', pane, provider: 'claude' });
  await until(async () => answered('LIME'), 60_000, 'Claude never answered the first message');
  await sleep(1500);
  await send.send({ sessionId: claudeSession, text: 'Reply with only the word MANGO.', pane, provider: 'claude' });
  await send.send({ sessionId: claudeSession, text: words, pane, provider: 'claude' });
  const from = statuses.length;
  const wordless = () => records().filter((r) => r.type === 'queue-operation' && r.operation === 'enqueue' && typeof r.content !== 'string');
  await until(async () => records().some((r) => r.type === 'queue-operation' && r.operation === 'enqueue'), 10_000, 'the second message was never queued');
  check('Claude queued it without its words (the case under test)', wordless().length === 1, `${wordless().length} such record(s)`);
  // Past the check's own limit, and still before Claude has read it.
  await sleep(7500);
  const read = records().some((r) => r.type === 'user' && JSON.stringify(r.message?.content || '').includes('PINEAPPLE'));
  check('Claude has not read it yet', !read);
  check('the send ended without an error', !statuses.slice(from).some((one) => one.phase === 'error'), statuses.at(-1)?.phase);
  const view = () => {
    const parser = new TranscriptParser('claude');
    for (const record of records()) parser.applyLine(record);
    return { mine: parser.blocks.filter((b) => b.kind === 'user' && /PINEAPPLE/.test(b.text)).map((b) => b.queueState || 'plain'), queue: parser.header.queue };
  };
  const waiting = view();
  check('the window shows it waiting, with its words', JSON.stringify(waiting.mine) === '["waiting"]' && waiting.queue?.from.you === 1, JSON.stringify(waiting));
  await until(async () => answered('PINEAPPLE'), 60_000, 'Claude never answered the second message');
  const done = view();
  check('once read there is one bubble and nothing waits', done.mine.length === 1 && done.queue === null, JSON.stringify(done));
  if (failures.length) { console.log(`\nPROOF FAILED: ${failures.join('; ')}`); process.exitCode = 1; } else console.log('\nPROOF OK');
}

main()
  .catch((error) => { console.error(`PROOF ERROR: ${error.stack || error.message}`); process.exitCode = 1; })
  .finally(teardown);
