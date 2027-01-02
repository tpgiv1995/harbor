'use strict';

const { createColdReads } = require('./cold-reads.js');
const { watchPath } = require('../watch-path.js');
const { turnSignal } = require('../../shared/claude-turn-state.cjs');
const { modelName } = require('../../shared/model-name.cjs');

// Transcript provider: the data plane of the Slate conversation surface. Tails
// a session's JSONL transcript (the same files harbor-index.py indexes) and
// parses it into renderer-ready conversation blocks: user bubbles, assistant
// prose, and tool-action rows. The pty is NOT the source here; transcripts
// update for every session Claude Code writes, including sessions running
// outside Harbor, so every tile renders live regardless of where the agent runs.

const crypto = require('node:crypto');
const { serialize, deserialize } = require('node:v8');
const { promisify } = require('node:util');
const deflate = promisify(require('node:zlib').deflateRaw);
const inflate = promisify(require('node:zlib').inflateRaw);
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { beaconHomes, readSessionBeacon, readOwnerProcessAlive } = require('./session-owner.js');
const facts = require('./turn-results.cjs');
const { TurnCards, readTaskDirSeed } = require('./turn-cards.js');
const { linesOf, countLines } = require('./text-lines.js');
const { processAliveFromEvidence } = require('../../shared/session-run-state.cjs');
const { pastTense, progressive, unfinished } = require('./plain-english.js');
const { noteQueuePop } = require('./queue-pop.js');
const { isTextlessEnqueue, sentWords } = require('./sent-words.js');
const peerWords = require('../../shared/peer-words.cjs');
const { sessionChanges } = require('./session-changes.js');
const { readStepDetail, failureOf, testTotals, partsText } = require('./step-detail.js');
const own = require('./own-messages.cjs');
const { imageStore, imageIdFor, IMAGE_ID_RE } = require('./image-store.js');
const { localImageRef, localImagePath, renewLocalImage } = require('./local-images.js');
const { codexCommandText } = require('./codex-command.js');
const { rolloutName, openRollout, openRolloutTail, rolloutStat, rolloutStream } = require('./rollout-reader.js');
const { readCodexInheritedHistory } = require('./codex-inherited-history.js');
const { UUID_RE: GEMINI_ID_RE, geminiStoreRoot, geminiTranscriptPath, unwrapUserRequest } = require('./gemini-store.js');
const { readGeminiCatalog, readGeminiRows, geminiChosenModel } = require('./gemini-model-catalog.js');
const { waitingMessages } = require('./gemini-queue.js');
const { wantsReview, canceledStep, readGeminiStop, stopFile, answerIndex, rolesOf, geminiFile, geminiEdits, geminiWrite, geminiResult, geminiTurn, geminiMessage, helpersStarted, isStopNotice } = require('./gemini-turns.js');
const { isApiRequestRecordLine, isApiRequestRecordBytes } = require('./claude-request-records.js');
const { contextPercent, transcriptCountsBetter, hasGeminiDivider, requestTokens } = require('./context-tee.js');
const { accessHint } = require('./plan-models.js');
const { cursorProjectDir } = require('../../shared/cursor-project-dir.cjs');
const { dropSentFrom } = require('../../shared/sent-from.cjs');


// Cap what one tile renders; a 2-day session transcript can be tens of MB.
// Keep recent conversation rows plus a bounded set of image-bearing rows.
const MAX_BLOCKS = 240;
// The newest messages stay in arrival order. The
// eviction tiers in push() apply only to the blocks older than these.
const RECENT_BLOCKS = MAX_BLOCKS / 2;
// Independent allowances. A tool picture is part of the tool, never a reply.
const stepRows = require('../../renderer/stage/step-rows.cjs');
const { isThought, isMessage, isWork, newestRows } = stepRows;
const MAX_THOUGHTS = MAX_BLOCKS;
const MAX_STEPS = MAX_BLOCKS;
const MAX_NOTES = MAX_BLOCKS;
// A note (compacted, interrupted, a warning) has room of its own. Among the steps it was the first row to go in
// a busy session, and since it is no step, its going read as a lost message: a window that held every message
// offered to read them back, and did, right above its newest ones (2027-01-02).
const pool = (block) => isMessage(block) ? 'messages' : isThought(block) ? 'thoughts' : block.kind === 'note' ? 'notes' : 'steps';
const messagesIn = (blocks) => blocks.reduce((n, block) => n + Number(isMessage(block)), 0);
// A live row's key is its number in the order it was read (push).
const seqOf = (block) => Number(String(block.key).slice(1));
let parserLives = 0;
// References are small. Image bytes live in the image store and only the
// newest prefix pictures plus the opening picture are committed on reopen.
const MAX_IMAGE_BLOCKS = MAX_BLOCKS;
const MAX_PREFIX_IMAGE_BLOCKS = 64;
const MAX_INITIAL_BYTES = 1024 * 1024;
// An open slower than this is reported to the perf log (see onOpenTiming).
const SLOW_OPEN_MS = 2000;
// How often a window still waiting for its transcript repeats the search of
// every project dir; between those, each retry checks only its own cwd's dirs.
const STORE_SCAN_INTERVAL_MS = 30_000;
// A phone window counts messages. Project its folds on both replace and
// incremental delivery, leaving the full parser available for expansion.
const DEFAULT_WINDOW_BLOCKS = 60;
const PAGE_CHUNK_START_BYTES = 512 * 1024;
const PAGE_CHUNK_MAX_BYTES = 64 * 1024 * 1024;

function normalizeWindowBlocks(window) {
  const requested = Number.isFinite(window?.blocks) ? Math.floor(window.blocks) : DEFAULT_WINDOW_BLOCKS;
  return Math.max(1, Math.min(MAX_BLOCKS, requested));
}
// Text carried per block is display material, not an archive.
// Prose cap: a perf guard against pathological blocks (a megabyte of pasted
// logs), NOT an editorial limit. Real reports run 6-10k chars and must render
// whole (live-caught 2026-07-20: a final report was silently amputated at the
// old 4,000). When the guard does fire it must say so, never a bare ellipsis.
const MAX_TEXT_CHARS = 24_000;
const MAX_DIFF_LINES = 14;
// The statusline tee and transcript are separate writes, so allow a little
// scheduling/filesystem skew before deciding the transcript grew past the tee.
const TEE_TRANSCRIPT_SKEW_MS = 5_000;
// Claude Code re-renders the statusline at least every ~3 minutes while a
// session is open; a tee younger than this is at most one render stale, which
// is a far smaller error than the L2 ratchet's 200k-denominator fallback.
const TEE_RECENT_MS = 5 * 60_000;

function extractHandoffPath(text) {
  const matches = String(text || '').match(/\/(?:[^\\\s"'`<>]+\/)*\.claude\/handoffs\/handoff-[^\\\s"'`<>]+\.md/g);
  return matches?.at(-1) || null;
}

// Read only transcript bytes written after /handoff was sent, so an older
// handoff path elsewhere in a long session can never launch the wrong pickup.
async function waitForHandoffPath(transcriptPath, startOffset, options = {}) {
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;
  const pollMs = options.pollMs ?? 250;
  const deadline = Date.now() + timeoutMs;
  let offset = startOffset;
  let tail = '';
  while (Date.now() < deadline) {
    let handle;
    try {
      const stat = await fsp.stat(transcriptPath);
      if (stat.size > offset) {
        handle = await fsp.open(transcriptPath, 'r');
        const buffer = Buffer.alloc(stat.size - offset);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
        offset += bytesRead;
        tail = `${tail}${buffer.toString('utf8', 0, bytesRead)}`.slice(-256 * 1024);
        const found = extractHandoffPath(tail);
        if (found) return found;
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    } finally {
      await handle?.close();
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error('handoff completed without reporting a handoff file path');
}

// Model id -> display name (shared/model-name.cjs) + chip tint.
// TONE (chip tint) is the only per-family fact left, keyed off the family word
// (family-first ids, plus the legacy family-last claude-3-5-haiku).
const FAMILY_TONE = { fable: 'fable', mythos: 'fable', opus: 'opus', sonnet: 'sonnet', haiku: 'haiku' };

function modelTone(modelId) {
  const family = String(modelId || '').match(/^claude-([a-z]+)/)?.[1]
    || String(modelId || '').match(/-([a-z]+)$/)?.[1];
  return FAMILY_TONE[family] || 'other';
}

function modelDisplay(modelId) {
  if (!modelId) return null;
  return { id: modelId, name: modelName(modelId), tone: modelTone(modelId) };
}

// Antigravity writes the model as a slug with its effort baked in
// ('gemini-4-hydrogen-low', 'claude-opus-5-5-high', 'gpt-oss-120b-medium'; the
// list `agy models` prints). The family is the slug without that suffix, and
// the suffix is the effort, so the chip reads "Gemini 4 Hydrogen" and the
// effort badge reads "low" the way a Claude window's do. The NAME is derived
// from the slug, never from a table, so a new model needs no code change.
const GEMINI_EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/;
// A step also says "gemini-4-hydrogen-tiered-xhigh" of the model the menu calls Hydrogen: how Google serves it, not a model.
function geminiModelParts(slug) {
  const id = String(slug || '').trim().replace(/-tiered(?=-|$)/, '');
  if (!id) return null;
  const match = GEMINI_EFFORT_SUFFIX.exec(id);
  return { id, family: match ? id.slice(0, match.index) : id, effort: match ? match[1] : null };
}
function geminiModelName(family) {
  return String(family || '')
    .split('-')
    .filter(Boolean)
    .map((part) => (/^(gpt|oss)$/i.test(part) ? part.toUpperCase() : /^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ')
    .replace(/(\d) (\d)\b/g, '$1.$2');
}

// The inverse of modelName, for the cap-menu current-row highlight: a friendly
// "Fable 5.1" back to its canonical id. Standard versioned Claude names
// round-trip (spaces and dots become hyphens); an alias with no version
// ("Sonnet") stays id-less because it names no single model.
function idFromModelName(name) {
  const slug = String(name || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/\./g, '-');
  return /^(fable|mythos|opus|sonnet|haiku)-\d/.test(slug) ? `claude-${slug}` : null;
}

// A /model switch emits no assistant message, so header.model can't learn the
// new model from a reply. The CLI instead writes a "<local-command-stdout>Set
// model to <NAME> and saved…" confirmation (name wrapped in ANSI bold). Parse
// it so the chip follows a switch from ANY path (cap menu, composer, or the raw
// terminal) the instant the CLI confirms it, not on the next reply.
// (Live-caught 2026-07-20; verified against a real 2.1.216 transcript.)
function modelFromSetModelStdout(text) {
  const stripped = String(text || '').replace(/\[[0-9;]*m/g, '');
  const match = stripped.match(/Set model to\s+(.+?)(?:\s+and saved\b|<\/local-command-stdout>|$)/i);
  if (!match) return null;
  // 2.1.321 records the name in backticks ("Set model to `Fable 5.2` and
  // saved…"), where older CLIs wrote ANSI bold. Read with its backticks it named
  // no id, and the phone header kept the model the session had just left until
  // the next reply (2026-12-22).
  const name = match[1].replace(/`/g, '').trim();
  if (!name || /^default$/i.test(name)) return null;
  // An alias pointed at a model the CLI has no name for is confirmed by raw id.
  const rawId = /^(claude-[a-z0-9-]+)(?:\[1m\])?$/i.exec(name)?.[1];
  if (rawId) return modelDisplay(rawId.toLowerCase());
  const family = name.toLowerCase().split(/[\s-]/)[0];
  return { id: idFromModelName(name), name, tone: FAMILY_TONE[family] || 'other' };
}

// /effort has the same invisibility as /model: it emits no assistant message,
// only a "<local-command-stdout>Set effort level to <LEVEL> (…)" confirmation
// (verified against a real 2.1.216 transcript). Follow it so the effort badge
// updates on the switch, not on the next reply.
function effortFromSetEffortStdout(text) {
  const match = String(text || '').match(/Set effort level to\s+(low|medium|high|xhigh|max)\b/i);
  return match ? match[1].toLowerCase() : null;
}

// There is deliberately NO per-model context-window table here. Five live
// incidents in four days (2026-07-18 through 2026-07-21) each traced to a
// percentage computed from a GUESSED denominator: a family default, an
// assumed 1M, a table missing a new model id. The invariant since
// 2026-07-21: Harbor never invents a denominator. A percent
// comes from Claude's own math (the statusline tee, or a window LEARNED
// numerically from a pairable tee and persisted); otherwise the chip shows
// the honest token count.

function usageTokens(usage) {
  if (!usage) return null;
  const total = (usage.input_tokens || 0)
    + (usage.cache_read_input_tokens || 0)
    + (usage.cache_creation_input_tokens || 0);
  return total > 0 ? total : null;
}

// The sentence a command was described by, until its row settles.
const DESCRIBED = new WeakMap();

// How a finished Claude step reads on its row (step-detail.js says how a failure
// is told from a step that never ran). The row keeps the words, never the output.
function settleClaudeRow(row, part, meta) {
  const failed = Boolean(part.is_error);
  row.status = failed ? 'err' : 'ok';
  const command = row.verb === 'Ran' ? row.chipTitle : null;
  if (!command) facts.result(row, part.content, meta);
  if (!failed && !command) return;
  const text = partsText(part.content);
  const failure = failed ? failureOf(text) : null;
  if (failure?.refused) row.refused = true;
  if (failed && row.said) row.said = clip(unfinished(DESCRIBED.get(row), failure.refused) || row.said, 200);
  const tests = failure?.refused ? null : testTotals(command, text);
  if (command && !failure?.refused) facts.result(row, text, meta, tests);
  settlePill(row, failure, tests, failed);
}

function settlePill(row, failure, tests, failed) {
  if (failure?.refused) row.pill = { text: 'not run', tone: 'quiet' };
  else if (tests && (!failed || tests.failed)) row.pill = tests.failed ? { text: `${counted(tests.failed)} failed`, tone: 'err' } : { text: `${counted(tests.passed)} passed`, tone: 'ok' };
  else if (failed && !row.pill) row.pill = { text: failure.exit === null ? 'error' : `exit ${failure.exit}`, tone: 'err' };
}

// A Codex reasoning effort as the rollout spells it ('high', 'xhigh', 'max',
// 'minimal'), lower-cased; anything that is not a plain word is no effort.
function codexEffort(value) {
  if (typeof value !== 'string') return null;
  const effort = value.trim().toLowerCase();
  return /^[a-z]{3,12}$/.test(effort) ? effort : null;
}

// Conversation prose: unbounded for anything a person actually wrote or read;
// the guard only trims pathological blocks and announces that it did.
// A recalled draft needs the complete prompt even when the bubble is clipped.
// The flag only spans the synchronous parse of the selected record.
let copyingPrompt = false;
function clipProse(text) {
  const s = String(text ?? '');
  if (copyingPrompt || s.length <= MAX_TEXT_CHARS) return s;
  return `${s.slice(0, MAX_TEXT_CHARS)}\n\n[clipped by Harbor: the full message is in the transcript]`;
}

// A search result can be beyond the displayed end of a long bubble.
function wholeMessageBlocks(provider, obj) {
  const parser = new TranscriptParser(provider, null, { deliveriesOnly: true });
  const before = copyingPrompt;
  copyingPrompt = true;
  try {
    parser.applyAt(obj, 0, 1, true);
    return parser.blocks.filter(b => b.kind === 'assistant' || own.personal(b) || b.peer);
  } finally {
    copyingPrompt = before;
    for (const b of parser.blocks) b.images?.forEach(releaseImageRef);
  }
}

function clip(text, max = MAX_TEXT_CHARS) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

const counted = (n) => n.toLocaleString('en-US');

// Both separators: on Windows Claude, codex and cursor all write backslash
// paths, and splitting on '/' alone put the whole C:\dev\... path in the chip.
function basename(p) {
  const s = String(p || '').replace(/[\\/]+$/, '');
  return s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
}

// Claude Code's project-dir munge (Cursor's own is shared/cursor-project-dir.cjs): every non-alphanumeric cwd character becomes
// '-' ('/home/you/dev/harbor' -> '-home-you-dev-harbor').
const mungeCwd = (cwd) => String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-');
const claudeProjectsRoot = (home) => path.join(home, '.claude', 'projects');

function transcriptPathFor({ provider = 'claude', sessionId, cwd, home = os.homedir() }) {
  if (provider === 'codex') {
    // Rollout filenames include a launch timestamp before the session id, so
    // no honest exact path can be derived from the id alone. Discovery scans
    // the dated directories in findProviderTranscript instead.
    return null;
  }
  if (provider === 'cursor') {
    return path.join(home, '.cursor', 'projects', cursorProjectDir(cwd), 'agent-transcripts', sessionId, `${sessionId}.jsonl`);
  }
  if (provider === 'gemini') {
    // brain/<uuid>/... under the profile's store: derivable from the id alone,
    // no cwd. An id that is not a uuid names no conversation (and could climb out of the store).
    return GEMINI_ID_RE.test(String(sessionId || '')) ? geminiTranscriptPath(geminiStoreRoot(home), String(sessionId).toLowerCase()) : null;
  }
  // A provider this function does not know has NO path. It used to fall through
  // to Claude's project-dir path, so a fourth provider's session was looked up
  // as a Claude conversation (2026-11-23: the silent fallback Gemini's arrival would have hit).
  if (provider !== 'claude') return null;
  // Claude's path is deterministic: the cwd munged into a project dir, then
  // <session id>.jsonl. Deriving it is what lets a window render a session the
  // INDEX has not caught up to yet (see findProviderTranscript).
  if (!cwd) return null;
  return path.join(claudeProjectsRoot(home), mungeCwd(cwd), `${sessionId}.jsonl`);
}

// The project dir is named after the cwd the session STARTED in, while the cwd
// a window knows can be a later one: the CLI follows the agent's `cd` (2.1.316
// reports the new primary working directory), so a session launched in
// C:\dev\harbor that cd'd into app\src lives under C--dev-harbor. The launch
// cwd is the hint or one of its ancestors, so those are tried first.
function claudeCwdCandidates({ sessionId, cwd, home }) {
  const out = [];
  let dir = cwd ? String(cwd) : '';
  for (let i = 0; dir && i < 16; i += 1) {
    const candidate = transcriptPathFor({ provider: 'claude', sessionId, cwd: dir, home });
    if (candidate && !out.includes(candidate)) out.push(candidate);
    const parent = /^[A-Za-z]:[\\/]/.test(dir) ? path.win32.dirname(dir) : path.posix.dirname(dir);
    if (!parent || parent === dir) break;
    dir = parent;
  }
  return out;
}

// The whole-store search, in parallel. It ran one fs.access at a time over
// every project dir (4,482 on 2026-11-06), each one queued behind whatever
// else held libuv's four threads, and a single pass took 14 to 305 seconds.
const STORE_SCAN_CONCURRENCY = 32;
async function firstExistingPath(candidates, concurrency = STORE_SCAN_CONCURRENCY) {
  let next = 0;
  let found = null;
  const worker = async () => {
    while (found === null && next < candidates.length) {
      const candidate = candidates[next];
      next += 1;
      try { await fsp.access(candidate); if (found === null) found = candidate; } catch { /* not here */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, worker));
  return found;
}

async function findProviderTranscript({ provider, sessionId, cwd, home = os.homedir(), scanStore = true }) {
  if (provider === 'gemini') {
    // The profile's store, derived from the id alone. Null when the file is not
    // there yet (a new conversation writes it on its first prompt), never Claude's
    // path. A conversation in another Gemini profile's home is found through the
    // provider history's row (meta.path), which names its own store.
    const candidate = transcriptPathFor({ provider, sessionId, home });
    if (!candidate) return null;
    try { await fsp.access(candidate); return candidate; } catch { return null; }
  }
  if (provider === 'cursor') {
    const candidate = transcriptPathFor({ provider, sessionId, cwd, home });
    try { await fsp.access(candidate); return candidate; } catch { return null; }
  }
  // CLAUDE used to fall straight through this function to `return null`, so the
  // only way a claude window ever found its transcript was `meta.path` from the
  // harbor INDEX. A session younger than the index therefore opened to "No
  // transcript yet" and stayed there, because the renderer marks a failed open
  // as missing and never asks again.
  //
  // That is what Pat hit twice on 2026-07-28 with brand-new sessions, the
  // second time on a session that was already 190 transcript lines deep and
  // plainly on disk. The path is derivable and the id is unique, so neither the
  // index nor a known cwd is actually required to find it.
  if (!provider || provider === 'claude') {
    for (const candidate of claudeCwdCandidates({ sessionId, cwd, home })) {
      try { await fsp.access(candidate); return candidate; } catch { /* not under that dir */ }
    }
    // No cwd, or the session was launched from somewhere else: a session id is
    // unique across the store, so look for the file itself. One readdir plus an
    // access per project dir, and only on the path that would otherwise fail.
    // A caller that has scanned recently passes scanStore: false (see
    // initializeTranscript's throttle).
    if (!scanStore) return null;
    const root = claudeProjectsRoot(home);
    const dirs = await fsp.readdir(root).catch(() => []);
    return firstExistingPath(dirs.map((dir) => path.join(root, dir, `${sessionId}.jsonl`)));
  }
  if (provider !== 'codex') return null;
  const root = path.join(home, '.codex', 'sessions');
  const years = await fsp.readdir(root).catch(() => []);
  for (const year of years.sort().reverse()) {
    const months = await fsp.readdir(path.join(root, year)).catch(() => []);
    for (const month of months.sort().reverse()) {
      const days = await fsp.readdir(path.join(root, year, month)).catch(() => []);
      for (const day of days.sort().reverse()) {
        const dir = path.join(root, year, month, day);
        const names = await fsp.readdir(dir).catch(() => []);
        const name = rolloutName(names, sessionId);
        if (name) return path.join(dir, name);
      }
    }
  }
  return null;
}

// Codex moves a rollout, under the same name, between sessions/YYYY/MM/DD (the
// date is in the name) and archived_sessions when a chat is archived or
// restored. A path that is gone is looked for in those places of its own home;
// found nowhere, it stays as it was for the next read.
async function locateCodexRollout(file) {
  const name = path.basename(file).replace(/\.zst$/, '');
  const forms = (dir) => [path.join(dir, name), path.join(dir, `${name}.zst`)];
  const dir = path.dirname(file);
  const places = [file, ...forms(dir)];
  const date = name.match(/^rollout-(\d{4})-(\d{2})-(\d{2})T/);
  const archived = path.basename(dir) === 'archived_sessions';
  const sessions = archived ? path.join(path.dirname(dir), 'sessions') : path.resolve(dir, '..', '..', '..');
  if (date && path.basename(sessions) === 'sessions') {
    places.push(...forms(path.join(sessions, ...date.slice(1))), ...forms(path.join(path.dirname(sessions), 'archived_sessions')));
  }
  return (await firstExistingPath(places, 1)) || file;
}

// THE MAIN PROCESS NEVER READS A WHOLE TRANSCRIPT (2026-10-09). Two callers
// read the entire file into one string to look at its last few records, and an
// orchestration worker's codex log routinely runs 100-600MB. A fresh launch
// built the Orch summaries by doing that for every worker session at once, and
// one string that size cannot be placed in a main-process heap already holding
// a gigabyte: "JavaScript heap out of memory" about 20 seconds after the window
// came up, two launches in a row (crash dumps 2026-10-09 02:26 and 02:31).
// Every question asked of a transcript's END is now answered from its tail:
// the window starts at MAX_INITIAL_BYTES and doubles until it holds `minLines`
// non-empty lines, reaches the start of the file, or hits `maxBytes`. Lines are
// decoded one at a time from the buffer, so no string is ever larger than one
// record. The first line of a window that starts mid-file is dropped (it is
// cut); the trailing segment is kept, and a half-written one simply fails to
// parse, exactly as it did when the whole file was split. A Claude Code request
// copy (claude-request-records.js) is dropped before it is decoded, so it
// neither costs a string nor counts toward `minLines`.
const TAIL_SIGNAL_MIN_LINES = 64;
const TAIL_SIGNAL_MAX_BYTES = 16 * 1024 * 1024;
const TAIL_RECORDS_MAX_BYTES = 64 * 1024 * 1024;

async function readTailLines(filePath, { minLines = 1, startBytes = MAX_INITIAL_BYTES, maxBytes = TAIL_RECORDS_MAX_BYTES } = {}) {
  const handle = await openRolloutTail(filePath, maxBytes);
  try {
    const { size } = await handle.stat();
    let span = Math.min(size, startBytes, maxBytes);
    for (;;) {
      const start = size - span;
      const buffer = Buffer.alloc(span);
      let filled = 0;
      while (filled < span) {
        const { bytesRead } = await handle.read(buffer, filled, span - filled, start + filled);
        if (!bytesRead) break;
        filled += bytesRead;
      }
      const lines = [];
      let lineStart = 0;
      if (start > 0) {
        const firstNewline = buffer.indexOf(0x0a);
        lineStart = firstNewline === -1 || firstNewline >= filled ? filled : firstNewline + 1;
      }
      while (lineStart < filled) {
        let lineEnd = buffer.indexOf(0x0a, lineStart);
        if (lineEnd === -1 || lineEnd > filled) lineEnd = filled;
        const text = isApiRequestRecordBytes(buffer, lineStart, lineEnd)
          ? '' : buffer.toString('utf8', lineStart, lineEnd).trim();
        if (text) lines.push(text);
        lineStart = lineEnd + 1;
      }
      if (lines.length >= minLines || start === 0 || span >= maxBytes) return lines;
      span = Math.min(size, span * 2, maxBytes);
    }
  } finally {
    await handle.close();
  }
}

// Resume recovery needs raw tail records, not renderer blocks: origin,
// promptSource, and isMeta are exactly what distinguish a typed message from
// harness traffic. The tail window grows until it holds maxRecords complete
// lines, so one very long final message is never clipped by a byte window
// (up to TAIL_RECORDS_MAX_BYTES, which no single record has come near).
async function readTranscriptTailRecords(transcriptPath, { maxRecords = 128 } = {}) {
  const lines = await readTailLines(transcriptPath, { minLines: maxRecords, maxBytes: TAIL_RECORDS_MAX_BYTES });
  const records = [];
  for (let index = lines.length - 1; index >= 0 && records.length < maxRecords; index -= 1) {
    try { records.unshift(JSON.parse(lines[index])); } catch { /* incomplete or foreign line */ }
  }
  return records;
}

// Whether a session's last turn ended ('idle'), is waiting on a tool, or is
// mid-turn: the same lastSignal the full parse produced, read off the tail the
// way every tile prices its own working state off a MAX_INITIAL_BYTES tail.
async function readTranscriptLastSignal(transcriptPath, provider = 'claude') {
  return (await readTranscriptTailSignal(transcriptPath, provider)).lastSignal;
}

// The same tail, and what the Orch view asks of a batch worker beyond "has it
// stopped": how its last turn ended (the parser's codex turnEnd / turnError;
// claude headers leave them null) and, once it has stopped, its own final
// reply. Bounded exactly like readTranscriptLastSignal, so a worker rollout of
// hundreds of MB costs one tail window per changed poll, never a whole read.
const TAIL_RESULT_MAX = 2000;
// The final reply of the latest turn only. A turn that failed or was cut short
// has none, and the search never reaches back past the start of the turn.
function latestTurnReply(parser) {
  if (['error', 'aborted'].includes(parser.header.turnEnd)) return null;
  for (let index = parser.blocks.length - 1; index >= 0; index -= 1) {
    const block = parser.blocks[index];
    if (Number(block.key.slice(1)) < parser.codexTurnSeq) break;
    if (stepRows.isReply(block)) return block;
    if (block.kind === 'user' && !block.steer) break;
  }
  return null;
}
async function readTranscriptTailSignal(transcriptPath, provider = 'claude', contextDir, stop) {
  const lines = await readTailLines(transcriptPath, { minLines: TAIL_SIGNAL_MIN_LINES, maxBytes: TAIL_SIGNAL_MAX_BYTES });
  const parser = new TranscriptParser(provider);
  for (const line of lines) {
    try { parser.applyLine(JSON.parse(line)); } catch { /* skip partial records */ }
  }
  if (provider === 'gemini') parser.applyGeminiStop(stop === undefined ? await readGeminiStop(transcriptPath, contextDir) : stop, []);
  const { lastSignal } = parser.header;
  const reply = lastSignal === 'idle' ? latestTurnReply(parser) : null;
  return {
    lastSignal,
    turnEnd: parser.header.turnEnd ?? null,
    turnError: parser.header.turnError ?? null,
    resultText: reply ? String(reply.text).trim().slice(0, TAIL_RESULT_MAX) || null : null,
  };
}

// One tool_use -> one action row: verb + mono chip + optional right-hand pill,
// in the design's vocabulary. The chip shows the thing acted on; the full value
// rides in chipTitle for hover.
//
// Every name below was measured in the real stores (2026-10-24 survey of 45
// days of Claude transcripts, 20 days of codex rollouts and cursor agent
// transcripts). An unrecognized tool keeps its name in the tooltip and
// counts as another tool in the summary. On
// Windows every PowerShell call once read "ran 1 tool" while the CLI's own screen
// called it a shell command. When a CLI adds or renames a tool, add it here.
function actionForToolUse(block) {
  return facts.describe(drawAction(block), block.input);
}

function drawAction(block) {
  const name = String(block.name || 'Tool');
  // cursor's ApplyPatch passes the patch itself as its whole input.
  const raw = block.input;
  const input = raw && typeof raw === 'object' ? raw : {};
  // `path` and `contents` are cursor's spelling of the same two arguments
  // (Read{path}, Write{path,contents}); without them a cursor file action drew
  // a verb with no filename and "0 lines" beside it.
  const file = input.file_path || input.notebook_path || input.path || null;
  const mk = (verb, chip, extra = {}) => ({
    verb,
    chip: chip ? clip(chip, 64) : null,
    chipTitle: chip ? clip(chip, 400) : null,
    ...extra,
  });
  switch (name) {
    case 'Edit':
    case 'StrReplace': {
      // Several at once (Gemini): each has its own lines, which are put one after the other.
      const parts = Array.isArray(input.edits) ? input.edits : [input];
      const added = parts.flatMap((part) => linesOf(part.new_string));
      const removed = parts.flatMap((part) => linesOf(part.old_string));
      return mk('Edited', basename(file), {
        pill: { text: `+${counted(added.length)} −${counted(removed.length)}`, tone: 'ok' },
        diff: buildDiffPreview(removed, added),
      });
    }
    case 'Write': {
      const lines = countLines(input.content ?? input.contents);
      return mk('Wrote', basename(file), { pill: { text: `${counted(lines)} line${lines === 1 ? '' : 's'}`, tone: 'ok' } });
    }
    case 'NotebookEdit':
      return mk('Edited', basename(file));
    case 'apply_patch':
    case 'ApplyPatch':
      if (Array.isArray(input.files)) return patchedFilesAction(mk, input.files);
      return patchAction(mk, typeof raw === 'string' ? raw : (input.input ?? input.patch ?? input.command));
    case 'Read':
    case 'ReadFile':
      return mk('Read', basename(file), {
        cv: input.pages ? `p. ${input.pages}` : (input.offset ? `from :${input.offset}` : null),
      });
    case 'view_image':
      return mk('Viewed', basename(file));
    case 'Monitor':
      if (typeof input.command !== 'string') break;
      return commandAction(mk, input);
    case 'Bash':
    case 'bash':
    case 'PowerShell':
    case 'Shell':
    case 'exec_command':
      return commandAction(mk, input);
    case 'Grep':
    case 'rg':
      return mk('Searched', input.pattern, { cv: input.path ? basename(input.path) : null });
    case 'Glob':
      return mk('Globbed', input.pattern);
    case 'list_dir':
      return mk('Listed', basename(input.path) || input.path || null);
    case 'Task':
    case 'Agent':
      return mk('Delegated', input.description || input.subagent_type || 'subagent');
    case 'Workflow':
      return mk('Delegated', input.description || /\bname:\s*['"`]([^'"`]+)/.exec(input.script || '')?.[1] || 'workflow');
    case 'spawn_agent':
    case 'followup_task':
      return mk('Delegated', input.task_name || input.target || 'agent');
    case 'update_plan':
    case 'TodoWrite':
      return mk('Updated todos', null);
    // The CLI's todo list moved from TodoWrite to these (2026-10).
    case 'TaskCreate':
      return mk('Updated todos', input.subject || null);
    case 'TaskUpdate':
      return mk('Updated todos', [input.taskId ? `#${input.taskId}` : null, input.status].filter(Boolean).join(' ') || null);
    case 'TaskList':
    case 'TaskGet':
      return mk('Checked todos', null);
    case 'TaskStop':
    case 'KillShell':
      return mk('Stopped', input.task_id || input.shell_id ? `background task ${input.task_id || input.shell_id}` : 'background task');
    case 'TaskOutput':
    case 'BashOutput':
      return mk('Checked output', input.task_id || input.bash_id || null);
    case 'AwaitShell':
    case 'wait':
    case 'wait_agent':
      return mk('Waited', name === 'wait_agent' ? 'for agent' : 'for command output');
    case 'sleep':
      return mk('Waited', Number.isFinite(Number(input.duration_ms)) ? `${Math.round(Number(input.duration_ms) / 1000)}s` : null);
    case 'write_stdin':
      return input.chars ? mk('Typed', typedKeys(String(input.chars))) : mk('Waited', 'for command output');
    case 'SendMessage':
    case 'send_message':
      // codex encrypts its agent messages, so only the recipient is shown.
      return mk('Messaged', input.to || input.recipient || input.target || null, input.summary ? { chipTitle: clip(input.summary, 400) } : {});
    case 'StopAgents':
      return mk('Stopped', input.target);
    case 'ListAgents':
    case 'list_agents':
      return mk('Listed agents', null);
    case 'ToolSearch':
    case 'tool_search_tool':
      return mk('Loaded tools', input.query ? String(input.query).replace(/^select:/, '') : null);
    case 'ScheduleWakeup':
      if (input.stop) return mk('Stopped loop', null);
      return mk('Scheduled wakeup', Number.isFinite(Number(input.delaySeconds)) ? `in ${Math.max(1, Math.round(Number(input.delaySeconds) / 60))} min` : null,
        input.reason ? { chipTitle: clip(input.reason, 400) } : {});
    case 'CronCreate':
      return mk('Scheduled', input.cron || null);
    case 'CronDelete':
      return mk('Unscheduled', input.id || null);
    case 'CronList':
      return mk('Listed schedules', null);
    case 'SendUserFile': {
      const files = Array.isArray(input.files) ? input.files : [];
      return mk('Sent file', files.length ? `${basename(files[0])}${files.length > 1 ? ` +${files.length - 1} more` : ''}` : null);
    }
    case 'EnterWorktree':
      return mk('Entered worktree', basename(input.path || input.name || '') || null);
    case 'ExitWorktree':
      return mk('Left worktree', null);
    case 'ReportFindings':
      return mk('Reported findings', Array.isArray(input.findings) ? `${input.findings.length} found` : null);
    case 'SendFeedback':
      return mk('Drafted feedback', input.title || null);
    case 'WebFetch':
      return mk('Fetched', hostOf(input.url));
    case 'WebSearch':
      return mk('Searched web', input.query);
    case 'web__run':
    case 'run': {
      const query = Array.isArray(input.search_query) ? input.search_query[0]?.q : null;
      if (query) return mk('Searched web', query);
      const open = Array.isArray(input.open) ? input.open[0]?.ref_id : null;
      if (open) return mk('Fetched', hostOf(open));
      break;
    }
    case 'clock__curr_time':
      return mk('Checked the time', null);
    case 'Skill':
      return mk('Skill', input.skill || input.command);
    case 'AskUserQuestion':
      return mk('Asked', firstQuestion(input));
    case 'request_user_input':
    case 'request_user_input_async':
      return mk('Asked', clip(input.questions?.[0]?.question || input.questions?.[0]?.title || '', 80) || null);
    case 'ExitPlanMode':
      return mk('Proposed plan', null);
    case 'EnterPlanMode':
      return mk('Entered plan mode', null);
    case 'generate_image':
      return mk('Made picture', input.description);
    case 'CallDynamicTool':
      // cursor's wrapper around a tool it loaded on demand.
      if (input.toolName) return actionForToolUse({ name: input.toolName, input: input.arguments || {} });
      break;
    default:
      break;
  }
  const mcp = name.match(/^mcp__(.+?)__(.+)$/);
  if (mcp) return mk(prettyToolName(mcp[2]), null, { toolName: name, cv: mcp[1].replace(/^claude_ai_/, '') });
  return mk(prettyToolName(name), primaryInputValue(input), { toolName: name });
}

// Antigravity's tool calls ({ name, args }) in the shape actionForToolUse already
// draws, so a Gemini window's rows use the SAME verbs as every other provider's.
// Names seen in real transcripts: read_file, write_file, run_command,
// manage_task, send_message, invoke_subagent. The rest are the names agy's own
// hooks page lists for its other tools. A Path can arrive wrapped in an extra
// pair of quotes ('"C:\\dev\\x"'), so they are stripped. An unknown tool keeps
// its own name, drawn as a plain row.
function geminiToolUse(call) {
  const name = String(call?.name || 'Tool');
  const args = call?.args && typeof call.args === 'object' ? call.args : {};
  const text = (value) => (typeof value === 'string' ? value.replace(/^"+|"+$/g, '') : null);
  const file = geminiFile(args);
  switch (name) {
    case 'read_file':
    case 'view_file': {
      const start = Number(args.StartLine);
      return { name: 'Read', input: { file_path: file, ...(Number.isFinite(start) && start > 1 ? { offset: start } : {}) } };
    }
    case 'write_file':
    case 'write_to_file':
      return { name: 'Write', input: { file_path: file, content: args.Content ?? args.CodeContent, created: false } };
    // Target and Replacement since agy renamed them (every one of 915 edits in 39 real conversations, 2026-12-31; the
    // rows had read "+0 −0" with an empty preview), or a list of them under Edits. The names before stay for old files.
    case 'edit_file':
    case 'replace_file_content':
    case 'multi_replace_file_content': {
      return { name: 'Edit', input: { file_path: file, edits: geminiEdits(args) } };
    }
    case 'run_command':
      return { name: 'Bash', input: { command: args.CommandLine ?? args.command, description: args.toolSummary } };
    case 'list_dir':
      return { name: 'list_dir', input: { path: text(args.DirectoryPath ?? args.Path) } };
    case 'find_by_name':
      return { name: 'Glob', input: { pattern: args.Pattern } };
    case 'grep_search':
      return { name: 'Grep', input: { pattern: args.Query, path: text(args.SearchPath) } };
    case 'search_web':
      return { name: 'WebSearch', input: { query: args.query ?? args.Query } };
    case 'read_url_content':
      return { name: 'WebFetch', input: { url: args.Url } };
    case 'manage_task': {
      const action = String(args.Action || '').toLowerCase();
      return action === 'kill'
        ? { name: 'TaskStop', input: { task_id: args.TaskId } }
        : { name: 'TaskOutput', input: { task_id: args.TaskId } };
    }
    case 'invoke_subagent': {
      return { name: 'Agent', input: { description: rolesOf(args).join(', ') } };
    }
    case 'send_message':
      return { name: 'send_message', input: { recipient: args.Recipient } };
    case 'manage_subagents': {
      const action = String(args.Action || '').toLowerCase();
      if (action === 'kill_all') return { name: 'StopAgents', input: { target: 'all agents' } };
      if (action === 'kill') return { name: 'StopAgents', input: { target: args.ConversationIds?.join?.(', ') || 'agent' } };
      return { name: 'list_agents', input: {} };
    }
    case 'schedule':
      return args.CronExpression
        ? { name: 'CronCreate', input: { cron: args.CronExpression } }
        : { name: 'ScheduleWakeup', input: { delaySeconds: args.DurationSeconds, reason: args.Prompt } };
    case 'ask_permission':
      return { name: 'request_user_input_async', input: { questions: [{ question: args.Reason || args.Target }] } };
    case 'ask_question':
      return { name: 'request_user_input', input: { questions: Array.isArray(args.questions) ? args.questions : [] } };
    case 'exit_plan_mode':
      return { name: 'ExitPlanMode', input: { plan: args.plan } };
    case 'enter_plan_mode':
      return { name: 'EnterPlanMode', input: {} };
    case 'call_mcp_tool':
      return { name: `mcp__${args.ServerName || 'server'}__${args.ToolName || 'tool'}`, input: args.Arguments && typeof args.Arguments === 'object' ? args.Arguments : {} };
    case 'generate_image':
      return { name, input: { description: args.ImageName || args.Prompt } };
    default:
      return { name, input: args };
  }
}

// A shell command row. Claude writes a plain-English description on almost
// every call; the CLI shows it while the command runs, so Harbor does too:
// `said` is the finished row ("Installed py-spy into C:\tools"), `saying` the
// working line ("Installing py-spy into C:\tools…"). The command stays as the
// chip. A description that does not open with a known verb is shown as written.
function commandAction(mk, input) {
  const described = typeof input.description === 'string' ? input.description.replace(/\s+/g, ' ').trim() : '';
  const extra = { cv: null };
  if (described) {
    extra.said = clip(pastTense(described) || described, 200);
    extra.saying = clip(progressive(described) || described, 200);
  }
  return mk('Ran', input.command, extra);
}

// codex's apply_patch and cursor's ApplyPatch carry one patch in the
// `*** Begin Patch` format; the row names the file(s) and counts the lines.
function patchAction(mk, patch) {
  return patchedFilesAction(mk, patchedFiles(patch));
}

function patchedFiles(patch) {
  const files = [];
  for (const line of String(patch || '').split('\n')) {
    const header = /^\*\*\* (Update|Add|Delete) File: (.+?)\s*$/.exec(line);
    const move = /^\*\*\* Move to: (.+?)\s*$/.exec(line);
    if (header) files.push({ op: header[1].toLowerCase(), path: header[2], to: null, ...changedLines([]) });
    else if (move && files.length) files.at(-1).to = move[1];
    else if (files.length && !line.startsWith('***')) countChangedLine(files.at(-1), line);
  }
  return files;
}

// Counts every changed line and keeps the first few for the preview.
function changedLines(lines) {
  const counts = { added: 0, removed: 0, lines: [] };
  for (const line of lines) countChangedLine(counts, line);
  return counts;
}
function countChangedLine(counts, line) {
  const t = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : null;
  if (!t) return;
  counts[t === 'add' ? 'added' : 'removed'] += 1;
  if (counts.lines.length < MAX_DIFF_LINES) counts.lines.push({ t, s: clip(line.slice(1).replace(/\r$/, ''), 160) });
}

function patchedFilesAction(mk, files) {
  if (!files.length) return mk('Edited', null);
  const added = files.reduce((n, file) => n + file.added, 0);
  const removed = files.reduce((n, file) => n + file.removed, 0);
  const only = (op) => files.every((file) => file.op === op);
  const moved = !added && !removed && files.every((file) => file.to);
  const diff = [];
  let shown = 0;
  for (const file of files) {
    if (files.length > 1 && file.lines.length && shown < MAX_DIFF_LINES) diff.push({ t: 'ctx', s: basename(file.to || file.path) });
    for (const line of file.lines.slice(0, MAX_DIFF_LINES - shown)) { diff.push(line); shown += 1; }
  }
  if (added + removed > shown) diff.push({ t: 'ctx', s: `… ${added + removed - shown} more` });
  const chip = `${basename(files[0].to || files[0].path)}${files.length > 1 ? ` +${files.length - 1} more` : ''}`;
  return mk(moved ? 'Renamed' : only('add') ? 'Wrote' : only('delete') ? 'Deleted' : 'Edited', chip, {
    changes: files.map((file) => ({ path: file.to || file.path, created: file.op === 'add' })),
    chipTitle: clip(files.map((file) => (file.to ? `${file.path} → ${file.to}` : file.path)).join('\n'), 400),
    ...(moved ? {} : { pill: { text: `+${added} −${removed}`, tone: 'ok' } }),
    ...(diff.length ? { diff } : {}),
  });
}

// What Codex says a patch changed: its FileChange item, one entry per file.
function codexChangedFiles(changes) {
  return Object.entries(changes && typeof changes === 'object' ? changes : {}).map(([file, change]) => {
    const text = String(change?.unified_diff ?? change?.content ?? '');
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    const sign = { add: '+', delete: '-' }[change?.type] || '';
    return { op: change?.type || 'update', path: file, to: change?.move_path || null, ...changedLines(sign ? lines.map((line) => sign + line) : lines) };
  }).sort((a, b) => (a.path < b.path ? -1 : 1));
}
const patchedNames = (files) => files.map((file) => basename(file.path)).sort().join('\n');

// What codex typed into a running command: a lone control key reads as the key
// ("Ctrl+C"), anything else as the quoted text.
function typedKeys(chars) {
  const code = chars.length === 1 ? chars.charCodeAt(0) : -1;
  if (code >= 1 && code <= 26) return `Ctrl+${String.fromCharCode(64 + code)}`;
  return JSON.stringify(chars);
}

// The diff Claude Code actually applied, from an Edit/Write/MultiEdit
// result's toolUseResult.structuredPatch (hunks of '+'/'-'/' ' lines). The
// call's own counts are only a guess: an Edit counts every line of
// old_string/new_string, context included (5 lines with one changed read
// +5 -5), and a Write over an existing file read +N -0. A Write that CREATES
// a file carries an empty patch and keeps the call's count (all of it is new).
function patchCounts(structuredPatch) {
  if (!Array.isArray(structuredPatch) || !structuredPatch.length) return null;
  let added = 0;
  let removed = 0;
  for (const hunk of structuredPatch) {
    for (const line of Array.isArray(hunk?.lines) ? hunk.lines : []) {
      if (typeof line !== 'string') continue;
      if (line.startsWith('+')) added += 1;
      else if (line.startsWith('-')) removed += 1;
    }
  }
  return { added, removed };
}

// The same patch as a diff preview: only its changed lines, the way
// buildDiffPreview leaves context out, so the preview agrees with the counts.
function patchPreview(structuredPatch) {
  const lines = [];
  let total = 0;
  for (const hunk of structuredPatch) {
    for (const line of Array.isArray(hunk?.lines) ? hunk.lines : []) {
      if (typeof line !== 'string' || !(line.startsWith('+') || line.startsWith('-'))) continue;
      total += 1;
      if (lines.length < MAX_DIFF_LINES) lines.push({ t: line.startsWith('+') ? 'add' : 'del', s: clip(line.slice(1), 160) });
    }
  }
  if (total > lines.length) lines.push({ t: 'ctx', s: `… ${total - lines.length} more lines` });
  return lines.length ? lines : null;
}

// A result's own patch corrects the row: { added, removed, preview }, or null.
function patchOf(toolUseResult) {
  const structured = toolUseResult && typeof toolUseResult === 'object' ? toolUseResult.structuredPatch : null;
  const counts = patchCounts(structured);
  return counts && { ...counts, preview: patchPreview(structured) };
}
function applyPatchToRow(action, toolUseResult) {
  if (action.verb !== 'Edited' && !(action.verb === 'Wrote' && toolUseResult?.type === 'update')) return;
  const patch = patchOf(toolUseResult);
  if (!patch) return;
  action.pill = { text: `+${patch.added} −${patch.removed}`, tone: 'ok' };
  if (patch.preview) action.diff = patch.preview;
}

function prettyToolName(name) {
  return String(name).replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim();
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return clip(url, 48); }
}

function firstQuestion(input) {
  const q = input?.questions?.[0]?.question;
  return q ? clip(q, 80) : null;
}

// Codex writes a custom_tool_call's input as the JavaScript it is about to run
// rather than as JSON: `const r = await tools.exec_command({"cmd":"npm test"})`.
// Taken literally that made EVERY codex tool row in Harbor read
// `Exec  const r = await tools.exec_command({"cmd":"npm te…`, which is the
// snippet and not the command; `exec` is the transport, `exec_command` is the
// tool and `cmd` is its argument. A survey of the real store found exactly two
// tool names in use (`exec` this shape, and `wait` as plain JSON), so this is
// the shape of nearly every action row a codex session has. Pulling the inner
// call back out gives the row a codex user would recognise (`Ran  npm test`),
// and anything that does not match falls through to the JSON path unchanged.
//
// Codex now writes the snippet as ordinary JavaScript, not JSON inside a call:
// bare keys (`{cmd:"ls"}`), a string argument (`tools.apply_patch("*** Begin
// Patch...")`), and several calls in one cell (poll the last command, then run
// the next). JSON.parse refused all of it, so 21,028 of the 24,289 codex rows
// in the week to 2026-10-24 read `Exec  text(await tools.exec_command({cmd:...`
// again. readJsLiteral reads exactly the literal syntax codex writes, and the
// row names the call that does the work rather than the poll before it.
const CODEX_CALL_RE = /\btools\.([A-Za-z_]\w*)\s*\(/g;
const CODEX_POLL = (call) => call.name === 'wait' || call.name === 'sleep' || call.name === 'clock__curr_time'
  || (call.name === 'write_stdin' && !call.input.chars);

function codexToolSnippet(source) {
  const text = String(source);
  const calls = [];
  for (const match of text.matchAll(CODEX_CALL_RE)) {
    const read = readJsLiteral(text, match.index + match[0].length);
    if (!read) continue;
    const arg = read.value;
    if (arg && typeof arg === 'object' && !Array.isArray(arg)) calls.push({ name: match[1], input: arg });
    else if (typeof arg === 'string') calls.push({ name: match[1], input: { input: arg } });
  }
  if (!calls.length) return null;
  return calls.find((call) => !CODEX_POLL(call)) || calls[0];
}

// One JavaScript literal at text[start]: an object (bare or quoted keys), an
// array, a string in any of the three quotes, a number, or true/false/null.
// Anything else (a variable, an expression) is kept as its source text, so a
// path built as `...${size}.png` still names its file. Null when unreadable.
function readJsLiteral(text, start) {
  let i = start;
  const skip = () => { while (i < text.length && /\s/.test(text[i])) i += 1; };
  const fail = () => { throw new Error('not a literal'); };
  // A part that is not literal (`${size}`, `+ n +`) reads as "*", so a loop
  // over screenshots still names its files: "Viewed *.png".
  const string = () => {
    const quote = text[i];
    i += 1;
    let out = '';
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\') {
        const next = text[i + 1];
        const hex = next === 'u' ? /^u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/.exec(text.slice(i + 1, i + 12))
          : next === 'x' ? /^x([0-9a-fA-F]{2})/.exec(text.slice(i + 1, i + 4)) : null;
        if (hex) {
          out += String.fromCodePoint(parseInt(hex[1] || hex[2], 16));
          i += 1 + hex[0].length;
        } else {
          out += ({ n: '\n', t: '\t', r: '\r', 0: '\0' })[next] ?? next ?? '';
          i += 2;
        }
      } else if (ch === quote) {
        i += 1;
        return out;
      } else if (quote === '`' && ch === '$' && text[i + 1] === '{') {
        const close = text.indexOf('}', i);
        if (close < 0) return fail();
        out += '*';
        i = close + 1;
      } else {
        out += ch;
        i += 1;
      }
    }
    return fail();
  };
  const joined = () => {
    let out = string();
    for (;;) {
      const from = i;
      skip();
      if (text[i] !== '+') { i = from; return out; }
      i += 1;
      skip();
      if (text[i] === '"' || text[i] === "'" || text[i] === '`') out += string();
      else {
        const id = /^[A-Za-z_$][\w$.]*/.exec(text.slice(i, i + 200));
        if (!id) return fail();
        out += '*';
        i += id[0].length;
      }
    }
  };
  const bare = () => {
    const from = i;
    let depth = 0;
    let quote = null;
    while (i < text.length) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === '`') quote = ch;
      else if ('([{'.includes(ch)) depth += 1;
      else if (')]}'.includes(ch)) { if (depth === 0) break; depth -= 1; }
      else if (ch === ',' && depth === 0) break;
      i += 1;
    }
    const raw = text.slice(from, i).trim();
    if (!raw) return fail();
    if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
    if (raw === 'true' || raw === 'false') return raw === 'true';
    if (raw === 'null' || raw === 'undefined') return null;
    return raw;
  };
  const value = () => {
    skip();
    const ch = text[i];
    if (ch === '{') {
      i += 1;
      const object = {};
      for (;;) {
        skip();
        if (text[i] === '}') { i += 1; return object; }
        let key;
        if (text[i] === '"' || text[i] === "'") key = string();
        else {
          const id = /^[A-Za-z_$][\w$]*/.exec(text.slice(i, i + 200));
          if (!id) return fail();
          key = id[0];
          i += key.length;
        }
        skip();
        if (text[i] === ':') { i += 1; object[key] = value(); }
        else object[key] = key; // shorthand {path}
        skip();
        if (text[i] === ',') i += 1;
        else if (text[i] !== '}') return fail();
      }
    }
    if (ch === '[') {
      i += 1;
      const array = [];
      for (;;) {
        skip();
        if (text[i] === ']') { i += 1; return array; }
        array.push(value());
        skip();
        if (text[i] === ',') i += 1;
        else if (text[i] !== ']') return fail();
      }
    }
    if (ch === '"' || ch === "'" || ch === '`') return joined();
    return bare();
  };
  try {
    const result = value();
    return { value: result, end: i };
  } catch {
    return null;
  }
}

// Whether a tool call failed, by what Codex itself writes ahead of the output:
// "Script failed", an older "Process exited with code 1", "Exit code: 1" ahead of its
// "Wall time", or the exit code of the oldest JSON form. Never by what the command printed: a log with the word
// "error" in it, or a program's own "exit_code": 1, is not a failure.
const codexOutputText = (output) => (Array.isArray(output) ? output.map((part) => part?.text || '').join('\n') : String(output ?? ''));
const codexOutputRunning = (output) => /^Script running\b/.test(codexOutputText(output));
function codexOutputFailed(output) {
  const text = codexOutputText(output);
  if (text.startsWith('{')) {
    try { const code = JSON.parse(text)?.metadata?.exit_code; if (Number.isInteger(code)) return code !== 0; } catch { /* not that form */ }
  }
  const frame = text.slice(0, 2000).split(/^Output:/m)[0];
  return /^Script failed\b/.test(frame) || /^Exit code: -?[1-9]/.test(frame) || /^Process exited with code -?[1-9]/m.test(frame);
}

function primaryInputValue(input) {
  if (!input || typeof input !== 'object') return null;
  for (const key of ['file_path', 'path', 'command', 'query', 'pattern', 'url', 'description', 'prompt']) {
    if (typeof input[key] === 'string' && input[key]) return clip(input[key], 64);
  }
  return null;
}

// A compact diff preview for Edit blocks: a few removed lines then a few added
// lines, enough to see the shape of the change without opening anything.
function buildDiffPreview(oldString, newString) {
  const removed = Array.isArray(oldString) ? oldString : linesOf(oldString);
  const added = Array.isArray(newString) ? newString : linesOf(newString);
  if (removed.length + added.length > MAX_DIFF_LINES * 4) return null;
  const lines = [];
  for (const line of removed.slice(0, MAX_DIFF_LINES / 2)) lines.push({ t: 'del', s: clip(line, 160) });
  if (removed.length > MAX_DIFF_LINES / 2) lines.push({ t: 'ctx', s: `… ${removed.length - MAX_DIFF_LINES / 2} more removed` });
  for (const line of added.slice(0, MAX_DIFF_LINES / 2)) lines.push({ t: 'add', s: clip(line, 160) });
  if (added.length > MAX_DIFF_LINES / 2) lines.push({ t: 'ctx', s: `… ${added.length - MAX_DIFF_LINES / 2} more added` });
  return lines.length ? lines : null;
}

// User-message text arrives with harness framing that must never render as
// conversation: the transcript stores plenty of user-ROLE events nobody typed
// (task notifications, system-notification frames, hook output, command
// stdout). Only genuinely human text may become a user bubble; anything
// harness-injected rendering as "you said this" is a lie (live-caught).
// Normalize a queued message's text so an enqueue and its paired queued_command
// (which carry the same text) match despite whitespace differences.
//
// A message from another session is keyed WITHOUT the attributes of its opening
// tag (2026-11-06, a count of 20 queued that could not be right). Claude 2.1.316
// writes the enqueue of a relayed message with a `hop-chain="..."` attribute and
// the `remove` that takes it mid-turn without one (154 such enqueues in three
// days, no remove carrying it), so the exact key never paired them and every
// message another session sent while Claude worked stayed "waiting" for good:
// 121 phantom entries across 40 sessions, 20 in Pat's dispatcher window. Two
// equal bodies from different senders sharing a key is harmless: either one
// settles.
const PEER_OPEN_TAG = /<cross-session-message\b[^>]*>/g;
function normalizeQueuedKey(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().replace(/^<cross-session-message\b[^>]*>/, '<cross-session-message>');
}
// The same normalization over a whole record that may wrap the message
// ("Another Claude session sent a message:\n<cross-session-message ...>...").
function queueHaystack(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().replace(PEER_OPEN_TAG, '<cross-session-message>');
}
// Claude takes its queue by priority, then age (the CLI's dequeue walks the
// queue for the lowest of now/next/later, oldest first within it). A typed or
// relayed message is `next`; a background-task notification is `later` unless
// its sender says otherwise, which the record does not show, so a notification
// is ranked `later` here and a wrong guess is corrected from the record Claude
// writes next (reconcileDequeues).
const QUEUE_RANK = { now: 0, next: 1, later: 2 };
const RECENT_DEQUEUE_MS = 60_000;
function queuePriority(content) {
  return /^\s*<task-notification>/.test(String(content ?? '')) ? 'later' : 'next';
}
function turnIndexOf(obj) {
  const index = obj?.turnPosition?.turnIndex;
  return Number.isInteger(index) ? index : null;
}

// A message another Claude session sent (cross-session messaging) is written
// as a queued user message, wrapped in <cross-session-message ...>. It renders
// as a bubble like any other, but Pat did not type it, so it carries `peer` and
// gets none of the trim protection his own turns get (see push()).
function isPeerMessage(raw) {
  return /^<cross-session-message[\s>]/.test(String(raw ?? '').trim()) || Boolean(typedSenderParts(raw));
}

// A message another session TYPED into this one (2026-11-02, one drawn unlike
// the other peer messages). Sessions on different plans, and every
// message between Claude and Codex, go through C:\tools\harbor-peek\type.cjs,
// which types into the pane the way Pat would, so the transcript held a plain
// user message and the window drew it as his. The typer now opens each message
// with one plain line, "[from: <sender>]", which the receiving agent reads too;
// that line is the sender and the rest is the message.
const TYPED_SENDER_RE = /^\[from: ([^\]\r\n]{1,120})\][ \t]*(?:\r?\n[ \t]*)?/;
// The header's queue for messages known by their words alone: the count, who sent them, and what the window draws.
function queueOfMessages(messages) {
  const items = messages.map((message, i) => {
    const peer = typedSenderParts(message.text);
    return { key: `waiting:${message.ts}:${i}`, text: dropSentFrom(peer ? peer.body : message.text), ts: message.ts ? new Date(message.ts).toISOString() : null, ...(peer ? { peer: true, peerFrom: peer.from } : {}) };
  });
  const peers = items.filter((item) => item.peer).length;
  return { waiting: items.length, from: { you: items.length - peers, peer: peers }, oldestTs: items[0].ts, items };
}

function typedSenderParts(raw) {
  const text = String(raw ?? '').trim();
  const match = text.match(TYPED_SENDER_RE);
  if (!match) return null;
  const body = text.slice(match[0].length).trim();
  return body ? { from: match[1].trim(), body } : null;
}

// The sender's name and the message, out of the wrapper (2026-11-01, messages
// between sessions were hard to read). Every peer bubble used to read
// `<cross-session-message from="uds:\\.\pipe\LOCAL\cc-msg-…" from-name="…"
// from-mode="prompting">` before a word of the message, so a window full of
// session traffic was mostly pipe names. The name is the session's own label
// (from-name); the message is drawn as any other.
function peerMessageParts(raw) {
  const match = String(raw ?? '').trim().match(/^<cross-session-message\b([^>]*)>([\s\S]*?)<\/cross-session-message>$/);
  if (!match) return typedSenderParts(raw);
  const from = match[1].match(/\bfrom-name="([^"]*)"/)?.[1]?.trim() || null;
  return { from, body: match[2].trim() };
}

function userTextFor(raw) {
  const text = dropSentFrom(raw).trim();
  if (!text) return null;
  const peer = peerMessageParts(text);
  if (peer) {
    // Another session's words are drawn as written (Sol's review, 2026-11-18):
    // read as typed input, a body opening with a command or caveat tag became a
    // command chip or vanished. Two layers are still undone: Claude stores the
    // wrapper's own closing tag inside a body as "<\/cross-session-message"
    // (shared/peer-inbox.cjs), and a message Harbor typed into a pane comes back
    // in the CLI's <pasted_content> pair.
    const body = peer.body
      .replace(/<\\\/(?=cross-session-message)/gi, '</')
      .replace(/<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content(?: id="\1")?>\n?/g, '$2')
      .trim();
    return body ? { text: clipProse(body), command: false, peerFrom: peer.from } : null;
  }
  if (text.startsWith('<local-command-caveat>')) return null;
  if (text.startsWith('<local-command-stdout>')) return null;
  // Background-task events and their system-notification framing are
  // harness plumbing, never typed input.
  if (text.startsWith('[SYSTEM NOTIFICATION')) return null;
  const cmd = text.match(/<command-name>([^<]*)<\/command-name>/);
  if (cmd) {
    const args = text.match(/<command-args>([^<]*)<\/command-args>/);
    const label = `${cmd[1].trim()}${args && args[1].trim() ? ` ${args[1].trim()}` : ''}`.trim();
    return label ? { text: label, command: true } : null;
  }
  if (text.startsWith('[Request interrupted')) return { text: 'Interrupted', command: true };
  // Strip every harness-injected wrapper; if nothing human remains, it was
  // never a message.
  //
  // <pasted_content> is the one wrapper whose INSIDE is human (2026-09-20: a sent bubble
  // showed a "pasted content id" nobody had typed). Claude Code 2.1.27x
  // records a large paste as <pasted_content id="9d3b"> ... </pasted_content id="9d3b">,
  // the closing tag carrying the id too, and Harbor sends every message as a bracketed
  // paste, so his own words came back wearing the CLI's markup. Keep the words, drop the
  // tags. Only a real PAIR is unwrapped, so prose that merely names the tag is untouched.
  const stripped = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/g, '')
    .replace(/<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content(?: id="\1")?>\n?/g, '$2')
    .trim();
  if (!stripped) return null;
  return { text: clipProse(stripped), command: false };
}

// The auto-compact continuation is a user-ROLE event carrying the context
// summary; rendering it as a typed bubble reads as "I sent that". It marks a
// settled discontinuity instead.
function isCompactContinuation(obj, text) {
  if (obj.isCompactSummary) return true;
  return /^This session is being continued from a previous conversation/.test(String(text ?? '').trim());
}

// A base64 image part becomes a reference to the shared image store (see
// image-store.js): { mediaType, id, size }. Windows load the bytes on demand.
//
// IMAGES OF BLOCKS THAT ARE TRIMMED RIGHT AWAY ARE NEVER STORED (2026-11-06,
// perf lane B1). The skipped-prefix scan, the paging chunks (up to 64 MB) and
// their throwaway parsers parse every image line of a file, and only the newest
// few survive the trim that follows. Parsing inside `withDeferredImages` makes
// imageFromPart answer a reference with no id yet and keep the base64 on the
// reference itself (a non-enumerable symbol, invisible to spread, JSON and
// structured clone); the caller then commitImageRef()s exactly the references
// of the blocks it keeps. A reference that is never committed is garbage with
// its block, and its bytes were never hashed, decoded or put in the store.
// Live parsing (readNew, the opening block) stays eager: nearly everything it
// parses survives, and a yield between parse and emit must never expose an id
// the store cannot serve.
const PENDING_IMAGE = Symbol('pending-image');
let deferImages = false;

function imageFromPart(part) {
  if (!part || part.type !== 'image') return null;
  const src = part.source;
  if (!src || src.type !== 'base64' || !src.media_type || !src.data) return null;
  if (deferImages) {
    const data = String(src.data);
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    const ref = { mediaType: src.media_type, id: null, size: Math.max(0, Math.floor(data.length * 3 / 4) - padding) };
    Object.defineProperty(ref, PENDING_IMAGE, { value: { mediaType: src.media_type, data }, writable: true, configurable: true });
    return ref;
  }
  const { id, size } = imageStore.put(src.media_type, src.data);
  return { mediaType: src.media_type, id, size };
}

// applyLine with image storing deferred. applyLine is synchronous, so a flag
// around the call cannot leak into any other parse.
function applyLineDeferred(parser, obj) {
  const previous = deferImages;
  deferImages = true;
  try { return parser.applyLine(obj); } finally { deferImages = previous; }
}

// Put a deferred reference's bytes in the store and give it its real id and
// size. True when the reference is now servable.
function commitImageRef(ref) {
  if (!ref) return false;
  if (ref.id) return true;
  const pending = ref[PENDING_IMAGE];
  if (!pending) return false;
  const { id, size } = imageStore.put(pending.mediaType, pending.data);
  ref.id = id;
  ref.size = size;
  ref[PENDING_IMAGE] = null;
  return true;
}

function commitBlockImages(block) {
  if (block?.images?.length) for (const ref of block.images) commitImageRef(ref);
}

// Drop a deferred reference's bytes without storing them (its block fell out of
// what a seed can use). It stays id-less, which readers treat as "not servable".
function releaseImageRef(ref) {
  if (ref && !ref.id) ref[PENDING_IMAGE] = null;
}

function imagesFromContent(content) {
  if (!Array.isArray(content)) return [];
  const images = [];
  for (const part of content) {
    const img = imageFromPart(part);
    if (img) images.push(img);
  }
  return images;
}

// The pictures a Codex message names, as a block's own fields. One Harbor cannot
// show (a network path, another kind of file) leaves the message as it was.
function codexPictures(parts) {
  const images = (Array.isArray(parts) ? parts : []).map((part) => localImageRef(typeof part === 'string' ? part : part?.path)).filter(Boolean);
  return images.length ? { images } : {};
}

function attachImages(block, images) {
  if (!images.length) return block;
  block.images = (block.images || []).concat(images);
  return block;
}

// Verbs are past tense in action rows ("Edited x") but present in the working
// shimmer ("Editing x…").
const PRESENT_TENSE = {
  Ran: 'Running',
  Edited: 'Editing',
  Wrote: 'Writing',
  Deleted: 'Deleting',
  Renamed: 'Renaming',
  Read: 'Reading',
  Searched: 'Searching',
  Globbed: 'Globbing',
  Listed: 'Listing',
  Delegated: 'Delegating',
  Fetched: 'Fetching',
  'Searched web': 'Searching the web',
  'Updated todos': 'Updating todos',
  Asked: 'Asking',
  Skill: 'Running skill',
  Viewed: 'Viewing',
  'Checked todos': 'Checking todos',
  Stopped: 'Stopping',
  'Checked output': 'Checking output',
  Waited: 'Waiting',
  Typed: 'Typing',
  Messaged: 'Messaging',
  'Listed agents': 'Listing agents',
  'Loaded tools': 'Loading tools',
  'Stopped loop': 'Stopping loop',
  'Scheduled wakeup': 'Scheduling wakeup',
  Scheduled: 'Scheduling',
  Unscheduled: 'Unscheduling',
  'Listed schedules': 'Listing schedules',
  'Sent file': 'Sending file',
  'Entered worktree': 'Entering worktree',
  'Left worktree': 'Leaving worktree',
  'Reported findings': 'Reporting findings',
  'Drafted feedback': 'Drafting feedback',
  'Checked the time': 'Checking the time',
  'Proposed plan': 'Proposing plan',
  'Entered plan mode': 'Entering plan mode',
};

// A queued message is displayed where it was written. Search indexes
// its completed record. Keep the second position with that same block.
const deliveredAt = new WeakMap();

class TranscriptParser {
  constructor(provider = 'claude', seedModel = null, { keepSenderLine = false, deliveriesOnly = false } = {}) {
    this.provider = provider;
    this.keepSenderLine = keepSenderLine;
    this.deliveriesOnly = deliveriesOnly;
    this.blocks = [];
    this.counts = { messages: 0, steps: 0, thoughts: 0, notes: 0 };
    this.runs = new Map();
    this.runFor = new Map();
    this.currentRun = null;
    this.life = (parserLives += 1); // row numbers start over with each reading of a file
    this.places = new Map(); // row number -> where its record starts in the file
    this.missing = null; // { seq, offset } of the newest row this window lost
    this.pendingTools = new Map(); // tool_use id -> action block
    // Gemini: the step that will answer each call -> { toolId, role }; answers that stood ahead of their call; background
    // commands by that step; and what each helper agent was called.
    this.geminiCalls = new Map();
    this.geminiEarly = new Map();
    this.geminiBackground = new Map();
    this.geminiHelpers = new Map();
    this.geminiOutput = 0;
    this.geminiPrompts = [];
    this.geminiOmitted = [];
    this.turnCards = null; // the opt-in per-turn cards (turn-cards.js), set by the provider
    this.delegations = new Map(); // Agent/Task tool_use id -> its action block (subagent progress)
    // Codex code mode: command text -> the action rows that name it and have
    // not yet seen its CommandExecution. See applyCodexLine.
    this.codexNamed = new Map();
    this.codexPatchRows = []; // edit rows whose change Codex has not reported yet
    this.codexUnnamed = null; // the running cell's row, when its script named no work: { row, raw }
    this.codexCodeMode = false;
    // Codex task bookkeeping: whether one is under way, whether its prompt is
    // still to come, whether this parse has seen one start at all, and since when
    // (a parse that begins mid-task knows only its own first record).
    this.codexTaskOpen = false;
    this.codexPromptExpected = false;
    this.codexSawTaskStart = false;
    this.codexTaskSinceMs = null;
    // Codex token accounting (see noteCodexTokenCount): the context window the
    // rollout last reported, and the thread's running output-token total, which
    // a task's own output is measured against.
    this.codexWindow = null;
    this.codexTotalOutput = null;
    // The task in flight: the user prompt that opened it and the output tokens
    // each API message spent on it. See noteTurnUsage.
    this.turn = null;
    // The live AskUserQuestion used to be tracked here as well, for the
    // in-window question card. It is not any more: a value produced as a side
    // effect of this tail is only as current as the last read that landed, and
    // that is exactly how it failed Pat on 2026-07-27 (his window was thirteen
    // minutes behind the question the card was showing). The card reads the
    // transcript FILE on demand instead; see providers/pending-ask.js. There is
    // deliberately no second copy of that state here to drift from it.
    this.queuedByText = new Map(); // normalized text -> queued user block (to attach its images)
    this.dequeuedUser = null;
    this.imageChanges = new Set();
    // Messages waiting in Claude's own queue (see the queue-operation branch of
    // applyLine): { key, ts, from: 'you' | 'peer' | 'task', priority, block },
    // oldest first.
    this.queuePending = [];
    this.guessedEntry = null; // the wordless entry a typed pick-up was credited with, until its record gives the time
    this.takenTs = null; // when the last mid-turn pick-up happened
    this.wordless = null; // excerpts only: do this log's messages between sessions wait without their words?
    this.peerKeys = new Set(); // excerpts only: the ones drawn
    // Entries the last content-less dequeues were credited with, until the
    // record that opens the next turn says which messages Claude really took.
    this.recentDequeues = [];
    this.header = {
      model: seedModel && seedModel !== 'default' ? modelDisplay(seedModel) : null,
      effort: null,
      contextTokens: null,
      contextPct: null,
      lastEventTs: null,
      lastSignal: null, // 'user-turn' | 'tool-pending' | 'idle'
      // Prompt-cache facts for the cache chip, straight from the assistant
      // records' own usage (the cache_creation TTL breakdown the API writes).
      // Facts only; the warm/expired verdict is derived at render time in
      // renderer/stage/cache-freshness.cjs, because warmth expires with no
      // transcript event.
      cacheTtlMs: null,
      cacheTouchedMs: null,
    };
    this.seq = 0;
    this.codexTurnSeq = 0; // the seq the latest codex task began at
    // Once set, remains true: any evidence of a 1M context window (high-water
    // The window size learned from Claude's own statusline math (pct =
    // tokens/window). Until it is known, usage lines carry tokens only and
    // contextPct stays null; a percentage is never computed from a guess.
    this.learnedWindow = null;
    // Does header.contextTokens describe the conversation as it stands? Not
    // before the first reply, nor between a compaction and the next one.
    this.contextCounted = false;
  }

  // What still waits in Claude's queue, for the window header: how many, who
  // sent them, and since when (the oldest). Facts only; ages are drawn at render.
  noteQueue() {
    const waiting = this.queuePending;
    if (!waiting.length) {
      this.header.queue = null;
      return;
    }
    const from = { you: 0, peer: 0, task: 0 };
    for (const item of waiting) from[item.from] += 1;
    this.header.queue = { waiting: waiting.length, from, oldestTs: waiting[0].ts || null };
  }

  // Which waiting entry a content-less `dequeue` took: the one Claude's own
  // dequeue would pick (best priority, then oldest). "The oldest" alone credited
  // a stale background result with every pick-up of a newer relayed message.
  nextDequeueIndex() {
    let index = -1;
    let best = Infinity;
    this.queuePending.forEach((item, i) => {
      const rank = QUEUE_RANK[item.priority] ?? QUEUE_RANK.next;
      if (rank < best) { best = rank; index = i; }
    });
    return index;
  }

  // The record that opens a turn from the queue carries the message Claude
  // took (a task notification verbatim, a relayed message inside "Another
  // Claude session sent a message:", a queued prompt as its text). When it
  // names a different waiting entry than the one a dequeue was credited with,
  // the credit moves: the named entry is delivered and the other waits again.
  // The other is put back, never dropped: a background result can sit queued
  // while a newer one is taken first (measured 2026-11-04, a bash task's notice
  // waited through an idle gap and was folded into the next turn), so being
  // passed over proves nothing about it. An entry the record confirms needs
  // nothing. Credits this record does not settle wait for the next opener.
  reconcileDequeues(text, ts, changed) {
    // The opening record follows its dequeue within milliseconds; a credit no
    // record settled within a minute is left as it is. (The skipped-prefix scan
    // never sees Claude's replies, which clear credits in a live read.)
    const now = Date.parse(ts);
    if (Number.isFinite(now)) {
      this.recentDequeues = this.recentDequeues.filter((item) => {
        const at = Date.parse(item.ts);
        return !Number.isFinite(at) || now - at <= RECENT_DEQUEUE_MS;
      });
    }
    const hay = queueHaystack(text);
    if (!hay || !this.recentDequeues.length) return [];
    const named = (entry) => Boolean(entry.key) && hay.includes(entry.key);
    const confirmed = this.recentDequeues.filter(({ entry }) => named(entry)).map(({ entry }) => entry);
    // Newest credits first: a record answers the pick-ups just before it.
    const unconfirmed = this.recentDequeues.filter(({ entry }) => !named(entry)).reverse();
    const instead = this.queuePending.filter(named);
    const swaps = Math.min(unconfirmed.length, instead.length);
    for (let i = 0; i < swaps; i += 1) {
      const { entry: back, ts: takenTs } = unconfirmed[i];
      const actual = instead[i];
      this.queuePending.splice(this.queuePending.indexOf(actual), 1);
      const at = this.queuePending.findIndex((item) => String(item.ts || '') > String(back.ts || ''));
      this.queuePending.splice(at < 0 ? this.queuePending.length : at, 0, back);
      if (back.block) {
        back.block.queueState = 'waiting';
        delete back.block.deliveredTs;
        if (this.blocks.includes(back.block) && !changed.includes(back.block.key)) changed.push(back.block.key);
      }
      if (actual.block) {
        actual.block.queueState = 'delivered';
        actual.block.deliveredTs = takenTs;
        if (this.blocks.includes(actual.block) && !changed.includes(actual.block.key)) changed.push(actual.block.key);
      }
      if (this.dequeuedUser === back) this.dequeuedUser = actual;
      confirmed.push(actual);
    }
    this.recentDequeues = unconfirmed.slice(swaps).reverse();
    if (swaps) this.noteQueue();
    return confirmed;
  }

  // A prompt Pat typed (`promptSource: "typed"`) reaches Claude only when it is
  // idle, and an idle Claude has taken everything that could wake it, so an
  // entry still listed from BEFORE that prompt was never going to be taken:
  // its pick-up record was never written (a process that died with a queue,
  // as the 2026-11-06 12:13Z restart did with three background results, which
  // the resumed process re-sent as one combined notice). Compared by timestamp,
  // not file order: a message can be written just after a prompt that was
  // typed 72 ms before it arrived (measured). Such an entry stops waiting
  // without claiming a delivery that cannot be shown.
  settleQueuedBefore(ts, changed) {
    const cutoff = Date.parse(ts);
    if (!Number.isFinite(cutoff) || !this.queuePending.length) return;
    const keep = [];
    for (const entry of this.queuePending) {
      const at = Date.parse(entry.ts);
      if (!(Number.isFinite(at) && at < cutoff)) { keep.push(entry); continue; }
      if (entry.block?.queueState === 'waiting') {
        entry.block.queueState = 'settled';
        if (this.blocks.includes(entry.block) && !changed.includes(entry.block.key)) changed.push(entry.block.key);
      }
    }
    if (keep.length === this.queuePending.length) return;
    this.queuePending = keep;
    this.recentDequeues = this.recentDequeues.filter(({ entry }) => keep.includes(entry));
    this.noteQueue();
  }

  // Queue and turn bookkeeping for a user-role record, before the transcript
  // decides whether it draws anything (a relayed message's record is isMeta and
  // draws nothing; its bubble came from the enqueue). Tool results are mid-turn
  // and settle nothing.
  noteUserRecord(obj, ts, changed) {
    const content = obj.message?.content;
    const parts = Array.isArray(content) ? content : null;
    if (parts?.some((part) => part?.type === 'tool_result')) return;
    const text = typeof content === 'string'
      ? content
      : parts ? parts.filter((part) => part?.type === 'text').map((part) => part.text || '').join('\n') : '';
    if (obj.promptSource === 'typed') this.settleQueuedBefore(ts, changed);
    const taken = this.reconcileDequeues(text, ts, changed);
    const reading = own.peerReading(obj);
    if (reading && this.deliveriesOnly) { if (this.wordless !== false) this.drawExcerptPeer(reading, ts); }
    else if (reading && !taken.length) {
      // Its entry came without words, so nothing could name it: the one the dequeue was credited with.
      const at = this.recentDequeues.findIndex((item) => item.entry.textless);
      const entry = at >= 0 ? this.recentDequeues.splice(at, 1)[0].entry : this.queuePending.find((item) => item.textless && !item.key);
      if (entry) { this.queuePending = this.queuePending.filter((item) => item !== entry); this.settlePeer(entry, reading, ts, changed); taken.push(entry); }
    }
    // A turn opened by another session's message or a background result is a
    // task like any other: the header's clock and token count belong to it, not
    // to the last typed prompt (2026-11-06: `Thinking... 28m 39s · ↓ 84k` on
    // a step 10 seconds old, in a dispatcher whose turns all start this way).
    // Typed and queued prompts start their turn where their bubble is drawn.
    const origin = obj.origin?.kind;
    const fromQueue = origin === 'peer' || origin === 'task-notification'
      || (!origin && /^\s*<task-notification>/.test(text));
    if (!fromQueue) return;
    const turnIndex = turnIndexOf(obj);
    if (turnIndex !== null && this.turn?.turnIndex === turnIndex) return;
    const block = taken.find((entry) => entry.block && this.blocks.includes(entry.block))?.block || null;
    this.startTurn(block, ts, turnIndex);
  }

  // The model a Gemini session was GIVEN, as agy's status line names it (geminiChosenModel, gemini-model-catalog.js): it
  // beats the newest step's slug, which an orchestrator moves between models (2026-11-26, "Orchestrator (Neon)" read
  // "Gemini 4 Hydrogen"). Null hands the chip back to the steps.
  setGeminiChosenModel(chosen) {
    this.geminiChosen = chosen || null;
    const step = this.geminiStepModel || null;
    if (chosen) {
      this.header.model = { id: chosen.id, name: chosen.name, tone: 'other' };
      this.header.effort = chosen.effort;
    } else if (step) {
      this.header.model = step.model;
      if (step.effort) this.header.effort = step.effort;
    }
  }

  // Set the learned window (from the tee's math or its persisted file) and
  // reprice the gauge so the correction shows on the same update.
  setLearnedWindow(windowTokens) {
    if (!Number.isFinite(windowTokens) || windowTokens <= 0) return;
    this.learnedWindow = windowTokens;
    const tokens = this.header.contextTokens;
    if (tokens) {
      this.header.contextPct = Math.max(1, Math.min(99, Math.round((tokens / windowTokens) * 100)));
    }
  }

  push(block) {
    if (block.kind === 'user') block.text = dropSentFrom(block.text);
    block.key = `b${this.seq++}`;
    if (this.turnCards && block.turnNo === undefined) block.turnNo = this.turnCards.turnNo;
    if (block.kind === 'action' && this.turnCards && this.turnCards.tasksTurn === block.turnNo) {
      const active = this.turnCards.tasks.filter((task) => task.status === 'in_progress');
      if (active.length === 1) block.taskId = active[0].id;
    }
    this.blocks.push(block);
    const kind = pool(block);
    this.counts[kind] += 1;
    if (this.record) this.indexRow(block);
    if (this.capture && isWork(block)) this.capture(block);
    if (kind !== 'messages' && this.counts[kind] > (kind === 'steps' ? MAX_STEPS : kind === 'notes' ? MAX_NOTES : MAX_THOUGHTS)) {
      const [old] = this.blocks.splice(this.blocks.findIndex((item) => pool(item) === kind), 1);
      this.lose(old);
    }
    if (this.counts.messages > MAX_BLOCKS) {
      // THE NEWEST ROWS ARE NEVER EVICTED (2026-11-06: windows often looked
      // frozen while the terminal view showed plenty of activity). The tiers
      // below protect images and Pat's own turns,
      // and nothing bounded how many of those a window could hold. A cdt-app lead
      // that read PDF page renders all night and took Pat's prompts reached 240
      // protected rows (182 prompts, 58 pictures, measured by replaying its real
      // 343 MB transcript): from then on every new agent row was the ONLY
      // evictable block and left in the same push that added it, so the window
      // sat on a 06:19 picture while the terminal showed half an hour of replies.
      // Only blocks older than the newest RECENT_BLOCKS are candidates; the tiers
      // decide which of THOSE go. The window always ends on what just happened.
      let evictable = this.blocks.length;
      for (let n = RECENT_BLOCKS; n && evictable; ) {
        if (isMessage(this.blocks[--evictable])) n--;
      }
      const oldest = (test) => {
        for (let i = 0; i < evictable; i += 1) if (isMessage(this.blocks[i]) && test(this.blocks[i])) return i;
        return -1;
      };
      // Trim priority, keep longest: images, then the user's OWN turns, then
      // everything else. This stops the cap from dropping Pat's text messages to
      // keep screenshots (live-caught: follow-up messages vanishing) while still
      // preserving early inline images in a long transcript. Drop the oldest
      // block in the lowest-priority tier that still exists.
      //
      // A PEER MESSAGE IS NOT PAT'S OWN TURN (2026-10-22: a window showed
      // only messages from other sessions and no agent turns). A lead
      // session that other sessions message all night received 227 of them;
      // protected as user turns they filled all 240 slots and every agent row
      // was evicted the moment it arrived, while the `>_` terminal showed the
      // work. Peer blocks share the bottom tier with agent rows, so the window
      // stays a time-ordered slice of both. (That fix was one instance of the
      // general hole closed by RECENT_BLOCKS above: any protected tier can fill.)
      let dropIndex = oldest((item) => (item.kind !== 'user' || item.peer) && !item.images?.length);
      // Images have no cap of their own since 2026-11-05, so a window can fill
      // with them: a tool's screenshot (an agent row) leaves before ANY prompt
      // of Pat's, text-only or with an image.
      if (dropIndex < 0) dropIndex = oldest((item) => item.kind !== 'user' || item.peer);
      if (dropIndex < 0) dropIndex = oldest((item) => item.kind === 'user' && !item.images?.length);
      if (dropIndex < 0) dropIndex = Math.max(0, oldest(() => true)); // only image prompts remain in the older half
      if (dropIndex === 0 && this.blocks[0].images?.length && this.blocks[0].kind === 'user' && !this.blocks[0].peer) {
        // Keep the opening picture when even the older half is all picture prompts.
        const next = oldest((row) => row !== this.blocks[0] && row.kind === 'user' && !row.peer);
        if (next >= 0) dropIndex = next;
      }
      const [dropped] = this.blocks.splice(dropIndex, 1);
      this.lose(dropped);
      this.messageEdge = Math.max(this.messageEdge ?? -1, seqOf(dropped));
    }
    if (block.images?.length) this.trimImages();
    return block;
  }

  noteCompaction(ts) {
    this.life = ++parserLives;
    if (this.header.completeFrom) this.header.completeFrom = { ...this.header.completeFrom, life: this.life };
    this.push({ kind: 'note', text: 'Session compacted: earlier context was summarized.', ts });
  }

  // WHERE THE WHOLE CONVERSATION BEGINS IN THIS WINDOW (2026-12-25). Every row after
  // `seq` is here; up to it, some are only in the file. By place in the file and
  // never by clock: records share a millisecond, and a waiting message keeps the
  // time it was typed. `earlier` below reads what is missing; the header carries
  // seq to the window. No such header while the window holds the whole session.
  missingUpTo(seq, offset) {
    if (this.missing && this.missing.seq >= seq) return;
    this.missing = { seq, offset };
    this.header.completeFrom = { life: this.life, seq };
  }

  // Store byte ranges and small counters, never the expired rows. Positions
  // within a record disambiguate several text and tool parts in one line.
  indexRow(block) {
    const seq = seqOf(block);
    this.places.set(seq, this.record.at);
    if (!isWork(block)) {
      this.currentRun = null;
      return;
    }
    if (!this.currentRun) {
      this.currentRun = { first: seq, start: this.record.at, skip: this.record.work, lost: {}, turnNo: block.turnNo };
      this.runs.set(seq, this.currentRun);
      if (this.runs.size > MAX_BLOCKS + MAX_STEPS + MAX_THOUGHTS) this.runs.delete(this.runs.keys().next().value);
    }
    const run = this.currentRun;
    this.record.work += 1;
    run.last = seq;
    if (block.kind === 'action') run.anchor ||= block.key;
    run.end = this.record.end;
    if (isThought(block)) run.latest = stepRows.firstThought(block.text);
    this.runFor.set(seq, run);
  }

  applyAt(obj, at, end, defer = false) {
    this.record = { at, end, work: 0 };
    try {
      const changed = defer ? applyLineDeferred(this, obj) : this.applyLine(obj);
      // Include result-only records, so the final tool has its real status.
      if (this.currentRun) this.currentRun.end = end;
      return changed;
    } finally { this.record = null; }
  }

  lose(block) {
    this.counts[pool(block)] -= 1;
    const run = this.runFor.get(seqOf(block));
    if (run) {
      run.clipped = true;
      if (block.kind === 'action') stepRows.rememberStep(run.lost, block);
      this.runFor.delete(seqOf(block));
    }
    const seq = seqOf(block);
    if (!run) this.missingUpTo(seq, this.places.get(seq) ?? -1);
    this.places.delete(seq);
    this.releaseBlock(block);
  }

  trimImages() {
    // The message and work pools can now both carry pictures. Release tool
    // pictures before prompt pictures. Never delete the text beside one.
    let imageBlocks = 0;
    for (const item of this.blocks) if (item.images?.length) imageBlocks += 1;
    while (imageBlocks > MAX_IMAGE_BLOCKS) {
      let dropIndex = this.blocks.findIndex((item) => item.pictureOf && item.images?.length);
      if (dropIndex < 0) dropIndex = this.blocks.findIndex((item) => item.images?.length);
      if (dropIndex < 0) break;
      const oldest = this.blocks[dropIndex];
      if (oldest.text && isMessage(oldest)) {
        // The payload limit must not delete the question beside the picture.
        // Send an explicit empty array so a client also releases its image.
        oldest.images = [];
        this.imageChanges.add(oldest.key);
      } else {
        const [dropped] = this.blocks.splice(dropIndex, 1);
        this.lose(dropped);
      }
      imageBlocks -= 1;
    }
  }

  // The recorded words of a message drawn from what Harbor sent (sent-words.js):
  // Claude's own record wins where the two differ.
  settleTextless(entry, raw) {
    const user = userTextFor(raw);
    if (!entry?.textless || !entry.block || !user || isPeerMessage(raw)) return;
    this.queuedByText.delete(normalizeQueuedKey(entry.block.text));
    entry.key = normalizeQueuedKey(raw);
    entry.block.text = user.text;
    entry.block.command = user.command;
    if (this.blocks.includes(entry.block)) this.queuedByText.set(normalizeQueuedKey(user.text), entry.block);
  }

  // The record of a mid-turn reading carries the time of its queue entry, to the millisecond (53 of 53 on 2027-01-01).
  // That names an entry without words, and corrects a pick-up that had to guess among several.
  takeByTime(ts) {
    const guessed = this.guessedEntry;
    this.guessedEntry = null;
    const at = Date.parse(ts);
    const here = (entry) => Math.abs(Date.parse(entry.ts) - at) <= 5;
    if (guessed && here(guessed)) return null;
    const index = this.queuePending.findIndex((entry) => entry.textless && here(entry));
    if (index < 0) return null;
    const [entry] = this.queuePending.splice(index, 1);
    if (guessed && !guessed.block) this.queuePending.push(guessed);
    this.queuePending.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
    this.noteQueue();
    return entry;
  }

  // Another session's message whose entry came without words, now that Claude has read it. One with a key was drawn
  // while it waited (a shortened reading of a long log lets go of the row, never of the key).
  settlePeer(entry, raw, takenTs, changed) {
    const user = userTextFor(raw);
    if (user && entry.block) {
      Object.assign(entry.block, { text: user.text, command: false, peer: true, peerFrom: user.peerFrom || null, queueState: 'delivered', deliveredTs: takenTs });
      if (this.blocks.includes(entry.block) && !changed.includes(entry.block.key)) changed.push(entry.block.key);
    } else if (user && !entry.key) {
      const block = this.push({ kind: 'user', text: user.text, command: false, ts: entry.ts, queued: true, queueState: 'delivered', deliveredTs: takenTs, peer: true, peerFrom: user.peerFrom || null });
      entry.block = this.blocks.includes(block) ? block : null;
      this.header.lastSignal = 'user-turn';
    }
    entry.key = normalizeQueuedKey(raw);
    this.noteQueue();
  }

  // An excerpt around a search hit shows each message between sessions once, from whichever record has its words.
  drawExcerptPeer(raw, ts) {
    const key = normalizeQueuedKey(raw);
    const user = this.peerKeys.has(key) ? null : userTextFor(raw);
    if (!user) return;
    this.peerKeys.add(key);
    this.push({ kind: 'user', ...user, peer: true, ts });
  }

  userBlock(raw, user, ts, changed) {
    const dequeued = this.dequeuedUser;
    this.dequeuedUser = null;
    this.settleTextless(dequeued, raw);
    if (dequeued?.block && dequeued.key === normalizeQueuedKey(raw) && this.blocks.includes(dequeued.block)) {
      if (this.record) deliveredAt.set(dequeued.block, this.record.at);
      changed.push(dequeued.block.key);
      return dequeued.block;
    }
    return this.push({ kind: 'user', text: user.text, command: user.command, ts,
      ...(isPeerMessage(raw) ? { peer: true, peerFrom: user.peerFrom || null } : {}) });
  }

  // Only the generator's result names the output. ImagePaths on the call are inputs.
  geminiPictures(row, text, changed, media) {
    if (!row) return;
    const files = new Set(Array.isArray(media) ? media.map(item => item?.uri) : []);
    for (const match of String(text || '').matchAll(/^Generated image is saved at:?\s*["\x60]?(.+?\.(?:png|jpe?g|webp|gif))["\x60]?\.?\s*$/gim)) files.add(match[1]);
    const images = [...files].map(localImageRef).filter(image => image && !row.images?.some(old => image.id === old.id));
    if (!images.length) return;
    this.attachedImages = true;
    attachImages(row, images);
    changed.push(row.key);
  }

  // A tool call's own row.
  pushToolRow(part, ts, status = 'run') {
    const row = this.push({ kind: 'action', toolId: part.id || null, status, ts, ...actionForToolUse(part) });
    if (row.said) DESCRIBED.set(row, part.input.description);
    return row;
  }

  releaseBlock(block) {
    if (block?.toolId) { this.pendingTools.delete(block.toolId); this.delegations.delete(block.toolId); }
    if (block.kind !== 'user') return;
    for (const [key, value] of this.queuedByText) if (value === block) this.queuedByText.delete(key);
    for (const entry of this.queuePending) if (entry.block === block) entry.block = null;
    if (this.dequeuedUser?.block === block) this.dequeuedUser = null;
  }

  // PER-TASK TOKENS, like the Claude app's live usage readout. A task runs
  // from a user prompt to the next one. Each assistant line carries its API message's usage, and one
  // message is written as SEVERAL lines (one per content block) repeating the
  // same message id, so output tokens are kept per id (max, never summed twice)
  // and the turn total is the sum across ids. The total and the elapsed time
  // ride on the prompt block as `turnMeta`, re-rendered in place as they grow.
  // Sidechain (subagent) lines are skipped upstream, so this is the main
  // conversation's own spend.
  // `block` is null for a turn a background result opened (it draws no bubble);
  // the header's `turn` ({ startTs, outputTokens }) carries the task in flight
  // either way, and the window's live clock and token count read it.
  startTurn(block, ts, turnIndex = null) {
    this.turnCards?.startTurn(block);
    const startMs = Date.parse(ts);
    // outputBase is Codex only: the thread's output total when this prompt arrived.
    this.turn = { block, startTs: ts || null, startMs: Number.isFinite(startMs) ? startMs : null, turnIndex, outputs: new Map(), outputBase: this.codexTotalOutput, meta: null };
    this.header.turn = { startTs: ts || null, outputTokens: null };
  }

  // The task's spend so far, on its prompt bubble (when it has one) and in the
  // header. Returns false when neither number moved.
  setTurnMeta(turn, outputTokens, durationMs, changed) {
    const prior = turn.meta;
    if (prior && prior.outputTokens === outputTokens && prior.durationMs === durationMs) return false;
    turn.meta = { outputTokens, durationMs };
    this.header.turn = { startTs: turn.startTs, outputTokens };
    if (turn.block) {
      turn.block.turnMeta = { outputTokens, durationMs };
      if (this.blocks.includes(turn.block)) changed.push(turn.block.key);
    }
    return true;
  }

  noteTurnUsage(message, ts, changed) {
    const turn = this.turn;
    const out = message?.usage?.output_tokens;
    if (!turn || !Number.isFinite(out)) return;
    const id = message.id || `line-${this.seq}`;
    turn.outputs.set(id, Math.max(turn.outputs.get(id) || 0, out));
    let outputTokens = 0;
    for (const value of turn.outputs.values()) outputTokens += value;
    const endMs = Date.parse(ts);
    const durationMs = turn.startMs !== null && Number.isFinite(endMs) ? Math.max(0, endMs - turn.startMs) : null;
    // A usage record that moves neither number changes nothing on screen, so
    // it re-renders nothing and sends nothing.
    this.setTurnMeta(turn, outputTokens, durationMs, changed);
  }

  // CODEX CONTEXT AND TASK TOKENS (2026-10-31: a Codex window showed no
  // context, cache and much else). Codex writes a token_count
  // event after every model request:
  //   info.last_token_usage     that ONE request. total_tokens (input plus
  //                             output) is what the context holds right now:
  //                             the output joins the history the next request
  //                             sends. input_tokens alone is wrong twice over,
  //                             it leaves the reply out, and it is 0 on the
  //                             estimate Codex writes straight after a
  //                             compaction (input 0, total 35,558 in the real
  //                             rollout, then 32,614 input on the next request).
  //   info.total_token_usage    the THREAD, accumulated: 4.7M input over a
  //                             session whose window is 258k. Never the gauge.
  //   info.model_context_window the denominator Codex itself divides by.
  // Checked against a real 1,444-line rollout: its three compactions land right
  // after last total_tokens of 241,171, 226,572 and 241,253 (a window of
  // 258,400, 87 to 93 percent), and the first real request after each reads
  // 32,979, 37,030 and 38,707, so the gauge climbs to the compaction and falls
  // away from it the way the CLI's own does. A token_count with no `info` is a
  // rate-limit update and is skipped. The output a TASK has spent is the thread's output
  // total now minus its total when the task's prompt arrived, so a token_count
  // written twice (it is) never counts twice.
  noteCodexTokenCount(info, ts, changed) {
    if (!info || typeof info !== 'object') return;
    const windowTokens = Number(info.model_context_window);
    if (Number.isFinite(windowTokens) && windowTokens > 0) this.codexWindow = windowTokens;
    const last = info.last_token_usage;
    const used = Number(last?.total_tokens);
    if (Number.isFinite(used) && used > 0) {
      this.header.contextTokens = used;
      this.header.contextPct = this.codexWindow
        ? Math.max(1, Math.min(99, Math.round((used / this.codexWindow) * 100)))
        : null;
    }
    const totalOut = Number(info.total_token_usage?.output_tokens);
    if (!Number.isFinite(totalOut)) return;
    this.codexTotalOutput = totalOut;
    const turn = this.turn;
    if (!turn) return;
    // A task whose prompt fell before the first token_count this parser saw
    // takes its base from that request: the thread total less its own output.
    if (!Number.isFinite(turn.outputBase)) {
      const lastOut = Number(last?.output_tokens);
      turn.outputBase = Number.isFinite(lastOut) ? Math.max(0, totalOut - lastOut) : totalOut;
    }
    this.noteCodexTurnMeta(Math.max(0, totalOut - turn.outputBase), ts, changed);
  }

  noteCodexTurnMeta(outputTokens, ts, changed) {
    const turn = this.turn;
    if (!turn) return;
    const endMs = Date.parse(ts);
    const durationMs = turn.startMs !== null && Number.isFinite(endMs) ? Math.max(0, endMs - turn.startMs) : null;
    this.setTurnMeta(turn, outputTokens, durationMs, changed);
  }

  // A task ended (completed or interrupted): the time it took is now final.
  settleCodexTurn(ts, changed) {
    const prior = this.turn?.meta;
    if (prior) this.noteCodexTurnMeta(prior.outputTokens, ts, changed);
  }

  // Returns the keys of blocks that CHANGED in place (tool results resolving
  // an earlier action row) so the renderer can re-render them.
  applyLine(obj) {
    const changed = this.applyRecord(obj);
    // Images can be attached after push(), both in user arrays and in queued
    // attachments. Enforce the same limit on those paths before publishing.
    if (this.attachedImages) { this.trimImages(); this.attachedImages = false; }
    for (const key of this.imageChanges) if (!changed.includes(key)) changed.push(key);
    this.imageChanges.clear();
    return changed;
  }

  applyRecord(obj) {
    const changed = [];
    if (!obj || typeof obj !== 'object') return changed;
    if (this.provider === 'codex') return this.applyCodexLine(obj);
    if (this.provider === 'cursor') return this.applyCursorLine(obj);
    if (this.provider === 'gemini') return this.applyGeminiLine(obj);
    // Only Claude's own records reach the parser below; a provider this file does
    // not parse renders nothing rather than being read as Claude's shape.
    if (this.provider !== 'claude') return changed;
    if (obj.isSidechain) return changed;
    if (turnSignal(obj) === 'idle') this.header.lastSignal = 'idle';
    const ts = obj.timestamp || null;
    if (ts) this.header.lastEventTs = ts;

    if (obj.type === 'system') {
      // turn_duration marks the turn settled; anything still pending is stale.
      if (obj.subtype === 'turn_duration') this.header.lastSignal = 'idle';
      // CLI warnings must SHOW. "Unknown command: /x" was the only reply a
      // mistyped skill ever got, and Harbor hid it, so the send looked
      // silently dropped (live-caught 2026-07-24: /dml-gold-sweep typed
      // twice into a window that stayed blank both times).
      if ((obj.level === 'warning' || obj.level === 'error') && typeof obj.content === 'string' && obj.content.trim()) {
        this.push({ kind: 'note', tone: 'warn', text: clip(obj.content, 400), ts });
        this.header.lastSignal = 'idle';
      }
      const hint = accessHint(obj);
      if (hint) this.push({ kind: 'note', text: hint, ts });
      return changed;
    }

    if (obj.type === 'user') {
      this.noteUserRecord(obj, ts, changed);
      const content = obj.message?.content;
      if (typeof content === 'string') {
        if (obj.isMeta) return changed;
        if (isCompactContinuation(obj, content)) {
          this.noteCompaction(ts);
          this.contextCounted = false;
          this.header.lastSignal = 'idle';
          return changed;
        }
        // A completed local command's stdout means the command finished; the
        // shimmer must settle instead of reading "Thinking…" off it. A /model
        // switch confirms here (no assistant message carries the new model), so
        // move the chip off this line: every switch path lands on it.
        if (content.trim().startsWith('<local-command-stdout>')) {
          const switched = modelFromSetModelStdout(content);
          if (switched) this.header.model = switched;
          const effort = effortFromSetEffortStdout(content);
          if (effort) this.header.effort = effort;
          this.header.lastSignal = 'idle';
          return changed;
        }
        const user = userTextFor(content);
        if (user) {
          this.startTurn(this.userBlock(content, user, ts, changed), ts, turnIndexOf(obj));
          this.header.lastSignal = turnSignal(obj) === 'idle' ? 'idle' : 'user-turn';
        }
        return changed;
      }
      if (Array.isArray(content)) {
        let lastUserInLine = null;
        // A record's toolUseResult belongs to its result only when it carries exactly one.
        const onlyResult = content.filter((part) => part?.type === 'tool_result').length === 1;
        for (const part of content) {
          if (!part || typeof part !== 'object') continue;
          if (part.type === 'tool_result' && this.turnCards?.resolveTaskCall(part, obj, onlyResult, ts, changed)) {
            if (this.header.lastSignal !== 'idle') this.header.lastSignal = 'user-turn';
            continue;
          }
          if (part.type === 'text' && !obj.isMeta) {
            if (isCompactContinuation(obj, part.text)) {
              this.noteCompaction(ts);
              this.contextCounted = false;
              this.header.lastSignal = 'idle';
              lastUserInLine = null;
              continue;
            }
            const user = userTextFor(part.text);
            if (user) {
              lastUserInLine = this.userBlock(part.text, user, ts, changed);
              this.startTurn(lastUserInLine, ts, turnIndexOf(obj));
              this.header.lastSignal = turnSignal(obj) === 'idle' ? 'idle' : 'user-turn';
            }
          } else if (part.type === 'image') {
            const img = imageFromPart(part);
            if (img) {
              if (lastUserInLine) {
                this.attachedImages = true;
                attachImages(lastUserInLine, [img]);
              } else {
                lastUserInLine = this.push({ kind: 'user', text: '', images: [img], ts });
              }
              this.header.lastSignal = 'user-turn';
            }
          } else if (part.type === 'tool_result') {
            const action = this.pendingTools.get(part.tool_use_id);
            if (action) {
              settleClaudeRow(action, part, onlyResult ? obj.toolUseResult : null);
              if (ts) action.endTs = ts;
              this.pendingTools.delete(part.tool_use_id);
              changed.push(action.key);
              if (!part.is_error && onlyResult) applyPatchToRow(action, obj.toolUseResult);
            }
            // Counted whether or not the row is still in the window.
            if (this.turnCards) {
              const patch = !part.is_error && onlyResult ? patchOf(obj.toolUseResult) : null;
              this.turnCards.noteToolResult(part.tool_use_id, { failed: Boolean(part.is_error), patch, diff: patch?.preview || action?.diff || null }, ts, changed);
            }
            const resultImages = imagesFromContent(part.content);
            if (resultImages.length) {
              // Tool results use a user-role API envelope, but their content is
              // assistant/tool context, not an image the human sent.
              lastUserInLine = this.push({ kind: 'assistant', text: '', images: resultImages, pictureOf: part.tool_use_id || 'picture', ts });
            }
            if (this.header.lastSignal !== 'idle') this.header.lastSignal = 'user-turn';
          }
        }
        return changed;
      }
      return changed;
    }

    // A message the user sends WHILE Claude is busy is queued, not written as a
    // normal user message, so without this it stays invisible the whole time
    // Claude works (live-caught: queued messages were missing from the chat).
    // The TEXT is on the queue-operation `enqueue` (always present, even for
    // text-only messages); any pasted IMAGES are on the paired queued_command
    // attachment (older records use an array; current text-only records use a
    // string).
    // Render one bubble and reconcile the attachment with its enqueue.
    //
    // WAITING IS SHOWN UNTIL CLAUDE TAKES IT (2026-11-01: messages stuck in
    // the queue could be seen only in the terminal view, not in the Harbor
    // view).
    // A queued message is read only at Claude's next tool-batch boundary: across
    // six live cdt-app transcripts, enqueue to pick-up was 22 s at the median, 86 s
    // at p90 and up to 531 s, and the window showed the bubble as if it had been
    // read the moment it was sent. The CLI records the pick-up itself: `dequeue`
    // (no content; the oldest goes, the idle path) or `remove` (with the same
    // content; mid-turn, followed by its queued_command attachment). Every
    // enqueue is tracked, typed ones as bubbles marked waiting, harness ones
    // (task notifications) as a count only, and the header carries what still
    // waits so the window says so.
    if (obj.type === 'queue-operation') {
      // Search context can split a queue and its delivery across either
      // edge of the page. Use the delivered record on both sides. Native
      // session replies alone live only on the enqueue. A historic excerpt
      // cannot tell whether anything is still waiting in the live queue.
      if (this.deliveriesOnly) {
        if (obj.operation !== 'enqueue') return changed;
        if (isTextlessEnqueue(obj)) this.wordless = true;
        else if (/^\s*<cross-session-message[\s>]/.test(obj.content || '')) {
          this.wordless = false;
          this.drawExcerptPeer(obj.content, ts);
        }
        return changed;
      }
      if (noteQueuePop(this, obj, changed)) return changed;
      if (obj.operation === 'enqueue') {
        this.dequeuedUser = null;
        // Claude leaves the words out of some records of a typed message
        // (sent-words.js). Drawn from what Harbor sent; with no words to be had
        // it is still a person's message that waits, never a background result.
        const textless = isTextlessEnqueue(obj);
        const typed = textless && sentWords.row(obj.sessionId, ts);
        const relayed = textless && peerWords.find(obj.sessionId, ts);
        const content = textless ? (relayed && !(typed?.at > relayed.at) ? relayed : typed)?.text ?? null : obj.content;
        const user = userTextFor(content);
        const peer = isPeerMessage(content);
        const entry = { key: normalizeQueuedKey(content), ts, from: user ? (peer ? 'peer' : 'you') : textless ? 'you' : 'task', priority: queuePriority(content), block: null, ...(textless ? { textless } : {}) };
        if (user) {
          entry.block = this.push({ kind: 'user', text: user.text, command: user.command, ts, queued: true, queueState: 'waiting', ...(peer ? { peer: true, peerFrom: user.peerFrom || null } : {}) });
          if (this.blocks.includes(entry.block)) this.queuedByText.set(normalizeQueuedKey(user.text), entry.block);
          else entry.block = null; // A lower-priority peer may be evicted by its own push.
          this.header.lastSignal = 'user-turn';
        }
        this.queuePending.push(entry);
        this.noteQueue();
        return changed;
      }
      if (obj.operation === 'dequeue' || obj.operation === 'remove') {
        // `remove` names its message; `dequeue` names none and is credited to
        // the entry Claude's own dequeue would pick (nextDequeueIndex), then
        // checked against the record that opens the turn (reconcileDequeues).
        // A `remove` whose text matches nothing waiting (its enqueue was before
        // this read began, or was settled) changes nothing.
        let index = -1;
        if (typeof obj.content === 'string' && obj.content.trim()) {
          this.takenTs = ts;
          const key = normalizeQueuedKey(obj.content);
          index = this.queuePending.findIndex((item) => item.key === key);
          // By the pick-up Claude has the words of a message it queued without.
          if (index < 0 && userTextFor(obj.content) && !isPeerMessage(obj.content)) {
            index = this.queuePending.findIndex((item) => item.textless && item.from !== 'peer');
            if (index >= 0) this.settleTextless(this.queuePending[index], obj.content);
            this.guessedEntry = this.queuePending[index] || null;
          }
        } else if (this.queuePending.length) {
          index = this.nextDequeueIndex();
        }
        if (index >= 0) {
          const [entry] = this.queuePending.splice(index, 1);
          this.dequeuedUser = obj.operation === 'dequeue' ? entry : null;
          if (obj.operation === 'dequeue') this.recentDequeues.push({ entry, ts });
          else this.recentDequeues = this.recentDequeues.filter((item) => item.entry !== entry);
          if (entry.block) {
            entry.block.queueState = 'delivered';
            entry.block.deliveredTs = ts;
            if (this.blocks.includes(entry.block)) changed.push(entry.block.key);
          }
          this.noteQueue();
        }
        return changed;
      }
      return changed;
    }
    if (obj.type === 'attachment' && obj.attachment?.type === 'queued_command') {
      const reading = own.peerReading(obj);
      const entry = this.takeByTime(ts);
      if (reading && this.deliveriesOnly) { if (this.wordless !== false) this.drawExcerptPeer(reading, ts); }
      else if (reading && entry) this.settlePeer(entry, reading, this.takenTs || ts, changed);
      if (obj.attachment.origin && obj.attachment.origin.kind !== 'human' && !own.fromHarbor(obj.attachment.origin)) return changed;
      const prompt = typeof obj.attachment.prompt === 'string'
        ? [{ type: 'text', text: obj.attachment.prompt }]
        : Array.isArray(obj.attachment.prompt) ? obj.attachment.prompt : [];
      const text = prompt.filter((p) => p?.type === 'text').map((p) => p.text || '').join('');
      const images = prompt.map(imageFromPart).filter(Boolean);
      const user = userTextFor(text);
      if (!images.length && !user) return changed;
      // Attach to the enqueue block with matching text; otherwise render the
      // queued_command on its own when the enqueue is outside this read.
      const existing = this.queuedByText.get(normalizeQueuedKey(user?.text || ''));
      if (existing && this.blocks.includes(existing)) {
        this.attachedImages = true;
        attachImages(existing, images);
        existing.queueState = 'delivered';
        existing.deliveredTs = ts;
        if (this.record) deliveredAt.set(existing, this.record.at);
        this.queuePending = this.queuePending.filter(item => item.block !== existing);
        this.noteQueue();
        // The bubble was drawn from its enqueue, often minutes earlier: a
        // message queued mid-turn gets its queued_command (the one record that
        // carries the IMAGES) only when Claude absorbs it. Without reporting the
        // block changed, the window kept the text-only bubble and the pasted
        // screenshot never appeared (2026-11-02).
        if (this.blocks.includes(existing) && !changed.includes(existing.key)) changed.push(existing.key);
      } else {
        this.push({ kind: 'user', text: user?.text || '', images, ts, queued: true, queueState: 'delivered' });
      }
      this.header.lastSignal = 'user-turn';
      return changed;
    }

    if (obj.type === 'assistant') {
      this.dequeuedUser = null;
      this.recentDequeues = [];
      const message = obj.message || {};
      // "<synthetic>" stamps system-generated messages ("No response
      // requested."), not a real model; never let it take the chip.
      if (message.model && !/^<.*>$/.test(message.model)) {
        this.header.model = modelDisplay(message.model);
        if (obj.effort) this.header.effort = String(obj.effort);
      }
      // Cache facts for the chip. The TTL comes from the record's own
      // cache_creation breakdown (real bytes verified 2026-08-21:
      // ephemeral_1h_input_tokens / ephemeral_5m_input_tokens); 1h outranks
      // 5m when both appear because the long-lived prefix is the bulk that
      // decides the next turn's warmth. Any cache activity (read or write)
      // refreshes the touch clock — the API refreshes a cache entry's TTL on
      // use. A record with activity but no breakdown (older CLI) keeps the
      // TTL already learned rather than guessing; a session that never
      // reports cache fields keeps null facts and gets no chip.
      const cacheActivity = ((message.usage?.cache_read_input_tokens || 0) > 0)
        || ((message.usage?.cache_creation_input_tokens || 0) > 0);
      if (cacheActivity) {
        const breakdown = message.usage?.cache_creation;
        if ((breakdown?.ephemeral_1h_input_tokens || 0) > 0) this.header.cacheTtlMs = 60 * 60_000;
        else if ((breakdown?.ephemeral_5m_input_tokens || 0) > 0) this.header.cacheTtlMs = 5 * 60_000;
        const touched = ts ? Date.parse(ts) : NaN;
        this.header.cacheTouchedMs = Number.isFinite(touched) ? touched : Date.now();
      }
      this.noteTurnUsage(message, ts, changed);
      const tokens = usageTokens(message.usage);
      if (tokens) {
        this.header.contextTokens = tokens;
        this.contextCounted = true;
        // A percent only against the LEARNED window; tokens alone otherwise.
        this.header.contextPct = this.learnedWindow
          ? Math.max(1, Math.min(99, Math.round((tokens / this.learnedWindow) * 100)))
          : null;
      }
      let lastAssistantInLine = null;
      for (const part of message.content || []) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'text') {
          const text = clipProse(String(part.text || '').trim());
          if (text) lastAssistantInLine = this.push({ kind: 'assistant', text, ts });
        } else if (part.type === 'image') {
          const img = imageFromPart(part);
          if (img) {
            if (lastAssistantInLine) {
              this.attachedImages = true;
              attachImages(lastAssistantInLine, [img]);
            } else {
              lastAssistantInLine = this.push({ kind: 'assistant', text: '', images: [img], ts });
            }
          }
        } else if (part.type === 'tool_use') {
          if (this.turnCards?.applyTaskTool(String(part.name || ''), part.input, part.id || null, ts, changed)) continue;
          this.turnCards?.noteToolUse(String(part.name || ''), part.input, part.id || null);
          const action = this.pushToolRow(part, ts);
          if (part.id) this.pendingTools.set(part.id, action);
          if (part.id && (part.name === 'Agent' || part.name === 'Task')) this.delegations.set(part.id, action);
        } else if (part.type === 'thinking') {
          // Claude's own reasoning arrives here with EMPTY text and never
          // renders; the working shimmer covers "busy". But since Opus 5.5 /
          // Sonnet 5.5 the short notes the model writes between tool calls
          // ("Setting up two worktrees off HEAD...") come back as thinking
          // blocks WITH text, and hiding them left windows silent for whole
          // turns (2026-09-28). Since thinking summaries were turned on
          // (2026-12-25) it is the reasoning itself, one between nearly every two
          // steps: the window folds it into the steps around it (step-rows.cjs
          // groupSteps). It never becomes the "last assistant" block.
          const text = clipProse(String(part.thinking || '').trim());
          if (text) this.push({ kind: 'progress', text, ts });
        }
      }
      const terminalStop = turnSignal(obj) === 'idle';
      if (terminalStop) this.header.lastSignal = 'idle';
      else if (this.pendingTools.size) this.header.lastSignal = 'tool-pending';
      else this.header.lastSignal = terminalStop ? 'idle' : 'user-turn';
      return changed;
    }

    return changed;
  }

  applyCodexLine(obj) {
    const changed = [];
    const payload = obj.payload || {};
    const ts = obj.timestamp || null;
    if (ts) this.header.lastEventTs = ts;
    if (this.codexTaskSinceMs === null && Number.isFinite(Date.parse(ts))) this.codexTaskSinceMs = Date.parse(ts);
    // Rollouts can repeat a reasoning summary in the response and event streams.
    // Read only labelled summaries, never encrypted data or raw reasoning.
    const item = payload.type === 'item_completed' ? payload.item : null;
    if ((obj.type === 'response_item' && payload.type === 'reasoning') ||
        (obj.type === 'event_msg' && (payload.type === 'agent_reasoning' || item?.type === 'Reasoning'))) {
      const summary = item?.summary ?? payload.summary ?? payload.text;
      const text = (Array.isArray(summary) ? summary : [summary])
        .map((part) => typeof part === 'string' ? part : part?.text || '').join('\n').trim();
      const prior = this.blocks.at(-1);
      if (text && !(prior && isThought(prior) && prior.text === clipProse(text))) {
        this.push({ kind: 'progress', text: clipProse(text), ts });
      }
      return changed;
    }
    if (obj.type === 'turn_context') {
      if (payload.model) this.header.model = modelDisplay(payload.model);
      // The effort the turn runs at (2026-10-31): `effort`, or the same value in
      // the collaboration mode on records that carry no top-level one.
      const effort = codexEffort(payload.effort) || codexEffort(payload.collaboration_mode?.settings?.reasoning_effort);
      if (effort) this.header.effort = effort;
    }
    if (obj.type === 'event_msg' && payload.type === 'thread_settings_applied') {
      // A mid-session change (`/model --reasoning=max`) lands here at once; the
      // next turn_context only repeats it when the next task starts.
      if (payload.thread_settings?.model) this.header.model = modelDisplay(payload.thread_settings.model);
      const effort = codexEffort(payload.thread_settings?.reasoning_effort);
      if (effort) this.header.effort = effort;
    } else if (obj.type === 'event_msg' && payload.type === 'task_started') {
      this.header.turnEnd = null;
      this.header.turnError = null;
      this.codexTurnSeq = this.seq;
      this.codexTaskOpen = true;
      this.codexPromptExpected = true;
      this.codexSawTaskStart = true;
      if (Number.isFinite(Date.parse(ts))) this.codexTaskSinceMs = Date.parse(ts);
      this.header.lastSignal = 'user-turn';
    } else if (obj.type === 'event_msg' && payload.type === 'token_count') {
      this.noteCodexTokenCount(payload.info, ts, changed);
    } else if (obj.type === 'event_msg' && payload.type === 'user_message' && (payload.message || payload.local_images?.length)) {
      // Another session's typed message names its sender (typedSenderParts).
      const peer = typedSenderParts(payload.message);
      this.codexPrompt({ kind: 'user', text: clipProse(peer ? peer.body : payload.message), ts, ...(peer ? { peer: true, peerFrom: peer.from } : {}), ...codexPictures(payload.local_images) });
    } else if (obj.type === 'event_msg' && payload.type === 'agent_message' && payload.message) {
      this.push({ kind: 'assistant', text: clipProse(payload.message), ts });
      this.header.lastSignal = 'idle';
    } else if (obj.type === 'event_msg' && payload.type === 'item_completed') {
      // Codex 0.147.0 stopped writing user_message/agent_message and moved the
      // conversation into this item stream, the same items its own UI renders
      // (found 2026-08-08: Pat's real 4.5MB review parsed to 16 tool actions
      // and zero text). Only the two message kinds are taken: CommandExecution
      // mirrors the custom_tool_call lines already rendered above, and the
      // response_item message lines are NOT the conversation, they carry the
      // injected scaffolding (skills instructions, AGENTS.md,
      // environment_context) that would bury the real prompt. Part type casing
      // differs by role in the real bytes ('text' vs 'Text'), so any part
      // carrying a text string counts.
      const item = payload.item || {};
      if (item.type === 'UserMessage' || item.type === 'AgentMessage') {
        const text = (Array.isArray(item.content) ? item.content : [])
          .map((part) => (part && !/thinking|reasoning|summary/i.test(part.type || '') && typeof part.text === 'string' ? part.text : ''))
          .filter(Boolean)
          .join('\n')
          .trim();
        // Pasted and attached pictures are named by their files, beside the text.
        const pictures = item.type === 'UserMessage' && Array.isArray(item.content)
          ? codexPictures(item.content.filter((part) => part?.type === 'local_image')) : {};
        if (text || pictures.images) {
          if (item.type === 'UserMessage') this.codexPrompt({ ...this.typedPrompt(text, ts), ...pictures });
          else {
            this.push({ kind: 'assistant', text: clipProse(text), ts });
            // Codex narrates mid-turn ("phase": "commentary"); only its final
            // answer ends the turn (2026-10-29: 13 of 15 messages in one real
            // session were commentary, so the window read idle while it worked).
            const more = item.phase === 'commentary' || item.delivery === 'async';
            this.header.lastSignal = !more ? 'idle' : this.pendingTools.size ? 'tool-pending' : 'user-turn';
          }
        }
      } else if (item.type === 'McpToolCall') {
        // Its id is the call's own; it says how the call went, never a row.
        if (item.status === 'failed' || item.result?.isError === true) this.failCodexCall(item.id, changed);
      } else if (item.type === 'FileChange') {
        // ONE ROW PER EDIT, for the reason below: a cell that runs a command and
        // then patches a file named only the command (about 500 of 2,400 patch
        // cells in the December logs), and one that keeps its patch in a variable
        // named no file at all. The item says what really changed, so it corrects
        // the row that named the same files, or draws its own.
        const files = codexChangedFiles(item.changes);
        const at = this.codexPatchRows.findLastIndex((entry) => entry.names === patchedNames(files));
        const status = item.status === 'completed' ? 'ok' : 'err';
        const drawn = actionForToolUse({ name: 'apply_patch', input: { files } });
        if (files.length) this.drawCodexWork(drawn, status, ts, changed, at >= 0 ? this.codexPatchRows.splice(at, 1)[0].row : null);
      } else if (item.type === 'CommandExecution' && this.codexCodeMode) {
        // ONE ROW PER COMMAND (2026-10-29: agent work could not be seen).
        // Codex code mode runs its shell work inside `exec` cells of
        // JavaScript, often several commands to a cell, and the cell's row
        // names only the first working call: across 3,239 real cells, 2,059
        // of 5,292 calls (39 percent) never got a row, while Codex's own
        // screen prints a line for each. Each command reports itself here
        // when it finishes. A command a row already names (in this cell or an
        // earlier one: a long command can finish during a later cell) only
        // gives that row its real exit status; any other command gets its own
        // row, so nothing is drawn twice. Matched by the exact command text
        // (949 of 962 in the 2026-10-28 rollouts; the rest were built in a
        // loop and really were hidden).
        const command = codexCommandText(item.command);
        const exit = Number.isInteger(item.exit_code) ? item.exit_code : null;
        const status = exit === null ? (item.status === 'failed' ? 'err' : 'ok') : (exit === 0 ? 'ok' : 'err');
        const named = command ? this.codexNamed.get(command) : null;
        if (named?.length) {
          const row = named.shift();
          if (!named.length) this.codexNamed.delete(command);
          row.codexStatus = status;
          facts.result(row, item.aggregated_output);
          if (item.id) row.stepId = item.id;
          if (!row.toolId || !this.pendingTools.has(row.toolId)) { row.status = status; changed.push(row.key); }
        } else if (command) {
          const drawn = actionForToolUse({ name: 'exec_command', input: { command } });
          facts.result(drawn, item.aggregated_output);
          this.drawCodexWork(drawn, status, ts, changed, null, item.id);
        }
      }
    } else if (obj.type === 'response_item' && payload.type === 'web_search_call' && payload.status === 'completed') {
      const action = payload.action;
      const link = action?.type === 'open_page' && facts.page(action.url, action.title);
      if (link) this.push({ kind: 'action', verb: 'Fetched', status: 'ok', ts, chip: hostOf(link.url), pages: [link] });
    } else if (obj.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(payload.type)) {
      let name = payload.name || 'Tool';
      let input = payload.arguments ?? payload.input ?? {};
      let code = false;
      if (typeof input === 'string') {
        // A patch sent as itself is text to apply: a call it edits is not a call.
        const snippet = name === 'apply_patch' ? null : codexToolSnippet(input);
        if (snippet) ({ name, input } = snippet);
        else { try { input = JSON.parse(input); } catch { input = { command: input }; } }
        code = payload.type === 'custom_tool_call' && (Boolean(snippet) || name === 'exec');
      }
      if (code) this.codexCodeMode = true;
      if (input.cmd && !input.command) input.command = input.cmd;
      // A connected server's tool: codex names the server beside it.
      const server = /^mcp__(.+?)_*$/.exec(payload.namespace || '')?.[1];
      if (server && !name.startsWith('mcp__')) name = `mcp__${server}__${name}`;
      const tool = { name, input };
      const raw = actionForToolUse(tool);
      const action = this.push({ kind: 'action', toolId: payload.call_id || payload.id || null, status: 'run', ts, ...raw });
      if (action.toolId) this.pendingTools.set(action.toolId, action);
      // A script of saved helpers (`await eval(load("run"))(...)`, half of all rows
      // in the December logs) or a patch built in code names nothing readable.
      this.codexUnnamed = code && (name === 'exec' || (name === 'apply_patch' && !raw.chip)) ? { row: action, raw } : null;
      if (name === 'exec_command' && typeof input.command === 'string') {
        const rows = this.codexNamed.get(input.command) || [];
        rows.push(action);
        this.codexNamed.set(input.command, rows);
      }
      if (name === 'apply_patch') this.codexPatchRows.push({ callId: action.toolId, row: action, names: patchedNames(patchedFiles(input.input ?? input.patch ?? input.command)) });
      this.header.lastSignal = 'tool-pending';
    } else if (obj.type === 'response_item' && ['function_call_output', 'custom_tool_call_output'].includes(payload.type)) {
      const action = this.pendingTools.get(payload.call_id);
      if (action) {
        action.status = action.codexStatus || (codexOutputFailed(payload.output) ? 'err' : 'ok');
        if (!action.stepId) facts.result(action, payload.output);
        if (ts && !codexOutputRunning(payload.output)) action.endTs = ts;
        // A cell that is still running can yet report its change; any other has.
        if (!codexOutputRunning(payload.output)) this.codexPatchRows = this.codexPatchRows.filter((entry) => entry.callId !== payload.call_id);
        // The row took the name of work that went well, and the script failed after it.
        if (this.codexUnnamed?.row === action && this.codexUnnamed.taken && codexOutputFailed(payload.output)) {
          this.push({ kind: 'action', toolId: null, status: 'err', ts, ...this.codexUnnamed.raw });
        }
        this.pendingTools.delete(payload.call_id);
        changed.push(action.key);
      }
    } else if (obj.type === 'event_msg' && ['task_complete', 'task_completed'].includes(payload.type)) {
      // A task that failed (codex gave up on the service, the stream broke) has no
      // reply to show: without this line the window just stops and reads finished.
      if (payload.error) {
        const message = clip(String(payload.error.message || 'The task failed.').trim(), 400);
        this.push({ kind: 'note', tone: 'warn', text: message, ts });
        this.header.turnError = { message, ts };
      }
      this.endCodexTask(payload.error ? 'error' : 'complete', ts, changed);
    } else if (obj.type === 'compacted') {
      this.noteCompaction(ts);
    } else if (obj.type === 'event_msg' && payload.type === 'turn_aborted') {
      this.push({ kind: 'note', text: 'Interrupted', ts });
      this.endCodexTask('aborted', ts, changed);
    }
    return changed;
  }

  // A prompt opens a task. A message typed while the task runs is written without
  // a new task_started: it joins the open task, whose clock and tokens stay with
  // the prompt that began it. Trusted only once a start has been seen: a parse
  // that begins mid-session, and the oldest logs, keep one task per message.
  codexPrompt(block) {
    const steer = Boolean(this.codexTaskOpen && this.turn && this.codexSawTaskStart && !this.codexPromptExpected);
    const row = this.push(steer ? { ...block, steer: true } : block);
    if (!steer) this.startTurn(row, block.ts);
    this.codexPromptExpected = false;
    this.header.lastSignal = 'user-turn';
  }

  // How the last task ended: 'complete', 'aborted' or 'error' (with turnError),
  // null while one runs.
  endCodexTask(how, ts, changed) {
    // A turn that failed or was interrupted leaves its calls unanswered; without
    // this the window said "Running ..." for as long as the process lived.
    if (how !== 'complete') {
      for (const action of this.pendingTools.values()) {
        action.status = 'err';
        changed.push(action.key);
      }
      this.pendingTools.clear();
    }
    this.header.turnEnd = how;
    if (how !== 'error') this.header.turnError = null;
    this.header.lastSignal = 'idle';
    this.codexTaskOpen = false;
    this.codexPromptExpected = false;
    this.settleCodexTurn(ts, changed);
  }

  // A command or an edit Codex reports: it corrects the row that named it, takes
  // over the running cell's row when that names nothing, or gets a row of its own.
  // `stepId` is the record that holds the command's own output (step-detail.js).
  drawCodexWork(drawn, status, ts, changed, named = null, stepId = null) {
    const cell = this.codexUnnamed;
    const free = cell && !cell.taken && this.pendingTools.has(cell.row.toolId);
    const row = named || (free ? cell.row : null);
    const own = stepId ? { stepId } : {};
    if (!row) { this.push({ kind: 'action', toolId: null, status, ts, ...own, ...drawn }); return; }
    if (row === cell?.row) cell.taken = true;
    for (const field of ['pill', 'cv', 'diff', 'said', 'saying']) delete row[field];
    Object.assign(row, drawn, own, { codexStatus: status });
    if (!row.toolId || !this.pendingTools.has(row.toolId)) row.status = status;
    changed.push(row.key);
  }

  failCodexCall(callId, changed) {
    const row = callId && (this.pendingTools.get(callId) || this.blocks.findLast((block) => block.toolId === callId));
    if (!row) return;
    row.codexStatus = 'err';
    if (this.pendingTools.has(callId)) return; // its output is still to come and settles it
    row.status = 'err';
    changed.push(row.key);
  }

  typedPrompt(text, ts) {
    const peer = !this.keepSenderLine && typedSenderParts(text);
    return { kind: 'user', text: clipProse(peer ? peer.body : text), ts,
      ...(peer ? { peer: true, peerFrom: peer.from } : {}) };
  }

  applyCursorLine(obj) {
    const ts = obj.timestamp || null;
    const changed = [];
    if (obj.type === 'turn_ended') { this.header.lastSignal = 'idle'; return changed; }
    const content = obj.message?.content;
    if (!Array.isArray(content)) return changed;
    if (obj.role === 'user') {
      for (const part of content) {
        if (part?.type !== 'text' || !part.text) continue;
        const framed = String(part.text).match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/i);
        const text = framed?.[1]?.trim() || (String(part.text).startsWith('<') ? null : part.text);
        if (text) this.push(this.typedPrompt(text, ts));
      }
      this.header.lastSignal = 'user-turn';
      return changed;
    }
    if (obj.role !== 'assistant') return changed;
    for (const part of content) {
      if (part?.type === 'thinking' || part?.type === 'reasoning') {
        const text = String(part.thinking || part.text || '').trim();
        if (text) this.push({ kind: 'progress', text: clipProse(text), ts: obj.timestamp || null });
      } else if (part?.type === 'text' && part.text) this.push({ kind: 'assistant', text: clipProse(part.text), ts: obj.timestamp || null });
      else if (part?.type === 'tool_use') {
        const action = this.push({ kind: 'action', toolId: part.id || null, status: 'run', ts, ...actionForToolUse(part) });
        if (part.id) this.pendingTools.set(part.id, action);
      } else if (part?.type === 'tool_result') {
        const action = this.pendingTools.get(part.tool_use_id);
        if (action) { settleClaudeRow(action, part, obj.toolUseResult); if (ts) action.endTs = ts; this.pendingTools.delete(part.tool_use_id); changed.push(action.key); }
      }
    }
    if (this.pendingTools.size) this.header.lastSignal = 'tool-pending';
    else if (content.some((part) => part?.type === 'text' || part?.type === 'tool_result')) this.header.lastSignal = 'idle';
    return changed;
  }

  // Antigravity's transcript_full.jsonl: one step per line, { step_index, source,
  // type, status, created_at, ... } (measured 2026-11-23 over every record in a
  // real corpus: USER_INPUT, PLANNER_RESPONSE, GENERIC, SYSTEM_MESSAGE).
  //  - USER_INPUT: the typed words inside <USER_REQUEST> (unwrapUserRequest).
  //  - PLANNER_RESPONSE: the model's step. `content` with no `tool_calls` is the
  //    answer and ends the turn (no real step carried both). `tool_calls` are
  //    action rows; each carries { name, args }. `model` is the slug the step
  //    ran on (header chip + effort), the token counts are the prompt size.
  //    A thinking field belongs to the progress row, separate from content.
  //  - GENERIC: a result by step number, occasionally ahead of the call.
  //  - CHECKPOINT: the conversation was compacted.
  //  - SYSTEM_MESSAGE: agents, background results, or a server restart.
  applyGeminiLine(obj, record = this.record) {
    const changed = [];
    const ts = obj.created_at || null;
    if (ts && (!this.header.lastEventTs || Date.parse(ts) >= Date.parse(this.header.lastEventTs))) this.header.lastEventTs = ts;
    if (obj.type === 'USER_INPUT') {
      this.geminiPrompt(obj.step_index, ts);
      this.header.turnEnd = this.header.turnError = null;
      // agy 1.6 can submit just the attachment. Keep references lazy like Codex's local pictures.
      const media = Array.isArray(obj.media) ? obj.media : [];
      const images = media.map(item => localImageRef(item?.uri)).filter(Boolean);
      const text = unwrapUserRequest(obj.content) || (media.length > images.length ? '(attached media)' : '');
      if (!text && !images.length) return changed;
      const peer = typedSenderParts(text);
      const prompt = this.push({ kind: 'user', text: clipProse(peer ? peer.body : text), ts, ...(images.length ? { images } : {}),
        ...(peer ? { peer: true, peerFrom: peer.from } : {}) });
      this.startTurn(prompt, ts);
      this.header.lastSignal = 'user-turn';
    } else if (obj.type === 'PLANNER_RESPONSE') {
      this.noteGeminiUsage(obj, changed);
      const parts = geminiModelParts(obj.model);
      if (parts && this.geminiStepModel && this.geminiStepModel.model.id !== parts.id) this.resetGeminiContext();
      if (parts) {
        this.geminiStepModel = { model: { id: parts.id, name: geminiModelName(parts.family), tone: 'other' }, effort: parts.effort };
        if (ts && Number.isFinite(Date.parse(ts))) this.geminiLastStepMs = Date.parse(ts);
        // The model the session was given (setGeminiChosenModel) outranks the one this step ran on.
        if (!this.geminiChosen) {
          this.header.model = this.geminiStepModel.model;
          if (parts.effort) this.header.effort = parts.effort;
        }
      }
      const tokens = (Number(obj.input_tokens) || 0) + (Number(obj.cache_read_tokens) || 0);
      if (tokens > 0) {
        this.header.contextTokens = tokens;
        this.contextCounted = true;
        this.geminiAwaitUsage = this.geminiCheckpoint = false;
      }
      if (geminiTurn(obj) === 'failed') {
        const aborted = canceledStep(obj);
        const partial = obj.error ? String(obj.content || '').trim() : '';
        if (partial) this.push({ kind: 'assistant', text: clipProse(partial), ts });
        this.endGeminiTurn(aborted ? 'aborted' : 'error', obj.error?.message || obj.error || obj.content, ts, changed);
        return changed;
      }
      // A step after a failed one: agy tried again, and the turn goes on.
      this.header.turnEnd = this.header.turnError = null;
      const thought = typeof obj.thinking === 'string' ? obj.thinking.trim() : '';
      if (thought) this.push({ kind: 'progress', text: clipProse(thought), ts });
      const text = typeof obj.content === 'string' ? obj.content.trim() : '';
      if (text) this.push({ kind: 'assistant', text: clipProse(text), ts });
      const calls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
      calls.forEach((call, index) => {
        const toolId = `gemini-${obj.step_index ?? this.seq}-${index}`;
        const tool = geminiToolUse(call);
        const action = this.pushToolRow({ ...tool, id: toolId }, ts);
        if (wantsReview(call?.args)) action.forReview = true;
        this.pendingTools.set(toolId, action);
        const answer = answerIndex(obj, index);
        if (answer === null) return;
        // Keep the byte range, not the output. Both records are checked again on a click.
        if (record) action.stepId = [toolId, record.at, record.end].join(':');
        const roles = call?.name === 'invoke_subagent' ? rolesOf(call.args || {}) : [];
        const append = call?.args?.Append === true;
        const overwrite = call?.args?.Overwrite === true;
        if (tool.name === 'Write') {
          action.diff = buildDiffPreview([], linesOf(tool.input.content));
        }
        this.turnCards?.noteToolUse(tool.name === 'Edit' ? 'MultiEdit' : tool.name, tool.input, toolId);
        this.geminiCalls.set(answer, { toolId, name: call?.name, roles, append, overwrite, file: tool.input.file_path });
        const early = this.geminiEarly.get(answer);
        if (early) { this.geminiEarly.delete(answer); changed.push(...this.applyGeminiLine(early.obj, early.record)); }
      });
      if (this.pendingTools.size) this.header.lastSignal = 'tool-pending';
      else if (!calls.length && text) this.endGeminiTurn('complete', null, ts, changed);
    } else if (obj.type === 'GENERIC') {
      const call = this.geminiCalls.get(obj.step_index);
      const numbered = Number.isInteger(obj.step_index);
      if (!call && numbered) {
        this.geminiEarly.set(obj.step_index, { obj, record });
        if (this.geminiEarly.size > 50) this.geminiEarly.delete(this.geminiEarly.keys().next().value);
      }
      const toolId = call ? call.toolId : numbered ? null : this.pendingTools.keys().next().value;
      this.geminiCalls.delete(obj.step_index);
      const action = this.pendingTools.get(toolId);
      if (action) {
        if (this.geminiReviewPending?.delete(toolId)) this.header.reviewRevision = record?.end ?? this.seq;
        if (record && action.stepId) action.stepId += ':' + record.at + ':' + record.end;
        const outcome = geminiResult(obj, call?.name);
        if (obj.status === 'RUNNING' && !outcome.failed) {
          action.status = 'ok';
          if (action.saying) action.said = action.saying;
          action.pill = { text: 'in the background', tone: 'ok' };
          if (call) this.geminiBackground.set(obj.step_index, action);
        } else {
          this.settleGeminiRow(action, outcome, ts);
          const confirmed = obj.status === 'DONE' && !outcome.failed;
          if (action.verb === 'Wrote' && confirmed && call?.file) {
            const kind = geminiWrite({ Append: call.append }, outcome.text);
            action.changes = [{ path: call.file, created: kind === 'create' }];
            action.said = { append: 'Appended to', whole: call.overwrite ? 'Overwrote' : 'Wrote', create: 'Created' }[kind];
          }
          if (action.plan && confirmed) {
            const todos = action.plan.map(item => ({ ...item, content: item.subject }));
            this.turnCards?.applyTaskTool('TodoWrite', { todos }, null, ts, changed);
          }
          this.turnCards?.noteToolResult(toolId, { failed: !confirmed, diff: action.diff }, ts, changed);
          if (confirmed && (call?.name === 'generate_image' || call?.roles.length)) this.geminiPictures(action, obj.content, changed, obj.media);
        }
        if (call?.roles.length) helpersStarted(obj.content).forEach((id, i) => {
          this.geminiHelpers.set(id, { role: call.roles[i], key: action.key });
        });
        this.pendingTools.delete(toolId);
        changed.push(action.key);
        this.header.lastSignal = this.pendingTools.size ? 'tool-pending' : 'user-turn';
      }
      // Escape on 1.6.7 wrote only a canceled GENERIC. No Stop fired.
      if (canceledStep(obj)) this.endGeminiTurn('aborted', null, ts, changed);
    } else if (obj.type === 'CHECKPOINT') {
      this.noteGeminiUsage(obj, changed);
      this.resetGeminiContext();
      this.geminiCheckpoint = true;
      this.noteCompaction(ts);
    } else if (isStopNotice(obj)) {
      for (const action of this.geminiBackground.values()) {
        action.status = 'err';
        action.pill = { text: 'stopped', tone: 'dim' };
        changed.push(action.key);
      }
      this.geminiBackground.clear();
      if (this.header.lastSignal !== 'idle') this.endGeminiTurn('aborted', null, ts, changed);
    } else if (obj.type === 'SYSTEM_MESSAGE') {
      const message = geminiMessage(obj);
      if (message?.agent) {
        if (obj.step_index === 0) this.geminiHelpers.set(message.agent, { role: 'The agent that started it' });
        const helper = this.geminiHelpers.get(message.agent);
        const row = this.push({ kind: 'user', text: clipProse(message.text), ts, peer: true, peerFrom: helper?.role || 'Another agent' });
        if (helper?.key) this.geminiPictures(this.blocks.find(b => b.key === helper.key), message.text, changed);
        if (!this.turn || this.header.turnEnd) this.startTurn(row, ts);
      }
      const action = message?.ended ? this.geminiBackground.get(message.task) : null;
      if (action) {
        this.geminiBackground.delete(message.task);
        if (record && action.stepId) action.stepId = [...action.stepId.split(':').slice(0, 3), record.at, record.end].join(':');
        this.settleGeminiRow(action, message.outcome, ts);
        changed.push(action.key);
      }
      if (message && !this.pendingTools.size) {
        this.header.turnEnd = this.header.turnError = null;
        this.header.lastSignal = 'user-turn';
      }
    }
    return changed;
  }

  noteGeminiUsage(obj, changed) {
    const id = Number.isInteger(obj.step_index) ? String(obj.step_index) : null;
    const previous = id && this.turn?.outputs.get(id) || 0;
    if (Number.isFinite(obj.output_tokens)) this.geminiOutput += Math.max(0, obj.output_tokens - previous);
    this.noteTurnUsage({ id, usage: obj }, obj.created_at, changed);
  }

  resetGeminiContext() {
    this.header.contextPct = this.header.contextTokens = this.learnedWindow = null;
    this.contextCounted = false;
    this.geminiAwaitUsage = true;
  }

  settleGeminiRow(action, outcome, ts) {
    const { text, failed, refused, canceled, unknown } = outcome;
    action.status = failed ? 'err' : unknown ? 'unknown' : 'ok';
    if (ts) action.endTs = ts;
    if (refused) action.refused = true;
    if (failed && action.said) action.said = clip(unfinished(DESCRIBED.get(action), refused) || action.said, 200);
    if (action.verb === 'Ran') delete action.pill;
    if (!refused && !unknown) facts.result(action, text);
    settlePill(action, outcome, action.tests, failed);
    if (canceled || unknown) action.pill = { text: canceled ? 'stopped' : 'outcome unknown', tone: 'dim' };
  }

  applyGeminiStop(stop, changed) {
    if (!stop || stop.at <= this.geminiStopAt || stop.at < Date.parse(this.header.lastEventTs)) return;
    this.geminiStopAt = stop.at;
    const { terminationReason: reason, error } = stop;
    const limit = {
      MAX_INVOCATIONS: 'Gemini reached its request limit.',
      MAX_FORCED_INVOCATIONS: 'Gemini reached its retry limit.',
      MAX_TOKEN_BUDGET_EXCEEDED: 'Gemini reached its token limit.',
    }[reason];
    const how = reason === 'USER_CANCELED' ? 'aborted' : error || limit || reason === 'ERROR' ? 'error' : 'complete';
    if (stop.fullyIdle) {
      // Idle alone says nothing of how an unreported command ended.
      for (const action of this.geminiBackground.values()) {
        action.status = 'unknown';
        action.pill = { text: 'outcome unknown', tone: 'dim' };
        changed.push(action.key);
      }
      this.geminiBackground.clear();
    }
    // A successful Stop can leave background commands running.
    if (how !== 'complete' || !this.pendingTools.size) this.endGeminiTurn(how, error || limit, new Date(stop.at).toISOString(), changed);
  }

  endGeminiTurn(how, reason, ts, changed) {
    if (this.header.turnEnd === 'error' || this.header.turnEnd === 'aborted') return;
    if (how !== 'complete') {
      for (const action of this.pendingTools.values()) {
        action.status = 'err';
        action.pill = { text: 'stopped', tone: 'dim' };
        changed.push(action.key);
      }
      this.pendingTools.clear();
      this.geminiCalls.clear();
      this.geminiEarly.clear();
      const message = clip(String(reason || (how === 'aborted' ? 'Interrupted' : 'The task failed.')).trim(), 400);
      if (how === 'error') this.header.turnError = { message, ts };
      this.push({ kind: 'note', tone: 'warn', text: message, ts });
    }
    this.header.turnEnd = how;
    this.header.lastSignal = 'idle';
  }

  // agy 1.6.7 keeps the abandoned bytes. Only a new USER_INPUT at an old position proves a rewind.
  geminiPrompt(index, ts) {
    if (!Number.isInteger(index)) return;
    const prompts = this.geminiPrompts;
    if (prompts.length && prompts.at(-1).index >= index) {
      let first;
      while (prompts.length && prompts.at(-1).index >= index) first = prompts.pop();
      if (this.record && first.at != null) this.geminiOmitted.push([first.at, this.record.at]);
      this.blocks = this.blocks.filter(row => {
        const seq = seqOf(row);
        if (seq < first.seq) return true;
        this.counts[pool(row)]--;
        this.places.delete(seq);
        this.runFor.delete(seq);
        this.runs.delete(seq);
        this.releaseBlock(row);
        return false;
      });
      this.geminiOutput = first.output;
      this.geminiReviewPending = null;
      this.header.reviewRevision = this.record?.at ?? this.seq;
      this.currentRun = null;
      this.geminiCalls.clear();
      this.geminiEarly.clear();
      this.geminiBackground.clear();
      this.geminiHelpers.clear();
      if (this.turnCards) {
        const cards = new TurnCards(this, { edits: this.turnCards.drawEdits, whole: true });
        cards.turnNo = this.blocks.at(-1)?.turnNo || 0;
        cards.seedTasks(this.blocks.findLast(row => row.kind === 'tasks'));
        this.turnCards = cards;
      }
      this.resetGeminiContext();
      this.life = ++parserLives;
      if (this.header.completeFrom) this.header.completeFrom.life = this.life;
      if (first.index !== index) this.push({ kind: 'note', tone: 'warn', text: 'Gemini rewound this chat. The exact point is missing.', ts });
    }
    prompts.push({ index, seq: this.seq, at: this.record?.at, output: this.geminiOutput });
  }

  // Working state, computed at read time: a turn is in flight when the model
  // owes a reply or a tool result is outstanding and its owner is alive. With
  // no exact owner beacon, transcript recency remains the fallback.
  workingState(fileMtimeMs, now = Date.now(), processAlive = null) {
    const inFlight = this.header.lastSignal === 'tool-pending'
      || this.header.lastSignal === 'user-turn';
    if (!inFlight || processAlive === false) return { working: false, text: null };
    const fresh = fileMtimeMs && (now - fileMtimeMs) < 180_000;
    if (processAlive !== true && !fresh) return { working: false, text: null };
    if (this.header.lastSignal === 'tool-pending') {
      const pending = [...this.pendingTools.values()].pop();
      if (!pending) return { working: true, text: 'Working…' };
      // A described command reads the way the CLI's own screen says it
      // ("Installing py-spy into C:\tools…"); anything else is verb + chip.
      const doing = PRESENT_TENSE[pending.verb] || `Running ${pending.verb.toLowerCase()}`;
      const what = pending.saying || (pending.chip ? `${doing} ${pending.chip}` : doing);
      // A long command's chip is already clipped with its own "…"; adding
      // another drew "2>/dev/n……" in the header (2026-10-24).
      return { working: true, text: clip(what.endsWith('…') ? what : `${what}…`, 90) };
    }
    if (this.header.lastSignal === 'user-turn') return { working: true, text: 'Thinking…' };
    return { working: false, text: null };
  }
}

// Incremental line feed: bytes arrive in arbitrary chunks; hold the trailing
// partial line until its newline shows up.
class LineBuffer {
  // Hold unfinished records as bytes. The read buffer is reused, so only
  // copy its trailing fragment. Advance by file bytes even on blank lines.
  constructor(at = 0) { this.pending = []; this.at = at; this.starts = []; }
  get rest() { return Buffer.concat(this.pending).toString('utf8'); }
  feed(chunk) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const whole = [];
    this.starts = [];
    let start = 0, end;
    while ((end = bytes.indexOf(10, start)) !== -1) {
      let record = bytes.subarray(start, end);
      if (this.pending.length) {
        this.pending.push(record);
        record = Buffer.concat(this.pending);
        this.pending = [];
      }
      const line = record.toString('utf8');
      if (line.trim()) { whole.push(line); this.starts.push(this.at); }
      this.at += record.length + 1;
      start = end + 1;
    }
    if (start < bytes.length) this.pending.push(Buffer.from(bytes.subarray(start)));
    return whole;
  }
}

// Resume the same bounded parser across the skipped prefix and live tail.
// The standalone prefix helper can also ask for just recent user messages.
const MAX_PREFIX_USER_BLOCKS = 40;
const PREFIX_IMAGE_LINE = /"type"\s*:\s*"image"/;
const SOURCE_RECORD = Symbol('source-record');

// Both closing and reloading release live parsers. Keep only a compact
// snapshot of the prefix at a whole record for a later open or extension.
const PREFIX_CACHE_MAX_ENTRIES = 16;
const PREFIX_CACHE_MAX_BYTES = 24 * 1024 * 1024;
// Interior 4 KB samples hashed besides the first and last 4 KB of the covered
// range. Transcripts are append-only JSONL, and that contract is what makes a
// cached scan reusable; these samples (and a same-size file whose mtime moved)
// catch an in-place rewrite of the middle in practice, without reading the
// prefix again. They are a check, not a proof: a rewrite that leaves every
// sampled range byte-identical is not detected.
const PREFIX_INTERIOR_SAMPLES = 6;
const PREFIX_FINGERPRINT_BYTES = 4096;
const prefixCache = new Map(); // `${provider}\0${path}` -> { packed, endOffset, fp, identity }; Map order is the LRU order
const prefixLocks = new Map(); // same key -> promise of the work in flight (one scan per file at a time)
const prefixScanStats = { scans: 0, reverseBytes: 0, bytesStreamed: 0, hits: 0, extended: 0, misses: 0 };

function newPrefixScan(provider) {
  return { conversation: new TranscriptParser(provider) };
}

// A typed Claude prompt settles an earlier queue and begins a new turn.
// Count only candidate rows while walking backwards. The forward parser
// below verifies all three allowances before a cut can be used.
async function tailBoundary(handle, end) {
  let messages = 0, steps = 0, thoughts = 0;
  let span = MAX_INITIAL_BYTES, right = end;
  let sawTyped = false;
  let pause = performance.now();
  while (right > 0) {
    const left = Math.max(0, right - span);
    const part = Buffer.allocUnsafe(right - left);
    const { bytesRead } = await handle.read(part, 0, part.length, left);
    prefixScanStats.reverseBytes += bytesRead;
    if (bytesRead !== part.length) return 0;
    // A program-led log may have no typed turn at all. Probe at most
    // two chunks (1 + 2 MiB) for the marker before falling back to one
    // forward pass. An absent or split marker only loses the shortcut.
    if (!sawTyped) {
      sawTyped = part.includes('"promptSource":"typed"') || part.includes('"name":"harbor-input"');
      if (!sawTyped && (left === 0 || end - left >= 3 * MAX_INITIAL_BYTES)) return 0;
    }
    const bytes = part;
    const ends = [];
    for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, i + 1)) ends.push(i + 1);
    if (!ends.length || ends.at(-1) !== bytes.length) ends.push(bytes.length);
    for (let i = ends.length - 1; i >= (left ? 1 : 0); i--) {
      const start = ends[i - 1] || 0;
      const stop = ends[i];
      if (isApiRequestRecordBytes(bytes, start, stop)) continue;
      if (performance.now() - pause > 8) { await new Promise(setImmediate); pause = performance.now(); }
      const head = bytes.toString('latin1', start, Math.min(stop, start + 600));
      if (head.includes('"tool_result"')) continue;
      if (head.includes('"assistant"')) {
        if (head.includes('"thinking"') && !head.includes('"thinking":""')) thoughts++;
        if (head.includes('"tool_use"')) steps++;
        if (head.includes('"text"')) messages++;
      }
      if (messages >= MAX_BLOCKS && steps >= MAX_STEPS && thoughts >= MAX_THOUGHTS && head.includes('"user"')) {
        let row;
        try { row = JSON.parse(bytes.toString('utf8', start, stop)); } catch { continue; }
        if (row.type === 'user' && (row.promptSource === 'typed' || own.fromHarbor(row.origin)) && !row.isMeta && !row.isSidechain &&
            Number.isFinite(Date.parse(row.timestamp))) return left + start;
      }
    }
    // A straddling record is counted conservatively by its start only.
    right = left;
    span = Math.min(span * 2, 4 * MAX_INITIAL_BYTES);
  }
  return 0;
}

// Large tool results commonly contain a duplicate output and inline image
// bytes. A non-edit result needs only its message. Defer decoding pictures
// until we know which references the window actually retains.
const RESULT_COPY = Buffer.from(',"toolUseResult":');
const DATA = Buffer.from('"data":"');
function prefixRecord(line, parser) {
  if (parser.provider !== 'claude') return JSON.parse(line.toString());
  const head = line.toString('latin1', 0, 420);
  if (head.startsWith('{"type":"') && !/^\{"type":"(?:assistant|user|queue-operation|attachment|system)"/.test(head)) return null;
  if (line.length < 16384 || !head.includes('"tool_result"')) return JSON.parse(line.toString());
  const copy = line.indexOf(RESULT_COPY);
  const id = /"tool_use_id":"([^"]+)"/.exec(head)?.[1];
  const action = parser.pendingTools.get(id);
  const cut = copy > 0 && action && !['Edited', 'Wrote', 'Fetched', 'Searched web', 'Updated todos'].includes(action.verb) && line.subarray(0, copy).includes('"timestamp"') &&
    !line.subarray(420).includes('"tool_use_id"');
  const record = cut ? line.subarray(0, copy) : line;
  const data = record.indexOf(DATA);
  if (!cut && data < 0) return JSON.parse(line.toString());
  let text = '', start = 0;
  const blobs = [];
  for (let i = data; i >= 0; i = record.indexOf(DATA, start)) {
    const left = i + DATA.length;
    const right = record.indexOf(34, left);
    if (right < left || record[right - 1] === 92) return JSON.parse(line.toString());
    text += record.toString('utf8', start, left) + '@' + blobs.length;
    blobs.push(record.subarray(left, right));
    start = right;
  }
  let row;
  try { row = JSON.parse(text + record.toString('utf8', start) + (cut ? '}' : '')); }
  catch { return JSON.parse(line.toString()); }
  if (row.type !== 'user' || !Array.isArray(row.message?.content)) return JSON.parse(line.toString());
  let n = 0;
  for (const part of row.message.content) {
    if (!Array.isArray(part?.content)) continue;
    for (const image of part.content) {
      if (image?.type === 'image' && image.source?.data === '@' + n && n < blobs.length) {
        image.source.data = blobs[n++].toString('latin1');
      }
    }
  }
  return n === blobs.length ? row : JSON.parse(line.toString());
}

async function scanRecords(parser, file, from, to, firstOnly = false, visit = null) {
  if (to <= from) return;
  const stream = rolloutStream(file, { start: from, end: to - 1, highWaterMark: MAX_INITIAL_BYTES });
  // Keep slices until the newline. Repeatedly copying the growing front
  // of one large record costs the square of the number of chunks.
  let parts = [], carried = 0, at = from, pause = performance.now();
  for await (const part of stream) {
    const bytes = part;
    let start = 0, end;
    while ((end = bytes.indexOf(10, start)) !== -1) {
      const pos = start;
      start = end + 1;
      if (performance.now() - pause > 8) { await new Promise(setImmediate); pause = performance.now(); }
      const offset = at + pos - carried;
      let line;
      if (carried) {
        const skip = isApiRequestRecordBytes(parts[0]);
        if (!skip) {
          parts.push(bytes.subarray(0, end));
          line = Buffer.concat(parts, carried + end);
        }
        parts = [];
        carried = 0;
        if (skip) continue;
      } else {
        if (isApiRequestRecordBytes(bytes, pos, end)) continue;
        line = bytes.subarray(pos, end);
      }
      let obj;
      try { obj = prefixRecord(line, parser); } catch { continue; }
      if (!obj) continue;
      if (visit) {
        if (visit(obj, offset, at + start) === false) return;
      } else parser.applyAt(obj, offset, at + start, true);
      if (firstOnly && parser.counts.messages && parser.blocks.some((row) => row.kind === 'user' && !row.peer)) return;
    }
    if (start < bytes.length) {
      parts.push(bytes.subarray(start));
      carried += bytes.length - start;
    }
    at += bytes.length;
  }
}

async function seedTail(parser, file, offset, to) {
  if (offset) {
    const head = new TranscriptParser(parser.provider);
    await scanRecords(head, file, 0, offset, true);
    const opening = head.blocks.find((row) => row.kind === 'user' && !row.peer);
    if (opening) {
      const pos = head.places.get(seqOf(opening));
      parser.push(opening);
      parser.places.set(0, pos);
    }
    parser.missingUpTo(parser.seq - 1, offset - 1);
  }
  await scanRecords(parser, file, offset, to);
  return parser;
}

async function advancePrefixScan(state, filePath, from, to) {
  if (!(to > from)) return;
  prefixScanStats.scans += 1;
  let parser = state.conversation;
  let offset = from;
  if (!from && parser.provider === 'claude' && to > MAX_INITIAL_BYTES && !filePath.endsWith('.zst')) {
    const handle = await fsp.open(filePath, 'r');
    try { offset = await tailBoundary(handle, to); } finally { await handle.close(); }
  }
  if (from) await scanRecords(parser, filePath, from, to);
  else await seedTail(parser, filePath, offset, to);
  if (offset > from && (parser.counts.messages < MAX_BLOCKS || parser.counts.steps < MAX_STEPS || parser.counts.thoughts < MAX_THOUGHTS)) {
    offset = 0;
    parser = state.conversation = await seedTail(new TranscriptParser(parser.provider), filePath, 0, to);
  }
  prefixScanStats.bytesStreamed += to - offset;
  const opening = parser.blocks.find((row) => row.kind === 'user');
  let kept = 0;
  for (let i = parser.blocks.length - 1; i >= 0; i--) {
    const block = parser.blocks[i];
    if (!block.images?.length) continue;
    if (block === opening || ++kept <= MAX_PREFIX_IMAGE_BLOCKS) {
      for (const ref of block.images) commitImageRef(ref);
      if (kept % 4 === 0) await new Promise(setImmediate);
    } else {
      for (const ref of block.images) releaseImageRef(ref);
      block.images = [];
    }
  }
}

function snapshotPrefixScan(state, maxUserBlocks) {
  // Each opening owns its parser. Any shared snapshot is already packed.
  const parser = state.conversation;
  const stale = parser.blocks.some((row) => row.images?.some((image) => !renewLocalImage(image.id, parser.localFiles?.get(image.id)) && !imageStore.has(image.id)));
  if (maxUserBlocks === null) return { parser, stale };
  const users = parser.blocks.filter((row) => row.kind === 'user' && !row.peer);
  const keep = new Set(users.slice(-maxUserBlocks));
  if (users.length) keep.add(users[0]);
  const blocks = parser.blocks.filter((row) => keep.has(row) || row.images?.length || stepRows.isReply(row));
  const held = new Set(blocks);
  for (const row of blocks) {
    Object.defineProperty(row, SOURCE_RECORD, { value: row.key });
    delete row.key;
  }
  const pending = parser.queuePending.map((item) => ({ ...item, block: held.has(item.block) ? item.block : null }));
  const byText = [...parser.queuedByText].filter(([, row]) => held.has(row));
  const dequeued = held.has(parser.dequeuedUser?.block) ? parser.dequeuedUser : null;
  return { blocks, queue: { pending, byText, dequeued }, stale };
}

// Preserve Map keys and shared row references, including a queued prompt
// or a pending tool. Keep no second graph of strings and parser objects.
async function packPrefix(state) {
  const parser = state.conversation;
  if (parser.provider === 'gemini' || parser.provider === 'codex') {
    const files = new Map();
    for (const row of parser.blocks) for (const { id } of row.images || []) {
      const file = localImagePath(id) || parser.localFiles?.get(id);
      if (file) files.set(id, file);
    }
    parser.localFiles = files;
  }
  const compressed = await deflate(serialize(state.conversation), { level: 1 });
  // zlib can return a slice of a much larger allocation.
  const buffer = Buffer.allocUnsafeSlow(compressed.length);
  compressed.copy(buffer);
  return buffer;
}

function prefixCacheBytes() {
  let total = 0;
  for (const entry of prefixCache.values()) total += entry.packed.length;
  return total;
}

function trimPrefixCache() {
  let total = prefixCacheBytes();
  for (const [key, entry] of prefixCache) {
    if (prefixCache.size <= PREFIX_CACHE_MAX_ENTRIES && total <= PREFIX_CACHE_MAX_BYTES) break;
    prefixCache.delete(key);
    total -= entry.packed.length;
  }
}

// First/last 4 KB hashes of the file up to `end`, and whether `end` follows a
// newline (the only offsets a scan may be resumed from). null when the file is
// shorter than `end`.
async function prefixFingerprint(handle, end) {
  const length = Math.min(PREFIX_FINGERPRINT_BYTES, end);
  const head = Buffer.alloc(length);
  const tail = Buffer.alloc(length);
  const first = await handle.read(head, 0, length, 0);
  if (first.bytesRead !== length) return null;
  const hash = (buffer) => crypto.createHash('sha1').update(buffer).digest('hex');
  const mid = crypto.createHash('sha1');
  if (end > 2 * length) {
    const sample = Buffer.alloc(length);
    for (let k = 1; k <= PREFIX_INTERIOR_SAMPLES; k += 1) {
      const at = Math.min(end - length, Math.floor((end * k) / (PREFIX_INTERIOR_SAMPLES + 1)));
      const got = await handle.read(sample, 0, length, at);
      if (got.bytesRead !== length) return null;
      mid.update(sample);
    }
  }
  // In ascending order a packed conversation needs a single pass.
  const last = await handle.read(tail, 0, length, end - length);
  if (last.bytesRead !== length) return null;
  return { head: hash(head), tail: hash(tail), mid: mid.digest('hex'), newline: tail[length - 1] === 0x0a };
}

async function buildPrefixSeed(key, filePath, endOffset, provider, maxUserBlocks, useCache, cold) {
  let handle = null;
  let fp = null;
  let identity = '';
  let fileSize = -1;
  let fileMtimeMs = -1;
  if (useCache) {
    try {
      handle = await openRollout(filePath);
      const stat = await handle.stat();
      identity = stat.ino ? `${stat.dev}:${stat.ino}` : '';
      fileSize = stat.size;
      fileMtimeMs = stat.mtimeMs;
      if (stat.size >= endOffset) fp = await prefixFingerprint(handle, endOffset);
    } catch { fp = null; }
  }
  try {
    const cacheable = Boolean(useCache && fp && fp.newline);
    let cached = cacheable ? prefixCache.get(key) : null;
    if (cached && cached.endOffset <= endOffset) {
      // A file the same size as when it was scanned, with a different mtime,
      // was rewritten, not appended to.
      let matches = cached.identity === identity && !(fileSize === cached.fileSize && fileMtimeMs !== cached.fileMtimeMs);
      if (matches) {
        const old = cached.endOffset === endOffset ? fp : await prefixFingerprint(handle, cached.endOffset).catch(() => null);
        matches = Boolean(old) && old.head === cached.fp.head && old.tail === cached.fp.tail && old.mid === cached.fp.mid;
      }
      if (matches) {
        const mode = cached.endOffset === endOffset ? 'hit' : 'extended';
        const state = newPrefixScan(provider);
        try {
          Object.assign(state.conversation, deserialize(await inflate(cached.packed)));
          if (mode === 'extended') {
            const packed = await cold(async () => {
              await advancePrefixScan(state, filePath, cached.endOffset, endOffset);
              return packPrefix(state);
            });
            cached.endOffset = endOffset;
            cached.fp = fp;
            cached.fileSize = fileSize;
            cached.fileMtimeMs = fileMtimeMs;
            cached.packed = packed;
          }
        } catch (error) {
          if (error.name !== 'AbortError') prefixCache.delete(key);
          throw error;
        }
        // Every validated reuse moves the whole-file stamp forward, so the
        // same-size-rewrite check compares against the file as last seen, not
        // as first scanned (Astra review round 2: a grown file whose tail start
        // stayed put kept a stale stamp, and a later same-size rewrite hit).
        cached.fileSize = fileSize;
        cached.fileMtimeMs = fileMtimeMs;
        const snapshot = snapshotPrefixScan(state, maxUserBlocks);
        if (!snapshot.stale) {
          prefixCache.delete(key);
          prefixCache.set(key, cached);
          trimPrefixCache();
          prefixScanStats[mode === 'hit' ? 'hits' : 'extended'] += 1;
          return { ...snapshot, mode };
        }
      }
      prefixCache.delete(key); // another file, a rewrite, or pictures the store no longer holds
    }
    return await cold(async () => {
      // From byte 0. A cached scan that reaches FURTHER than this caller keeps its place.
      const state = newPrefixScan(provider);
      await advancePrefixScan(state, filePath, 0, endOffset);
      prefixScanStats.misses += 1;
      const resident = prefixCache.get(key);
      if (cacheable && (!resident || resident.endOffset <= endOffset)) {
        prefixCache.delete(key);
        const packed = await packPrefix(state);
        if (packed.length <= PREFIX_CACHE_MAX_BYTES) prefixCache.set(key, { packed, endOffset, fp, identity, fileSize, fileMtimeMs });
        trimPrefixCache();
      }
      return { ...snapshotPrefixScan(state, maxUserBlocks), mode: 'miss' };
    });
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function getPrefixSeed(filePath, endOffset, provider = 'claude', maxUserBlocks = MAX_PREFIX_USER_BLOCKS, { cache = true, cold = (read) => read() } = {}) {
  if (!(endOffset > 0)) return { blocks: [], queue: { pending: [], byText: [], dequeued: null }, mode: 'empty' };
  const key = `${provider}\0${filePath}`;
  const previous = prefixLocks.get(key) || Promise.resolve();
  const run = previous.then(() => buildPrefixSeed(key, filePath, endOffset, provider, maxUserBlocks, cache, cold));
  const settled = run.then(() => {}, () => {});
  prefixLocks.set(key, settled);
  try { return await run; } finally { if (prefixLocks.get(key) === settled) prefixLocks.delete(key); }
}

function prefixCacheEntries() { return prefixCache.size; }

function clearPrefixSeedCache() {
  prefixCache.clear();
  for (const k of Object.keys(prefixScanStats)) prefixScanStats[k] = 0;
}

async function readPrefixBlocks(filePath, endOffset, provider = 'claude', { maxUserBlocks = MAX_PREFIX_USER_BLOCKS } = {}) {
  return (await getPrefixSeed(filePath, endOffset, provider, maxUserBlocks)).blocks;
}

// Both sides must own complete JSONL records. An arbitrary byte boundary
// dropped the crossing line from the prefix AND the tail, including prompts.
async function initialTailOffset(filePath, size) {
  let end = Math.max(0, size - MAX_INITIAL_BYTES);
  if (!end) return 0;
  const handle = await openRolloutTail(filePath, TAIL_SIGNAL_MAX_BYTES, end);
  try {
    while (end > 0) {
      const start = Math.max(0, end - 64 * 1024);
      const buffer = Buffer.alloc(end - start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      const newline = buffer.subarray(0, bytesRead).lastIndexOf(0x0a);
      if (newline >= 0) return start + newline + 1;
      end = start;
    }
    return 0;
  } finally { await handle.close(); }
}

// Read one chunk of the file ending at `endOffset` (a byte position that is
// always a real line-start boundary: either a live entry's tail-read offset,
// or a previously returned page's oldest block offset) and parse every full
// line inside it with a fresh, throwaway TranscriptParser. The first line of
// the chunk is discarded when `start > 0` since it is cut mid-line by our
// arbitrary chunk boundary, exactly like the live tailing reader's own
// `skipFirstPartial`. Splitting on raw '\n' bytes (never on decoded string
// length) keeps line-start offsets exact regardless of multi-byte UTF-8.
async function readChunkEndingAt(filePath, provider, endOffset, chunkSize, shared = null, deliveriesOnly = false) {
  const start = Math.max(0, endOffset - chunkSize);
  if (start >= endOffset) return { blocks: [], reachedStart: true };
  const handle = shared || await openRollout(filePath);
  let buffer;
  try {
    buffer = Buffer.alloc(endOffset - start);
    await handle.read(buffer, 0, buffer.length, start);
  } finally {
    if (!shared) await handle.close();
  }
  const lineRanges = [];
  let lineBegin = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 0x0a) {
      lineRanges.push([lineBegin, i]);
      lineBegin = i + 1;
    }
  }
  const parser = new TranscriptParser(provider, null, { deliveriesOnly });
  const firstLineIsPartial = start > 0;
  // Track by parser.seq, NOT parser.blocks.length: once a chunk pushes past
  // the class's own MAX_BLOCKS cap, push() evicts an old block for every new
  // one it appends, so the array length stops growing even though new blocks
  // keep landing at the tail. A length-delta check would silently stop
  // tagging blocks with their offset right at that point (every block from
  // there on read back as key "aundefined"); seq increments unconditionally
  // on every push, evicted or not, so it never loses track.
  let prevSeq = 0;
  for (let idx = 0; idx < lineRanges.length; idx += 1) {
    if (idx === 0 && firstLineIsPartial) continue;
    const [lineStart, lineEnd] = lineRanges[idx];
    if (isApiRequestRecordBytes(buffer, lineStart, lineEnd)) continue;
    const text = buffer.toString('utf8', lineStart, lineEnd).trim();
    if (!text) continue;
    let obj;
    try { obj = JSON.parse(text); } catch { continue; }
    // Up to 64 MB of lines pass through here and only the newest few blocks
    // are returned: store the pictures of the returned blocks only (see
    // readArchiveBlocksBeforeOffset), never those of the many that are dropped.
    if (provider === 'gemini') parser.applyAt(obj, start + lineStart, start + lineEnd + 1, true);
    else applyLineDeferred(parser, obj);
    const newSeq = parser.seq;
    if (newSeq > prevSeq) {
      const offset = start + lineStart;
      for (let i = parser.blocks.length - 1; i >= 0; i -= 1) {
        const block = parser.blocks[i];
        if (Number(block.key.slice(1)) < prevSeq) break;
        if (block._pageOffset === undefined) block._pageOffset = offset;
      }
    }
    prevSeq = newSeq;
  }
  return { blocks: parser.blocks, reachedStart: start === 0, parser };
}

// A page ends between two records, so the answer to its last steps can lie just past
// it, and those steps would read as running for ever. Only the records that answer
// them are applied, from the next megabyte.
const SETTLE_BYTES = 1024 * 1024;
async function settleSteps(parser, filePath, endOffset) {
  if (!parser?.pendingTools.size) return;
  const handle = await openRollout(filePath);
  let text = '';
  try {
    const buffer = Buffer.alloc(SETTLE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, endOffset);
    text = buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
  let at = endOffset;
  for (const line of text.split('\n')) {
    const start = at;
    at += Buffer.byteLength(line) + 1;
    if (!parser.pendingTools.size) return;
    const waiting = [...parser.pendingTools.keys()];
    if (parser.provider === 'gemini') {
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      if (obj.type === 'USER_INPUT') return;
      if (obj.type === 'GENERIC' && parser.geminiCalls.has(obj.step_index)) parser.applyAt(obj, start, at, true);
      continue;
    }
    if (!waiting.some((id) => line.includes(id)) || isApiRequestRecordLine(line)) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    applyLineDeferred(parser, obj);
  }
}

// Grow the read window backward from `endOffset` until at least `minCount`
// blocks are found or the start of the file is reached. Doubling keeps a
// short session's page cheap (one small chunk) while a page deep into a
// 100+MB file still terminates in a bounded number of reads.
async function readArchiveBlocksBeforeOffset(filePath, provider, endOffset, minCount, omitted = [], deliveriesOnly = false) {
  for (const [start, end] of omitted.slice().reverse()) {
    if (start < endOffset && endOffset <= end) endOffset = start;
  }
  if (!(endOffset > 0)) return { blocks: [], hasMore: false };
  let chunkSize = PAGE_CHUNK_START_BYTES;
  let result = { blocks: [], reachedStart: false };
  // A packed log: one decode serves every widening of this page.
  const shared = filePath.endsWith('.jsonl.zst') ? await openRolloutTail(filePath, PAGE_CHUNK_MAX_BYTES, endOffset) : null;
  try {
    for (;;) {
      result = await readChunkEndingAt(filePath, provider, endOffset, chunkSize, shared, deliveriesOnly);
      if (omitted.length) result.blocks = result.parser.blocks = result.blocks.filter(b => !omitted.some(([a, z]) => b._pageOffset >= a && b._pageOffset < z));
      if (messagesIn(result.blocks) >= minCount || result.reachedStart || chunkSize >= PAGE_CHUNK_MAX_BYTES) break;
      chunkSize *= 2;
    }
    const seq = result.parser?.seq;
    await settleSteps(result.parser, filePath, endOffset);
    // Whatever else those records hold belongs to what comes after the page.
    if (result.parser) result.blocks = result.parser.blocks.filter((block) => seqOf(block) < seq);
  } finally {
    await shared?.close();
  }
  const { blocks } = result;
  // Cut between records, never inside one: the next page ends where this one starts.
  let from = blocks.length - newestRows(blocks, minCount).length;
  // A page must be contiguous. If an older run exhausted its allowance,
  // end the next page just before the rows we actually retained here.
  if (result.parser?.missing) {
    const complete = blocks.findIndex((block) => seqOf(block) > result.parser.missing.seq);
    if (complete > from) from = complete;
  }
  while (from > 0 && blocks[from - 1]._pageOffset === blocks[from]._pageOffset) from -= 1;
  const trimmed = blocks.slice(from);
  const overflow = trimmed.length < blocks.length;
  const hasMore = overflow || !result.reachedStart;
  // One record can hold several rows: the first keeps the plain offset (the cursor
  // pageTranscript reads), the others add their place in it.
  const placed = new Map();
  for (const block of trimmed) {
    const nth = placed.get(block._pageOffset) || 0;
    placed.set(block._pageOffset, nth + 1);
    block.key = `a${block._pageOffset}${nth ? `.${nth}` : ''}`;
    delete block._pageOffset;
    commitBlockImages(block);
  }
  return { blocks: trimmed, hasMore };
}

// A SUB-AGENT'S WORK, SHOWN ON ITS "DELEGATED" ROW (2026-11-01: the Harbor
// view looked stuck, and the terminal view had to be checked every few
// minutes). The terminal draws a running sub-agent's
// tool calls under its Agent row; the main transcript holds only the Agent
// call and, at the end, its result, so the window showed one static row for
// the whole run (and a background agent's row turns "done" at once while it
// keeps working). Claude Code 2.1.316 writes each sub-agent to
// <session>/subagents/agent-<id>.jsonl beside agent-<id>.meta.json, whose
// toolUseId names the Agent call and whose finished flag turns true at the
// end. The row gets { running, quiet, finished, tools, now, partial }.
// Rules (Astra's round 3):
// - An agent first seen already finished is not read at all (an old session
//   opened late costs nothing). Every unfinished one stays followed, however
//   long it is quiet: silence is not death (a long tool, a model wait, its own
//   sub-agent), so 15 minutes without a write reads "quiet", not "done", and a
//   write after that makes it running again. A meta file with no transcript
//   yet is "starting" until the same 15 minutes pass.
// - A meta file is read once to learn its Agent call; one that names no row
//   of this window (a sub-agent's own sub-agents) is remembered and not read
//   again unless that row appears.
// - A child file that shrank is read again from the start; a gap too large to
//   read is skipped and the count marked "at least" (partial).
// - The follow state belongs to one parser: a rebuilt parser (truncation)
//   starts it fresh, and rows the parser evicts stop being followed.
const SUBAGENT_QUIET_MS = 15 * 60_000;
const SUBAGENT_READ_CAP = 32 * 1024 * 1024;
const yieldNow = () => new Promise((resolve) => setImmediate(resolve));
function subagentActionLabel(part) {
  const a = actionForToolUse(part);
  const lead = a.saying || a.said || a.verb || '';
  return clip([lead, a.said ? null : a.chip].filter(Boolean).join(' '), 120) || null;
}
async function readSubagentProgress(entry, now = Date.now()) {
  const parser = entry.parser;
  if (!parser?.delegations?.size) return [];
  if (entry.subagentsFor !== parser) { entry.subagents = new Map(); entry.subagentsFor = parser; }
  // Nothing left to follow: every delegation is finished or settled.
  const live = [...parser.delegations.values()].some((action) => !action.sub || !action.sub.finished);
  if (!live) return [];
  const dir = path.join(path.dirname(entry.path), entry.sessionId, 'subagents');
  let names;
  try { names = await fsp.readdir(dir); } catch { return []; }
  const changed = [];
  for (const name of names) {
    if (!name.endsWith('.meta.json')) continue;
    let state = entry.subagents.get(name);
    if (state?.settled) continue;
    // A meta file read before it named its Agent call is read again (Astra r4).
    if (state && !state.toolUseId) { entry.subagents.delete(name); state = null; }
    if (!state) {
      let meta;
      try { meta = JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8')); } catch { continue; }
      state = { toolUseId: meta?.toolUseId || null, finished: meta?.finished === true, read: false, offset: 0, tools: 0, now: null, partial: false, lines: new LineBuffer(), metaMtimeMs: now };
      try { state.metaMtimeMs = (await fsp.stat(path.join(dir, name))).mtimeMs; } catch { /* keep now */ }
      entry.subagents.set(name, state);
    }
    const action = state.toolUseId ? parser.delegations.get(state.toolUseId) : null;
    if (!action) continue; // not a row of this window (yet)
    if (!state.read) {
      state.read = true;
      // First sight of an agent that already finished: settle it unread.
      if (state.finished && !action.sub) {
        state.settled = true;
        action.sub = { running: false, quiet: false, finished: true, tools: null, now: null, partial: false };
        continue;
      }
    } else if (!state.finished) {
      try { state.finished = JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8'))?.finished === true; } catch { /* keep */ }
    }
    const file = path.join(dir, name.replace(/\.meta\.json$/, '.jsonl'));
    let mtimeMs = 0;
    try {
      const handle = await fsp.open(file, 'r');
      try {
        const stat = await handle.stat();
        mtimeMs = stat.mtimeMs;
        if (stat.size < state.offset) {
          // Replaced or truncated: count again from the start.
          Object.assign(state, { offset: 0, tools: 0, now: null, partial: false, lines: new LineBuffer() });
        }
        if (stat.size - state.offset > SUBAGENT_READ_CAP) {
          state.offset = stat.size;
          state.partial = true;
          state.lines = new LineBuffer();
        } else if (stat.size > state.offset) {
          const buffer = Buffer.alloc(stat.size - state.offset);
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, state.offset);
          state.offset += bytesRead;
          let sinceYield = 0;
          for (const line of state.lines.feed(buffer.subarray(0, bytesRead))) {
            if ((sinceYield += 1) >= 256) { sinceYield = 0; await yieldNow(); }
            if (!line.includes('"tool_use"')) continue;
            let obj;
            try { obj = JSON.parse(line); } catch { continue; }
            if (obj?.type !== 'assistant' || !Array.isArray(obj.message?.content)) continue;
            for (const part of obj.message.content) {
              if (part?.type !== 'tool_use') continue;
              state.tools += 1;
              state.now = subagentActionLabel(part) || state.now;
            }
          }
        }
      } finally { await handle.close(); }
    } catch { /* not written yet */ }
    const lastWrite = mtimeMs || state.metaMtimeMs;
    const quiet = !state.finished && now - lastWrite >= SUBAGENT_QUIET_MS;
    const running = !state.finished && !quiet;
    const sub = { running, quiet, finished: state.finished, tools: state.tools, now: running ? state.now : null, partial: state.partial };
    if (state.finished) state.settled = true;
    if (JSON.stringify(sub) !== JSON.stringify(action.sub || null)) {
      action.sub = sub;
      changed.push(action.key);
    }
  }
  return changed;
}

function createTranscriptProvider(options = {}) {
  const getSessionMeta = options.getSessionMeta;
  if (typeof getSessionMeta !== 'function') {
    throw new TypeError('createTranscriptProvider requires getSessionMeta');
  }
  // contextCacheDir holds per-session tee files written by the statusline
  // script; the tee carries the authoritative used_percentage straight from
  // Claude Code's context_window field, bypassing the transcript model-id gap.
  const contextCacheDir = options.contextCacheDir
    ?? path.join(os.homedir(), '.cache', 'harbor', 'context');
  // agy's model list (`agy models`, cached by gemini-model-catalog.js), which turns the label agy's status line names a
  // session's model by back into its id. Reread only when the file changes; a missing file maps nothing.
  const geminiModelsFile = options.geminiModelsFile ?? path.join(os.homedir(), '.cache', 'harbor', 'gemini-models.json');
  let geminiRowsCache = { mtimeMs: -1 };
  const geminiModelRows = (home) => {
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(geminiModelsFile).mtimeMs; } catch { return []; }
    if (mtimeMs !== geminiRowsCache.mtimeMs) geminiRowsCache = { mtimeMs, catalog: readGeminiCatalog(geminiModelsFile) };
    return readGeminiRows(geminiModelsFile, home, geminiRowsCache.catalog);
  };
  // The opt-in per-turn cards (turn-cards.js). Asked per open.
  const turnCardsWanted = () => { try { return Boolean(options.turnCards?.()); } catch { return false; } };
  const addTurnCards = async (entry) => {
    if (!entry.turnCards) return;
    entry.parser.turnCards = new TurnCards(entry.parser, { edits: options.editsCard !== false, whole: entry.offset === 0 });
    if (entry.provider === 'claude' && entry.offset > 0) entry.parser.turnCards.seedTasks(await readTaskDirSeed(options.taskHomes?.() || beaconHomes(), entry.sessionId).catch(() => null));
  };
  const watchFactory = options.watchFactory || ((target, listener) => watchPath(target, listener));
  // Where the Claude and Codex stores live; tests point it at a scratch home.
  const providerHome = options.home || os.homedir();
  // The /proc default cannot answer on Windows: every read throws, the catch
  // said processAlive=false, and a LIVE outside session rendered as killed
  // (which is the exact "Resume offered on an alive session" two-writer trap
  // the beacon comment below warns about). Without an injected reader there,
  // liveness falls through to the statusline beacon instead of lying.
  // THE LIVENESS BEACON IS REREAD AT MOST EVERY 30 SECONDS PER WINDOW (2026-11-06,
  // perf lane B2). Each 5-second poll statted the beacon in every config home
  // (about seven stats per window per poll, two processes). The statusline
  // repaints it every ~3 minutes while a composer is open and the owner check
  // already treats a beacon as minutes-grained evidence, so a reading half a
  // minute old decides nothing differently. A read the file watcher triggers
  // inside that window reuses it too; the first read of an entry never does.
  const beaconCacheMs = Number.isFinite(options.beaconCacheMs) ? options.beaconCacheMs : 30_000;
  const yieldToEventLoop = options.yieldToEventLoop
    || (() => new Promise((resolve) => setImmediate(resolve)));
  const emitter = new EventEmitter();
  const open = new Map(); // sessionId -> entry
  const cold = options.coldReads || createColdReads();
  let closed = false;

  const seedCodexInheritance = async (entry, size) => {
    if (entry.provider !== 'codex' || size >= MAX_INITIAL_BYTES) return;
    entry.missingParents ||= new Set();
    const inherited = await readCodexInheritedHistory(entry.path, { maxBytes: MAX_INITIAL_BYTES - size, missingParents: entry.missingParents });
    const snapshot = new TranscriptParser('codex');
    for (const record of inherited.records) snapshot.applyLine(record);
    if (inherited.unavailable) entry.parser.push({ kind: 'note', text: 'Some earlier messages from the original chat are unavailable.' });
    for (const block of snapshot.blocks) {
      // Inherited records belong to the parent's file. They can be folded
      // from the retained snapshot but have no byte range in the child.
      entry.parser.record = { at: null, end: null, work: 0 };
      const { key, ...copy } = block;
      // A tool pending at the fork point is a historical snapshot, never a
      // running tool of this child. Keep its row without a live spinner.
      if (copy.status === 'run') copy.status = 'inherited';
      entry.parser.push(copy);
    }
    entry.parser.record = null;
    entry.parser.currentRun = null;
  };

  async function initializeTail(entry, size) {
    if (size <= MAX_INITIAL_BYTES) return;
    const offset = await initialTailOffset(entry.path, size);
    if (!offset) return;
    // Normal phone opens need only the tail. A long run can fill that
    // entire region without a prompt. Resume the streaming prefix scan in
    // that case instead of growing a buffer to the size of the transcript.
    const recent = entry.windowBlocks && await readChunkEndingAt(entry.path, entry.provider, size, MAX_INITIAL_BYTES);
    if (recent && messagesIn(recent.blocks) >= entry.windowBlocks) {
      entry.parser.missingUpTo(-1, offset - 1);
      entry.skipped = offset;
    } else {
      const seed = await getPrefixSeed(entry.path, offset, entry.provider, null, {
        cold: (read) => cold.run(entry.sessionId, entry.controller.signal, read),
      });
      const parser = entry.parser;
      const { life, learnedWindow } = parser;
      const model = parser.header.model;
      Object.assign(parser, seed.parser, { life });
      if (parser.header.completeFrom) parser.header.completeFrom.life = life;
      if (!parser.header.model) parser.header.model = model;
      if (learnedWindow) parser.setLearnedWindow(learnedWindow);
    }
    entry.offset = offset;
    entry.tailStartOffset = entry.offset;
    entry.lineBuffer = new LineBuffer(entry.offset);
  }

  // Which images each block carried when it was last SENT (by reference: the
  // parser replaces a block's images array whenever it adds one). A block whose
  // images are still exactly those can go out as a metadata patch; anything
  // else, including images attached after the block was sent, goes out whole.
  const noteSentImages = (entry, payload) => {
    if (Array.isArray(payload.replace)) {
      entry.sentImages = new Map();
      for (const block of payload.replace) if (block.images?.length) entry.sentImages.set(block.key, block.images);
      return;
    }
    for (const key of payload.removed || []) entry.sentImages.delete(key);
    for (const block of [...(payload.changed || []), ...(payload.append || [])]) {
      if (block.images?.length) entry.sentImages.set(block.key, block.images);
      else entry.sentImages.delete(block.key);
    }
  };

  // Retain the first key of each run through a trim. A later record can
  // change its label, but the renderer never has to append another thought.
  function visibleRows(entry, working) {
    const { parser, windowBlocks } = entry;
    const rows = windowBlocks ? newestRows(parser.blocks, windowBlocks) : parser.blocks;
    const edge = rows.length < parser.blocks.length ? seqOf(rows[0]) - 1 : -1;
    entry.windowFrom = edge;
    const folds = new Map();
    for (const run of parser.runs.values()) {
      if (run.last <= edge || (!run.clipped && !windowBlocks)) continue;
      if (run.last <= (parser.messageEdge ?? -1) && !parser.runFor.has(run.last)) continue;
      folds.set(run, []);
    }
    if (!folds.size) return rows;
    const shown = [];
    for (const block of rows) {
      const group = folds.get(parser.runFor.get(seqOf(block)));
      if (group) group.push(block);
      else shown.push(block);
    }
    for (const [run, held] of folds) {
      if (!run.clipped && held.length === 1 && held[0].kind === 'action') shown.push(held[0]);
      else {
        const fold = stepRows.foldedRun(run, held);
        if (!windowBlocks) {
          fold.through = run.last;
          if (run.anchor) fold.anchor = run.anchor;
        }
        if (working && run === parser.currentRun && fold.count && run.latest) fold.activity = run.latest;
        shown.push(fold);
      }
    }
    return shown.sort((a, b) => seqOf(a) - seqOf(b));
  }

  function project(entry, payload, working) {
    const rows = visibleRows(entry, working);
    const previous = entry.visible;
    const visible = new Map(rows.map((row) => [row.key, row]));
    entry.visible = visible;
    if (payload.replace || !previous) return { replace: rows };
    const append = [], changed = [];
    const changedKeys = new Set(payload.changed?.map((row) => row.key));
    // An open fold refreshes when one of its rows changes, even when its
    // short label happens to be identical. No revision list goes on the wire.
    for (const list of [payload.append, payload.changed, payload.patched]) {
      for (const block of list || []) {
        const run = entry.parser.runFor.get(seqOf(block));
        if (run && visible.get('b' + run.first)?.kind === 'run') changedKeys.add('b' + run.first);
      }
    }
    for (const row of rows) {
      const old = previous.get(row.key);
      if (!old) append.push(row);
      else if (changedKeys.has(row.key) || row.kind === 'run' &&
        (old.kind !== 'run' || old.activity !== row.activity || Object.keys(row).some((key) => old[key] !== row[key]))) changed.push(row);
    }
    const removed = [...previous.keys()].filter((key) => !visible.has(key));
    const patched = payload.patched?.filter((row) => visible.has(row.key) && visible.get(row.key).kind !== 'run');
    return { append, changed, ...(removed.length ? { removed } : {}), ...(patched?.length ? { patched } : {}) };
  }

  // Does this payload carry nothing a window would draw?
  const payloadIsEmpty = (payload) => !Array.isArray(payload.replace)
    && !payload.append?.length && !payload.changed?.length
    && !payload.patched?.length && !payload.removed?.length;

  // On Windows 1.6.7 the divider used 512,000 while context_window_size
  // was 1,048,576. At /compact the tee repeated the PREVIOUS request. Never
  // price new tokens against that old request or against the larger window.
  function geminiGauge(entry, header) {
    const { parser, teedContextPct } = entry;
    const raw = entry.teeCache?.raw;
    const window = raw?.context_window;
    const written = raw?.writtenAtMs || Date.parse(raw?.writtenAt) || entry.teeCache?.mtimeMs;
    const model = geminiModelParts(raw?.model?.id);
    const current = parser.geminiStepModel?.model.id;
    const orchestrated = /orchestrator/i.test(model?.id || '');
    const request = requestTokens(raw);
    const newer = written >= (parser.geminiLastStepMs || 0);
    // Rewind lowers the cumulative output before agy appends anything. That
    // signals a possible rewind, never which bytes to remove.
    if (newer && Number.isFinite(window?.total_output_tokens) && window.total_output_tokens < parser.geminiOutput
      && raw.agent_state !== 'working' && written >= Date.parse(header.lastEventTs) && (window.total_output_tokens > 0 || raw.agent_state === 'idle')) {
      header.rewindWarning = 'Gemini may have rewound this chat. Until the next prompt, earlier messages and edits may still appear.';
    }
    if (!newer || header.rewindWarning || parser.geminiCheckpoint || (parser.geminiAwaitUsage && !orchestrated)
      || (model && current && model.id !== current && !orchestrated)
      || (request && header.contextTokens && request !== header.contextTokens)) return null;
    if (entry.transcriptCounts && header.contextTokens && window?.context_window_size && !hasGeminiDivider(raw)) {
      return Math.max(1, Math.min(99, Math.round(100 * header.contextTokens / window.context_window_size)));
    }
    return teedContextPct;
  }

  // `onlyIfChanged` is for reads nobody asked for (the 5-second poll, the file
  // watcher): such a read that found no new, changed or removed block and a
  // header identical to the last one sent says nothing new, so it sends
  // nothing (2026-11-06, perf lane B2: every poll of every open window used to
  // push an IPC message to the renderer and a JSON.stringify per phone client
  // to repeat what they already held). The header is still rebuilt on every
  // read, from the clock too, so a value that changes only because time passed
  // (the 180-second freshness limit of the working shimmer, a beacon aging out)
  // differs from the last one sent and goes out the moment it changes.
  const emitUpdate = (entry, payload, { onlyIfChanged = false } = {}) => {
    if (closed || open.get(entry.sessionId) !== entry) return;
    // A Codex log keeps the time it was opened at (provider-history.js, codexWrittenMs), so its last line says.
    const stat = entry.provider === 'codex' && entry.lastMtimeMs
      ? Math.max(entry.lastMtimeMs, Date.parse(entry.parser.header.lastEventTs) || 0) : entry.lastMtimeMs;
    // Exact owner liveness: the teed pid is checked against the process
    // table, with the cmdline required to still be a claude (pid reuse
    // guard). The mtime beacon is only a fallback for sessions whose tee
    // predates the pid field; its refresh cadence is minutes, so it gets a
    // deliberately conservative window (a mid-gap flap once offered Resume
    // on an ALIVE session, which is the two-writers trap).
    const exactOwner = readOwnerProcessAlive(entry.ownerPid, options.readProcessCmdline);
    // The transcript is a beacon too. The statusline beacon repaints only
    // on interactive activity, so across a long idle gap it goes stale
    // while the session is very much alive; meanwhile a session that wrote
    // its transcript five seconds ago provably had a live writer five
    // seconds ago. 2026-08-21: Pat's prompt reached the transcript
    // instantly, the model then spent 36 seconds reading a ~470k-token
    // context before its first record, and the whole time the window said
    // "ready" because a 41-minute-old beacon outvoted a one-second-old
    // transcript write. The freshest evidence of life decides; the owner
    // is called dead only when BOTH are stale.
    const processAlive = processAliveFromEvidence({ processAlive: exactOwner, beaconMs: entry.beaconMs, lastWriteMs: stat });
    // A Codex command can be silent for hours. The pane that holds the session is
    // its proof of life, for a task that began in that pane: one left open by a
    // process that was killed is over, whatever pane the session is resumed in.
    const paneSinceMs = entry.parser.provider === 'codex' ? options.codexPaneSince?.(entry.sessionId) : null;
    const heldByPane = Number.isFinite(paneSinceMs) && entry.parser.codexTaskSinceMs >= paneSinceMs;
    const live = entry.parser.provider === 'gemini' && options.geminiPaneStatus?.(entry.sessionId);
    // A later final answer wins. A tool step during a quiet command is still the same work.
    const current = live && (live.atMs >= (stat || 0) || (live.working && entry.parser.header.lastSignal === 'tool-pending'));
    const working = entry.parser.workingState(stat, Date.now(), current && live.idle ? false : heldByPane || (current && live.working) || processAlive);
    if (current && live.working && !working.working) Object.assign(working, { working: true, text: 'Working\u2026' });
    const header = {
      ...entry.parser.header,
      ...working,
      lastWriteMs: stat || null,
      processAlive,
    };
    if (entry.waiting?.length) header.queue = queueOfMessages(entry.waiting);
    // L1 ground truth: prefer the tee-file percentage over the ratchet estimate.
    // Except where the transcript's own count of the latest request says more
    // (context-tee.js), while that count still holds.
    if (entry.provider === 'gemini') {
      header.contextPct = geminiGauge(entry, header);
      entry.rewindWarning = header.rewindWarning;
    } else if (entry.teedContextPct !== null && !(entry.transcriptCounts && entry.parser.contextCounted && header.contextPct != null)) header.contextPct = entry.teedContextPct;
    const outgoing = payloadIsEmpty(payload) && entry.wasWorking === header.working ? payload : project(entry, payload, header.working);
    entry.wasWorking = header.working;
    if (entry.windowFrom >= 0 && !(entry.parser.missing?.seq >= entry.windowFrom)) header.completeFrom = { life: entry.parser.life, seq: entry.windowFrom };
    const headerSig = JSON.stringify(header);
    if (onlyIfChanged && payloadIsEmpty(outgoing) && headerSig === entry.lastHeaderSig) return;
    entry.lastHeaderSig = headerSig;
    noteSentImages(entry, outgoing);
    emitter.emit('update', {
      sessionId: entry.sessionId,
      header,
      ...outgoing,
    });
  };

  // What waits in agy's own queue, read again only when the count or the history file changed. A pane that is gone holds nothing.
  const geminiQueueOf = async (entry, raw) => {
    const live = options.geminiPaneStatus ? options.geminiPaneStatus(entry.sessionId) : raw;
    const count = live && raw.agent_state !== 'idle' ? raw.pending_input_count : 0;
    if (!count) return [];
    const file = path.resolve(path.dirname(entry.path), '../../../../history.jsonl');
    const stat = await fsp.stat(file).catch(() => null);
    const key = `${count}|${stat?.size}|${stat?.mtimeMs}`;
    if (entry.waitingKey !== key) { entry.waitingKey = key; entry.waitingRead = await waitingMessages({ count, file, conversationId: entry.sessionId }); }
    return entry.waitingRead;
  };

  // Plain appends preserve byte offsets. A replacement (even the same
  // length) invalidates both the live parser and every archive cursor.
  const rewritten = (was, stat) => was && (was.dev !== stat.dev || was.ino !== stat.ino ||
    stat.size < was.size || (stat.size === was.size && stat.mtimeMs !== was.mtimeMs));
  const stillCurrent = async (entry, life) => {
    const stat = await rolloutStat(entry.path);
    return open.get(entry.sessionId) === entry && entry.parser.life === life && !rewritten(entry.source, stat);
  };

  // One reading of a window's record after the other: two at once took the same new bytes twice, and every later offset was
  // wrong (a plan that could not be opened, 2026-12-31). The watcher, a request for the newest state, and an open share it.
  const readNew = (entry) => {
    const turn = (entry.readTurn || Promise.resolve()).then(() => readOnce(entry));
    entry.readTurn = turn.catch(() => {});
    return turn;
  };
  const readOnce = async (entry) => {
    let handle;
    try {
      // Resume materializes the archive as its plain sibling; keep the same logical offset.
      const original = entry.path;
      if (original.endsWith('.jsonl.zst')) {
        const plain = original.slice(0, -4);
        if (await fsp.access(plain).then(() => true, () => false)) entry.path = plain;
      }
      // A compressed rollout opens lazily, so a missing one shows at the stat.
      const openAt = async () => {
        handle = await openRollout(entry.path);
        return handle.stat();
      };
      let stat;
      try {
        stat = await openAt();
      } catch (error) {
        if (entry.provider !== 'codex' || error.code !== 'ENOENT') throw error;
        entry.path = await locateCodexRollout(entry.path);
        stat = await openAt();
      }
      if (original !== entry.path && open.get(entry.sessionId) === entry) armWatch(entry);
      entry.lastMtimeMs = stat.mtimeMs;
      // Codex packs, unpacks and archives a log under the same name: another file on
      // disk, the same bytes to a reader, so the window goes on where it was.
      const logName = (file) => path.basename(file).replace(/\.zst$/, '');
      const moved = original !== entry.path && logName(original) === logName(entry.path);
      const replaced = !moved && rewritten(entry.source, stat);
      entry.source = stat;
      if (stat.size < entry.offset || replaced) {
        if (replaced) armWatch(entry);
        // Truncated/rewritten underneath us: start over from the tail.
        entry.offset = 0;
        entry.tailStartOffset = 0;
        entry.skipped = 0;
        entry.parser = new TranscriptParser(entry.provider);
        entry.lineBuffer = new LineBuffer();
        entry.needsReplace = true;
        entry.skipFirstPartial = false;
        entry.inheritanceSeeded = false;
        await initializeTail(entry, stat.size);
        await addTurnCards(entry);
      }
      if (!entry.inheritanceSeeded && stat.size > 0) {
        await seedCodexInheritance(entry, stat.size);
        entry.inheritanceSeeded = true;
      }
      // L1 ground truth: trust the statusline tee while the transcript has not
      // grown past it. An idle transcript leaves an old tee authoritative; only
      // a meaningfully later transcript write makes that percentage stale and
      // falls back to the L2 ratchet. EXCEPT: an actively working session
      // streams transcript writes every few seconds while the statusline only
      // re-renders between turns, so "transcript grew past the tee" is the
      // NORMAL mid-turn state, not staleness. A tee younger than the statusline
      // re-render cadence stays authoritative regardless (live-caught
      // 2026-07-20: real 20% of a 1M window rendered as 99% of 200k every time
      // Pat glanced at a busy young session).
      try {
        // A Gemini window's tee is the status-line payload agy itself hands the
        // command, written by Harbor's tee script as gemini-<id>.json (DESIGN D5):
        // the numbers sit under context_window, not at the top level.
        const gemini = entry.provider === 'gemini';
        const teeFile = path.join(contextCacheDir, gemini ? `gemini-${entry.sessionId}.json` : `${entry.sessionId}.json`);
        const teeStat = await fsp.stat(teeFile);
        const teeRecentlyRendered = (Date.now() - teeStat.mtimeMs) < TEE_RECENT_MS;
        const transcriptHasGrownPastTee = stat.mtimeMs > (teeStat.mtimeMs + TEE_TRANSCRIPT_SKEW_MS);
        // The tee is parsed again only when its file changed (mtime and size);
        // the freshness verdicts below still use the clock on every read.
        let raw;
        if (entry.teeCache && entry.teeCache.mtimeMs === teeStat.mtimeMs && entry.teeCache.size === teeStat.size) {
          raw = entry.teeCache.raw;
        } else {
          raw = JSON.parse(await fsp.readFile(teeFile, 'utf8'));
          entry.teeCache = { mtimeMs: teeStat.mtimeMs, size: teeStat.size, raw };
        }
        if (teeRecentlyRendered || !transcriptHasGrownPastTee) {
          const pct = contextPercent(raw);
          entry.transcriptCounts = transcriptCountsBetter(raw, { gemini });
          entry.teedContextPct = (typeof pct === 'number' && pct >= 1 && pct <= 99)
            ? Math.round(pct) : null;
          // A pairable tee also TEACHES the window size (pct = tokens/window,
          // Claude's own math), applied after this read parses the tokens it
          // describes. pct >= 5 keeps rounding noise from implying nonsense.
          // Not taught from Gemini's: its percentage counts what agy counts, and the
          // transcript's token fields are not guaranteed to add up to the same
          // figure, so the implied window would be a guess.
          // A tee that names its window needs no lesson, and since the CLI measures
          // its percentage against the auto-compact window it would teach a wrong one.
          entry.teeWindowTeacherPct = (!gemini && !Number.isFinite(raw?.context_window_size) && typeof pct === 'number' && pct >= 5 && pct <= 99) ? pct : null;
        } else {
          entry.teedContextPct = null;
          entry.transcriptCounts = false;
          entry.teeWindowTeacherPct = null;
        }
        // The CLI now hands over its own denominator outright
        // (context_window.context_window_size, teed since 2026-08-12), which
        // beats deriving it from pct arithmetic: it is available from the very
        // first statusline repaint, before any percentage exists. Still
        // Claude's own number — never a Harbor guess — so the no-invented-
        // denominator rule holds. Same clamp and drift rule as the learner.
        const teeWindow = gemini ? null : raw?.context_window_size;
        if (Number.isFinite(teeWindow) && teeWindow >= 50_000 && teeWindow <= 5_000_000) {
          const current = entry.parser.learnedWindow;
          if (!current || Math.abs(teeWindow - current) / current > 0.1) {
            entry.parser.setLearnedWindow(teeWindow);
            fsp.writeFile(path.join(contextCacheDir, `${entry.sessionId}.learned.json`), JSON.stringify({
              window_tokens: teeWindow,
              source: 'context_window_size',
              learned_at: new Date().toISOString(),
            })).catch(() => {});
          }
        }
        // Owner pid (statusline runs as the claude process's child and tees
        // $PPID): the EXACT liveness signal, regardless of tee freshness.
        // Not for Gemini: readOwnerProcessAlive matches the process's command line
        // against 'claude', so an agy pid would read as a DEAD owner (and a dead
        // owner means "not working") everywhere /proc answers. Its liveness is the
        // transcript's recency, like codex and cursor.
        entry.ownerPid = !gemini && Number.isInteger(raw?.pid) && raw.pid > 1 ? raw.pid : null;
        // The model the session was given, whatever its newest step ran on (2026-11-26; geminiChosenModel).
        if (gemini) entry.waiting = await geminiQueueOf(entry, raw);
        if (gemini) entry.parser.setGeminiChosenModel(geminiChosenModel(raw, geminiModelRows(raw.home), { lastStepMs: entry.parser.geminiLastStepMs ?? null }));
      } catch { entry.teedContextPct = null; entry.ownerPid = null; entry.teeCache = null; }
      // Liveness beacon: Claude Code re-renders the statusline every ~3 min
      // while a session's composer is OPEN, stamping statusline-state/<id>.json
      // in its config home. A fresh beacon = another writer is alive in some
      // terminal; a stale one = that process is gone and the session is
      // adoptable. Far sharper than transcript recency (a session that just
      // replied is NOT resumable while its terminal stays open, and IS within
      // minutes of the terminal closing).
      //
      // EVERY config home on the machine is checked, not a hardcoded pair. This
      // read used to be `['.claude', '.claude-team']`, which missed a beacon in
      // any other home, including the third one on the machine it was written
      // on. A missed beacon is not a cosmetic loss: no beacon reads as "that
      // process is gone", which is the input to adopt-on-send deciding a session
      // is adoptable, and adopting kills the owner. The homes come from the same
      // discovery the config and the wizard use, so the three cannot disagree.
      if (!entry.beaconAt || Date.now() - entry.beaconAt >= beaconCacheMs) {
        entry.beaconMs = await readSessionBeacon(entry.sessionId);
        entry.beaconAt = Date.now();
      }
      const stop = entry.provider === 'gemini' ? await readGeminiStop(entry.path, contextCacheDir, entry.teeCache?.raw) : null;
      if (stat.size === entry.offset) {
        await handle.close();
        if (stop) {
          const changed = [];
          const before = entry.parser.seq;
          entry.parser.applyGeminiStop(stop, changed);
          if (!entry.needsReplace && (entry.parser.seq !== before || changed.length)) {
            emitUpdate(entry, { append: entry.parser.blocks.filter(row => seqOf(row) >= before),
              changed: entry.parser.blocks.filter(row => changed.includes(row.key)) });
            return;
          }
        }
        // mtime moved with no new bytes still refreshes the working clock,
        // and a running sub-agent writes its own file, not this one.
        if (entry.needsReplace) {
          entry.needsReplace = false;
          emitUpdate(entry, { replace: entry.parser.blocks });
          return;
        }
        const subKeys = new Set(entry.provider === 'claude' ? await readSubagentProgress(entry).catch(() => []) : []);
        emitUpdate(entry, { append: [], changed: entry.parser.blocks.filter((block) => subKeys.has(block.key)) }, { onlyIfChanged: true });
        return;
      }
      const length = stat.size - entry.offset;
      const buffer = Buffer.alloc(Math.min(length, 8 * 1024 * 1024));
      let position = entry.offset;
      const before = entry.parser.blocks.length;
      const keysBefore = new Set(entry.parser.blocks.map((block) => block.key));
      const seqBefore = entry.parser.seq;
      const omittedBefore = entry.parser.geminiOmitted.length;
      const changedKeys = new Set();
      let linesSinceYield = 0;
      // Yield every 256 lines OR every 16 ms, whichever comes first: a count alone let
      // a run of large records hold the main loop 117 ms on a busy machine (2026-11-04
      // publish gate), and a busy machine is exactly when Pat is typing.
      let sliceStartedAt = performance.now();
      while (position < stat.size) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        if (!bytesRead) break;
        position += bytesRead;
        const lines = entry.lineBuffer.feed(buffer.subarray(0, bytesRead));
        const { starts } = entry.lineBuffer;
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (entry.skipFirstPartial) { entry.skipFirstPartial = false; continue; }
          if (isApiRequestRecordLine(line)) continue;
          let obj = null;
          try { obj = JSON.parse(line); } catch { continue; }
          for (const key of entry.parser.applyAt(obj, starts[i], starts[i + 1] ?? entry.lineBuffer.at)) changedKeys.add(key);
          linesSinceYield += 1;
          if (linesSinceYield >= 256 || performance.now() - sliceStartedAt > 16) {
            linesSinceYield = 0;
            await yieldToEventLoop();
            sliceStartedAt = performance.now();
          }
        }
      }
      entry.offset = position;
      await handle.close();
      if (stop) {
        const changed = [];
        entry.parser.applyGeminiStop(stop, changed);
        for (const key of changed) changedKeys.add(key);
      }
      if (entry.provider === 'claude') {
        for (const key of await readSubagentProgress(entry).catch(() => [])) changedKeys.add(key);
      }
      // Window learning: a pairable tee's pct and the tokens it describes
      // yield the window numerically (pct = tokens/window is Claude's own
      // arithmetic). Persist it so cold starts and stale-tee fallbacks keep
      // an honest denominator for ANY model id: there is no window table to
      // be wrong. Clamped to a sane range so absurd math never sticks, and
      // rewritten only on meaningful drift (a model switch mid-session
      // re-teaches within one statusline repaint).
      if (entry.teeWindowTeacherPct != null) {
        const tokens = entry.parser.header.contextTokens;
        const implied = tokens ? Math.round(tokens / (entry.teeWindowTeacherPct / 100)) : 0;
        if (implied >= 50_000 && implied <= 5_000_000) {
          const current = entry.parser.learnedWindow;
          if (!current || Math.abs(implied - current) / current > 0.1) {
            entry.parser.setLearnedWindow(implied);
            const learnedFile = path.join(contextCacheDir, `${entry.sessionId}.learned.json`);
            fsp.writeFile(learnedFile, JSON.stringify({
              window_tokens: implied,
              at_tokens: tokens,
              used_percentage: entry.teeWindowTeacherPct,
              ts: new Date().toISOString(),
            })).catch(() => { /* learning must never break the read */ });
          }
        }
      }
      const blocks = entry.parser.blocks;
      if (entry.parser.geminiOmitted.length !== omittedBefore) entry.needsReplace = true;
      const currentKeys = new Set(blocks.map((block) => block.key));
      if (entry.needsReplace) {
        entry.needsReplace = false;
        emitUpdate(entry, { replace: blocks });
      } else {
        // Appended rows are the ones minted this read (seq is monotonic);
        // changed rows are earlier action rows whose tool result just landed,
        // and prompts whose turn tokens grew.
        const appended = blocks.filter((b) => Number(b.key.slice(1)) >= seqBefore);
        const removed = [...keysBefore].filter((key) => !currentKeys.has(key));
        // A TOKEN TICK MUST NOT RESEND THE PROMPT'S IMAGE (2026-10-21 audit).
        // Every assistant usage record re-marks the prompt that opened the
        // turn, and a whole changed block carries its base64 images: one
        // 130 KB screenshot prompt and twelve short replies sent 1.57 MB to
        // the phone. A block whose images the client already holds goes in
        // `patched` without them; the shared reducer merges a patch into the
        // held block, keeping its images. Text-only blocks still go whole.
        const changed = [];
        const patched = [];
        for (const block of blocks) {
          if (!changedKeys.has(block.key) || Number(block.key.slice(1)) >= seqBefore) continue;
          if (block.images?.length && entry.sentImages.get(block.key) === block.images) {
            const patch = { ...block };
            delete patch.images;
            patched.push(patch);
          } else {
            changed.push(block);
          }
        }
        emitUpdate(entry, {
          append: appended,
          changed,
          ...(patched.length ? { patched } : {}),
          ...(removed.length ? { removed } : {}),
        }, { onlyIfChanged: true });
      }
    } catch (error) {
      try { await handle?.close(); } catch { /* already closed */ }
      if (error?.code !== 'ENOENT') emitter.emit('error', error);
    }
  };

  const scheduleRead = (entry) => {
    if (entry.reading) { entry.readAgain = true; return; }
    entry.reading = true;
    clearTimeout(entry.readTimer);
    entry.readTimer = setTimeout(async () => {
      await readNew(entry);
      entry.reading = false;
      if (entry.readAgain) {
        entry.readAgain = false;
        scheduleRead(entry);
      }
    }, 120);
  };

  const armWatch = (entry) => {
    if (closed || open.get(entry.sessionId) !== entry) return false;
    try {
      entry.watcher?.close();
      entry.watcher = watchFactory(entry.path, () => scheduleRead(entry));
      entry.watcher.on('error', () => { /* file replaced; dir watcher re-arms */ });
      entry.dirWatcher?.close();
      entry.dirWatcher = null;
      return true;
    } catch {
      // Transcript not on disk yet (fresh session): watch the directory until
      // the file appears, then re-arm.
      try {
        entry.dirWatcher?.close();
        entry.dirWatcher = watchFactory(path.dirname(entry.path), (_ev, name) => {
          if (name === path.basename(entry.path)) {
            if (armWatch(entry)) scheduleRead(entry);
          }
        });
        entry.dirWatcher.on('error', () => {});
      } catch { /* project dir absent too; poll covers it */ }
      return false;
    }
  };

  // ONE INITIALIZATION PER SESSION (2026-10-21, second Sol review). The open
  // map was checked, then the metadata lookup awaited, so two overlapping opens
  // (a phone reconnecting while its old open was still resolving) each built an
  // entry; the later one overwrote the map and the earlier one's watcher and
  // poller ran on with nothing able to close them. An open that finds another
  // still initializing takes a reference immediately, then waits for the first read.
  const initializing = new Map();
  // A WINDOW STUCK ON "No transcript yet" (2026-11-01 and 11-02, sessions
  // 87bf23de and 0cbe1ef6, not reproduced): the renderer shows that text only
  // while its last open came back "path unknown" and no later open has
  // finished, so a stuck window means one open ran for minutes. Which step
  // (waiting on another open, the history worker's lookup, the project scan,
  // the first read) is not recorded anywhere, so every open slower than
  // SLOW_OPEN_MS, the first failure per session, and the success that ends a
  // run of failures (with how long the window was without its conversation)
  // are reported through options.onOpenTiming into the perf log.
  const onOpenTiming = typeof options.onOpenTiming === 'function' ? options.onOpenTiming : null;
  const failingSince = new Map(); // sessionId -> { at, failures }
  const storeScannedAt = new Map(); // sessionId -> when its last whole-store search ran
  const openTranscript = async (sessionId, hints = {}) => {
    const started = Date.now();
    const steps = {};
    let result;
    try {
      result = await openTranscriptOnce(sessionId, hints, steps);
      return result;
    } finally {
      const ms = Date.now() - started;
      const ok = Boolean(result && result.ok !== false);
      const failing = failingSince.get(sessionId);
      let report = ms >= SLOW_OPEN_MS;
      if (!ok) {
        if (failing) failing.failures += 1;
        else {
          // A window closed while still failing never succeeds; keep the map small.
          if (failingSince.size >= 200) failingSince.delete(failingSince.keys().next().value);
          failingSince.set(sessionId, { at: started, failures: 1 });
          report = true;
        }
      } else if (failing) {
        failingSince.delete(sessionId);
        steps.afterFailures = failing.failures;
        steps.withoutConversationMs = Date.now() - failing.at;
        report = true;
      }
      if (onOpenTiming && report) {
        try { onOpenTiming({ sessionId, ok, ms, reason: result?.reason || (result ? null : 'threw'), steps }); } catch { /* logging never breaks an open */ }
      }
    }
  };
  let generation = 0;
  const openTranscriptOnce = async (sessionId, hints, steps, epoch = generation) => {
    if (closed || epoch !== generation) return { ok: false, reason: 'closed' };
    const inFlight = initializing.get(sessionId);
    if (inFlight) {
      const waitStarted = Date.now();
      inFlight.refs++;
      const result = await inFlight.ready;
      steps.waitedMs = (steps.waitedMs || 0) + (Date.now() - waitStarted);
      const entry = open.get(sessionId);
      if (result.ok && entry?.controller === inFlight.controller) {
        if (hints.window) entry.windowBlocks = normalizeWindowBlocks(hints.window);
        emitUpdate(entry, { replace: entry.parser.blocks });
      }
      return result;
    }
    const existing = open.get(sessionId);
    if (existing) {
      existing.refs += 1;
      if (hints.window) existing.windowBlocks = normalizeWindowBlocks(hints.window);
      emitUpdate(existing, { replace: existing.parser.blocks });
      return { ok: true, sessionId };
    }
    const first = { controller: new AbortController(), refs: 1 };
    const done = cold.begin(sessionId, first.controller.signal);
    initializing.set(sessionId, first);
    try {
      first.ready = initializeTranscript(sessionId, hints, steps, epoch, first.controller);
      return await first.ready;
    } finally {
      done();
      if (initializing.get(sessionId) === first) {
        initializing.delete(sessionId);
        const entry = open.get(sessionId);
        if (entry) entry.refs = first.refs;
      }
    }
  };

  const initializeTranscript = async (sessionId, hints, steps, epoch, controller) => {
    let meta = null;
    let transcriptPath = null;
    // A Claude window that knows its cwd can name its file without the history
    // worker: the path is the cwd munged into a project dir plus the id. The
    // worker's lookup for a session it has not indexed yet runs a full index
    // refresh, queued behind every other request on that one thread, so a NEW
    // session (the only kind it has not indexed) waited on the slowest path.
    if ((!hints.provider || hints.provider === 'claude') && hints.cwd) {
      const t = Date.now();
      for (const candidate of claudeCwdCandidates({ sessionId, cwd: hints.cwd, home: providerHome })) {
        try { await fsp.access(candidate); transcriptPath = candidate; break; } catch { /* not under that dir (yet) */ }
      }
      steps.directMs = Date.now() - t;
    }
    if (!transcriptPath) {
      let t = Date.now();
      try { meta = await getSessionMeta(sessionId); } catch { meta = null; }
      steps.metaMs = Date.now() - t;
      // A NEW SESSION'S WINDOW BINDS THE MOMENT ITS FILE APPEARS (2026-11-06:
      // a window showed nothing while the terminal had been busy). Claude
      // creates the transcript on the first prompt, so
      // a window opened at launch fails until then and the renderer retries
      // as soon as each attempt returns. Every attempt used to end in the
      // whole-store search, which took 14 to 81 seconds under load, so the file
      // created at 06:53:18 was found at 06:54:09. The cheap checks above run on
      // every attempt; the store search runs once per STORE_SCAN_INTERVAL_MS.
      const lastScan = storeScannedAt.get(sessionId);
      const scanStore = !lastScan || Date.now() - lastScan >= STORE_SCAN_INTERVAL_MS;
      if (scanStore) {
        if (storeScannedAt.size >= 200) storeScannedAt.delete(storeScannedAt.keys().next().value);
        storeScannedAt.set(sessionId, Date.now());
      }
      steps.storeScan = scanStore;
      t = Date.now();
      transcriptPath = meta?.path || await findProviderTranscript({
        provider: hints.provider || meta?.provider || 'claude', sessionId, cwd: hints.cwd || meta?.cwd, home: providerHome, scanStore,
      });
      steps.findMs = Date.now() - t;
    }
    if (closed || controller.signal.aborted || epoch !== generation) return { ok: false, reason: 'closed' };
    if (transcriptPath) storeScannedAt.delete(sessionId);
    const provider = hints.provider || meta?.provider || 'claude';
    const readStarted = Date.now();
    if (!transcriptPath) return { ok: false, sessionId, reason: 'transcript path unknown', provider };
    const entry = {
      sessionId,
      path: transcriptPath,
      provider,
      controller,
      refs: 1,
      offset: 0,
      // The FIXED byte position where the initial tail read started (0 for a
      // file under MAX_INITIAL_BYTES, else stat.size - MAX_INITIAL_BYTES at
      // open time). Unlike `entry.offset`, which is a moving read cursor that
      // advances to the current end of file after every live read (so it is
      // NOT "is there a skipped prefix" once the entry has been open a
      // while), this never moves for the entry's lifetime except on a
      // truncation/rewrite, when it is recomputed alongside `entry.offset`.
      // page() uses this, never `entry.offset`, to decide whether older
      // blocks exist only in the file (MOBILE-3).
      tailStartOffset: 0,
      parser: new TranscriptParser(provider, hints.model),
      root: meta?.cwd || hints.cwd || null,
      turnCards: ['claude', 'gemini'].includes(provider) && turnCardsWanted(),
      lineBuffer: new LineBuffer(),
      lastMtimeMs: null,
      needsReplace: true,
      skipFirstPartial: false,
      watcher: null,
      dirWatcher: null,
      reading: false,
      readAgain: false,
      readTimer: null,
      pollTimer: null,
      teedContextPct: null, // authoritative pct from statusline tee file; null = not available
      transcriptCounts: false, // the transcript's own count says more than that pct (context-tee.js)
      teeWindowTeacherPct: null, // pairable tee pct that can teach the window size
      // Absent (undefined/null) means today's desktop behaviour, unchanged:
      // every `replace` payload carries the full live block list. Set only
      // when `hints.window` was requested (MOBILE-3).
      windowBlocks: hints.window ? normalizeWindowBlocks(hints.window) : null,
      sentImages: new Map(), // block key -> images array last sent (see noteSentImages)
      lastHeaderSig: null, // JSON of the header last sent; a read with nothing new and the same header sends nothing
      teeCache: null, // { mtimeMs, size, raw } of the statusline tee last parsed
      beaconAt: 0, // when the liveness beacon was last read (see beaconCacheMs)
    };
    open.set(sessionId, entry);
    // The learned window survives restarts: load it before the first read so
    // a cold open with an outgrown tee still prices tokens honestly.
    if (provider !== 'gemini') {
      try {
        const learned = JSON.parse(await fsp.readFile(path.join(contextCacheDir, `${sessionId}.learned.json`), 'utf8'));
        const w = learned?.window_tokens;
        if (Number.isFinite(w) && w >= 50_000 && w <= 5_000_000) entry.parser.setLearnedWindow(w);
      } catch { /* nothing learned yet */ }
    }
    // Before the size is read, so a moved rollout still opens on its tail only.
    if (provider === 'codex') entry.path = await locateCodexRollout(entry.path);
    try {
      const stat = await rolloutStat(entry.path);
      entry.source = stat;
      await initializeTail(entry, stat.size);
    } catch { /* not on disk yet */ }
    if (controller.signal.aborted) return { ok: false, reason: 'closed' };
    await addTurnCards(entry);
    if (closed || open.get(sessionId) !== entry) {
      return { ok: false, reason: 'closed' };
    }
    armWatch(entry);
    if (provider === 'gemini') {
      const name = path.basename(stopFile(contextCacheDir, sessionId));
      try {
        entry.stopWatcher = watchFactory(contextCacheDir, (_event, file) => { if (file === name) scheduleRead(entry); });
        entry.stopWatcher.on('error', () => {});
      } catch { /* the first tee may still be creating the directory */ }
    }
    // Belt over the watch: fs.watch misses events on some filesystems and the
    // working shimmer needs an mtime clock anyway.
    entry.pollTimer = setInterval(() => scheduleRead(entry), 5000);
    entry.pollTimer.unref?.();
    await readNew(entry);
    if (closed || open.get(sessionId) !== entry) return { ok: false, reason: 'closed' };
    steps.readMs = Date.now() - readStarted;
    if (entry.needsReplace) {
      // Empty/absent file: still tell the renderer the tile is open.
      entry.needsReplace = false;
      emitUpdate(entry, { replace: entry.parser.blocks });
    }
    return { ok: true, sessionId };
  };

  const closeTranscript = (sessionId) => {
    const pending = initializing.get(sessionId);
    if (pending) {
      if (--pending.refs > 0) return { ok: true };
      initializing.delete(sessionId);
      pending.controller.abort();
    }
    const entry = open.get(sessionId);
    if (!entry) return { ok: true };
    entry.refs -= 1;
    if (entry.refs > 0) return { ok: true };
    open.delete(sessionId);
    entry.controller.abort();
    entry.stopWatcher?.close();
    clearTimeout(entry.readTimer);
    clearInterval(entry.pollTimer);
    entry.watcher?.close();
    entry.dirWatcher?.close();
    return { ok: true };
  };

  // One step of an open window, whole: what it was asked and what came back.
  const step = async ({ sessionId, stepId } = {}) => {
    const entry = open.get(sessionId);
    if (!entry) return { ok: false, reason: 'not open' };
    return readStepDetail({ file: entry.path, provider: entry.provider, stepId, omitted: entry.parser.geminiOmitted });
  };

  // A plan that waits for a go-ahead, and nothing else of a step: the one the phone may read.
  async function plan(payload = {}) {
    const entry = open.get(payload.sessionId);
    if (entry) await readNew(entry);
    const found = await step(payload);
    if (!found?.ok || found.asked?.label !== 'Plan') return { ok: false, reason: 'not a plan' };
    // Whether it still waits, read this moment: another window may have answered it, and agy may have written a newer one.
    const rows = entry.parser.blocks;
    const at = rows.findLastIndex((row) => row.stepId === payload.stepId);
    return { ok: true, asked: found.asked, answer: null, waits: at >= 0 && !rows.slice(at + 1).some((row) => row.kind === 'user' || row.forReview) };
  }

  // The files an open window's session changed, whole or since one prompt.
  const changes = async ({ sessionId, sinceKey } = {}) => {
    const entry = open.get(sessionId);
    if (!entry) return { ok: false, reason: 'not open' };
    // Only an edit Review actually saw without a result needs another read.
    if (entry.provider === 'gemini') {
      entry.parser.geminiReviewPending = new Set([...entry.parser.pendingTools.values()]
        .filter(row => row.verb === 'Wrote' || row.verb === 'Edited').map(row => row.toolId));
    }
    const review = await sessionChanges({ file: entry.path, provider: entry.provider, sinceKey, root: entry.provider === 'gemini' ? entry.root : null });
    if (entry.rewindWarning) review.missing.push(entry.rewindWarning);
    return review;
  };

  // Read only at a history gesture. Do not extend the live parser, its
  // snapshots or its image budget to the size of the whole conversation.
  const messages = async ({ sessionId, row, life, context = false, hit = null } = {}) => {
    const entry = open.get(sessionId);
    if (!entry) return { ok: false };
    const lifetime = entry.parser.life;
    const end = entry.lineBuffer.at;
    const deliveriesOnly = hit != null;
    const parser = new TranscriptParser(entry.provider, null, { deliveriesOnly });
    try {
      if (hit != null) {
        // The index can point at a record, never supply a path to open.
        // Read the actual conversation and compare the words again. A
        // stale hit after a rewrite must not point at a neighbouring turn.
        row = await options.messageLocation?.(sessionId, hit);
        if (!row || row.provider !== entry.provider || entry.parser.geminiOmitted.some(([a, z]) => row.start >= a && row.start < z)) return { ok: false };
        context = true;
        life = lifetime;
      }
      if (!row) {
        const index = own.indexer(parser, releaseImageRef);
        await scanRecords(parser, entry.path, 0, end, false, (obj, at, next) => {
          if (open.get(sessionId) !== entry || entry.parser.life !== lifetime) return false;
          if (!entry.parser.geminiOmitted.some(([a, z]) => at >= a && at < z)) index.accept(obj, at, next);
        });
        if (!await stillCurrent(entry, lifetime)) return { ok: false };
        const keys = new Map();
        for (const b of entry.parser.blocks) {
          if (own.personal(b)) keys.set(entry.parser.places.get(seqOf(b)), b.key);
        }
        for (const item of index.rows) item.key = keys.get(item.start);
        return { ok: true, life: lifetime, rows: index.rows.reverse() };
      }
      const valid = r => Number.isSafeInteger(r.start) && Number.isSafeInteger(r.end)
        && r.start >= 0 && r.start < r.end && r.end <= end;
      if (life !== lifetime || !valid(row) || (row.picture && !valid(row.picture))) return { ok: false };
      let selected;
      await scanRecords(parser, entry.path, row.start, row.end, false, (obj, at, next) => {
        selected = obj;
        if (hit == null && !own.candidate(entry.provider, obj)) return false;
        copyingPrompt = hit != null || !context;
        try { parser.applyAt(obj, at, next, true); } finally { copyingPrompt = false; }
        return false;
      });
      const message = hit == null ? parser.blocks.find(b => own.personal(b) && b.text.slice(0, 240) === row.excerpt)
        : parser.blocks.filter(b => (b.kind === 'assistant' || own.personal(b) || b.peer) && b.text?.trim())[row.part];
      if (!message) return { ok: false };
      if (hit != null) {
        const speaker = message.peer ? 'peer' : entry.provider === 'claude' && message.kind === 'user' && selected.promptSource === 'sdk'
          ? 'worker' : message.kind;
        // SQLite stores valid UTF-8 even if a record ended in half a surrogate pair.
        if (message.text.toWellFormed() !== row.body || speaker !== row.speaker) return { ok: false };
      }
      if (row.picture) await scanRecords(parser, entry.path, row.picture.start, row.picture.end, false, (obj, at, next) => {
        if (own.candidate(entry.provider, obj)) parser.applyAt(obj, at, next, true);
        return false;
      });
      commitBlockImages(message);
      if (!await stillCurrent(entry, lifetime)) return { ok: false };
      if (!context) return { ok: true, message };
      const before = await readArchiveBlocksBeforeOffset(entry.path, entry.provider, row.start, 5, entry.parser.geminiOmitted, deliveriesOnly);
      const after = new TranscriptParser(entry.provider, null, { deliveriesOnly });
      // What a rewind left behind stands between this message and the one that followed it: it is stepped over, as the list
      // of messages and the page above do.
      const gone = entry.parser.geminiOmitted;
      const to = Math.min(end, row.end + MAX_INITIAL_BYTES + gone.reduce((sum, [a, z]) => sum + (z > row.end ? z - a : 0), 0));
      await scanRecords(after, entry.path, row.end, to, false, (obj, at, next) => {
        if (gone.some(([a, z]) => at >= a && at < z)) return true;
        after.applyAt(obj, at, next, true);
        return after.counts.messages < 6;
      });
      if (!await stillCurrent(entry, lifetime)) return { ok: false };
      after.blocks.forEach(commitBlockImages);
      const sourceKey = hit == null ? null : entry.parser.blocks.find(b =>
        b.kind === message.kind && b.text === message.text &&
        (entry.parser.places.get(seqOf(b)) === row.start || deliveredAt.get(b) === row.start))?.key;
      return { ok: true, life, sourceKey, previous: row.previous, next: row.next,
        blocks: [...before.blocks, { ...message, key: 'selected-message' },
        ...after.blocks.map(b => ({ ...b, key: 'next-' + b.key }))] };
    } catch { return { ok: false }; }
  };

  // Start at the last gap, then page back from the previous answer's offset.
  // Keep the live rows after the first page's edge.
  const earlier = async ({ sessionId, before, count = 80 } = {}) => {
    const entry = open.get(sessionId);
    if (!entry) return { ok: false, reason: 'not open' };
    const { parser } = entry;
    const life = parser.life;
    try {
      let end = Number.isInteger(before) && before > 0 ? before : null;
      let edge = null;
      if (end === null) {
        const lost = parser.missing || { seq: -1, offset: -1 };
        const cutAt = entry.windowFrom > lost.seq ? { seq: entry.windowFrom, offset: parser.places.get(entry.windowFrom) ?? -1 } : lost;
        if (cutAt.seq < 0) return { ok: true, blocks: [], before: 0, hasMore: false, edge: -1, life: parser.life };
        const next = parser.blocks.find((block) => seqOf(block) > cutAt.seq && parser.places.get(seqOf(block)) > cutAt.offset);
        end = next ? parser.places.get(seqOf(next)) : entry.lineBuffer.at;
        edge = next ? seqOf(next) - 1 : parser.seq - 1;
      }
      const wanted = Math.max(1, Math.min(RECENT_BLOCKS, Math.floor(count) || 80));
      const { blocks, hasMore } = await readArchiveBlocksBeforeOffset(entry.path, entry.provider, end, wanted, entry.parser.geminiOmitted);
      if (!await stillCurrent(entry, life)) return { ok: false, reason: 'changed' };
      const first = blocks.length ? Number(/^a(\d+)/.exec(blocks[0].key)?.[1]) : 0;
      return { ok: true, blocks, before: first, hasMore: hasMore && first > 0, edge, life: parser.life };
    } catch (error) {
      return { ok: false, reason: error.code === 'ENOENT' ? 'gone' : String(error.message || error) };
    }
  };

  // Release every open transcript's watchers, pollers and refcounts. Used two
  // ways with one crucial difference. A renderer reload or crash resets the
  // renderer's own open-set to empty while main still holds every refcount from
  // the previous life, stranding an fs watcher and a 5s poller per session; the
  // restored page re-opens what it wants, so dropAll() frees the strays and the
  // provider keeps serving. closeAll() is the real-shutdown path: it ALSO
  // latches `closed`, which stops every future emit, correct at process exit,
  // fatal on a reload. Using closeAll for a reload left every tile on "Loading
  // transcript…" until the app was reopened (live-caught 2026-09-05).
  const dropAll = () => {
    generation += 1;
    for (const pending of initializing.values()) pending.controller.abort();
    initializing.clear();
    cold.select(null);
    for (const sessionId of [...open.keys()]) {
      const entry = open.get(sessionId);
      entry.refs = 1;
      closeTranscript(sessionId);
    }
  };

  const close = () => {
    closed = true;
    dropAll();
  };

  // A hover opens no transcript and retains no pictures or observers.
  async function preview(sessionId) {
    const live = open.get(sessionId);
    const last = (blocks, kind) => blocks.findLast((b) => b.kind === kind && b.text && !b.peer)?.text;
    const from = (blocks) => ({ prompt: last(blocks, 'user'), reply: stepRows.lastReply(blocks)?.text });
    const current = from(live?.parser.blocks || []);
    if (current.prompt && current.reply) return current;
    const meta = live || await getSessionMeta(sessionId);
    if (!meta?.path) return current;
    const parser = new TranscriptParser(meta.provider || 'claude');
    const lines = await readTailLines(meta.path, { minLines: 64, maxBytes: TAIL_SIGNAL_MAX_BYTES });
    // Keep only the last text of each kind as records arrive. A long run
    // of tools can evict the last reply from the parser before the end.
    let prompt, reply;
    for (const line of lines) {
      const before = parser.seq;
      try { applyLineDeferred(parser, JSON.parse(line)); } catch { continue; }
      const added = parser.seq - before;
      for (let i = Math.max(0, parser.blocks.length - added); i < parser.blocks.length; i++) {
        const block = parser.blocks[i];
        if (!block.text || block.peer) continue;
        if (block.kind === 'user') prompt = block.text;
        if (stepRows.isReply(block)) reply = block.text;
      }
    }
    return { prompt: current.prompt || prompt, reply: current.reply || reply };
  }

  // The caller names a displayed row, never a path or arbitrary byte range.
  async function readRun({ sessionId, key } = {}) {
    const entry = open.get(sessionId);
    const row = entry?.visible?.get(key);
    const run = row?.kind === 'run' && entry.parser.runs.get(seqOf(row));
    if (!run) return { ok: false, reason: 'Run no longer present' };
    const { first, last, skip, start, end } = run;
    const life = entry.parser.life;
    const held = entry.parser.blocks.filter((block) => entry.parser.runFor.get(seqOf(block)) === run);
    if (!run.clipped || run.start === null) return { ok: true, blocks: held };
    const parser = new TranscriptParser(entry.provider);
    const blocks = [];
    let ignored = skip;
    parser.capture = (block) => {
      if (ignored > 0) { ignored--; return; }
      if (blocks.length <= last - first) blocks.push(block);
    };
    if (entry.provider === 'gemini') {
      await scanRecords(parser, entry.path, start, end, false, (obj, at, next) => {
        if (open.get(sessionId) !== entry) return false;
        parser.applyAt(obj, at, next);
      });
      if (blocks.length !== last - first + 1 || !await stillCurrent(entry, life)) return { ok: false };
      return { ok: true, blocks: blocks.map((block, i) => ({ ...block, key: 'b' + (first + i) })) };
    }
    const input = rolloutStream(entry.path, { start, end: end - 1, encoding: 'utf8' });
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    let pause = performance.now();
    try {
      for await (const line of lines) {
        if (performance.now() - pause > 16) { await yieldToEventLoop(); pause = performance.now(); }
        if (open.get(sessionId) !== entry) return { ok: false };
        if (isApiRequestRecordLine(line)) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        parser.applyLine(obj);
      }
      if (blocks.length !== last - first + 1 || !await stillCurrent(entry, life)) return { ok: false };
      const latest = new Map(held.map((block) => [seqOf(block), block]));
      return { ok: true, blocks: blocks.map((block, i) => latest.get(first + i) || { ...block, key: 'b' + (first + i) }) };
    } catch { return { ok: false }; }
    finally { lines.close(); input.destroy(); }
  }

  async function restoreImage(sessionId, id) {
    const entry = open.get(sessionId);
    if (!entry || !IMAGE_ID_RE.test(id)) return { ok: false };
    if (['gemini', 'codex'].includes(entry.provider)) return { ok: renewLocalImage(id, entry.parser.localFiles?.get(id)) };
    const input = rolloutStream(entry.path, { encoding: 'utf8' });
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (open.get(sessionId) !== entry) break;
        if (!PREFIX_IMAGE_LINE.test(line) || isApiRequestRecordLine(line)) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        const parts = obj.message?.content || obj.attachment?.prompt;
        if (!Array.isArray(parts)) continue;
        for (const part of parts) {
          for (const image of (part.type === 'tool_result' && Array.isArray(part.content) ? part.content : [part])) {
            if (image.type === 'image' && image.source?.data && imageIdFor(image.source.data) === id) {
              return { ok: imageFromPart(image)?.id === id };
            }
          }
        }
      }
      return { ok: false };
    } finally { lines.close(); input.destroy(); }
  }

  // MOBILE-3: page backwards through blocks older than `beforeBlockId`. This
  // NEVER re-reads the tail region the live entry owns; it only reads further
  // BACK in the file, either from blocks already resident in the live parser
  // (fast path, no I/O) or, once those run out, from an independent read of
  // the skipped prefix (readArchiveBlocksBeforeOffset). Deliberately returns
  // no `header`/percentage: a partial archive read must never be priced as
  // if it were the whole session (the context-gauge invariant applies here
  // exactly as it does to the live header).
  const pageTranscript = async (sessionId, params = {}) => {
    const entry = open.get(sessionId);
    if (!entry) return { ok: false, sessionId, reason: 'transcript is not open' };
    const beforeBlockId = params.beforeBlockId;
    if (typeof beforeBlockId !== 'string' || !beforeBlockId) {
      return { ok: false, sessionId, reason: 'beforeBlockId is required' };
    }
    const count = Math.max(1, Math.min(MAX_BLOCKS, Number.isFinite(params.count)
      ? Math.floor(params.count)
      : (entry.windowBlocks || DEFAULT_WINDOW_BLOCKS)));

    // Archive-origin cursor ("a<offset>"): continue reading backward from
    // exactly where the previous page left off.
    const archiveMatch = /^a(\d+)$/.exec(beforeBlockId);
    if (archiveMatch) {
      const endOffset = Number(archiveMatch[1]);
      const { blocks, hasMore } = await readArchiveBlocksBeforeOffset(entry.path, entry.provider, endOffset, count, entry.parser.geminiOmitted);
      return { ok: true, sessionId, blocks, hasMore };
    }

    // Live cursor ("b<seq>"): try the blocks already resident in the live
    // parser first (no file I/O). A key that isn't resident (evicted by the
    // live entry's own MAX_BLOCKS trim, or simply unrecognized) is treated as
    // "older than anything currently loaded" and falls to the tail boundary.
    const idx = entry.parser.blocks.findIndex((block) => block.key === beforeBlockId);
    if (idx < 0) {
      if (entry.tailStartOffset > 0) {
        const { blocks, hasMore } = await readArchiveBlocksBeforeOffset(entry.path, entry.provider, entry.skipped || entry.tailStartOffset, count, entry.parser.geminiOmitted);
        return { ok: true, sessionId, blocks, hasMore };
      }
      return { ok: true, sessionId, blocks: [], hasMore: false };
    }

    const inMemory = newestRows(entry.parser.blocks.slice(0, idx), count);
    const remaining = count - messagesIn(inMemory);
    if (remaining <= 0 || !entry.skipped) {
      return { ok: true, sessionId, blocks: inMemory, hasMore: inMemory.length < idx || Boolean(entry.skipped) };
    }
    const archive = await readArchiveBlocksBeforeOffset(entry.path, entry.provider, entry.skipped, remaining, entry.parser.geminiOmitted);
    return { ok: true, sessionId, blocks: [...archive.blocks, ...inMemory], hasMore: archive.hasMore };
  };

  return {
    emitter,
    open: openTranscript,
    select: cold.select,
    preview,
    run: readRun,
    made(sessionId, file) {
      const same = (change) => change.created && path.isAbsolute(change.path) && path.relative(file, change.path) === '';
      return Boolean(open.get(sessionId)?.parser.blocks.some((row) => row.status === 'ok' && row.changes?.some(same)));
    },
    restoreImage,
    page: pageTranscript,
    refresh: async (sessionId) => {
      const entry = open.get(sessionId);
      if (!entry) return { ok: false, reason: 'transcript is not open' };
      await readNew(entry);
      return { ok: true };
    },
    changes,
    earlier, messages,
    step,
    plan,
    close: closeTranscript,
    closeAll: close,
    dropAll,
    openCount: () => open.size,
  };
}

module.exports = {
  createTranscriptProvider,
  wholeMessageBlocks,
  isCompactContinuation,
  TranscriptParser,
  LineBuffer,
  modelDisplay,
  usageTokens,
  actionForToolUse,
  readSubagentProgress,
  userTextFor,
  imageFromPart,
  imagesFromContent,
  buildDiffPreview,
  transcriptPathFor,
  geminiToolUse,
  geminiModelParts,
  findProviderTranscript,
  readTranscriptTailRecords,
  readTranscriptLastSignal,
  readTranscriptTailSignal,
  readTailLines,
  extractHandoffPath,
  waitForHandoffPath,
  readArchiveBlocksBeforeOffset,
  readPrefixBlocks,
  getPrefixSeed,
  clearPrefixSeedCache,
  prefixCacheEntries,
  prefixCacheBytes,
  prefixScanStats,
  SOURCE_RECORD,
  DEFAULT_WINDOW_BLOCKS,
  MAX_BLOCKS,
  MAX_THOUGHTS,
  MAX_STEPS,
  MAX_IMAGE_BLOCKS,
  MAX_PREFIX_IMAGE_BLOCKS,
  MAX_INITIAL_BYTES,
};
