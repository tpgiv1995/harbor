'use strict';
const { isPlanOnlyModel } = require('../shared/plan-options.cjs');
const { geminiFamily } = require('./session-model-options.cjs');

// Does the config popover CHANGE this session, or START a new one?
//
// Getting this wrong has now cost Pat the same thing twice, and both times the
// symptom was a session he did not ask for:
//
//   2026-07-20: gated on a live drivable pane, so changing the model of a
//   session running in an outside terminal launched a new one, and
//   there was no other way to do it. Fixed by routing the switch through
//   adopt/resume instead of narrowing the question.
//
//   2026-08-02: gated on the id not being provisional, so changing the model of
//   a session started SECONDS AGO launched another one, in the same project,
//   with its own window, instead of updating the current one.
//
// A `pane:<id>` window is not "no session": Claude Code writes no transcript
// until the first message, so a brand-new session HAS no id of its own yet and
// the pane is its identity. It is a running CLI in a real pty, and a model
// switch is typed into that pty exactly like every other session's. The one
// thing it cannot do is switch a session that has no pane at all, because a
// provisional id has nothing to resume from.
//
// A CODEX session is typed into while it is open (/model takes a model and an
// effort), and one with no pane is REOPENED with the changes: `codex resume` takes
// a model, an effort and a permission mode. Only an id codex itself gave can be
// resumed, so a provisional window with no pane still launches. GEMINI is the same
// on both counts (/model gemini-4-neon-high; main/providers/gemini-switch.js).
//
// Kept out of the component and pure so the rule has a test rather than a
// screenshot.

// The permission modes this Harbor can launch codex or gemini in. A renderer can be newer than the
// main process under it (a reload after an update, before the restart): that process drops
// the choices, and a session picked read-only would open with full access (2026-12-25). Its
// answer names no modes, so nothing is offered. No answer yet keeps the list on screen;
// nothing starts before it comes.
function permissionChoices(options, provider, known = []) {
  const own = options?.providers?.[provider];
  if (own && !Array.isArray(own.permissions)) return { offered: false, modes: [] };
  return { offered: true, modes: own?.permissions || known };
}

function isReconfigure({ provider, runningProvider, sessionId, paneId, drivable = true } = {}) {
  if (!sessionId) return false;
  // A provider change is a different tool: that IS a new session.
  if (provider !== runningProvider) return false;
  const resumable = !/^(pane|live):/.test(String(sessionId));
  if (provider === 'codex' || provider === 'gemini') return paneId ? drivable : resumable;
  if (provider !== 'claude') return false;
  return !String(sessionId).startsWith('pane:') || Boolean(paneId);
}

// What the session is on right now, as a value the picker can compare against.
// The transcript header is the authority once there is one; before that (a
// session that has not spoken, which is exactly when this gets used) the launch
// config is what Harbor knows. Falling straight through to 'opus' meant a
// session launched on sonnet showed opus, and picking sonnet then counted as
// "no change" and sent nothing at all.
function currentModel(header, launched, fallback = 'opus') {
  // Mythos wears Fable's color, but it is no Fable.
  if (isPlanOnlyModel(header?.model?.id)) return header.model.id;
  const tone = header?.model?.tone;
  return (tone !== 'other' && tone) || geminiFamily(header?.model?.id || launched) || fallback;
}

function currentEffort(header, launched) {
  return header?.effort || launched || null;
}

/**
 * What Apply should actually send: only what the user changed.
 *
 * Effort is NOT gated on the header carrying one. Most transcripts never stamp
 * an effort, and requiring it made every effort change a silent no-op
 * (live-caught 2026-07-25). An UNKNOWN current effort means apply what was
 * picked, not drop it. One nobody picked (`effortPicked`) is left alone, known or
 * not: the control shows the nearest level this plan's list has, which is not a
 * choice. Only a changed model takes it along.
 */
function pendingSwitch({ provider, header, launchedModel, launchedEffort, model, effort, effortPicked = true } = {}) {
  const baseModel = currentModel(header, launchedModel);
  const baseEffort = currentEffort(header, launchedEffort);
  const codex = provider === 'codex' || provider === 'gemini';
  const changedModel = model && model !== baseModel && !(codex && model === 'default') ? model : null;
  // /model NAME resets reasoning to that model's default unless it is part
  // of the same command, even if the previous thread had the chosen effort.
  const sendEffort = effort && !(codex && effort === 'default') && (effortPicked || (changedModel && baseEffort))
    && (effort !== baseEffort || (codex && changedModel));
  return { model: changedModel, effort: sendEffort ? effort : null };
}

module.exports = {
  permissionChoices, isReconfigure, currentModel, currentEffort, pendingSwitch };
