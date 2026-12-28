const test = require('node:test');
const assert = require('node:assert/strict');
const { position, addMark } = require('../../src/renderer/stage/picture-marks.cjs');
const { serializeDraft, deserializeDraft } = require('../../src/renderer/draft-store.cjs');

test('fractions survive resize and a drag beyond the picture', () => {
  const p = position({ left: 10, top: 15, width: 100, height: 200 }, 35, 215);
  assert.deepEqual(p, { x: .25, y: 1 });
  assert.deepEqual(position({ left: 0, top: 0, width: 200, height: 400 }, 50, 450), p);
  assert.deepEqual(addMark([], 'Box', p, p, .01), []);
});
test('numbering ignores arrows and reuses an undone number after draft restore', () => {
  const p = { x: .5, y: .5 };
  const add = (items, tool) => addMark(items, tool, p, { x: .9, y: .7 }, .01);
  const marks = ['Number', 'Arrow', 'Number'].reduce(add, []);
  assert.deepEqual(marks.map(m => m.number), [1, undefined, 2]);
  const markup = { source: 'original.png', marks };
  const data = serializeDraft({ attachments: [{ path: 'new.png', markup, thumbDataUri: 'omit' }] });
  assert.equal(JSON.stringify(data).includes('omit'), false);
  const [picture] = deserializeDraft(JSON.parse(JSON.stringify(data))).attachments;
  assert.deepEqual(picture.markup, markup);
  assert.equal(add(picture.markup.marks.slice(0, -1), 'Number').at(-1).number, 2);
});
