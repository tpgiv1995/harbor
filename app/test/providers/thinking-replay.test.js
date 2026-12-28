'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { TranscriptParser, createTranscriptProvider, MAX_INITIAL_BYTES } = require('../../src/main/providers/transcript.js');
const { applyTranscriptUpdate } = require('../../src/shared/transcript-blocks.cjs');

const sizes = [[6,180,236,415],[11,94,138,285],[8,73,61,165],[51,162,86,568]];
const user = (content) => ({ type: 'user', message: { role: 'user', content } });
const agent = (...content) => ({ type: 'assistant', message: { role: 'assistant', content } });
const thought = (thinking) => agent({ type: 'thinking', thinking });
const reply = (text) => agent({ type: 'text', text });
const call = (i) => agent({ type: 'tool_use', id: 'command-' + i, name: 'Bash', input: { command: 'check ' + i } });
const done = (i) => user([{ type: 'tool_result', tool_use_id: 'command-' + i, content: 'ok' }]);
const messages = (rows) => rows.filter((b) => b.kind === 'user' || b.kind === 'assistant').map((b) => b.text);
const counts = (rows) => ['user','assistant','progress','action'].map((kind) => rows.filter((b) => b.kind === kind).length);

function replay([prompts, replies, thoughts, steps]) {
  const records = [];
  const expected = [];
  let p = 0, t = 0, s = 0;
  for (let i = 0; i < replies; i++) {
    if (p <= i * prompts / replies) {
      const text = 'Question ' + p++;
      records.push(user(text));
      expected.push(text);
    }
    while (s < Math.floor((i + 1) * steps / replies)) {
      if (t <= s * thoughts / steps) records.push(thought('Checking ' + t++));
      records.push(call(s), { ...done(s++), toolUseResult: 'x'.repeat(6000) });
    }
    const text = 'Answer ' + i;
    records.push(reply(text));
    expected.push(text);
  }
  assert.deepEqual([p, replies, t, s], [prompts, replies, thoughts, steps]);
  return { records, expected };
}

async function open(t, records, window, providerName = 'claude') {
  const dir = await fs.mkdtemp(path.join(realTmpDir(), 'thinking-replay-'));
  const file = path.join(dir, 'sample.jsonl');
  const write = (rows) => fs.appendFile(file, rows.map(JSON.stringify).join('\n') + '\n');
  await write(records);
  // Keep lastWriteMs identical. Fractional filesystem timestamps can differ
  // by several characters even for byte-for-byte identical files.
  await fs.utimes(file, 1800000000, 1800000000);
  const provider = createTranscriptProvider({ contextCacheDir: dir, home: dir, getSessionMeta: async () => ({ path: file, provider: providerName }),
    watchFactory: () => ({ on() {}, close() {} }) });
  t.after(async () => { provider.closeAll(); await fs.rm(dir, { recursive: true, force: true }); });
  const out = { file, provider, rows: [], updates: [], async append(rows) { await write(rows); await provider.refresh('s'); } };
  provider.emitter.on('update', (event) => {
    const update = structuredClone(event);
    out.updates.push(update);
    out.rows = applyTranscriptUpdate(out.rows, update);
  });
  await provider.open('s', { window, provider: providerName });
  return out;
}

for (const size of sizes) test('line replay and fresh open across the tail boundary ' + size.join('/'), async (t) => {
  const { records, expected } = replay(size);
  const live = new TranscriptParser();
  for (const record of records) live.applyLine(record);
  const fresh = await open(t, records);
  assert((await fs.stat(fresh.file)).size > MAX_INITIAL_BYTES);
  const actual = [counts(live.blocks).slice(0, 2), counts(fresh.rows).slice(0, 2)];
  t.diagnostic('live, fresh ' + JSON.stringify(actual));
  assert.deepEqual(actual, [size.slice(0, 2), size.slice(0, 2)]);
  assert.deepEqual(messages(live.blocks), expected);
  assert.deepEqual(messages(fresh.rows), expected);
  assert.deepEqual(counts(live.blocks).slice(2), size.slice(2).map((n) => Math.min(240, n)));
});

test('phone counts only messages even across a large skipped prefix', async (t) => {
  const { records, expected } = replay(sizes[0]);
  const phone = await open(t, records, { blocks: 60 });
  assert.equal(messages(phone.rows).length, 60);
  assert.deepEqual(messages(phone.rows), expected.slice(-60));
  await phone.append([thought('Next'), reply('New')]);
  assert.deepEqual(messages(phone.rows), [...expected.slice(-59), 'New']);
});

test('phone initial payload stays flat and never includes the folded body', async (t) => {
  const measure = async (n, complete = true) => {
    const out = await open(t, [user('Ask'), ...Array.from({ length: n }, () => thought('Checking the table.\nHidden details.')), ...(complete ? [reply('Done')] : [])], { blocks: 60 });
    const json = JSON.stringify(out.updates[0]);
    return { bytes: Buffer.byteLength(json), hidden: json.includes('Hidden details'), rows: out.rows.length };
  };
  const small = await measure(1), large = await measure(200);
  const one = await measure(1, false), many = await measure(2000, false);
  t.diagnostic(JSON.stringify({ small, large, one, many }));
  assert.equal(one.bytes, many.bytes, 'even after eviction the live fold costs exactly one line');
  assert.equal(many.hidden, false);
  assert.equal(large.rows, 3);
  assert(!small.hidden && !large.hidden);
  assert(large.bytes <= small.bytes + 2, 'only the digits of record keys may grow');
});

test('one new thought replaces a single folded line on the phone', async (t) => {
  const out = await open(t, [user('Ask'), thought('First')], { blocks: 60 });
  await out.append([thought('Latest\nLonger explanation')]);
  assert.equal(out.rows.length, 2);
  const update = out.updates.at(-1);
  assert.equal(update.changed.length, 1);
  assert.equal(update.append.length, 0);
  assert.equal(update.replace, undefined);
  assert.match(JSON.stringify(out.rows), /Latest/);
  assert.doesNotMatch(JSON.stringify(out.rows), /Longer explanation/);
});

test('a clipped run still counts and opens all its steps from the file', async (t) => {
  const rows = [user('Ask')];
  for (let i = 0; i < 415; i++) rows.push(call(i), done(i));
  rows.push(reply('Done'));
  for (const window of [undefined, { blocks: 60 }]) {
    const out = await open(t, rows, window);
    const folded = out.rows.find((row) => row.kind === 'run');
    assert.equal(folded?.summary, 'Ran 415 commands');
    const read = await out.provider.run({ sessionId: 's', key: folded.key });
    assert.equal(read.ok, true);
    assert.deepEqual(read.blocks.map((block) => block.toolId), Array.from({ length: 415 }, (_, i) => 'command-' + i));
    assert(read.blocks.every((block) => block.status === 'ok'));
  }
});

const secret = 'Folded detail';
const codex = (type, data) => ({ type: 'event_msg', payload: { type, ...data } });
const reason = { type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: secret }], encrypted_content: 'opaque' } };
const cursor = (...content) => ({ role: 'assistant', message: { content } });
const cases = {
  claude: [user('Ask'), reply('Answer'), thought(secret), { type: 'system', subtype: 'turn_duration' }],
  codex: [codex('user_message', { message: 'Ask' }), codex('agent_message', { message: 'Answer' }),
    codex('agent_reasoning', { text: secret }), reason, codex('item_completed', { item: { type: 'Reasoning', summary: [secret] } }),
    codex('task_complete')],
  gemini: [{ type: 'USER_INPUT', content: '<USER_REQUEST>Ask</USER_REQUEST>' },
    { type: 'PLANNER_RESPONSE', content: 'Answer' }, { type: 'PLANNER_RESPONSE', thinking: secret }],
  cursor: [{ role: 'user', message: { content: [{ type: 'text', text: 'Ask' }] } },
    cursor({ type: 'text', text: 'Answer' }), cursor({ type: 'thinking', thinking: secret }), { type: 'turn_ended' }],
};
for (const [provider, records] of Object.entries(cases)) {
  test(provider + ' keeps progress out of previews, voice and returned worker messages', async (t) => {
    const { readTranscriptTailSignal } = require('../../src/main/providers/transcript.js');
    const { buildProviderPreview } = require('../../src/main/providers/provider-preview.js');
    const { lastReply } = require('../../src/renderer/stage/step-rows.cjs');
    const out = await open(t, records, undefined, provider);
    assert.deepEqual(counts(out.rows), [1,1,1,0]);
    assert.equal(out.rows.at(-1).text, secret);
    assert.equal(lastReply(out.rows).text, 'Answer');
    assert.equal(lastReply(out.rows.slice(2)), undefined);
    assert.equal((await out.provider.preview('s')).reply, 'Answer');
    out.provider.close('s');
    assert.equal((await out.provider.preview('s')).reply, 'Answer');
    const preview = await buildProviderPreview({ id: 's', meta: { path: out.file, provider } });
    assert.match(preview, /last reply:\s+Answer/);
    assert(!preview.includes(secret));
    const signal = await readTranscriptTailSignal(out.file, provider);
    assert.equal(signal.resultText, 'Answer');
    const phone = await open(t, records, { blocks: 2 }, provider);
    assert.deepEqual(messages(phone.rows), ['Ask', 'Answer']);
    assert.equal(phone.rows.at(-1).summary, secret);
    assert(!JSON.stringify(phone.rows).includes('opaque'));
  });
}
test('a mixed fold hides all thought text, even after eviction, and expands from the right record', async (t) => {
  const records = [user('Ask'), agent({ type: 'thinking', thinking: 'Separate' }, { type: 'text', text: 'First' },
    { type: 'thinking', thinking: 'Start of run' })];
  for (let i = 0; i < 300; i++) records.push(thought('Inside ' + i));
  for (let i = 0; i < 14; i++) records.push(call(i), done(i));
  for (let i = 0; i < 3; i++) records.push(agent({ type: 'tool_use', name: 'Edit', id: 'edit-' + i, input: { file_path: i + '.js' } }), done('unused'));
  records.push(reply('End'));
  const out = await open(t, records, { blocks: 3 });
  const fold = out.rows.at(-2);
  assert.equal(fold.summary, 'Ran 14 commands, edited 3 files');
  assert(!JSON.stringify(out.rows).includes('Inside'));
  const { blocks } = await out.provider.run({ sessionId: 's', key: fold.key });
  assert.equal(blocks.length, 318);
  assert.equal(blocks[0].text, 'Start of run');
  assert.equal(blocks[300].text, 'Inside 299');
  assert(!(await out.provider.run({ sessionId: 'other', key: fold.key })).ok);
  assert(!(await out.provider.run({ sessionId: 's', key: out.rows[0].key })).ok);
});

test('an open window taking deltas and two cold opens agree on every message and run', async (t) => {
  const { records, expected } = replay(sizes[0]);
  const out = await open(t, records.slice(0, 1));
  for (let i = 1; i < records.length; i += 40) await out.append(records.slice(i, i + 40));
  assert.equal(out.updates.filter((update) => update.replace).length, 1);
  const live = out.rows;
  assert.deepEqual(messages(live), expected);
  assert.equal(new Set(live.map((row) => row.key)).size, live.length);
  const shape = (rows) => rows.map(({ key, kind, summary, text, toolId, status }) => [key, kind, summary, text, toolId, status]);
  for (let i = 0; i < 2; i++) {
    out.provider.close('s');
    await out.provider.open('s');
    assert.deepEqual(shape(out.rows), shape(live));
  }
  const expanded = [];
  for (const row of out.rows) {
    if (row.kind !== 'run') expanded.push(row);
    else {
      const data = await out.provider.run({ sessionId: 's', key: row.key });
      assert(data.ok);
      expanded.push(...data.blocks);
    }
  }
  assert.deepEqual(counts(expanded), sizes[0]);
  assert.deepEqual(expanded.filter((row) => row.kind === 'action').map((row) => row.toolId),
    Array.from({ length: 415 }, (_, n) => 'command-' + n));
});

test('a phone mixed run updates only its active line and loads hidden text only by request', async (t) => {
  const out = await open(t, [user('Start'), thought('Before\nBody'), call(0)], { blocks: 2 });
  const key = out.rows.at(-1).key;
  for (let n = 1; n <= 12; n++) {
    await out.append([thought('Current ' + n + '\nBody')]);
    const delta = out.updates.at(-1);
    assert.equal(delta.replace, undefined);
    assert.equal(delta.append.length, 0);
    assert.equal(delta.changed.length, 1);
    assert.equal(delta.changed[0].key, key);
    assert.equal(delta.changed[0].summary, 'Running a command');
    assert.equal(delta.changed[0].activity, 'Current ' + n);
    assert(!JSON.stringify(delta).includes('Body'));
  }
  await out.append([done(0), reply('Completed')]);
  assert(!JSON.stringify(out.rows).includes('Current'));
  const details = await out.provider.run({ sessionId: 's', key });
  assert.equal(details.blocks.at(-1).text, 'Current 12\nBody');
});

test('a fresh open carries messages from the skipped prefix for every provider', async (t) => {
  for (const [provider, records] of Object.entries(cases)) {
    const out = await open(t, [...records, { type: 'ignored', padding: 'x'.repeat(MAX_INITIAL_BYTES + 128) },
      { type: 'tail', padding: 'y'.repeat(64) }], undefined, provider);
    assert.deepEqual(messages(out.rows), ['Ask', 'Answer'], provider);
    assert.equal(out.rows.filter((row) => row.kind === 'progress').length, 1);
  }
});

test('no reply at all leaves a worker result empty, even when thinking follows the prompt', async (t) => {
  const { readTranscriptTailSignal } = require('../../src/main/providers/transcript.js');
  for (const [provider, records] of Object.entries(cases)) {
    const only = records.filter((_, index) => index !== 1);
    const out = await open(t, only, undefined, provider);
    assert.equal((await out.provider.preview('s')).reply, undefined, provider);
    assert.equal((await readTranscriptTailSignal(out.file, provider)).resultText, null, provider);
  }
});

test('prefix splits retain the queue, running calls, turn and clipped run across record boundaries', async (t) => {
  const { getPrefixSeed, prefixCacheEntries, clearPrefixSeedCache } = require('../../src/main/providers/transcript.js');
  clearPrefixSeedCache();
  const pending = { type: 'queue-operation', operation: 'enqueue', content: 'Follow up' };
  const large = replay(sizes[0]).records;
  const records = [user('Opening'), ...large, pending, call('slow'), thought('Reading'),
    { type: 'queue-operation', operation: 'dequeue' }, user('Follow up'), done('slow'),
    ...Array.from({ length: 270 }, (_, i) => [thought('Consider ' + i), call(i), done(i)]).flat(), pending, call('last')];
  const { file, provider } = await open(t, records);
  const offsets = [0];
  const full = new TranscriptParser();
  for (const row of records) {
    const start = offsets.at(-1);
    offsets.push(start + Buffer.byteLength(JSON.stringify(row)) + 1);
    full.applyAt(row, start, offsets.at(-1));
  }
  function facts(p) {
    return [p.blocks, p.counts, p.queuePending, p.header.queue, p.header.turn, [...p.pendingTools.keys()], [...p.runs.values()]];
  }
  provider.close('s');
  assert.equal(prefixCacheEntries(), 1);
  for (const i of [1, 2, 7, 104, 309, 500, ...Array.from({ length: 10 }, (_, n) => large.length + n),
    records.length - 71, records.length - 3, records.length - 1]) {
    const { parser } = await getPrefixSeed(file, offsets[i], 'claude', null);
    const copy = Object.assign(new TranscriptParser(), parser);
    for (let j = i; j < records.length; j++) copy.applyAt(records[j], offsets[j], offsets[j + 1]);
    assert.deepEqual(facts(copy), facts(full));
  }
});

test('a full recent turn skips old work, keeps the opening and reads the previous page', async (t) => {
  const { clearPrefixSeedCache, prefixScanStats } = require('../../src/main/providers/transcript.js');
  clearPrefixSeedCache();
  const records = [user('Opening'), reply('Earlier answer'), { type: 'api-request-blob', data: 'x'.repeat(2100000) },
    { ...user('Recent'), promptSource: 'typed', timestamp: '2026-12-26T12:00:00Z' }];
  for (let i = 0; i < 245; i++) records.push(thought('Read ' + i), call(i), done(i), reply('Answer ' + i));
  records.push({ type: 'api-request-blob', data: 'y'.repeat(1200000) }, user('Current'));
  const out = await open(t, records);
  assert(prefixScanStats.bytesStreamed < MAX_INITIAL_BYTES);
  assert.equal(out.rows[0].text, 'Opening');
  assert.equal(out.rows.at(-1).text, 'Current');
  assert.equal(messages(out.rows).length, 240);
  assert((await out.provider.earlier({ sessionId: 's' })).blocks.some((row) => row.text === 'Earlier answer'));
});
