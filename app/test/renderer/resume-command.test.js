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

test('Gemini runs the Harbor launcher here, quoting the working folder and home for each shell', () => {
  const copy = opts => resumeCommandForProfile(profiles[2], profiles, ID, undefined, opts, 'gemini');
  assert.equal(copy(null), null);
  assert.equal(canCopyResume({ id: ID, provider: 'gemini' }), false);
  const opts = { cwd: "/work/o'ne", invocation: { command: '/app root/bin/ai', args: [], env: {} }, configHome: '/home/u/gem root' };
  assert.match(copy({ ...opts, platform: 'win32' }), /-LiteralPath '\/work\/o''ne'.*& '\/app root\/bin\/ai' --here .* --home '\/home\/u\/gem root'/);
  assert.match(copy(opts), /cd .* && '.*bin\/ai' --here --provider gemini --resume-id .* --home '/);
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
  for (const provider of ['claude', 'codex', 'gemini', undefined]) assert.equal(canCopyResume({ id: ID, provider, cwd: '/work' }), true, String(provider));
});

test('the rail offers it by that rule, and reads a Claude mode only for Claude', () => {
  const rail = fs.readFileSync(path.join(__dirname, '../../src/renderer/sidebar/Sidebar.jsx'), 'utf8');
  assert.match(rail, /canCopyResume\(menu\.session\)/);
  assert.match(rail, /provider === 'claude' && preferences\?\.resumeKeepsMode/);
  assert.match(rail, /resumeCommandForProfile\(profile, profiles, session\.id, preferences, modeArgs, provider\)/);
});

test('Gemini row offers archive alone, never Claude transcript deletion', () => {
  const { canDeleteTranscript } = require('../../src/renderer/profiles.cjs');
  assert.equal(canDeleteTranscript({ provider: 'gemini' }), false);
  assert.equal(canDeleteTranscript({ provider: 'claude' }), true);
});

test('package names every program in the session picker', () => {
  const { description } = require('../../package.json');
  for (const name of ['Claude Code', 'Codex', 'Cursor', 'Gemini']) assert.ok(description.includes(name), name);
});

test('a packaged Gemini command uses the bundled interpreter without node on PATH', () => {
  const { scriptInvocation } = require('../../src/main/script-exec.js');
  for (const platform of ['win32', 'darwin']) {
    const launcher = '/app root/bin/ai';
    const invocation = scriptInvocation(launcher, [], { platform, electron: true, execPath: "/app root/Harbor's runtime" });
    const line = resumeCommandForProfile(null, [], ID, undefined, { platform, cwd: '/work', invocation }, 'gemini');
    assert.match(line, /Harbor.*runtime.*bin\/ai/);
    assert.match(line, /ELECTRON_RUN_AS_NODE/);
    assert.doesNotMatch(line, /\bnode\b/);
    if (platform === 'win32') assert.match(line, /finally/);
  }
});
