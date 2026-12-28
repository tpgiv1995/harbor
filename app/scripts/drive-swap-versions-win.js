'use strict';

// REHEARSE A SWAP BETWEEN TWO REAL VERSIONS OF THE SESSION SERVICE, there and back, in a store of its own (never the
// user's). The daemon suites swap one version for itself; what runs on a machine is an OLDER daemon with sessions held
// by OLDER keepers, and those meet the new daemon only here.
//
//   node scripts/drive-swap-versions-win.js <folder of the running version>
//
// The folder holds that version's app/src/daemon (with its node_modules), app/src/shared and bin/harbor-sessiond;
// docs/SESSIOND-ROLLOUT.md says how to make it. Five sessions run throughout, one of them in the middle of a command.

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { CLI, guiNodeExec, alive, sleep, waitUntil, healthPid, freshStore, readLog, chainEnv, spawnShellSession, driveMarker, requestVerb } = require('../test/support/selfheal-harness.js');

const OLD = path.resolve(process.argv[2] || '');
const oldCli = path.join(OLD, 'bin/harbor-sessiond');
if (!process.argv[2] || !fs.existsSync(oldCli)) { console.error('usage: node scripts/drive-swap-versions-win.js <folder of the running version>'); process.exit(2); }

const failures = [];
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${detail}`}`); if (!ok) failures.push(name); };
const cleanups = [];

(async () => {
  const fixture = freshStore('hbr-swap-versions-');
  // The policies of a real start: no fast test clocks, no wedge seam.
  const env = chainEnv(fixture);
  for (const name of ['HARBOR_SESSIOND_TEST_WEDGE', 'HARBOR_SESSIOND_WATCH_INTERVAL_MS', 'HARBOR_SESSIOND_WATCH_TIMEOUT_MS', 'HARBOR_SESSIOND_WATCH_FAILURES', 'HARBOR_SESSIOND_YIELD_DRAIN_MS', 'HARBOR_SESSIOND_RSS_INTERVAL_MS']) delete env[name];
  const cli = (file, ...args) => {
    const run = spawnSync(guiNodeExec, [file, ...args, '--json'], { env, encoding: 'utf8', timeout: 200000, windowsHide: true });
    try { return JSON.parse(run.stdout.trim().split('\n').pop()); } catch { return { failed: `${run.status} ${run.stdout} ${run.stderr}` }; }
  };
  const commandOf = async (pid) => (await requestVerb(fixture, 'proc-info', { pid }, 15000).catch(() => null)) || {};
  cleanups.push(async () => { cli(CLI, 'stop'); await sleep(500); fs.rmSync(fixture.store, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); });

  const watcher = spawn(guiNodeExec, [path.join(OLD, 'app/src/daemon/daemon-watch.js'), path.join(OLD, 'app/src/daemon/daemon.js')], { env, windowsHide: true, stdio: 'ignore' });
  cleanups.push(async () => { try { watcher.kill('SIGKILL'); } catch {} });
  const first = await waitUntil(() => healthPid(fixture.socket), 'the old daemon never answered', 20000);
  const sessions = [];
  for (let i = 0; i < 5; i += 1) sessions.push(await spawnShellSession(fixture, cleanups, fixture.store));
  await driveMarker(fixture, sessions[0].id, 'BEFORE');
  await requestVerb(fixture, 'input', { id: sessions[4].id, text: 'ping -n 25 127.0.0.1 > nul & echo PING-%RANDOM%-ENDED\r' });

  const same = async (when) => {
    for (const session of sessions) {
      const state = JSON.parse(fs.readFileSync(path.join(fixture.store, 'sessions', `${session.id}.json`), 'utf8'));
      const answer = await requestVerb(fixture, 'process', { id: session.id }, 12000).catch((error) => ({ error: error.message }));
      check(`${when}: session ${sessions.indexOf(session) + 1} is the same process and answers`, !state.exit && state.pid === session.pid && state.keeper_pid === session.keeperPid
        && alive(session.pid) && alive(session.keeperPid) && answer.running && answer.pid === session.pid, JSON.stringify({ state: [state.pid, state.keeper_pid, state.exit], session, answer }));
    }
    for (const index of [0, 1]) await driveMarker(fixture, sessions[index].id, `${when.replace(/\W+/g, '-').toUpperCase()}-${index}`);
    const health = await requestVerb(fixture, 'health', {}, 15000);
    check(`${when}: it holds the jobs of all five`, health.jobs?.enabled === true && health.jobs.sessions === 5, JSON.stringify(health.jobs));
    return health;
  };

  const there = cli(CLI, 'handover', '--back', oldCli);
  check('old to new: the swap says it is whole', there.handover === true && there.identical && there.healthy && there.yielded && there.sessions === 5 && !there.wentBack && there.oldPid === first && !there.note, JSON.stringify(there));
  await same('on the new one');
  check('the new daemon runs this version', JSON.stringify(await commandOf(there.newPid)).replace(/\\\\/g, '/').includes(path.resolve(__dirname, '..').replace(/\\/g, '/')), JSON.stringify(await commandOf(there.newPid)));

  const back = cli(oldCli, 'handover');
  check('new to old: the way back is whole', back.identical === true && back.healthy && back.sessions === 5 && back.oldPid === there.newPid, JSON.stringify(back));
  await same('back on the old one');
  const ended = await waitUntil(async () => /PING-\d+-ENDED/.test((await requestVerb(fixture, 'screen', { id: sessions[4].id, scrollback: 100 }, 12000)).text || ''), 'the running command never ended', 60000).catch((error) => error.message);
  check('the command that ran all the while came to its own end', ended === true, String(ended));

  const again = cli(CLI, 'handover', '--back', oldCli);
  check('and to the new one again', again.handover === true && again.identical && again.sessions === 5, JSON.stringify(again));
  await same('on the new one again');
  const log = readLog(fixture.log);
  check('no session was written off or put to sleep', !/reconciled|did not survive|dormant: ending/.test(log), (log.match(/.*(reconciled|did not survive|dormant: ending).*/g) || []).join(' | '));
})()
  .catch((error) => { console.error(error.stack || error.message); failures.push(error.message); })
  .finally(async () => {
    while (cleanups.length) await cleanups.pop()().catch(() => {});
    console.log(failures.length ? `\nFAILED: ${failures.length}` : '\nBOTH WAYS OK');
    process.exit(failures.length ? 1 : 0);
  });
