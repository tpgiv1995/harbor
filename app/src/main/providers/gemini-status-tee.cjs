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
//   - An empty id clears only the launch binding. Rewinding to the first prompt does this on 1.6.7.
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
//     keeper and this command inherit the same random launch id.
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

// agy names the tightest bucket for the selected model. Keep the other windows too:
// a switch to a partner model must not reset the age of the Gemini readings.
function quotaOf(payload, previous) {
  const kept = { ...previous?.quota };
  for (const [id, bucket] of Object.entries(payload.quota || {})) {
    if (!/^[a-z0-9-]+-(5h|weekly)$/.test(id)) continue;
    if (bucket?.disabled) kept[id] = { disabled: true };
    else if (num(bucket?.remaining_fraction) !== null) kept[id] = { remaining_fraction: bucket.remaining_fraction, reset_time: str(bucket.reset_time) };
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
function quotaTimes(quota, previous, now) {
  return Object.fromEntries(Object.entries(quota || {}).map(([id, value]) => [id,
    JSON.stringify(value) === JSON.stringify(previous?.quota?.[id])
      ? previous.bucketTimes?.[id] ?? previous.quotaAtMs ?? now : now]));
}

// The record for one payload, or null when the payload has no conversation yet. Pure: tests drive it directly.
function buildTeeRecord(payload, { now = Date.now(), home = os.homedir(), previous = null, launchId = null, launchMs = null, permission = null } = {}) {
  if (!payload || typeof payload !== 'object') return null;
  const id = str(payload.conversation_id);
  if (!id || !CONVERSATION_ID_RE.test(id)) return null;
  if (previous?.home && previous.home !== home) previous = null;
  const stateDir = stateDirOf(home);
  const model = payload.model && typeof payload.model === 'object' ? payload.model : null;
  const windowInfo = payload.context_window && typeof payload.context_window === 'object' ? payload.context_window : null;
  const usage = windowInfo?.current_usage && typeof windowInfo.current_usage === 'object' ? windowInfo.current_usage : null;
  // A line that says nothing about the plan does not unsay what an earlier one did.
  const quota = quotaOf(payload, previous);
  const bucketTimes = quotaTimes(quota, previous, now);
  const state = AGENT_STATES.has(payload.agent_state) ? payload.agent_state : str(payload.agent_state);
  return {
    provider: 'gemini',
    conversation_id: id,
    agent_state: state,
    pending_input_count: Math.max(0, num(payload.pending_input_count) || 0),
    launchId,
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
    bucketTimes,
    quotaAtMs: quota ? Math.max(...Object.values(bucketTimes)) : null,
    quotaBucket: str(model?.quota_bucket),
    planType: str(payload.plan_tier),
    cost: num(payload.cost?.total_usd),
    // What ran in an earlier launch of this conversation ended with it, so its start times are nobody's now.
    running: runningOf(payload, (previous?.launchId ?? null) === launchId && (previous?.launchMs ?? null) === launchMs ? previous?.running : null, now),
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
function writeTeeRecord(contextDir, record, { fsImpl = fs, pid = process.pid, previous } = {}) {
  fsImpl.mkdirSync(contextDir, { recursive: true });
  const target = teePathFor(contextDir, record.conversation_id);
  const first = noteConversation(contextDir, record.launchId, record.home, record.conversation_id, fsImpl, pid);
  if (first && first !== record.conversation_id) {
    if (previous === undefined) {
      try { previous = JSON.parse(fsImpl.readFileSync(target, 'utf8')); } catch { previous = null; }
    }
    // Live controls need this pane's mode. A later launch needs the mode the other conversation last had on its own. One that
    // was born here (/clear, /fork) has had no other: the pane's is its own, or it would come back with the default, Full access.
    if (!previous) {
      // Harbor started it before, and agy has not reported it since (gemini-launch.js launchedFile).
      try { previous = JSON.parse(fsImpl.readFileSync(path.join(contextDir, `gemini-mode-${record.conversation_id}.json`), 'utf8')); } catch { /* born here */ }
    }
    if (previous && (previous.resumeMode || previous.launchId !== record.launchId)) {
      const { permission, launchId, launchMs } = previous.resumeMode || previous;
      record = { ...record, resumeMode: { permission, launchId, launchMs } };
    }
  }
  return atomicRecord(target, record, fsImpl, pid);
}

function atomicRecord(target, record, fsImpl = fs, pid = process.pid) {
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

// One small pointer per launch, shared by the keeper, both clients, and commands run inside agy.
// It changes only on a switch, even if no transcript exists. An empty string is a verified empty
// composer. Null means there is no evidence yet. The next status refresh rebuilds a missing pointer.
const launchFile = (dir, id) => path.join(dir, `gemini-launch-${id}.json`);
function launchBinding(dir, launchId, home, fsImpl = fs) {
  if (!CONVERSATION_ID_RE.test(launchId)) return null;
  try {
    const binding = JSON.parse(fsImpl.readFileSync(launchFile(dir, launchId), 'utf8'));
    const key = require('./gemini-config.js').folderKey;
    if (binding.launchId !== launchId || !binding.home || (home && key(binding.home) !== key(home))) return null;
    return binding.conversation_id === '' || CONVERSATION_ID_RE.test(binding.conversation_id) ? binding : null;
  } catch { return null; }
}

function launchConversation(dir, launchId, home) {
  return home ? launchBinding(dir, launchId, home)?.conversation_id ?? null : null;
}

// The conversations this window has held, in order, and the one it holds now ('' is an empty composer, null no word yet). What
// /clear or /fork made is the next one here, however late anybody looks.
function launchTrail(dir, launchId, home) {
  const held = home ? launchBinding(dir, launchId, home) : null;
  return { now: held?.conversation_id ?? null, trail: held?.trail || [] };
}

function noteConversation(dir, launchId, home, id, fsImpl = fs, pid = process.pid) {
  if (!CONVERSATION_ID_RE.test(launchId)) return null;
  const held = launchBinding(dir, launchId, home, fsImpl);
  const firstId = held?.firstId || held?.conversation_id || id;
  if (held?.conversation_id !== id || held.firstId !== firstId) {
    const trail = held?.trail || (held?.conversation_id ? [held.conversation_id] : []);
    atomicRecord(launchFile(dir, launchId), { launchId, home, firstId, conversation_id: id, trail: id && trail.at(-1) !== id ? [...trail, id] : trail }, fsImpl, pid);
  }
  return firstId;
}

function geminiToolSession(env) {
  return launchConversation(contextDirFromEnv(env), env.HARBOR_GEMINI_LAUNCH_ID, teeHome(env));
}

function geminiForeground(record) {
  return record?.agent_state === 'working' || record?.agent_state === 'tool_use' || record?.pending_input_count > 0;
}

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
      const launchId = process.env.HARBOR_GEMINI_LAUNCH_ID || null;
      const home = teeHome();
      const record = buildTeeRecord(payload, { home, launchId, previous, launchMs: Number(process.env.HARBOR_LAUNCH_MS) || null, permission: process.env.HARBOR_GEMINI_PERMISSION || null });
      if (payload.conversation_id === '' && CONVERSATION_ID_RE.test(launchId)) {
        fs.mkdirSync(contextDir, { recursive: true });
        noteConversation(contextDir, launchId, home, '');
      }
      if (record) {
        if (previous?.launchMs > record.launchMs) noteConversation(contextDir, launchId, home, record.conversation_id);
        else writeTeeRecord(contextDir, record, { previous });
      }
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
  const working = geminiForeground(record);
  const lastSignalMs = Math.floor((record.writtenAtMs || 0) / 600_000) * 600_000;
  return { tasks: [], outstanding, working, awaitingFinal: false, lastInTurnMs: working ? record.writtenAtMs : 0, lastTurnEndMs: 0, lastSignalMs };
}

module.exports = { launchBinding, launchConversation, launchTrail, geminiToolSession, geminiForeground, geminiBackground, buildTeeRecord, writeTeeRecord, teePathFor, statusLine, contextDirFromEnv, stateDirOf, teeHome, CONVERSATION_ID_RE };
