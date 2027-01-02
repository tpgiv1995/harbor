'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encode, echo, repairEdge } = require('../../src/main/session-daemon/conpty-input.cjs');

test('ConPTY carries every UTF-16 unit once and leaves terminal control sequences in place', () => {
  const raw = '\x1b[200~It’s “here” 🦞 \n👩‍💻 café cafe\u0301 50°C\t二\x1b[201~';
  const wire = encode(raw);
  assert.ok(!/[^\x00-\x7f]/.test(wire));
  assert.equal(wire.replace(/\x1b\[231;0;(\d+);1;0;1_\x1b\[231;0;0;0;0;1_/g, (_, n) => String.fromCharCode(Number(n))), raw);
  assert.equal(encode('A plain message\r'), 'A plain message\r');
});

test('the short form of a joined symbol needs every other character, including its leading symbol', () => {
  const original = 'A👩‍💻or👨‍👧‍👦or🇨🇦?';
  assert.ok(echo(original, 'A👩‍or👨‍or‍🇨?'));
  assert.ok(echo(original, 'A👩or👨or🇨?'));
  for (const changed of ['A👩‍or👨‍or‍🇨!', 'A👧or👨or🇨?', 'A👩or🇨?', 'A👩or👨or🇨?more']) assert.ok(!echo(original, changed));
  assert.ok(!echo('A😀B', 'AB'));
  assert.ok(!echo('A…B', 'A...B'));
  assert.ok(!echo('A👩‍💻B', 'A👩‍🎓B'));
});

test('a wide glyph can leave a cell of the bottom rule on the previous row, never strip another character', () => {
  const rule = '─'.repeat(80);
  const broken = [rule, '› line', '  🏖️)   ' + ' '.repeat(72) + '─', rule.slice(1) + ' ', '  GPT-6.1 Sol medium'].join('\n');
  const fixed = repairEdge(broken);
  assert.equal(fixed.split('\n')[2].trim(), '🏖️)');
  assert.equal(fixed.split('\n')[3], rule);
  for (const other of [broken.replace('─\n', 'A\n'), broken.replace(' '.repeat(75) + '─', ' ─'), broken.replace('─ ', '── ')]) {
    assert.equal(repairEdge(other), other);
  }
});
