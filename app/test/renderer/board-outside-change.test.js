'use strict';

// The canvas saves a drawing about a second after it was made. Another program (the
// command line) can save the same board inside that second. Two real stores stand in for
// the two programs, and the canvas side does what WhiteboardView does: on the change, take
// it in; then the waiting save goes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createWhiteboardStore } = require('../../src/main/providers/whiteboard.js');
const { takeOutsideChange } = require('../../src/renderer/whiteboard/outside-change.cjs');

const note = (id, version = 1) => ({ id, type: 'rectangle', x: 0, y: 0, width: 10, height: 10, version });
const scene = (...ids) => ({ elements: ids.map((id) => note(id)), files: {}, appState: {} });

async function board(t, ids) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-outside-change-'));
  const logger = { error() {}, warn() {}, log() {} };
  const [app, cli] = [createWhiteboardStore({ dir, logger }), createWhiteboardStore({ dir, logger })];
  t.after(() => { app.close?.(); cli.close?.(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { board: { id } } = await app.create({ name: 'Plan' });
  await app.write({ id, scene: scene(...ids) });
  await app.read({ id });
  const outside = async (...now) => { await cli.read({ id }); assert.equal((await cli.write({ id, scene: scene(...now) })).ok, true); };
  const pendingRef = { current: null };
  const flushSave = async () => {
    const waiting = pendingRef.current;
    if (!waiting) return { ok: true };
    pendingRef.current = null;
    return app.write(waiting);
  };
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8')).elements.map((el) => el.id).sort();
  return { id, app, outside, pendingRef, flushSave, saved };
}

test('a drawing waiting to be saved keeps what another program saved meanwhile, and what it removed', async (t) => {
  const { id, app, outside, pendingRef, flushSave, saved } = await board(t, ['first', 'old']);
  pendingRef.current = { id, scene: scene('first', 'old', 'mine') };
  await outside('first', 'theirs');
  const result = await takeOutsideChange({ id, read: app.read, flushSave, pendingRef });
  assert.ok(result.board.elements.some((el) => el.id === 'theirs'), 'the canvas is given their change');
  await flushSave();
  assert.deepEqual(saved(), ['first', 'mine', 'theirs']);
});

test('a drawing made while the changed board is being read keeps that change too', async (t) => {
  const { id, app, outside, pendingRef, flushSave, saved } = await board(t, ['first']);
  await outside('first', 'theirs');
  const read = async (args) => {
    const result = await app.read(args);
    pendingRef.current = { id, scene: scene('first', 'mine') };
    return result;
  };
  await takeOutsideChange({ id, read, flushSave, pendingRef });
  await flushSave();
  assert.deepEqual(saved(), ['first', 'mine', 'theirs']);
});

test('a drawing waiting for another board is left alone', async (t) => {
  const { id, app, outside, pendingRef, saved } = await board(t, ['first']);
  await outside('first', 'theirs');
  const other = { id: 'another-board', scene: scene('x') };
  pendingRef.current = other;
  await takeOutsideChange({ id, read: app.read, flushSave: async () => ({ ok: false }), pendingRef });
  assert.deepEqual(pendingRef.current, other);
  assert.deepEqual(saved(), ['first', 'theirs']);
});
