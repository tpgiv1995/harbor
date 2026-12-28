'use strict';

// Cursor run in the terminal it was asked for in (`ai --provider cursor --here`)
// must not think it is inside Git Bash, or it runs its PowerShell hooks there.

const test = require('node:test');
const assert = require('node:assert/strict');
const { withoutGitBash, sessiondChildEnv } = require('../../../bin/harbor-bin.cjs');

test('the marks of Git Bash are taken out on Windows, whatever their case, and nothing else is', () => {
  const env = Object.freeze({ MSYSTEM: 'MINGW64', ExePath: 'C:\\Git\\bin', Path: 'tools', CODEX_HOME: 'home', SHELL: '/usr/bin/bash' });
  assert.deepEqual(withoutGitBash(env, 'win32'), { Path: 'tools', CODEX_HOME: 'home' });
  assert.deepEqual(withoutGitBash({ SHELL: 'powershell.exe' }, 'win32'), { SHELL: 'powershell.exe' });
  for (const platform of ['linux', 'darwin']) assert.deepEqual(withoutGitBash(env, platform), env);
});

test('a pane never had them', () => {
  const pane = sessiondChildEnv({ MSYSTEM: 'MINGW64', EXEPATH: 'x', SHELL: '/usr/bin/bash' }, { agent: 'cursor' });
  for (const key of ['MSYSTEM', 'EXEPATH']) assert.equal(key in pane, false);
});
