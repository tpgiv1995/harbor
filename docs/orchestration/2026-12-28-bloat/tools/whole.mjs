// The whole of Harbor, today's and the new, beside each other: desktop (off-screen, isolated) and phone server, on the real session store.
// Each has its own user data, caches, tasks, session service. No usage requests, no titles, no icons, no notices. Reads the store only.
// Usage: node whole.mjs <out dir> <seconds> [keep]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const OUT = path.resolve(process.argv[2]);
const SECS = Number(process.argv[3] || 90);
const KEEP = process.argv[4] === 'keep';
const roots = { before: 'C:/dev/harbor/app', after: 'C:/dev/.orch/harbor/slot-1/app' };
const HOME = os.homedir();
const CACHE = path.join(HOME, '.cache', 'harbor'), STATE = path.join(HOME, '.harbor');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kids = [];

function prepare(w) {
  const d = path.join(OUT, w);
  if (!KEEP) {
    for (const p of ['desk', 'phone']) {
      const c = path.join(d, p, 'cache');
      fs.mkdirSync(c, { recursive: true });
      for (const n of ['index.json', 'provider-row-facts.json', 'provider-session-metadata.json', 'session-titles.json', 'session-descriptions.json', 'background-fold-2.json', 'delegation-links.json', 'artifacts-index.json']) {
        if (fs.existsSync(path.join(CACHE, n))) fs.copyFileSync(path.join(CACHE, n), path.join(c, n));
      }
      for (const n of ['session-names.json', 'rail-promotions.json']) if (fs.existsSync(path.join(STATE, n))) fs.copyFileSync(path.join(STATE, n), path.join(d, p, n));
      const real = JSON.parse(fs.readFileSync(path.join(STATE, 'config.json'), 'utf8'));
      const own = (n) => path.join(d, p, n);
      fs.writeFileSync(own('config.json'), JSON.stringify({ ...real, paths: { ...real.paths, projectsDir: real.paths?.projectsDir || path.join(HOME, '.claude', 'projects'), cacheDir: c,
        tasksFile: own('tasks.json'), notesFile: own('notes.json'), boardsDir: own('boards'), projectIconsDir: own('icons'), delegateStateDir: own('delegate') } }));
    }
  }
  return d;
}

async function startDaemon(w, d) {
  const app = roots[w];
  const store = path.join(d, 'sessiond');
  fs.mkdirSync(store, { recursive: true });
  const socketPath = path.join(store, 'daemon.sock');
  const require = createRequire(path.join(app, 'package.json'));
  const electron = path.join(app, 'node_modules', 'electron', 'dist', 'electron.exe');
  const k = spawn(electron, [path.join(app, 'src', 'daemon', 'daemon.js')], { windowsHide: true, stdio: 'ignore',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HARBOR_SESSIOND_DIR: store, HARBOR_SESSIOND_SOCKET: socketPath, HARBOR_NO_DAEMON_START: '1', HARBOR_SESSIOND_PARENT_PID: String(process.pid), HARBOR_SESSIOND_JOB_NAMESPACE: `harbor-whole-${w}-${process.pid}` } });
  kids.push(k);
  const { SessionClient } = require(path.join(app, 'src', 'daemon', 'client.js'));
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(150)) {
    try { const c = new SessionClient({ socketPath }); const r = await c.request('health'); c.close(); if (r.ok) return { store, socketPath, electron }; } catch { /* not yet */ }
  }
  throw new Error(w + ': the isolated session service did not answer');
}

const base = (w, d, s, p) => {
  const own = (n) => path.join(d, p, n);
  const env = { ...process.env, HARBOR_NO_DAEMON_START: '1', HARBOR_SESSIOND_DIR: s.store, HARBOR_SESSIOND_SOCKET: s.socketPath, HARBOR_SESSIOND_JOB_NAMESPACE: `harbor-whole-${w}-${process.pid}`,
    HARBOR_CONTEXT_DIR: own('context'), HARBOR_NO_ICON_GEN: '1', HARBOR_NO_USAGE_FETCH: '1', HARBOR_NO_TITLER: '1', HARBOR_NO_VOICE: '1', HARBOR_NO_UPDATE_CHECK: '1', HARBOR_NO_MODEL_DISCOVERY: '1', HARBOR_NO_PERF_LOG: '1',
    HARBOR_CONFIG_FILE: own('config.json'), HARBOR_ASK_DIR: own('asks'), HARBOR_CLI_UPDATES_FILE: own('cli-updates.json'), HARBOR_DELEGATE_STATE_DIR: own('delegate'),
    HARBOR_SESSION_NAMES_FILE: own('session-names.json'), HARBOR_RAIL_PROMOTIONS_FILE: own('rail-promotions.json') };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
};

function startDesktop(w, d, s) {
  const log = fs.openSync(path.join(d, 'desk.log'), 'w');
  const k = spawn(s.electron, [roots[w], `--remote-debugging-port=${w === 'before' ? 19333 : 19334}`, '--no-focus-steal'], { windowsHide: true, stdio: ['ignore', log, log], env: { ...base(w, d, s, 'desk'), HARBOR_E2E: '1', HARBOR_E2E_USER_DATA: path.join(d, 'desk') } });
  kids.push(k);
  return k.pid;
}
function startPhone(w, d, s, port) {
  const log = fs.openSync(path.join(d, 'phone.log'), 'w');
  const k = spawn(process.execPath, [path.join(roots[w], 'src', 'server', 'index.js')], { windowsHide: true, stdio: ['ignore', log, log],
    env: { ...base(w, d, s, 'phone'), HARBOR_USER_DATA_DIR: path.join(d, 'phone'), HARBOR_SERVER_PORT: String(port), PORT: String(port) } });
  kids.push(k);
  return k.pid;
}

// Processor seconds and private memory of each process and its children.
function sample(pids) {
  const ps = `$all=Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,KernelModeTime,UserModeTime,PrivatePageCount,CommandLine; $want=@(${pids.join(',')}); do { $n=$want.Count; $want=@($want + ($all | Where-Object { $want -contains $_.ParentProcessId } | ForEach-Object { $_.ProcessId }) | Select-Object -Unique) } while ($want.Count -gt $n); $all | Where-Object { $want -contains $_.ProcessId } | ForEach-Object { $t='main'; if ($_.CommandLine -match '--type=([a-z-]+)') { $t=$Matches[1] }; '{0}|{1}|{2}|{3}|{4}' -f $_.ProcessId,$_.ParentProcessId,$t,([double]$_.KernelModeTime+[double]$_.UserModeTime),$_.PrivatePageCount }`;
  const text = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, encoding: 'utf8', maxBuffer: 1e7 });
  return { at: Date.now(), rows: text.split(/\r?\n/).filter(Boolean).map((l) => { const [pid, ppid, type, t, mem] = l.split('|'); return { pid: +pid, ppid: +ppid, type, cpuMs: +t / 1e4, mb: +mem / 1048576 }; }) };
}

const began = Date.now();
try {
  const what = {};
  for (const [i, w] of ['before', 'after'].entries()) {
    const d = prepare(w);
    const s = await startDaemon(w, d);
    what[w] = { desk: startDesktop(w, d, s), phone: startPhone(w, d, s, 18787 + i) };
  }
  console.log('started', JSON.stringify(what));
  const settle = Number(process.env.SETTLE || 75);
  await sleep(settle * 1000);
  const pids = Object.values(what).flatMap((x) => Object.values(x));
  const look = async (w) => { // what the test window shows, asked of the page itself
    try {
      const list = await (await fetch(`http://127.0.0.1:${w === 'before' ? 19333 : 19334}/json/list`)).json();
      const ws = new WebSocket(list.find((x) => x.type === 'page').webSocketDebuggerUrl);
      await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
      const expr = `(async()=>{let m=0;const o=new MutationObserver(l=>{m+=l.length});o.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});let f=0,go=true;const t=()=>{f++;go&&requestAnimationFrame(t)};requestAnimationFrame(t);await new Promise(r=>setTimeout(r,4000));go=false;o.disconnect();return JSON.stringify({seen:document.visibilityState,rows:document.querySelectorAll('[data-session-id],.session-row,.rail-row').length,elements:document.querySelectorAll('*').length,changes4s:m,animations:document.getAnimations().map(a=>(a.animationName||a.transitionProperty)+' on '+(a.effect?.target?.className||'')).slice(0,6),text:document.body.innerText.replace(/\\s+/g,' ').slice(0,90)})})()`;
      const r = await new Promise((ok) => { ws.onmessage = (e) => ok(JSON.parse(e.data)); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); });
      ws.close(); return r.result?.result?.value || JSON.stringify(r).slice(0, 200);
    } catch (e) { return 'no page: ' + e.message; }
  };
  const owner = (rows, pid) => { const own = new Set([pid]); for (let n = 0; n !== own.size;) { n = own.size; for (const r of rows) if (own.has(r.ppid)) own.add(r.pid); } return own; };
  let a = sample(pids);
  for (let round = 1; round <= Number(process.env.ROUNDS || 4); round += 1) {
    await sleep(SECS * 1000); const b = sample(pids); const secs = (b.at - a.at) / 1000; const line = [];
    for (const [w, parts] of Object.entries(what)) { let pct = 0, mb = 0; const bits = [];
      for (const [part, pid] of Object.entries(parts)) { const own = owner(b.rows, pid); for (const r of b.rows.filter((x) => own.has(x.pid))) { const was = a.rows.find((x) => x.pid === r.pid); const p = was ? (r.cpuMs - was.cpuMs) / secs / 10 : 0; pct += p; mb += r.mb; if (r.type !== 'utility' && r.type !== 'crashpad-handler') bits.push(`${part === 'phone' ? 'phone' : r.type.replace('-process', '')} ${p.toFixed(1)}%/${Math.round(r.mb)}`); } }
      line.push(`${w}: ${pct.toFixed(1)}% ${Math.round(mb)} MB (${bits.join(', ')})`); }
    console.log(`minute ${((Date.now() - began) / 60000).toFixed(1)}  ${line.join('\n            ')}`); a = b;
  }
  for (const w of ['before', 'after']) console.log(w, 'window:', await look(w));
} catch (e) { console.log('stopped:', e.message); }
for (const k of kids.reverse()) { try { k.kill(); } catch { /* gone */ } }
await sleep(2500);
process.exit(0);
