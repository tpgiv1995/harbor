'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const found = require('../../src/renderer/jump/message-hits.cjs');

test('an empty message search suggests how to broaden the current query', () => {
  assert.equal(found.hint(''), 'Use quotes to find an exact phrase.');
  assert.equal(found.hint('"south end"'), 'Try removing the quotes.');
  assert.equal(found.hint('south end'), 'Try fewer words.');
  assert.equal(found.hint('south'), 'Check the spelling or try another word.');
});

test('message results leave the selected session under Enter and keep commands independent', () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ kind: 'session', key: 's' + i }));
  const view = { scope: 'all', groups: [{ key: 'session', label: 'Sessions', items }], flat: items };
  const rows = [1, 2, 3].map(id => ({ sessionId: 'a', id }));
  const shown = found.merge(view, rows, 'kettle', false);
  assert.deepEqual(shown.flat.slice(0, 5).map(r => r.key), ['s0', 's1', 's2', 'message:1', 'message:2']);
  assert.equal(shown.flat.filter(r => r.kind === 'session').length, 8);
  assert.deepEqual(found.merge(view, rows, 'kettle', true).flat.map(r => r.hit.id), [1, 2, 3]);
  assert.equal(found.request('> kettle', 'commands', false), '');
  assert.equal(found.request('jobs: brew', 'all', false), '');
  assert.equal(found.request('> kettle', 'commands', true), '> kettle');
});

test('show the matching sentence and original spelling even deep in a long excerpt', () => {
  const sentence = 'A café named Sunlight.';
  const snippet = 'X'.repeat(1024) + '. ' + sentence + ' The next sentence.';
  const pieces = found.excerpt(snippet, 'cafe sunl');
  assert.deepEqual(pieces.filter(p => p.hit).map(p => p.text), ['café', 'Sunlight']);
  assert.ok(pieces.map(p => p.text).join('').includes(sentence));
  assert.ok(pieces.map(p => p.text).join('').length < 200);
  assert.equal(found.excerpt('✨ a bright star', '✨')[0].hit, true);
  assert.equal(found.excerpt('Try **button** [Go](index)', 'button').map(p => p.text).join(''), 'Try button Go');
});

test('quoted phrases highlight as a unit, without stray words', () => {
  const marked = (text, q) => found.excerpt(text, q).filter(p => p.hit).map(p => p.text);
  assert.deepEqual(marked('The orange trees are at the park.', '"the orange trees"'), ['The orange trees']);
  assert.deepEqual(marked('The tree house is near the pond.', '"the tree" pond'), ['The tree', 'pond']);
  assert.deepEqual(marked('The store can’t find a lost tool.', "can't"), ['can’t']);
});

test('show every short message-only list even in the mixed view', () => {
  const hits = [1, 2, 3, 4].map(id => ({ sessionId: 'one', id }));
  const top = found.merge({ scope: 'all', groups: [], flat: [] }, hits, 'fresh', false);
  assert.equal(top.flat.length, 4);
});

test('a passage can start on an overlapping prefix and must respect word boundaries', () => {
  const selected = (text, query) => {
    const hit = found.passage(text, query);
    return hit && text.slice(hit.start, hit.end);
  };
  assert.equal(selected('The morning morning morning boat returned.', 'morn morn boa'), 'morning morning boat');
  assert.equal(selected("It doesn’t matter. We don't know how.", "don't know how"), "don't know how");
  assert.equal(selected('The bluebird and the BLUE🌟. A blue cup.', '"blue"'), 'blue');
  assert.equal(selected('A bluebird and a blueberry.', 'berry'), null);
  assert.equal(selected('Over the water. CAFÉ by the sea.', 'cafe by'), 'CAFÉ by');
  assert.equal(selected('blue, sky', '"blue sky"'), 'blue, sky');
  assert.equal(selected('Oars and waves', 'oar wave'), 'waves');
});
