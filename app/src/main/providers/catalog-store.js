'use strict';

// THE SESSION CATALOG'S FILE (docs/orchestration/2026-12-26-backend/CATALOG.md). One row
// per transcript file, of every provider, in SQLite. It is a derived copy: the transcripts
// are the source, and everything here can be read from them again, slowly (180 GB).
// What nobody could make again (names, pins, links, generated titles) is not in it.
//
// One program per file. The owner holds a lock of SQLite's own on `<file>.owner`, which the
// system drops when the process ends, however it ends: no process id to check, nothing to
// clean up. A program that finds the file owned works on a private copy in the temp folder.
//
// Everything here is synchronous: it runs in the catalog's thread, never on a main thread.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Node 22 says on every start that its SQLite is experimental. A command must print its
// answer and nothing else.
function sqlite() {
  const { emitWarning } = process;
  process.emitWarning = () => {};
  try { return require('node:sqlite').DatabaseSync; } finally { process.emitWarning = emitWarning; }
}

const FORMAT = 1; // a change of the tables is a new file name, filled from the older file
const APPLICATION_ID = 0x48726272;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const FILL_CHUNK = 20_000;

const TABLES = `
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;
CREATE TABLE transcript(
  id INTEGER PRIMARY KEY,
  provider TEXT NOT NULL,
  path TEXT NOT NULL,
  session_id TEXT NOT NULL,
  size INTEGER NOT NULL,   -- size, mtime, ino: the file as it was when it was read
  mtime REAL NOT NULL,     -- seconds, as every reader compares it, never rounded
  ino TEXT,                -- Windows' numbers do not fit JavaScript's
  reader TEXT,             -- the version of the code that read it
  last_ms REAL,
  start TEXT,
  cwd TEXT,
  title TEXT,              -- the file's own, never a generated one
  entrypoint TEXT,
  parent_id TEXT,
  facts TEXT               -- JSON: what one provider or one reader has more
) STRICT;
CREATE TABLE prompt(
  transcript_id INTEGER PRIMARY KEY REFERENCES transcript(id) ON DELETE CASCADE,
  first TEXT,
  recent TEXT              -- JSON: the latest three
) STRICT;`;
const INDEXES = `
CREATE UNIQUE INDEX transcript_path ON transcript(path);
CREATE INDEX transcript_session ON transcript(session_id);
CREATE INDEX transcript_last ON transcript(last_ms);`;

const COLUMNS = ['provider', 'path', 'session_id', 'size', 'mtime', 'ino', 'reader', 'last_ms', 'start', 'cwd', 'title', 'entrypoint', 'parent_id', 'facts'];
const valuesOf = (row) => [row.provider, row.path, row.sessionId, row.size, row.mtime, row.ino == null ? null : String(row.ino), row.reader ?? null,
  row.lastMs ?? null, row.start ?? null, row.cwd ?? null, row.title ?? null, row.entrypoint ?? null, row.parentId ?? null,
  row.facts && Object.keys(row.facts).length ? JSON.stringify(row.facts) : null];
const textsOf = (row) => [row.first ?? null, row.recent?.length ? JSON.stringify(row.recent) : null];
const rowOf = (r) => {
  const row = {
    provider: r.provider, path: r.path, sessionId: r.session_id, size: r.size, mtime: r.mtime, ino: r.ino, reader: r.reader,
    lastMs: r.last_ms, start: r.start, cwd: r.cwd, title: r.title, entrypoint: r.entrypoint, parentId: r.parent_id,
    facts: {}, first: r.first, recent: [],
  };
  // One SQLite finds sound and we cannot read is shown by its columns; `stampOf` has its file read again.
  try { if (r.facts) row.facts = JSON.parse(r.facts) || {}; } catch { row.reader = 'unread'; }
  try { if (r.recent) row.recent = JSON.parse(r.recent) || []; } catch { /* three prompts, for a preview */ }
  return row;
};

const FULL = `SELECT ${COLUMNS.map((c) => `t.${c}`).join(',')}, p.first, p.recent FROM transcript t LEFT JOIN prompt p ON p.transcript_id=t.id`;
// In the order of the file: newest first jumped all over it, 11 to 15 s for 104 MB that
// Windows no longer held in memory (2026-12-26).
function* allRows(db, which = '', ...values) { for (const r of db.prepare(`${FULL} ${which} ORDER BY t.id`).iterate(...values)) yield rowOf(r); }

// What went wrong, in the four words a caller decides by.
function faultOf(error) {
  const code = Number(error?.errcode) & 0xff;
  if ([5, 6].includes(code)) return 'busy';
  if (code === 13 || error?.code === 'ENOSPC') return 'full';
  if ([11, 26].includes(code) || error?.damaged) return 'damaged';
  return 'other';
}

// The file for one program and one transcripts folder: a test or a drive that is pointed
// at other transcripts has another file, whatever cache folder it was given.
function catalogFile(cacheDir, projectsDir, program = null) {
  let real = path.resolve(projectsDir);
  try { real = fs.realpathSync.native(real); } catch { /* not there yet */ }
  if (process.platform === 'win32') real = real.toLowerCase();
  const of = crypto.createHash('sha1').update(real).digest('hex').slice(0, 8);
  return path.join(cacheDir, `catalog-${FORMAT}-${of}${program ? `-${program}` : ''}.db`);
}

const pause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
// Windows refuses to move a file that a scanner or a reader holds, for a moment.
function move(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try { fs.renameSync(from, to); return; } catch (error) {
      if (attempt >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
      pause(20 * attempt);
    }
  }
}
const dropFile = (file) => { for (const end of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + end, { force: true, maxRetries: 5, retryDelay: 40 }); };

// Private files of programs that were killed, half-made files, files set aside.
function sweep(dir, mine, at) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names.filter(mine)) {
    const old = path.join(dir, name);
    try { if (at - fs.statSync(old).mtimeMs > KEEP_MS) fs.rmSync(old, { force: true }); } catch { /* held: next time */ }
  }
}

// The database asks for 4 KB at a time, and each question passes the virus scan. Read once
// in large pieces first, the same 104 MB are in memory in 0.4 s and the rows in 0.3 s.
// (Mapping the file does it too, but a bad spot on the disk would end the program.)
const PIECE = 8 * 1024 * 1024;
function readAhead(file) {
  let handle = null;
  try {
    handle = fs.openSync(file, 'r');
    const piece = Buffer.allocUnsafe(PIECE);
    while (fs.readSync(handle, piece, 0, PIECE, null) > 0) { /* only to have been read */ }
  } catch { /* the database says what is wrong with it */ } finally { if (handle !== null) fs.closeSync(handle); }
}

function connect(DatabaseSync, file, { readOnly = false, busyMs = 5000 } = {}) {
  const db = new DatabaseSync(file, { readOnly });
  try {
    db.exec(`PRAGMA busy_timeout=${busyMs}; PRAGMA foreign_keys=ON; PRAGMA cache_size=-65536;`);
    if (!readOnly) db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA journal_size_limit=16777216;');
    return db;
  } catch (error) { db.close(); throw error; }
}

// A database whose own name is missing or makes no sense is damaged, however sound SQLite
// finds it. One that would not be read just now is not: that error goes on as it is.
const metaOf = (db, key) => { const found = db.prepare('SELECT value FROM meta WHERE key=?').get(key); try { return found ? JSON.parse(found.value) : null; } catch { return null; } };
const nameOf = (db) => metaOf(db, 'name') || (() => { throw Object.assign(new Error('the session catalog has no name'), { damaged: true }); })();

const isOurs = (db) => db.prepare('PRAGMA application_id').get().application_id === APPLICATION_ID
  && db.prepare('PRAGMA user_version').get().user_version === FORMAT;

// A row out of an old list is somebody else's file: one the columns cannot take is left out.
const storable = (row) => row && [row.path, row.sessionId].every((v) => typeof v === 'string' && v) && [row.size, row.mtime].every(Number.isFinite)
  && [...valuesOf(row), ...textsOf(row)].every((v) => v === null || typeof v === 'string' || Number.isFinite(v));

// A new file is filled beside its place, with the indexes made at the end (one by one they
// cost fifteen minutes for a million rows, together five seconds), and moved in whole: a
// file that is there is a finished one.
function build(DatabaseSync, file, rows, meta = {}) {
  const inMemory = file === ':memory:';
  const making = inMemory ? file : `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.new`;
  const db = new DatabaseSync(making);
  try {
    db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-65536; PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=${FORMAT};`);
    db.exec(TABLES);
    const put = db.prepare(`INSERT INTO transcript(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(() => '?').join(',')})`);
    const text = db.prepare('INSERT INTO prompt(transcript_id, first, recent) VALUES(?,?,?)');
    let count = 0;
    const paths = new Set();
    db.exec('BEGIN');
    for (const row of rows || []) {
      if (paths.has(row.path)) continue;
      paths.add(row.path);
      const { lastInsertRowid } = put.run(...valuesOf(row));
      text.run(lastInsertRowid, ...textsOf(row));
      count += 1;
      if (count % FILL_CHUNK === 0) db.exec('COMMIT; BEGIN');
    }
    const note = db.prepare('INSERT INTO meta(key, value) VALUES(?,?)');
    for (const [key, value] of Object.entries({ ...meta, name: crypto.randomUUID() })) note.run(key, JSON.stringify(value));
    db.exec('COMMIT');
    db.exec(INDEXES);
    db.exec('ANALYZE');
    if (inMemory) { db.exec('PRAGMA foreign_keys=ON'); return db; }
    db.close();
    dropFile(file);
    move(making, file);
    return null;
  } catch (error) {
    try { db.close(); } catch { /* closed */ }
    if (!inMemory) dropFile(making);
    throw error;
  }
}

// The checks a copy must pass before it may stand in for the file.
function verify(DatabaseSync, file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (!isOurs(db)) return false;
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') return false;
    return !db.prepare('PRAGMA foreign_key_check').get();
  } catch { return false; } finally { db.close(); }
}

const copyOf = (file) => `${file}.copy`;
// Written beside, checked, and only then in the place of yesterday's. It opens its own
// connection: a million rows take six seconds, in a thread of their own.
function copyCatalog(file, { DatabaseSync = sqlite(), busyMs = 5000 } = {}) {
  const making = `${copyOf(file)}.${process.pid}.new`;
  dropFile(making);
  const reader = connect(DatabaseSync, file, { readOnly: true, busyMs });
  try { reader.exec(`VACUUM INTO '${making.replaceAll("'", "''")}'`); } finally { reader.close(); }
  if (!verify(DatabaseSync, making)) { dropFile(making); return false; }
  move(making, copyOf(file));
  return true;
}

function sweepDerived(file, at = Date.now()) {
  const base = path.basename(file) + '.';
  sweep(path.dirname(file), (name) => name.startsWith(base) && /\.(new|restored|damaged)(-wal|-shm)?$/.test(name), at);
}

function setAside(file, at = Date.now()) {
  const aside = file + '.' + at + '.damaged';
  for (const end of ['-wal', '-shm', '']) if (fs.existsSync(file + end)) move(file + end, aside + end);
  return aside;
}

// One local writer. Readers of a separate derived index never wait on this
// lock. SQLite releases it on close or process exit.
function takeOwnership(what, waitMs = 200, DatabaseSync = sqlite()) {
  let lock = null;
  try {
    fs.mkdirSync(path.dirname(what), { recursive: true });
    lock = new DatabaseSync(`${what}.owner`);
    lock.exec(`PRAGMA busy_timeout=${waitMs}; BEGIN EXCLUSIVE`);
    return lock;
  } catch (error) {
    try { lock?.close(); } catch { /* not open */ }
    if (faultOf(error) !== 'busy') throw error;
    return null;
  }
}

// `guestOf`: files to read, and only read, while the program they belong to runs.
// `seeds` give the rows for a file that is not there yet (the lists of the version before,
// each by itself: one that cannot be read costs only its own rows), and are asked only then.
function openCatalog({ file, seeds = [], tempDir = path.join(os.tmpdir(), 'harbor-catalog'), log = () => {}, now = Date.now, busyMs = 5000, guestOf = [], DatabaseSync = sqlite() } = {}) {
  let db = null;
  let owner = null;
  let at = file; // where the rows are: the file itself, a private one, or ':memory:'
  let statements = new Map();
  let wasRead = false;
  const copyFile = copyOf(file);

  const own = (what = file, waitMs = 200) => takeOwnership(what, waitMs, DatabaseSync);
  // The lock is an empty file. One with something else in it locks nothing, and is made anew.
  const ownAfresh = () => {
    try { return own(); } catch (error) {
      if (faultOf(error) !== 'damaged') throw error;
      dropFile(`${file}.owner`);
      return own();
    }
  };
  const disown = () => { try { owner?.close(); } catch { /* gone */ } owner = null; };

  const discardCatalog = () => {
    const aside = setAside(file, now());
    log(`the session catalog was damaged; it was set aside as ${aside}`);
  };
  function* seedRows() {
    for (const seed of seeds) {
      try { for (const row of seed()) if (storable(row)) yield row; } catch (error) { log(`a list of the version before could not be read whole: ${error.message}`); }
    }
  }
  // Yesterday's copy under a new name, so that nobody takes its answers for the old ones.
  const restore = () => {
    if (!fs.existsSync(copyFile) || !verify(DatabaseSync, copyFile)) return false;
    const making = `${file}.${process.pid}.restored`;
    fs.copyFileSync(copyFile, making);
    const made = new DatabaseSync(making);
    made.prepare('INSERT INTO meta(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('name', JSON.stringify(crypto.randomUUID()));
    made.close();
    move(making, file);
    return true;
  };
  const openFile = () => {
    if (!fs.existsSync(file) && !restore()) build(DatabaseSync, file, seedRows());
    const opened = connect(DatabaseSync, file, { busyMs });
    try {
      if (!isOurs(opened)) throw Object.assign(new Error('this is not a session catalog'), { damaged: true });
      nameOf(opened);
      return opened;
    } catch (error) { opened.close(); throw error; }
  };

  // A file of this program alone, gone when it closes. It starts with what the real one
  // holds, so that nothing has to be read again.
  const goPrivate = (why) => {
    log(`the session catalog ${file} cannot be used (${why}); this program works on one of its own`);
    let known = [];
    let meta = {};
    let source = null;
    try {
      if (fs.existsSync(file)) {
        readAhead(file);
        source = connect(DatabaseSync, file, { readOnly: true, busyMs });
        // With how the folder was spelled for them: the caller may spell it another way.
        if (isOurs(source)) { known = allRows(source); meta = { root: metaOf(source, 'root') }; }
      }
    } catch { known = []; }
    if (!source) known = seedRows();
    try {
      fs.mkdirSync(tempDir, { recursive: true });
      at = path.join(tempDir, `${crypto.randomUUID()}.db`);
      build(DatabaseSync, at, known, meta);
      return connect(DatabaseSync, at, { busyMs });
    } catch (error) {
      log(`no private file either (${error.message}); the session catalog is kept in memory`);
      at = ':memory:';
      return build(DatabaseSync, at, source ? allRows(source) : seedRows(), meta);
    } finally { try { source?.close(); } catch { /* not open */ } }
  };

  let guest = false;
  let visiting = guestOf;
  const visit = () => {
    for (const name of visiting) {
      if (!fs.existsSync(name) || !fs.existsSync(`${name}.owner`)) continue;
      try {
        // Another guest that asks at this moment holds it for an instant, a program keeps it.
        // Asked twice without waiting: 30 ms of SQLite's own waiting are 260 on Windows.
        let free = own(name, 0);
        if (!free) { pause(20); free = own(name, 0); }
        if (free) { free.close(); continue; }
        const opened = connect(DatabaseSync, name, { readOnly: true, busyMs });
        try { if (isOurs(opened) && nameOf(opened)) { guest = true; at = name; return opened; } } catch { /* damaged */ }
        opened.close();
      } catch { /* the next one, or a file of its own */ }
    }
    return null;
  };
  const open = () => {
    statements = new Map();
    wasRead = false;
    guest = false;
    const visited = visit();
    if (visited) return visited;
    at = file;
    sweep(tempDir, (name) => name.endsWith('.db') || /\.db-(wal|shm|journal)$/.test(name), now());
    try {
      owner ||= ownAfresh();
      if (!owner) return goPrivate('another Harbor has it open');
      sweepDerived(file, now());
      try { return openFile(); } catch (error) {
        if (faultOf(error) !== 'damaged') throw error;
        discardCatalog();
        return openFile();
      }
    } catch (error) { disown(); return goPrivate(error.message); }
  };
  db = open();

  const ask = (sql) => {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  };
  // Before all rows are read; one session by its id needs a few pages.
  const allOf = (...which) => {
    if (!wasRead && at !== ':memory:') readAhead(at);
    wasRead = true;
    return allRows(db, ...which);
  };
  const noteMeta = (key, value) => ask('INSERT INTO meta(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));

  // One pass in one short transaction: all of it or nothing. Throws with `fault` (busy,
  // full, damaged, other); the caller keeps what it could not save.
  function save({ put = [], gone = [], meta = null } = {}) {
    try {
      db.exec('BEGIN IMMEDIATE');
      const insert = ask(`INSERT INTO transcript(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(() => '?').join(',')})
        ON CONFLICT(path) DO UPDATE SET ${COLUMNS.filter((c) => c !== 'path').map((c) => `${c}=excluded.${c}`).join(',')} RETURNING id`);
      const text = ask('INSERT INTO prompt(transcript_id, first, recent) VALUES(?,?,?) ON CONFLICT(transcript_id) DO UPDATE SET first=excluded.first, recent=excluded.recent');
      for (const row of put) text.run(insert.get(...valuesOf(row)).id, ...textsOf(row));
      const remove = ask('DELETE FROM transcript WHERE path=?');
      for (const name of gone) remove.run(name);
      for (const [key, value] of Object.entries(meta || {})) noteMeta(key, value);
      db.exec('COMMIT');
    } catch (error) {
      try { if (db.isTransaction) db.exec('ROLLBACK'); } catch { /* the fault below says it */ }
      throw Object.assign(error, { fault: faultOf(error) });
    }
  }

  return {
    get file() { return at; },
    get kind() { return guest ? 'guest' : at === file ? 'own' : at === ':memory:' ? 'memory' : 'private'; },
    get name() { return nameOf(db); },
    meta: (key) => metaOf(db, key),
    count: () => ask('SELECT count(*) n FROM transcript').get().n,
    rows: () => allOf(),
    claudeRows: (sinceMs = null) => (sinceMs === null ? allOf("WHERE t.provider='claude'") : allOf("WHERE t.provider='claude' AND t.last_ms>=?", sinceMs)),
    otherRows: () => allOf("WHERE t.provider<>'claude'"),
    // What was known of every Claude transcript, for a look at everything.
    files: function* files() { for (const r of db.prepare("SELECT path, size, mtime, ino, reader FROM transcript WHERE provider='claude'").iterate()) yield r; },
    cwds: () => ask("SELECT DISTINCT cwd FROM transcript WHERE provider='claude' AND cwd IS NOT NULL").all().map((r) => r.cwd),
    // What one file was when it was read, without its texts: asked for every file there is.
    stampOf: (name) => ask('SELECT path, session_id AS sessionId, size, mtime, ino, CASE WHEN facts IS NULL OR json_valid(facts) THEN reader ELSE \'unread\' END AS reader FROM transcript WHERE path=?').get(name) || null,
    byPath: (name) => { const r = ask(`${FULL} WHERE t.path=?`).get(name); return r ? rowOf(r) : null; },
    // The files of one folder.
    under: (dir) => ask('SELECT path FROM transcript WHERE path > ? AND path < ?').all(dir + path.sep, `${dir}${path.sep}\uffff`).map((r) => r.path),
    // Sessions with more than one file: a handful, and which file counts is each provider's rule.
    doubles: () => ask("SELECT session_id FROM transcript WHERE provider='claude' GROUP BY session_id HAVING count(*) > 1").all().map((r) => r.session_id),
    bySession: (id) => ask(`${FULL} WHERE t.session_id=?`).all(id).map(rowOf),
    save,
    copy: () => !guest && at === file && copyCatalog(file, { DatabaseSync, busyMs }),
    // After a `damaged` fault: set aside, and open again from the copy, or empty. Its name
    // is a new one, so whoever holds rows from before takes everything again.
    repair() {
      try { db.close(); } catch { /* closed */ }
      statements = new Map();
      if (guest) visiting = []; // not ours to mend: on with a file of its own
      else if (at === file) { try { discardCatalog(); } catch (error) { disown(); db = goPrivate(`it is damaged and cannot be moved: ${error.message}`); return; } }
      db = open();
    },
    // Working on a file of its own because the real one was held: is it free now? What was
    // learned meanwhile is not in it, so the caller looks at everything again.
    comeBack() {
      if (guest || at === file) return false;
      try { owner = ownAfresh(); } catch { return false; }
      if (!owner) return false;
      let real = null;
      try { real = openFile(); } catch (error) { disown(); log(`the session catalog ${file} still cannot be used (${error.message})`); return false; }
      const was = at;
      try { db.close(); } catch { /* closed */ }
      if (was !== ':memory:') { try { dropFile(was); } catch { /* swept later */ } }
      [db, at, statements, wasRead] = [real, file, new Map(), false];
      log(`the session catalog ${file} is free again and in use`);
      return true;
    },
    // The same transcripts folder under another spelling (a drive letter, a link to it).
    rebase(from, to) {
      if (guest) return;
      db.prepare("UPDATE OR REPLACE transcript SET path=?1 || substr(path, length(?2)+1) WHERE provider='claude' AND substr(path, 1, length(?2))=?2")
        .run(to + path.sep, from + path.sep);
    },
    close() {
      const was = at;
      try { if (was === file && !guest) db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* a reader is in it: the next open does it */ }
      try { db.close(); } catch { /* closed */ }
      disown();
      if (!guest && was !== file && was !== ':memory:') { try { dropFile(was); } catch { /* the next private one sweeps it */ } }
    },
  };
}

module.exports = { FORMAT, takeOwnership, sweepDerived, setAside, catalogFile, copyCatalog, copyOf, faultOf, openCatalog };
