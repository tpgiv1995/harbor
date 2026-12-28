'use strict';
// A person pins a machine-made session to the rail (2026-10-31, for an agent
// thread they talk to directly). The pin lives in a file beside
// config.json; the row then reads as an ordinary conversation (listed,
// writable, resumable) and leaves the Orch sub-sessions page; unpinning sends
// it back. A pin written outside Harbor reaches the rail without a restart.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createSidebarBridge } = require('../../src/main/sidebar-bridge.js');

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const rowsOf = (bridge) => bridge.getState().model.projects.flatMap((p) => p.sessions);
const ASTRA = '01a1934c-7b5b-7b82-ad15-59be6777b8e7';
function fakeHistory(rows) {
  const history = new EventEmitter();
  Object.assign(history, { listSessions: async () => rows, sessionHomes: async () => ({}), close() {} });
  return history;
}
function fakeClient() {
  const subscription = new EventEmitter(); subscription.close = () => {};
  return {
    bootstrap: async () => ({ snapshot: { workspaces: [{ workspace_id: 'w', label: 'cdt-app', cwd: 'C:\\dev\\cdt-app' }], panes: [] }, subscription }),
    dormantSessions: async () => ({}),
  };
}
const rows = () => [
  { id: ASTRA, project: 'C:\\dev\\cdt-app', title: 'Astra', lastActive: '2026-10-31 18:13', provider: 'codex', cwd: 'C:\\dev\\cdt-app', lineage: { kind: 'exec', originator: 'codex_exec', parentThreadId: null } },
  { id: 'human', project: 'C:\\dev\\cdt-app', title: 'Fable', lastActive: '2026-10-31 18:00', cwd: 'C:\\dev\\cdt-app', entrypoint: 'cli' },
];
function tempFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-rail-promotions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'rail-promotions.json');
}
async function bridgeOn(t, file, errors = []) {
  const bridge = createSidebarBridge({
    history: fakeHistory(rows()), providerHistory: null, providerSessionLinker: null, delegationIndex: null,
    createControlClient: () => fakeClient(), railPromotionsFile: file,
  });
  t.after(() => bridge.close());
  bridge.emitter.on('error', (error) => errors.push(error));
  await bridge.start(); await tick();
  return bridge;
}

test('a pinned exec thread lists in the rail as an ordinary conversation; unpinned it is an Orch sub-session again', async (t) => {
  const file = tempFile(t);
  fs.writeFileSync(file, JSON.stringify({ version: 1, sessions: { [ASTRA]: { at: '2026-10-31T20:30:00.000Z' } } }));
  const bridge = await bridgeOn(t, file);
  const pinned = rowsOf(bridge).find((s) => s.id === ASTRA);
  assert.ok(pinned, 'the pinned exec thread is in the rail model');
  assert.equal(pinned.railPromoted, true);
  assert.equal(pinned.isSubSession, false);
  assert.equal(bridge.isDelegated(ASTRA), false, 'writable and resumable');
  assert.equal(bridge.listSubSessions({ older: true }).total, 0, 'it left the Orch list');
  assert.equal(rowsOf(bridge).find((s) => s.id === 'human').railPromoted, false, 'ordinary rows are not pins');

  const updates = [];
  bridge.emitter.on('update', (update) => updates.push(update));
  assert.deepEqual(await bridge.setRailPromoted(ASTRA, false), { ok: true, sessionId: ASTRA, promoted: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, sessions: {} });
  assert.equal(rowsOf(bridge).find((s) => s.id === ASTRA), undefined, 'not live, so it left the rail');
  assert.equal(bridge.isDelegated(ASTRA), true, 'an exec run is read-only again');
  assert.deepEqual(bridge.listSubSessions({ older: true }).groups.flatMap((g) => g.sessions).map((s) => s.id), [ASTRA]);
  assert.ok(updates.length >= 1, 'the renderer was told');

  assert.deepEqual(await bridge.setRailPromoted(ASTRA, true), { ok: true, sessionId: ASTRA, promoted: true });
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(written.sessions), [ASTRA]);
  assert.ok(Date.parse(written.sessions[ASTRA].at) > 0, 'the pin records when it was made');
  assert.equal(rowsOf(bridge).find((s) => s.id === ASTRA)?.railPromoted, true);
  assert.equal(bridge.railPromoted(ASTRA), true);
  await assert.rejects(() => bridge.setRailPromoted('pane:w:p1', true), /real session id/);
  await assert.rejects(() => bridge.setRailPromoted('', true), /real session id/);
});

test('a pin written outside Harbor (a hand edit or a script) reaches the rail without a restart', async (t) => {
  const file = tempFile(t);
  const bridge = await bridgeOn(t, file);
  assert.equal(rowsOf(bridge).find((s) => s.id === ASTRA), undefined, 'no file, no pin');
  const tmp = `${file}.outside.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: { [ASTRA]: { at: '2026-10-31T20:40:00.000Z' } } }));
  fs.renameSync(tmp, file);
  for (let waited = 0; waited < 3000 && !bridge.railPromoted(ASTRA); waited += 50) await tick(50);
  assert.equal(bridge.railPromoted(ASTRA), true, 'the bridge re-read the file');
  assert.equal(rowsOf(bridge).find((s) => s.id === ASTRA)?.railPromoted, true, 'and republished');
});

test('no promotions file means no pins and no writes', async (t) => {
  const bridge = createSidebarBridge({
    history: fakeHistory(rows()), providerHistory: null, providerSessionLinker: null, delegationIndex: null, createControlClient: () => fakeClient(),
  });
  t.after(() => bridge.close());
  await bridge.start(); await tick();
  assert.equal(rowsOf(bridge).find((s) => s.id === ASTRA), undefined);
  assert.equal(bridge.railPromoted(ASTRA), false);
});

test('a pinned batch worker and a pinned finished sub-agent are rows a person sees', () => {
  const { mergeSidebarModel, flattenSidebarRows } = require('../../src/shared/sidebar-model.cjs');
  const row = (extra) => ({ id: 's1', title: 'work', project: '/demo', cwd: '/demo', lastActive: '2026-12-25 06:00', provider: 'claude', ...extra });
  for (const extra of [{ title: 'BATCH TITLE: build it', firstPrompt: 'BATCH TITLE: build it' }, { delegatedBy: 'parent' }]) {
    const listed = (railPromoted) => flattenSidebarRows(mergeSidebarModel({ historySessions: [row({ ...extra, railPromoted })] })).rows
      .filter((item) => item.kind === 'session').length;
    assert.equal(listed(false), 0);
    assert.equal(listed(true), 1, JSON.stringify(extra));
  }
});

test('a pin that could not be saved is no pin, pins made together all land, and an unreadable file is left alone', async (t) => {
  const dir = path.dirname(tempFile(t));
  // The parent of the file is itself a file, so nothing can be written there.
  await fs.promises.writeFile(path.join(dir, 'blocked'), '');
  const refused = await bridgeOn(t, path.join(dir, 'blocked', 'rail-promotions.json'));
  await assert.rejects(refused.setRailPromoted('s1'));
  assert.equal(refused.railPromoted('s1'), false);

  const file = path.join(dir, 'rail-promotions.json');
  const bridge = await bridgeOn(t, file);
  await Promise.all(['a', 'b', 'c'].map((id) => bridge.setRailPromoted(id)));
  assert.deepEqual(Object.keys(JSON.parse(await fs.promises.readFile(file, 'utf8')).sessions), ['a', 'b', 'c']);
  await fs.promises.writeFile(file, '{ half');
  await assert.rejects(bridge.setRailPromoted('d'));
  assert.equal(await fs.promises.readFile(file, 'utf8'), '{ half');
  assert.equal(bridge.railPromoted('a'), true, 'the pins it already knew stand');
  assert.deepEqual((await fs.promises.readdir(dir)).filter((name) => /\.(tmp|lock)$/.test(name)), []);
});

test('the desktop and the phone server pin at the same moment, and both pins stay', async (t) => {
  const file = tempFile(t);
  const bridges = await Promise.all([bridgeOn(t, file), bridgeOn(t, file)]);
  for (let round = 0; round < 8; round += 1) await Promise.all(bridges.map((bridge, i) => bridge.setRailPromoted(`pin-${round}-${i}`)));
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).sessions).length, 16);
});

test('a damaged pin file costs the pins, not the start, and they return when it is mended', async (t) => {
  const file = tempFile(t);
  fs.writeFileSync(file, '{');
  const errors = [];
  const bridge = await bridgeOn(t, file, errors);
  assert.match(errors[0].message, /pinned sessions cannot be read and was left as it is/);
  assert.ok(rowsOf(bridge).some((s) => s.id === 'human'), 'the rail is there');
  await assert.rejects(bridge.setRailPromoted('human'), /cannot be read/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
  fs.writeFileSync(file, JSON.stringify({ version: 1, sessions: { [ASTRA]: {} } }));
  for (let waited = 0; waited < 3000 && !bridge.railPromoted(ASTRA); waited += 50) await tick(50);
  assert.equal(bridge.railPromoted(ASTRA), true);
});

// A save can wait: for a reader (Windows refuses to replace an open file), or because its
// machine slept. What was saved in the meantime stays.
const pinsIn = (file) => Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).sessions).sort();
function atReplace(t, file, first) {
  const rename = fsp.rename; let done = false;
  t.mock.method(fsp, 'rename', async (from, to) => {
    if (to !== file || done) return rename(from, to);
    done = true;
    await first();
    return rename(from, to);
  });
}
test('a pin written in the file while a save waited for a reader is kept', async (t) => {
  const file = tempFile(t);
  fs.writeFileSync(file, JSON.stringify({ version: 1, sessions: {} }));
  const bridge = await bridgeOn(t, file);
  atReplace(t, file, () => {
    fs.writeFileSync(file, JSON.stringify({ version: 1, sessions: { 'by-hand': { at: null } } }));
    throw Object.assign(new Error('open in another program'), { code: 'EPERM' });
  });
  assert.equal((await bridge.setRailPromoted('mine')).promoted, true);
  assert.deepEqual(pinsIn(file), ['by-hand', 'mine']);
});
test('a pin whose lock was taken over is refused, and neither the newer pin nor its lock is touched', async (t) => {
  const file = tempFile(t);
  const slow = await bridgeOn(t, file); const next = await bridgeOn(t, file);
  let resume; let reached;
  const atRename = new Promise((resolve) => { reached = resolve; });
  atReplace(t, file, () => { reached(); return new Promise((resolve) => { resume = resolve; }); });
  const slowPin = slow.setRailPromoted('slow');
  slowPin.catch(() => {});
  await atRename;
  const past = new Date(Date.now() - 61_000);
  fs.utimesSync(`${file}.lock`, past, past);
  assert.equal((await next.setRailPromoted('next')).ok, true);
  resume();
  await assert.rejects(slowPin, /try again/);
  assert.deepEqual(pinsIn(file), ['next']);
  assert.equal((await slow.setRailPromoted('slow')).ok, true);
  assert.deepEqual(pinsIn(file), ['next', 'slow']);
});
