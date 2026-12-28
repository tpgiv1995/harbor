'use strict';

// A Codex turn that failed or was cut short has no final answer and no running
// step. Fixtures are synthetic rollouts in a temporary folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { TranscriptParser, readTranscriptTailSignal } = require('../../src/main/providers/transcript.js');

const at = (sec) => new Date(Date.UTC(2026, 11, 20, 12, 0, sec)).toISOString();
const event = (sec, payload) => ({ timestamp: at(sec), type: 'event_msg', payload });
const item = (sec, type, text, extra = {}) => event(sec, { type: 'item_completed', item: { type, id: `i${sec}`, content: [{ type: 'text', text }], ...extra } });
const started = (sec) => event(sec, { type: 'task_started', turn_id: `t${sec}` });
const complete = (sec, extra = {}) => event(sec, { type: 'task_complete', ...extra });
const call = (sec, id) => ({ timestamp: at(sec), type: 'response_item', payload: { type: 'function_call', call_id: id, name: 'exec_command', arguments: '{"cmd":"npm test"}' } });
const first = [started(0), item(1, 'UserMessage', 'go'), item(2, 'AgentMessage', 'The first answer.'), complete(3)];
const failure = { error: { message: 'stream disconnected' } };
const noZstd = typeof zlib.zstdCompressSync !== 'function' && 'runtime has no zstd';

async function tail(t, records, packed = false) {
  const dir = await fsp.mkdtemp(path.join(realTmpDir(), 'harbor-codex-failed-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const text = Buffer.from(records.map((record) => `${JSON.stringify(record)}\n`).join(''));
  const file = path.join(dir, packed ? 'rollout.jsonl.zst' : 'rollout.jsonl');
  await fsp.writeFile(file, packed ? zlib.zstdCompressSync(text) : text);
  return readTranscriptTailSignal(file, 'codex');
}

const endings = [
  ['a failed turn', [started(4), item(5, 'UserMessage', 'again'), complete(6, failure)]],
  ['a failed turn with only commentary', [started(4), item(5, 'UserMessage', 'again'), item(6, 'AgentMessage', 'Looking.', { phase: 'commentary' }), complete(7, failure)]],
  ['an interrupted turn', [started(4), item(5, 'UserMessage', 'again'), event(6, { type: 'turn_aborted', reason: 'interrupted' })]],
  ['a turn that ended with no answer', [started(4), item(5, 'UserMessage', 'again'), complete(6)]],
  ['a failed turn whose message is not in the log', [started(4), complete(6, failure)]],
];

for (const [name, records] of endings) {
  test(`${name} shows no answer from the turn before`, async (t) => {
    assert.equal((await tail(t, [...first, ...records])).resultText, null);
  });
}

test('a compressed log reads the same', { skip: noZstd }, async (t) => {
  assert.equal((await tail(t, [...first, ...endings[0][1]], true)).resultText, null);
});

test('a finished turn still shows its own answer, with a message typed during it', async (t) => {
  const records = [...first, started(4), item(5, 'UserMessage', 'again'), item(6, 'AgentMessage', 'The second answer.'), item(7, 'UserMessage', 'one more thing'), complete(8)];
  assert.equal((await tail(t, records)).resultText, 'The second answer.');
  assert.equal((await tail(t, first)).resultText, 'The first answer.');
});

test('a failed turn leaves no step running', () => {
  const parser = new TranscriptParser('codex');
  for (const record of [started(0), item(1, 'UserMessage', 'go'), call(2, 'c1'), complete(3, failure)]) parser.applyLine(record);
  const action = parser.blocks.find((block) => block.kind === 'action');
  assert.equal(action.status, 'err');
  assert.equal(parser.pendingTools.size, 0);
  assert.equal(parser.header.lastSignal, 'idle');
});
