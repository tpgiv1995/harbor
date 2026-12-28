'use strict';

// The title bar's "needs you" tray: which rows it draws, and which question one
// press may answer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { answerable, answerPayload, askWords, since, trayRows } = require('../../src/renderer/needs/needs-tray.cjs');
const { initialForm, reduce, toPayload } = require('../../src/renderer/stage/ask-form.cjs');

const NOW = 1_800_000_000_000;
const question = (extra = {}) => ({ header: 'Total', question: 'Count both lines?', options: [{ index: 0, label: 'Yes', description: 'As in the draft' }, { index: 1, label: 'No' }], ...extra });
const ask = (extra = {}) => ({ id: 'ask-1', sessionId: 'a', at: NOW - 4 * 60_000, questions: [question()], ...extra });
const read = (file) => fs.readFileSync(path.join(__dirname, '../../src/renderer', file), 'utf8');

test('every waiting session is a row, longest wait first', () => {
  const sessions = new Map([
    ['a', { id: 'a', project: 'reports', title: 'October', lastActiveMs: NOW }],
    ['b', { id: 'b', project: '~', firstPrompt: 'Fix it', lastActiveMs: NOW - 90 * 60_000 }],
  ]);
  const rows = trayRows({ ids: new Set(['a', 'b', 'gone']), sessions, asks: new Map([['a', ask()]]), now: NOW });
  assert.deepEqual(rows.map((row) => [row.id, row.project, row.title, row.when]), [['b', 'home', 'Fix it', '1h'], ['a', 'reports', 'October', '4m']]);
  assert.equal(rows[1].line, 'Count both lines?');
  assert.deepEqual(rows[1].options.map((option) => option.label), ['Yes', 'No']);
  assert.match(rows[0].line, /Open it to see the question/);
  assert.equal(rows[0].options, null, 'nothing to press without a question');
});

test('one press answers only what it can answer whole', () => {
  assert.ok(answerable(ask()));
  assert.equal(answerable(null), null);
  assert.equal(answerable(ask({ kind: 'permission' })), null, 'a permission is decided in its window');
  assert.equal(answerable(ask({ questions: [question(), question()] })), null);
  assert.equal(answerable(ask({ questions: [question({ multiSelect: true })] })), null);
  assert.equal(answerable(ask({ questions: [question({ options: [] })] })), null);
  assert.equal(answerable(ask({ questions: [question({ options: [{ label: 'x'.repeat(60) }] })] })), null, 'a choice that cannot be read there');
  assert.equal(answerable(ask({ questions: [question({ options: [{ label: 'A', preview: 'code' }] })] })), null);
});

test('the answer is the one the form in the window sends', () => {
  const one = ask();
  assert.deepEqual(answerPayload(one, 1), toPayload(one.questions, reduce(initialForm(one.questions), one.questions, { type: 'pick', q: 0, option: 1 })));
});

test('the words of a question, of several, and of a permission', () => {
  assert.equal(askWords(ask({ questions: [question(), question()] })), 'Count both lines? And 1 more question.');
  assert.equal(askWords({ kind: 'permission', prompt: { toolName: 'Bash' } }), 'Asks to use Bash');
  assert.deepEqual([0, 5, 200, 3000].map((minutes) => since(NOW - minutes * 60_000, NOW)), ['now', '5m', '3h', '2d']);
});

test('the title bar draws the tray, and the rail is never narrowed to it', () => {
  assert.match(read('TitleBar.jsx'), /\{needs \? <NeedsTray \{\.\.\.needs\} \/> : null\}/);
  assert.match(read('TitleBar.jsx'), /closest\('\.island-body'\)/, 'a double click on it does not maximize');
  assert.doesNotMatch(read('sidebar/Sidebar.jsx'), /waitingOnly/);
});

test('only a session the rail has a row for is counted', () => {
  assert.match(read('index.jsx'), /listed: railIds\.has\(id\),/);
});

test('questions lead, one update per session, newest eight shown and Clear can reach all', () => {
  const { updatesFor } = require('../../src/renderer/needs/needs-tray.cjs');
  const sessions = new Map(Array.from({ length: 13 }, (_, i) => [String(i), { title: 'Row ' + i, lastActiveMs: i }]));
  const attention = new Map([...sessions.keys()].map((id) => [id, 'finished']));
  const open = new Set(sessions.keys());
  const args = { sessions, attention, open, items: { 2: { at: 20, title: 'New file' } }, seen: {}, rows: [], now: 25 };
  const model = updatesFor(args);
  assert.equal(model.label, '13 finished');
  assert.deepEqual([model.shown.length, model.more, model.all.length], [8, 'and 5 more', 13]);
  assert.equal(model.shown[0].line, 'New file');
  assert.equal(updatesFor({ ...args, rows: [{}, {}] }).label, '2 need you');
  // Only windows open here: every other session of this machine stays out, and an empty bar stays away.
  assert.deepEqual([updatesFor({ ...args, open: new Set(['3', '4']), items: {} }).label, updatesFor({ ...args, open: new Set(), items: {} }).label], ['2 finished', '']);
  attention.clear();
  assert.equal(updatesFor(args).label, '1 update');
  assert.equal(updatesFor({ ...args, seen: { 2: 20 } }).label, '');
});

test('the updates tray describes a finish without quoting progress', () => {
  const { updatesFor } = require('../../src/renderer/needs/needs-tray.cjs');
  const sessions = new Map([['one', { title: 'Demo', blocks: [{ kind: 'progress', text: 'Thinking' }] }]]);
  const base = { sessions, open: new Set(['one']), rows: [], attention: new Map([['one', 'finished']]), items: {}, seen: {}, now: 25 };
  const view = updatesFor(base);
  assert.equal(view.shown[0].line, 'Finished');
  assert.equal(updatesFor({ ...base, said: () => '**The update is in.** Nothing closed.' }).shown[0].line, 'The update is in.');
  assert.doesNotMatch(JSON.stringify(view), /Thinking/);
});
