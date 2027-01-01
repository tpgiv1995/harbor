'use strict';

// Gemini's own question page, where no hook hands the question to Harbor, and its pages Harbor has no form for. The
// screens are agy 1.6.7's (2026-12-31), and the stand-in does with each key what agy did.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseGeminiQuestion, answerGeminiQuestion, rawGeminiScreen, keyToGeminiScreen } = require('../../src/main/gemini-question.js');
const { parseGeminiMenu } = require('../../src/main/gemini-screen.js');
const { buildSheet, rawNote } = require('../../src/renderer/stage/ask-sheet.cjs');

const shot = (name) => fs.readFileSync(path.join(__dirname, '../fixtures/gemini-167', `question-${name}.txt`), 'utf8');
const RULE = '─'.repeat(120);

test('one question, one page of several, ticks, and the open line are read whole', () => {
  const one = parseGeminiQuestion(shot('one'));
  assert.deepEqual([one.question, one.multiSelect, one.acceptsText, one.header], ['Pick a color', false, true, undefined]);
  assert.deepEqual(one.options.map((option) => [option.index, option.label, option.selected, option.isText]), [[1, 'Red', true, false], [2, 'Green', false, false], [3, 'Write-in...', false, true]]);
  const two = parseGeminiQuestion(shot('ticked'));
  assert.deepEqual([two.question, two.multiSelect, two.header, two.options.map((option) => option.checked)], ['Pick fruits', true, 'Question 2 of 2', [false, true, false, undefined]]);
  const writing = parseGeminiQuestion(shot('writing'));
  assert.deepEqual([writing.gemini.writing, writing.gemini.typed], [true, 'a plum, 1 please']);
  const long = parseGeminiQuestion(shot('long'));
  assert.match(long.question, /^We are building a small booking site .* and smooth scaling\?$/);
  assert.equal(long.options.length, 4);
  assert.match(long.options[0].label, /^PostgreSQL: .* as the site grows\.$/);
  assert.equal(long.options[0].recommended, true);
  assert.equal(parseGeminiMenu(shot('one')), null, 'it is no permission request');
});

test('a question somebody quoted, with the message box under it, is none', () => {
  assert.equal(parseGeminiQuestion(`${shot('one')}\n${RULE}\n>\n${RULE}\n? for shortcuts`), null);
  assert.equal(parseGeminiQuestion(shot('one').replace('Question\n', 'Notes\n')), null);
  assert.equal(parseGeminiQuestion(''), null);
});

// agy's page with these options, which takes the keys it was measured to take.
function page({ options = ['Red', 'Green'], multi = false, pages = 1, deaf = false } = {}) {
  const state = { at: 0, ticked: new Set(), writing: false, typed: '', page: 1, sent: [], keys: [] };
  const rows = [...options, 'Write-in...'];
  const own = rows.length - 1;
  const done = (answer) => { state.sent.push(answer); state.page += 1; Object.assign(state, { at: 0, ticked: new Set(), writing: false, typed: '' }); };
  const draw = () => (state.page > pages ? `${RULE}\n>\n${RULE}\n? for shortcuts` : [
    'Question', RULE, '', `Question ${state.page}/${pages}: Pick ${state.page}`, '',
    ...rows.map((row, i) => `${i === state.at ? '>' : ' '} ${i + 1}. ${multi && i !== own ? `[${state.ticked.has(i) ? 'x' : ' '}] ` : ''}${row}`),
    ...(state.writing ? ['', '  Your answer:', `  ${state.typed}`, '', '  enter submit · esc back'] : ['', `  ↑/↓ navigate · ${multi ? 'space toggle · enter submit all' : 'enter select'} · esc skip`]), 'status',
  ].join('\n'));
  const type = async (keys, still) => {
    // What can happen between the page Harbor looked at and its key; session-send asks `still` on the last frame.
    state.before?.(state, keys);
    if (still && !still(draw())) throw new Error('something else now');
    state.keys.push(keys);
    if (deaf) return;
    if (state.writing) { if (keys === '\r') done([...state.ticked].map((i) => rows[i]).concat(state.typed).join(', ')); else if (keys === '\x1b') state.writing = false; else state.typed += keys; return; }
    const digit = /^[1-9]$/.test(keys) ? Number(keys) - 1 : null;
    if (keys === '\x1b') { state.page = pages + 1; return; }
    if (keys === '\x1b[B' || keys === '\x1b[A') { state.at = Math.max(0, Math.min(own, state.at + (keys === '\x1b[B' ? 1 : -1))); return; }
    if (digit !== null && rows[digit]) state.at = digit; else if (digit !== null) return;
    if (state.at === own && (digit !== null || keys === '\r')) { state.writing = true; return; }
    if (multi && (digit !== null || keys === ' ')) { if (!state.ticked.delete(state.at)) state.ticked.add(state.at); return; }
    if (keys === '\r' || digit !== null) done(multi ? [...state.ticked].sort().map((i) => rows[i]).join(', ') : rows[state.at]);
  };
  const io = { read: async () => draw(), type, sleep: async () => {} };
  return { state, io, answer: (action) => answerGeminiQuestion({ expect: parseGeminiQuestion(draw())?.gemini.sign, ...action }, io) };
}

test('a click answers with one digit, and the next page is another question', async () => {
  const p = page({ pages: 2 });
  const first = parseGeminiQuestion(await p.io.read()).gemini.sign;
  assert.deepEqual(await p.answer({ type: 'select', index: 2 }), { ok: true, action: 'select', index: 2 });
  assert.deepEqual([p.state.sent, p.state.keys], [['Green'], ['2']]);
  assert.match((await p.answer({ type: 'select', index: 1, expect: first })).reason, /asking something else now/);
  assert.deepEqual(p.state.keys, ['2'], 'a second click on the old card types nothing');
});

test('own words go on the Write-in line, whole', async () => {
  const p = page();
  assert.equal((await p.answer({ type: 'text', index: 3, text: '1 plum,\n please' })).ok, true);
  assert.deepEqual(p.state.sent, ['1 plum, please']);
  assert.match((await page().answer({ type: 'text', text: 'x'.repeat(901) })).reason, /901 characters/);
  // A line somebody opened in the terminal and left empty is closed first; one with words in it is theirs.
  const open = page();
  Object.assign(open.state, { writing: true, at: 2 });
  assert.equal((await open.answer({ type: 'select', index: 1 })).ok, true);
  const theirs = page();
  Object.assign(theirs.state, { writing: true, at: 2, typed: 'half an answer' });
  assert.match((await theirs.answer({ type: 'select', index: 1 })).reason, /being typed there/);
});

test('several choices: the phone ticks one by one, the desktop hands over a sheet, and nothing ticked sends nothing', async () => {
  const phone = page({ options: ['Apple', 'Pear', 'Fig'], multi: true });
  assert.match((await phone.answer({ type: 'submit' })).reason, /at least one/);
  await phone.answer({ type: 'toggle', index: 3 });
  await phone.answer({ type: 'toggle', index: 1 });
  await phone.answer({ type: 'toggle', index: 3 });
  assert.equal((await phone.answer({ type: 'submit' })).ok, true);
  assert.deepEqual(phone.state.sent, ['Apple']);
  const desktop = page({ options: ['Apple', 'Pear', 'Fig'], multi: true });
  desktop.state.ticked.add(0);
  assert.equal((await desktop.answer({ type: 'sheet', answers: [{ question: 0, kind: 'multi', indexes: [2, 3], text: 'kiwi' }] })).ok, true);
  assert.deepEqual(desktop.state.sent, ['Pear, Fig, kiwi']);
});

test('ten choices and more are walked to, skipping is Escape, and a page that stays is said', async () => {
  const many = page({ options: Array.from({ length: 11 }, (_, i) => `Choice ${i + 1}`) });
  assert.equal((await many.answer({ type: 'select', index: 11 })).ok, true);
  assert.deepEqual(many.state.sent, ['Choice 11']);
  const skipped = page();
  assert.equal((await skipped.answer({ type: 'cancel' })).ok, true);
  assert.deepEqual([skipped.state.sent, skipped.state.keys], [[], ['\x1b']]);
  assert.match((await page({ deaf: true }).answer({ type: 'select', index: 1 })).reason, /may not have taken/);
});

test('the desktop sheet shows it as it shows Claude\'s', () => {
  const sheet = buildSheet(parseGeminiQuestion(shot('ticked')));
  assert.equal(sheet.mode, 'staged');
  assert.deepEqual(sheet.questions[0].options.map((option) => option.label), ['Apple', 'Pear', 'Fig']);
  assert.equal(sheet.questions[0].acceptsText, true);
  assert.equal(buildSheet(parseGeminiQuestion(shot('one'))).mode, 'immediate');
});

test('a page with no form keeps its name while its clock runs, says what stopped Gemini, and takes a key for itself alone', async () => {
  const draw = (at, left = '2h 37m') => `  Quota limit reached\n\n  Refreshes in ${left}\n\n${at === 1 ? '>' : ' '} 1. Use AI credits\n${at === 2 ? '>' : ' '} 2. Wait\n\n  ↑/↓ navigate · enter select · esc exit\nmodel · 2:05 PM`;
  const first = rawGeminiScreen(draw(1));
  assert.deepEqual([first.fallback, first.gemini.stop], [true, 'Gemini reached its usage limit']);
  assert.equal(rawGeminiScreen(draw(1, '2h 36m')).gemini.sign, first.gemini.sign);
  assert.notEqual(rawGeminiScreen(draw(2)).gemini.sign, first.gemini.sign);
  assert.match(rawNote(first.gemini), /usage limit.*buy credits/);
  assert.match(rawNote(rawGeminiScreen('MCP Servers\n  esc exit').gemini), /^This is Gemini's own screen/);
  let at = 1;
  const keys = [];
  const io = { shown: 25, asked: () => false, read: async () => draw(at), sleep: async () => {}, type: async (bytes) => { keys.push(bytes); at = 2; } };
  const down = { type: 'key', key: 'down', expect: first.gemini.sign };
  assert.deepEqual(await keyToGeminiScreen(down, '\x1b[B', io), { ok: true, action: 'key', key: 'down' });
  assert.match((await keyToGeminiScreen({ ...down, key: 'enter' }, '\r', io)).reason, /something else now/);
  at = 1;
  assert.match((await keyToGeminiScreen(down, '\r', { ...io, asked: () => true })).reason, /something else now/, 'a request took its place');
  assert.match((await keyToGeminiScreen(down, '\r', { ...io, read: async () => ' \n' })).reason, /something else now/);
  assert.deepEqual(keys, ['\x1b[B']);
});

test('a question answered elsewhere takes no further key, whatever page follows it', async () => {
  const command = fs.readFileSync(path.join(__dirname, '../fixtures/gemini-167/run-command.txt'), 'utf8');
  for (const [from, action] of [['ticked', { type: 'sheet', answers: [{ question: 0, kind: 'multi', indexes: [1], text: '' }] }], ['ticked', { type: 'submit', indexes: [2] }],
    ['ticked', { type: 'toggle', index: 1 }], ['one', { type: 'select', index: 1 }], ['one', { type: 'text', text: 'blue' }], ['one', { type: 'cancel' }]]) {
    const expect = parseGeminiQuestion(shot(from)).gemini.sign;
    let reads = 0;
    const keys = [];
    const read = async () => { reads += 1; return reads === 1 ? shot(from) : command; };
    const result = await answerGeminiQuestion({ ...action, expect }, { read, type: async (key) => { keys.push(key); }, sleep: async () => {} });
    assert.deepEqual([result.ok, keys], [false, []], `${from} ${action.type}`);
  }
});

test('the phone sends the choices it showed, and a tick says what it was to become', async () => {
  const p = page({ options: ['Apple', 'Pear'], multi: true });
  p.state.ticked.add(0);
  assert.match((await p.answer({ type: 'submit', indexes: [2] })).reason, /Other choices are ticked/);
  assert.deepEqual(p.state.keys, []);
  assert.equal((await p.answer({ type: 'toggle', index: 1, want: true })).ok, true);
  assert.deepEqual(p.state.keys, [], 'it is ticked already');
  assert.equal((await p.answer({ type: 'submit', indexes: [1] })).ok, true);
  assert.deepEqual(p.state.sent, ['Apple']);
});

test('a key is for the page as it stood: what changes right before it is never answered', async () => {
  const late = async (action, before, more) => {
    const p = page({ options: ['Apple', 'Pear'], multi: true, pages: 2, ...more });
    p.state.before = before;
    await assert.rejects(p.answer(action), /something else now/);
    return [p.state.keys, p.state.sent];
  };
  assert.deepEqual(await late({ type: 'select', index: 1 }, (state) => { state.page = 2; }, { multi: false }), [[], []], 'the next question');
  const p = page({ options: ['Apple', 'Pear'], multi: true });
  p.state.ticked.add(1);
  p.state.before = (state) => { state.ticked = new Set([0]); };
  await assert.rejects(p.answer({ type: 'submit', indexes: [2] }), /something else now/);
  assert.deepEqual([p.state.keys, p.state.sent], [[], []], 'other choices than the ones shown');
  assert.deepEqual(await late({ type: 'toggle', index: 1, want: true }, (state) => { state.ticked.add(0); }), [[], []], 'somebody ticked it: the key would take it off');
  assert.deepEqual(await late({ type: 'text', text: 'blue', indexes: [] }, (state, keys) => { if (keys === 'blue') state.typed = 'mine '; }), [['3'], []], 'somebody writes there');
});

test('a key for a page without a form that changes nothing is said, except an arrow', async () => {
  const screen = 'Something agy asks\n\nenter continue · esc back';
  const io = { read: async () => screen, type: async () => {}, shown: 20, asked: () => false, sleep: async () => {} };
  const expect = rawGeminiScreen(screen, 20).gemini.sign;
  assert.match((await keyToGeminiScreen({ type: 'key', key: 'enter', expect }, '\r', io)).reason, /looks the same/);
  assert.equal((await keyToGeminiScreen({ type: 'key', key: 'down', expect }, '\x1b[B', io)).ok, true);
});

test('words of one\'s own go out only with the choices that were picked', async () => {
  const sheet = { type: 'sheet', answers: [{ question: 0, kind: 'multi', indexes: [2], text: 'also grapes' }] };
  const p = page({ options: ['Apple', 'Pear'], multi: true });
  p.state.ticked.add(1);
  p.state.before = (state, keys) => { if (keys === '3') state.ticked = new Set([0]); };
  await assert.rejects(p.answer(sheet), /something else now/);
  assert.deepEqual([p.state.keys, p.state.sent], [['3'], []]);
  const fine = page({ options: ['Apple', 'Pear'], multi: true });
  assert.equal((await fine.answer(sheet)).ok, true);
  assert.deepEqual(fine.state.sent, ['Pear, also grapes']);
});

test('the phone\'s own words go out with the ticks it showed', async () => {
  const words = { type: 'text', index: 3, text: 'also grapes' };
  const fine = page({ options: ['Apple', 'Pear'], multi: true });
  fine.state.ticked.add(1);
  assert.equal((await fine.answer({ ...words, indexes: [2] })).ok, true);
  assert.deepEqual(fine.state.sent, ['Pear, also grapes']);
  for (const [indexes, why] of [[[2], 'Apple is ticked there by now'], [undefined, 'a page from before this rule']]) {
    const p = page({ options: ['Apple', 'Pear'], multi: true });
    p.state.ticked.add(0);
    const result = await p.answer({ ...words, ...(indexes ? { indexes } : {}) }).catch(() => ({ ok: false }));
    assert.equal(result.ok, false, why);
    assert.deepEqual(p.state.sent, [], why);
  }
});

test('an answer of one\'s own goes out only as it was written', async () => {
  const p = page();
  p.state.before = (state, keys) => { if (keys === '\r' && state.typed === 'now here') state.typed = 'nowhere'; };
  await assert.rejects(p.answer({ type: 'text', text: 'now here' }), /something else now/);
  assert.deepEqual(p.state.sent, []);
});

test('the spaces of an answer are part of it', async () => {
  const p = page();
  assert.equal((await p.answer({ type: 'text', text: '  Replace "  " with\n" ".\t' })).ok, true);
  assert.deepEqual(p.state.sent, ['Replace "  " with " ".']);
});
