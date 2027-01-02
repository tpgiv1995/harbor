'use strict';

// "Losing wifi" and "I'm back" (renderer/stage/SayAll.jsx) driven through the built renderer in a hidden, offscreen
// window with an in-memory stand-in for the whole preload bridge: no app main, no native IPC, no session service, no
// real session. Sends are recorded here and answered here; one is refused, and one is held so the sending state can
// be looked at. Every picture is also measured (lib/align.js) for things that stand side by side off one line.
//
// Usage (from app/, after `npx vite build`):  node scripts/drive-say-all-win.js [--out <dir>]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const at = process.argv.indexOf('--out');
const out = path.resolve(at >= 0 ? process.argv[at + 1] : path.join(os.tmpdir(), 'harbor-drive-say-all'));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs in the page before the app: the bridge and the sessions.
function fixture() {
  localStorage.clear();
  const noop = () => {};
  const profiles = [['test', 'Test', 'T', '#D68A5A'], ['second', 'Second', 'S', '#6FA8D8']].map(([id, label, letter, color], i) => (
    { id, provider: 'claude', label, letter, color, isDefault: !i, configHome: 'C:/example/' + id }));
  const mark = (color, d) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
    + '<rect width="24" height="24" rx="5" fill="' + color + '"/><path d="' + d + '" stroke="#fff" stroke-width="2.4" fill="none"/></svg>');
  const icons = {
    harbor: mark('#2f5bd8', 'M12 5v14M7 19h10M9 10h6'), console: mark('#0a7d6c', 'M6 8l4 4-4 4M12 17h6'),
    reports: mark('#8a4bd1', 'M7 17v-5M12 17V7M17 17v-8'), pipeline: mark('#b3475f', 'M5 8h9v8h5'),
  };
  window.sent = [];
  window.holding = [];
  const refusal = 'Claude\'s prompt already has text or an attachment in it that is not this message, so Harbor typed and sent nothing (Enter would have sent both). Your text is kept. Open the >_ terminal and send or clear what is in the prompt, then send again';
  const replies = {
    'sidebar.getState': { model: { projects: [], liveProjects: [] }, version: 1 },
    'setup.state': { completed: true, preferences: {} },
    'session.newOptions': { profiles, providers: { claude: { profiles, enabled: true, defaultProfile: 'test', models: [{ value: 'standard', label: 'Standard' }], efforts: ['high'] } },
      defaults: { provider: 'claude', account: 'test', model: 'standard', effort: 'high' } },
    'session.recentProjects': [], 'session.later': { ok: true, items: [] }, 'daemon.details': { since: Date.now() - 7200000, sessions: 9 },
    'daemon.getBanner': 'ok', 'transcript.open': { ok: true }, 'asks.list': [], 'links.get': {}, 'usage.getAll': { plans: [] },
    'usage.getPlans': { generatedAt: new Date().toISOString(), plans: [] }, 'accounts.readEmails': {}, 'orchestration.watchSummaries': {},
    'projectIcons.list': { icons, dir: 'C:/example/icons' }, 'panel.read': { ok: true, updates: [], items: [] },
    'capabilities.get': { ok: true, capabilities: { commands: [], mcpServers: [], plugins: [], models: [], efforts: [] } },
    'session.screen': { ok: true, configured: true, eligible: true, id: 'list', windows: [{ id: 'w1', app: 'Notepad', title: 'Plan' }] },
    'systemMemory.get': { commitPct: 41, commitUsedMB: 22000, commitLimitMB: 54000, physUsedMB: 17000, physTotalMB: 32000 },
    'cliUpdates.getState': { providers: {} },
  };
  window.harbor = new Proxy({ e2e: true }, { get(target, group) {
    if (group in target) return target[group];
    return target[group] = new Proxy({}, { get(_, method) {
      const key = group + '.' + method;
      if (key === 'session.send') return async (payload) => {
        window.sent.push(payload);
        if (window.hold === payload.sessionId) await new Promise((resolve) => window.holding.push(resolve));
        else await new Promise((resolve) => setTimeout(resolve, 20));
        return (window.refuse || []).includes(payload.sessionId) ? { ok: false, reason: refusal } : { ok: true, delivery: 'delivered' };
      };
      if (/^(on|subscribe)/.test(method)) return () => noop;
      return async () => replies[key] ?? null;
    } });
  } });

  const min = 60000;
  const job = (extra) => ({ id: 'job-' + Math.random(), kind: 'agent', description: 'Check the index', startedMs: Date.now() - 4 * min, ...extra });
  const S = (id, project, title, extra = {}) => ({
    id, project, title, provider: 'claude', home: 'test', cwd: 'C:/example/' + project, isHistorical: true, isLive: true,
    paneId: 'pane-' + id, workspaceId: 'desk-' + id, agentStatus: 'idle', lastActiveMs: Date.now() - 5 * min,
    lastActive: new Date(Date.now() - 5 * min).toISOString(), ...extra,
  });
  const off = (id, project, title, extra) => S(id, project, title, { isLive: false, paneId: null, workspaceId: null, agentStatus: null, ...extra });
  window.rows = [
    S('map', 'harbor', 'Review the route map before it goes to print'),
    S('cards', 'console', 'Carrier console cut 3: the rail, the top bar, and the long list of carriers that never fits on one line'),
    S('jobs', 'reports', 'Renewals board filter', { background: { outstanding: [job({ delegated: true }), job({ delegated: true })] } }),
    S('asks', 'harbor', 'Move the phone composer into one card'),
    S('busy', 'pipeline', 'Pipeline retries'),
    S('done', 'console', 'Exit interview themes for October'),
    S('codex', 'survey-tools', 'Hero text jumps on first load', { provider: 'codex', home: null }),
    S('quiet', 'reports', 'Wiki lint', { lastActiveMs: Date.now() - 180 * min, lastActive: new Date(Date.now() - 180 * min).toISOString() }),
    S('off-rail', 'mobile', 'Launch film storyboard'),
    off('asleep', 'harbor', 'Census diagnostics', { dormant: true }),
    off('shut', 'pipeline', 'Loss run importer'),
    off('long-ago', 'pipeline', 'A session closed last week'),
    S('worker', 'harbor', 'BATCH TITLE: Notes census isolation', { isChildTask: true, childTitle: 'Notes census isolation' }),
    S('headless', 'harbor', 'A headless run', { entrypoint: 'sdk-cli' }),
  ];
  window.stage = ['map', 'cards', 'jobs', 'asks', 'busy', 'done', 'codex', 'quiet', 'asleep', 'shut'];
  window.publish = () => {
    const groups = new Map();
    for (const row of window.rows) { if (!groups.has(row.project)) groups.set(row.project, []); groups.get(row.project).push(row); }
    const value = { projects: [...groups].map(([label, sessions]) => ({ label, sessions, sessionCount: sessions.length, hasLive: true, lastActiveMs: Date.now() })), liveProjects: [], grouping: 'project' };
    window.__setSidebarModelForTest(JSON.parse(JSON.stringify(value)));
    window.__setRailModelForTest(JSON.parse(JSON.stringify(value)));
  };
  window.feed = (id) => {
    const working = ['map', 'cards', 'busy'].includes(id);
    window.__setTranscriptForTest(id, {
      blocks: [{ key: id + '-1', kind: 'user', text: 'Check the route map and prepare the page.', ts: new Date().toISOString(), turnNo: 1 },
        { key: id + '-2', kind: 'assistant', text: 'The map fits on one page. All checks passed.', ts: new Date().toISOString(), turnNo: 1 }],
      header: { model: { name: 'Opus 5.6', tone: 'opus' }, effort: 'high', contextPct: 38, processAlive: Boolean(window.rows.find((row) => row.id === id)?.isLive), working, workingText: working ? 'Thinking' : null },
    });
  };
  window.ask = () => window.__setAsksForTest([{ id: 'ask-1', at: Date.now(), sessionId: 'asks', kind: 'ask', answered: false,
    questions: [{ question: 'Use the shorter labels?', multiSelect: false, options: [{ index: 0, label: 'Yes' }, { index: 1, label: 'No' }] }] }]);
  window.click = (selector) => { const el = document.querySelector(selector); if (!el) throw Error('Nothing at ' + selector); if (el.disabled) throw Error('Disabled: ' + selector); el.click(); };
  window.panel = () => {
    const card = document.querySelector('.say-all');
    if (!card) return null;
    const rows = [...card.querySelectorAll('.say-all-list > label.say-all-row')];
    const r = card.getBoundingClientRect();
    const go = card.querySelector('.say-all-go').getBoundingClientRect();
    return {
      title: card.querySelector('h2').textContent,
      ids: rows.map((row) => row.dataset.sessionId),
      ticked: rows.filter((row) => row.querySelector('input').checked).map((row) => row.dataset.sessionId),
      states: Object.fromEntries(rows.map((row) => [row.dataset.sessionId, row.querySelector('.say-all-state').textContent])),
      notes: Object.fromEntries(rows.filter((row) => row.querySelector('.say-all-note')).map((row) => [row.dataset.sessionId, row.querySelector('.say-all-note').textContent])),
      button: card.querySelector('.say-all-go').textContent,
      disabled: card.querySelector('.say-all-go').disabled,
      others: [...card.querySelectorAll('.say-all-foot button:not(.say-all-go)')].map((b) => b.textContent),
      summary: card.querySelector('.say-all-summary')?.textContent || '',
      closed: card.querySelector('.say-all-closed > button')?.textContent || '',
      closedRows: [...card.querySelectorAll('.say-all-row.off')].map((row) => row.textContent),
      words: card.querySelector('textarea').value,
      fits: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && go.bottom <= r.bottom && go.height > 0,
      cut: [...card.querySelectorAll('.say-all-name, .say-all-note, .say-all-state, button')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.textContent.slice(0, 40)),
    };
  };
  window.type = (text) => {
    const box = document.querySelector('.say-all textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };
}

async function drive(BrowserWindow) {
  const win = new BrowserWindow({ width: 1422, height: 889, show: false, focusable: false, skipTaskbar: true,
    webPreferences: { offscreen: true, sandbox: true, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const errors = [];
  wc.on('console-message', (event) => { if (event.level === 'error') errors.push(event.message.slice(0, 400)); });
  await wc.loadURL('about:blank');
  const dev = wc.debugger;
  dev.attach('1.3');
  const cdp = (name, data = {}) => dev.sendCommand(name, data);
  await cdp('Page.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: '(' + fixture.toString() + ')()' });
  const run = (code) => wc.executeJavaScript(code);
  const call = async (code, wait = 300) => { await run(code + ';void 0'); await pause(wait); };
  const ALIGN = fs.readFileSync(path.join(__dirname, 'lib', 'align.js'), 'utf8').replace(/;?\s*$/, '');
  const slips = new Map();

  async function setup(width, height, scale) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
    await win.loadFile(path.join(root, 'dist', 'index.html'));
    await pause(600);
    await call('publish()');
    await call('for (const id of stage) window.__harborOpenSession(id)', 500);
    await call('for (const id of stage) feed(id)');
    await call('ask()', 400);
  }
  async function shot(name) {
    assert.ok(!win.isVisible() && !win.isFocused(), 'the window never shows or takes focus');
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64'));
    for (const slip of await run('(' + ALIGN + ')()')) if (!slips.has(slip)) slips.set(slip, name);
  }
  const panel = () => run('panel()');
  const openMenu = async () => { await call('document.querySelector(".ubar .commands-trigger").focus(); click(".ubar .commands-trigger")', 500); };
  const open = async (kind) => { await openMenu(); await call(`click('[data-act=say-${kind}]')`, 500); };
  const escape = () => call("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");

  // What goes into a message is behind +, Comment and Use screen with it; the line under the box holds neither.
  await setup(1422, 889, 1.8);
  await call('click(".ubar .attach")', 500);
  const plus = await run(`[...document.querySelectorAll('.plus-menu .plus-action')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())`);
  assert.ok(plus.includes('Comment on a page Ctrl+Shift+P') && plus.includes('Use screen F9 to speak'), 'in the + menu: ' + plus.join(', '));
  assert.ok(!plus.some((name) => /wifi|back|Handoff/.test(name)), 'not in the + menu: ' + plus.join(', '));
  assert.ok(!/Comment|Use screen/.test(await run(`document.querySelector('.compose-line').innerText`)), 'not on the line');
  await shot('0-plus');
  await call(`click('[data-act=screen]')`, 600);
  assert.equal(await run(`document.querySelector('dialog.screen-sheet[open] h2')?.innerText || ''`), 'Use a window with Claude');
  await shot('0-screen');
  await call(`[...document.querySelectorAll('.screen-sheet footer button')].find((b) => b.innerText === 'Cancel').click()`, 400);
  assert.ok(await run(`document.querySelector('.ubar').contains(document.activeElement) && document.activeElement.isContentEditable`), 'the cursor is back in the message box, not ' + await run(`document.activeElement.outerHTML.slice(0, 200)`));
  await openMenu();
  assert.ok(await run(`!!document.querySelector('[data-act=say-wifi]') && !!document.querySelector('[data-act=say-back]')`), 'both in the menu');
  assert.equal(await run(`[...document.querySelectorAll('.commands-acts button')].map((e) => e.innerText.trim()).join()`), "Losing wifi,I'm back,Handoff and compact");
  await shot('1-commands');
  await call(`click('[data-act=say-wifi]')`, 500);

  let p = await panel();
  assert.equal(p.title, 'Losing wifi');
  assert.deepEqual([...p.ids].sort(), ['asks', 'busy', 'cards', 'codex', 'done', 'jobs', 'map', 'off-rail', 'quiet'], 'open sessions only, no worker or headless run');
  assert.deepEqual([...p.ticked].sort(), ['busy', 'cards', 'jobs', 'map'], 'working, or with jobs');
  assert.equal(p.button, 'Send to 4 sessions');
  assert.equal(p.states.jobs, 'Waiting on 2 agents');
  assert.equal(p.states.asks, 'Needs you');
  assert.equal(p.states.quiet, 'Idle');
  assert.equal(p.closed, 'Not open: 2 sessions');
  assert.deepEqual(p.others, ['Cancel']);
  assert.ok(p.fits && !p.cut.length, 'fits: ' + JSON.stringify(p.cut));
  await shot('2-losing-wifi');
  await call(`click('.say-all-closed > button')`);
  await call(`document.querySelector('.say-all-list').scrollTop = 9999`);
  assert.deepEqual((await panel()).closedRows, ['Census diagnosticsSleeping', 'Loss run importerClosed']);
  await shot('3-losing-wifi-not-open');
  await call(`document.querySelector('.say-all-list').scrollTop = 0`);

  // One ticked by hand asks a question, one has words in its box, and one is held while the picture is taken.
  await call(`click('.say-all-row[data-session-id=asks] input')`);
  assert.equal((await panel()).button, 'Send to 5 sessions');
  await call(`window.refuse = ['busy']; window.hold = 'jobs'`);
  await call(`click('.say-all-go')`, 600);
  p = await panel();
  assert.equal(p.button, 'Sending…');
  assert.equal(p.notes.jobs, 'Sending…');
  assert.deepEqual(p.others, ['Stop']);
  await shot('4-sending');
  await call('window.hold = null; for (const go of holding) go()', 900);
  p = await panel();
  assert.equal(p.notes.busy, 'Skipped: Something is already typed in its box. Send or clear it there first');
  assert.equal(p.notes.asks, 'Skipped: A question is open in its window');
  for (const id of ['map', 'cards', 'jobs']) assert.equal(p.notes[id], 'Sent');
  assert.equal(p.summary, 'Sent to 3 sessions. 2 sessions skipped.');
  assert.equal(p.button, 'Send to 2 sessions', 'the skipped stay ticked, to try again');
  assert.deepEqual(p.others, ['Close']);
  assert.ok(p.fits && !p.cut.length);
  await shot('5-skipped');

  let sent = await run('window.sent');
  assert.deepEqual(sent.map((s) => s.sessionId).sort(), ['busy', 'cards', 'jobs', 'map'], 'nothing to a session with a question');
  assert.ok(sent.every((s) => s.liveOnly === true && s.pane?.paneId === 'pane-' + s.sessionId && s.images.length === 0 && s.text.startsWith("I'm about to lose wifi.")));
  // Nothing goes again by itself; a retry is a press, and goes only to what is still ticked.
  await pause(1500);
  assert.equal((await run('window.sent')).length, 4);
  await call('window.refuse = []');
  await call(`click('.say-all-row[data-session-id=asks] input')`);
  await call(`click('.say-all-go')`, 700);
  sent = await run('window.sent');
  assert.deepEqual(sent.slice(4).map((s) => s.sessionId), ['busy']);
  p = await panel();
  assert.equal(p.button, 'Done');
  await shot('6-retried');
  const told = await run(`JSON.parse(localStorage.getItem('harbor-say-all.told'))`);
  assert.deepEqual(told.sessions.map((s) => s.id).sort(), ['busy', 'cards', 'jobs', 'map']);
  await call(`click('.say-all-go')`);
  assert.equal(await panel(), null);

  // An edit is remembered; Escape closes and sends nothing.
  await open('wifi');
  // Real keys in the box: the words land there while the sessions go on printing, and Enter is a new line, not a send.
  await call(`document.querySelector('.say-all textarea').select()`);
  await cdp('Input.insertText', { text: 'First line' });
  await call(`feed('map')`);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await cdp('Input.insertText', { text: 'second line' });
  await pause(300);
  assert.equal((await panel()).words, 'First line\nsecond line');
  assert.ok(await run(`document.activeElement === document.querySelector('.say-all textarea')`), 'the box keeps the keyboard');
  assert.equal((await run('window.sent')).length, 5);
  await call(`type('Wrap up now, please.')`);
  await escape();
  assert.equal(await panel(), null);
  await open('wifi');
  assert.equal((await panel()).words, 'Wrap up now, please.');
  await call(`type('')`);
  assert.equal((await panel()).disabled, true, 'an empty message cannot be sent');
  await escape();
  assert.equal((await run('window.sent')).length, 5);

  // Back: those that were told are ticked, whatever they are doing now; one of them has since closed.
  await call(`rows.find((r) => r.id === 'cards').isLive = false; Object.assign(rows.find((r) => r.id === 'cards'), { paneId: null, workspaceId: null, agentStatus: null }); publish(); feed('cards')`, 500);
  await open('back');
  p = await panel();
  assert.equal(p.title, "I'm back");
  assert.deepEqual([...p.ticked].sort(), ['busy', 'jobs', 'map']);
  assert.equal(p.button, 'Send to 3 sessions');
  assert.equal(p.closed, 'Not open: 3 sessions');
  assert.ok(p.words.startsWith("I'm back online."));
  await call(`click('.say-all-closed > button')`);
  await call(`document.querySelector('.say-all-list').scrollTop = 9999`);
  await shot('7-im-back');
  await call(`document.querySelector('.say-all-list').scrollTop = 0`);
  for (const id of ['busy', 'jobs']) await call(`click('.say-all-row[data-session-id=${id}] input')`, 60);
  assert.equal((await panel()).button, 'Send to 1 session');
  await shot('8-one-session');
  await escape();

  for (const [name, width, height, scale] of [['9-narrow', 800, 640, 1.5], ['10-small-window', 956, 574, 1.8], ['11-squeezed', 460, 720, 1.5]]) {
    await setup(width, height, scale);
    await openMenu();
    // Under about 956px the app's own message bar runs past the right edge: the panel alone is looked at there.
    if (width >= 956) await shot(name + '-menu');
    await call(`click('[data-act=say-wifi]')`, 500);
    p = await panel();
    assert.ok(p.fits && !p.cut.length, name + ' ' + JSON.stringify(p.cut));
    assert.equal(p.button, 'Send to 4 sessions');
    await shot(name);
    await call(`click('.say-all-row[data-session-id=asks] input')`);
    await call(`window.refuse = ['busy']`);
    await call(`click('.say-all-go')`, 800);
    p = await panel();
    assert.ok(p.fits && !p.cut.length, name + ' skipped ' + JSON.stringify(p.cut));
    await call(`document.querySelector('.say-all-row[data-session-id=busy]').scrollIntoView({ block: 'nearest' })`);
    await shot(name + '-skipped');
    await escape();
  }

  for (const [slip, where] of slips) console.log(where + ': ' + slip);
  assert.deepEqual([...slips.keys()], [], 'off the line');
  console.log('errors', errors.length ? errors : 'none');
  console.log('say-all ok');
}

if (!process.versions.electron) {
  fs.mkdirSync(out, { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-say-all-home-'));
  const log = path.join(home, 'drive.log');
  fs.writeFileSync(log, '');
  const env = { ...process.env, HOME: home, USERPROFILE: home, HARBOR_BEACON_HOMES: home, SAY_ALL_LOG: log, SAY_ALL_OUT: out };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = require('node:child_process').spawnSync(require('electron'), ['--user-data-dir=' + path.join(home, 'profile'), __filename, '--out', out],
    { windowsHide: true, stdio: 'ignore', timeout: 300000, env });
  console.log(fs.readFileSync(log, 'utf8'));
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  process.exitCode = child.status ?? 1;
} else {
  const { app, BrowserWindow } = require('electron');
  const write = (...args) => fs.appendFileSync(process.env.SAY_ALL_LOG, args.map((a) => a?.stack || (typeof a === 'string' ? a : JSON.stringify(a))).join(' ') + '\n');
  console.log = console.error = write;
  process.on('uncaughtException', (error) => { write(error); app.exit(1); });
  setTimeout(() => { write('drive deadline'); app.exit(1); }, 280000);
  app.whenReady().then(() => drive(BrowserWindow)).then(() => app.exit(0), (error) => { write(error); app.exit(1); });
}
