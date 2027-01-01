'use strict';

// OPT-IN PREFERENCES (config.preferences). Every one is OFF by default, so a
// config without this block, or with any value that is not exactly the opt-in,
// behaves the way Harbor always has: Claude launches and resumes with
// --dangerously-skip-permissions, Codex with
// --dangerously-bypass-approvals-and-sandbox, Gemini with full access, prompt suggestions follow the
// CLI's own server flag, no notifications, the Slate palette, and no usage debug log.
//
// One module for bin/ (argv, child env), main (the usage log) and the renderer
// (the theme, the wizard's Preferences card and the copy-paste resume command),
// so the flag sets and the defaults cannot drift between them.

const { DEFAULT_CODEX_PERMISSION } = require('./codex-permission.cjs');
const { DEFAULT_GEMINI_PERMISSION } = require('./gemini-permission.cjs');

const THEMES = Object.freeze(['default', 'reading']);

const PREFERENCE_DEFAULTS = Object.freeze({
  claudeAutoMode: false,
  claudeTerminalInput: false,
  codexAutoMode: false,
  geminiAutoMode: false,
  resumeKeepsMode: false,
  turnCards: false,
  promptSuggestions: false,
  notifications: false,
  hideContents: 'off',
  contentProtection: false,
  theme: 'default',
  firstCommand: '',
  usageDebugLog: false,
});

function normalizePreferences(raw) {
  const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    claudeAutoMode: p.claudeAutoMode === true,
    claudeTerminalInput: p.claudeTerminalInput === true,
    codexAutoMode: p.codexAutoMode === true,
    geminiAutoMode: p.geminiAutoMode === true,
    resumeKeepsMode: p.resumeKeepsMode === true,
    turnCards: p.turnCards === true,
    promptSuggestions: p.promptSuggestions === true,
    notifications: p.notifications === true,
    hideContents: ['others', 'all'].includes(p.hideContents) ? p.hideContents : 'off',
    contentProtection: p.contentProtection === true,
    theme: THEMES.includes(p.theme) ? p.theme : PREFERENCE_DEFAULTS.theme,
    firstCommand: typeof p.firstCommand === 'string' ? p.firstCommand.trim() : '',
    usageDebugLog: p.usageDebugLog === true,
  };
}

// Claude in auto mode keeps bypass in the Shift+Tab cycle (auto, manual,
// accept edits, plan, bypass) through --allow-dangerously-skip-permissions,
// which the command bar's Cycle mode drives. Auto needs a model that supports
// it: a session on a model without it (Haiku) starts in manual, the CLI's rule.
const CLAUDE_BYPASS_ARGS = Object.freeze(['--dangerously-skip-permissions']);
const CLAUDE_AUTO_ARGS = Object.freeze(['--permission-mode', 'auto', '--allow-dangerously-skip-permissions']);

function claudePermissionArgs(preferences) {
  return [...(normalizePreferences(preferences).claudeAutoMode ? CLAUDE_AUTO_ARGS : CLAUDE_BYPASS_ARGS)];
}

// Only the DEFAULT mode id for a new Codex session lives here; the flags of
// every mode are codex-permission.cjs's. A resume keeps the mode the session
// ran in, whatever this says.
function codexDefaultPermission(preferences) {
  return normalizePreferences(preferences).codexAutoMode ? 'auto' : DEFAULT_CODEX_PERMISSION;
}

// The same for Gemini (gemini-permission.cjs).
function geminiDefaultPermission(preferences) {
  return normalizePreferences(preferences).geminiAutoMode ? 'auto' : DEFAULT_GEMINI_PERMISSION;
}

module.exports = {
  THEMES,
  PREFERENCE_DEFAULTS,
  normalizePreferences,
  claudePermissionArgs,
  codexDefaultPermission,
  geminiDefaultPermission,
};
