'use strict';

// Keys reach a terminal in the order they were typed (in-turn.js), and none passes one that
// was refused. 2026-12-26: a key that waited for a held file came after the next one.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createInTurn } = require('../../src/main/in-turn.js');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('one after the other for one pane; another pane waits for nobody', async () => {
  const turn = createInTurn();
  const typed = [];
  const key = (pane, text, ms) => turn(pane, async () => { await wait(ms); typed.push(text); return { ok: true }; });
  await Promise.all([key('p1', 'a', 40), key('p1', 'b', 0), key('p2', 'x', 0), key('p1', 'c', 5)]);
  assert.deepEqual(typed, ['x', 'a', 'b', 'c']);
});

test('those that waited behind a refused one are refused with it; the next one typed is not', async () => {
  const turn = createInTurn();
  const typed = [];
  const key = (text, answer) => turn('p1', async () => { await wait(10); if (answer.ok) typed.push(text); return answer; });
  const answers = await Promise.all([key('a', { ok: true }), key('b', { ok: false, reason: 'not now' }), key('c', { ok: true })]);
  assert.deepEqual(answers, [{ ok: true }, { ok: false, reason: 'not now' }, { ok: false, reason: 'not now' }]);
  assert.deepEqual([await key('d', { ok: true }), typed], [{ ok: true }, ['a', 'd']]);
});

test('one that throws holds nobody up', async () => {
  const turn = createInTurn();
  const first = turn('p1', async () => { throw new Error('the pane is gone'); });
  const second = turn('p1', async () => 'typed');
  await assert.rejects(first, /gone/);
  assert.equal(await second, 'typed');
});
