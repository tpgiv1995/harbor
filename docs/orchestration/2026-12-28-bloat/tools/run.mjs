// Old and new list beside each other on the live store.
// Usage: node run.mjs <out dir> [seconds to measure]   (env: KEEP=1 keeps the caches, ONE_BY_ONE=1, NO_DUMP=1, ONLY=old|new)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fork } from 'node:child_process';

const OUT = path.resolve(process.argv[2]);
const SECS = Number(process.argv[3] || 0);
const HERE = 'C:/dev/.harbor-scratch/catalog/cmp';
const CACHE = path.join(os.homedir(), '.cache', 'harbor');
const STATE = path.join(os.homedir(), '.harbor');
const roots = { old: 'C:/dev/.harbor-scratch/catalog/old', new: 'C:/dev/.orch/harbor/slot-1' };
const sides = process.env.ONLY ? [process.env.ONLY] : ['old', 'new'];
fs.mkdirSync(OUT, { recursive: true });

for (const w of ['old', 'new']) {
  const d = path.join(OUT, w);
  fs.mkdirSync(d, { recursive: true });
  if (process.env.KEEP === '1') continue;
  const copy = (from, names) => names.forEach((n) => fs.existsSync(path.join(from, n)) && fs.copyFileSync(path.join(from, n), path.join(d, n)));
  copy(CACHE, ['index.json', 'provider-row-facts.json', 'provider-session-metadata.json', 'session-titles.json', 'background-fold-2.json', 'delegation-links.json']);
  copy(STATE, ['session-names.json', 'rail-promotions.json']);
}

const files = Object.values(JSON.parse(fs.readFileSync(path.join(OUT, 'old', 'index.json'), 'utf8')).files)
  .filter((x) => x.id && x.last).sort((a, b) => (a.last < b.last ? 1 : -1));
const isMachine = (x) => (x.entrypoint || x.ep) === 'sdk-cli';
const pane = (x, i, args) => ({
  pane: { pane_id: 'p' + i, workspace_id: 'w1', agent: 'claude', agent_status: i % 3 ? 'idle' : 'working', created_at: new Date(Date.now() - 3600e3).toISOString(), agent_session: { kind: 'id', value: x.id } },
  processes: [{ pid: 100 + i, name: 'claude.exe', argv: args, cmdline: args.join(' ') }],
});
fs.writeFileSync(path.join(OUT, 'panes.json'), JSON.stringify([
  ...files.filter((x) => !isMachine(x)).slice(0, 10).map((x, i) => pane(x, i, ['claude.exe', '--resume', x.id])),
  ...files.filter(isMachine).slice(0, 6).map((x, i) => pane(x, 20 + i, i % 2 ? ['claude.exe', '-p', '--resume', x.id] : ['claude.exe', '--resume', x.id])),
]));

const kids = {};
const start = (w) => new Promise((ok, no) => {
  const k = fork(path.join(HERE, 'child.cjs'), [roots[w], w, path.join(OUT, w), path.join(OUT, 'panes.json')],
    { windowsHide: true, execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, HARBOR_NO_DAEMON_START: '1' } });
  kids[w] = k;
  k.on('message', (m) => {
    if (m.ready) console.log(w, 'list there after', m.ready, 'ms,', m.rows, 'rows');
    if (m.complete) {
      console.log(w, 'everything asked after', m.complete, 'ms,', m.rows, `rows, rss ${m.rssMB} heap ${m.heapMB}/${m.heapTotalMB} MB`);
      ok();
    }
    if (m.failed) { console.log(w, 'FAILED', m.failed); no(new Error(w)); }
  });
  k.on('exit', (c) => { if (c) { console.log(w, 'exit', c); no(new Error(w + ' ended')); } });
});
const ask = (w, msg, key) => new Promise((ok, no) => {
  const h = (m) => {
    if (m.failed) { kids[w].off('message', h); no(new Error(m.failed)); }
    if (key in m) { kids[w].off('message', h); ok(m); }
  };
  kids[w].on('message', h);
  kids[w].send(msg);
});
const both = (fn) => Promise.all(sides.map(fn));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  if (process.env.ONE_BY_ONE) for (const w of sides) await start(w);
  else await both(start);
  if (SECS) {
    await sleep(15000);
    const a = await both((w) => ask(w, { do: 'stats' }, 'stats'));
    await sleep(SECS * 1000);
    const b = await both((w) => ask(w, { do: 'stats' }, 'stats'));
    sides.forEach((w, i) => {
      const ms = (b[i].stats.cpu.user + b[i].stats.cpu.system - a[i].stats.cpu.user - a[i].stats.cpu.system) / 1e3;
      console.log(w, `processor ${(100 * ms / (b[i].stats.at - a[i].stats.at)).toFixed(1)}% of a thread over ${SECS} s, rss ${b[i].stats.rssMB} MB, heap ${b[i].stats.heapMB}/${b[i].stats.heapTotalMB} MB, errors ${b[i].errors}`);
    });
  }
  if (!process.env.NO_DUMP) {
    console.log('refresh', (await both((w) => ask(w, { do: 'refresh' }, 'refreshed'))).map((m) => m.refreshed + ' ms').join(' / '));
    const words = ['', 'review', 'harbor', 'test', 'fix', 'plan', 'mail', 'pdf', 'daemon', 'zzzz'];
    const now = Date.now();
    console.log('dump', (await both((w) => ask(w, { do: 'dump', file: path.join(OUT, w + '.json'), words, now }, 'dumped'))).map((m) => m.took + ' ms').join(' / '));
  }
} catch (e) { console.log('stopped:', e.message); }
for (const k of Object.values(kids)) { try { k.send({ do: 'end' }); } catch { /* gone */ } }
await Promise.race([sleep(8000), Promise.all(Object.values(kids).map((k) => (k.exitCode !== null ? 0 : new Promise((r) => k.on('exit', r)))))]);
for (const k of Object.values(kids)) if (k.exitCode === null) k.kill();
process.exit(0);
