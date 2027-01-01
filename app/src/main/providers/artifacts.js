'use strict';

// Artifact discovery for the Artifacts view: the files agents produced FOR A
// HUMAN TO LOOK AT (HTML reports, images, PDFs, decks, renders), found from
// the session transcripts rather than a filesystem sweep, because a transcript
// names exactly what the session touched while a directory scan cannot tell an
// agent-written report from any other repo file.
//
// A path counts as an artifact when:
// - a transcript inside the scan window mentions it (Write file_path, a Bash
//   command, a tool result echoing the output path; the extraction scans each
//   raw line, so it catches all of those without caring which),
// - it has a viewable extension,
// - it still exists on disk, and
// - its mtime is not older than the mentioning session's start: a session that
//   merely READ an old image does not make that image its output, while a file
//   it wrote (even one Pat hand-edited later) stays.
//
// CODEX sessions are read by STRUCTURE, never by the raw line scan (2026-10-15):
// a rollout line embeds whole command outputs and file bodies, so "a path
// appears somewhere" says far less there than in a Claude transcript. What
// counts is what Codex itself records as written: the files of a patch that was
// applied (FileChange) and a picture it saved (savedPath). A file a command
// wrote is not recorded as one, so it is not listed. The logs come from the
// rail's own scan (codexLogs), which already watches and stats them.
//
// GEMINI sessions are read the same way (2026-12-31, gemini-files.js, geminiLogs):
// the files its write, edit and image tools say they wrote. What a helper agent
// wrote belongs to the session that started it. agy keeps its own notes and
// scratch in the conversation's folder; those are never a deliverable.
//
// Results carry the owning session id and cwd so the renderer can group them
// by project exactly like the rail groups sessions.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { isApiRequestRecordLine } = require('./claude-request-records.js');
const { rolloutStream } = require('./rollout-reader.js');
const { parseGeminiRecord, locateGemini } = require('./gemini-files.js');
const { replaceStoreFile } = require('../store-lock.js');

const DEFAULT_ROOTS = [path.join(os.homedir(), '.claude', 'projects')];
const DEFAULT_CACHE = path.join(os.homedir(), '.cache', 'harbor', 'artifacts-index.json');
const WINDOW_DAYS = 14;
const MENTION_GRACE_MS = 5 * 60 * 1000;
// The newest paths of a session are the ones kept. The limit was 200 and kept the FIRST ones until 2026-12-30: a long
// session's later pictures never came into the list. Entries from then are told by OLD_LIMIT and read again whole.
const MAX_CANDIDATES_PER_FILE = 2000;
const OLD_LIMIT = 200;
const cutShort = (entry) => Boolean(entry && !entry.full && (entry.candidates?.length || 0) >= OLD_LIMIT);
function remember(candidates, file) {
  if (candidates.has(file)) return;
  candidates.add(file);
  if (candidates.size > MAX_CANDIDATES_PER_FILE) candidates.delete(candidates.values().next().value);
}
const MAX_ARTIFACTS = 500;
// New bytes one collection reads of Codex's logs, and of Gemini's, newest session first; the next one, a
// minute later, carries on. Two weeks of logs can be 9 GB, and a machine that
// has never read them must not spend minutes on it in one go.
const CODEX_PASS_BYTES = 512 * 1024 * 1024;
// How far a look beside a session's own files goes.
const BESIDE_FOLDERS = 40;
const BESIDE_FILES = 5000;
// The same as CODEX_PASS_BYTES for the logs the old limit cut short (144 of them, 15 GB, on one machine).
const REREAD_PASS_BYTES = 128 * 1024 * 1024;

const EXT_KIND = {
  html: 'html',
  htm: 'html',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  pdf: 'pdf',
  mp4: 'video',
  webm: 'video',
};

const EXT_RE = 'html?|png|jpe?g|gif|webp|svg|pdf|mp4|webm';
// Three shapes cover how a POSIX path appears in transcript JSON: bare (no
// spaces), a whole JSON string that IS the path (Write's file_path; spaces
// fine), and a single-quoted path inside a shell command. '.' never occurs in
// base64, so embedded image payloads can never fake an extension match.
//
// THE BARE SHAPE IS TOKENIZED, NOT MATCHED IN ONE REGEX (2026-10-21 audit). It
// was `(?:\/[^/\0"'\\\s]+)+\.(ext)\b` run over the raw line, and a run of
// segments with no extension made it rescan the rest of the run from every
// later '/': quadratic. A 1.3 MB slash-rich base64 image record (one pasted
// screenshot) held the event loop for 18.5 s and found nothing, freezing
// harbor-server's sockets and daemon links with it. The same answer comes in
// linear time: find each maximal '/segment' chain once, then keep it up to its
// LAST '.ext' (the old greedy match), because a retry from a later '/' inside
// a chain can only reach extensions the first attempt already saw.
// test/providers/artifacts.test.js pins both shapes against the old regex.
const BARE_CHAIN_RE = /(?:\/[^\/\0"'\\\s]+)+/g;
const EXT_AT_RE = new RegExp(`\\.(?:${EXT_RE})\\b`, 'iy');
const JSON_STRING_PATH_RE = new RegExp(`"(\\/(?:[^"\\\\]|\\\\.){2,400}?\\.(?:${EXT_RE}))"`, 'gi');
const QUOTED_PATH_RE = new RegExp(`'(\\/[^']{2,400}?\\.(?:${EXT_RE}))'`, 'gi');
// The same two shapes for a DRIVE-LETTERED path, which is what Write's
// file_path actually records on Windows. Without these the primary signal this
// module is built on is invisible on a Windows host: measured against the real
// 14-day corpus on 2026-08-13, POSIX-only extraction found 72 files that exist
// on disk while the drive-lettered shapes found 610. The handful that did
// arrive were an accident of Node resolving a leading '/' against the current
// drive, which is also why they were stored drive-less and disagreed with
// every consumer downstream.
//
// Both arrive JSON-ESCAPED in a .jsonl line ('C:\\dev\\x.png'), so the match is
// unescaped through decodeJsonString exactly like the POSIX JSON shape. The
// quoted form allows spaces because the quotes bound it; the embedded form
// (a Bash command) does not, for the same reason BARE_PATH_RE does not.
const WIN_JSON_PATH_RE = new RegExp(`"([A-Za-z]:(?:\\\\\\\\|/)(?:[^"\\\\]|\\\\.){2,400}?\\.(?:${EXT_RE}))"`, 'gi');
// Bounded at 400 like every sibling shape: unbounded, each 'x:/' (every
// "https://") rescanned to the end of its run, the bare shape's trap again.
const WIN_BARE_PATH_RE = new RegExp(`[A-Za-z]:(?:\\\\\\\\|/)(?:[^"\\s\\\\]|\\\\\\\\){1,400}?\\.(?:${EXT_RE})\\b`, 'gi');
// The missing Windows twin of QUOTED_PATH_RE (live-caught 2026-08-30: a
// session in C:\dev\Surveys\Exit Interviews delivered its PDFs via
// single-quoted PowerShell paths, and the whole project was invisible in the
// Files view). A single-quoted drive-lettered path inside a shell command
// allows spaces because the quotes bound it; the double-quoted embedded form
// arrives with its quotes JSON-escaped (\" ... \") and is covered too. Both
// unescape through decodeJsonString so the doubled backslashes collapse.
const WIN_QUOTED_PATH_RE = new RegExp(`'([A-Za-z]:(?:\\\\\\\\|/)[^']{2,400}?\\.(?:${EXT_RE}))'`, 'gi');
const WIN_DQUOTED_PATH_RE = new RegExp(`\\\\"([A-Za-z]:(?:\\\\\\\\|/)(?:[^"\\\\]|\\\\\\\\.){2,400}?\\.(?:${EXT_RE}))\\\\"`, 'gi');
const CWD_RE = /"cwd"\s*:\s*"((?:[^"\\]|\\.)+)"/;
const TIMESTAMP_RE = /"timestamp"\s*:\s*"([^"]+)"/;

// Paths that are never a deliverable: build output, dependency trees, VCS
// internals, cache stores (pasted-screenshot inputs live in ~/.cache/harbor),
// session scratchpads, and the transcript store itself.
const EXCLUDED_SEGMENTS = ['/node_modules/', '/.git/', '/dist/', '/.cache/'];
const EXCLUDED_PREFIXES = ['/tmp/claude-', '/proc/', '/sys/'];
// A session scratchpad, in the shape a Windows host writes it:
// <temp>/claude/<project-slug>/<session-id>/scratchpad/. The POSIX spelling of
// the same rule is the '/tmp/claude-' prefix above. Both name the directory an
// agent is told to put throwaway files in, so neither ever holds a deliverable.
// This is the SAME exclusion, not a new one; it was simply never ported, and on
// the real corpus it is the single largest source of noise (probe renders,
// intermediate crops), enough to crowd real work out of the 500-artifact cap.
const WIN_SCRATCHPAD_RE = /\/claude\/[^/]+\/[^/]+\/scratchpad\//i;
// The same in a Gemini conversation's own folder; what agy draws lies beside it and counts.
const GEMINI_SCRATCH_RE = /\/antigravity-cli\/brain\/[^/]+\/(?:scratch|\.[^/]+)\//i;

function artifactKind(candidate) {
  const ext = path.extname(candidate).slice(1).toLowerCase();
  return EXT_KIND[ext] || null;
}

function isExcluded(candidate) {
  // Compared in the '/' spelling so one rule covers both separators: a Windows
  // path is excluded for containing node_modules exactly like a POSIX one.
  const value = String(candidate).replace(/\\/g, '/');
  // A network path a log names: only looking for the file already sends this
  // machine's sign-in to whatever host the text chose.
  if (value.startsWith('//')) return true;
  if (EXCLUDED_SEGMENTS.some((segment) => value.includes(segment))) return true;
  if (/\/\.claude[^/]*\//.test(value)) return true;
  if (WIN_SCRATCHPAD_RE.test(value) || GEMINI_SCRATCH_RE.test(value)) return true;
  return EXCLUDED_PREFIXES.some((prefix) => value.startsWith(prefix));
}

// THE SERVE ALLOWLIST, and the one canonical spelling of an artifact path:
// absolute, one separator flavour. The index, this allowlist and the URL
// handler all speak it, because they used to speak three different ones. A
// transcript can name the same file as 'C:\dev\x.png' and '/dev/x.png' (Node
// resolves a leading '/' against the current drive), and until both collapsed
// to one key this compared a path.normalize'd candidate against a set holding
// the raw forward-slash spelling: it answered false for every artifact on
// Windows, so the scheme 403'd every request and artifacts:thumb refused
// before generating a single preview.
//
// PARAMETERISED ON THE PATH FLAVOUR ON PURPOSE. This decision is the one that
// broke: it answered false for every artifact on Windows, and no Linux run
// could have caught it, because both the rule and its spec asked the HOST's
// path module. The e2e gate is Linux-only by construction (xvfb, a session bus,
// a real pty), so "the gate would catch it next time" was never true for a
// platform-shaped bug. Taking the flavour as an argument makes the Windows
// behaviour assertable FROM LINUX, which is the same shape project-label.cjs
// was rewritten into on 2026-08-12 after posix-only specs lied on a Windows
// runner. Production passes the native `path` and behaves exactly as before.
function createServeAllowlist(pathImpl = path) {
  let files = new Set();
  let dirs = new Set();

  const canonical = (value) => {
    const raw = String(value == null ? '' : value);
    if (!raw || raw.includes('\0')) return null;
    return pathImpl.resolve(raw);
  };

  return {
    canonical,
    // Rebuilt from each scan's results, so the allowlist and the index are the
    // same list canonicalised the same way and cannot disagree.
    set(paths) {
      files = new Set();
      dirs = new Set();
      for (const entry of paths) {
        const resolved = canonical(entry);
        if (!resolved) continue;
        files.add(resolved);
        dirs.add(pathImpl.dirname(resolved));
      }
    },
    // An indexed artifact, or a sibling asset beside one (a report's
    // ./chart.png). Any equivalent SPELLING of either is accepted, because a
    // URL round trip hands this the '/' form of a native path.
    allows(candidate) {
      const normalized = canonical(candidate);
      if (!normalized) return false;
      if (files.has(normalized)) return true;
      for (const dir of dirs) {
        if (normalized.startsWith(`${dir}${pathImpl.sep}`)) return true;
      }
      return false;
    },
  };
}

function decodeJsonString(raw) {
  try { return JSON.parse(`"${raw}"`); } catch { return null; }
}

// The bare POSIX shape, in order, exactly as the old single regex matched it
// (see BARE_CHAIN_RE). A chain's match ends at its rightmost '.ext' whose '.'
// follows a segment character, never a '/'.
function barePaths(text) {
  const out = [];
  for (const [chain] of text.matchAll(BARE_CHAIN_RE)) {
    for (let dot = chain.lastIndexOf('.'); dot > 0; dot = chain.lastIndexOf('.', dot - 1)) {
      if (chain[dot - 1] === '/') continue;
      EXT_AT_RE.lastIndex = dot;
      const ext = EXT_AT_RE.exec(chain);
      if (ext) { out.push(chain.slice(0, dot + ext[0].length)); break; }
    }
  }
  return out;
}

// A run this long of nothing but base64 alphabet is a payload (a pasted image,
// a PDF, a base64 dump), never a path: a real path breaks on '.', '-', '_', a
// space or a drive colon long before 1 KiB. Blanking it keeps every pattern
// below off image data entirely; one linear pass, no regex.
const BLOB_RUN = 1024;
function isBase64Code(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57)
    || code === 43 || code === 47 || code === 61;
}
function withoutBlobs(line) {
  if (line.length < BLOB_RUN) return line;
  let out = '';
  let kept = 0;
  let runStart = -1;
  for (let i = 0; i <= line.length; i += 1) {
    if (i < line.length && isBase64Code(line.charCodeAt(i))) {
      if (runStart < 0) runStart = i;
      continue;
    }
    if (runStart >= 0 && i - runStart >= BLOB_RUN) {
      out += `${line.slice(kept, runStart)} `;
      kept = i;
    }
    runStart = -1;
  }
  return kept === 0 ? line : out + line.slice(kept);
}

// All artifact-shaped absolute paths in one transcript line. The output is the
// same as before the 2026-10-21 rework for every real path (the bare shape is
// an exact rewrite; only a 1 KiB extensionless base64-alphabet run or a
// 400-character Windows path differ), so the candidate cache stays valid and
// CACHE_VERSION is deliberately not bumped: a bump would re-parse 14 days of
// transcripts to reproduce the answer already cached.
function extractCandidates(rawLine) {
  const line = withoutBlobs(rawLine);
  const found = new Set();
  for (const candidate of barePaths(line)) found.add(candidate);
  for (const match of line.matchAll(JSON_STRING_PATH_RE)) {
    const decoded = decodeJsonString(match[1]);
    if (decoded && decoded.startsWith('/')) found.add(decoded);
  }
  for (const match of line.matchAll(QUOTED_PATH_RE)) found.add(match[1]);
  for (const match of line.matchAll(WIN_JSON_PATH_RE)) {
    const decoded = decodeJsonString(match[1]);
    if (decoded) found.add(decoded);
  }
  for (const match of line.matchAll(WIN_BARE_PATH_RE)) {
    const decoded = decodeJsonString(match[0]);
    if (decoded) found.add(decoded);
  }
  for (const match of line.matchAll(WIN_QUOTED_PATH_RE)) {
    const decoded = decodeJsonString(match[1]);
    if (decoded) found.add(decoded);
  }
  for (const match of line.matchAll(WIN_DQUOTED_PATH_RE)) {
    const decoded = decodeJsonString(match[1]);
    if (decoded) found.add(decoded);
  }
  const all = [...found].filter((candidate) => artifactKind(candidate) && !isExcluded(candidate));
  // A spaced path also yields its tail as a bare-regex fragment ("Foo
  // Bar/report.html" -> "/report.html"); a candidate that is a strict suffix
  // of another is that fragment, never a real second file.
  return all.filter((candidate) => !all.some((other) => other !== candidate && other.endsWith(candidate)));
}

// Transcripts are APPEND-ONLY, and the hot ones are enormous: a live session's
// JSONL grows past 100MB in a day of orchestration, and re-reading all of it
// on every refresh is what turned the Files view into a convoy (live-caught
// 2026-08-22: each collection re-parsed every hot transcript end to end, the
// event loop and disk saturated, and 5-second polls piled assemblies on top
// until the view starved for minutes). parsedBytes records the byte offset of
// the last COMPLETE line consumed; a later parse resumes there and touches
// only the appended tail, carrying the prior candidates/cwd/startMs forward.
// Splitting buffers at 0x0A is UTF-8-safe (a multibyte sequence never contains
// it), and the partial trailing line is deliberately left uncounted so the
// next pass re-reads it whole.
async function parseTranscript(filePath, parseOptions = {}) {
  const fromByte = Number.isFinite(parseOptions.fromByte) && parseOptions.fromByte > 0
    ? parseOptions.fromByte : 0;
  const prior = parseOptions.prior || null;
  const candidates = new Set(prior ? prior.candidates || [] : []);
  let cwd = prior ? prior.cwd ?? null : null;
  let startMs = prior ? prior.startMs ?? null : null;
  let consumed = fromByte;
  let carry = Buffer.alloc(0);
  const takeLine = (line) => {
    // A Claude Code request copy quotes the whole system prompt, and the paths
    // it names (instructions, memory, skills) are not session outputs.
    if (isApiRequestRecordLine(line)) return;
    if (!cwd) {
      const match = line.match(CWD_RE);
      if (match) cwd = decodeJsonString(match[1]);
    }
    if (startMs === null) {
      const match = line.match(TIMESTAMP_RE);
      if (match) {
        const parsed = Date.parse(match[1]);
        if (Number.isFinite(parsed)) startMs = parsed;
      }
    }
    for (const candidate of extractCandidates(line)) remember(candidates, candidate);
  };
  const stream = fs.createReadStream(filePath, fromByte ? { start: fromByte } : {});
  try {
    for await (const chunk of stream) {
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const lastNl = buf.lastIndexOf(0x0A);
      if (lastNl === -1) { carry = buf; continue; }
      const complete = buf.subarray(0, lastNl + 1);
      carry = buf.subarray(lastNl + 1);
      consumed += complete.length;
      for (const line of complete.toString('utf8').split('\n')) {
        if (line) takeLine(line.endsWith('\r') ? line.slice(0, -1) : line);
      }
    }
  } finally {
    stream.destroy();
  }
  return { candidates: [...candidates], cwd, startMs, parsedBytes: consumed, full: !cutShort(prior) };
}

// The files ONE rollout record says were written, relative ones resolved
// against the turn's folder.
function codexRecordOutputs(record, cwd) {
  const item = record?.type === 'event_msg' && record.payload?.type === 'item_completed' ? record.payload.item : null;
  if (!item || typeof item !== 'object') return [];
  const named = [];
  // A patch that failed or was declined wrote nothing.
  if (item.type === 'FileChange' && (item.status == null || item.status === 'completed')) {
    for (const [file, change] of Object.entries(item.changes || {})) {
      if (change?.type !== 'delete') named.push(change?.move_path || file);
    }
  }
  named.push(item.savedPath || item.saved_path);
  return named.filter((file) => typeof file === 'string' && file)
    .map((file) => (path.isAbsolute(file) ? file : cwd && path.resolve(cwd, file)))
    .filter((file) => file && artifactKind(file) && !isExcluded(file));
}

// Only these records can name an output or the folder it is relative to, so only
// their lines are decoded: a rollout runs to hundreds of megabytes.
const CODEX_MARKS = ['"FileChange"', '"savedPath"', '"saved_path"', '"session_meta"', '"turn_context"'].map((mark) => Buffer.from(mark));

async function parseCodexRollout(filePath, { fromByte = 0, prior = null } = {}) {
  const candidates = new Set(prior?.candidates || []);
  let cwd = prior?.cwd ?? null;
  let turnCwd = prior?.turnCwd ?? cwd;
  let startMs = prior?.startMs ?? null;
  let consumed = fromByte;
  const takeLine = (line) => {
    let record;
    try { record = JSON.parse(line); } catch { return; }
    if (record?.type === 'session_meta') {
      cwd ??= record.payload?.cwd || null;
      turnCwd ??= cwd;
      const started = Date.parse(record.payload?.timestamp || record.timestamp);
      if (startMs === null && Number.isFinite(started)) startMs = started;
    } else if (record?.type === 'turn_context') {
      turnCwd = record.payload?.cwd || turnCwd;
    } else {
      for (const file of codexRecordOutputs(record, turnCwd)) remember(candidates, file);
    }
  };
  let carry = null;
  const stream = rolloutStream(filePath, { start: fromByte });
  try {
    for await (const chunk of stream) {
      const buf = carry ? Buffer.concat([carry, chunk]) : chunk;
      const end = buf.lastIndexOf(0x0a) + 1;
      carry = buf.subarray(end);
      consumed += end;
      const starts = new Set();
      for (const mark of CODEX_MARKS) {
        for (let at = buf.indexOf(mark); at >= 0 && at < end; at = buf.indexOf(mark, buf.indexOf(0x0a, at))) starts.add(buf.lastIndexOf(0x0a, at) + 1);
      }
      for (const start of [...starts].sort((a, b) => a - b)) takeLine(buf.toString('utf8', start, buf.indexOf(0x0a, start)));
    }
  } finally {
    stream.destroy();
  }
  return { candidates: [...candidates], cwd, turnCwd, startMs, parsedBytes: consumed, full: !cutShort(prior) };
}

const isOutput = (file) => Boolean(artifactKind(file)) && !isExcluded(file);
const parseGemini = (file, options) => parseGeminiRecord(file, { ...options, keep: isOutput, remember, limit: MAX_CANDIDATES_PER_FILE });
function bindLog(entry, sessionId, cwd) {
  if (!entry || (entry.sessionId === sessionId && (!cwd || entry.cwd === cwd))) return entry;
  if (entry.provider === 'gemini' && entry.writes && cwd && cwd !== entry.cwd) entry = locateGemini(entry, cwd, isOutput, remember);
  return { ...entry, sessionId, cwd: cwd || entry.cwd };
}
const unfinished = entry => entry?.provider === 'gemini' && (!entry.writes || entry.more);
// Who else has logs besides Claude: how one is read, and which option lists them.
const OTHER_READERS = { codex: parseCodexRollout, gemini: parseGemini };
const OTHER_LOGS = { codex: 'codexLogs', gemini: 'geminiLogs' };

function createArtifactsProvider(options = {}) {
  // The env vars OUTRANK the composed options: they are the harness/operator
  // escape, same contract as HARBOR_CONTEXT_DIR and HARBOR_MODEL_CACHE_FILE.
  // Gate-caught 2026-07-28: the config-store work made index.js pass explicit
  // roots/cacheFile, which silently killed both overrides, and the ISOLATED
  // e2e app scanned the real transcript roots and wrote the real cache.
  const roots = (process.env.HARBOR_ARTIFACTS_ROOTS
    ? process.env.HARBOR_ARTIFACTS_ROOTS.split(path.delimiter).filter(Boolean)
    : null)
    || options.roots
    || DEFAULT_ROOTS;
  const cacheFile = process.env.HARBOR_ARTIFACTS_CACHE || options.cacheFile || DEFAULT_CACHE;
  const windowDays = options.windowDays ?? WINDOW_DAYS;
  const nowFn = options.now || Date.now;

  // BUMP THIS WHENEVER extractCandidates CHANGES. The cache is keyed by each
  // transcript's size+mtime, so an unchanged transcript is never re-parsed:
  // without a version bump a new extraction rule would only ever apply to
  // sessions written after it shipped, and the fix would look like it did
  // nothing on exactly the history the user is looking at. (v2: drive-lettered
  // Windows paths.)
  // v3: WIN_QUOTED_PATH_RE / WIN_DQUOTED_PATH_RE (spaced Windows paths inside
  // shell commands). The cache is keyed by transcript size+mtime, so without
  // this bump the new shapes would apply only to sessions written after they
  // shipped and the fix would look inert on exactly the history being viewed.
  // (2026-10-21: the linear rewrite kept the output, so no bump; see
  // extractCandidates.)
  // (2026-12-25: request copies are skipped with no bump either: re-reading two
  // weeks of transcripts can be tens of gigabytes, and what a cached entry
  // lifted from a system prompt leaves the list with its two-week window.)
  const CACHE_VERSION = 3;
  let cache = { version: CACHE_VERSION, files: {} };
  // The desktop and the phone server share this file, so its stamp says whether the
  // other one wrote it since this one last did.
  const stampOf = (stat) => `${stat.mtimeMs}:${stat.size}`;
  let cacheStamp = null;
  try {
    cacheStamp = stampOf(fs.statSync(cacheFile));
    const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (raw?.version === CACHE_VERSION && raw.files) cache = raw;
  } catch { /* cold start */ }
  const listedNow = new Set(); // the other providers whose logs this program was given

  // What the other program holds and this one cannot read for itself: entries of a provider
  // whose logs it has not been given, and a newer reading of one both know. Read only when
  // the file is not the one this program left; an unreadable file adds nothing.
  async function addFromDisk(files, cutoff) {
    try {
      if (stampOf(await fsp.stat(cacheFile)) === cacheStamp) return;
      const raw = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
      if (raw?.version !== CACHE_VERSION) return;
      for (const [file, entry] of Object.entries(raw.files || {})) {
        const mine = files[file];
        if (mine ? entry.mtimeMs > mine.mtimeMs || (entry.mtimeMs === mine.mtimeMs && cutShort(mine) && !cutShort(entry))
          : entry.provider && entry.mtimeMs >= cutoff && !listedNow.has(entry.provider)) files[file] = entry;
      }
    } catch { /* none, or not readable */ }
  }

  let lastFiles = [];
  let lastPanel = [];
  // Logs a session request read past what the last collection holds.
  const ahead = new Map();
  const sessionReads = new Map();
  // Injectable so a spec can drive the win32 flavour from a Linux runner; the
  // default is the native path module, so production is unchanged.
  const allowlist = createServeAllowlist(options.pathImpl || path);
  let scanPromise = null;
  let assemblePromise = null;
  let lastScanMs = 0;
  // ONE STAT PER FILE THAT CAN HAVE CHANGED, NOT ONE PER FILE EVER MENTIONED
  // (2026-11-06). Every list() used to canonicalise and stat every candidate
  // in the window, one at a time: on one machine 30,674 unique paths, 7.1 s
  // of stats, and the Files view asks every 5 s, so an open Files tab kept the
  // disk busy without a break. A path is now stat'd when it is first seen, when
  // a transcript that mentions it has changed since (a session that wrote it,
  // or will create it, is still writing its transcript), on every call while
  // it is LISTED (a deleted card still drops on the very next call), and in a
  // full sweep at most every fullSweepMs for edits made outside any session.
  const statCache = new Map(); // canonical path -> { file: { size, mtimeMs } | null, forMention }
  const fullSweepMs = options.fullSweepMs ?? 10 * 60_000;
  const statConcurrency = options.statConcurrency ?? 16;
  let lastFullSweepAt = null;
  let fullSweepPromise = null;
  let mentionsMemo = { files: null, map: null };

  // One log, from where the last reading of it ended. It is appended to, so a log that shrank was rewritten and is
  // read whole, as is a compressed one, which is never appended to.
  const resumes = ({ file, size }, cached) => !file.endsWith('.zst') && cached?.parsedBytes > 0 && size >= cached.parsedBytes;
  async function readLog({ file, size, mtimeMs, provider, sessionId, cwd }, cached, budget) {
    const parsed = await (OTHER_READERS[provider] || parseTranscript)(file,
      provider === 'gemini' ? { cwd, size, budget,
        prior: cached?.size === size && cached.mtimeMs !== mtimeMs ? null : cached } :
      { cwd, ...(resumes({ file, size }, cached) ? { fromByte: cached.parsedBytes, prior: cached } : {}) }).catch(() => null);
    return parsed && { ...(provider ? { provider, sessionId } : {}), size, mtimeMs, ...parsed };
  }

  // One provider's logs inside the window: what is already held for each, and a read
  // of the ones that changed, up to this pass's share.
  async function collectOther(provider, cutoff, nextFiles) {
    const held = Object.entries(cache.files).filter(([, entry]) => entry.provider === provider);
    const logs = options[OTHER_LOGS[provider]]?.();
    if (logs) listedNow.add(provider); else listedNow.delete(provider);
    // The rail has not listed yet: keep what is known rather than drop it.
    if (!logs) { for (const [file, entry] of held) nextFiles[file] = entry; return false; }
    let changed = false;
    let budget = options.codexPassBytes ?? CODEX_PASS_BYTES;
    for (const { file, sessionId, cwd, size, mtimeMs } of logs.filter((log) => log.mtimeMs >= cutoff).sort((a, b) => b.mtimeMs - a.mtimeMs)) {
      const cached = cache.files[file];
      // Whose log it is, and its folder, are known a moment after a session begins, without a new byte in the log.
      const known = bindLog(cached, sessionId, cwd);
      if (known) nextFiles[file] = known;
      if (known !== cached) changed = true;
      if ((cached?.size === size && cached.mtimeMs === mtimeMs && !unfinished(cached)) || budget <= 0) continue;
      const entry = await readLog({ file, size, mtimeMs, provider, sessionId, cwd }, known, budget);
      // One that cannot be read takes no share: it kept every other log of the pass from being read.
      budget -= provider === 'gemini' ? (entry?.readBytes || 0)
        : size - (resumes({ file, size }, cached) ? cached.parsedBytes : 0);
      if (!entry) continue;
      nextFiles[file] = entry;
      changed = true;
    }
    return changed;
  }

  async function listTranscripts() {
    const out = [];
    for (const root of roots) {
      let projectDirs = [];
      try { projectDirs = await fsp.readdir(root, { withFileTypes: true }); } catch { continue; }
      for (const dirent of projectDirs) {
        if (!dirent.isDirectory()) continue;
        const dir = path.join(root, dirent.name);
        let entries = [];
        try { entries = await fsp.readdir(dir); } catch { continue; }
        for (const name of entries) {
          if (name.endsWith('.jsonl')) out.push(path.join(dir, name));
        }
      }
    }
    return out;
  }

  // The EXPENSIVE half: walk transcripts, re-parse only the changed ones, and
  // persist the candidate cache. This is what made the Files view sit on
  // "Scanning transcripts" for minutes (live-caught 2026-08-22): a poll-driven
  // list() re-parsed every hot transcript before returning ANYTHING, and a day
  // of orchestration made the hot set enormous. Collection now runs in the
  // background at most once per staleMs; nobody waits on it unless there has
  // never been a cache at all.
  async function collectFiles() {
    const now = nowFn();
    const cutoff = now - windowDays * 24 * 60 * 60 * 1000;
    const transcripts = await listTranscripts();
    const nextFiles = {};
    let changed = false;
    for (const transcriptPath of transcripts) {
      let stat;
      try { stat = await fsp.stat(transcriptPath); } catch { continue; }
      if (stat.mtimeMs < cutoff) continue;
      const cached = cache.files[transcriptPath];
      let entry;
      if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
        entry = cached;
      } else {
        changed = true;
        // Entries from before parsedBytes existed take one full parse to earn it.
        entry = await readLog({ file: transcriptPath, size: stat.size, mtimeMs: stat.mtimeMs }, cached);
        if (!entry) continue;
      }
      nextFiles[transcriptPath] = entry;
    }
    for (const provider of Object.keys(OTHER_LOGS)) if (await collectOther(provider, cutoff, nextFiles)) changed = true;
    // What a session request has read since is never exchanged for an older reading.
    for (const [file, entry] of ahead) {
      const mine = nextFiles[file];
      if (entry.mtimeMs >= cutoff && (!mine || entry.parsedBytes > mine.parsedBytes || cutShort(mine))) nextFiles[file] = entry;
      changed = true;
    }
    ahead.clear();
    // The logs the old limit cut short, newest first, a share each time.
    let budget = options.rereadPassBytes ?? REREAD_PASS_BYTES;
    for (const [file, entry] of Object.entries(nextFiles).filter(([, row]) => cutShort(row)).sort((x, y) => y[1].mtimeMs - x[1].mtimeMs)) {
      if (budget <= 0) break;
      budget -= entry.size;
      const whole = await readLog({ ...entry, file }, null);
      if (whole) { nextFiles[file] = whole; changed = true; }
    }
    // A transcript that aged out of the window or was deleted is a change too.
    if (!changed) changed = Object.keys(cache.files).some((transcriptPath) => !Object.hasOwn(nextFiles, transcriptPath));
    lastScanMs = now;
    // Nothing moved: keep the same files object (so the mention map stays
    // memoized) and skip the write. The cache file can reach ~9 MB
    // and was rewritten every minute the Files view stayed open.
    if (!changed) return;
    await addFromDisk(nextFiles, cutoff);
    cache = { version: CACHE_VERSION, files: nextFiles };
    const temp = `${cacheFile}.${process.pid}.tmp`;
    try {
      await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
      await fsp.writeFile(temp, JSON.stringify(cache));
      const stat = await fsp.stat(temp);
      await replaceStoreFile(temp, cacheFile);
      cacheStamp = stampOf(stat);
    } catch { await fsp.rm(temp, { force: true }).catch(() => {}); /* cache is an optimization, never a failure */ }
  }

  // candidates -> { sessionId, cwd, transcriptMtimeMs, startMs }, rebuilt only
  // when a collection changed the candidate set.
  function mentionsFor() {
    if (mentionsMemo.files === cache.files) return mentionsMemo.map;
    const byArtifactPath = new Map();
    for (const [transcriptPath, entry] of Object.entries(cache.files)) {
      const sessionId = entry.sessionId || path.basename(transcriptPath, '.jsonl');
      for (const raw of entry.candidates || []) {
        // Keyed by the CANONICAL path, so the two spellings of one file
        // ('C:\dev\x.png' from Write, '/dev/x.png' from a bare-regex match on
        // the same line) collapse into a single artifact instead of two cards
        // pointing at the same bytes.
        const candidate = allowlist.canonical(raw);
        if (!candidate) continue;
        const prior = byArtifactPath.get(candidate);
        if (prior && prior.transcriptMtimeMs >= entry.mtimeMs) continue;
        byArtifactPath.set(candidate, {
          sessionId,
          cwd: entry.cwd || null,
          transcriptMtimeMs: entry.mtimeMs,
          startMs: entry.startMs ?? null,
        });
      }
    }
    for (const known of statCache.keys()) if (!byArtifactPath.has(known)) statCache.delete(known);
    mentionsMemo = { files: cache.files, map: byArtifactPath };
    return byArtifactPath;
  }

  async function statAll(paths, found) {
    let next = 0;
    const worker = async () => {
      while (next < paths.length) {
        const target = paths[next];
        next += 1;
        let file = null;
        try {
          const stat = await fsp.stat(target);
          if (stat.isFile()) file = { size: stat.size, mtimeMs: stat.mtimeMs };
        } catch { /* gone, or never there */ }
        found(target, file);
      }
    };
    await Promise.all(Array.from({ length: Math.min(statConcurrency, paths.length) }, worker));
  }
  const statInto = (paths, mentions) => statAll(paths, (target, file) => {
    statCache.set(target, { file, forMention: mentions.get(target)?.transcriptMtimeMs ?? 0 });
  });

  // The full sweep runs beside the views, never in front of them, once one
  // has been done: it is the only part that still touches every path.
  function kickFullSweep() {
    if (fullSweepPromise || lastFullSweepAt === null || nowFn() - lastFullSweepAt < fullSweepMs) return;
    const mentions = mentionsFor();
    const started = nowFn();
    fullSweepPromise = statInto([...mentions.keys()], mentions)
      .then(() => { lastFullSweepAt = started; })
      .catch(() => {})
      .finally(() => { fullSweepPromise = null; });
  }

  // The CHEAP half: candidates -> artifacts. Runs on EVERY list() call against
  // whatever candidate set the cache holds, so existence is always verified
  // fresh (a deleted artifact drops immediately) while the parse refresh above
  // lands for a later poll. On the real corpus this is a few thousand stats,
  // well under a second.
  async function assembleArtifacts() {
    const byArtifactPath = mentionsFor();
    const listed = new Set(lastFiles.map((artifact) => artifact.path));
    const due = [];
    for (const [artifactPath, mention] of byArtifactPath) {
      const known = statCache.get(artifactPath);
      if (!known || listed.has(artifactPath) || mention.transcriptMtimeMs > known.forMention) due.push(artifactPath);
    }
    const firstSweep = lastFullSweepAt === null;
    const started = nowFn();
    await statInto(due, byArtifactPath);
    // The first assembly stats everything, so it IS the first full sweep.
    if (firstSweep && due.length === byArtifactPath.size) lastFullSweepAt = started;

    const artifacts = [];
    for (const [artifactPath, mention] of byArtifactPath) {
      const stat = statCache.get(artifactPath)?.file;
      if (stat && producedBy(stat, mention.startMs)) artifacts.push(artifactOf(artifactPath, stat, mention.sessionId, mention.cwd));
    }
    artifacts.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return artifacts;
  }
  // Older than the mentioning session started: the session read it, it did not produce it.
  const producedBy = (stat, startMs) => (startMs ?? null) === null || stat.mtimeMs >= startMs - MENTION_GRACE_MS;
  const artifactOf = (file, stat, sessionId, cwd) => ({
    path: file, kind: artifactKind(file), name: path.basename(file), bytes: stat.size, mtimeMs: stat.mtimeMs, sessionId, cwd: cwd || null,
  });

  // ONE SESSION'S FILES, AS OF NOW (2026-12-30). The side panel used to get its share of the whole list: up to a minute
  // old, a full collection behind every request, and a file another session had named since stood under that one. Now
  // only this session's log is read on and only its own files are looked at, whatever else the machine holds.
  async function sessionLogs(sessionId) {
    const held = Object.entries(cache.files).filter(([file, entry]) => (entry.sessionId ? entry.sessionId === sessionId : file.endsWith(`${path.sep}${sessionId}.jsonl`)))
      .map(([file, entry]) => ({ file, provider: entry.provider, sessionId: entry.sessionId, cwd: entry.cwd }));
    // A helper agent's log is its session's too, and one can have begun since.
    const logs = new Map(held.map((log) => [log.file, log]));
    for (const provider of Object.keys(OTHER_LOGS)) {
      for (const { file, sessionId: owner, cwd } of options[OTHER_LOGS[provider]]?.() || []) if (owner === sessionId) logs.set(file, { file, provider, sessionId, cwd });
    }
    return logs.size ? [...logs.values()] : (await listTranscripts()).filter((file) => path.basename(file, '.jsonl') === sessionId).map((file) => ({ file }));
  }
  // A script draws pictures whose names no log says (one logo in five sizes). So a picture, PDF or video counts too when
  // it was made since the session began, in a folder where the session has a file of its own or one below it, inside the
  // session's project, and no other session names it. Looked for on a request for that session only, never for Files.
  async function madeBeside(own, { startMs, cwd, dropped = [] }, sessionId) {
    if (!Number.isFinite(startMs) || !cwd || !path.isAbsolute(cwd)) return [];
    const root = path.resolve(cwd);
    const folders = [...new Set(own.map((item) => path.dirname(item.path)))]
      .filter((dir) => dir === root || dir.startsWith(root + path.sep)).slice(0, BESIDE_FOLDERS);
    const seen = new Set(), files = [];
    const look = async (dir, below) => {
      if (seen.has(dir) || files.length >= BESIDE_FILES) return;
      seen.add(dir);
      const rows = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
      const inside = [];
      for (const row of rows) {
        const at = path.join(dir, row.name);
        if (row.isFile() && ['image', 'pdf', 'video'].includes(artifactKind(at)) && !isExcluded(at)) files.push(at);
        else if (below && row.isDirectory() && !row.name.startsWith('.') && !isExcluded(at + path.sep)) inside.push(at);
      }
      await Promise.all(inside.map((at) => look(at, false)));
    };
    for (const dir of folders) await look(dir, dir !== root);
    // What a rewind took back is still on disk, and no longer this conversation's.
    const known = new Set([...own.map((item) => item.path), ...dropped]), made = [];
    const elsewhere = (file) => { const by = mentionsMemo.map?.get(file)?.sessionId; return by && by !== sessionId; };
    await statAll(files.slice(0, BESIDE_FILES).filter((file) => !known.has(file) && !elsewhere(file)), (file, found) => {
      if (found && found.mtimeMs >= startMs) made.push(artifactOf(file, found, sessionId, cwd));
    });
    return made;
  }
  async function readSession(sessionId) {
    const outputs = new Map(), beside = new Map(), logs = [], dropped = new Set();
    let budget = options.codexPassBytes ?? CODEX_PASS_BYTES;
    for (const log of await sessionLogs(sessionId)) {
      const stat = await fsp.stat(log.file).catch(() => null);
      if (!stat) continue;
      let entry = cache.files[log.file];
      const bound = log.provider === 'gemini' ? bindLog(entry, sessionId, log.cwd) : entry;
      if (!entry || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs || cutShort(entry) || unfinished(entry)) {
        const gemini = log.provider === 'gemini';
        const parsed = gemini && budget <= 0 ? null : await readLog({ ...log, size: stat.size, mtimeMs: stat.mtimeMs },
          cutShort(entry) ? null : bound, gemini ? budget : undefined);
        if (gemini) budget -= parsed?.readBytes || 0;
        entry = parsed || bound;
        if (!entry) continue;
      } else entry = bound;
      if (entry !== cache.files[log.file]) {
        cache.files[log.file] = entry;
        mentionsMemo.files = null;
        ahead.set(log.file, entry);
      }
      const { startMs, cwd } = entry;
      await statAll([...new Set((entry.candidates || []).map(allowlist.canonical).filter(Boolean))], (file, found) => {
        if (found && producedBy(found, startMs)) outputs.set(file, artifactOf(file, found, sessionId, cwd));
      });
      const own = [...outputs.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
      logs.push([own, entry]);
      for (const name of entry.dropped || []) if (entry.cwd) dropped.add(path.resolve(entry.cwd, name));
    }
    // Looked for when every log is read: a helper's folder holds what its session took back, too.
    for (const [own, entry] of logs) for (const item of await madeBeside(own, { ...entry, dropped }, sessionId)) beside.set(item.path, item);
    // Fifty sizes of one drawing never push out a file the session itself names: they take the room that is left.
    const newest = (a, b) => b.mtimeMs - a.mtimeMs;
    const own = [...outputs.values()].sort(newest).slice(0, MAX_ARTIFACTS);
    const rest = [...beside.values()].filter((item) => !outputs.has(item.path)).sort(newest).slice(0, MAX_ARTIFACTS - own.length);
    return own.concat(rest).sort(newest);
  }
  // Two requests for one session share a reading.
  function sessionOutputs(sessionId) {
    if (!sessionReads.has(sessionId)) sessionReads.set(sessionId, readSession(sessionId).finally(() => sessionReads.delete(sessionId)));
    return sessionReads.get(sessionId);
  }
  // Files need the labels of their own source sessions, including machine
  // runs absent from the rail. Resolve only this request's artifact ids.
  function answer(artifacts) {
    allowlist.set(lastFiles.concat(lastPanel).map((item) => item.path));
    return { ok: true, scannedAt: lastScanMs, artifacts: options.getSessionLabel ? artifacts.map((artifact) => {
      const session = options.getSessionLabel(artifact.sessionId);
      return { ...artifact, sessionTitle: session?.title || null, sessionProject: session?.project || null };
    }) : artifacts };
  }

  return {
    // Serve stale-while-revalidate: assembly (with fresh existence checks) is
    // answered NOW from the cached candidate set, and the parse refresh runs
    // single-flight in the background at most once per staleMs. Only a
    // first-ever run with no disk cache has nothing to serve and waits.
    async list({ sessionId } = {}) {
      if (sessionId) {
        // Its thumbnails stay available across refreshes of the Files view.
        lastPanel = await sessionOutputs(sessionId);
        return answer(lastPanel);
      }
      const staleMs = options.staleMs ?? 60_000;
      const kickCollect = () => {
        if (!scanPromise && nowFn() - lastScanMs > staleMs) {
          scanPromise = collectFiles()
            .catch(() => {})
            .finally(() => { scanPromise = null; });
        }
        return scanPromise;
      };
      // TRUE cold start (no disk cache at all): there is nothing to assemble
      // until one collection lands, so this one path waits.
      if (Object.keys(cache.files).length === 0) {
        const first = kickCollect();
        if (first) await first;
      }
      // SINGLE-FLIGHT assembly, ANSWERED BEFORE any collection is kicked: the
      // drive rig measured 16.5s to first cards when a catch-up collection got
      // started first and the assembly crawled through the contended loop
      // (2026-08-22). Alone, assembly is a subsecond stat sweep. Sequential
      // callers still each get a fresh pass, so a deleted artifact drops on
      // the very next call; only OVERLAPPING callers share one.
      if (!assemblePromise) {
        assemblePromise = assembleArtifacts().finally(() => { assemblePromise = null; });
      }
      lastFiles = (await assemblePromise).slice(0, MAX_ARTIFACTS);
      kickCollect();
      kickFullSweep();
      return answer(lastFiles);
    },
    // The artifact protocol serves ONLY indexed files and their sibling assets
    // (a report's ./chart.png), never an arbitrary path.
    // Canonicalised the SAME way the index was, by the same object, so the two
    // cannot disagree the way they did on Windows until 2026-08-13.
    isServable: (candidate) => allowlist.allows(candidate),
  };
}

module.exports = {
  createArtifactsProvider,
  createServeAllowlist,
  extractCandidates,
  codexRecordOutputs,
  parseCodexRollout,
  barePaths,
  artifactKind,
  isExcluded,
  WINDOW_DAYS,
};
