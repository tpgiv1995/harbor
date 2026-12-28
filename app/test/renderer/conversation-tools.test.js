'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const tools = require('../../src/renderer/stage/conversation-tools.cjs');
test('find reaches a folded step and a reply by their own anchors and wraps', () => {
  const hits = tools.matches([{ groupKey: 'g', blocks: [{ chip: 'read Sample' }] }, { block: { key: 'r', text: 'sample one' } }], 'sample');
  assert.deepEqual(hits.map((r) => [r.key, r.match]), [['g','Sample'],['r','sample']]);
  assert.deepEqual([tools.choice(2,-1), tools.choice(2,2), tools.choice(0,2)], [1,0,0]);
});

test('the boundary precedes the first new message and quoting keeps blank lines', () => {
  const rows = ['user','progress','assistant'].map((kind, i) => ({ block: { kind, ts: new Date(i + 1).toISOString() } }));
  assert.equal(tools.firstUnseen(rows, 1), 2);
  assert.equal(tools.firstUnseen(rows, undefined), -1);
  assert.equal(tools.quote('one\n\ntwo'), '> one\n> \n> two\n\n');
});

test('quoting into a draft starts a new paragraph without dropping the draft', () => {
  assert.equal(tools.appendQuote('existing', tools.quote('reply')), 'existing\n\n> reply\n\n');
});
