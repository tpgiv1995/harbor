#!/usr/bin/env node
'use strict';

// LIVE PROOF that a Harbor send into a Codex pane is actually SUBMITTED, against
// the REAL installed Codex CLI in an ISOLATED daemon (relocated store, its own
// cwd) and a THROWAWAY CODEX_HOME holding only a copy of one seat's auth.
//
// Live-caught 2026-10-28 (most messages had to be sent from the
// terminal view): three of five Codex sends (276, 360 and 649 characters) sat in Codex's
// prompt box unsubmitted until Pat opened the >_ terminal and pressed Enter,
// while Harbor reported "sent". Codex on Windows reads raw key events, so a
// paste arrives as a stream of keystrokes, and its paste-burst rule turns an
// Enter that lands within 120 ms of that stream into a newline. Harbor pressed
// Enter 160 ms after writing the paste and never looked again.
//
// Each scenario sends through createSessionSend's real deliver() and counts the
// submits Codex itself records (history.jsonl in the throwaway home, one line per
// submitted prompt). A send that Harbor reports as sent must be in history
// exactly once; one that is not submitted gets Enter from this drive (as Pat did)
// so the next scenario starts from an empty box.
//
// Then two image sends, one from the phone (no clipboard) and one from the
// desktop: each must reach Codex as an ATTACHED image (an image item in the
// session's rollout), not as a path for the model to read, and Harbor's delivery
// check must know it for the picture it sent (2026-12-28: Codex records a temp
// copy of its own, and every picture send read "could not confirm"; the sends
// here go to a pane id, which has no such check, so it is asked for by name).
// Against pre-fix code the desktop scenario proves nothing: that code pressed
// Alt+V, Codex read the REAL system clipboard, and attached whatever image was
// on it (seen 2026-10-29). The fixed code never touches the clipboard for Codex.
//
// Usage (from app/, Windows):
//   ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe scripts/drive-codex-send-win.js
//   HARBOR_DRIVE_SEND_MODULE=<path>   the same drive against another session-send.js
//   HARBOR_PROBE_CODEX_AUTH=<file>    auth.json to copy (default ~/.codex/auth.json)
//   HARBOR_PROBE_LOAD=<n>             n busy-loop workers while sending (default 4)
//   HARBOR_PROBE_CAPTURE=<dir>        save the screen after each send, and every
//                                     different screen the send itself read
//   HARBOR_PROBE_MODEL=<model>        Codex model (default gpt-6.1-sol)
//   HARBOR_PROBE_EFFORT=<effort>      reasoning effort (default low); ultra draws
//                                     the box with "»" instead of "›" (2026-11-05)
//   HARBOR_PROBE_SCENARIOS=<n>        run only the first n cases
//   HARBOR_PROBE_ONLY=<words>         run only the cases whose name has these words
//   HARBOR_PROBE_CODEX=<path>         another codex: its .exe, its npm .cmd, or
//                                     the package's bin/codex.js (run through node)
// Costs one tiny gpt-6.1-sol turn (low effort) per send case. The result names
// the cases that ran; a selection that matches none is refused.

const { execPath: guiNodeExec } = require('../test/support/gui-node.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Worker } = require('node:worker_threads');
const zlib = require('node:zlib');
const { randomUUID } = require('node:crypto');
const { SessionClient } = require('../src/daemon/client.js');
const { SessionDaemonClient } = require('../src/main/session-daemon/client.js');
const harborBin = require('../../bin/harbor-bin.cjs');

const SEND_MODULE = process.env.HARBOR_DRIVE_SEND_MODULE
  ? path.resolve(process.env.HARBOR_DRIVE_SEND_MODULE)
  : path.join(__dirname, '../src/main/session-send.js');
const { createSessionSend, createLinkRegistry } = require(SEND_MODULE);

const DAEMON = path.join(__dirname, '../src/daemon/daemon.js');
const CODEX = process.env.HARBOR_PROBE_CODEX || 'codex';
const AUTH = process.env.HARBOR_PROBE_CODEX_AUTH || path.join(os.homedir(), '.codex', 'auth.json');
const LOAD = Number(process.env.HARBOR_PROBE_LOAD ?? 4);
const CAPTURE = process.env.HARBOR_PROBE_CAPTURE || '';
const MODEL = process.env.HARBOR_PROBE_MODEL || 'gpt-6.1-sol';
const EFFORT = process.env.HARBOR_PROBE_EFFORT || 'low';
const SCENARIO_LIMIT = Number(process.env.HARBOR_PROBE_SCENARIOS || 0);
const SCENARIO_ONLY = process.env.HARBOR_PROBE_ONLY || '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The run's throwaway folders, made when it starts.
let store; let cwd; let codexHome; let socketPath; let history;
function makeRoom() {
  const tmp = fs.realpathSync.native(os.tmpdir());
  store = fs.mkdtempSync(path.join(tmp, 'harbor-codex-send-proof-'));
  cwd = fs.mkdtempSync(path.join(tmp, 'harbor-codex-send-cwd-'));
  codexHome = fs.mkdtempSync(path.join(tmp, 'harbor-codex-send-home-'));
  socketPath = path.join(store, 'daemon.sock');
  history = path.join(codexHome, 'history.jsonl');
}

// 0.177 draws "GPT-6.1-Sol low · <folder>", 0.180 "GPT-6.1 Sol low · <folder>".
const IDLE_FOOTER_RE = /^\s+GPT-\S+(?: [A-Z]\w*)? \S+ · /mu;
const HIGH_EFFORT_RE = /GPT-[\w.-]+(?: [a-z]\w*)? high\b/i;

// How to start the codex named, and its version. A bin/codex.js cannot be
// started by itself on Windows (error 193), and must run under node.exe, never
// this GUI binary, which would give codex.exe a console window of its own.
function codexEntry(bin, env) {
  if (!/\.[cm]?js$/i.test(bin)) return { argv: [bin], version: harborBin.codexCliVersion(bin, env) };
  const exe = process.platform === 'win32' ? 'node.exe' : 'node';
  const node = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)
    .map((dir) => path.join(dir, exe)).find((file) => fs.existsSync(file));
  if (!node) throw new Error(`no ${exe} on PATH to run ${bin}`);
  const script = path.resolve(bin);
  const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(script), '..', 'package.json'), 'utf8'));
  return { argv: [node, script], version: String(pkg.version).split('-')[0].split('.').map(Number) };
}

// A 16x16 grey PNG, so the image scenarios have a real file to attach.
function writeTinyPng(file) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buffer) => {
    let c = 0xffffffff;
    for (const byte of buffer) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const size = 16;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, 0x80)]);
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: size }, () => row)));
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0)),
  ]));
  return file;
}

// The rollout holding a record of this session with the marker and an image.
function attachedImage(marker) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.jsonl')) files.push(full);
    }
  };
  try { walk(path.join(codexHome, 'sessions')); } catch { return null; }
  return files.find((file) => fs.readFileSync(file, 'utf8').split('\n')
    .some((line) => line.includes(marker) && /"input_image"|"local_images":\["|"images":\["/.test(line)));
}

const words = 'the quick brown fox jumps over the lazy dog ';
const SCENARIOS = [
  { name: 'a short message (40 characters)', text: (m) => `Reply with just OK. ${m}` },
  { name: 'a 300-character line', text: (m) => `Reply with just OK. ${words.repeat(6)}${m}` },
  { name: 'a 700-character line', text: (m) => `Reply with just OK. ${words.repeat(15)}${m}` },
  { name: 'a pasted body with paragraphs', text: (m) => `Reply with just OK.\n\nThis body has paragraphs, like a real message. ${words.repeat(4)}\n\nAnd a last one. ${m}` },
  { name: 'a 2,000-character paste (Codex draws a placeholder)', text: (m) => `Reply with just OK. ${words.repeat(45)}${m}` },
  // Pat's 2026-11-05 handoff: Codex took longer than the old fixed wait to show it.
  { name: 'a 21,300-character handoff (arrives one key at a time)', text: (m) => `Reply with just OK. ${words.repeat(483)}${m}` },
  // The phone names no provider, and a new session has no metadata yet (2026-12-25).
  { name: 'a phone message that names no provider', text: (m) => `Reply with just OK. ${m}`, phone: true },
  { name: 'a message sent while Codex is working', text: (m) => `Reply with just OK. ${m}`, midTurn: true },
  // A Harbor that just started knows no pane, and a working Codex never holds still: 17 s each time (2027-01-02).
  { name: 'the first message after a restart, into a Codex at work for a while', text: (m) => `Reply with just OK. ${m}`, midTurn: true, openedMinutesAgo: 60, within: 6000 },
  { name: 'the first message after a restart, into a Codex just opened and at work', text: (m) => `Reply with just OK. ${m}`, midTurn: true, openedMinutesAgo: 0, within: 6000 },
  { name: 'a phone message with an image (no clipboard)', text: (m) => `Reply with just OK. ${m}`, image: true, phone: true },
  { name: 'a desktop message with an image', text: (m) => `Reply with just OK. ${m}`, image: true },
  // Both effort menus send /effort for every provider; Codex has none, and its
  // /model --reasoning=<level> is what changes it (read back off the footer).
  { name: 'an effort change from the menus (/effort high)', effort: true },
];

function selectCases(only, limit) {
  const chosen = SCENARIOS.filter((scenario) => !only || scenario.name.includes(only));
  if (!chosen.length) throw new Error(`no case is named like "${only}"; the cases are: ${SCENARIOS.map((c) => c.name).join('; ')}`);
  return limit > 0 ? chosen.slice(0, limit) : chosen;
}

// What ran and what failed, and nothing about the cases that did not run.
function summary({ version, load, ran, failures }) {
  const lines = [
    `${failures.length ? 'PROOF FAILED' : 'PROOF OK'}: codex ${version ? version.join('.') : 'unreadable'}, ${load} load worker(s), ${ran.length} of ${SCENARIOS.length} cases run:`,
    ...ran.map((name) => `  ${name}`),
  ];
  if (failures.length) lines.push('failures:', ...failures.map((failure) => `  ${failure}`));
  return lines.join('\n');
}

const cleanup = { client: null, daemon: null, paneId: null, workers: [] };
async function teardown() {
  for (const worker of cleanup.workers) { try { await worker.terminate(); } catch { /* gone */ } }
  const { client, daemon, paneId } = cleanup;
  if (client && paneId) { try { await client.request('terminate', { id: paneId, signal: 'SIGKILL' }); } catch { /* gone */ } }
  if (client) client.close();
  if (daemon && daemon.exitCode === null) {
    daemon.kill('SIGTERM');
    await Promise.race([new Promise((resolve) => daemon.once('exit', resolve)), sleep(5000)]);
  }
  if (!store) return;
  await sleep(1000);
  for (const dir of [store, cwd, codexHome]) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* best effort */ }
  }
  console.log(`throwaway home removed: ${!fs.existsSync(codexHome)}`);
}

const submits = (marker) => {
  try { return fs.readFileSync(history, 'utf8').split('\n').filter((line) => line.includes(marker)).length; } catch { return 0; }
};

async function main() {
  const cases = selectCases(SCENARIO_ONLY, SCENARIO_LIMIT);
  console.log(`session-send under test: ${SEND_MODULE}`);
  makeRoom();
  const IMAGE = writeTinyPng(path.join(store, 'shot.png'));
  fs.copyFileSync(AUTH, path.join(codexHome, 'auth.json'));
  const daemon = spawn(guiNodeExec, [DAEMON], {
    windowsHide: true,
    env: {
      ...process.env,
      HARBOR_SESSIOND_DIR: store,
      HARBOR_SESSIOND_SOCKET: socketPath,
      HARBOR_NO_DAEMON_START: '1',
      HARBOR_SESSIOND_PARENT_PID: String(process.pid),
      HARBOR_SESSIOND_JOB_NAMESPACE: `harbor-codex-send-proof-${process.pid}`,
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
  const childEnv = { CODEX_HOME: codexHome, TERM: 'xterm-256color' };
  for (const key of ['SystemRoot', 'PATH', 'PATHEXT', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'PROGRAMFILES', 'ProgramData']) {
    if (process.env[key]) childEnv[key] = process.env[key];
  }
  // The argv Harbor's bin/ai builds for a Codex pane, pins included.
  const { argv: codex, version } = codexEntry(CODEX, childEnv);
  const controls = harborBin.codexPaneControls({ version, codexHome });
  const argv = harborBin.resolveWindowsLaunch(harborBin.withCodexPaneControls(
    [...codex, '--dangerously-bypass-approvals-and-sandbox', '--model', MODEL, '-c', `model_reasoning_effort=${EFFORT}`],
    controls,
  ), { env: childEnv });
  console.log(`codex ${version ? version.join('.') : 'unreadable'} on ${MODEL} ${EFFORT}; ${LOAD} load worker(s)`);
  // The provider is named at spawn, as Harbor names it, and every send reads the
  // pane back from this daemon's own list.
  const spawned = await client.request('spawn', { argv, cwd, env: childEnv, cols: 120, rows: 50, agent: 'codex' });
  const paneId = spawned.id;
  cleanup.paneId = paneId;
  const adapter = new SessionDaemonClient({ client });
  const identity = (await adapter.snapshot()).snapshot.panes.find((pane) => pane.pane_id === paneId)?.agent;
  if (identity !== 'codex') throw new Error(`the daemon lists the pane as ${identity || 'no provider'}, not codex`);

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
    const s = await readScreen(60, 'visible');
    // An ultra-effort box is drawn with "»" (the transcript keeps "›"), but only
    // once startup ends, which is also when the model · folder footer appears:
    // waiting for the footer is what makes the first send meet the box Pat's
    // idle pane showed (2026-11-05; before it, the first send raced the "›" a
    // starting Codex draws and passed on the broken code).
    return /^[›»] /mu.test(s) && IDLE_FOOTER_RE.test(s) && !/esc to interrupt/iu.test(s) ? s : null;
  }, 90_000, 'codex never came up idle').catch(async (error) => { throw new Error(`${error.message}; its screen ends:\n${(await readScreen(14, 'visible'))}`); });
  await idle();

  // Machine load, the condition every one of Pat's failed sends ran under.
  for (let i = 0; i < LOAD; i += 1) {
    cleanup.workers.push(new Worker('for (;;) { Math.sqrt(Math.random()); }', { eval: true }));
  }

  const written = [];
  const seen = [];
  const deps = {
    snapshot: async () => (await adapter.snapshot()).snapshot,
    readPane: async (_id, lines = 16, source) => {
      const screen = await readScreen(lines, source);
      if (CAPTURE && !seen.includes(screen)) seen.push(screen);
      return screen;
    },
    readSuggestion: async () => null,
    terminalBridge: {
      getState: () => ({ controlledPaneId: paneId }),
      requestFocusPane: async () => ({ ok: true }),
      sendInput: (_id, text) => {
        written.push(text === '\r' ? '<Enter>' : `<${text.length} chars>`);
        client.request('input', { id: paneId, text }).catch(() => {});
        return { ok: true };
      },
      ensureDialogSize: async () => ({ ok: true }),
    },
    launchActions: { resumeSession: async () => {} },
    getSessionMeta: async () => ({ cwd, provider: 'codex' }),
    links: createLinkRegistry(),
    projectLabelForCwd: () => 'proof',
    sleep,
    captureDir: path.join(store, 'unrecognized-dialogs'),
    sendLogFile: path.join(store, 'send-log.jsonl'),
  };
  const clipped = [];
  const desktop = createSessionSend({ ...deps, setXClipboardImage: async (file) => { clipped.push(file); } });
  // The phone server: no clipboard to paste an image from.
  const phone = createSessionSend({ ...deps, setXClipboardImage: undefined, getSessionMeta: async () => { throw new Error('not indexed yet'); } });

  const failures = [];
  const ran = [];
  let index = 0;
  for (const scenario of cases) {
    index += 1;
    ran.push(scenario.name);
    if (scenario.effort) {
      let thrown = null;
      try { await desktop.send({ sessionId: `pane:${paneId}`, provider: 'codex', text: '/effort high', pane: { paneId, workspaceId: paneId } }); } catch (error) { thrown = error; }
      let footer = '';
      try { footer = await until(async () => { const screen = await readScreen(8, 'visible'); return HIGH_EFFORT_RE.test(screen) ? screen : null; }, 10_000, 'effort unchanged'); } catch { footer = await readScreen(8, 'visible'); }
      const changed = HIGH_EFFORT_RE.test(footer);
      console.log(`\n${scenario.name}: ${thrown ? `REFUSED: ${thrown.message}` : 'reported sent'}`);
      console.log(`  effort now high: ${changed}${/Unrecognized command/i.test(footer) ? ' (Codex: Unrecognized command)' : ''}`);
      if (!changed) console.log(`  screen:\n${(await readScreen(30, 'visible')).split('\n').map((line) => `    | ${line}`).join('\n')}`);
      if (thrown || !changed) failures.push(`${scenario.name}: Codex's effort did not change`);
      continue;
    }
    const send = scenario.phone ? phone : scenario.within ? createSessionSend({ ...deps, setXClipboardImage: undefined, snapshot: async () => {
      const now = (await adapter.snapshot()).snapshot;
      const created_at = new Date(Date.now() - scenario.openedMinutesAgo * 60_000).toISOString();
      return { ...now, panes: now.panes.map((pane) => ({ ...pane, created_at })) };
    } }) : desktop;
    const marker = `codex-proof-${randomUUID().slice(0, 8)}`;
    const errors = [];
    const onStatus = (status) => { if (status.phase === 'error') errors.push(status.detail); };
    send.emitter.on('status', onStatus);
    written.length = 0;
    seen.length = 0;
    let thrown = null;
    if (scenario.midTurn) {
      await desktop.send({ sessionId: `pane:${paneId}`, provider: 'codex', text: `Write a ${scenario.within ? '2,500' : '500'}-word story about a lighthouse. Use no tools.`, pane: { paneId, workspaceId: paneId } });
      await until(async () => /esc to interrupt/iu.test(await readScreen(60, 'visible')), 30_000, 'the long turn never started');
      written.length = 0;
      seen.length = 0;
    }
    const t0 = Date.now();
    try {
      await send.send({ sessionId: `${scenario.phone ? 'live' : 'pane'}:${paneId}`, ...(scenario.phone ? {} : { provider: 'codex' }), text: scenario.text(marker), images: scenario.image ? [IMAGE] : [], pane: { paneId, workspaceId: paneId } });
    } catch (error) { thrown = error; }
    const reported = Date.now() - t0;
    let took = 0;
    try { took = await until(async () => submits(marker), scenario.midTurn ? 60_000 : 15_000, 'not submitted'); } catch { took = 0; }
    const screenAfter = await readScreen(30, 'visible');
    if (CAPTURE) {
      fs.mkdirSync(CAPTURE, { recursive: true });
      fs.writeFileSync(path.join(CAPTURE, `${index}-after-send.txt`), `${scenario.name}\nsubmitted: ${took}\n\n${screenAfter}\n`);
      seen.forEach((screen, at) => fs.writeFileSync(path.join(CAPTURE, `${index}-read-${String(at + 1).padStart(2, '0')}.txt`), screen));
    }
    let rescued = false;
    if (!took) {
      // What Pat did: open >_ and press Enter.
      await client.request('input', { id: paneId, text: '\r' });
      try { took = await until(async () => submits(marker), 10_000, 'still not submitted'); rescued = Boolean(took); } catch { /* reported */ }
    }
    try { await idle(); } catch (error) { failures.push(`${scenario.name}: ${error.message}`); }
    await sleep(800);
    const copies = submits(marker);
    send.emitter.off('status', onStatus);
    const outcome = thrown ? `REFUSED: ${thrown.message}` : (errors[0] ? `ERROR: ${errors[0]}` : `reported sent after ${(reported / 1000).toFixed(1)} s`);
    console.log(`\n${scenario.name}: ${outcome}`);
    console.log(`  keystrokes: ${written.join(' ')}`);
    console.log(`  submitted by Harbor: ${took && !rescued ? 'yes' : 'NO'}${rescued ? ' (it sat in the box until a manual Enter)' : ''}; copies in history: ${copies}`);
    if (thrown || errors.length) failures.push(`${scenario.name}: ${thrown ? thrown.message : errors[0]}`);
    else if (scenario.within && reported > scenario.within) failures.push(`${scenario.name}: took ${(reported / 1000).toFixed(1)} s`);
    else if (!took || rescued) failures.push(`${scenario.name}: Harbor said sent, but Codex did not submit it`);
    if (copies > 1) failures.push(`${scenario.name}: ${copies} copies submitted, expected 1`);
    if (scenario.image && took) {
      let attached = null;
      try { attached = await until(async () => attachedImage(marker), 10_000, 'no image record'); } catch { /* reported */ }
      console.log(`  image attached: ${Boolean(attached)}`);
      if (!attached) failures.push(`${scenario.name}: the image was not attached`);
      else {
        const confirmed = await send.confirmDelivery('proof', scenario.text(marker), { prepared: { path: attached, preSize: 0 }, timeoutMs: 4000, images: 1, paths: [IMAGE] }).catch((error) => error.message);
        console.log(`  delivery confirmed: ${confirmed}`);
        if (confirmed !== true) failures.push(`${scenario.name}: ${confirmed}`);
      }
    }
  }
  if (clipped.length) failures.push(`the clipboard was used for a Codex image (${clipped.length} time(s))`);

  console.log(`\n${summary({ version, load: LOAD, ran, failures })}`);
  if (failures.length) process.exitCode = 1;
}

if (require.main === module) {
  main()
    .catch((error) => { console.error(`PROOF ERROR: ${error.stack || error.message}`); process.exitCode = 1; })
    .finally(teardown);
}

module.exports = { IDLE_FOOTER_RE, HIGH_EFFORT_RE, SCENARIOS, codexEntry, selectCases, summary };
