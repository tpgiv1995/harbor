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
// format IS that code: a hash of every module extractRowFacts runs. Known
// compatible releases migrate their changed fields after the window opens;
// other reader fingerprints refresh bounded heads in the background. A foreign
// envelope that is not a reader fingerprint is never trusted.
const FACTS_FORMAT = (() => {
  const hash = require('node:crypto').createHash('sha1');
  for (const file of [__filename, './transcript.js', './session-title.cjs', './rollout-reader.js', './provider-session-link.js', './gemini-store.js', '../../shared/claude-turn-state.cjs']) {
    try { hash.update(fs.readFileSync(file === __filename ? file : require.resolve(file))); } catch { hash.update(file); }
  }
  return hash.digest('hex').slice(0, 16);
})();
// These releases differ only in Codex lineage classification. Keep their
// prompt facts at boot and upgrade the metadata in bounded background batches.
const COMPATIBLE_FACTS = new Set(['e823c78fa0869b94', 'f3de39fcfce83c81', 'a7655fd77549f45b', '574fa962fc2a884d']);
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
  };
}

// Read complete records: a large session_meta line must not consume the entire
// title budget. Stop early once a real prompt is found, with a bounded scan.
async function extractRowFacts(file, provider) {
  // The first Codex record is unbounded (it currently embeds the system
  // prompt), so cwd + lineage use the complete-line reader rather than this
  // module's bounded conversation head.
  const meta = provider === 'codex' ? await readCodexRolloutMeta(file, { strict: true }) : null;
  let cwd = meta?.cwd || null;
  const lineage = meta?.lineage || null;
  const stream = provider === 'codex' ? codexTitleStream(file, HEAD_BYTES) : fs.createReadStream(file, { end: HEAD_BYTES - 1 });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const parser = new TranscriptParser(provider);
  let isInternalSession = lineage?.kind === 'guardian';
  let count = 0;
  let firstUser = null;
  try {
    for await (const line of lines) {
      if (++count > HEAD_LINES) break;
      if (!line.trim()) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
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

  // WHAT A HEAD READ LEARNED SURVIVES A RESTART (2026-10-09). The row cache
  // below lives in memory, so every launch re-read the head of every codex and
  // cursor log (3,415 files: 12.5s measured) before Harbor could show its
  // window, and the window waits on this scan. Only what extractRowFacts READ
  // is persisted, keyed by the file's size and mtime; the row is rebuilt from
  // those facts every time, so project labels and keeper metadata stay live.
  // Opt-in by path (the app passes one; tests and the phone server do not).
  // Bump FACTS_FORMAT whenever extractRowFacts changes what it returns.
  const factsCacheFile = options.factsCacheFile || null;
  let storedFacts = null; // file path -> { size, mtimeMs, facts }
  let storedFactsDirty = false;
  const pendingMigration = new Map();
  let migrationTimer = null; let migrationClosed = false;
  const loadStoredFacts = () => {
    if (storedFacts || !factsCacheFile) return storedFacts;
    storedFacts = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(factsCacheFile, 'utf8'));
      if (/^[a-f0-9]{16}$/.test(parsed?.format) && parsed.files && typeof parsed.files === 'object') {
        storedFacts = parsed.files;
        for (const entry of Object.values(storedFacts)) entry.format ||= parsed.format;
      }
    } catch { /* first launch, or an unreadable cache: the scan rebuilds it */ }
    return storedFacts;
  };
  // NOT REWRITTEN ON EVERY REFRESH (2026-11-06). Any live codex session grows
  // its log, which changes its stored facts, so every rail refresh restringified
  // and rewrote the whole 4 MB file, in the app and again in the phone server
  // (about 34 MB a minute of allocations in the phone server alone). The file
  // only spares a cold start its head reads, so it is written at most once per
  // factsSaveIntervalMs (the newest facts, on a trailing timer, and on close).
  const factsSaveIntervalMs = Math.max(0, Number(options.factsSaveIntervalMs ?? 15 * 60_000) || 0);
  let lastFactsSaveAt = -Infinity;
  let factsSaveTimer = null;
  const saveStoredFacts = async (seen) => {
    if (!storedFacts) return;
    for (const file of Object.keys(storedFacts)) {
      if (!seen.has(file)) { delete storedFacts[file]; storedFactsDirty = true; }
    }
    if (!storedFactsDirty) return;
    const wait = lastFactsSaveAt + factsSaveIntervalMs - Date.now();
    if (wait > 0) {
      if (!factsSaveTimer) {
        factsSaveTimer = setTimeout(() => { factsSaveTimer = null; writeStoredFacts().catch(() => {}); }, wait);
        factsSaveTimer.unref?.();
      }
      return;
    }
    await writeStoredFacts();
  };
  // One write at a time, in the order asked, so an older one can never land last. Answers
  // when it is on the disk or has failed; a failed one stays due.
  let factsWriting = Promise.resolve();
  const writeStoredFacts = () => {
    factsWriting = factsWriting.then(async () => {
      if (!storedFacts || !storedFactsDirty) return;
      storedFactsDirty = false;
      lastFactsSaveAt = Date.now();
      try {
        await fsp.mkdir(path.dirname(factsCacheFile), { recursive: true });
        await replace(factsCacheFile, JSON.stringify({ format: FACTS_FORMAT, files: storedFacts }));
      } catch { storedFactsDirty = true; }
    });
    return factsWriting;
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
  // filename or a folder-level change it cannot map to one log, after a
  // watcher error, and always when a configured root that is there could not be
  // watched. A root that is NOT there is no failed watch: counted as one, a
  // machine without cursor walked every log on every refresh. It is watched
  // for, and walked by itself when it arrives.
  const known = new Map(); // file path -> { provider, id, profileId, configHome, projectHint, rank, archived }
  const dirty = new Set();
  const arrived = new Set(); // ranks of roots that appeared since the last listing
  let fullScanNeeded = true;
  let rootsUnwatched = 0;
  let awaited = []; // configured roots that are not there yet

  // Told debounceMs after the last event, and maxWaitMs after the first at the
  // latest: one Codex session streaming all day otherwise kept every other
  // session's news from ever reaching the rail.
  const scheduleChanged = () => {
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
    || codexRoots.some((item) => !homesWatched.has(homeOf(item)) && !missing(homeOf(item)));
  const rearm = () => {
    if (rearmTimer || !watchersStarted) return;
    rearmTimer = setTimeout(() => {
      rearmTimer = null;
      const before = watchers.length;
      armWatchers();
      armGeminiWatchers();
      if (watchers.length > before) { fullScanNeeded = true; scheduleChanged(); }
      if (unarmed()) rearm();
    }, options.rearmMs ?? 30_000);
    rearmTimer.unref?.();
  };

  const watchDir = (dir, { recursive = false, onEvent = null, forget = () => {} } = {}) => {
    try {
      const watcher = watchFactory(dir, { recursive }, (eventType, filename) => {
        // An event the listener says changes nothing listed wakes nobody.
        if (onEvent?.(filename) !== false) scheduleChanged();
      });
      watcher.on?.('error', () => {
        const at = watchers.indexOf(watcher);
        if (at < 0) return;
        watchers.splice(at, 1);
        try { watcher.close(); } catch { /* already closed */ }
        forget();
        countRoots();
        fullScanNeeded = true;
        rearm();
      });
      watchers.push(watcher);
      return true;
    } catch { return false; /* provider not installed on this machine */ }
  };

  const relParts = (filename) => String(filename).split(/[\\/]+/).filter(Boolean);
  const noteCodexEvent = (root) => (filename) => {
    if (filename == null) { fullScanNeeded = true; return; }
    const parts = relParts(filename);
    if (parts.length === 4 && CODEX_ID_RE.test(parts[3])) { dirty.add(path.join(root, ...parts)); return; }
    // A year, month or day folder appearing or going away: rare, walk again.
    if (parts.length && parts.length < 4 && !/\.[^\\/]+$/.test(parts[parts.length - 1])) fullScanNeeded = true;
  };
  const noteArchiveEvent = (dir) => (filename) => {
    if (filename == null) { fullScanNeeded = true; return; }
    const parts = relParts(filename);
    if (parts.length !== 1 || !CODEX_ID_RE.test(parts[0])) return false;
    dirty.add(path.join(dir, parts[0]));
  };
  // A Codex home holds databases Codex writes every minute or two. Three names
  // in it matter here: the index a rename goes to (re-read through titlesFor's
  // size and mtime check), and the two session folders when they first appear.
  const noteHomeEvent = (filename) => {
    if (filename == null) return;
    const [name] = relParts(filename);
    if (name === 'sessions' || name === 'archived_sessions') armCodexWatchers();
    else if (name !== 'session_index.jsonl') return false;
  };
  const noteCursorEvent = (filename) => {
    if (filename == null) { fullScanNeeded = true; return; }
    const parts = relParts(filename);
    if (parts.length === 4 && parts[1] === 'agent-transcripts' && UUID_RE.test(parts[2]) && parts[3] === `${parts[2]}.jsonl`) {
      dirty.add(path.join(cursorRoot, ...parts));
      return;
    }
    // A project folder, or one chat's folder, appearing or going away. Worker
    // logs and terminals inside a project (the churn) change nothing listed.
    if (parts.length === 1 || (parts.length === 3 && parts[1] === 'agent-transcripts')) fullScanNeeded = true;
  };

  // A Gemini store's watcher names files under brain/<id>/.system_generated/logs/.
  // Only the transcript itself, or a conversation folder appearing, can change
  // what is listed; the churn beside it (chunks, the databases, media) cannot.
  const noteGeminiEvent = (storeIndex) => (filename) => {
    const store = geminiStores[storeIndex];
    if (filename == null) { fullScanNeeded = true; return; }
    const parts = relParts(filename);
    if (parts[0] !== 'brain' || !UUID_RE.test(parts[1] || '')) return;
    if (parts.length === 5 && parts[2] === '.system_generated' && parts[3] === 'logs' && parts[4] === 'transcript_full.jsonl') {
      dirty.add(path.join(store.root, ...parts));
    } else if (parts.length <= 4 && !/\.[^\\/]+$/.test(parts[parts.length - 1])) {
      // A conversation folder (or its .system_generated) appearing: its
      // transcript may not exist yet, and a stat that finds nothing lists nothing.
      dirty.add(geminiTranscriptPath(store.root, parts[1]));
    }
  };

  // Codex's native title index is re-read only when it changes.
  const titlesByHome = new Map(); // home -> { size, mtimeMs, titles }
  const titlesFor = async (home) => {
    const stat = await fsp.stat(path.join(home, 'session_index.jsonl')).catch(() => null);
    const hit = titlesByHome.get(home);
    if (stat && hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.titles;
    const titles = await readCodexTitles(home);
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
      } catch { metadataStamp = null; /* held for a moment: what is known stays, and the next listing asks again */ }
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

  // WHAT WOULD NOT ANSWER IS ASKED AGAIN WITHOUT AN EVENT: after 10 s, then ever later up to
  // 10 minutes. A store that has gone quiet reports nothing, and the one refusal would last.
  const gone = (error) => ['ENOENT', 'ENOTDIR'].includes(error?.code);
  // A folder is owed a whole walk, because a new log in it is known to nobody, and only a
  // walk that met no refusal settles that: an ordinary listing in between does not.
  const askAgain = (what) => {
    let timer = null;
    let tries = 0;
    return (owed) => {
      if (!owed || !watchersStarted) { clearTimeout(timer); timer = null; tries = 0; return; }
      if (timer) return;
      timer = setTimeout(() => { timer = null; what(); emitter.emit('changed'); }, Math.min(600_000, (options.retryMs ?? 10_000) * 2 ** tries));
      timer.unref?.();
      tries += 1;
    };
  };
  const filesOwed = askAgain(() => {});
  const walkOwed = askAgain(() => { fullScanNeeded = true; });
  let fileRefused = false; // in the listing that is running
  let folderRefused = null; // in the walk of that listing; null: it walked nothing

  const rowFor = async (file, provider, {
    id, stat, cwdHint = null, projectHint = null, profileId = null, configHome = null,
  }) => {
    const metadata = (await loadMetadata())[id] || {};
    const hit = cache.get(file);
    const same = (was) => was && was.size === stat.size && was.mtimeMs === stat.mtimeMs;
    if (same(hit)) {
      // mtime moves lastActive even on a cache hit for the row facts.
      return {
        ...hit.row,
        lastActive: formatLocal(stat.mtimeMs),
        cwd: hit.row.cwd || metadata.cwd || null,
        profileId: hit.row.profileId || metadata.profileId || null,
        configHome: hit.row.configHome || metadata.configHome || null,
      };
    }
    let unread = false;
    const stored = loadStoredFacts()?.[file];
    let facts = stored?.facts || { cwd: null, firstUser: null };
    if (same(stored)) {
      facts = stored.facts;
      if (stored.format && stored.format !== FACTS_FORMAT) pendingMigration.set(file, provider);
    } else {
      try {
        // Nothing learned: the row keeps what was known about it, under the old size and
        // time, and is read again.
        facts = await extractRowFacts(file, provider).catch((error) => {
          if (error?.code && !gone(error)) { unread = true; dirty.add(file); fileRefused = true; }
          throw error;
        });
        if (storedFacts) {
          storedFacts[file] = { size: stat.size, mtimeMs: stat.mtimeMs, facts: storableFacts(facts), format: FACTS_FORMAT };
          storedFactsDirty = true;
        }
      } catch { /* unreadable head; row still lists, and the next scan retries */ }
    }
    if (unread && hit) return { ...hit.row, lastActive: formatLocal(stat.mtimeMs), lastWriteMs: stat.mtimeMs };
    const cwd = facts.cwd || cwdHint || metadata.cwd || null;
    const row = {
      id,
      lastActive: formatLocal(stat.mtimeMs),
      project: (cwd ? projectLabelForCwd(cwd) : projectHint) || projectHint || '',
      isInternalSession: Boolean(facts.isInternalSession),
      title: facts.lineage?.kind === 'guardian' ? (oneLine(facts.firstUser) || 'approval review')
        : facts.lineage?.parentThreadId ? [facts.lineage.nickname || 'subagent', facts.lineage.agentPath && `(${facts.lineage.agentPath})`].filter(Boolean).join(' ')
          : oneLine(facts.firstUser) || `(${provider} session)`,
      lineage: facts.lineage || null,
      delegatedBy: facts.lineage?.parentThreadId || null,
      lastWriteMs: stat.mtimeMs,
      firstPrompt: facts.firstUser ? oneLine(facts.firstUser, 400) : null,
      cwd: cwd || null,
      provider,
      path: file,
      profileId: profileId || metadata.profileId || null,
      configHome: configHome || metadata.configHome || null,
    };
    if (!unread) cache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, row });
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
      dirty.add(file);
    }
    refused.clear();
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
        const days = await folder(path.join(codexRoot, year, month));
        for (const day of days) {
          const dir = path.join(codexRoot, year, month, day);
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

  // Brings `known` up to date and returns the stats taken this pass: everything
  // on a full walk, only the reported files otherwise.
  const refreshKnown = async () => {
    const stats = new Map();
    if (fullScanNeeded || rootsUnwatched || !watchers.length) {
      fullScanNeeded = false;
      folderRefused = false;
      dirty.clear();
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
      const entry = entryForPath(file);
      if (!entry) continue;
      const stat = await fsp.stat(file).catch((error) => (gone(error) ? null : undefined));
      // There, but it would not answer for a moment: its row stays, and it is asked again.
      if (stat === undefined) { dirty.add(file); fileRefused = true; continue; }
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
  const overlayGemini = async (rows) => {
    if (!geminiMetas.length || !rows.some((row) => row.provider === 'gemini')) return;
    const fresh = new Set();
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].provider !== 'gemini') continue;
      // A copy: the cached row is the transcript's own facts and stays that.
      const row = { ...rows[i] };
      rows[i] = row;
      const index = known.get(row.path)?.storeIndex;
      if (index == null) continue;
      if (!fresh.has(index)) { fresh.add(index); await geminiMetas[index].refresh().catch(() => {}); }
      const facts = geminiMetas[index].factsFor(row.id);
      if (!row.cwd && facts.cwd) {
        row.cwd = facts.cwd;
        row.project = projectLabelForCwd(facts.cwd) || row.project;
      }
      const remembered = Boolean(durableMetadata?.[row.id]);
      const recent = now() - (row.lastWriteMs || 0) < GEMINI_GRACE_MS;
      row.headless = !(facts.interactive || remembered || recent);
      if (facts.parentId) row.delegatedBy = facts.parentId;
    }
  };

  const listSessions = async ({ knownCwds } = {}) => {
    const rows = [];
    await loadMetadata(true);
    if (watchersStarted && geminiWatched.some((on) => !on)) armGeminiWatchers();
    // A root with no folder above it has nothing to report it: look for it.
    if (watchersStarted && awaited.length) {
      const there = await Promise.all(awaited.map((dir) => fsp.stat(dir).then(() => true, () => false)));
      if (there.some(Boolean)) armWatchers();
    }
    const fresh = await refreshKnown();
    // Reverse the cwd munge from cwds Harbor already knows (claude history,
    // codex session_meta, live workspaces): a cursor transcript itself never
    // records its cwd. An unmatched project dir still lists, labeled by its
    // munged name, with cwd honestly null.
    const unmunge = new Map();
    for (const cwd of knownCwds || []) {
      if (cwd) unmunge.set(mungeCwdCached(cwd), cwd);
    }
    // One row per chat: a copy still in the dated folders beats an archived one.
    const archived = [...known.values()].some((entry) => entry.archived);
    const active = archived ? new Set([...known.values()].filter((entry) => !entry.archived).map((entry) => entry.id)) : null;
    for (const [file, entry] of [...known].sort(listingOrder)) {
      if (file.endsWith('.jsonl.zst') && known.has(file.slice(0, -4))) continue;
      if (entry.archived && active.has(entry.id)) continue;
      const flag = entry.archived ? { archived: true } : null;
      let stat = fresh.get(file);
      const hit = cache.get(file);
      if (!stat && hit) {
        // Unchanged since it was last read: the cached row, with the keeper
        // metadata applied exactly as a cache hit in rowFor applies it.
        const metadata = durableMetadata?.[entry.id] || {};
        rows.push({
          ...hit.row,
          cwd: hit.row.cwd || metadata.cwd || null,
          profileId: hit.row.profileId || metadata.profileId || null,
          configHome: hit.row.configHome || metadata.configHome || null,
          ...flag,
        });
        continue;
      }
      if (!stat) stat = await fsp.stat(file).catch(() => null);
      if (!stat) { known.delete(file); cache.delete(file); continue; }
      const row = await rowFor(file, entry.provider, {
        id: entry.id,
        stat,
        cwdHint: entry.provider === 'cursor' ? unmunge.get(entry.projectHint) || null : null,
        projectHint: entry.projectHint,
        profileId: entry.profileId,
        configHome: entry.configHome,
      });
      rows.push(flag ? { ...row, ...flag } : row);
    }
    await overlayGemini(rows);
    const nativeByHome = new Map();
    for (const item of codexRoots) nativeByHome.set(homeOf(item), await titlesFor(homeOf(item)));
    for (const row of rows) {
      if (row.provider !== 'codex' || row.isInternalSession) continue;
      const entry = known.get(row.path);
      const title = entry && nativeByHome.get(homeOf(codexRoots[entry.rank]))?.get(row.id);
      if (title) row.title = title;
    }
    await saveStoredFacts(new Set(rows.map((row) => row.path)));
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
    filesOwed(fileRefused);
    fileRefused = false;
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
      if (!homesWatched.has(home) && !missing(home) && watchDir(home, { onEvent: noteHomeEvent, forget: () => homesWatched.delete(home) })) homesWatched.add(home);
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
  // Watched only while the cursor folder is not there: its parent says when it is.
  let cursorParentWatched = false;
  const noteCursorParentEvent = (filename) => {
    if (cursorWatched || (filename != null && relParts(filename)[0] !== path.basename(cursorRoot))) return false;
    armCursorWatcher();
    return cursorWatched;
  };
  // Also when the folder goes away later. Never for a provider that has closed: a listing
  // that was waiting for the disk while it closed armed three watches nobody could end.
  const armWatchers = () => {
    if (!watchersStarted) return;
    armCursorWatcher();
    armCodexWatchers();
    if (!cursorWatched && !cursorParentWatched && missing(cursorRoot) && !missing(path.dirname(cursorRoot))) {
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
    // cursor's one, or its parent while it is not there). A per-project watcher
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

  const migrateEntries = async (limit = 8) => {
    let changed = 0; let attempted = 0;
    for (const [file, provider] of pendingMigration) {
      if (attempted++ >= limit) break;
      pendingMigration.delete(file);
      const stored = storedFacts?.[file]; if (!stored) continue;
      try {
        if (!COMPATIBLE_FACTS.has(stored.format)) {
          // Other reader fingerprints (including mixed checkout line endings)
          // refresh the whole head, but only after boot and one batch at a time.
          stored.facts = storableFacts(await extractRowFacts(file, provider));
        } else if (provider === 'codex') {
          const meta = await readCodexRolloutMeta(file);
          stored.facts.lineage = meta?.lineage || null;
          stored.facts.isInternalSession = meta?.lineage?.kind === 'guardian';
        }
        stored.format = FACTS_FORMAT; storedFactsDirty = true; cache.delete(file); changed++;
      } catch { /* unreadable metadata remains unknown until the file changes */ }
    }
    if (!pendingMigration.size) await saveStoredFacts(new Set(Object.keys(storedFacts || {})));
    return { changed, remaining: pendingMigration.size };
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
        else { migrationTimer = null; if (changed) emitter.emit('changed'); }
      } catch { migrationTimer = null; }
    };
    migrationTimer = setTimeout(step, 0);
  };
  // Settles when what was learned is on the disk.
  const close = () => {
    clearTimeout(factsSaveTimer); factsSaveTimer = null;
    filesOwed(false);
    walkOwed(false);
    migrationClosed = true; clearTimeout(migrationTimer);
    clearTimeout(rearmTimer); rearmTimer = null;
    clearTimeout(changedTimer);
    watchersStarted = false;
    for (const watcher of watchers.splice(0)) watcher.close();
    geminiWatched.fill(false);
    codexWatched.clear();
    homesWatched.clear();
    cursorWatched = false;
    cursorParentWatched = false;
    awaited = [];
    return writeStoredFacts();
  };

  return {
    emitter, listSessions, metaFor, codexLogs, start, close, migrateEntries, startBackgroundMigration,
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

module.exports = { createProviderHistory, formatLocal, mungeCwd, mergeProviderKeeperRows };
