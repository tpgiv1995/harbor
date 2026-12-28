'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { newMessages, nextWaiting, awayFromEnd } = require('../../src/renderer/stage/reply-tools.cjs');
test('jump counts new messages only and never guesses after eviction', () => {
  const blocks = ['user', 'progress', 'assistant', 'action', 'user'].map((kind, key) => ({ key, kind }));
  assert.equal(newMessages(blocks, 0), 2);
  assert.equal(newMessages(blocks, 4), 0);
  assert.equal(newMessages(blocks, -1), 0);
  assert.equal(awayFromEnd({ scrollHeight: 500, scrollTop: 100, clientHeight: 200 }), true);
  assert.equal(awayFromEnd({ scrollHeight: 500, scrollTop: 290, clientHeight: 200 }), false);
  assert.equal(awayFromEnd({ scrollHeight: 500, scrollTop: 0, clientHeight: 0 }), false);
});
test('F6 cycles only sessions asking a question', () => {
  const ids = new Set(['a', 'b']);
  assert.equal(nextWaiting(ids, 'other'), 'a');
  assert.equal(nextWaiting(ids, 'a'), 'b');
  assert.equal(nextWaiting(ids, 'b'), 'a');
  assert.equal(nextWaiting([], 'a'), null);
});
