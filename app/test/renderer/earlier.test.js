'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EMPTY, liveAfter, shownRows, withPage, keepDropped, letsGo } = require('../../src/renderer/stage/earlier.cjs');
const { parts } = require('../../src/renderer/stage/peer-message.cjs');
const { groupSteps, runLine, runWhy, runCount, runningTail, firstThought } = require('../../src/renderer/stage/step-rows.cjs');

const row = (key, ts, extra) => ({ key, kind: 'assistant', text: key, ts: `2026-12-25T18:00:${String(ts).padStart(2, '0')}.000Z`, ...extra });
const step = (key, extra) => ({ key, kind: 'action', verb: 'Ran', chip: key, status: 'ok', ts: '2026-12-25T18:00:00.000Z', ...extra });
const thought = (key, text = `About ${key}.`) => ({ key, kind: 'progress', text });
const keys = (rows) => rows.map((one) => one.key);

test('rows after the edge are chosen by their number, whatever their clock says', () => {
  const blocks = [row('b1', 50), row('b4', 9), row('b5', 1), row('b6', 40)];
  assert.deepEqual(keys(liveAfter(blocks, 4)), ['b5', 'b6']);
  assert.equal(liveAfter(blocks, null), blocks);
  assert.deepEqual(liveAfter(blocks, 6), []);
});

test('the button stands where the window stops being whole, and above the pages once some are read', () => {
  const live = [row('b0', 1), row('b7', 30), row('b8', 31)];
  assert.deepEqual([shownRows(EMPTY, live, { life: 1, seq: 6 }).at, shownRows(EMPTY, live, null).at], [1, -1]);
  const first = withPage(EMPTY, { blocks: [row('a500', 20), row('a600', 25)], before: 500, hasMore: true, edge: 6, life: 1 }, live, live);
  const some = shownRows(first, live, { life: 1, seq: 6 });
  assert.deepEqual([keys(some.rows), some.at], [['b0', 'a500', 'a600', 'b7', 'b8'], 1], 'an old prompt stays above the gap');
  const all = shownRows(withPage(first, { blocks: [row('a0', 1), row('a90', 5)], before: 0, hasMore: false, edge: null, life: 1 }, live, live), live, { life: 1, seq: 6 });
  assert.deepEqual([keys(all.rows), all.at], [['a0', 'a90', 'a500', 'a600', 'b7', 'b8'], 0], 'and gives way to its own row');
});

test('a row the live window drops stays while earlier rows are on screen, also one lost while a page was read', () => {
  const asked = [row('b7', 30), row('b8', 31), row('b9', 32)];
  const now = [row('b8', 31), row('b9', 32), row('b10', 33)];
  const state = withPage(EMPTY, { blocks: [row('a500', 20)], before: 500, hasMore: true, edge: 6, life: 1 }, asked, now);
  assert.deepEqual(keys(shownRows(state, now).rows), ['a500', 'b7', 'b8', 'b9', 'b10']);
  const later = [row('b10', 33), row('b11', 34)];
  assert.deepEqual(keys(shownRows(keepDropped(state, now, later), later).rows), ['a500', 'b7', 'b8', 'b9', 'b10', 'b11']);
  assert.equal(keepDropped(EMPTY, now, later), EMPTY, 'nothing is kept for a window nobody read back');
});

test('a window at its latest message never drops what it has just read itself, only after much new work', () => {
  const live = [row('b7', 30)], page = (n) => ({ blocks: Array.from({ length: 250 }, (_, i) => step(`a${n}${100 + i}`)), before: n * 1000, hasMore: true, edge: 6, life: 1 });
  let state = EMPTY;
  for (const n of [4, 3, 2, 1]) { state = withPage(state, page(n), live, live); assert.equal(letsGo(state, true), false, `${state.rows.length} rows read`); }
  assert.equal(letsGo(state, false), true, 'somebody who comes back from reading lets go of it at once');
  const lost = Array.from({ length: 601 }, (_, i) => step(`b${7 + i}`));
  const grown = keepDropped(state, lost, [step('b900')]);
  assert.deepEqual([grown.grown, letsGo(grown, true)], [601, true]);
  assert.equal(withPage(grown, page(0), [step('b900')], [step('b900')]).grown, 0, 'a page that was asked for starts the count again');
  assert.equal(letsGo(EMPTY, false), false);
});

test('thinking folds into the steps around it, and a run stops at a message', () => {
  const items = groupSteps([thought('b1'), step('b2'), thought('b3'), step('b4'), row('b5', 1), thought('b6'), row('b7', 2), step('b8')]);
  assert.deepEqual(items.map((item) => [item.type, item.groupKey || item.block.key]), [['action-group', 'b2'], ['block', 'b5'], ['action-group', 'b6'], ['block', 'b7'], ['block', 'b8']]);
  assert.equal(runCount(items[0].blocks), '2 steps, 2 thoughts');
  assert.equal(runLine(items[0].blocks), 'Ran 2 commands');
  assert.equal(runWhy(items[0].blocks), 'About b1.');
});

test('a run keeps its name while the thinking before its first step leaves the window', () => {
  const run = [thought('b1'), thought('b2'), step('b3'), step('b4')];
  assert.equal(groupSteps(run)[0].groupKey, groupSteps(run.slice(1))[0].groupKey);
});

test('a run never joins across the end of a page, so the line someone is reading keeps its key', () => {
  const live = [step('b7'), step('b8')];
  const before = groupSteps(live, new Set(['b7']));
  const after = groupSteps([step('a1'), step('a2'), ...live], new Set(['b7']));
  assert.deepEqual(after.map((item) => item.groupKey), ['a1', 'b7']);
  assert.equal(after[1].groupKey, before[0].groupKey);
});

test('a run of nothing but thinking says its last thought in one plain sentence', () => {
  assert.equal(runLine([thought('b1'), thought('b2', '**Checking the join**\n\nThe rows share a time.')]), 'Checking the join');
  assert.equal(firstThought('The rows share a millisecond. So I use their place.'), 'The rows share a millisecond.');
  const long = firstThought(`Look at ${'word '.repeat(60)}`);
  assert(long.length <= 141 && long.endsWith('…'));
});

test('a step still running at the end is said once, by the last line', () => {
  const running = step('b9', { status: 'run' });
  assert.equal(runningTail([row('b8', 1), running]), running);
  assert.equal(runningTail([running, row('b8', 1)]), null);
  assert.equal(runningTail([step('b8', { status: 'run' }), running]), null, 'two at once are both listed');
  assert.equal(runningTail([step('b9', { status: 'run', sub: { running: true } })]), null, 'a helper keeps its row and its own progress');
});

test('a message from another session is one plain line, without the line meant for the agent that answers', () => {
  const reply = '\n\n(To reply: node C:/sandbox/sample/bin/harbor-msg send --to 1c-6e --from <your name> --file <your reply file>)';
  assert.deepEqual(parts(`The gate is green.${reply}`), { lead: 'The gate is green.', body: 'The gate is green.', more: false });
  const long = parts(`**The gate is green.** Two files wait for you.${reply}`);
  assert.deepEqual([long.lead, long.more], ['The gate is green.', true]);
  assert.equal(parts('Relay 03:20Z: the gate is green.', 'Relay').lead, '03:20Z: the gate is green.');
  assert.equal(long.body, '**The gate is green.** Two files wait for you.');
});

test('an open earlier page keeps its edge when a full run turns into a fold', () => {
  const state = { ...EMPTY, rows: [row('a0', 0)], edge: 0 };
  const before = [thought('b1'), step('b2'), step('b3'), row('b4', 2)];
  const after = [{ key: 'b1', kind: 'run', through: 3, anchor: 'b2', count: 2 }, before[3]];
  assert.equal(keepDropped(state, before, after), state);
  assert.deepEqual(keys(shownRows(state, after).rows), ['a0', 'b1', 'b4']);
  assert.equal(groupSteps(after)[0].groupKey, groupSteps(before)[0].groupKey);
});

test('a stale earlier page cannot be shown across compaction or a replacement with a short file', () => {
  const blocks = [{ key: 'b2', text: 'new' }];
  const state = withPage(EMPTY, { blocks: [{ key: 'a1', text: 'old' }], life: 2, edge: 1 }, [], []);
  for (const boundary of [null, { life: 3, seq: 1 }]) assert.deepEqual(shownRows(state, blocks, boundary).rows, blocks);
  assert.equal(withPage(state, { life: 3, blocks: [] }, [], []), EMPTY);
});

test('a note between agents opens with its news, not with who writes to whom', () => {
  const lead = (text, from) => parts(text, from).lead;
  assert.equal(lead('ceo to lead, 23:53Z, three lines.\nThe comparison starts at 6:20.\nMore.', 'ceo'), 'The comparison starts at 6:20.');
  assert.equal(lead('ceo to lead.\n\nceo: nothing holds it up now.', 'ceo'), 'nothing holds it up now.');
  assert.equal(lead('ceo to lead.', 'ceo'), 'to lead.');
  assert.equal(lead('lead: to be sure, I read it twice. Fine.', 'lead'), 'to be sure, I read it twice.');
});
