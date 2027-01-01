'use strict';

// A phone sees a picture of the rendered page. The page never runs in
// Harbor's origin and receives no tap, keystroke, or pointer action.
const { app, BrowserWindow, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { ARTIFACT_SCHEME, filePathFromUrlPath } = require('../shared/artifact-url.cjs');
const model = require('../shared/preview.cjs');
const { probe, scrollAt } = require('../main/preview-probe.cjs');
const { canServePanelFile: serves } = require('../main/panel.js');

if (!process.send || !process.env.HARBOR_POINT_PROFILE) throw Error('Use the phone preview from Harbor.');
app.setPath('userData', process.env.HARBOR_POINT_PROFILE);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '2');
app.commandLine.appendSwitch('hide-scrollbars');
protocol.registerSchemesAsPrivileged([{ scheme: ARTIFACT_SCHEME, privileges: {
  standard: true, secure: true, supportFetchAPI: true, stream: true,
} }]);

let window, subject, address, displayed, revision = 0;
// Only selectors picked in this page can be located after a swipe.
const targets = new Map();
const identity = hit => JSON.stringify([hit.selector, hit.tag, hit.text, hit.label]);
async function locations() {
  const marks = [];
  for (const [key, target] of targets) {
    const hit = await run(probe, { selector: target.selector, pick: true });
    if (hit && identity(hit) === key) marks.push({ anchor: target.anchor, rect: hit.rect });
  }
  return marks;
}
function close() {
  if (window && !window.isDestroyed()) window.destroy();
  app.exit();
}
process.once('disconnect', close);
const run = (fn, ...args) => window.webContents.executeJavaScriptInIsolatedWorld(1001, [
  { code: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')' },
]);

function paint(waitForContent = false) {
  const wc = window.webContents;
  const painted = new Promise(resolve => {
    let blankLimit;
    function accept(frame) {
      clearTimeout(blankLimit);
      wc.off('paint', receive);
      resolve(frame);
    }
    function receive(_event, _rect, frame) {
      // The first two frames can both be blank. Allow the site to
      // paint, but an empty page can itself be the thing to report.
      if (waitForContent) {
        const data = frame.toBitmap();
        if (!data.length) return;
        if (data.subarray(4).equals(data.subarray(0, -4))) {
          blankLimit ||= setTimeout(() => accept(frame), 1500);
          return;
        }
      }
      accept(frame);
    }
    wc.on('paint', receive);
  });
  wc.invalidate();
  return painted;
}

// The phone is looking at the last frame that we sent. Verify just
// the chosen element. A ticking clock elsewhere can keep changing.
function unchanged(next, rect) {
  const { width, height } = displayed.getSize();
  const x = Math.max(0, Math.floor(rect.x * width)), y = Math.max(0, Math.floor(rect.y * height));
  const area = { x, y, width: Math.min(width, Math.ceil((rect.x + rect.w) * width)) - x,
    height: Math.min(height, Math.ceil((rect.y + rect.h) * height)) - y };
  return area.width > 0 && area.height > 0 && next.getSize().width === width && next.getSize().height === height &&
    displayed.crop(area).toBitmap().equals(next.crop(area).toBitmap());
}

// A clock may not tick until the phone has the picture. Record the
// visible nodes in the isolated world for the lifetime of that frame.
function remember(documentScroll) {
  const seen = new WeakMap();
  globalThis.frameNodes = seen;
  let more = documentScroll;
  for (const el of document.querySelectorAll('body,body *')) {
    if (!more && el.clientHeight && el.scrollHeight > el.clientHeight &&
        /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)) {
      more = true;
    }
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 || r.left >= innerWidth || r.top >= innerHeight) continue;
    seen.set(el, { id: el.id, name: el.getAttribute('aria-label'), x: r.x, y: r.y, w: r.width, h: r.height,
      link: el.getAttribute('href'), source: el.getAttribute('src'),
      text: el.childElementCount ? null : el.textContent });
  }
  return more;
}

// A video, animation or counter can have different pixels on every
// frame. Don't extend that exception to a replaced or moved control.
function sameTarget(selector) {
  const node = document.querySelector(selector);
  const saved = globalThis.frameNodes?.get(node);
  if (!saved || saved.id !== node.id || saved.name !== node.getAttribute('aria-label')) return false;
  if (node.getAttribute('href') !== saved.link || node.getAttribute('src') !== saved.source) return false;
  const r = node.getBoundingClientRect();
  if (r.x !== saved.x || r.y !== saved.y || r.width !== saved.w || r.height !== saved.h) return false;
  if (saved.text != null && saved.text.replace(/\d+/g, '#') !== node.textContent.replace(/\d+/g, '#')) return false;
  return { text: saved.text?.trim().split(/[\t\r\n]+/).map(s => s.trim()).filter(Boolean).join(', ').slice(0, 500) };
}

async function render() {
  // Capture the scroll range after the first content arrives. A picture
  // may itself be one solid colour, and a swipe may reveal white space.
  if (!revision && subject.kind !== 'image') await paint(true);
  const info = await run(async image => {
    await document.fonts.ready;
    if (image) await document.images[0].decode();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const position = image ? document.images[0].getBoundingClientRect() : null;
    return { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight,
      scrollHeight: document.scrollingElement.scrollHeight,
      rect: position && { x: Math.round(position.x), y: Math.round(position.y),
        width: Math.round(position.width), height: Math.round(position.height) } };
  }, subject.kind === 'image');
  // The first event can still be the loading view or an incomplete
  // image. Wait for consecutive presented frames to agree. Animated
  // pages still get a current frame without waiting for motion to end.
  let all = await paint(), still = 0;
  for (let i = 0; i < 8 && still < 2; i++) {
    await run(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
    const next = await paint();
    still = next.toBitmap().equals(all.toBitmap()) ? still + 1 : 0;
    all = next;
  }
  const more = subject.kind !== 'image' && await run(remember, info.scrollHeight > info.height);
  address = window.webContents.getURL();
  displayed = all;
  const scale = all.getSize().width / info.width;
  const pixels = info.rect ? all.crop({ x: 0, y: 0, width: Math.round(info.rect.width * scale),
    height: Math.round(info.rect.height * scale) }) : all;
  if (pixels.isEmpty() || window.isVisible() || window.isFocused()) throw Error('Unavailable');
  const picture = pixels.toPNG();
  return { ok: true, revision: ++revision, base64: picture.toString('base64'), marks: await locations(),
    width: info.rect?.width || info.width, height: info.rect?.height || info.height,
    more, offset: info.y, left: info.scrollHeight - info.height - info.y };
}

async function open(request) {
  await app.whenReady();
  subject = request.subject;
  const { width, height } = request;
  window = new BrowserWindow({ width, height, useContentSize: true, show: false, frame: false,
    skipTaskbar: true, focusable: false, paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false, offscreen: true, contextIsolation: true, nodeIntegration: false,
      sandbox: true, webSecurity: true, webviewTag: false, disableDialogs: true, partition: 'mobile-page' },
  });
  const wc = window.webContents;
  wc.setAudioMuted(true);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event, url) => {
    if (displayed || subject.kind !== 'url' || !model.address(url)) event.preventDefault();
  });
  wc.on('did-navigate-in-page', (_event, url, main) => {
    if (main && subject.kind === 'url' && model.address(url)) address = url;
  });
  wc.on('render-process-gone', close);
  const session = wc.session;
  session.setPermissionRequestHandler((_guest, _permission, answer) => answer(false));
  session.setPermissionCheckHandler(() => false);
  session.setDevicePermissionHandler(() => false);
  session.on('will-download', event => event.preventDefault());

  const page = new URL(subject.url);
  const local = subject.kind !== 'url';
  const image = subject.kind === 'image';
  const viewer = page.origin === 'null' ? page.protocol + '//' + page.hostname + '/viewer' : page.origin + '/viewer';
  session.protocol.handle(ARTIFACT_SCHEME, async req => {
    const refused = () => new Response('Not found', { status: 404 });
    try {
      const url = new URL(req.url);
      if (!local || url.hostname !== page.hostname) return refused();
      if (image && url.href === viewer) {
        return new Response('<!doctype html><style>*{margin:0}img{display:block;max-width:100vw;max-height:100vh}</style>' +
          '<img src="' + page.href.replaceAll('"', '%22') + '">', { headers: { 'content-type': 'text/html' } });
      }
      const file = path.resolve(filePathFromUrlPath(url.pathname));
      if (!serves(subject.view, file, file)) return refused();
      const real = await fs.realpath(file);
      if (!serves(subject.view, real, file) || !(await fs.stat(real)).isFile()) return refused();
      return session.fetch(pathToFileURL(real).href, { bypassCustomProtocolHandlers: true });
    } catch { return refused(); }
  });
  session.webRequest.onBeforeRequest((details, done) => {
    const web = Boolean(model.address(details.url));
    const own = local && details.url.startsWith(page.protocol + '//' + page.hostname + '/');
    const top = details.resourceType === 'mainFrame';
    const allowed = top ? (local ? details.url === (image ? viewer : page.href) : web && !displayed)
      : own || web || /^(data|blob|wss?):/.test(details.url) || details.url === 'about:blank';
    done({ cancel: !allowed });
  });
  await wc.loadURL(image ? viewer : page.href);
  address = wc.getURL();
  return render();
}

async function act(request) {
  if (request.command === 'open' && !window) return open(request);
  if (!window || window.webContents.getURL() !== address || request.revision !== revision) return { ok: false };
  const { x, y } = request;
  if (request.command === 'scroll') {
    await run(scrollAt, x, y, request.distance);
    return render();
  }
  if (request.command !== 'pick') return { ok: false };
  const options = { x, y, depth: request.depth, pick: true };
  const hit = await run(probe, options);
  if (!hit || window.webContents.getURL() !== address) return { ok: false };
  const samePixels = unchanged(await paint(), hit.rect);
  const now = await run(probe, options);
  if (!samePixels || JSON.stringify(now) !== JSON.stringify(hit)) {
    const anchored = hit.topDocument &&
      now?.selector === hit.selector && now.tag === hit.tag && hit.label === now.label &&
      JSON.stringify(now.rect) === JSON.stringify(hit.rect) &&
      !hit.selector.includes(' >>> ') && await run(sameTarget, hit.selector);
    if (!anchored) return { ok: false, changed: true };
    // Use the words the person saw, even if a numeric display ticked.
    if (anchored.text != null) hit.text = anchored.text;
  }
  let line;
  if (subject.view && hit.topDocument && hit.opening && await fs.realpath(subject.path) === subject.path) {
    line = model.sourceLine(await fs.readFile(subject.path, 'utf8'), hit.opening);
  }
  const anchor = targets.get(identity(hit))?.anchor ?? targets.size;
  targets.set(identity(hit), { anchor, selector: hit.selector });
  return { ok: true, text: model.reference(subject.view ? subject.path : address, hit, line), anchor,
    rect: hit.rect, depth: hit.depth };
}
process.on('message', async request => {
  if (request.command === 'close') return close();
  try { process.send(await act(request)); } catch { process.send({ ok: false }); }
});
