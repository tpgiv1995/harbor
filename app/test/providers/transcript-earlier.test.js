'use strict';

// Thinking has its own room in a window, and what a window lost is read back from the
// session's file by place, never by clock.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createTranscriptProvider, TranscriptParser, MAX_BLOCKS, MAX_STEPS, MAX_THOUGHTS, MAX_INITIAL_BYTES } = require('../../src/main/providers/transcript.js');
const { EMPTY, shownRows, withPage } = require('../../src/renderer/stage/earlier.cjs');

// Every record in the same millisecond: the clock says nothing about their order.
const AT = '2026-12-25T18:00:00.000Z';
const said = (text) => ({ type: 'user', timestamp: AT, message: { role: 'user', content: text } });
const part = (id, content) => ({ type: 'assistant', timestamp: AT, message: { id, role: 'assistant', content: [content] } });
const thought = (n) => part(`t${n}`, { type: 'thinking', thinking: `Thought ${n}` });
const reply = (n) => part(`r${n}`, { type: 'text', text: `Reply ${n}` });
const call = (n) => part(`c${n}`, { type: 'tool_use', id: `tool-${n}`, name: 'Bash', input: { command: `run ${n}` } });
const result = (n, isError = false) => ({ type: 'user', timestamp: AT, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tool-${n}`, content: 'out', is_error: isError }] } });
const label = (row) => row.text || row.toolId;

async function opened(t, records, hints = {}) {
  const dir = await fs.mkdtemp(path.join(realTmpDir(), 'harbor-earlier-'));
  const file = path.join(dir, 'chat.jsonl');
  await fs.writeFile(file, records.map((row) => `${JSON.stringify(row)}\n`).join(''));
  const provider = createTranscriptProvider({ contextCacheDir: dir, getSessionMeta: async () => ({ path: file }), watchFactory: () => ({ on() {}, close() {} }) });
  t.after(async () => { provider.closeAll(); await fs.rm(dir, { recursive: true, force: true }); });
  const window = { blocks: [], header: null };
  provider.emitter.on('update', (update) => {
    window.header = update.header;
    if (update.replace) window.blocks = update.replace.slice();
    else if (update.append) window.blocks = [...window.blocks.filter((row) => !update.removed?.includes(row.key)), ...update.append];
  });
  await provider.open('s', hints);
  return { provider, window, file };
}

async function readBack(provider, window, pages = 50) {
  let state = EMPTY;
  for (let i = 0; i < pages && state.hasMore; i += 1) {
    const page = await provider.earlier({ sessionId: 's', count: 40, ...(state.before ? { before: state.before } : {}) });
    assert.equal(page.ok, true, page.reason);
    state = withPage(state, page, window.blocks, window.blocks);
  }
  return { state, ...shownRows(state, window.blocks, window.header.completeFrom) };
}

test('a flood of thinking pushes no prompt, reply or step out of the window', () => {
  const parser = new TranscriptParser('claude');
  parser.applyLine(said('the question'));
  for (let n = 0; n < 100; n += 1) { parser.applyLine(call(n)); parser.applyLine(result(n)); for (let k = 0; k < 5; k += 1) parser.applyLine(thought(`${n}.${k}`)); }
  const kinds = parser.blocks.reduce((all, row) => ({ ...all, [row.kind]: (all[row.kind] || 0) + 1 }), {});
  assert.deepEqual(kinds, { user: 1, action: 100, progress: MAX_THOUGHTS });
  assert.equal(parser.blocks.at(-1).text, 'Thought 99.4', 'the newest thought is there');
});

test('a note that many steps follow stays, and no message counts as missing for it', () => {
  const parser = new TranscriptParser('claude');
  const note = (n) => ({ type: 'system', level: 'warning', content: `Note ${n}`, timestamp: AT });
  for (const row of [said('the question'), reply(1), note(1)]) parser.applyAt(row, 0, 1);
  for (let n = 0; n < 2 * MAX_STEPS; n += 1) { parser.applyAt(call(n), 10 + 2 * n, 11 + 2 * n); parser.applyAt(result(n), 11 + 2 * n, 12 + 2 * n); }
  assert.deepEqual(parser.blocks.slice(0, 3).map(label), ['the question', 'Reply 1', 'Note 1']);
  assert.deepEqual([parser.header.completeFrom ?? null, parser.counts.steps, parser.counts.notes], [null, MAX_STEPS, 1]);
});

test('a short session has no missing part', async (t) => {
  const { window, provider } = await opened(t, [said('hi'), reply(1)]);
  assert.equal(window.header.completeFrom, undefined);
  assert.equal(shownRows(EMPTY, window.blocks, undefined).at, -1);
  assert.deepEqual((await provider.earlier({ sessionId: 's' })).blocks, []);
});

test('rows the window lost come back once each and in order, though every record has the same time', async (t) => {
  const records = [said('start')];
  for (let n = 0; n < 400; n += 1) records.push(thought(n), call(n), result(n), reply(n));
  const { window, provider } = await opened(t, records);
  assert(window.header.completeFrom.seq > 0);
  const { rows, state } = await readBack(provider, window);
  const expected = ['start'];
  for (let n = 0; n < 400; n += 1) expected.push(`Thought ${n}`, `tool-${n}`, `Reply ${n}`);
  assert.deepEqual(rows.map(label), expected);
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
  assert.equal(state.hasMore, false);
  assert.deepEqual(rows.filter((row) => row.status === 'run'), [], 'a step whose answer lies past the end of its page is not left running');
});

test('a step that failed just past the end of a page reads as failed', async (t) => {
  const records = [said('start'), call('x')];
  for (let n = 0; n < 60; n += 1) records.push({ type: 'progress', timestamp: AT, data: 'x'.repeat(2000) });
  records.push(result('x', true));
  for (let n = 0; n < MAX_BLOCKS; n += 1) records.push(reply(n));
  const { window, provider } = await opened(t, records);
  const { rows } = await readBack(provider, window);
  assert.equal(rows.find((row) => row.toolId === 'tool-x').status, 'err');
});

test('a run crossing the tail boundary opens in place without a second earlier button', async (t) => {
  const pad = 'x'.repeat(6000);
  const records = [said('start')];
  for (let n = 0; n < 400; n += 1) records.push(call(n), { ...result(n), toolUseResult: pad });
  const { window, provider } = await opened(t, records);
  assert(records.length * 3000 > MAX_INITIAL_BYTES);
  const before = shownRows(EMPTY, window.blocks, window.header.completeFrom);
  assert.equal(before.at, -1);
  assert.equal(before.rows[0].text, 'start');
  assert.equal(before.rows[1].summary, 'Ran 400 commands');
  const { blocks } = await provider.run({ sessionId: 's', key: before.rows[1].key });
  assert.deepEqual(blocks.map(label), Array.from({ length: 400 }, (_, n) => `tool-${n}`));
});

test('a phone, sent only the newest rows, reads on from exactly there', async (t) => {
  const records = [said('start')];
  for (let n = 0; n < 150; n += 1) records.push(reply(n));
  const { window, provider } = await opened(t, records, { window: { blocks: 20 } });
  assert.equal(window.blocks.length, 20);
  assert.equal(window.header.completeFrom.seq, Number(window.blocks[0].key.slice(1)) - 1);
  const { rows } = await readBack(provider, window);
  assert.deepEqual(rows.map(label), ['start', ...Array.from({ length: 150 }, (_, n) => `Reply ${n}`)]);
});

test('a session that is not open, and a file that is gone, say so', async (t) => {
  const records = [said('start')];
  for (let n = 0; n < MAX_BLOCKS + 20; n += 1) records.push(reply(n));
  const { provider, file } = await opened(t, records);
  assert.deepEqual(await provider.earlier({ sessionId: 'other' }), { ok: false, reason: 'not open' });
  await fs.rm(file);
  assert.deepEqual(await provider.earlier({ sessionId: 's' }), { ok: false, reason: 'gone' });
});

test('an evicted picture can be recovered by its id only from this open transcript', async (t) => {
  const { imageIdFor } = require('../../src/main/providers/image-store.js');
  const rec = result(1);
  rec.message.content[0].content = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YWJj' } }];
  const { provider, window } = await opened(t, [call(1), rec]);
  assert.equal(window.blocks.at(-1).pictureOf, 'tool-1');
  assert((await provider.restoreImage('s', imageIdFor('YWJj'))).ok);
  assert(!(await provider.restoreImage('s', imageIdFor('another'))).ok);
  assert(!(await provider.restoreImage('other', imageIdFor('YWJj'))).ok);
});

test('a peek finds the last prompt and reply without opening a window', async (t) => {
  const { provider } = await opened(t, [said('first'), reply(1), said('last'), reply(2), thought(3)]);
  provider.close('s');
  assert.deepEqual(await provider.preview('s'), { prompt: 'last', reply: 'Reply 2' });
  assert.equal(provider.openCount(), 0);
});

test('a peek keeps the last prompt and reply across a long run of tools', async (t) => {
  const records = [said('opening'), reply(1), said('latest'), reply(2)];
  for (let i = 0; i < MAX_BLOCKS + 20; i++) records.push(call(i), result(i));
  const { provider } = await opened(t, records);
  provider.close('s');
  assert.deepEqual(await provider.preview('s'), { prompt: 'latest', reply: 'Reply 2' });
  assert.equal(provider.openCount(), 0);
});

test('earlier pages cannot cross a file replacement or a close during the read', async (t) => {
  const records = Array.from({ length: 360 }, (_, i) => said('old ' + i));
  const { window, provider, file } = await opened(t, records);
  const life = window.header.completeFrom.life;
  await fs.writeFile(file + '.next', (await fs.readFile(file,'utf8')).replaceAll('old ', 'new '));
  await fs.rename(file + '.next', file);
  assert.equal((await provider.earlier({ sessionId: 's' })).ok, false);
  await provider.refresh('s');
  assert.notEqual(window.header.completeFrom.life, life);
  assert.equal(window.blocks.at(-1).text, 'new 359');
  const pending = provider.earlier({ sessionId: 's' });
  provider.close('s');
  assert.equal((await pending).ok, false);
});

test('compaction gives earlier pages a fresh cursor without losing the live messages', async (t) => {
  const { window, provider, file } = await opened(t, Array.from({ length: 300 }, (_, i) => said('item ' + i)));
  const page = await provider.earlier({ sessionId: 's' });
  await fs.appendFile(file, JSON.stringify({ ...said('summary'), isCompactSummary: true }) + '\n');
  await provider.refresh('s');
  assert.notEqual(window.header.completeFrom.life, page.life);
  assert.equal(window.blocks.at(-2).text, 'item 299');
});
