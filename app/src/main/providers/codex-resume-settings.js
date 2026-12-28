'use strict';

// WHAT PERMISSION MODE A CODEX SESSION RAN IN. Harbor used to resume every
// codex session under the bypass flag, whatever it had been started with. The
// rollout records the mode on every turn (`turn_context`) and again whenever it
// changes between turns (`thread_settings_applied`, which /permissions and
// Harbor's own typed /model write), so the NEWEST of either is the truth.
//
// Model and effort are not read here: `codex resume` restores the thread's own
// saved model and effort when it is given none (measured on 0.163.0 and
// 0.164.0, docs/claude/providers.md), and passing an older record would undo a
// newer choice.
//
// bin/ai does the reading, for every caller: under Harbor it runs on Electron's
// own Node, which can decompress a .jsonl.zst rollout (rollout-reader.js).

const readline = require('node:readline');
const { findCodexRollout } = require('./provider-session-link.js');
const { rolloutStream } = require('./rollout-reader.js');
const { visitLinesFromEnd } = require('./reverse-lines.js');
const { codexPermissionFromPolicy } = require('../../shared/codex-permission.cjs');

const MARKS = [Buffer.from('"turn_context"'), Buffer.from('"thread_settings_applied"')];
const isTurn = (row) => row?.type === 'turn_context';
const isSettings = (row) => row?.type === 'event_msg' && row.payload?.type === 'thread_settings_applied';

// One record's say on permissions, only the settings it names, or null for a
// record of another kind. Approvals, their reviewer and the sandbox each change
// on their own, so each is kept on its own. A line that cannot be read is a turn
// cut short: what it said is unknown, and an older record must not answer for it.
function sayOf(line) {
  let row;
  try { row = JSON.parse(line); } catch { return { turn: true }; }
  const settings = isTurn(row) ? row.payload : isSettings(row) ? row.payload.thread_settings : null;
  if (!settings || typeof settings !== 'object') return null;
  const { approval_policy: approvalPolicy, approvals_reviewer: approvalsReviewer, cwd } = settings;
  const sandbox = { sandboxPolicy: settings.sandbox_policy, permissionProfile: settings.permission_profile, activeProfile: settings.active_permission_profile };
  return {
    turn: isTurn(row),
    ...(approvalPolicy === undefined ? null : { approvalPolicy }),
    ...(approvalsReviewer === undefined ? null : { approvalsReviewer }),
    ...(sandbox.sandboxPolicy || sandbox.permissionProfile || sandbox.activeProfile ? { sandbox } : null),
    ...(typeof cwd === 'string' ? { cwd } : null),
  };
}

// Whether anything ever happened in the session: its record holds more than
// what is written before the first turn. Asked of the records themselves, so no
// spelling or kind this version has not met can pass for an unused session.
async function everRan(file) {
  const stream = rolloutStream(file, { encoding: 'utf8' });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let row = null;
      try { row = JSON.parse(line); } catch { /* cannot say: it ran */ }
      if (row?.type !== 'session_meta' && !isSettings(row)) return true;
    }
    return false;
  } finally {
    lines.close();
    stream.destroy();
  }
}

// The session's permissions as its record leaves them: the newest word on each
// setting, no older than the newest turn, which names them all (one it does not
// name is unknown, never one to be judged by an older turn). null when the
// session never ran; `{}` (which reads as unknown) when it ran and no record
// says anything.
async function lastCodexPolicy(file, { chunkBytes } = {}) {
  let said = {};
  if (file.endsWith('.zst')) {
    // A compressed rollout can only be read forwards.
    let carry = [];
    const take = (line) => {
      const now = MARKS.some((mark) => line.includes(mark)) ? sayOf(line.toString('utf8')) : null;
      if (now) said = now.turn ? now : { ...said, ...now, turn: said.turn };
    };
    for await (const chunk of rolloutStream(file)) {
      let from = 0;
      for (let at = chunk.indexOf(0x0a); at >= 0; at = chunk.indexOf(0x0a, from)) {
        const piece = chunk.subarray(from, at);
        take(carry.length ? Buffer.concat([...carry, piece]) : piece);
        carry = [];
        from = at + 1;
      }
      if (from < chunk.length) carry.push(Buffer.from(chunk.subarray(from)));
    }
    if (carry.length) take(Buffer.concat(carry));
  } else {
    await visitLinesFromEnd(file, MARKS, (line) => {
      const older = sayOf(line.toString('utf8'));
      if (older) said = { ...older, ...said, turn: older.turn };
      return Boolean(older?.turn);
    }, { chunkBytes });
  }
  const { turn, sandbox, ...rest } = said;
  const named = turn || sandbox || rest.approvalPolicy || rest.approvalsReviewer;
  if (!named && !(await everRan(file))) return null;
  return { ...rest, ...sandbox };
}

// The mode a resume must come back in, or null when the session never ran a
// turn, which leaves the launch default to the caller. One that ran under a
// profile no flag can repeat, and a rollout that cannot be found or read, THROWS one line saying why: resuming it
// on the default could give full access to a session that ran read-only.
async function readCodexResumePermission(sessionId, codexHome) {
  const refuse = (why) => new Error(`cannot resume codex session ${sessionId}: ${why}, so the permission mode it ran in is unknown; `
    + 'pass --permission auto|ask|read-only|full to choose one');
  let file;
  let policy;
  try {
    file = await findCodexRollout(sessionId, { codexHome });
    policy = file ? await lastCodexPolicy(file) : null;
  } catch (error) {
    throw refuse(`its rollout ${file || `under ${codexHome}`} could not be read (${String(error?.message || error).replace(/\s+/g, ' ').trim()})`);
  }
  if (!file) throw refuse(`there is no rollout for it under ${codexHome} (sessions or archived_sessions)`);
  if (!policy) return null;
  const mode = codexPermissionFromPolicy(policy);
  if (!mode) throw refuse('it ran under a permission profile of its own, which no flag can repeat');
  return mode;
}

module.exports = { lastCodexPolicy, readCodexResumePermission };
