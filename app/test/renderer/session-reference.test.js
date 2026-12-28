const test = require('node:test');
const assert = require('node:assert/strict');
const reference = require('../../src/renderer/stage/session-reference.cjs');
const doc = require('../../src/renderer/stage/compose-doc.cjs');
const { composerSendState, codexBoxMatch } = require('../../src/main/session-send.js');
const id = '00000000-0000-0000-0000-000000000011';
const row = { id, provider: 'codex', title: 'Plan [2] @here "test"' };
test('only an unfinished word opens the list', () => {
  for (const value of ['me@domain', '@scope/pkg', '@../dir', '@path', '@path.txt', '@ ']) assert.equal(reference.token(value), null);
  assert.equal(reference.token('@'), '');
  assert.equal(reference.token('show @Pla'), 'Pla');
  const sessions = new Map([[id, row], ['temp', { id: 'pane:1' }]]);
  assert.deepEqual(reference.matches(sessions, new Set(), '', 'plan'), [row]);
  assert.deepEqual(reference.matches(sessions, new Set(), id, ''), []);
});
test('the actual prompt gates recognize the serialized session, including an escaped name', () => {
  const wire = reference.wire(row, 'C:\\Test Folder\\bin\\harbor-msg');
  assert.equal(wire, '[Session "Plan \\u005b2\\u005d \\u0040here \\"test\\"" (codex, ' + id + ') node "C:/Test Folder/bin/harbor-msg" send --to ' + id + ']');
  const chip = doc.inlineToSpec(wire);
  assert.deepEqual(chip, [{ tag: 'span', point: wire, children: [row.title] }]);
  const node = { nodeType: 1, nodeName: 'SPAN', textContent: row.title,
    getAttribute: key => key === 'data-point' ? wire : null, childNodes: [] };
  assert.equal(doc.serializeDoc({ nodeType: 1, nodeName: 'DIV', textContent: row.title, childNodes: [node] }), wire);
  assert.doesNotMatch(wire, /@\p{L}/u);
  assert.equal(reference.parse(wire).name, row.title);
  assert.equal(doc.pointSpec(reference.split('to ' + wire + ' now')[1]).point, wire);
  assert.equal(reference.parse(wire.replace(/11\]$/, '22]')), null);
  const text = 'Ask ' + wire;
  const line = '─'.repeat(64);
  assert.equal(composerSendState([line, '❯ ' + text, line].join('\n'), { text }), 'holds');
  assert.equal(codexBoxMatch([line, '› ' + text, line].join('\n'), { text }).state, 'exact');
});
