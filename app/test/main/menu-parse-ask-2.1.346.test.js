'use strict';

// Claude Code 2.1.339+ redrew the AskUserQuestion dialog: the batch's tab strip is plain words with no checkbox
// glyphs ("Ask  Color ✔   Size   Submit"; one question "Ask · Top"), the "Chat about this" row is gone, the
// review page says nothing like "Ready to submit your answers?" and its footer is back. Screens captured from the real
// 2.1.346 against a local stand-in server (2026-12-12; synthetic questions). The pty card is the fallback when the
// hook lane steps aside, so it has to read these.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseMenu } = require('../../src/main/menu-parse.js');

const screen = (name) => fs.readFileSync(path.join(__dirname, '../fixtures/cli-2.1.346', `${name}.txt`), 'utf8');

test('first question of a batch: the strip is tabs, not part of the question', () => {
  const menu = parseMenu(screen('ask-batch-2.1.346'));
  assert.equal(menu.question, 'Which color do you prefer?');
  assert.deepEqual(menu.tabs.map((t) => [t.label, t.done, t.submit]), [['Color', false, false], ['Size', false, false], ['Submit', false, true]]);
  assert.deepEqual(menu.options.filter((o) => !o.isText).map((o) => o.label), ['Red', 'Blue']);
  assert.equal(menu.keys.switchQuestions, true, '"←/→ to switch" is how a batch moves between questions');
  assert.equal(menu.options.find((o) => o.isText).label, 'Type something else');
  assert.equal(menu.options.some((o) => /chat about this/i.test(o.label)), false);
});

test('second question: the answered tab carries its check mark and is not read as a new tab', () => {
  const menu = parseMenu(screen('ask-batch-second-2.1.346'));
  assert.equal(menu.question, 'Which size?');
  assert.deepEqual(menu.tabs.map((t) => [t.label, t.done]), [['Color', true], ['Size', false], ['Submit', false]]);
});

test('the review page is told by its strip and its two rows, and lists the answers', () => {
  const menu = parseMenu(screen('ask-review-2.1.346'));
  assert.equal(menu.submitReview, true);
  assert.deepEqual(menu.reviewAnswers, ['Red', 'Small']);
  assert.deepEqual(menu.options.map((o) => o.label), ['Submit answers', 'Cancel']);
  assert.equal(menu.question, '');
  assert.deepEqual(menu.tabs.map((t) => [t.label, t.done]), [['Color', true], ['Size', true], ['Submit', false]]);
});

test('a single multi-select question: the "Ask · Header" line is only the header', () => {
  const menu = parseMenu(screen('ask-multiselect-2.1.346'));
  assert.equal(menu.question, 'Which toppings?');
  assert.equal(menu.tabs, null);
  assert.equal(menu.multiSelect, true);
});

test('a real question that offers "Submit answers" and "Cancel" is not a review without the strip', () => {
  const lone = ['────────────────', '  Ask · Plan', '  Send it?', '  ❯ 1. Submit answers', '    2. Cancel', '  ↑/↓ to navigate · enter to select · esc to cancel'].join('\n');
  assert.equal(parseMenu(lone).submitReview, false);
});

test('a multi-select with the pointer on its Submit row keeps the free-text label clean and reports the row selected', () => {
  const menu = parseMenu(screen('ask-multiselect-confirm-selected-2.1.346'));
  assert.deepEqual(menu.options.map((o) => o.label), ['Cheese', 'Ham', 'Type something else']);
  assert.equal(menu.options.at(-1).isText, true);
  assert.equal(menu.confirmSelected, true);
});
