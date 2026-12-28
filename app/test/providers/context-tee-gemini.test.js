'use strict';

// Gemini's context meter counts the latest request, not the status line's
// totals. Whether agy's total_input_tokens is per session or per request is not
// measured past one turn, so the per-request numbers decide when present.

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { contextPercent } = require('../../src/main/providers/context-tee.js');
const { createTranscriptProvider, transcriptPathFor } = require('../../src/main/providers/transcript.js');

const ID = '4f6a8d10-2b3c-4d5e-8f70-123456789abd';

test('the latest request\'s counts decide over the totals', () => {
  const window = { context_window_size: 1_000_000, total_input_tokens: 800_000, used_percentage: 80,
    current_usage: { input_tokens: 40_000, output_tokens: 9_000, cache_creation_input_tokens: 10_000, cache_read_input_tokens: 50_000 } };
  assert.equal(contextPercent({ context_window: window }), 10);
  assert.equal(contextPercent({ context_window: { ...window, current_usage: null } }), 80);
});

async function openWindow(t, steps, usage) {
  const dir = await fsp.mkdtemp(path.join(realTmpDir(), 'harbor-gemini-meter-'));
  const home = path.join(dir, 'home');
  const file = transcriptPathFor({ provider: 'gemini', sessionId: ID, home });
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, steps.map((step) => `${JSON.stringify(step)}\n`).join(''));
  const ctx = path.join(dir, 'ctx');
  await fsp.mkdir(ctx);
  // What the tee keeps of a long session: totals far above the latest request.
  await fsp.writeFile(path.join(ctx, `gemini-${ID}.json`), JSON.stringify({
    conversation_id: ID, agent_state: 'idle',
    context_window: { context_window_size: 1_000_000, total_input_tokens: 800_000, used_percentage: 80, current_usage: usage },
  }));
  const provider = createTranscriptProvider({ getSessionMeta: async () => ({ path: file, provider: 'gemini' }), contextCacheDir: ctx, home });
  t.after(async () => { provider.closeAll(); await fsp.rm(dir, { recursive: true, force: true }); });
  const updates = [];
  provider.emitter.on('update', (update) => updates.push(update));
  await provider.open(ID, { provider: 'gemini' });
  return { provider, header: () => updates.at(-1).header };
}

const step = (index, extra) => ({ step_index: index, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-20T12:00:00Z', content: 'ok', ...extra });

test('a Gemini window reads how full the latest request left it', async (t) => {
  const window = await openWindow(t, [step(1, { input_tokens: 90_000, cache_read_tokens: 0 }), step(3, { input_tokens: 20_000, cache_read_tokens: 100_000 })]);
  assert.equal(window.header().contextPct, 12);
  await window.provider.refresh(ID);
  assert.equal(window.header().contextPct, 12);
});

test('a transcript with no counts keeps the status line\'s figure', async (t) => {
  const window = await openWindow(t, [step(1, {})]);
  assert.equal(window.header().contextPct, 80);
});

test('a request with no counts yet leaves only the totals, so the transcript still decides', async (t) => {
  const window = await openWindow(t, [step(1, { input_tokens: 90_000 })], { input_tokens: 0, cache_read_input_tokens: 0 });
  assert.equal(window.header().contextPct, 9);
});
