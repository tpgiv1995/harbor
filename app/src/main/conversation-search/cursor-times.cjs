'use strict';

// The JSONL transcript is authoritative for the words. Some versions
// record times only in the session's SQLite store. Read just the clock
// on UserMessage or ConversationStep.assistant_message, and only use it
// for an exact, unambiguous match. No other text leaves this reader.
const fs = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const key = (role, text) => createHash('sha256').update(role).update(text.trim()).digest('base64');

// Only the varint and length-delimited fields of the two protobufs
// above matter. An unknown format leaves the file time in effect.
function fields(bytes) {
  const data = new Map();
  let i = 0;
  function number() {
    let n = 0, scale = 1;
    while (i < bytes.length && scale <= Number.MAX_SAFE_INTEGER) {
      const b = bytes[i++];
      n += (b & 127) * scale;
      if (b < 128) return n;
      scale *= 128;
    }
    return NaN;
  }
  while (i < bytes.length) {
    const tag = number();
    const field = Math.floor(tag / 8);
    if (!field) return null;
    if (tag % 8 === 0) {
      const value = number();
      if (!Number.isSafeInteger(value)) return null;
      data.set(field, value);
    } else if (tag % 8 === 2) {
      const length = number();
      if (!(i + length <= bytes.length)) return null;
      if (field === 1) data.set(field, bytes.subarray(i, i + length));
      i += length;
    } else return null;
  }
  return data;
}
function remember(times, bytes) {
  const top = fields(bytes);
  const first = top?.get(1);
  if (!Buffer.isBuffer(first)) return;
  // UserMessage.started_at_ms = 25. AssistantMessage.started_at_ms = 2.
  const user = top.has(25);
  const record = user ? top : fields(first);
  const text = record?.get(1);
  const at = record?.get(user ? 25 : 2);
  if (!Buffer.isBuffer(text) || !Number.isSafeInteger(at) || at < 1e12 || at > Date.now() + 86400000) return;
  const id = key(user ? 'user' : 'assistant', text.toString('utf8'));
  times.set(id, times.has(id) && times.get(id) !== at ? null : at);
}

async function directories(folder, pattern) {
  const rows = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  return rows.filter(item => item.isDirectory() && pattern.test(item.name)).map(item => item.name);
}
const uuid = /^[a-f0-9-]{36}$/i;
async function stores(home) {
  const paths = new Map();
  const root = path.join(home, 'chats');
  for (const hash of await directories(root, /^[a-f0-9]{32}$/i)) {
    const folder = path.join(root, hash);
    for (const id of await directories(folder, uuid)) {
      paths.set(id, paths.has(id) ? null : path.join(folder, id, 'store.db'));
    }
  }
  return paths;
}

function cursorTimes() {
  const homes = new Map(), opened = new Map();
  return async function forLog(log, pace) {
    const id = log.sessionId;
    const project = path.resolve(log.path, '../../..');
    const home = path.resolve(project, '../..');
    if (!uuid.test(id) || path.basename(path.dirname(project)) !== 'projects' ||
      path.join(project, 'agent-transcripts', id, id + '.jsonl') !== log.path) return null;
    let db;
    try {
      if (!homes.has(home)) homes.set(home, stores(home));
      const paths = await homes.get(home);
      if (!paths.has(id)) {
        // A chat created after the one shallow listing. Cursor names
        // the folder after the resolved path in its own trust record.
        const { workspacePath } = JSON.parse(await fs.readFile(path.join(project, '.workspace-trusted'), 'utf8'));
        if (!path.isAbsolute(workspacePath)) return null;
        const hash = createHash('md5').update(path.resolve(workspacePath)).digest('hex');
        paths.set(id, path.join(home, 'chats', hash, id, 'store.db'));
      }
      const file = paths.get(id);
      if (!file) return null;
      const stat = await fs.stat(file);
      if (!stat.isFile()) return null;
      db = new DatabaseSync(file, { readOnly: true });
      db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=80');
      const end = db.prepare('SELECT max(rowid) AS n FROM blobs').get().n;
      const prev = opened.get(file);
      const view = prev && prev.ino === stat.ino && prev.end <= end ? prev : { ino: stat.ino, end: 0, times: new Map() };
      // End the SQLite read before yielding to a more recent chat.
      const next = db.prepare("SELECT rowid,data FROM blobs WHERE rowid>? AND rowid<=? AND substr(data,1,1)=X'0a' ORDER BY rowid");
      while (view.end < end) {
        let read = 0;
        for (const row of next.iterate(view.end, end)) {
          const data = Buffer.from(row.data.buffer, row.data.byteOffset, row.data.byteLength);
          remember(view.times, data);
          view.end = row.rowid;
          read += data.length;
          if (read >= 524288) break;
        }
        if (read < 524288) break;
        if (pace) await pace(read);
      }
      view.end = end || 0;
      opened.set(file, view);
      return row => view.times.get(key(row.speaker, row.text)) ?? null;
    } catch (err) {
      if (err.code === 'ENOSPC' || err.catalog) throw err;
      return null; // older installation or optional store unavailable
    }
    finally { db?.close(); }
  };
}

module.exports = { cursorTimes };
