'use strict';
// scripts/install-ask-hook.js --gemini: one entry of ours in the account's hooks.json, and nothing else touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { realTmpDir } = require('../support/real-tmpdir.js');

const SCRIPT = path.resolve(__dirname, '../../scripts/install-ask-hook.js');
function setup(t) {
  const root = fs.mkdtempSync(path.join(realTmpDir(), 'hb-gemini-hook-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, '.gemini', 'config', 'hooks.json');
  fs.mkdirSync(path.join(root, '.gemini'));
  const run = (...more) => spawnSync(process.execPath, [SCRIPT, '--gemini', root, ...more], { encoding: 'utf8', windowsHide: true, env: { ...process.env, HARBOR_HOOK_DIR: path.join(root, 'h'), USERPROFILE: path.join(root, 'nobody'), HOME: path.join(root, 'nobody') } });
  return { root, file, run, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

test('it adds one entry, twice is the same as once, and --remove takes only ours', (t) => {
  const { file, run, read } = setup(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mine = { PreToolUse: [{ matcher: 'run_command', hooks: [{ command: './check.sh' }] }] };
  fs.writeFileSync(file, JSON.stringify({ 'my-gate': mine }));
  assert.equal(run().status, 0);
  const once = read();
  assert.deepEqual(once['my-gate'], mine);
  assert.equal(once.harbor.Stop[0].command, once.harbor.PreToolUse[0].hooks[0].command);
  assert.equal(once.harbor.PreToolUse[0].matcher, '^ask_question$');
  assert.equal(once.harbor.PreToolUse[0].hooks[0].timeout, 43200);
  assert.equal(run().status, 0);
  assert.deepEqual(read(), once);
  assert.equal(run('--remove').status, 0);
  assert.deepEqual(read(), { 'my-gate': mine });
});

test('a hooks file it cannot read is reported and left as it was', (t) => {
  const { file, run } = setup(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const text of ['{ "a": ', '[]']) {
    fs.writeFileSync(file, text);
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Nothing was changed/);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
});

test('on Windows the entry names a path cmd can start, and that file runs the hook', { skip: process.platform !== 'win32' }, (t) => {
  const { run, read } = setup(t);
  assert.equal(run().status, 0);
  const { command } = read().harbor.PreToolUse[0].hooks[0];
  assert.match(command, /^\S+\.cmd$/);
  const ran = spawnSync('cmd.exe', ['/c', command], { input: '{}', encoding: 'utf8', windowsHide: true, env: { ...process.env, HARBOR_ASK_DIR: path.join(path.dirname(command), 'asks') } });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, '');
});

test('it refuses a folder that is no account and an entry that is not ours, takes --gemini=<folder>, and removes nothing from nothing', (t) => {
  const { root, file, run, read } = setup(t);
  const start = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, HARBOR_HOOK_DIR: path.join(root, 'h'), USERPROFILE: path.join(root, 'nobody'), HOME: path.join(root, 'nobody') } });
  const typo = path.join(root, 'typo');
  assert.equal(start('--gemini', typo).status, 1);
  assert.equal(fs.existsSync(typo), false);
  assert.equal(run('--remove').status, 0);
  assert.equal(fs.existsSync(file), false);
  // A word it does not know changes nothing, here or in Claude's settings.
  const settings = path.join(root, 'settings.json');
  fs.writeFileSync(settings, '{}');
  for (const args of [[`--gemini=${root}`], ['--gemini', root, '--typo'], ['--gemni', root], ['--gemini', root, 'more'], ['--gemini', ''], [root, '--settings', settings], ['--settings', '']]) assert.equal(start(...args).status, 1, args.join(' '));
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{}');
  assert.equal(start('--remove', '--gemini', root).status, 0);
  assert.equal(run().status, 0);
  const mixed = read();
  mixed.harbor.Stop = [{ command: './boat.sh' }];
  fs.writeFileSync(file, JSON.stringify(mixed));
  assert.equal(run('--remove').status, 1);
  assert.deepEqual(read(), mixed, 'a hook somebody added to our entry stays');
  const near = { harbor: { PreToolUse: [{ matcher: 'run_command', hooks: [{ command: './my-gemini-ask-hook.cmd' }] }] } };
  fs.writeFileSync(file, JSON.stringify(near));
  assert.equal(run('--remove').status, 1);
  assert.deepEqual(read(), near, 'a name that is nearly ours is not ours');
  fs.rmSync(file);
  if (process.platform === 'win32') {
    const wrapper = path.join(root, 'h', 'gemini-ask-hook.cmd');
    assert.match(fs.readFileSync(wrapper, 'utf8'), /harbor-ask-hook/);
    fs.writeFileSync(wrapper, 'echo mine');
    assert.equal(run().status, 1);
    assert.equal(fs.readFileSync(wrapper, 'utf8'), 'echo mine');
    assert.equal(fs.existsSync(file), false);
  }
  const theirs = { harbor: { Stop: [{ command: './boat.sh' }] } };
  fs.writeFileSync(file, JSON.stringify(theirs));
  for (const args of [[], ['--remove']]) assert.equal(run(...args).status, 1);
  assert.deepEqual(read(), theirs);
});

test('a Stop hook writes only the outcome for the launch and returns no decision', t => {
  const { root } = setup(t);
  const id = 'deaf0000-deaf-4111-bbbb-000000000001';
  const record = { hookEventName: 'Stop', conversationId: id, terminationReason: 'ERROR', error: 'No room', fullyIdle: false, lastUserInput: 'ignored' };
  const ran = spawnSync(process.execPath, [path.resolve(__dirname, '../../../bin/harbor-ask-hook')], {
    input: JSON.stringify(record), encoding: 'utf8', windowsHide: true, timeout: 5000,
    env: { ...process.env, HARBOR_CONTEXT_DIR: root, HARBOR_LAUNCH_MS: '123' },
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, '');
  const stop = JSON.parse(fs.readFileSync(path.join(root, 'gemini-stop-' + id + '.json')));
  assert.deepEqual([stop.id, stop.launchMs, stop.error, stop.fullyIdle], [id, 123, 'No room', false]);
  assert.equal('lastUserInput' in stop, false);
});
