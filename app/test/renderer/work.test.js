'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { report, currentWork } = require('../../src/renderer/stage/work.cjs');
const prompt = { key: 'a', kind: 'user', ts: '2026-01-01T10:00:00Z' };
const action = { kind: 'action', key: 'b', status: 'ok', verb: 'Wrote', changes: [{ path: 'a.png', created: true }] };
const reply = { kind: 'assistant', key: 'r', text: '[Example](https://example.org/)', ts: '2026-01-01T10:02:00Z' };

test('made files require success, sources require a read or a matching link', () => {
  const search = { kind: 'action', key: 's', status: 'ok', hits: [{ url: 'https://example.org/' }, { url: 'https://example.org/unused' }] };
  const rows = [prompt, action, search, { ...action, status: 'err', key: 'x' }, reply];
  const { made, after } = report(rows, false);
  assert.deepEqual([...made.values()], [['a.png']]);
  assert.deepEqual(after.get('r').sources, [search.hits[0]]);
  assert.equal(after.get('r').files, 1);
  assert.equal(report(rows, true).after.size, 0);
  assert.equal(report([prompt, reply], false).after.size, 0);
});
test('only one active point receives the following work', () => {
  const tasks = [{ id: '1', subject: 'First', status: 'completed' }, { id: '2', subject: 'Second', status: 'in_progress' }];
  const rows = [prompt, { kind: 'action', status: 'ok', plan: tasks }, action];
  const work = currentWork(rows);
  assert.equal(work.label, '2 of 2');
  assert.equal(work.points[1].steps[0], action);
  assert.equal(currentWork([...rows, { ...prompt, key: 'new' }]).points.length, 0);
});

test('only the final complete test run supplies the total and opens its evidence', () => {
  const first = { ...action, tests: { passed: 150, failed: 2 } };
  const last = { ...action, key: 'c', tests: { passed: 154, failed: 0 } };
  const result = (...rows) => report([prompt, ...rows, reply], false).after.get('r');
  assert.equal(result(first, last).passed, 154);
  assert.equal(result(first, last).failed, 0);
  assert.deepEqual(result(first, last).tests, [last]);
  assert.equal(result(last, first).failed, 2);
  assert.equal(result(last, { ...first, tests: null }).passed, 0);
  assert.equal(result(last, { ...action, status: 'err', tests: last.tests }).passed, 0);
  assert.equal(result(first, { ...last, refused: true }).failed, 2);
});

test('repeated writes use one tile even with a different path spelling', () => {
  const write = (key, path) => ({ ...action, key, changes: [{ path, created: true }] });
  const view = report([prompt, write('first', 'C:/demo/map.png'), write('last', 'c:/DEMO/Map.png'), reply], false);
  assert.deepEqual([...view.made.keys()], ['first']);
  assert.equal(view.after.get('r').pictures, 1);
  assert.deepEqual(view.after.get('r').saved, ['C:/demo/map.png']);
});
