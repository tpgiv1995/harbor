'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { geminiPromptBox, geminiQueuedShown, geminiBlockedKind } = require('../../src/main/session-send.js');
const { parseGeminiFirstRun, answerGeminiFirstRun } = require('../../src/main/gemini-first-run.js');
const { awaitingAnswer } = require('../../src/daemon/dormancy.js');
const { contextPercent } = require('../../src/main/providers/context-tee.js');

const capture = name => fs.readFileSync(path.join(__dirname, '../fixtures/gemini-164', name + '.txt'), 'utf8');

test('a context badge closes the box, including above a running task', () => {
  for (const name of ['multi-end', 'multi-queue', 'active-panel', 'isolated-end', 'stop-esc']) {
    assert.equal(geminiPromptBox(capture(name))?.inside, '', name);
  }
  assert.equal(geminiQueuedShown(capture('multi-queue'), 'Say OK only'), true);
  assert.equal(geminiPromptBox(capture('multi-long')).paste.chars, 1141);
  assert.equal(geminiPromptBox(capture('multi-lines')).paste.lines, 24);
  assert.equal(geminiPromptBox(capture('multi-end').replace('ctx 4%', 'other prose')), null);
});

test('the context meter follows the percentages on the Gemini divider across turns', () => {
  const reads = require('../fixtures/gemini-164/context.json');
  assert.deepEqual(reads.map(r => Math.round(contextPercent(r))), [3, 3, 3, 4]);
});

test('Gemini cannot sleep on a question, survey or running task even with an idle status line', () => {
  for (const name of ['question', 'ask-end', 'fresh-scheme', 'unchecked-end', 'fresh-tab', 'trust-end', 'hello-idle', 'active-panel']) {
    assert.equal(awaitingAnswer(capture(name), 'gemini'), true, name);
  }
  const survey = fs.readFileSync(path.join(__dirname, '../fixtures/gemini-box/agy-1.5.14-feedback-survey-120.txt'), 'utf8');
  assert.equal(awaitingAnswer(survey, 'gemini'), true);
  assert.equal(awaitingAnswer(capture('multi-end'), 'gemini'), false);
});

// Recovery headings are binary strings, not live captures of exhausted plans.
test('credit and quota choices block sending and sleep, but their names in a reply do not', () => {
  for (const title of ['Quota limit reached', 'Out of AI credits', 'Upgrade to keep going']) {
    const page = title + '\n\n> /upgrade\n';
    assert.equal(geminiBlockedKind(page), 'menu');
    assert.equal(awaitingAnswer(page, 'gemini'), true);
    const reply = page + capture('multi-end');
    assert.equal(geminiPromptBox(reply).inside, '');
    assert.equal(awaitingAnswer(reply, 'gemini'), false);
  }
});

test('a missing data choice differs from an unchecked one, even during navigation', async () => {
  assert.equal(parseGeminiFirstRun(capture('unchecked-end')).checked, false);
  // The account offers a box. Exercise the other branch by omitting its paragraph from this capture.
  const previous = capture('fresh-tab').replace(/    \[x\][\s\S]*?Links:/, '      Links:');
  const done = previous.replace(/> +Previous +\[Done\]/, '[Previous]    >  Done');
  const page = parseGeminiFirstRun(previous);
  assert.equal(page?.checked, null);
  assert.equal(page.links.length, 2);
  assert.equal(parseGeminiFirstRun(previous.replace(/      Links:[\s\S]*?  >  Previous/, '  >  Previous'))?.checked, null);
  assert.equal(page.consent, '');
  let live = previous;
  const keys = [];
  const deps = { read: async () => live, sleep: async () => {}, type: async key => {
    keys.push(key);
    live = key === '\t' ? done : '';
  } };
  const act = (op, checked) => answerGeminiFirstRun({ type: 'gemini-terms', op, checked }, deps);
  assert.equal((await act('toggle')).ok, false);
  assert.equal((await act('done', false)).ok, false);
  assert.deepEqual(keys, []);
  assert.equal((await act('done', null)).ok, true);
  assert.deepEqual(keys, ['\t', '\r']);
  live = capture('unchecked-end');
  assert.equal((await act('done', null)).ok, false);
  live = previous;
  deps.type = async () => { live = capture('fresh-tab').replace(/> +Previous +\[Done\]/, '[Previous]    >  Done'); };
  assert.equal((await act('done', null)).ok, false);
});

test('an attachment waiting above the Gemini draft belongs to its author', () => {
  const { geminiBoxMatch } = require('../../src/main/session-send.js');
  const draft = capture('attached');
  assert.equal(geminiBoxMatch(draft, { text: 'send' }).state, 'other');
  assert.equal(geminiBoxMatch(draft.replace(/^> .*$/m, '> send'), { text: 'send' }).state, 'other');
  assert.equal(geminiBoxMatch(capture('submitted')).state, 'empty');
  assert.equal(awaitingAnswer(draft, 'gemini'), true, 'an unsent attachment must survive an idle sweep');
});

test('a fresh status-line model id survives an empty model cache', () => {
  const { geminiChosenModel } = require('../../src/main/providers/gemini-model-catalog.js');
  const tee = require('../fixtures/gemini-164/model.json');
  assert.equal(geminiChosenModel(tee, []).id, 'gemini-4-hydrogen-low');
  assert.equal(geminiChosenModel({ model: { ...tee.model, id: tee.model.display_name } }, []).id, null);
});
