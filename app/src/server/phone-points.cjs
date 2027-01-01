'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { imageStore } = require('../main/providers/image-store.js');
const model = require('../shared/preview.cjs');
const failed = reason => ({ ok: false, reason });
const missing = () => failed('This preview has closed. Open it again.');
const unit = x => Number.isFinite(x) && x >= 0 && x <= 1;
const dimension = (n, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? Math.round(n) : lo));

async function version(item) {
  if (item.kind === 'url') return null;
  if (await fs.realpath(item.path) !== item.path) return false;
  const st = await fs.stat(item.path, { bigint: true });
  return st.isFile() && [st.dev, st.ino, st.size, st.mtimeNs].join('-');
}

// A forced server exit may prevent the child exit callback. Reclaim
// only our marked profiles inside the private preview directory, on the
// next open. A live or indeterminate owner always keeps its files.
const work = /^page-([1-9]\d*)-[a-z0-9]{6}$/i;
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; }
}
async function discardProfile(profile, temp = os.tmpdir()) {
  const name = path.basename(profile);
  if (!work.test(name)) return;
  const dir = path.join(await fs.realpath(temp), 'harbor-comment-pages');
  if (path.dirname(profile) !== dir || await fs.realpath(profile) !== profile) return;
  const marker = path.join(profile, '.harbor-owner');
  if (!(await fs.lstat(marker).catch(() => null))?.isFile() || await fs.readFile(marker, 'utf8') !== name) return;
  await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
async function previewProfile(temp = os.tmpdir(), running = alive) {
  const dir = path.join(await fs.realpath(temp), 'harbor-comment-pages');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (await fs.realpath(dir) !== dir) throw Error('Unexpected preview directory');
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const pid = entry.isDirectory() && work.exec(entry.name)?.[1];
    if (pid && !running(Number(pid), entry.name)) {
      await discardProfile(path.join(dir, entry.name), temp).catch(() => {});
    }
  }
  const profile = await fs.mkdtemp(path.join(dir, 'page-' + process.pid + '-'));
  await fs.writeFile(path.join(profile, '.harbor-owner'), path.basename(profile), { flag: 'wx' });
  return profile;
}

async function launch() {
  const bin = require('electron');
  const profile = await previewProfile();
  const env = { ...process.env, HARBOR_POINT_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const processPage = spawn(bin, [path.join(__dirname, 'phone-page.cjs')], {
    env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  let pending, closed = false, deadline;
  function answer(result) {
    clearTimeout(deadline);
    const done = pending;
    pending = null;
    done?.(result);
  }
  processPage.on('message', answer);
  const finished = () => {
    closed = true;
    answer(missing());
    discardProfile(profile).catch(() => {});
  };
  processPage.once('exit', finished);
  processPage.on('error', () => {
    if (!processPage.pid) finished();
    else answer(missing());
  });
  function close() {
    if (closed) return;
    closed = true;
    answer(missing());
    if (processPage.connected) processPage.disconnect();
    const timer = setTimeout(() => {
      if (processPage.exitCode === null && !processPage.signalCode) processPage.kill();
    }, 2500);
    timer.unref();
    processPage.once('exit', () => clearTimeout(timer));
  }
  return { close, send(message) {
    if (closed || !processPage.connected) return missing();
    if (pending) return failed('Wait for the page to finish loading.');
    return new Promise(resolve => {
      pending = resolve;
      deadline = setTimeout(() => {
        answer(failed('This page took too long to respond. Open it again.'));
        close();
      }, 20000);
      processPage.send(message, err => { if (err) close(); });
    });
  } };
}

// Only this session's offered items, one current picture per connected
// phone. No remote path, URL, CSS, or JavaScript goes to the renderer.
function phonePoints({ panel, start = launch, images = imageStore, idleMs = 180000 }) {
  const views = new Map();
  function release(client) {
    const view = views.get(client);
    if (!view) return;
    views.delete(client);
    clearTimeout(view.timer);
    view.page?.close();
  }
  function touch(client, view) {
    clearTimeout(view.timer);
    view.timer = setTimeout(() => release(client), idleMs);
    view.timer.unref?.();
  }
  const owns = (view, key) => view?.key === key && typeof key === 'string';
  async function handle(payload, context) {
    const client = context?.clientId;
    const { sessionId, command, key } = payload || {};
    if (!client || !sessionId || typeof sessionId !== 'string') return missing();
    let view = views.get(client);
    if (command === 'list') {
      release(client);
      view = { key: randomUUID(), sessionId, items: [] };
      views.set(client, view);
      touch(client, view);
      const offer = await panel.read({ action: 'list', sessionId });
      if (!offer?.ok || views.get(client) !== view) return failed('Couldn’t load the pages and pictures for this session.');
      const items = view.items = offer.items.filter(p => ['url', 'html', 'image'].includes(p.kind));
      return { ok: true, key: view.key, items: items.map(({ title, kind, at, path: name }) =>
        ({ title: title || path.basename(name), kind, at })) };
    }
    if (!owns(view, key) || view.sessionId !== sessionId) return missing();
    if (command === 'close') { release(client); return { ok: true }; }
    touch(client, view);
    if (command === 'open') {
      const item = Number.isSafeInteger(payload.index) && view.items[payload.index];
      if (!item) return missing();
      const ticket = view.ticket = {};
      view.page?.close();
      view.page = null;
      view.frame = null;
      const current = () => views.get(client) === view && view.ticket === ticket;
      const data = await panel.read({ action: 'view', sessionId, path: item.path });
      if (!current() || !data?.ok || data.kind !== item.kind || data.path !== item.path) return missing();
      const image = item.kind === 'image';
      const source = image ? { file: data.path, root: null } : panel.page(data.url);
      if (!source && item.kind !== 'url') return missing();
      const stamp = await version(item);
      if (!current() || stamp === false) return missing();
      const page = await start();
      if (!current()) { page.close(); return missing(); }
      view.page = page;
      view.item = item;
      view.stamp = stamp;
      const result = await page.send({ command, width: dimension(payload.width, 300, 1200), height: dimension(payload.height, 320, 1200),
        subject: { kind: item.kind, path: item.path, url: data.url, view: source } });
      if (!current()) return missing();
      if (!result.ok) { page.close(); return failed('Couldn’t display this page. Check that it still opens on the computer.'); }
      return frame(view, result);
    }
    if (!view.page || !view.frame || payload.frame !== view.frame) return missing();
    const same = await version(view.item) === view.stamp;
    if (!same) return failed('The file changed. Refresh the preview and choose the spot again.');
    if (views.get(client) !== view || payload.frame !== view.frame) return missing();
    const { x, y, start: from } = payload;
    if (!unit(x) || !unit(y)) return missing();
    if (view.item.kind === 'image') {
      if (command !== 'pick' || !unit(from?.x) || !unit(from?.y)) return missing();
      return { ok: true, text: model.reference(view.item.path, {
        label: model.pictureName(view.item.path), tag: 'picture', area: model.spot(from, { x, y }),
      }) };
    }
    if (!['pick', 'scroll'].includes(command)) return missing();
    const page = view.page;
    const result = await page.send({ command, revision: view.revision, x, y, depth: dimension(payload.depth, 0, 100),
      distance: dimension(payload.distance, -2400, 2400) });
    if (view.page !== page || views.get(client) !== view) return missing();
    if (!result.ok) return failed(result.changed ? 'This spot changed. Refresh the preview and choose it again.'
      : 'Couldn’t find that spot. Refresh the page and try again.');
    return command === 'scroll' ? frame(view, result) : result;
  }
  function frame(view, result) {
    const { width, height, more, offset, left, base64, revision } = result;
    const img = images.put('image/png', base64);
    view.frame = randomUUID();
    view.revision = revision;
    return { ok: true, image: img.id, frame: view.frame, width, height, more, offset, left, marks: result.marks };
  }
  return { handle: async (...args) => {
    try { return await handle(...args); } catch { return failed('This preview couldn’t open. Try again.'); }
  }, release, close() { for (const client of views.keys()) release(client); } };
}
module.exports = { phonePoints, launch, previewProfile, discardProfile };
