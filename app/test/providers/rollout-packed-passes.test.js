'use strict';

// A packed rollout only decodes from its first byte, so a reader that works
// backwards from the end must not start it again for every wider window.
// Fixtures are synthetic, in a temporary folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { buildProviderPreview } = require('../../src/main/providers/provider-preview.js');
const { readTranscriptTailSignal, readArchiveBlocksBeforeOffset } = require('../../src/main/providers/transcript.js');
const { openRolloutTail } = require('../../src/main/providers/rollout-reader.js');

const noZstd = typeof zlib.zstdCompressSync !== 'function' && 'runtime has no zstd';
const ID = '01990000-0000-7000-8000-000000000002';
const at = (n) => new Date(Date.UTC(2026, 11, 20, 12, 0, n % 60)).toISOString();
const line = (n, type, payload) => `${JSON.stringify({ timestamp: at(n), type, payload })}\n`;
const item = (n, type, text) => line(n, 'event_msg', { type: 'item_completed', item: { type, id: `i${n}`, content: [{ type: 'text', text }] } });
const noise = (n) => line(n, 'response_item', { type: 'function_call_output', call_id: `c${n}`, output: 'o'.repeat(100_000) });

function packed(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-packed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rows = [line(0, 'session_meta', { id: ID, timestamp: at(0), cwd: '/home/user/dev/widget' }), item(1, 'UserMessage', 'Opening prompt.')];
  for (let n = 2; n < 122; n += 1) rows.push(noise(n));
  rows.push(item(122, 'UserMessage', 'Recent prompt.'), item(123, 'AgentMessage', 'The final answer.'));
  const text = Buffer.from(rows.join(''));
  const file = path.join(dir, `rollout-2026-12-20T12-00-00-${ID}.jsonl.zst`);
  fs.writeFileSync(file, zlib.zstdCompressSync(text));
  return { file, text };
}

function passes(t, file) {
  const real = fs.createReadStream;
  const seen = { count: 0 };
  t.mock.method(fs, 'createReadStream', (target, options) => {
    if (target === file) seen.count += 1;
    return real(target, options);
  });
  return seen;
}

test('a packed preview decodes the log once, plus its opening, and not again until it changes', { skip: noZstd }, async (t) => {
  const { file, text: log } = packed(t);
  const seen = passes(t, file);
  const meta = { provider: 'codex', path: file, cwd: '/home/user/dev/widget' };
  const text = await buildProviderPreview({ id: ID, meta });
  assert.match(text, /first prompt:\n {2}Opening prompt\./);
  assert.match(text, /• Recent prompt\./);
  assert.match(text, /last reply:\n {2}The final answer\./);
  assert.match(text, /size {9}11\.\d MB/);
  assert.equal(seen.count, 2, 'one whole pass and the opening');
  assert.equal(await buildProviderPreview({ id: ID, meta }), text);
  assert.equal(seen.count, 2, 'an unchanged log is not decoded again');

  fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.concat([log, Buffer.from(item(124, 'AgentMessage', 'A later answer.'))])));
  assert.match(await buildProviderPreview({ id: ID, meta }), /A later answer\./);
});

test('the other readers that work backwards decode a packed log once', { skip: noZstd }, async (t) => {
  const { file, text } = packed(t);
  const seen = passes(t, file);
  assert.equal((await readTranscriptTailSignal(file, 'codex')).resultText, 'The final answer.');
  assert.equal(seen.count, 1, 'the last turn');
  const page = await readArchiveBlocksBeforeOffset(file, 'codex', text.length, 30);
  assert.ok(page.blocks.some((block) => block.text === 'Opening prompt.'));
  assert.equal(seen.count, 2, 'a page of older rows');
});

test('the window serves the same bytes as the log, before it too', { skip: noZstd }, async (t) => {
  const { file, text } = packed(t);
  const handle = await openRolloutTail(file, 300_000);
  t.after(() => handle.close());
  assert.equal((await handle.stat()).size, text.length);
  for (const position of [text.length - 1000, text.length - 300_000, 5, text.length - 400_000]) {
    const buffer = Buffer.alloc(2000);
    const { bytesRead } = await handle.read(buffer, 0, 2000, position);
    assert.deepEqual(buffer.subarray(0, bytesRead), text.subarray(position, position + bytesRead));
    assert.equal(bytesRead, Math.min(2000, text.length - position));
  }
});

test('opening a packed search hit reads the ordered prefix samples in one pass', { skip: noZstd }, async t => {
  const { file, text } = packed(t);
  const seen = passes(t, file);
  const handle = await require('../../src/main/providers/rollout-reader.js').openRollout(file);
  t.after(() => handle.close());
  for (const position of [0, 4_100, 2_300_000, 6_900_000, 8_000_000, text.length - 4_096]) {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    assert.equal(bytesRead, buffer.length);
    assert.deepEqual(buffer, text.subarray(position, position + buffer.length));
  }
  assert.equal(seen.count, 1);
  const head = Buffer.alloc(2000);
  await handle.read(head, 0, head.length, 72);
  assert.deepEqual(head, text.subarray(72, 72 + head.length));
  assert.equal(seen.count, 2);
});
