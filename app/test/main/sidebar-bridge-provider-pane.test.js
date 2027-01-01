'use strict';
// Codex has no status line of its own, so a window asks the bridge whether a live
// pane holds its session, and since when. A pane names its session either way: the
// daemon reports it, or the provider linker pairs it. A pane of another agent, or
// on another session, never answers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSidebarBridge } = require('../../src/main/sidebar-bridge.js');
const { createNotifier } = require('../../src/main/notify.js');

function fakeHistory() {
  const history = new EventEmitter();
  history.listSessions = async () => [];
  history.sessionHomes = async () => ({});
  history.sessionMeta = async () => ({});
  history.sessionPreview = async () => '';
  history.close = () => {};
  return history;
}

function fakeClient() {
  const subscription = new EventEmitter();
  subscription.close = () => {};
  return {
    bootstrap: async () => ({
      snapshot: {
        workspaces: [{ workspace_id: 'w1', label: 'proj', cwd: '/w/proj' }],
        panes: [
          { pane_id: 'p1', workspace_id: 'w1', agent: 'codex', created_at: '2026-10-15T12:00:00.000Z', agent_session: { kind: 'id', value: 'codex-named' } },
          { pane_id: 'p2', workspace_id: 'w1', agent: 'codex', created_at: '2026-10-15T13:00:00.000Z' },
          { pane_id: 'p3', workspace_id: 'w1', agent: 'claude', pid: 300, created_at: '2026-10-15T12:00:00.000Z', agent_session: { kind: 'id', value: 'claude-1' } },
        ],
      },
      subscription,
    }),
  };
}

function fakeLinker(links) {
  return {
    emitter: new EventEmitter(),
    apply: (panes) => panes.map((pane) => (links[pane.pane_id] && !pane.agent_session
      ? { ...pane, agent_session: { agent: pane.agent, kind: 'id', source: 'harbor:provider-link', value: links[pane.pane_id] } }
      : pane)),
    get: (paneId) => links[paneId] || null,
    resolveNow: () => false,
    start: () => {},
    close: () => {},
  };
}

test('the live pane that holds a Codex session says since when; nothing else does', async () => {
  const links = { p2: 'codex-linked' };
  const bridge = createSidebarBridge({
    history: fakeHistory(), providerHistory: null, providerSessionLinker: fakeLinker(links), createControlClient: () => fakeClient(), historyRetryMs: [10_000],
  });
  bridge.emitter.on('error', () => {});
  await bridge.start();
  assert.equal(bridge.codexPaneSince('codex-named'), Date.parse('2026-10-15T12:00:00.000Z'));
  assert.equal(bridge.codexPaneSince('codex-linked'), Date.parse('2026-10-15T13:00:00.000Z'));
  assert.equal(bridge.codexPaneSince('claude-1'), null, 'not a Codex pane');
  assert.equal(bridge.codexPaneSince('codex-elsewhere'), null);
  delete links.p2;
  assert.equal(bridge.codexPaneSince('codex-linked'), null, 'its Codex left');
  bridge.close();
});

test('a status change of a session outside Harbor reaches its row, and a session in a pane here is not one', async () => {
  const history = fakeHistory();
  history.listSessions = async () => ['outside', 'claude-1', 'after-clear'].map((id) => ({ id, title: id, project: 'proj', cwd: '/w/proj', lastActive: '2026-10-15T12:00:00.000Z' }));
  const says = (sessionId, pid, status, rest = {}) => [sessionId, { sessionId, pid, entrypoint: 'cli', status, waitingFor: null, ...rest }];
  const statuses = new Map([says('outside', 100, 'working'), says('claude-1', 300, 'blocked')]);
  const bridge = createSidebarBridge({
    history, providerHistory: null, delegationIndex: null, createControlClient: () => fakeClient(), historyRetryMs: [10_000],
    liveSessions: { get: (id) => statuses.get(id) || null },
  });
  bridge.emitter.on('error', () => {});
  await bridge.start();
  const outside = () => Object.fromEntries(bridge.getState().model.projects.flatMap((project) => project.sessions).map((row) => [row.id, row.outside]));
  assert.deepEqual([outside().outside, outside()['claude-1']], [{ status: 'working', waitingFor: null }, null]);
  // The one in a pane here waits too, with its window closed, until it is answered.
  const waits = () => bridge.getState().model.projects.flatMap((project) => project.sessions).filter((row) => row.waits).map((row) => row.id);
  assert.deepEqual(waits(), ['claude-1']);
  statuses.set(...says('claude-1', 300, 'working'));
  bridge.outsideChanged(['claude-1']);
  assert.deepEqual(waits(), []);
  let updates = 0;
  bridge.emitter.on('update', () => { updates += 1; });
  statuses.set(...says('outside', 100, 'blocked', { waitingFor: 'permission prompt' }));
  bridge.outsideChanged(['outside', 'claude-1', 'never-heard-of']);
  assert.deepEqual([outside().outside, outside()['claude-1'], updates], [{ status: 'blocked', waitingFor: 'permission prompt' }, null, 1]);
  statuses.set(...says('outside', 100, 'working', { entrypoint: 'sdk-cli' }));
  bridge.outsideChanged(['outside']);
  assert.equal(outside().outside, null, "a headless run is its launcher's to speak for");
  // /clear in the pane here: its process holds a new session, the pane keeps the old id.
  for (const entry of [says('after-clear', 300, 'working'), says('after-clear', 999, 'working', { held: ['claude-1'] })]) {
    statuses.set(...entry);
    bridge.outsideChanged(['after-clear']);
    assert.equal(outside()['after-clear'], null, 'it runs in a pane here');
  }
  statuses.set(...says('after-clear', 999, 'working'));
  bridge.outsideChanged(['after-clear']);
  assert.equal(outside()['after-clear'].status, 'working', 'the same entry of a process no pane runs');
  bridge.close();
});

test('a Gemini window with a request up waits for you, by the record this launch wrote', async () => {
  const waits = new Map();
  const at = Date.parse('2026-10-15T13:00:00.000Z');
  const client = () => ({
    bootstrap: async () => {
      const boot = await fakeClient().bootstrap();
      boot.snapshot.panes.push({ pane_id: 'g1', workspace_id: 'w1', agent: 'gemini', created_at: new Date(at).toISOString() });
      return boot;
    },
  });
  const history = fakeHistory();
  history.listSessions = async () => [{ id: 'gem-1', title: 'A', project: 'proj', lastActive: '2026-10-15T13:00:00.000Z', provider: 'gemini' }];
  const bridge = createSidebarBridge({
    history, providerHistory: null, providerSessionLinker: fakeLinker({ g1: 'gem-1' }), createControlClient: client, historyRetryMs: [10_000],
    geminiWaits: { get: (id) => waits.get(id) || null },
  });
  bridge.emitter.on('error', () => {});
  await bridge.start();
  const row = () => bridge.getState().model.projects.flatMap((project) => project.sessions).find((session) => session.id === 'gem-1');
  const status = () => bridge.paneStatuses(['gem-1']).map((data) => [data.pane_id, data.agent_status, data.waiting_for]);
  waits.set('gem-1', { waits: true, atMs: at + 5000 });
  bridge.outsideChanged(['gem-1']);
  assert.equal(row().waits, true);
  assert.deepEqual(status(), [['g1', 'working', null], ['g1', 'blocked', 'permission prompt']]);
  // Nothing else tells the notifier about this pane, so its very first request must be enough for a toast and the badge.
  const badges = [];
  const notifier = createNotifier({ notify() {}, setBadgeCount: (count) => badges.push(count), isWindowFocused: () => false });
  for (const data of bridge.paneStatuses(['gem-1'])) notifier.onAgentStatusChanged({ data });
  assert.deepEqual(badges, [1]);
  waits.set('gem-1', { waits: false, atMs: at + 6000 });
  bridge.outsideChanged(['gem-1']);
  assert.equal(row().waits, false);
  assert.deepEqual(status(), [['g1', 'working', null]]);
  waits.set('gem-1', { waits: false, idle: true, atMs: at + 7000 });
  bridge.outsideChanged(['gem-1']);
  assert.equal(row().agentStatus, 'idle');
  assert.deepEqual(status(), [['g1', 'idle', null]]);
  waits.set('gem-1', { working: true, waits: false, atMs: at + 8000 });
  bridge.outsideChanged(['gem-1']);
  assert.equal(row().agentStatus, 'working');
  assert.equal(bridge.notificationState('g1').working, true);
  waits.set('gem-1', { waits: true, atMs: at - 5000 });
  assert.deepEqual(status(), [], 'left over from an earlier launch');
  await bridge.close();
});
