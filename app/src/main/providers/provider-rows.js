'use strict';

// THE CODEX, CURSOR AND GEMINI SESSIONS IN THE CATALOG (docs/orchestration/2026-12-26-backend/
// CATALOG.md). provider-history.js decides everything about them; this runs it in the
// catalog's thread, starts it from what was saved, and tells main only which rows changed.
// The second half is main's end: the rows, and the answers its callers want at once.

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { projectLabelForCwd } = require('../../shared/project-label.cjs');
const { createProviderHistory } = require('./provider-history.js');

const ASK_AGAIN_MS = 5000;

const toCatalog = ({ provider, id, path: file, size, mtimeMs, facts, format }) => ({
  provider, path: file, sessionId: id, size, mtime: mtimeMs / 1000, lastMs: mtimeMs, reader: format,
  cwd: facts.cwd, parentId: facts.lineage?.parentThreadId || null,
  facts: { lineage: facts.lineage, isInternalSession: facts.isInternalSession, ...(facts.writtenMs ? { writtenMs: facts.writtenMs } : null) }, first: facts.firstUser, recent: [],
});
// last_ms is the file's time to the last digit; `mtime` went through a division.
const fromCatalog = (row) => ({
  provider: row.provider, id: row.sessionId, path: row.path, size: row.size, mtimeMs: row.lastMs, format: row.reader,
  facts: { cwd: row.cwd, lineage: row.facts.lineage || null, isInternalSession: Boolean(row.facts.isInternalSession), firstUser: row.first,
    ...(row.facts.writtenMs ? { writtenMs: row.facts.writtenMs } : null) },
});

// The file of the version before, once.
function* rowsOfFacts(file) {
  if (!file || !fs.existsSync(file)) return;
  const { format, files } = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const [name, entry] of Object.entries(files || {})) {
    const base = path.basename(name);
    const [provider, id] = base === 'transcript_full.jsonl' ? ['gemini', path.basename(path.resolve(name, '..', '..', '..'))]
      : path.basename(path.resolve(name, '..', '..')) === 'agent-transcripts' ? ['cursor', base.slice(0, -6)]
        : ['codex', base.match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl(?:\.zst)?$/i)?.[1]];
    if (!id || !entry?.facts || !Number.isFinite(entry.size) || !Number.isFinite(entry.mtimeMs)) continue;
    yield toCatalog({ provider, id, path: name, size: entry.size, mtimeMs: entry.mtimeMs, facts: entry.facts, format: entry.format || format || null });
  }
}

const sameRow = (a, b) => {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((key) => a[key] === b[key]);
};

// In the thread. `rows` gives what the catalog holds of them, `save` takes what was learned.
function createProviderRows({ rows, save, knownCwds, askAgainMs = ASK_AGAIN_MS, onChanged, onNamed, log, home, createList = createProviderHistory, ...options }) {
  const list = createList({ ...options, projectLabelForCwd: (cwd) => projectLabelForCwd(cwd, home), saved: {
    rows: function* saved() { for (const row of rows()) yield fromCatalog(row); },
    save: ({ put, gone }) => save(put.map(toCatalog), gone),
  } });
  let run = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  let number = 0;
  let held = new Map(); // path -> row, as main has it or is about to
  const changed = new Set();
  const gone = new Set();
  let paneCwds = new Set();
  let failures = 0;
  let complete = false;
  let closed = false;
  let first = null;
  let busy = null;
  let wanted = false;
  let asking = false;
  let holding = false;
  let timer = null;

  // Sessions asked by themselves while a listing ran: it began before that, so theirs stand.
  const askedSince = new Map(); // path -> row
  const take = (listed) => {
    const next = new Map(listed.map((row) => [row.path, row]));
    for (const [file, row] of askedSince) if (next.has(file)) next.set(file, row);
    for (const [file, row] of next) {
      const was = held.get(file);
      if (was && sameRow(was, row)) { next.set(file, was); continue; }
      changed.add(file);
      gone.delete(file);
    }
    for (const file of held.keys()) if (!next.has(file)) { gone.add(file); changed.delete(file); }
    held = next;
  };
  // A Cursor log names its folder only in short: known from Claude's sessions, Codex's own, and the panes.
  const ownCwds = () => new Set([...held.values()].filter((row) => row.provider !== 'cursor' && row.cwd).map((row) => row.cwd));
  const cwds = () => [...new Set([...knownCwds(), ...ownCwds(), ...paneCwds])];
  const placeless = () => [...held.values()].some((row) => row.provider === 'cursor' && !row.cwd);
  // One listing at a time; one asked for meanwhile follows it.
  const look = (requested = false) => {
    if (closed || (holding && !requested)) return busy;
    if (busy) { wanted = true; return busy; }
    clearTimeout(timer);
    busy = (async () => {
      let again = null;
      try {
        const before = ownCwds();
        askedSince.clear();
        take(await list.listSessions({ knownCwds: cwds() }));
        // This listing itself brought a folder that a Cursor chat may be from.
        if (placeless() && [...ownCwds()].some((cwd) => !before.has(cwd))) wanted = true;
        failures = 0;
        // Only a listing that came to its end: links by folder and the Files view's clean-up
        // go by all sessions. Until then a session is asked by itself (lookAt).
        if (!complete) { complete = true; changed.add(null); list.startBackgroundMigration(); }
        // A row that changes because time passed (a Gemini run just written to).
        const due = list.nextLookMs();
        if (due != null) again = Math.max(100, due - Date.now() + 50);
      } catch (error) {
        log(`harbor-catalog: the Codex, Cursor and Gemini sessions could not be listed (${error.message}); trying again`);
        again = askAgainMs * Math.min(60, 2 ** failures);
        failures += 1;
      }
      busy = null;
      if (closed) return;
      if (!asking && (changed.size || gone.size)) onChanged();
      if (wanted) { wanted = false; look(true); return; }
      if (holding) return;
      if (again !== null) { timer = setTimeout(look, again); timer.unref?.(); }
    })();
    return busy;
  };
  list.emitter.on('changed', look);
  // The bridge remembers a new conversation with no log. A folder-only
  // event gives no id, so retire just those negative answers until checked.
  const absent = new Set();
  list.emitter.on('named', (id) => { absent.delete(id); onNamed?.(id); });
  list.emitter.on('folder', () => {
    for (const id of absent) onNamed?.(id);
    absent.clear();
  });
  list.emitter.on('error', (error) => log(`harbor-catalog: ${error.message}`));

  // A call during a listing requests a trailing pass. Only that pass has
  // seen what was reported since the first one began.
  const lookThroughPending = async () => {
    const running = busy;
    await look(true);
    if (running) await busy;
  };

  return {
    hold(value) {
      holding = value;
      list.hold(value);
      if (holding) clearTimeout(timer);
    },
    pendingNames: () => list.pendingNames(),
    // What was saved, before one file is asked; the look at everything follows by itself.
    start() {
      first ||= list.listSaved({ knownCwds: cwds() }).then(take).catch((error) => log(`harbor-catalog: ${error.message}`))
        .then(() => { setImmediate(() => { if (!closed) { list.start(); look(); } }); });
      return first;
    },
    // Everything, or what changed since the answer `cursor` belongs to.
    async providers(cursor = null, panes = [], force = false) {
      const now = new Set(panes);
      const moved = now.size !== paneCwds.size || [...now].some((cwd) => !paneCwds.has(cwd));
      paneCwds = now;
      await this.start();
      // Main asks because something changed somewhere. What was reported here meanwhile goes
      // with it: the timer of these stores waits up to 30 s while one session keeps writing.
      if (force || (complete && (list.isDue() || moved))) {
        asking = true;
        try { await lookThroughPending(); } finally { asking = false; }
      }
      if (force && failures) {
        // The aborted pass may already have consumed its held reports.
        list.invalidate();
        throw new Error('Provider history did not refresh');
      }
      const full = !cursor || cursor.run !== run || cursor.number !== number;
      const answer = { full, complete, changed: (full ? [...held.keys()] : [...changed]).map((file) => held.get(file)).filter(Boolean), gone: full ? [] : [...gone] };
      changed.clear();
      gone.clear();
      number += 1;
      return { ...answer, sizes: answer.changed.map((row) => list.sizeOf(row.path)), ranks: answer.changed.map((row) => list.rankOf(row.path)), cursor: { run, number } };
    },
    // Sessions ran in folders nobody knew before: a chat without one may be from there.
    // A listing that is running began without them, so another follows it.
    folders() { if (busy || placeless()) look(); },
    // Sessions somebody holds or is about to write to, each by its own file: `known` with the
    // row, `absent`, or `unknown` (not found yet, or its file does not answer).
    async lookAt(ids) {
      await this.start();
      const rowOf = (id) => [...held.values()].find((row) => row.id === id);
      const answer = {};
      let moved = false;
      for (const id of ids) {
        // Known, or only just reported.
        const was = rowOf(id) || list.reported(id);
        // A folder event names no id. Before calling this a new conversation,
        // let the listing that can identify it finish, including pending work.
        if (!was && complete) {
          if (list.isDue()) moved = true;
          else if (busy) await busy;
        }
        const row = was && await list.askNow(was);
        if (was && !row) moved = true; // archived, packed or gone
        if (!row) continue;
        if (busy) { askedSince.set(row.path, row); wanted = true; }
        const now = held.get(row.path);
        if (!now || !sameRow(now, row)) { held.set(row.path, row); changed.add(row.path); gone.delete(row.path); }
      }
      if (moved) await lookThroughPending();
      for (const id of ids) {
        const row = rowOf(id);
        answer[id] = row ? { state: row.unread ? 'unknown' : 'known', row } : { state: complete && !failures ? 'absent' : 'unknown' };
        if (onNamed && answer[id].state === 'absent') absent.add(id);
        else absent.delete(id);
      }
      return answer;
    },
    rememberedLink: (id) => list.rememberedLinkFor(id),
    // Where a session belongs may follow from it.
    rememberLink: (fact) => list.rememberKeeperIdentity(fact).then((link) => { look(); return link; }),
    // The database is another file now: main takes everything, and what it lacks is saved.
    reseed() { run = `${run}'`; list.reseed(); },
    async close() { closed = true; clearTimeout(timer); await list.close(); await busy; },
  };
}

// On main: the interface sidebar-bridge.js has always had from provider-history.js.
function createProviderHistoryClient(catalog) {
  const emitter = new EventEmitter();
  const held = new Map(); // path -> { row, size, rank, low }
  let stale = new Set();
  let byId = new Map();
  let ordered = [];
  let cursor = null;
  let complete = false;
  // Codex homes in their configured order, then Cursor, then Gemini; inside one by path.
  const order = (a, b) => (a.rank - b.rank) || (a.low < b.low ? -1 : a.low > b.low ? 1 : 0);
  return {
    emitter,
    start() {}, // the thread watches by itself, and says so through the history provider
    close() {},
    isComplete: () => complete,
    async listSessions({ knownCwds = [], force = false } = {}) {
      const answer = await catalog.providers(cursor, [...knownCwds], force);
      // Everything, but before every file was asked: what main has and this lacks stays
      // until then (a database repaired from yesterday's copy lacks a day).
      if (answer.full) stale = new Set(held.keys());
      for (const row of answer.changed) stale.delete(row.path);
      if (answer.complete) { for (const file of stale) answer.gone.push(file); stale.clear(); }
      const moved = answer.full || answer.gone.length > 0 || answer.changed.some((row) => !held.has(row.path));
      answer.changed.forEach((row, i) => held.set(row.path, { row, size: answer.sizes[i], rank: answer.ranks[i], low: row.path.toLowerCase() }));
      for (const file of answer.gone) held.delete(file);
      ordered = moved ? [...held.values()].sort(order) : ordered.map((item) => held.get(item.row.path));
      byId = new Map(ordered.map((item) => [item.row.id, item.row]));
      ({ cursor, complete } = answer);
      return this.currentRows();
    },
    // As main has them now: a look at one session may have come after the last answer.
    currentRows: () => ordered.map(({ row }) => ({ ...row })),
    take(row) {
      const item = held.get(row.path);
      if (item) { item.row = row; byId.set(row.id, row); }
    },
    metaFor(id) {
      const row = byId.get(id);
      return row ? { provider: row.provider, cwd: row.cwd, path: row.path, ...(row.profileId ? { profileId: row.profileId } : null), ...(row.configHome ? { configHome: row.configHome } : null) } : null;
    },
    // For the Files view, which must not walk and ask them all again, and drops what is not
    // in it. null until all of them were asked.
    codexLogs: () => (complete ? ordered.filter(({ row }) => row.provider === 'codex').map(({ row, size }) => ({ file: row.path, sessionId: row.id, size, mtimeMs: row.fileMs ?? row.lastWriteMs })) : null),
    // Gemini's, with the folder its log does not name, and the session a helper agent works for.
    geminiLogs: () => (complete ? ordered.filter(({ row }) => row.provider === 'gemini').map(({ row, size }) => {
      let owner = row;
      for (let step = 0; step < 12 && byId.has(owner.nativeParent); step += 1) owner = byId.get(owner.nativeParent);
      return { file: row.path, sessionId: owner.id, cwd: row.cwd || owner.cwd || null, size, mtimeMs: row.lastWriteMs };
    }) : null),
    rememberedLinkFor: (id) => catalog.rememberedLink(id),
    rememberKeeperIdentity: (fact) => catalog.rememberLink(fact),
    rememberLink: (fact) => catalog.rememberLink(fact),
  };
}

module.exports = { createProviderHistoryClient, createProviderRows, fromCatalog, rowsOfFacts, toCatalog };
