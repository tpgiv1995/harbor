'use strict';

// Review of Claude Code 2.1.341 to 2.1.346 (2026-12-12). The update chip tags each changelog line with the Harbor
// contract it touches. Twelve lines that do touch one (verbatim below, from the changelog) carried no flag at all,
// among them "Changed key hints in dialogs to lower case". Every line here is verbatim.

const test = require('node:test');
const assert = require('node:assert/strict');
const { tagLine } = require('../../src/main/providers/cli-updates.js');

const CASES = [
  ["346-22", "auth-cli", "Fixed Claude Code telling you to run `/login` when the API refuses a request for another reason, such as a blocked IP address"],
  ["346-50", "install-script", "Improved npm 12 installs: when npm skips Claude Code's install script, the error now gives the command that fixes it, and `claude` exits with status 126"],
  ["346-56", "mcp-cli", "Changed `claude mcp get` to hide secret header and environment values, such as `Authorization` tokens; scripts that read them now get `[REDACTED]`"],
  ["345-26", "worktree-bash", "Fixed worktree sessions and subagents refusing ordinary Bash commands, such as loops and `source`"],
  ["345-56", "session-titles", "Improved automatic session titles: they now name the goal of the work"],
  ["345-59", "input-keys", "Changed what happens after Claude asks you a question: other actions that it had planned in the same reply no longer run, and Claude decides again with your answer"],
  ["345-61", "slash-rename", "Changed `/release-notes` to `/changelog`, which shows what's new since your last update and can be searched; the old name still works"],
  ["345-62", "auth-cli", "Changed `claude login` and `claude logout` to point you to `claude auth login` and `claude auth logout`, instead of starting a session"],
  ["341-33", "input-keys", "Fixed words like \"down\" or \"escape\" acting as keys in menus and questions when you type quickly or dictate"],
  ["341-44", "input-keys", "Improved plan approval: if you start typing while \"Yes\" is selected, your words now go to Claude as feedback"],
  ["341-58", "key-hints", "Changed key hints in dialogs to lower case, such as `enter to confirm`; update any scripts that look for the old text"],
  ["341-61", "shell-prompts", "Windows: Changed Bash commands to ask before they write, move or delete shortcuts (`.lnk`) and system files"],
  ["341-13", "print-mode", "Fixed `claude -p` printing a blank line, instead of the error, when a built-in command such as `/compact` fails"],
  ["341-53", "print-mode", "Changed `claude -p` to stop before continuing another account's or API key's session (rolling out). `--allow-account-switch` or `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` lets it continue"],
  ["346-55", "print-mode", "Changed `claude -p` with text or JSON output to exit with status 1, not 0, when a skill or custom command can't build its prompt, such as when its shell command fails"],
  ["346-12", "print-mode", "Fixed commands with a `timeout` over 10 minutes being stopped early in `claude -p`, the Agent SDK and cloud sessions"],
  ["341-12", "print-mode", "Fixed resumed sessions sometimes missing earlier messages in `claude -p`, and refusing edits to files that hadn't changed"],
];

test('2.1.341 to 2.1.346: the lines that touch a Harbor contract carry the flag that names it', () => {
  const missing = CASES.filter(([, id, line]) => !tagLine('claude', line).flags.some((flag) => flag.id === id)).map(([note, id]) => note + ' ' + id);
  assert.deepEqual(missing, []);
});

test('the new flags stay off unrelated lines', () => {
  const NEW = ['key-hints', 'auth-cli', 'slash-rename', 'input-keys', 'print-mode', 'install-script', 'shell-prompts', 'mcp-cli', 'worktree-bash', 'session-titles'];
  for (const line of [
    'Improved the colour of a spinner',
    'Fixed a double-click on a collapsed permission prompt\'s arrow pressing one of its answers',
    'Added a warning to `claude plugin uninstall` and `/plugin` when a plugin\'s saved options or secrets will be deleted',
  ]) assert.deepEqual(tagLine('claude', line).flags.filter((flag) => NEW.includes(flag.id)).map((flag) => flag.id), [], line);
});

test('every impact flag has an id, a pattern, a reason and a proof', () => {
  const { IMPACT_FLAGS } = require('../../src/main/providers/cli-updates.js');
  for (const flag of IMPACT_FLAGS.claude) {
    assert.ok(flag.id && flag.re instanceof RegExp && flag.why && flag.verify, flag.id);
  }
  assert.equal(new Set(IMPACT_FLAGS.claude.map((flag) => flag.id)).size, IMPACT_FLAGS.claude.length, 'ids are unique');
});
