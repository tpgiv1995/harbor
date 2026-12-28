'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { folderFacts, parseStatus } = require('../../src/main/providers/folder-facts.js');
const { realTmpDir } = require('../support/real-tmpdir.js');

const root = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-folder-facts-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

// This machine's own git settings and hooks stay out of the throwaway repositories.
const emptyConfig = path.join(root, 'gitconfig');
fs.writeFileSync(emptyConfig, '');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete process.env[name];

const folder = (name) => { const dir = path.join(root, name); fs.mkdirSync(dir, { recursive: true }); return dir; };
function describeRepo(head, status) {
  return folderFacts(root, { run: async (args) => args.includes('status')
    ? { code: 0, stdout: status, stderr: '' }
    : { code: head === null ? 1 : 0, stdout: head, stderr: '' } });
}

test('a folder that is not there, and a file where a folder was meant', async () => {
  const gone = await folderFacts(path.join(root, 'nothing', 'here'));
  assert.equal(gone.exists, false);
  assert.equal(gone.notFolder, false);
  assert.equal(gone.repo, null);
  const file = await folderFacts(emptyConfig);
  assert.equal(file.exists, false);
  assert.equal(file.notFolder, true);
  const none = await folderFacts(null);
  assert.equal(none.exists, null);
});

test('a folder that cannot be looked at is unknown, not missing', async () => {
  const facts = await folderFacts(root, { stat: async () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); } });
  assert.equal(facts.exists, null);
  assert.equal(facts.problem, 'unreadable');
});

test('a plain folder is not a repository, and nothing is counted', async () => {
  const facts = await folderFacts(folder('plain'));
  assert.equal(facts.exists, true);
  assert.equal(facts.repo, false);
  assert.equal(facts.changed, null);
  assert.equal(facts.problem, null);
});

test('clean, changed, renamed, untracked and detached states from porcelain v2', async () => {
  const clean = await describeRepo('main', '');
  assert.deepEqual([clean.repo, clean.branch, clean.changed, clean.upstream], [true, 'main', 0, null]);
  const dirty = await describeRepo('topic', '# branch.upstream origin/topic\n# branch.ab +2 -0\n1 M. x\n2 R. y\n? new/file\n');
  assert.deepEqual([dirty.changed, dirty.upstream, dirty.ahead], [3, 'origin/topic', 2]);
  const detached = await describeRepo(null, '');
  assert.deepEqual([detached.detached, detached.branch], [true, null]);
});

test('an inherited Git directory never redirects status', async () => {
  await folderFacts(root, { env: { GIT_DIR: 'somewhere' }, run: async (_, { env }) => {
    assert.equal(env.GIT_DIR, undefined);
    return { code: 0, stdout: 'main' };
  } });
});

test('git is told the folder and is not started in it, hidden locks and fsmonitor off', async () => {
  const calls = [];
  const dir = folder('watched');
  await folderFacts(dir, { run: async (args, options) => { calls.push({ args, options }); return { code: 0, stdout: 'main\n', stderr: '' }; } });
  assert.equal(calls.length, 2);
  for (const { args, options } of calls) {
    assert.deepEqual(args.slice(0, 4), ['-C', dir, '-c', 'core.fsmonitor=false']);
    assert.equal(options.cwd, undefined);
    assert.equal(options.env.GIT_OPTIONAL_LOCKS, '0');
    assert.ok(!args.includes('fetch'));
  }
});

test('past the time limit it answers what it already knows', async () => {
  const dir = folder('slow');
  const never = new Promise(() => {});
  const started = Date.now();
  const facts = await folderFacts(dir, {
    timeoutMs: 300,
    run: (args) => (args.includes('symbolic-ref') ? Promise.resolve({ code: 0, stdout: 'main\n', stderr: '' }) : never),
  });
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual([facts.exists, facts.repo, facts.branch, facts.changed, facts.timedOut], [true, true, 'main', null, true]);
  const blind = await folderFacts(dir, { timeoutMs: 100, run: () => never });
  assert.deepEqual([blind.exists, blind.repo, blind.timedOut], [true, null, true]);
});

test('no git, a folder git does not trust, and a status that fails are each said, not guessed', async () => {
  const dir = folder('broken');
  const answer = (result) => folderFacts(dir, { run: async () => result });
  const missing = await answer({ code: null, stdout: '', stderr: '', error: { code: 'ENOENT' } });
  assert.deepEqual([missing.repo, missing.problem], [null, 'no-git']);
  const refused = await answer({ code: 128, stdout: '', stderr: 'fatal: detected dubious ownership in repository' });
  assert.deepEqual([refused.repo, refused.problem], [null, 'refused']);
  const facts = await folderFacts(dir, {
    run: async (args) => (args.includes('status') ? { code: 128, stdout: '', stderr: 'fatal: must be run in a work tree' } : { code: 0, stdout: 'main\n', stderr: '' }),
  });
  assert.deepEqual([facts.repo, facts.changed, facts.problem], [true, null, 'git-failed']);
});

test('a status cut short counts only whole lines and says there are more', async () => {
  assert.equal(parseStatus('? a\n? b\n? cu', true).changed, 2);
  assert.equal(parseStatus('? a\n? b\n', false).changed, 2);
  const facts = await folderFacts(root, {
    run: async (args) => (args.includes('status') ? { code: 0, stdout: '? a\n? b', stderr: '', truncated: true } : { code: 0, stdout: 'main\n', stderr: '' }),
  });
  assert.deepEqual([facts.changed, facts.changedMore], [1, true]);
});
