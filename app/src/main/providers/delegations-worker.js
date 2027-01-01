'use strict';
const { parentPort } = require('node:worker_threads');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createBackgroundState, applyBackgroundLine, backgroundSnapshot, interestingLine } = require('./background-tasks.js');
const { readSessionOwner, buildBeaconIndex } = require('./session-owner.js');
const { rolloutStream } = require('./rollout-reader.js');
const { codexCommandText } = require('./codex-command.js');
const { geminiBackground, teePathFor } = require('./gemini-status-tee.cjs');
const { geminiTurn, geminiResult } = require('./gemini-turns.js');
const { readHelper } = require('./gemini-store.js');
const { geminiRunId, dispatchFor, linkDispatches, buildDelegationGroups, createDispatchPass, nativeParentOf } = require('./delegations.js');
const RECENT_WINDOW_MS = 48 * 60 * 60 * 1000;
// Shell commands are evidence only when they can launch an
// agent; everything else (ls, grep, the test run) is not inventory. The word
// test is only a cheap prefilter: `sed ... codex-screen.js`, `cat
// ~/.claude/settings.json` and `rg claude` all pass it, so every candidate is
// then parsed by the dispatch grammar and only a real dispatch is kept. A
// lookalike that reached the capped list would evict the real dispatches.
const DISPATCH_WORDS = /\b(agy|codex|claude|cursor-agent|astra-run)\b/i;
function isDispatch(text, cwd) {
  if (!DISPATCH_WORDS.test(text)) return false;
  return Boolean(dispatchFor({ command: text, cwd: cwd || null }, cwd || null));
}
const COMMANDS_MAX = 50;

function durationMs(duration) {
  if (duration && typeof duration === 'object') return (Number(duration.secs) || 0) * 1000 + (Number(duration.nanos) || 0) / 1e6;
  return Number(duration) || 0;
}
// `codex exec --json` prints `thread.started {thread_id}` first. When the
// parent captured that stdout, it is the child's exact identity.
function startedThreadId(output) {
  for (const line of String(output || '').split('\n')) {
    if (!line.includes('thread.started')) continue;
    const id = line.match(/"thread_id"\s*:\s*"([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})"/i)?.[1];
    if (id) return id;
  }
  return null;
}
// Turn ends are three-valued: a task_complete carrying `error` is a failed
// turn, never "done", and turn_aborted is a stop the user or CLI made.
function applyCodexSignal(signal, row) {
  const ms = Date.parse(row.timestamp) || 0;
  const payload = row.payload || {};
  signal.lastSignalMs = Math.max(signal.lastSignalMs || 0, ms);
  if (row.type === 'turn_context' && payload.model) signal.model = payload.model;
  if (row.type !== 'event_msg') return;
  if (payload.type === 'task_started') Object.assign(signal, { working: true, startedMs: ms });
  if (['task_complete', 'turn_aborted'].includes(payload.type)) {
    Object.assign(signal, { working: false, endedMs: ms, outcome: payload.type === 'turn_aborted' ? 'stopped' : payload.error ? 'failed' : 'done' });
  }
  const item = payload.type === 'item_completed' ? payload.item : null;
  if (item?.type !== 'CommandExecution') return;
  const text = codexCommandText(item.command);
  if (!isDispatch(text, item.cwd)) return;
  const exitCode = Number.isInteger(item.exit_code) ? item.exit_code : null;
  const commands = signal.commands || (signal.commands = []);
  commands.push({
    id: `cmd:${item.id || item.process_id || ms}`, kind: 'command', command: text.slice(0, 16000), cwd: item.cwd || null,
    processId: item.process_id ?? null, exitCode,
    status: item.status === 'failed' || (exitCode != null && exitCode !== 0) ? 'failed' : 'completed',
    startedMs: Math.max(0, Math.round(ms - durationMs(item.duration))), endedMs: ms, lastSignalMs: ms, blocking: false,
    description: text.replace(/\s+/g, ' ').trim().slice(0, 120),
    conversationId: geminiRunId(text, item.aggregated_output ?? item.stdout),
    threadId: text.includes('--json') ? startedThreadId(item.aggregated_output ?? item.stdout) : null,
  });
  if (commands.length > COMMANDS_MAX) commands.splice(0, commands.length - COMMANDS_MAX);
}

function geminiDispatch(signal, step, ms) {
  if (!Number.isInteger(step.step_index)) return;
  if (step.type === 'PLANNER_RESPONSE' && Array.isArray(step.tool_calls)) {
    step.tool_calls.forEach((call, index) => {
      const text = call?.args?.CommandLine;
      const cwd = call?.args?.Cwd || null;
      if (call?.name !== 'run_command' || typeof text !== 'string' || !isDispatch(text, cwd)) return;
      const answer = step.step_index + 1 + index;
      const commands = signal.commands ||= [];
      commands.push({ id: 'cmd:' + answer, kind: 'command', command: text, cwd, startedMs: ms, lastSignalMs: ms,
        status: 'running', blocking: false, description: call.args.toolSummary || text.slice(0, 120) });
      if (commands.length > COMMANDS_MAX) commands.shift();
    });
  } else if (step.type === 'GENERIC') {
    const task = signal.commands?.find(item => item.id === 'cmd:' + step.step_index);
    if (!task) return;
    const output = String(step.content || '');
    task.threadId = startedThreadId(output);
    task.conversationId = geminiRunId(task.command, output);
    task.lastSignalMs = ms;
    if (step.status !== 'RUNNING') {
      task.endedMs = ms;
      task.status = geminiResult(step, 'run_command').failed || step.exit_code ? 'failed' : 'completed';
    }
  }
}

// The same three values from a Gemini record. A helper that was stopped in the middle ends without a word; its session's
// file says so (scanGemini).
function applyGeminiSignal(signal, step) {
  const ms = Date.parse(step.created_at) || 0;
  signal.lastSignalMs = Math.max(signal.lastSignalMs || 0, ms);
  if (step.type === 'PLANNER_RESPONSE' && step.model) signal.model = step.model;
  geminiDispatch(signal, step, ms);
  const turn = geminiTurn(step);
  if (turn === 'working') Object.assign(signal, signal.working ? null : { working: true, startedMs: ms });
  else if (turn && (signal.working || turn === 'stopped')) {
    Object.assign(signal, { working: false, endedMs: ms, outcome: turn === 'idle' ? 'done' : turn });
  }
}

// Splits byte chunks into lines and applies the interesting ones. The final
// partial line stays in the carry (split UTF-8 and huge lines included).
function createLineApplier(entry, provider) {
  let carry = []; let carryBytes = 0;
  const apply = (line) => {
    if (provider === 'claude' ? !interestingLine(line) : provider === 'codex' && !line.includes('event_msg') && !line.includes('turn_context')) return;
    let row; try { row = JSON.parse(line); } catch { return; }
    if (provider === 'claude') applyBackgroundLine(entry.state, row);
    else if (provider === 'gemini') applyGeminiSignal(entry.signal, row);
    else applyCodexSignal(entry.signal, row);
  };
  return {
    push(data) {
      let start = 0; let end;
      while ((end = data.indexOf(10, start)) >= 0) {
        const piece = data.subarray(start, end);
        const line = carry.length ? Buffer.concat([...carry, piece], carryBytes + piece.length).toString('utf8') : piece.toString('utf8');
        carry = []; carryBytes = 0; start = end + 1;
        apply(line);
      }
      if (start < data.length) { carry.push(data.subarray(start)); carryBytes += data.length - start; }
    },
    // A closed file's last line may lack its newline.
    flush() { if (carryBytes) apply(Buffer.concat(carry, carryBytes).toString('utf8')); carry = []; carryBytes = 0; },
    get carryBytes() { return carryBytes; },
  };
}

// A .jsonl.zst rollout is closed: codex compresses only a finished session and
// never appends to it. Read raw, its bytes never contain "event_msg", so every
// compressed child kept an empty signal and showed running or quiet. It is decompressed once; the entry is reused while
// size and mtime hold (for a closed file, forever) and persists with the fold.
// A rollout that closed inside a turn (the process died, then codex compressed
// it) cannot still be running: it reads as ended, outcome unknown.
async function scanCompressed(file, entry) {
  const applier = createLineApplier(entry, 'codex');
  const stream = rolloutStream(file);
  try {
    for await (const chunk of stream) {
      applier.push(chunk);
      await new Promise((resolve) => setImmediate(resolve));
    }
    applier.flush();
  } finally { stream.destroy(); }
  const signal = entry.signal;
  if (signal.working) Object.assign(signal, { working: false, endedMs: signal.lastSignalMs || 0, outcome: 'ended', closedMidTurn: true });
}

// THE FOLD RESUMES WHERE IT STOPPED, ACROSS RESTARTS (2026-10-09). Each file's
// fold (byte offset, background state, codex signal) lived only in this
// worker's memory, so every launch re-read every transcript active in the last
// 48 hours from byte 0: 116 files, 1.4GB, 13s measured, and the window waits on
// it. With a cache file the entries are loaded once and saved after any pass
// that moved them, so a launch reads only what was appended since. The format
// is a hash of the code that produced the entries (this file and the fold), so
// a changed fold rule rebuilds from byte 0 by itself.
const FOLD_FORMAT = (() => {
  const hash = require('node:crypto').createHash('sha1');
  for (const file of [__filename, require.resolve('./background-tasks.js')]) {
    try { hash.update(fs.readFileSync(file)); } catch { hash.update(file); }
  }
  const digest = hash.digest('hex').slice(0, 16);
  return require('./delegation-fold-formats.js')[digest] || digest;
})();
// Older Claude and Codex folds missed Gemini print launches. Show what was saved at startup,
// then replace each fold only after the entire log has been read successfully.
const REREAD_MS_PER_PASS = 2000;
const COMPATIBLE_FOLDS = new Set(['da8a47743f347015', 'b7d5c8c82fa4a0d8', '3bacf1adab371f28', 'b6ab383315834542',
  '772090574c4aa232', '095de10019fae719', 'fa5791d81001f1bc', '98053b8e3ca2e151',
  // 2026-11-01: the beacon lookup moved to one listing per pass; the fold is unchanged.
  'edac2ffdfbfcb8c3', '898e84a73e350754', '140424c8e7ee8d85', '268dc9637646bb64',
  // 2026-12-25: the last format before codex sessions could be parents.
  'db4abacd852d7248', '473c7f170658110b',
  // Pre-Gemini dispatch readers, LF/CRLF combinations. Reuse their links during backfill only.
  '62ccac7f8434610a', 'ac0a1ec2d6e46670', '677bec954772a007', 'b5e9eaa1c17542b8',
  'f5ba303d907a2dc3', '70808e354fa0b9a1', 'fe2e588300d2283c', 'af5c13ddab938827']);

// EVERY FILE IS STILL ASKED, BUT CHEAPLY (2026-12-26). A pass asked "did you change?" of
// every transcript of the last 48 hours through fs.promises: 9,366 files, 1.5 s of
// processor time, about five passes a minute, in the desktop and in the phone server, to
// find four or five that had. Two things make it cheap, and neither leaves a file out:
//   - statSync: this is a worker thread, nobody waits for it, and the same answers cost
//     0.45 s without a trip through the thread pool for each file;
//   - a file at rest is asked once a minute. At rest: not live, no turn or task open in it,
//     last written over an hour ago, and its row in the list has not moved.
// The question itself is not optional. On Windows a program that keeps its log open is not
// reported by any watcher until somebody asks about that file (measured: 14 writes and
// 300 KB without one event), so a pass that trusted the watcher would miss it for good.
const REST_AGE_MS = 60 * 60 * 1000;
const REST_ASK_MS = 60 * 1000;
// A command that ended after its session's last turn still waits for the final answer.
const openEnded = ({ state, signal }) => Boolean(state.working || signal.working || Object.keys(state.pendingNotices || {}).length)
  || Object.values(state.tasks || {}).some((task) => task.status === 'running' || (task.blocking && task.endedMs > state.lastTurnEndMs));
// A pass is asked for by events, and a writer no watcher hears makes none. So while a file
// is live or unfinished (written in the last six hours), or still holds an older version's
// reading, a pass says when it wants the next one, and the owner sees to it.
const GONE = new Set(['ENOENT', 'ENOTDIR']);
const FOLLOW_AGE_MS = 6 * 60 * 60 * 1000;
const REREAD_AGAIN_MS = 5000;
const GEMINI_ASK_MS = 10_000; const GEMINI_STIR_MS = 60_000;
// The first save after a start is at once: catching up is work worth keeping.
const SAVE_EVERY_MS = 15 * 60 * 1000;

function createScanner({ clock = Date.now, stat: ask = fs.statSync } = {}) {
  const files = new Map();
  const touched = new Set();
  const refused = new Map(); // file -> how many passes in a row it would not answer
  const asked = new Map(); // file -> { at, mark, open }: when it last answered, and for which row
  let dirty = false;
  let lastSaveAt = -Infinity;
  let seeded = false, provisional = false;
  let rereadMs = 0; // none in the first pass, which the launch waits for
  let nextMs = Infinity;
  let writing = Promise.resolve();
  async function scan(file, provider = 'claude', { live = false, mark = '' } = {}) {
    touched.add(file);
    let entry = files.get(file);
    const at = clock();
    const last = asked.get(file);
    if (entry && !entry.old && last && !live && !last.open && last.mark === mark
      && at - entry.mtimeMs > REST_AGE_MS && at - last.at >= 0 && at - last.at < REST_ASK_MS) return entry;
    // There, and would not answer: what is known about it stays, or the helpers of its
    // session would leave the rail for a pass. It is asked again soon.
    const kept = (error) => {
      if (GONE.has(error?.code)) { refused.delete(file); throw error; }
      if (entry?.old || (seeded && !entry && provider === 'gemini')) provisional = true;
      const times = (refused.get(file) || 0) + 1;
      refused.set(file, times);
      nextMs = Math.min(nextMs, REREAD_AGAIN_MS * 2 ** Math.min(times - 1, 7)); // 5 s, up to 11 minutes
      if (!entry) throw error;
      return entry;
    };
    let stat;
    try { stat = ask(file); } catch (error) { return kept(error); }
    // A saved list can predate all Gemini folds. Keep the metadata available for linking
    // while the new logs wait their turn behind the same budget as the old folds.
    const backfill = entry?.old || (!entry && seeded && provider === 'gemini');
    const again = backfill && rereadMs > 0;
    if (backfill && !again) {
      provisional = true;
      nextMs = Math.min(nextMs, REREAD_AGAIN_MS);
      if (!entry) return { signal: {}, mtimeMs: stat.mtimeMs };
      if (stat.size <= entry.size || stat.ino !== entry.ino) return entry;
    }
    if (!entry || again || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs) {
      const started = performance.now();
      try { entry = await read(file, provider, stat, again ? null : entry); } catch (error) { return kept(error); } finally { if (again) rereadMs -= performance.now() - started; }
    }
    refused.delete(file);
    const open = openEnded(entry);
    asked.set(file, { at, mark, open });
    if (live || (open && at - entry.mtimeMs < FOLLOW_AGE_MS)) nextMs = Math.min(nextMs, REST_ASK_MS);
    return entry;
  }
  // An append is read into a copy, and the copy takes the entry's place only when all of it
  // is in: a read that failed half way left its first half in the entry at the old place,
  // and the next pass counted that half twice.
  async function read(file, provider, stat, held) {
    let entry = held && { ...held, state: structuredClone(held.state), signal: structuredClone(held.signal) };
    if (provider !== 'claude' && file.endsWith('.zst')) {
      entry = { offset: 0, state: createBackgroundState(), signal: {} };
      await scanCompressed(file, entry);
      Object.assign(entry, { offset: stat.size, size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino });
      files.set(file, entry);
      dirty = true;
      return entry;
    }
    if (!entry || stat.size <= entry.size || stat.ino !== entry.ino) entry = { offset: 0, state: createBackgroundState(), signal: {} };
    // The final partial line is held by
    // offset, then read again on append, including split UTF-8 and huge lines.
    let bytes = entry.offset;
    const handle = await fsp.open(file, 'r');
    const applier = createLineApplier(entry, provider);
    try {
      while (bytes < stat.size) {
        const buffer = Buffer.alloc(Math.min(64 * 1024, stat.size - bytes));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, bytes);
        if (!bytesRead) throw new Error(`${file} ended before its size said`);
        bytes += bytesRead;
        applier.push(buffer.subarray(0, bytesRead));
        await new Promise((resolve) => setImmediate(resolve));
      }
    } finally { await handle.close(); }
    Object.assign(entry, { offset: bytes - applier.carryBytes, size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino });
    files.set(file, entry);
    dirty = true;
    return entry;
  }
  // Seeded once from disk; a missing, unreadable or other-format file seeds
  // nothing and the first pass reads from byte 0, exactly as before.
  scan.load = (cacheFile) => {
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if ((parsed?.format !== FOLD_FORMAT && !COMPATIBLE_FOLDS.has(parsed?.format)) || !parsed.files || typeof parsed.files !== 'object') return false;
      const alias = parsed.format !== FOLD_FORMAT;
      seeded = true;
      if (alias) dirty = true;
      for (const [file, entry] of Object.entries(parsed.files)) {
        if (!entry || !Number.isFinite(entry.offset) || !entry.state || !entry.signal) continue;
        if (alias) entry.old = true;
        files.set(file, entry);
      }
      return true;
    } catch { return false; /* first launch */ }
  };
  // Saves the entries this pass touched (a file that left the 48h window is
  // dropped with it). A failed write costs the next launch a reread, nothing more.
  // The 6 MB file is written at most once per `everyMs`: it was rewritten after every
  // pass that saw one line, 3 to 9 times a minute, by both programs. What a start then
  // reads again is what was appended since, and nothing else.
  scan.save = async (cacheFile, { everyMs = 0 } = {}) => {
    for (const file of [...files.keys()]) if (!touched.has(file)) { files.delete(file); asked.delete(file); refused.delete(file); dirty = true; }
    scan.endPass();
    if (clock() - lastSaveAt >= everyMs) await scan.write(cacheFile);
  };
  // Everything held, without judging what this pass touched. One write at a time, in the
  // order asked: a close that did not wait for the write before it said "saved" with no file
  // there, and an older write that landed late put an older state back. Answers whether
  // what is held is on the disk.
  scan.write = (cacheFile) => { writing = writing.then(() => put(cacheFile)); return writing; };
  const put = async (cacheFile) => {
    if (!dirty || !cacheFile) return !dirty;
    dirty = false;
    lastSaveAt = clock();
    // An entry is replaced whole (read), so what is held is right at any moment.
    const body = JSON.stringify({ format: FOLD_FORMAT, files: Object.fromEntries(files) });
    const temporary = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
      await fsp.writeFile(temporary, body);
      for (let attempt = 0; ; attempt += 1) {
        try { await fsp.rename(temporary, cacheFile); break; } catch (error) {
          if (attempt >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
          await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
        }
      }
      return true;
    } catch {
      dirty = true;
      lastSaveAt = -Infinity;
      await fsp.rm(temporary, { force: true }).catch(() => {});
      return false;
    }
  };
  scan.provisional = () => provisional;
  scan.endPass = () => { provisional = false; touched.clear(); rereadMs = REREAD_MS_PER_PASS; nextMs = Infinity; };
  scan.writtenAt = (file) => files.get(file)?.mtimeMs || 0;
  scan.nextMs = () => (Number.isFinite(nextMs) ? nextMs : null);
  return scan;
}
const scan = createScanner();
let loadedCacheFile = null;
// A Codex or Gemini session is a parent when it dispatched agents through its shell or
// spawned subagents/guardians of its own. It is never a parent when it is
// itself somebody's child (lineage or a dispatch link), which keeps one family
// from being drawn twice.
function shellBackground(row, commands) {
  const signal = row.signal || {};
  return { tasks: (signal.commands || []).filter((task) => commands(task, row.cwd).length),
    working: Boolean(signal.working), awaitingFinal: false,
    lastInTurnMs: signal.working ? signal.lastSignalMs || 0 : 0, lastSignalMs: signal.lastSignalMs || 0 };
}
// WHETHER AN OPEN CODEX WINDOW IS IN A TURN (2027-01-01). Codex says when one begins and ends, and nothing while a
// command runs for an hour, so a turn is open until its end is written: no time runs out on it. Only one that began in
// this window counts: a turn left open by a program that was killed is over (transcript.js, heldByPane). `turnOpen` is
// for the lists. An open window reads the end itself, and sooner (session-run-state.cjs).
function codexTurn({ signal = {}, lastWriteMs = 0 }, since) {
  return { turnOpen: Boolean(signal.working && since && signal.startedMs >= since),
    lastTurnEndMs: signal.endedMs || 0, lastSignalMs: Math.max(signal.lastSignalMs || 0, lastWriteMs || 0) };
}
// Null: nothing asks for another look by the clock.
const soonest = (a, b) => (a === null ? b : b === null ? a : Math.min(a, b));
// What an open Gemini window still runs, by its status line. The line of an earlier launch of the conversation says
// nothing about this one (`since` is when its pane began). A read that fails is no answer, so the last one stands.
const geminiKnown = new Map();
async function geminiRecord(id, contextDir, since) {
  if (!contextDir) return null;
  try { geminiKnown.set(id, JSON.parse(await fsp.readFile(teePathFor(contextDir, id), 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') geminiKnown.delete(id); }
  const record = geminiKnown.get(id);
  return record && !(record.writtenAtMs < since) ? record : null;
}
async function scanRows(rows, liveIds = [], now = Date.now(), ownerOptions, liveSince = {}) {
  const live = new Set(liveIds); for (const id of geminiKnown.keys()) if (!live.has(id)) geminiKnown.delete(id);
  const claudeParents = []; const providers = []; const geminiParents = []; const geminiRows = []; let nextMs = Infinity;
  // One listing of each home's beacon folder for the whole pass (session-owner.js).
  let beaconIndex = null;
  const ownerFor = async (id) => {
    if (!beaconIndex) beaconIndex = await buildBeaconIndex(ownerOptions?.homes);
    // Nothing else on Windows says who owns a session (session-owner.js), and nearly
    // every session here is a headless run that never had a beacon.
    if (process.platform === 'win32' && !beaconIndex.has(id)) return { beaconMs: null, processAlive: null };
    return readSessionOwner(id, { ...ownerOptions, beaconIndex });
  };
  const hint = (row) => ({ live: live.has(row.id), mark: `${row.lastActive || ''}|${row.lastWriteMs || ''}` });
  for (const row of rows) {
    if (!row.path) continue;
    if (row.provider === 'codex') {
      providers.push({ ...row, signal: {} });
    } else if (row.provider === 'gemini') {
      geminiRows.push(row);
      // Its own status line says what still runs, and only while its pane is open.
      if (!live.has(row.id)) continue;
      const ranBefore = Boolean(geminiKnown.get(row.id)?.running);
      const launch = liveSince[row.id];
      const since = launch?.since ?? launch ?? 0;
      const seen = await geminiRecord(row.id, ownerOptions?.contextCacheDir, since);
      const record = launch?.launchId && seen?.launchId !== launch.launchId ? null : seen;
      const background = geminiBackground(record);
      if (background) geminiParents.push({ id: row.id, background });
      // Nothing tells this pass that a job began or ended: agy writes no transcript line for it, and no file here is
      // followed. So a window that did something in the last minute (opening counts), or that waits for an agent, is
      // looked at again, and once more when the record of running work is suddenly gone.
      if (ranBefore && !record) nextMs = Math.min(nextMs, GEMINI_ASK_MS);
      if (now - Math.max(record?.writtenAtMs || 0, since, row.lastWriteMs || 0, Date.parse(row.lastActive) || 0) < GEMINI_STIR_MS) nextMs = Math.min(nextMs, GEMINI_ASK_MS);
      for (const job of background?.outstanding || []) nextMs = Math.min(nextMs, job.standing ? REST_ASK_MS : GEMINI_ASK_MS);
    } else if (!row.provider || row.provider === 'claude') {
      // Judged by what was last read of it too: a writer no watcher hears leaves the row's
      // own time behind.
      if (!live.has(row.id) && Math.max(Date.parse(row.lastActive), scan.writtenAt?.(row.path) || 0) < now - RECENT_WINDOW_MS) continue;
      try {
        const entry = await scan(row.path, 'claude', hint(row));
        const ownerEvidence = { ...await ownerFor(row.id), lastWriteMs: entry.mtimeMs };
        claudeParents.push({ ...row, isLive: live.has(row.id), ownerEvidence, background: backgroundSnapshot(entry.state, now) });
      } catch { /* unreadable file is retried */ }
    }
  }
  const scanned = new Set();
  const scanProvider = async (row) => {
    if (scanned.has(row.id)) return;
    scanned.add(row.id);
    try {
      const entry = await scan(row.path, 'codex', hint(row));
      row.signal = entry.signal; row.lastWriteMs = Math.max(row.lastWriteMs || 0, entry.mtimeMs);
    } catch { /* unreadable linked evidence remains unknown */ }
  };
  // Discovery: live or recent Codex rollouts are read first, because a Codex
  // parent's dispatches live in its own rollout and must exist before linking.
  for (const row of providers) {
    if (live.has(row.id) || row.lastWriteMs >= now - RECENT_WINDOW_MS) await scanProvider(row);
  }
  // The window limits discovery, never evidence for an established link.
  // Resolve against metadata first, then include every linked descendant,
  // even when rows arrive in child-before-parent order or the root is absent.
  const families = await scanGemini(geminiRows, { live, now, hint });
  const allRows = [...providers, ...families.rows];
  const pass = createDispatchPass(allRows);
  const link = parents => linkDispatches(parents, allRows, pass);
  const children = new Map();
  for (const row of providers) {
    const parentId = row.lineage?.parentThreadId || row.delegatedBy;
    if (!parentId) continue;
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(row.id);
  }
  const spawners = new Set(providers.map((row) => row.lineage?.parentThreadId).filter(Boolean));
  const roots = [...providers.filter(row => scanned.has(row.id)), ...families.rows];
  const fromClaude = link(claudeParents).delegatedBy;
  const shellParents = roots.filter(row => !nativeParentOf(row) && !row.delegatedBy && !fromClaude[row.id] && row.lineage?.kind !== 'guardian')
    .map(row => ({ ...row, isLive: live.has(row.id), ownerEvidence: { lastWriteMs: row.lastWriteMs || 0 }, background: shellBackground(row, pass.commands) }))
    .filter(row => row.background.tasks.length || spawners.has(row.id) || families.starts.has(row.id));
  // Resolve both providers together so a dispatched child cannot also appear as a second root.
  let parents = [...claudeParents, ...shellParents];
  let links = link(parents);
  if (shellParents.some(row => links.delegatedBy[row.id])) {
    parents = [...claudeParents, ...shellParents.filter(row => !links.delegatedBy[row.id])];
    links = link(parents);
  }
  const linked = new Set([...parents.map(p => p.id), ...Object.keys(links.delegatedBy)]);
  const pending = [...linked];
  for (let i = 0; i < pending.length; i++) for (const id of children.get(pending[i]) || []) {
    if (!linked.has(id)) { linked.add(id); pending.push(id); }
  }
  for (const row of providers) if (linked.has(row.id)) await scanProvider(row);
  const built = buildDelegationGroups(parents, allRows, now, links);
  // Every open Codex window has an entry; one with helpers has it already.
  const openTurns = [];
  for (const row of providers) {
    if (!live.has(row.id)) continue;
    const turn = codexTurn(row, liveSince[row.id]);
    const parent = parents.find((item) => item.id === row.id);
    if (parent) parent.background = { ...parent.background, ...turn };
    else openTurns.push({ id: row.id, background: { tasks: [], ...turn } });
  }
  return { parents: [...parents.filter(row => row.provider !== 'gemini'), ...geminiParents, ...openTurns], providers, built, nextMs: Number.isFinite(nextMs) ? nextMs : null };
}
// Whether agy's own file says that a helper was stopped. A helper without that file is not looked for again for a minute: 100 of
// them cost 100 failed reads, one after the other, on every listing.
const noFile = new Map(); // parent/helper -> when to look again
async function helperStopped(row, now) {
  const key = `${row.nativeParent}/${row.id}`;
  if (noFile.get(key) > now) return false;
  noFile.delete(key);
  if (noFile.size > 2000) noFile.clear();
  return Boolean((await readHelper(storeOf(row.path), row.nativeParent, row.id, () => noFile.set(key, now + 60_000)))?.stopped);
}
// Gemini roots may run a shell command or start native helpers. Read both in the same pass.
async function scanGemini(rows, { live, now, hint }) {
  const recent = (row) => live.has(row.id) || (row.lastWriteMs || Date.parse(row.lastActive) || 0) >= now - RECENT_WINDOW_MS;
  const helpers = rows.filter((row) => row.nativeParent && recent(row));
  const starts = new Set(helpers.map((row) => row.nativeParent));
  // Any recent Gemini root can have run a command, even without native helpers.
  const family = rows.filter(row => starts.has(row.id) || recent(row));
  const read = [];
  for (const row of family) {
    try {
      const entry = await scan(row.path, 'gemini', hint(row));
      const signal = { ...entry.signal };
      // Read only while its record leaves the turn open: one that ended well and was put away later is done, not stopped.
      if (row.nativeParent && signal.working && await helperStopped(row, now)) {
        Object.assign(signal, { working: false, endedMs: signal.lastSignalMs, outcome: 'stopped' });
      }
      read.push({ ...row, signal, lastWriteMs: entry.mtimeMs });
    } catch { /* an unreadable record is tried again by the next pass */ }
  }
  return { rows: read, starts };
}
// <store>/brain/<id>/.system_generated/logs/transcript_full.jsonl
const storeOf = (file) => path.resolve(file, '..', '..', '..', '..', '..');
let residentRows = []; let residentById = new Map();
let pass = Promise.resolve();
if (parentPort) parentPort.on('message', (message) => {
  // Behind the pass that is running: an entry half read pairs new state with an old place.
  if (message.save) pass.then(() => scan.write(loadedCacheFile)).then((saved) => parentPort.postMessage({ saved }));
  else pass = pass.then(() => answer(message));
});
async function answer({ rows, linkUpdates, liveIds, liveSince, ownerOptions, cacheFile }) {
  try {
    if (rows) { residentRows = rows; residentById = new Map(rows.map((row) => [row.id, row])); }
    for (const [id, parent] of Object.entries(linkUpdates || {})) {
      const row = residentById.get(id); if (row) row.delegatedBy = row.lineage?.parentThreadId || parent || null;
    }
    if (cacheFile && loadedCacheFile !== cacheFile) {
      // Keep older snapshots intact for rollback. A cold start used to read 38 GB.
      const dir = path.dirname(cacheFile);
      if (!scan.load(cacheFile) && !scan.load(path.join(dir, 'background-fold-2.json'))) {
        scan.load(path.join(dir, 'background-fold.json'));
      }
      loadedCacheFile = cacheFile;
    }
    const result = await scanRows(residentRows, liveIds, Date.now(), ownerOptions, liveSince);
    // Providers are the resident input, not a result. Returning them cloned
    // every historical rollout back into main on every idle notification.
    parentPort.postMessage({ parents: result.parents.map(({ id, background, ownerEvidence }) => ({ id, background, ownerEvidence })), built: result.built, provisional: scan.provisional(), nextMs: soonest(scan.nextMs(), result.nextMs) });
    if (cacheFile) await scan.save(cacheFile, { everyMs: SAVE_EVERY_MS });
    else scan.endPass();
  } catch (error) { parentPort.postMessage({ error: error.message }); }
}
module.exports = { createScanner, scanRows, startedThreadId };
