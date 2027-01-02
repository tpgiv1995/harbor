'use strict';

// Run with Node in a disposable home. Load the production renderer directly,
// with an in-memory preload substitute. No app main, native IPC or session service.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const home = process.env.HOME;
if (!home || home !== process.env.USERPROFILE || !/drivehome$/i.test(home)) throw Error('Set both homes to drivehome');
const out = path.join(home, 'island-round3');
const proof = require('./island-proof.cjs');
let dist = process.argv.includes('--base') ? 'dist-island-5c084978' : 'dist';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fixture(theme) {
  localStorage.clear();
  window.addEventListener('error', (e) => console.error(e.error?.stack || e.message));
  const noop = () => {};
  const profiles = ['test', 'second'].map((id, i) => ({ id, provider: 'claude', label: i ? 'Second' : 'Test',
    letter: i ? 'S' : 'T', isDefault: !i, configHome: 'C:/example/' + id }));
  const projects = ['Maps', 'Harbor', 'Routes', 'Drawing', 'Guide', 'Labels'].map((name, i) => ({ cwd: 'C:/example/' + name, at: 100 - i }));
  window.launches = [];
  window.refreshes = 0;
  window.changes = [];
  window.lean = 'claude-only';
  window.tileReads = [];
  const replies = {
    'sidebar.getState': { model: { projects: [], liveProjects: [] }, version: 1 },
    'setup.state': { completed: true, preferences: { theme } },
    'session.newOptions': { profiles, providers: { claude: { profiles, enabled: true, defaultProfile: 'test',
      models: [{ value: 'standard', label: 'Standard' }], efforts: ['high'] } },
      defaults: { provider: 'claude', account: 'test', model: 'standard', effort: 'high' } },
    'session.recentProjects': projects,
    'daemon.details': { since: Date.now() - 7200000, sessions: 16 },
    'session.later': { ok: true, items: [] },
    'asks.list': [], 'links.get': {}, 'usage.getAll': { plans: [] },
    'accounts.readEmails': {}, 'orchestration.watchSummaries': {},
    'hiddenPrograms.look': (() => {
      const now = Date.now();
      const one = (id, by, script, minutes, memoryMB, more) => ({ id, kind: 'browser', hidden: true, name: 'Chromium', sessions: /^pane/.test(by) ? [] : [by], pane: by, script, folder: 'C:\\work\\shop', port: null,
        cpuPct: 0, startedAt: now - 9e6, usedAt: now - minutes * 60000, memoryMB, ...more });
      return { supported: true, items: [
        one('1:1', 'pane1', 'checkout-walk.mjs', 0.1, 412, { cpuPct: 3.4 }), one('2:1', 'pane1', 'a-very-long-script-name-that-has-to-give-way-to-the-columns-beside-it.mjs', 47, 388),
        one('3:1', 'pane1', 'checkout-walk.mjs', 4, 205), one('4:1', 'pane2', 'press.mjs', 135, 640, { cpuPct: 6 }), one('5:1', 'pane3', null, 0.2, 96, { usedAt: null, name: 'Firefox' }),
        one('6:1', 'elsewhere', 'cards.py', 12, 1210, { folder: 'C:\\work\\cards' }),
        { ...one('7:1', null, null, 0, 2460), sessions: [], hidden: false, name: 'Chrome', usedAt: null, startedAt: now - 9e8, open: { count: 2, tabs: [{ title: 'Inbox', site: 'mail.example.com' }, { title: 'Plan', site: 'a file' }] } },
        { ...one('8:1', null, null, 0, 4300), sessions: [], kind: 'linux', name: 'Linux (WSL)', usedAt: null },
      ], use: (() => {
        const p = (name, count, cpuPct, memoryMB) => ({ name, count, cpuPct, memoryMB });
        const s = (pane, cpuPct, memoryMB, programs, more) => ({ sessions: [], pane, folder: null, cpuPct, memoryMB, programs, ...more });
        return { cpuPct: 64, ramUsedMB: 42100, ramTotalMB: 65400, sessions: [
          s('pane0', 41, 6900, [p('gold_one.py', 8, 25.2, 5100), p('pytest', 6, 15.4, 1210), p('Claude', 1, 0.3, 390)]),
          s('pane1', 4, 1500, [p('Claude', 1, 0.4, 410)]), s('pane2', 6.2, 1100, [p('Codex', 1, 0.2, 380)]), s('pane3', 0.4, 520, [p('Codex', 1, 0.4, 420)]),
          s(null, 0, 1290, [p('cards.py', 1, 0, 70)], { sessions: ['elsewhere'], folder: 'cards' }),
          ...[4, 5, 6, 7, 8, 9].map((i) => s('pane' + i, 0.1, 110, [p('Claude', 1, 0.1, 100)])),
        ], rest: { cpuPct: 9.1, memoryMB: 9300, programs: [p('Harbor', 8, 3.1, 1500), p('Windows services', 98, 0.5, 880), p('Dropbox', 8, 0, 760), p('Teams', 3, 0.1, 420), p('Notepad', 1, 0, 30)] } };
      })() };
    })(),
    'systemMemory.get': { commitPct: 61, commitUsedMB: 32800, commitLimitMB: 54000, physUsedMB: 21000, physTotalMB: 32000,
      load: { cpuPct: 28.4, cpuSpanPct: 26, ramPct: 63.7, ramUsedMB: 41700, ramTotalMB: 65400 },
      space: { drive: 'C:', freeGB: 97 } },
    'cliUpdates.getState': { providers: Object.fromEntries(['claude','codex','cursor'].map((id) => [id, { id, installed: '1.0.0', latest: '1.1.0' }])) },
    'daemon.getBanner': 'ok', 'transcript.open': { ok: true },
    'transcript.step': { ok: true, answer: { text: Array.from({ length: 180 }, (_, i) => i === 177 ? 'not ok 178 - Redraw' : 'ok ' + (i + 1) + ' - Resize').join('\n'), failed: true } },
    'panel.read': { ok: true, updates: [], items: [], kind: 'text', text: 'Draft' },
  };
  window.harbor = new Proxy({ e2e: true }, { get(target, group) {
    if (group in target) return target[group];
    return target[group] = new Proxy({}, { get(_, method) {
      const key = group + '.' + method;
      if (key === 'session.onLaunched') return fn => { window.launched = fn; return noop; };
      if (key === 'session.newInProject') return async payload => {
        const sessionId = 'pane:started-' + window.launches.push(payload);
        window.launched({ ...payload, sessionId, paneId: sessionId.slice(5), cwd: payload.folder });
        return { sessionId };
      };
      if (key === 'session.resume') return async payload => {
        window.moved = payload;
        window.launched({ sessionId: payload.id, resumed: true, account: payload.detectedHome, cwd: 'C:/example' });
        return { ok: true };
      };
      if (key === 'workers.close') return async payload => {
        window.closedWorker = payload;
        if (payload.force) { window.hasWorker = false; window.model(16); }
        return { ok: payload.force, reason: 'Worker still active' };
      };
      if (key === 'usage.getLean') return async () => ({ mode: window.lean, projects: [] });
      if (key === 'usage.setLean') return async mode => ({ mode: window.lean = mode });
      if (key === 'usage.getPlans') return async () => {
        window.refreshes++;
        return { generatedAt: new Date().toISOString(), plans: profiles.map((profile, i) => ({
          ...profile, updatedAt: new Date().toISOString(), windows: ['fiveHour', 'weekly'].map((kind, j) => ({
            kind, usedPct: 10 + i * 21 + j * 17, resetsAt: Date.now() / 1000 + (j ? 86400 : 1200),
          })),
        })).concat(window.codexPlans || []) };
      };
      if (key === 'win.menuAction') return id => { window.changes.push(id); };
      if (key === 'systemMemory.onUpdate') return fn => {
        (window.gauges ||= []).push(fn);
        window.load = (load) => window.gauges.forEach((hear) => hear({ ...replies['systemMemory.get'], load }));
        window.disk = freeGB => fn({ ...replies['systemMemory.get'], space: { drive: 'C:', freeGB } });
        return noop;
      };
      if (key === 'daemon.retry') return async () => { window.retried = true; return 'ok'; };
      if (key === 'daemon.details') return async () => {
        if (window.failDetails) throw Error('No response');
        return replies[key];
      };
      if (key === 'cliUpdates.onChanged') return fn => {
        window.clearUpdates = () => fn({ providers: {} });
        return noop;
      };
      if (key === 'cliUpdates.check') return async () => {
        window.checkedForUpdates = true;
        return { providers: {}, checkedAt: new Date().toISOString() };
      };
      if (key === 'panel.read') return async ({ action, path }) => {
        if (action === 'view') window.viewed = path;
        if (action !== 'tile') return replies[key];
        window.tileReads.push(path);
        if (path.endsWith('Gone.pdf')) return { ok: false };
        return { ok: true, path, kind: path.endsWith('.png') ? 'image' : 'text',
          image: path.endsWith('.png') ? path.split('/').pop() : null };
      };
      if (key === 'daemon.onBanner') return (fn) => { window.connection = fn; return noop; };
      if (/^(on|subscribe)/.test(method)) return () => noop;
      if (key === 'setup.savePreferences') return async ({ preferences }) => ({ ok: true, preferences: window.saved = preferences });
      if (key === 'asks.answer') return async (data) => { window.answer = data; return { ok: true }; };
      return async () => replies[key] ?? null;
    } });
  } });
  const stamp = (age = 0) => new Date(Date.now() - age * 1000).toISOString();
  const id = (i) => 'example-' + i;
  window.model = (total, done = 0, revision = '') => {
    const sessions = Array.from({ length: total }, (_, i) => ({
      id: id(i), title: ['Review the map', 'Check the labels', 'Prepare the gallery', 'Export the drawings'][i % 4] + ' ' + (i + 1),
      isHistorical: true, isLive: i < 16, provider: 'claude', project: 'Workshop', home: 'test', cwd: 'C:/example',
      paneId: i < 16 ? 'pane' + i : null, workspaceId: i < 16 ? 'desk' + i : null, agentStatus: 'idle',
      lastActiveMs: Date.now() - (i > 0 && i <= done ? 1 : 600000 + i * 1000), lastActive: stamp(600 + i),
    }));
    const value = { projects: [{ label: 'Workshop', sessions, sessionCount: total, hasLive: true, lastActiveMs: sessions[0].lastActiveMs }],
      liveProjects: [], grouping: 'project' };
    if (window.longTitle) sessions[1].title = 'Long title for the route and its supporting documents '.repeat(6);
    if (window.hasWorker) Object.assign(sessions.at(-1), { isChildTask: true, childTitle: 'Check the index' });
    sessions[0].title += revision;
    window.__setSidebarModelForTest(value);
    window.__setRailModelForTest(value);
  };
  window.askLong = () => window.__setAsksForTest([{ id: 'ask-long', at: Date.now(), sessionId: id(1), kind: 'ask',
    questions: [{ question: 'Use the shorter labels?', multiSelect: false, options: ['Use the short labels on the map',
      'Keep the labels from the drawing', 'Show both versions'].map((label, index) => ({ label, index })) }] }]);
  window.ask = (count, start = 1) => window.__setAsksForTest(Array.from({ length: count }, (_, i) => ({
    id: 'ask-' + i, at: Date.now() + i, sessionId: id(i + start), kind: 'ask', answered: false,
    questions: [{ question: i ? 'Which route should appear first?' : 'Use the shorter labels?', multiSelect: Boolean(i),
      options: [{ index: 0, label: 'Yes' }, { index: 1, label: 'No' }] }],
  })));
  window.feed = (i, state = 'idle') => {
    const active = ['live', 'quiet', 'large'].includes(state);
    const tasks = ['Read the brief', 'Draw the route', 'Check the labels', 'Run the tests', 'Export the page', 'Check the printout', 'Finish the notes']
      .map((subject, j) => ({ id: String(j), subject, status: j < 3 ? 'completed' : j === 3 ? 'in_progress' : 'pending', activeForm: j === 3 ? 'Running the tests' : null }));
    const blocks = [{ key: 'b1', kind: 'user', text: 'Check the route map and prepare the page.', ts: stamp(920), turnNo: 1 }];
    const add = (b, age = 3) => blocks.push({ key: 'b' + (blocks.length + 1), turnNo: 1, ts: stamp(age), ...b });
    const run = { kind: 'action', verb: 'Ran', status: 'ok', toolId: 'command01', chip: 'Check the route', taskId: '3' };
    if (active) {
      if (state === 'large') {
        while (tasks.length < 40) tasks.push({ id: String(tasks.length), subject: 'Map ' + tasks.length, status: 'pending' });
      }
      add({ kind: 'tasks', tasks }, 900);
      add({ ...run, verb: 'Read', taskId: '0', chip: 'Brief' }, 880);
      add({ ...run, status: state === 'quiet' ? 'ok' : 'run', saying: 'Checking the scale', said: 'Checked the scale' }, state === 'quiet' ? 840 : 12);
    } else if (state === 'results' || state === 'many' || state === 'failed') {
      add({ ...run, tests: { passed: 104, failed: 0 } }, 750);
      if (state === 'many') for (let j = 0; j < 300; j++) add({ ...run, pages: [{ title: 'Map ' + j, url: 'https://example.org/' + j }] });
      add({ ...run, tests: { passed: 1549, failed: state === 'failed' ? 2 : 0 }, commits: ['ab12345','ab12347'] }, 700);
      add({ ...run, verb: 'Fetched', pages: [{ title: 'Map legend', url: 'https://example.org/map' }, { title: 'Route guide', url: 'https://example.net/route' }] }, 660);
      const files = state === 'many' ? Array.from({ length: 60 }, (_, j) => j + '.png')
        : ['East.png','West.png','North.png','Route-map-final.pdf','Map.html','Gone.pdf'];
      add({ ...run, verb: 'Wrote', changes: files.map((file) => ({ path: 'C:/example/' + file, created: true })) }, 240);
      add({ kind: 'assistant', text: 'The map is ready. The route now fits on one page.' }, 200);
    } else if (state === 'code') {
      add({ kind: 'assistant', text: 'The route list\n\n' + String.fromCharCode(96).repeat(3) + '\n' +
        Array.from({ length: 180 }, (_, j) => 'segment ' + (j + 1)).join('\n') + '\n' + String.fromCharCode(96).repeat(3) });
    } else if (state === 'output') {
      add({ ...run, status: 'err' });
    } else add({ kind: 'assistant', text: 'The map fits on one page. All checks passed.' });
    if (window.streaming && active) add({ kind: 'assistant', text: 'Drawing line ' + window.streaming });
    window.__setTranscriptForTest(id(i), { blocks, header: { model: { name: 'Sonnet' }, contextPct: 38,
      processAlive: true, working: active, workingText: active ? 'Thinking…' : null, turn: { startTs: stamp(920) } } });
  };
  window.openTiles = (n) => {
    for (let i = n - 1; i >= 0; i--) window.__harborOpenSession(id(i));
  };
  window.key = (key, ctrlKey = false) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key, ctrlKey }));
  window.press = selector => {
    const button = [...document.querySelectorAll(selector)].find(el => !el.closest('[inert]'));
    if (!button || button.disabled) throw Error('Unavailable: ' + selector);
    button.click();
  };
  window.word = text => {
    const button = [...document.querySelectorAll('.island-body button')].find(el =>
      !el.closest('[inert]') && el.innerText.trim().startsWith(text));
    if (!button || button.disabled) throw Error('No action: ' + text);
    button.click();
  };
}

async function drive(BrowserWindow) {
  const { protocol, nativeImage } = require('electron');
  const picture = await nativeImage.createThumbnailFromPath(path.join(root, 'assets', 'ground', 'lighthouse-sharp-2880.webp'), { width: 192, height: 120 });
  const mark = nativeImage.createFromPath(path.join(root, 'assets', 'icon-128.png'));
  protocol.handle('harbor-image', (request) => new Response((request.url.includes('West') ? mark : picture).toPNG(),
    { headers: { 'content-type': 'image/png' } }));
  const win = new BrowserWindow({ width: 1422, height: 889, show: false, focusable: false, skipTaskbar: true,
    webPreferences: { offscreen: true, sandbox: true, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('console-message', (event) => {
    if (!process.argv.includes('--bench') && event.level === 'error') console.log(event.message.slice(0, 400));
  });
  await wc.loadURL('about:blank');

  const dev = wc.debugger;
  dev.attach('1.3');
  const send = (name, data = {}) => dev.sendCommand(name, data);

  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + fixture.toString() + ')(' + JSON.stringify(process.argv.includes('--reading') ? 'reading' : 'default') + ')' });
  const run = (code) => wc.executeJavaScript(code);
  const call = async (code, wait = 340) => { await run(code + ';void 0'); await pause(wait); };
  async function setup(width, height, n, total = 16) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1.8, mobile: false });

    await win.loadFile(path.join(root, dist, 'index.html'));
    await pause(500);
    assert.equal(await run('document.documentElement.dataset.harborTheme || "default"'), process.argv.includes('--reading') ? 'reading' : 'default');

    await call('model(' + total + ')');
    await call('openTiles(' + n + ')');
    await call('for(let i=0;i<' + n + ';i++)feed(i)');
    assert.ok(await run('innerWidth===' + width + ' && innerHeight===' + height + ' && Math.abs(devicePixelRatio-1.8)<0.01'));
    assert.equal(await run('document.querySelectorAll(".win2").length'), n);
  }
  async function shot(name) {
    assert.ok(!win.isVisible() && !win.isFocused());
    const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
    const image = require('electron').nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
    assert.equal(image.getSize().width, Math.round(await run('innerWidth') * 1.8));
    fs.writeFileSync(path.join(out, name + '.jpg'), image.toJPEG(90));
  }
  const harness = { run, send, call, setup, shot, out, pause, nativeImage };
  if (process.argv.includes('--bench')) {
    for (dist of process.argv.includes('--paired') ? ['dist-island-5c084978', 'dist', 'dist', 'dist-island-5c084978'] : [dist]) {
      await setup(1422, 889, 16, 3500);
      await call('for(let i=0;i<16;i++)feed(i,i%2?"results":"live")');
      const cost = await run(`(async () => {
        const times = [];
        for(let i=0;i<66;i++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const start = performance.now();
          const title = document.querySelector('.win2.sel .ti');
          const revision = ' revision-' + i;
          await new Promise((resolve) => {
            const observer = new MutationObserver(() => {
              if (title.textContent.endsWith(revision)) { observer.disconnect(); resolve(); }
            });
            observer.observe(title, { childList: true, characterData: true, subtree: true });
            model(3500, 0, revision);
          });
          document.body.getBoundingClientRect();
          times.push(performance.now()-start);
        }
        return times.slice(6).sort((a,b)=>a-b);
      })()`);
      console.log('16-window refresh', dist, (cost[29] + cost[30]) / 2, cost[56]);
      await proof.measure(harness, dist);
    }
    return;
  }
  // Everything on one line (--line): every view, menu and dialog, measured by lib/align.js on what is drawn.
  if (process.argv.includes('--line')) {
    const measure = '(' + fs.readFileSync(path.join(__dirname, 'lib', 'align.js'), 'utf8').replace(/;?\s*$/, '') + ')()';
    const seen = new Map();
    const look = async (where) => { for (const slip of await run(measure)) if (!seen.has(slip)) seen.set(slip, where); };
    await setup(1722, 1033, 4);
    await look('windows at rest');
    await call("feed(0,'results')"); await look('a finished reply');
    await call("feed(0,'code')"); await look('code in a reply');
    await call("feed(0,'live')"); await look('a working window');
    await call("ask(2)"); await look('a question'); await call('ask(0)');
    for (const name of ['Now', 'Plans', 'New', 'Windows', 'Screen', 'Computer']) { await call(`press('[data-card=${name}]')`); await look('the ' + name + ' card'); }
    await call("key('Escape')");
    for (const [where, open, shut] of [
      ['the plan table', "document.querySelector('.rm-now').click()"], ['the list options', "document.querySelector('.rail-options').click()"], ['where a message goes', "document.querySelector('button.ustat-title').click()"], ['the search', "document.querySelector('.search-toggle').click()"],
      ['the app menu', "document.querySelector('.app-menu-btn').click()"], ['the plus menu', "document.querySelector('.ubar-plus,[aria-label^=\"Add\"]')?.click()"],
      ['the model menu', "document.querySelector('.mswitch-caret')?.closest('button').click()"], ['the updates menu', "document.querySelector('.updates-chip').click()"],
      ['the new session window', "document.querySelector('.rail-new-caret, [aria-label*=\"New session\"]')?.click()"], ['the side panel', "document.querySelector('.session-tools-btn, [aria-label*=\"side panel\"], [aria-label*=\"ession tools\"]')?.click()"],
    ]) { await call(open, 500); await look(where); await shot('line-' + where.replace(/\W+/g, '-')); await call(shut || "key('Escape')"); await call("document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))"); }
    const views = await run("[...document.querySelectorAll('.view-switch button')].map((b) => b.getAttribute('aria-label') || b.title || b.innerText)");
    for (let i = 0; i < views.length; i += 1) { await call(`document.querySelectorAll('.view-switch button')[${i}].click()`, 900); await look('the ' + views[i] + ' view'); await shot('line-view-' + i); }
    for (const [slip, where] of seen) console.log(where + ': ' + slip);
    console.log('line', seen.size ? seen.size + ' off the line' : 'ok', views.length + ' views');
    return;
  }
  // The title bar alone (--bar): what stands top right, and the usage menu beside the control center.
  if (process.argv.includes('--bar')) {
    for (const [width, height] of [[1870, 1150], [1707, 1040], [1422, 889], [1280, 720], [956, 574]]) {
      await setup(width, height, 2);
      await run(`window.codexPlans = ['Default', 'Work'].map((label, i) => ({ id: 'codex:' + i, provider: 'codex', label, updatedAt: new Date().toISOString(),
        windows: [{ kind: 'weekly', usedPct: i * 41, resetsAt: Date.now() / 1000 + 86400 }], resets: { available: 0 } }))`);
      const left = (selector) => run(`document.querySelector('${selector}').getBoundingClientRect().left`);
      const order = [];
      for (const part of ['.island-body', '.updates-chip', '.machine [data-gauge=CPU]', '.machine [data-gauge=RAM]', '.machine [data-gauge=Commit]', '[aria-label="Minimize"]']) order.push(await left(part));
      assert.deepEqual(order, [...order].sort((a, b) => a - b), 'the control center, updates, processor, RAM, commit, then the window buttons');
      assert.ok(await run(`[...document.querySelectorAll('.titlebar button')].filter((e) => e.offsetWidth && !e.closest('[inert]'))
        .every((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= 57; })`), 'nothing outside');
      assert.ok(await run(`document.querySelector('.titlebar-status').getBoundingClientRect().left >= document.querySelector('.island-slot').getBoundingClientRect().right`));
      // Every icon of the right side stands on one line, measured on what is drawn and not on its button.
      const middles = await run(`[...document.querySelectorAll('.titlebar-end .updates-dot, .titlebar-end .machine-bars i, .titlebar-end svg')].filter((e) => e.getBoundingClientRect().width).map((e) => {
        const boxes = e.matches('svg') ? [...e.children].map((c) => c.getBoundingClientRect()) : [e.getBoundingClientRect()];
        return (Math.min(...boxes.map((b) => b.top)) + Math.max(...boxes.map((b) => b.bottom))) / 2;
      })`);
      assert.ok(Math.max(...middles) - Math.min(...middles) <= 0.25, 'icons off one line: ' + middles.map((m) => m.toFixed(2)).join(' '));
      const slips = await run('(' + fs.readFileSync(path.join(__dirname, 'lib', 'align.js'), 'utf8').replace(/;?\s*$/, '') + ')()');
      assert.deepEqual(slips.filter((s) => /titlebar|island|updates|mem|btn/.test(s)), [], 'off the line');
      const off = await run(`(() => { const r = document.querySelector('.island-slot').getBoundingClientRect(); return Math.abs((r.left + r.right) / 2 - innerWidth / 2); })()`);
      assert.ok(width < 1400 || off <= 12, 'the control center is ' + off + ' px off the middle');
      const said = () => run("[...document.querySelectorAll('.machine [data-gauge]')].map((e) => e.dataset.gauge + ' ' + e.dataset.pct).join(' ')");
      const places = () => run("[...document.querySelectorAll('.machine [data-gauge], .titlebar-end button, .island-slot')].map((e) => e.getBoundingClientRect().left.toFixed(1)).join()");
      const reds = () => run("[...document.querySelectorAll('.machine .tone-danger')].map((e) => e.dataset.gauge).join() + '|' + document.querySelector('.machine').innerText.trim()");
      assert.equal(await said(), 'CPU 28 RAM 64 Commit 61');
      assert.ok(await run("document.querySelector('.machine').offsetWidth") <= 50, 'one small mark');
      await shot('bar-' + width);
      // No figure moves anything as it changes, one busy moment is not red, and a full computer is.
      const before = await places();
      await call('load({ cpuPct: 4, cpuSpanPct: 26, ramPct: 8, ramUsedMB: 5200, ramTotalMB: 65400 })');
      assert.equal(await places(), before, 'small figures');
      await call('load({ cpuPct: 100, cpuSpanPct: 41, ramPct: 89.9, ramUsedMB: 58800, ramTotalMB: 65400 })');
      assert.equal(await said(), 'CPU 100 RAM 90 Commit 61');
      assert.equal(await places(), before, 'large figures');
      assert.equal(await reds(), '|');
      await call('load({ cpuPct: 97, cpuSpanPct: 93, ramPct: 93, ramUsedMB: 60800, ramTotalMB: 65400 })');
      assert.equal(await reds(), 'CPU,RAM|RAM 93%');
      assert.match(await run("document.querySelector('.machine').title"), /^CPU 97%, 93% over 30 seconds\nRAM 93%, 59 of 64 GB\nCommit 61%, 32 of 53 GB\n/);
      await shot('bar-full-' + width);
      // The Computer card behind the mark: every kind of row, in columns, what nobody uses first.
      await call("load({ cpuPct: 28, cpuSpanPct: 31, ramPct: 64, ramUsedMB: 42100, ramTotalMB: 65400 })");
      await call("press('.machine')", 900);
      const heads = await run("[...document.querySelectorAll('.hidden-program .needs-title')].map((e) => e.innerText)");
      assert.deepEqual(heads, ['Review the map 1', 'Linux (WSL)', 'Prepare the gallery 3', 'Check the labels 2', 'Chrome your agents share', 'cards', 'Export the drawings 4', '6 quiet sessions',
        'Harbor, Windows, and your other programs', 'Kept by Windows, or shared between programs']);
      const first = await run("document.querySelector('.hidden-program').innerText.replace(/\\s+/g, ' ').trim()");
      assert.equal(first, 'Review the map 1 41% 6.7 GB gold_one.py8 running 25% 5.0 GB pytest6 running 15% 1.2 GB');
      assert.deepEqual(await run("[...document.querySelectorAll('.use-last')].map((e) => e.innerText)").then((all) => all.map((text) => text.replace(/^Open since .+/, 'Open since'))),
        ['Last used 2 h ago', 'Last used 47 min ago', 'In use', 'Last used 4 min ago', 'Last used 12 min ago', 'Open since']);
      assert.match(await run("document.querySelector('.use-idle').innerText.replace(/\\s+/g, ' ')"), /^3 hidden browsers not used for 10 minutes or more 2.2 GB Close 3$/);
      const rights = await run("['.use-cpu', '.use-size', '.use-end button'].map((q) => [...new Set([...document.querySelectorAll(q)].map((e) => Math.round(e.getBoundingClientRect().right)))].length)");
      assert.deepEqual(rights, [1, 1, 1], 'the processor, the memory, and the buttons stand in their columns');
      assert.ok(await run("[...document.querySelectorAll('.hidden-programs *')].every((e) => e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).textOverflow === 'ellipsis' || getComputedStyle(e).display === 'inline')"), 'nothing cut');
      const level = await run("[...document.querySelectorAll('.use-row:has(.needs-title)')].map((row) => { const mid = (e) => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return (b.top + b.bottom) / 2; }; return Math.abs(mid(row.querySelector('.needs-title')) - mid(row.querySelector('.use-size'))); })");
      assert.ok(Math.max(...level) <= 1, 'figures off the line of their name: ' + level.map((n) => n.toFixed(1)).join(' '));
      const names = await run("[...document.querySelectorAll('.use-name')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.innerText)");
      assert.ok(names.every((name) => name.startsWith('a-very-long')), 'a script that is not named in full: ' + names);
      await shot('computer-' + width);
      await run("document.querySelector('[data-group=quiet] .needs-open').click()");
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await run("document.querySelectorAll('.hidden-program').length"), 16, 'the quiet sessions open under their line');
      await run("document.querySelector('[data-group=rest]').scrollIntoView({ block: 'end' })");
      await shot('computer-end-' + width);
      await call("press('.machine')", 400);
      await call("press('[data-card=Plans]')", 700);
      const groups = await run("[...document.querySelectorAll('.island-plans .plan-usage-group')].map((g) => g.getAttribute('aria-label').split(' ')[0])");
      assert.deepEqual(groups, ['claude', 'codex', 'gemini', 'cursor'].filter((p) => groups.includes(p)), 'the order of the plans');
      assert.ok(groups.length > 1);
      assert.match(await run("document.querySelector('.island-plans').innerText"), /Codex[\s\S]*Default[\s\S]*0%[\s\S]*Work[\s\S]*41%/);
      assert.ok(await run(`(() => { const r = document.querySelector('.needs-panel').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`), 'the card fits');
      await shot('bar-usage-' + width);
      await call("key('Escape')");
      assert.ok(await run("!document.querySelector('.island-plans')"));
      // The side panel opens from a window's own buttons, for that window's session; the bar has no button for it.
      assert.ok(await run("!document.querySelector('.titlebar .sp-toggle') && document.querySelectorAll('.win2[data-session-id] .wh-ctl .sp-toggle').length === document.querySelectorAll('.win2[data-session-id]').length"), 'one in every window');
      const other = await run("document.querySelector('.win2[data-session-id]:not(.sel)').dataset.sessionId");
      await call(`document.querySelector('.win2[data-session-id="${other}"] .sp-toggle').click()`, 500);
      assert.ok(await run(`document.querySelector('.win2.sel').dataset.sessionId === ${JSON.stringify(other)} && !!document.querySelector('.sp') && document.querySelector('.win2.sel .sp-toggle').getAttribute('aria-pressed') === 'true'`), 'the panel of that session');
      await shot('bar-panel-' + width);
      await call("document.querySelector('.win2.sel .sp-toggle').click()", 400);
      assert.ok(await run("!document.querySelector('.sp') && document.querySelector('.win2.sel .sp-toggle').getAttribute('aria-pressed') === 'false'"), 'and closed again');
      console.log('bar ok', width, 'off the middle by', off, order.map(Math.round).join(' '));
    }
    return;
  }
  const geometry = () => run(`Array.from(document.querySelectorAll('.win2[data-session-id]'), e=>[e.offsetWidth,e.offsetHeight])`);
  // A narrow bar keeps its buttons and says the count on Now alone, so that counts as said.
  const bar = () => run("(b => b ? b.innerText + ' ' + (b.querySelector('[data-card=Now]')?.title || '') : '')(document.querySelector('.island-body'))");
  for (const [width,height,count] of [[956,574,2],[1422,889,2],[956,574,16],[1422,889,16]]) {
    if (process.argv.includes('--extras') && count !== 16) continue;
    const prefix = (process.argv.includes('--reading') ? 'reading-' : '') + width + '-' + count + '-';
    await setup(width,height,count);
    let dims = await geometry();
    const check = async (name, pattern, image = true) => {
      const text = await bar();
      console.log(prefix + name, text);
      if (pattern) assert.match(text, pattern);
      const issues = await run(`(() => {
        const errors = [];
        const body = document.querySelector('.island-body');
        if (body) {
          const box = body.getBoundingClientRect(), slot = body.parentElement.getBoundingClientRect();
          if (box.left < slot.left - 1 || box.right > slot.right + 1 || box.height > innerHeight * .7 + 1) errors.push('island exceeds slot');
          if (getComputedStyle(body).webkitAppRegion !== 'no-drag' || getComputedStyle(body.parentElement).webkitAppRegion !== 'drag') errors.push('drag area');
        }
        for (const e of document.querySelectorAll('.titlebar button,.island-row,.island-row *')) {
          if (e.closest('.needs-panel,[inert]')) continue;
          const r=e.getBoundingClientRect();
          if (!r.width) continue;
          if (r.left < -1 || r.right > innerWidth+1 || r.bottom > 57 || r.top < -1) errors.push(e.className + ' outside');
          if (e.matches('.needs-answers button') && e.scrollWidth > e.clientWidth + 1) errors.push('answer clipped');
          const s=getComputedStyle(e);
          if (!e.childElementCount && e.scrollWidth>e.clientWidth+2 && s.overflowX==='hidden' && s.textOverflow!=='ellipsis') errors.push(e.className+' clipped');
        }
        return errors;
      })()`);
      assert.deepEqual(issues, []);
      const crooked = await run('(' + fs.readFileSync(path.join(__dirname, 'lib', 'align.js'), 'utf8').trim() + ')()');
      assert.deepEqual(crooked.filter((s) => /island|needs|titlebar/.test(s)), [], prefix + name + ' off the line');
      // The words stand inside the bar, after its buttons.
      assert.ok(await run(`[...document.querySelectorAll('.island-said *')].filter((e) => e.offsetWidth).every((e) => { const r = e.getBoundingClientRect(), b = document.querySelector('.island-row').getBoundingClientRect(); return r.top >= b.top && r.bottom <= b.bottom && r.left >= document.querySelector('.island-said').getBoundingClientRect().left - 1; })`), prefix + name + ' words out of the bar');
      assert.deepEqual(await geometry(), dims);
      if (image) await shot(prefix + name);
    };
    if (!process.argv.includes('--extras')) {
      await proof.exercise({ ...harness, check, width, height, count, prefix });
      await setup(width, height, count);
      dims = await geometry();
      if (process.argv.includes('--cards')) continue;
    }
    if (count === 16) {
      await call("window.askLong()");
      await check('choices', /needs you/i);
      await call("press('[data-card=Now]')");
      assert.equal(await run("document.querySelectorAll('.needs-panel .needs-answers button').length"), 3);
      await call("document.querySelector('.needs-panel .needs-answers button').click()");
      await call("key('Escape')");
      assert.equal(await run('window.answer?.id'), 'ask-long');
      await call("ask(0);model(16,7)");
      await check('first', /fits/, false);
      // Advance the wall clock between arrivals. The first two-window
      // scenario separately waits through a real eight-second deadline.
      await call("window.realNow=Date.now;window.shift=0;Date.now=()=>realNow()+shift");
      for (let i = 0; i < 3; i++) await call("window.shift+=8100;window.dispatchEvent(new Event('focus'))");
      await check('burst', /4 more finished/);
      await call("window.shift+=8100;window.dispatchEvent(new Event('focus'))");
      await call("Date.now=window.realNow;model(16,0);window.answer=null");
      if (process.argv.includes('--extras')) continue;
      await setup(width, height, count);
      dims = await geometry();
    }
    await check('open', /open/);
    if (count === 16) {
      await call("document.querySelector('.win2.sel .tile-focus').click()");
      dims = await geometry();
    }
    await call("feed(0,'live')");
    await check('live', /working/);
    await call("document.querySelector('.turn-work summary').click()");
    assert.equal(await run("document.querySelectorAll('.conv-task').length"), 7);
    await check('plan', /working/);
    assert.ok(await run("Array.from(document.querySelectorAll('.conv-task-work .conv-act-main')).every(e => e.offsetHeight < 27)"));
    await call("feed(0,'large')");
    assert.equal(await run("document.querySelectorAll('.conv-task').length"), 40);
    await call("window.tileReads=[]");
    await call("feed(0,'results')");
    await check('results', /open/);
    assert.ok(await run("document.querySelector('[data-part=tests]').textContent.includes('1,549')"));
    assert.ok(await run("tileReads.length>0 && tileReads.length<=3 && [...document.querySelectorAll('.made-file img')].every(i=>i.naturalWidth>0)"));
    await call("Array.from(document.querySelectorAll('.made-more')).find(b=>b.offsetWidth).click()");
    await call("document.querySelector('[title$=\"Gone.pdf\"]').scrollIntoView({block:'center'})");
    assert.ok(await run("!!document.querySelector('.made-name')"));
    await call("document.querySelector('.turn-made').scrollTo(0,0);document.querySelector('.turn-made').scrollIntoView({block:'center'})");
    await check('files', /open/);
    if (count === 2) {
      await call("document.querySelector('.made-file').click()");
      assert.equal(await run("window.viewed"), "C:/example/East.png");
      await call("document.querySelector('.sp [aria-label=\"Close panel\"]').click()");
      await call("document.querySelector('.made-file[title$=\"final.pdf\"]').click()");
      assert.equal(await run("window.viewed"), "C:/example/Route-map-final.pdf");
      await call("document.querySelector('.sp [aria-label=\"Close panel\"]').click()");
    }
    await call("Array.from(document.querySelectorAll('.made-more')).find(b=>b.offsetWidth).click()");
    await call("const more=document.querySelector('.totals-more'); if(more?.offsetWidth)more.click()");
    await call("document.querySelector('[data-part=sources]').click()");
    assert.equal(await run("document.querySelectorAll('.turn-result a').length"), 2);
    await check('sources', /open/);
    assert.ok(await run("!document.querySelector('.turn-totals').innerText.includes('Less')"));
    await call("document.querySelector('[data-part=sources]').click()");
    assert.equal(await run("document.querySelectorAll('.turn-result a').length"), 0);
    await call("feed(0,'failed')");
    assert.equal(await run("document.querySelector('[data-part=tests]').textContent"), '2 tests failed');
    await call("feed(0,'many');window.tileReads=[]");
    await call("document.querySelector('[data-part=sources]').click()");
    assert.equal(await run("document.querySelectorAll('.turn-result a').length"), 20);
    await call("document.querySelector('.work-next').click()");
    assert.equal(await run("document.querySelectorAll('.turn-result a').length"), 40);
    await call("Array.from(document.querySelectorAll('.made-more')).find(b=>b.offsetWidth).click()");
    assert.ok(await run("document.querySelectorAll('.made-file').length===60 && tileReads.length<24"));
    await call("feed(0,'code')");
    await check('code', /open/);
    await call("document.querySelector('.output-tools [aria-expanded]').click();document.querySelector('.output-tools [aria-pressed]').click()");
    assert.equal(await run("document.querySelectorAll('.conv-output pre.wrapped > span').length"), 180);
    await call("feed(0,'output')");
    await call("document.querySelector('.conv-act-row.can-open').click()");
    await check('output', /open/);
    assert.ok(await run("document.querySelector('.output-failed')?.innerText.includes('not ok')"));
    if (count === 16) {
      await call("document.querySelector('.win2.sel .tile-focus').click()");
      dims = await geometry();
    }
    await call("feed(0,'quiet')");
    await check('quiet', /working/);
    assert.ok(await run("!document.querySelector('.win2.sel .live-work small') && document.querySelector('.win2.sel .runstate-verb').textContent.includes('quiet')"));
    await call("feed(0);feed(1,'quiet')");
    await check('elsewhere', /no sign/);
    await call("feed(1);ask(1,0)");
    await check('selected', /open/);
    await call("key('.',true)");
    await check('selected-count', /needs you/);
    await call("key('Escape');ask(0)");
    await call("feed(0,'idle');connection({error:'offline'})");
    await check('service', /disconnected/);
    await call("connection('ok');feed(0,'live');model(16,1)");
    await check('done', /fits/);
    assert.ok(await run("document.querySelector('.island-row').offsetWidth <= 760"));
    if (width === 956 && count === 2 && !process.argv.includes('--reading')) {
      await pause(6400);
      assert.match(await bar(), /fits/);
      await pause(1700);
      assert.doesNotMatch(await bar(), /fits/);
      assert.ok(await run("!!document.querySelector('.needs-dot.update')"));
      await check('folded', /working/);
    }
    await call("window.longTitle=true;window.hasWorker=true;ask(2);model(16,3)");
    await check('question', /2 need you/);
    await call("window.dispatchEvent(new Event('blur'));const clock=Date.now;Date.now=()=>clock()+7800000;window.dispatchEvent(new Event('focus'));Date.now=clock;document.querySelector('.ubar-input').focus();key('.',true)");
    await call("press('[data-card=Now]')");
    assert.match(await run("document.querySelector('.needs-panel')?.innerText || ''"), /You were away 2 h 10 min/);
    assert.ok(await run("document.activeElement.matches('[data-card=Now]')"));
    await check('panel', /Needs you/);
    await call("document.querySelector('.needs-panel').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));window.longTitle=false;model(16,5)");
    assert.ok(await run("document.querySelector('.needs-panel').innerText.includes('Long title')"));
    await call("document.querySelector('.needs-panel').dispatchEvent(new PointerEvent('pointerout',{bubbles:true}))");
    await call("key('Escape')");
    await call("key('Escape')");
    await call("press('[data-card=Now]')");
    await call("document.querySelector('.needs-panel .needs-answers button').click()");
    assert.match(await run('window.answer?.id'), /^ask-/);
    await call("key('Escape')");
    await call('ask(0)');
    assert.ok(await run("!document.querySelector('.needs-panel') && document.activeElement.matches('.ubar-input')"));
    await call("key('.',true)");
    await call("press('[data-card=Now]')");
    await call("document.querySelector('.needs-updates button').click()");
    await call("document.querySelector('.ubar-input').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
    assert.ok(await run("!document.querySelector('.needs-dot.update')"));
    assert.ok(await run("!document.querySelector('.needs-panel')"));
    await call("document.querySelector('.tile-close').click()");
    assert.equal((await geometry()).length,count-1);
    assert.match(await bar(), /Undo/);
    await shot(prefix+'undo');
    await call("Array.from(document.querySelectorAll('.island-body button')).find(b=>b.innerText==='Undo').click()");
    assert.equal((await geometry()).length,count);
    await call("feed(0)");
    const order = () => run("Array.from(document.querySelectorAll('.win2[data-session-id]'), el=>el.dataset.slot)");
    const prior = await order();
    await call(`{
      const tiles = document.querySelectorAll('.win2[data-session-id]');
      const point = (e) => { const r = e.getBoundingClientRect(); return {button:2,bubbles:true,clientX:r.x+r.width/2,clientY:r.y+r.height/2}; };
      tiles[0].querySelector('.wh').dispatchEvent(new PointerEvent('pointerdown',point(tiles[0])));
      window.dispatchEvent(new PointerEvent('pointermove',point(tiles[1])));
    }`);
    await call("window.dispatchEvent(new PointerEvent('pointerup',{button:2}))");
    assert.notDeepEqual(await order(),prior);
    await check('move', /Moved a session/);
    await call("Array.from(document.querySelectorAll('.island-body button')).find(b=>b.innerText==='Undo').click()");
    assert.deepEqual(await order(),prior);
    await call("window.dispatchEvent(new CustomEvent('harbor-action',{detail:{text:'Message set for later',label:'Open',id:'example-0',waiting:true}}))");
    await check('later', /set for later/);
    await call("window.dispatchEvent(new CustomEvent('harbor-action',{detail:{text:'Message back in draft',label:'Open',id:'example-0'}}))");
    await check('draft', /back in draft/);
    await call("key('F8')");
    assert.equal(await bar(),'');
    await shot(prefix+'hidden');
    await call("key('F8')");
    assert.equal(await bar(),'');
    await call("key('F8')");
    assert.ok(await bar());
    if (process.argv.includes('--quick')) return;
  }
  if (!process.argv.includes('--extras')) proof.sheets(harness);

}
if (!process.versions.electron) {
  fs.mkdirSync(out, { recursive: true });
  const logName = process.argv.includes('--bench') ? 'bench.log' : 'drive.log';
  fs.writeFileSync(path.join(out, logName), '');
  const profile = fs.mkdtempSync(path.join(out, 'proof-'));
  const env = { ...process.env, HARBOR_BEACON_HOMES: profile, ISLAND_LOG: logName };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = require('node:child_process').spawnSync(require('electron'), ['--remote-debugging-port=9371', '--force-device-scale-factor=1.8', '--user-data-dir=' + profile, __filename, ...process.argv.slice(2)],
    { windowsHide: true, stdio: 'inherit', timeout: 930000, env });
  // Joining a Windows path changes forward slashes even for a disposable home.
  if (path.dirname(profile) === out && path.basename(profile).startsWith('proof-')) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  console.log(fs.readFileSync(path.join(out, logName), 'utf8').slice(-2400));
  process.exitCode = child.status ?? 1;
} else {
  const { app, BrowserWindow } = require('electron');
  require('electron').protocol.registerSchemesAsPrivileged([{ scheme: 'harbor-image', privileges: { standard: true, secure: true } }]);
  const log = (...args) => fs.appendFileSync(path.join(out, process.env.ISLAND_LOG), args.map((a) => a?.stack || JSON.stringify(a)).join(' ') + '\n');
  console.log = console.error = log;
  process.on('uncaughtException', (e) => { log(e); app.exit(1); });
  setTimeout(() => { log('drive deadline'); app.exit(1); }, 900000);
  app.whenReady().then(() => drive(BrowserWindow)).then(() => app.exit(process.exitCode || 0), (e) => { console.error(e); app.exit(1); });
}
