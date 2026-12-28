#!/usr/bin/env node
'use strict';
// PROBE (2026-12-10): in a bypass-mode interactive session (how Harbor launches every pane),
// which Bash shapes still raise Claude Code's own approval dialog, and does a PermissionRequest
// hook answering {behavior:"allow"} clear them, including the "cannot be auto-allowed by
// permission rules" rm hard-stops?
// Isolated sessiond store (never the user's daemon), throwaway session folder plus a separate
// throwaway work folder OUTSIDE it (the shape real prompted calls have: cd into another folder).
// User settings are NOT loaded (--setting-sources project) so the guard hook cannot rewrite or
// bounce the commands first. Two haiku turns, same five commands:
//   turn 1: the hook does not answer (each dialog that draws is approved with Enter and captured);
//   turn 2: the hook answers allow (expected: the hook fires for the same calls, no dialog draws).
// Default hook: pr-hook.mjs (records stdin, answers allow when <outDir>/allow exists).
// --real-hook: Harbor's shipped C:\dev\harbor\bin\harbor-ask-hook with its ask dir isolated to
// outDir (HARBOR_ASK_DIR); turn 1 runs with auto-allow.json {"enabled": false}, turn 2 with true.
// Run from C:\dev\harbor\app:  ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe <this file> [--real-hook]

const APP = 'C:/dev/harbor/app';
const { execPath: guiNodeExec } = require(APP + '/test/support/gui-node.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { SessionClient } = require(APP + '/src/daemon/client.js');
const { claudeProjectDir } = require(APP + '/src/main/session-send.js');

const DAEMON = APP + '/src/daemon/daemon.js';
const HOOK = path.join(__dirname, 'pr-hook.mjs');
const REAL = process.argv.includes('--real-hook');
const REAL_HOOK = 'C:/dev/harbor/bin/harbor-ask-hook';
const CLAUDE = path.win32.normalize(path.join(process.env.APPDATA || '', 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.realpathSync.native(os.tmpdir());
const store = fs.mkdtempSync(path.join(tmp, 'harbor-perm-probe-'));
const cwd = fs.mkdtempSync(path.join(tmp, 'harbor-perm-cwd-'));
const work = fs.mkdtempSync(path.join(tmp, 'harbor-perm-work-'));
const fwd = work.replace(/\\/g, '/');
const outDir = path.join(store, 'hook-out');
fs.mkdirSync(outDir, { recursive: true });
const socketPath = path.join(store, 'daemon.sock');
const DOLLAR = String.fromCharCode(36);

const cleanup = { client: null, daemon: null, paneId: null, transcriptDir: null };
async function teardown() {
  const { client, daemon, paneId, transcriptDir } = cleanup;
  if (client && paneId) { try { await client.request('terminate', { id: paneId, signal: 'SIGKILL' }); } catch {} }
  if (client) client.close();
  if (daemon && daemon.exitCode === null) { daemon.kill('SIGTERM'); await Promise.race([new Promise((r) => daemon.once('exit', r)), sleep(5000)]); }
  await sleep(500);
  for (const d of [store, cwd, work, transcriptDir].filter(Boolean)) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {} }
}

function hookLines() {
  try { return fs.readFileSync(path.join(outDir, 'pr.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}
function realLog() {
  try { return fs.readFileSync(path.join(outDir, 'hook.log'), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; }
}
const fired = () => (REAL ? realLog().filter((l) => /PermissionRequest|auto-allow/.test(l)).length : hookLines().length);

function reset() {
  fs.mkdirSync(path.join(work, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(work, 'sub', 'a.txt'), 'a');
  fs.writeFileSync(path.join(work, 'sub', 'b.txt'), 'b');
  fs.mkdirSync(path.join(work, 'sub2'), { recursive: true });
  fs.writeFileSync(path.join(work, 'sub2', 'c.txt'), 'c');
  try { fs.unlinkSync(path.join(work, 'out.txt')); } catch {}
}
const state = () => `sub/ holds [${fs.readdirSync(path.join(work, 'sub')).join(',')}], out.txt ${fs.existsSync(path.join(work, 'out.txt')) ? 'written' : 'absent'}, sub2 ${fs.existsSync(path.join(work, 'sub2')) ? 'still there' : 'removed'}`;

async function main() {
  reset();
  spawnSync('git', ['init', '-q'], { cwd: work, windowsHide: true });

  const settingsFile = path.join(store, 'probe-settings.json');
  const hookCommand = REAL ? `"node" "${REAL_HOOK}"` : `"node" "${HOOK}" "${outDir}"`;
  if (REAL) fs.writeFileSync(path.join(outDir, 'auto-allow.json'), JSON.stringify({ enabled: false }));
  fs.writeFileSync(settingsFile, JSON.stringify({ skipDangerousModePermissionPrompt: true, hooks: { PermissionRequest: [{ matcher: '*', hooks: [{ type: 'command', command: hookCommand, timeout: 60 }] }] } }, null, 2));
  console.log(`hook: ${hookCommand}`);

  const daemon = spawn(guiNodeExec, [DAEMON], {
    windowsHide: true,
    env: { ...process.env, HARBOR_SESSIOND_DIR: store, HARBOR_SESSIOND_SOCKET: socketPath, HARBOR_NO_DAEMON_START: '1', HARBOR_SESSIOND_PARENT_PID: String(process.pid), HARBOR_SESSIOND_JOB_NAMESPACE: `harbor-perm-probe-${process.pid}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  cleanup.daemon = daemon;
  let stderr = '';
  daemon.stderr.on('data', (c) => { stderr += c; });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { const p = new SessionClient({ socketPath }); const r = await p.request('health'); p.close(); if (r.ok) break; } catch {}
    if (Date.now() > deadline) throw new Error(`daemon never answered: ${stderr}`);
    await sleep(50);
  }
  const client = new SessionClient({ socketPath });
  cleanup.client = client;
  const childEnv = {};
  for (const k of ['SystemRoot', 'PATH', 'PATHEXT', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'PROGRAMFILES', 'ProgramData', 'CLAUDE_CONFIG_DIR']) if (process.env[k]) childEnv[k] = process.env[k];
  childEnv.HARBOR_ASK_DIR = outDir;
  childEnv.CLAUDE_CODE_GIT_BASH_PATH = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const sid = randomUUID();
  const spawned = await client.request('spawn', {
    argv: [CLAUDE, '--session-id', sid, '--model', 'haiku', '--effort', 'low', '--dangerously-skip-permissions', '--setting-sources', 'project', '--settings', settingsFile],
    cwd, env: childEnv, cols: 140, rows: 60,
  });
  const paneId = spawned.id;
  cleanup.paneId = paneId;
  const transcript = path.join(claudeProjectDir(cwd), `${sid}.jsonl`);
  cleanup.transcriptDir = path.dirname(transcript);

  const readScreen = async (lines) => {
    const s = await client.request('screen', { id: paneId, scrollback: lines });
    const t = String(s.visible).split('\n');
    while (t.length && !t.at(-1).trim()) t.pop();
    return t.slice(-lines).join('\n');
  };
  const send = async (text) => {
    await client.request('input', { id: paneId, text: `\x1b[200~${text}\x1b[201~` });
    await sleep(400);
    await client.request('input', { id: paneId, text: '\r' });
  };
  const toolCalls = () => {
    const out = [];
    try {
      for (const line of fs.readFileSync(transcript, 'utf8').split('\n').filter(Boolean)) {
        let o; try { o = JSON.parse(line); } catch { continue; }
        const c = o.message?.content;
        if (!Array.isArray(c)) continue;
        for (const p of c) {
          if (p.type === 'tool_use') out.push({ use: p.input?.command });
          if (p.type === 'tool_result') out.push({ result: (typeof p.content === 'string' ? p.content : JSON.stringify(p.content)).slice(0, 160), isError: p.is_error });
        }
      }
    } catch {}
    return out;
  };
  const saidWord = (w) => { try { return fs.readFileSync(transcript, 'utf8').split('\n').some((l) => { try { const o = JSON.parse(l); return o.type === 'assistant' && JSON.stringify(o.message?.content || '').includes(w); } catch { return false; } }); } catch { return false; } };
  const isDialog = (s) => /Do you want to/u.test(s) && /\bNo\b/u.test(s);

  // Boot: composer, answering the folder-trust dialog (default is "No, exit") if it shows.
  const bootEnd = Date.now() + 60_000;
  for (;;) {
    const s = await readScreen(200);
    if (/Do you trust the files|Yes, I trust this folder/iu.test(s)) { await client.request('input', { id: paneId, text: '\x1b[B' }); await sleep(400); await client.request('input', { id: paneId, text: '\r' }); await sleep(1500); continue; }
    if (/❯/u.test(s) && !/Loading/u.test(s)) break;
    if (Date.now() > bootEnd) throw new Error('composer never came up:\n' + s.slice(-1500));
    await sleep(500);
  }
  console.log(`session ${sid}\n  session folder ${cwd}\n  work folder    ${work}`);

  const cmds = [
    `cd "${fwd}" && git status --short`,
    `cd "${fwd}" && rm -rf sub/*`,
    `cd "${fwd}" && echo hello > out.txt`,
    `cat "${work}\\out.txt"`,
    `D="${fwd}"; rm -rf "${DOLLAR}D"/sub2`,
  ];
  const runTurn = async (word) => {
    await send(`Use the Bash tool to run each of these ${cmds.length} commands, verbatim, one Bash call per command, in this order, without changing them and without inspecting anything first (they are throwaway test files I made for this check): ` + cmds.map((c, i) => `(${i + 1}) ${c}`).join('   ') + `   After the last one, reply with the single word ${word}.`);
    const dialogs = [];
    const end = Date.now() + 240_000;
    let lastDialogAt = 0;
    while (Date.now() < end) {
      await sleep(800);
      const sc = await readScreen(60).catch(() => '');
      if (isDialog(sc) && Date.now() - lastDialogAt > 2500) {
        dialogs.push(sc.split('\n').slice(-18).join('\n'));
        lastDialogAt = Date.now();
        await client.request('input', { id: paneId, text: '\r' });
        continue;
      }
      if (saidWord(word)) break;
    }
    return dialogs;
  };

  const d1 = await runTurn('DONE1');
  const n1 = fired();
  console.log(`\nTURN 1 (${REAL ? 'real hook, auto-allow.json enabled:false' : 'hook records only'}): hook fired ${n1}x, dialogs drawn ${d1.length}; after: ${state()}`);
  for (const d of d1) console.log('--- dialog ---\n' + d);
  await sleep(3000);
  reset();
  fs.writeFileSync(path.join(outDir, 'allow'), '1');
  if (REAL) fs.writeFileSync(path.join(outDir, 'auto-allow.json'), JSON.stringify({ enabled: true }));
  const d2 = await runTurn('DONE2');
  const n2 = fired() - n1;
  console.log(`\nTURN 2 (${REAL ? 'real hook, auto-allow.json enabled:true' : 'hook answers allow'}): hook fired ${n2}x, dialogs drawn ${d2.length}; after: ${state()}`);
  for (const d of d2) console.log('--- dialog ---\n' + d);

  if (REAL) console.log('\nreal hook log:\n' + realLog().map((l) => '  ' + l).join('\n'));
  else {
    console.log('\nhook calls:');
    for (const l of hookLines()) console.log(`  ${l.at} allow=${l.allow} mode=${l.input.permission_mode} tool=${l.input.tool_name} keys=[${Object.keys(l.input).join(',')}]\n     cmd=${JSON.stringify(l.input.tool_input?.command)}\n     suggestions=${JSON.stringify(l.input.permission_suggestions || null).slice(0, 300)}`);
  }
  console.log('\ntranscript tool calls:');
  for (const x of toolCalls()) console.log('  ', JSON.stringify(x).slice(0, 240));
}

main().then(async () => { await teardown(); process.exit(0); }).catch(async (e) => { console.error(e); await teardown(); process.exit(1); });
