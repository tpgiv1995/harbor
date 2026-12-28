'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { replace } = require('../shared/panel-store.cjs');
const { randomBytes, randomUUID } = require('node:crypto');
const { PASTE_DIR, PASTE_FILE } = require('./clipboard-images.js');

const MAX_DELAY = 2147483647;
const LATE = 'The time has passed. Send now?';
const UNCERTAIN = 'Delivery was interrupted. Check the conversation before sending again.';

async function save(file, items) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await replace(file, JSON.stringify(items), { mode: 0o600, encoding: 'utf8', flush: true });
}

const pathKey = (p) => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
const ownedName = /^[a-f0-9-]{36}\.(png|jpg)$/;
function scheduledPictures(file, pasteDir) {
  const dir = path.join(path.dirname(file), 'scheduled-attachments');
  const inFolder = (target, root, names) => target && pathKey(path.dirname(target)) === pathKey(root) && names.test(path.basename(target));
  const owned = (target) => inFolder(target, dir, ownedName);
  const paste = (target) => inFolder(target, pasteDir, PASTE_FILE);
  async function discard(files) {
    for (const name of files) await fs.unlink(name).catch(() => {});
  }
  async function copy(attachments, returning, created) {
    const result = [];
    for (const { path: source, kind } of attachments || []) {
      if (!(returning ? owned(source) || paste(source) : paste(source))) {
        result.push({ path: source, kind });
        continue;
      }
      const folder = returning ? pasteDir : dir;
      const base = returning ? 'paste-' + randomBytes(8).readBigUInt64BE() : randomUUID();
      const target = path.join(folder, base + path.extname(source));
      await fs.mkdir(folder, { recursive: true });
      try {
        await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
      } catch (error) {
        // A missing image must not prevent taking the words back to edit.
        if (returning && error.code === 'ENOENT') { result.push({ path: source, kind }); continue; }
        throw error;
      }
      created.push(target);
      const handle = await fs.open(target, 'r+');
      try {
        if (returning) {
          const fresh = new Date();
          await handle.utimes(fresh, fresh);
        }
        await handle.sync();
      } finally { await handle.close(); }
      result.push({ path: target, kind });
    }
    return result;
  }
  const release = (item) => discard((item.attachments || []).map((a) => a.path).filter(owned));
  async function collect(items) {
    const held = new Set(items.flatMap((row) => (row.attachments || []).map((a) => a.path).filter(owned)));
    const names = await fs.readdir(dir).catch(() => []);
    await discard(names.filter((name) => ownedName.test(name)).map((name) => path.join(dir, name)).filter((p) => !held.has(p)));
  }
  return { copy, discard, release, collect };
}

// One writer and one deadline per desktop, regardless of how many sessions
// are open. A persisted claim precedes each send so a restart never repeats it.
function createLater({ file, pasteDir = PASTE_DIR, deliver, emit, now = Date.now, schedule = setTimeout, cancel = clearTimeout, write = save }) {
  let items = [];
  const pictures = scheduledPictures(file, pasteDir);
  // Protect both the durable list and the next list during replacement.
  // Cleanup may run between the start of a save and its rename.
  let saving = [];
  function keepsAttachment(target) {
    if (!started || unreadable) return true;
    const wanted = pathKey(target);
    const uses = (row) => row.attachments?.some((file) => file.path && pathKey(file.path) === wanted);
    return items.some(uses) || saving.some(uses);
  }
  let timer;
  let stopped = false;
  let suspended = false;
  let sleepCount = 0;
  let started = false;
  let chain = Promise.resolve();
  const delivering = new Set();
  let unreadable = '';
  // A refused claim leaves that row waiting. A refused outcome write
  // leaves the new state in memory and needs only a disk write.
  const claims = new Map();
  let dirty;
  function retry(previous, error) {
    const delay = Math.min(60000, previous ? previous.delay * 2 : 5000);
    return { at: now() + delay, delay, reason: error.message };
  }
  const fault = () => unreadable || dirty?.reason || claims.values().next().value?.reason || '';
  const serial = (fn) => {
    const answer = chain.then(fn);
    chain = answer.catch(() => {});
    return answer;
  };
  function arm() {
    cancel(timer);
    if (stopped || suspended || unreadable) return;
    let at = dirty?.at ?? Infinity;
    for (const item of items) {
      if (item.state === 'waiting') at = Math.min(at, claims.get(item.id)?.at ?? item.at);
    }
    if (Number.isFinite(at)) {
      const armedAt = sleepCount;
      timer = schedule(() => serial(() => armedAt === sleepCount && due(false)), Math.max(0, Math.min(MAX_DELAY, at - now())));
    }
  }
  function publish() {
    arm();
    emit({ items, fault: fault() });
  }
  async function commit(next, outcome = false) {
    next.sort((a, b) => a.at - b.at);
    saving = next;
    try {
      await write(file, next);
      dirty = null;
    } catch (error) {
      if (!outcome) throw error;
      dirty = retry(dirty, error);
    } finally { saving = []; }
    for (const id of claims.keys()) {
      if (!next.some((row) => row.id === id && row.state === 'waiting' && items.includes(row))) claims.delete(id);
    }
    items = next;
    publish();
  }
  function patch(id, change) {
    return items.map((item) => item.id === id ? { ...item, ...change } : item);
  }
  async function sendWithAttachments(item, awake) {
    for (const attachment of item.attachments || []) {
      const target = attachment.path;
      try {
        if (!(await fs.stat(target)).isFile()) throw Error('Not a file');
        await fs.access(target, fs.constants.R_OK);
      } catch {
        const name = path.basename(target || '') || 'the attachment';
        return { ok: false, reason: 'Cannot read ' + name + '. Restore it or take the message back to change its attachments.' };
      }
    }
    if (stopped || suspended || awake !== sleepCount) return { ok: false, reason: LATE };
    return deliver(item);
  }
  async function finish(item, result) {
    if (!result?.ok || result.cancelled) {
      await commit(patch(item.id, { state: 'ask', reason: result?.reason || UNCERTAIN }), true);
      return;
    }
    // A crash between acknowledgement and cleanup must not turn a known
    // delivery into an invitation to send it again. Never expose sent rows.
    const remaining = items.filter((row) => row.id !== item.id);
    try {
      await write(file, patch(item.id, { state: 'sent' }));
    } catch (error) {
      // Disk still says sending. Only a decision can resolve it on restart.
      items = remaining;
      dirty = retry(dirty, error);
      publish();
      return;
    }
    await commit(remaining, true);
    await pictures.release(item);
  }
  async function dispatch(item) {
    const awake = sleepCount;
    await commit(patch(item.id, { state: 'sending', reason: '' }));
    if (stopped || suspended || awake !== sleepCount) {
      await commit(patch(item.id, { state: 'ask', reason: LATE }), true);
      return;
    }
    // Delivery runs outside the writer so other deadlines can still fire.
    const run = sendWithAttachments(item, awake).catch((error) => ({ ok: false, reason: error.message }))
      .then((result) => serial(() => finish(item, result))).finally(() => delivering.delete(run));
    delivering.add(run);
  }
  async function due(recover) {
    if (stopped || suspended || unreadable) return;
    const time = now();
    const awake = sleepCount;
    const next = items.filter((item) => item.state !== 'sent').map((item) => {
      if (recover && !started && item.state === 'sending') return { ...item, state: 'ask', reason: UNCERTAIN };
      if (item.state === 'waiting' && item.at <= time && (recover || time - item.at > 10 * 60000)) {
        return { ...item, state: 'ask', reason: LATE };
      }
      return item;
    });
    if (dirty?.at <= time || next.length !== items.length || next.some((row, i) => row !== items[i])) {
      await commit(next, true);
    }
    for (const item of items) {
      if (stopped || suspended || recover || awake !== sleepCount) break;
      if (item.state !== 'waiting' || item.at > time || claims.get(item.id)?.at > time) continue;
      try { await dispatch(item); }
      catch (error) {
        claims.set(item.id, retry(claims.get(item.id), error));
        publish();
      }
    }
    arm();
  }
  const start = () => serial(async () => {
    try {
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      if (!Array.isArray(data)) throw Error('Cannot read scheduled messages.');
      items = data;
    } catch (error) { if (error.code !== 'ENOENT') { unreadable = error.message; publish(); return; } }
    await due(true);
    await pictures.collect(items);
    started = true;
  });
  const change = (args = {}) => serial(async () => {
    if (args.action === 'list') return { ok: true, items, fault: fault() };
    if (unreadable) throw Error(unreadable);
    if (stopped) throw Error('Harbor is closing.');
    const old = items.find((item) => item.id === args.id && item.sessionId === args.sessionId);
    if (args.id && !old) throw Error('This message is no longer waiting.');
    if (old?.state === 'sending') throw Error('This message is being sent.');
    if (args.action === 'put') {
      const { sessionId, text, at } = args;
      if (!sessionId || /^(pane|live):/.test(sessionId)) throw Error('Wait for this window to get a session ID.');
      if (!Number.isFinite(at) || at <= now()) throw Error('Choose a future time.');
      const attachments = old?.attachments || args.attachments || [];
      if (typeof text !== 'string' || (!text.trim() && !attachments.length)) throw Error('Write a message first.');
      const created = [];
      try {
        const row = { id: old?.id || randomUUID(), sessionId, text, at, state: 'waiting',
          attachments: await pictures.copy(attachments, false, created),
          provider: old?.provider || args.provider, home: old?.home || args.home };
        await commit([...items.filter((item) => item !== old), row]);
        return { ok: true, row };
      } catch (error) {
        await pictures.discard(created);
        throw error;
      }
    }
    if (!old) throw Error('Message not found.');
    if (args.action === 'remove') {
      const created = [];
      try {
        const attachments = await pictures.copy(old.attachments, true, created);
        await commit(items.filter((item) => item !== old));
        await pictures.release(old);
        return { ok: true, row: { ...old, attachments } };
      } catch (error) {
        await pictures.discard(created);
        throw error;
      }
    }
    if (args.action === 'send') await dispatch(old);
    else throw Error('Unknown action.');
    return { ok: true, row: old };
  }).catch((error) => ({ ok: false, reason: error.message }));
  return {
    start, change, keepsAttachment, suspend() { sleepCount++; suspended = true; cancel(timer); },
    resume() { suspended = false; return serial(() => due(true)); },
    // Nothing is claimed after this. What was being delivered is finished and written down,
    // and only then may another Harbor read the file: one that was closing sent a message
    // the next one had already taken back.
    async stop() {
      stopped = true;
      cancel(timer);
      await chain;
      while (delivering.size) await Promise.allSettled([...delivering]);
      await chain;
    },
  };
}
module.exports = { createLater };
