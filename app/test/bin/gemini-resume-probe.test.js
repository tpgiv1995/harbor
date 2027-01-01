'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { realTmpDir } = require('../support/real-tmpdir.js');

function reopen(t, replies, { here = true, held = false, wrapped = false, socket } = {}) {
  const root = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-reopen-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const home = path.join(root, 'R&D');
  fs.mkdirSync(home);
  const bin = path.join(root, 'fake.exe');
  fs.writeFileSync(bin, '', { mode: 0o755 });
  const shim = path.join(root, 'fake.cmd');
  fs.writeFileSync(shim, '"%dp0%\\fake.exe" %*');
  const config = path.join(root, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ paths: { cacheDir: root } }));
  const fake = path.join(root, 'inject.cjs');
  fs.writeFileSync(fake, `
    const { SessionClient } = require(${JSON.stringify(require.resolve('../../src/daemon/client.js'))});
    let reads = 0;
    SessionClient.prototype.request = async op => {
      if (op !== 'list') throw Error('unexpected ' + op);
      if ('${held}' === 'unreachable') { console.log('daemon'); throw Error('unreachable'); }
      return { sessions: ++reads === 2 && ${held === true} ? [{ agent_session: '${id}', argv: ['fake.exe'], pid: process.pid }] : [] };
    };
    const replies = ${JSON.stringify(replies)};
    require('node:child_process').spawnSync = (file, args, options) => {
      if (file !== ${JSON.stringify(bin)} || !options.windowsHide) throw Error('unexpected executable or visible window');
      if (args.includes('--version')) return { status: 0, stdout: '1.6.7' };
      if (!args.includes('conversations')) { console.log('launched'); return { status: 0 }; }
      if (args[0] !== ${JSON.stringify('--gemini_dir=' + path.join(home, '.gemini'))} || !options.env.SSH_CONNECTION) throw Error('wrong account');
      console.log('probe');
      return replies.shift() || { status: 99 };
    };
  `);
  return spawnSync(process.execPath, ['--require', fake, path.resolve(__dirname, '../../../bin/ai'),
    '--provider', 'gemini', '--home', home, '--resume-id', id, ...(here ? ['--here'] : [])], {
    cwd: root, windowsHide: true, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, USERPROFILE: root, HOME: root, HARBOR_AI_DRY_RUN: '0', HARBOR_CONFIG_FILE: config,
      HARBOR_SESSIOND_DIR: root, HARBOR_SESSIOND_SOCKET: socket || root, HARBOR_CONTEXT_DIR: root,
      HARBOR_AGY_BIN: wrapped && process.platform === 'win32' ? shim : bin },
  });
}

const empty = { status: 0, stdout: '' };
const timeout = { status: null, error: { code: 'ETIMEDOUT' } };
test('a failed Gemini list retries once and explains the refusal in the terminal and app', t => {
  for (const here of [true, false]) {
    const run = reopen(t, [timeout, { status: 1 }], { here });
    assert.match(run.stderr, /could not check.*try again/i);
    assert.deepEqual(run.stdout.trim().split(/\s+/), ['probe', 'probe']);
    assert.equal(run.status, 1);
  }
});

test('one list suffices on success and an empty retry is a valid answer', t => {
  for (const replies of [[empty], [timeout, empty]]) {
    const run = reopen(t, replies, { wrapped: true });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.stdout.trim().split(/\s+/), [...replies.map(() => 'probe'), 'launched']);
  }
});

test('a copied resume rechecks the Harbor owner under the start lock', t => {
  const run = reopen(t, [empty], { held: true });
  assert.equal(run.status, 1);
  assert.doesNotMatch(run.stdout, /launched/);
  assert.match(run.stderr, /already|open|live/i);
});

test('an unreachable Harbor owner check retries once and gives a next step', t => {
  const run = reopen(t, [empty], { held: 'unreachable' });
  assert.deepEqual(run.stdout.trim().split(/\s+/), ['daemon', 'daemon']);
  assert.match(run.stderr, /check.*try again/i);
});

test('a successful retry that reports an active owner still refuses the resume', t => {
  const run = reopen(t, [timeout, { status: 0, stdout: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa a b c d active title' }]);
  assert.match(run.stderr, /running elsewhere/);
  assert.deepEqual(run.stdout.trim().split(/\s+/), ['probe', 'probe']);
});

test('a second resume never waits for an entire terminal session', async t => {
  const { withLock } = require('../../src/shared/os-lock.cjs');
  const socket = 'test-' + process.pid;
  await withLock('harbor-session-start:' + socket + ':aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', () => {
    const run = reopen(t, [empty], { socket });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /terminal.*try again/i);
    assert.equal(run.stdout, '');
  });
});
