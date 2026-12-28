'use strict';

const { watchPath } = require('../watch-path.js');

const { EventEmitter } = require('node:events');
const { deriveDefaults } = require('../config/defaults.js');
const { codePointSlice, createHistoryIndexWorker } = require('./history-index.js');

const defaultIndex = createHistoryIndexWorker();
async function runIndexer(args) { return defaultIndex.run(args); }

const UNESCAPE = { t: '\t', n: '\n', r: '\r', '\\': '\\' };
const unescapeColumn = (value) => (value.includes('\\') ? value.replace(/\\([\\tnr])/g, (_, char) => UNESCAPE[char]) : value);

function parseEmitTsv(text) {
  return String(text).split(/\r?\n/).filter(Boolean).map(parseEmitLine);
}

function parseEmitLine(line) {
  const columns = line.split('\t');
  const parts = columns.length < 11 ? columns : columns.map(unescapeColumn);
  const [id, lastActive, project, title, firstPrompt, cwd, file, entrypoint, start, mt, hasTitle] = parts;
  return {
    id,
    lastActive,
    project: (project || '').trim(),
    title: title || (parts.length >= 11 ? '(no user messages)' : ''),
    firstPrompt: firstPrompt ? codePointSlice(firstPrompt, 300).replace(/[\t\n]/g, ' ') : null,
    cwd: cwd || null,
    ...(file ? { path: file } : {}),
    ...(entrypoint ? { entrypoint } : {}),
    ...(parts.length >= 11 ? { meta: { id, cwd: cwd || null, project: (project || '').trim(), title: hasTitle === '0' ? null : title,
      firstPrompt: firstPrompt || null, path: file, entrypoint: entrypoint || null, start: start || null, mt: Number(mt) || null } } : {}),
  };
}

const TREE_TYPES = { P: 'project', S: 'session', N: 'new-session', M: 'more', F: 'folder' };

function parseTreeTsv(text) {
  return String(text).split(/\r?\n/).filter(Boolean).map((line) => {
    const [key, ...display] = line.split('\t');
    const [prefix, ...value] = key.split(':');
    return {
      key,
      type: TREE_TYPES[prefix] || 'unknown',
      value: value.join(':'),
      display: display.join('\t'),
    };
  });
}

function createHistoryProvider(options = {}) {
  const defaults = deriveDefaults();
  const provider = new EventEmitter();
  const historyIndex = options.historyIndex || createHistoryIndexWorker({
    projectsDir: options.projectsPath || defaults.paths.projectsDir,
    cacheDir: options.cacheDir || defaults.paths.cacheDir,
    profiles: options.profiles,
    ...(options.titlesFile ? { titlesFile: options.titlesFile } : null),
    // A long-lived app keeps its passes in memory and rewrites the cache (68 MB
    // for 41,000 sessions) at most every 15 minutes and on closing; the phone server passes indexReadOnly and never
    // writes it (see history-index.js, "ONE WRITER").
    saveIntervalMs: options.indexSaveIntervalMs ?? 15 * 60_000,
    readOnly: options.indexReadOnly === true,
    // The worker's own warnings (a cache write that would not land) surface
    // as 'log' events so the app can put them in its durable lifecycle log.
    onLog: (line) => provider.emit('log', line),
    // A change that fell inside the refresh floor: ask once more now that it is over.
    onStale: () => provider.emit('history-changed'),
  });
  const execute = options.runIndexer || ((args) => historyIndex.run(args));
  const watchFactory = options.watchFactory || ((target, cb) => watchPath(target, { recursive: true }, cb));
  const debounceMs = options.debounceMs ?? 5000;
  const maxWaitMs = options.maxWaitMs ?? 30_000;
  const now = options.now || Date.now;
  const projectsPath = options.projectsPath || defaults.paths.projectsDir;
  let timer = null;
  let firstChangeAt = null;
  let watcher = null;
  let migrationTimer = null; let migrationClosed = false;
  provider.startBackgroundMigration = () => {
    if (migrationTimer || migrationClosed || !historyIndex.migrateEntries) return;
    let changed = false;
    const step = async () => {
      try {
        const result = await historyIndex.migrateEntries(32);
        changed ||= result.changed > 0;
        if (migrationClosed) return;
        if (result.remaining && result.changed) migrationTimer = setTimeout(step, 100);
        else { migrationTimer = null; if (changed) provider.emit('history-changed'); }
      } catch { migrationTimer = null; }
    };
    migrationTimer = setTimeout(step, 0);
  };

  // A TRAILING DEBOUNCE WITH A CEILING (2026-10-21 audit). Every write under
  // ~/.claude/projects reset a 5 s timer, and a busy session writes every
  // second or so, so on a Claude-only busy stream the refresh never fired:
  // titles, membership and recency froze for as long as the work went on (60 s
  // of one-second writes produced zero events). Quiet still settles after
  // debounceMs; a stream that never pauses refreshes at least every maxWaitMs.
  // The consumer's refresh stays single-flight (sidebar-bridge.js), so this
  // can never start overlapping scans.
  // The names the watcher reported since the last refresh go to the index in
  // one message just before the refresh it triggers, so a pass re-checks only
  // those transcripts (history-index.js noteChanged, 2026-11-01). A nameless
  // event or a watcher error sends null: the next pass walks everything.
  const reported = new Set();
  const sendReported = () => {
    if (!reported.size || typeof historyIndex.noteChanged !== 'function') { reported.clear(); return; }
    const names = [...reported];
    reported.clear();
    Promise.resolve(historyIndex.noteChanged(names)).catch(() => {});
  };
  const changed = (eventType, filename) => {
    reported.add(filename ?? null);
    const at = now();
    if (firstChangeAt === null) firstChangeAt = at;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      firstChangeAt = null;
      sendReported();
      provider.emit('history-changed');
    }, Math.max(0, Math.min(debounceMs, firstChangeAt + maxWaitMs - at)));
  };
  // HB-001, the launch blocker. fs.watch throws ENOENT SYNCHRONOUSLY when the
  // directory does not exist, and this constructor runs inside the
  // app.whenReady() chain, so on a machine where no Claude session has ever run
  // there is no ~/.claude/projects, the rejection escapes, and Harbor exits
  // before it draws a window. That is not an edge case: it is the first minute
  // of anybody else's first run, which is exactly who this repo is being handed
  // to. Nothing about a missing history directory should be fatal; it means the
  // rail is empty until the first session exists.
  //
  // A WATCH THAT IS NOT THERE IS TRIED AGAIN (2026-12-26). One that could not be armed,
  // or that died later (a buffer overrun, a folder moved away and back), stayed dead
  // until the next launch, and with it every new session and title. It is looked for
  // every 30 s, only while there is none, and the first thing after it stands again is
  // one look at everything, because what happened in between was told to nobody.
  //
  // The rest of the repo already got this right and this was the one site that
  // missed it (swept 2026-07-29): provider-history.js:112, delegate.js:109 (which
  // also creates the dir and degrades to a poll), dist-watcher.js:43 and
  // transcript.js:1013 all wrap the same call.
  let rearmTimer = null;
  let ended = false;
  const lost = (error) => {
    const old = watcher;
    watcher = null;
    try { old?.close?.(); } catch { /* already closed */ }
    if (ended) return;
    clearTimeout(rearmTimer);
    rearmTimer = setTimeout(() => { if (arm()) changed('rename', null); }, options.rearmMs ?? 30_000);
    rearmTimer.unref?.();
    // Deferred: a synchronous emit from inside the constructor reaches nobody,
    // because the caller has not attached its listener yet.
    setImmediate(() => provider.emit('watch-error', error));
  };
  function arm() {
    try {
      const made = watchFactory(projectsPath, changed);
      watcher = made;
      if (typeof made?.on === 'function') made.on('error', (error) => { if (watcher === made) lost(error); });
      return true;
    } catch (error) { lost(error); return false; }
  }
  arm();

  // The rail's plain "every session" call takes the indexer's delta answer:
  // the id order plus only the lines that changed since this provider's last
  // answer, parsed one line at a time (history-index.js, "ONLY THE ROWS THAT
  // CHANGED"). Each row is parsed from its own small string, so no row keeps a
  // 15 MB list string alive. Filtered calls, an injected runner and an
  // injected index without emitDelta keep the full answer.
  const LIST_FLAGS = ['--all', '--with-first-prompt', '--with-cwd', '--with-path', '--with-entrypoint', '--with-meta'];
  let listCursor = null;
  let listRows = new Map();
  const listAllSessions = async () => {
    const delta = await historyIndex.emitDelta(LIST_FLAGS, listCursor);
    const next = delta.full ? new Map() : new Map(listRows);
    for (const line of delta.changed) {
      if (!line) continue;
      const row = parseEmitLine(line);
      next.set(row.id, row);
    }
    const rows = [];
    const kept = new Map();
    for (const id of delta.ids) {
      const row = next.get(id);
      if (!row) continue;
      rows.push(row);
      kept.set(id, row);
    }
    listRows = kept;
    listCursor = delta.cursor;
    return rows;
  };
  provider.listSessions = async ({ since, project, query } = {}) => {
    const args = ['emit', ...LIST_FLAGS];
    if (since) args.push('--since', String(since));
    if (project) args.push('--project', String(project));
    const plain = !since && !project && !options.runIndexer && typeof historyIndex.emitDelta === 'function';
    const sessions = plain ? await listAllSessions() : parseEmitTsv(await execute(args));
    if (!query) return sessions;
    const needle = String(query).toLowerCase();
    return sessions.filter((row) => `${row.project}\n${row.title}\n${row.firstPrompt || ''}`.toLowerCase().includes(needle));
  };
  provider.projectTree = async () => parseTreeTsv(await execute(['tree', '--all']));
  provider.sessionMeta = async (id) => JSON.parse(await execute(['meta', String(id)]));
  provider.sessionHomes = async () => historyIndex.buildHomeMap();
  provider.sessionPreview = (id) => execute(['preview', String(id)]);
  provider.titleIndex = historyIndex;
  provider.close = () => {
    ended = true; clearTimeout(rearmTimer);
    migrationClosed = true; clearTimeout(migrationTimer);
    clearTimeout(timer);
    timer = null;
    firstChangeAt = null;
    if (watcher) watcher.close();
    watcher = null;
    return historyIndex.close?.();
  };
  return provider;
}

module.exports = {
  createHistoryProvider,
  parseEmitLine,
  parseEmitTsv,
  parseTreeTsv,
  runIndexer,
};
