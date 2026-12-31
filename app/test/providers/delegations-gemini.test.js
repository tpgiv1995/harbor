'use strict';
// A Gemini session's running child agents and commands reach the rail through the pass that carries Claude's and Codex's
// (providers/delegations-worker.js), read from its own status line and only while its pane is open.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { scanRows } = require('../../src/main/providers/delegations-worker.js');
const { createDelegationIndex } = require('../../src/main/providers/delegations.js');
const { runStateCue } = require('../../src/shared/session-run-state.cjs');
const { geminiBackground } = require('../../src/main/providers/gemini-status-tee.cjs');
const { groupJobs } = require('../../src/renderer/stage/background-jobs.cjs');

test('an open Gemini session says what it waits for; one with nothing running says so; a closed one says nothing', async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-running-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  const row = (id) => ({ id, provider: 'gemini', path: path.join(dir, `${id}.jsonl`), lastWriteMs: now });
  const tee = (id, running) => fs.writeFileSync(path.join(dir, `gemini-${id}.json`), JSON.stringify({ writtenAtMs: now, running }));
  tee('busy', { agents: [{ id: 'Review#1', role: 'Review', since: now - 90_000 }], tasks: 0, tasksSince: null });
  tee('closed', { agents: [{ id: 'Review#1', role: 'Review', since: now }], tasks: 0, tasksSince: null });
  tee('quiet', null);
  const { parents, providers } = await scanRows([row('busy'), row('closed'), row('quiet'), row('never')], ['busy', 'quiet', 'never'], now, { contextCacheDir: dir, homes: [] });
  assert.deepEqual(parents.map((parent) => [parent.id, parent.background.outstanding.length]), [['busy', 1], ['quiet', 0]]);
  assert.deepEqual(providers, [], 'it is no part of linking Codex runs');
  const cue = runStateCue({ id: 'busy', provider: 'gemini', isLive: true, background: parents[0].background }, { paneId: 'p' }, null, now);
  assert.equal(cue.label, 'waiting on 1 agent');
  assert.match(cue.tooltip, /Review \(agent, 1m\)/);
  // The side panel calls no session forgotten that draws its status line now.
  const old = geminiBackground({ writtenAtMs: now, running: { agents: [{ id: 'Review#1', role: 'Review', since: now - 10 * 3600_000 }], tasks: 0 } });
  assert.doesNotMatch(JSON.stringify(groupJobs([{ id: 'busy', provider: 'gemini', isLive: true, title: 'Busy', background: old }], now)), /done nothing/);
});

test('through the real worker: a session is asked when it is open, and the mark goes when nothing runs', { timeout: 20_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-running-'));
  const now = Date.now();
  const index = createDelegationIndex({ contextCacheDir: dir, homes: [] });
  t.after(async () => { await index.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const rows = ['open', 'shut'].map((id) => ({ id, provider: 'gemini', path: path.join(dir, `${id}.jsonl`), lastWriteMs: now }));
  const tee = (running) => { for (const { id } of rows) fs.writeFileSync(path.join(dir, `gemini-${id}.json`), JSON.stringify({ writtenAtMs: now, running })); };
  const look = async (live) => (await index.scan(rows, live)).parents.map((parent) => [parent.id, parent.background.outstanding.length]);
  tee({ agents: [{ id: 'Review#1', role: 'Review', since: now }], tasks: 0, tasksSince: null });
  assert.deepEqual(await look([]), []);
  assert.deepEqual(await look(['open']), [['open', 1]], 'one that is opened with the list unchanged is sent too');
  assert.equal((await index.scan(rows, ['open'])).nextMs, 10_000, 'it looks again by itself while an agent works');
  tee(null);
  assert.deepEqual(await look(['open']), [['open', 0]]);
});

test('an earlier launch says nothing, a failed read changes nothing, and a window that just did something is looked at again', async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-running-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Date.now(); const file = path.join(dir, 'gemini-one.json');
  const rows = (lastWriteMs) => [{ id: 'one', provider: 'gemini', path: path.join(dir, 'one.jsonl'), lastWriteMs }];
  const look = async (since, lastWriteMs = 0) => { const { parents, nextMs } = await scanRows(rows(lastWriteMs), ['one'], now, { contextCacheDir: dir, homes: [] }, { one: since }); return [parents[0]?.background.outstanding.length ?? null, nextMs]; };
  const running = { agents: [{ id: 'Review#1', role: 'Review', since: now - 9e6 }], tasks: 0, tasksSince: null };
  assert.deepEqual(await look(0), [null, null], 'nothing known, and nothing happened lately');
  assert.deepEqual(await look(0, now - 1000), [null, 10_000], 'a turn just ended: its status line may come now');
  fs.writeFileSync(file, JSON.stringify({ writtenAtMs: now - 8e6, running }));
  assert.deepEqual(await look(now - 7e6), [null, null], 'written before this window began');
  assert.deepEqual(await look(now - 9e6), [1, 10_000]);
  fs.rmSync(file); fs.mkdirSync(file); // a read that fails, and not because it is absent
  assert.deepEqual(await look(now - 9e6), [1, 10_000]);
  assert.deepEqual(await look(now - 7e6), [null, 10_000], 'what an earlier launch ran is not brought back by a failed read');
  assert.deepEqual(await look(now - 9e6), [1, 10_000]);
  fs.rmdirSync(file);
  assert.deepEqual(await look(now - 9e6), [null, 10_000], 'gone while it ran: once more');
  assert.deepEqual(await look(now - 9e6), [null, null]);
  assert.deepEqual(await look(now - 1000), [null, 10_000], 'a window that was just opened on an old conversation');
});
