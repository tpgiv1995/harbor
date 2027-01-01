'use strict';

// CLAUDE'S SESSIONS, OUT OF THE CATALOG (docs/orchestration/2026-12-26-backend/CATALOG.md).
// It answers from the database at once and looks at the files behind that, a slice at a
// time. No list is held here: a pass asks the database what it knew of the files that were
// named, reads what was added to them, and saves what changed in one transaction.
//
// Main holds the rows and takes changes. Each answer carries the database's name and a
// number; whoever missed one gets everything again. What was read reaches main whether or
// not it could be saved: rows still owed to the database are kept here and answered from.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { projectLabelForCwd } = require('../../shared/project-label.cjs');
const { catalogFile, faultOf, openCatalog } = require('./catalog-store.js');
const { contextDepth, readSidecar, titleCandidates, titleContext } = require('./title-candidates.js');
const { TITLE_MAX, UUID_RE, cleanText, codePointSlice, entryLastDate, formatDate, metaLine, parseTimestamp, parseTranscript } = require('./claude-transcript.js');
const { createHomeMap, inputStampWith } = require('./home-map.js');

// What reads a transcript has changed: every file is read again, a slice at a time, while
// the old row is shown. Rows out of the list of the version before carry null and are kept.
const READER = '1';
const COMMIT_ROWS = 200;
const RETRY_MS = 5000;
const RETRY_MAX_MS = 10 * 60 * 1000;
// The time as Node's plain stat gives it, to the last digit, out of an exact one.
const NS = 1_000_000_000n;
const mtimeMsOf = (stat) => (typeof stat.mtimeNs === 'bigint' ? Number(stat.mtimeNs / NS) * 1000 + Number(stat.mtimeNs % NS) / 1e6 : Number(stat.mtimeMs));
const gone = (error) => ['ENOENT', 'ENOTDIR'].includes(error?.code);
const batchTitled = (title) => String(title || '').trimStart().startsWith('BATCH TITLE:');

// An entry is what parseTranscript answers, with the file it came from.
const toRow = (file, entry, reader = READER) => ({
  provider: 'claude', path: file, sessionId: entry.id, size: entry.sz, mtime: entry.mt, ino: entry.ino ?? null, reader,
  lastMs: entryLastDate(entry).getTime(), start: entry.start ?? null, cwd: entry.cwd ?? null, title: entry.title ?? null, entrypoint: entry.entrypoint ?? null, parentId: null,
  facts: Object.fromEntries(['last', 'title_offset', 'native_title', 'native_summary', 'native_ai_title', 'command'].filter((key) => entry[key] != null).map((key) => [key, entry[key]])),
  first: entry.first_prompt ?? null, recent: entry.recent || [],
});
const toEntry = (row) => ({
  id: row.sessionId, mt: row.mtime, sz: row.size, ino: row.ino, cwd: row.cwd, entrypoint: row.entrypoint, start: row.start, title: row.title,
  last: null, native_title: null, native_summary: null, native_ai_title: null, command: null, ...row.facts, first_prompt: row.first, recent: row.recent,
});

// The list of the version before, once. A title it holds may be the generated one: that is
// the titles file's to say, so the file's own is worked out again from what is there. An
// entry it never finished (no entrypoint) is read again, on from where it was read to.
function* rowsOfIndex(cacheDir, titles, projectsDir) {
  const { v, files } = JSON.parse(fs.readFileSync(path.join(cacheDir, 'index.json'), 'utf8'));
  if (v !== 2) return;
  const root = projectsDir + path.sep;
  const same = process.platform === 'win32' ? (name) => name.toLowerCase() : (name) => name;
  for (const [name, entry] of Object.entries(files || {})) {
    if (same(name.slice(0, root.length)) !== same(root)) continue; // of another transcripts folder
    const file = root + name.slice(root.length); // as the folder is spelled today
    if (!entry?.id || !Number.isFinite(entry.mt) || !Number.isFinite(entry.sz)) continue;
    const named = entry.native_title || entry.native_summary;
    const generated = !named && titles[entry.id] && entry.title === cleanText(String(titles[entry.id]), TITLE_MAX);
    const text = entry.native_ai_title || entry.first_prompt || entry.command;
    const own = generated ? { ...entry, title: text ? cleanText(text, TITLE_MAX) : null } : entry;
    let row = null;
    try { row = toRow(file, entry.entrypoint === undefined ? { ...own, sz: -1 } : own, null); } catch { continue; } // read again
    yield row;
  }
}

function createHistoryCatalog(options = {}) {
  const home = path.resolve(options.home || os.homedir());
  const projectsDir = path.resolve(options.projectsDir || path.join(home, '.claude', 'projects'));
  const cacheDir = options.cacheDir || path.join(home, '.cache', 'harbor');
  const titlesFile = options.titlesFile || path.join(cacheDir, 'session-titles.json');
  const fsImpl = options.fs || fs;
  const nowMs = options.now || Date.now;
  const log = typeof options.log === 'function' ? options.log : (line) => console.warn(line);
  const tell = () => options.onChanged?.();
  const labels = new Map();
  const projectLabel = (cwd) => {
    if (!labels.has(cwd)) labels.set(cwd, projectLabelForCwd(cwd, home) || '(unknown)');
    return labels.get(cwd);
  };
  const inputStamp = inputStampWith(fsImpl);
  const buildHomeMap = createHomeMap({ home, profiles: Array.isArray(options.profiles) ? options.profiles : null, fs: fsImpl, now: nowMs, refreshFloorMs: options.refreshFloorMs });

  // GENERATED TITLES: the file's stamp is asked at every answer. Held for a moment: the
  // last good ones stay.
  let sidecar = { stamp: null, titles: {}, depths: {} };
  const readTitles = () => {
    const stamp = inputStamp(titlesFile);
    if (stamp === sidecar.stamp) return;
    let next = { titles: {}, depths: {} };
    try { next = readSidecar(JSON.parse(fsImpl.readFileSync(titlesFile, 'utf8'))); } catch (error) {
      if (!gone(error) && !(error instanceof SyntaxError)) return;
    }
    for (const id of new Set([...Object.keys(sidecar.titles), ...Object.keys(next.titles)])) if (sidecar.titles[id] !== next.titles[id]) touched.add(id);
    sidecar = { stamp, ...next };
  };
  const shown = (entry) => {
    const generated = sidecar.titles[entry.id];
    if (!generated || entry.native_title || entry.native_summary || batchTitled(entry.title)) return entry;
    return { ...entry, title: cleanText(String(generated), TITLE_MAX) };
  };

  const touched = new Set(); // sessions to tell main about
  readTitles();
  touched.clear();
  const store = (options.openCatalog || openCatalog)({
    file: options.catalogFile || catalogFile(cacheDir, projectsDir, options.program),
    log, ...(options.tempDir ? { tempDir: options.tempDir } : null), ...(options.guestOf ? { guestOf: options.guestOf } : null),
    seeds: [
      function* index() { if (fs.existsSync(path.join(cacheDir, 'index.json'))) yield* rowsOfIndex(cacheDir, sidecar.titles, projectsDir); },
      ...(options.seedMore ? [options.seedMore] : []),
    ],
  });
  // The rows keep the paths as the folder was spelled then.
  const settleRoot = () => {
    if (store.kind === 'guest') return;
    const before = store.meta('root');
    if (before === projectsDir) return;
    try { if (before) store.rebase(before, projectsDir); store.save({ meta: { root: projectsDir } }); } catch (error) { log(`harbor-catalog: ${error.message}`); }
  };
  settleRoot();

  // What the database could not take yet: path -> its row, or null for a file that is gone.
  const owed = new Map();
  const owedOf = new Map(); // session id -> the paths of its rows in `owed`
  const owe = (put, removed) => {
    for (const row of put) {
      owed.set(row.path, row);
      if (!owedOf.has(row.sessionId)) owedOf.set(row.sessionId, new Set());
      owedOf.get(row.sessionId).add(row.path);
    }
    for (const file of removed) owed.set(file, null);
  };
  const rowAt = (file) => (owed.has(file) ? owed.get(file) : store.byPath(file));
  const stampAt = (file) => (owed.has(file) ? owed.get(file) : store.stampOf(file));
  const rowsOf = (id) => {
    const rows = store.bySession(id).filter((row) => row.provider === 'claude' && !owed.has(row.path));
    for (const file of owedOf.get(id) || []) { const row = owed.get(file); if (row?.provider === 'claude') rows.push(row); }
    return rows;
  };
  const owedFiles = (wanted) => [...owed].filter(([file, row]) => row?.provider === 'claude' && wanted(file)).map(([file]) => file);
  // The newest file is the session.
  const entryOf = (id) => {
    let best = null;
    for (const row of rowsOf(id)) if (!best || row.mtime > best.mtime) best = row;
    return best && { file: best.path, entry: shown(toEntry(best)) };
  };

  const files = new Set(); // named, to be asked
  const folders = new Set();
  // There, and would not answer: asked again after 5 s, then ever later, each by itself.
  const refused = new Map(); // path -> { tries, at }
  const later = (tries) => nowMs() + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** tries);
  // Main is told of a session whose file does not answer: nothing is written to it until it does.
  const tellOf = (name) => { const id = path.basename(name).slice(0, -6); if (UUID_RE.test(path.basename(name))) touched.add(id); };
  const refuse = (name) => { const was = refused.get(name); const tries = was ? was.tries + 1 : 0; refused.set(name, { tries, at: later(tries) }); if (!was) tellOf(name); };
  const answered = (name) => { if (refused.delete(name)) tellOf(name); };
  let walk = null; // { folders, seen, at }
  let walkNeeded = true;
  let ending = false; // every folder was listed; the files that came of it are still asked
  let complete = false;
  let toldAt = -Infinity;
  let retryTimer = null;
  let closed = false;

  // Another file under another name: main takes everything, and every file is asked.
  const lookAtAll = () => {
    walk = null; ending = false; walkNeeded = true; complete = false; cwds = null;
    settleRoot();
    options.onOther?.();
    options.onWork?.();
    tell();
  };
  const startOver = () => { store.repair(); lookAtAll(); };
  // Damage is met by reading as well. The question is then asked again of a sound file.
  const sound = (ask) => (...args) => {
    try { return ask(...args); } catch (error) {
      if (faultOf(error) !== 'damaged') throw error;
      startOver();
      return ask(...args);
    }
  };
  let lastFault = null;
  // The folders sessions ran in: a Cursor log names its own only in short.
  let cwds = null;
  let foldersNew = false;
  const take = (put, removed) => {
    for (const row of put) { touched.add(row.sessionId); if (row.cwd && cwds && !cwds.has(row.cwd)) { cwds.add(row.cwd); foldersNew = true; } }
    for (const row of removed) touched.add(row.sessionId);
    owe(put, removed.map((row) => row.path));
  };
  const commit = (put, removed) => { take(put, removed); keep(); };
  let unsaved = null; // { tries, at }: the last save failed, the next is tried then
  const keep = (now = false) => {
    if (!owed.size || store.kind === 'guest') return; // a guest saves nothing
    if (unsaved && !now && nowMs() < unsaved.at) return;
    try {
      const gone = [...owed].filter(([, row]) => !row).map(([file]) => file);
      store.save({ put: [...owed.values()].filter(Boolean), gone });
      if (store.kind === 'own') options.onSaved?.({ ids: [...owedOf.keys()], gone });
      owed.clear();
      owedOf.clear();
      lastFault = null;
      unsaved = null;
    } catch (error) {
      const tries = unsaved ? unsaved.tries + 1 : 0;
      unsaved = { tries, at: later(tries) };
      const line = `harbor-catalog: could not save (${error.fault}: ${error.message}); the rows are kept and tried again`;
      if (line !== lastFault) log(line);
      lastFault = line;
      if (error.fault === 'damaged') startOver();
    }
  };
  // One file: what it is now against what is known of it. `surely`: somebody is about to
  // act on this session, so a row that came without the file's identity is read as well.
  const askFile = (file, put, removed, { surely = false } = {}) => {
    let stat = null;
    try { stat = fsImpl.statSync(file, { bigint: true }); } catch (error) { if (!gone(error)) { refuse(file); return; } }
    const known = stampAt(file);
    if (!stat?.isFile()) { answered(file); if (known) removed.push(known); return; }
    const [mt, sz, ino] = [mtimeMsOf(stat) / 1000, Number(stat.size), String(stat.ino)];
    const current = known && [null, READER].includes(known.reader);
    const alike = current && known.mtime === mt && known.size === sz;
    if (alike && (known.ino === null ? !surely : known.ino === ino)) { answered(file); return; }
    // Read on from the old place only when it is certainly still that file; one that was
    // never finished (size -1) is read on as well.
    const on = current && (alike || known.size === -1 || (sz > known.size && known.ino === ino));
    try {
      const before = on ? toEntry(rowAt(file)) : undefined;
      let entry = parseTranscript(file, before);
      // Of the same size and time, but another file: put back from a backup, or a
      // different conversation. Its beginning and end say which.
      if (alike && ['cwd', 'entrypoint', 'start', 'last', 'first_prompt'].some((key) => (entry[key] ?? null) !== (before[key] ?? null))) entry = parseTranscript(file);
      put.push(toRow(file, { ...entry, id: path.basename(file).slice(0, -6), mt, sz, ino }));
      answered(file); // only now: one that opens for nobody would be tried every five seconds
    } catch (error) { if (!gone(error)) refuse(file); else { answered(file); if (known) removed.push(known); } }
  };
  // One folder: its files are asked, and those it no longer lists.
  const listFolder = (folder) => {
    let names = [];
    try { if (fsImpl.statSync(folder).isDirectory()) names = fsImpl.readdirSync(folder); } catch (error) {
      if (!gone(error)) { refuse(folder); return []; }
    }
    refused.delete(folder);
    const listed = names.filter((name) => UUID_RE.test(name)).map((name) => path.join(folder, name));
    const here = new Set(listed);
    return [...listed, ...[...store.under(folder), ...owedFiles((file) => path.dirname(file) === folder)].filter((file) => !here.has(file))];
  };

  const beginWalk = () => {
    walkNeeded = false;
    let names = [];
    try { names = fsImpl.readdirSync(projectsDir); refused.delete(projectsDir); } catch (error) {
      // Not there on a new machine. Never a reason to drop a row. One that is there and
      // would not be listed is asked again, and until then the list is not whole.
      if (gone(error)) ending = true; else { log(`harbor-catalog: cannot list ${projectsDir}: ${error.message}`); refuse(projectsDir); }
      return;
    }
    walk = { folders: names.map((name) => path.join(projectsDir, name)), at: 0, seen: new Set() };
  };
  // Files whose folder is gone altogether were listed by nobody.
  const endWalk = () => {
    const { seen } = walk;
    const unseen = (file) => !seen.has(path.dirname(file));
    for (const { path: file } of store.files()) if (unseen(file)) files.add(file);
    for (const file of owedFiles(unseen)) files.add(file);
    walk = null;
    ending = true;
  };

  const armRetry = () => {
    clearTimeout(retryTimer);
    retryTimer = null;
    if (closed || (!refused.size && !unsaved)) return;
    const due = Math.min(...[...refused.values(), ...(unsaved ? [unsaved] : [])].map(({ at }) => at));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      for (const [name, { at }] of refused) {
        if (at > nowMs()) continue;
        if (name === projectsDir) walkNeeded = true; else (UUID_RE.test(path.basename(name)) ? files : folders).add(name);
      }
      options.onWork?.();
    }, Math.max(0, due - nowMs()));
    retryTimer.unref?.();
  };
  // A step that failed in a way nobody foresaw: what it was about is asked again later.
  const failed = (what, error) => {
    refuse(what);
    const line = `harbor-catalog: ${what}: ${error.message}; asked again later`;
    if (line !== lastFault) log(line);
    lastFault = line;
  };

  // Works for about `ms`, named files first, then named folders, then the look at
  // everything. True when there is more to do.
  function work(ms = 30) {
    if (closed) return false;
    const until = performance.now() + ms;
    let [put, removed] = [[], []];
    const wasComplete = complete;
    const more = () => files.size || folders.size || walk || walkNeeded || ending;
    const step = () => {
      const [file] = files;
      const [folder] = folders;
      let what = projectsDir;
      try {
        if (file !== undefined) { what = file; files.delete(file); askFile(file, put, removed); } else if (folder !== undefined) {
          what = folder;
          folders.delete(folder);
          for (const name of listFolder(folder)) files.add(name);
        } else if (ending) { ending = false; complete = true; refused.delete(projectsDir); } else if (walk) {
          if (walk.at === walk.folders.length) endWalk();
          else {
            what = walk.folders[walk.at];
            walk.at += 1;
            walk.seen.add(what);
            for (const name of listFolder(what)) files.add(name);
          }
        } else if (walkNeeded) beginWalk();
      } catch (error) {
        // What was read before it is kept either way.
        if (faultOf(error) === 'damaged') { take(put, removed); throw error; }
        if (what === projectsDir) walk = null;
        failed(what, error);
      }
    };
    do {
      step();
      if (put.length + removed.length >= COMMIT_ROWS) { commit(put, removed); [put, removed] = [[], []]; }
    } while (more() && performance.now() < until);
    commit(put, removed);
    const left = Boolean(more());
    if (!left) armRetry();
    // While everything is being looked at, main hears of it every two seconds and at the end.
    if ((complete && !wasComplete) || (touched.size && (!left || nowMs() - toldAt > 2000))) {
      toldAt = nowMs();
      if (foldersNew) { foldersNew = false; options.onFolders?.(); }
      tell();
    }
    return left;
  }

  function noteChanged(names) {
    for (const name of names || []) {
      if (name == null) { walkNeeded = true; continue; }
      const parts = String(name).split(/[\\/]+/).filter(Boolean);
      if (parts.length === 2 && UUID_RE.test(parts[1])) files.add(path.join(projectsDir, parts[0], parts[1]));
      else if (parts.length === 1) folders.add(path.join(projectsDir, parts[0]));
      // Deeper paths (subagent transcripts, tool results) are never listed.
    }
  }

  // A session nobody knows, looked for by its name in every folder this look at everything
  // has not come to (all 15,000 take 0.6 s). False when some folder would not say.
  function find(id, [put, removed]) {
    let sure = true;
    for (const file of files) if (path.basename(file) === `${id}.jsonl`) askFile(file, put, removed, { surely: true });
    if (complete || put.some((row) => row.sessionId === id)) return true;
    let names = [];
    try { names = fsImpl.readdirSync(projectsDir); } catch (error) { return gone(error); }
    for (const name of names) {
      if (walk?.seen.has(path.join(projectsDir, name))) continue;
      const file = path.join(projectsDir, name, `${id}.jsonl`);
      askFile(file, put, removed, { surely: true });
      if (refused.has(file)) sure = false;
    }
    return sure;
  }

  // The sessions somebody holds or is about to write to, before anything else, each with
  // its line: `known` (its file was just asked), `absent` (there is no file: a new
  // conversation has its id long before it has one), or `unknown` (it would not answer).
  // One nobody knows is looked for in the folder it runs in (`cwds`, by id), and then,
  // unless that is all the caller has time for (`far`), in every other.
  function look(ids, cwds = {}, { far = true } = {}) {
    const [put, removed, states] = [[], [], {}];
    for (const id of ids) {
      if (!UUID_RE.test(`${id}.jsonl`)) { states[id] = 'absent'; continue; }
      const rows = rowsOf(id);
      for (const row of rows) { files.delete(row.path); askFile(row.path, put, removed, { surely: true }); }
      const before = put.length;
      const here = cwds[id] ? path.join(projectsDir, String(cwds[id]).replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`) : null;
      if (here && !rows.some((row) => row.path === here)) askFile(here, put, removed, { surely: true });
      const left = rows.some((row) => !removed.some((was) => was.path === row.path));
      if (!left && put.length === before && !(far || complete ? find(id, [put, removed]) : false)) states[id] = 'unknown';
      if ([...refused.keys()].some((name) => path.basename(name) === `${id}.jsonl`)) states[id] = 'unknown';
    }
    commit(put, removed);
    armRetry();
    const answer = {};
    for (const id of ids) {
      const found = entryOf(id);
      const state = states[id] || (found ? 'known' : 'absent');
      answer[id] = { state, ...(found ? { line: lineOf(found) } : null) };
    }
    if (touched.size) { toldAt = nowMs(); tell(); }
    return answer;
  }

  // The opening prompt as the lists show it, 300 characters. All 1,200 stay in the
  // database, for the titler and the preview: nobody on main reads them.
  const lineOf = ({ file, entry: whole }) => {
    const entry = { ...whole, first_prompt: whole.first_prompt && codePointSlice(whole.first_prompt, 300).replace(/[\t\n]/g, ' ') };
    const last = entryLastDate(entry);
    return `${metaLine(entry, file, last, projectLabel(entry.cwd))}\t${refused.has(file) ? '1\t' : ''}${last.getTime()}`;
  };
  const run = `${process.pid}-${nowMs().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let number = 0;
  // Every session once.
  function* everything() {
    const apart = new Set(store.doubles());
    for (const row of owed.values()) if (row?.provider === 'claude') apart.add(row.sessionId);
    for (const row of store.claudeRows()) {
      if (owed.has(row.path)) apart.add(row.sessionId);
      else if (!apart.has(row.sessionId)) yield { file: row.path, entry: shown(toEntry(row)) };
    }
    for (const id of apart) { const found = entryOf(id); if (found) yield found; }
  }
  // Everything, or what changed since the answer `cursor` belongs to.
  function changes(cursor = null) {
    readTitles();
    // A row says its time in local time, so another time zone is another list.
    const name = `${store.name}:${run}:${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
    const full = !cursor || cursor.name !== name || cursor.number !== number;
    const changed = [];
    const missing = [];
    if (full) for (const found of everything()) changed.push(lineOf(found));
    else {
      for (const id of touched) { const found = entryOf(id); if (found) changed.push(lineOf(found)); else missing.push(id); }
    }
    touched.clear();
    number += 1;
    return { cursor: { name, number }, full, changed, gone: missing, complete };
  }

  // The plans are asked at most every 10 s. A change in between is told when they may be
  // asked again, and only if it changed the answer.
  let planTimer = null;
  function plans(force = false) {
    const map = buildHomeMap(force);
    if (force) return map;
    if (!planTimer && !closed) {
      planTimer = setTimeout(() => {
        planTimer = null;
        const now = buildHomeMap();
        const ids = Object.keys(now);
        if (now !== map && (ids.length !== Object.keys(map).length || ids.some((id) => now[id] !== map[id]))) tell();
      }, (options.refreshFloorMs ?? 10_000) + 50);
      planTimer.unref?.();
    }
    return map;
  }

  function meta(id) {
    const found = entryOf(id);
    if (!found) throw new Error(`harbor-index: session ${id} not found`);
    const { file, entry } = found;
    return { id, cwd: entry.cwd, project: projectLabel(entry.cwd), title: entry.title, firstPrompt: entry.first_prompt || null, start: entry.start || null,
      mt: entry.mt ? entry.mt * 1000 : null, path: file, entrypoint: entry.entrypoint || null, home: buildHomeMap()[id] || null };
  }

  function preview(id) {
    const found = entryOf(id);
    if (!found) return `session ${id} not in index yet (press ctrl-r to reload)\n`;
    const { entry } = found;
    const last = entryLastDate(entry);
    const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const start = parseTimestamp(entry.start);
    let [size, unit] = [entry.sz || 0, 0];
    while (size >= 1024 && unit < 3) { size /= 1024; unit += 1; }
    const lines = [entry.title || '(no title)', '─'.repeat(40), `project      ${projectLabel(entry.cwd)}`, `directory    ${entry.cwd || '(unknown)'}`];
    if (start) lines.push(`started      ${weekdays[start.getDay()]} ${formatDate(start)}`);
    lines.push(`last active  ${weekdays[last.getDay()]} ${formatDate(last)}`, `size         ${size.toFixed(unit ? 1 : 0)} ${['B', 'KB', 'MB', 'GB'][unit]}`, `session id   ${id}`);
    if (entry.first_prompt) lines.push('', 'first prompt:', `  ${entry.first_prompt}`);
    if (entry.recent?.length) lines.push('', 'recent prompts:', ...entry.recent.map((prompt) => `  • ${prompt}`));
    return `${lines.join('\n')}\n`;
  }

  return {
    work: sound(work), look: sound(look), changes: sound(changes), meta: sound(meta), preview: sound(preview), noteChanged, buildHomeMap: plans,
    get complete() { return complete; },
    // For the command line: all of it, read once and then let go.
    entries: sound(() => { readTitles(); return [...everything()]; }),
    knownCwds: sound(() => (cwds ||= new Set(store.cwds()))),
    // The rows of the other providers (provider-rows.js): the same file, the same care.
    otherRows: sound(() => store.otherRows()),
    keepOthers: (put, gone) => { owe(put, gone); keep(); armRetry(); },
    // The real file was held when this program started: is it free now?
    comeBack() { if (store.comeBack()) lookAtAll(); },
    get store() { return store; },
    // Uncut: who is somebody's helper is known on the main thread. No paid
    // name is made from old text, so nothing is offered before every file was asked.
    titleCandidateIds: sound(({ cutoff = null } = {}) => {
      if (!complete) return [];
      readTitles();
      const entries = {};
      for (const row of store.claudeRows(cutoff)) if (!owed.has(row.path)) entries[row.path] = toEntry(row);
      for (const row of owed.values()) if (row?.provider === 'claude' && (cutoff === null || row.lastMs >= cutoff)) entries[row.path] = toEntry(row);
      return titleCandidates(entries, sidecar, cutoff).map((item) => item.id);
    }),
    titleContexts: sound((ids) => ids.map((id) => entryOf(id)?.entry).filter(Boolean).map((entry) => ({ id: entry.id, context: titleContext(entry), depth: contextDepth(entry) }))),
    close() { closed = true; clearTimeout(retryTimer); clearTimeout(planTimer); keep(true); store.close(); },
  };
}

module.exports = { createHistoryCatalog, rowsOfIndex };
