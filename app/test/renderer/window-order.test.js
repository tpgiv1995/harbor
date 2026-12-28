const test = require('node:test');
const assert = require('node:assert/strict');
const { windowsByUse, step } = require('../../src/renderer/stage/window-order.cjs');
test('only open windows, selected first, restored by use, wrap in either direction', () => {
  const tiles = [1, 2, 3, 4].map(sessionId => ({ sessionId, lastSel: sessionId }));
  const order = windowsByUse(tiles, 2, [5, 1, 2]);
  assert.deepEqual(order, [2, 1, 4, 3]);
  assert.equal(step(order, 3, false), 0);
  assert.equal(step(order, 0, true), 3);
  assert.deepEqual(windowsByUse(tiles, 1, order), [1, 2, 4, 3]);
});
