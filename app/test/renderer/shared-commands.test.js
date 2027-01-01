'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { commandRows, commandText, chooseCommand, readyCommand, slashMatchesFor, activeSlashToken, parseSlashTokens } =
  require('../../src/renderer/stage/slash-tokens.cjs');

const native = { name: '/branch', source: 'built-in' };
const shared = { name: '/brief', source: 'shared' };
const skill = { name: '$brief', source: 'skill' };
const caps = { commands: [native, skill], sharedCommands: [{ ...native, source: 'shared' }, shared] };
const active = text => activeSlashToken(text, parseSlashTokens(text));

test('slash completion never hides a native command or a dollar skill', () => {
  assert.deepEqual(commandRows(caps), [native, skill, shared]);
  assert.deepEqual(commandRows(null), []);
  assert.deepEqual(commandRows({ commands: [native] }), [native]);
  assert.deepEqual(slashMatchesFor(active('/br'), commandRows(caps)), [native, shared]);
  assert.deepEqual(slashMatchesFor(active('$br'), commandRows(caps)), [skill]);
  assert.equal(commandText(native), '/branch');
  assert.equal(commandText(shared), 'Use /brief');
  assert.equal(readyCommand(active('/brief'), [shared], '/brief'), false);
  assert.equal(readyCommand(active('Use /brief'), [shared], 'Use /brief'), true);
  assert.equal(readyCommand(active('/branch'), [native], '/branch'), true);
});

test('only a choice changes text and it preserves everything outside the active token', () => {
  const select = text => chooseCommand(text, active(text), shared);
  assert.equal(select('/b'), 'Use /brief ');
  assert.equal(select('Use /b'), 'Use /brief ');
  assert.equal(select('Please use  /br'), 'Please use  /brief ');
  assert.equal(select('Reuse /br'), 'Reuse Use /brief ');
  assert.equal(select('two  lines\n  /br'), 'two  lines\n  Use /brief ');
  assert.equal(chooseCommand('notes  \n', null, shared), 'Use /brief notes  \n');
  assert.equal(chooseCommand('notes', null, { name: '/brief', source: 'user' }), '/brief notes');
  assert.equal(chooseCommand('keep /aZ', { start: 5, token: '/a' }, shared), 'keep /aZ');
  assert.equal(chooseCommand('$b', active('$b'), skill, false), '$brief');
  assert.equal(chooseCommand('/bra', active('/bra'), native), '/branch ');
});

const { commandNames, slashChrome, classifySlashTokens, pickForDraft } = require('../../src/renderer/stage/slash-tokens.cjs');
const { markdownToSpec } = require('../../src/renderer/stage/compose-doc.cjs');
test('a bare shared slash is not a native command, even after adding arguments', () => {
  const names = commandNames(commandRows(caps));
  for (const [text, valid, kind] of [['/brief', false, 'bad'], ['/brief now', false, 'bad'],
    ['Use /brief now', true, 'ok'], ['Discuss /brief later', null, 'plain'], ['/branch', true, 'ok'], ['$brief', true, 'ok']]) {
    const tokens = parseSlashTokens(text);
    assert.equal(slashChrome(tokens, names, text).valid, valid, text);
    assert.equal(classifySlashTokens(tokens, names, text)[0].kind, kind, text);
  }
});
test('a picker choice keeps the block structure of a formatted draft and can be corrected', () => {
  const another = { name: '/review', source: 'shared' };
  for (const text of ['- one\n- two', '1. one\n2. two', 'I. first\nII. second', '# Here', '> quote', '\x60\x60\x60\nx\n\x60\x60\x60\nWhy?']) {
    for (const row of [shared, { name: '/brief', source: 'user' }]) {
      const picked = pickForDraft(text, row);
      assert.deepEqual(markdownToSpec(picked.text).slice(1), markdownToSpec(text), text);
      assert.equal(picked.text, commandText(row) + ' \n' + text);
      const second = pickForDraft(picked.text, another, picked.prefix);
      assert.equal(second.text, 'Use /review \n' + text);
    }
  }
  const picked = pickForDraft('the  draft', shared);
  assert.equal(pickForDraft(picked.text + ' after edits', another, picked.prefix).text, 'Use /review the  draft after edits');
  assert.equal(pickForDraft('my own prose', another, picked.prefix).text, 'Use /review my own prose');
  assert.equal(pickForDraft('/brief  already typed', shared).text, 'Use /brief  already typed');
  assert.equal(pickForDraft('Use /br', shared).text, 'Use /brief ');
  assert.equal(pickForDraft('/briefing', shared).text, 'Use /brief /briefing');
  assert.equal(pickForDraft('Use /brief  x', shared).text, 'Use /brief  x');
});

test('a new shared match cannot consume the Enter meant for a native command', () => {
  const own = { name: '/agents', source: 'built-in' };
  const extra = { name: '/subagents', source: 'shared' };
  const text = own.name;
  const matches = slashMatchesFor(active(text), [own, extra]);
  assert.equal(matches.length, 2);
  assert.equal(readyCommand(active(text), matches, text), true);
  assert.equal(readyCommand(active(text), [...matches, { name: '/agents-list', source: 'user' }], text), false);
  assert.equal(readyCommand(active('/age'), matches, '/age'), false);
});
