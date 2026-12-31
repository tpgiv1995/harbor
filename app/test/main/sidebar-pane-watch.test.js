'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const { EventEmitter } = require('node:events');
const { fixture, row, pane, tick, rowsOf } = require('./sidebar-round3-fixture.cjs');
const { createLinkRegistry } = require('../../src/main/session-send.js');

test('panes-changed fires even when a new pane adds no rail row', async (t) => {
  const { bridge, emit } = await fixture(t);
  const updates = []; const sets = [];
  bridge.emitter.on('update', (update) => updates.push(update));
  bridge.emitter.on('panes-changed', () => sets.push(bridge.getLivePaneIds()));
  emit({ event: 'pane.created', data: { pane: { ...pane('unlabelled', null), workspace_id: 'no-label' } } });
  assert.equal(updates.length, 0);
  assert.deepEqual(sets, [['unlabelled']]);
  emit({ event: 'pane.updated', data: { pane: { pane_id: 'unlabelled', terminal_title: 'Still no row' } } });
  assert.equal(sets.length, 1, 'title changes do not rebuild subscriptions');
  emit({ event: 'pane.closed', data: { pane_id: 'unlabelled' } });
  assert.deepEqual(sets.at(-1), []);
  const source = require('node:fs').readFileSync(require.resolve('../../src/main/index.js'), 'utf8');
  assert.match(source, /on\('panes-changed', \(\) => notifier.onBackgroundChanged\(\)\)/);
});

test('a session whose terminal closes is told as ended, by its own id', async (t) => {
  const { bridge, emit } = await fixture(t);
  const closed = [];
  bridge.emitter.on('pane-closed', (fact) => closed.push(fact));
  emit({ event: 'pane.created', data: { pane: { ...pane('p-g', 'gemini'), agent_session: { kind: 'id', value: 'gem-1' } } } });
  emit({ event: 'pane.closed', data: { pane_id: 'p-g' } });
  assert.deepEqual(closed, [{ paneId: 'p-g', sessionId: 'gem-1' }]);
  const source = require('node:fs').readFileSync(require.resolve('../../src/main/index.js'), 'utf8');
  assert.match(source, /on\('pane-closed', \(\{ paneId, sessionId \}\) => paneLinks\?\.ended\(paneId, sessionId\)\)/);
});

test('an ended session has no pane and a time, until it is opened again', () => {
  const links = createLinkRegistry();
  let updates = 0;
  links.emitter.on('update', () => { updates += 1; });
  links.set('a', { paneId: 'p1', workspaceId: 'w' });
  links.ended('p1', 'a');
  assert.equal(links.get('a'), null);
  assert.ok(Math.abs(links.all().a.endedAt - Date.now()) < 5000);
  assert.equal('paneId' in links.all().a, false);
  links.set('a', { paneId: 'p2', workspaceId: 'w' });
  assert.deepEqual(links.all().a, { paneId: 'p2', workspaceId: 'w' });
  // Its old terminal closes after the new one is up (a move to another plan): nothing ended.
  links.ended('p1', 'a');
  assert.deepEqual(links.all().a, { paneId: 'p2', workspaceId: 'w' });
  // One whose link has run out is known by the session the pane held.
  links.ended('p9', 'b');
  assert.ok(links.all().b.endedAt);
  assert.equal(updates, 4, 'and a close that concerns no session says nothing');
  links.ended('p10');
  assert.equal(updates, 4);
});
