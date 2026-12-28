'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../../src/renderer/review/review-model.cjs');

const line = (t, old, fresh, s) => ({ t, old, new: fresh, s });
const hunk = (lines, extra) => ({ header: '', lines, at: null, part: null, ...extra });
const file = (path, hunks, extra) => ({ path, name: path.split(/[\\/]/).pop(), status: 'edited', added: 1, removed: 1, hunks, truncated: false, ...extra });
const rail = () => file('C:\\work\\app\\src\\rail.js', [hunk([
  line('ctx', 40, 40, 'function rows() {'),
  line('del', 41, null, '  return all.rows;'),
  line('add', null, 41, '  return changed.rows;'),
  line('ctx', 42, 42, '}'),
])]);
const changes = (...files) => ({ root: 'C:\\work\\app', files, missing: [], tooBig: false });
const rowFor = (rows, text) => rows.find((row) => row.kind === 'line' && row.pieces.map((p) => p.s).join('') === text);
const noteOn = (notes, f, text, note) => m.setNote(notes, rowFor(m.fileRows(f, notes), text).target, note);

test('a note is added, rewritten and removed with its text', () => {
  const f = rail();
  let notes = noteOn([], f, '  return changed.rows;', 'why?');
  assert.equal(m.noteCount(notes), 1);
  notes = noteOn(notes, f, '  return changed.rows;', 'why all of them?');
  assert.deepEqual(notes.map((n) => n.text), ['why all of them?']);
  assert.equal(rowFor(m.fileRows(f, notes), '  return changed.rows;').note.text, 'why all of them?');
  notes = noteOn(notes, f, '  return changed.rows;', '');
  assert.deepEqual(notes, []);
});

test('the message names each file and line, quotes it, in the order shown', () => {
  const a = rail();
  const b = file('C:\\work\\app\\b.js', [hunk([line('add', null, 7, 'const b = 1;')])]);
  let notes = noteOn([], b, 'const b = 1;', 'name it better');
  notes = noteOn(notes, a, '  return changed.rows;', 'only the changed ones');
  notes = noteOn(notes, a, '  return all.rows;', 'keep this as a fallback');
  notes = m.setGeneral(notes, 'Good start.');
  assert.equal(m.noteCount(notes), 4);
  assert.equal(m.notesMessage(notes, { changes: changes(a, b) }), [
    'Notes on your changes:',
    'Good start.',
    'src/rail.js:41 (a removed line)\n`return all.rows;`\nkeep this as a fallback',
    'src/rail.js:41\n`return changed.rows;`\nonly the changed ones',
    'b.js:7\n`const b = 1;`\nname it better',
  ].join('\n\n'));
});

test('long, empty and backticked lines are quoted readably, and spaces alone are no note', () => {
  assert.equal(m.quoted('x'.repeat(200)), `\`${'x'.repeat(120)}…\``);
  assert.equal(m.quoted('   '), '(an empty line)');
  assert.equal(m.quoted('a = `b`;'), '`` a = `b`; ``');
  assert.equal(m.noteCount([{ path: 'a', line: 1, side: 'new', text: '  ', quote: 'x' }]), 0);
  assert.equal(m.notesMessage([]), '');
});

test('a number that is only true for its time says so', () => {
  const at = '2026-01-05T14:02:00';
  const f = file('C:\\work\\app\\a.js', [hunk([line('add', null, 3, 'let a = 2;')], { at, part: 1 })]);
  const message = m.notesMessage(noteOn([], f, 'let a = 2;', 'x'), { changes: changes(f) });
  assert.match(message, /a\.js:3 \(line number as of 2:02 PM\)/);
});

test('notes survive a refresh while the line is there, and follow it when it moves', () => {
  const before = rail();
  const notes = noteOn([], before, '  return changed.rows;', 'check');
  assert.equal(m.keep(notes, changes(before)), notes, 'nothing moved: the same array');
  const after = file(before.path, [hunk([line('add', null, 9, 'import x;')]), hunk([
    line('ctx', 44, 45, 'function rows() {'), line('add', null, 46, '  return changed.rows;'), line('ctx', 45, 47, '}'),
  ])]);
  const kept = m.keep(notes, changes(after));
  assert.equal(kept[0].line, 46);
  assert.equal(kept[0].gone, undefined);
});

test('a note whose line is gone is kept and marked, and comes back with the line', () => {
  const before = rail();
  const notes = noteOn([], before, '  return changed.rows;', 'check');
  const after = file(before.path, [hunk([line('add', null, 41, '  return [];')])]);
  const lost = m.keep(notes, changes(after));
  assert.equal(lost[0].gone, true);
  assert.equal(lost[0].text, 'check');
  assert.equal(m.goneNotes(lost, before.path).length, 1);
  assert.match(m.notesMessage(lost, { changes: changes(after) }), /rail\.js:41 \(that line has changed since\)/);
  assert.equal(m.keep(lost, changes(before))[0].gone, undefined);
});

test('a bare brace does not move to another brace', () => {
  const before = rail();
  const notes = noteOn([], before, '}', 'extra brace?');
  const after = file(before.path, [hunk([line('add', null, 90, '}')])]);
  assert.equal(m.keep(notes, changes(after))[0].gone, true);
});

test('a file that left the list still shows while it holds a note', () => {
  const notes = noteOn([], rail(), '}', 'x');
  const list = m.fileList(changes(), m.keep(notes, changes()));
  assert.deepEqual(list.map((row) => [row.name, row.status, row.notes]), [['rail.js', 'Not listed now', 1]]);
  assert.equal(m.stateSentence({ changes: changes(), notes }), null);
});

test('the file list says the folder quietly and marks files with notes', () => {
  const f = rail();
  const far = file('D:\\somewhere\\very\\deep\\c.js', [], { status: 'new' });
  const list = m.fileList(changes(f, far), noteOn([], f, '}', 'x'));
  assert.deepEqual(list.map((row) => [row.folder, row.status, row.notes]), [['src', '', 1], ['very/deep', 'New', 0]]);
});

test('only the words that changed are marked, and two unlike lines are not', () => {
  const rows = m.fileRows(rail(), []);
  const marked = (text) => rowFor(rows, text).pieces.filter((p) => p.mark).map((p) => p.s);
  assert.deepEqual(marked('  return all.rows;'), ['all']);
  assert.deepEqual(marked('  return changed.rows;'), ['changed']);
  assert.deepEqual(marked('}'), []);
  assert.equal(m.wordMarks('const total = sum(list);', 'throw new Error("no");'), null);
});

test('edits shown apart are headed by number and time, hunks of one change by a gap', () => {
  const at = '2026-01-05T14:02:00';
  const parts = file('a', [hunk([line('add', null, 1, 'a')], { at, part: 1 }), hunk([line('add', null, 2, 'b')], { at, part: 2 })]);
  assert.deepEqual(m.fileRows(parts, []).filter((r) => r.kind !== 'line').map((r) => r.label), ['Edit 1 of 2, 2:02 PM', 'Edit 2 of 2, 2:02 PM']);
  const whole = file('a', [hunk([line('add', null, 1, 'a')]), hunk([line('add', null, 9, 'b')])]);
  assert.deepEqual(m.fileRows(whole, []).filter((r) => r.kind !== 'line').map((r) => r.kind), ['gap']);
});

test('lines with no number keep their own notes', () => {
  const f = file('a', [hunk([line('add', null, null, 'x = 1'), line('add', null, null, 'x = 1')])]);
  const rows = m.fileRows(f, []).filter((r) => r.kind === 'line');
  assert.notEqual(rows[0].key, rows[1].key);
  const notes = m.setNote([], rows[1].target, 'twice');
  assert.deepEqual(m.fileRows(f, notes).map((r) => r.note?.text || null), [null, 'twice']);
  assert.match(m.notesMessage(notes, { changes: changes(f) }), /\n\na\n`x = 1`/);
});

test('arrows walk lines from the first change, J and K walk files, and both stop at the ends', () => {
  const rows = m.fileRows(rail(), []);
  const first = m.move(rows, null, 1);
  assert.equal(first, rowFor(rows, '  return all.rows;').key);
  assert.equal(m.move(rows, first, 1), rowFor(rows, '  return changed.rows;').key);
  assert.equal(m.move(rows, first, -2), rowFor(rows, 'function rows() {').key);
  assert.equal(m.move(rows, first, 9), rowFor(rows, '}').key);
  const list = [{ path: 'a' }, { path: 'b' }];
  assert.equal(m.moveFile(list, 'a', 1), 'b');
  assert.equal(m.moveFile(list, 'b', 1), 'b');
  assert.equal(m.chosenPath(list, 'gone'), 'a');
});

test('keys: a note field takes the typing, Escape closes it first and the panel second', () => {
  assert.equal(m.keyAction({ key: 'j' }, { editing: true }), null);
  assert.equal(m.keyAction({ key: 'c' }, { editing: true }), null);
  assert.equal(m.keyAction({ key: 'Escape' }, { editing: true }), 'closeNote');
  assert.equal(m.keyAction({ key: 'Enter', ctrlKey: true }, { editing: true }), 'closeNote');
  assert.equal(m.keyAction({ key: 'Enter' }, { editing: true }), null);
  assert.equal(m.keyAction({ key: 'Escape' }), 'close');
  assert.equal(m.keyAction({ key: 'k', ctrlKey: true }), null, 'Ctrl+K belongs to the app');
  assert.deepEqual(['ArrowDown', 'ArrowUp', 'J', 'K', 'c'].map((key) => m.keyAction({ key })), ['lineDown', 'lineUp', 'fileNext', 'filePrev', 'note']);
});

test('the words for loading, nothing, failure and sending', () => {
  assert.match(m.stateSentence({ loading: true }), /Reading/);
  assert.match(m.stateSentence({ error: 'gone' }), /no longer on disk/);
  assert.match(m.stateSentence({ error: 'EACCES' }), /Could not read/);
  assert.match(m.stateSentence({ changes: changes() }), /has not changed any files/);
  assert.match(m.stateSentence({ changes: { files: [], missing: ['Files changed by commands are not listed.'] } }), /can be listed/);
  assert.equal(m.stateSentence({ changes: changes(rail()) }), null);
  assert.equal(m.sendLabel(0), 'Send notes');
  assert.equal(m.sendLabel(1), 'Send 1 note');
  assert.equal(m.sendLabel(3), 'Send 3 notes');
  assert.equal(m.clearLabel(true, 3), 'Clear all 3?');
  assert.equal(m.sendFailure('the session is busy.'), 'Not sent: the session is busy. Your notes are kept.');
});

test('after a send, only what was sent leaves', () => {
  const f = rail();
  const sent = noteOn(noteOn([], f, '}', 'one'), f, '  return changed.rows;', 'two');
  const now = noteOn(noteOn(sent, f, '}', 'one, changed'), f, 'function rows() {', 'typed during the send');
  assert.deepEqual(m.afterSend(now, sent).map((n) => n.text), ['one, changed', 'typed during the send']);
});

test('picture changes carry words and a long diff follows the selected line by page', () => {
  const { changeLabel, diffPage } = require('../../src/renderer/review/review-model.cjs');
  assert.equal(changeLabel({ path: 'demo.PNG', status: 'New' }), 'New picture');
  assert.equal(changeLabel({ path: 'demo.jpg' }), 'Picture');
  assert.equal(changeLabel({ path: 'demo.txt' }), null);
  const rows = Array.from({ length: 5000 }, (_, i) => ({ key: 'l' + i }));
  assert.equal(diffPage(rows, 0).rows.length, 200);
  assert.equal(diffPage(rows, 0, 'l422').index, 2);
});

test('a binary patch keeps its non-text label in the review list', () => {
  const source = file('demo.raw', [], { added: 0, removed: 0, note: 'This is not a text file, so its lines cannot be shown.' });
  const list = m.fileList({ files: [source] }, []);
  assert.equal(m.changeLabel(list[0]), 'Not text');
  assert.equal(m.changeLabel({ path: 'file.pdf', added: 0, removed: 0 }), 'Not text');
});
