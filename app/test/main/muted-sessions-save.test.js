'use strict';
// The bell says what the file holds: a mute that could not be saved is not a mute.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { component, nodes } = require('../support/jsx-component.js');
const { createMutedSessions } = require('../../src/main/muted-sessions.js');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-muted-save-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'muted-sessions.json');
}
const saved = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).muted;
// What the IPC handler does: make the change, answer with the list.
const change = async (muted, id, on) => { muted.set(id, on); return muted.list(); };

test('a mute that could not be saved is refused and not in force', async (t) => {
  const file = fixture(t);
  const muted = createMutedSessions({ file });
  await change(muted, 'one', true);
  const rename = t.mock.method(fsp, 'rename', async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
  const sync = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
  await assert.rejects(change(muted, 'two', true), /disk full/);
  assert.equal(muted.has('two'), false);
  await assert.rejects(change(muted, 'one', false), /disk full/);
  assert.equal(muted.has('one'), true, 'the file still says muted');
  rename.mock.restore(); sync.mock.restore();
  assert.deepEqual(await muted.list(), ['one'], 'a refused change is told once, to whoever made it');
  assert.deepEqual(await change(muted, 'two', true), ['one', 'two']);
  assert.deepEqual(saved(file), ['one', 'two']);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['muted-sessions.json']);
});

test('two bells clicked together both land', async (t) => {
  const file = fixture(t);
  const muted = createMutedSessions({ file });
  await Promise.all([change(muted, 'one', true), change(muted, 'two', true)]);
  assert.deepEqual(saved(file), ['one', 'two']);
});

test('a list that could not be read at the start is read again, never started over', async (t) => {
  const file = fixture(t);
  fs.writeFileSync(file, JSON.stringify({ v: 1, muted: ['one'] }));
  const busy = () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); };
  const sync = t.mock.method(fs, 'readFileSync', busy);
  const muted = createMutedSessions({ file });
  sync.mock.restore();
  const read = t.mock.method(fsp, 'readFile', async () => busy());
  await assert.rejects(change(muted, 'two', true), /held/);
  read.mock.restore();
  assert.deepEqual(saved(file), ['one']);
  assert.deepEqual(await change(muted, 'two', true), ['one', 'two']);
});

test('the bell says when its change was not saved, and clears that when it is', async (t) => {
  let answer = () => Promise.reject(new Error('disk full'));
  globalThis.window = { harbor: { session: { muted: (asked) => answer(asked) } } };
  try {
    // The bell shows only while notifications are on, so the bundle switches them on first.
    const from = (file) => JSON.stringify(path.resolve(__dirname, '../../src/renderer', file));
    const entry = path.join(path.dirname(fixture(t)), 'bell.jsx');
    fs.writeFileSync(entry, `import { applyPreferences } from ${from('app-preferences.cjs')};\napplyPreferences({ notifications: true });\nexport { MuteBell } from ${from('stage/MuteBell.jsx')};\n`);
    const bell = component(entry, 'MuteBell');
    const draw = () => nodes(bell.render({ sessionId: 's1' })).find((node) => node.type === 'button');
    assert.ok(draw(), 'the bell is there while notifications are on');
    draw().props.onClick({ stopPropagation() {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(draw().props.title, /not saved/i);
    assert.equal(draw().props['aria-label'], draw().props.title);
    assert.doesNotMatch(draw().props.className, / off/, 'it does not show a mute that is not there');
    answer = () => Promise.resolve(['s1']);
    draw().props.onClick({ stopPropagation() {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(draw().props.className, / off/);
    assert.match(draw().props.title, /Notify me/);
  } finally { delete globalThis.window; }
});
