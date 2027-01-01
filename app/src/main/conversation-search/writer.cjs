'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: yieldFor } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const { takeOwnership, setAside, sweepDerived } = require('../providers/catalog-store.js');
const { openIndex } = require('./store.cjs');
const repair = require('./repair.cjs');
const { updateLog } = require('./update.cjs');

const MiB = 1024 * 1024;
const columns = 'provider,session_id AS sessionId,path,size AS bytes,ino,mtime*1000 AS modified,last_ms AS last';
const priority = row => row.provider !== 'codex' ? 0 :
  (/[\\/]archived_sessions[\\/]/i.test(row.path) ? 2 : 0) + Number(row.path.endsWith('.zst'));
const preferred = (one, two) => priority(one) !== priority(two) ? priority(one) < priority(two) : one.modified > two.modified;
const unchanged = (row, old) => old?.complete && old.path === row.path && row.bytes === old.bytes &&
  (row.ino == null || old.identity.endsWith('-' + row.ino)) &&
  Math.abs(row.modified - old.modified) < 0.001 && old.provider === row.provider;

function catalogSources(file, choices = new Map()) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA query_only=ON; PRAGMA busy_timeout=500; PRAGMA cache_size=-8192');
    const named = db.prepare('SELECT ' + columns + ' FROM transcript WHERE session_id=?');
    const byPath = db.prepare('SELECT session_id AS sessionId FROM transcript WHERE path=?');
    function fromCatalog(read) {
      try { return read(); } catch (err) { err.catalog = true; throw err; }
    }
    function list(rows) {
      const newest = new Map();
      for (const row of rows) {
        const old = newest.get(row.sessionId);
        const choice = old && choices.get(row.sessionId);
        if (!old || row.path === choice || (old.path !== choice && preferred(row, old))) newest.set(row.sessionId, row);
      }
      return newest;
    }
    return {
      all: () => fromCatalog(() => list(db.prepare('SELECT ' + columns + ' FROM transcript').iterate())),
      byId: id => fromCatalog(() => list(named.iterate(id)).get(id)),
      idAt: file => fromCatalog(() => byPath.get(file)?.sessionId),
      close() { db.close(); },
    };
  } catch (err) { db.close(); throw err; }
}

// Budget a single background thread, including posting-list writes. This
// is back pressure on actual work. A caught-up index schedules no timer.
function budget(file, rate = 35 * MiB, share = 0.20) {
  let start = performance.now(), last = performance.eventLoopUtilization(), bytes = 0;
  let due = 0, spaceCheck = 0;
  return async size => {
    bytes += size;
    spaceCheck += size;
    const now = performance.now();
    if (!size || spaceCheck > 128 * MiB) {
      const disk = fs.statfsSync(path.dirname(file));
      spaceCheck = 0;
      if (disk.bavail * disk.bsize < Math.min(5 * 1024 * MiB, disk.blocks * disk.bsize / 20)) {
        throw Object.assign(new Error('Low disk space'), { code: 'ENOSPC' });
      }
    }
    if (now - start < 12 && bytes < MiB) return;
    const active = performance.eventLoopUtilization(last).active;
    const elapsed = now - start;
    due += Math.max(active / share, 1000 * bytes / rate) - elapsed;
    due = Math.max(-25, Math.min(750, due));
    if (os.freemem() < Math.min(2 * 1024 * MiB, os.totalmem() / 8)) due = Math.max(due, 500);
    if (due >= 4) {
      await yieldFor(due);
      due -= performance.now() - now;
    }
    start = performance.now();
    last = performance.eventLoopUtilization();
    bytes = 0;
  };
}

function createWriter({ file, catalog, choices, beforeRepair, progress = () => {}, onError = () => {}, pace = budget(file) }) {
  const lock = takeOwnership(file, 0);
  if (!lock) return null;
  let index, sources;
  try {
    sources = catalogSources(catalog, choices);
    sweepDerived(file);
    if (repair.marked(file)) {
      beforeRepair?.();
      setAside(file);
    }
    try { index = openIndex(file); }
    catch (err) {
      if (!repair.signal(file, err)) throw err;
      beforeRepair?.();
      setAside(file);
      index = openIndex(file);
    }
  } catch (err) { sources?.close(); lock.close(); throw err; }
  const urgent = new Set(), queue = new Map(), pending = new Map();
  const unread = new Set(), reading = new Set();
  const controller = new AbortController();
  const dates = require('./cursor-times.cjs').cursorTimes();
  const stats = { total: 0, visited: 0, messages: 0, bytes: 0, errors: 0 };
  let chars = 0, last = 0, active = null;
  function report() {
    stats.errors = unread.size;
    const result = { ...stats, left: queue.size + urgent.size + pending.size + reading.size };
    index.status(result);
    progress(result);
  }
  function reconcile() {
    const rows = sources.all();
    stats.total = rows.size;
    for (const old of index.all()) {
      const row = rows.get(old.sessionId);
      if (row && unchanged(row, old)) rows.delete(old.sessionId);
      // A temporary catalog omission must not cause a cold rebuild.
      if (!row) retire(old);
    }
    for (const row of [...rows.values()].sort((a, b) => b.last - a.last)) queue.set(row.sessionId, row);
    report();
  }
  // A janitor for the derived rows. Never remove a transcript. On a
  // temporary read failure retain the last good version for the next pass.
  function retire(old) {
    if (!old) return;
    try { fs.statSync(old.path); } catch (e) { if (e.code === 'ENOENT') index.remove(old.sessionId); }
  }
  function flush() {
    if (!pending.size) return;
    index.commit(pending.values());
    pending.clear();
    chars = 0;
    if (performance.now() - last >= 1000) { report(); last = performance.now(); }
  }
  const save = (item, size) => {
    if (pending.has(item.source.sessionId)) flush();
    pending.set(item.source.sessionId, item);
    chars += size;
    if (chars >= 512 * 1024 || pending.size >= 64 || !item.source.complete) flush();
  };
  async function visit(id, priority) {
    if (priority) { flush(); urgent.delete(id); }
    const row = priority ? sources.byId(id) : queue.get(id);
    queue.delete(id);
    if (!row) { retire(index.get(id)); unread.delete(id); return; }
    reading.add(id);
    // Between chunks of an old log, serve new conversations. Keep the
    // current stream (including a partial line) and never nest twice.
    const pause = priority ? pace : async bytes => {
      await pace(bytes);
      if (!urgent.size) return;
      for (const other of [...urgent]) {
        if (controller.signal.aborted) break;
        if (other !== id) await visit(other, true);
      }
    };
    try {
      const change = await updateLog(index, row, { save, dates, pace: pause, signal: controller.signal });
      stats.bytes += change.bytes;
      stats.messages += change.messages;
      stats.visited++;
      if (!change.interrupted) unread.delete(id);
      if (priority) flush();
    } catch (err) {
      if (err.code === 'ENOSPC' || err.code === 'ERR_SQLITE_ERROR') throw err;
      unread.add(id);
      onError(err, row);
    } finally { reading.delete(id); }
  }
  async function drain() {
    await pace(0);
    while (!controller.signal.aborted && (urgent.size || queue.size)) {
      const priority = urgent.size > 0;
      await visit((priority ? urgent : queue).keys().next().value, priority);
    }
    flush();
    report();
  }
  const run = () => {
    if (!active) active = drain().catch(err => {
      if (err.code === 'ENOSPC' || (err.errcode & 255) === 13) {
        // Normally the reserve leaves space to tell both applications.
        try { index.pause(); } catch { /* the volume already filled */ }
      }
      throw err;
    }).finally(() => { active = null; });
    return active;
  };
  return {
    reconcile, run, stats,
    changed(ids, gone = []) {
      for (const id of ids) urgent.add(id);
      for (const name of gone) {
        const id = index.idAt(name);
        if (id) urgent.add(id);
      }
      return run();
    },
    async close() {
      controller.abort();
      try { await active; } catch { /* caller received the error */ }
      try { sources.close(); index.close(); } finally { lock.close(); }
    },
  };
}

module.exports = { createWriter, budget, catalogSources, preferred, unchanged };
