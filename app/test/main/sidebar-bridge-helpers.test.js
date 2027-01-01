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
const { mergeDelegationLinks } = require('../../src/main/providers/delegations.js');

const [LEAD, HELPER] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];

async function setup(t, scan, more = null, panes = [], extra = null) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-helpers-'));
  const row = (id, title) => ({ id, provider: 'claude', entrypoint: 'cli', title, project: 'Widget', lastActive: '2026-07-10 11:00', path: path.join(dir, `${id}.jsonl`), cwd: dir });
  const history = Object.assign(new EventEmitter(), { listSessions: async () => [row(LEAD, 'Lead'), row(HELPER, 'Helper')], sessionHomes: async () => ({}), close() {}, ...more?.(dir) });
  const subscription = Object.assign(new EventEmitter(), { close() {} });
  const { client = null, onSubscribe = null, ...options } = (typeof extra === 'function' ? extra(dir) : extra) || {};
  const bridge = createSidebarBridge({
    history, providerHistory: null, providerSessionLinker: null, delegationIndex: { scan, close() {} }, sessionNamesFile: path.join(dir, 'names.json'),
    createControlClient: () => ({ bootstrap: async ({ onEvent }) => { onSubscribe?.(onEvent); return { snapshot: { workspaces: [], panes }, subscription }; }, dormantSessions: async () => ({}), ...client }),
    ...options,
  });
  t.after(async () => { await bridge.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  bridge.emitter.on('error', () => {}); // the app logs them
  await bridge.start();
  return bridge;
}
const linked = { parents: [], providers: [], built: { groups: [], dispatches: [], delegatedBy: { [HELPER]: LEAD } } };

test('individual catalog lookups and outside links update the resident delegation scan', async t => {
  const { createDelegationIndex } = require('../../src/main/providers/delegations.js');
  const sent = [];
  class Worker extends EventEmitter {
    unref() {}
    terminate() {}
    postMessage(message) {
      if (!message.save) sent.push(structuredClone(message));
      setImmediate(() => this.emit('message', message.save ? { saved: true } :
        { parents: [], built: { groups: [], dispatches: [], delegatedBy: {} } }));
    }
  }
  const row = { id: LEAD, path: 'fixture.jsonl', provider: 'codex', title: 'job', lineage: { kind: 'cli' } };
  let file;
  const bridge = await setup(t, null, () => ({
    listSessions: async () => [row],
    look: async () => ({ [LEAD]: { state: 'known', row: { ...row, lineage: { kind: 'exec' } } } }),
  }), [], dir => {
    file = path.join(dir, 'links.json');
    return { delegationLinksFile: file, delegationIndex: createDelegationIndex({}, { WorkerClass: Worker }) };
  });
  assert.equal(sent[0].rows[0].lineage.kind, 'cli');
  await bridge.sure({ sessionId: LEAD });
  await bridge.refreshDelegations();
  await bridge.refreshDelegations();
  assert.equal(sent[1].rows?.[0].lineage.kind, 'exec');
  assert.equal(sent[2].rows, undefined);
  await mergeDelegationLinks(file, { [LEAD]: HELPER });
  await bridge.refreshDelegations();
  assert.equal(sent[3].linkUpdates[LEAD], HELPER);
  await mergeDelegationLinks(file, { [LEAD]: null });
  await bridge.refreshDelegations();
  assert.equal(sent[4].linkUpdates[LEAD], null);
});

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

// CATALOG.md, contract 1: Harbor opens on what it knew, and a link drawn by folder and
// time from half a list is saved for good.
test('until every file was asked for, saved links hold and none is drawn', async (t) => {
  let complete = false;
  let scans = 0;
  let history = null;
  const bridge = await setup(t, async () => { scans += 1; return linked; }, () => ({ isComplete: () => complete, on(...args) { history = this; return EventEmitter.prototype.on.apply(this, args); } }));
  assert.equal(scans, 0);
  assert.equal(bridge.isDelegated(HELPER), false);
  await bridge.refreshDelegations();
  assert.equal(scans, 0, 'an event of a live session does not start it either');
  complete = true;
  const done = new Promise((resolve) => bridge.emitter.once('history-refreshed', resolve));
  history.emit('history-changed');
  await done;
  assert.equal(scans, 1);
  assert.equal(bridge.isDelegated(HELPER), true);
});

const [NEW, OLD] = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
const pane = (id, created_at) => ({ pane_id: `p-${id[0]}`, agent: 'claude', agent_session: id, cwd: 'C:\\dev\\thing', created_at });
const later = new Date(Date.now() + 3_600_000).toISOString();

// What a look answers (history.js): the row as its file is now.
const looked = (id, entrypoint, more) => ({ state: 'known', row: { id, title: 'Looked at', project: 'Widget', lastActive: '2026-07-10 12:00', entrypoint, cwd: 'C:\\dev\\thing', ...more } });

test('a session is written to only after its own file was looked at', async (t) => {
  let complete = false;
  let history = null;
  const asked = [];
  const answers = { [OLD]: { state: 'unknown' }, [NEW]: { state: 'absent' }, [LEAD]: looked(LEAD, 'sdk-cli'), [HELPER]: looked(HELPER, 'cli') };
  const more = () => ({ isComplete: () => complete, look: async (ids, cwds, how) => { asked.push([ids, cwds, how]); return Object.fromEntries(ids.map((id) => [id, answers[id]])); },
    on(...args) { history = this; return EventEmitter.prototype.on.apply(this, args); } });
  const bridge = await setup(t, async () => linked, more, [pane(OLD, '2026-07-10T10:00:00Z'), pane(NEW, later), pane(LEAD, '2026-07-10T10:00:00Z')]);
  assert.deepEqual(asked.map(([ids, cwds, how]) => [ids, Object.keys(cwds), how]), [[[OLD, NEW, LEAD], [OLD, NEW, LEAD], { far: false, programs: { [OLD]: 'claude', [NEW]: 'claude', [LEAD]: 'claude' } }]], 'those that run now, before the window opens');
  // The saved list calls LEAD a person's; its file says it is a machine's run since.
  assert.deepEqual([OLD, NEW, LEAD, HELPER].map((id) => bridge.isDelegated(id)), [true, false, true, true]);
  assert.deepEqual(['p-4', 'p-3', 'p-1'].map((id) => bridge.isDelegatedPane(id)), [true, false, true]);
  assert.equal(bridge.getHistoryRow(LEAD).entrypoint, 'sdk-cli');
  // One that does not run is looked at when somebody wants to write to it.
  assert.equal(await bridge.sure({ sessionId: HELPER }), true);
  assert.equal(bridge.isDelegated(HELPER), false);
  answers[OLD] = { state: 'absent' };
  assert.equal(await bridge.sure({ paneId: 'p-4', text: 'x' }), true, 'a new conversation has no file yet');
  assert.deepEqual([bridge.isDelegated(OLD), bridge.isDelegatedPane('p-4')], [false, false]);
  const before = asked.length;
  for (const target of [{ id: HELPER }, { pane: { paneId: 'p-4' } }, { sessionId: 'pane:p-9', paneId: 'p-9' }, {}, undefined]) assert.equal(await bridge.sure(target), true);
  assert.equal(asked.length, before, 'known by now, or nothing to ask about');
  complete = true;
  const done = new Promise((resolve) => bridge.emitter.once('history-refreshed', resolve));
  history.emit('history-changed');
  await done;
  assert.equal(bridge.settled(), true);
  assert.equal(bridge.isDelegated(HELPER), true, 'the scan says whose it is');
});

const typing = { processInfo: async () => ({ foreground_processes: [{ argv: ['C:\\x\\claude.exe', '--resume', OLD] }] }) };
const running = { processInfo: async () => ({ foreground_processes: [{ argv: ['C:\\x\\claude.exe', '-p', '--resume', OLD] }] }) };

test('a file that does not answer keeps its session read-only, unless a person sits at the program in its pane', async (t) => {
  const old = [pane(OLD, '2026-07-10T10:00:00Z')];
  const failing = await setup(t, async () => { throw new Error('no scan'); }, null, old);
  assert.equal(failing.isDelegated(OLD), false);
  let state = 'unknown';
  const look = () => ({ isComplete: () => false, look: async (ids) => Object.fromEntries(ids.map((id) => [id, { state }])) });
  const { now } = Date;
  t.after(() => { Date.now = now; });
  for (const client of [null, running]) {
    state = 'unknown';
    const held = await setup(t, async () => linked, look, old, { sureMs: 300, client });
    Date.now = () => now() + 600_000;
    assert.equal(await held.sure({ sessionId: OLD }), false, 'however long it takes');
    assert.deepEqual([held.isDelegated(OLD), held.isDelegatedPane('p-4')], [true, true]);
    state = 'absent';
    assert.equal(await held.sure({ sessionId: OLD }), true);
    assert.equal(held.isDelegated(OLD), false);
    Date.now = now;
  }
  state = 'unknown';
  const sat = await setup(t, async () => linked, look, old, { sureMs: 100, client: typing });
  assert.equal(await sat.sure({ sessionId: OLD }), true);
  assert.deepEqual([sat.isDelegated(OLD), sat.isDelegatedPane('p-4')], [false, false]);
  const began = now();
  assert.equal(await sat.sure({ paneId: 'p-4' }), true);
  assert.ok(now() - began < 60, 'no key waits for the next answer');
});

// The second review of the code (2026-12-26): one look that hung let everybody write to
// every session that had not been looked at.
test('lists that are down stand against each session by itself', async (t) => {
  const old = [pane(OLD, '2026-07-10T10:00:00Z')];
  for (const look of [async () => { throw new Error('the thread ended'); }, () => new Promise(() => {})]) {
    const down = await setup(t, async () => linked, () => ({ isComplete: () => false, look }), old, { sureMs: 100, client: typing });
    assert.equal(await down.sure({ sessionId: OLD }), true, 'a person sits at it');
    assert.equal(down.isDelegated(LEAD), true, 'nothing was found out about this one');
    assert.equal(await down.sure({ sessionId: LEAD }), false);
    assert.equal(down.isDelegated(LEAD), true);
  }
  // What the whole list said counts when a later look takes too long.
  const known = await setup(t, async () => linked, () => ({ isComplete: () => true, look: () => new Promise(() => {}) }), old, { sureMs: 50 });
  assert.deepEqual([await known.sure({ sessionId: LEAD }), known.isDelegated(LEAD), known.isDelegated(HELPER)], [true, false, true]);
});

test('the first action on a session asks its file also when everything was listed, and one refused since is read-only', async (t) => {
  const answers = { [LEAD]: looked(LEAD, 'sdk-cli'), [HELPER]: looked(HELPER, 'cli') };
  let asked = 0;
  const none = { parents: [], providers: [], built: { groups: [], dispatches: [], delegatedBy: {} } };
  const bridge = await setup(t, async () => none, () => ({ isComplete: () => true, look: async (ids) => { asked += 1; return Object.fromEntries(ids.map((id) => [id, answers[id]])); } }), [], { sureMs: 50 });
  assert.deepEqual([bridge.settled(), bridge.isDelegated(LEAD), asked], [true, false, 0]);
  assert.deepEqual([await bridge.sure({ sessionId: LEAD }), bridge.isDelegated(LEAD), asked], [true, true, 1]);
  assert.deepEqual([await bridge.sure({ sessionId: LEAD }), asked], [true, 1], 'once: the watch says when it changes');
  answers[HELPER] = { ...looked(HELPER, 'cli', { unread: true }), state: 'unknown' };
  assert.deepEqual([await bridge.sure({ sessionId: HELPER }), bridge.isDelegated(HELPER)], [false, true]);
  answers[HELPER] = looked(HELPER, 'cli');
  assert.deepEqual([await bridge.sure({ sessionId: HELPER }), bridge.isDelegated(HELPER)], [true, false]);
});

// The rows as main's end of the catalog has them (history.js), over a catalog made here.
const { createHistoryProvider } = require('../../src/main/providers/history.js');
const line = (id, entrypoint, title) => [id, '2026-07-10 11:00', 'Widget', title, title, 'C:\\\\dev\\\\thing', `C:\\\\x\\\\${id}.jsonl`, entrypoint, '', '1', '1', '1'].join('\t');
test('a look stands against a list that was begun before it, and leaves nothing of the row before', async (t) => {
  let release = null;
  let homes = async () => ({});
  let answer = { full: true, changed: [line(LEAD, 'cli', 'Lead'), line(HELPER, 'sdk-cli', 'Helper')], gone: [], complete: true, cursor: 1 };
  const catalog = { changes: async () => answer, buildHomeMap: () => homes(), noteChanged() {}, close() {}, look: async (ids) => Object.fromEntries(ids.map((id) => [id, { state: 'known', line: id === LEAD ? line(LEAD, 'sdk-cli', 'Lead') : line(HELPER, '', 'Helper') }])) };
  const provider = createHistoryProvider({ catalog, watchFactory: () => ({ close() {} }) });
  const none = { parents: [], providers: [], built: { groups: [], dispatches: [], delegatedBy: {} } };
  const bridge = await setup(t, async () => none, null, [], { history: provider });
  assert.deepEqual([bridge.isDelegated(LEAD), bridge.isDelegated(HELPER)], [false, true]);
  answer = { full: false, changed: [line(LEAD, 'cli', 'Lead')], gone: [], complete: true, cursor: 2 };
  homes = () => new Promise((resolve) => { release = () => resolve({}); });
  const refresh = bridge.refreshHistory();
  await new Promise((resolve) => setTimeout(resolve, 20)); // the list answered, the plans did not yet
  assert.equal(await bridge.sure({ sessionId: LEAD }), true);
  assert.equal(await bridge.sure({ sessionId: HELPER }), true);
  assert.equal(bridge.isDelegated(LEAD), true);
  assert.deepEqual([bridge.getHistoryRow(HELPER).entrypoint, bridge.isDelegated(HELPER)], [undefined, false], 'what the file does not say any more is gone');
  release();
  await refresh;
  assert.equal(bridge.isDelegated(LEAD), true, 'the older list does not undo it');
});

test('another thread begins its look at everything: every session is asked again before it is written to', async (t) => {
  let complete = true;
  let kind = 'cli';
  let asked = 0;
  const none = { parents: [], providers: [], built: { groups: [], dispatches: [], delegatedBy: {} } };
  const bridge = await setup(t, async () => none, () => ({ isComplete: () => complete, look: async (ids) => { asked += 1; return Object.fromEntries(ids.map((id) => [id, looked(id, kind)])); } }));
  assert.equal(await bridge.sure({ sessionId: LEAD }), true);
  [complete, kind] = [false, 'sdk-cli'];
  await bridge.refreshHistory();
  assert.deepEqual([bridge.settled(), bridge.isDelegated(LEAD)], [false, false], 'what was known holds until the next action asks');
  assert.equal(await bridge.sure({ sessionId: LEAD }), true);
  assert.deepEqual([asked, bridge.isDelegated(LEAD), bridge.getHistoryRow(LEAD).entrypoint], [2, true, 'sdk-cli']);
});

test('pins and links that would not be read at the start are read again, and nothing is written meanwhile', async (t) => {
  const { readFile } = fs.promises;
  let held = null;
  t.mock.method(fs.promises, 'readFile', (target, ...rest) => (held?.has(path.basename(String(target))) ? Promise.reject(Object.assign(new Error('held'), { code: 'EBUSY' })) : readFile(target, ...rest)));
  held = new Set(['pins.json', 'links.json']);
  const none = { parents: [], providers: [], built: { groups: [], dispatches: [], delegatedBy: {} } };
  const bridge = await setup(t, async () => none, null, [], (dir) => {
    fs.writeFileSync(path.join(dir, 'pins.json'), JSON.stringify({ version: 1, sessions: { [LEAD]: { at: null } } }));
    fs.writeFileSync(path.join(dir, 'links.json'), JSON.stringify({ version: 1, links: { [HELPER]: LEAD } }));
    return { railPromotionsFile: path.join(dir, 'pins.json'), delegationLinksFile: path.join(dir, 'links.json'), sureMs: 100 };
  });
  assert.equal(bridge.railPromoted(LEAD), false);
  assert.equal(await bridge.sure({ sessionId: HELPER }), false, 'whose it is, is not known');
  held.clear();
  assert.equal(await bridge.sure({ sessionId: HELPER }), true);
  assert.equal(bridge.isDelegated(HELPER), true);
  for (let i = 0; i < 100 && !bridge.railPromoted(LEAD); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(bridge.railPromoted(LEAD), true, 'with no event');
});

const codex = (id, more) => ({ id, provider: 'codex', title: 'A run', project: 'Widget', lastActive: '2026-07-10 11:00', path: `${id}.jsonl`, cwd: 'C:\\dev\\thing', ...more });
const providers = (list) => ({ emitter: new EventEmitter(), start() {}, async close() {}, isComplete: () => true, metaFor: () => null, listSessions: list });

test('a provider list that fails once changes nothing about who may be written to, and is asked again', async (t) => {
  let fail = false;
  let lists = 0;
  let history = null;
  const list = providers(async () => { lists += 1; if (fail) throw new Error('the thread ended'); return [codex(NEW, { lineage: { kind: 'exec' } }), { ...codex(OLD), provider: 'gemini', delegatedBy: LEAD, nativeParent: LEAD, headless: false }]; });
  const bridge = await setup(t, async () => linked, () => ({ on(...args) { history = this; return EventEmitter.prototype.on.apply(this, args); } }), [], { providerHistory: list, historyRetryMs: [20] });
  assert.deepEqual([NEW, OLD].map((id) => bridge.isDelegated(id)), [true, true], 'a Gemini helper by what Gemini wrote about it');
  assert.equal(bridge.getHistoryRow(OLD).delegatedBy, LEAD);
  fail = true;
  const refreshed = () => new Promise((resolve) => bridge.emitter.once('history-refreshed', resolve));
  const first = refreshed();
  history.emit('history-changed');
  await first;
  assert.deepEqual([NEW, OLD].map((id) => bridge.isDelegated(id)), [true, true]);
  fail = false;
  const before = lists;
  await refreshed();
  assert.equal(lists, before + 1, 'with no event');
});

test('one whose kind could not be read is not written to, whenever that is', async (t) => {
  const bridge = await setup(t, async () => linked, null, [], { providerHistory: providers(async () => [codex(NEW, { unread: true })]) });
  assert.deepEqual([bridge.settled(), bridge.isDelegated(NEW)], [true, true]);
});

test('the window does not wait for a list that takes its time', async (t) => {
  let answer = null;
  const bridge = await setup(t, async () => linked, () => ({ listSessions: () => new Promise((resolve) => { answer = resolve; }) }), [], { openWithinMs: 50 });
  assert.equal(bridge.getHistoryRow(LEAD), undefined);
  const done = new Promise((resolve) => bridge.emitter.once('history-refreshed', resolve));
  answer([{ id: LEAD, provider: 'claude', title: 'Lead', project: 'Widget', lastActive: '2026-07-10 11:00' }]);
  await done;
  assert.equal(bridge.getHistoryRow(LEAD).title, 'Lead');
});

test('a link the other Harbor program wrote counts at the next pass', async (t) => {
  let file = null;
  const none = { parents: [], providers: [], built: { groups: [], dispatches: [], delegatedBy: {} } };
  const bridge = await setup(t, async () => none, (dir) => { file = path.join(dir, 'links.json'); return {}; }, [], (dir) => ({ delegationLinksFile: path.join(dir, 'links.json') }));
  assert.equal(bridge.isDelegated(HELPER), false);
  await mergeDelegationLinks(file, { [HELPER]: LEAD });
  await bridge.refreshHistory();
  assert.equal(bridge.isDelegated(HELPER), true);
});

test('another conversation in a pane is not taken for the one a person was typing in', async (t) => {
  const argv = { p1: ['claude', '--resume'] };
  const list = providers(async () => []);
  let onEvent = null;
  const at = { pane_id: 'p1', agent: 'claude', agent_session: LEAD, cwd: 'C:\\dev\\thing', created_at: '2026-07-10T10:00:00Z' };
  const bridge = await setup(t, async () => ({ parents: [], providers: [], built: { groups: [], dispatches: [], delegatedBy: { [LEAD]: OLD, [HELPER]: OLD } } }), null, [at], { providerHistory: list,
    client: { processInfo: async (id) => ({ foreground_processes: [{ argv: argv[id] }] }) }, onSubscribe: (handler) => { onEvent = handler; } });
  for (let i = 0; i < 100 && bridge.isDelegatedPane('p1'); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(bridge.isDelegatedPane('p1'), false, 'a person is at it');
  onEvent({ event: 'pane.updated', data: { pane_id: 'p1', pane: { pane_id: 'p1', agent_session: HELPER } } });
  assert.equal(bridge.isDelegatedPane('p1'), true);
});

// The third review of the code (2026-12-26).
const nobody = { parents: [], providers: [], built: { groups: [], dispatches: [], delegatedBy: {} } };
test('a whole list does not speak for a session that is not in it', async (t) => {
  const old = [pane(OLD, '2026-07-10T10:00:00Z')];
  let answer = looked(OLD, 'sdk-cli');
  const look = () => ({ isComplete: () => true, look: async (ids) => { if (!answer) return new Promise(() => {}); return Object.fromEntries(ids.map((id) => [id, answer])); } });
  const machine = await setup(t, async () => nobody, look, old, { sureMs: 100, client: running });
  await machine.sure({ paneId: 'p-4' });
  assert.equal(machine.isDelegatedPane('p-4'), true, 'its file says it is a machine\'s');
  answer = null;
  for (const [client, may] of [[typing, true], [running, false], [null, false]]) {
    const late = await setup(t, async () => nobody, look, old, { sureMs: 60, client });
    assert.equal(late.settled(), true);
    assert.equal(await late.sure({ paneId: 'p-4' }), may);
    assert.equal(late.isDelegatedPane('p-4'), !may);
  }
});

test('a pane that was only just opened is asked about too, and again when its file is there', async (t) => {
  let answer = { state: 'absent' };
  let asked = 0;
  let history = null;
  const more = () => ({ isComplete: () => true, look: async (ids) => { asked += 1; return Object.fromEntries(ids.map((id) => [id, answer])); },
    on(...args) { history = this; return EventEmitter.prototype.on.apply(this, args); } });
  const bridge = await setup(t, async () => nobody, more, [pane(NEW, later)], { sureMs: 100 });
  assert.deepEqual([await bridge.sure({ paneId: 'p-3' }), bridge.isDelegatedPane('p-3'), asked], [true, false, 1]);
  assert.deepEqual([await bridge.sure({ paneId: 'p-3' }), asked], [true, 1]);
  answer = looked(NEW, 'sdk-cli');
  history.emit('named', NEW);
  await bridge.sure({ paneId: 'p-3' });
  assert.deepEqual([bridge.isDelegatedPane('p-3'), asked], [true, 2]);
});

test('a file that would not open costs a person no wait: the program in the pane is asked at once, and once', async (t) => {
  let programs = 0;
  const client = { processInfo: async () => { programs += 1; return { foreground_processes: [{ argv: ['C:\\x\\claude.exe', '--resume', OLD] }] }; } };
  const bridge = await setup(t, async () => nobody, () => ({ isComplete: () => false, look: async (ids) => Object.fromEntries(ids.map((id) => [id, { state: 'unknown' }])) }), [pane(OLD, '2026-07-10T10:00:00Z')], { client });
  const began = Date.now();
  for (let key = 0; key < 5; key += 1) assert.equal(await bridge.sure({ paneId: 'p-4' }), true);
  assert.ok(Date.now() - began < 200);
  assert.equal(programs, 1);
});

test('links that changed and would not be read count as not known, and are read again by themselves', async (t) => {
  let file = null;
  let history = null;
  const more = () => ({ isComplete: () => true, look: async (ids) => Object.fromEntries(ids.map((id) => [id, looked(id, 'cli')])), on(...args) { history = this; return EventEmitter.prototype.on.apply(this, args); } });
  const bridge = await setup(t, async () => nobody, more, [], (dir) => { file = path.join(dir, 'links.json'); fs.writeFileSync(file, '{"links":{}}'); return { delegationLinksFile: file, sureMs: 50 }; });
  assert.deepEqual([await bridge.sure({ sessionId: HELPER }), bridge.isDelegated(HELPER)], [true, false]);
  const { readFile, stat } = fs.promises;
  let held = true;
  for (const [name, real] of [['readFile', readFile], ['stat', stat]]) t.mock.method(fs.promises, name, (target, ...rest) => (held && String(target) === file ? Promise.reject(Object.assign(new Error('held'), { code: 'EBUSY' })) : real(target, ...rest)));
  fs.writeFileSync(file, JSON.stringify({ links: { [HELPER]: LEAD } }));
  const passed = new Promise((resolve) => { bridge.emitter.once('error', resolve); });
  history.emit('history-changed');
  await passed;
  assert.deepEqual([await bridge.sure({ sessionId: HELPER }), bridge.isDelegated(HELPER)], [false, true]);
  held = false;
  for (let i = 0; i < 300 && bridge.getHistoryRow(HELPER).delegatedBy !== LEAD; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(bridge.getHistoryRow(HELPER).delegatedBy, LEAD, 'without an event');
  assert.equal(bridge.isDelegated(LEAD), false, 'and the others are writable again');
});

test('while everything is looked at again, a message that waits for its turn is not refused, and those that run are asked', async (t) => {
  let complete = true;
  let history = null;
  const asked = [];
  const more = () => ({ isComplete: () => complete, look: async (ids) => { asked.push(ids); return Object.fromEntries(ids.map((id) => [id, looked(id, id === LEAD ? 'cli' : 'sdk-cli')])); },
    on(...args) { history = this; return EventEmitter.prototype.on.apply(this, args); } });
  const bridge = await setup(t, async () => nobody, more, [pane(LEAD, '2026-07-10T10:00:00Z')]);
  assert.deepEqual([await bridge.sure({ paneId: 'p-1' }), bridge.isDelegatedPane('p-1')], [true, false]);
  asked.length = 0;
  complete = false;
  let refused = 0;
  const watch = setInterval(() => { refused += Number(bridge.isDelegatedPane('p-1')); }, 1);
  history.emit('history-changed');
  for (let i = 0; i < 200 && !asked.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 30));
  clearInterval(watch);
  assert.deepEqual([bridge.settled(), refused, asked], [false, 0, [[LEAD]]]);
  // One that does not run is asked at its next action, as before.
  assert.deepEqual([await bridge.sure({ sessionId: HELPER }), bridge.isDelegated(HELPER), asked.length], [true, true, 2]);
});

test('two actions that wait for one answer go in the order they came', async (t) => {
  let state = 'unknown';
  const bridge = await setup(t, async () => nobody, () => ({ isComplete: () => false, look: async (ids) => Object.fromEntries(ids.map((id) => [id, { state }])) }), [pane(OLD, '2026-07-10T10:00:00Z')]);
  const order = [];
  const act = (name, target) => bridge.sure(target).then((may) => order.push([name, may]));
  const first = act('a', { paneId: 'p-4' });
  await new Promise((resolve) => setTimeout(resolve, 120));
  const second = act('b', { sessionId: OLD });
  state = 'absent';
  const third = act('c', { paneId: 'p-4' });
  await Promise.all([first, second, third]);
  assert.deepEqual(order, [['a', true], ['b', true], ['c', true]]);
});

test('a provisional fold cannot unlink or reassign a saved helper', async t => {
  let answer = linked;
  const bridge = await setup(t, async () => answer);
  for (const delegatedBy of [{}, { [HELPER]: 'other' }]) {
    answer = { provisional: true, parents: [], built: { groups: [], dispatches: [{ resumeId: HELPER }], delegatedBy } };
    await bridge.refreshDelegations();
    assert.equal(bridge.getHistoryRow(HELPER).delegatedBy, LEAD);
  }
  answer = { ...answer, provisional: false };
  await bridge.refreshDelegations();
  assert.equal(bridge.getHistoryRow(HELPER).delegatedBy, 'other');
});
