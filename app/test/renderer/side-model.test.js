'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const model = require('../../src/renderer/side/side-model.cjs');
const main = require('../../src/main/side-question.js');

const ask = (threads, id, text = 'where?', session = 's1') => model.askStarted(threads, session, text, id);
const view = (threads, extra = {}) => model.panelView({ thread: model.threadFor(threads, 's1'), ...extra });

test('a question waits as Asking, then holds its answer with a way to quote it', () => {
  let threads = ask({}, 1, '  which\nfile? ');
  let v = view(threads, { busy: true });
  assert.equal(v.entries[0].question, 'which file?');
  assert.deepEqual([v.entries[0].status, v.entries[0].asking, v.entries[0].quote], ['Asking', true, false]);
  threads = model.askEnded(threads, 's1', 1, { ok: true, answer: 'a.js', partial: false, reason: '' });
  v = view(threads);
  assert.deepEqual([v.entries[0].answer, v.entries[0].status, v.entries[0].quote, v.entries[0].asking], ['a.js', '', true, false]);
});

test('part of an answer says so, and a failure says what happened and offers again', () => {
  let threads = model.askEnded(ask({}, 1), 's1', 1, { ok: true, answer: 'a', partial: true, reason: 'Only part was read' });
  threads = model.askEnded(ask(threads, 2), 's1', 2, { ok: false, reason: 'The box holds text' });
  threads = model.askEnded(ask(threads, 3), 's1', 3, { ok: false, reason: 'Cancelled' });
  threads = model.askEnded(ask(threads, 4), 's1', 4, undefined);
  const [part, failed, cancelled, silent] = view(threads).entries;
  assert.deepEqual([part.status, part.tone, part.quote, part.again], ['Only part was read', 'warn', true, false]);
  assert.deepEqual([failed.status, failed.tone, failed.again, failed.quote], ['The box holds text', 'err', true, false]);
  assert.deepEqual([cancelled.status, cancelled.tone, cancelled.again], ['Cancelled', 'quiet', true]);
  assert.match(silent.status, /No answer came back/);
  assert.equal(view(threads, { busy: true }).entries[1].again, false, 'one question at a time');
});

test('the last 20 per session are kept, and sessions stay apart', () => {
  let threads = {};
  for (let i = 1; i <= 25; i += 1) threads = ask(threads, i, `q${i}`);
  threads = ask(threads, 99, 'other', 's2');
  assert.equal(model.threadFor(threads, 's1').length, 20);
  assert.equal(model.threadFor(threads, 's1')[0].question, 'q6');
  assert.equal(model.threadFor(threads, 's2').length, 1);
  assert.deepEqual(model.threadFor(threads, 'none'), []);
});

test('the field asks only when there is something to ask and nothing waiting', () => {
  assert.equal(model.canAsk('where?').ok, true);
  assert.equal(model.canAsk('   ').ok, false);
  assert.equal(model.canAsk('where?', { busy: true }).ok, false);
  assert.equal(model.canAsk('where?', { supported: false }).ok, false);
  assert.deepEqual([model.canAsk('x'.repeat(601)).ok, model.canAsk('x'.repeat(601)).hint], [false, 'A side question holds 600 characters']);
  assert.equal(model.canAsk('x'.repeat(600)).ok, true);
  assert.equal(model.MAX_QUESTION_CHARS, main.MAX_QUESTION_CHARS);
});

test('another program gets the sentence and no field', () => {
  for (const provider of ['codex', 'cursor']) {
    const support = model.supportFor(provider);
    const v = view({}, support);
    assert.deepEqual([v.blocked, v.field, v.empty], ['Side questions work in Claude and Gemini sessions', null, ''], provider);
  }
  assert.equal(model.supportFor('claude').supported, true);
  assert.equal(model.supportFor('gemini').supported, true);
  assert.equal(model.supportFor(undefined).supported, true);
});

test('the empty panel says what it is for, and words carry no em dash', () => {
  assert.match(view({}).empty, /which file/);
  assert.equal(view(ask({}, 1)).empty, '');
  assert.ok(!Object.values(model.WORDS).join(' ').includes(String.fromCharCode(0x2014)));
});

test('questions, cancellation and a late reply follow the provisional id', () => {
  const moved = model.moveThread(ask(ask({}, 1), 2, 'second', 'pane:p'), 'pane:p', 's1');
  assert.equal(moved.s1[1].sessionId, 'pane:p');
  const answered = model.askEnded(moved, 'pane:p', 2, { ok: true, answer: 'ready' });
  assert.equal(answered.s1[1].answer, 'ready');
  assert.equal(answered.s1[0].state, 'asking');
  assert.equal(answered['pane:p'], undefined);
});
