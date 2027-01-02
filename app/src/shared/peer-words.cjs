'use strict';

// THE WORDS OF A MESSAGE BETWEEN SESSIONS WHILE IT WAITS (2027-01-01).
//
// Claude queues a message without its words in a session that carries Harbor's own plugin (an in-process prompt hook),
// and writes them only when it reads the message. Until then the only copy outside Claude's memory is the sender's. So
// bin/harbor-msg leaves it here, just before it posts, and the window asks by session and time: the entry lands a fifth
// of a second later. A few per session, for ten minutes; a file nobody wrote to for an hour is removed by the next send.

const fs = require('node:fs');
const path = require('node:path');
const { inboxDir } = require('./peer-inbox.cjs');

const KEEP = 12;
const KEEP_MS = 10 * 60_000;
const LANDS_WITHIN_MS = 10_000;
const STALE_MS = 60 * 60_000;

const dirOf = (env) => path.join(path.dirname(inboxDir(env)), 'waiting');
const fileOf = (sessionId, env) => (/^[0-9a-f-]{36}$/i.test(String(sessionId || '')) ? path.join(dirOf(env), `${String(sessionId).toLowerCase()}.json`) : null);
function read(file) {
  try { const rows = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(rows) ? rows : []; } catch { return []; }
}
function write(file, rows) {
  const next = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(next, JSON.stringify(rows));
  fs.renameSync(next, file);
}

// One sender at a time writes for a recipient (harbor-msg holds a lock on it). A note is a help, never a reason to fail.
function note(sessionId, text, env = process.env, at = Date.now()) {
  const file = fileOf(sessionId, env);
  if (!file) return;
  try {
    fs.mkdirSync(dirOf(env), { recursive: true });
    write(file, [...read(file).filter((row) => at - row.at < KEEP_MS), { text, at }].slice(-KEEP));
    for (const name of fs.readdirSync(dirOf(env))) {
      const other = path.join(dirOf(env), name);
      try { if (at - fs.statSync(other).mtimeMs > STALE_MS) fs.rmSync(other, { force: true }); } catch { /* another sender was first */ }
    }
  } catch { /* the message still goes out */ }
}

// It never reached the session.
function forget(sessionId, text, env = process.env) {
  const file = fileOf(sessionId, env);
  try { if (file) write(file, read(file).filter((row) => row.text !== text)); } catch { /* it ages out */ }
}

// The note behind an entry that landed at `ts`. An old entry never touches the disk, so reading a long log costs nothing.
function find(sessionId, ts, env = process.env, now = Date.now()) {
  const when = Date.parse(ts);
  if (!(Math.abs(now - when) < KEEP_MS)) return null;
  const file = fileOf(sessionId, env);
  return (file && read(file).findLast((row) => row.at <= when && when - row.at <= LANDS_WITHIN_MS)) || null;
}

module.exports = { note, forget, find };
