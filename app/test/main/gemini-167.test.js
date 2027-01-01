'use strict';

// agy 1.6.7 writes its key hints in lowercase ("↑/↓ navigate · tab amend"), where 1.6.4 wrote them with capitals. Every
// reader of a Gemini screen takes both. The screens are real ones of 1.6.7 (2026-12-31), paths and account replaced.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseGeminiMenu, answerGeminiMenu, KEYS } = require('../../src/main/gemini-screen.js');
const { geminiBlockedKind, geminiBoxMatch, geminiDialogOwnsScreen } = require('../../src/main/session-send.js');
const { parseGeminiFirstRun } = require('../../src/main/gemini-first-run.js');
const { awaitingAnswer } = require('../../src/daemon/dormancy.js');

const shot = (name) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'gemini-167', `${name}.txt`), 'utf8');
const older = (name) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'gemini-permission', `agy-1.6.4-${name}-120.txt`), 'utf8');

test('a command, a new file and an edit are cards', () => {
  const command = parseGeminiMenu(shot('run-command'));
  assert.equal(command.permission.toolName, 'Bash');
  assert.deepEqual(command.permission.blocks, [{ type: 'code', text: 'node -e "console.log(1)"' }]);
  assert.equal(command.options.length, 4);
  assert.equal(command.notesKey, '\t');
  const file = parseGeminiMenu(shot('create-file'));
  assert.deepEqual(file.permission.blocks, [{ type: 'path', text: 'C:\\work\\demo\\note.txt  +2' }, { type: 'diff', text: '1 +one\n2 +two' }]);
  assert.equal(parseGeminiMenu(shot('edit-file')).permission.toolName, 'Edit');
});

test('a child agent\'s request is a card', () => {
  const menu = parseGeminiMenu(shot('child-command'));
  assert.equal(menu.gemini.kind, 'child');
  assert.equal(menu.gemini.agent, 'painter');
  assert.equal(parseGeminiMenu(shot('child-answered')), null);
});

test('the pane is known to wait, and nothing is typed into a dialog', () => {
  for (const name of ['run-command', 'create-file', 'edit-file', 'child-command', 'question', 'trust', 'fresh-scheme', 'fresh-terms']) {
    assert.equal(awaitingAnswer(shot(name), 'gemini'), true, `${name} waits for the person`);
  }
  for (const name of ['idle', 'slash-menu', 'child-answered']) assert.equal(geminiDialogOwnsScreen(shot(name)), false, name);
  for (const name of ['run-command', 'create-file', 'edit-file']) assert.equal(geminiBlockedKind(shot(name)), 'permission', name);
  assert.equal(geminiBlockedKind(shot('trust')), 'trust');
  assert.equal(geminiBoxMatch(shot('idle'), { text: '' }).state, 'empty');
  // The slash menu hangs under a real box, which holds what was typed.
  assert.equal(geminiBoxMatch(shot('slash-menu'), { text: '/pl' }).state, 'exact');
  assert.equal(geminiBoxMatch(shot('question'), { text: '' }).state, 'noprompt');
});

test('the first pages are read', () => {
  assert.equal(parseGeminiFirstRun(shot('fresh-scheme')).page, 'scheme');
  const terms = parseGeminiFirstRun(shot('fresh-terms'));
  assert.equal(terms.page, 'terms');
  assert.equal(terms.checked, true);
});

test('words left open on a "Yes" are closed before a digit is typed: there it would be a word', async () => {
  let screen = shot('note-open-yes');
  const open = parseGeminiMenu(screen);
  assert.equal(open.gemini.note, '', 'the open line is seen');
  const typed = [];
  const result = await answerGeminiMenu({ type: 'select', index: 4, expect: open.gemini.sign }, {
    read: async () => screen,
    type: async (key) => {
      typed.push(key);
      if (key === KEYS.tab) screen = shot('run-command');
      else if (key === '4') screen = shot('idle');
    },
    sleep: async () => {},
  });
  assert.deepEqual(typed, [KEYS.tab, '4']);
  assert.equal(result.ok, true);
});

// 1.6.7: Ctrl+K on a request that may not be approved in one key opens the agent's page instead.
test('a page that Ctrl+K opened is not an answer yet: it is given there, and the conversation comes back', async () => {
  let screen = older('child-command');
  const typed = [];
  const menu = parseGeminiMenu(screen);
  const act = { read: async () => screen, sleep: async () => {}, type: async (key) => {
    typed.push(key);
    if (key === KEYS.approveChild) screen = older('child-page');
    else if (key === '1') screen = older('child-page-denied'); // the page without its question
    else if (key === KEYS.back) screen = older('answered');
  } };
  assert.deepEqual(await answerGeminiMenu({ type: 'select', index: 1, expect: menu.gemini.sign }, act), { ok: true, action: 'select', index: 1 });
  assert.deepEqual(typed, [KEYS.approveChild, '1', KEYS.back]);
});

test('a page Harbor cannot read approves nothing, and the card says so', async () => {
  let screen = older('child-command');
  const typed = [];
  const menu = parseGeminiMenu(screen);
  const lost = await answerGeminiMenu({ type: 'select', index: 1, expect: menu.gemini.sign }, { read: async () => screen, sleep: async () => {}, type: async (key) => {
    typed.push(key);
    if (key === KEYS.approveChild) screen = 'Something new\n\n  esc back\n';
    else if (key === KEYS.back) screen = older('child-command');
  } });
  assert.equal(lost.ok, false);
  assert.deepEqual(typed, [KEYS.approveChild, KEYS.back]);
});
