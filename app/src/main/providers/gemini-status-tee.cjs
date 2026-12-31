'use strict';

// The Gemini twin of Claude's statusline tee (2026-11-23).
//
// agy runs the session's `statusLine` command through `cmd /c` with a JSON state object on stdin, about every 300 ms
// while something changes and at each state change (AGY-FACTS section 2). Harbor's per-launch settings file names a
// `.cmd` wrapper that runs THIS script. It keeps the one record per conversation that Harbor cannot read from the
// transcript: which conversation a pane is, what its agent is doing right now (`working`, `tool_use`, a pending
// permission menu that writes nothing to the transcript), model, effort and context use.
//
//   <contextDir>/gemini-<conversation_id>.json   written atomically (temp file then rename)
//
// Rules this script keeps, each pinned by test/providers/gemini-status-tee.test.js:
//   - Before the first prompt there is no conversation id: it writes NOTHING.
//   - What still runs and how much of the plan is left are kept too (2026-12-31). agy says nothing of when a task began, so
//     the record carries that forward from the one it replaces.
//   - The payload's `email` (and every other field it does not name here) is never copied: the account is not
//     Harbor's to record. Only the fields below are kept.
//   - The payload's `transcript_path` is WRONG for the CLI (it names `antigravity\brain`, the real folder is
//     `antigravity-cli\brain`), so the record carries a transcriptPath Harbor builds itself from the folder agy was
//     started on (this process inherits agy's environment): HARBOR_GEMINI_HOME for an account of its own, else
//     USERPROFILE.
//   - `ownerPid` is NOT recorded: agy is this process's GRANDPARENT (through cmd.exe) and Node cannot read that
//     without a process query that costs seconds on Windows, which would run three times a second per pane. The
//     linker matches a pane by its folder and start time instead (provider-session-link.js).
//   - It prints one short plain line, which agy shows as its status row, and never fails loudly: a thrown error would
//     draw agy's "Statusline Error" banner and 30 failures disable the status line for the session.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { geminiPermissionNow } = require('../../shared/gemini-permission.cjs');

const CONVERSATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGENT_STATES = new Set(['authenticating', 'idle', 'working', 'tool_use']);

const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const str = (value) => (typeof value === 'string' && value ? value : null);

function stateDirOf(home) {
  return path.join(home, '.gemini', 'antigravity-cli');
}

// The windows the Gemini models share. The other buckets (3p-*) are the Claude and GPT models agy also sells.
const QUOTA_WINDOWS = ['gemini-5h', 'gemini-weekly'];
function quotaOf(payload) {
  const kept = {};
  for (const id of QUOTA_WINDOWS) {
    const bucket = payload.quota?.[id];
    if (num(bucket?.remaining_fraction) !== null) kept[id] = { remaining_fraction: bucket.remaining_fraction, reset_time: str(bucket.reset_time) };
  }
  return Object.keys(kept).length ? kept : null;
}

const runsAnything = (payload) => payload?.task_count > 0
  || (Array.isArray(payload?.subagents) && payload.subagents.some((agent) => agent?.status === 'running'));
function runningOf(payload, previous, now) {
  if (!runsAnything(payload)) return null;
  // agy gives an agent a role and no id. When one of several with the same role ends, nothing says which: the ones that
  // are left keep the newest starts, so no agent is said to have run longer than it can have.
  const roles = (Array.isArray(payload.subagents) ? payload.subagents : []).filter((agent) => agent?.status === 'running')
    .map((agent) => (str(agent.role) || str(agent.name) || 'agent').replace(/\s+/g, ' ').slice(0, 200));
  const starts = new Map();
  for (const role of roles) starts.set(role, [...(starts.get(role) || []), now]);
  for (const [role, list] of starts) {
    const known = (Array.isArray(previous?.agents) ? previous.agents : []).filter((agent) => agent?.role === role && num(agent.since) !== null).map((agent) => agent.since).sort((a, b) => a - b);
    starts.set(role, [...known.slice(-list.length), ...list].slice(0, list.length));
  }
  const seen = new Map();
  const agents = roles.map((role) => {
    const n = seen.get(role) || 0;
    seen.set(role, n + 1);
    return { id: `${role}#${n + 1}`, role, since: starts.get(role)[n] };
  });
  const tasks = payload.task_count > 0 ? payload.task_count : 0;
  // The newest start: a command begun beside a server that has run for a day has begun now.
  const grew = tasks > (num(previous?.tasks) ?? 0);
  return { agents, tasks, tasksSince: tasks ? (grew ? now : (num(previous?.tasksSince) ?? now)) : null };
}

// Since when these figures are known. The line is drawn again about three times a second with the figures it has, and
// old ones must not pass for new, so only other figures count as a new reading.
function quotaTime(quota, previous, now) {
  if (!quota) return null;
  return JSON.stringify(quota) === JSON.stringify(previous?.quota) ? (num(previous.quotaAtMs) ?? now) : now;
}

// The record for one payload, or null when the payload has no conversation yet. Pure: tests drive it directly.
function buildTeeRecord(payload, { now = Date.now(), home = os.homedir(), previous = null, launchMs = null, permission = null } = {}) {
  if (!payload || typeof payload !== 'object') return null;
  const id = str(payload.conversation_id);
  if (!id || !CONVERSATION_ID_RE.test(id)) return null;
  const stateDir = stateDirOf(home);
  const model = payload.model && typeof payload.model === 'object' ? payload.model : null;
  const windowInfo = payload.context_window && typeof payload.context_window === 'object' ? payload.context_window : null;
  const usage = windowInfo?.current_usage && typeof windowInfo.current_usage === 'object' ? windowInfo.current_usage : null;
  // A line that says nothing about the plan does not unsay what an earlier one did.
  const quota = quotaOf(payload) || previous?.quota || null;
  const state = AGENT_STATES.has(payload.agent_state) ? payload.agent_state : str(payload.agent_state);
  return {
    provider: 'gemini',
    conversation_id: id,
    agent_state: state,
    tool_confirmation_pending: payload.tool_confirmation_pending === true,
    // The mode a resume brings back (shared/gemini-permission.cjs). A start outside Harbor names none and unsays none.
    permission: geminiPermissionNow(permission, payload.cycle_mode) ?? previous?.permission ?? null,
    cwd: str(payload.cwd) || str(payload.workspace?.current_dir),
    model: model ? { id: str(model.id), display_name: str(model.display_name), effort: str(model.effort) } : null,
    context_window: windowInfo ? {
      used_percentage: num(windowInfo.used_percentage),
      context_window_size: num(windowInfo.context_window_size),
      total_input_tokens: num(windowInfo.total_input_tokens),
      total_output_tokens: num(windowInfo.total_output_tokens),
      // The latest request, which is what the meter counts (context-tee.js).
      current_usage: usage ? {
        input_tokens: num(usage.input_tokens),
        output_tokens: num(usage.output_tokens),
        cache_creation_input_tokens: num(usage.cache_creation_input_tokens),
        cache_read_input_tokens: num(usage.cache_read_input_tokens),
      } : null,
    } : null,
    quota,
    quotaAtMs: quotaTime(quota, previous, now),
    // What ran in an earlier launch of this conversation ended with it, so its start times are nobody's now.
    running: runningOf(payload, (previous?.launchMs ?? null) === launchMs ? previous?.running : null, now),
    launchMs,
    version: str(payload.version),
    home,
    stateDir,
    transcriptPath: path.join(stateDir, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'),
    writtenAt: new Date(now).toISOString(),
    writtenAtMs: now,
  };
}

function teePathFor(contextDir, conversationId) {
  return path.join(contextDir, `gemini-${conversationId}.json`);
}

// Atomic: a reader never sees half a record. The temp name carries the pid so two panes never share one.
function writeTeeRecord(contextDir, record, { fsImpl = fs, pid = process.pid } = {}) {
  fsImpl.mkdirSync(contextDir, { recursive: true });
  const target = teePathFor(contextDir, record.conversation_id);
  const temp = `${target}.tmp-${pid}`;
  fsImpl.writeFileSync(temp, JSON.stringify(record));
  try {
    fsImpl.renameSync(temp, target);
  } catch (error) {
    try { fsImpl.rmSync(temp, { force: true }); } catch { /* best effort */ }
    throw error;
  }
  return target;
}

// What agy shows as its status row: short, plain, no secret. A custom status line REPLACES agy's own footer (measured on
// 1.5.14: with the tee installed the bottom row shows only what this prints), and the footer is how Harbor's send path
// and any person reads the pane's state, so this prints the same two hints agy does (`? for shortcuts` while idle,
// `esc to cancel` while working or holding a menu) and then the model and effort, the way agy's own footer ends.
// Works from the raw payload so it answers before the first prompt, when there is no record yet.
function statusLine(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const busy = payload.agent_state === 'working' || payload.agent_state === 'tool_use' || payload.tool_confirmation_pending === true;
  const model = str(payload.model?.display_name);
  return `${busy ? 'esc to cancel' : '? for shortcuts'}${model ? ` · ${model}` : ''}`;
}

function contextDirFromEnv(env = process.env) {
  return env.HARBOR_CONTEXT_DIR ? path.resolve(env.HARBOR_CONTEXT_DIR) : path.join(os.homedir(), '.cache', 'harbor', 'context');
}

const teeHome = (env = process.env) => env.HARBOR_GEMINI_HOME || env.USERPROFILE || os.homedir();

function main() {
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { text += chunk; });
  process.stdin.on('end', () => {
    let line = '';
    try {
      const payload = JSON.parse(text);
      const contextDir = contextDirFromEnv();
      let previous = null;
      if (CONVERSATION_ID_RE.test(String(payload.conversation_id))) {
        try { previous = JSON.parse(fs.readFileSync(teePathFor(contextDir, payload.conversation_id), 'utf8')); } catch { /* the first record */ }
      }
      const record = buildTeeRecord(payload, { home: teeHome(), previous, launchMs: Number(process.env.HARBOR_LAUNCH_MS) || null, permission: process.env.HARBOR_GEMINI_PERMISSION || null });
      if (record) writeTeeRecord(contextDir, record);
      line = statusLine(payload);
    } catch { /* never draw an error banner in the user's pane */ }
    process.stdout.write(`${line}\n`);
  });
  process.stdin.on('error', () => process.stdout.write('\n'));
}

if (require.main === module) main();

// What a session still runs, in the shape of Claude's background work (providers/background-tasks.js). A child agent is
// waited for. A background command is only listed: agy counts a server that is meant to stay up like a test run
// (measured on 1.6.4), so waiting for it could keep a finished session from ever reading as finished. A record with
// nothing running gives an empty list, which is what takes "waiting on 1 agent" off the row again; no record, null.
function geminiBackground(record) {
  if (!record) return null;
  const running = record.running || {};
  const outstanding = (running.agents || []).map((agent) => ({ id: agent.id, kind: 'agent', description: agent.role, startedMs: agent.since, blocking: true, status: 'running' }));
  for (let i = 0; i < (running.tasks || 0); i += 1) outstanding.push({ id: `task#${i + 1}`, kind: 'command', description: '', startedMs: running.tasksSince, blocking: true, status: 'running', standing: true });
  // The line is drawn for as long as the session lives. In steps of ten minutes, or the same row would be sent to the
  // screen again for every drawing.
  const lastSignalMs = Math.floor((record.writtenAtMs || 0) / 600_000) * 600_000;
  return { tasks: [], outstanding, working: false, awaitingFinal: false, lastInTurnMs: 0, lastTurnEndMs: 0, lastSignalMs };
}

module.exports = { geminiBackground, QUOTA_WINDOWS, buildTeeRecord, writeTeeRecord, teePathFor, statusLine, contextDirFromEnv, stateDirOf, teeHome, CONVERSATION_ID_RE };
