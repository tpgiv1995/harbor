'use strict';

// A Codex or Gemini chat that has no record yet is still on a plan: the pane
// says which home it started in. Without it the row's menus and commands came
// from whichever plan is the default.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createSidebarBridge } = require('../../src/main/sidebar-bridge.js');

const home = (name) => path.join(path.sep === '\\' ? 'C:\\homes' : '/homes', name);
const profiles = [
  { id: 'birch', provider: 'codex', isDefault: true, configHome: home('.codex-birch') },
  { id: 'cedar', provider: 'codex', configHome: home('.codex-cedar') },
  { id: 'gem', provider: 'gemini', configHome: home('gem') },
  { id: 'main', provider: 'claude', isDefault: true, configHome: home('.claude') },
];

test('a live row that has no history yet carries the plan of its pane\'s home', async (t) => {
  const history = new EventEmitter();
  Object.assign(history, { listSessions: async () => [], sessionHomes: async () => ({}), close() {} });
  const subscription = new EventEmitter();
  subscription.close = () => {};
  const pane = (pane_id, agent, provider_home, extra = {}) => ({ pane_id, workspace_id: 'w1', agent, provider_home, created_at: '2026-10-15T12:00:00.000Z', ...extra });
  const client = {
    bootstrap: async () => ({
      snapshot: {
        workspaces: [{ workspace_id: 'w1', label: 'proj', cwd: '/w/proj' }],
        panes: [
          pane('p1', 'codex', home('.codex-cedar')),
          pane('p2', 'codex', `${home('.codex-cedar')}${path.sep}`, { agent_session: { kind: 'id', value: 'codex-new' } }),
          pane('p3', 'gemini', home('gem')),
          pane('p4', 'codex', home('.codex-elsewhere')),
          pane('p5', 'claude', undefined),
        ],
      },
      subscription,
    }),
  };
  const bridge = createSidebarBridge({ history, providerHistory: null, providerSessionLinker: null, delegationIndex: null, createControlClient: () => client, profiles, historyRetryMs: [10_000] });
  t.after(() => bridge.close());
  bridge.emitter.on('error', () => {});
  await bridge.start();
  const homes = Object.fromEntries(bridge.getState().model.projects.flatMap((project) => project.sessions).map((row) => [row.paneId, row.home]));
  assert.deepEqual(homes, { p1: 'cedar', p2: 'cedar', p3: 'gem', p4: null, p5: null });
});
