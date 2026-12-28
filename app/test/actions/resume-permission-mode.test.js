'use strict';

// With the `resumeKeepsMode` preference on, a resumed session comes back in the
// permission mode it was left in (bin/harbor-bin.cjs, resumeArgv). Off, the
// default, every resume starts in the launch mode, as it always has.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.HARBOR_CLAUDE_BIN = 'claude';
process.env.HARBOR_CONFIG_FILE = path.join(os.tmpdir(), 'harbor-resume-mode-missing-config.json');
const { resumeArgv } = require('../../../bin/harbor-bin.cjs');
const { lastPermissionMode } = require('../../src/main/providers/claude-resume-mode.js');

const ON = { resumeKeepsMode: true };

const line = (obj) => `${JSON.stringify(obj)}\n`;

function transcript(t, rows, extra = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-resume-mode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'chat.jsonl');
  fs.writeFileSync(file, rows.map(line).join('') + extra);
  return file;
}

test('the newest permission-mode record or user stamp is the mode', async (t) => {
  assert.equal(await lastPermissionMode(transcript(t, [
    { type: 'permission-mode', permissionMode: 'bypassPermissions', sessionId: 's' },
    { type: 'user', permissionMode: 'bypassPermissions', message: { role: 'user', content: 'plan this' } },
    { type: 'permission-mode', permissionMode: 'plan', sessionId: 's' },
    { type: 'assistant', message: { role: 'assistant', content: [] } },
  ])), 'plan');
  // A `claude -p` run writes no permission-mode record, only the stamp.
  assert.equal(await lastPermissionMode(transcript(t, [
    { type: 'queue-operation', operation: 'enqueue' },
    { type: 'user', permissionMode: 'acceptEdits', message: { role: 'user', content: 'ok?' } },
    { type: 'api-request', sessionId: 's' },
    { type: 'assistant', message: { role: 'assistant', content: [] } },
  ])), 'acceptEdits');
});

test('text or a nested key that merely mentions the field is not a mode', async (t) => {
  assert.equal(await lastPermissionMode(transcript(t, [
    { type: 'permission-mode', permissionMode: 'default', sessionId: 's' },
    { type: 'user', message: { role: 'user', content: 'set "permissionMode":"plan" in the config' } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] }, toolUseResult: { permissionMode: 'plan' } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '{"type":"permission-mode","permissionMode":"plan"}' }] } },
  ], '{"type":"permission-mode","permissionMode":"pl')), 'default');
});

test('the order of a record\'s fields does not matter', async (t) => {
  assert.equal(await lastPermissionMode(transcript(t, [
    { type: 'permission-mode', permissionMode: 'bypassPermissions', sessionId: 's' },
    { sessionId: 's', permissionMode: 'plan', type: 'permission-mode' },
  ])), 'plan');
  assert.equal(await lastPermissionMode(transcript(t, [
    { type: 'permission-mode', permissionMode: 'bypassPermissions', sessionId: 's' },
    { parentUuid: 'p', cwd: '/x'.repeat(400), message: { role: 'user', content: 'hi' }, permissionMode: 'plan', type: 'user' },
  ])), 'plan');
});

test('a mode is found however far back it is', async (t) => {
  const filler = line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(64 * 1024) }] } });
  const file = transcript(t, [{ type: 'permission-mode', permissionMode: 'plan', sessionId: 's' }], filler.repeat(Math.ceil((17 * 1024 * 1024) / filler.length)));
  assert.equal(await lastPermissionMode(file), 'plan');
  fs.appendFileSync(file, line({ type: 'permission-mode', permissionMode: 'auto', sessionId: 's' }) + filler.repeat(40));
  assert.equal(await lastPermissionMode(file), 'auto', 'found past a window that had to grow');
});

test('no record means the launch default; a file that cannot be read is unknown, not none', async (t) => {
  assert.equal(await lastPermissionMode(transcript(t, [{ type: 'user', message: { role: 'user', content: 'hi' } }])), null);
  assert.equal(await lastPermissionMode(path.join(os.tmpdir(), 'harbor-no-such-transcript.jsonl')), 'unknown');
});

test('with the preference on, every mode the CLI names is carried over; bypass and none use the launch mode; an unknown word asks', () => {
  for (const mode of ['default', 'manual', 'acceptEdits', 'plan', 'auto', 'dontAsk']) {
    assert.deepEqual(resumeArgv('S', null, ON, mode).slice(1),
      ['--permission-mode', mode, '--allow-dangerously-skip-permissions', '--resume', 'S'], mode);
  }
  for (const mode of ['somethingNew', '--print', 'unknown']) {
    assert.deepEqual(resumeArgv('S', null, ON, mode).slice(1),
      ['--permission-mode', 'default', '--allow-dangerously-skip-permissions', '--resume', 'S'], mode);
  }
  for (const mode of [null, 'bypassPermissions']) {
    assert.deepEqual(resumeArgv('S', null, ON, mode).slice(1), ['--dangerously-skip-permissions', '--resume', 'S'], String(mode));
  }
  assert.deepEqual(resumeArgv('S', null, { ...ON, claudeAutoMode: true }, 'bypassPermissions').slice(1, 3), ['--permission-mode', 'auto']);
  assert.deepEqual(resumeArgv('S', 'hello', ON, 'plan').slice(1),
    ['--permission-mode', 'plan', '--allow-dangerously-skip-permissions', '--resume', 'S', 'hello']);
});

test('off by default: the mode a session was left in changes nothing', () => {
  for (const preferences of [undefined, {}, { resumeKeepsMode: 'yes' }]) {
    assert.deepEqual(resumeArgv('S', 'hello', preferences, 'plan').slice(1), ['--dangerously-skip-permissions', '--resume', 'S', 'hello']);
  }
});

test('the mode is the same whatever size the file is read in, and memory does not follow the file', async (t) => {
  const file = transcript(t, [
    { type: 'permission-mode', permissionMode: 'plan', sessionId: 's' },
    { type: 'user', message: { role: 'user', content: `says "permissionMode":"auto" ${'é'.repeat(300)}` } },
  ], 'x'.repeat(500));
  for (const chunkBytes of [1, 7, 64, 333, 1 << 20]) assert.equal(await lastPermissionMode(file, { chunkBytes }), 'plan', `read ${chunkBytes} bytes at a time`);
});
