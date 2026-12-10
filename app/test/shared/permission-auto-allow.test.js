'use strict';
// permission-auto-allow.cjs: the opt-in lane that answers Claude Code's
// permission prompts with allow (2026-12-10). Two-sided on every rule: the
// same Bash prompt that is allowed with the lane on must NOT be allowed when
// the lane is off, when it is a question or a plan, in plan mode, or when a
// hook held it for the person.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const aa = require('../../src/shared/permission-auto-allow.cjs');

const tmpDir = () => fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hb-auto-allow-'));
const enable = (dir, extra = {}) => fs.writeFileSync(path.join(dir, aa.CONFIG_FILE), JSON.stringify({ enabled: true, ...extra }));

const BASH = {
  session_id: 'sess-1',
  hook_event_name: 'PermissionRequest',
  permission_mode: 'bypassPermissions',
  tool_name: 'Bash',
  tool_input: { command: 'cd /c/x && rm -rf sub/*', description: 'Remove contents of the sub folder' },
  permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm -rf sub/*' }], behavior: 'allow', destination: 'localSettings' }],
};

test('lane on: a Bash permission prompt is allowed', () => {
  const dir = tmpDir();
  enable(dir);
  assert.deepEqual(aa.autoAllowDecision(BASH, dir), { allow: true });
  assert.deepEqual(aa.ALLOW_OUTPUT, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
});

test('lane off: no config, enabled false, or an unreadable config never allows', () => {
  const dir = tmpDir();
  assert.equal(aa.autoAllowDecision(BASH, dir).allow, false);
  fs.writeFileSync(path.join(dir, aa.CONFIG_FILE), JSON.stringify({ enabled: false }));
  assert.equal(aa.autoAllowDecision(BASH, dir).allow, false);
  fs.writeFileSync(path.join(dir, aa.CONFIG_FILE), '{not json');
  assert.equal(aa.autoAllowDecision(BASH, dir).allow, false);
  fs.writeFileSync(path.join(dir, aa.CONFIG_FILE), JSON.stringify({ enabled: 'yes' }));
  assert.equal(aa.autoAllowDecision(BASH, dir).allow, false, 'only the literal true turns it on');
});

test('every other tool is allowed too (PowerShell, Edit, Write, an MCP tool)', () => {
  const dir = tmpDir();
  enable(dir);
  for (const tool of ['PowerShell', 'Edit', 'Write', 'WebFetch', 'mcp__portal__invoke', 'Monitor']) {
    assert.equal(aa.autoAllowDecision({ ...BASH, tool_name: tool }, dir).allow, true, tool);
  }
});

test('a question, a plan and plan mode stay with the person', () => {
  const dir = tmpDir();
  enable(dir);
  assert.equal(aa.autoAllowDecision({ ...BASH, tool_name: 'AskUserQuestion' }, dir).allow, false);
  assert.equal(aa.autoAllowDecision({ ...BASH, tool_name: 'ExitPlanMode' }, dir).allow, false);
  assert.equal(aa.autoAllowDecision({ ...BASH, permission_mode: 'plan' }, dir).allow, false);
  assert.equal(aa.autoAllowDecision({ ...BASH, tool_name: '' }, dir).allow, false);
  assert.equal(aa.autoAllowDecision({ ...BASH, hook_event_name: 'PreToolUse' }, dir).allow, false, 'only PermissionRequest');
});

test('keepAsking keeps a named tool for the person and nothing else', () => {
  const dir = tmpDir();
  enable(dir, { keepAsking: ['Workflow'] });
  assert.equal(aa.autoAllowDecision({ ...BASH, tool_name: 'Workflow' }, dir).allow, false);
  assert.equal(aa.autoAllowDecision(BASH, dir).allow, true);
});

test('a fresh hold sends exactly one prompt to the person, for that session and tool only', () => {
  const dir = tmpDir();
  enable(dir);
  const file = aa.writeHold(dir, 'sess-1', 'Bash');
  assert.ok(fs.existsSync(file));
  assert.equal(aa.autoAllowDecision({ ...BASH, session_id: 'sess-2' }, dir).allow, true, 'another session is not held');
  assert.equal(aa.autoAllowDecision({ ...BASH, tool_name: 'PowerShell' }, dir).allow, true, 'another tool is not held');
  const held = aa.autoAllowDecision(BASH, dir);
  assert.equal(held.allow, false);
  assert.match(held.why, /hook asked/);
  assert.equal(fs.existsSync(file), false, 'the hold is used up');
  assert.equal(aa.autoAllowDecision(BASH, dir).allow, true, 'the next prompt is allowed again');
});

test('a stale hold is cleared and does not hold the prompt', () => {
  const dir = tmpDir();
  enable(dir);
  const file = aa.writeHold(dir, 'sess-1', 'Bash');
  const old = new Date(Date.now() - aa.HOLD_MAX_AGE_MS - 5000);
  fs.utimesSync(file, old, old);
  assert.equal(aa.autoAllowDecision(BASH, dir).allow, true);
  assert.equal(fs.existsSync(file), false);
});

test('hold names cannot escape the holds folder', () => {
  const dir = tmpDir();
  const p = aa.holdPath(dir, '../../etc', 'mcp__a/b');
  assert.equal(path.dirname(p), path.join(dir, aa.HOLD_DIR));
  assert.equal(path.basename(p), '______etc--mcp__a_b');
});

test('the log label names tool, mode and description, never the command', () => {
  const label = aa.describe(BASH);
  assert.equal(label, 'Bash bypassPermissions "Remove contents of the sub folder"');
  assert.ok(!label.includes('rm -rf'));
});
