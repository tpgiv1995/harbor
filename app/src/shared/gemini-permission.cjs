'use strict';

// GEMINI PERMISSION MODES. Every agy launch and resume used to carry
// --dangerously-skip-permissions. That stays the default ('full'); the other four are
// choices the session popover and `bin/ai --permission` can make, and a resume comes
// back in the one the session was in.
//
// Measured on agy 1.6.4 (docs/orchestration/2026-12-31-gemini-upgrade/DESIGN.md, 5):
// without any flag agy starts in Auto, and so it does for `--mode default`, so "ask" is a setting;
// and an account whose own settings say toolPermission "always-proceed" asked nothing in
// ANY mode until the launch settings named "request-review".
//
// One module for bin/ai (argv and settings), the status record (readback) and the
// popover (labels), so they cannot drift apart. codex-permission.cjs is its sibling.

const GEMINI_PERMISSIONS = Object.freeze([
  Object.freeze({ id: 'auto', label: 'Auto', hint: 'Works in its own folder, with commands in a sandbox. Asks you before anything risky. A PC without that sandbox gets Ask instead.', writesFolder: true }),
  Object.freeze({ id: 'accept-edits', label: 'Accept edits', hint: 'Changes files in its own folder. Asks you before it runs a command.', writesFolder: true }),
  Object.freeze({ id: 'ask', label: 'Ask', hint: 'Asks you before every command and every change to a file.', writesFolder: true }),
  Object.freeze({ id: 'plan', label: 'Plan', hint: 'Looks into it and writes a plan first. Asks you before every command and every change.', writesFolder: false }),
  Object.freeze({ id: 'full', label: 'Full access', hint: 'No sandbox, and it never asks.', writesFolder: false }),
]);

const DEFAULT_GEMINI_PERMISSION = 'full';

const ARGS = Object.freeze({
  auto: Object.freeze(['--mode', 'auto']),
  'accept-edits': Object.freeze(['--mode', 'accept-edits']),
  ask: Object.freeze([]),
  plan: Object.freeze(['--mode', 'plan']),
  full: Object.freeze(['--dangerously-skip-permissions']),
});

const isGeminiPermission = (mode) => Object.prototype.hasOwnProperty.call(ARGS, mode);

function geminiPermissionArgs(mode) {
  if (!isGeminiPermission(mode)) throw new Error(`unknown Gemini permission mode: ${mode} (auto, accept-edits, ask, plan, full)`);
  return [...ARGS[mode]];
}

// What the launch settings say beside the flag. `own` is the account's own toolPermission: "strict" asks for more than any
// mode here, so it stands.
function geminiPermissionSettings(mode, own = null) {
  if (mode === 'full') return {};
  return { toolPermission: own === 'strict' ? own : 'request-review', ...(mode === 'ask' ? { agentMode: '' } : {}) };
}

// The mode a pane was launched in, by its command line: Ask has no flag, only its settings file (gemini-launch.js names it).
function geminiPermissionOfArgv(argv = []) {
  if (argv.includes(ARGS.full[0])) return 'full';
  const named = argv[argv.indexOf('--mode') + 1];
  if (argv.includes('--mode')) return isGeminiPermission(named) ? named : null;
  return /-ask(?:-strict)?\.json$/.test(argv[argv.indexOf('--settings') + 1] || '') ? 'ask' : null;
}

function geminiPermissionLabel(mode) {
  return GEMINI_PERMISSIONS.find((item) => item.id === mode)?.label || null;
}

// The mode a session is in now. Full access holds whatever Shift+Tab says (it overrides
// every mode); otherwise agy's status line names the mode, and says nothing in Ask.
// Null for a session no launch of ours named a mode for.
function geminiPermissionNow(launched, cycleMode) {
  if (!isGeminiPermission(launched)) return null;
  if (launched === 'full') return 'full';
  return ['auto', 'accept-edits', 'plan'].includes(cycleMode) ? cycleMode : 'ask';
}

module.exports = {
  GEMINI_PERMISSIONS,
  DEFAULT_GEMINI_PERMISSION,
  isGeminiPermission,
  geminiPermissionArgs,
  geminiPermissionSettings,
  geminiPermissionLabel,
  geminiPermissionNow,
  geminiPermissionOfArgv,
};
