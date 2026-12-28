'use strict';

// THE PERMISSION MODE A CLAUDE SESSION WAS LEFT IN, for the opt-in "Resume Claude
// sessions in the mode they were left in" preference. Harbor resumes every
// session under the launch mode (bypass) unless that is on. An interactive
// session appends `permission-mode` records as it runs and stamps
// `permissionMode` on each user record (a `claude -p` run writes only the
// stamp); the last of either is current.

const { visitLinesFromEnd } = require('./reverse-lines.js');

// Any mode the CLI names is carried over, with bypass left one Shift+Tab away as
// a fresh launch has it. Bypass itself, and a transcript that names no mode at
// all, answer null: the launch mode stands. A mode that could not be read, or a
// word this version does not know (the CLI refuses an argument outside its
// choices, and the resume would fail outright), comes back ASKING: with this
// preference on, a session left in plan must never return in bypass unsaid.
const RESUME_MODES = new Set(['default', 'manual', 'acceptEdits', 'plan', 'auto', 'dontAsk']);

function resumeModeArgs(mode) {
  if (!mode || mode === 'bypassPermissions') return null;
  return ['--permission-mode', RESUME_MODES.has(mode) ? mode : 'default', '--allow-dangerously-skip-permissions'];
}

// Read from the end, as far back as it takes: giving up early would lose the one
// fact that must not be lost. Only raw bytes are searched; a line is decoded only
// when it holds the field, and the mode counts only as the TOP-LEVEL field of a
// permission-mode or user record (a nested key, or text that merely mentions the
// field, does not).
const PERMISSION_FIELD = Buffer.from('"permissionMode"');

function modeOf(line) {
  try {
    const record = JSON.parse(line);
    if (!['permission-mode', 'user'].includes(record?.type)) return null;
    return typeof record.permissionMode === 'string' && record.permissionMode ? record.permissionMode : null;
  } catch { return null; } // a half-written last line
}

// The mode's own word, null when the transcript names none, 'unknown' when it
// could not be read.
async function lastPermissionMode(transcriptPath, options) {
  let mode = null;
  try {
    await visitLinesFromEnd(transcriptPath, [PERMISSION_FIELD], (line) => { mode = modeOf(line.toString('utf8')); return mode !== null; }, options);
    return mode;
  } catch {
    return 'unknown';
  }
}

module.exports = { lastPermissionMode, resumeModeArgs };
