'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { composeServer } = require('../../src/server/compose.js');
const { WebSocket } = require('ws');
const { createAskInbox } = require('../../src/main/providers/ask-inbox.js');
const proto = require('../../src/shared/ask-protocol.cjs');
const { until } = require('../support/until.js');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'harbor-compose-providers-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const userDataDir = path.join(root, 'user-data');
  const contextDir = path.join(root, 'context');
  const artifactsRoot = path.join(root, 'artifacts');
  const artifactsCache = path.join(root, 'artifact-cache.json');
  const tasksFile = path.join(root, 'tasks.json');
  const configFile = path.join(root, 'config.json');
  await Promise.all([
    fs.mkdir(userDataDir, { recursive: true }),
    fs.mkdir(contextDir, { recursive: true }),
    fs.mkdir(artifactsRoot, { recursive: true }),
  ]);
  // A hermetic 3-profile config, written directly rather than left to
  // discovery: composeServer's configStore falls back to legacyConfig(),
  // which DISCOVERS profiles from whatever `.claude*` directories exist on
  // the real machine's real home. Reading that here would make this test
  // pass or fail by whose machine it runs on (and, before this fixture
  // existed, it silently pinned one developer's own three account names into
  // the usage:get-all assertion below). Writing the config file directly
  // means composeServer's configStore.load() reads it straight off disk and
  // never has to discover anything.
  await fs.writeFile(configFile, JSON.stringify({
    version: 1,
    profiles: [
      {
        id: 'personal', label: 'Personal', letter: 'P', color: '#437FFE',
        provider: 'claude', configHome: path.join(root, 'homes', 'personal'),
        email: null, isDefault: true,
      },
      {
        id: 'team', label: 'Team', letter: 'T', color: '#d68a5a',
        provider: 'claude', configHome: path.join(root, 'homes', 'team'),
        email: null, isDefault: false,
      },
      {
        id: 'plan3', label: 'Plan 3', letter: 'S', color: '#F962BA',
        provider: 'claude', configHome: path.join(root, 'homes', 'plan3'),
        email: null, isDefault: false,
      },
    ],
  }, null, 2));
  return {
    root,
    userDataDir,
    env: {
      ...process.env,
      HARBOR_NO_DAEMON_START: '1',
      HARBOR_NO_USAGE_FETCH: '1',
      HARBOR_CONTEXT_DIR: contextDir,
      HARBOR_SESSIOND_DIR: path.join(contextDir, '..', 'sessiond'),
      HARBOR_ARTIFACTS_ROOTS: artifactsRoot,
      HARBOR_ARTIFACTS_CACHE: artifactsCache,
      HARBOR_TASKS_FILE: tasksFile,
      HARBOR_CONFIG_FILE: configFile,
    },
  };
}

test('real phone WebSocket lists desktop-claimed prompts, answers them and refuses host URL opening', async (t) => {
  const isolated = await fixture(t);
  isolated.env.HARBOR_ASK_DIR = path.join(isolated.root, 'asks');
  const dir = isolated.env.HARBOR_ASK_DIR;
  await fs.mkdir(dir);
  const providers = baseProviders(isolated.root, null);
  let delegated = false;
  providers.sidebar.getState = () => ({ model: { projects: [{ sessions: [{ id: 'toy', isLive: true, paneId: 'p', isChildTask: delegated }] }] } });
  const desktop = createAskInbox({ dir, ownsSession: () => ({ paneId: 'p' }) });
  desktop.start();
  t.after(() => desktop.stop());
  const seed = (id, kind, prompt) => {
    proto.writeJsonAtomic(proto.filesFor(dir, id, kind).request, {
      id, kind, sessionId: 'toy', hookPid: process.pid, at: Date.now(),
      toolInput: kind === 'ask' ? { questions: [{ question: 'Which toy?', options: [{ label: 'Blue' }] }] } : {}, prompt,
    });
    desktop.scan();
  };
  seed('url', 'elicitation', { mode: 'url', url: 'https://example.com/toy', serverName: 'toy' });
  seed('permission', 'permission', { toolName: 'Write', persistent: { updates: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] } });
  seed('question', 'ask');
  const claimedBefore = await fs.readFile(proto.filesFor(dir, 'url', 'elicitation').claim, 'utf8');
  const composed = await composeServer({
    ...isolated, ...providers,
    allowedTailnetLogins: [], selfOriginHosts: ['127.0.0.1'],
    terminalBridge: { emitter: new EventEmitter(), start() {}, close() {} },
  });
  t.after(() => composed.close());
  const address = await composed.listen({ host: '127.0.0.1', port: 0 });
  const ws = new WebSocket(`ws://127.0.0.1:${address.port}/ws?token=${composed.token}`);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  t.after(() => ws.terminate());
  let sequence = 0;
  const call = (method, payload) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => reject(new Error('WebSocket response timeout')), 3000);
    const receive = bytes => {
      const reply = JSON.parse(bytes);
      if (reply.id !== id) return;
      clearTimeout(timer);
      ws.off('message', receive);
      if (reply.error) reject(new Error(reply.error));
      else resolve(reply.result);
    };
    ws.on('message', receive);
    ws.send(JSON.stringify({ id, method, payload }));
  });
  assert.equal((await call('ask:list')).length, 3);
  const checked = [];
  providers.sidebar.sure = async target => { checked.push(target); return false; };
  assert.equal((await call('ask:answer', { id: 'permission', choice: 'once' })).ok, false);
  assert.equal((await call('ask:decline', { id: 'question' })).ok, false);
  assert.deepEqual(checked, Array(2).fill({ sessionId: 'toy', paneId: 'p' }));
  providers.sidebar.sure = async () => true;
  providers.sidebar.isDelegatedPane = id => id === 'p';
  assert.equal((await call('ask:answer', { id: 'question', answers: {} })).ok, false);
  providers.sidebar.isDelegatedPane = () => false;
  assert.equal(await fs.readFile(proto.filesFor(dir, 'url', 'elicitation').claim, 'utf8'), claimedBefore, 'phone did not take ownership');
  assert.equal((await call('ask:answer', { id: 'url', action: 'open-url' })).ok, false);
  assert.equal((await call('ask:answer', { id: 'url', action: 'accept' })).ok, true);
  assert.equal(proto.readJson(proto.filesFor(dir, 'url', 'elicitation').answer).action, 'accept');
  assert.equal(desktop.answer('url', { action: 'decline' }).ok, false, 'desktop cannot overwrite the phone answer');
  assert.equal((await call('ask:answer', { id: 'permission', choice: 'once' })).ok, true);
  assert.equal(proto.readJson(proto.filesFor(dir, 'permission', 'permission').answer).decision.behavior, 'allow');
  assert.equal((await call('ask:answer', { id: 'question', answers: {} })).ok, true);
  assert.deepEqual(proto.readJson(proto.filesFor(dir, 'question').answer).answers, {});
  delegated = true;
  assert.deepEqual(await call('ask:list'), [], 'delegated sessions cannot be answered');
  delegated = false;
  desktop.stop();
  assert.deepEqual(await call('ask:list'), [], 'no desktop heartbeat means no remote cards');
  assert.equal((await call('ask:answer', { id: 'url', action: 'accept' })).ok, false);
  assert.equal(await fs.stat(proto.heartbeatPath(dir)).then(() => true, () => false), false, 'phone never renewed the heartbeat');
});

function baseProviders(root, transcriptPath) {
  const sidebar = {
    emitter: new EventEmitter(),
    async start() {},
    close() {},
    getState: () => ({ model: [] }),
    getSessionMeta: async () => ({ path: transcriptPath, cwd: root, provider: 'claude', home: 'personal' }),
  };
  return {
    sidebar,
    artifacts: { async list() { return { ok: true, artifacts: [] }; }, isServable: () => true },
    icons: { async list() { return { icons: {} }; }, watch() {}, async filePathFor() { return null; }, mimeFor() { return null; } },
    tasks: { read: async () => ({}), mutate: async () => ({}), subscribe() {}, close() {} },
  };
}

test('phone menu polling checks the catalog before any dialog sizing or input', async (t) => {
  const isolated = await fixture(t), providers = baseProviders(isolated.root, null);
  const target = { sessionId: 's', pane: { paneId: 'p' }, provider: 'codex' };
  const events = [];
  let state;
  Object.assign(providers.sidebar, {
    sure: async payload => { assert.equal(payload, target); events.push('check'); return state !== 'waiting'; },
    isDelegated: id => id === 's' && state === 'session',
    isDelegatedPane: id => id === 'p' && state === 'pane',
  });
  const composed = await composeServer({ ...isolated, ...providers,
    sessionSend: { emitter: new EventEmitter(), getMenu() { events.push('poll'); return 'card'; } },
    terminalBridge: { emitter: new EventEmitter(), start() {}, close() {} },
  });
  t.after(() => composed.close());
  for (state of ['waiting', 'session', 'pane', 'ready']) {
    assert.equal(await composed.router.call('session:menu-state', target), state === 'ready' ? 'card' : null);
  }
  assert.deepEqual(events, ['check', 'check', 'check', 'check', 'poll']);
});

test('phone restore publishes provisional upgrades without renaming real-id windows', async (t) => {
  const isolated = await fixture(t), providers = baseProviders(isolated.root, null);
  const composed = await composeServer({ ...isolated, ...providers,
    sessionSend: { emitter: new EventEmitter() },
    terminalBridge: { emitter: new EventEmitter(), start() {}, close() {} },
  });
  t.after(() => composed.close());
  const launches = [];
  composed.router.onPush((channel, payload) => { if (channel === 'session:launched') launches.push(payload); });
  providers.sidebar.emitter.emit('provider-session-restored', {
    paneId: 'p', workspaceId: 'w', sessionId: 'restored-root', previousSessionId: 'history-root', provider: 'codex', cwd: isolated.root,
  });
  assert.deepEqual(launches.map(e => e.replacesKey), ['pane:p', 'live:p']);
  assert(launches.every(e => e.sessionId === 'restored-root' && e.paneId === 'p'));
  const links = await composed.router.call('links:get');
  assert.equal(links['restored-root'].paneId, 'p');
});

test('a preference changed on the desktop reaches the next conversation the phone opens', async (t) => {
  const isolated = await fixture(t);
  const file = path.join(isolated.root, 'chat.jsonl');
  const at = '2026-12-25T06:00:00.000Z';
  await fs.writeFile(file, [
    { type: 'user', timestamp: at, message: { role: 'user', content: 'go' } },
    { type: 'assistant', timestamp: at, message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'TaskCreate', input: { subject: 'Build it' } }] } },
  ].map((row) => `${JSON.stringify(row)}\n`).join(''));
  const composed = await composeServer({ ...isolated, ...baseProviders(isolated.root, file),
    sessionSend: { emitter: new EventEmitter() },
    terminalBridge: { emitter: new EventEmitter(), start() {}, close() {} },
  });
  t.after(() => composed.close());
  const kindsOf = async (sessionId) => {
    let kinds = null;
    const stop = composed.router.onPush((channel, payload) => { if (channel === 'transcript:update' && payload.sessionId === sessionId && payload.replace) kinds = payload.replace.map((b) => b.kind); });
    await composed.router.call('transcript:open', { sessionId });
    stop();
    return kinds;
  };
  assert.deepEqual(await kindsOf('11111111-1111-4111-8111-111111111111'), ['user', 'action']);
  const configFile = path.join(isolated.root, 'config.json');
  const config = JSON.parse(await fs.readFile(configFile, 'utf8'));
  await fs.writeFile(configFile, JSON.stringify({ ...config, preferences: { turnCards: true } }));
  assert.deepEqual(await kindsOf('22222222-2222-4222-8222-222222222222'), ['user', 'tasks']);
  await fs.writeFile(configFile, '{ half');
  assert.deepEqual(await kindsOf('33333333-3333-4333-8333-333333333333'), ['user', 'tasks'], 'a file caught half-written changes nothing');
});

// The phone gets its own projection (phone-rail.js, 2026-10-11): a whole
// snapshot of what its drawer shows, never desktop deltas and never all
// history. Before this the push was the full model (3.96 MB live).
test('phone sidebar pushes and serves the phone projection, never desktop deltas or all history', async (t) => {
  const isolated = await fixture(t);
  const providers = baseProviders(isolated.root, null);
  const composed = await composeServer({ ...isolated, ...providers,
    allowedTailnetLogins: [], selfOriginHosts: ['127.0.0.1'],
    terminalBridge: { emitter: new EventEmitter(), start() {}, close() {} },
  });
  t.after(() => composed.close());
  const received = [];
  composed.router.onPush((channel, payload) => { if (channel === 'sidebar:update') received.push(payload); });
  const old = Date.now() - 10 * 86_400_000;
  const snapshot = { version: 4, model: { projects: [{ label: 'Sample', sessions: [
    { id: 'interactive', isSubSession: false, isLive: true, lastActiveMs: old },
    { id: 'old-history', isSubSession: false, lastActiveMs: old },
  ] }], liveProjects: [] }, historyCount: 2, indexerSessionCount: 2 };
  providers.sidebar.getState = () => snapshot;
  providers.sidebar.emitter.emit('update', { ...snapshot, delta: { kind: 'delta', base: 3, version: 4 } });
  await new Promise((resolve) => setTimeout(resolve, 2100));
  assert.equal(received.length, 1);
  assert.equal('delta' in received[0], false, 'no desktop delta reaches the phone');
  const pushedIds = received[0].model.projects.flatMap((p) => p.sessions.map((s) => s.id));
  assert.deepEqual(pushedIds, ['interactive'], 'the push is live + 48 h, not all history');
  assert.equal(received[0].historyCount, 2);
  const served = await composed.router.call('sidebar:get-state');
  assert.deepEqual(served.model.projects.flatMap((p) => p.sessions.map((s) => s.id)), ['interactive']);
  const wide = await composed.router.call('sidebar:get-state', { days: 'all' });
  assert.deepEqual(wide.model.projects.flatMap((p) => p.sessions.map((s) => s.id)), ['interactive', 'old-history']);
  const found = await composed.router.call('sidebar:get-state', { query: 'old-history' });
  assert.deepEqual(found.model.projects.flatMap((p) => p.sessions.map((s) => s.id)), ['old-history']);
});

test('headless composition exposes the phone providers and preserves explicit fail-closed methods', async (t) => {
  const isolated = await fixture(t);
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const transcriptPath = path.join(isolated.root, `${sessionId}.jsonl`);
  await fs.writeFile(path.join(isolated.env.HARBOR_CONTEXT_DIR, `${sessionId}.json`), JSON.stringify({
    used_percentage: 27,
  }));
  await fs.writeFile(transcriptPath, [
    JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-08-02T12:00:00.000Z', message: { role: 'user', content: 'Phone-visible prompt' } }),
    JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: '2026-08-02T12:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Phone-visible answer' }] } }),
  ].join('\n') + '\n');

  const calls = [];
  const sessionSend = {
    emitter: new EventEmitter(),
    send: async (payload) => ({ ok: true, sent: payload.text }),
    getMenu: async (payload) => ({ kind: 'question', question: 'Deploy?', paneId: payload.pane.paneId }),
    answerMenu: async (payload) => ({ ok: true, action: payload.action }),
    getQueueState: (session) => ({ count: 1, session }),
    cancelQueued: (session, sendId) => ({ ok: true, session, sendId }),
    sendNow: (request) => ({ ok: true, request }),
    interrupt: async (paneId) => ({ ok: true, paneId, text: '\x1b' }),
    readPermissionMode: async (paneId) => ({ mode: 'acceptEdits', paneId }),
    cyclePermissionMode: async (paneId, workspaceId) => ({ mode: 'plan', paneId, workspaceId }),
  };
  const terminalBridge = {
    emitter: new EventEmitter(),
    async start() {},
    close() {},
    sendInput: async (paneId, text) => ({ ok: true, paneId, text }),
  };
  const refused = { ok: false, retryable: true, reason: 'store busy; retry the change' };
  const snapshots = Object.fromEntries(['notes', 'tasks'].map((kind) => [kind, {
    ok: true, repairDeferred: true, doc: { [kind]: [{ id: 'saved', title: 'Saved work' }] },
  }]));
  let refuseRead = false;
  const stores = Object.fromEntries(['notes', 'tasks'].map((kind) => [kind, {
    read: async () => refuseRead ? refused : snapshots[kind],
    mutate: async () => refused,
    subscribe() {}, close() {},
  }]));
  const composed = await composeServer({
    userDataDir: isolated.userDataDir,
    env: isolated.env,
    ...baseProviders(isolated.root, transcriptPath),
    ...stores,
    sessionSend,
    terminalBridge,
    usage: { getUsage: async (id) => ({ id, fiveHour: 12 }) },
    capabilities: { get: async (id) => ({ sessionId: id, models: { cached: [] } }) },
    workflowRuns: { runsForSession: async (id) => ({ runs: [{ runId: `run-${id}` }] }) },
    accounts: { readEmails: async () => ({ personal: 'phone@example.test' }) },
    artifactThumbs: { thumbFor: async (payload) => { calls.push(payload); return '/tmp/thumb.png'; } },
    links: { all: () => ({ [sessionId]: { paneId: 'pane-1' } }) },
    launchActions: {
      resumeSession: async (payload) => ({ kind: 'claude', payload }),
      resumeProviderSession: async (payload) => ({ kind: 'provider', payload }),
      newSession: async () => ({ ok: true }),
    },
    takeoverHandler: async (payload) => ({ adopted: payload.sessionId }),
    voice: {
      voices: () => ['marin'],
      mintToken: async (payload) => ({ ok: true, voice: payload.voice, token: 'ephemeral' }),
    },
    whisperTranscriber: async (payload) => ({ ok: true, text: `heard-${payload.mimeType}` }),
  });
  t.after(() => composed.close());

  for (const kind of ['notes', 'tasks']) {
    assert.deepEqual(await composed.router.call(`${kind}:read`), snapshots[kind]);
    assert.deepEqual(await composed.router.call(`${kind}:mutate`, {}), refused);
  }
  refuseRead = true;
  for (const kind of ['notes', 'tasks']) assert.deepEqual(await composed.router.call(`${kind}:read`), refused);

  const updates = [];
  composed.router.onPush((channel, payload) => { if (channel === 'transcript:update') updates.push(payload); });
  assert.deepEqual(await composed.router.call('transcript:open', { sessionId, window: { blocks: 20 } }), { ok: true, sessionId });
  const blocks = updates.at(-1).replace;
  assert.equal(updates.at(-1).header.contextPct, 27);
  assert.equal(blocks.some((block) => JSON.stringify(block).includes('Phone-visible prompt')), true);
  assert.equal(blocks.some((block) => JSON.stringify(block).includes('Phone-visible answer')), true);
  assert.deepEqual(await composed.router.call('transcript:close', { sessionId }), { ok: true });

  assert.deepEqual(await composed.router.call('session:menu-state', { pane: { paneId: 'pane-1' } }), {
    kind: 'question', question: 'Deploy?', paneId: 'pane-1',
  });
  assert.deepEqual(await composed.router.call('session:menu-answer', { pane: { paneId: 'pane-1' }, action: 'yes' }), { ok: true, action: 'yes' });
  assert.deepEqual(await composed.router.call('session:send', { sessionId, text: 'follow up' }), { ok: true, sent: 'follow up' });
  assert.deepEqual(await composed.router.call('session:send-queue', { sessionId }), { count: 1, session: sessionId });
  assert.deepEqual(await composed.router.call('session:cancel-send', { sessionId, sendId: 7 }), { ok: true, session: sessionId, sendId: 7 });
  assert.deepEqual(await composed.router.call('session:interrupt', { paneId: 'pane-1' }), { ok: true, paneId: 'pane-1', text: '\x1b' });
  assert.deepEqual(await composed.router.call('session:send-now', { sessionId, paneId: 'pane-1', workspaceId: 'ws-1' }), {
    ok: true, request: { sessionId, pane: { paneId: 'pane-1', workspaceId: 'ws-1' } },
  });
  assert.deepEqual(await composed.router.call('usage:get-all'), {
    personal: { id: 'personal', fiveHour: 12 },
    team: { id: 'team', fiveHour: 12 },
    plan3: { id: 'plan3', fiveHour: 12 },
  });
  assert.deepEqual(await composed.router.call('capabilities:get', { sessionId }), { ok: true, capabilities: { sessionId, models: { cached: [] } } });
  assert.deepEqual(await composed.router.call('session:workflow-runs', { sessionId }), { runs: [{ runId: `run-${sessionId}` }] });
  assert.deepEqual(await composed.router.call('links:get'), { [sessionId]: { paneId: 'pane-1' } });
  assert.deepEqual(await composed.router.call('accounts:read-emails'), { personal: 'phone@example.test' });
  assert.deepEqual(await composed.router.call('artifacts:thumb', { path: transcriptPath, mtimeMs: 1, kind: 'pdf' }), { ok: true, thumbPath: '/tmp/thumb.png' });
  assert.deepEqual(calls, [{ path: transcriptPath, mtimeMs: 1, kind: 'pdf' }]);

  assert.deepEqual(await composed.router.call('capabilities:permission-mode', { paneId: 'pane-1' }), { mode: 'acceptEdits', paneId: 'pane-1' });
  assert.deepEqual(await composed.router.call('capabilities:cycle-permission-mode', { paneId: 'pane-1', workspaceId: 'ws-1' }), { ok: true, mode: 'plan', paneId: 'pane-1', workspaceId: 'ws-1' });
  assert.deepEqual(await composed.router.call('resume-session', { id: sessionId, detectedHome: 'personal' }), { kind: 'claude', payload: { id: sessionId, detectedHome: 'personal' } });
  assert.deepEqual(await composed.router.call('session:takeover', { sessionId }), { adopted: sessionId });
  assert.deepEqual(await composed.router.call('voice:voices'), ['marin']);
  assert.deepEqual(await composed.router.call('voice:token', { voice: 'marin' }), { ok: true, voice: 'marin', token: 'ephemeral' });
  assert.deepEqual(await composed.router.call('whisper:transcribe', { buffer: [1], mimeType: 'audio/webm' }), { ok: true, text: 'heard-audio/webm' });

  await assert.rejects(
    composed.router.call('daemon:get-banner'),
    /RPC method 'daemon:get-banner' is not available in the headless composition/,
  );
  await assert.rejects(
    composed.router.call('terminal:get-state'),
    /RPC method 'terminal:get-state' is not available in the headless composition/,
  );
});

test('delegated sessions refuse every phone write entry point', async (t) => {
  const isolated = await fixture(t);
  const providers = baseProviders(isolated.root, path.join(isolated.root, 'unused.jsonl'));
  providers.sidebar.isDelegated = (id) => id === 'child';
  let lostPin = false;
  providers.sidebar.isDelegatedPane = (id) => id === 'child-pane' || lostPin;
  const unexpected = () => { assert.fail('a delegated write reached the session service'); };
  const composed = await composeServer({ userDataDir: isolated.userDataDir, env: isolated.env, ...providers,
    sessionSend: { emitter: new EventEmitter(), send: unexpected, answerMenu: unexpected, cyclePermissionMode: unexpected, sendNow: unexpected, interrupt: unexpected,
      async giveBackKeyboard() { lostPin = true; } },
    terminalBridge: { emitter: new EventEmitter(), start: async () => {}, close() {}, sendInput: unexpected },
    launchActions: { resumeSession: unexpected, resumeProviderSession: unexpected }, takeoverHandler: unexpected,
    usage: { getUsage: async () => ({}) }, capabilities: { get: async () => ({}) }, workflowRuns: { runsForSession: async () => [] },
  });
  t.after(() => composed.close());
  await assert.rejects(composed.router.call('session:send', { sessionId: 'child', text: 'write' }), /read-only/);
  for (const [method, payload] of [
    ['session:menu-answer', { sessionId: 'child' }], ['session:interrupt', { paneId: 'child-pane' }],
    ['session:send-now', { paneId: 'child-pane' }], ['session:send-now', { sessionId: 'child', paneId: 'other-pane' }],
    ['capabilities:cycle-permission-mode', { paneId: 'child-pane' }], ['resume-session', { id: 'child' }], ['session:takeover', { sessionId: 'child' }],
  ]) assert.match((await composed.router.call(method, payload)).reason, /read-only/, method);
  assert.match((await composed.router.call('session:interrupt', { paneId: 'p' })).reason, /read-only/);
});

test('phone can send to a helper resumed as a live TUI while headless helpers remain read-only', async (t) => {
  const isolated = await fixture(t);
  const providers = baseProviders(isolated.root, null);
  const history = new EventEmitter();
  history.listSessions = async () => ['resumed', 'headless'].map((id) => ({ id, title: id, project: 'Synthetic project', entrypoint: 'sdk-cli', lastActive: '2026-10-11 10:00' }));
  history.sessionHomes = async () => ({});
  const subscription = new EventEmitter(); subscription.close = () => {};
  providers.sidebar = require('../../src/main/sidebar-bridge.js').createSidebarBridge({ history, providerHistory: null, providerSessionLinker: null, delegationIndex: null,
    createControlClient: () => ({
      bootstrap: async () => ({ subscription, snapshot: { panes: ['resumed', 'headless'].map((id) => ({ pane_id: id, agent: 'claude', agent_session: { kind: 'id', value: id } })) } }),
      processInfo: async (id) => ({ foreground_processes: [{ pid: 123, argv: ['claude.exe', ...(id === 'headless' ? ['-p'] : []), '--resume', id] }] }),
    }),
  });
  const sent = [];
  const composed = await composeServer({ userDataDir: isolated.userDataDir, env: isolated.env, ...providers,
    sessionSend: { emitter: new EventEmitter(), send: async (request) => { sent.push(request); return { ok: true }; } },
    terminalBridge: { emitter: new EventEmitter(), start: async () => {}, close() {} },
    usage: { getUsage: async () => ({}) }, capabilities: { get: async () => ({}) }, workflowRuns: { runsForSession: async () => [] },
  });
  t.after(() => composed.close());
  await new Promise((resolve) => setTimeout(resolve, 30));
  const snapshot = await composed.router.call('sidebar:get-state');
  const rows = snapshot.model.projects.flatMap((p) => p.sessions);
  assert.equal(rows.find((row) => row.id === 'resumed').isLiveInteractive, true);
  assert.deepEqual(await composed.router.call('session:send', { sessionId: 'resumed', text: 'Synthetic request' }), { ok: true });
  assert.equal(sent.length, 1);
  await assert.rejects(composed.router.call('session:send', { sessionId: 'headless', text: 'Should refuse' }), /read-only/);
  assert.equal(sent.length, 1);
});

test('phone delegation reads expire closed parents through the same bridge as desktop', async (t) => {
  const { createSidebarBridge } = require('../../src/main/sidebar-bridge.js');
  const isolated = await fixture(t);
  const providers = baseProviders(isolated.root, path.join(isolated.root, 'unused.jsonl'));
  const now = Date.now(); let onEvent;
  const childId = '90000000-0000-4000-8000-000000000001';
  const child = { id: childId, provider: 'codex', lastWriteMs: now - 3600000, signal: { working: true, lastSignalMs: now - 3600000 } };
  const parent = { id: 'sample-parent', isLive: true, ownerEvidence: { lastWriteMs: now - 3600000 }, background: { tasks: [
    { id: 'watch', kind: 'monitor', status: 'running', blocking: true, startedMs: now - 3600000, lastSignalMs: now - 3600000 },
    { id: 'review', kind: 'command', command: `codex exec resume ${childId} "Review sample"`, status: 'running', startedMs: now - 3600000, lastSignalMs: now - 3600000 },
  ] } };
  const history = new EventEmitter(); history.listSessions = async () => [parent]; history.sessionHomes = async () => ({});
  const subscription = new EventEmitter(); subscription.close = () => {};
  const sidebar = createSidebarBridge({ history, providerHistory: null, providerSessionLinker: null,
    delegationIndex: { scan: async () => ({ parents: [parent], providers: [child] }), close() {} },
    createControlClient: () => ({ bootstrap: async (options) => { onEvent = options.onEvent; return { subscription, snapshot: { panes: [{ pane_id: 'sample-pane', agent: 'claude', agent_session: { value: parent.id } }] } }; } }),
  });
  providers.sidebar = sidebar;
  const composed = await composeServer({ userDataDir: isolated.userDataDir, env: isolated.env, ...providers,
    terminalBridge: { emitter: new EventEmitter(), start: async () => {}, close() {} },
    usage: { getUsage: async () => ({}) }, capabilities: { get: async () => ({}) }, workflowRuns: { runsForSession: async () => [] },
  });
  t.after(() => composed.close()); await sidebar.start();
  assert.equal((await composed.router.call('orchestration:list-delegations'))[0].active, true);
  assert.equal((await composed.router.call('orchestration:list-delegations'))[0].agents[0].state, 'quiet');
  onEvent({ event: 'pane.closed', data: { pane_id: 'sample-pane' } });
  const desktop = sidebar.listDelegations();
  assert.equal(desktop[0].active, false); assert.equal(desktop[0].visible, false);
  assert.equal(desktop[0].tasks[0].status, 'ended with session');
  assert.equal(desktop[0].agents[0].state, 'ended');
  assert.deepEqual(await composed.router.call('orchestration:list-delegations'), desktop);
});

test('the server answers before the Files index is built, and a failed index does not end it', { timeout: 60_000 }, async (t) => {
  const isolated = await fixture(t);
  const warned = [];
  let fail;
  const index = new Promise((resolve, reject) => { fail = reject; });
  index.catch(() => {});
  const composed = await composeServer({ ...isolated, ...baseProviders(isolated.root, null),
    artifacts: { list: () => index, isServable: () => false },
    artifactsWarmMs: 1, logger: { warn: (line) => warned.push(String(line)), info() {}, error() {}, log() {} },
    sessionSend: { emitter: new EventEmitter() },
    terminalBridge: { emitter: new EventEmitter(), start() {}, close() {} },
  });
  t.after(() => composed.close());
  // Here the server is up, and the index has not ended: it ends only now.
  fail(new Error('disk'));
  await until(() => warned.some((line) => /Files index did not build: disk/.test(line)), 'the line about the index');
});

test('phone usage reads a configured Gemini binary and returns the profile id with both allowances', async t => {
  const isolated = await fixture(t);
  const { env, root } = isolated;
  Object.assign(env, { PATH: '', LOCALAPPDATA: root, HARBOR_NO_USAGE_FETCH: '0', HARBOR_E2E: '0', HARBOR_AGY_BIN: '', HARBOR_GEMINI_BIN: '' });
  await fs.writeFile(env.HARBOR_CONFIG_FILE, JSON.stringify({ version: 1,
    providers: { gemini: { enabled: true, bin: process.execPath } },
    profiles: [{ id: 'sky', provider: 'gemini', configHome: root, label: 'Sky', letter: 'S', color: '#2176AA', email: null, isDefault: true }],
  }));
  const reset_time = new Date(Date.now() + 3600000).toISOString();
  await fs.writeFile(path.join(env.HARBOR_CONTEXT_DIR, 'gemini-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.json'), JSON.stringify({
    home: root, quotaAtMs: Date.now(), quota: { 'gemini-5h': { remaining_fraction: 0.75, reset_time }, 'gemini-weekly': { remaining_fraction: 0.5, reset_time } },
  }));
  const composed = await composeServer({ ...isolated, ...baseProviders(root, null),
    sessionSend: { emitter: new EventEmitter() }, terminalBridge: { emitter: new EventEmitter(), start() {}, close() {} },
    usage: { getUsage: async () => ({ unavailable: true }) },
  });
  t.after(() => composed.close());
  const { sky } = await composed.router.call('usage:get-all');
  assert.deepEqual([sky.fiveHourPct, sky.weeklyPct], [25, 50]);
});

test('phone launch and reopen carry the chosen access and folders to the recorded provider', async t => {
  const isolated = await fixture(t);
  const providers = baseProviders(isolated.root, null);
  const folder = isolated.root, extra = isolated.userDataDir;
  providers.sidebar.getState = () => ({ model: { projects: [{ sessions: [{ cwd: folder }, { cwd: extra }] }] } });
  providers.sidebar.getSessionMeta = async id => ({ provider: id, cwd: folder, profileId: 'own' });
  const composed = await composeServer({ ...isolated, ...providers,
    sessionSend: { emitter: new EventEmitter() },
    launchActions: { newSession: async p => p, resumeProviderSession: async p => p },
    terminalBridge: { emitter: new EventEmitter(), start() {}, close() {} },
  });
  t.after(() => composed.close());
  for (const provider of ['codex', 'gemini']) {
    const choices = { permission: 'ask', addDirs: [extra], search: provider === 'codex' };
    const launched = await composed.router.call('new-session', { provider, folder, ...choices });
    assert.deepEqual([launched.permission, launched.addDirs, Boolean(launched.search)], ['ask', [extra], choices.search]);
    const overrides = { model: 'test', effort: 'low', permission: 'ask', ...(provider === 'gemini' ? { addDirs: [extra] } : {}) };
    const resumed = await composed.router.call('resume-session', { id: provider, overrides });
    assert.deepEqual(resumed.overrides, overrides);
    assert.equal(resumed.profileId, 'own');
    await assert.rejects(composed.router.call('new-session', { provider, folder, addDirs: [os.tmpdir()] }), /candidate/);
  }
});
