'use strict';

// "Copy resume command" starts the program the session belongs to, or is not
// offered: a command for another program opens nothing, or the wrong thing.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { resumeCommandForProfile, canCopyResume } = require('../../src/renderer/profiles.cjs');

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const profiles = [
  { id: 'main', provider: 'claude', isDefault: true, configHome: '/home/u/.claude' },
  { id: 'birch', provider: 'codex', isDefault: true, configHome: '/home/u/.codex-birch' },
  { id: 'gem', provider: 'gemini', configHome: '/home/u/gem root', geminiDir: '/home/u/gem root/.gemini' },
  { id: 'gem-own', provider: 'gemini', configHome: '/home/u' },
];
const command = (profile, provider) => resumeCommandForProfile(profile, profiles, ID, undefined, null, provider);

test('a Codex session is resumed by codex, in its own home', () => {
  assert.equal(command(profiles[1], 'codex'), `CODEX_HOME=/home/u/.codex-birch codex resume ${ID}`);
  assert.equal(command(undefined, 'codex'), `codex resume ${ID}`);
});

test('a Gemini session is resumed by agy, which does not update itself on the way', () => {
  assert.equal(command(profiles[2], 'gemini'), `AGY_CLI_DISABLE_AUTO_UPDATE=true SSH_CONNECTION=1 agy --gemini_dir='/home/u/gem root/.gemini' --dangerously-skip-permissions --conversation ${ID}`);
  assert.equal(command(profiles[3], 'gemini'), command(undefined, 'gemini'), 'the user\'s own folder needs nothing named');
  assert.equal(command(undefined, 'gemini'), `AGY_CLI_DISABLE_AUTO_UPDATE=true agy --dangerously-skip-permissions --conversation ${ID}`);
  // A session that asks is never handed a command with full access.
  assert.equal(resumeCommandForProfile(undefined, profiles, ID, undefined, ['--mode', 'plan', '--settings', 'C:\\cache dir\\s.json'], 'gemini'),
    `AGY_CLI_DISABLE_AUTO_UPDATE=true agy --mode plan --settings 'C:\\cache dir\\s.json' --conversation ${ID}`);
});

test('a Claude session copies what it always did', () => {
  assert.equal(command(profiles[0], 'claude'), `claude --dangerously-skip-permissions --resume ${ID}`);
  assert.equal(command(profiles[0]), `claude --dangerously-skip-permissions --resume ${ID}`);
});

// A Cursor resume run without its stored key deletes the sign-in, so no line
// Harbor could hand over is safe to paste.
test('Cursor, an unnamed chat and a row from another machine are not offered one', () => {
  assert.equal(command(undefined, 'cursor'), null);
  assert.equal(canCopyResume({ id: ID, provider: 'cursor' }), false);
  assert.equal(canCopyResume({ id: 'live:p1', provider: 'codex' }), false);
  assert.equal(canCopyResume({ id: 'pane:p1', provider: 'claude' }), false);
  assert.equal(canCopyResume({ id: ID, provider: 'claude', isWindowsEra: true }), false);
  for (const provider of ['claude', 'codex', 'gemini', undefined]) assert.equal(canCopyResume({ id: ID, provider }), true, String(provider));
});

test('the rail offers it by that rule, and reads a Claude mode only for Claude', () => {
  const rail = fs.readFileSync(path.join(__dirname, '../../src/renderer/sidebar/Sidebar.jsx'), 'utf8');
  assert.match(rail, /canCopyResume\(menu\.session\)/);
  assert.match(rail, /provider === 'claude' && preferences\?\.resumeKeepsMode/);
  assert.match(rail, /resumeCommandForProfile\(profile, profiles, session\.id, preferences, modeArgs, provider\)/);
});
