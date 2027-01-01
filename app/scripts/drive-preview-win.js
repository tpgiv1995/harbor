'use strict';

// Drive the isolated app and its loopback site through a hidden window.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { VERIFY, ownedRoot, hiddenMain, captureEnv, stopChild } = require('./lib/capture-runtime.cjs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const store = require('../src/shared/panel-store.cjs');
const { parse } = require('../src/shared/preview.cjs');
const app = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const id = '00000000-2222-4222-8222-000000000001';

async function wait(fn, what, ms = 30000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const value = await fn(); if (value) return value; } catch (error) { last = error; }
    await sleep(120);
  }
  throw Error('Timed out waiting for ' + what, { cause: last });
}

async function connect(port) {
  const target = await wait(async () => (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json())
    .find((t) => t.type === 'page' && t.url.startsWith('file:')), 'isolated desktop', 60000);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  let seq = 0;
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    if (message.error) call.reject(Error(message.error.message));
    else call.resolve(message.result);
  };
  const send = (method, params) => new Promise((resolve, reject) => {
    pending.set(++seq, { resolve, reject });
    ws.send(JSON.stringify({ id: seq, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  return { evaluate, send, close: () => ws.close() };
}
// Exercise the real phone renderer against a site whose first frames
// are an empty page. The reply must name the button the phone can see.
async function checkPhone(dir, cwd) {
  const { createPanel } = require('../src/main/panel.js');
  const { phonePoints } = require('../src/server/phone-points.cjs');
  const panel = createPanel({ dir, meta: async () => ({ cwd }), artifacts: { list: async () => ({ artifacts: [] }) } });
  const api = phonePoints({ panel });
  const request = data => api.handle({ ...data, sessionId: id }, { clientId: 'test-phone' });
  try {
    const list = await request({ command: 'list' });
    assert.ok(list.ok);
    const index = list.items.findIndex(row => row.kind === 'url');
    assert.ok(index >= 0);
    const frame = await request({ command: 'open', key: list.key, index, width: 390, height: 620 });
    assert.ok(frame.ok, frame.reason);
    assert.ok(frame.more && frame.left > 900, 'page appeared before measuring the first frame');
    const hit = await request({ command: 'pick', key: list.key, frame: frame.frame, x: .5, y: .08 });
    assert.ok(hit.ok, hit.reason);
    assert.equal(parse(hit.text)?.selector, '#later');
    assert.equal(parse(hit.text)?.name, 'Choose date');
  } finally {
    api.close();
  }
}

async function main() {
  fs.mkdirSync(VERIFY, { recursive: true });
  const tmp = ownedRoot(fs.mkdtempSync(path.join(VERIFY, 'harbor-preview-')));
  const userData = path.join(tmp, 'userData');
  const panel = path.join(tmp, 'panel');
  const file = path.join(tmp, 'sample.html');
  const style = path.join(tmp, 'page.css');
  const projectsDir = path.join(tmp, 'projects');
  const configHome = path.join(tmp, 'account');
  // A project folder like anybody's: the rail leaves out sessions of the temp folder.
  const cwd = path.join(tmp, 'demo', 'sample');
  const project = path.join(projectsDir, cwd.replace(/[^A-Za-z0-9]/g, '-'));
  for (const dir of [cwd, userData, project, path.join(configHome, 'projects')]) fs.mkdirSync(dir, { recursive: true });
  const config = {
    setup: { completed: true, completedAt: new Date().toISOString(), appVersion: '0.2.0' },
    profiles: [{ id: 'personal', provider: 'claude', configHome, label: 'Example', letter: 'E', color: '#6ea8fe', email: null, launchBin: 'claude', isDefault: true }],
    paths: { projectsDir, cacheDir: path.join(tmp, 'cache'), tasksFile: path.join(tmp, 'tasks.json'),
      notesFile: path.join(tmp, 'notes.json'), projectIconsDir: path.join(tmp, 'icons'), boardsDir: path.join(tmp, 'boards') },
  };
  const configFile = path.join(userData, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify(config));
  // Written to a moment ago would mean that it runs somewhere, and nothing is sent there.
  const hourAgo = new Date(Date.now() - 3600e3);
  const row = { id, provider: 'claude', home: 'personal', project: 'Sample', cwd, title: 'Preview check',
    firstPrompt: 'Preview check', lastActiveMs: hourAgo.getTime(), lastActive: hourAgo.toISOString(), isHistorical: true };
  fs.writeFileSync(path.join(project, id + '.jsonl'), JSON.stringify({ sessionId: id, cwd, entrypoint: 'cli', type: 'user',
    timestamp: row.lastActive, message: { role: 'user', content: 'Preview check' } }) + '\n');
  fs.utimesSync(path.join(project, id + '.jsonl'), hourAgo, hourAgo);
  fs.writeFileSync(style, 'body { height: 3000px }');
  fs.writeFileSync(file, [
    '<!doctype html><link rel="stylesheet" href="page.css">',
    '<button id="sample" onclick="document.title=1">Change plan</button>',
    '<a href="next.html">Next</a><a href="file:///forbidden.txt" id="bad">Bad</a>',
    '<script>localStorage.visits = 1 + Number(localStorage.visits || 0); console.error("Example error");',
    'Notification.requestPermission().then(v => document.body.dataset.permission = v)</script>',
  ].join('\n'));
  fs.writeFileSync(path.join(tmp, 'next.html'), '<h1>Next page</h1>');
  const site = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY' });
    res.end([
      '<!doctype html><style>*{margin:0}button{width:100vw;height:100px}h1{height:1500px}</style><div id="root"></div>',
      '<script>let frames=0; function mount(){',
      'if(frames++ < 18) requestAnimationFrame(mount);',
      'else root.innerHTML = \'<button id="later">Choose date</button><h1>Running site</h1>\';',
      '} requestAnimationFrame(mount)</script>',
    ].join('\n'));
  });
  let child, cdp;
  try {
    await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
    const url = 'http://localhost:' + site.address().port + '/';
    await store.addUrl(panel, id, { url, title: 'Local test' });
    await store.addFile(panel, id, { path: file, title: 'Disk test' });
    const port = await new Promise((resolve, reject) => {
      const socket = require('node:net').createServer();
      socket.once('error', reject);
      socket.listen(0, '127.0.0.1', () => {
        const next = socket.address().port;
        socket.close(() => resolve(next));
      });
    });
    const env = { ...captureEnv(tmp), HARBOR_PANEL_DIR: panel, HARBOR_E2E_PREVIEW: '1', HARBOR_E2E_FAKE_SEND_MS: '50' };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.VITE_DEV_SERVER_URL;
    child = spawn(path.join(app, 'node_modules/electron/dist/electron.exe'), [hiddenMain, '--remote-debugging-port=' + port, '--no-focus-steal'],
      { env, stdio: 'ignore', windowsHide: true });
    cdp = await connect(port);
    const run = cdp.evaluate;
    // With a person's gesture: Chromium leaves a page out of the way back that nobody touched.
    const guest = (expr) => run('document.querySelector("webview").executeJavaScript(' + JSON.stringify(expr) + ', true)');
    const exists = (sel) => wait(() => run('!!document.querySelector(' + JSON.stringify(sel) + ')'), sel);
    const click = async (sel) => {
      await exists(sel);
      await run('document.querySelector(' + JSON.stringify(sel) + ').click()');
    };
    await wait(() => run('typeof __setSidebarModelForTest === "function" && typeof __setRailModelForTest === "function"'), 'test hooks');
    const model = { projects: [{ label: 'Sample', sessions: [row], sessionCount: 1, lastActiveMs: row.lastActiveMs, newSessionCwd: cwd }],
      liveProjects: [], grouping: 'project' };
    await run('window.__setSidebarModelForTest(' + JSON.stringify(model) + ');window.__setRailModelForTest(' + JSON.stringify(model) + ')');
    await run('[...document.querySelectorAll("button")].find(b=>b.innerText==="All")?.click()');
    await wait(() => run('!!document.querySelector(".sr,.pg")'), 'rail');
    if (!(await run('!!document.querySelector(".sr")'))) await click('.pg');
    await click('.sr[data-session-id="' + id + '"]');
    await click('.win2.sel .sp-toggle');
    await click('.sp-artifact[title$="sample.html"]');
    await wait(() => guest('document.body.dataset.permission==="denied"'), 'permission refusal');
    assert.equal(await guest('localStorage.visits'), '1');
    await exists('.pv-errors');
    assert.equal(await run('document.querySelector(".pv-errors").textContent'), '1 error');
    await guest('document.querySelector("#bad").click()');
    assert.equal(await guest('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(location.protocol))))'), 'harbor-artifact:');
    await guest('document.querySelector("a").click()');
    await wait(() => guest('document.querySelector("h1")?.innerText==="Next page"'), 'relative link');
    assert.equal(await guest('localStorage.visits'), undefined);
    await click('.pv-bar [title="Back"]');
    await wait(() => guest('!!document.querySelector("#sample")'), 'Back');
    await click('.pv-bar [title="Forward"]');
    await wait(() => guest('!!document.querySelector("h1")'), 'Forward');
    await click('.pv-bar [title="Back"]');
    await wait(() => guest('!!document.querySelector("#sample")'), 'Back again');
    await click('.pv-comment');
    await exists('.pv-glass');
    const p = await guest('(()=>{const b=document.querySelector("#sample").getBoundingClientRect(); return [(b.left+6)/innerWidth,(b.top+6)/innerHeight]})()');
    const r = await run('document.querySelector(".pv-glass").getBoundingClientRect().toJSON()');
    const pointer = { x: r.left + r.width * p[0], y: r.top + r.height * p[1] };
    const mouse = (type, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, ...pointer, ...extra });
    await mouse('mouseMoved');
    await exists('.pv-mark');
    assert.equal(await run('document.querySelector(".pv-mark span").innerText'), 'button');
    await mouse('mousePressed', { button: 'left', clickCount: 1 });
    await mouse('mouseReleased', { button: 'left', clickCount: 1 });
    await exists('.spot-input');
    await wait(() => run('document.activeElement.matches(".spot-input")'), 'comment input');
    await cdp.send('Input.insertText', { text: 'update' });
    await exists('.spot-add:not(:disabled)');
    const beforeReload = Number(await guest('localStorage.visits'));
    fs.appendFileSync(style, '\nbody { color: teal }');
    await wait(() => guest('Number(localStorage.visits)>' + beforeReload), 'reload during a comment');
    assert.equal(await run('document.querySelector(".spot-input")?.innerText'), 'update');
    await run('document.querySelector(".spot-input").blur()');
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'j', code: 'KeyJ', modifiers: 2, windowsVirtualKeyCode: 74 });
    assert.equal(await run('document.querySelector(".spot-input")?.innerText'), 'update');
    await click('.spot-add:not(:disabled)');
    assert.equal(await run('!!document.querySelector(".pv-glass")'), true, 'reload never exposed the guest to a click');
    await exists('.ubar-input .point-chip');
    const wire = await run('document.querySelector(".point-chip").title');
    const point = parse(wire);
    assert.equal(point.page, file);
    assert.equal(point.line, '2');
    assert.equal(point.selector, '#sample');
    assert.equal(point.name, 'Change plan');
    assert.notEqual(await guest('document.title'), '1');
    await click('.pv-comment');
    await run('document.querySelector(".ubar-input").focus()');
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    const sent = await wait(() => run('harbor.e2e.getMetrics().then(x=>x.previewSent)'), 'fake send');
    assert.equal(sent, wire + ' update');
    const visits = Number(await guest('scrollTo(0,150);localStorage.visits'));
    fs.appendFileSync(style, '\nbody { color: navy }');
    await wait(() => guest('Number(localStorage.visits)>' + visits + ' && scrollY===150'), 'saved style and restored scroll');
    await click('.pv-bar [title="Back"]');
    await wait(() => run('!document.querySelector("webview")'), 'disk preview released');
    await click('.sp-artifact[title^="http:"]');
    await wait(() => guest('document.querySelector("h1")?.innerText==="Running site"'), 'running site');
    await click('[aria-label="Close panel"]');
    assert.equal(await run('document.querySelectorAll("webview").length'), 0);
    await checkPhone(panel, cwd);
    console.log('PASS preview drive');
  } finally {
    cdp?.close();
    await stopChild(child);
    site.close();
    if (fs.realpathSync.native(tmp) === tmp) await fs.promises.rm(ownedRoot(tmp), { force: true, recursive: true, maxRetries: 5 });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
