'use strict';

// Derived, local to one user and one transcript root. The two applications
// have independent session catalogs. Only this rebuildable text index is
// shared. Its writer and both readers run off the UI threads.
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { matchText, snippet, finder } = require('../../shared/message-words.cjs');
const { createPairs, phraseQuery, TOKENIZER } = require('./phrases.cjs');
const { catalogFile } = require('../providers/catalog-store.js');

const FORMAT = 1;
const PAGE = 20;
const LOW_SPACE = -1;
function indexFile(cacheDir, projectsDir) {
  const key = path.basename(catalogFile(cacheDir, projectsDir)).split('-').at(-1);
  return path.join(cacheDir, 'conversations-' + FORMAT + '-' + key);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY, session TEXT NOT NULL UNIQUE, provider TEXT NOT NULL,
  file TEXT NOT NULL, identity TEXT NOT NULL, bytes INTEGER NOT NULL,
  modified REAL NOT NULL, offset INTEGER NOT NULL, tail TEXT NOT NULL,
  complete INTEGER NOT NULL CHECK (complete IN (0,1))
) STRICT;
CREATE INDEX IF NOT EXISTS log_file ON log(file);
CREATE TABLE IF NOT EXISTS readiness (slot INTEGER PRIMARY KEY CHECK(slot=1), remaining INTEGER NOT NULL, total INTEGER NOT NULL, unread INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS words (
  id INTEGER PRIMARY KEY, log INTEGER NOT NULL REFERENCES log(id) ON DELETE CASCADE,
  start INTEGER NOT NULL, end INTEGER NOT NULL, part INTEGER NOT NULL,
  speaker TEXT NOT NULL, sender TEXT, stamp INTEGER, step INTEGER, body TEXT NOT NULL,
  UNIQUE(log,start,part)
) STRICT;
CREATE INDEX IF NOT EXISTS prompts ON words(log, step) WHERE step IS NOT NULL;
CREATE VIRTUAL TABLE IF NOT EXISTS speech USING fts5(
  body, content=words, content_rowid=id, prefix='1 2 3 4 5',
  tokenize="${TOKENIZER}"
);
CREATE VIRTUAL TABLE IF NOT EXISTS phrases USING fts5(pair, content='', contentless_delete=1, tokenize='ascii');
CREATE TRIGGER IF NOT EXISTS added AFTER INSERT ON words BEGIN
  INSERT INTO speech(rowid,body) VALUES (new.id,new.body);
END;
CREATE TRIGGER IF NOT EXISTS removed BEFORE DELETE ON words BEGIN
  INSERT INTO speech(speech,rowid,body) VALUES ('delete',old.id,old.body);
  DELETE FROM phrases WHERE rowid=old.id;
END;
`;

function connection(file, readOnly = false) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly });
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=' + (readOnly ? 80 : 1500));
    if (readOnly) db.exec('PRAGMA query_only=ON; PRAGMA cache_size=-16384');
    else db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-32768; PRAGMA wal_autocheckpoint=4096');
    return db;
  } catch (err) { db.close(); throw err; }
}

const logCols = 'id, session AS sessionId, provider, file AS path, identity, bytes, modified, offset, tail, complete';
function openIndex(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = connection(file);
  const pairs = createPairs();
  function write(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* auto-rollback on disk full */ }
      throw err;
    }
  }
  try {
    write(() => db.exec(SCHEMA));
    const one = db.prepare('SELECT ' + logCols + ' FROM log WHERE session=?');
    const drop = db.prepare('DELETE FROM log WHERE session=?');
    const save = db.prepare('INSERT INTO log(session,provider,file,identity,bytes,modified,offset,tail,complete) VALUES(?,?,?,?,?,?,?,?,?) ' +
      'ON CONFLICT(session) DO UPDATE SET file=excluded.file,identity=excluded.identity,bytes=excluded.bytes,' +
      'modified=excluded.modified,offset=excluded.offset,tail=excluded.tail,complete=excluded.complete RETURNING id');
    const add = db.prepare('INSERT INTO words(id,log,start,end,part,speaker,sender,stamp,step,body) VALUES(?,?,?,?,?,?,?,?,?,?)');
    // FTS can walk rowids in order without allocating and sorting every
    // result of a common word. Allocate neighbours for equal timestamps.
    const addPhrase = db.prepare('INSERT INTO phrases(rowid,pair) VALUES(?,?)');
    const latest = db.prepare('SELECT max(id) AS last FROM words WHERE id>=? AND id<?');
    const rewind = db.prepare('DELETE FROM words WHERE log=? AND start >= (SELECT min(start) FROM words WHERE log=? AND step>=?)');
    function put({ source, reset, rows }) {
      const { sessionId, provider, path: name, identity, bytes, modified, offset, tail, complete } = source;
      if (reset) drop.run(sessionId);
      const { id } = save.get(sessionId, provider, name, identity, bytes, modified, offset, tail, +complete);
      let base = -1, next = 0, bucket = -1;
      for (const row of rows) {
        if (row.rewind != null) { rewind.run(id, id, row.rewind); continue; }
        const time = row.at ?? Math.floor(modified);
        const start = Math.max(1, Math.min(8000000000000, time)) * 1000;
        if (start !== bucket) {
          bucket = base = start;
          next = (latest.get(base, base + 1000).last ?? (base - 1)) + 1;
        }
        while (next >= base + 1000) {
          // A file with only a file time can have many thousands of rows.
          // Jump over any occupied interval instead of replacing a neighbour.
          base = next;
          next = (latest.get(base, base + 1000).last ?? (base - 1)) + 1;
        }
        add.run(next, id, row.start, row.end, row.part, row.speaker, row.sender, row.at, row.step, row.text);
        const phrase = pairs.of(row.text);
        if (phrase) addPhrase.run(next, phrase);
        next++;
      }
    }
    function checkPostings() {
      db.exec("INSERT INTO speech(speech,rank) VALUES('integrity-check',1); INSERT INTO phrases(phrases) VALUES('integrity-check')");
    }
    return {
      get: id => one.get(id),
      idAt: name => db.prepare('SELECT session FROM log WHERE file=?').get(name)?.session,
      status: ({ left, total, errors }) => write(() => db.prepare('INSERT OR REPLACE INTO readiness VALUES(1,?,?,?)').run(left, total, errors)),
      pause: () => write(() => db.prepare('UPDATE readiness SET remaining=? WHERE slot=1').run(LOW_SPACE)),
      all: () => db.prepare('SELECT ' + logCols + ' FROM log').all(),
      commit(items) {
        try { write(() => { for (const item of items) put(item); }); }
        catch (err) {
          // A broken segment directory can surface on INSERT as a
          // constraint failure. Only rebuild if FTS confirms damage.
          if ((err.errcode & 255) === 19) checkPostings();
          throw err;
        }
      },
      remove: sessionId => write(() => drop.run(sessionId)),
      check() {
        checkPostings();
        if (db.prepare('PRAGMA foreign_key_check').get() || db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw Error('Search index check failed');
      },
      close: () => { pairs.close(); db.close(); },
    };
  } catch (err) { pairs.close(); db.close(); throw err; }
}

// A log can be rewritten at the same time, offset, and even length.
// Bind the pick to the actual words the reader saw. Do this for one
// result page, never for every row in a posting list.
function signature(row) {
  return createHash('sha256').update([row.start, row.part, row.speaker].join('/') + '/').update(row.body).digest('hex');
}

const select = table => `
SELECT ${table}.rowid AS id, log.session AS sessionId, log.provider,
       words.start, words.end, words.part, words.speaker, words.sender, words.stamp AS at,
       CASE WHEN words.stamp IS NULL THEN log.modified END AS fileTime,
       CAST(words.body AS BLOB) AS body
FROM ${table} CROSS JOIN words ON words.id=${table}.rowid CROSS JOIN log ON log.id=words.log
WHERE ${table} MATCH ? AND ${table}.rowid < ? ORDER BY ${table}.rowid DESC LIMIT ?`;
const SELECT = select('speech');

function readSearch(file) {
  const db = connection(file, true);
  try {
    const find = db.prepare(SELECT), phrase = db.prepare(select('phrases'));
    const status = db.prepare('SELECT remaining,total,unread FROM readiness WHERE slot=1');
    const neighbour = (compare, order) => db.prepare('SELECT id,start,part,speaker,CAST(body AS BLOB) AS body FROM words ' +
      'WHERE log=? AND (start,part) ' + compare + ' (?,?) ORDER BY start ' + order + ', part ' + order + ' LIMIT 1');
    const previous = neighbour('<', 'DESC'), next = neighbour('>', 'ASC');
    function adjacent(statement, row) {
      const item = statement.get(row.log, row.start, row.part);
      return item ? { id: item.id, match: signature(item) } : null;
    }
    const target = db.prepare('SELECT words.log,words.start,words.end,words.part,words.speaker,CAST(words.body AS BLOB) AS body,log.file,log.identity,log.provider ' +
      'FROM words JOIN log ON log.id=words.log WHERE words.id=? AND log.session=?');
    return {
      status() {
        const row = status.get();
        return row?.remaining === LOW_SPACE ? { ...row, paused: 'space' } : row || null;
      },
      search(input, { before } = {}) {
        const pair = phraseQuery(input);
        const match = pair || matchText(input);
        if (!match) return { rows: [], next: null };
        const rows = (pair ? phrase : find).all(match, Number.isSafeInteger(before) && before > 0 ? before : Number.MAX_SAFE_INTEGER, PAGE + 1);
        const more = rows.length > PAGE;
        if (more) rows.pop();
        const findWord = finder(input);
        const page = rows.map(row => {
          const { body, ...hit } = row;
          return { ...hit, match: signature(row), snippet: snippet(Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('utf8'), findWord) };
        });
        return { rows: page, next: more ? page.at(-1).id : null };
      },
      locate(id, sessionId, match) {
        // Electron's Node 22 ends a SQLite text result at its first NUL.
        // Re-read the bytes so the comparison covers the whole message.
        const row = target.get(id, sessionId);
        if (!row || match !== signature(row)) return undefined;
        row.body = Buffer.from(row.body).toString('utf8');
        return { ...row, previous: adjacent(previous, row), next: adjacent(next, row) };
      },
      explain: () => db.prepare('EXPLAIN QUERY PLAN ' + SELECT).all('"example"', Number.MAX_SAFE_INTEGER, PAGE),
      close: () => db.close(),
    };
  } catch (err) { db.close(); throw err; }
}

module.exports = { indexFile, openIndex, readSearch, matchText, PAGE };
