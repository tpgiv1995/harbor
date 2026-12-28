'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../../src/renderer/panel/panel-model.cjs');
test('panel restores known tabs and clamps the dragged width', () => {
  assert.deepEqual(m.preferences({ tab: 'other' }), { open: false, tab: 'Artifacts', width: 420, pageWidth: 420 });
  assert.deepEqual(m.preferences({ open: true, tab: 'Changes', width: 1234 }), { open: true, tab: 'Changes', width: 1234, pageWidth: 420 });
  assert.equal(m.widthOf(1480, 1050), 1050);
  assert.equal(m.preferences({ width: 320, pageWidth: 1120 }).pageWidth, 1120);
  assert.equal(m.widthOf(30), 320);
  assert.deepEqual([10, 1024, 1048576].map(m.size), ['10 B', '1 KB', '1.0 MB']);
});
test('panel updates belong to one session and new work lights the dot again', () => {
  const items = m.newest({}, { sessionId: 'one', at: 5 });
  assert(m.unread(items, { one: 4 }, 'one'));
  assert(!m.unread(items, { one: 5 }, 'one'));
  assert(!m.unread(items, {}, 'two'));
  assert.deepEqual(m.newest(items, { sessionId: 'one', at: 0 }), {});
});
test('activity draws the newest plan and ongoing work, waiting does not start a turn', () => {
  const blocks = [{ kind: 'user', ts: 'start' }, { kind: 'user', queueState: 'waiting', ts: 'later' },
    { kind: 'tasks', tasks: [{ status: 'completed' }] }, { sub: { running: true } }];
  assert.equal(m.lastPrompt(blocks), 'start');
  const result = m.activity({ background: { outstanding: [{ id: 'job', kind: 'command' }] } }, blocks, false, 100);
  assert.deepEqual([result.plan, result.jobs.length, result.helpers.length], ['1 of 1 complete', 1, 1]);
});

test('review follows the chosen turn and search matches folder names without case', () => {
  const prompts = [{ kind: 'user', ts: 'old' }, { kind: 'user', ts: 'new' }];
  assert.equal(m.reviewScope(prompts, 'Last turn', 'old'), 'new');
  assert.equal(m.reviewScope(prompts, 'This turn', 'old'), 'old');
  assert.equal(m.reviewScope(prompts, 'Whole session', 'old'), null);
  const files = [{ name: 'src/main.js' }, { name: 'README.md' }];
  assert.deepEqual(m.matchingFiles(files, ' SRC '), [files[0]]);
});

test('long searches and texts draw at most 200 items and retain every line', () => {
  const items = Array.from({ length: 30001 }, (_, i) => ({ name: 'a' + i }));
  const hits = m.page(m.matchingFiles(items, 'a'));
  assert.deepEqual([hits.rows.length, hits.more], [200, 29801]);
  assert.equal(m.page(items, 150).rows[0], items.at(-1));
  assert.equal(m.when(0, 240000), '4m');
  assert.equal(m.when(0, 500), 'now');
  assert.equal(m.when(new Date(2026, 11, 24).getTime(), new Date(2026, 11, 26).getTime()), 'Dec 24');
});
test('overlay preserves window sizes and moves only the covered amount', () => {
  const base = { width: 652, viewport: 956, panel: 420, count: 4, cols: 2, selectedRight: 652 };
  assert.deepEqual(m.layout(base), { overlay: true, shift: 428 });
  assert.deepEqual(m.layout({ ...base, width: 1100 }), { overlay: false, shift: 0 });
  assert.deepEqual(m.layout({ ...base, width: 1500, count: 16, cols: 4 }), { overlay: true, shift: 0 });
  assert(!m.layout({ ...base, width: 1700, viewport: 1800, count: 16, cols: 4 }).overlay);
});
test('the terminal, notes and board own their keys, while the message box takes the shortcuts', () => {
  for (const key of ['j', ';', 'F6', 'f']) {
    const event = { key, ctrlKey: key !== 'F6' };
    assert(m.ownsShortcut('agents', false, event));
    assert(!m.ownsShortcut('agents', true, event));
    for (const view of ['notes', 'board']) assert(!m.ownsShortcut(view, false, event));
  }
});

test('a narrow label keeps its identifying suffix and its entire copyable text', () => {
  const file = '2026-12-26-side-panel-findings-complete.pdf';
  const parts = m.splitName(file);
  assert.equal(parts.join(''), file);
  assert(parts[1].endsWith('complete.pdf'));
  assert.equal(m.splitName('a').join(''), 'a');
});

test('open a reviewed line on the right page', () => {
  assert.deepEqual([undefined, 1, 200, 201, 650].map(m.linePage), [0,0,0,1,3]);
});

test('ordinary titles remain intact and artifact icons are drawn paths', () => {
  assert.equal(m.fileTitle('October by office', 'work/view.html'), false);
  assert.equal(m.fileTitle('view.html', 'work/view.html'), true);
  assert.equal(new Set(['html','markdown','image','video','pdf','diff'].map(m.icon)).size, 6);
  assert.equal(m.icon('html'), m.icon('url'));
  assert.match(m.icon('text'), /^M/);
});
test('the selected window stands beside the panel or the panel covers the stage', () => {
  const base = { width: 1103, viewport: 1422, panel: 680, count: 4, cols: 2, selectedRight: 1103 };
  assert.equal(m.arrangement(base).single, true);
  assert.equal(m.arrangement(base).free, 415);
  assert.equal(m.arrangement({ ...base, panel: 450 }).single, false);
  assert.equal(m.arrangement({ ...base, width: 652, panel: 420 }).cover, true);
  assert.equal(m.arrangement({ ...base, width: 652, panel: 320 }).cover, false);
});

test('review notes move with the session and keep the file scope', () => {
  const notes = new Map([['["pane:p","a"]', [1]], ['["s","a"]', [2]], ['["other","a"]', [3]]]);
  m.moveNotes(notes, 'pane:p', 's');
  assert.deepEqual([...notes], [['["s","a"]', [2,1]], ['["other","a"]', [3]]]);
});

test('3,000 initial badges take one pass and a refresh reconciles concurrent edits and removals', async (t) => {
  const rows = Array.from({ length: 3000 }, (_, i) => ({ sessionId: 's' + i, at: 1 }));
  let resolve, changed, reads = 0, writes = 0, items = {};
  const stop = m.watchBadges({
    onChange(fn) { changed = fn; return () => { changed = null; }; },
    read() { reads++; return new Promise((done) => { resolve = done; }); },
  }, (apply) => { items = apply(items); writes++; });
  const start = performance.now();
  resolve({ updates: rows });
  await Promise.resolve();
  t.diagnostic('3,000 badges in ' + (performance.now() - start).toFixed(2) + ' ms');
  assert.equal(Object.keys(items).length, 3000);
  assert.equal(writes, 1);
  const refresh = changed({ refresh: true });
  changed({ sessionId: 's1', at: 3 });
  changed({ sessionId: 's2', at: 0 });
  resolve({ updates: rows.slice(0, 3) });
  await refresh;
  assert.equal(reads, 2);
  assert.deepEqual(Object.keys(items), ['s0', 's1']);
  assert.equal(items.s1.at, 3);
  stop();
  assert.equal(changed, null);
});
