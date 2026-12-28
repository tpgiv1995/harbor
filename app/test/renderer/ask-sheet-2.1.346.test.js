'use strict';

// Claude Code 2.1.339 removed the "Chat about this" row from AskUserQuestion. A sheet built from a 2.1.346
// screen must not offer a chat button for any question of the batch (it would press a row that is not there).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildSheet } = require('../../src/renderer/stage/ask-sheet.cjs');
const { parseMenu } = require('../../src/main/menu-parse.js');
const { mergeAsk } = require('../../src/main/ask-question.js');

const ASK = [
  { header: 'Color', question: 'Which color do you prefer?', multiSelect: false, options: [{ label: 'Red', description: 'A warm color' }, { label: 'Blue', description: 'A cool color' }] },
  { header: 'Size', question: 'Which size?', multiSelect: false, options: [{ label: 'Small', description: 's' }, { label: 'Large', description: 'l' }] },
];

test('a 2.1.346 batch offers no "Chat about this" for the question on screen or the one behind it', () => {
  const menu = mergeAsk(parseMenu(fs.readFileSync(path.join(__dirname, '../fixtures/cli-2.1.346/ask-batch-2.1.346.txt'), 'utf8')), ASK);
  const sheet = buildSheet(menu);
  assert.equal(sheet.questions.length, 2);
  assert.deepEqual(sheet.questions.map((q) => q.chatIndex), [null, null]);
  assert.deepEqual(sheet.questions.map((q) => q.textIndex), [3, 3], 'the free-text row is still the row after the options');
});
