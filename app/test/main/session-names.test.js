'use strict';
// CUSTOM SESSION NAMES (2026-11-15: a session can be renamed in Harbor, from a
// pencil icon that takes a custom title).
// The name is Harbor's own record beside config.json,
// never typed into the session (that would wake a sleeping one and bill a
// turn). These specs pin the store, and the bridge both rails are built from:
// a rename shows at once in the bridge that made it AND in a second bridge on
// the same file (the phone server), and clearing it brings the automatic
// title back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const {
  NAME_MAX, cleanSessionName, parseSessionNames, readSessionNames, setSessionName, applySessionNames,
} = require('../../src/main/session-names.js');
const { createSidebarBridge } = require('../../src/main/sidebar-bridge.js');

function tempFile(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hb-session-names-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'session-names.json');
}

test('a name is cleaned, capped, saved, replaced and cleared', async (t) => {
  const file = tempFile(t);
  assert.equal(cleanSessionName('  Vox \n on   spare  '), 'Vox on spare');
  assert.equal(cleanSessionName('x'.repeat(500)).length, NAME_MAX);
  assert.deepEqual(readSessionNames(file), {}, 'no file is no names');

  await setSessionName(file, 'aaa', 'First name', { now: () => new Date('2026-11-15T22:00:00Z') });
  await setSessionName(file, 'bbb', 'Other');
  assert.deepEqual(readSessionNames(file).aaa, { title: 'First name', at: '2026-11-15T22:00:00.000Z' });
  assert.equal((await setSessionName(file, 'aaa', '  Second  name ')).title, 'Second name');
  assert.equal(readSessionNames(file).aaa.title, 'Second name');
  assert.equal((await setSessionName(file, 'aaa', '   ')).title, null, 'an empty name clears it');
  assert.deepEqual(Object.keys(readSessionNames(file)), ['bbb'], 'and only it');

  await assert.rejects(setSessionName(file, 'pane:123', 'x'), /no lasting id/);
  await assert.rejects(setSessionName(file, 'live:123', 'x'), /no lasting id/);
  await assert.rejects(setSessionName(null, 'aaa', 'x'), /not available/);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['session-names.json'], 'no temp file is left behind');

  assert.deepEqual(parseSessionNames(JSON.stringify({ names: { a: { title: '  ' }, b: 'Bare string', c: { title: 'Ok' } } })),
    { b: { title: 'Bare string', at: null }, c: { title: 'Ok', at: null } });
});

test('a rename never writes over names it could not read, and two at once both stay', async (t) => {
  const file = tempFile(t);
  await Promise.all(Array.from({ length: 12 }, (_, i) => setSessionName(file, `s${i}`, `Name ${i}`)));
  assert.equal(Object.keys(readSessionNames(file)).length, 12);
  const { spawn } = require('node:child_process');
  const module = JSON.stringify(require.resolve('../../src/main/session-names.js'));
  const code = `require(${module}).setSessionName(${JSON.stringify(file)}, 'other', 'From the phone').then(() => process.exit(0))`;
  const mine = setSessionName(file, 'mine', 'From the desktop');
  const child = spawn(process.execPath, ['-e', code], { windowsHide: true });
  assert.equal(await new Promise((resolve) => child.on('close', resolve)), 0);
  await mine;
  assert.equal(Object.keys(readSessionNames(file)).length, 14);
  // Damaged: the rail keeps what it shows, and a rename sets the damaged file aside.
  fs.writeFileSync(file, '{not json');
  assert.equal(readSessionNames(file), null);
  await setSessionName(file, 'new', 'After the damage');
  assert.deepEqual(Object.keys(readSessionNames(file)), ['new']);
  const aside = fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.damaged'));
  assert.equal(fs.readFileSync(path.join(path.dirname(file), aside[0]), 'utf8'), '{not json');
  // There and unreadable: the rename says so and changes nothing.
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.equal(readSessionNames(file), null);
  await assert.rejects(setSessionName(file, 'x', 'y'));
});

test('only renamed rows are copied, and orchestration child tasks keep their title', () => {
  const plain = { id: 'p', title: 'automatic' };
  const named = { id: 'n', title: 'automatic two' };
  const child = { id: 'c', title: 'BATCH TITLE: worker 3' };
  const rows = [plain, named, child];
  assert.equal(applySessionNames(rows, {}), rows, 'no names, the same array');
  const out = applySessionNames(rows, { n: { title: 'Mine' }, c: { title: 'Nope' } });
  assert.equal(out[0], plain, 'an unnamed row keeps its identity');
  assert.deepEqual(out[1], { id: 'n', title: 'Mine', autoTitle: 'automatic two' });
  assert.equal(out[2], child);
});

function fakeHistory() {
  const history = new EventEmitter();
  history.listSessions = async () => [
    { id: 'vox', lastActive: '2026-11-15 15:00', project: 'carrier-bridge', title: 'Harbor release status and server cost', cwd: 'C:\\dev\\carrier-bridge' },
    { id: 'other', lastActive: '2026-11-15 14:00', project: 'carrier-bridge', title: 'Something else', cwd: 'C:\\dev\\carrier-bridge' },
  ];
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
    bootstrap: async () => ({ snapshot: { workspaces: [], panes: [] }, subscription }),
    dormantSessions: async () => ({}),
  };
}

const bridgeOn = (sessionNamesFile) => createSidebarBridge({
  history: fakeHistory(), providerHistory: null, providerSessionLinker: null, createControlClient: () => fakeClient(), sessionNamesFile,
});
const titleIn = (bridge, id) => bridge.getState().model.projects.flatMap((p) => p.sessions).find((s) => s.id === id)?.title;
async function eventually(read, expected, label) {
  for (let i = 0; i < 100; i += 1) {
    if (read() === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(read(), expected, label);
}

test('a rename shows at once where it was made and in a second rail on the same file, and clearing it restores the automatic title', async (t) => {
  const file = tempFile(t);
  const app = bridgeOn(file);
  const phone = bridgeOn(file);
  t.after(() => { app.close(); phone.close(); });
  await app.start();
  await phone.start();
  await eventually(() => titleIn(app, 'vox'), 'Harbor release status and server cost', 'the automatic title first');

  const updates = [];
  app.emitter.on('update', (update) => updates.push(update));
  assert.deepEqual(await app.setSessionName('vox', 'Vox (Carrier Bridge contact)'), { ok: true, title: 'Vox (Carrier Bridge contact)' });
  assert.equal(titleIn(app, 'vox'), 'Vox (Carrier Bridge contact)', 'the rail that made it, synchronously');
  assert.ok(updates.length >= 1, 'and the renderer was sent the change');
  assert.equal(titleIn(app, 'other'), 'Something else', 'nothing else moved');
  assert.equal(app.getSessionLabel('vox').title, 'Vox (Carrier Bridge contact)', 'notifications and labels read the name too');
  await eventually(() => titleIn(phone, 'vox'), 'Vox (Carrier Bridge contact)', 'the other rail, through the file watch');

  await app.refreshHistory();
  assert.equal(titleIn(app, 'vox'), 'Vox (Carrier Bridge contact)', 'a history refresh keeps the name');

  assert.deepEqual(await app.setSessionName('vox', ''), { ok: true, title: null });
  assert.equal(titleIn(app, 'vox'), 'Harbor release status and server cost', 'cleared: the automatic title is back');
  await eventually(() => titleIn(phone, 'vox'), 'Harbor release status and server cost', 'on the other rail too');
});

test('a rail with no names file shows automatic titles and refuses a rename plainly', async (t) => {
  const bridge = bridgeOn(undefined);
  t.after(() => bridge.close());
  await bridge.start();
  await eventually(() => titleIn(bridge, 'vox'), 'Harbor release status and server cost');
  const result = await bridge.setSessionName('vox', 'x');
  assert.equal(result.ok, false);
  assert.match(result.reason, /not available/);
  assert.equal(titleIn(bridge, 'vox'), 'Harbor release status and server cost');
});

// 2026-12-26: the rename made the rows again from the bare list, and what the bridge had
// put on them (whose helper a session is, a pin) was gone until the next refresh.
test('a rename changes titles and nothing else on the rows', () => {
  const rows = [
    { id: 'helper', title: 'Auto', delegatedBy: 'lead', railPromoted: true },
    { id: 'other', title: 'Second' },
  ];
  const named = applySessionNames(rows, { helper: { title: 'Mine' } });
  assert.deepEqual(named[0], { id: 'helper', title: 'Mine', autoTitle: 'Auto', delegatedBy: 'lead', railPromoted: true });
  assert.equal(named[1], rows[1], 'a row that does not change is the same row');
  const both = applySessionNames(named, { helper: { title: 'Mine' }, other: { title: 'Yours' } });
  assert.equal(both[0], named[0]);
  assert.deepEqual(both[1], { id: 'other', title: 'Yours', autoTitle: 'Second' });
  assert.deepEqual(applySessionNames(both, {}), rows, 'without the names it is what it was');
});

test('a names file of the wrong shape is set aside, not written over', async (t) => {
  const file = tempFile(t);
  for (const text of ['[]', '{"names":[1]}', '{"v":1}']) {
    fs.writeFileSync(file, text);
    assert.equal(readSessionNames(file), null, text);
    await setSessionName(file, 'aaa', 'Name');
    assert.deepEqual(Object.keys(readSessionNames(file)), ['aaa']);
    const aside = fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.damaged'));
    assert.equal(aside.length, 1);
    assert.equal(fs.readFileSync(path.join(path.dirname(file), aside[0]), 'utf8'), text);
    fs.rmSync(path.join(path.dirname(file), aside[0]));
  }
});
