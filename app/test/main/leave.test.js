'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLeave } = require('../../src/main/leave.js');

function fixture(over = {}) {
  const log = [];
  const way = createLeave({
    stopMessages: async () => { log.push('messages'); },
    saveLists: async () => { log.push('lists'); },
    relaunch: (args) => log.push(['relaunch', ...args]),
    exit: () => log.push('exit'),
    ...over,
  });
  return { log, way };
}

test('messages stop before the lists are saved, and the process goes last', async () => {
  const sent = Promise.withResolvers();
  const order = [];
  const { log, way } = fixture({ stopMessages: () => { order.push('messages'); return sent.promise; } });
  const gone = way.leave();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([order, log], [['messages'], []], 'a message on its way holds everything else');
  assert.equal(way.hasLeft(), false);
  sent.resolve();
  await gone;
  assert.deepEqual(log, ['lists', 'exit']);
  assert.equal(way.hasLeft(), true);
});

test('asked twice, it leaves once and opens one Harbor', async () => {
  const { log, way } = fixture();
  await Promise.all([way.leave({ reopen: ['a'] }), way.leave({ reopen: ['a'] }), way.leave()]);
  assert.deepEqual(log, ['messages', 'lists', ['relaunch', 'a'], 'exit']);
});

test('a Harbor started while this one leaves is opened when it has gone, and only then', async () => {
  const { log, way } = fixture();
  assert.equal(way.openWhenGone(['b']), false, 'nothing is leaving');
  const gone = way.leave();
  assert.equal(way.openWhenGone(['b']), true);
  await gone;
  assert.deepEqual(log, ['messages', 'lists', ['relaunch', 'b'], 'exit']);
});

test('a part that fails or never answers does not keep the process', async () => {
  const { log, way } = fixture({ stopMessages: () => { throw new Error('no'); }, saveLists: () => new Promise(() => {}), limitMs: 40 });
  await way.leave();
  assert.deepEqual(log, ['exit']);
});

test('closing the window first saves once, and a later quit uses that', async () => {
  const { log, way } = fixture();
  await way.closeDown();
  assert.deepEqual(log, ['messages', 'lists']);
  await way.leave();
  assert.deepEqual(log, ['messages', 'lists', 'exit']);
});

test('the lists get the time the messages did not use', async () => {
  let clock = 0;
  const saved = Promise.withResolvers();
  const { log, way } = fixture({ limitMs: 100, now: () => clock, saveLists: () => new Promise((resolve) => setTimeout(() => { saved.resolve(); resolve(); }, 80)) });
  await way.leave();
  await saved.promise;
  assert.deepEqual(log, ['messages', 'exit']);
});
