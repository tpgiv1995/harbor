'use strict';
const { codexTitleStream } = require('./rollout-reader.js');

const readline = require('node:readline');
const { readCodexTitles } = require('./native-session-titles.cjs');
const { sessionTitleText } = require('./session-title.cjs');

const { watchPath } = require('../watch-path.js');

// Provider history: codex, cursor and gemini sessions for the rail. The rail is the
// ONLY session browser, and until this module existed it listed Claude
// sessions alone (harbor-index.py indexes ~/.claude/projects), so a codex or
// cursor session had no identity in Harbor: its window could never resolve a
// transcript, fell back to the raw terminal, and vanished entirely on app
// restart (Pat, 2026-07-20/24). This scans the providers' own transcript
// stores, the same files the transcript provider tails, and produces rows in
// the exact shape harbor-index emits, so the sidebar model, transcript open,
// and the stage treat all three providers alike.
//
//   codex:  ~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl
//   cursor: ~/.cursor/projects/<munged-cwd>/agent-transcripts/<id>/<id>.jsonl
//   gemini: <profile>/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl
//           (Google's Antigravity CLI; the folder a conversation started in and whether a
//           person typed it come from the store's own side files, see gemini-store.js)
//
// Titles come from the first user block the REAL parser produces (the same
// TranscriptParser the conversation window uses), so what the rail shows is
// exactly what the window will render. Rows are cached per file by
// (size, mtime); a scan re-reads only what changed.

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { withLock } = require('../../shared/os-lock.cjs');
const { readForChange, replace } = require('../../shared/small-doc.cjs');
const os = require('node:os');
const path = require('node:path');
const { TranscriptParser } = require('./transcript.js');
const { readCodexRolloutMeta } = require('./provider-session-link.js');
const { geminiStoresFor, geminiTranscriptPath, createStoreMeta } = require('./gemini-store.js');
const { cursorProjectDir: mungeCwd } = require('../../shared/cursor-project-dir.cjs');

const CODEX_ID_RE = /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl(?:\.zst)?$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEAD_BYTES = 4 * 1024 * 1024;
const HEAD_LINES = 120;
// A conversation written to this recently is taken for an interactive one even
// before agy has written the interactive-only files that prove it (about a
// second after the first prompt), so a session never blinks out of the rail.
const GEMINI_GRACE_MS = 20_000;
const TITLE_MAX = 96;

// Same local format harbor-index emits ("2026-07-24 20:18"); the sidebar's
// parseLocalDateTime reads it back.
function formatLocal(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Every rail refresh munges every cwd Harbor knows (thousands) to reverse
// cursor's folder names; the answers never change, so they are remembered.
const mungedCwds = new Map();
function mungeCwdCached(cwd) {
  let munged = mungedCwds.get(cwd);
  if (munged === undefined) {
    if (mungedCwds.size >= 50_000) mungedCwds.clear();
    munged = mungeCwd(cwd);
    mungedCwds.set(cwd, munged);
  }
  return munged;
}

function oneLine(text, max = TITLE_MAX) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// The persisted facts are only as good as the code that read them, so their
// format IS that code: a hash of every module extractRowFacts runs. What another
// release read is shown, and read again in the background, a few heads at a time.
const READER = ['./provider-history.js', './transcript.js', './session-title.cjs', './rollout-reader.js', './provider-session-link.js', './gemini-store.js', '../../shared/claude-turn-state.cjs'];
const FACTS_FORMAT = (() => {
  const hash = require('node:crypto').createHash('sha1');
  for (const file of READER) {
    try { hash.update(fs.readFileSync(path.join(__dirname, file))); } catch { hash.update(file); }
  }
  const digest = hash.digest('hex').slice(0, 16);
  return require('./provider-fact-formats.js')[digest] || digest;
})();
// Earlier Gemini heads lack the start time used by the lane join, and earlier Codex facts the
// time of the last line (codexWrittenMs). Other providers keep their format.
const FACTS_MARK = { gemini: ':started', codex: ':written' };
const factsFormat = provider => FACTS_FORMAT + (FACTS_MARK[provider] || '');
// A first prompt can be a whole pasted document, and every reader of it goes
// through oneLine with a max of at most 400, so the stored copy is collapsed
// and clipped well past that: oneLine(stored, max) === oneLine(original, max)
// for any max under 2000. A whitespace-only prompt keeps one raw character so
// its truthiness, which decides firstPrompt's null, is unchanged.
function storableFacts(facts) {
  const firstUser = facts.firstUser == null ? null : String(facts.firstUser);
  const collapsed = firstUser == null ? null : firstUser.replace(/\s+/g, ' ').trim();
  return {
    cwd: facts.cwd || null,
    lineage: facts.lineage || null,
    firstUser: firstUser == null ? null : (collapsed ? collapsed.slice(0, 2000) : firstUser.slice(0, 1)),
    isInternalSession: Boolean(facts.isInternalSession),
    ...(facts.writtenMs ? { writtenMs: facts.writtenMs } : null),
  };
}

// WHEN A CODEX SESSION LAST DID SOMETHING STANDS IN ITS LAST LINE (2027-01-01). Codex keeps its
// log open, and Windows leaves the file's time where it was when the log was opened: 3,132 of
// 3,770 logs of December were behind, one by 93 hours, and it stays so after Codex has ended.
// A session that had worked for four and a half hours stood in the list as four hours old,
// below everything touched since. Its size does move, so the log is read again when it grows,
// and this reads only the end of it. A picture or a long command output can be one line of
// megabytes, so the look back widens before it gives up. Null: the file's own time stands (a
// compressed log is closed, and was packed days later).
const LINE_START = '\n{"timestamp":"';
const WRITTEN_TAIL_BYTES = 64 * 1024;
const WRITTEN_TAIL_MAX = 4 * 1024 * 1024;
async function codexWrittenMs(file) {
  if (!file.endsWith('.jsonl')) return null;
  const handle = await fsp.open(file, 'r');
  try {
    const { size } = await handle.stat();
    for (let span = WRITTEN_TAIL_BYTES; ; span *= 8) {
      const from = Math.max(0, size - span);
      const bytes = Buffer.alloc(size - from);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, from);
      const tail = bytes.subarray(0, bytesRead);
      // The last one may still be being written: then the one before it.
      for (let at = tail.lastIndexOf(LINE_START); at >= 0; at = at ? tail.lastIndexOf(LINE_START, at - 1) : -1) {
        const begin = at + LINE_START.length;
        const end = tail.indexOf('"', begin);
        const ms = end > 0 && end - begin < 40 ? Date.parse(tail.toString('latin1', begin, end)) : NaN;
        if (Number.isFinite(ms)) return ms;
      }
      if (!from || span >= WRITTEN_TAIL_MAX) return null;
    }
  } finally { await handle.close(); }
}

async function extractRowFacts(file, provider) {
  const facts = await extractHeadFacts(file, provider);
  const writtenMs = provider === 'codex' ? await codexWrittenMs(file) : null;
  return writtenMs ? { ...facts, writtenMs } : facts;
}

// Read complete records: a large session_meta line must not consume the entire
// title budget. Stop early once a real prompt is found, with a bounded scan.
async function extractHeadFacts(file, provider) {
  // The first Codex record is unbounded (it currently embeds the system
  // prompt), so cwd + lineage use the complete-line reader rather than this
  // module's bounded conversation head.
  const meta = provider === 'codex' ? await readCodexRolloutMeta(file, { strict: true }) : null;
  let cwd = meta?.cwd || null;
  let lineage = meta?.lineage || null;
  const stream = provider === 'codex' ? codexTitleStream(file, HEAD_BYTES) : fs.createReadStream(file, { end: HEAD_BYTES - 1 });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  // Retain the sender in a saved first prompt. Conversation bubbles
  // separate that line into the sender label and the message.
  const parser = new TranscriptParser(provider, null, { keepSenderLine: true });
  let isInternalSession = lineage?.kind === 'guardian';
  let count = 0;
  let firstUser = null;
  try {
    for await (const line of lines) {
      if (++count > HEAD_LINES) break;
      if (!line.trim()) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      // Reused worktrees need a run start, never the last write of a later turn.
      if (provider === 'gemini' && !lineage && Date.parse(obj.created_at)) lineage = { startedMs: Date.parse(obj.created_at) };
      if (provider === 'codex' && obj.type === 'session_meta') {
        cwd = obj.payload?.cwd || cwd;
        isInternalSession = isInternalSession || obj.payload?.source?.subagent?.other === 'guardian';
      }
      try { parser.applyLine(obj); } catch { /* malformed records cannot kill indexing */ }
      firstUser = parser.blocks.filter(b => b.kind === 'user' && b.text)
        .map(b => sessionTitleText(b.text, { internal: isInternalSession })).find(Boolean);
      if (firstUser && (provider !== 'codex' || cwd)) return { cwd, lineage, firstUser, isInternalSession };
    }
    return { cwd, lineage, firstUser: firstUser || null, isInternalSession };
  } finally {
    lines.close();
    stream.destroy();
  }
}

function createProviderHistory(options = {}) {
  const homedir = options.homedir || os.homedir();
  const profiles = options.profiles || [];
  const configuredCodexRoots = profiles
    .filter((profile) => profile?.provider === 'codex' && profile.configHome)
    .map((profile) => ({ root: path.join(profile.configHome, 'sessions'), profileId: profile.id, configHome: profile.configHome }));
  const codexRoots = options.codexRoots
    || (options.codexRoot ? [{ root: options.codexRoot, profileId: null, configHome: null }] : null)
    || (configuredCodexRoots.length ? configuredCodexRoots : [{ root: path.join(homedir, '.codex', 'sessions'), profileId: null, configHome: path.join(homedir, '.codex') }]);
  const cursorRoot = options.cursorRoot || path.join(homedir, '.cursor', 'projects');
  // Gemini: the machine's own profile (an interactive agy runs with USERPROFILE
  // unchanged), then each Gemini profile that names another root. A store that
  // does not exist lists nothing and costs nothing. A headless worker's home is
  // named nowhere here; only a profile can put it on the rail.
  // A caller that names its own codex/cursor roots (a test, a harness) is not
  // asking for the machine's real profile to be read as well, unless it names a homedir.
  const geminiHome = options.homedir || (options.codexRoot || options.codexRoots || options.cursorRoot ? null : homedir);
  const geminiStores = geminiStoresFor({ homedir: geminiHome, profiles, roots: options.geminiRoots });
  const geminiRankBase = codexRoots.length + 1;
  const now = options.now || Date.now;
  const geminiMetas = geminiStores.map((store) => createStoreMeta({ root: store.root, now, sqlite: options.sqlite }));
  const geminiWatched = geminiStores.map(() => false);
  const metadataFile = options.metadataFile || process.env.HARBOR_PROVIDER_METADATA_FILE
    || path.join(homedir, '.cache', 'harbor', 'provider-session-metadata.json');
  const projectLabelForCwd = options.projectLabelForCwd || ((cwd) => {
    const parts = String(cwd || '').split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : null;
  });
  const debounceMs = options.debounceMs ?? 5000;

  // WHAT A HEAD READ LEARNED SURVIVES A RESTART (2026-10-09), in the session catalog
  // (catalog-store.js). Every launch re-read the head of every codex and cursor log
  // (3,415 files: 12.5s measured). `saved.rows()` gives what is known once, before one
  // file is asked, and `saved.save({ put, gone })` takes what a listing learned. Only what
  // extractRowFacts READ is kept; the row is built from it, so labels and links stay live.
  const saved = options.saved || null;
  const kept = new Set(); // the files it holds
  let learned = [];
  // Rows an older reader made, and files that would not be read: what kind of session it is
  // may not be known yet, and nothing is written to one until it is.
  const pendingMigration = new Map();
  const unsavedFacts = new Map(); // read, but not in the database as it is now
  const heldBack = new Map(); // would not be read just now: file -> [its list, entry]
  const silent = new Set(); // files that did not answer when they were last asked
  let migrationTimer = null; let migrationClosed = false; let heldTries = 0;
  const learn = (file, entry, stat, facts) => {
    if (saved) learned.push({ provider: entry.provider, id: entry.id, path: file, size: stat.size, mtimeMs: stat.mtimeMs, facts: storableFacts(facts), format: factsFormat(entry.provider) });
  };
  const saveLearned = () => {
    if (!saved) return;
    const gone = [...kept].filter((file) => !known.has(file));
    if (!learned.length && !gone.length) return;
    for (const { path: file } of learned) kept.add(file);
    for (const file of gone) kept.delete(file);
    const put = learned;
    learned = [];
    saved.save({ put, gone });
  };

  const emitter = new EventEmitter();
  const cache = new Map(); // file path -> { size, mtimeMs, row }
  const metaById = new Map(); // session id -> { provider, cwd, path }
  let durableMetadata = null;
  const watchers = [];
  let changedTimer = null;
  let changedSinceMs = null; // when the first event still waiting to be told arrived
  const maxWaitMs = options.maxWaitMs ?? 30_000;
  const watchFactory = options.watchFactory || ((dir, opts, listener) => watchPath(dir, opts, listener));

  // RE-CHECK ONLY WHAT CHANGED (2026-11-01). Every refresh used to walk every
  // codex and cursor log (about 4,000 files across three codex homes) because
  // ANY change anywhere (a claude transcript line included) refreshes the rail.
  // With agents writing all night that was a full walk every 5 to 30 s in the
  // desktop and again in the phone server, measured at about half a core each.
  // The watchers already say which file changed, so a refresh after the first
  // full walk re-checks only those files and rebuilds the rest from memory.
  // A full walk still runs on the first listing, when a watcher reports no
  // filename, when a reported folder cannot be reconciled, after a
  // watcher error, and always when a configured root that is there could not be
  // watched. A root that is NOT there is no failed watch: counted as one, a
  // machine without cursor walked every log on every refresh. It is watched
  // for, and walked by itself when it arrives.
  const known = new Map(); // file path -> { provider, id, profileId, configHome, projectHint, rank, archived }
  const dirty = new Set();
  const changedDirs = new Map(); // path -> levels to a day, or -1 for Cursor
  const dirStamps = new Map();
  const rootWatches = new Map();
  const waiting = new Set(); // files that would not answer, until their time comes (filesOwed)
  // A log the watch named. One nobody knows yet is told at once, before it is listed.
  const reportFile = (file) => { dirty.add(file); if (!known.has(file)) { const id = entryForPath(file)?.id; if (id) emitter.emit('named', id); } };
  const arrived = new Set(); // ranks of roots that appeared since the last listing
  let fullScanNeeded = true;
  let rootsUnwatched = 0;
  let awaited = []; // configured roots that are not there yet

  // Told debounceMs after the last event, and maxWaitMs after the first at the
  // latest: one Codex session streaming all day otherwise kept every other
  // session's news from ever reaching the rail.
  let holding = false;
  const scheduleChanged = () => {
    if (holding) {
      if (dirty.size + changedDirs.size > (options.heldLimit ?? 8192)) {
        fullScanNeeded = true;
        dirty.clear();
        changedDirs.clear();
      }
      return;
    }
    const at = Date.now();
    changedSinceMs ??= at;
    clearTimeout(changedTimer);
    changedTimer = setTimeout(() => { changedSinceMs = null; emitter.emit('changed'); },
      Math.max(0, Math.min(debounceMs, changedSinceMs + maxWaitMs - at)));
    changedTimer.unref?.();
  };

  // A WATCH THAT DIES IS ARMED AGAIN (2026-12-26). It only asked for one more walk and
  // stayed dead until the next launch, so that store's new sessions came in only when
  // something else refreshed the rail. Tried every 30 s while one is missing, and the
  // first listing after it stands walks, because what happened in between was told to nobody.
  let rearmTimer = null;
  const unarmed = () => rootsUnwatched > 0
    || codexRoots.some((item) => !homesWatched.has(homeOf(item)) && !missing(homeOf(item)))
    || codexRoots.some((item) => !codexWatched.has(archiveOf(item)) && !missing(archiveOf(item)))
    || geminiStores.some(({ root }, at) => !geminiWatched[at] && !missing(root));
  const rearm = () => {
    if (rearmTimer || !watchersStarted) return;
    rearmTimer = setTimeout(() => {
      rearmTimer = null;
      const before = watchers.length;
      armWatchers();
      armGeminiWatchers();
      if (watchers.length > before) { fullScanNeeded = true; scheduleChanged(); }
      // One that will not be watched says nothing, so it is walked instead, by itself.
      codexRoots.forEach((item, rank) => {
        if ([rootInfo(item).root, archiveOf(item)].some((dir) => !codexWatched.has(dir) && !missing(dir))) { arrived.add(rank); scheduleChanged(); }
      });
      if (!cursorWatched && !missing(cursorRoot)) { arrived.add(codexRoots.length); scheduleChanged(); }
      geminiStores.forEach(({ root }, at) => { if (!geminiWatched[at] && !missing(root)) { arrived.add(geminiRankBase + at); scheduleChanged(); } });
      if (unarmed()) rearm();
    }, options.rearmMs ?? 30_000);
    rearmTimer.unref?.();
  };

  const watchDir = (dir, { recursive = false, onEvent = null, forget = () => {} } = {}) => {
    try {
      const watcher = watchFactory(dir, { recursive }, (eventType, filename) => {
        // An event the listener says changes nothing listed wakes nobody.
        if (onEvent?.(filename, eventType) !== false) scheduleChanged();
      });
      const retire = () => {
        const at = watchers.indexOf(watcher);
        if (at < 0) return;
        watchers.splice(at, 1);
        try { watcher.close(); } catch { /* already closed */ }
        rootWatches.delete(dir);
        forget();
        countRoots();
        fullScanNeeded = true;
        rearm();
      };
      rootWatches.set(dir, retire);
      watcher.on?.('error', retire);
      watchers.push(watcher);
      return true;
    } catch { return false; /* provider not installed on this machine */ }
  };

  const relParts = (filename) => String(filename).split(/[\\/]+/).filter(Boolean);
  const noteCodexEvent = (root) => (filename) => {
    if (!filename) { fullScanNeeded = true; return; }
    const parts = relParts(filename);
    if (parts.includes('..')) { fullScanNeeded = true; return; }
    if (parts.length === 4 && CODEX_ID_RE.test(parts[3])) { reportFile(path.join(root, ...parts)); return; }
    if (!parts.length) fullScanNeeded = true;
    else if (parts.length < 4 && !parts.some(name => name.includes('.'))) {
      changedDirs.set(path.join(root, ...parts), 3 - parts.length);
      emitter.emit('folder');
    }
  };
  const noteArchiveEvent = (dir) => (filename) => {
    if (filename == null) { fullScanNeeded = true; return; }
    const parts = relParts(filename);
    if (parts.length !== 1 || !CODEX_ID_RE.test(parts[0])) return false;
    reportFile(path.join(dir, parts[0]));
  };
  // A Codex home holds databases Codex writes every minute or two. Three names
  // in it matter here: the index a rename goes to (re-read through titlesFor's
  // size and mtime check), and the two session folders when they first appear.
  const noteHomeEvent = (home) => (filename, type) => {
    if (!filename) { fullScanNeeded = true; return; }
    const [name] = relParts(filename);
    if (name === 'sessions' || name === 'archived_sessions') {
      // A watch can stay attached to a directory renamed out of the way.
      if (type === 'rename') rootWatches.get(path.join(home, name))?.();
      armCodexWatchers();
    } else if (name !== 'session_index.jsonl') return false;
  };
  const noteCursorEvent = (filename) => {
    if (!filename) { fullScanNeeded = true; return; }
    const parts = relParts(filename);
    if (parts.includes('..')) { fullScanNeeded = true; return; }
    if (parts.length === 4 && parts[1] === 'agent-transcripts' && UUID_RE.test(parts[2]) && parts[3] === `${parts[2]}.jsonl`) {
      reportFile(path.join(cursorRoot, ...parts));
      return;
    }
    // A project folder, or one chat's folder, appearing or going away. Worker
    // logs and terminals inside a project (the churn) change nothing listed.
    if (!parts.length) fullScanNeeded = true;
    else if (parts.length === 1 || (parts.length === 2 && parts[1] === 'agent-transcripts')) {
      changedDirs.set(path.join(cursorRoot, parts[0], 'agent-transcripts'), -1);
      emitter.emit('folder');
    } else if (parts.length === 3 && parts[1] === 'agent-transcripts' && UUID_RE.test(parts[2])) {
      reportFile(path.join(cursorRoot, ...parts, parts[2] + '.jsonl'));
    }
  };

  // A Gemini store's watcher names files under brain/<id>/.system_generated/logs/.
  // Only the transcript itself, or a conversation folder appearing, can change
  // what is listed; the churn beside it (chunks, the databases, media) cannot.
  const noteGeminiEvent = (storeIndex) => (filename) => {
    const store = geminiStores[storeIndex];
    if (filename == null) { fullScanNeeded = true; return; }
    const parts = relParts(filename);
    if (parts[0] !== 'brain' || !UUID_RE.test(parts[1] || '')) return;
    if (parts.length === 5 && parts[2] === '.system_generated' && parts[3] === 'subagents' && parts[4].endsWith('.json')) {
      geminiMetas[storeIndex].invalidateRole(parts[1], parts[4].slice(0, -5));
      return;
    }
    if (parts.length === 5 && parts[2] === '.system_generated' && parts[3] === 'logs' && parts[4] === 'transcript_full.jsonl') {
      reportFile(path.join(store.root, ...parts));
    } else if (parts.length <= 4 && !/\.[^\\/]+$/.test(parts[parts.length - 1])) {
      // A conversation folder (or its .system_generated) appearing: its
      // transcript may not exist yet, and a stat that finds nothing lists nothing.
      reportFile(geminiTranscriptPath(store.root, parts[1]));
    } else return false;
  };

  // Codex's native title index is re-read only when it changes.
  const titlesByHome = new Map(); // home -> { size, mtimeMs, titles }
  const titlesFor = async (home) => {
    const stat = await fsp.stat(path.join(home, 'session_index.jsonl')).catch(() => null);
    const hit = titlesByHome.get(home);
    if (stat && hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.titles;
    let titles;
    // Held for a moment: the names known before stay, and the next listing asks again.
    try { titles = await readCodexTitles(home); } catch { sideRefused = true; return hit?.titles || new Map(); }
    if (stat) titlesByHome.set(home, { size: stat.size, mtimeMs: stat.mtimeMs, titles });
    else titlesByHome.delete(home);
    return titles;
  };

  // Links between a pane and its session, which no transcript holds. Not there is empty.
  // Unreadable is an error to whoever wants to change it, and empty only to a reader,
  // who asks again: written over, it would cost every link the file held.
  const readMetadata = async () => {
    let text;
    try { text = await fsp.readFile(metadataFile, 'utf8'); } catch (error) {
      if (error?.code === 'ENOENT') return {};
      throw error;
    }
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError('no list of links');
    return parsed;
  };
  // `fresh` looks whether the other Harbor process has written since (once per listing).
  let metadataStamp = null;
  const loadMetadata = async (fresh = false) => {
    if (fresh || !durableMetadata) {
      try {
        const stat = await fsp.stat(metadataFile).catch((error) => { if (error?.code === 'ENOENT') return null; throw error; });
        const stamp = stat ? `${stat.size}:${stat.mtimeMs}:${stat.ino}` : '-';
        if (stamp !== metadataStamp) { durableMetadata = await readMetadata(); metadataStamp = stamp; }
      } catch { metadataStamp = null; sideRefused = true; /* held for a moment: what is known stays, and the next listing asks again */ }
      durableMetadata ||= {};
    }
    return durableMetadata;
  };

  const rememberKeeperIdentity = async (fact) => {
    if (!fact?.id || !['codex', 'cursor', 'gemini'].includes(fact.provider)) {
      throw new TypeError('provider metadata requires id and codex/cursor/gemini provider');
    }
    // The desktop and the phone server both write it: read, change and write under one
    // lock, from the file and not from memory, or the later one drops the other's link.
    return withLock(`harbor-provider-links:${path.resolve(metadataFile).toLowerCase()}`, async () => {
      await fsp.mkdir(path.dirname(metadataFile), { recursive: true });
      const metadata = await readForChange(metadataFile) || {};
      const prior = metadata[fact.id] || {};
      metadata[fact.id] = {
        id: fact.id,
        provider: fact.provider,
        cwd: fact.cwd || prior.cwd || null,
        profileId: fact.profileId ?? prior.profileId ?? null,
        configHome: fact.configHome ?? prior.configHome ?? null,
        transcriptPath: fact.transcriptPath ?? prior.transcriptPath ?? null,
        observedAt: fact.observedAt || new Date().toISOString(),
      };
      await replace(metadataFile, `${JSON.stringify(metadata, null, 2)}\n`, { mode: 0o600 });
      durableMetadata = metadata;
      metadataStamp = null;
      return metadata[fact.id];
    }, { waitMs: 10_000 });
  };

  // WHAT WOULD NOT ANSWER IS ASKED AGAIN WITHOUT AN EVENT: after 3 s, then ever later up to
  // 10 minutes, and not at every refresh in between. A store that has gone quiet reports nothing, and the one refusal would last.
  const gone = (error) => ['ENOENT', 'ENOTDIR'].includes(error?.code);
  // The system would not give the file. A packed log that is broken is read, and says nothing.
  const held = (error) => Boolean(error?.syscall || /^E[A-Z0-9]+$/.test(error?.code || '')) && !gone(error);
  // A folder is owed a whole walk, because a new log in it is known to nobody, and only a
  // walk that met no refusal settles that: an ordinary listing in between does not.
  const askAgain = (what) => {
    let timer = null;
    let tries = 0;
    return (owed) => {
      if (!owed || !watchersStarted) { clearTimeout(timer); timer = null; tries = 0; return; }
      if (timer) return;
      timer = setTimeout(() => { timer = null; what(); emitter.emit('changed'); }, Math.min(600_000, (options.retryMs ?? 3000) * 2 ** tries));
      timer.unref?.();
      tries += 1;
    };
  };
  const filesOwed = askAgain(() => { for (const file of waiting) dirty.add(file); waiting.clear(); });
  const sidesOwed = askAgain(() => { sidesDue = true; });
  let sidesDue = false;
  const walkOwed = askAgain(() => { fullScanNeeded = true; });
  let fileRefused = false; // in the listing that is running
  let sideRefused = false; // a small file beside the logs, likewise
  let folderRefused = null; // in the walk of that listing; null: it walked nothing

  // `fileMs` is there when the file's own time is another one: a reader that keeps what it
  // read under the file's size and time (codexLogs) needs that one.
  const writtenAt = (fileMs, writtenMs = 0) => {
    const ms = Math.max(fileMs, writtenMs || 0);
    return { lastActive: formatLocal(ms), lastWriteMs: ms, ...(ms > fileMs ? { fileMs } : null) };
  };
  // The transcript's own facts, and nothing from anywhere else.
  const rowOf = (file, entry, stat, facts) => ({
    id: entry.id,
    ...writtenAt(stat.mtimeMs, facts.writtenMs),
    project: (facts.cwd ? projectLabelForCwd(facts.cwd) : entry.projectHint) || entry.projectHint || '',
    isInternalSession: Boolean(facts.isInternalSession),
    title: facts.lineage?.kind === 'guardian' ? (oneLine(facts.firstUser) || 'approval review')
      : facts.lineage?.parentThreadId ? [facts.lineage.nickname || 'subagent', facts.lineage.agentPath && `(${facts.lineage.agentPath})`].filter(Boolean).join(' ')
        : oneLine(facts.firstUser) || `(${entry.provider} session)`,
    lineage: facts.lineage || null,
    delegatedBy: facts.lineage?.parentThreadId || null,
    firstPrompt: facts.firstUser ? oneLine(facts.firstUser, 400) : null,
    cwd: facts.cwd || null,
    provider: entry.provider,
    path: file,
    profileId: entry.profileId || null,
    configHome: entry.configHome || null,
  });
  // Where the session belongs, asked on every listing because it changes without the file:
  // a cursor log never says its folder, which another session or a pane tells sooner or later.
  const placed = (row, entry, unmunge) => {
    const metadata = durableMetadata?.[entry.id] || {};
    const store = entry.provider === 'gemini' && entry.configHome ? entry : null;
    const cwd = row.cwd || (entry.provider === 'cursor' && unmunge.get(entry.projectHint)) || metadata.cwd || null;
    return {
      ...row,
      cwd,
      project: cwd === row.cwd ? row.project : projectLabelForCwd(cwd) || row.project,
      profileId: store ? store.profileId : row.profileId || metadata.profileId || null,
      configHome: store?.configHome || row.configHome || metadata.configHome || null,
      ...(entry.archived ? { archived: true } : null),
      ...(entry.provider === 'cursor' && trustedFolders.get(entry.projectHint)?.gone && cwd === trustedFolders.get(entry.projectHint).cwd ? { folderGone: true } : null),
      ...(silent.has(row.path) || (!row.lineage && (pendingMigration.has(row.path) || heldBack.has(row.path))) ? { unread: true } : null),
    };
  };
  const rowFor = async (file, entry, stat) => {
    const hit = cache.get(file);
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) { silent.delete(file); return hit.row; }
    let facts = { cwd: null, firstUser: null };
    try {
      facts = await extractRowFacts(file, entry.provider);
      learn(file, entry, stat, facts);
    } catch (error) {
      // Nothing learned: the row keeps what was known about it, under the old size and
      // time, and is read again.
      if (held(error)) {
        silent.add(file);
        waiting.add(file);
        fileRefused = true;
        return hit ? { ...hit.row, ...writtenAt(stat.mtimeMs, hit.row.lastWriteMs) } : rowOf(file, entry, stat, facts);
      }
    }
    // Asked by itself meanwhile (askNow), and later than this.
    const now = cache.get(file);
    if (now && now !== hit && (now.mtimeMs > stat.mtimeMs || now.size > stat.size)) return now.row;
    silent.delete(file);
    pendingMigration.delete(file);
    heldBack.delete(file);
    const row = rowOf(file, entry, stat, facts);
    cache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, row });
    return row;
  };

  const rootInfo = (item) => (typeof item === 'string' ? { root: item, profileId: null, configHome: null } : item);
  const homeOf = (item) => rootInfo(item).configHome || path.dirname(rootInfo(item).root);
  // Codex moves a chat its user archives out of the dated folders into this one.
  const archiveOf = (item) => path.join(homeOf(item), 'archived_sessions');

  // Walks one codex root, and the archive beside it, into `into` (file -> entry)
  // and `stats` (file -> stat).
  // A folder or a log that is there and would not answer for a moment. What was known
  // about it is carried over a walk: an empty answer would take its sessions out of the
  // rail until the next walk, and walks are rare.
  const refused = new Set();
  const folder = (dir) => fsp.readdir(dir).catch((error) => { if (!gone(error)) refused.add(dir); return []; });
  const fileStat = (file) => fsp.stat(file).catch((error) => { if (!gone(error)) refused.add(file); return null; });
  // Puts the carried ones into a finished walk, and has them asked again next time.
  const carryRefused = (into) => {
    if (!refused.size) return;
    folderRefused = true;
    for (const [file, entry] of known) {
      if (into.has(file) || ![...refused].some((name) => file === name || file.startsWith(name + path.sep))) continue;
      into.set(file, entry);
      waiting.add(file);
      silent.add(file);
      fileRefused = true;
    }
    refused.clear();
  };
  // A parent event needs only the member names and its children's stamps.
  // Take each stamp before listing so a concurrent change cannot look consumed.
  const directoryStamp = async dir => {
    const stat = await fsp.stat(dir, { bigint: true }).catch(error => {
      if (!gone(error)) refused.add(dir);
      return null;
    });
    const stamp = stat && { id: `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`, time: stat.mtimeNs };
    if (stamp) dirStamps.set(dir, stamp);
    else dirStamps.delete(dir);
    return stamp;
  };
  const walkCodexRoot = async (into, stats, rank) => {
    const { root: codexRoot, profileId = null, configHome = null } = rootInfo(codexRoots[rank]);
    const archive = archiveOf(codexRoots[rank]);
    for (const name of await folder(archive)) {
      const id = name.match(CODEX_ID_RE)?.[1];
      const file = path.join(archive, name);
      const stat = id ? await fileStat(file) : null;
      if (!stat) continue;
      into.set(file, { provider: 'codex', id, profileId, configHome, projectHint: null, rank, archived: true });
      stats.set(file, stat);
    }
    const years = await folder(codexRoot);
    for (const year of years) {
      const months = await folder(path.join(codexRoot, year));
      for (const month of months) {
        await directoryStamp(path.join(codexRoot, year, month));
        const days = await folder(path.join(codexRoot, year, month));
        for (const day of days) {
          const dir = path.join(codexRoot, year, month, day);
          await directoryStamp(dir);
          const names = await folder(dir);
          for (const name of names) {
            const id = name.match(CODEX_ID_RE)?.[1];
            if (!id) continue;
            const file = path.join(dir, name);
            const stat = await fileStat(file);
            if (!stat) continue;
            into.set(file, { provider: 'codex', id, profileId, configHome, projectHint: null, rank });
            stats.set(file, stat);
          }
        }
      }
    }
  };

  // Cursor notes the real folder of a project beside its transcripts, once it is trusted:
  // `.workspace-trusted` { workspacePath }. Read once a project; one that has none is
  // asked again after ten minutes. `gone`: that folder is no longer on its drive, so the
  // chat cannot be opened again (a drive that is not there says nothing).
  const trustedFolders = new Map(); // project -> { cwd, at, gone }
  const folderGone = async (cwd) => {
    if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(cwd)) return false; // another computer's folder
    const there = (dir) => fsp.stat(dir).then(() => true, (error) => error.code !== 'ENOENT' && error.code !== 'ENOTDIR');
    return !(await there(cwd)) && there(path.parse(cwd).root);
  };
  const cursorFolders = async (entries, unmunge) => {
    const now = Date.now();
    const ask = new Set();
    for (const { provider, projectHint } of entries) {
      if (provider !== 'cursor' || unmunge.has(projectHint)) continue;
      const held = trustedFolders.get(projectHint);
      if (held?.cwd) unmunge.set(projectHint, held.cwd);
      else if (!held || now - held.at > 600_000) ask.add(projectHint);
    }
    await Promise.all([...ask].map(async (project) => {
      let cwd = null;
      try { cwd = JSON.parse(await fsp.readFile(path.join(cursorRoot, project, '.workspace-trusted'), 'utf8')).workspacePath; } catch { /* no note */ }
      if (typeof cwd !== 'string' || !cwd) cwd = null;
      trustedFolders.set(project, { cwd, at: now, gone: Boolean(cwd) && await folderGone(cwd) });
      if (cwd) unmunge.set(project, cwd);
    }));
  };
  const walkCursor = async (into, stats) => {
    const projects = await folder(cursorRoot);
    for (const project of projects) {
      const transcriptsDir = path.join(cursorRoot, project, 'agent-transcripts');
      const ids = await folder(transcriptsDir);
      for (const id of ids) {
        if (!UUID_RE.test(id)) continue;
        const file = path.join(transcriptsDir, id, `${id}.jsonl`);
        const stat = await fileStat(file);
        if (!stat) continue;
        into.set(file, { provider: 'cursor', id, profileId: null, configHome: null, projectHint: project, rank: codexRoots.length });
        stats.set(file, stat);
      }
    }
  };

  // brain/<uuid>/.system_generated/logs/transcript_full.jsonl of each store. A
  // store with no brain folder (agy never ran there) is an empty readdir.
  const walkGeminiStore = async (into, stats, storeIndex) => {
    const { root, profileId = null, configHome = null } = geminiStores[storeIndex];
    const ids = await folder(path.join(root, 'brain'));
    for (const id of ids) {
      if (!UUID_RE.test(id)) continue;
      const file = geminiTranscriptPath(root, id);
      const stat = await fileStat(file);
      if (!stat || !stat.isFile()) continue;
      into.set(file, { provider: 'gemini', id, profileId, configHome, projectHint: null, rank: geminiRankBase + storeIndex, storeIndex });
      stats.set(file, stat);
    }
  };
  const walkGemini = async (into, stats) => {
    for (let storeIndex = 0; storeIndex < geminiStores.length; storeIndex += 1) await walkGeminiStore(into, stats, storeIndex);
  };
  // One root, by the rank its rows carry.
  const walkRank = (into, stats, rank) => (rank < codexRoots.length ? walkCodexRoot(into, stats, rank)
    : rank === codexRoots.length ? walkCursor(into, stats)
      : walkGeminiStore(into, stats, rank - geminiRankBase));

  // Which listed log a reported path is, or null (the same tests the walk applies).
  const entryForPath = (file) => {
    for (let rank = 0; rank < codexRoots.length; rank += 1) {
      const { root, profileId = null, configHome = null } = rootInfo(codexRoots[rank]);
      const archive = archiveOf(codexRoots[rank]);
      if (path.dirname(file) === archive) {
        const id = path.basename(file).match(CODEX_ID_RE)?.[1];
        return id ? { provider: 'codex', id, profileId, configHome, projectHint: null, rank, archived: true } : null;
      }
      if (!file.startsWith(root + path.sep)) continue;
      const parts = relParts(file.slice(root.length + 1));
      const id = parts.length === 4 ? parts[3].match(CODEX_ID_RE)?.[1] : null;
      return id ? { provider: 'codex', id, profileId, configHome, projectHint: null, rank } : null;
    }
    for (let storeIndex = 0; storeIndex < geminiStores.length; storeIndex += 1) {
      const { root, profileId = null, configHome = null } = geminiStores[storeIndex];
      if (!file.startsWith(root + path.sep)) continue;
      const parts = relParts(file.slice(root.length + 1));
      if (parts.length === 5 && parts[0] === 'brain' && UUID_RE.test(parts[1]) && parts.slice(2).join('/') === '.system_generated/logs/transcript_full.jsonl') {
        return { provider: 'gemini', id: parts[1], profileId, configHome, projectHint: null, rank: geminiRankBase + storeIndex, storeIndex };
      }
      return null;
    }
    if (file.startsWith(cursorRoot + path.sep)) {
      const parts = relParts(file.slice(cursorRoot.length + 1));
      if (parts.length === 4 && parts[1] === 'agent-transcripts' && UUID_RE.test(parts[2]) && parts[3] === `${parts[2]}.jsonl`) {
        return { provider: 'cursor', id: parts[2], profileId: null, configHome: null, projectHint: parts[0], rank: codexRoots.length };
      }
    }
    return null;
  };

  // A directory event may be the only notice of a move. Compare membership
  // here and send candidates through the same stat and retry path as file events.
  const reconcileDirs = async () => {
    const reported = new Map(changedDirs);
    changedDirs.clear();
    const seen = new Set();
    const visit = async (dir, depth, force = false) => {
      if (seen.has(dir) || refused.size) return;
      seen.add(dir);
      if (depth >= 0) {
        const previous = dirStamps.get(dir);
        const current = await directoryStamp(dir);
        force ||= !!previous && previous.id !== current?.id;
        if (!force && current && !reported.has(dir) && previous?.time === current.time) return;
      }
      const names = await folder(dir);
      if (refused.size) return;
      const prefix = dir + path.sep;
      const before = new Set();
      for (const file of known.keys()) if (file.startsWith(prefix)) before.add(file);
      if (depth > 0) {
        const children = new Set(names);
        for (const file of before) {
          if (children.has(file.slice(prefix.length).split(path.sep)[0])) before.delete(file);
        }
        for (const name of names) await visit(path.join(dir, name), depth - 1, force);
        for (const child of dirStamps.keys()) {
          if (child.startsWith(prefix) && !children.has(child.slice(prefix.length).split(path.sep)[0])) dirStamps.delete(child);
        }
      } else {
        const files = depth === -1
          ? names.filter(name => UUID_RE.test(name)).map(id => path.join(dir, id, id + '.jsonl'))
          : names.filter(name => CODEX_ID_RE.test(name)).map(name => path.join(dir, name));
        let explained = false;
        for (const file of files) {
          if (!before.delete(file) || force) dirty.add(file);
          if (dirty.has(file)) explained = true;
        }
        // An otherwise unexplained leaf event can be a missed append. Names
        // alone cannot identify its writer. Check this one leaf in that case.
        if (!explained && !before.size) for (const file of files) dirty.add(file);
      }
      for (const file of before) { known.delete(file); cache.delete(file); }
    };
    for (const [dir, depth] of reported) await visit(dir, depth);
    if (refused.size) { refused.clear(); fullScanNeeded = true; }
  };

  // Brings `known` up to date and returns the stats taken this pass: everything
  // on a full walk, only the reported files otherwise.
  const refreshKnown = async () => {
    const stats = new Map();
    if (changedDirs.size && !fullScanNeeded && !rootsUnwatched && watchers.length) await reconcileDirs();
    if (fullScanNeeded || rootsUnwatched || !watchers.length) {
      dirStamps.clear();
      changedDirs.clear();
      fullScanNeeded = false;
      folderRefused = false;
      dirty.clear();
      waiting.clear();
      arrived.clear();
      const next = new Map();
      for (let rank = 0; rank < codexRoots.length; rank += 1) await walkCodexRoot(next, stats, rank);
      await walkCursor(next, stats);
      await walkGemini(next, stats);
      carryRefused(next);
      for (const file of cache.keys()) if (!next.has(file)) cache.delete(file);
      known.clear();
      for (const [file, entry] of next) known.set(file, entry);
      return stats;
    }
    const ranks = [...arrived];
    arrived.clear();
    for (const rank of ranks) {
      const next = new Map();
      await walkRank(next, stats, rank);
      carryRefused(next);
      for (const [file, entry] of known) {
        if (entry.rank === rank && !next.has(file)) { known.delete(file); cache.delete(file); }
      }
      for (const [file, entry] of next) known.set(file, entry);
    }
    const pending = [...dirty];
    dirty.clear();
    for (const file of pending) {
      waiting.delete(file);
      const entry = entryForPath(file);
      if (!entry) continue;
      const stat = await fsp.stat(file).catch((error) => (gone(error) ? null : undefined));
      // There, but it would not answer for a moment: its row stays, and it is asked again.
      if (stat === undefined) { silent.add(file); waiting.add(file); fileRefused = true; continue; }
      if (!stat || !stat.isFile()) { known.delete(file); cache.delete(file); continue; }
      known.set(file, entry);
      stats.set(file, stat);
    }
    return stats;
  };

  // Codex roots in their configured order, then cursor; within each, the
  // folder order NTFS hands back (case-insensitive). Both refresh paths list
  // in this one order, so an incremental listing equals a full one.
  const listingOrder = (a, b) => (a[1].rank - b[1].rank)
    || (a[0].toLowerCase() < b[0].toLowerCase() ? -1 : a[0].toLowerCase() > b[0].toLowerCase() ? 1 : 0);

  // What a Gemini transcript cannot say, added to its rows on EVERY listing (the
  // cached row is the transcript's own facts and never carries these): the
  // folder the conversation started in, and whether a person typed it. A
  // print-mode `agy -p` run (a headless worker's whole traffic) is the same
  // records in the same store, so it is told apart by what only the interactive
  // TUI writes (an annotations file, a history.jsonl line, a summaries title) or
  // by Harbor's own sidecar. A conversation written to in the last
  // GEMINI_GRACE_MS is given the benefit of the doubt, so a session just typed
  // into never flickers out of the rail while agy writes those files.
  let nextLookMs = null; // when a row changes because time passed
  // On copies: the cached row is the transcript's own facts and stays that. The answer: when
  // one of them changes by itself.
  const overlayGemini = async (rows) => {
    let due = null;
    if (!geminiMetas.length || !rows.some((row) => row.provider === 'gemini')) return null;
    const fresh = new Set();
    const roles = [];
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].provider !== 'gemini') continue;
      const row = { ...rows[i] };
      rows[i] = row;
      // A named log can be asked about before its first listing.
      const index = (known.get(row.path) || entryForPath(row.path))?.storeIndex;
      if (index == null) continue;
      if (!fresh.has(index)) {
        fresh.add(index);
        try { if ((await geminiMetas[index].refresh())?.owed) sideRefused = true; } catch { sideRefused = true; }
      }
      const facts = geminiMetas[index].factsFor(row.id);
      if (!row.cwd && facts.cwd) {
        row.cwd = facts.cwd;
        row.project = projectLabelForCwd(facts.cwd) || row.project;
      }
      // agy names a conversation once it has begun, as Codex does.
      if (facts.title) row.title = oneLine(facts.title);
      const remembered = Boolean(durableMetadata?.[row.id]);
      const recent = now() - (row.lastWriteMs || 0) < GEMINI_GRACE_MS;
      row.headless = !(facts.interactive || remembered || recent);
      if (recent && !facts.interactive && !remembered) {
        row.headlessPending = true;
        due = Math.min(due ?? Infinity, row.lastWriteMs + GEMINI_GRACE_MS);
      }
      if (facts.parentId) {
        row.delegatedBy = facts.parentId;
        row.nativeParent = facts.parentId;
        // agy gives a helper no title, and its record opens with no person's words: it goes by the role it was given.
        if (!facts.title) roles.push({ row, index });
      }
    }
    const loadRoles = async () => {
      while (roles.length) {
        const { row, index } = roles.pop();
        const role = await geminiMetas[index].roleOf(row.nativeParent, row.id, true);
        if (role) row.title = oneLine(role);
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, roles.length) }, loadRoles));
    return due;
  };

  // Small files beside the logs that change a row. A program that holds its file open writes
  // to it without Windows telling anybody, so they are asked for (about ten stats).
  let sidesSeen = null;
  const sideFiles = () => [...codexRoots.map((item) => path.join(homeOf(item), 'session_index.jsonl')), ...geminiMetas.flatMap((meta) => meta.files || []), metadataFile];
  const sideStamp = () => sideFiles().map((file) => { try { const stat = fs.statSync(file); return `${stat.size}:${stat.mtimeMs}`; } catch { return '-'; } }).join('|');

  // What was saved, without asking one file.
  let seeded = false;
  const seed = () => {
    if (seeded) return;
    seeded = true;
    for (const { path: file, size, mtimeMs, facts, format } of saved?.rows() || []) {
      const entry = entryForPath(file);
      if (!entry) continue; // of a home that is not in the settings now: it may come back
      kept.add(file);
      known.set(file, entry);
      cache.set(file, { size, mtimeMs, row: rowOf(file, entry, { size, mtimeMs }, facts) });
      if (format !== factsFormat(entry.provider)) pendingMigration.set(file, entry);
    }
  };
  const listSaved = ({ knownCwds } = {}) => list(knownCwds, async () => new Map());
  const listSessions = ({ knownCwds } = {}) => {
    // It takes what was reported so far with it: no second listing for that.
    clearTimeout(changedTimer);
    changedSinceMs = null;
    return list(knownCwds, refreshKnown);
  };
  const list = async (knownCwds, look) => {
    const rows = [];
    seed();
    await loadMetadata(true);
    const sides = sideStamp();
    sidesDue = false;
    if (watchersStarted && geminiWatched.some((on) => !on)) {
      armGeminiWatchers();
      // There, and it would not be watched: walked at every listing, by itself.
      geminiStores.forEach(({ root }, at) => { if (!geminiWatched[at] && !missing(root)) arrived.add(geminiRankBase + at); });
    }
    // A root with no folder above it has nothing to report it: look for it.
    if (watchersStarted && awaited.length) {
      const there = await Promise.all(awaited.map((dir) => fsp.stat(dir).then(() => true, () => false)));
      if (there.some(Boolean)) armWatchers();
    }
    const fresh = await look();
    // Reverse the cwd munge from cwds Harbor already knows (claude history,
    // codex session_meta, live workspaces): a cursor transcript itself never
    // records its cwd. An unmatched project dir still lists, labeled by its
    // munged name, with cwd honestly null.
    const unmunge = new Map();
    for (const cwd of knownCwds || []) {
      if (cwd) unmunge.set(mungeCwdCached(cwd), cwd);
    }
    // For a folder no other session was in, Cursor's own note of it.
    await cursorFolders([...known.values()], unmunge);
    // One row per chat: a copy still in the dated folders beats an archived one.
    const archived = [...known.values()].some((entry) => entry.archived);
    const active = archived ? new Set([...known.values()].filter((entry) => !entry.archived).map((entry) => entry.id)) : null;
    for (const [file, entry] of [...known].sort(listingOrder)) {
      let stat = fresh.get(file);
      if ((file.endsWith('.jsonl.zst') && known.has(file.slice(0, -4))) || (entry.archived && active.has(entry.id))) {
        // Behind another copy: what was read of it before it changed must not come back
        // when that copy goes.
        const held = cache.get(file);
        if (stat && held && (held.size !== stat.size || held.mtimeMs !== stat.mtimeMs)) cache.delete(file);
        continue;
      }
      const hit = cache.get(file);
      // Unchanged since it was last read.
      if (!stat && hit) { rows.push(placed(hit.row, entry, unmunge)); continue; }
      if (!stat) stat = await fsp.stat(file).catch(() => null);
      if (!stat) { known.delete(file); cache.delete(file); continue; }
      rows.push(placed(await rowFor(file, entry, stat), entry, unmunge));
    }
    nextLookMs = await overlayGemini(rows);
    const nativeByHome = new Map();
    for (const item of codexRoots) nativeByHome.set(homeOf(item), await titlesFor(homeOf(item)));
    for (const row of rows) {
      if (row.provider !== 'codex' || row.isInternalSession) continue;
      const entry = known.get(row.path);
      const title = entry && nativeByHome.get(homeOf(codexRoots[entry.rank]))?.get(row.id);
      if (title) row.title = title;
    }
    saveLearned();
    listed = true;
    metaById.clear();
    for (const row of rows) {
      const meta = {
        provider: row.provider,
        cwd: row.cwd,
        path: row.path,
      };
      if (row.profileId) meta.profileId = row.profileId;
      if (row.configHome) meta.configHome = row.configHome;
      metaById.set(row.id, meta);
    }
    sidesSeen = sides;
    // One of them that would not answer is still to be read, whatever its size and time.
    sidesOwed(sideRefused);
    filesOwed(fileRefused || waiting.size > 0);
    fileRefused = false;
    sideRefused = false;
    if (folderRefused !== null) walkOwed(folderRefused);
    folderRefused = null;
    return rows;
  };

  // The transcript provider resolves sessions through this: path + provider
  // straight from the scan, no hints needed from the renderer.
  const metaFor = (id) => metaById.get(id) || null;

  // Every Codex log the last listing knew, with the size and time it was seen at,
  // for a reader (the Files view) that must not walk and stat them all again.
  // null until the first listing.
  const codexLogs = () => (listed ? [...cache].filter(([, held]) => held.row.provider === 'codex')
    .map(([file, held]) => ({ file, sessionId: held.row.id, size: held.size, mtimeMs: held.mtimeMs })) : null);

  // Each root, its home, and its archive once there is one. A home can gain any
  // of them while Harbor runs (noteHomeEvent). An archive nobody has is not an
  // unwatched root.
  const codexWatched = new Set();
  const homesWatched = new Set();
  let cursorWatched = false;
  // Only "there is no such folder" says a root is absent. Any other failure to
  // look leaves it counted as unwatched, which walks it.
  const missing = (dir) => {
    try { fs.statSync(dir); return false; } catch (error) { return error?.code === 'ENOENT' || error?.code === 'ENOTDIR'; }
  };
  const countRoots = () => {
    const unseen = codexRoots.map((item) => rootInfo(item).root).filter((root) => !codexWatched.has(root));
    if (!cursorWatched) unseen.push(cursorRoot);
    awaited = unseen.filter(missing);
    rootsUnwatched = unseen.length - awaited.length;
  };
  const armCodexWatchers = () => {
    for (let rank = 0; rank < codexRoots.length; rank += 1) {
      const item = codexRoots[rank];
      const { root } = rootInfo(item);
      const home = homeOf(item);
      const archive = archiveOf(item);
      if (!homesWatched.has(home) && !missing(home) && watchDir(home, { onEvent: noteHomeEvent(home), forget: () => homesWatched.delete(home) })) homesWatched.add(home);
      if (!codexWatched.has(root) && !missing(root) && watchDir(root, { recursive: true, onEvent: noteCodexEvent(root), forget: () => codexWatched.delete(root) })) { codexWatched.add(root); arrived.add(rank); }
      if (!codexWatched.has(archive) && fs.existsSync(archive) && watchDir(archive, { onEvent: noteArchiveEvent(archive), forget: () => codexWatched.delete(archive) })) { codexWatched.add(archive); arrived.add(rank); }
    }
    countRoots();
  };
  const armCursorWatcher = () => {
    if (!cursorWatched && !missing(cursorRoot) && watchDir(cursorRoot, { recursive: true, onEvent: noteCursorEvent, forget: () => { cursorWatched = false; } })) {
      cursorWatched = true;
      arrived.add(codexRoots.length);
    }
    countRoots();
  };
  // Its parent can also report a replacement while the old watch is still alive.
  let cursorParentWatched = false;
  const noteCursorParentEvent = (filename, type) => {
    if (!filename) { fullScanNeeded = true; return; }
    if (relParts(filename)[0] !== path.basename(cursorRoot)) return false;
    if (type === 'rename') rootWatches.get(cursorRoot)?.();
    if (cursorWatched) return false;
    armCursorWatcher();
  };
  // Also when the folder goes away later. Never for a provider that has closed: a listing
  // that was waiting for the disk while it closed armed three watches nobody could end.
  const armWatchers = () => {
    if (!watchersStarted) return;
    armCursorWatcher();
    armCodexWatchers();
    if (!cursorParentWatched && !missing(path.dirname(cursorRoot))) {
      cursorParentWatched = watchDir(path.dirname(cursorRoot), { onEvent: noteCursorParentEvent, forget: () => { cursorParentWatched = false; } });
    }
  };

  const armGeminiWatchers = () => {
    if (!watchersStarted) return;
    for (let storeIndex = 0; storeIndex < geminiStores.length; storeIndex += 1) {
      if (geminiWatched[storeIndex] || !fs.existsSync(geminiStores[storeIndex].root)) continue;
      geminiWatched[storeIndex] = watchDir(geminiStores[storeIndex].root, { recursive: true, onEvent: noteGeminiEvent(storeIndex), forget: () => { geminiWatched[storeIndex] = false; } });
      if (geminiWatched[storeIndex]) arrived.add(geminiRankBase + storeIndex);
    }
  };

  let watchersStarted = false;
  let listed = false;
  const start = () => {
    watchersStarted = true;
    // A FIXED FEW watchers (a codex root, its home, its archive if there is one;
    // cursor's root and its parent). A per-project watcher
    // set was the first design and it exhausted inotify instances (fs.watch =
    // one instance each; ~50 cursor projects pushed a single app past the 128
    // default alongside the desktop's ~90, and the e2e harness daemon's reads
    // went dark — live-caught 2026-07-24 as spec 6 flaking). Cursor's
    // non-transcript churn (worker.log, terminals) is absorbed by the debounce.
    armWatchers();
    // ONE more watcher per Gemini store (never one per conversation). A store
    // that is not there yet is NOT an unwatched root: that would force a full
    // walk of every codex and cursor log on every refresh of a machine that
    // never ran agy. It is looked for again whenever the rail lists.
    armGeminiWatchers();
    fullScanNeeded = true;
    if (unarmed()) rearm();
  };

  const readAgain = async (file, entry) => {
    const hit = cache.get(file);
    if (!hit) return false;
    // Under the size and time it is known by: one that has grown since is read again anyway.
    const facts = await extractRowFacts(file, entry.provider);
    learn(file, entry, hit, facts);
    cache.set(file, { ...hit, row: rowOf(file, entry, hit, facts) });
    return true;
  };
  const migrateEntries = async (limit = 8) => {
    let changed = 0; let attempted = 0;
    for (const waiting of [pendingMigration, unsavedFacts]) for (const [file, entry] of waiting) {
      if (attempted++ >= limit) break;
      try { if (await readAgain(file, entry)) changed++; } catch (error) { if (held(error)) heldBack.set(file, [waiting, entry]); }
      waiting.delete(file);
    }
    saveLearned();
    return { changed, remaining: pendingMigration.size + unsavedFacts.size };
  };
  const startBackgroundMigration = () => {
    if (migrationClosed || migrationTimer) return;
    let changed = false;
    const step = async () => {
      try {
        const result = await migrateEntries();
        changed ||= result.changed > 0;
        if (migrationClosed) return;
        if (result.remaining) migrationTimer = setTimeout(step, 100);
        else {
          migrationTimer = null;
          if (changed) { changed = false; emitter.emit('changed'); }
          if (!heldBack.size) { heldTries = 0; return; }
          // Those that would not be read just now: again in a minute, then ever later.
          migrationTimer = setTimeout(() => {
            for (const [file, [waiting, entry]] of heldBack) waiting.set(file, entry);
            heldBack.clear();
            step();
          }, Math.min(3_600_000, (options.migrateAgainMs ?? 60_000) * 2 ** heldTries));
          heldTries += 1;
          migrationTimer.unref?.();
        }
      } catch { migrationTimer = null; }
    };
    migrationTimer = setTimeout(step, 0);
  };
  const close = () => {
    filesOwed(false);
    sidesOwed(false);
    walkOwed(false);
    migrationClosed = true; clearTimeout(migrationTimer);
    clearTimeout(rearmTimer); rearmTimer = null;
    clearTimeout(changedTimer);
    watchersStarted = false;
    for (const watcher of watchers.splice(0)) watcher.close();
    geminiWatched.fill(false);
    rootWatches.clear();
    codexWatched.clear();
    homesWatched.clear();
    cursorWatched = false;
    cursorParentWatched = false;
    awaited = [];
  };

  return {
    hold(value) {
      holding = value;
      if (holding) { clearTimeout(changedTimer); changedSinceMs = null; }
    },
    pendingNames: () => dirty.size + changedDirs.size,
    invalidate() { fullScanNeeded = true; },
    emitter, listSaved, listSessions, metaFor, codexLogs, start, close, migrateEntries, startBackgroundMigration,
    nextLookMs: () => nextLookMs,
    // Something was reported and not looked at yet.
    isDue: () => dirty.size > 0 || changedDirs.size > 0 || arrived.size > 0 || fullScanNeeded || sidesDue || sidesSeen !== sideStamp()
      || awaited.some((dir) => !missing(dir)) || geminiStores.some(({ root }, at) => !geminiWatched[at] && !missing(root)),
    // A log the watch named and no listing has taken yet, as a row that says nothing.
    reported: (id) => { for (const file of dirty) if (file.includes(id)) { const entry = entryForPath(file); if (entry?.id === id) return { id, path: file, provider: entry.provider }; } return null; },
    // One session as its file is now, without a listing. `was`: its row so far, which knows
    // what no log says. null when the file is not there any more: a listing finds out more.
    askNow: async (was) => {
      const file = was.path;
      const entry = known.get(file) || entryForPath(file);
      if (!entry) return null;
      const stat = await fsp.stat(file).catch((error) => (gone(error) ? null : undefined));
      if (stat === null) { dirty.add(file); return null; } // also when nobody reported it
      if (stat === undefined) { silent.add(file); waiting.add(file); filesOwed(true); return { ...was, unread: true }; }
      waiting.delete(file);
      if (pendingMigration.has(file) || heldBack.has(file)) {
        try { await readAgain(file, entry); } catch (error) { if (held(error)) return { ...was, unread: true }; }
        pendingMigration.delete(file);
        heldBack.delete(file);
      }
      const row = placed(await rowFor(file, entry, stat), entry, new Map());
      if (silent.has(file)) filesOwed(true);
      if (!row.cwd && was.cwd) Object.assign(row, { cwd: was.cwd, project: was.project });
      const title = row.provider === 'codex' && !row.isInternalSession && titlesByHome.get(homeOf(codexRoots[entry.rank]))?.titles.get(row.id);
      if (title) row.title = title;
      const rows = [row];
      await overlayGemini(rows);
      saveLearned();
      return rows[0];
    },
    // The database is another file now (repaired from a copy, or the real one again): what
    // it does not hold as we know it is read again behind the rows, and saved.
    reseed: () => {
      kept.clear();
      const same = new Set();
      for (const row of saved?.rows() || []) {
        if (!entryForPath(row.path)) continue;
        kept.add(row.path);
        const held = cache.get(row.path);
        if (held && held.size === row.size && held.mtimeMs === row.mtimeMs && row.format === factsFormat(row.provider)) same.add(row.path);
      }
      for (const [file, entry] of known) if (cache.has(file) && !same.has(file)) unsavedFacts.set(file, entry);
      if (unsavedFacts.size) startBackgroundMigration();
    },
    sizeOf: (file) => cache.get(file)?.size ?? null,
    rankOf: (file) => known.get(file)?.rank ?? 0,
    rememberedLinkFor: async id => (await loadMetadata(true))[id] || null,
    rememberKeeperIdentity,
    rememberLink: rememberKeeperIdentity,
  };
}

// Join exact provider ids without inventing liveness in history. Keeper facts
// fill only metadata a transcript cannot intrinsically provide; the caller's
// ordinary live-pane merge remains the sole owner of live/dead presentation.
function mergeProviderKeeperRows(historyRows, livePanes) {
  const liveById = new Map();
  for (const pane of livePanes || []) {
    const id = typeof pane.agent_session === 'string' ? pane.agent_session : pane.agent_session?.value;
    if (id) liveById.set(id, pane);
  }
  return (historyRows || []).map((row) => {
    const pane = liveById.get(row.id);
    if (!pane) return row;
    return { ...row, cwd: row.cwd || pane.cwd || null, provider: row.provider || pane.agent || null };
  });
}

module.exports = { FACTS_FORMAT, READER, createProviderHistory, formatLocal, mungeCwd, mergeProviderKeeperRows };
