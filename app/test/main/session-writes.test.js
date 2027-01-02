'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Run the desktop registrations without booting Electron or opening a pane.
function desktop(sidebarBridge, deps = {}) {
  const source = fs.readFileSync(require.resolve('../../src/main/index.js'), 'utf8');
  const handlers = new Map();
  const launch = source.slice(source.indexOf('async function workflowRefusal'), source.indexOf('function runNewSessionIntent'));
  vm.runInNewContext(launch + source.slice(source.indexOf('  const handleSurely ='), source.indexOf('  const diagPath =')), {
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    sidebarBridge, STILL_READING: 'waiting', liveAskFor: async () => null, ASKING_PROVIDERS: new Set(),
    ...deps,
  });
  return (channel, payload) => handlers.get(channel)(null, payload);
}

test('workflow commands check the selected session and the fresh pane independently', async () => {
  const current = { sessionId: 'old', pane: { paneId: 'p' } };
  const fresh = { paneId: 'new-pane' };
  let deny, ready;
  const sent = [];
  const call = desktop({
    sure: async ({ sessionId }) => deny !== sessionId,
    isDelegated: () => false, isDelegatedPane: id => deny === id,
    getSessionMeta: async () => ({ path: 'fixture' }),
  }, {
    ...require('../../src/main/workflows.js'),
    resolveWorkflowLaunch: () => ({ cwd: 'folder' }), harborConfig: {},
    fs: { stat: async () => ({ isDirectory: () => true, size: 1 }) },
    sessionSend: { paneIdSet: () => new Set(), waitForClaudeReady: async () => true,
      send: async payload => { sent.push(payload.sessionId); return { ok: true }; } },
    waitForHandoffPath: async () => 'file', launchActions: { newSession: async () => ({}) },
    revealNewSessionWindow: async options => { ready = options.onPaneReady('new', fresh); },
    sendToRenderer() {},
  });
  for (deny of ['old', 'p', 'new', 'new-pane', null]) {
    sent.length = 0;
    ready = null;
    await call('workflow:run', { id: 'handoff', current });
    await ready;
    assert.deepEqual(sent, !deny ? ['old', 'new'] : deny.startsWith('new') ? ['old'] : []);
  }
});

test('interrupt checks the pane again after handing back the keyboard', async () => {
  let readOnly = false;
  const keys = [], stopped = [];
  const call = desktop({ sure: async () => true, isDelegatedPane: () => readOnly }, {
    screenControl: Promise.resolve({ interrupt: id => stopped.push(id) }),
    sessionSend: { async giveBackKeyboard() { assert.deepEqual(stopped, ['p']); readOnly = true; } },
    terminalBridge: { sendInput: (id, key) => keys.push(key) },
  });
  await call('session:interrupt', { paneId: 'p' });
  assert.deepEqual(stopped, ['p']);
  assert.deepEqual(keys, []);
});

test('desktop menu polling waits for the catalog and returns no card for an uncertain or delegated target', async () => {
  const target = { sessionId: 's', pane: { paneId: 'p' } };
  const events = [];
  let state;
  const call = desktop({
    sure: async payload => { assert.equal(payload, target); events.push('check'); return state !== 'waiting'; },
    isDelegated: id => id === 's' && state === 'session',
    isDelegatedPane: id => id === 'p' && state === 'pane',
  }, { sessionSend: { getMenu() { events.push('poll'); return 'card'; } } });
  for (state of ['waiting', 'session', 'pane', 'ready']) {
    assert.equal(await call('session:menu-state', target), state === 'ready' ? 'card' : null);
  }
  assert.deepEqual(events, ['check', 'check', 'check', 'check', 'poll']);
});
