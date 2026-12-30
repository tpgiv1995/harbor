'use strict';

// The phone server answers while its session list is still being read. The read
// can take minutes on a cold disk, and it used to run before the port opened, so
// a restarted server looked switched off. Pages, notes, tasks and boards answer at
// once; a call that needs the list waits for it, for less time than the phone
// itself waits, and nothing half read is ever pushed over the phone's saved list.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { composeServer } = require('../../src/server/compose.js');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { until } = require('../support/until.js');

async function slowServer(t, extra = {}) {
  const dir = await fs.mkdtemp(path.join(realTmpDir(), 'harbor-slow-rail-'));
  const webDist = path.join(dir, 'web');
  await fs.mkdir(webDist);
  await fs.writeFile(path.join(webDist, 'index.html'), '<title>phone</title>');
  let release;
  let fail;
  const reading = new Promise((resolve, reject) => { release = resolve; fail = reject; });
  const opened = [];
  const state = { model: { projects: [] } };
  const sidebar = { emitter: new EventEmitter(), start: () => reading, close() {}, getState: () => state, isDelegated: () => false };
  const composed = await Promise.race([
    composeServer({
      userDataDir: dir,
      env: { ...process.env, HARBOR_NO_DAEMON_START: '1', HARBOR_TAILNET_LOGINS: 'none', HARBOR_SESSIOND_DIR: path.join(dir, 'sessiond') },
      sidebar,
      transcript: { emitter: new EventEmitter(), open: async (id) => { opened.push(id); return { ok: true }; }, close() {}, closeAll() {} },
      terminalBridge: { emitter: new EventEmitter(), async start() {}, close() {} },
      artifacts: { async list() { return { ok: true, artifacts: [] }; }, isServable() { return false; } },
      icons: { async list() { return { dir, icons: {} }; }, watch() {}, async filePathFor() { return null; }, mimeFor() { return null; } },
      tasks: { read: async () => ({ lists: ['mine'] }), mutate: async () => ({}), subscribe() {}, close() {} },
      selfOriginHosts: [],
      webDist,
      ...extra,
    }),
    new Promise((resolve) => { setTimeout(() => resolve(null), 3000).unref(); }),
  ]);
  t.after(async () => { release(); await composed?.close(); await fs.rm(dir, { recursive: true, force: true }); });
  assert.ok(composed, 'the server waited for the session list before it could answer anything');
  return { composed, sidebar, state, opened, release, fail };
}

test('pages, health and tasks answer while the session list is still read; a call that needs it waits', async (t) => {
  const { composed, sidebar, state, release } = await slowServer(t);
  const pushed = [];
  composed.router.onPush((channel, payload) => { if (channel === 'sidebar:update') pushed.push(payload); });
  const { port } = await composed.listen({ host: '127.0.0.1', port: 0 });
  const at = (url) => fetch(`http://127.0.0.1:${port}${url}`);
  assert.equal((await at('/')).status, 200);
  assert.deepEqual(await (await at('/health')).json(), { ok: true, rail: 'starting' });
  assert.deepEqual(await composed.router.call('tasks:read'), { lists: ['mine'] });

  let answered = null;
  const asked = composed.router.call('sidebar:get-state').then((result) => { answered = result; });
  sidebar.emitter.emit('update', { model: { projects: [] } });
  await new Promise((resolve) => setTimeout(resolve, 2300));
  assert.equal(answered, null, 'an empty list is not an answer');
  assert.deepEqual(pushed, [], 'nor is it pushed over the list the phone has saved');

  state.model = { projects: [{ label: 'real', sessions: [{ id: 'real', isLive: true }] }] };
  sidebar.emitter.emit('update', { model: state.model });
  release();
  await asked;
  assert.equal(answered.model.projects[0].label, 'real');
  assert.deepEqual(await (await at('/health')).json(), { ok: true, rail: 'ready' });
  await new Promise((resolve) => setTimeout(resolve, 2300));
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].model.projects[0].label, 'real');
});

test('a wait is bounded and says why, and what was refused never runs later', async (t) => {
  const sent = [];
  const { composed, release } = await slowServer(t, { railWaitMs: 60, sessionSend: { emitter: new EventEmitter(), send: async (payload) => { sent.push(payload); return { ok: true }; } } });
  await assert.rejects(composed.router.call('session:send', { sessionId: 's1', text: 'hello' }), /still starting.*nothing was done/);
  release();
  await composed.railReady;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(sent, []);
});

test('a conversation asked for by a phone that left before the list was ready is not opened', async (t) => {
  const { WebSocket } = require('ws');
  const said = [];
  const logger = { info: (line) => said.push(line), warn() {}, error() {}, log() {} };
  const { composed, opened, release } = await slowServer(t, { logger });
  const { port } = await composed.listen({ host: '127.0.0.1', port: 0 });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${composed.token}`);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ id: 1, method: 'transcript:open', payload: { sessionId: 'left' } }));
  ws.close(); // arrives after the call, in the order they were sent
  await until(() => said.some((line) => /client \S+ closed/.test(line)), 'the server saw the phone leave');
  release();
  await composed.railReady;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(opened, []);
  await composed.router.call('transcript:open', { sessionId: 'here' }, { clientId: 'phone' });
  assert.deepEqual(opened, ['here']);
});

test('a list that cannot be started is a failed start: calls say so and the process ends to be started again', async (t) => {
  const { composed, fail } = await slowServer(t);
  const asked = composed.router.call('sidebar:get-state');
  fail(new Error('no daemon'));
  await assert.rejects(asked, /no daemon/);
  await assert.rejects(composed.railReady, /no daemon/);

  const entry = JSON.stringify(require.resolve('../../src/server/index.js'));
  const script = `
    const { main, startFromCli } = require(${entry});
    process.env.HARBOR_NO_MODEL_DISCOVERY = '1';
    setInterval(() => {}, 1000);
    const compose = async () => ({ listen: async () => ({ address: '127.0.0.1', port: 1 }), close: async () => {}, userDataDir: 'x', railReady: Promise.reject(new Error('no daemon')) });
    startFromCli({ graceMs: 100, run: () => main({ compose }) });
  `;
  const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 10_000, windowsHide: true });
  assert.equal(child.status, 1, child.stderr);
  assert.match(child.stdout, /listening on/);
  assert.match(child.stderr, /startup failed.*no daemon/s);
});
