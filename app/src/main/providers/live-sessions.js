'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

// WHAT EACH LIVE CLAUDE SESSION IS DOING, IN THE CLI'S OWN WORDS (2026-12-25).
// Claude Code keeps one small file per running process, `<home>/sessions/<pid>.json`
// (read off 2.1.321: pid, sessionId, entrypoint, status, waitingFor, updatedAt),
// and rewrites it whenever its status changes: `busy`, `idle`, `shell` (idle with
// a shell of its own still running) or `waiting`, with what it waits for
// ("permission prompt", "input needed", "dialog open"). That is every session on
// the machine, in a Harbor pane or not, for the price of reading 1 KB when it
// changes: no process is started (`claude agents --json` costs 0.6 to 0.9 s and
// 190 MB a call here) and nothing is polled.
//
// A process that is killed leaves its file behind, so an entry counts only while
// its process is alive, asked at the moment the answer is used. A pid Windows has
// since given to something else would pass that, so a file not touched for two
// days is not believed either.
//
// A file that cannot be read just now (being rewritten, locked) keeps what it
// last said: only a file that is gone, or says something else, changes a status.
const FILE = /^(\d+)\.json$/;
const STALE_MS = 48 * 60 * 60 * 1000;
const MAX_BYTES = 256 * 1024;
const STATUS = { busy: 'working', shell: 'idle', idle: 'idle', waiting: 'blocked' };

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

function parseLiveSession(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  const status = STATUS[raw?.status];
  if (!status || !Number.isInteger(raw.pid) || raw.pid < 2 || typeof raw.sessionId !== 'string' || !raw.sessionId) return null;
  return {
    pid: raw.pid,
    sessionId: raw.sessionId,
    entrypoint: typeof raw.entrypoint === 'string' ? raw.entrypoint : null,
    status,
    waitingFor: status === 'blocked' && typeof raw.waitingFor === 'string' ? raw.waitingFor.slice(0, 60) : null,
    updatedAt: Number(raw.updatedAt) || Number(raw.statusUpdatedAt) || 0,
  };
}

// `homes` are Claude config homes. `onChange(ids)` names the sessions whose
// status, or whose very existence, changed.
function createLiveSessions({ homes = [], onChange = () => {}, watch = fs.watch, isAlive = pidAlive, now = Date.now, debounceMs = 200, readFile = (file) => fsp.readFile(file, 'utf8') } = {}) {
  const entries = new Map(); // file -> entry
  let bySession = new Map(); // session id -> entries, asked once per rail row
  const pending = new Set();
  const watchers = [];
  let timer = null;
  let closed = false;
  // One flush at a time, in the order asked: a slow read must not land over a newer one.
  let flushing = Promise.resolve();

  // undefined: it could not be read just now.
  async function read(file) {
    try {
      const stat = await fsp.stat(file);
      if (!stat.isFile() || stat.size > MAX_BYTES) return null;
      const text = await readFile(file);
      JSON.parse(text); // half written
      return parseLiveSession(text);
    } catch (error) { return error?.code === 'ENOENT' ? null : undefined; }
  }

  async function flush() {
    const files = [...pending];
    pending.clear();
    const changed = new Set();
    for (const file of files) {
      const before = entries.get(file);
      const after = await read(file);
      if (closed) return;
      if (after === undefined) continue;
      // /clear keeps the process and changes the session: remember what it held.
      if (after && before) after.held = before.sessionId === after.sessionId ? before.held : [...(before.held || []), before.sessionId];
      if (after) entries.set(file, after); else entries.delete(file);
      if (before?.sessionId === after?.sessionId && before?.status === after?.status && before?.waitingFor === after?.waitingFor) continue;
      for (const entry of [before, after]) if (entry) changed.add(entry.sessionId);
    }
    bySession = new Map();
    for (const entry of entries.values()) bySession.set(entry.sessionId, [...(bySession.get(entry.sessionId) || []), entry]);
    if (changed.size) onChange([...changed]);
  }

  function schedule(file) {
    if (closed) return;
    pending.add(file);
    if (!timer) {
      timer = setTimeout(() => { timer = null; flushing = flushing.then(flush).catch(() => {}); }, debounceMs);
      timer.unref?.();
    }
  }

  async function list(dir) {
    for (const name of await fsp.readdir(dir).catch(() => [])) if (FILE.test(name)) schedule(path.join(dir, name));
  }

  // Several homes can share one folder through a junction: one watch for it.
  const followed = new Set();
  async function follow(dir) {
    if (closed || followed.has(dir)) return;
    followed.add(dir);
    try {
      const watcher = watch(dir, { persistent: false }, (_event, name) => {
        if (!name) list(dir).catch(() => {});
        else if (FILE.test(String(name))) schedule(path.join(dir, String(name)));
      });
      watcher.on?.('error', () => {});
      watchers.push(watcher);
    } catch { /* listed once, not followed */ }
    await list(dir);
  }

  const realSessions = (home) => fsp.realpath(path.join(home, 'sessions')).catch(() => null);

  // No session has run in this home yet, so it has no folder to watch: the home
  // is watched until the CLI makes one.
  async function awaitSessions(home) {
    try { if (!(await fsp.stat(home)).isDirectory()) return; } catch { return; }
    if (closed) return;
    let watcher = null;
    const arrived = async (_event, name) => {
      if (name && String(name) !== 'sessions') return;
      const dir = await realSessions(home);
      if (!dir) return;
      try { watcher?.close(); } catch { /* already gone */ }
      await follow(dir);
    };
    try {
      watcher = watch(home, { persistent: false }, (event, name) => { arrived(event, name).catch(() => {}); });
      watcher.on?.('error', () => {});
      watchers.push(watcher);
    } catch { return; }
    await arrived(); // made between the look and the watch
  }

  async function start() {
    for (const home of homes) {
      const dir = await realSessions(home);
      if (dir) await follow(dir);
      else await awaitSessions(home);
    }
  }

  // The entry for a session, or null when nothing alive holds it.
  function get(sessionId) {
    let best = null;
    for (const entry of bySession.get(sessionId) || []) {
      if (now() - entry.updatedAt > STALE_MS || best?.updatedAt >= entry.updatedAt) continue;
      if (isAlive(entry.pid)) best = entry;
    }
    return best;
  }

  return {
    start,
    get,
    ids: () => [...bySession.keys()],
    close() {
      closed = true;
      clearTimeout(timer);
      for (const watcher of watchers) { try { watcher.close(); } catch { /* already gone */ } }
    },
  };
}

module.exports = { createLiveSessions, parseLiveSession };
