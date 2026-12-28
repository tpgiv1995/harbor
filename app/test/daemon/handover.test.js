'use strict';

// ZERO-DROP DAEMON HANDOVER, BOTH LANES (2026-08-30, r2-selfheal item 3).
//
// Keepers are detached, independently listening pipe servers holding the ptys;
// the daemon is only the control plane. These specs prove that replacing the
// daemon, through the WEDGE lane (daemon-watch kills its unresponsive child
// and respawns) and through the DELIBERATE lane (harbor-sessiond handover asks
// the incumbent to yield), keeps every keeper pid and pty pid alive and the
// session drivable through the successor. The two-sided half proves the wedge
// itself: with no supervisor watching, a wedged daemon accepts connections and
// answers nothing, forever, and nothing at the daemon layer recovers.
//
// The wedge is induced deterministically via the daemon's test-wedge seam
// (HARBOR_SESSIOND_TEST_WEDGE=1 plus the verb): connections still accept,
// requests never answer, which is a real wedge's observable shape from every
// prober's seat.

const { afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const {
  DAEMON, CLI, guiNodeExec,
  sleep, alive, waitUntil, waitGone, canConnect, healthPid,
  freshStore, readLog, waitForLog, chainEnv, startChain, spawnShellSession, driveMarker, requestVerb,
} = require('../support/selfheal-harness.js');

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
});

test('zero-drop wedge handover: the supervisor kills a wedged daemon and its successor serves the same keeper and pty pids', { timeout: 120000 }, async () => {
  const fixture = freshStore('hbr-handover-wedge-');
  const env = chainEnv(fixture);
  const { watcher, daemonPid: oldPid } = await startChain(fixture, env, cleanups);
  cleanups.push(async () => { try { process.kill(oldPid, 'SIGKILL'); } catch {} });

  const session = await spawnShellSession(fixture, cleanups, fixture.store);
  assert.ok(alive(session.keeperPid), 'keeper must be running before the wedge');
  assert.ok(alive(session.pid), 'pty child must be running before the wedge');
  await driveMarker(fixture, session.id, 'MARKER_BEFORE_WEDGE');

  // Wedge the daemon: it acknowledges, then drops every record on the floor.
  assert.deepEqual(await requestVerb(fixture, 'test-wedge'), { wedging: true });

  // The supervisor trips on consecutive failed real requests, SIGKILLs its
  // child, waits for the pipe to release, and respawns. The successor's
  // startup reconcile asks every keeper a real question and touches none that
  // answer: same keeper, same pty.
  const newPid = await waitUntil(async () => {
    const pid = await healthPid(fixture.socket, 1500);
    return pid && pid !== oldPid ? pid : null;
  }, 'a successor daemon never became healthy', 45000);
  cleanups.push(async () => { try { process.kill(newPid, 'SIGKILL'); } catch {} });
  assert.notEqual(newPid, oldPid, 'the successor is a new process');
  assert.ok(!alive(oldPid), 'the wedged daemon is dead');

  const state = JSON.parse(fs.readFileSync(path.join(fixture.store, 'sessions', `${session.id}.json`), 'utf8'));
  assert.equal(state.keeper_pid, session.keeperPid, 'keeper pid unchanged across the heal');
  assert.equal(state.pid, session.pid, 'pty pid unchanged across the heal');
  assert.equal(state.exit, null, 'the successor reconcile left the live session untouched');
  assert.ok(alive(session.keeperPid) && alive(session.pid), 'keeper and pty survived the heal');

  // Drivable THROUGH the successor: input in, marker back on the screen.
  await driveMarker(fixture, session.id, 'MARKER_AFTER_HEAL');

  // The successor reacquired the session's Windows job on its reconcile path
  // (openSessionJob by name; the store names its own job namespace).
  const health = await requestVerb(fixture, 'health');
  if (process.platform === 'win32') {
    assert.equal(health.jobs?.enabled, true, 'jobs are on for the namespaced test store');
    assert.equal(health.jobs.sessions, 1, 'successor reacquired the session job on reconcile');
  }

  // Honest lines: the trip, the third exit kind, the successor confirmation
  // (which lands on the watcher's next probe tick, so it is awaited).
  const log = await waitForLog(fixture, /successor pid=\d+ healthy after \d+ms/);
  assert.match(log, /wedge: daemon pid=\d+ failed 2 consecutive health probes; killing it/);
  assert.match(log, new RegExp(`daemon exit pid=${oldPid} .*kind=wedge`));

  // Orderly teardown (also proves the never-respawn-on-clean contract end to
  // end): terminate the session through the daemon, stop the daemon with the
  // shutdown VERB, and the watcher retires on kind=clean.
  await requestVerb(fixture, 'terminate', { id: session.id, signal: 'SIGKILL' }, 8000);
  await waitUntil(async () => {
    try { return !(await requestVerb(fixture, 'process', { id: session.id }, 5000)).running; }
    catch { return true; }
  }, 'session never terminated', 10000);
  await requestVerb(fixture, 'shutdown');
  assert.ok(await waitGone(watcher.pid, 10000), 'the watcher exits after a clean daemon stop');
});

test('two-sided: with no supervisor, the wedge persists and nothing at the daemon layer recovers', { timeout: 60000 }, async () => {
  const fixture = freshStore('hbr-handover-nowatch-');
  const env = chainEnv(fixture);
  // The daemon is spawned DIRECTLY: no daemon-watch, no healer.
  const daemon = spawn(guiNodeExec, [DAEMON], { windowsHide: true, env, stdio: 'ignore' });
  cleanups.push(async () => {
    try { daemon.kill('SIGKILL'); } catch {}
    fs.rmSync(fixture.store, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const pid = await waitUntil(() => healthPid(fixture.socket), 'daemon never became healthy', 20000);

  assert.deepEqual(await requestVerb(fixture, 'test-wedge'), { wedging: true });

  // Longer than the supervised trip-plus-heal took in the flagship spec:
  // probes keep completing and failing, connections keep accepting, the same
  // process keeps holding the pipe. Nothing recovers.
  const observedUntil = Date.now() + 4000;
  let failedProbes = 0;
  while (Date.now() < observedUntil) {
    assert.equal(await healthPid(fixture.socket, 700), null, 'a wedged daemon must not answer health');
    failedProbes += 1;
    assert.equal(await canConnect(fixture.socket), true, 'a wedged daemon still accepts connections');
  }
  assert.ok(failedProbes >= 3, `expected several completed-and-failed probes, saw ${failedProbes}`);
  assert.ok(alive(daemon.pid), 'the wedged daemon is still the pipe owner: no healer, no recovery');
  assert.equal(daemon.pid, pid, 'no successor ever took over');
});

test('deliberate handover: the incumbent yields, the successor serves the same sessions with zero pid churn', { timeout: 120000 }, async () => {
  const fixture = freshStore('hbr-handover-yield-');
  const env = chainEnv(fixture);
  const { watcher, daemonPid: oldPid } = await startChain(fixture, env, cleanups);
  cleanups.push(async () => {
    // The successor daemon is stopped through the CLI so ITS watcher retires
    // on kind=clean too; direct pid kills below are the fallback.
    spawnSync(guiNodeExec, [CLI, 'stop', '--json'], { env, encoding: 'utf8', timeout: 30000 });
    try { process.kill(oldPid, 'SIGKILL'); } catch {}
  });

  const session = await spawnShellSession(fixture, cleanups, fixture.store);
  await driveMarker(fixture, session.id, 'MARKER_BEFORE_YIELD');

  const result = spawnSync(guiNodeExec, [CLI, 'handover', '--json'], { env, encoding: 'utf8', timeout: 90000 });
  assert.equal(result.status, 0, `handover must succeed: ${result.stdout} ${result.stderr}`);
  const verdict = JSON.parse(result.stdout.trim().split('\n').pop());
  cleanups.push(async () => { if (verdict.newPid) { try { process.kill(verdict.newPid, 'SIGKILL'); } catch {} } });

  assert.equal(verdict.handover, true);
  assert.equal(verdict.identical, true, `pid maps must match: ${JSON.stringify(verdict.mismatches)}`);
  assert.equal(verdict.healthy, true);
  assert.equal(verdict.yielded, true, 'a modern incumbent yields; the shutdown fallback is only for legacy code');
  assert.equal(verdict.oldPid, oldPid);
  assert.ok(verdict.newPid && verdict.newPid !== oldPid, 'the successor is a new daemon process');
  assert.equal(verdict.sessions, 1);

  const state = JSON.parse(fs.readFileSync(path.join(fixture.store, 'sessions', `${session.id}.json`), 'utf8'));
  assert.equal(state.keeper_pid, session.keeperPid, 'keeper pid unchanged across the handover');
  assert.equal(state.pid, session.pid, 'pty pid unchanged across the handover');
  assert.ok(alive(session.keeperPid) && alive(session.pid), 'keeper and pty survived the handover');
  assert.ok(!alive(oldPid), 'the incumbent exited after yielding');
  assert.ok(await waitGone(watcher.pid, 10000), 'the incumbent watcher retired on kind=clean instead of respawning');

  await driveMarker(fixture, session.id, 'MARKER_AFTER_YIELD');
  const health = await requestVerb(fixture, 'health');
  assert.equal(health.pid, verdict.newPid, 'the successor answers the store');
  if (process.platform === 'win32') {
    assert.equal(health.jobs?.enabled, true, 'the CLI forwards the job namespace to the successor');
    assert.equal(health.jobs.sessions, 1, 'successor reacquired the session job on reconcile');
  }

  const log = readLog(fixture.log);
  assert.match(log, /yield: releasing .* and draining in-flight requests/);
  assert.match(log, new RegExp(`daemon exit pid=${oldPid} .*kind=clean`));
  assert.ok((log.match(/daemon listening /g) || []).length >= 2, 'the successor bound and logged it');
  assert.ok(!log.includes('reconciled'), 'a clean handover reconciles zero sessions');

  // Terminate the session through the successor BEFORE teardown deletes the
  // store (the ConPTY-cwd EPERM rule).
  await requestVerb(fixture, 'terminate', { id: session.id, signal: 'SIGKILL' }, 8000);
  await waitUntil(async () => {
    try { return !(await requestVerb(fixture, 'process', { id: session.id }, 5000)).running; }
    catch { return true; }
  }, 'session never terminated', 10000);
});

// The records in the store, by id: enough to see that nothing was replaced.
const identity = (fixture, id) => {
  const { pid, keeper_pid: keeperPid, exit } = JSON.parse(fs.readFileSync(path.join(fixture.store, 'sessions', `${id}.json`), 'utf8'));
  return { id, pid, keeperPid, exit: exit ?? null };
};
const stopSuccessor = (env) => async () => { spawnSync(guiNodeExec, [CLI, 'stop', '--json'], { env, encoding: 'utf8', timeout: 30000, windowsHide: true }); };

test('the command may disappear in the middle of the swap: a new daemon comes all the same', { timeout: 120000 }, async () => {
  const fixture = freshStore('hbr-handover-gone-');
  const env = chainEnv(fixture);
  const { daemonPid: oldPid } = await startChain(fixture, env, cleanups);
  cleanups.push(stopSuccessor(env));
  const session = await spawnShellSession(fixture, cleanups, fixture.store);
  const command = spawn(guiNodeExec, [CLI, 'handover', '--json'], { env, windowsHide: true, stdio: 'ignore' });
  await waitForLog(fixture, /yield: releasing/, 60000);
  command.kill('SIGKILL');
  assert.ok(await waitGone(command.pid, 5000));
  const newPid = await waitUntil(async () => { const pid = await healthPid(fixture.socket); return pid && pid !== oldPid ? pid : null; }, 'no new daemon came', 30000);
  assert.ok(!alive(oldPid));
  assert.deepEqual(identity(fixture, session.id), { ...session, exit: null });
  await driveMarker(fixture, session.id, 'MARKER_WITHOUT_THE_COMMAND');
  const answer = JSON.parse((await waitForLog(fixture, /^handover: .*$/m, 30000)).match(/^handover: (.*)$/m)[1]);
  assert.deepEqual([answer.handover, answer.newPid, answer.sessions, answer.mismatches], [true, newPid, 1, []]);
});

// A copy of the daemon's own files with one thing wrong in it.
const WRONG = {
  'ends at once': (root) => fs.writeFileSync(path.join(root, 'app/src/daemon/daemon.js'), "process.stderr.write('this daemon does not start\\n'); process.exit(7);\n"),
  'takes the pipe and never answers': (root) => change(root, 'daemon.js', "  if (record.verb === 'health') {", "  if (record.verb) return new Promise(() => {});\n  if (record.verb === 'health') {"),
  'is refused by the system after the launch': (root) => change(root, 'launch-outside-job.js', '    const child = spawn(execPath, args, {\n      detached: true,\n      env,\n      stdio: [\'ignore\', logFd, logFd],\n      // Without', '    const child = spawn(args.some((one) => /daemon-watch/.test(one)) ? `${execPath}-is-not-there` : execPath, args, {\n      detached: true,\n      env,\n      stdio: [\'ignore\', logFd, logFd],\n      // Without'),
  'cannot be launched': (root) => change(root, 'launch-outside-job.js', 'async function directSpawn({ execPath, args, env, logPath }) {', "async function directSpawn({ execPath, args, env, logPath }) {\n  if (args.some((one) => /daemon-watch/.test(one))) throw new Error('the log is held by another program');"),
};
function change(root, name, from, to) {
  const file = path.join(root, 'app/src/daemon', name);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.split(from).length, 2, `${name}: ${from}`);
  fs.writeFileSync(file, text.replace(from, () => to));
}
function brokenInstallation(cleanups, wrong) {
  const root = fs.mkdtempSync(path.join(require('../support/real-tmpdir.js').realTmpDir(), 'hbr-broken-'));
  const from = path.resolve(__dirname, '../..');
  fs.mkdirSync(path.join(root, 'bin'));
  fs.copyFileSync(CLI, path.join(root, 'bin/harbor-sessiond'));
  for (const dir of ['src/daemon', 'src/shared']) {
    fs.cpSync(path.join(from, dir), path.join(root, 'app', dir), { recursive: true, filter: (file) => path.basename(file) !== 'node_modules' });
  }
  fs.symlinkSync(path.join(from, 'src/daemon/node_modules'), path.join(root, 'app/src/daemon/node_modules'), 'junction');
  WRONG[wrong](root);
  cleanups.push(async () => {
    fs.rmSync(path.join(root, 'app/src/daemon/node_modules')); // the link, before anything recursive
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  return path.join(root, 'bin/harbor-sessiond');
}

// HARBOR_TEST_RUNNING_VERSION: the folder of the version that runs on this machine, as drive-swap-versions-win.js takes
// it. Then the way back is tried with that one, before a rollout.
const BACK = process.env.HARBOR_TEST_RUNNING_VERSION ? path.join(process.env.HARBOR_TEST_RUNNING_VERSION, 'bin', path.basename(CLI)) : CLI;
for (const wrong of Object.keys(WRONG)) {
  test(`a new daemon that ${wrong}: the older one named with --back serves again, and says so`, { timeout: 240000 }, async () => {
    const fixture = freshStore('hbr-handover-back-');
    // The watch interval of a real start, so that a mute daemon is not killed by its own watcher first.
    const env = chainEnv(fixture, { HARBOR_SESSIOND_READY_TIMEOUT_MS: '3000', HARBOR_SESSIOND_RECOVER_CONFIRM_MS: '1000', HARBOR_SESSIOND_RESPAWN_MAX: '0', HARBOR_SESSIOND_WATCH_INTERVAL_MS: '20000' });
    const { daemonPid: oldPid } = await startChain(fixture, env, cleanups);
    const broken = brokenInstallation(cleanups, wrong);
    cleanups.push(stopSuccessor(env));
    const session = await spawnShellSession(fixture, cleanups, fixture.store);
    // A character Windows prints as a control character, in a command line of a program that has nothing to do with it.
    const odd = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '▼ “odd”'], { windowsHide: true, stdio: 'ignore' });
    cleanups.push(async () => { odd.kill('SIGKILL'); });
    const result = spawnSync(guiNodeExec, [broken, 'handover', '--json', '--back', BACK], { env, encoding: 'utf8', timeout: 200000, windowsHide: true });
    const verdict = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.equal(result.status, 1, 'it did not do what it was asked');
    assert.deepEqual([verdict.handover, verdict.wentBack, verdict.healthy, verdict.identical, verdict.oldPid], [false, true, true, true, oldPid], JSON.stringify(verdict));
    assert.equal(await healthPid(fixture.socket), verdict.newPid);
    const owner = JSON.parse(fs.readFileSync(path.join(fixture.store, 'owner.json'), 'utf8'));
    assert.deepEqual([owner.pid, owner.watcher_pid], [verdict.newPid, verdict.watcherPid], 'the pids are those of the one that serves');
    assert.deepEqual(identity(fixture, session.id), { ...session, exit: null });
    await driveMarker(fixture, session.id, 'MARKER_ON_THE_OLD_ONE');
  });
}

test('a running session whose record cannot be read stops the swap before anything is touched', { timeout: 90000 }, async () => {
  const fixture = freshStore('hbr-handover-torn-');
  const env = chainEnv(fixture);
  const { daemonPid } = await startChain(fixture, env, cleanups);
  const session = await spawnShellSession(fixture, cleanups, fixture.store);
  const record = path.join(fixture.store, 'sessions', `${session.id}.json`);
  // Readable for the daemon at the start, torn when the swap reads it: the list it gives is its own.
  const { SessionClient } = require('../../src/daemon/client.js');
  const { listenAddress } = require('../../src/daemon/paths.js');
  const net = require('node:net');
  const { readRecords, writeRecord } = require('../../src/daemon/ndjson.js');
  const front = { ...fixture, socket: path.join(fixture.store, 'front.sock') };
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    readRecords(socket, async (request) => {
      if (request.verb === 'list') { writeRecord(socket, { type: 'response', request_id: request.request_id, ok: true, result: { sessions: [{ id: session.id }, { id: 'one-that-cannot-be-read' }] } }); return; }
      assert.notEqual(request.verb, 'yield');
      const client = new SessionClient({ socketPath: fixture.socket });
      const result = await client.request(request.verb, request.params);
      client.close();
      writeRecord(socket, { type: 'response', request_id: request.request_id, ok: true, result });
    }, () => {});
  });
  await new Promise((resolve) => server.listen(listenAddress(front.socket), resolve));
  cleanups.push(async () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); }));
  const child = spawn(guiNodeExec, [CLI, 'handover', '--json'], { env: { ...env, HARBOR_SESSIOND_SOCKET: front.socket }, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  const code = await new Promise((resolve) => child.once('exit', resolve));
  const verdict = JSON.parse(out.trim().split('\n').pop());
  assert.deepEqual([code, verdict.handover, verdict.missing], [1, false, ['one-that-cannot-be-read']], out);
  assert.equal(await healthPid(fixture.socket), daemonPid, 'the daemon that ran still runs');
  assert.ok(fs.existsSync(record));
});

test('a record nobody can read stops the swap only while its keeper runs', { timeout: 90000 }, async () => {
  const fixture = freshStore('hbr-handover-zeros-');
  const env = chainEnv(fixture);
  const { daemonPid } = await startChain(fixture, env, cleanups);
  cleanups.push(stopSuccessor(env));
  const session = await spawnShellSession(fixture, cleanups, fixture.store);
  const record = path.join(fixture.store, 'sessions', `${session.id}.json`);
  const good = fs.readFileSync(record);
  fs.writeFileSync(path.join(fixture.store, 'sessions', '00000000-0000-4000-8000-000000000000.json'), Buffer.alloc(700)); // of a session long gone
  fs.writeFileSync(record, Buffer.alloc(good.length));
  const run = () => spawnSync(guiNodeExec, [CLI, 'handover', '--json'], { env, encoding: 'utf8', timeout: 80000, windowsHide: true });
  let verdict;
  try { verdict = JSON.parse(run().stdout.trim().split('\n').pop()); } finally { fs.writeFileSync(record, good); }
  assert.deepEqual([verdict.handover, verdict.missing], [false, [session.id]], JSON.stringify(verdict));
  assert.equal(await healthPid(fixture.socket), daemonPid);
  verdict = JSON.parse(run().stdout.trim().split('\n').pop());
  assert.deepEqual([verdict.handover, verdict.sessions, verdict.unreadableRecords], [true, 1, 1], JSON.stringify(verdict));
});

test('while it hands over, a daemon finishes what it began and refuses what is new', { timeout: 60000 }, async () => {
  const fixture = freshStore('hbr-handover-late-');
  const env = chainEnv(fixture, { HARBOR_SESSIOND_YIELD_DRAIN_MS: '8000' });
  await startChain(fixture, env, cleanups);
  const session = await spawnShellSession(fixture, cleanups, fixture.store);
  const { SessionClient } = require('../../src/daemon/client.js');
  const client = new SessionClient({ socketPath: fixture.socket, requestTimeoutMs: 20000 });
  cleanups.push(async () => client.close());
  const begun = client.request('spawn', { argv: process.platform === 'win32' ? [process.env.ComSpec, '/Q'] : ['/bin/bash'], cwd: fixture.store, env: {}, cols: 80, rows: 24 });
  await client.request('yield');
  await assert.rejects(client.request('input', { id: session.id, text: 'too late\r' }), /being replaced; nothing was done/);
  const other = identity(fixture, (await begun).id);
  assert.ok(alive(other.keeperPid) && alive(other.pid), 'what was under way came to its end');
  cleanups.push(async () => { for (const pid of [other.keeperPid, other.pid, session.keeperPid, session.pid]) { try { process.kill(pid, 'SIGKILL'); } catch {} } await sleep(300); });
});
