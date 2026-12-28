const test = require('node:test');
const assert = require('node:assert/strict');
const { TranscriptParser } = require('../../src/main/providers/transcript.js');
const own = require('../../src/main/providers/own-messages.cjs');
const recall = require('../../src/renderer/stage/recall.cjs');
const user = (content, fields) => ({ type: 'user', message: { content }, ...fields });
function read(provider, data) {
  const index = own.indexer(new TranscriptParser(provider), () => {});
  data.forEach((item, i) => index.accept(item, i, i + 1));
  return index.rows;
}
test('only typed records, including repeated words and pictures, survive the live parser window', () => {
  const rows = read('claude', [
    user('ignore', { isMeta: true }), user('ignore', { promptSource: 'task' }),
    user('[from: tester] relay'), user('<task-notification>done</task-notification>'),
    user('[Request interrupted by user]'), user([{ type: 'tool_result', content: 'test' }]),
    user('older'), ...Array.from({ length: 300 }, () => user('repeat', { promptSource: 'typed' })),
    user([{ type: 'image', source: { type: 'base64', data: 'abc=', media_type: 'image/png' } }]),
  ]);
  assert.equal(rows.length, 302);
  assert.equal(rows[0].excerpt, 'older');
  assert.equal(rows.at(-1).excerpt, '');
  assert.equal(rows.at(-1).start, 307);
});
test('task and peer origins are excluded even when a legacy record has no prompt source', () => {
  assert.deepEqual(read('claude', [user('task', { origin: { kind: 'task-notification' } }),
    user('relay', { origin: { kind: 'peer' } })]), []);
});
test('queued picture finds its one typed message', () => {
  const rows = read('claude', [
    { type: 'queue-operation', operation: 'enqueue', content: 'chart' },
    { type: 'attachment', attachment: { type: 'queued_command', prompt: [{ type: 'text', text: 'chart' },
      { type: 'image', source: { type: 'base64', data: 'abc=', media_type: 'image/png' } }] } },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].picture.start, 1);
});
test('Codex uses user events, never injected instructions or a relayed prompt', () => {
  const item = text => ({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'Text', text }] } } });
  const rows = read('codex', [{ type: 'response_item', payload: { role: 'user' } },
    item('first'), item('[from: test] words'), { type: 'event_msg', payload: { type: 'user_message', message: 'second' } }]);
  assert.deepEqual(rows.map(r => r.excerpt), ['first', 'second']);
});
test('an edit, attachment or waiting card stops navigation, Down ends empty', () => {
  const up = { key: 'ArrowUp' };
  assert.ok(recall.accepts(up, false, '', []));
  assert.ok(!recall.accepts(up, true, '', []));
  assert.ok(!recall.accepts(up, false, '', [{ path: 'p' }]));
  const prior = recall.signature('old', []);
  assert.ok(recall.accepts(up, false, 'old', [], prior));
  assert.ok(!recall.accepts(up, false, 'old!', [], prior));
  assert.deepEqual(['ArrowUp','ArrowUp','ArrowUp','ArrowDown','ArrowDown'].reduce((arr, k) =>
    [...arr, recall.nextChoice(k, arr.at(-1), 2)], [-1]), [-1,0,1,1,0,-1]);
});
