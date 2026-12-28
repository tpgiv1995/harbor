'use strict';

// WHAT A SESSION PUT IN THE SIDE PANEL. `bin/harbor-panel` writes it from inside a
// session, the desktop watches the folder and draws it. One JSON file per session,
// and one folder beside it for the diffs it holds:
//   <dir>/<session>.json          { version: 1, items: [{ id, kind, title, path, at }] }
//                                 kind 'file', 'diff', or 'url' (path is a web address)
//   <dir>/<session>/<id>.diff
// A 'file' item points at the file where it is, so the panel always shows it as it
// is now. A 'diff' item is a copy: the folder it was taken from moves on.

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { withLock } = require('./os-lock.cjs');
const { sharedDataDir } = require('./tasks-file.cjs');

const MAX_ITEMS = 40;
const MAX_DIFF_BYTES = 4 * 1024 * 1024;
const TITLE_MAX = 120;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/;

const panelDir = (env = process.env) => (env.HARBOR_PANEL_DIR ? path.resolve(env.HARBOR_PANEL_DIR) : path.join(sharedDataDir(), 'panel'));
const validSession = (id) => SESSION_ID.test(String(id || ''));
const itemsFile = (dir, sessionId) => path.join(dir, `${sessionId}.json`);
const diffFile = (dir, sessionId, id) => path.join(dir, sessionId, `${id}.diff`);
const sessionOfFile = (name) => {
  const id = String(name || '').replace(/\.json$/, '');
  return id !== name && validSession(id) ? id : null;
};
const tidyTitle = (title, fallback) => (String(title || '').replace(/\s+/g, ' ').trim() || fallback).slice(0, TITLE_MAX);

function readable(item) {
  return Boolean(item) && /^[a-f0-9]{8}$/.test(item.id) && ['file', 'diff', 'url'].includes(item.kind)
    && typeof item.path === 'string' && typeof item.title === 'string' && Number.isFinite(item.at);
}

// A file that cannot be read shows no items, never an error: the panel is a view.
async function readItems(dir, sessionId) {
  if (!validSession(sessionId)) return [];
  try { return listOf(await fsp.readFile(itemsFile(dir, sessionId), 'utf8')).filter(readable); } catch { return []; }
}

function listOf(text) {
  const doc = JSON.parse(text);
  if (!Array.isArray(doc?.items)) throw new SyntaxError('no list of items');
  return doc.items;
}

// Before a change, "not there" and "cannot be read" are two things. Only a missing
// file starts empty. A damaged one is set aside, so what it held is not written over,
// and any other error stops the change. Items of a kind this version does not know
// stay in the file.
async function readForChange(dir, sessionId) {
  const file = itemsFile(dir, sessionId);
  let text;
  try { text = await fsp.readFile(file, 'utf8'); } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  try { return listOf(text); } catch {
    await fsp.rename(file, `${file}.${Date.now()}.damaged`);
    return [];
  }
}

// Whole or not at all. Windows refuses a rename while a reader or a virus scan holds
// the old file, for a moment.
async function replace(file, text, options = 'utf8') {
  const temp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fsp.writeFile(temp, text, options);
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fsp.rename(temp, file);
      return;
    } catch (error) {
      if (attempt >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) {
        await fsp.rm(temp, { force: true }).catch(() => {});
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
    }
  }
}

async function change(dir, sessionId, edit) {
  if (!validSession(sessionId)) throw new Error('no session: run this inside a session, or name one with --session');
  return withLock(`harbor-panel:${path.resolve(dir).toLowerCase()}:${sessionId}`, async () => {
    await fsp.mkdir(dir, { recursive: true });
    const before = await readForChange(dir, sessionId);
    const { items, result } = await edit(before);
    const kept = items.slice(-MAX_ITEMS);
    await replace(itemsFile(dir, sessionId), `${JSON.stringify({ version: 1, items: kept }, null, 1)}\n`);
    const left = new Set(kept.map((item) => item?.id));
    for (const item of before) {
      if (item?.kind === 'diff' && !left.has(item.id)) await fsp.rm(diffFile(dir, sessionId, item.id), { force: true }).catch(() => {});
    }
    return result;
  }, { waitMs: 10_000 });
}

// The same file or address shown again is the same item, moved to the end: the panel
// opens it afresh instead of listing it twice.
function addOnce(dir, sessionId, { kind, target, title, fallback, now }) {
  const name = (value) => (kind === 'file' ? value.toLowerCase() : value);
  const same = (item) => item?.kind === kind && typeof item.path === 'string' && name(item.path) === name(target);
  return change(dir, sessionId, async (items) => {
    const old = items.find(same);
    const item = { id: old?.id || crypto.randomBytes(4).toString('hex'), kind, title: tidyTitle(title || old?.title, fallback), path: target, at: now };
    return { items: [...items.filter((entry) => !same(entry)), item], result: item };
  });
}

function addFile(dir, sessionId, { path: file, title, now = Date.now() }) {
  const full = path.resolve(file);
  return addOnce(dir, sessionId, { kind: 'file', target: full, title, fallback: path.basename(full), now });
}

// Only http and https, and never a name or password in the address: this list is a
// plain file.
function webAddress(text) {
  let url = null;
  try { url = new URL(String(text)); } catch { return null; }
  return /^https?:$/.test(url.protocol) && url.hostname && !url.username && !url.password ? url.href : null;
}

async function addUrl(dir, sessionId, { url, title, now = Date.now() }) {
  const address = webAddress(url);
  if (!address) throw new Error('an address starts with http:// or https:// and holds no user name or password');
  return addOnce(dir, sessionId, { kind: 'url', target: address, title, fallback: new URL(address).host, now });
}

async function addDiff(dir, sessionId, { text, root, title, now = Date.now() }) {
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_DIFF_BYTES) {
    throw new Error(`this diff is ${(bytes / 1048576).toFixed(1)} MB; the panel takes up to ${MAX_DIFF_BYTES / 1048576} MB. Name the files you mean.`);
  }
  return change(dir, sessionId, async (items) => {
    const item = { id: crypto.randomBytes(4).toString('hex'), kind: 'diff', title: tidyTitle(title, 'Changes'), path: path.resolve(root), at: now };
    await fsp.mkdir(path.join(dir, sessionId), { recursive: true });
    await fsp.writeFile(diffFile(dir, sessionId, item.id), text, 'utf8');
    return { items: [...items, item], result: item };
  });
}

// `ids` null takes everything out.
const remove = (dir, sessionId, ids = null) => change(dir, sessionId, async (items) => {
  const gone = items.filter((item) => !ids || ids.includes(item?.id));
  return { items: items.filter((item) => !gone.includes(item)), result: gone };
});

module.exports = {
  replace, MAX_ITEMS, MAX_DIFF_BYTES, panelDir, validSession, sessionOfFile, diffFile, itemsFile, readItems, addFile, addUrl, webAddress, addDiff, remove,
};
