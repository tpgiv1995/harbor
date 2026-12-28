'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { queue, awayLine } = require('../../src/renderer/needs/island.cjs');
const { gridPage, sizes } = require('../../src/renderer/stage/grid-nav.cjs');

test('every fixed grid keeps the selected slot visible without closing other windows', () => {
  for (const size of sizes) for (let slot = 0; slot < 16; slot++) {
    const { cols, rows, offset } = gridPage(16, 'tiles', size, slot);
    assert.equal(cols * rows, size);
    assert.ok(offset <= slot && slot < offset + size && offset + size <= 16);
  }
  assert.deepEqual(gridPage(16, 'columns', 2, 11), { cols: 16, rows: 1, offset: 0 });
  assert.deepEqual(gridPage(5, 'tiles', null), { cols: 3, rows: 2, offset: 0 });
});

test('one deadline, paused under a pointer or a question and resumed after Undo', () => {
  const q = queue();
  const next = (now, extra) => q.advance({ now, ids: ['a'], ...extra });
  assert.equal(next(0).due, 8000);
  assert.equal(next(3000, { paused: true }).due, null);
  assert.equal(next(20000, { question: true }).due, null);
  q.notice({ label: 'Undo' }, 30000);
  assert.equal(next(30000).due, 36000);
  assert.equal(next(35000, { paused: true }).due, null);
  assert.equal(next(50000).due, 51000);
  assert.equal(next(51000).due, 56000);
  assert.equal(next(56000).due, null);
  assert.equal(next(90000).head, undefined);
});
test('three names then one total, visits retire rows, repeated pushes cost no time', () => {
  const q = queue(), ids = Array.from('abcdefg');
  const at = (now) => q.advance({ ids, now }).head;
  assert.equal(at(0).id, 'a');
  assert.equal(at(8000).id, 'b');
  assert.equal(at(16000).id, 'c');
  assert.equal(at(24000).count, 4);
  assert.equal(at(32000), undefined);
  assert.equal(q.advance({ now: 33000, ids: ['z'] }).head.id, 'z');
  assert.equal(q.advance({ now: 34000, ids: ['x'] }).head, undefined);
  assert.equal(q.advance({ now: 3700000, ids: ['a'] }).head.id, 'a');
});
test('away time is measured from timestamps and never padded with empty counts', () => {
  assert.equal(awayLine(1800000, 0, 0), '');
  assert.equal(awayLine(7800000, 2, 3), 'You were away 2 h 10 min. 2 need you, 3 finished.');
});

test('the expanded face counts the full list without repeating any question', () => {
  const { summary } = require('../../src/renderer/needs/island.cjs');
  const line = (rows, finished, working) => summary({ rows: Array(rows), finished: Array(finished), working: Array(working) }, 5, 0);
  assert.equal(line(2, 0, 1), '2 need you · 1 working');
  assert.equal(line(0, 3, 2), '3 finished · 2 working');
  assert.equal(line(0, 0, 0), '5 open');
});

const { cards, entry, step, diskAlert, momentLine } = require('../../src/renderer/needs/island.cjs');
test('row remembers a card, questions override only on entry, arrows wrap', () => {
  assert.deepEqual(cards, ['Now','Plans','New','Windows','Screen','Computer']);
  assert.equal(entry('New', 0), 'New');
  assert.equal(entry('New', 1), 'Now');
  assert.equal(entry('unknown', 0), 'Now');
  assert.equal(step('Now', -1), 'Computer');
  assert.equal(step('Computer', 1), 'Now');
  assert.equal(momentLine({ question: { title: 'Map' }, action: { text: 'Undo' } }), 'Undo');
  assert.equal(momentLine({ question: { title: 'Map' } }), 'Map needs you');
  assert.equal(momentLine({ done: { title: 'Map' } }), 'Map finished');
});
test('only below sixty, reset above seventy or another twenty down', () => {
  let last = null;
  const alerts = [];
  for (const free of [60,59.8,59,70,null,40,39.8,20,19,71,58]) {
    const result = diskAlert(last, free);
    if (result.warn) alerts.push(free);
    last = result.last;
  }
  assert.deepEqual(alerts, [59.8,39.8,19,58]);
});
test('disk and Undo share a clock, neither expires behind a card', () => {
  const mail = queue();
  const advance = (now, paused) => mail.advance({ now, ids: ['a'], paused });
  mail.notice({text:'Undo'}, 1);
  mail.disk('58 GB', 2);
  assert.equal(advance(3,true).due,null);
  assert.equal(advance(8000,false).action.text,'Undo');
  assert.equal(advance(14000,false).disk,'58 GB');
  assert.equal(advance(20000,false).due,28000);
});

test('a question pauses disk time, recovery removes a pending warning, the finish keeps its remaining time', () => {
  const mail = queue();
  const read = (now, question) => mail.advance({ now, question, ids: ['a'] });
  read(0);
  mail.disk('58 GB', 2000);
  assert.equal(read(2000).due, 8000);
  assert.equal(read(3000, true).due, null);
  assert.equal(read(14000).due, 19000);
  mail.disk(null, 15000);
  assert.equal(read(15000).due, 21000);
  assert.equal(read(21000).head, undefined);
});

test('recent projects use distinct starts, including new launches before their first transcript', () => {
  const { recentProjects } = require('../../src/shared/recent-projects.cjs');
  const history = Array.from('ABCDEFG', (letter, i) => ({
    cwd: 'C:/' + letter, meta: { start: new Date(1000 + i).toISOString() }, lastActiveMs: 10000 - i,
  }));
  const rows = [...history, { cwd: 'c:\\f', at: 1200 }, { cwd: 'C:/New', at: 1400 }, { cwd: 'C:/Hidden', at: 1600 }];
  assert.deepEqual(recentProjects(rows, r => !r.cwd.endsWith('Hidden')).map(r => r.cwd),
    ['C:/New', 'c:\\f', 'C:/G', 'C:/E', 'C:/D', 'C:/C']);
});
