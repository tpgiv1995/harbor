'use strict';

const fs = require('node:fs');
const path = require('node:path');
const model = require('../shared/preview.cjs');
const { ARTIFACT_SCHEME, filePathFromUrlPath } = require('../shared/artifact-url.cjs');
const { probe, scrollAt } = require('./preview-probe.cjs');
const scheme = ARTIFACT_SCHEME + ':';
const key = (p) => process.platform === 'win32' ? p.toLowerCase() : p;
const world = 1001;

function admit(prefs, params, panel) {
  if (params.partition !== model.partition || !(model.address(params.src) || panel.page(params.src))) return false;
  delete prefs.preload;
  delete prefs.preloadURL;
  delete prefs.session;
  Object.assign(prefs, {
    partition: model.partition, nodeIntegration: false, nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webviewTag: false,
    webSecurity: true, allowRunningInsecureContent: false, plugins: false, experimentalFeatures: false,
  });
  return true;
}
function destination(from, target, panel) {
  try {
    const before = new URL(from), next = new URL(target);
    if (next.protocol === scheme && before.protocol === scheme && before.hostname === next.hostname) return 'local';
    if (!/^https?:$/.test(next.protocol) || !model.address(target)) return 'deny';
    return before.origin === next.origin ? 'inside' : 'external';
  } catch { return 'deny'; }
}
function watchPage(file, reload, watch = fs.watch, delay = 140) {
  const dir = path.dirname(file);
  const files = new Set([key(file)]);
  let timer;
  const change = (_, name) => {
    if (!name || !model.reloadFor(files, key(path.resolve(dir, name)))) return;
    clearTimeout(timer);
    timer = setTimeout(reload, delay);
  };
  const watcher = watch(dir, { persistent: false, recursive: process.platform !== 'linux' }, change);
  const close = () => { clearTimeout(timer); watcher.close(); };
  watcher.on('error', close);
  return { add: (asset) => files.add(key(asset)), close };
}

// The picker glass belongs to the host. A page event or a page script can
// never supply the native press that commits a reference.
function clickGate(now = Date.now) {
  let active, down, up;
  return {
    arm(id) { active = id; down = up = null; },
    observe(input) {
      if (!active || input.button !== 'left') return;
      if (input.type === 'mouseDown') { down = input; up = null; }
      if (input.type === 'mouseUp' && down) up = { ...input, at: now() };
    },
    accept(id, point, zoom = 1) {
      if (!id || active !== id || !down || !up || now() - up.at > 1000) return false;
      const close = [1, zoom].some((scale) => Math.abs(point.x * scale - up.x) < 3 && Math.abs(point.y * scale - up.y) < 3);
      down = up = null;
      return close;
    },
    armed(id) { return Boolean(id && id === active); },
  };
}
function createPreview({ session, shell, panel, serve, notify }) {
  const isolated = session.fromPartition(model.partition);
  const guests = new Map();
  const hosts = new WeakMap();
  isolated.setPermissionRequestHandler((_guest, _permission, answer) => answer(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);
  isolated.on('will-download', (event) => event.preventDefault());
  isolated.protocol.handle(ARTIFACT_SCHEME, (request) => serve(request, true));
  isolated.webRequest.onBeforeRequest((details, done) => {
    const { url, resourceType } = details;
    const page = guests.get(details.webContentsId);
    const parsed = new URL(url);
    if (parsed.protocol === scheme) {
      if (!page) return done({ cancel: true });
      const main = resourceType === 'mainFrame';
      if (main && panel.page(url)) {
        if (!page.origins.has(parsed.hostname)) return done({ cancel: true });
        page.disk(url);
      } else if (!page.site || page.site !== parsed.hostname) return done({ cancel: true });
      else if (main) {
        link(url, page).then((redirectURL) => done(redirectURL ? { redirectURL } : { cancel: true }), () => done({ cancel: true }));
        return;
      } else {
        const asset = filePathFromUrlPath(parsed.pathname);
        if (asset) page.watch?.add(path.resolve(asset));
      }
      return done({});
    }
    const frame = resourceType === 'mainFrame' || resourceType === 'subFrame';
    const ok = frame ? Boolean(model.address(url) || (resourceType === 'subFrame' && url === 'about:blank'))
      : /^(https?|wss?|data|blob):$/.test(parsed.protocol);
    done({ cancel: !ok });
  });

  async function link(url, page) {
    const next = await panel.linked(url);
    if (next) page.origins.add(new URL(next).hostname);
    return next;
  }
  function attach(host) {
    const gate = clickGate();
    let initialUrl;
    hosts.set(host, gate);
    host.on('before-mouse-event', (_event, input) => gate.observe(input));
    host.on('will-attach-webview', (event, prefs, params) => {
      if (!admit(prefs, params, panel)) event.preventDefault();
      else initialUrl = params.src;
    });
    host.on('did-attach-webview', (_event, guest) => {
      if (guest.session !== isolated) { guest.close(); return; }
      const code = (source) => guest.executeJavaScriptInIsolatedWorld(world, [{ code: source }]);
      const page = {
        guest, host, origins: new Set(), code, site: '', watch: null,
        stop() { page.watch?.close(); page.watch = null; page.site = ''; },
        disk(url) {
          const target = panel.page(url);
          if (!target) return;
          page.stop();
          page.site = new URL(url).hostname;
          try {
            page.watch = watchPage(target.file, async () => {
              if (guest.isDestroyed() || panel.page(guest.getURL())?.file !== target.file) return;
              const scroll = await code('[window.scrollX, window.scrollY]').catch(() => null);
              if (guest.isDestroyed() || panel.page(guest.getURL())?.file !== target.file) return;
              page.scroll = scroll && { url: guest.getURL(), scroll };
              guest.reloadIgnoringCache();
            });
          } catch { /* The page remains usable if the folder is removed. */ }
        },
      };
      guests.set(guest.id, page);
      const id = guest.id;
      const initial = initialUrl || guest.getURL();
      initialUrl = null;
      if (panel.page(initial)) page.origins.add(new URL(initial).hostname);
      guest.once('destroyed', () => { page.stop(); guests.delete(id); });
      guest.on('render-process-gone', page.stop);
      guest.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && model.shortcut(input)) {
          event.preventDefault();
          if (!input.isAutoRepeat) notify({ id, toggle: true });
        }
      });
      guest.on('did-finish-load', () => {
        const saved = page.scroll;
        page.scroll = null;
        if (saved && saved.url === guest.getURL()) code('window.scrollTo(...' + JSON.stringify(saved.scroll) + ')').catch(() => {});
      });
      guest.on('did-navigate', (_event, url) => { if (!panel.page(url)) page.stop(); });
      guest.on('will-frame-navigate', (event) => {
        const { url } = event;
        if (!url) return event.preventDefault();
        if (model.address(url) || (url === 'about:blank' && !event.isMainFrame)) return;
        if (url.startsWith(scheme) && page.origins.has(new URL(url).hostname)) return;
        event.preventDefault();
      });
      guest.setWindowOpenHandler(({ url }) => {
        const action = destination(guest.getURL(), url, panel);
        if (action === 'external') shell.openExternal(url).catch(() => {});
        if (action === 'inside' || action === 'local') guest.loadURL(url).catch(() => {});
        return { action: 'deny' };
      });
    });
  }

  async function handle(host, args) {
    const gate = hosts.get(host);
    const { command, id, token } = args;
    if (!gate) return { ok: false };
    if (command === 'arm') { gate.arm(token); return { ok: true }; }
    const pick = command === 'pick';
    if (pick && !gate.accept(token, args.client, host.getZoomFactor())) return { ok: false };
    if (command !== 'highlight' && !gate.armed(token)) return { ok: false };
    if (pick && args.picture) {
      const image = await panel.read({ action: 'view', sessionId: args.sessionId, path: args.picture });
      if (image.kind !== 'image') return { ok: false };
      return { ok: true, text: model.reference(image.path, { tag: 'picture', label: model.pictureName(image.path), area: model.spot(args.start, args.end) }) };
    }
    const page = guests.get(id);
    if (!page || page.host !== host || page.guest.isDestroyed()) return { ok: false };
    const url = page.guest.getURL();
    const file = panel.page(url)?.file;
    if (!file && !model.address(url)) return { ok: false };
    if (command === 'highlight' && args.target !== (file || url)) return { ok: false };
    if (command === 'scroll') {
      const { x, y, distance } = args;
      if (![x, y, distance].every(Number.isFinite) || x < 0 || x > 1 || y < 0 || y > 1) return { ok: false };
      await page.code('(' + scrollAt.toString() + ')(...' + JSON.stringify([x, y, distance]) + ')');
      return { ok: !page.guest.isDestroyed() && page.guest.getURL() === url && gate.armed(token) };
    }
    const req = { x: args.x, y: args.y, depth: args.depth, selector: args.selector, pick };
    const hit = await page.code('(' + probe.toString() + ')(' + JSON.stringify(req) + ')');
    if (!hit || page.guest.isDestroyed() || page.guest.getURL() !== url) return { ok: false };
    if (!pick) return { ok: true, hit };
    let line;
    if (file && hit.topDocument && hit.opening && (await fs.promises.realpath(file)) === file) {
      line = model.sourceLine(await fs.promises.readFile(file, 'utf8'), hit.opening);
    }
    return gate.armed(token) ? { ok: true, text: model.reference(file || url, hit, line), rect: hit.rect } : { ok: false };
  }
  return { attach, handle };
}
module.exports = { createPreview, clickGate, admit, watchPage, destination };
