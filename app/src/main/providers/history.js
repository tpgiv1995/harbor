'use strict';

const { watchPath } = require('../watch-path.js');

const { EventEmitter } = require('node:events');
const { deriveDefaults } = require('../config/defaults.js');
const { createCatalogThread } = require('./catalog-thread.js');
const { createProviderHistoryClient } = require('./provider-rows.js');
const { codePointSlice } = require('./claude-transcript.js');

const UNESCAPE = { t: '\t', n: '\n', r: '\r', '\\': '\\' };
const unescapeColumn = (value) => (value.includes('\\') ? value.replace(/\\([\\tnr])/g, (_, char) => UNESCAPE[char]) : value);

function parseEmitTsv(text) {
  return String(text).split(/\r?\n/).filter(Boolean).map(parseEmitLine);
}

function parseEmitLine(line) {
  const columns = line.split('\t');
  const parts = columns.length < 11 ? columns : columns.map(unescapeColumn);
  const [id, lastActive, project, title, firstPrompt, cwd, file, entrypoint, start, mt, hasTitle, unread] = parts;
  return {
    id,
    lastActive,
    project: (project || '').trim(),
    title: title || (parts.length >= 11 ? '(no user messages)' : ''),
    firstPrompt: firstPrompt ? codePointSlice(firstPrompt, 300).replace(/[\t\n]/g, ' ') : null,
    cwd: cwd || null,
    ...(file ? { path: file } : {}),
    ...(entrypoint ? { entrypoint } : {}),
    ...(parts.length > 12 && unread ? { unread: true } : {}), // its file does not answer
    ...(parts.length >= 11 ? { meta: { id, cwd: cwd || null, project: (project || '').trim(), title: hasTitle === '0' ? null : title,
      path: file, entrypoint: entrypoint || null, start: start || null, mt: Number(mt) || null } } : {}),
  };
}

function createHistoryProvider(options = {}) {
  const defaults = deriveDefaults();
  const provider = new EventEmitter();
  if (options.search) {
    provider.words = require('../conversation-search/service.cjs').createSearch({
      cacheDir: options.cacheDir || defaults.paths.cacheDir,
      projectsDir: options.projectsPath || defaults.paths.projectsDir,
      program: options.program, log: line => provider.emit('log', line),
    });
  }
  // The sessions out of the catalog (CATALOG.md): it answers from what it knew at once and
  // looks at the files behind that. `program` names a file of its own for the phone server.
  const catalog = options.catalog || createCatalogThread({
    projectsDir: options.projectsPath || defaults.paths.projectsDir,
    cacheDir: options.cacheDir || defaults.paths.cacheDir,
    profiles: options.profiles,
    ...(options.titlesFile ? { titlesFile: options.titlesFile } : null),
    ...(options.program ? { program: options.program } : null),
    // The Codex, Cursor and Gemini sessions, in the same thread and file.
    ...(options.providers ? { providers: options.providers } : null),
    // Its own warnings (a save that did not land) go to the app's durable lifecycle log.
    onLog: (line) => provider.emit('log', line),
    // Something new came out of the files: read since they were named, or looked at behind
    // the first answer.
    onChanged: () => provider.emit('history-changed'),
    onNamed: (id) => provider.emit('named', id),
    search: Boolean(provider.words),
    onSaved: change => provider.words?.changed(change),
  });
  const watchFactory = options.watchFactory || ((target, cb) => watchPath(target, { recursive: true }, cb));
  const debounceMs = options.debounceMs ?? 5000;
  const maxWaitMs = options.maxWaitMs ?? 30_000;
  const now = options.now || Date.now;
  const projectsPath = options.projectsPath || defaults.paths.projectsDir;
  let timer = null;
  let firstChangeAt = null;
  let watcher = null;

  // A TRAILING DEBOUNCE WITH A CEILING (2026-10-21 audit). Every write under
  // ~/.claude/projects reset a 5 s timer, and a busy session writes every
  // second or so, so on a Claude-only busy stream the refresh never fired:
  // titles, membership and recency froze for as long as the work went on (60 s
  // of one-second writes produced zero events). Quiet still settles after
  // debounceMs; a stream that never pauses refreshes at least every maxWaitMs.
  // The consumer's refresh stays single-flight (sidebar-bridge.js), so this
  // can never start overlapping scans.
  // The names the watcher reported go to the catalog in one message, and it says when
  // something came of them: a change that gives no other row costs no refresh. A nameless
  // event or a watcher error sends null: everything is looked at.
  const reported = new Set();
  const heldLimit = options.heldLimit ?? 8192;
  let holding = false;
  const remember = name => {
    // A lost watch or overflow owes one full pass. No later name can
    // narrow that obligation. Keep notifying first-action checks by id.
    if (reported.has(null)) return;
    if (!name || (reported.size >= heldLimit && !reported.has(name))) {
      reported.clear();
      reported.add(null);
    } else reported.add(name);
  };
  const sendReported = () => {
    clearTimeout(timer);
    timer = null;
    firstChangeAt = null;
    const names = [...reported];
    reported.clear();
    Promise.resolve(catalog.noteChanged(names)).catch(() => {});
  };
  // A transcript was written to: whoever was told that there is none asks again (`named`).
  const NAMED = /^[^\\/]+[\\/]([0-9a-f-]{36})\.jsonl$/i;
  const changed = (eventType, filename) => {
    if (holding) remember(filename); else reported.add(filename ?? null);
    const id = NAMED.exec(filename ?? '')?.[1];
    if (id) provider.emit('named', id);
    if (holding) return;
    const at = now();
    if (firstChangeAt === null) firstChangeAt = at;
    clearTimeout(timer);
    timer = setTimeout(sendReported, Math.max(0, Math.min(debounceMs, firstChangeAt + maxWaitMs - at)));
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
    if (holding) remember(null);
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

  // Main's rows, and what changed since the answer before. Whoever missed one gets
  // everything; the answers come in the order they were asked for.
  const rows = new Map(); // id -> { row, lastMs }
  let stale = new Set();
  let cursor = null;
  let complete = false;
  provider.hold = () => {
    holding = true;
    provider.words?.hold();
    clearTimeout(timer);
    timer = firstChangeAt = null;
    if (!watcher || reported.has(null) || reported.has('') || reported.size > heldLimit) {
      reported.clear();
      reported.add(null);
    }
    catalog.hold?.(true).catch(error => { remember(null); provider.emit('log', error.message); });
  };
  provider.flush = async (wake = false, live = []) => {
    const names = watcher ? [...reported] : [null];
    reported.clear();
    holding = !wake;
    try {
      // noteChanged acknowledges enqueue. A wake needs the commits too.
      const others = await catalog.drain(names, wake);
      if (wake) provider.words?.wake();
      // Windows may report no write until somebody stats the open file.
      // Ask only known live sessions here, without searching for missing ids.
      const programs = {};
      for (const id of live) {
        const program = rows.has(id) ? 'claude' : provider.providerHistory?.metaFor(id)?.provider;
        if (program) programs[id] = program;
      }
      const ids = Object.keys(programs);
      if (ids.length) await catalog.look(ids, {}, { programs, far: false });
      return names.filter(Boolean).length + (others || 0);
    } catch (error) {
      for (const name of names) remember(name);
      throw error;
    }
  };
  provider.listSessions = async () => {
    const answer = await catalog.changes(cursor);
    // Everything, but before every file was asked: what main has and this lacks stays until
    // then. A catalog repaired from yesterday's copy lacks a day of sessions, and with them
    // what says which may be written to.
    if (answer.full) stale = new Set(rows.keys());
    for (const line of answer.changed) stale.delete(take(line).id);
    for (const id of answer.gone) rows.delete(id);
    if (answer.complete) { for (const id of stale) rows.delete(id); stale.clear(); }
    ({ cursor, complete } = answer);
    return provider.currentRows();
  };
  const take = (line) => {
    const row = parseEmitLine(line);
    rows.set(row.id, { row, lastMs: Number(line.slice(line.lastIndexOf('\t') + 1)) });
    return row;
  };
  // As main has them now: a look at one session may have come after the last answer.
  provider.currentRows = () => [...rows.values()].sort((a, b) => b.lastMs - a.lastMs).map(({ row }) => row);
  // Every file has been asked for once. Before that nothing is decided from the list as a
  // whole: no link by folder and time, no title by an id's beginning.
  provider.isComplete = () => complete;
  // Sessions somebody holds or is about to write to, as their files are now:
  // id -> { state: 'known' | 'absent' | 'unknown', row? }.
  provider.look = async (ids, cwds, how) => {
    if (!holding && reported.size) sendReported(); // what was reported so far goes before the question
    return looked(await catalog.look(ids, cwds, how));
  };
  const looked = (answer) => Object.fromEntries(Object.entries(answer).map(([id, { state, line, row }]) => {
    if (row) provider.providerHistory?.take(row);
    return [id, { state, ...(line ? { row: take(line) } : row ? { row } : null) }];
  }));
  provider.sessionMeta = (id) => catalog.meta(String(id));
  provider.sessionHomes = force => catalog.buildHomeMap(force);
  provider.sessionPreview = (id) => catalog.preview(String(id));
  provider.titleIndex = catalog;
  provider.providerHistory = options.providers ? createProviderHistoryClient(catalog) : null;
  provider.close = () => {
    const released = provider.words?.close();
    ended = true; clearTimeout(rearmTimer);
    clearTimeout(timer);
    timer = null;
    firstChangeAt = null;
    if (watcher) watcher.close();
    watcher = null;
    return Promise.all([catalog.close?.(), released]);
  };
  return provider;
}

module.exports = {
  createHistoryProvider,
  parseEmitLine,
  parseEmitTsv,
};
