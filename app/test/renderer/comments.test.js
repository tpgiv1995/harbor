'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../../src/shared/preview.cjs');
const { revise, place } = require('../../src/renderer/panel/comments.cjs');

const point = id => model.reference('/page.html', { tag: 'button', selector: '#' + id, text: 'Click here' }, 18);

test('comments stay on their own lines, preserving the earlier draft and exact user words', () => {
  const draft = 'A draft **with formatting**.\n';
  const words = '  Stop  “here”\n\nNext line !  ';
  const note = point('first') + ' ' + words;
  const first = revise(draft, null, note);
  const two = revise(first, null, point('second') + ' Keep it');
  assert.equal(two, draft + note + '\n' + point('second') + ' Keep it');
  assert.equal(model.split(two).filter(x => x.point).length, 2);
  assert.equal(revise(two, note, point('first') + ' New'), draft + point('first') + ' New\n' + point('second') + ' Keep it');
  assert.equal(revise(two, note, ''), draft + point('second') + ' Keep it');
  assert.equal(revise(two + ' it', point('second') + ' Keep it', 'changed'), null);
  assert.equal(revise(two + '\n' + note, note, 'different'), null);
});

test('the editor moves off the target in a corner and stays inside a short keyboard viewport', () => {
  const box = { width: 270, height: 142 };
  const bounds = { left: 10, top: 70, right: 323, bottom: 406 };
  for (const x of [12, 146, 322]) for (const y of [71, 261, 404]) {
    const pos = place(bounds, box, x, y);
    assert.ok(pos.left >= bounds.left && pos.left + box.width <= bounds.right);
    assert.ok(pos.top >= bounds.top && pos.top + box.height <= bounds.bottom);
    assert.ok(pos.top + box.height <= y || pos.top >= y);
  }
});

test('two picture chips can be told apart without changing either reference', () => {
  const a = { x: .08, y: .27 }, b = { x: .52, y: .66 };
  const make = end => model.reference('/picture.png', { tag: 'picture', label: 'picture.png', area: model.spot(a, end) });
  const marks = model.split(make(a) + ' First\n' + make(b) + ' Next').filter(part => part.point);
  assert.deepEqual(marks.map(part => model.caption(part.point)), ['picture.png · 8%, 27%', 'picture.png · 8%, 27% to 52%, 66%']);
  assert.equal(marks[0].text, make(a));
  assert.equal(marks[1].text, make(b));
  assert.equal(model.caption(model.parse(point('first'))), 'Click here');
});

test('two same-named controls keep their pin numbers when reviewing the message', () => {
  const first = point('top'), second = point('lower');
  const text = second + ' Set aside\n' + first + ' Choose';
  const compose = require('../../src/renderer/stage/compose-doc.cjs');
  const spec = compose.markdownToSpec(text);
  assert.deepEqual(spec.map(row => row.children[0].children[0]), ['1. Click here', '2. Click here']);
  for (const parser of [model, require('../../src/renderer/stage/session-reference.cjs')]) {
    const parts = parser.split(text);
    assert.deepEqual(parts.filter(x => x.point).map(x => parser.caption(x.point)), ['1. Click here', '2. Click here']);
    assert.equal(parts.map(x => x.text).join(''), text);
  }
});

test('the phone queue shows labels and comments while retaining the exact text for delivery', () => {
  const item = { text: point('top') + ' Change the date', textPreview: '[Point page="/page.html" name=' };
  assert.equal(model.queueLabel(item), 'Click here Change the date');
  assert.equal(item.text, point('top') + ' Change the date');
  assert.equal(model.queueLabel({ textPreview: 'A message' }), 'A message');
});
