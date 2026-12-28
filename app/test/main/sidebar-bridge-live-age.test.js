'use strict';

// A live pane with no history row (never prompted, or its id not known yet) is
// aged by the keeper's own clock. The daemon client reports that clock once a
// minute (`pane.active`), so the row keeps up; a session with a transcript is
// aged by that, and its pane's clock is not worth sending the rail for.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createSidebarBridge } = require('../../src/main/sidebar-bridge.js');

test('the clock moves a row with no history, and re-sends nothing for one that has it', async (t) => {
  const start = '2026-12-25T06:00:00.000Z';
  const later = '2026-12-25T07:30:00.000Z';
  const history = new EventEmitter();
  Object.assign(history, {
    listSessions: async () => [{ id: 'known', project: 'P', title: 'Known', provider: 'claude', lastActiveMs: Date.parse(start), cwd: '/p' }],
    sessionHomes: async () => ({}), close() {},
  });
  let onEvent;
  const client = {
    bootstrap: async (options) => {
      onEvent = options.onEvent;
      const subscription = new EventEmitter();
      subscription.close = () => {};
      const pane = (id, session) => ({ pane_id: id, workspace_id: 'w', agent: 'claude', agent_session: session ? { kind: 'id', value: session } : null, last_activity_at: start, created_at: start });
      return { snapshot: { workspaces: [{ workspace_id: 'w', label: 'P', cwd: '/p' }], panes: [pane('fresh', null), pane('old', 'known')] }, subscription };
    },
  };
  const bridge = createSidebarBridge({ history, providerHistory: null, providerSessionLinker: null, delegationIndex: null, createControlClient: () => client });
  t.after(() => bridge.close());
  bridge.emitter.on('error', () => {});
  await bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  let updates = 0;
  bridge.emitter.on('update', () => { updates += 1; });
  const rowOf = (paneId) => bridge.getState().model.projects.flatMap((p) => p.sessions).find((row) => row.live?.paneId === paneId || row.paneId === paneId);
  assert.equal(rowOf('fresh')?.lastActiveMs, Date.parse(start));

  onEvent({ event: 'pane.active', data: { pane_id: 'old', last_activity_at: later } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(updates, 0, 'nothing to show for a session with a transcript');
  onEvent({ event: 'pane.active', data: { pane_id: 'fresh', last_activity_at: later } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(updates, 1);
  assert.equal(rowOf('fresh').lastActiveMs, Date.parse(later));
});
