'use strict';

// A DAEMON START OR HANDOVER MUST NEVER LAND INSIDE THE CALLING SESSION'S JOB
// (2026-11-22).
//
// At 02:15Z an agent session ran `harbor-sessiond handover`; the new daemon was
// a descendant of that session's process, so it sat in that session's Windows
// job. At 05:37Z the session was ended, the keeper terminated its job
// (keeper.js terminateJob), and the daemon plus six panes went with it.
// libuv's `detached: true` does not break away from a job (no
// CREATE_BREAKAWAY_FROM_JOB, and the session job grants no breakaway anyway),
// so the CLI starts the watcher through a launcher whose parent is not the
// caller (src/daemon/launch-outside-job.js).
//
// The spec builds a real job, puts a caller process in it, makes that caller
// run `harbor-sessiond start` (the one function start, handover and recover
// all call) against a RELOCATED temp store, and asks Windows whether the
// started watcher and daemon are in that job. Windows-only; never touches the
// real daemon's store.

const { afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { CLI, guiNodeExec, alive, sleep, freshStore } = require('../support/selfheal-harness.js');
const { resolveJobPolicy, createSessionJob, assignPid, queryJob, terminateJob, closeJob } = require('../../src/daemon/win-job.js');

const winTest = (name, opts, fn) => test(name, { ...opts, skip: process.platform !== 'win32' && 'Windows Job Objects are win32-only' }, fn);

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
});

function isInJob(pid, job) {
  const koffi = require('../../src/daemon/node_modules/koffi');
  const kernel32 = koffi.load('kernel32.dll');
  const OpenProcess = kernel32.func('void* OpenProcess(uint32, int, uint32)');
  const IsProcessInJob = kernel32.func('int IsProcessInJob(void*, void*, _Out_ int*)');
  const CloseHandle = kernel32.func('int CloseHandle(void*)');
  const handle = OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  assert.ok(handle, `could not open pid ${pid}`);
  try {
    const result = [0];
    assert.ok(IsProcessInJob(handle, job.handle, result), 'IsProcessInJob failed');
    return result[0] !== 0;
  } finally { CloseHandle(handle); }
}

// The caller: a process already inside `job` that runs the CLI start and prints
// its verdict. It waits for a line on stdin so the assignment lands first.
function runCallerInJob(job, env) {
  const script = `
    const { execFileSync } = require('node:child_process');
    process.stdin.once('data', () => {
      const out = execFileSync(process.execPath, [process.argv[1], 'start', '--json'], { env: process.env, encoding: 'utf8', timeout: 60000, windowsHide: true });
      process.stdout.write(out);
      process.exit(0);
    });
  `;
  const caller = spawn(guiNodeExec, ['-e', script, CLI], { windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'] });
  cleanups.push(async () => { try { process.kill(caller.pid, 'SIGKILL'); } catch {} });
  assignPid(job, caller.pid);
  let stdout = '';
  let stderr = '';
  caller.stdout.on('data', (chunk) => { stdout += chunk; });
  caller.stderr.on('data', (chunk) => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    caller.once('error', reject);
    caller.once('exit', (code) => (code === 0 ? resolve(stdout) : reject(new Error(`caller exited ${code}: ${stderr}\n${stdout}`))));
  });
  caller.stdin.write('go\n');
  return done;
}

winTest('a daemon started from a process inside a Windows job is not in that job', { timeout: 90000 }, async () => {
  const fixture = freshStore('hbr-outside-job-');
  cleanups.push(async () => { await sleep(100); try { fs.rmSync(fixture.store, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {} });

  const job = createSessionJob('caller', resolveJobPolicy({
    ...process.env,
    HARBOR_SESSIOND_DIR: path.join(fixture.store, 'job-policy'),
    HARBOR_SESSIOND_JOB_NAMESPACE: `outside-${process.pid}-${Date.now()}`,
  }));
  assert.ok(job, 'the test job must exist');
  cleanups.push(async () => { try { terminateJob(job); } catch {} closeJob(job); });

  const env = {
    ...process.env,
    HARBOR_SESSIOND_DIR: fixture.store,
    HARBOR_SESSIOND_SOCKET: fixture.socket,
    HARBOR_SESSIOND_READY_TIMEOUT_MS: '30000',
    HARBOR_SESSIOND_RESPAWN_MAX: '0', // a respawned daemon would leak past teardown
    HARBOR_SESSIOND_RSS_INTERVAL_MS: '0',
  };
  const verdict = JSON.parse(await runCallerInJob(job, env));
  assert.equal(verdict.started, true, `the daemon must start: ${JSON.stringify(verdict)}`);
  assert.ok(verdict.pid > 1 && verdict.watcherPid > 1, 'start identifies the daemon and its watcher');
  cleanups.push(async () => {
    for (const pid of [verdict.pid, verdict.watcherPid]) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  });
  assert.ok(alive(verdict.pid) && alive(verdict.watcherPid), 'daemon and watcher are running');

  // The launch spec holds the daemon's environment: the trampoline deletes it at
  // once and the launcher removes its result file, so none is left in the store.
  const leftovers = fs.readdirSync(fixture.store).filter((name) => /^launch-.*\.json/.test(name));
  assert.deepEqual(leftovers, [], 'no launch spec or result file is left in the store directory');

  const members = queryJob(job).pids;
  assert.equal(isInJob(verdict.pid, job), false, `daemon ${verdict.pid} must not be in the caller's job (members: ${members})`);
  assert.equal(isInJob(verdict.watcherPid, job), false, `watcher ${verdict.watcherPid} must not be in the caller's job (members: ${members})`);
  assert.ok(!members.includes(verdict.pid) && !members.includes(verdict.watcherPid), 'neither is listed among the job members');

  // The proof that matters: ending the caller's whole job leaves the daemon serving.
  terminateJob(job);
  await sleep(1500);
  assert.ok(alive(verdict.pid), 'the daemon survives the end of the calling session\'s job');
});

const { startDetachedOutsideJob } = require('../../src/daemon/launch-outside-job.js');

function quickOptions() {
  const store = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'hbr-launch-unit-'));
  cleanups.push(async () => { await sleep(200); try { fs.rmSync(store, { recursive: true, force: true }); } catch {} });
  return { execPath: process.execPath, args: ['-e', 'setTimeout(()=>{},200)'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, logPath: path.join(store, 'x.log'), scratchDir: store };
}

winTest('a caller in no job keeps the direct detached start and never touches WMI', { timeout: 30000 }, async () => {
  let wmiCalls = 0;
  const result = await startDetachedOutsideJob(quickOptions(), { inJob: () => false, wmi: async () => { wmiCalls += 1; return { failed: 'unused' }; } });
  assert.equal(result.via, 'direct');
  assert.equal(wmiCalls, 0);
});

winTest('when WMI refuses, a caller in a job still gets a daemon (direct start, said on stderr)', { timeout: 30000 }, async () => {
  const written = [];
  const realWrite = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => { written.push(String(chunk)); return true; };
  let result;
  try { result = await startDetachedOutsideJob(quickOptions(), { inJob: () => true, wmi: async () => ({ failed: 'WMI is off' }) }); }
  finally { process.stderr.write = realWrite; }
  assert.equal(result.via, 'direct');
  assert.equal(result.inCallersJob, true, 'and says that it ends with its caller');
  assert.ok(result.pid > 1);
  assert.match(written.join(''), /could not start outside the caller's Windows job \(WMI is off\)/);
});

winTest('one refusal is tried again before the direct start', { timeout: 30000 }, async () => {
  const answers = [{ failed: 'busy' }, { pid: 7, via: 'wmi', outsideJob: true }];
  assert.deepEqual(await startDetachedOutsideJob(quickOptions(), { inJob: () => true, wmi: async () => answers.shift() }), { pid: 7, via: 'wmi', outsideJob: true });
});

winTest('what must not end with its caller starts outside the job or not at all', { timeout: 30000 }, async () => {
  for (const inJob of [() => true, () => null]) {
    const result = await startDetachedOutsideJob(quickOptions(), { inJob, wmi: async () => ({ failed: 'WMI is off' }), orNothing: true });
    assert.deepEqual(result, { failed: 'WMI is off' });
  }
  assert.equal((await startDetachedOutsideJob(quickOptions(), { inJob: () => false, orNothing: true })).via, 'direct');
});
