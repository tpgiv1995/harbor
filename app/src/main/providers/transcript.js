'use strict';

const { watchPath } = require('../watch-path.js');
const { turnSignal } = require('../../shared/claude-turn-state.cjs');

// Transcript provider: the data plane of the Slate conversation surface. Tails
// a session's JSONL transcript (the same files harbor-index.py indexes) and
// parses it into renderer-ready conversation blocks: user bubbles, assistant
// prose, and tool-action rows. The pty is NOT the source here; transcripts
// update for every session Claude Code writes, including sessions running
// outside Harbor, so every tile renders live regardless of where the agent runs.

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { readSessionBeacon, readOwnerProcessAlive } = require('./session-owner.js');
const { processAliveFromEvidence } = require('../../shared/session-run-state.cjs');
const { pastTense, progressive } = require('./plain-english.js');
const { imageStore } = require('./image-store.js');
const { rolloutName, openRollout, rolloutStat, rolloutStream } = require('./rollout-reader.js');
const { readCodexInheritedHistory } = require('./codex-inherited-history.js');
const { UUID_RE: GEMINI_ID_RE, geminiStoreRoot, geminiTranscriptPath, unwrapUserRequest } = require('./gemini-store.js');
const { readGeminiRows, geminiChosenModel } = require('./gemini-model-catalog.js');
const { isApiRequestRecordLine, isApiRequestRecordBytes } = require('./claude-request-records.js');


// Cap what one tile renders; a 2-day session transcript can be tens of MB.
// Keep recent conversation rows plus a bounded set of image-bearing rows.
const MAX_BLOCKS = 240;
// The newest rows a window keeps in arrival order, whatever they are; the
// eviction tiers in push() apply only to the blocks older than these.
const RECENT_BLOCKS = MAX_BLOCKS / 2;
// Images no longer have a cap of their own (2026-11-05): a block carries a small
// reference and the bytes live once in image-store.js, so an image stays exactly
// as long as the rest of the conversation around it. The cap was 32 because the
// base64 rode inside every block, and older screenshots vanished from long chats.
const MAX_IMAGE_BLOCKS = MAX_BLOCKS;
// What a window seeds from the part of a transcript it does not read: the most
// recent image blocks, bounded, because every seeded block takes a slot the live
// tail needs (push() evicts agent rows first). Was 32.
const MAX_PREFIX_IMAGE_BLOCKS = 64;
const MAX_INITIAL_BYTES = 1024 * 1024;
// An open slower than this is reported to the perf log (see onOpenTiming).
const SLOW_OPEN_MS = 2000;
// How often a window still waiting for its transcript repeats the search of
// every project dir; between those, each retry checks only its own cwd's dirs.
const STORE_SCAN_INTERVAL_MS = 30_000;
// Windowed delivery (MOBILE-3): a phone on cellular cannot take the full
// desktop payload. A windowed open trims what gets EMITTED to the client to
// the most recent N blocks; the live parser and its tailing offset are
// untouched, so the desktop default (no `window` hint) is byte-identical.
// Older blocks page in on demand via `page()`, reading further back in the
// file independently of the live-tailing entry.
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

// Model id -> display name + chip tint. The NAME is DERIVED from the id, the
// SAME way the phone does it (web/src/shell/model-label.js prettyModelId), so
// the two surfaces cannot drift and a new model never needs a code change. This
// was a hardcoded regex table, and /^claude-fable-5/ matched claude-fable-5-1
// and rendered a real Fable 5.1 session as "Fable 5" (2026-09-01) while the
// phone, which derives, showed "Fable 5.1", exactly the drift the shared rule
// exists to prevent, and the same no-stale-table doctrine as the model catalog.
// TONE (chip tint) is the only per-family fact left, keyed off the family word
// (family-first ids, plus the legacy family-last claude-3-5-haiku).
const FAMILY_TONE = { fable: 'fable', mythos: 'fable', opus: 'opus', sonnet: 'sonnet', haiku: 'haiku' };

function modelName(modelId) {
  return String(modelId || '')
    .replace(/^claude-/, '')
    .replace(/-\d{8}$/, '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
    .replace(/^Gpt (?=\d)/, 'GPT-')
    // Split version segments read as a version, not two numbers: "Opus 4 5"
    // becomes "Opus 4.5", and "Fable 5 1" becomes "Fable 5.1".
    .replace(/(\d) (\d)/, '$1.$2');
}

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
function geminiModelParts(slug) {
  const id = String(slug || '').trim();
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

// A Codex reasoning effort as the rollout spells it ('high', 'xhigh', 'max',
// 'minimal'), lower-cased; anything that is not a plain word is no effort.
function codexEffort(value) {
  if (typeof value !== 'string') return null;
  const effort = value.trim().toLowerCase();
  return /^[a-z]{3,12}$/.test(effort) ? effort : null;
}

// Conversation prose: unbounded for anything a person actually wrote or read;
// the guard only trims pathological blocks and announces that it did.
function clipProse(text) {
  const s = String(text ?? '');
  if (s.length <= MAX_TEXT_CHARS) return s;
  return `${s.slice(0, MAX_TEXT_CHARS)}\n\n[clipped by Harbor: the full message is in the transcript]`;
}

function clip(text, max = MAX_TEXT_CHARS) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function countLines(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  return s.split('\n').length;
}

// Both separators: on Windows Claude, codex and cursor all write backslash
// paths, and splitting on '/' alone put the whole C:\dev\... path in the chip.
function basename(p) {
  const s = String(p || '').replace(/[\\/]+$/, '');
  return s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
}

// Cursor's munge collapses every RUN of non-alphanumerics to one dash
// ('C:\dev\x' -> 'C-dev-x'), unlike Claude's per-character munge below. The
// per-character spelling this carried until 2026-08-23 built paths no Windows
// cursor dir ever has, so a cursor window derived from its cwd found no
// transcript. Matches mungeCwd in provider-history.js.
function cursorProjectDir(cwd) {
  return String(cwd || '').replace(/^\/+/, '').replace(/[^a-zA-Z0-9]+/g, '-');
}

// Claude Code's project-dir munge: every non-alphanumeric cwd character becomes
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
  const handle = await openRollout(filePath);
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
  const lines = await readTailLines(transcriptPath, { minLines: TAIL_SIGNAL_MIN_LINES, maxBytes: TAIL_SIGNAL_MAX_BYTES });
  const parser = new TranscriptParser(provider);
  for (const line of lines) {
    try { parser.applyLine(JSON.parse(line)); } catch { /* skip partial records */ }
  }
  return parser.header.lastSignal;
}

// One tool_use -> one action row: verb + mono chip + optional right-hand pill,
// in the design's vocabulary. The chip shows the thing acted on; the full value
// rides in chipTitle for hover.
//
// Every name below was measured in the real stores (2026-10-24 survey of 45
// days of Claude transcripts, 20 days of codex rollouts and cursor agent
// transcripts). A tool missing here still renders, as its own name, but it is
// counted as "ran N tools" and never as the command, edit or read it is: on
// Windows every PowerShell call read "ran 1 tool" while the CLI's own screen
// called it a shell command. When a CLI adds or renames a tool, add it here.
function actionForToolUse(block) {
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
      const added = countLines(input.new_string);
      const removed = countLines(input.old_string);
      return mk('Edited', basename(file), {
        pill: { text: `+${added} −${removed}`, tone: 'ok' },
        diff: buildDiffPreview(input.old_string, input.new_string),
      });
    }
    case 'Write':
      return mk('Wrote', basename(file), {
        pill: { text: `${countLines(input.content ?? input.contents)} lines`, tone: 'ok' },
      });
    case 'NotebookEdit':
      return mk('Edited', basename(file));
    case 'apply_patch':
    case 'ApplyPatch':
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
    case 'request_user_input_async':
      return mk('Asked', clip(input.questions?.[0]?.question || input.questions?.[0]?.title || '', 80) || null);
    case 'ExitPlanMode':
      return mk('Proposed plan', null);
    case 'EnterPlanMode':
      return mk('Entered plan mode', null);
    case 'CallDynamicTool':
      // cursor's wrapper around a tool it loaded on demand.
      if (input.toolName) return actionForToolUse({ name: input.toolName, input: input.arguments || {} });
      break;
    default:
      break;
  }
  const mcp = name.match(/^mcp__(.+?)__(.+)$/);
  if (mcp) return mk(prettyToolName(mcp[2]), null, { cv: mcp[1].replace(/^claude_ai_/, '') });
  return mk(prettyToolName(name), primaryInputValue(input));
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
  const file = text(args.Path ?? args.AbsolutePath ?? args.TargetFile ?? args.FilePath ?? args.file_path ?? args.path);
  switch (name) {
    case 'read_file':
    case 'view_file': {
      const start = Number(args.StartLine);
      return { name: 'Read', input: { file_path: file, ...(Number.isFinite(start) && start > 1 ? { offset: start } : {}) } };
    }
    case 'write_file':
    case 'write_to_file':
      return { name: 'Write', input: { file_path: file, content: args.Content ?? args.CodeContent } };
    case 'edit_file':
    case 'replace_file_content':
      return { name: 'Edit', input: { file_path: file, old_string: args.TargetContent ?? args.OldString ?? args.old_string, new_string: args.ReplacementContent ?? args.NewString ?? args.new_string } };
    case 'multi_replace_file_content': {
      const chunks = Array.isArray(args.ReplacementChunks) ? args.ReplacementChunks : [];
      return { name: 'Edit', input: {
        file_path: file,
        old_string: chunks.map((chunk) => chunk?.TargetContent ?? '').join('\n'),
        new_string: chunks.map((chunk) => chunk?.ReplacementContent ?? '').join('\n'),
      } };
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
      const first = Array.isArray(args.Subagents) ? args.Subagents[0] : args;
      return { name: 'Agent', input: { description: first?.Role || first?.TypeName || 'subagent' } };
    }
    case 'send_message':
      return { name: 'send_message', input: { recipient: args.Recipient } };
    case 'manage_subagents':
      return { name: 'list_agents', input: {} };
    case 'schedule':
      return args.CronExpression
        ? { name: 'CronCreate', input: { cron: args.CronExpression } }
        : { name: 'ScheduleWakeup', input: { delaySeconds: args.DurationSeconds, reason: args.Prompt } };
    case 'ask_permission':
      return { name: 'request_user_input_async', input: { questions: [{ question: args.Reason || args.Target }] } };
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
  const files = [];
  let added = 0;
  let removed = 0;
  let created = 0;
  for (const line of String(patch || '').split('\n')) {
    const header = /^\*\*\* (Update|Add|Delete) File: (.+?)\s*$/.exec(line);
    if (header) {
      files.push(header[2]);
      if (header[1] === 'Add') created += 1;
    } else if (!line.startsWith('***')) {
      if (line.startsWith('+')) added += 1;
      else if (line.startsWith('-')) removed += 1;
    }
  }
  if (!files.length) return mk('Edited', null);
  const chip = `${basename(files[0])}${files.length > 1 ? ` +${files.length - 1} more` : ''}`;
  return mk(created === files.length ? 'Wrote' : 'Edited', chip, {
    chipTitle: clip(files.join('\n'), 400),
    pill: { text: `+${added} −${removed}`, tone: 'ok' },
  });
}

// What codex typed into a running command: a lone control key reads as the key
// ("Ctrl+C"), anything else as the quoted text.
function typedKeys(chars) {
  const code = chars.length === 1 ? chars.charCodeAt(0) : -1;
  if (code >= 1 && code <= 26) return `Ctrl+${String.fromCharCode(64 + code)}`;
  return JSON.stringify(chars);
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

// The command a Codex CommandExecution ran, as the cell wrote it: Codex
// records the argv it spawned (`powershell.exe -Command <cmd>`, `bash -lc
// <cmd>`), and the cell's `cmd` is that last argument.
function codexCommandText(command) {
  if (typeof command === 'string') return command;
  if (!Array.isArray(command) || !command.length) return '';
  const at = command.findIndex((arg) => /^-(?:Command|l?c)$/i.test(String(arg)));
  return String(at >= 0 && at + 1 < command.length ? command[at + 1] : command.join(' '));
}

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
  const removed = String(oldString ?? '').split('\n');
  const added = String(newString ?? '').split('\n');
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
  const text = String(raw ?? '').trim();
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

class TranscriptParser {
  constructor(provider = 'claude', seedModel = null) {
    this.provider = provider;
    this.blocks = [];
    this.pendingTools = new Map(); // tool_use id -> action block
    this.delegations = new Map(); // Agent/Task tool_use id -> its action block (subagent progress)
    // Codex code mode: command text -> the action rows that name it and have
    // not yet seen its CommandExecution. See applyCodexLine.
    this.codexNamed = new Map();
    this.codexCodeMode = false;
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
    // Once set, remains true: any evidence of a 1M context window (high-water
    // The window size learned from Claude's own statusline math (pct =
    // tokens/window). Until it is known, usage lines carry tokens only and
    // contextPct stays null; a percentage is never computed from a guess.
    this.learnedWindow = null;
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
    block.key = `b${this.seq++}`;
    this.blocks.push(block);
    while (this.blocks.length > MAX_BLOCKS) {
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
      const evictable = this.blocks.length - RECENT_BLOCKS;
      const oldest = (test) => {
        for (let i = 0; i < evictable; i += 1) if (test(this.blocks[i])) return i;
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
      if (dropIndex < 0) dropIndex = 0; // only Pat's own image prompts remain in the older half
      const [dropped] = this.blocks.splice(dropIndex, 1);
      this.releaseBlock(dropped);
    }
    this.trimImages();
    return block;
  }

  trimImages() {
    // 2026-11-05: blocks now carry a reference, not the base64 (image-store.js),
    // so the renderer heap no longer holds image payloads and MAX_IMAGE_BLOCKS
    // equals MAX_BLOCKS: this no longer fires. It stays as the guard for the day a
    // block carries bytes again. The history below is why it existed.
    // Image-payload cap on the LIVE path (2026-09-06). A block's base64 image
    // data URI is the only large thing a block carries; every screenshot a long
    // browser/orchestration session takes rode in the transcript AND out to the
    // renderer with nothing bounding it, because the total-block trim above
    // deliberately KEEPS images (it only drops them once all 240 blocks are
    // images). The renderer then held every screenshot of every open window and
    // died of an out-of-memory crash (render-process-gone reason "oom",
    // 0xE0000008), caught by the crash-capture instrumentation ~4h into busy
    // sessions on 2026-09-06 after the older -36861 crashes could not be
    // decoded. MAX_IMAGE_BLOCKS already caps the initial prefix scan
    // (readPrefixImageBlocks); enforce the SAME bound live so retained base64 is
    // finite. Drop the oldest image-bearing block once over the cap: the 32 most
    // recent images stay on screen, and the full image is always in the JSONL.
    // Human text survives payload eviction; changed/removed deltas make the
    // renderer release the old payload too.
    let imageBlocks = 0;
    for (const item of this.blocks) if (item.images?.length) imageBlocks += 1;
    while (imageBlocks > MAX_IMAGE_BLOCKS) {
      const dropIndex = this.blocks.findIndex((item) => item.images?.length);
      if (dropIndex < 0) break;
      const oldest = this.blocks[dropIndex];
      if (oldest.kind === 'user' && !oldest.peer && oldest.text) {
        // The payload limit must not delete the question beside the picture.
        // Send an explicit empty array so a client also releases its image.
        oldest.images = [];
        this.imageChanges.add(oldest.key);
      } else {
        const [dropped] = this.blocks.splice(dropIndex, 1);
        this.releaseBlock(dropped);
      }
      imageBlocks -= 1;
    }
  }

  userBlock(raw, user, ts, changed) {
    const dequeued = this.dequeuedUser;
    this.dequeuedUser = null;
    if (dequeued?.block && dequeued.key === normalizeQueuedKey(raw) && this.blocks.includes(dequeued.block)) {
      changed.push(dequeued.block.key);
      return dequeued.block;
    }
    return this.push({ kind: 'user', text: user.text, command: user.command, ts,
      ...(isPeerMessage(raw) ? { peer: true, peerFrom: user.peerFrom || null } : {}) });
  }

  releaseBlock(block) {
    if (block?.toolId) { this.pendingTools.delete(block.toolId); this.delegations.delete(block.toolId); }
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
    this.trimImages();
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
      return changed;
    }

    if (obj.type === 'user') {
      this.noteUserRecord(obj, ts, changed);
      const content = obj.message?.content;
      if (typeof content === 'string') {
        if (obj.isMeta) return changed;
        if (isCompactContinuation(obj, content)) {
          this.push({ kind: 'note', text: 'Session compacted: earlier context was summarized.', ts });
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
        for (const part of content) {
          if (!part || typeof part !== 'object') continue;
          if (part.type === 'text' && !obj.isMeta) {
            if (isCompactContinuation(obj, part.text)) {
              this.push({ kind: 'note', text: 'Session compacted: earlier context was summarized.', ts });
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
                attachImages(lastUserInLine, [img]);
              } else {
                lastUserInLine = this.push({ kind: 'user', text: '', images: [img], ts });
              }
              this.header.lastSignal = 'user-turn';
            }
          } else if (part.type === 'tool_result') {
            const action = this.pendingTools.get(part.tool_use_id);
            if (action) {
              action.status = part.is_error ? 'err' : 'ok';
              if (part.is_error && !action.pill) action.pill = { text: 'error', tone: 'err' };
              this.pendingTools.delete(part.tool_use_id);
              changed.push(action.key);
            }
            const resultImages = imagesFromContent(part.content);
            if (resultImages.length) {
              // Tool results use a user-role API envelope, but their content is
              // assistant/tool context, not an image the human sent.
              lastUserInLine = this.push({ kind: 'assistant', text: '', images: resultImages, ts });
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
      if (obj.operation === 'enqueue') {
        this.dequeuedUser = null;
        const user = userTextFor(obj.content);
        const peer = isPeerMessage(obj.content);
        const entry = { key: normalizeQueuedKey(obj.content), ts, from: user ? (peer ? 'peer' : 'you') : 'task', priority: queuePriority(obj.content), block: null };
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
          const key = normalizeQueuedKey(obj.content);
          index = this.queuePending.findIndex((item) => item.key === key);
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
      if (obj.attachment.origin && obj.attachment.origin.kind !== 'human') return changed;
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
        attachImages(existing, images);
        existing.queueState = 'delivered';
        existing.deliveredTs = ts;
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
              attachImages(lastAssistantInLine, [img]);
            } else {
              lastAssistantInLine = this.push({ kind: 'assistant', text: '', images: [img], ts });
            }
          }
        } else if (part.type === 'tool_use') {
          const action = this.push({
            kind: 'action',
            toolId: part.id || null,
            status: 'run',
            ts,
            ...actionForToolUse(part),
          });
          if (part.id) this.pendingTools.set(part.id, action);
          if (part.id && (part.name === 'Agent' || part.name === 'Task')) this.delegations.set(part.id, action);
        } else if (part.type === 'thinking') {
          // Claude's own reasoning arrives here with EMPTY text and never
          // renders; the working shimmer covers "busy". But since Opus 5.5 /
          // Sonnet 5.5 the short notes the model writes between tool calls
          // ("Setting up two worktrees off HEAD...") come back as thinking
          // blocks WITH text, and hiding them left windows silent for whole
          // turns (2026-09-28). Only non-empty text is shown, as a
          // progress line, and it never becomes the "last assistant" block.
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
    } else if (obj.type === 'event_msg' && payload.type === 'token_count') {
      this.noteCodexTokenCount(payload.info, ts, changed);
    } else if (obj.type === 'event_msg' && payload.type === 'user_message' && payload.message) {
      // Another session's typed message names its sender (typedSenderParts).
      const peer = typedSenderParts(payload.message);
      this.startTurn(this.push({ kind: 'user', text: clipProse(peer ? peer.body : payload.message), ts, ...(peer ? { peer: true, peerFrom: peer.from } : {}) }), ts);
      this.header.lastSignal = 'user-turn';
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
          .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
          .filter(Boolean)
          .join('\n')
          .trim();
        if (text) {
          const user = item.type === 'UserMessage';
          const block = this.push({ kind: user ? 'user' : 'assistant', text: clipProse(text), ts });
          // A task runs from a prompt to the next one, as in the Claude path.
          if (user) this.startTurn(block, ts);
          // Codex narrates mid-turn ("phase": "commentary"); only its final
          // answer ends the turn (2026-10-29: 13 of 15 messages in one real
          // session were commentary, so the window read idle while it worked).
          this.header.lastSignal = user ? 'user-turn' : (item.phase === 'commentary' || item.delivery === 'async' ? 'user-turn' : 'idle');
        }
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
          if (!row.toolId || !this.pendingTools.has(row.toolId)) { row.status = status; changed.push(row.key); }
        } else if (command) {
          this.push({ kind: 'action', toolId: null, status, ts, ...actionForToolUse({ name: 'exec_command', input: { command } }) });
        }
      }
    } else if (obj.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(payload.type)) {
      let name = payload.name || 'Tool';
      let input = payload.arguments ?? payload.input ?? {};
      let code = false;
      if (typeof input === 'string') {
        const snippet = codexToolSnippet(input);
        if (snippet) ({ name, input } = snippet);
        else { try { input = JSON.parse(input); } catch { input = { command: input }; } }
        code = Boolean(snippet) && payload.type === 'custom_tool_call';
      }
      if (code) this.codexCodeMode = true;
      if (input.cmd && !input.command) input.command = input.cmd;
      const tool = { name, input };
      const action = this.push({ kind: 'action', toolId: payload.call_id || payload.id || null, status: 'run', ts, ...actionForToolUse(tool) });
      if (action.toolId) this.pendingTools.set(action.toolId, action);
      if (name === 'exec_command' && typeof input.command === 'string') {
        const rows = this.codexNamed.get(input.command) || [];
        rows.push(action);
        this.codexNamed.set(input.command, rows);
      }
      this.header.lastSignal = 'tool-pending';
    } else if (obj.type === 'response_item' && ['function_call_output', 'custom_tool_call_output'].includes(payload.type)) {
      const action = this.pendingTools.get(payload.call_id);
      if (action) {
        action.status = action.codexStatus
          || (/Process exited with code [1-9]|error/i.test(String(payload.output || '')) ? 'err' : 'ok');
        this.pendingTools.delete(payload.call_id);
        changed.push(action.key);
      }
    } else if (obj.type === 'event_msg' && ['task_complete', 'task_completed'].includes(payload.type)) {
      this.header.lastSignal = 'idle';
      this.settleCodexTurn(ts, changed);
    } else if (obj.type === 'compacted') {
      this.push({ kind: 'note', text: 'Session compacted: earlier context was summarized.', ts });
    } else if (obj.type === 'event_msg' && payload.type === 'turn_aborted') {
      // An interrupt ends the turn with its tools unanswered; without this the
      // window said "Running ..." for as long as the process lived.
      for (const action of this.pendingTools.values()) {
        action.status = 'err';
        changed.push(action.key);
      }
      this.pendingTools.clear();
      this.push({ kind: 'note', text: 'Interrupted', ts });
      this.header.lastSignal = 'idle';
      this.settleCodexTurn(ts, changed);
    }
    return changed;
  }

  applyCursorLine(obj) {
    const changed = [];
    if (obj.type === 'turn_ended') { this.header.lastSignal = 'idle'; return changed; }
    const content = obj.message?.content;
    if (!Array.isArray(content)) return changed;
    if (obj.role === 'user') {
      for (const part of content) {
        if (part?.type !== 'text' || !part.text) continue;
        const framed = String(part.text).match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/i);
        const text = framed?.[1]?.trim() || (String(part.text).startsWith('<') ? null : part.text);
        if (text) this.push({ kind: 'user', text: clipProse(text), ts: obj.timestamp || null });
      }
      this.header.lastSignal = 'user-turn';
      return changed;
    }
    if (obj.role !== 'assistant') return changed;
    for (const part of content) {
      if (part?.type === 'text' && part.text) this.push({ kind: 'assistant', text: clipProse(part.text), ts: obj.timestamp || null });
      else if (part?.type === 'tool_use') {
        const action = this.push({ kind: 'action', toolId: part.id || null, status: 'run', ...actionForToolUse(part) });
        if (part.id) this.pendingTools.set(part.id, action);
      } else if (part?.type === 'tool_result') {
        const action = this.pendingTools.get(part.tool_use_id);
        if (action) { action.status = part.is_error ? 'err' : 'ok'; this.pendingTools.delete(part.tool_use_id); changed.push(action.key); }
      }
    }
    this.header.lastSignal = this.pendingTools.size ? 'tool-pending' : 'idle';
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
  //    `thinking` is the model's private reasoning: not drawn, like Claude's.
  //  - GENERIC: a tool's RESULT. It names no tool, and results arrive one per
  //    call in the order the calls were made, so they settle the oldest pending
  //    row first (the same order pendingTools holds them). status ERROR, or a
  //    "Command exited with code N" with N not 0, is a failed row.
  //  - SYSTEM_MESSAGE: bookkeeping. "...stopped due to server restart" after a
  //    resume means the calls still pending will never finish.
  // The step schema has no id to pair on and no context window: the percentage
  // comes only from the status tee (DESIGN D5), never from a guess (C21).
  applyGeminiLine(obj) {
    const changed = [];
    const ts = obj.created_at || null;
    if (ts) this.header.lastEventTs = ts;
    if (obj.type === 'USER_INPUT') {
      const text = unwrapUserRequest(obj.content);
      if (!text) return changed;
      const peer = typedSenderParts(text);
      this.push({ kind: 'user', text: clipProse(peer ? peer.body : text), ts, ...(peer ? { peer: true, peerFrom: peer.from } : {}) });
      this.header.lastSignal = 'user-turn';
    } else if (obj.type === 'PLANNER_RESPONSE') {
      const parts = geminiModelParts(obj.model);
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
        this.header.contextPct = this.learnedWindow
          ? Math.max(1, Math.min(99, Math.round((tokens / this.learnedWindow) * 100)))
          : null;
      }
      const text = typeof obj.content === 'string' ? obj.content.trim() : '';
      if (text) this.push({ kind: 'assistant', text: clipProse(text), ts });
      const calls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
      calls.forEach((call, index) => {
        const toolId = `gemini-${obj.step_index ?? this.seq}-${index}`;
        const action = this.push({ kind: 'action', toolId, status: 'run', ts, ...actionForToolUse(geminiToolUse(call)) });
        this.pendingTools.set(toolId, action);
      });
      if (calls.length) this.header.lastSignal = 'tool-pending';
      else if (text) this.header.lastSignal = 'idle';
    } else if (obj.type === 'GENERIC') {
      const first = this.pendingTools.keys().next();
      if (!first.done) {
        const action = this.pendingTools.get(first.value);
        const failed = obj.status === 'ERROR' || Boolean(obj.error) || /Command exited with code [1-9]/.test(String(obj.content || ''));
        action.status = failed ? 'err' : 'ok';
        this.pendingTools.delete(first.value);
        changed.push(action.key);
        // More results owed: still running tools. None owed: the model reads them next.
        this.header.lastSignal = this.pendingTools.size ? 'tool-pending' : 'user-turn';
      }
    } else if (obj.type === 'SYSTEM_MESSAGE' && /stopped due to server restart/i.test(String(obj.content || ''))) {
      for (const action of this.pendingTools.values()) {
        action.status = 'err';
        changed.push(action.key);
      }
      this.pendingTools.clear();
    }
    return changed;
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
  constructor() { this.rest = ''; }
  feed(chunk) {
    const text = this.rest + chunk;
    const lines = text.split('\n');
    this.rest = lines.pop() ?? '';
    return lines.filter((l) => l.trim());
  }
}

// Large transcripts initialize from a small recent tail. Scan the skipped
// prefix cheaply for image-bearing JSONL records only, so pasted images remain
// available without parsing every old text/tool event.
async function readPrefixImageBlocks(filePath, endOffset, provider = 'claude') {
  if (endOffset <= 0) return [];
  const stream = rolloutStream(filePath, { start: 0, end: endOffset - 1, encoding: 'utf8' });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const images = [];
  for await (const line of lines) {
    // A request copy repeats the session's pasted images inside its messages;
    // it is never a block, and JSON.parse of one is the expensive part.
    if (isApiRequestRecordLine(line)) continue;
    if (!/"type"\s*:\s*"image"/.test(line)) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const parser = new TranscriptParser(provider);
    parser.applyLine(obj);
    for (const block of parser.blocks) {
      if (!block.images?.length) continue;
      const { key: _key, ...retained } = block;
      images.push(retained);
      if (images.length > MAX_PREFIX_IMAGE_BLOCKS) images.shift();
    }
  }
  return images;
}

// THE USER'S OWN MESSAGES ABOVE THE WINDOW COME BACK (2026-11-04: scrolling
// back showed messages missing, mostly the user's own).
// A window opens on its last MAX_INITIAL_BYTES, and nothing ever pages a
// desktop window back (pageTranscript has no desktop caller). In a busy session
// that megabyte is minutes: measured on this very session, 17.3 MB, the last
// 1 MB began 20 minutes back, because tool results and the CLI's
// api-request-blob records dwarf the prompts. So after any restart or reload
// (five that evening) every window showed its opening prompt, then a jump, and
// Claude's replies to messages that were no longer on screen. The skipped
// prefix is already streamed once for images (readPrefixImageBlocks), so the
// same pass now also picks out the user's prompts and mid-turn (queued)
// messages, parsed in file order by one real parser so an enqueue and its
// remove pair up, and seeds the most recent MAX_PREFIX_USER_BLOCKS of them.
// A cap keeps a chatty session from filling the window with prompts and
// starving the live rows (the peer-message lesson).
//
// CLAUDE'S REPLIES ABOVE THE WINDOW COME BACK TOO (2026-11-15: after a restart
// of Harbor mid-read, the reply being read was gone from session 3156e3c0). The
// 11-04 fix left Claude's prose out on the theory that the
// 240-block trim would evict it again. That holds only when the tail is full of
// rows, and the CLI now writes about 1 MB of bookkeeping (api-request-blob,
// prompt_snapshot, instructions, skill listings) every few minutes: on that
// orchestrator session (90 MB) the 1 MB tail at the restart began after 21:21,
// so the window showed Pat's 21:06 prompt (seeded) and then the 21:23 reply,
// and the three replies between them (one of 4,546 characters he was reading)
// were only in the file. The same scan now keeps the newest MAX_PREFIX_PROSE_BLOCKS
// of Claude's text replies in a list of their own (an assistant line must never
// reach the prompt parser: it clears the dequeue state the seed hands over).
// Tool rows stay out. When the tail does hold a full window, the trim drops
// these first (they are the oldest non-prompt rows), which costs nothing.
const MAX_PREFIX_USER_BLOCKS = 40;
const MAX_PREFIX_PROSE_BLOCKS = 80;
const PREFIX_USER_LINE = /"type"\s*:\s*"user"/;
const PREFIX_QUEUE_LINE = /"type"\s*:\s*"queue-operation"|"queued_command"/;
const PREFIX_IMAGE_LINE = /"type"\s*:\s*"image"/;
const PREFIX_ASSISTANT_LINE = /"type"\s*:\s*"assistant"/;
const PREFIX_TEXT_PART = /"type"\s*:\s*"text"/;
const SOURCE_RECORD = Symbol('source-record');

// THE SKIPPED PREFIX IS SCANNED ONCE PER FILE, NOT ONCE PER WINDOW OPEN
// (2026-11-06, perf lane B3). Every entry creation (a window open, and every
// renderer reload, which opens them all again) streamed bytes 0..tailStart of
// the file through readline and JSON-parsed each user, queue and image line:
// 343 MB for the biggest session, to rebuild the same 40 prompts and 64 images
// as last time. The scan is now a resumable state (the real parser, the line
// counter, the image list, the opening prompt) kept per (provider, path) in a
// small bounded cache:
// - same file, same end offset: nothing is read from the prefix;
// - the file only grew (tailStart moves forward as the transcript does): only
//   the bytes between the old and new end are streamed, into the SAME parser,
//   which is exactly what one longer scan would have done (the old end is a
//   record boundary, so the parser, the line numbers and the pending queue
//   carry over unchanged);
// - anything else (another file, a rewrite, a shorter offset, an end that is
//   not a record boundary, an image the store has since evicted) scans from
//   byte 0 like before.
// "Same file" is the device and inode plus a hash of the first and of the last
// 4 KB before the cached end, so a rewritten transcript cannot be mistaken for
// the one that was scanned. Each caller gets its own deep copy of the blocks:
// the live parser mutates the blocks it is handed.
// Sixteen entries because the stage restores up to sixteen windows, and a
// restore (or a renderer reload) reopens them all: with four, a fifth window
// evicted the first and every reload rescanned from byte 0 (Astra review
// 2026-11-06). Bounded by bytes as well.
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
const prefixCache = new Map(); // `${provider}\0${path}` -> { state, endOffset, fp, identity, bytes }; Map order is the LRU order
const prefixLocks = new Map(); // same key -> promise of the work in flight (one scan per file at a time)
const prefixScanStats = { scans: 0, bytesStreamed: 0, hits: 0, extended: 0, misses: 0 };

function newPrefixScan(provider) {
  return {
    provider,
    conversation: new TranscriptParser(provider),
    order: new WeakMap(), // block -> the line number that created it
    source: new WeakMap(), // conversation block -> `${line}:${index}` (the opening-prompt match key)
    images: [], // image blocks outside a prompt, newest last, at most MAX_PREFIX_IMAGE_BLOCKS
    prose: [], // Claude's text replies, newest last, at most MAX_PREFIX_PROSE_BLOCKS
    lineNo: 0,
    opening: null,
  };
}

// Stream bytes [from, to) of the file into the scan. `from` is 0 or a record
// boundary; `to` ends on whatever the caller asked for (a record boundary for
// every real caller; the line a tail start cut in half fails JSON.parse and is
// skipped, as it always was).
async function advancePrefixScan(state, filePath, from, to) {
  if (!(to > from)) return;
  prefixScanStats.scans += 1;
  prefixScanStats.bytesStreamed += to - from;
  const { provider, conversation, order, source, images } = state;
  const stream = rolloutStream(filePath, { start: from, end: to - 1, encoding: 'utf8' });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of lines) {
    state.lineNo += 1;
    // A request copy quotes whole prompts and pasted images; it is never a block.
    if (isApiRequestRecordLine(line)) continue;
    const lineNo = state.lineNo;
    const prompt = PREFIX_USER_LINE.test(line) && !line.includes('"tool_result"');
    const queued = !prompt && PREFIX_QUEUE_LINE.test(line);
    const image = !prompt && !queued && PREFIX_IMAGE_LINE.test(line);
    const reply = !prompt && !queued && !image && PREFIX_ASSISTANT_LINE.test(line) && PREFIX_TEXT_PART.test(line);
    if (!prompt && !queued && !image && !reply) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; } // the line the tail start cut in half
    if (reply) {
      // A throwaway parser per line (as for images) so the text gets exactly
      // the live window's treatment, fed only the line's text parts so no tool
      // row is born; the prompt parser never sees it.
      if (obj?.type !== 'assistant' || obj.isSidechain || !Array.isArray(obj.message?.content)) continue;
      const parts = obj.message.content.filter((part) => part?.type === 'text');
      if (!parts.length) continue;
      const parser = new TranscriptParser(provider);
      applyLineDeferred(parser, { ...obj, message: { ...obj.message, content: parts } });
      state.prose ||= [];
      for (const block of parser.blocks) {
        if (block.kind !== 'assistant' || !block.text) continue;
        const { key: _key, ...retained } = block;
        order.set(retained, lineNo);
        state.prose.push(retained);
        if (state.prose.length > MAX_PREFIX_PROSE_BLOCKS) state.prose.shift();
      }
      continue;
    }
    if (image) {
      // Images outside a prompt (a tool's screenshot): per line, as before.
      const parser = new TranscriptParser(provider);
      applyLineDeferred(parser, obj);
      for (const block of parser.blocks) {
        if (!block.images?.length) continue;
        const { key: _key, ...retained } = block;
        order.set(retained, lineNo);
        images.push(retained);
        if (images.length > MAX_PREFIX_IMAGE_BLOCKS) images.shift();
      }
      continue;
    }
    const before = new Set(conversation.blocks);
    const beforeSeq = conversation.seq;
    applyLineDeferred(conversation, obj);
    if (!state.opening) state.opening = conversation.blocks.find(block => block.kind === 'user') || null;
    for (const block of conversation.blocks) if (!before.has(block)) {
      order.set(block, lineNo);
      source.set(block, `${lineNo}:${Number(block.key.slice(1)) - beforeSeq}`);
    }
  }
  settlePrefixImages(state);
}

// Decide, per image-bearing block, whether a seed can still use its pictures:
// the newest MAX_PREFIX_IMAGE_BLOCKS (the opening prompt is outside that count)
// go to the store now, the rest are released unstored. A block is released only
// when MAX_PREFIX_IMAGE_BLOCKS blocks are strictly newer, so a tie never costs
// a picture the snapshot below will keep.
function settlePrefixImages(state) {
  const { conversation, order, images, opening } = state;
  const candidates = [];
  for (const block of conversation.blocks) if (block.images?.length) candidates.push(block);
  for (const block of images) candidates.push(block);
  // The opening is kept apart from the parser's retained window: on a long
  // session the parser has trimmed it away, and its pictures were then never
  // stored, so the seed carried id-less references that replaced the opening
  // window's real ones (Astra review 2026-11-06).
  if (opening?.images?.length && !candidates.includes(opening)) candidates.push(opening);
  const stamps = candidates.filter((block) => block !== opening).map((block) => order.get(block) || 0).sort((a, b) => b - a);
  const cutoff = stamps.length >= MAX_PREFIX_IMAGE_BLOCKS ? stamps[MAX_PREFIX_IMAGE_BLOCKS - 1] : -Infinity;
  for (const block of candidates) {
    const keep = block === opening || (order.get(block) || 0) >= cutoff;
    for (const ref of block.images) {
      if (keep) commitImageRef(ref); else releaseImageRef(ref);
    }
  }
}

// What a window seeds from the scan: the newest `maxUserBlocks` prompts, the
// opening, every image-bearing block (bounded by MAX_PREFIX_IMAGE_BLOCKS), in
// file order, as deep copies the caller owns; plus the Claude queue state the
// parser carried, with its block references pointing at those copies (null when
// the block is not seeded). `stale` says a seeded picture cannot be served
// (released unstored, or evicted from the store since): the caller must rescan.
function snapshotPrefixScan(state, maxUserBlocks) {
  const { conversation, order, source, images, opening } = state;
  const selected = new Set(conversation.blocks.filter((item) => item.kind === 'user' && !item.peer).slice(-maxUserBlocks));
  // The separately seeded opening needs its final delivery state even when
  // it predates the recent forty prompts or the parser's retained window.
  if (opening) selected.add(opening);
  // Prompt images share the image allowance, not the forty human-text slots.
  // Peer traffic must never spend those slots either.
  for (const block of conversation.blocks) if (block.images?.length) selected.add(block);
  const copyOf = new Map();
  const copyOrder = new Map();
  const kept = [];
  const copyBlock = (block, record) => {
    const { key: _key, ...rest } = block;
    const copy = structuredClone(rest);
    if (record !== undefined) Object.defineProperty(copy, SOURCE_RECORD, { value: record });
    copyOrder.set(copy, order.get(block) || 0);
    return copy;
  };
  for (const block of selected) {
    const copy = copyBlock(block, source.get(block));
    copyOf.set(block, copy);
    kept.push(copy);
  }
  for (const block of images) kept.push(copyBlock(block));
  for (const block of state.prose || []) kept.push(copyBlock(block));
  const ordered = kept.sort((a, b) => copyOrder.get(a) - copyOrder.get(b));
  // Seed at most MAX_PREFIX_IMAGE_BLOCKS image blocks, the most recent. An older
  // prompt keeps its words (the image goes, its text never does); an older
  // image-only block is not seeded. The opening keeps whatever it carries.
  const openingCopy = opening ? copyOf.get(opening) : null;
  let seenImages = 0;
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const block = ordered[i];
    if (!block.images?.length || block === openingCopy) continue;
    seenImages += 1;
    if (seenImages <= MAX_PREFIX_IMAGE_BLOCKS) continue;
    if (block.kind === 'user' && !block.peer && block.text) block.images = [];
    else ordered[i] = null;
  }
  const blocks = ordered.filter(Boolean);
  const seeded = new Set(blocks);
  const refOf = (block) => {
    const copy = block ? copyOf.get(block) : null;
    return copy && seeded.has(copy) ? copy : null;
  };
  const queue = {
    pending: conversation.queuePending.map((item) => ({ ...item, block: refOf(item.block) })),
    byText: [...conversation.queuedByText].map(([key, block]) => [key, refOf(block)]),
    dequeued: conversation.dequeuedUser ? { ...conversation.dequeuedUser, block: refOf(conversation.dequeuedUser.block) } : null,
    // The task in flight when the prefix ends, so a turn that began before the
    // tail still clocks from its own start (its tokens are counted from the tail).
    turn: conversation.turn ? { startTs: conversation.turn.startTs, turnIndex: conversation.turn.turnIndex, block: refOf(conversation.turn.block) } : null,
  };
  const stale = blocks.some((block) => block.images?.some((ref) => !ref.id || !imageStore.has(ref.id)));
  return { blocks, queue, stale };
}

function prefixScanBytes(state) {
  try { return JSON.stringify(state.conversation.blocks).length + JSON.stringify(state.images).length + JSON.stringify(state.prose || []).length; } catch { return PREFIX_CACHE_MAX_BYTES; }
}

function trimPrefixCache() {
  let total = 0;
  for (const entry of prefixCache.values()) total += entry.bytes;
  for (const [key, entry] of prefixCache) {
    if (prefixCache.size <= PREFIX_CACHE_MAX_ENTRIES && total <= PREFIX_CACHE_MAX_BYTES) break;
    prefixCache.delete(key);
    total -= entry.bytes;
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
  const last = await handle.read(tail, 0, length, end - length);
  if (first.bytesRead !== length || last.bytesRead !== length) return null;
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
  return { head: hash(head), tail: hash(tail), mid: mid.digest('hex'), newline: tail[length - 1] === 0x0a };
}

async function buildPrefixSeed(key, filePath, endOffset, provider, maxUserBlocks, useCache) {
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
        try {
          if (mode === 'extended') {
            await advancePrefixScan(cached.state, filePath, cached.endOffset, endOffset);
            cached.endOffset = endOffset;
            cached.fp = fp;
            cached.fileSize = fileSize;
            cached.fileMtimeMs = fileMtimeMs;
            cached.bytes = prefixScanBytes(cached.state);
          }
        } catch (error) {
          prefixCache.delete(key);
          throw error;
        }
        // Every validated reuse moves the whole-file stamp forward, so the
        // same-size-rewrite check compares against the file as last seen, not
        // as first scanned (Astra review round 2: a grown file whose tail start
        // stayed put kept a stale stamp, and a later same-size rewrite hit).
        cached.fileSize = fileSize;
        cached.fileMtimeMs = fileMtimeMs;
        const snapshot = snapshotPrefixScan(cached.state, maxUserBlocks);
        if (!snapshot.stale) {
          prefixCache.delete(key);
          prefixCache.set(key, cached);
          trimPrefixCache();
          prefixScanStats[mode === 'hit' ? 'hits' : 'extended'] += 1;
          return { blocks: snapshot.blocks, queue: snapshot.queue, mode };
        }
      }
      prefixCache.delete(key); // another file, a rewrite, or pictures the store no longer holds
    }
    // From byte 0. A cached scan that reaches FURTHER than this caller keeps its place.
    const state = newPrefixScan(provider);
    await advancePrefixScan(state, filePath, 0, endOffset);
    const snapshot = snapshotPrefixScan(state, maxUserBlocks);
    prefixScanStats.misses += 1;
    const resident = prefixCache.get(key);
    if (cacheable && (!resident || resident.endOffset <= endOffset)) {
      prefixCache.delete(key);
      prefixCache.set(key, { state, endOffset, fp, identity, fileSize, fileMtimeMs, bytes: prefixScanBytes(state) });
      trimPrefixCache();
    }
    return { blocks: snapshot.blocks, queue: snapshot.queue, mode: 'miss' };
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function getPrefixSeed(filePath, endOffset, provider = 'claude', maxUserBlocks = MAX_PREFIX_USER_BLOCKS, { cache = true } = {}) {
  if (!(endOffset > 0)) return { blocks: [], queue: { pending: [], byText: [], dequeued: null }, mode: 'empty' };
  const key = `${provider}\0${filePath}`;
  const previous = prefixLocks.get(key) || Promise.resolve();
  const run = previous.then(() => buildPrefixSeed(key, filePath, endOffset, provider, maxUserBlocks, cache));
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

// THE SESSION'S OPENING PROMPT IS NEVER OUT OF REACH (2026-08-13). A large
// transcript initializes from its last MAX_INITIAL_BYTES, so the first thing
// the user typed — the message the whole session is an answer to — fell outside
// the parsed window and the tile opened on Claude replying to nothing, so
// first messages looked lost.
//
// It is not a rare edge. A pasted screenshot rides in the JSONL as base64, so
// ONE image-bearing first message is routinely larger than the entire window:
// measured on the real transcript he reported, the opening user line was
// 1,109,121 bytes against a 1,048,576-byte window. That message could not be
// recovered from either direction — too big to fit in the tail, and
// readPrefixImageBlocks reads bytes 0..tailStart-1, which CUT THAT SAME LINE IN
// HALF, so its JSON.parse threw and the image seeder dropped it too.
//
// So the opening is read FORWARD from byte 0, in chunks, stopping at the first
// user block. The common case touches a few KB; the cap only matters when the
// first message is itself enormous, and a line that does not complete inside it
// is left alone rather than half-parsed.
const OPENING_SCAN_BYTES = 16 * 1024 * 1024;
const OPENING_CHUNK_BYTES = 256 * 1024;

// Both sides must own complete JSONL records. An arbitrary byte boundary
// dropped the crossing line from the prefix AND the tail, including prompts.
async function initialTailOffset(filePath, size) {
  let end = Math.max(0, size - MAX_INITIAL_BYTES);
  if (!end) return 0;
  const handle = await openRollout(filePath);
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

async function readOpeningBlock(filePath, provider = 'claude', limitBytes = OPENING_SCAN_BYTES) {
  const handle = await openRollout(filePath);
  const parser = new TranscriptParser(provider);
  let carry = Buffer.alloc(0);
  let position = 0;
  let lineNo = 0;
  try {
    while (position < limitBytes) {
      const want = Math.min(OPENING_CHUNK_BYTES, limitBytes - position);
      const chunk = Buffer.alloc(want);
      const { bytesRead } = await handle.read(chunk, 0, want, position);
      if (!bytesRead) break;
      position += bytesRead;
      const data = carry.length
        ? Buffer.concat([carry, chunk.subarray(0, bytesRead)])
        : chunk.subarray(0, bytesRead);
      let lineStart = 0;
      for (let i = 0; i < data.length; i += 1) {
        // Split on raw '\n' bytes: 0x0a never occurs inside a multi-byte UTF-8
        // sequence, so line boundaries stay exact without decoding first.
        if (data[i] !== 0x0a) continue;
        lineNo += 1;
        if (isApiRequestRecordBytes(data, lineStart, i)) { lineStart = i + 1; continue; }
        const line = data.toString('utf8', lineStart, i);
        lineStart = i + 1;
        let obj = null;
        try { obj = JSON.parse(line); } catch { continue; }
        const beforeSeq = parser.seq;
        parser.applyLine(obj);
        const opening = parser.blocks.find((block) => block.kind === 'user');
        if (opening) {
          const { key: _key, ...retained } = opening;
          Object.defineProperty(retained, SOURCE_RECORD, { value: `${lineNo}:${Number(opening.key.slice(1)) - beforeSeq}` });
          return retained;
        }
      }
      // A trailing partial line is never parsed; it is carried into the next
      // chunk, which is what lets a single multi-megabyte line be read whole.
      carry = data.subarray(lineStart);
    }
  } finally {
    await handle.close();
  }
  return null;
}

// Read one chunk of the file ending at `endOffset` (a byte position that is
// always a real line-start boundary: either a live entry's tail-read offset,
// or a previously returned page's oldest block offset) and parse every full
// line inside it with a fresh, throwaway TranscriptParser. The first line of
// the chunk is discarded when `start > 0` since it is cut mid-line by our
// arbitrary chunk boundary, exactly like the live tailing reader's own
// `skipFirstPartial`. Splitting on raw '\n' bytes (never on decoded string
// length) keeps line-start offsets exact regardless of multi-byte UTF-8.
async function readChunkEndingAt(filePath, provider, endOffset, chunkSize) {
  const start = Math.max(0, endOffset - chunkSize);
  if (start >= endOffset) return { blocks: [], reachedStart: true };
  const handle = await openRollout(filePath);
  let buffer;
  try {
    buffer = Buffer.alloc(endOffset - start);
    await handle.read(buffer, 0, buffer.length, start);
  } finally {
    await handle.close();
  }
  const lineRanges = [];
  let lineBegin = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 0x0a) {
      lineRanges.push([lineBegin, i]);
      lineBegin = i + 1;
    }
  }
  const parser = new TranscriptParser(provider);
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
    applyLineDeferred(parser, obj);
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
  return { blocks: parser.blocks, reachedStart: start === 0 };
}

// Grow the read window backward from `endOffset` until at least `minCount`
// blocks are found or the start of the file is reached. Doubling keeps a
// short session's page cheap (one small chunk) while a page deep into a
// 100+MB file still terminates in a bounded number of reads.
async function readArchiveBlocksBeforeOffset(filePath, provider, endOffset, minCount) {
  if (!(endOffset > 0)) return { blocks: [], hasMore: false };
  let chunkSize = PAGE_CHUNK_START_BYTES;
  let result = { blocks: [], reachedStart: false };
  for (;;) {
    result = await readChunkEndingAt(filePath, provider, endOffset, chunkSize);
    if (result.blocks.length >= minCount || result.reachedStart || chunkSize >= PAGE_CHUNK_MAX_BYTES) break;
    chunkSize *= 2;
  }
  const { blocks } = result;
  const overflow = blocks.length > minCount;
  const trimmed = overflow ? blocks.slice(blocks.length - minCount) : blocks;
  const hasMore = overflow || !result.reachedStart;
  for (const block of trimmed) {
    block.key = `a${block._pageOffset}`;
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
          for (const line of state.lines.feed(buffer.toString('utf8', 0, bytesRead))) {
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
  let geminiRowsCache = { mtimeMs: -1, rows: [] };
  const geminiModelRows = () => {
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(geminiModelsFile).mtimeMs; } catch { return []; }
    if (mtimeMs !== geminiRowsCache.mtimeMs) geminiRowsCache = { mtimeMs, rows: readGeminiRows(geminiModelsFile) };
    return geminiRowsCache.rows;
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
  let closed = false;

  const seedCodexInheritance = async (entry, size) => {
    if (entry.provider !== 'codex' || size >= MAX_INITIAL_BYTES) return;
    entry.missingParents ||= new Set();
    const inherited = await readCodexInheritedHistory(entry.path, { maxBytes: MAX_INITIAL_BYTES - size, missingParents: entry.missingParents });
    const snapshot = new TranscriptParser('codex');
    for (const record of inherited.records) snapshot.applyLine(record);
    if (inherited.unavailable) entry.parser.push({ kind: 'note', text: 'Some earlier messages from the original chat are unavailable.' });
    for (const block of snapshot.blocks) {
      const { key, ...copy } = block;
      // A tool pending at the fork point is a historical snapshot, never a
      // running tool of this child. Keep its row without a live spinner.
      if (copy.status === 'run') copy.status = 'inherited';
      entry.parser.push(copy);
    }
  };

  // Pushed BEFORE the prefix images and before the tail, so the opening prompt
  // is the first row in the tile, where it belongs. Returned so the image
  // seeder can recognise it: when the first message is small enough to sit
  // wholly inside the prefix it is image-bearing too, and would otherwise be
  // pushed a second time.
  const seedOpeningBlock = async (entry) => {
    if (entry.offset <= 0) return null;
    // Windowed (mobile) opens emit only the most recent blocks, so a seeded
    // opening would be trimmed straight back out; it pages in instead. Same
    // reasoning as the image seeder immediately below.
    if (entry.windowBlocks) return null;
    const opening = await readOpeningBlock(entry.path, entry.provider, Math.min(OPENING_SCAN_BYTES, entry.offset)).catch(() => null);
    if (!opening) return null;
    entry.parser.push(opening);
    return opening;
  };

  const seedPrefixImages = async (entry, seeded = null) => {
    if (entry.offset <= 0) return;
    // Windowed (mobile) opens skip this eagerly: it streams the whole
    // skipped prefix on every open (measured 481ms on a real 147MB file), and
    // a windowed client only ever shows DEFAULT_WINDOW_BLOCKS-ish recent rows
    // up front anyway. Its images resolve instead when the client PAGES back
    // into that region: readArchiveBlocksBeforeOffset parses every block type
    // there, images included, with full fidelity. Unwindowed desktop opens
    // are untouched, so the measured-and-cleared cost stays exactly as is.
    if (entry.windowBlocks) return;
    // The scan itself is cached per file (getPrefixSeed): a reopen costs no
    // prefix bytes and a grown file only its new range. The blocks and queue
    // state come back as copies this entry owns.
    const { blocks, queue } = await getPrefixSeed(entry.path, entry.offset, entry.provider);
    const seededBlocks = new Map();
    for (const block of blocks) {
      if (seeded && block[SOURCE_RECORD] !== undefined && block[SOURCE_RECORD] === seeded[SOURCE_RECORD]) {
        // Keep delivery state learned after the opening enqueue, but never
        // trade the opening's servable pictures for references that are not.
        const servable = (block.images || []).every((ref) => ref?.id && imageStore.has(ref.id));
        const keepImages = !servable && seeded.images?.length ? seeded.images : null;
        Object.assign(seeded, block);
        if (keepImages) seeded.images = keepImages;
        seededBlocks.set(block, seeded);
      } else {
        entry.parser.push(block);
        seededBlocks.set(block, block);
      }
    }
    const liveBlock = block => {
      const live = block ? seededBlocks.get(block) : null;
      return live && entry.parser.blocks.includes(live) ? live : null;
    };
    // A prefix is part of this parser's history. Its pending queue must travel
    // with the bubbles, or a tail remove/dequeue cannot settle them.
    entry.parser.queuePending = queue.pending.map(item => ({ ...item, block: liveBlock(item.block) }));
    for (const [key, block] of queue.byText) {
      const live = liveBlock(block);
      if (live) entry.parser.queuedByText.set(key, live);
    }
    if (queue.dequeued) entry.parser.dequeuedUser = { ...queue.dequeued, block: liveBlock(queue.dequeued.block) };
    entry.parser.noteQueue();
    if (queue.turn && !entry.parser.turn) entry.parser.startTurn(liveBlock(queue.turn.block), queue.turn.startTs, queue.turn.turnIndex);
  };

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

  // Does this payload carry nothing a window would draw?
  const payloadIsEmpty = (payload) => !Array.isArray(payload.replace)
    && !payload.append?.length && !payload.changed?.length
    && !payload.patched?.length && !payload.removed?.length;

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
    if (closed) return;
    const stat = entry.lastMtimeMs;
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
    const working = entry.parser.workingState(stat, Date.now(), processAlive);
    const header = {
      ...entry.parser.header,
      ...working,
      lastWriteMs: stat || null,
      processAlive,
    };
    // L1 ground truth: prefer the tee-file percentage over the ratchet estimate.
    if (entry.teedContextPct !== null) header.contextPct = entry.teedContextPct;
    const headerSig = JSON.stringify(header);
    if (onlyIfChanged && payloadIsEmpty(payload) && headerSig === entry.lastHeaderSig) return;
    entry.lastHeaderSig = headerSig;
    // Windowed sessions (MOBILE-3) trim ONLY the emitted `replace` payload to
    // the most recent N blocks; `header` above is always priced off the full
    // live parser state, never off this trimmed list, so a windowed payload
    // never computes a percentage from a partial window. `append`/`changed`
    // payloads are naturally small increments and are never trimmed.
    const outgoing = entry.windowBlocks && Array.isArray(payload.replace)
      ? { ...payload, replace: payload.replace.slice(-entry.windowBlocks) }
      : payload;
    noteSentImages(entry, outgoing);
    emitter.emit('update', {
      sessionId: entry.sessionId,
      header,
      ...outgoing,
    });
  };

  const readNew = async (entry) => {
    let handle;
    try {
      // Resume materializes the archive as its plain sibling; keep the same logical offset.
      const original = entry.path;
      if (original.endsWith('.jsonl.zst')) {
        const plain = original.slice(0, -4);
        if (await fsp.access(plain).then(() => true, () => false)) entry.path = plain;
      }
      try {
        handle = await openRollout(entry.path);
      } catch (error) {
        if (entry.provider !== 'codex' || error.code !== 'ENOENT' || !entry.path.endsWith('.jsonl')) throw error;
        const archive = entry.path + '.zst';
        await fsp.access(archive);
        entry.path = archive;
        handle = await openRollout(archive);
      }
      if (original !== entry.path && open.get(entry.sessionId) === entry) armWatch(entry);
      const stat = await handle.stat();
      entry.lastMtimeMs = stat.mtimeMs;
      if (stat.size < entry.offset) {
        // Truncated/rewritten underneath us: start over from the tail.
        entry.offset = 0;
        entry.tailStartOffset = 0;
        entry.parser = new TranscriptParser(entry.provider);
        entry.lineBuffer = new LineBuffer();
        entry.needsReplace = true;
        entry.skipFirstPartial = false;
        entry.inheritanceSeeded = false;
        if (stat.size > MAX_INITIAL_BYTES) {
          entry.offset = await initialTailOffset(entry.path, stat.size);
          entry.tailStartOffset = entry.offset;
          entry.skipFirstPartial = false;
          await seedPrefixImages(entry, await seedOpeningBlock(entry));
        }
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
          const pct = gemini ? raw?.context_window?.used_percentage : raw?.used_percentage;
          entry.teedContextPct = (typeof pct === 'number' && pct >= 1 && pct <= 99)
            ? Math.round(pct) : null;
          // A pairable tee also TEACHES the window size (pct = tokens/window,
          // Claude's own math), applied after this read parses the tokens it
          // describes. pct >= 5 keeps rounding noise from implying nonsense.
          // Not taught from Gemini's: its percentage counts what agy counts, and the
          // transcript's token fields are not guaranteed to add up to the same
          // figure, so the implied window would be a guess. It brings its own size.
          entry.teeWindowTeacherPct = (!gemini && typeof pct === 'number' && pct >= 5 && pct <= 99) ? pct : null;
        } else {
          entry.teedContextPct = null;
          entry.teeWindowTeacherPct = null;
        }
        // The CLI now hands over its own denominator outright
        // (context_window.context_window_size, teed since 2026-08-12), which
        // beats deriving it from pct arithmetic: it is available from the very
        // first statusline repaint, before any percentage exists. Still
        // Claude's own number — never a Harbor guess — so the no-invented-
        // denominator rule holds. Same clamp and drift rule as the learner.
        const teeWindow = gemini ? raw?.context_window?.context_window_size : raw?.context_window_size;
        if (Number.isFinite(teeWindow) && teeWindow >= 50_000 && teeWindow <= 5_000_000) {
          const current = entry.parser.learnedWindow;
          if (!current || Math.abs(teeWindow - current) / current > 0.1) {
            entry.parser.setLearnedWindow(teeWindow);
            // agy's window is held in memory only: Claude's learned.json is the
            // Claude window store, and a Gemini id has none.
            if (!gemini) fsp.writeFile(path.join(contextCacheDir, `${entry.sessionId}.learned.json`), JSON.stringify({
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
        if (gemini) entry.parser.setGeminiChosenModel(geminiChosenModel(raw, geminiModelRows(), { lastStepMs: entry.parser.geminiLastStepMs ?? null }));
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
      if (stat.size === entry.offset) {
        await handle.close();
        // mtime moved with no new bytes still refreshes the working clock,
        // and a running sub-agent writes its own file, not this one.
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
        const lines = entry.lineBuffer.feed(buffer.toString('utf8', 0, bytesRead));
        for (const line of lines) {
          if (entry.skipFirstPartial) { entry.skipFirstPartial = false; continue; }
          if (isApiRequestRecordLine(line)) continue;
          let obj = null;
          try { obj = JSON.parse(line); } catch { continue; }
          for (const key of entry.parser.applyLine(obj)) changedKeys.add(key);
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
  // still initializing waits for it, then takes a reference on that entry.
  const initializing = new Map(); // sessionId -> promise of the first opener's result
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
  const openTranscriptOnce = async (sessionId, hints, steps) => {
    const existing = open.get(sessionId);
    if (existing) {
      existing.refs += 1;
      if (hints.window) existing.windowBlocks = normalizeWindowBlocks(hints.window);
      emitUpdate(existing, { replace: existing.parser.blocks });
      return { ok: true, sessionId };
    }
    const inFlight = initializing.get(sessionId);
    if (inFlight) {
      const waitStarted = Date.now();
      await inFlight.catch(() => null);
      steps.waitedMs = (steps.waitedMs || 0) + (Date.now() - waitStarted);
      return openTranscriptOnce(sessionId, hints, steps);
    }
    const first = initializeTranscript(sessionId, hints, steps);
    initializing.set(sessionId, first);
    try {
      return await first;
    } finally {
      if (initializing.get(sessionId) === first) initializing.delete(sessionId);
    }
  };

  const initializeTranscript = async (sessionId, hints, steps = {}) => {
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
    if (transcriptPath) storeScannedAt.delete(sessionId);
    const provider = hints.provider || meta?.provider || 'claude';
    const readStarted = Date.now();
    if (!transcriptPath) return { ok: false, sessionId, reason: 'transcript path unknown', provider };
    const entry = {
      sessionId,
      path: transcriptPath,
      provider,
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
    try {
      const learned = JSON.parse(await fsp.readFile(path.join(contextCacheDir, `${sessionId}.learned.json`), 'utf8'));
      const w = learned?.window_tokens;
      if (Number.isFinite(w) && w >= 50_000 && w <= 5_000_000) entry.parser.setLearnedWindow(w);
    } catch { /* nothing learned yet */ }
    try {
      const stat = await rolloutStat(entry.path);
      if (stat.size > MAX_INITIAL_BYTES) {
        entry.offset = await initialTailOffset(entry.path, stat.size);
        entry.tailStartOffset = entry.offset;
        entry.skipFirstPartial = false; // aligned to the beginning of a complete record
        await seedPrefixImages(entry, await seedOpeningBlock(entry));
      }
    } catch { /* not on disk yet */ }
    armWatch(entry);
    // Belt over the watch: fs.watch misses events on some filesystems and the
    // working shimmer needs an mtime clock anyway.
    entry.pollTimer = setInterval(() => scheduleRead(entry), 5000);
    entry.pollTimer.unref?.();
    await readNew(entry);
    steps.readMs = Date.now() - readStarted;
    if (entry.needsReplace) {
      // Empty/absent file: still tell the renderer the tile is open.
      entry.needsReplace = false;
      emitUpdate(entry, { replace: entry.parser.blocks });
    }
    return { ok: true, sessionId };
  };

  const closeTranscript = (sessionId) => {
    const entry = open.get(sessionId);
    if (!entry) return { ok: true };
    entry.refs -= 1;
    if (entry.refs > 0) return { ok: true };
    open.delete(sessionId);
    clearTimeout(entry.readTimer);
    clearInterval(entry.pollTimer);
    entry.watcher?.close();
    entry.dirWatcher?.close();
    return { ok: true };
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
      const { blocks, hasMore } = await readArchiveBlocksBeforeOffset(entry.path, entry.provider, endOffset, count);
      return { ok: true, sessionId, blocks, hasMore };
    }

    // Live cursor ("b<seq>"): try the blocks already resident in the live
    // parser first (no file I/O). A key that isn't resident (evicted by the
    // live entry's own MAX_BLOCKS trim, or simply unrecognized) is treated as
    // "older than anything currently loaded" and falls to the tail boundary.
    const idx = entry.parser.blocks.findIndex((block) => block.key === beforeBlockId);
    if (idx < 0) {
      if (entry.tailStartOffset > 0) {
        const { blocks, hasMore } = await readArchiveBlocksBeforeOffset(entry.path, entry.provider, entry.tailStartOffset, count);
        return { ok: true, sessionId, blocks, hasMore };
      }
      return { ok: true, sessionId, blocks: [], hasMore: false };
    }

    const inMemory = entry.parser.blocks.slice(Math.max(0, idx - count), idx);
    if (inMemory.length >= count || entry.tailStartOffset === 0) {
      const hasMore = inMemory.length >= count && (idx - count > 0 || entry.tailStartOffset > 0);
      return { ok: true, sessionId, blocks: inMemory, hasMore };
    }
    // The live parser ran out before the page was full; fill the remainder
    // from the skipped prefix, ending exactly at the tail's own FIXED start
    // offset so nothing is skipped or double-counted between the two sources.
    const remainder = count - inMemory.length;
    const archive = await readArchiveBlocksBeforeOffset(entry.path, entry.provider, entry.tailStartOffset, remainder);
    return { ok: true, sessionId, blocks: [...archive.blocks, ...inMemory], hasMore: archive.hasMore };
  };

  return {
    emitter,
    open: openTranscript,
    page: pageTranscript,
    refresh: async (sessionId) => {
      const entry = open.get(sessionId);
      if (!entry) return { ok: false, reason: 'transcript is not open' };
      await readNew(entry);
      return { ok: true };
    },
    close: closeTranscript,
    closeAll: close,
    dropAll,
    openCount: () => open.size,
  };
}

module.exports = {
  createTranscriptProvider,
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
  readTailLines,
  extractHandoffPath,
  waitForHandoffPath,
  readArchiveBlocksBeforeOffset,
  readPrefixBlocks,
  getPrefixSeed,
  clearPrefixSeedCache,
  prefixCacheEntries,
  prefixScanStats,
  SOURCE_RECORD,
  DEFAULT_WINDOW_BLOCKS,
  MAX_BLOCKS,
  MAX_IMAGE_BLOCKS,
  MAX_PREFIX_IMAGE_BLOCKS,
  MAX_PREFIX_PROSE_BLOCKS,
  MAX_INITIAL_BYTES,
};
