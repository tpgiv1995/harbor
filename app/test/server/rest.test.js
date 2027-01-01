'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { WebSocket } = require('ws');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createSidebarBridge } = require('../../src/main/sidebar-bridge.js');
const { composeServer } = require('../../src/server/compose.js');
const proto = require('../../src/shared/ask-protocol.cjs');
const { pane, row } = require('../main/sidebar-round3-fixture.cjs');

const turn = () => new Promise(resolve => setImmediate(resolve));
function clock() {
  let time = 0;
  const timers = new Map();
  return {
    now: () => time,
    setTimeout(fn, ms) { timers.set(fn, time + ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    async advance(ms) {
      const end = time + ms;
      while (true) {
        const next = [...timers].sort((a, b) => a[1] - b[1])[0];
        if (!next || next[1] > end) break;
        timers.delete(next[0]);
        time = next[1];
        next[0]();
        await turn();
      }
      time = end;
      await turn();
    },
  };
}

async function fixture(t, enabled = true) {
  const dir = await fs.mkdtemp(path.join(realTmpDir(), 'rail-rest-'));
  const asks = path.join(dir, 'asks');
  const time = clock();
  const state = { lists: 0, scans: 0, sent: [], opened: [], updates: [], pushes: [], logs: [], warnings: [] };
  const rows = [row('child'), row('returning'), row('ending')];
  const history = Object.assign(new EventEmitter(), {
    async listSessions() { state.lists++; await state.wait; return rows; },
    async sessionHomes() { return {}; },
  });
  const subscription = Object.assign(new EventEmitter(), { close() {} });
  const sidebar = createSidebarBridge({
    history, providerSessionLinker: null,
    delegationIndex: {
      async scan() { state.scans++; return { parents: [], providers: [], nextMs: 1000 }; }, close() {},
    },
    createControlClient: () => ({
      async bootstrap({ onEvent }) {
        state.event = onEvent;
        return { subscription, snapshot: { workspaces: [{ workspace_id: 'w', label: 'Synthetic project' }],
          panes: [pane('old', 'returning'), pane('end', 'ending')] } };
      },
    }),
  });
  const terminalBridge = { emitter: new EventEmitter(), start() {}, close() {} };
  const composed = await composeServer({
    userDataDir: dir, allowedTailnetLogins: [], selfOriginHosts: [], sidebar, terminalBridge,
    env: { HARBOR_NO_DAEMON_START: '1', HARBOR_CONFIG_FILE: path.join(dir, 'config.json'), HARBOR_ASK_DIR: asks,
      HARBOR_SESSIOND_DIR: path.join(dir, 'daemon'), HARBOR_CONTEXT_DIR: path.join(dir, 'context'),
      ...(enabled ? {} : { HARBOR_SERVER_REST: '0' }) },
    railClock: time, logger: { info: line => state.logs.push(line), warn: line => state.warnings.push(line) },
    artifacts: { async list() {}, isServable: () => false }, icons: { watch() {} },
    uploadImage: () => 'uploaded',
    transcript: { emitter: new EventEmitter(), open(id) { state.opened.push(id); return { ok: true }; }, close() {} },
    sessionSend: { emitter: new EventEmitter(), async send(payload) { state.sent.push(payload); await state.sending; } },
  });
  t.after(async () => { await composed.close(); await fs.rm(dir, { recursive: true, force: true }); });
  await composed.railReady;
  const { port } = await composed.listen({ port: 0 });
  const url = '127.0.0.1:' + port;
  const connect = async () => {
    const ws = new WebSocket('ws://' + url + '/ws?token=' + composed.token);
    const messages = [];
    ws.on('message', bytes => messages.push(JSON.parse(bytes)));
    await once(ws, 'open');
    return { ws, messages };
  };
  const { call, onPush } = composed.router;
  onPush((channel, data) => state.pushes.push({ channel, data }));
  sidebar.emitter.on('update', data => state.updates.push(data));
  const change = () => {
    rows[0] = row('child', { entrypoint: 'sdk-cli' });
    history.emit('history-changed');
    for (const pane_id of ['old', 'end']) state.event({ event: 'pane.closed', data: { pane_id } });
    state.event({ event: 'pane.created', data: { pane: pane('new', 'returning') } });
  };
  const question = () => {
    const files = proto.filesFor(asks, 'question', 'ask');
    proto.writeJsonAtomic(proto.heartbeatPath(asks), { pid: process.pid, at: Date.now(), lanes: proto.LANES });
    proto.writeJsonAtomic(files.request, { sessionId: 'returning', at: Date.now(), toolInput: { questions: [] } });
    proto.writeJsonAtomic(files.claim, { pid: process.pid, at: Date.now() });
  };
  const phase = async () => (await (await fetch('http://' + url + '/health')).json()).rail;
  return { ...composed, sidebar, history, state, time, call, connect, change, question, phase };
}

test('ten idle minutes with continuous reports cost two refreshes, no evidence scans or pushes', async t => {
  const { time, history, state, phase, sidebar, call } = await fixture(t);
  await time.advance(14999);
  assert.equal(await phase(), 'ready');
  await time.advance(1);
  assert.equal(await phase(), 'resting');
  state.pushes.length = 0;
  const { lists, scans } = state;
  for (let n = 0; n < 600; n++) {
    history.emit('history-changed');
    state.event({ event: 'pane.agent_status_changed', data: { pane_id: 'old', agent_status: n % 2 ? 'idle' : 'working' } });
    await time.advance(1000);
  }
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(state.lists - lists, 2);
  assert.equal(state.scans, scans);
  assert.deepEqual(state.updates, []);
  assert.deepEqual(state.pushes, []);
  assert.equal(await call('upload:image'), 'uploaded');
  assert.equal(await phase(), 'resting');
  await call('sidebar:get-state');
  assert.equal(state.scans, scans + 1);
  assert.equal(sidebar.getSession('returning').agentStatus, 'idle');
});

test('a subscriber, lookup and send share a wake and agree with the running bridge', async t => {
  const live = await fixture(t, false);
  const f = await fixture(t);
  for (const server of [live, f]) {
    server.question();
    assert.equal((await server.call('ask:list'))[0].paneId, 'old');
    await server.time.advance(14900);
    server.state.pushes.length = 0;
    server.sidebar.emitter.emit('update', { model: { projects: [{ label: 'obsolete', sessions: [] }] } });
    await server.time.advance(100);
    server.change();
  }
  await live.sidebar.refreshHistory();
  assert.equal(await live.phase(), 'ready');
  assert.equal(await f.phase(), 'resting');
  const gate = Promise.withResolvers();
  f.state.wait = gate.promise;
  const before = f.state.lists;
  const { ws, messages } = await f.connect();
  try {
    assert.equal(await f.phase(), 'waking');
    const read = server => server.call('orchestration:get-session', { id: 'returning' });
    const answer = read(f);
    const send = assert.rejects(f.call('session:send', { sessionId: 'child', text: 'sample' }), /read-only/);
    f.sidebar.emitter.emit('provider-session-linked', { sessionId: 'returning', paneId: 'new' });
    assert.deepEqual(f.state.pushes, []);
    // The probe accepts the usual headless error as proof of life.
    ws.send(JSON.stringify({ id: 10, method: 'daemon:get-banner' }));
    const [reply] = await once(ws, 'message');
    assert.match(JSON.parse(reply).error, /not available in the headless composition/);
    assert.equal(await f.call('upload:image'), 'uploaded');
    await f.time.advance(70);
    gate.resolve();
    await send;
    assert.deepEqual(await answer, await read(live));
    const { version: merged, ...rested } = await f.call('sidebar:get-state');
    const { version: separate, ...continuous } = await live.call('sidebar:get-state');
    assert.ok(merged < separate, 'one merge replaces intermediate publications');
    assert.deepEqual(rested, continuous);
    assert.equal((await f.call('ask:list'))[0].paneId, 'new');
    assert.equal(f.state.lists - before, 1);
    assert.deepEqual(f.state.sent, []);
    await turn();
    ws.ping();
    await once(ws, 'pong');
    const updates = messages.filter(m => m.channel === 'sidebar:update');
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0].args[0].model.projects.flatMap(p => p.sessions.map(s => s.paneId)), ['new']);
    await f.time.advance(2500);
    assert.equal(f.state.pushes.filter(item => item.channel === 'sidebar:update').length, 1);
    assert.equal(messages.some(m => m.channel === 'session:launched'), false);
    assert.equal(messages.find(m => m.channel === 'ask:changed').args[0][0].paneId, 'new');
    assert.match(f.state.logs.join('\n'), /waitMs=70/);
    await f.time.advance(600000);
    assert.equal(await f.phase(), 'ready');
  } finally { gate.resolve(); ws.terminate(); }
});

test('wake failure refuses all waiters, then another call retries without replaying the send', async t => {
  const { time, state, call, phase } = await fixture(t);
  await time.advance(15000);
  const gate = Promise.withResolvers();
  state.wait = gate.promise;
  const results = Promise.all([call('sidebar:get-state'), call('session:send', { sessionId: 'child' })]
    .map(result => assert.rejects(result, /nothing was done.*try again/i)));
  await turn();
  gate.reject(new Error('read failed'));
  await results;
  assert.equal(await phase(), 'resting');
  state.wait = null;
  await call('sidebar:get-state');
  assert.equal(await phase(), 'ready');
  assert.deepEqual(state.sent, []);
});

test('a socket leaving mid-wake never opens a transcript or pins the rail', async t => {
  const f = await fixture(t);
  await f.time.advance(15000);
  const gate = Promise.withResolvers();
  f.state.wait = gate.promise;
  const { ws } = await f.connect();
  ws.send(JSON.stringify({ id: 1, method: 'transcript:open', payload: { sessionId: 'ending' } }));
  ws.close();
  await once(ws, 'close');
  await f.phase(); // let the server receive the close too
  assert.ok(f.state.logs.some(line => line.includes('closed')));
  gate.resolve();
  await f.call('sidebar:get-state');
  await f.time.advance(15000);
  assert.deepEqual(f.state.opened, []);
  assert.equal(await f.phase(), 'resting');
});

test('an active send and a held transcript each prevent rest until released', async t => {
  const { call, state, time, phase } = await fixture(t);
  const gate = Promise.withResolvers();
  state.sending = gate.promise;
  const sending = call('session:send', { sessionId: 'returning' });
  await time.advance(60000);
  assert.equal(await phase(), 'ready');
  gate.resolve();
  await sending;
  await call('transcript:open', { sessionId: 'ending' });
  await time.advance(60000);
  assert.equal(await phase(), 'ready');
  await call('transcript:close', { sessionId: 'ending' });
  const ctx = { clientId: 'direct' };
  await call('transcript:open', { sessionId: 'ending' }, ctx);
  await time.advance(60000);
  assert.equal(await phase(), 'ready');
  await call('transcript:close', { sessionId: 'ending' }, ctx);
  await time.advance(15000);
  assert.equal(await phase(), 'resting');
});

test('a wake removes links to ended panes before publishing or answering', async t => {
  const f = await fixture(t);
  f.sidebar.emitter.emit('provider-session-linked', { sessionId: 'ending', paneId: 'end' });
  assert.equal((await f.call('links:get')).ending.paneId, 'end');
  await f.time.advance(15000);
  f.state.pushes.length = 0;
  f.change();
  assert.equal((await f.call('links:get')).ending, undefined);
  assert.equal(f.state.pushes.some(item => item.data?.ending), false);
});

test('a report during a periodic pass is included in the wake behind it', async t => {
  const f = await fixture(t);
  const gate = Promise.withResolvers();
  f.state.wait = gate.promise;
  await f.time.advance(315000);
  assert.equal(f.state.lists, 2);
  f.change();
  const answer = f.call('orchestration:get-session', { id: 'returning' });
  assert.equal(await f.phase(), 'waking');
  gate.resolve();
  assert.equal((await answer).paneId, 'new');
  assert.equal(f.state.lists, 3);
  assert.equal(f.state.scans, 2);
});

for (const ms of [1500, 5000]) {
  test(`a ${ms} ms wake serves fresh rows and sends once, warning only above 1500 ms`, async t => {
    const f = await fixture(t);
    await f.time.advance(15000);
    f.change();
    const gate = Promise.withResolvers();
    f.state.wait = gate.promise;
    const payload = { sessionId: 'returning', text: 'sample' };
    const answers = Promise.allSettled([
      f.call('sidebar:get-state'),
      f.call('orchestration:get-session', { id: 'returning' }),
      f.call('session:send', payload),
    ]);
    await f.time.advance(ms);
    assert.deepEqual(f.state.sent, []);
    gate.resolve();
    const [list, lookup, send] = await answers;
    assert.deepEqual([list.status, lookup.status, send.status], ['fulfilled', 'fulfilled', 'fulfilled']);
    assert.deepEqual(list.value.model.projects.flatMap(p => p.sessions.map(s => s.paneId)), ['new']);
    assert.equal(lookup.value.paneId, 'new');
    assert.deepEqual(f.state.sent, [payload]);
    const ready = line => line.includes('rail ready');
    const lines = [...f.state.logs, ...f.state.warnings].filter(ready);
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes(`waitMs=${ms}`));
    assert.equal(f.state.warnings.filter(ready).length, ms > 1500 ? 1 : 0);
  });
}

test('a wake over 40 seconds refuses waiting calls and never runs the send later', async t => {
  const f = await fixture(t);
  const gate = Promise.withResolvers();
  await f.time.advance(15000);
  f.state.wait = gate.promise;
  const calls = [f.call('sidebar:get-state'), f.call('session:send', { sessionId: 'child' })];
  let refused = 0;
  const results = calls.map(call => assert.rejects(call, /nothing was done/i).then(() => { refused++; }));
  await f.time.advance(39999);
  assert.equal(refused, 0);
  await f.time.advance(2);
  assert.equal(refused, 2);
  await Promise.all(results);
  gate.resolve();
  await f.call('sidebar:get-state');
  assert.deepEqual(f.state.sent, []);
});

test('rest during the first catalog walk never puts an open behind the entire index', async t => {
  const { createRailRest } = require('../../src/server/rail-rest.js');
  const time = clock(), emitter = new EventEmitter();
  let complete = false, holds = 0, woke = 0;
  const rail = createRailRest({ clock: time, logger: {}, hasTranscripts: () => false,
    sidebar: { emitter, settled: () => complete, holdRefreshes: () => holds++, releaseRefreshes: () => ++woke } });
  t.after(() => rail.close());
  await rail.start(Promise.resolve());
  await time.advance(15000);
  assert.equal(rail.state, 'ready');
  rail.connected('handset');
  assert.equal(await rail.call('sidebar:get-state', () => 'list', []), 'list');
  assert.equal(woke, 0);
  rail.gone('handset');
  emitter.emit('history-refreshed');
  await time.advance(15000);
  assert.equal(holds, 0);
  complete = true;
  emitter.emit('history-refreshed');
  await time.advance(15000);
  assert.equal(holds, 1);
  assert.equal(rail.state, 'resting');
  assert.equal(emitter.listenerCount('history-refreshed'), 0);
});
