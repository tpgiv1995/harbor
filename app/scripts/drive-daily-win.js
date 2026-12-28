'use strict';

// Run only on a free machine. The app main process and all CLI entry points
// stay out of this drive. Use the production renderer, transcript provider,
// paste reader and writer, and a recording transport in a disposable profile.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const scratch = path.resolve(process.env.HARBOR_DRIVE_DIR || path.join(require('node:os').tmpdir(), 'harbor-daily'));
const home = path.join(scratch, 'minihome');
const out = path.join(scratch, 'daily');
const bin = path.resolve(root, '../bin/harbor-msg').replaceAll('\\', '/');
const measure = process.argv.includes('--measure');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const id = n => '00000000-0000-0000-0000-' + String(n + 1).padStart(12, '0');
const log = (...args) => fs.appendFileSync(path.join(out, 'daily.log'), args.join(' ') + '\n');
const folder = path.join(home, 'daily-example');
const sample = path.join(folder, 'sample.png');
const transcript = path.join(folder, 'daily.jsonl');

if (!process.versions.electron) {
  assert.notEqual(path.resolve(home), path.resolve(require('node:os').userInfo().homedir), 'needs its own home folder');
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(folder, { recursive: true });
  if (!measure) fs.writeFileSync(path.join(out, 'daily.log'), '');
  const env = { ...process.env, HOME: home, USERPROFILE: home, HARBOR_E2E: '1',
    HARBOR_NO_DAEMON_START: '1', HARBOR_NO_VOICE: '1', HARBOR_NO_TITLER: '1',
    HARBOR_NO_USAGE_FETCH: '1', HARBOR_NO_MODEL_DISCOVERY: '1',
    HARBOR_CONFIG_FILE: path.join(folder, 'settings.json'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CODEX_HOME: path.join(home, '.codex'), HARBOR_CONTEXT_DIR: path.join(folder, 'context') };
  delete env.ELECTRON_RUN_AS_NODE;
  const profile = fs.mkdtempSync(path.join(home, 'daily-profile-'));
  try {
    const child = spawnSync(require('electron'), ['--remote-debugging-port=9381', '--remote-debugging-address=127.0.0.1',
      '--force-device-scale-factor=1.8', '--user-data-dir=' + profile, __filename, ...process.argv.slice(2)],
    { windowsHide: true, env, stdio: 'inherit', timeout: 600000 });
    console.log(fs.readFileSync(path.join(out, 'daily.log'), 'utf8'));
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    if (path.dirname(profile) === home && path.basename(profile).startsWith('daily-profile-')) {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  }
} else {
  assert.equal(process.env.USERPROFILE, home);
  assert.equal(process.env.HOME, home);
  assert.equal(process.env.HARBOR_CONFIG_FILE, path.join(folder, 'settings.json'));
  const electron = require('electron');
  const { app, protocol } = electron;
  app.disableHardwareAcceleration();
  protocol.registerSchemesAsPrivileged([{ scheme: 'harbor-image', privileges: {
    standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
  } }]);
  const fail = error => { log(error.stack || error); app.exit(1); };
  process.on('uncaughtException', fail);
  setTimeout(() => fail(Error('Drive deadline')), 570000);
  app.whenReady().then(() => drive(electron)).then(() => app.exit(0), fail);
}

// Runs in the isolated page before the renderer loads.
function fixture(id, bin, folder, picture) {
  localStorage.clear();
  const profile = { id: 'test', provider: 'claude', label: 'Test', letter: 'T', isDefault: true };
  const provider = { defaultModel: 'opus', defaultEffort: 'high', models: [{ value: 'opus', label: 'Opus' }],
    efforts: ['high'], profiles: [profile], defaultProfile: 'test' };
  const options = { profiles: [profile], providers: { claude: provider, codex: { ...provider, profiles: [] } },
    defaults: { provider: 'claude', model: 'opus', effort: 'high' } };
  const prefs = { firstCommand: '' };
  const hooks = {}, replies = {
    'setup.state': { completed: true, preferences: prefs },
    'sidebar.getState': { model: { projects: [], liveProjects: [] }, version: 1 },
    'session.newOptions': options, 'session.messagePath': bin, 'session.later': { ok: true, items: [] },
    'transcript.open': { ok: true }, 'links.get': {}, 'daemon.getBanner': 'ok',
    'usage.getAll': { plans: [] }, 'usage.getPlans': { plans: [] }, 'accounts.readEmails': {},
    'orchestration.watchSummaries': {}, 'asks.list': [],
  };
  window.sent = [];
  window.id = id;
  window.saved = [];
  const bridge = (action, args) => new Promise((resolve, reject) => {
    const key = 'daily_' + ++serial;
    window[key] = result => { delete window[key]; result.error ? reject(Error(result.error)) : resolve(result.value); };
    window.daily(JSON.stringify({ key, action, args }));
  });
  let serial = 0;
  const element = selector => document.querySelector(selector);
  window.el = element;
  window.selected = () => element('.win2.sel').dataset.sessionId;
  window.input = () => element('.ubar-input').textContent;
  window.refresh = (count = 16, suffix = '') => {
    const sessions = Array.from({ length: count }, (_, n) => ({
      id: id(n), project: 'Workshop', home: 'test', provider: 'claude', cwd: 'C:/example/Workshop',
      title: n === 0 ? 'Route map' + suffix : n === 1 ? 'Gallery labels' : 'Drawing ' + n,
      lastActiveMs: Date.now() - n * 60000, lastActive: new Date(Date.now() - n * 60000).toISOString(),
      isHistorical: true, isLive: n < 16, paneId: n < 16 ? 'pane' + n : null, workspaceId: 'desk' + n,
    }));
    const model = { projects: [{ label: 'Workshop', sessions, sessionCount: count, hasLive: true,
      lastActiveMs: Date.now() }], liveProjects: [], grouping: 'project' };
    window.__setSidebarModelForTest(model);
    window.__setRailModelForTest(model);
  };
  window.feed = (sessionId, text, images) => window.__setTranscriptForTest(sessionId, {
    blocks: [{ key: 'b9999', kind: 'user', text, images, ts: new Date().toISOString() }],
    header: { processAlive: true, working: false, contextPct: 37 },
  });
  window.watchList = () => {
    window.flashed = false;
    new MutationObserver(changes => {
      if (changes.some(c => [...c.addedNodes].some(n => n.matches?.('.window-switch')))) window.flashed = true;
    }).observe(document.body, { childList: true, subtree: true });
  };
  window.harbor = new Proxy({ e2e: true }, { get(api, group) {
    if (group in api) return api[group];
    return api[group] = new Proxy({}, { get(_, method) {
      const key = group + '.' + method;
      if (/^(on|subscribe)/.test(method)) return listener => {
        hooks[key] = listener;
        return () => { if (hooks[key] === listener) delete hooks[key]; };
      };
      if (key === 'setup.savePreferences') return async ({ preferences }) => {
        Object.assign(prefs, preferences);
        await bridge('settings', prefs);
        return { ok: true, preferences: { ...prefs } };
      };
      if (key === 'capabilities.get') return async ({ provider }) => ({ ok: true,
        capabilities: { commands: provider === 'claude' ? [{ name: '/prepare' }] : [] } });
      if (key === 'session.newInProject') return async data => {
        window.lastLaunch = data;
        // Alternate between two stand-in panes to keep the same grid during launch.
        hooks[key.replace('newInProject', 'onLaunched')]({ ...data, sessionId: selected() === id(0) ? id(1) : id(0), cwd: folder });
        return { ok: true };
      };
      if (key === 'session.send') return async payload => {
        sent.push(payload);
        feed(payload.sessionId, payload.text);
        return { ok: true };
      };
      if (key === 'transcript.messages') return args => bridge('messages', args);
      if (key === 'clipboard.saveImage') return async ({ buffer, ext }) => {
        const file = await bridge('save', { bytes: Array.from(new Uint8Array(buffer)), ext });
        saved.push(file);
        return file;
      };
      if (key === 'clipboard.imageDataUri') return args => bridge('read', args);
      if (key === 'panel.read') return async ({ action }) => action === 'view'
        ? { ok: true, kind: 'image', title: 'Sample', path: 'Sample.png', url: picture }
        : { ok: true, updates: [], items: [{ path: 'Sample.png', title: 'Sample', kind: 'image', at: Date.now(), bytes: 512 }] };
      return async () => replies[key] ?? null;
    } });
  } });
}

async function drive({ BrowserWindow, nativeImage, protocol }) {
  const { createImageWriter, createImageReader } = require('../src/main/clipboard-images.js');
  const provider = require('../src/main/providers/transcript.js').createTranscriptProvider({
    contextCacheDir: path.join(folder, 'context'),
    getSessionMeta: async () => ({ path: transcript, provider: 'claude', cwd: folder }),
  });
  const store = path.join(folder, 'pastes');
  const save = createImageWriter({ cacheDir: store }), read = createImageReader({ cacheDir: store });
  const png = nativeImage.createFromPath(path.join(root, 'assets/icon-128.png')).resize({ width: 1200, height: 800 }).toPNG();
  fs.writeFileSync(sample, png);
  const picture = 'data:image/png;base64,' + png.toString('base64');
  const data = Array.from({ length: 302 }, (_, i) => JSON.stringify({
    type: 'user', promptSource: 'typed', timestamp: new Date(Date.now() - (302 - i) * 60000).toISOString(),
    message: { role: 'user', content: i === 301 ? [{ type: 'text', text: 'Latest draft' },
      { type: 'image', source: { type: 'base64', data: png.toString('base64'), media_type: 'image/png' } }] :
      i === 300 ? 'Previous draft' : 'Map number ' + i },
  }));
  data.push(JSON.stringify({ type: 'user', message: { content: '[from: test] relay' } }));
  fs.writeFileSync(transcript, data.join('\n') + '\n');
  assert.ok((await provider.open(id(0))).ok);
  protocol.handle('harbor-image', () => new Response(png, { headers: {
    'content-type': 'image/png', 'access-control-allow-origin': '*',
  } }));
  const win = new BrowserWindow({ width: 1422, height: 889, show: false, focusable: false, skipTaskbar: true,
    webPreferences: { offscreen: true, sandbox: true, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('show', () => { throw Error('Visible window'); });
  await wc.loadURL('about:blank');
  const dev = wc.debugger;
  dev.attach('1.3');
  const send = (name, args = {}) => dev.sendCommand(name, args);
  const run = code => wc.executeJavaScript(code);
  const call = async code => { await run(code + ';void 0'); await pause(120); };
  const until = async code => {
    for (let i = 0; i < 100; i++) { if (await run('Boolean(' + code + ')')) return; await pause(55); }
    throw Error('Timed out waiting for ' + code);
  };
  const actions = {
    settings: prefs => fs.promises.writeFile(process.env.HARBOR_CONFIG_FILE, JSON.stringify(prefs)),
    save: args => save(Buffer.from(args.bytes), args.ext), read: args => read(args.path),
    messages: args => provider.messages(args),
  };
  dev.on('message', async (_, method, params) => {
    if (method !== 'Runtime.bindingCalled' || params.name !== 'daily') return;
    const { key, action, args } = JSON.parse(params.payload);
    assert.match(key, /^daily_\d+$/);
    let reply;
    try { reply = { value: await actions[action](args) }; } catch (e) { reply = { error: e.message }; }
    await run('window.' + key + '?.(' + JSON.stringify(reply) + ')');
  });
  await send('Runtime.enable');
  await send('Runtime.addBinding', { name: 'daily' });
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + fixture + ')(' + id + ',' +
    [bin, folder, picture].map(v => JSON.stringify(v)).join(',') + ')' });
  const setup = async (width, height, n, dist = 'dist', count = 16) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1.8, mobile: false });
    await win.loadFile(path.join(root, dist, 'index.html'));
    await until('window.__setSidebarModelForTest && window.__setRailModelForTest && window.__harborOpenSession');
    await pause(350);
    await call('refresh(' + count + ')');
    await call('for(let i=' + (n - 1) + ';i>=0;i--) __harborOpenSession(id(i))');
    await until('document.querySelectorAll(".win2").length===' + n);
    await call('for(let i=0;i<' + n + ';i++) feed(id(i),"Map ready")');
    assert.equal(await run('selected()'), id(0));
    assert.deepEqual(await run('[innerWidth,innerHeight,Math.round(devicePixelRatio*10)]'), [width,height,18]);
  };
  if (measure) {
    provider.closeAll();
    await measureOpen();
    for (const dist of ['dist-daily-base', 'dist', 'dist', 'dist-daily-base']) {
      await setup(1422, 889, 16, dist, 3500);
      const times = await run('(async () => { const samples = []; for(let n=0;n<66;n++) {' +
        'await new Promise(requestAnimationFrame); const title=el(".win2.sel .ti"), suffix=" change-"+n;' +
        'const t=performance.now(); await new Promise(resolve=>{const observer=new MutationObserver(()=>{' +
        'if(title.textContent.endsWith(suffix)){observer.disconnect();resolve()}});' +
        'observer.observe(title,{subtree:true,characterData:true,childList:true});refresh(3500,suffix)});' +
        'document.body.getBoundingClientRect();samples.push(performance.now()-t)}return samples.slice(6).sort((a,b)=>a-b)})()');
      log(dist, 'refresh milliseconds median', (times[29] + times[30]) / 2, 'p95', times[56]);
    }
    return;
  }
  const dispatch = async (type, key, modifiers = 0) => {
    const codes = { Control: 17, Shift: 16, Tab: 9, Escape: 27, Enter: 13, ArrowUp: 38, ArrowDown: 40,
      Backspace: 8, End: 35, F6: 117 };
    await send('Input.dispatchKeyEvent', { type, key, modifiers, windowsVirtualKeyCode: codes[key] || key.toUpperCase().charCodeAt(0),
      code: key === 'Control' ? 'ControlLeft' : key === 'Shift' ? 'ShiftLeft'
        : /^[a-z]$/i.test(key) ? 'Key' + key.toUpperCase() : /^\d$/.test(key) ? 'Digit' + key : key });
  };
  const press = async (key, mods = 0) => {
    await dispatch('rawKeyDown', key, mods);
    await dispatch('keyUp', key, mods);
    await pause(80);
  };
  const ctrl = async key => {
    await dispatch('rawKeyDown', 'Control', 2);
    await press(key, 2);
    await dispatch('keyUp', 'Control');
    await pause(130);
  };
  const type = async text => { await send('Input.insertText', { text }); await pause(110); };
  const click = async selector => {
    const target = 'el(' + JSON.stringify(selector) + ')';
    await until(target);
    await call(target + '.scrollIntoView({block:"center"})');
    // A small window follows its newest line: press a part that is in view.
    const xy = await run('((e)=>{const r=e.getBoundingClientRect(),p=[.5,.8,.95,.2,.05].map(f=>({x:r.left+r.width/2,y:r.top+r.height*f}));' +
      'return p.find(q=>e.contains(document.elementFromPoint(q.x,q.y)))||p[0]})(' + target + ')');
    await mouse('mousePressed', xy);
    await mouse('mouseReleased', xy);
    await pause(160);
  };
  const mouse = (type, xy) => send('Input.dispatchMouseEvent', {
    type, ...xy, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
  });
  const draw = async (x, y, u = x, v = y) => {
    await until('el(".picture-paper canvas")');
    const r = await run('el(".picture-paper canvas").getBoundingClientRect().toJSON()');
    const xy = (a,b) => ({ x: r.left + r.width * a, y: r.top + r.height * b });
    await mouse('mousePressed', xy(x, y));
    await mouse('mouseMoved', xy(u, v));
    await mouse('mouseReleased', xy(u, v));
    await pause(75);
  };
  const focus = () => until('document.activeElement===el(".ubar-input")');
  const sizes = () => run('[...document.querySelectorAll(".win2")].map(e=>[e.offsetWidth,e.offsetHeight]).sort()');
  const clear = async () => { await click('.ubar-input'); await ctrl('a'); await press('Backspace'); await until('!input()'); };
  const last = async text => {
    const before = await run('sent.length');
    await press('Enter');
    await until('sent.length===' + (before + 1));
    assert.equal(await run('sent.at(-1).text'), text);
    await focus();
  };
  for (const [width, height] of [[956,574], [1422,889]]) {
    const shots = [];
    for (const count of [2,16]) {
      log(width, height, count, 'windows');
      await setup(width, height, count);
      const grid = await sizes();
      const check = async () => assert.deepEqual(await sizes(), grid, 'grid geometry changed');
      const shot = async name => {
        await pause(120);
        await check();
        assert.ok(!win.isVisible() && !win.isFocused());
        const file = path.join(out, [width, count, name].join('-') + '.jpg');
        const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 93 });
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        assert.ok(Math.abs(nativeImage.createFromPath(file).getSize().width - width * 1.8) < 2);
        shots.push(file);
        log('Captured', path.basename(file));
      };
      await focus();
      await type('Keep my draft');
      await click('.win2[data-session-id="' + id(1) + '"] .ti');
      await until('selected()===id(1)');
      await call('watchList()');
      await ctrl('Tab');
      await focus();
      assert.equal(await run('input()'), 'Keep my draft');
      await ctrl('Tab');
      assert.ok(await run('selected()===id(1) && !input() && !flashed'));
      await dispatch('rawKeyDown', 'Control', 2);
      await press('Tab', 2);
      await press('Tab', 2);
      await until('el(".window-switch")');
      await shot('windows');
      await press('Tab', 10);
      assert.equal(await run('el(".window-switch [aria-selected=true] .switch-name").textContent'), 'Route map');
      await press('Escape', 2);
      await dispatch('keyUp', 'Control');
      assert.equal(await run('selected()'), id(1));
      const numbered = await run("[...document.querySelectorAll('.win2')].find(e=>e.dataset.slot==='0').dataset.sessionId");
      await ctrl('1');
      assert.equal(await run('selected()'), numbered);
      if (numbered !== id(1)) await ctrl('Tab');
      await until('selected()===id(1)');
      await click('.win2[data-session-id="' + id(0) + '"] .ti');
      await ctrl('Tab');
      await until('selected()===id(1)');
      await click('.win2.sel .tty');
      await until('el(".tile-tty textarea")');
      await call('el(".tile-tty textarea").focus()');
      await until('document.activeElement===el(".tile-tty textarea")');
      await ctrl('Tab');
      await focus();
      assert.equal(await run('selected()'), id(0));
      await ctrl('Tab');
      await click('.win2.sel .tty');
      await click('.ubar-input');
      await ctrl('j');
      await until('el(".sp")');
      await call('el(".sp").focus()');
      await until('document.activeElement===el(".sp")');
      await ctrl('Tab');
      await focus();
      assert.equal(await run('selected()'), id(0));
      await click('.sp-artifact');
      await click('[aria-label="Preview options"]');
      await call('[...document.querySelectorAll(".pv-menu button")].find(e=>e.innerText==="Mark up").click()');
      await press('n');
      await draw(.25,.25);
      await press('Escape');
      await until('el(".image-chip-open")');
      await click('[aria-label="Close panel"]');
      await shot('panel-draft');
      await click('.image-chip-remove');
      await clear();
      await call('feed(id(0),"See picture",[{dataUri:' + JSON.stringify(picture) + '}])');
      await click('.win2.sel .conv-img-btn');
      await click('.conv-lightbox-copy');
      await press('a');
      await draw(.2,.2,.6,.6);
      await shot('conversation-mark');
      await press('Escape');
      await until('el(".image-chip-open")');
      await click('.image-chip-remove');
      const drop = { items: [], files: [sample], dragOperationsMask: 1 };
      for (const type of ['dragEnter','dragOver','drop']) {
        await send('Input.dispatchDragEvent', { type, x: width / 2, y: height / 2, data: drop });
      }
      await click('.image-chip-open');
      await press('b');
      await draw(.12,.12,.5,.55);
      await press('a');
      await draw(.8,.8,.5,.55);
      await press('n');
      await draw(.28,.3);
      await draw(.75,.34);
      await ctrl('z');
      await draw(.7,.33);
      await shot('marks');
      await click('.image-preview-head button:last-child');
      await until('!el(".image-preview")');
      const marked = await run('saved.at(-1)');
      assert.equal(path.dirname(marked), store);
      const decoded = nativeImage.createFromPath(marked);
      assert.deepEqual(decoded.getSize(), nativeImage.createFromBuffer(png).getSize());
      assert.notDeepEqual(decoded.toBitmap(), nativeImage.createFromBuffer(png).toBitmap());
      assert.ok(fs.readFileSync(sample).equals(png));
      await click('.image-chip-open');
      await until('el(".picture-paper canvas")');
      await shot('reopen');
      await ctrl('z');
      await press('Escape');
      await until('!el(".image-preview")');
      assert.notEqual(await run('saved.at(-1)'), marked);
      await click('.image-chip-open');
      await until('el(".picture-paper canvas")');
      await click('.image-preview-head button:nth-last-child(2)');
      await press('Escape');
      await until('!el(".image-preview")');
      await click('.image-chip-remove');
      await click('.ubar-input');
      await focus();
      await type('Ask @Gall');
      await until('el(".slash-ac")');
      await shot('picker');
      await press('Enter');
      await until('el(".ubar-input [data-point]")');
      await press('Backspace');
      assert.equal(await run('input().trim()'), 'Ask');
      await clear();
      await type('Ask @Gall');
      await click('.slash-ac [role=option]');
      await shot('chip');
      const expected = 'Ask [Session "Gallery labels" (claude, ' + id(1) + ') node ' +
        (bin.includes(' ') ? JSON.stringify(bin) : bin) + ' send --to ' + id(1) + ']';
      await last(expected);
      await until('el(".win2.sel .conv-user .point-chip")');
      await shot('sent');
      await type('@Gall');
      await press('Escape');
      assert.equal(await run('input()'), '@Gall');
      await clear();
      await call('__setAsksForTest([{id:"ask",sessionId:id(1),at:Date.now(),kind:"ask",questions:[{question:"Which view?",options:[{index:0,label:"Map"},{index:1,label:"Gallery"}]}]}])');
      await press('F6');
      await until('selected()===id(1)');
      await click('.ubar-input');
      await press('ArrowUp');
      assert.equal(await run('input()'), '');
      await call('__setAsksForTest([])');
      await ctrl('Tab');
      await focus();
      await until('selected()===id(0)');
      await press('ArrowUp');
      await until('input()==="Latest draft" && el(".image-chip-open")');
      await shot('recall');
      await press('ArrowUp');
      await until('input()==="Previous draft" && !el(".image-chip-open")');
      await press('ArrowDown');
      await until('input()==="Latest draft"');
      await press('ArrowDown');
      await until('!input() && !el(".image-chip-open")');
      await ctrl('f');
      await until('document.querySelectorAll(".own-list button").length===302');
      await shot('history');
      await press('ArrowUp');
      await press('Enter');
      await until('el(".win2.sel [data-flash=true]")');
      assert.ok(await run('el("[data-flash=true]").innerText.includes("Map number 0")'));
      await shot('jump');
      await click('.archive-latest');
      await ctrl('f');
      await type('Gallery');
      await until('el(".conv-hit")');
      await shot('find');
      await press('Escape');
      await focus();
      await click('.app-menu-btn');
      await click('[data-action="preferences"]');
      await click('[name="firstCommand"]');
      await type('prepare');
      await shot('preference');
      await click('.prefs-panel .help-close');
      const config = async () => {
        await click('.app-menu-btn');
        await click('[data-action^="new-session:"]');
        await until('el("[name=catchUp]")');
      };
      await config();
      await click('.new-session-providers button:nth-child(2)');
      assert.ok(await run('!el("[name=catchUp]")'));
      await click('.new-session-providers button:first-child');
      await click('[name=catchUp]');
      await shot('catch-up');
      await click('.new-session-start');
      await until('el(".first-command")');
      await focus();
      await type('Draw a box');
      await shot('start');
      await last('/prepare Draw a box');
      await until('!el(".first-command")');
      await type('Again');
      await last('Again');
      for (const [words, expected] of [['', '/prepare'], ['/help', '/help'], ['Skip', 'Skip']]) {
        await config();
        assert.ok(await run('el("[name=catchUp]").checked'));
        await click('.new-session-start');
        await until('el(".first-command")');
        if (words === 'Skip') await click('.first-command');
        await focus();
        if (words) await type(words);
        await last(expected);
      }
      await check();
    }
    sheet(nativeImage, width, shots);
  }
  provider.closeAll();
  log('Assertions passed. Inspect all pictures before accepting the result.');
}

// Scope the read to the named transcript. Compare the two parser versions
// against the same unchanged file, clearing parser snapshots before each open.
// No transcript contents, names or paths are written to the report.
async function measureOpen() {
  const file = process.env.HARBOR_DAILY_TRANSCRIPT;
  const kind = process.env.HARBOR_DAILY_PROVIDER;
  assert.ok(file && path.isAbsolute(file) && /\.jsonl(?:\.zst)?$/.test(file), 'Specify a transcript');
  assert.ok(['claude', 'codex', 'gemini', 'cursor'].includes(kind), 'Specify the provider');
  const filename = require.resolve('../src/main/providers/transcript.js');
  const old = spawnSync('git', ['show', '5c084978:app/src/main/providers/transcript.js'],
    { cwd: root, windowsHide: true, encoding: 'utf8' });
  assert.equal(old.status, 0);
  const Module = require('node:module');
  const base = new Module(filename);
  base.filename = filename;
  base.paths = Module._nodeModulePaths(path.dirname(filename));
  base._compile(old.stdout, filename);
  const versions = [base.exports, require(filename)];
  const values = [[], []];
  const before = await fs.promises.stat(file);
  const labels = ['5c084978', 'daily'];
  for (const i of [0, 1, 1, 0, 0, 1, 1, 0]) {
    versions[i].clearPrefixSeedCache();
    const reader = versions[i].createTranscriptProvider({
      getSessionMeta: async () => ({ path: file, provider: kind }),
      contextCacheDir: path.join(folder, 'context'),
    });
    try {
      let drawn = 0;
      reader.emitter.on('update', update => { drawn += update.replace?.length || 0; });
      const t = performance.now();
      const result = await reader.open(id(0), { provider: kind });
      const elapsed = performance.now() - t;
      assert.ok(result.ok && drawn > 0, 'No first page');
      values[i].push(elapsed);
      if (i === 1) {
        const start = performance.now();
        const list = await reader.messages({ sessionId: id(0) });
        assert.ok(list.ok);
        log('Your messages elapsed ms', performance.now() - start);
      }
    } finally { reader.closeAll(); }
  }
  const after = await fs.promises.stat(file);
  assert.ok(before.size === after.size && before.mtimeMs === after.mtimeMs, 'Transcript changed during comparison');
  for (const [i, samples] of values.entries()) {
    samples.sort((a, b) => a - b);
    log(labels[i], 'transcript bytes', before.size, 'median cold parser open ms', (samples[1] + samples[2]) / 2);
  }
}

function sheet(nativeImage, width, files) {
  const cell = Math.round(width * 1.15);
  const h = nativeImage.createFromPath(files[0]).resize({ width: cell }).getSize().height;
  const size = { width: 2 * cell, height: Math.ceil(files.length / 2) * h };
  const bitmap = Buffer.alloc(size.width * size.height * 4);
  files.forEach((file, n) => {
    const data = nativeImage.createFromPath(file).resize({ width: cell, height: h }).toBitmap();
    for (let row = 0; row < h; row++) {
      const offset = ((Math.floor(n / 2) * h + row) * size.width + n % 2 * cell) * 4;
      data.copy(bitmap, offset, row * cell * 4, (row + 1) * cell * 4);
    }
  });
  fs.writeFileSync(path.join(out, 'sheet-' + width + '.jpg'), nativeImage.createFromBitmap(bitmap, size).toJPEG(95));
}
