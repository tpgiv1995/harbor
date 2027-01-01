'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const store = require('../shared/panel-store.cjs');
const { artifactUrl, filePathFromUrlPath, ARTIFACT_SCHEME } = require('../shared/artifact-url.cjs');
const { createThrottledPruner, pruneOldEntries } = require('./prune-old-files.js');
const { patchFiles } = require('./providers/patch-files.js');

const AGE = 30 * 86400000;
const MAX_TEXT = 1024 * 1024;
const key = (file) => process.platform === 'win32' ? file.toLowerCase() : file;
function inside(root, file) {
  if (!root) return false;
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
function kind(file) {
  const ext = path.extname(file).toLowerCase();
  if (/^\.(png|jpe?g|gif|webp|svg)$/.test(ext)) return 'image';
  if (/^\.(mp4|webm)$/.test(ext)) return 'video';
  if (/^\.html?$/.test(ext)) return 'html';
  if (ext === '.pdf') return 'pdf';
  if (/^\.(md|markdown)$/.test(ext)) return 'markdown';
  if (/^\.(patch|diff)$/.test(ext)) return 'diff';
  return 'text';
}
function canOpen(file) {
  return /\.(png|jpe?g|gif|webp|svg|mp4|webm|html?|pdf|md|markdown|txt|csv|json|log)$/i.test(file);
}

async function gitNames(root) {
  const { stdout } = await exec('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'],
    { cwd: root, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return stdout.split('\0').filter(Boolean);
}
async function textFile(file, limit = MAX_TEXT) {
  const handle = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const bytes = buf.subarray(0, Math.min(bytesRead, limit));
    const cut = bytesRead > limit;
    const bom = bytes.length >= 2 ? bytes.readUInt16BE() : 0;
    const encoding = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8';
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: cut });
      return text.includes('\0') ? { kind: 'binary' } : { text, cut };
    } catch { return { kind: 'binary' }; }
  } finally { await handle.close(); }
}

function visibleAsset(view, file) {
  const root = view.root || path.dirname(view.file);
  return inside(root, file) && !path.relative(root, file).split(path.sep).some((part) => part.startsWith('.'));
}
function canServePanelFile(view, real, requested = real) {
  return Boolean(view && visibleAsset(view, requested) && visibleAsset(view, real) && (key(view.file) === key(real) ||
    (inside(view.root, real) && /\.(css|js|mjs|json|csv|txt|ico|avif|ttf|otf|wasm|map|mp3|wav|woff2?|png|jpe?g|gif|webp|svg|mp4|webm)$/i.test(real))));
}

function createPanel({ dir = store.panelDir(), meta, artifacts, changes, shell, thumbnail, made, names = gitNames, now = Date.now }) {
  const prune = createThrottledPruner({ dir, maxAgeMs: AGE, match: (name) => Boolean(store.sessionOfFile(name)) }, { clock: now });
  // A session can go away before the next read. Its saved patches still age out.
  async function collect() {
    const result = await prune();
    if (!result) return;
    const names = await fsp.readdir(dir).catch(() => []);
    for (const name of names) if (store.validSession(name)) await pruneDiffs(name);
  }
  const pruneDiffs = async (id) => {
    const folder = path.join(dir, id);
    if (!(await fsp.lstat(folder).catch(() => null))?.isDirectory()) return;
    await pruneOldEntries({ dir: folder, maxAgeMs: AGE, now: now(), match: (name) => /^[a-f0-9]{8}\.diff$/.test(name) });
  };
  const views = new Map();
  const fresh = async (id) => (await store.readItems(dir, id)).filter((item) => now() - item.at < AGE);
  async function latest(id) {
    const item = (await fresh(id)).at(-1);
    if (!item) return { sessionId: id, at: 0 };
    return { sessionId: id, at: item?.at || 0, title: item?.title || '' };
  }
  async function watch(send, { observe = fs.watch, schedule = setTimeout, cancel = clearTimeout } = {}) {
    const pending = new Map();
    let watcher, retry, stopped = false, delay = 250;
    function changed(_, name) {
      if (stopped) return;
      const id = name && store.sessionOfFile(name);
      if (!id) return;
      const token = {};
      pending.set(id, token);
      latest(id).then((row) => {
        if (pending.get(id) !== token) return;
        pending.delete(id);
        send(row);
      }).catch(() => { if (pending.get(id) === token) pending.delete(id); });
    }
    function recover() {
      if (stopped || retry != null) return;
      pending.clear();
      watcher?.close();
      watcher = null;
      retry = schedule(() => { retry = null; return attach(true); }, delay);
      retry?.unref?.();
      delay = Math.min(30000, 2 * delay);
    }
    async function attach(refresh) {
      try {
        await fsp.mkdir(dir, { recursive: true });
        const root = await fsp.realpath(dir);
        if (stopped) return;
        watcher = observe(root, { persistent: false }, changed);
        watcher.once('error', recover);
        delay = 250;
        // Subscribe first so the single reconciliation read has no gap.
        if (refresh) send({ refresh: true });
      } catch { recover(); }
    }
    await attach(false);
    return () => {
      stopped = true;
      pending.clear();
      if (retry != null) cancel(retry);
      watcher?.close();
    };
  }
  async function catalog(id) {
    if (!store.validSession(id)) return [];
    const file = store.itemsFile(dir, id);
    const rows = await store.readItems(dir, id);
    const expired = rows.filter((item) => now() - item.at >= AGE);
    if (expired.length && await fsp.stat(file).catch(() => null)) await store.remove(dir, id, expired.map((item) => item.id));
    return rows.filter((item) => !expired.includes(item)).reverse().map((item) => ({
      ...item, root: item.kind === 'diff' ? item.path : null,
      path: item.kind === 'diff' ? store.diffFile(dir, id, item.id) : item.path,
    }));
  }
  async function indexed(id) {
    const result = await artifacts.list({ sessionId: id });
    return (result.artifacts || []).filter((a) => a.sessionId === id).sort((a, b) => b.mtimeMs - a.mtimeMs);
  }
  // A host is minted for a specific preview. Relative assets must pass the
  // same real-path test as the page itself, including on range requests.
  function url(file, root) {
    const host = 'panel-' + createHash('sha256').update(key(file)).digest('hex').slice(0, 48);
    views.set(host, { file, root });
    if (views.size > 1024) views.delete(views.keys().next().value);
    return artifactUrl(file).replace('://local/', '://' + host + '/');
  }
  const serves = (host, real, requested) => canServePanelFile(views.get(host), real, requested);
  function page(address) {
    try {
      const parsed = new URL(address);
      if (parsed.protocol !== ARTIFACT_SCHEME + ':' || parsed.username || parsed.password || parsed.port) return null;
      const view = views.get(parsed.hostname);
      if (!view?.root || !visibleAsset(view, view.file) || kind(view.file) !== 'html') return null;
      const source = filePathFromUrlPath(parsed.pathname);
      return source && key(path.resolve(source)) === key(view.file) ? view : null;
    } catch { return null; }
  }
  async function linked(address) {
    const parsed = new URL(address);
    const view = views.get(parsed.hostname);
    if (!view?.root || parsed.protocol !== ARTIFACT_SCHEME + ':') return null;
    const requested = filePathFromUrlPath(parsed.pathname);
    if (!requested || !visibleAsset(view, requested) || kind(requested) !== 'html') return null;
    const real = await fsp.realpath(requested).catch(() => null);
    if (!real || !visibleAsset(view, real) || kind(real) !== 'html') return null;
    return url(real, view.root) + parsed.search + parsed.hash;
  }
  async function read({ sessionId: id, action, path: target, query, sinceKey } = {}) {
    if (action === 'updates') {
      const files = await fsp.readdir(dir).catch(() => []);
      return { updates: await Promise.all(files.map(store.sessionOfFile).filter(Boolean).map(latest)) };
    }
    if (!id || typeof id !== 'string') throw Error('Select a session first.');
    if (action === 'changes') return changes({ sessionId: id, sinceKey });
    if (action === 'list') {
      await collect();
      const [pinned, found] = await Promise.all([catalog(id), indexed(id).catch(() => [])]);
      const known = new Set(found.map((row) => key(row.path)));
      const unique = new Map();
      for (const item of [...pinned, ...found]) {
        if (item.kind === 'url') {
          const address = store.webAddress(item.path);
          if (address && !unique.has(address)) unique.set(address, { ...item, path: address, pinned: true });
          continue;
        }
        const real = await fsp.realpath(item.path).catch(() => null);
        if (!real || key(real) !== key(path.resolve(item.path)) || unique.has(key(real))) continue;
        const stat = await fsp.stat(real).catch(() => null);
        if (!stat?.isFile()) continue;
        const type = kind(real);
        const indexedItem = known.has(key(real));
        unique.set(key(real), { path: real, title: item.title || item.name, kind: type, bytes: stat.size,
          at: item.at || item.mtimeMs, pinned: Boolean(item.id), mtimeMs: stat.mtimeMs,
          // A picture drawn again under the same name is another picture: the address says which.
          preview: type === 'image' ? url(real) + '?v=' + Math.round(stat.mtimeMs) : null, small: type === 'image' && stat.size > 1048576, indexed: indexedItem });
      }
      return { items: [...unique.values()] };
    }
    const address = store.webAddress(target);
    if (address) {
      if (action === 'open') { await shell.openExternal(address); return {}; }
      if (action === 'view') return { kind: 'url', path: address, url: address, title: new URL(address).host, open: true };
      throw Error('Choose an address to open.');
    }
    const confirmed = action === 'tile' && typeof target === 'string' && path.isAbsolute(target) && made?.(id, target);
    const cwd = !confirmed && (await Promise.resolve(meta(id)).catch(() => null))?.cwd;
    const root = cwd && path.isAbsolute(cwd) ? await fsp.realpath(cwd).catch(() => null) : null;
    if (action === 'search') {
      if (!root) throw Error('This session has no folder.');
      let files;
      try { files = await names(root); } catch { throw Error('Search needs a Git folder.'); }
      const needle = String(query || '').toLowerCase();
      return { files: files.filter((name) => name.toLowerCase().includes(needle)).map((name) => ({ name, path: path.resolve(root, name) })) };
    }
    // A scrolling conversation must never trigger a history scan or load
    // document bodies. Resolve only local files the open session can show.
    if (action === 'tile') {
      if (!target || /^[\\/]{2}/.test(target)) throw Error('No local file.');
      const wanted = path.isAbsolute(target) ? path.resolve(target) : root && path.resolve(root, target);
      if (!wanted || (!inside(root, wanted) && !confirmed)) throw Error('No file here.');
      const file = await fsp.realpath(wanted);
      if (key(file) !== key(wanted) || !(await fsp.stat(file)).isFile()) throw Error('No file here.');
      const type = kind(file);
      const item = { path: file, kind: type };
      if (type === 'image') item.image = await thumbnail(file).catch(() => null);
      return item;
    }
    // A 4096-pixel picture takes 64 MB once drawn, for a preview an inch wide: the big ones of the list come small.
    if (action === 'small') {
      const file = typeof target === 'string' && path.isAbsolute(target) ? path.resolve(target) : null;
      if (!file || kind(file) !== 'image' || ![...views.values()].some((view) => key(view.file) === key(file))) throw Error('No file here.');
      return { image: await thumbnail(file).catch(() => null) };
    }
    const wanted = target || (action === 'tree' && root);
    if (!wanted || !path.isAbsolute(wanted)) throw Error('No file or folder here.');
    const file = await fsp.realpath(wanted);
    const inFolder = inside(root, file);
    if (action === 'tree' && inFolder) {
      const entries = await fsp.readdir(file, { withFileTypes: true });
      const files = entries.filter((d) => d.name.toLowerCase() !== '.git' && (d.isDirectory() || d.isFile())).map((d) => ({
        name: d.name, path: path.join(file, d.name), folder: d.isDirectory(),
      })).sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
      return { files };
    }
    if (action === 'tree') throw Error('This folder is outside the session.');
    const same = (item) => item.path && path.isAbsolute(item.path) && key(path.resolve(item.path)) === key(file);
    const pinned = (await catalog(id)).find(same);
    if (!inFolder && !pinned && !made?.(id, file) && !(await indexed(id)).some(same) && !(await changes({ sessionId: id })).files?.some(same)) {
      throw Error('This file is outside the session.');
    }
    const stat = await fsp.stat(file);
    if (!stat.isFile()) throw Error('Choose a file.');
    const open = canOpen(file) && (process.platform === 'win32' ? !path.basename(file).includes(':') : !(stat.mode & 0o111));
    if (action === 'show') { shell.showItemInFolder(file); return {}; }
    if (action === 'open' && open) {
      const reason = await shell.openPath(file);
      if (reason) throw Error(reason);
      return {};
    }
    if (action !== 'view') throw Error('This action is unavailable.');
    const type = kind(file);
    const result = { kind: type, path: file, title: pinned?.title || path.basename(file), open };
    if (['html', 'image', 'video', 'pdf'].includes(type)) return { ...result, url: url(file, type === 'html' ? (inFolder ? root : path.dirname(file)) : null) };
    const body = await textFile(file, pinned?.kind === 'diff' ? store.MAX_DIFF_BYTES : MAX_TEXT);
    if (type === 'diff' && !body.kind) return { ...result, cut: body.cut, changes: patchFiles(body.text, { root: pinned?.root || root }) };
    return { ...result, ...body, open: open && body.kind !== 'binary' };
  }
  return { page, linked, watch, serves, read: async (args) => {
    try { return { ok: true, ...await read(args) }; }
    catch (error) { return { ok: false, reason: error.message }; }
  } };
}
module.exports = { createPanel, canServePanelFile, canOpen, kind, MAX_TEXT, AGE };
