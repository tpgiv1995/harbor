'use strict';

// The auto-allow lane for PermissionRequest (2026-12-10).
//
// Harbor launches every pane with --dangerously-skip-permissions, yet Claude
// Code still stops some calls for a person: "Dangerous rm operation on
// statically-unresolvable target", rm with a variable or substituted target,
// some Windows path shapes. Its own text says these "cannot be auto-allowed by
// permission rules", and no allow rule or setting reaches them. A
// PermissionRequest hook can: measured on 2.1.321 in bypass mode
// (docs/orchestration/2026-12-10-permission-prompts/probe-perm.js), a hook that
// answers {behavior: "allow"} for `cd <dir> && rm -rf sub/*` drew no dialog and
// the command ran, where the same call without the answer drew the dialog.
//
// Opt-in per machine: <ask dir>/auto-allow.json with {"enabled": true}. The
// hook reads it at every prompt, so turning it on or off reaches sessions that
// are already running. Optional "keepAsking": ["ToolName", ...] keeps a tool's
// prompts for the person.
//
// Never auto-allowed: AskUserQuestion and ExitPlanMode (a question and a plan
// are the person's to answer, not risk prompts), any prompt in plan mode, and
// a call some PreToolUse hook deliberately asked about. PermissionRequest
// carries neither the tool_use_id nor the hook's reason (measured on 2.1.288,
// see permission.cjs), so a hook that asks on purpose leaves a hold file,
// <ask dir>/holds/<session id>--<tool name>, just before it answers "ask"; a
// hold under HOLD_MAX_AGE_MS old sends that one prompt to the person and is
// used up.

const fs = require('node:fs');
const path = require('node:path');

const CONFIG_FILE = 'auto-allow.json';
const HOLD_DIR = 'holds';
const HOLD_MAX_AGE_MS = 120_000;
const ALWAYS_ASK = new Set(['AskUserQuestion', 'ExitPlanMode']);

const ALLOW_OUTPUT = Object.freeze({
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
});

const cleanPart = (value) => String(value || '').replace(/[^A-Za-z0-9_-]/g, '_') || '_';

function holdPath(dir, sessionId, toolName) {
  return path.join(dir, HOLD_DIR, `${cleanPart(sessionId)}--${cleanPart(toolName)}`);
}

function writeHold(dir, sessionId, toolName) {
  const file = holdPath(dir, sessionId, toolName);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(Date.now()));
  return file;
}

function readConfig(dir) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8'));
    return config && typeof config === 'object' ? config : null;
  } catch {
    return null;
  }
}

// A fresh hold sends this prompt to the person; any hold found is used up,
// so a stale one never holds a later prompt.
function takeHold(dir, input, now) {
  const file = holdPath(dir, input.session_id, input.tool_name);
  let fresh = false;
  try {
    fresh = now - fs.statSync(file).mtimeMs < HOLD_MAX_AGE_MS;
  } catch {
    return false;
  }
  try { fs.unlinkSync(file); } catch { /* another prompt took it */ }
  return fresh;
}

// -> { allow: true } or { allow: false, why }
function autoAllowDecision(input, dir, now = Date.now()) {
  if (!input || input.hook_event_name !== 'PermissionRequest') return { allow: false, why: 'not a permission request' };
  const config = readConfig(dir);
  if (!config || config.enabled !== true) return { allow: false, why: 'auto-allow is off' };
  const tool = String(input.tool_name || '');
  if (!tool) return { allow: false, why: 'no tool named' };
  if (ALWAYS_ASK.has(tool)) return { allow: false, why: `${tool} is the person's to answer` };
  if (Array.isArray(config.keepAsking) && config.keepAsking.includes(tool)) return { allow: false, why: `${tool} is kept for the person` };
  if (input.permission_mode === 'plan') return { allow: false, why: 'plan mode' };
  if (takeHold(dir, input, now)) return { allow: false, why: 'a hook asked for the person' };
  return { allow: true };
}

// One short log label: the tool, the mode and the CLI's own one-line
// description of the call (never the command itself).
function describe(input) {
  const description = String(input?.tool_input?.description || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  return [input?.tool_name, input?.permission_mode, description && `"${description}"`].filter(Boolean).join(' ');
}

module.exports = {
  CONFIG_FILE,
  HOLD_DIR,
  HOLD_MAX_AGE_MS,
  ALLOW_OUTPUT,
  holdPath,
  writeHold,
  autoAllowDecision,
  describe,
};
