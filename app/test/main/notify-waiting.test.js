'use strict';

// Who is told about: a pane that still exists, once; a Gemini window as a Codex
// one; and a question that comes before a chat has written anything.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createNotifier, createWindowStatus, ASKING_PROVIDERS } = require('../../src/main/notify.js');

function makeNotifier(panes = {}) {
  const calls = [];
  const badges = [];
  const notifier = createNotifier({
    notify: (title, body) => calls.push(body),
    setBadgeCount: (count) => badges.push(count),
    getPaneState: (paneId) => panes[paneId] || null,
  });
  return { notifier, calls, badges, panes };
}
const event = (pane_id, agent_status) => ({ event: 'pane.agent_status_changed', data: { pane_id, agent_status, title: pane_id } });

test('a pane that closed before its notification was due is not announced or counted', () => {
  for (const status of ['blocked', 'idle']) {
    const { notifier, calls, badges, panes } = makeNotifier({ p: { alive: true, sessionId: 's1' } });
    notifier.onAgentStatusChanged(event('p', 'working'));
    notifier.onAgentStatusChanged(event('p', status));
    panes.p = { alive: false };
    notifier._flushNow();
    assert.deepEqual(calls, [], status);
    assert.equal(badges.at(-1), 0, status);
    notifier.destroy();
  }
});

test('a pane that went away drops what was waiting for it', () => {
  const { notifier, badges, panes } = makeNotifier({ p: { alive: true } });
  notifier.onAgentStatusChanged(event('p', 'working'));
  notifier.onAgentStatusChanged(event('p', 'blocked'));
  panes.p = { alive: false };
  notifier.onBackgroundChanged();
  assert.equal(notifier._pendingCount(), 0);
  assert.equal(badges.at(-1), 0);
  notifier.destroy();
});

test('a pane that moved to another conversation does not announce the old one', () => {
  const { notifier, calls, panes } = makeNotifier({ p: { alive: true, sessionId: 'old' } });
  notifier.onAgentStatusChanged(event('p', 'working'));
  notifier.onAgentStatusChanged(event('p', 'blocked'));
  panes.p = { alive: true, sessionId: 'new' };
  notifier._flushNow();
  assert.deepEqual(calls, []);
  // A pane that only now learned its id is the same conversation.
  panes.q = { alive: true, sessionId: null };
  notifier.onAgentStatusChanged(event('q', 'working'));
  notifier.onAgentStatusChanged(event('q', 'blocked'));
  panes.q = { alive: true, sessionId: 'named' };
  notifier._flushNow();
  assert.equal(calls.length, 1);
  notifier.destroy();
});

const collect = () => {
  const said = [];
  const report = createWindowStatus((e) => said.push([e.data.pane_id, e.data.agent_status]));
  return { said, report };
};

test('a question before the first message is reported, without waiting for a transcript', () => {
  const { said, report } = collect();
  report('pane:p', { paneId: 'p', asks: true });
  report('pane:p', { paneId: 'p', asks: true });
  assert.deepEqual(said, [['p', 'blocked']]);
});

test('answering it takes the wait back, under the old id or the one the chat then gets', () => {
  for (const id of ['pane:p', 'real-id']) {
    const { said, report } = collect();
    report('pane:p', { paneId: 'p', asks: true });
    report(id, { paneId: 'p', asks: false });
    report(id, { paneId: 'p', asks: false });
    assert.deepEqual(said, [['p', 'blocked'], ['p', 'working']], id);
  }
});

test('a window that has said nothing yet stays quiet', () => {
  const { said, report } = collect();
  report('pane:p', { paneId: 'p', asks: false });
  report('s', { working: true });
  assert.deepEqual(said, []);
});

test('Gemini windows report their questions and have the bell, as Codex windows do', () => {
  assert.deepEqual([...ASKING_PROVIDERS].sort(), ['codex', 'gemini']);
  const main = fs.readFileSync(path.join(__dirname, '../../src/main/index.js'), 'utf8');
  assert.match(main, /if \(ASKING_PROVIDERS\.has\(payload\?\.provider\)\) codexWindowStatus\(payload\.sessionId/);
  const tile = fs.readFileSync(path.join(__dirname, '../../src/renderer/stage/SessionTile.jsx'), 'utf8');
  assert.match(tile, /\['claude', 'codex', 'gemini'\]\.includes\(session\.provider \|\| 'claude'\) \? <MuteBell/);
});
