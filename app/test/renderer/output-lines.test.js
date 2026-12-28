'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { linesOf, fails } = require('../../src/renderer/stage/output-lines.cjs');

test('a final line ending is not another line, and a folded failure keeps its original number', () => {
  const text = Array.from({ length: 24 }, (_, i) => i + '\t\r\n').join('');
  assert.equal(linesOf(text).folded, false);
  const view = linesOf(text + 'not ok 25 - check\n', true);
  assert.equal(view.count, 25);
  assert.equal(view.folded, true);
  assert.equal(view.start + view.lines.length, 25);
  assert.ok(fails(view.lines.at(-1)));
  assert.ok(!fails('0 failed'));
  assert.ok(fails(' FAIL  test.js'));
  assert.equal(linesOf('a\n\nb', false, true).lines[1], '');
});
