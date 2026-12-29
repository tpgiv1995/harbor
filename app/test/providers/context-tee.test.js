'use strict';

// Claude Code changed what its own percentage is measured against (the
// auto-compact window, seen on 2.1.354). The numbers below are what the two
// builds wrote for the same 300,000-token turn.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { contextPercent } = require('../../src/main/providers/context-tee.js');
const { createTranscriptProvider } = require('../../src/main/providers/transcript.js');

test('the same turn reads the same on both builds once the counts are there', () => {
  const counts = { context_window_size: 1_000_000, total_input_tokens: 300_000 };
  assert.equal(contextPercent({ used_percentage: 30, ...counts }), 30);
  assert.equal(contextPercent({ used_percentage: 50, ...counts }), 30);
  assert.equal(contextPercent({ context_window: { used_percentage: 50, ...counts } }), 30, 'nested, as Gemini and the raw payload have it');
});

test('without the counts the CLI\'s own figure stands, and an empty session has none', () => {
  assert.equal(contextPercent({ used_percentage: 41 }), 41);
  assert.equal(contextPercent({ used_percentage: 41, context_window_size: 1_000_000 }), 41);
  assert.equal(contextPercent({ context_window_size: 1_000_000, total_input_tokens: 0, used_percentage: null }), null);
  assert.equal(contextPercent(null), null);
});

test('a session on the new build shows how full the window is and keeps the window it was given', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harbor-context-tee-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const contextCacheDir = path.join(root, 'context');
  await fsp.mkdir(contextCacheDir);
  const file = path.join(root, 's1.jsonl');
  const now = new Date().toISOString();
  await fsp.writeFile(file, [
    { type: 'user', timestamp: now, message: { role: 'user', content: 'hi' } },
    { type: 'assistant', timestamp: now, message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'hello' }], usage: { input_tokens: 300_000, output_tokens: 20 } } },
  ].map((row) => `${JSON.stringify(row)}\n`).join(''));
  await fsp.writeFile(path.join(contextCacheDir, 's1.json'), JSON.stringify({ session_id: 's1', used_percentage: 50, context_window_size: 1_000_000, total_input_tokens: 300_000 }));
  const updates = [];
  const provider = createTranscriptProvider({ getSessionMeta: async () => ({ path: file }), contextCacheDir });
  t.after(() => provider.closeAll());
  provider.emitter.on('update', (update) => updates.push(update));
  await provider.open('s1');
  const header = updates.at(-1).header;
  assert.equal(header.contextPct, 30);
  let learned = null; // written after the update is out, so it is waited for
  for (const until = Date.now() + 10_000; !learned && Date.now() < until;) {
    try { learned = JSON.parse(await fsp.readFile(path.join(contextCacheDir, 's1.learned.json'), 'utf8')); } catch { await new Promise((resolve) => setTimeout(resolve, 20)); }
  }
  assert.equal(learned?.window_tokens, 1_000_000);
});

// A status line script that writes the window but not the token count (every one written before
// 2.1.336) leaves only the CLI's own figure, which the new build measures against another window.
test('without a token count in the status line, the transcript\'s own count decides, until a compaction', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harbor-context-tee-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const contextCacheDir = path.join(root, 'context');
  await fsp.mkdir(contextCacheDir);
  const now = new Date().toISOString();
  const talk = [
    { type: 'user', timestamp: now, message: { role: 'user', content: 'hi' } },
    { type: 'assistant', timestamp: now, message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: 'hello' }], usage: { input_tokens: 10_000, cache_read_input_tokens: 290_000, output_tokens: 20 } } },
  ];
  const compacted = { type: 'user', timestamp: now, isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation' } };
  const read = async (id, rows, tee) => {
    const file = path.join(root, `${id}.jsonl`);
    await fsp.writeFile(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
    await fsp.writeFile(path.join(contextCacheDir, `${id}.json`), JSON.stringify({ session_id: id, context_window_size: 1_000_000, ...tee }));
    const provider = createTranscriptProvider({ getSessionMeta: async () => ({ path: file }), contextCacheDir });
    t.after(() => provider.closeAll());
    let header = null;
    provider.emitter.on('update', (update) => { header = update.header; });
    await provider.open(id);
    return header.contextPct;
  };
  assert.equal(await read('talked', talk, { used_percentage: 50 }), 30);
  assert.equal(await read('fresh', talk.slice(0, 1), { used_percentage: 4 }), 4, 'nothing counted yet: the CLI\'s figure');
  assert.equal(await read('compacted', [...talk, compacted], { used_percentage: 3 }), 3, 'the count from before a compaction is out of date');
});
