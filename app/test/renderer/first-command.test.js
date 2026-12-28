const test = require('node:test');
const assert = require('node:assert/strict');
const first = require('../../src/renderer/stage/first-command.cjs');
const { normalizePreferences } = require('../../src/shared/preferences.cjs');
const { composerSendState, codexBoxMatch } = require('../../src/main/session-send.js');

test('only one command the selected provider knows', async () => {
  assert.equal(normalizePreferences({}).firstCommand, '');
  const commands = [{ name: '/prepare' }];
  assert.equal(first.available('', commands), '');
  assert.equal(first.available('/prepare something', commands), '');
  assert.equal(first.available('prepare', []), '');
  assert.equal(first.available('/prepare', commands), '/prepare');
  const api = { capabilities: { get: async opts => ({ ok: true, capabilities: {
    commands: opts.provider === 'claude' && opts.profileId === 'one' && opts.cwd === 'C:/X' ? commands : [],
  } }) } };
  assert.equal(await first.lookup(api, 'prepare', 'C:/X', 'claude', 'one'), '/prepare');
  assert.equal(await first.lookup(api, 'prepare', 'C:/X', 'codex', 'one'), '');
});

test('folders are independent, a provisional id moves the same pending command exactly once', () => {
  const store = { getItem: k => k === first.folderKey('C:\\Example\\') ? '1' : '0' };
  assert.ok(first.enabled('c:/example', store));
  assert.ok(!first.enabled('c:/example2', store));
  const ticket = { command: '/prepare' };
  const pending = new Map([['pane:test', ticket]]);
  first.move(pending, 'pane:test', 'real');
  assert.equal(pending.get('real'), ticket);
  assert.ok(!pending.has('pane:test'));
  pending.delete('real');
  first.move(pending, 'pane:test', 'real');
  assert.equal(pending.size, 0);
});

test('plain, empty and slash messages through the actual prompt gates', () => {
  for (const [words, expected] of [['draw', '/prepare draw'], ['', '/prepare'], ['/help', '/help']]) {
    const text = first.outgoing('/prepare', words);
    assert.equal(text, expected);
    assert.equal(first.outgoing(null, words), words);
    const rule = '─'.repeat(70);
    assert.equal(composerSendState([rule, '❯ ' + text, rule].join('\n'), { text }), 'holds');
    assert.equal(codexBoxMatch([rule, '› ' + text, rule].join('\n'), { text }).state, 'exact');
  }
});
