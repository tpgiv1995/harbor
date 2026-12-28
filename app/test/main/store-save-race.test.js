'use strict';
// A save that waits (for a reader, or because its machine slept) must never put back what
// another program saved in the meantime.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { acquireStoreLock } = require('../../src/main/store-lock.js');
const { createNoteStore } = require('../../src/main/providers/notes.js');
const { createTaskStore } = require('../../src/main/providers/tasks.js');
const { createConfigStore } = require('../../src/main/config/store.js');
const { createWhiteboardStore } = require('../../src/main/providers/whiteboard.js');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-save-race-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const busy = () => Object.assign(new Error('open in another program'), { code: 'EPERM' });
// The first replacement of `file` is refused as Windows refuses one that is being read, and
// `meanwhile` runs before it is tried again.
function readerHolds(t, file, meanwhile) {
  const rename = fsp.rename; let first = true;
  t.mock.method(fsp, 'rename', async (from, to) => {
    if (to !== file || !first) return rename(from, to);
    first = false;
    await meanwhile();
    throw busy();
  });
}
function age(dir, ms) { const past = new Date(Date.now() - ms); fs.utimesSync(dir, past, past); }
const quiet = { error() {}, warn() {}, log() {} };

for (const [kind, createStore, type] of [['notes', createNoteStore, 'note.add'], ['tasks', createTaskStore, 'task.add']]) {
  test(`${kind}: a save whose lock expired is refused, and what replaced it stays`, async (t) => {
    const file = path.join(fixture(t), `${kind}.json`);
    const [slow, next] = [createStore({ file, logger: quiet }), createStore({ file, logger: quiet })];
    t.after(() => { slow.close(); next.close(); });
    await slow.mutate({ type, title: 'before' });
    const rename = fsp.rename; let resume; let reached;
    const atRename = new Promise((resolve) => { reached = resolve; });
    let first = true;
    t.mock.method(fsp, 'rename', async (from, to) => {
      if (to === file && first) { first = false; reached(); await new Promise((resolve) => { resume = resolve; }); }
      return rename(from, to);
    });
    const slowSave = slow.mutate({ type, title: 'slow' });
    await atRename;
    age(`${file}.lock`, 61_000);
    assert.equal((await next.mutate({ type, title: 'next' })).ok, true);
    resume();
    const refused = await slowSave;
    assert.equal(refused.ok, false, 'the slow save must not claim it saved');
    assert.equal(refused.retryable, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8'))[kind].map((item) => item.title), ['before', 'next']);
    assert.equal((await slow.mutate({ type, title: 'slow' })).ok, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8'))[kind].map((item) => item.title), ['before', 'next', 'slow']);
  });

  test(`${kind}: an edit made in the file while a save waited is kept, and the save lands on top of it`, async (t) => {
    const file = path.join(fixture(t), `${kind}.json`);
    const store = createStore({ file, logger: quiet });
    t.after(() => store.close());
    await store.mutate({ type, title: 'before' });
    readerHolds(t, file, () => {
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      doc[kind].push({ ...doc[kind][0], id: `${doc[kind][0].id}x`, title: 'by hand' });
      fs.writeFileSync(file, JSON.stringify(doc));
    });
    const result = await store.mutate({ type, title: 'mine' });
    assert.equal(result.ok, true, result.reason);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8'))[kind].map((item) => item.title).sort(), ['before', 'by hand', 'mine']);
  });
}

test('a lock that was taken over is not released by the owner that lost it', async (t) => {
  const dir = path.join(fixture(t), 'doc.json.lock');
  const lost = await acquireStoreLock(dir);
  age(dir, 61_000);
  const held = await acquireStoreLock(dir);
  await lost.release();
  assert.equal(fs.existsSync(dir), true, 'the successor still holds it');
  assert.equal(await acquireStoreLock(dir, { waitMs: 0 }), false);
  await held.release();
  assert.equal(fs.existsSync(dir), false);
});

test('settings: a hand edit made while a preference save waited is kept', async (t) => {
  const file = path.join(fixture(t), 'config.json');
  const profiles = [{ id: 'personal', label: 'Personal', letter: 'P', color: '#6fa8d8', provider: 'claude', configHome: path.join(path.dirname(file), '.claude'), email: null, isDefault: true }];
  const base = { setup: { completed: true }, profiles, preferences: { theme: 'default' } };
  fs.writeFileSync(file, JSON.stringify(base));
  const store = createConfigStore({ file, logger: quiet });
  await store.load();
  readerHolds(t, file, () => fs.writeFileSync(file, JSON.stringify({ ...base, preferences: { theme: 'default', codexAutoMode: true } })));
  await store.patch({ preferences: { notifications: true } });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).preferences, { theme: 'default', codexAutoMode: true, notifications: true });
  assert.equal(store.get().preferences.codexAutoMode, true);
});

test('settings: a whole save refuses to replace a file that changed while it waited', async (t) => {
  const file = path.join(fixture(t), 'config.json');
  const profiles = [{ id: 'personal', label: 'Personal', letter: 'P', color: '#6fa8d8', provider: 'claude', configHome: path.join(path.dirname(file), '.claude'), email: null, isDefault: true }];
  fs.writeFileSync(file, JSON.stringify({ setup: { completed: true }, profiles }));
  const store = createConfigStore({ file, logger: quiet });
  await store.load();
  const edited = JSON.stringify({ setup: { completed: true }, profiles, workflows: [{ id: 'by-hand', label: 'By hand', prompt: 'go' }] });
  readerHolds(t, file, () => fs.writeFileSync(file, edited));
  await assert.rejects(store.save(), /changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), edited);
});

const el = (id, x = 0, version = 1) => ({ id, type: 'rectangle', x, version });
const scene = (...elements) => ({ type: 'excalidraw', version: 2, source: 'local', elements, appState: {}, files: {} });
const onDisk = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'wall.json'), 'utf8')).elements.map((item) => `${item.id}@${item.x}`).sort();
async function boards(t) {
  const dir = fixture(t);
  const app = createWhiteboardStore({ dir, logger: quiet });
  const tool = createWhiteboardStore({ dir, logger: quiet });
  t.after(() => { app.close(); tool.close(); });
  await app.create({ name: 'Wall' });
  await app.write({ id: 'wall', scene: scene(el('a'), el('b')) });
  return { dir, app, tool, file: path.join(dir, 'wall.json') };
}

test('board: a save by another program while this one waited is kept beside it', async (t) => {
  const { dir, app, file } = await boards(t);
  readerHolds(t, file, () => {
    const board = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...board, elements: [...board.elements, el('sticky')] }));
  });
  const seen = [];
  app.subscribe((payload) => seen.push(payload.id));
  assert.equal((await app.write({ id: 'wall', scene: scene(el('a', 5, 2), el('b')) })).ok, true);
  assert.deepEqual(onDisk(dir), ['a@5', 'b@0', 'sticky@0']);
  for (let waited = 0; waited < 4000 && !seen.length; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual([...new Set(seen)], ['wall'], 'the open canvas is told, although this program wrote last');
  // The canvas has not taken the sticky in yet, so its next save does not mean "delete it".
  await app.write({ id: 'wall', scene: scene(el('a', 6, 3), el('b')) });
  assert.deepEqual(onDisk(dir), ['a@6', 'b@0', 'sticky@0']);
});

test('board: two programs that both read, then both save, keep both changes', async (t) => {
  const { dir, app, tool } = await boards(t);
  const { board } = await tool.read({ id: 'wall' });
  await app.write({ id: 'wall', scene: scene(el('a', 9, 2)) }); // moved a, deleted b
  await tool.write({ id: 'wall', scene: { ...board, elements: [...board.elements, el('sticky')] } });
  assert.deepEqual(onDisk(dir), ['a@9', 'sticky@0'], 'the move, the deletion and the sticky all stand');
});

test('board: a deletion and a picture still save when nothing else changed', async (t) => {
  const { dir, app, file } = await boards(t);
  await app.write({ id: 'wall', scene: { ...scene(el('a')), files: { pic: { id: 'pic' } } } });
  assert.deepEqual(onDisk(dir), ['a@0']);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).files), ['pic']);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['wall.json', 'wall.json.bak'], 'no lock or temporary file is left');
});

test('board: a save waits its turn behind another program that is saving the same board', async (t) => {
  const { dir, app } = await boards(t);
  const lock = await acquireStoreLock(path.join(dir, 'wall.json.lock'));
  let saved = false;
  const save = app.write({ id: 'wall', scene: scene(el('c')) }).then((result) => { saved = true; return result; });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(saved, false);
  await lock.release();
  assert.equal((await save).ok, true);
});
