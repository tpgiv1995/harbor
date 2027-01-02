'use strict';

const test = require('node:test');
const assert = require('node:assert');
const {
  parseSlashTokens,
  activeSlashToken,
  slashAtCaret,
  commandAtCaret,
  slashMatchesFor,
  classifySlashTokens,
  slashChrome,
} = require('../../src/renderer/stage/slash-tokens.cjs');

const COMMANDS = [
  { name: '/compact' },
  { name: '/config' },
  { name: '/quality' },
  { name: '/quality-plus' },
  { name: '/vera' },
  { name: '/vera-lint' },
];
const KNOWN = new Set(COMMANDS.map((c) => c.name));

test('parseSlashTokens finds the leading token', () => {
  assert.deepStrictEqual(parseSlashTokens('/compact now'), [{ start: 0, token: '/compact' }]);
});

test('parseSlashTokens finds a token after text (the long-message shape)', () => {
  const text = 'please work the whole backlog carefully /quality';
  assert.deepStrictEqual(parseSlashTokens(text), [{ start: 40, token: '/quality' }]);
});

test('parseSlashTokens finds tokens on later lines and multiples', () => {
  const tokens = parseSlashTokens('/vera first\nthen also /quality later');
  assert.deepStrictEqual(tokens.map((t) => t.token), ['/vera', '/quality']);
});

test('parseSlashTokens ignores slashes inside words and URLs', () => {
  assert.deepStrictEqual(parseSlashTokens('see https://x.com/foo and a/b'), []);
});

test('activeSlashToken is only the token running to the end of the draft', () => {
  const trailing = 'fix this /qual';
  assert.deepStrictEqual(
    activeSlashToken(trailing, parseSlashTokens(trailing)),
    { start: 9, token: '/qual' },
  );
  const committed = 'fix this /quality now';
  assert.strictEqual(activeSlashToken(committed, parseSlashTokens(committed)), null);
  const spaceAfter = '/compact ';
  assert.strictEqual(activeSlashToken(spaceAfter, parseSlashTokens(spaceAfter)), null);
});

// 2027-01-02: "/acc" typed in front of a message already in the box offered nothing.
test('a command typed in front of other words is found at the caret, and a choice replaces only it', () => {
  const pick = (marked, name, source = 'user') => {
    const caret = marked.indexOf('|');
    const text = marked.replace('|', '');
    const active = slashAtCaret(text, caret);
    if (!active) return null;
    const put = commandAtCaret(text, active, { name, source });
    return text.slice(0, put.start) + put.insert + '|' + text.slice(put.end);
  };
  assert.deepStrictEqual(slashAtCaret('/qual be mindful', 5), { start: 0, token: '/qual' });
  assert.deepStrictEqual(slashMatchesFor(slashAtCaret('/qual be mindful', 5), COMMANDS).map((c) => c.name), ['/quality', '/quality-plus']);
  assert.strictEqual(pick('/qual| be mindful', '/quality'), '/quality |be mindful');
  assert.strictEqual(pick('/qual|be mindful', '/quality'), '/quality |be mindful', 'typed straight against the words: none of them is lost');
  assert.strictEqual(pick('/qual|ity then more', '/quality'), '/quality |then more', 'inside its own name');
  assert.strictEqual(pick('first /qual|\nlast', '/quality'), 'first /quality |\nlast');
  assert.strictEqual(pick('/br| notes', '/brief', 'shared'), 'Use /brief |notes');
  for (const none of ['|/qual be', '/qual |be', 'and/or| more', 'plain| /qual']) assert.strictEqual(pick(none, '/quality'), null, none);
});

test('leading matches keep prefix plus substring behavior', () => {
  const active = { start: 0, token: '/qual' };
  assert.deepStrictEqual(slashMatchesFor(active, COMMANDS).map((c) => c.name), ['/quality', '/quality-plus']);
  const bare = { start: 0, token: '/' };
  assert.strictEqual(slashMatchesFor(bare, COMMANDS).length, COMMANDS.length);
});

test('non-leading matches are prefix-only and need a character after the slash', () => {
  assert.deepStrictEqual(
    slashMatchesFor({ start: 9, token: '/qual' }, COMMANDS).map((c) => c.name),
    ['/quality', '/quality-plus'],
  );
  // A bare "/" mid-draft is how every typed path starts; no popup.
  assert.deepStrictEqual(slashMatchesFor({ start: 9, token: '/' }, COMMANDS), []);
  // Substring matching would light up paths; prefix-only must not.
  assert.deepStrictEqual(slashMatchesFor({ start: 9, token: '/ompac' }, COMMANDS), []);
});

test('classifySlashTokens colors known tokens and never reddens a non-leading path', () => {
  const text = 'report at /tmp/out.html then /quality';
  assert.deepStrictEqual(classifySlashTokens(parseSlashTokens(text), KNOWN), [
    { start: 10, token: '/tmp/out.html', kind: 'plain' },
    { start: 29, token: '/quality', kind: 'ok' },
  ]);
  // Offsets must land on the token exactly, since the composer turns them into
  // DOM Ranges to paint.
  assert.strictEqual(text.slice(29, 29 + '/quality'.length), '/quality');
});

test('classifySlashTokens marks an unknown LEADING token bad', () => {
  const [first] = classifySlashTokens(parseSlashTokens('/nope stuff'), KNOWN);
  assert.deepStrictEqual(first, { start: 0, token: '/nope', kind: 'bad' });
});

test('slashChrome: leading verdict wins; otherwise any known token reads valid', () => {
  assert.deepStrictEqual(slashChrome(parseSlashTokens('/compact go'), KNOWN), { active: true, valid: true });
  assert.deepStrictEqual(slashChrome(parseSlashTokens('/nope go'), KNOWN), { active: true, valid: false });
  assert.deepStrictEqual(
    slashChrome(parseSlashTokens('long message /quality'), KNOWN),
    { active: true, valid: true },
  );
  // Only paths in the draft: no slash chrome at all.
  assert.deepStrictEqual(
    slashChrome(parseSlashTokens('look at /home/you/dev'), KNOWN),
    { active: false, valid: null },
  );
  assert.deepStrictEqual(slashChrome([], KNOWN), { active: false, valid: null });
});

test('a Codex skill is a $ token: offered by prefix, painted when listed, never called unknown', () => {
  const codex = [{ name: '/model' }, { name: '$sketch' }, { name: '$systematic-debugging' }];
  const known = new Set(codex.map((c) => c.name));
  const at = (text) => activeSlashToken(text, parseSlashTokens(text));
  assert.deepStrictEqual(slashMatchesFor(at('use $s'), codex).map((c) => c.name), ['$sketch', '$systematic-debugging']);
  assert.deepStrictEqual(slashMatchesFor(at('$sk'), codex).map((c) => c.name), ['$sketch']);
  for (const text of ['$', 'it cost $', 'it cost $50', '$debug']) assert.deepStrictEqual(slashMatchesFor(at(text), codex), [], text);
  assert.deepStrictEqual(classifySlashTokens(parseSlashTokens('$PATH and $sketch'), known).map((t) => t.kind), ['plain', 'ok']);
  assert.deepStrictEqual(slashChrome(parseSlashTokens('$50 for the lot'), known), { active: false, valid: null });
  assert.deepStrictEqual(slashChrome(parseSlashTokens('$sketch the page'), known), { active: true, valid: true });
  assert.deepStrictEqual(slashMatchesFor(at('/de'), codex).map((c) => c.name), ['/model'], 'a slash never offers a $ skill, though one contains the letters');
  // A Claude window lists no $ names, so a dollar sign there does nothing at all.
  assert.deepStrictEqual(slashMatchesFor(at('$sk'), COMMANDS), []);
});
