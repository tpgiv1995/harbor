'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const { EventEmitter } = require('node:events');
const { fixture, row, pane, tick, rowsOf } = require('./sidebar-round3-fixture.cjs');

test('live resumed helper TUIs are drivable but print, exec and batch workers stay read-only', async (t) => {
  const helpers = [row('codex', { provider: 'codex', lineage: { kind: 'exec' } }), row('claude', { entrypoint: 'sdk-cli' }),
    row('print', { entrypoint: 'sdk-cli' }), row('exec', { provider: 'codex', lineage: { kind: 'exec' } }), row('batch', { title: 'BATCH TITLE: Worker' })];
  const argv = { codex: ['codex.exe', 'resume', 'codex'], claude: ['node', 'claude.js', '--resume', 'claude'], print: ['claude', '-p', '--resume', 'print'], exec: ['codex', 'exec', 'resume', 'exec'], batch: ['claude', '--resume', 'batch'] };
  const { bridge, emit } = await fixture(t, { rows: helpers, panes: helpers.map((r) => pane(r.id, r.id, r.provider || 'claude')), argv });
  assert.equal(bridge.getSession('codex').isLiveInteractive, true);
  assert.equal(bridge.getSession('claude').isLiveInteractive, true);
  for (const id of ['codex', 'claude']) { assert.equal(bridge.isDelegated(id), false); assert.equal(bridge.isDelegatedPane(id), false); }
  for (const id of ['print', 'exec', 'batch']) assert.equal(bridge.isDelegated(id), true);
  assert.equal(bridge.notificationState('codex').delegatedBy, null);
  argv.codex = ['codex.exe', 'exec', 'resume', 'codex'];
  emit({ event: 'pane.agent_detected', data: { pane_id: 'codex', agent: 'codex' } }); await tick();
  assert.equal(bridge.isDelegatedPane('codex'), true, 'replacement headless process revokes input without waiting for the poll');
});

// 2027-01-02: the titler asks about 10,000 sessions in one go; each answer resolved every pane again and froze typing.
test('asking about thousands of sessions in one go resolves the panes once, and the next turn sees what changed', async (t) => {
  let resolved = 0; let named = 'one';
  const linker = { emitter: new EventEmitter(), start() {}, stop() {}, apply: (panes) => { resolved += 1; return panes.map((p) => (p.pane_id === 'p' ? { ...p, agent_session: { kind: 'id', value: named } } : p)); }, get: () => null, all: () => ({}), resolveNow: async () => {}, resolveTitlesNow: async () => {}, close: () => {} };
  const { bridge } = await fixture(t, { rows: [row('one', { entrypoint: 'sdk-cli' }), row('two')], panes: [pane('p', null)], linker, argv: { p: ['claude', '-p'] } });
  const before = resolved;
  const first = Array.from({ length: 5000 }, (_, i) => bridge.isDelegated(i ? `other-${i}` : 'one'));
  assert.equal(first[0], true);
  assert.ok(resolved - before <= 1, `${resolved - before} times for 5,000 questions`);
  named = 'two'; await null;
  const again = resolved; bridge.isDelegated('two');
  assert.equal(resolved - again, 1, 'nothing is kept for the next turn');
});
