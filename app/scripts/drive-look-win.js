'use strict';

// Visual capture drive for the desktop look. An ISOLATED Harbor (tmp userData and
// state, its own relocated sessiond that dies with this process, every plan on an
// empty home) is born offscreen by main's HARBOR_E2E rule, fed one pinned test model
// through the E2E hooks, and photographed at every size and layout that matters. It
// never touches the real daemon, the real ~/.harbor or the screen.
//
// The sizes are the ones the user runs: 956x574 at 1.8 (a 1721x1033 window at 120%
// zoom), about 1422x889 at 1.8 (maximized), 1906x908 and 1600x1000. Emulation carries
// the device scale; Playwright's setViewportSize silently resets it.
//
// Usage (from app/, after `npx vite build`):
//   node scripts/drive-look-win.js --out <dir> [--scenes s1,s2] [--sizes pat,max,mock,wide]
// Scenes: windows (0,1,2,6,11,16 windows at each size), rail (hidden, widest, long titles),
// states (run states, stop, queued, attachments, slash, question), menus, surfaces,
// answers (sessions that wait: marked, every way to answer in sight, and each one sent through the hook's files),
// quote (Copy and Quote under a prompt and under a reply; the clipboard is stood in for, never written),
// since (the way to "New since you looked": watched, missed, another program in front, above, below, and
// 500 new messages in a real session file), lights (every state a session can be in and the light it must show), pulse (what the
// pulse of the working dots costs, off and on by turns), update (a newer version of Harbor is out: the title bar, the list, what is new, the page, skip),
// steady (the words being typed stay where they are, whatever Harbor has to say beside them; the microphone from the + menu),
// panel (a working session's new pictures come into the open side panel),
// commands (the Commands list in the order of use, what acts at once above it, and the + menu without those),
// front (a command typed at the end of the draft, in front of words that stand there already, and on a second line),
// browsers (real browsers without a window, started here for two sessions: the gauges open the card that names them, and
// Close ends one session's and leaves the other's. The computer's own others are listed too, and never touched),
// whole (the window as somebody has it at work: real icons with --icons <folder>, the format strip open and closed, a note
// showing, 1 and 9 windows; look at the WHOLE picture before calling any change to the message box done).
// A scene's assertions are geometry only; the captures are read by a person.

const { spawn, execSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ALIGN = fs.readFileSync(path.join(__dirname, 'lib', 'align.js'), 'utf8').trim();
const slips = new Map();
const { execPath: guiNodeExec } = require('../test/support/gui-node.js');
const { SessionClient } = require('../src/daemon/client.js');

const APP_DIR = path.resolve(__dirname, '..');
const ELECTRON = path.join(APP_DIR, 'node_modules', 'electron', 'dist', 'electron.exe');
const PORT = Number(process.env.DRIVE_LOOK_PORT || 9383);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
};
const OUT = path.resolve(arg('out', path.join(os.tmpdir(), 'harbor-drive-look')));
const SCENES = arg('scenes', 'windows,rail,states,menus,cards,quote,since').split(',');
const SIZE_TABLE = {
  pat: { width: 956, height: 574, scale: 1.8 },
  max: { width: 1422, height: 889, scale: 1.8 },
  mock: { width: 1906, height: 908, scale: 1 },
  wide: { width: 1600, height: 1000, scale: 1 },
  screen: { width: 1707, height: 1019, scale: 1.5 },
  own: { width: 1896, height: 1132, scale: 1.35 }, // a 2560x1600 screen at 150%, Harbor zoomed to 90%
};
const SIZES = arg('sizes', 'pat,max,mock,wide').split(',').filter((s) => SIZE_TABLE[s]);
const step = (label) => process.stderr.write(`[${new Date().toISOString().slice(11, 19)}] ${label}\n`);

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.errors = [];
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Runtime.exceptionThrown') this.errors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception');
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`CDP timeout on ${method}`)); }
      }, 30_000);
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(`page threw: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
    return result.result.value;
  }

  async size({ width, height, scale }) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
    await sleep(350);
  }

  async shot(name) {
    const result = await this.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(OUT, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
    step(`captured ${name}`);
    // What a picture shows is also measured: does all that stands side by side stand on one line (lib/align.js)?
    for (const slip of await this.eval(`(${ALIGN})()`)) if (!slips.has(slip)) { slips.set(slip, name); console.log(`OFF THE LINE in ${name}: ${slip}`); }
    return file;
  }

  async hover(selector) {
    const box = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!box) return false;
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await sleep(220);
    return true;
  }

  async unhover() {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    await sleep(120);
  }
}

async function waitFor(cdp, expression, label, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await cdp.eval(expression);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await sleep(200);
  }
}

// Plan letters and colours exercise every badge style, including the black plan with
// white text. Provider profiles carry no real account.
const PROFILES = [
  ['personal', 'Personal', 'P', '#6FA8D8', null, 'claude', true],
  ['team', 'Team', 'T', '#D68A5A', null, 'claude'],
  ['work', 'Work', 'S', '#F962BA', null, 'claude'],
  ['renew', 'Renew', 'R', '#2563FF', null, 'claude'],
  ['green', 'Green', 'G', '#0A843D', null, 'claude'],
  ['ivory', 'Ivory', 'I', '#E8E6DF', null, 'claude'],
  ['black', 'Black', 'X', '#000000', '#FFFFFF', 'claude'],
  ['codex', 'Codex', 'C', '#10A37F', null, 'codex'],
  ['codex2', 'Codex 2', 'H', '#7E8CF0', null, 'codex'],
];

const PROJECTS = ['harbor', 'console', 'reports', 'sweeps', 'survey-tools', 'tpg', 'mobile', 'site', 'pipeline', 'billing', 'data-maps', 'carrier-tools', 'notes-wiki', 'media', 'loss-runs', 'renewals'];
const TITLES = [
  'Harbor perf hunt: poll storm and the 15 MB list',
  'Carrier console cut 3: rail and top bar',
  'Renewals board filter',
  'Commission one-pager, version 3',
  'Exit interview themes for October',
  'Hero text jumps on first load',
  'Phone composer one card',
  'Marketing page recut with a very long title that has to clip at the edge of the header',
  'Pipeline retries',
  'Billing corrections packet',
  'Census diagnostics',
  'Login manager adds a new carrier and a much longer name than usual',
  'Wiki lint',
  'Launch film storyboard',
  'Loss run importer',
  'Renewal reminders',
];
const MODELS = [['Opus 5.5', 'opus', 'xhigh'], ['Fable 5.1', 'opus', 'xhigh'], ['Sonnet 5.5', 'sonnet', 'high'], ['GPT-6 Astra', 'other', 'high'], ['Composer', 'other', null], ['Opus 5.5', 'opus', 'high']];

const PAGE_DRIVER = (appDir) => `
(() => {
  const NOW = Date.now();
  const CWD = ${JSON.stringify(appDir.replace(/\\/g, '/'))};
  const PROJECTS = ${JSON.stringify(PROJECTS)};
  const TITLES = ${JSON.stringify(TITLES)};
  const MODELS = ${JSON.stringify(MODELS)};
  const HOMES = ['personal', 'team', 'work', 'renew', 'green', 'ivory', 'black', 'codex', 'codex2', 'personal', 'green', 'black', 'team', 'work', 'ivory', 'personal'];
  const providerFor = (i) => (i === 7 || i === 8 ? 'codex' : i === 4 ? 'cursor' : 'claude');
  const sid = (i) => 'look-' + String(i + 1).padStart(2, '0');
  const row = (i, extra = {}) => {
    const provider = providerFor(i);
    return {
      id: sid(i), project: PROJECTS[i % PROJECTS.length], title: TITLES[i % TITLES.length], firstPrompt: TITLES[i % TITLES.length],
      lastActive: new Date(NOW - i * 240000).toISOString(), lastActiveMs: NOW - i * 240000,
      home: provider === 'cursor' ? null : HOMES[i % HOMES.length], provider, model: null,
      isLive: i % 5 !== 3, paneId: i % 5 !== 3 ? 'p' + i : null, workspaceId: i % 5 !== 3 ? 'w' + i : null,
      agentStatus: null, isWindowsEra: false, isChildTask: false, childTitle: null, cwd: CWD + '/' + i, isHistorical: true, dormant: i % 5 === 3,
      ...extra,
    };
  };
  const model = (count, extra = {}) => {
    const rows = Array.from({ length: Math.max(count, 16) }, (_, i) => row(i, extra[i] || {}));
    const groups = new Map();
    for (const s of rows) { if (!groups.has(s.project)) groups.set(s.project, []); groups.get(s.project).push(s); }
    return JSON.parse(JSON.stringify({
      projects: [...groups].map(([label, sessions]) => ({ label, sessions, sessionCount: sessions.length, lastActiveMs: sessions[0].lastActiveMs,
        hasLive: sessions.some((s) => s.isLive), isWindowsEra: false, isOrchestration: false, isDateGroup: false, displayDayMs: null, newSessionCwd: CWD })),
      liveProjects: [], grouping: 'project',
    }));
  };
  const DIFF = [
    { t: 'ctx', s: '  function publishModel(next) {' },
    { t: 'del', s: "-   send('sidebar:model', next);" },
    { t: 'add', s: '+   const delta = diffModel(lastSent, next);' },
    { t: 'add', s: '+   if (!delta.changed) return;' },
    { t: 'add', s: "+   send('sidebar:patch', delta);" },
    { t: 'ctx', s: '    lastSent = next;' },
    { t: 'ctx', s: '  }' },
  ];
  const blocks = (i) => {
    let k = 0;
    const key = () => sid(i) + '-b' + (k += 1);
    const out = [];
    if (i % 3 === 2) out.push({ key: key(), kind: 'user', text: 'The team wants this filtered by account manager, and the filter should stick per user.', ts: new Date(NOW - 600000).toISOString(), turnMeta: { outputTokens: 7800, durationMs: 110000 } });
    out.push({ key: key(), kind: 'assistant', text: 'Two things account for nearly all of it. The rail asks for the whole session list on a timer even when nothing changed, and each answer is about 15 MB, so the main process builds and copies it twice a second.' });
    out.push({ key: key(), kind: 'action', verb: 'Read', chip: 'sidebar-bridge.js', status: 'done' }, { key: key(), kind: 'action', verb: 'Ran', chip: 'npm test -- main', status: 'done', pill: { tone: 'good', text: '412 passed' } });
    out.push({ key: key(), kind: 'assistant', text: 'The rail now gets only **what changed**. A refresh with nothing new sends nothing at all, and the fix is in \`docs/orchestration/perf\`:\\n\\n- one list per process\\n- no timer when idle' });
    out.push({ key: key(), kind: 'action', verb: 'Edited', chip: 'app/src/main/sidebar-bridge.js', status: 'done', cv: '+38 -11', diff: DIFF });
    out.push({ key: key(), kind: 'user', text: 'Round 3 review: file identity holds on every fast path. One defect remains; details are in reviews/round-3.md.', peer: true, peerFrom: 'Reviewer' });
    out.push({ key: key(), kind: 'assistant', text: 'Reviewer is right about the older answer. I reproduced it and fixed the reset, then ran the main-process suite and the live probe with ten windows open.' });
    // Links in every place prose can hold one: a paragraph, bold, a table, a list, and a file on disk.
    out.push({ key: key(), kind: 'assistant', text: 'Two libraries fit. **[Example UI](https://example.com/ui) is the one to open first**, and its [license](https://example.com/license) allows it.\\n\\n| Site | Why |\\n| --- | --- |\\n| [Example UI](https://example.com/ui) | The nearest match |\\n| [Parts](https://example.com/parts) | Small, one motion each |\\n\\n- [Patterns](https://example.com/patterns): the details libraries skip\\n- Saved in [notes.md](/C:/work/notes.md)', ts: new Date(NOW - 300000).toISOString() });
    if (i % 2 === 0) out.push({ key: key(), kind: 'note', text: 'Context compacted. Earlier turns are summarized.' });
    return out;
  };
  const header = (i, extra = {}) => {
    const [name, tone, effort] = MODELS[i % MODELS.length];
    return { model: { name, tone }, effort, contextPct: [53, 12, 74, 18, 41, 9][i % 6], contextTokens: 200000, working: false, processAlive: true, lastWriteMs: NOW - 30000, cacheTouchedMs: NOW - 400000, cacheTtlMs: 3600000, ...extra };
  };
  const push = (m) => { window.__setSidebarModelForTest(m); window.__setRailModelForTest?.(structuredClone(m)); };
  window.__look = {
    sid, row, model, blocks, header, push,
    install(count) { push(model(count)); return true; },
    feed(count, opts = {}) {
      for (let i = 0; i < count; i += 1) window.__setTranscriptForTest(sid(i), { blocks: opts.blocks?.[i] || blocks(i), header: header(i, opts.header?.[i] || {}) });
      return true;
    },
    open(count) {
      for (let i = 0; i < count; i += 1) window.__harborOpenSession(sid(i));
      return true;
    },
    close() { for (const b of document.querySelectorAll('.win2 .tile-close')) b.click(); return true; },
  };
  return 'installed';
})()
`;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-look-drive-'));
  const userData = path.join(tmp, 'userData');
  fs.mkdirSync(userData, { recursive: true });
  const projectsDir = path.join(tmp, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });
  if (arg('icons', null)) fs.cpSync(arg('icons'), path.join(tmp, 'project-icons'), { recursive: true });
  // One real session file, for what only a file can show: more messages than a window holds.
  const DEEP = '5e551011-0000-4000-8000-0000000005ce', DEEP_FILE = path.join(projectsDir, APP_DIR.replace(/[^A-Za-z0-9]/g, '-'), `${DEEP}.jsonl`);
  const deepRecords = (word, count, from) => Array.from({ length: count }, (_, i) => `${JSON.stringify({ sessionId: DEEP, cwd: APP_DIR, version: '2.1.358', userType: 'external', isSidechain: false, type: 'assistant', uuid: `${word}-${i + 1}`, parentUuid: i ? `${word}-${i}` : null, timestamp: new Date(from + i).toISOString(),
    message: { id: `${word}-m${i + 1}`, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: `${word} ${i + 1} is done. The list opens where it was left, and the checks passed on both sizes.` }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } } })}\n`).join('');
  if (SCENES.includes('since')) { fs.mkdirSync(path.dirname(DEEP_FILE), { recursive: true }); fs.writeFileSync(DEEP_FILE, deepRecords('Early', 30, Date.now() - 600_000)); }
  // 660 short messages, then a part that is nearly all steps: 80 to a message, so a page read back there is 240 rows and three messages. A note stands among them.
  const BUSY = '5e551011-0000-4000-8000-0000000b0e51', BUSY_FILE = path.join(path.dirname(DEEP_FILE), `${BUSY}.jsonl`), BUSY_STEPS = 80;
  const busyRecords = (from, count) => Array.from({ length: count }, (_, m) => {
    const n = from + m, at = (k) => new Date(Date.now() - (730 - n) * 60_000 + k * 100).toISOString();
    const row = (id, type, content, k) => `${JSON.stringify({ sessionId: BUSY, cwd: APP_DIR, version: '2.1.358', userType: 'external', isSidechain: false, type, uuid: id, timestamp: at(k), message: { id, role: type, content, ...(type === 'assistant' ? { model: 'claude-opus-5-6', usage: { input_tokens: 10, output_tokens: 5 } } : {}) } })}\n`;
    return row(`say-${n}`, 'assistant', [{ type: 'text', text: `Part ${n} is done. The checks passed on both sizes, and the next part has begun.` }], 0) + (n === 694 ? `${JSON.stringify({ sessionId: BUSY, cwd: APP_DIR, type: 'system', subtype: 'informational', level: 'warning', content: 'The connection was slow for a moment.', uuid: 'note', timestamp: at(0) })}\n` : '') + Array.from({ length: n > 660 ? BUSY_STEPS : 0 }, (_x, k) =>
      row(`do-${n}-${k}`, 'assistant', [{ type: 'tool_use', id: `t-${n}-${k}`, name: 'Bash', input: { command: `check ${n} ${k}` } }], 2 * k + 1)
      + row(`did-${n}-${k}`, 'user', [{ type: 'tool_result', tool_use_id: `t-${n}-${k}`, content: 'ok '.repeat(4000) }], 2 * k + 2)).join('');
  }).join('');
  if (SCENES.includes('earlier')) { fs.mkdirSync(path.dirname(BUSY_FILE), { recursive: true }); fs.writeFileSync(BUSY_FILE, busyRecords(1, 700)); }
  // --session <file.jsonl> --left <ISO time>: a copy of that session, as it is for somebody who looked away then.
  const copied = arg('session', null), COPY = '5e551011-0000-4000-8000-00000000c0b1', copy = { file: path.join(path.dirname(DEEP_FILE), `${COPY}.jsonl`), before: [], after: [] };
  if (copied) {
    for (const row of fs.readFileSync(copied, 'utf8').split('\n').filter(Boolean)) (copy.after.length || (JSON.parse(row).timestamp || '') > arg('left', '') ? copy.after : copy.before).push(row);
    copy.write = (rows, shift) => fs.appendFileSync(copy.file, rows.map((row) => `${row.replace(/"timestamp":"(\d{4}-[^"]+Z)"/g, (_, at) => `"timestamp":"${new Date(Date.parse(at) + shift).toISOString()}"`).replaceAll(path.basename(copied, '.jsonl'), COPY)}\n`).join(''));
    copy.write(copy.before, Date.now() - Date.parse(arg('left', '')));
  }
  const claudeHome = path.join(tmp, 'claude-home');
  fs.mkdirSync(path.join(claudeHome, 'projects'), { recursive: true });
  const config = {
    paths: { projectsDir, cacheDir: path.join(tmp, 'cache'), tasksFile: path.join(tmp, 'tasks.json'), notesFile: path.join(tmp, 'notes.json'), boardsDir: path.join(tmp, 'boards'), projectIconsDir: path.join(tmp, 'project-icons') },
    profiles: PROFILES.map(([id, label, letter, color, textColor, provider, isDefault]) => ({
      id, label, letter, color, ...(textColor ? { textColor } : {}), provider, configHome: claudeHome, email: null, isDefault: Boolean(isDefault),
    })),
    setup: { completed: true, completedAt: null, appVersion: null },
  };
  if (SCENES.includes('commands') || SCENES.includes('front')) {
    config.workflows = [{ id: 'tools', label: 'Update the tools', command: '/update-tools', cwd: APP_DIR, provider: 'claude', profile: 'current', model: 'default', effort: 'default' }];
    const said = (text, times) => `${JSON.stringify({ display: text, timestamp: Date.now() - 60_000, sessionId: 'x' })}\n`.repeat(times);
    fs.mkdirSync(path.join(claudeHome, 'commands'), { recursive: true });
    fs.mkdirSync(path.join(claudeHome, 'skills', 'research'), { recursive: true });
    fs.writeFileSync(path.join(claudeHome, 'skills', 'research', 'SKILL.md'), '---\nname: research\ndescription: Look up how the best people do it, then apply it here. More words.\n---\n');
    const list = ['alpha', 'brief', 'handoff', 'log-session', 'orchestrate', 'pickup', 'publish', 'text'];
    for (const name of list) fs.writeFileSync(path.join(claudeHome, 'commands', `${name}.md`), 'x');
    fs.writeFileSync(path.join(claudeHome, 'history.jsonl'), said('/brief', 2) + said('now /pickup', 9) + said('/research this', 4));
    fs.writeFileSync(path.join(userData, 'shared-commands.json'), JSON.stringify({ version: 1, commands: list.map((name) => ({ name, description: `What ${name} does, in a few words` })) }));
  }
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify(config, null, 2));
  // Statusline tee samples, so the Plans panel shows real bars, including a nearly
  // full plan and a capped one.
  fs.mkdirSync(config.paths.cacheDir, { recursive: true });
  const fiveHours = (Date.now() + 5400_000) / 1000;
  const week = (Date.now() + 86400_000 * 4) / 1000;
  [[0, 44], [0, 100], [51, 51], [0, 99], [7, 56], [31, 60], [0, 71]].forEach(([fh, wk], i) => {
    fs.writeFileSync(path.join(config.paths.cacheDir, `usage-${PROFILES[i][0]}.json`), JSON.stringify({
      updated_at: new Date().toISOString(),
      account_email: null,
      rate_limits: { five_hour: { used_percentage: fh, resets_at: fiveHours }, seven_day: { used_percentage: wk, resets_at: week } },
      cost: { total_cost_usd: 1.25 },
    }));
  });

  const store = path.join(tmp, 'sessiond');
  fs.mkdirSync(store, { recursive: true });
  const socketPath = path.join(store, 'daemon.sock');
  const namespace = `harbor-look-drive-${process.pid}`;
  const daemon = spawn(guiNodeExec, [path.join(APP_DIR, 'src', 'daemon', 'daemon.js')], {
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HARBOR_SESSIOND_DIR: store, HARBOR_SESSIOND_SOCKET: socketPath, HARBOR_NO_DAEMON_START: '1', HARBOR_SESSIOND_PARENT_PID: String(process.pid), HARBOR_SESSIOND_JOB_NAMESPACE: namespace },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let daemonErr = '';
  daemon.stderr.on('data', (chunk) => { daemonErr += chunk; });
  for (const deadline = Date.now() + 15_000; ;) {
    try { const probe = new SessionClient({ socketPath }); const r = await probe.request('health'); probe.close(); if (r.ok) break; } catch { /* not yet */ }
    if (Date.now() > deadline) throw new Error(`isolated daemon never answered: ${daemonErr}`);
    await sleep(100);
  }

  const env = {
    ...process.env, HARBOR_E2E: '1', HARBOR_E2E_USER_DATA: userData, HARBOR_NO_DAEMON_START: '1', HARBOR_SESSIOND_DIR: store, HARBOR_SESSIOND_SOCKET: socketPath,
    HARBOR_SESSIOND_JOB_NAMESPACE: namespace, HARBOR_CONTEXT_DIR: path.join(tmp, 'context'), HARBOR_NO_ICON_GEN: '1', HARBOR_NO_USAGE_FETCH: '1', HARBOR_NO_TITLER: '1', HARBOR_NO_VOICE: '1',
    HARBOR_CLI_UPDATES_FILE: path.join(tmp, 'cli-updates.json'),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  // Nothing else may work while the pulse is measured: no real Codex, Cursor or Gemini history to read.
  if (SCENES.includes('pulse')) { const bare = path.join(tmp, 'home'); for (const part of ['Roaming', 'Local']) fs.mkdirSync(path.join(bare, 'AppData', part), { recursive: true }); Object.assign(env, { USERPROFILE: bare, HOME: bare, APPDATA: path.join(bare, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(bare, 'AppData', 'Local'), CODEX_HOME: path.join(bare, '.codex') }); }
  if (SCENES.includes('update')) {
    // The real checker answers from this file as if GitHub had: two newer versions of Harbor, and one of a CLI.
    const page = (version, lines) => ({ tag_name: `v${version}`, draft: false, prerelease: false, published_at: '2026-01-02T03:04:05Z', body: `## Download\n\n| Windows | file |\n\n## What's new\n\n${lines.map((l) => `- ${l}`).join('\n')}\n` });
    env.HARBOR_CLI_UPDATES_FIXTURE = path.join(tmp, 'updates.json');
    fs.writeFileSync(env.HARBOR_CLI_UPDATES_FIXTURE, JSON.stringify({ checkedAt: new Date(Date.now() - 240_000).toISOString(),
      harborReleases: [page('99.5.0', ['**A status light means the same thing everywhere.** Pulsing blue works, green waits for you, gold asks you something, and a grey ring is at rest.', '**Harbor starts in seconds.** The list of your sessions is kept in a small database.']), page('99.4.0', ['Fixed a message that was sent twice.'])],
      providers: { claude: { id: 'claude', label: 'Claude Code', installed: '2.1.1', latest: '2.1.1', dismissed: [], history: [], flags: [] } } }));
  }
  const askDir = path.join(tmp, 'asks');
  if (SCENES.includes('answers')) Object.assign(env, { HARBOR_ASK_DIR: askDir, HARBOR_E2E_ASK_OWN_ALL: '1' });
  const renderer = arg('renderer', null);
  if (renderer) env.VITE_DEV_SERVER_URL = require('node:url').pathToFileURL(path.resolve(renderer)).href;
  const antiThrottle = SCENES.includes('gpu') || SCENES.includes('pulse') ? ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'] : [];
  const child = spawn(ELECTRON, [APP_DIR, `--remote-debugging-port=${PORT}`, '--no-focus-steal', ...antiThrottle], {
    env, windowsHide: true, stdio: ['ignore', fs.openSync(path.join(OUT, 'electron.log'), 'w'), fs.openSync(path.join(OUT, 'electron.err.log'), 'w')],
  });

  let failure = '';
  const problems = [];
  try {
    let target = null;
    for (let i = 0; i < 720 && !target; i += 1) {
      await sleep(500);
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        target = list.find((item) => item.type === 'page' && !/devtools/.test(item.url));
      } catch { /* not listening yet */ }
    }
    if (!target) throw new Error('the isolated Harbor never exposed a page');
    const ws = await new Promise((resolve, reject) => {
      const socket = new WebSocket(target.webSocketDebuggerUrl);
      socket.addEventListener('open', () => resolve(socket));
      socket.addEventListener('error', reject);
    });
    const cdp = new Cdp(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await waitFor(cdp, 'typeof window.__setSidebarModelForTest === "function" && typeof window.__setRailModelForTest === "function"', 'the E2E model hooks', 90_000);
    await cdp.eval(PAGE_DRIVER(APP_DIR));
    step('harness installed');

    const show = async (count, size, opts = {}) => {
      await cdp.eval('window.__look.close()');
      await sleep(200);
      await cdp.eval(`window.__look.install(${count})`);
      await sleep(250);
      await cdp.eval(`window.__look.feed(${count}, ${JSON.stringify(opts)})`);
      await cdp.eval(`window.__look.open(${count})`);
      await cdp.size(size);
      await sleep(count > 2 ? 700 : 400);
      if (count) await waitFor(cdp, `document.querySelectorAll('.win2:not(.slot)').length === ${count}`, `${count} windows`, 20_000);
      await sleep(300);
    };
    const geometry = () => cdp.eval(`(() => {
      const out = [];
      for (const w of document.querySelectorAll('.win2:not(.slot)')) {
        const r = w.getBoundingClientRect();
        for (const name of ['.pj', '.ti', '.tile-close']) {
          const el = w.querySelector(name);
          if (!el) { out.push(name + ' missing'); continue; }
          const b = el.getBoundingClientRect();
          if (b.right > r.right + 0.5 || b.left < r.left - 0.5 || b.width <= 0) out.push(name + ' outside window ' + w.dataset.sessionId);
        }
        // No narrow tier may hide a window control or a header chip
        // (2026-11-10: the glass day's 300px tier hid +, copy id, >_, the effort
        // tag and the plan badge on a 12-cell grid, which nobody had asked
        // for). Every one that is rendered must be visible and inside the window.
        for (const el of w.querySelectorAll('.wh-ctl button, .wh .model .eff, .wh .model-acct, .wh .cache-chip')) {
          const b = el.getBoundingClientRect();
          const what = el.className.split(' ').find((c) => /tile-|tty|eff|model-acct|cache-chip/.test(c)) || el.className;
          if (b.width <= 0 || b.height <= 0) out.push(what + ' hidden in window ' + w.dataset.sessionId);
          else if (b.right > r.right + 0.5 || b.left < r.left - 0.5) out.push(what + ' outside window ' + w.dataset.sessionId);
        }
      }
      return out;
    })()`);

    if (SCENES.includes('windows')) {
      for (const sizeName of SIZES) {
        // 11 is Pat's real grid: eleven windows plus the New session cell, 4 by 3.
        for (const count of [0, 1, 2, 6, 11, 16]) {
          await show(count, SIZE_TABLE[sizeName]);
          for (const p of await geometry()) problems.push(`${sizeName}/${count}: ${p}`);
          await cdp.shot(`win-${sizeName}-${String(count).padStart(2, '0')}`);
        }
      }
    }
    if (SCENES.includes('gauges')) {
      // The title bar's gauges with this computer's own figures, all the way from main: nothing is put in here.
      await show(2, SIZE_TABLE.pat);
      const pct = (name) => cdp.eval(`Number(document.querySelector('.machine [data-gauge=${name}]')?.dataset.pct ?? NaN)`);
      await waitFor(cdp, "document.querySelectorAll('.machine [data-gauge]').length === 3", 'processor, RAM and commit', 20_000);
      await cdp.eval(`(() => { window.__moved = []; new MutationObserver((all) => { for (const m of all) window.__moved.push(Boolean((m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest('.machine'))); })
        .observe(document.querySelector('.titlebar'), { subtree: true, childList: true, characterData: true, attributes: true }); })()`);
      const seen = [];
      for (let i = 0; i < 6; i += 1) {
        await sleep(3000);
        const ram = (1 - os.freemem() / os.totalmem()) * 100;
        seen.push(`CPU ${await pct('CPU')} RAM ${await pct('RAM')} (Windows ${ram.toFixed(1)}) Commit ${await pct('Commit')}`);
        if (Math.abs(await pct('RAM') - ram) > 4) problems.push(`gauges: RAM is off, ${seen.at(-1)}`);
      }
      const moved = await cdp.eval('window.__moved');
      if (!moved.length) problems.push('gauges: no figure moved in 18 seconds');
      if (moved.includes(false)) problems.push('gauges: a figure drew more of the title bar than itself');
      step(seen.join(' | ') + ` ; ${moved.length} changes`);
      await cdp.shot('gauges-pat');
    }
    if (SCENES.includes('commands')) {
      const rows = () => cdp.eval("[...document.querySelectorAll('.commands-rows button span')].map((e) => e.innerText)");
      // A real press: the message box takes the focus back from a script's click while the cursor is in it.
      const openList = async () => {
        const at = await cdp.eval("(() => { const r = document.querySelector('.ubar .commands-trigger').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
        for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
        await sleep(400);
      };
      const acts = () => cdp.eval("[...document.querySelectorAll('.commands-acts button')].map((e) => e.innerText.trim())");
      const key = async (k) => { for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: { Enter: 13, ArrowUp: 38, Escape: 27 }[k] }); await sleep(250); };
      for (const [sizeName, size] of [['pat', SIZE_TABLE.pat], ['own', SIZE_TABLE.own]]) {
        await show(2, size);
        await waitFor(cdp, "document.querySelector('.ubar .commands-trigger') && true", 'the Commands button', 20_000);
        await sleep(600);
        await openList();
        const [names, now] = [await rows(), await acts()];
        step(names.join(' ') + ' | ' + now.join(', '));
        // The rest is in the order of this computer's own Codex history, which is real.
        if (names.slice(0, 3).join() !== '/pickup,/research,/brief') problems.push(`commands: not in the order of use, ${names}`);
        if (now.join() !== "Losing wifi,I'm back,Update the tools,Handoff and compact") problems.push(`commands: at once, ${now}`);
        await cdp.shot(`commands-${sizeName}`);
      }
      await cdp.send('Input.insertText', { text: 'wifi' });
      await sleep(300);
      await cdp.shot('commands-search');
      if ((await rows()).length || (await acts()).join() !== 'Losing wifi') problems.push('commands: the search does not reach what acts at once');
      await key('Enter');
      if (!await cdp.eval("Boolean(document.querySelector('.say-all'))")) problems.push('commands: Losing wifi did not open its panel');
      await cdp.eval("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
      await sleep(300);
      await openList();
      await key('Enter');
      const draft = await cdp.eval("document.querySelector('.ubar [contenteditable]').innerText.trim()");
      if (draft !== '/pickup') problems.push(`commands: Enter wrote "${draft}"`);
      await cdp.eval("document.querySelector('.ubar .attach').click()");
      await sleep(600);
      await cdp.shot('commands-plus');
      const plus = await cdp.eval("[...document.querySelectorAll('.plus-menu .plus-action')].map((el) => el.innerText.trim()).join()");
      step(plus);
      if (/wifi|back|Handoff|Update/.test(plus) || !/Add files or photos/.test(plus)) problems.push(`commands: the + menu holds ${plus}`);
    }
    if (SCENES.includes('front')) {
      const BOX = '.ubar [contenteditable]';
      const CODES = { Enter: 13, Home: 36, ArrowLeft: 37 };
      const key = async (k, modifiers = 0) => { for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: CODES[k], modifiers, ...(k === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) }); await sleep(150); };
      const type = async (words) => { for (const letter of words) { await cdp.send('Input.insertText', { text: letter }); await sleep(40); } await sleep(250); };
      const empty = async () => { await cdp.eval(`(() => { const el = document.querySelector('${BOX}'); el.focus(); document.execCommand('selectAll'); document.execCommand('delete'); })()`); await sleep(200); };
      const press = async (find) => { const at = await cdp.eval(`(() => { const r = (${find}).getBoundingClientRect(); return { x: r.left + Math.min(40, r.width / 2), y: r.top + r.height / 2 }; })()`); for (const t of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type: t, ...at, button: 'left', clickCount: 1 }); await sleep(300); };
      const look = () => cdp.eval(`(() => { const el = document.querySelector('${BOX}'); const s = getSelection(); const r = document.createRange(); r.selectNodeContents(el); if (s.anchorNode && el.contains(s.anchorNode)) r.setEnd(s.anchorNode, s.anchorOffset);
        return { text: el.innerText.replace(/\u00a0/g, ' ').trimEnd(), before: r.toString().replace(/\u00a0/g, ' '), rows: [...document.querySelectorAll('.slash-ac .slash-ac-name')].map((e) => e.innerText), purple: CSS.highlights.get('harbor-slash-ok')?.size || 0, red: CSS.highlights.get('harbor-slash-bad')?.size || 0 }; })()`);
      const want = (what, now, expected) => { step(`front, ${what}: ${JSON.stringify(now)}`); for (const [k, v] of Object.entries(expected)) if (JSON.stringify(now[k]) !== JSON.stringify(v)) problems.push(`front, ${what}: ${k} is ${JSON.stringify(now[k])}, not ${JSON.stringify(v)}`); };
      await show(2, SIZE_TABLE.own);
      await waitFor(cdp, "document.querySelector('.ubar .commands-trigger') && true", 'the Commands button', 20_000);
      await sleep(600);
      await empty();
      await type('/pi');
      want('in an empty box', await look(), { rows: ['/pickup'] });
      await key('Enter');
      want('in an empty box, Enter', await look(), { text: '/pickup', rows: [], purple: 1 });
      await empty();
      await type('be mindful of the other session');
      await key('Home');
      await type('/pi');
      want('in front of words', await look(), { rows: ['/pickup'], text: '/pibe mindful of the other session' });
      await cdp.shot('front-list');
      if (await cdp.eval("Boolean(document.querySelector('.slash-ac-row'))")) await press("document.querySelector('.slash-ac-row')");
      want('in front of words, a click', await look(), { text: '/pickup be mindful of the other session', before: '/pickup ', rows: [], purple: 1, red: 0 });
      await cdp.shot('front-chosen');
      await press(`document.querySelector('${BOX}')`);
      want('a click into a command that stands there', await look(), { rows: [] });
      await empty();
      await type('fix the list');
      await key('Home');
      await type('/br');
      await key('Enter');
      want('in front of words, Enter', await look(), { text: '/brief fix the list', before: '/brief ', rows: [] });
      await empty();
      await type('first');
      await key('Enter', 8);
      await type('second');
      await key('Home');
      await type('/pi');
      await key('Enter');
      want('on the second line', await look(), { text: 'first\n/pickup second', rows: [], purple: 1 });
      await empty();
    }
    if (SCENES.includes('browsers')) {
      // Real browsers without a window: three of one session, of which one is at work, one of a Codex session, and one
      // nobody in the list owns, with a port.
      const walk = path.join(tmp, 'walk.cjs');
      const titles = ['Checkout', 'A page with a long title that has to end before the site beside it does, whatever the size'];
      for (const title of titles) fs.writeFileSync(path.join(tmp, `${title.slice(0, 8).trim()}.html`), `<title>${title}</title>`);
      fs.writeFileSync(walk, `const busy = process.argv[2] === 'busy';
        require(${JSON.stringify(path.join(APP_DIR, 'node_modules', 'playwright-core'))}).chromium.launch({ headless: true, args: process.argv.slice(3) })
        .then(async (b) => { b.on('disconnected', () => process.exit(7)); let page;
          for (const title of ${JSON.stringify(titles)}) { page = await b.newPage(); await page.goto(${JSON.stringify(require('node:url').pathToFileURL(tmp).href)} + '/' + title.slice(0, 8).trim() + '.html'); }
          if (busy) setInterval(() => page.evaluate(() => 1).catch(() => {}), 400);
          console.log('up'); setTimeout(() => process.exit(0), 120000); });`);
      const started = ([session, ...args]) => new Promise((resolve, reject) => {
        const script = spawn(process.execPath, [walk, ...args], { cwd: tmp, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, CODEX_THREAD_ID: '', CLAUDE_CODE_SESSION_ID: '', HARBOR_E2E_USER_DATA: userData, ...session } });
        script.stdout.once('data', () => resolve(script));
        script.once('exit', () => reject(new Error('a test browser did not start')));
      });
      const scripts = [];
      const strangers = [];
      try {
        const one = { CLAUDE_CODE_SESSION_ID: 'look-03' };
        scripts.push(...await Promise.all([[one, 'busy'], [one, 'rest'], [one, 'rest'], [{ CODEX_THREAD_ID: 'look-08' }, 'rest'], [{}, 'rest', `--remote-debugging-port=${PORT + 7}`]].map(started)));
        const [atWork, second, third, codex] = scripts;
        // And one of somebody else, which this copy of Harbor must neither list nor close.
        const [stranger] = await Promise.all([[{ HARBOR_E2E_USER_DATA: '' }, 'rest']].map(started));
        strangers.push(stranger);
        const gone = () => scripts.filter((script) => script.exitCode !== null).length;
        const until = async (count, what) => { const from = Date.now(); while (gone() < count && Date.now() - from < 40_000) await sleep(100); step(`${what}: ${((Date.now() - from) / 1000).toFixed(1)} s`); if (gone() !== count) problems.push(`browsers: ${what}, ${gone()} of 5 ended and not ${count}`); };
        const row = (id) => `document.querySelector('[data-group="session:${id}"]')`;
        const press = (id) => cdp.eval(`document.querySelector('[data-close="${id}"]').click()`);
        const mine = () => cdp.eval("window.harbor.hiddenPrograms.look().then(({ items }) => items.filter((i) => i.script === 'walk.cjs').map((i) => ({ id: i.id, by: i.sessions[0], ago: (Date.now() - i.usedAt) / 1000 })).sort((a, b) => a.ago - b.ago))");
        await show(2, SIZE_TABLE.pat);
        await cdp.eval("document.querySelector('.machine').click()");
        await waitFor(cdp, `${row('look-03')} && ${row('look-08')} && true`, 'both sessions in the Computer card', 20_000);
        await sleep(5000);
        const said = await cdp.eval(`${row('look-03')}.innerText`);
        step(said.replace(/\s+/g, ' '));
        if (await cdp.eval(`${row('look-03')}.querySelectorAll('[data-browser]').length`) !== 3 || !/In use/.test(said)) problems.push(`browsers: the lines say "${said}"`);
        // The session's own sum, script and helpers of the browsers included.
        const [lineMB, rowMB] = await cdp.eval(`(() => { const sizes = [...${row('look-03')}.querySelectorAll('.use-size')].map((e) => parseFloat(e.innerText)); return [sizes.slice(1).reduce((a, b) => a + b, 0), sizes[0]]; })()`);
        if (!(rowMB > lineMB && rowMB < lineMB + 400)) problems.push(`browsers: the session says ${rowMB} MB and its browsers ${lineMB}`);
        for (const name of ['pat', 'max', 'wide']) { await cdp.size(SIZE_TABLE[name]); await sleep(400); await cdp.shot(`browsers-${name}`); }
        const list = await mine();
        step(list.map((item) => `${item.by || 'nobody'} ${item.ago.toFixed(1)} s`).join(', '));
        // Nothing below may be pressed while a browser of somebody else is on the list.
        const all = await cdp.eval('window.harbor.hiddenPrograms.look().then(({ items }) => items.length)');
        if (list.length !== 5 || all !== 5) throw new Error(`browsers: ${all} on the list, ${list.length} of ours, and not the five this drive started`);
        if (list[0].by !== 'look-03' || list[0].ago > 2 || list.slice(1).some((item) => item.ago < 5)) problems.push('browsers: when each was last used does not fit what was done');
        const pages = `[...document.querySelectorAll('.use-name button')].find((el) => el.innerText === '2 pages')`;
        await cdp.eval(`${pages}.click()`);
        await sleep(400);
        if (await cdp.eval("document.querySelectorAll('.hidden-program-pages li').length") !== 2) problems.push('browsers: the pages of an open browser are not listed');
        await cdp.shot('browsers-pages');
        // The card's clock an hour ahead: all five look unused. Main looks again and closes none.
        await cdp.eval("window.__now = Date.now; Date.now = () => window.__now() + 3600000");
        await waitFor(cdp, "document.querySelector('[data-close=idle]') && true", 'the line for unused browsers', 10_000);
        await cdp.shot('browsers-unused');
        await press('idle'); await sleep(500); await press('idle'); await sleep(2500);
        await until(0, 'a browser used a moment ago was closed as unused');
        await cdp.eval('Date.now = window.__now');
        // Only what has rested long enough goes, whatever else is named.
        const codexId = list.find((item) => item.by === 'look-08').id;
        const swept = await cdp.eval(`window.harbor.hiddenPrograms.stop(${JSON.stringify([list[0].id, codexId])}, 4000)`);
        await until(1, 'the sweep');
        if (swept.closed !== 1 || codex.exitCode !== 7) problems.push(`browsers: the sweep closed ${JSON.stringify(swept)}`);
        // One browser by its own button, in two presses.
        const oldest = list.filter((item) => item.by === 'look-03').at(-1).id;
        await press(oldest);
        await sleep(500);
        await cdp.shot('browsers-asks');
        await until(1, 'one press closed it');
        await press(oldest);
        await until(2, 'its own Close');
        if (atWork.exitCode !== null) problems.push('browsers: the one at work went, not the one named');
        // The rest of the session at once; the browser of nobody stays.
        await press('session:look-03'); await sleep(500); await press('session:look-03');
        await until(4, 'Close all');
        if ([atWork, second, third].some((script) => script.exitCode !== 7)) problems.push('browsers: Close all left one');
        await waitFor(cdp, `!${row('look-03')}`, 'the closed session to go', 10_000);
        await cdp.shot('browsers-closed');
        await cdp.eval("document.querySelector('.machine').click()");
        await sleep(400);
        if (await cdp.eval("Boolean(document.querySelector('.needs-panel'))")) problems.push('browsers: the mark did not close the card again');
        if (stranger.exitCode !== null) problems.push("browsers: somebody else's browser was closed");
      } finally { for (const script of [...scripts, ...strangers]) script.kill(); }
    }
    if (SCENES.includes('rail')) {
      const size = SIZE_TABLE.pat;
      await show(6, size);
      await cdp.eval("document.querySelector('.rail')?.style.setProperty('--rail-width', '278px')");
      await sleep(200);
      await cdp.shot('rail-pat-278');
      await cdp.eval("document.querySelector('.rail')?.style.setProperty('--rail-width', '420px')");
      await sleep(200);
      await cdp.shot('rail-pat-420');
      await cdp.eval("document.querySelector('.rail')?.style.removeProperty('--rail-width')");
      await cdp.eval("window.dispatchEvent(new CustomEvent('harbor-rail-toggle'))");
      await sleep(300);
      await cdp.shot('rail-hidden');
      await cdp.eval("window.dispatchEvent(new CustomEvent('harbor-rail-toggle'))");
      await sleep(300);
    }
    if (SCENES.includes('menus')) {
      for (const [sizeName, size] of [['pat', SIZE_TABLE.pat], ['mock', SIZE_TABLE.mock]]) {
        await show(2, size);
        const click = (sel) => cdp.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
        const esc = async () => { await cdp.eval("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));"); await sleep(250); };
        for (const [name, sel] of [['plus', '.ubar .attach'], ['cap', '.ubar .mswitch'], ['app', '.app-menu-btn'], ['plans', '.rm-now'], ['options', '.rail-options'], ['goes-to', 'button.ustat-title']]) {
          if (!await click(sel)) { problems.push(`${sizeName}: no ${sel}`); continue; }
          await sleep(700);
          await cdp.shot(`menu-${sizeName}-${name}`);
          await esc();
          await cdp.eval("for (const b of document.querySelectorAll('.menu-backdrop,.app-menu-backdrop')) b.click();");
          await sleep(200);
        }
        await click('.compose-format-toggle');
        await sleep(250);
        await cdp.shot(`composer-${sizeName}-format-open`);
        await click('.compose-format-toggle');
        await sleep(200);
      }
    }
    if (SCENES.includes('update')) {
      const text = (sel) => cdp.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent.trim() || ''`);
      const press = (sel) => cdp.eval(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].at(-1); if (!e) return false; e.click(); return true; })()`);
      for (const sizeName of ['pat', 'mock']) {
        await show(6, SIZE_TABLE[sizeName]);
        await waitFor(cdp, `/^Harbor 99\\.5\\.0 is out$/.test(document.querySelector('.updates-chip')?.textContent.trim() || '')`, 'the title bar names the new version', 20_000);
        await cdp.shot(`update-${sizeName}-bar`);
        await press('.updates-chip'); await sleep(400);
        await cdp.shot(`update-${sizeName}-menu`);
        await press('.upd-harbor .upd-notes-toggle'); await sleep(300);
        await cdp.shot(`update-${sizeName}-notes`);
        const seen = await cdp.eval(`(() => { const row = document.querySelector('.upd-harbor'), menu = document.querySelector('.updates-menu').getBoundingClientRect(), a = row.querySelector('a.upd-btn'), b = row.querySelector('button.upd-btn'); return { first: document.querySelector('.upd-row') === row, link: a.href, target: a.target, same: Math.abs(a.getBoundingClientRect().height - b.getBoundingClientRect().height), versions: [...row.querySelectorAll('.upd-section-title')].map((e) => e.textContent), lines: row.querySelectorAll('.upd-line').length, stars: /\\*\\*/.test(row.textContent), inside: menu.left >= 0 && menu.right <= innerWidth && menu.bottom <= innerHeight }; })()`);
        step(`update ${sizeName}: ${JSON.stringify(seen)}`);
        if (!seen.first || !/^https:\/\/github\.com\/[\w.-]+\/harbor\/releases\/tag\/v99\.5\.0$/.test(seen.link) || seen.target !== '_blank' || seen.same > 0.5 || seen.versions.join() !== '99.5.0,99.4.0' || seen.lines !== 3 || seen.stars || !seen.inside) problems.push(`update ${sizeName}: ${JSON.stringify(seen)}`);
        await press('.menu-backdrop'); await sleep(200);
      }
      await press('.updates-chip'); await sleep(300);
      await cdp.eval(`[...document.querySelectorAll('.upd-harbor button')].find((e) => /Skip/.test(e.textContent)).click()`);
      await waitFor(cdp, `!document.querySelector('.updates-chip')`, 'a skipped version leaves the title bar', 5000);
      const kept = JSON.parse(fs.readFileSync(path.join(tmp, 'harbor-release.json'), 'utf8'));
      if (kept.skipped.join() !== '99.5.0') problems.push(`skip was not kept: ${JSON.stringify(kept.skipped)}`);
      if (await cdp.eval(`document.querySelectorAll('.updates-menu').length`)) problems.push('the menu stayed open after the skip');
      step(`update: skipped, title bar says "${await text('.updates-chip')}"`);
    }
    if (SCENES.includes('states')) {
      const size = SIZE_TABLE.mock;
      await show(6, size, { header: { 0: { working: true, workingText: 'Running npm test' }, 1: { blocked: true }, 3: { processAlive: false, working: false, lastWriteMs: Date.now() - 3600000 } } });
      await cdp.eval("document.querySelector('.win2[data-session-id=\"look-01\"]').click();");
      await sleep(400);
      await cdp.shot('states-working-selected-stop');
      await cdp.eval("document.querySelector('.win2[data-session-id=\"look-02\"]').click();");
      await sleep(400);
      await cdp.shot('states-blocked-selected');
      await cdp.eval("document.querySelector('.win2[data-session-id=\"look-04\"]').click();");
      await sleep(400);
      await cdp.shot('states-dead-resume');
      await cdp.hover('.titlebar-btn-close');
      await cdp.shot('states-hover-close');
      await cdp.unhover();
      await cdp.hover('.rm-now');
      await cdp.hover('.sr');
      await cdp.shot('states-hover-row');
      await cdp.unhover();
    }
    if (SCENES.includes('lights')) {
      // Every state a session can be in, and the one of the four lights it must show, in the list and in its window alike.
      const HOUR = 3600_000, job = (kind, more = {}) => ({ outstanding: [{ id: 'j', kind, description: 'Job', startedMs: Date.now() - 300_000, blocking: true, status: 'running', ...more }] });
      const CASES = [
        ['running', 'its turn runs', {}, { working: true, workingText: 'Running npm test' }], ['blocked', 'a question', {}, { blocked: true }],
        ['running', 'waits for two helpers', { background: { outstanding: [...job('agent').outstanding, { ...job('agent').outstanding[0], id: 'k' }] } }], ['asleep', 'put to sleep', {}],
        ['ready', 'finished a while ago', {}], ['ready', 'only a server is left on', { background: job('command', { standing: true }) }],
        ['asleep', 'seen, quiet for three hours', { lastActiveMs: Date.now() - 3 * HOUR }, {}], ['ready unseen', 'finished, not looked at', { lastActiveMs: Date.now() }],
        ['asleep unseen', 'finished, then slept', { lastActiveMs: Date.now() }], ['running', 'waits for a test run', { background: job('command') }],
        ['ready', 'a call nobody hears of', { background: job('mcp', { startedMs: Date.now() - 6 * HOUR }) }], ['asleep', 'closed', { isLive: false, paneId: null, workspaceId: null }],
      ];
      const COLOR = { running: 'rgb(67, 127, 254)', blocked: 'rgb(255, 201, 60)', ready: 'rgb(36, 178, 124)', asleep: 'rgb(111, 115, 122)' };
      for (const sizeName of SIZES) {
        await cdp.eval('window.__look.close()'); await cdp.size(SIZE_TABLE[sizeName]);
        await cdp.eval(`(() => { const L = window.__look, more = ${JSON.stringify(CASES.map(([, , row], i) => ({ project: 'harbor', cwd: `C:/work/${i}`, ...row })))}, head = ${JSON.stringify(CASES.map(([want, , , header]) => header || (want.startsWith('asleep') ? { processAlive: false } : {})))}; L.push(L.model(12, more)); L.feed(12, { header: head }); L.open(12); return 1; })()`);
        await waitFor(cdp, `document.querySelectorAll('.win2:not(.slot)').length === 12`, '12 windows', 20_000);
        await cdp.eval(`document.querySelector('.win2[data-session-id="look-05"]').click(); if (/^Expand/.test(document.querySelector('.rail-collapse-all')?.title || '')) document.querySelector('.rail-collapse-all').click(); 1`);
        await sleep(700);
        const got = await cdp.eval(`(() => { const of = (el) => { if (!el) return null; const c = getComputedStyle(el); return c.backgroundColor === 'rgba(0, 0, 0, 0)' ? (/rgb\\([^)]*\\)/.exec(c.boxShadow) || [''])[0] + ' ring' : c.backgroundColor; };
          return Array.from({ length: 12 }, (_, i) => { const id = window.__look.sid(i), row = document.querySelector('.sr[data-session-id="' + id + '"]'); return { list: of(row?.querySelector('.sr-d')), window: of(document.querySelector('.win2[data-session-id="' + id + '"] .runstate-dot')), unseen: row?.classList.contains('unseen'), says: row?.querySelector('.sr-d')?.title }; }); })()`);
        CASES.forEach(([want, name], i) => {
          const [kind, unseen] = want.split(' '), color = COLOR[kind] + (kind === 'asleep' ? ' ring' : '');
          if (got[i].list !== color || got[i].unseen !== Boolean(unseen)) problems.push(`lights/${sizeName}: ${name}: the list shows ${JSON.stringify(got[i])}`);
          if (got[i].window !== color) problems.push(`lights/${sizeName}: ${name}: the window shows ${got[i].window}, not ${color}`);
          step(`${kind.padEnd(8)}${name.padEnd(30)}${got[i].says}`);
        });
        await cdp.shot(`lights-${sizeName}`);
      }
    }
    if (SCENES.includes('pulse')) {
      // What the pulse of the working dots costs, in the whole app: off and on by turns, 16 s each.
      const cpu = () => { const out = execSync(`powershell -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process -Filter 'ParentProcessId=${child.pid} or ProcessId=${child.pid}' | ForEach-Object { $_.ProcessId.ToString() + ' ' + ($_.KernelModeTime + $_.UserModeTime) + ' ' + ([regex]::Match($_.CommandLine, 'type=([a-z-]+)').Groups[1].Value) }"`, { windowsHide: true, encoding: 'utf8' }); return { at: Date.now(), of: Object.fromEntries(out.trim().split(/\r?\n/).map((l) => l.split(' ')).map(([, t, kind]) => [kind || 'main', Number(t) / 1e4]).filter(([kind]) => /^(main|renderer|gpu-process)$/.test(kind))) }; };
      // Test mode alone runs a frame loop for its lag report (startLagMonitor), which wakes the window at every refresh: 17 to 30% of a thread.
      await cdp.eval(`(() => { const ask = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (fn) => (/-\\s*16\\)/.test(String(fn)) ? 0 : ask(fn)); return 1; })()`);
      await cdp.size(SIZE_TABLE.pat);
      await cdp.eval(`(() => { const L = window.__look, more = Array.from({ length: 12 }, (_, i) => ({ project: 'harbor', cwd: 'C:/work/' + i, lastActiveMs: Date.now() - i * 1000 })); L.push(L.model(12, more)); L.feed(12, { header: Array.from({ length: 12 }, (_, i) => (i < 6 ? { working: true, workingText: 'Working' } : {})) }); L.open(12); return 1; })()`);
      await waitFor(cdp, `document.querySelectorAll('.win2:not(.slot)').length === 12`, '12 windows', 20_000); await sleep(8000);
      const rest = (hidden) => cdp.eval(`(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${hidden} }); document.dispatchEvent(new Event('visibilitychange')); return [...document.querySelectorAll('.sr-d.running, .runstate-running .runstate-dot, .needs-dot.working')].length; })()`);
      const seen = () => cdp.eval(`(async () => { const dots = [...document.querySelectorAll('.runstate-running .runstate-dot')], got = new Set(); let frames = 0, go = true; const f = () => { frames += 1; if (go) requestAnimationFrame(f); }; for (let i = 0; i < 90; i += 1) { got.add(dots.map((d) => d.style.opacity || '1').join()); await new Promise((r) => setTimeout(r, 40)); } go = false; return { values: got.size, inStep: [...got].every((v) => new Set(v.split(',')).size === 1), animations: document.getAnimations().length }; })()`);
      const runs = { off: [], on: [] };
      for (const mode of Array.from({ length: 12 }, (_, i) => (i % 4 === 0 || i % 4 === 3 ? 'off' : 'on'))) {
        const dots = await rest(mode === 'off'); await sleep(1500);
        const a = cpu(); await sleep(16_000); const b = cpu(); const sec = b.at - a.at;
        const share = Object.fromEntries(Object.keys(b.of).map((k) => [k, 100 * (b.of[k] - (a.of[k] ?? b.of[k])) / sec]));
        const all = Object.values(share).reduce((x, y) => x + y, 0); runs[mode].push([all, share.renderer + share['gpu-process']]);
        step(`pulse ${mode.padEnd(3)} ${dots} dots  all ${all.toFixed(1)}% of a thread (${Object.entries(share).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ')})`);
      }
      await rest(false); await sleep(300);
      const what = await seen(), middle = (mode, n) => { const s = runs[mode].map((r) => r[n]).sort((x, y) => x - y); return (s[2] + s[3]) / 2; };
      step(`pulse: ${JSON.stringify(what)}; costs ${(middle('on', 1) - middle('off', 1)).toFixed(1)}% of a thread in window and graphics (${middle('off', 1).toFixed(1)} to ${middle('on', 1).toFixed(1)}), ${(middle('on', 0) - middle('off', 0)).toFixed(1)}% with main; middle values`);
      if (what.values < 5 || !what.inStep || what.animations) problems.push(`the pulse does not run as it should: ${JSON.stringify(what)}`);
      await rest(true); await sleep(200);
      if (await cdp.eval(`[...document.querySelectorAll('.runstate-dot, .sr-d')].some((d) => d.style.opacity)`)) problems.push('a resting dot is not a full one');
    }
    const pointer = (type, box, more = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, ...more });
    const boxOf = (selector) => cdp.eval(`(() => { const r = ${selector}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, bottom: r.bottom }; })()`);
    if (SCENES.includes('quote')) {
      const tool = (label) => `document.querySelector('[data-try=line] .conv-tool[data-tool=${label.toLowerCase()}]')`;
      // A press with the pointer, on the way from the message to its line, so a button that is covered or gone fails.
      const press = async (label) => {
        const box = await boxOf(tool(label));
        await pointer('mouseMoved', box); await sleep(150);
        await pointer('mousePressed', box, { button: 'left', clickCount: 1 });
        await pointer('mouseReleased', box, { button: 'left', clickCount: 1 }); await sleep(400);
      };
      // Another window each time, so each starts with an empty message box.
      for (const [windows, name, at] of [[1, 'one', 0], [6, 'six', 1]]) {
        // The made-up conversations hold a prompt only in every third window, so this one gets its own.
        const talk = await cdp.eval(`JSON.parse(JSON.stringify(window.__look.blocks(${at})))`);
        talk.splice(-3, 0, { key: `quote-${name}-prompt`, kind: 'user', text: 'Which library should we open first?\n\n- it has to be **free** to use\n- small, one motion each', ts: new Date(Date.now() - 400000).toISOString(), turnMeta: { outputTokens: 7800, durationMs: 110000 } });
        await show(windows, SIZE_TABLE.max, { blocks: { [at]: talk } });
        const win = `.win2[data-session-id="look-0${at + 1}"] `;
        await cdp.eval(`document.querySelector(${JSON.stringify(win)}).click(); document.execCommand = (what) => {
          const event = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
          (getSelection().anchorNode.parentElement || document.body).dispatchEvent(event); window.__copied = event.clipboardData.getData('text/plain'); return what === 'copy'; }; 0`);
        await sleep(400);
        const quotes = () => cdp.eval("[...document.querySelectorAll('.ubar-input blockquote')].map((el) => el.innerText)");
        for (const message of ['.conv-user', '.conv-assistant']) {
          // The last one in the window, marked so the pointer finds exactly it.
          const words = await cdp.eval(`(() => { document.querySelectorAll('[data-try]').forEach((el) => { delete el.dataset.try; });
            const all = [...document.querySelectorAll(${JSON.stringify(win + message)})].filter((el) => el.textContent.trim()); const pick = all[all.length - 1]; if (!pick) return null;
            pick.dataset.try = 'message'; (${JSON.stringify(message)} === '.conv-user' ? pick.nextElementSibling : pick.querySelector('.conv-reply-foot')).dataset.try = 'line';
            return pick.querySelector('.conv-user-text')?.innerText || pick.innerText; })()`);
          if (!words) throw new Error(`no ${message} to point at`);
          // With the wheel, as a person does: a window puts itself back after any other scroll.
          const box = await boxOf(`document.querySelector(${JSON.stringify(`${win}.conv`)})`), line = await boxOf("document.querySelector('[data-try=line]')");
          if (line.top < box.top + 60 || line.bottom > box.bottom - 10) { await pointer('mouseWheel', box, { deltaX: 0, deltaY: line.y - box.y }); await sleep(600); }
          const seen = () => cdp.eval("[...document.querySelectorAll('[data-try=line] .conv-tool')].map((el) => el.dataset.tool + ' ' + getComputedStyle(el.parentElement).opacity).join(', ') + ', time ' + getComputedStyle(document.querySelector('[data-try=line] time')).opacity");
          const time = async () => (await boxOf("document.querySelector('[data-try=line] time')")).left;
          await cdp.unhover(); const rest = await seen(), before = await time();
          await cdp.hover('[data-try=line]'); await sleep(300); const pointed = await seen(), after = await time();
          await cdp.shot(`quote-${name}${message.replace('.conv', '')}`);
          const had = await quotes();
          await press('Copy'); const copied = await cdp.eval('window.__copied');
          await press('Quote'); const now = await quotes();
          const first = words.trim().split('\n')[0].slice(0, 30);
          const wrong = [rest !== 'copy 0, quote 0, time 1' && `at rest: ${rest}`, pointed !== 'copy 1, quote 1, time 0' && `pointed at: ${pointed}`, before !== after && `the time moved ${before} to ${after}`,
            !copied?.includes(first) && `copied: ${copied}`, /Copy|Quote/.test(copied || '') && 'its own buttons were copied',
            (now.length !== had.length + 1 || !now.at(-1).includes(first)) && `quotes in the message box: ${JSON.stringify(now)}`].filter(Boolean);
          if (wrong.length) throw new Error(`${name} ${message}: ${wrong.join('; ')}`);
          step(`quote ok: ${name} ${message} copied ${JSON.stringify(copied)}`);
        }
        await cdp.shot(`quote-${name}-draft`);
      }
    }
    if (SCENES.includes('quote')) {
      // The buttons take no room: in no window, however narrow, may they move anything of the conversation
      // (measured against the same one without them), lie on any words but the time they replace, or leave the window.
      const room = async (label, size, count) => {
        const talk = await cdp.eval('JSON.parse(JSON.stringify(window.__look.blocks(2)))');
        talk.splice(3, 0, { key: 'bare-prompt', kind: 'user', text: 'A prompt that came without a time' });
        await show(count, size, { blocks: { 0: talk } });
        const found = await cdp.eval(`(() => { const out = []; const near = (n) => Math.round(n * 10) / 10;
          const parts = [...document.querySelectorAll('.win2 .conv-body > *, .win2 .conv-turn-meta > :not(.conv-tools)')].filter((el) => el.offsetParent && !el.matches('.conv-turn-meta'));
          const read = () => parts.map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(near).join(' '); });
          const having = read(); const off = document.createElement('style'); off.textContent = '.conv-tools, .conv-turn-meta.bare { display: none !important; }'; document.head.append(off);
          const without = read(); off.remove(); having.forEach((h, i) => { if (h !== without[i]) out.push(parts[i].className + ' moved: ' + h + ' instead of ' + without[i]); });
          const tools = [...document.querySelectorAll('.win2 .conv-tools')].filter((el) => el.offsetParent);
          const words = new Map(); for (const body of document.querySelectorAll('.win2 .conv-body')) { const rects = [], walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); let n;
            while ((n = walk.nextNode())) { if (!n.data.trim() || n.parentElement.closest('.conv-reply-foot, .conv-turn-meta, .turn-clock')) continue; const range = document.createRange(); range.selectNodeContents(n); for (const q of range.getClientRects()) if (q.width) rects.push([q, n.data.trim().slice(-30)]); } words.set(body, rects); }
          for (const el of tools) { const win = el.closest('.conv').getBoundingClientRect(); const mine = [...el.children].map((b) => b.getBoundingClientRect());
            const l = Math.min(...mine.map((r) => r.left)), r = Math.max(...mine.map((q) => q.right)), t = Math.min(...mine.map((q) => q.top)), b = Math.max(...mine.map((q) => q.bottom));
            if (l < win.left || r > win.right) out.push('buttons outside their window: ' + [l, r, win.left, win.right].map(near).join(' '));
            for (const [q, said] of words.get(el.closest('.conv-body'))) if (q.left < r - 0.5 && q.right > l + 0.5 && q.top < b - 3 && q.bottom > t + 3) out.push('buttons on the words ' + said); }
          return { prompts: tools.length, out }; })()`);
        step(`quote room: ${label}/${count}: ${found.prompts} prompts, ${found.out.length} faults ${found.out[0] || ''}`);
        if (!found.prompts) problems.push(`${label}/${count}: no prompt to measure`);
        for (const line of found.out) problems.push(`${label}/${count}: ${line}`);
      };
      for (const sizeName of SIZES) for (const count of [1, 2, 6, 11, 16]) await room(sizeName, SIZE_TABLE[sizeName], count);
      // How a message ends (2026-12-28): its time stands under it, whatever the last line is and however long: under what
      // the agent wrote at the words' left edge, under the person's own at one distance from the bubble's right edge.
      // A short command keeps clear of its Copy button.
      const ends = async (label, size, count) => {
        const picture = await cdp.eval("(() => { const c = document.createElement('canvas'); c.width = 900; c.height = 500; const x = c.getContext('2d'); x.fillStyle = '#37649e'; x.fillRect(0, 0, 900, 500); return c.toDataURL('image/png'); })()");
        const ts = new Date(Date.now() - 400000).toISOString(), talk = [], add = (kind, text, more) => talk.push({ key: `end-${talk.length}`, kind, text, ts, ...more });
        const line = 'one line after another until the time has no more room beside it and has to go below';
        for (let n = 4; n <= line.length; n += 5) for (const kind of ['assistant', 'user']) { add(kind, `Two things:\n\n- short\n- ${line.slice(0, n).trim()}`); add(kind, line.slice(0, n).trim()); }
        for (const kind of ['assistant', 'user']) add(kind, 'Run:\n\n```bash\nnpm run build\n```');
        add('assistant', '', { images: [{ dataUri: picture, mediaType: 'image/png' }] });
        // A finished answer: what it took runs on from its time, on one line.
        add('user', 'go', { turnMeta: { outputTokens: 123000, durationMs: 2385000 } }); add('action', '', { verb: 'Edit', chip: 'a.js', status: 'ok', changes: [{ path: 'C:/x/a.js', added: 1, removed: 0 }] }); add('assistant', 'All of it is done.');
        await show(count, size, { blocks: { 0: talk } });
        const found = await cdp.eval(`(async () => { const out = [], body = document.querySelector('.win2[data-session-id="look-01"] .conv-body');
          await Promise.all([...body.querySelectorAll('.conv-img')].map((i) => i.decode().catch(() => {})));
          const words = (root) => { const rects = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n;
            while ((n = walk.nextNode())) { if (!n.data.trim() || n.parentElement.closest('.conv-reply-foot, .conv-turn-meta, .md-code-copy, .turn-clock')) continue; const range = document.createRange(); range.selectNodeContents(n); for (const q of range.getClientRects()) if (q.width) rects.push([q, n.data.trim().slice(-30)]); } return rects; };
          const on = (r, list, what) => { for (const [q, said] of list) if (q.left < r.right - 0.5 && q.right > r.left + 0.5 && q.top < r.bottom - 3 && q.bottom > r.top + 3) out.push(what + ' on the words ' + said); };
          const all = words(body), times = [...body.querySelectorAll('.conv-time')]; for (const t of times) on(t.getBoundingClientRect(), all, 'time');
          for (const b of body.querySelectorAll('.md-code-copy')) { const pre = b.parentElement.querySelector('.md-code'); if (pre.scrollWidth <= pre.clientWidth) on(b.getBoundingClientRect(), words(pre), 'Copy'); }
          for (const t of times) { const r = t.getBoundingClientRect(), reply = t.closest('.conv-assistant'), over = reply || t.closest('.conv-turn-meta').previousElementSibling, m = over.getBoundingClientRect();
            const inset = reply ? r.left - m.left - parseFloat(getComputedStyle(over).paddingLeft) : m.right - r.right - 16; if (Math.abs(inset) > 0.6) out.push('a time is ' + inset.toFixed(1) + ' px off its edge, under ' + over.innerText.trim().slice(-30));
            const words = reply ? reply.querySelector('.conv-reply-foot').previousElementSibling.getBoundingClientRect().bottom : m.bottom; if (r.top < words - 0.5 || r.top > words + 9) out.push('a time is ' + (r.top - words).toFixed(1) + ' px below its message, not right under it'); }
          const took = body.querySelector('.turn-work.timed'), its = took?.previousElementSibling.querySelector('.conv-time').getBoundingClientRect(), first = took?.querySelector('[data-part]').getBoundingClientRect();
          if (!took) out.push('no line under the finished answer'); else if (took.querySelector('.turn-clock').offsetWidth && (Math.abs((first.top + first.bottom - its.top - its.bottom) / 2) > 0.6 || first.left < its.right + 4 || first.left > its.right + 14)) out.push('what it took stands ' + (first.left - its.right).toFixed(1) + ' px after its time and not on its line');
          return { times: times.length, out }; })()`);
        step(`message ends: ${label}/${count}: ${found.times} times, ${found.out.length} faults ${found.out[0] || ''}`);
        if (found.times < 60) problems.push(`${label}/${count}: only ${found.times} times to measure`);
        for (const line of found.out) problems.push(`${label}/${count}: ${line}`);
      };
      for (const sizeName of SIZES) for (const count of [1, 2, 6, 11, 16]) await ends(sizeName, SIZE_TABLE[sizeName], count);
      const near = async (name, prompt) => {
        const box = await boxOf(`document.querySelector('.win2[data-session-id="look-01"] .conv')`), at = await boxOf(prompt);
        await pointer('mouseWheel', box, { deltaX: 0, deltaY: at.y - box.y }); await sleep(600);
        await pointer('mouseMoved', await boxOf(prompt)); await sleep(300); await cdp.shot(name); await cdp.unhover();
      };
      for (const sizeName of SIZES) for (const count of [6, 16]) { await show(count, SIZE_TABLE[sizeName], { blocks: { 0: await cdp.eval('window.__look.blocks(2)') } }); await near(`quote-${sizeName}-${count}`, "document.querySelector('.win2[data-session-id=\"look-01\"] .conv-turn-meta')"); }
      await cdp.eval("document.documentElement.dataset.harborTheme = 'reading'; 0");
      for (const count of [16, 6, 1]) await room(`${SIZES[0]} reading`, SIZE_TABLE[SIZES[0]], count);
      await near('quote-reading-bare', "[...document.querySelectorAll('.win2[data-session-id=\"look-01\"] .conv-user')].find((el) => /without a time/.test(el.innerText)).nextElementSibling.firstElementChild");
      await cdp.eval('delete document.documentElement.dataset.harborTheme; 0');
    }
    if (SCENES.includes('earlier')) {
      // A window at its latest message reads back a screenful by itself, once, and stands still from then on (2027-01-02).
      const busy = `.win2[data-session-id="${BUSY}"]`, ask = (js) => cdp.eval(`(() => { const win = document.querySelector('${busy}'), node = win?.querySelector('.conv'); if (!node) return null; ${js} })()`);
      const part = 'const part = (el) => Number(/Part ([0-9]+) /.exec(el.innerText)?.[1]);';
      await cdp.eval('window.__look.close()'); await sleep(200);
      await cdp.eval(`(() => { const m = window.__look.model(2); const rows = m.projects.flatMap((p) => p.sessions); rows[0].id = '${BUSY}'; rows[0].cwd = ${JSON.stringify(APP_DIR.replace(/\\/g, '/'))}; window.__look.push(m); return true; })()`); await sleep(300);
      await cdp.size(SIZE_TABLE.max); await cdp.eval(`window.__harborOpenSession('${BUSY}'); 0`);
      await waitFor(cdp, `/Part 700 /.test(document.querySelector('${busy}')?.innerText || '')`, 'the session of steps');
      // Every change of what stands there, as somebody watching sees it.
      await ask(`window.__seen = []; const note = () => { const n = node.querySelectorAll('.conv-assistant, .conv-act-group').length, b = node.querySelector('.conv-earlier button')?.innerText || '', last = window.__seen.at(-1); if (!last || last.n !== n || last.b !== b) window.__seen.push({ n, b }); }; note(); new MutationObserver(note).observe(node, { subtree: true, childList: true, characterData: true }); return 1;`);
      const watch = async (name, ms) => {
        await sleep(ms);
        const all = await cdp.eval('(() => { const all = window.__seen.slice(); window.__seen.splice(0, window.__seen.length - 1); return all; })()');
        const drops = all.filter((one, i) => i && one.n < all[i - 1].n).length;
        step(`earlier: ${name}: ${all.length - 1} changes, lines ${all.map((one) => one.n).join(' ').slice(0, 160)}; dropped ${drops} times`);
        return { all, drops, now: all.at(-1), still: all.length === 1, ends: await ask('return node.scrollHeight - node.scrollTop - node.clientHeight < 2;') };
      };
      const first = await watch('opened', 8000); await cdp.shot('earlier-opened');
      if (first.all.length > 10) problems.push(`earlier: the window changed ${first.all.length - 1} times in 8 seconds by itself`);
      if (first.drops) problems.push(`earlier: what was read back was dropped ${first.drops} times while nobody touched the window`);
      if (first.all.some((one) => /Reading/.test(one.b))) problems.push('earlier: the window says Reading although nobody asked for anything');
      if (!first.ends) problems.push('earlier: the window left its latest message');
      if (!(await watch('left alone', 3000)).still) problems.push('earlier: the window still reads back after it was filled');
      const raw = await cdp.eval(`[...document.querySelectorAll('button')].filter((b) => b.getClientRects().length && /outset/.test(getComputedStyle(b).borderTopStyle)).map((b) => (b.className || b.parentElement.className) + ': ' + b.innerText.slice(0, 40))`);
      if (raw.length) problems.push(`earlier: buttons without a style of their own: ${raw.join(' | ')}`);
      // New work arrives for a long time: 24 messages, 1,920 steps.
      for (let n = 701; n < 725; n += 4) { fs.appendFileSync(BUSY_FILE, busyRecords(n, 4)); await sleep(450); }
      await waitFor(cdp, `/Part 724 /.test(document.querySelector('${busy}')?.innerText || '')`, 'the new work');
      const grown = await watch('24 new messages', 4000); if (!grown.ends) problems.push('earlier: the window left its latest message while work arrived'); await cdp.shot('earlier-grown');
      if (grown.now.n < first.now.n - 4) problems.push(`earlier: ${grown.now.n} lines stand after the new work, ${first.now.n} before`);
      if (!(await watch('left alone again', 3000)).still) problems.push('earlier: the window still reads back after the new work');
      const below = await ask(`${part} const b = node.querySelector('.conv-earlier'); return [...node.querySelectorAll('.conv-assistant')].filter((el) => !b || (b.compareDocumentPosition(el) & 4)).map(part);`);
      if (below.some((n, i) => i && n !== below[i - 1] + 1)) problems.push(`earlier: below the button a message is missing or twice: ${below.join(' ')}`);
      // Scrolling up simply continues.
      const before = (await cdp.eval('window.__seen.at(-1)')).n;
      for (let i = 0; i < 10; i += 1) { await pointer('mouseWheel', await boxOf(`document.querySelector('${busy} .conv')`), { deltaX: 0, deltaY: -6000 }); await sleep(600); }
      const up = await watch('scrolled up', 1000); await cdp.shot('earlier-scrolled'); if (up.now.n <= before) problems.push('earlier: scrolling up read nothing back');
      // Four pages come by themselves; past that the button waits, drawn like the rest of the window.
      const button = await ask("const b = node.querySelector('.conv-earlier button'); if (!b) return null; const c = getComputedStyle(b), r = b.getBoundingClientRect(), v = node.getBoundingClientRect(); return { words: b.innerText, flat: c.backgroundColor === 'rgba(0, 0, 0, 0)' && c.borderTopWidth === '0px', seen: r.top >= v.top && r.bottom <= v.bottom };");
      step(`earlier: the button: ${JSON.stringify(button)}`);
      if (!button?.flat || !button.seen || button.words !== 'Show earlier messages') problems.push(`earlier: the button after four pages is ${JSON.stringify(button)}`);
      const jump = `document.querySelector('${busy} .conv-jump:not(.conv-jump-since)')`;
      if (await cdp.eval(`Boolean(${jump})`)) { await cdp.eval(`${jump}.click()`); await sleep(500); } else problems.push('earlier: no way back to the latest message');
      await watch('back at the latest', 4000); const end = await watch('left alone at the end', 3000); if (!end.ends || !end.still) problems.push('earlier: the window does not stand still after the way back');
    }
    if (SCENES.includes('since')) {
      // Looking takes the keyboard too. A hidden window never really has it, so the page is told, the way it
      // hears it from Windows: the answer of hasFocus and the event.
      const keyboard = async (on) => { await cdp.eval(`document.hasFocus = () => ${on}; window.dispatchEvent(new Event('${on ? 'focus' : 'blur'}')); 0`); await sleep(250); };
      const look = (id = 'look-01') => cdp.eval(`(() => { const win = document.querySelector('.win2[data-session-id="${id}"]'), node = win.querySelector('.conv'), view = node.getBoundingClientRect();
        const line = win.querySelector('.conv-since'), at = line?.getBoundingClientRect(); const pills = [...win.querySelectorAll('.conv-jump')].map((el) => ({ el, r: el.getBoundingClientRect() }));
        return { line: !at ? 'none' : at.bottom <= view.top ? 'above' : at.top >= view.bottom ? 'below' : 'seen', from: at ? Math.round(at.top - view.top) : null, first: line?.nextElementSibling?.innerText.slice(0, 8) || '',
          pills: pills.map(({ el }) => el.getAttribute('aria-label')), words: pills.map(({ el }) => el.innerText.trim()), end: node.scrollHeight - node.scrollTop - node.clientHeight < 2, selected: win.matches('.sel'),
          latest: Math.round(pills.find(({ el }) => !el.matches('.conv-jump-since'))?.r.right ?? 0), out: pills.some(({ r }) => r.left < view.left || r.right > view.right || r.bottom > view.bottom + 1), over: pills.length === 2 && pills[0].r.right > pills[1].r.left }; })()`);
      const want = (name, got, wish) => { for (const [key, value] of Object.entries(wish)) if (JSON.stringify(got[key]) !== JSON.stringify(value)) problems.push(`${name}: ${key} is ${JSON.stringify(got[key])}, not ${JSON.stringify(value)}`); if (got.out || got.over) problems.push(`${name}: a button is ${got.out ? 'outside its window' : 'on the other one'}`); return got; };
      const click = async (selector) => { if (!await cdp.eval(`Boolean(document.querySelector('${selector}'))`)) { problems.push(`nothing to press: ${selector}`); return; } const box = await boxOf(`document.querySelector('${selector}')`); await pointer('mouseMoved', box); for (const type of ['mousePressed', 'mouseReleased']) await pointer(type, box, { button: 'left', clickCount: 1 }); await sleep(400); };
      const one = '.win2[data-session-id="look-01"]', mine = `${one} .wh .ti`, pill = `${one} .conv-jump-since`, latest = `${one} .conv-jump:not(.conv-jump-since)`, jump = 'Jump to new since you looked', end = 'Jump to latest';
      const say = async (id, n) => { await cdp.eval(`(() => { const now = window.__talk || (window.__talk = window.__look.blocks(0)); for (let i = 1; i <= ${n}; i += 1) now.push({ key: '${id}-' + i, kind: 'assistant', ts: new Date().toISOString(), text: '${id} ' + i + ' is done. The filter now keeps what each person chose, and the list opens where it was left. The checks passed on both sizes, and the two slow queries are gone.' });
        window.__setTranscriptForTest('look-01', { blocks: [...now], header: window.__look.header(0) }); return now.length; })()`); await sleep(250); };
      await keyboard(true);
      for (const sizeName of SIZES) for (const count of sizeName === 'pat' || sizeName === 'max' ? [2, 6, 11, 16] : [6, 16]) {
        const name = `since-${sizeName}-${count}`;
        const leave = async () => { await click('.win2[data-session-id="look-02"] .wh .ti'); if (!(await look('look-02')).selected) problems.push(`${name}: the other window was not selected`); };
        const wheel = async (dy) => { await pointer('mouseWheel', await boxOf(`document.querySelector('${one} .conv')`), { deltaX: 0, deltaY: dy }); await sleep(500); };
        await cdp.eval('window.__talk = null; 0'); await show(count, SIZE_TABLE[sizeName]);
        await cdp.eval("window.dispatchEvent(new CustomEvent('harbor-conv-follow', { detail: { sessionId: 'look-01' } })); 0");
        await click(mine); await say('Watched', 16);
        want(`${name} watching`, await look(), { pills: [], end: true });
        await leave(); await say('Missed', 24);
        // At the small size 11 windows leave a conversation a few pixels: nothing fits, so nothing is offered.
        if (await cdp.eval(`document.querySelector('${one} .conv').clientHeight`) < 48) { want(`${name} sliver`, await look(), { pills: [] }); step(`since: ${name}: no room, none offered`); continue; }
        // The window was never clicked: the line and its button stand there by themselves, and one press is enough.
        want(`${name} from the side`, await look(), { line: 'above', first: 'Missed 1', pills: [jump], end: true, selected: false }); await cdp.shot(name);
        await click(pill);
        const there = want(`${name} pressed`, await look(), { line: 'seen', first: 'Missed 1', pills: [end], selected: true }); await cdp.shot(`${name}-there`);
        if (there.from < 0 || there.from > 40) problems.push(`${name} pressed: the line stands ${there.from}px from the top`);
        await click(latest); want(`${name} at the end again`, await look(), { pills: [], end: true });
        // Selected all along, with another program in front.
        await keyboard(false); await say('Playing', 24);
        want(`${name} while away`, await look(), { line: 'above', first: 'Playing ', pills: [jump], end: true, selected: true });
        await keyboard(true); want(`${name} back`, await look(), { line: 'above', pills: [jump] });
        await keyboard(false); await keyboard(true); want(`${name} back twice`, await look(), { line: 'above', first: 'Playing ', pills: [jump] });
        // Scrolled a little: both stand side by side, and Latest is where it is without the other.
        await wheel(-Math.max(260, await cdp.eval(`document.querySelector('${one} .conv').clientHeight`) * 0.7));
        const both = want(`${name} both`, await look(), { line: 'above', pills: [jump, end] }); await cdp.shot(`${name}-both`);
        if (both.latest !== there.latest) problems.push(`${name}: Latest moved from ${there.latest} to ${both.latest}`);
        await click(pill); want(`${name} pressed again`, await look(), { line: 'seen', pills: [end] });
        // Left while reading further up: the new part is below, and the arrow says so.
        await wheel(-30000); await leave(); await say('Later', 5);
        const below = await look(); want(`${name} below`, below, { line: 'below', first: 'Later 1 ' }); if (!below.pills.includes(jump) || below.pills.length !== 2) problems.push(`${name} below: ${below.pills}`);
        await cdp.shot(`${name}-below`); await click(pill); want(`${name} pressed below`, await look(), { line: 'seen', selected: true });
        step(`since: ${name}: ${both.words.join(' | ')}`);
      }
      // More arrived than a window holds: a real session file, 500 messages while the person was elsewhere.
      const deep = `.win2[data-session-id="${DEEP}"]`;
      await cdp.eval('window.__look.close()'); await sleep(200);
      await cdp.eval(`(() => { const m = window.__look.model(2); const rows = m.projects.flatMap((p) => p.sessions); rows[0].id = '${DEEP}'; rows[0].cwd = ${JSON.stringify(APP_DIR.replace(/\\/g, '/'))}; window.__look.push(m); return true; })()`); await sleep(300);
      await cdp.eval(`window.__harborOpenSession('look-02'); window.__harborOpenSession('${DEEP}'); 0`); await cdp.size(SIZE_TABLE.max);
      await waitFor(cdp, `/Early 30/.test(document.querySelector('${deep}')?.innerText || '')`, 'the real session');
      await click('.win2[data-session-id="look-02"] .wh .ti');
      fs.appendFileSync(DEEP_FILE, deepRecords('New', 500, Date.now()));
      await waitFor(cdp, `/New 500 /.test(document.querySelector('${deep}')?.innerText || '')`, 'the 500 new messages');
      await sleep(600); const loaded = await cdp.eval(`document.querySelectorAll('${deep} .conv-assistant').length`);
      want('500 new', await look(DEEP), { line: 'above', pills: [jump], end: true });
      if (loaded >= 500) problems.push(`the window held all ${loaded} messages, so nothing was read back`);
      const started = Date.now(); await click(`${deep} .conv-jump-since`);
      await waitFor(cdp, `(() => { const line = document.querySelector('${deep} .conv-since'); return /^New 1 /.test(line?.nextElementSibling?.innerText || ''); })()`, 'the first of the 500', 20_000).catch((error) => problems.push(error.message));
      const took = Date.now() - started; await sleep(400);
      want('500 new, pressed', await look(DEEP), { line: 'seen', pills: [end] }); await cdp.shot('since-500-there');
      await click(`${deep} .conv-jump:not(.conv-jump-since)`); await sleep(400);
      want('500 new, back at the end', await look(DEEP), { pills: [], end: true });
      const after = await cdp.eval(`document.querySelectorAll('${deep} .conv-assistant').length`);
      if (after > loaded + 5) problems.push(`${after} messages stayed loaded after the way back, ${loaded} before`);
      step(`since: 500 new messages, ${loaded} loaded, the first one reached in ${took} ms, ${after} loaded afterwards`);
      if (copied) {
        const real = `.win2[data-session-id="${COPY}"]`, size = SIZE_TABLE[SIZES[0]];
        await cdp.eval('window.__look.close()'); await sleep(200);
        await cdp.eval(`(() => { const m = window.__look.model(6); const rows = m.projects.flatMap((p) => p.sessions); rows[0].id = '${COPY}'; window.__look.push(m); window.__look.feed(6); return true; })()`); await sleep(300);
        await cdp.eval(`for (const id of ['${COPY}', 'look-02', 'look-03', 'look-04', 'look-05', 'look-06']) window.__harborOpenSession(id); 0`); await cdp.size(size);
        await waitFor(cdp, `document.querySelectorAll('${real} .conv-body > *').length > 5`, 'the copied session'); await sleep(500);
        await click(`${real} .wh .ti`); await click('.win2[data-session-id="look-02"] .wh .ti');
        copy.write(copy.after, Date.now() + 1000 - Date.parse(arg('left', ''))); await sleep(3000);
        const seen = await look(COPY); step(`since: the copied session, ${copy.after.length} records later: ${JSON.stringify(seen)}`); await cdp.shot('since-copy');
        await click(`${real} .conv-jump-since`); await sleep(1500); step(`since: pressed: ${JSON.stringify(await look(COPY))}`); await cdp.shot('since-copy-there');
      }
      await cdp.eval('delete document.hasFocus; 0');
    }
    if (SCENES.includes('answers')) {
      // A session that waits (2026-12-28): its window has the gold edge and says so in its header, and every way to answer
      // is in sight without another press, however long the question and however small the window. One window of each kind.
      const short = { question: 'Which price line should the page show?', header: 'Price', multiSelect: false, options: [{ index: 0, label: 'With the price' }, { index: 1, label: 'Without it' }] };
      const long = { question: 'To record the demos by themselves and keep what was said, two of the tools need new permissions. The first one would be able to change the settings of a meeting, which is how it switches the recording on. The second one would be able to read what was said in the meetings of one person. Both would be limited to that one account, and both can be taken back at any time. Should these be turned on?', header: 'Permissions', multiSelect: false,
        options: [{ index: 0, label: 'Yes, both (Recommended)', description: 'The demos record by themselves, and the text is there the next morning. Guests are told so on the page and in the invitation.' }, { index: 1, label: 'Recording only', description: 'The demos record by themselves and nothing else is kept.' }, { index: 2, label: 'Neither', description: 'Somebody presses Record.' }] };
      const asks = [['look-01', [long]], ['look-02', [short]], ['look-03', [short, long]]].map(([sessionId, questions]) => ({ id: `ask-${sessionId}`, sessionId, kind: 'ask', answered: false, questions }));
      asks.push({ id: 'ask-look-04', sessionId: 'look-04', kind: 'permission', answered: false, prompt: { toolName: 'Edit', displayTool: 'Edit file', persistent: { label: 'Yes, and allow edits this session' }, toolInput: { file_path: 'src/list.js', old_string: 'send(next);', new_string: 'send(delta);' } } });
      const sizes = { user: { width: 1870, height: 1116, scale: 1.369 }, ...Object.fromEntries(SIZES.filter((name) => name !== 'pat').map((name) => [name, SIZE_TABLE[name]])) };
      for (const [name, size] of Object.entries(sizes)) for (const count of [1, 2, 6, 11, 16]) {
        const open = asks.slice(0, count);
        await show(count, size, { header: Object.fromEntries(open.map((_, i) => [i, { blocked: true }])) });
        await cdp.eval(`window.__setAsksForTest(${JSON.stringify(open)})`); await sleep(400);
        const found = await cdp.eval(`(() => { const out = [], gold = getComputedStyle(document.documentElement).getPropertyValue('--wait-rgb').trim().split(' ').join(', '); const all = [...document.querySelectorAll('.win2.needs-you')];
          for (const w of all) { const say = (t) => out.push(w.dataset.sessionId + ' ' + t), W = w.getBoundingClientRect(), verb = w.querySelector('.runstate-verb'), line = w.querySelector('.wh-meta').getBoundingClientRect(), card = w.querySelector('.ask, .prompt-form');
            if (!getComputedStyle(w).borderTopColor.includes(gold)) say('has no gold edge');
            if (!verb || verb.scrollWidth > verb.clientWidth + 1 || verb.getBoundingClientRect().top > line.bottom - 6) say('does not say that it waits');
            if (!card) { say('shows no question'); continue; } const C = card.getBoundingClientRect();
            for (const b of card.querySelectorAll('.askf-press, .askf-own .askf-text, .askf-own .askf-quiet, .askf-primary, .prompt-option')) { const q = b.getBoundingClientRect(), on = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
              if (q.width < 20 || q.bottom > Math.min(W.bottom, C.bottom) + 0.5 || q.right > C.right + 0.5 || !(b === on || b.contains(on))) say('not in sight: ' + (b.innerText || b.placeholder).trim().slice(0, 30)); } }
          return { all: all.length, out }; })()`);
        step(`answers in sight: ${name}/${count}: ${found.all} waiting, ${found.out.length} faults ${found.out[0] || ''}`);
        if (found.all !== open.length) problems.push(`${name}/${count}: ${found.all} windows marked, not ${open.length}`);
        for (const line of found.out) problems.push(`${name}/${count}: ${line}`);
        if (name === 'user') await cdp.shot(`answers-${count}`);
      }
      await cdp.eval('window.__setAsksForTest([])');
      // And each way sends: through the hook's own files, with the pointer and the keyboard.
      const proto = require('../src/shared/ask-protocol.cjs');
      fs.mkdirSync(askDir, { recursive: true });
      await show(1, SIZE_TABLE.mock);
      const id = await cdp.eval("document.querySelector('.win2:not(.slot)').dataset.sessionId");
      const type = async (name) => { for (const event of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type: event, key: name, code: name === 'Enter' ? name : `Digit${name}`, windowsVirtualKeyCode: name === 'Enter' ? 13 : name.charCodeAt(0), ...(event === 'keyDown' ? { text: name === 'Enter' ? '\r' : name } : {}) }); };
      const on = async (label) => { const at = await cdp.eval(`(() => { const el = [...document.querySelectorAll('.askf.quick button')].find((b) => b.innerText.trim().startsWith(${JSON.stringify(label)})); const q = el.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`); for (const event of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type: event, ...at, button: 'left', clickCount: 1 }); await sleep(200); };
      const write = async (field, text) => { await cdp.eval(`document.querySelector('.askf.quick ${field}').focus()`); await cdp.send('Input.insertText', { text }); await sleep(150); };
      const ways = [
        ['a press', () => on('Without it'), 'Without it'],
        ['a note, then a press', async () => { await on('Add a note'); await write('.askf-note', 'for now'); await on('With the price'); }, 'With the price', 'for now'],
        ['own words and Enter', async () => { await write('.askf-text', 'Ask again in January'); await type('Enter'); }, 'Ask again in January'],
        ['own words and Send', async () => { await write('.askf-text', 'Not yet'); await on('Send'); }, 'Not yet'],
        ['a number', async () => { await cdp.eval("document.querySelector('[data-ask-form]').focus()"); await type('2'); }, 'Without it'],
      ];
      for (const [n, [way, act, answer, note]] of ways.entries()) {
        const files = proto.filesFor(askDir, `look-one-${n}`);
        proto.writeJsonAtomic(files.request, { v: 1, id: `look-one-${n}`, at: Date.now(), hookPid: process.pid, sessionId: id, transcriptPath: null, cwd: APP_DIR, toolUseId: `look-one-${n}`, toolInput: { questions: [short] } });
        await waitFor(cdp, "Boolean(document.querySelector('.win2.needs-you .askf.quick'))", 'the question', 12000); await sleep(200);
        await act();
        let got = null; for (let i = 0; i < 20 && !got; i += 1) { await sleep(150); got = proto.readJson(files.answer); }
        const said = got?.answers?.[short.question], noted = got?.annotations?.[short.question]?.notes;
        step(`answers sent: ${way}: ${JSON.stringify(said)}${noted ? `, note ${JSON.stringify(noted)}` : ''}`);
        if (said !== answer || noted !== note) problems.push(`${way} sent ${JSON.stringify(got)}`);
        for (const file of Object.values(files)) fs.rmSync(file, { force: true });
        await waitFor(cdp, "!document.querySelector('.win2.needs-you, .askf')", 'the question to go', 12000);
      }
    }
    if (SCENES.includes('cards')) {
      const size = SIZE_TABLE.mock;
      const askFor = (id) => ({ id: `ask-${id}`, sessionId: id, kind: 'ask', answered: false, questions: [
        { question: 'Which plans should the renewal filter apply to?', header: 'Plans', multiSelect: true, options: [{ index: 0, label: 'Medical', description: 'Fully insured and level funded' }, { index: 1, label: 'Dental', description: 'All carriers' }, { index: 2, label: 'Vision', description: 'All carriers' }] },
        { question: 'Should the filter stay on between visits?', header: 'Sticky', multiSelect: false, options: [{ index: 0, label: 'Keep it per user (Recommended)', description: 'Each person sees their last choice' }, { index: 1, label: 'Reset each visit', description: 'Always starts empty' }] },
      ] });
      const permFor = (id) => ({ id: `perm-${id}`, sessionId: id, kind: 'permission', answered: false, prompt: { toolName: 'Edit', displayTool: 'Edit file', persistent: { label: 'Yes, and allow edits this session' }, toolInput: { file_path: 'app/src/main/sidebar-bridge.js', old_string: "send('sidebar:model', next);", new_string: "send('sidebar:patch', delta);" } } });
      await show(2, size, { header: { 0: { blocked: true }, 1: { blocked: true } } });
      await cdp.eval(`window.__setAsksForTest(${JSON.stringify([askFor('look-01'), permFor('look-02')])})`);
      await sleep(500);
      await cdp.shot('cards-ask-and-permission');
      await cdp.eval("[...document.querySelectorAll('.askf-chat')][0]?.click()");
      await sleep(500);
      await cdp.shot('cards-question-reply-banner');
      await cdp.eval('window.__setAsksForTest([])');
      await sleep(200);
      await show(2, size, { header: { 0: { working: true, workingText: 'Running npm test' } } });
      await cdp.eval("document.querySelector('.win2[data-session-id=\"look-01\"]').click();");
      await cdp.eval(`window.__setSendStateForTest('look-01', { phase: 'idle', queue: { items: [{ id: 'q1', status: 'queued', textPreview: 'Also rerun the phone checks when that finishes' }] } })`);
      await sleep(500);
      await cdp.shot('composer-queued-stop');
      await cdp.eval("window.__setSendStateForTest('look-01', null)");
      await show(2, size);
      await cdp.eval("document.querySelector('.win2[data-session-id=\"look-02\"]').click(); window.dispatchEvent(new CustomEvent('harbor-focus-composer'));");
      await sleep(300);
      await cdp.eval(`(() => {
        const el = document.querySelector('.ubar [contenteditable="true"]');
        el.focus();
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([png], 'renewal-board.png', { type: 'image/png' }));
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      })()`);
      await sleep(900);
      await cdp.send('Input.insertText', { text: 'Add this to the renewal board and check the filter still sticks.' });
      await sleep(400);
      await cdp.shot('composer-attachment-typed');
      await cdp.eval("document.querySelector('.ubar [contenteditable=\"true\"]').textContent=''; document.querySelector('.ubar [contenteditable=\"true\"]').dispatchEvent(new InputEvent('input',{bubbles:true}));");
      await sleep(200);
      await cdp.send('Input.insertText', { text: '/' });
      await sleep(700);
      await cdp.shot('composer-slash-suggestions');
      await show(2, size, {});
      await cdp.eval("window.__look.push(window.__look.model(2, { 1: { isChildTask: true, isLive: false, paneId: null } }))");
      await sleep(600);
      await cdp.eval("document.querySelector('.win2[data-session-id=\"look-02\"]').click();");
      await sleep(400);
      await cdp.shot('window-read-only-worker');
      await show(2, size, {});
      await cdp.eval("[...document.querySelectorAll('.win2[data-session-id=\"look-01\"] .wh-ctl button')].find((b) => b.textContent.trim() === '>_')?.click()");
      await sleep(1200);
      await cdp.shot('window-terminal-view');
    }
    if (SCENES.includes('whole')) {
      for (const sizeName of SIZES) for (const count of [1, 9]) {
        await show(count, SIZE_TABLE[sizeName]);
        await cdp.eval(`window.__look.push(window.__look.model(${count}, { 0: { project: 'harbor', title: 'Live session' } })); window.__look.feed(${count}, { header: { 0: { model: { name: 'Opus 5.6', tone: 'opus' }, effort: 'xhigh' } } }); document.querySelector('.win2').click(); 0`); await sleep(300);
        for (const [name, strip, act] of [['rest', false, '0'], ['ready', false, 'type'], ['busy', false, 'busy'], ['strip-busy', true, 'busy']]) {
          if ((await cdp.eval("document.querySelector('.compose-format-toggle').getAttribute('aria-pressed') === 'true'")) !== strip) await cdp.eval("document.querySelector('.compose-format-toggle').click()");
          await cdp.eval("(() => { const el = document.querySelector('.ubar-input'); el.focus(); document.execCommand('selectAll'); document.execCommand('delete'); })()");
          if (act === 'type') await cdp.send('Input.insertText', { text: 'Can you check the export again before it goes out?' });
          await cdp.eval(`window.__look.feed(${count}, { header: { 0: { model: { name: 'Opus 5.6', tone: 'opus' }, effort: 'xhigh', ${act === 'busy' ? "working: true, workingText: 'Running npm test', queue: { from: { you: 2 } }" : ''} } } }); 0`);
          await sleep(350);
          await cdp.shot(`whole-${sizeName}-${count}-${name}`);
        }
      }
    }
    if (SCENES.includes('steady')) {
      const WORDS = 'Small change: the words I type have to stay where they are, whatever Harbor has to say while I type them. Three lines are enough to see a line that breaks in another place, because a box that gets narrower moves the last word of every line, and that is what made this so hard to read while typing in it.';
      const LONG = 'Marketing page recut with a very long title that has to clip at the edge of whatever holds it';
      const say = (state) => `window.__setSendStateForTest('look-01', ${JSON.stringify(state)})`;
      const head = (more) => `window.__look.feed(1, { header: { 0: ${JSON.stringify(more)} } })`;
      const row = (more) => `window.__look.push(window.__look.model(1, { 0: ${JSON.stringify(more)} }))`;
      const STATES = [
        ['sending', say({ phase: 'sending' })], ['waiting', say({ phase: 'waiting' })], ['resuming', say({ phase: 'resuming' })],
        ['arrived', say({ phase: 'sent', detail: 'Message delivered to the session' })],
        ['failed', say({ phase: 'error', detail: 'Claude still shows the message as queued. The Stop button ends its current step, and it reads the queue right after' })],
        ['nothing to say', say(null)], ['working', head({ working: true, workingText: 'Running npm test' })],
        ['one waits', head({ working: true, queue: { from: { you: 1 } } })], ['many wait', head({ working: true, queue: { from: { you: 12, peer: 3 } } })],
        ['a raw model name', head({ model: { name: 'claude-opus-5-6', tone: 'opus' } })], ['no effort', head({ effort: null })],
        ['a long title', row({ title: LONG })], ['a short title', row({ title: 'Live session' })],
        ['asleep', `${row({ isLive: false, paneId: null, dormant: true })}; ${head({ processAlive: false, contextPct: 88 })}`],
        ['resume failed', say({ phase: 'error', detail: 'pane process is dead but the pane did not leave the daemon snapshot' })],
      ];
      const look = () => cdp.eval(`(() => { const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n * 10) / 10).join(' '); };
        const input = document.querySelector('.ubar-input'), acts = document.querySelector('.ubar'), at = acts.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(input);
        const out = [...acts.querySelectorAll('.compose-acts button, .compose-line button, .ustat-phase')].filter((el) => { const r = el.getBoundingClientRect(); return r.left < at.left - 0.5 || r.right > at.right + 0.5 || r.width < (el.matches('.ustat-phase') ? 60 : 24) || [...el.querySelectorAll('[role=status]')].some((n) => n.scrollWidth > n.clientWidth + 1 && !el.matches('.error')); }).map((el) => el.className);
        const parts = [...acts.querySelectorAll('.compose-acts button, .compose-line button, .ustat-phase')].map((el) => el.getBoundingClientRect()); const over = parts.some((a, i) => parts.some((b, j) => j > i && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5));
        return { text: box(input), lines: [...range.getClientRects()].map((r) => Math.round(r.right * 10) / 10 + '/' + Math.round(r.top * 10) / 10).join(' '), box: box(document.querySelector('.ubar .field')), windows: box(document.querySelector('.win2')), acts: Math.round(at.width), out, over }; })()`);
      for (const sizeName of SIZES) for (const strip of [false, true]) for (const words of ['Hello', WORDS]) {
        await show(1, SIZE_TABLE[sizeName]);
        await cdp.eval(`${say(null)}; ${row({})}; document.querySelector('.win2').click(); 0`);
        if ((await cdp.eval("document.querySelector('.compose-format-toggle').getAttribute('aria-pressed') === 'true'")) !== strip) await cdp.eval("document.querySelector('.compose-format-toggle').click()");
        await cdp.eval("(() => { const el = document.querySelector('.ubar-input'); el.focus(); document.execCommand('selectAll'); document.execCommand('delete'); })()");
        await cdp.send('Input.insertText', { text: words }); await sleep(250);
        const where = `steady-${sizeName}${strip ? '-strip' : ''}${words === WORDS ? '-long' : ''}`, first = await look();
        step(`${where} box ${first.box}, controls ${first.acts} wide`);
        await cdp.shot(where);
        for (const [state, act] of STATES) {
          await cdp.eval(`${act}; 0`); await sleep(120);
          const now = await look();
          for (const what of ['text', 'lines', 'box', 'windows']) if (now[what] !== first[what]) problems.push(`${where}, ${state}: ${what} moved from ${first[what].slice(0, 60)} to ${now[what].slice(0, 60)}`);
          if (now.out.length) problems.push(`${where}, ${state}: outside or squeezed: ${now.out.join(', ')}`);
          if (now.over) problems.push(`${where}, ${state}: two controls stand on each other`);
          if (words === WORDS && (sizeName === 'screen' || sizeName === 'pat')) await cdp.shot(`${where}-${state.replace(/ /g, '-')}`);
        }
        if (words !== WORDS) continue;
        // The microphone, from the + menu: a tone stands in for it, and this Harbor refuses to transcribe.
        await cdp.eval(`${say(null)}; ${row({})}; ${head({})}; navigator.mediaDevices.getUserMedia = async () => { const all = new AudioContext(), out = all.createMediaStreamDestination(), tone = all.createOscillator(); tone.connect(out); tone.start(); return out.stream; }; 0`);
        await cdp.eval("document.querySelector('.ubar .attach').click()"); await sleep(400);
        const menu = await cdp.eval("[...document.querySelectorAll('.plus-menu .plus-action')].map((el) => el.innerText.trim()).join(', ')");
        for (const line of ['Record voice to draft', 'Start live voice', 'Add files or photos']) if (!menu.includes(line)) problems.push(`${where}: the + menu has no "${line}": ${menu}`);
        const cut = await cdp.eval("(() => { const r = document.querySelector('.plus-menu').getBoundingClientRect(); return r.top < 0 || r.left < 0 || r.right > innerWidth || r.bottom > innerHeight; })()");
        if (cut) problems.push(`${where}: the + menu stands outside the window`);
        await cdp.shot(`${where}-plus`);
        await cdp.eval("document.querySelector('[data-act=dictate]').click()");
        for (const [state, there, act] of [['recording', '.compose-mic.recording', "document.querySelector('.compose-mic').click()"], ['voice failed', '.compose-mic.error', "document.querySelector('.compose-mic').click()"]]) {
          await waitFor(cdp, `Boolean(document.querySelector('${there}'))`, state, 8000);
          const now = await look();
          for (const what of ['text', 'lines', 'box', 'windows']) if (now[what] !== first[what]) problems.push(`${where}, ${state}: ${what} moved from ${first[what].slice(0, 60)} to ${now[what].slice(0, 60)}`);
          if (now.out.length || now.over) problems.push(`${where}, ${state}: controls outside, squeezed or on each other`);
          await cdp.shot(`${where}-${state.replace(/ /g, '-')}`);
          await cdp.eval(act); await sleep(200);
        }
        if (await cdp.eval("Boolean(document.querySelector('.compose-mic'))")) problems.push(`${where}: a press does not close the voice error`);
      }
      await cdp.eval(`${say(null)}; ${row({})}; ${head({})}; 0`);
      // A session started by a model's full id, before its first message: the short name, and no maker beside its own logo.
      for (const [provider, model, want] of [['claude', 'claude-opus-5-6', 'Opus 5.6'], ['codex', 'gpt-6.3-astra', '6.3 Astra'], ['gemini', 'gemini-4-hydrogen', '4 Hydrogen'], ['cursor', 'gpt-6.3-astra', 'GPT-6.3 Astra']]) {
        await cdp.eval(`window.__look.push(window.__look.model(3, { 2: { provider: '${provider}', model: '${model}', title: 'Live session' } })); window.__harborOpenSession('look-03'); 0`); await sleep(600);
        await cdp.eval("document.querySelector('.win2[data-session-id=\"look-03\"]').click()"); await sleep(300);
        const called = await cdp.eval("[...document.querySelectorAll('.win2[data-session-id=\"look-03\"] .model-name, .ubar .model-name, .sr[data-session-id=\"look-03\"] .sr-project')].map((el) => el.textContent).join(' | ')");
        if (called !== [want, want, want].join(' | ')) problems.push(`a new ${provider} session's model reads ${called}`);
        await cdp.shot(`steady-new-${provider}`);
      }
    }
    if (SCENES.includes('panel')) {
      // A session at work: its pictures come into the open side panel without waiting for the turn to end.
      const cwd = path.join(tmp, 'work'), art = path.join(cwd, 'art'); fs.mkdirSync(path.join(art, 'v8'), { recursive: true });
      const png = (file, picture) => fs.writeFileSync(file, Buffer.from(picture, 'base64'));
      const draw = (size, hue) => cdp.eval(`(() => { const c = document.createElement('canvas'); c.width = c.height = ${size}; const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, ${size}, ${size}); g.addColorStop(0, 'hsl(${hue} 80% 60%)'); g.addColorStop(1, 'hsl(${hue + 60} 70% 25%)'); x.fillStyle = g; x.fillRect(0, 0, ${size}, ${size}); x.fillStyle = 'white'; x.font = 'bold ${Math.round(size / 2)}px sans-serif'; x.fillText('H', ${size / 3}, ${size * 0.68}); return c.toDataURL('image/png').split(',')[1]; })()`);
      const file = path.join(projectsDir, 'panel-work', `${DEEP}.jsonl`); fs.mkdirSync(path.dirname(file), { recursive: true });
      const say = (name) => fs.appendFileSync(file, `${JSON.stringify({ sessionId: DEEP, cwd, version: '2.1.358', type: 'assistant', uuid: name, timestamp: new Date().toISOString(), message: { id: name, role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: name, name: 'Read', input: { file_path: path.join(art, name) } }] } })}\n`);
      png(path.join(art, 'sheet.png'), await draw(256, 210)); say('sheet.png');
      await cdp.eval(`window.__look.close()`); await cdp.size(SIZE_TABLE.screen);
      await cdp.eval(`(() => { const m = window.__look.model(2), rows = m.projects.flatMap((p) => p.sessions); rows[0].id = '${DEEP}'; rows[0].cwd = ${JSON.stringify(cwd)}; window.__look.push(m); window.__harborOpenSession('${DEEP}'); return 1; })()`);
      const at = (n) => cdp.eval(`(() => { const b = window.__look.blocks(0); for (let i = 0; i < ${n}; i += 1) b.push({ key: 'step-' + i, kind: 'action', verb: 'Ran', chip: 'render ' + i, status: 'done' }); window.__setTranscriptForTest('${DEEP}', { blocks: b, header: window.__look.header(0, { working: true, workingText: 'Rendering' }) }); return 1; })()`);
      await at(1); await sleep(500);
      await cdp.eval(`[...document.querySelectorAll('.win2[data-session-id="${DEEP}"] .wh-ctl button')].find((b) => b.getAttribute('aria-label') === 'Session tools').click()`);
      const names = () => cdp.eval("[...document.querySelectorAll('.sp-artifact b')].map((el) => el.innerText.replace(/\\s/g, '')).join(' ')");
      await waitFor(cdp, "document.querySelectorAll('.sp-artifact').length === 1", 'the first picture', 15000); await cdp.shot('panel-1-first');
      png(path.join(art, 'v8', 'ring-4096.png'), await draw(4096, 330)); png(path.join(art, 'v8', 'ring-512.png'), await draw(512, 330)); say('sheet.png');
      const t0 = Date.now(); await at(2);
      await waitFor(cdp, "document.querySelectorAll('.sp-artifact').length === 3", 'the pictures made while it works', 15000);
      step(`panel: ${await names()} after ${Date.now() - t0} ms, still working`);
      await waitFor(cdp, "[...document.querySelectorAll('.sp-artifact')].every((el) => el.querySelector('img')?.naturalWidth > 0)", 'every preview', 15000);
      const widths = await cdp.eval("[...document.querySelectorAll('.sp-artifact img')].map((el) => el.naturalWidth).join(' ')");
      step(`previews ${widths} pixels wide`); if (/4096/.test(widths) && fs.statSync(path.join(art, 'v8', 'ring-4096.png')).size > 1048576) problems.push('a 4096-pixel picture is drawn whole for its preview');
      await cdp.shot('panel-2-made-while-working');
    }
    if (SCENES.includes('contrast')) {
      // Writes the background with all text hidden, plus every visible text run with
      // its colour and box. contrast-check (a separate reader) compares the two.
      for (const sizeName of SIZES) {
        for (const count of [1, 2, 6]) {
          await show(count, SIZE_TABLE[sizeName], { header: { 0: { working: true, workingText: 'Running npm test' }, 1: { blocked: true } } });
          const runs = await cdp.eval(`(() => {
            const out = [];
            // Colours from color-mix arrive as oklab(); the canvas hands back plain sRGB.
            const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
            const toRgb = (color) => { paint.clearRect(0, 0, 1, 1); paint.fillStyle = color; paint.fillRect(0, 0, 1, 1); const d = paint.getImageData(0, 0, 1, 1).data; return 'rgba(' + d[0] + ', ' + d[1] + ', ' + d[2] + ', ' + (d[3] / 255) + ')'; };
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              const text = n.textContent.trim();
              if (!text) continue;
              const el = n.parentElement;
              const cs = getComputedStyle(el);
              if (cs.visibility === 'hidden' || cs.display === 'none') continue;
              const range = document.createRange();
              range.selectNodeContents(n);
              const b = range.getBoundingClientRect();
              if (b.width < 2 || b.height < 2 || b.right <= 0 || b.bottom <= 0 || b.left >= innerWidth || b.top >= innerHeight) continue;
              let opacity = 1;
              for (let e = el; e; e = e.parentElement) opacity *= parseFloat(getComputedStyle(e).opacity);
              if (opacity <= 0.01) continue;
              // Text scrolled out of its pane sits under whatever covers that spot; only
              // text the eye can see counts.
              const hit = document.elementFromPoint(Math.min(b.left + b.width / 2, innerWidth - 1), Math.min(b.top + b.height / 2, innerHeight - 1));
              if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) continue;
              out.push({ text: text.slice(0, 40), cls: String(el.className || '').slice(0, 60), tag: el.tagName, x: b.left, y: b.top, w: b.width, h: b.height, color: toRgb(cs.color), size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight), opacity });
            }
            return JSON.stringify({ dpr: devicePixelRatio, width: innerWidth, height: innerHeight, runs: out });
          })()`);
          fs.writeFileSync(path.join(OUT, `contrast-${sizeName}-${count}.json`), runs);
          await cdp.eval(`(() => { const s = document.createElement('style'); s.id = 'contrast-hide'; s.textContent = '*{color:transparent!important;-webkit-text-fill-color:transparent!important;caret-color:transparent!important;text-shadow:none!important}'; document.head.appendChild(s); })()`);
          await sleep(250);
          await cdp.shot(`contrast-${sizeName}-${count}`);
          await cdp.eval("document.getElementById('contrast-hide').remove()");
        }
      }
    }
    if (SCENES.includes('shortcut')) {
      const size = SIZE_TABLE.mock;
      await show(2, size);
      await cdp.eval("document.querySelector('.win2[data-session-id=\"look-02\"]').click(); window.dispatchEvent(new CustomEvent('harbor-focus-composer'));");
      await sleep(400);
      await cdp.send('Input.insertText', { text: 'draft stays put' });
      await sleep(200);
      const press = async () => {
        for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 1 });
        await sleep(450);
      };
      const state = () => cdp.eval(`(() => { const on = document.querySelector('.grid4.focus-mode'); const shown = [...document.querySelectorAll('.win2')].filter((w) => w.getBoundingClientRect().width > 0).map((w) => w.dataset.sessionId); const box = document.querySelector('.ubar [contenteditable="true"]'); return JSON.stringify({ on: Boolean(on), shown, draft: box.innerText.trim(), active: document.activeElement?.className || '', fullscreen: Boolean(document.fullscreenElement) }); })()`);
      const before = JSON.parse(await state());
      await press();
      const inComposer = JSON.parse(await state());
      await cdp.shot('shortcut-alt-enter-focused');
      await press();
      const back = JSON.parse(await state());
      await cdp.eval("[...document.querySelectorAll('.win2[data-session-id=\"look-02\"] .wh-ctl button')].find((b) => b.textContent.trim() === '>_')?.click()");
      await sleep(900);
      await cdp.eval("document.querySelector('.win2[data-session-id=\"look-02\"] .terminal-pane textarea')?.focus()");
      await sleep(200);
      const inTerminalFocus = await cdp.eval("document.activeElement?.tagName + '.' + document.activeElement?.className");
      await press();
      const inTerminal = JSON.parse(await state());
      await press();
      step(JSON.stringify({ before, inComposer, back, inTerminalFocus, inTerminal }));
      if (before.on) problems.push('focus mode was already on');
      if (!inComposer.on || inComposer.shown.join() !== 'look-02') problems.push(`Alt+Enter from the composer did not focus the selected window: ${JSON.stringify(inComposer)}`);
      if (inComposer.draft !== 'draft stays put') problems.push(`Alt+Enter changed the draft: ${JSON.stringify(inComposer.draft)}`);
      if (back.on || back.shown.length !== 2) problems.push(`a second Alt+Enter did not restore the grid: ${JSON.stringify(back)}`);
      if (!inTerminal.on) problems.push(`Alt+Enter from a raw terminal did not focus the window (focus was on ${inTerminalFocus})`);
    }
    if (SCENES.includes('drag')) {
      // A window held mid-drag: the glass must stay in register with the ground.
      await show(6, SIZE_TABLE.mock);
      const from = await cdp.eval("(() => { const r = document.querySelector('.win2[data-session-id=\"look-02\"] .wh-top .pj').getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()");
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'right', buttons: 2, clickCount: 1 });
      for (let i = 1; i <= 12; i += 1) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + i * 22, y: from.y + i * 26, button: 'right', buttons: 2 });
        await sleep(30);
      }
      await sleep(300);
      step(`dragging class present: ${await cdp.eval("Boolean(document.querySelector('.win2.dragging'))")}`);
      await cdp.shot('window-mid-drag');
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x + 264, y: from.y + 312, button: 'right', buttons: 0, clickCount: 1 });
      await sleep(400);
    }
    if (SCENES.includes('gpu')) {
      // Six windows, one working, then the same with one conversation scrolling.
      // Off-screen compositing needs the anti-throttle switches set at launch.
      const measure = (label) => {
        const out = execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${path.join(APP_DIR, 'scripts', 'measure-process-gpu.ps1')}" -Match "${APP_DIR.replace(/\\/g, '\\')}" -Seconds 16`, { encoding: 'utf8', windowsHide: true }).trim();
        step(`GPU ${label}: ${out}`);
      };
      await show(6, SIZE_TABLE.mock, { header: { 0: { working: true, workingText: 'Running npm test' } } });
      await sleep(4000);
      measure('idle six windows');
      await cdp.eval(`(() => { const el = [...document.querySelectorAll('.win2')][1].querySelector('.conv-body, .conv, [class*=conv]'); const scrollers = [...document.querySelectorAll('.win2 *')].filter((n) => n.scrollHeight > n.clientHeight + 20 && getComputedStyle(n).overflowY !== 'visible'); window.__s = scrollers[0]; let d = 1; window.__t = setInterval(() => { if (!window.__s) return; window.__s.scrollTop += d * 40; if (window.__s.scrollTop <= 0 || window.__s.scrollTop + window.__s.clientHeight >= window.__s.scrollHeight - 1) d = -d; }, 16); return Boolean(window.__s); })()`);
      await sleep(1000);
      measure('one conversation scrolling');
      await cdp.eval('clearInterval(window.__t)');
    }
    failure = problems.join('; ');
    if (cdp.errors.length) step(`page errors: ${cdp.errors.slice(-5).join(' | ')}`);
    ws.close();
  } catch (error) {
    failure = [error.message, ...problems].join('; ');
  } finally {
    try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore', windowsHide: true }); } catch { /* already gone */ }
    try { daemon.kill(); } catch { /* already gone */ }
    await sleep(500);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  process.stdout.write(`${failure ? 'FAIL' : 'PASS'}\nfailure: ${failure || '(none)'}\nscreenshots: ${OUT}\n`);
  process.exit(failure || slips.size ? 1 : 0);
}

main();
