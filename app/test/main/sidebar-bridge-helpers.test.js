'use strict';

// What the bridge puts on a row, whose helper it is and whether it is pinned, stays there
// through a rename, and the background is looked at again when a pass asked for it
// (2026-12-26: a renamed helper could be written to until the next refresh).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createSidebarBridge } = require('../../src/main/sidebar-bridge.js');

const [LEAD, HELPER] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];

async function setup(t, scan) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-helpers-'));
  const row = (id, title) => ({ id, provider: 'claude', entrypoint: 'cli', title, project: 'Widget', lastActive: '2026-07-10 11:00', path: path.join(dir, `${id}.jsonl`), cwd: dir });
  const history = Object.assign(new EventEmitter(), { listSessions: async () => [row(LEAD, 'Lead'), row(HELPER, 'Helper')], sessionHomes: async () => ({}), close() {} });
  const subscription = Object.assign(new EventEmitter(), { close() {} });
  const bridge = createSidebarBridge({
    history, providerHistory: null, providerSessionLinker: null, delegationIndex: { scan, close() {} }, sessionNamesFile: path.join(dir, 'names.json'),
    createControlClient: () => ({ bootstrap: async () => ({ snapshot: { workspaces: [], panes: [] }, subscription }), dormantSessions: async () => ({}) }),
  });
  t.after(async () => { await bridge.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await bridge.start();
  return bridge;
}
const linked = { parents: [], providers: [], built: { groups: [], dispatches: [], delegatedBy: { [HELPER]: LEAD } } };

test('a rename leaves a helper a helper', async (t) => {
  const bridge = await setup(t, async () => linked);
  assert.equal(bridge.isDelegated(HELPER), true);
  const before = bridge.getHistoryRow(HELPER).delegatedBy;
  assert.equal(before, LEAD);
  assert.equal((await bridge.setSessionName(LEAD, 'My lead')).ok, true);
  assert.equal(bridge.getHistoryRow(LEAD).title, 'My lead');
  assert.equal(bridge.getHistoryRow(HELPER).delegatedBy, LEAD);
  assert.equal((await bridge.setSessionName(HELPER, 'My helper')).ok, true);
  assert.deepEqual([bridge.getHistoryRow(HELPER).title, bridge.getHistoryRow(HELPER).delegatedBy], ['My helper', LEAD]);
});

test('a pass that wants another one gets it without an event, and none after closing', async (t) => {
  let scans = 0;
  const bridge = await setup(t, async () => { scans += 1; return { ...linked, nextMs: scans < 3 ? 15 : null }; });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(scans, 3);
  await bridge.close();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(scans, 3);
});
