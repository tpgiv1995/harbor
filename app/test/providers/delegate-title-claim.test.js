'use strict';

// Which session a batch title claims. Rows carry the prompt as the history
// index keeps it: flattened to one line. All synthetic.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { joinBatchesToSessions } = require('../../src/main/providers/delegate.js');

const T0 = Date.parse('2026-12-20T12:00:00.000Z');
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();

function lane(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-title-claim-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const worktree = path.join(dir, 'lane1');
  fs.mkdirSync(worktree);
  return { dir, worktree };
}
const batch = (id, title, worktree) => ({ id, title, status: 'active', worktree, last_dispatched_at: iso(T0) });
const codex = (id, firstPrompt, cwd, startedMs = T0 + 5000, signalAt = T0 + 10 * MIN) =>
  ({ id, provider: 'codex', firstPrompt, cwd, signalAt, lineage: { kind: 'exec', startedMs } });
const join = (queue, rows) => joinBatchesToSessions(queue, rows, [], T0 + 20 * MIN).map((row) => row.sessionId);

test('a question that names the title does not take the batch from its lane worker', (t) => {
  const { dir, worktree } = lane(t);
  const queue = { workspace: dir, batches: [batch('b', 'Fix', worktree)] };
  const worker = codex('worker', 'You are a worker.', worktree);
  const question = codex('question', 'Why did BATCH TITLE: Fix stall yesterday?', dir, T0 + 6000, T0 + 15 * MIN);
  assert.deepEqual(join(queue, [question, worker]), ['worker']);
});

test('an older worker does not take the batch, whatever it did since', (t) => {
  const { dir, worktree } = lane(t);
  const queue = { workspace: dir, batches: [batch('b', 'Fix', worktree)] };
  const worker = codex('worker', 'You are a worker.', worktree);
  const old = codex('old', 'BATCH TITLE: Fix old FINDING IDS: 1', dir, T0 - 24 * 60 * MIN, T0 + 15 * MIN);
  const same = codex('same', 'BATCH TITLE: Fix FINDING IDS: 1', dir, T0 - 24 * 60 * MIN, T0 + 15 * MIN);
  assert.deepEqual(join(queue, [old, same, worker]), ['worker']);
});

test('a title is matched whole', (t) => {
  const { dir, worktree } = lane(t);
  const queue = { workspace: dir, batches: [batch('b', 'Fix', worktree)] };
  assert.deepEqual(join(queue, [codex('other', 'BATCH TITLE: Fixture cleanup', dir)]), [null]);
  assert.deepEqual(join(queue, [codex('other', 'BATCH TITLE: Fix, then more', dir)]), [null]);
  // Where the lines survived, the title is the whole of its line.
  assert.deepEqual(join(queue, [codex('other', 'BATCH TITLE: Fix old\nFINDING IDS: 1', dir)]), [null]);
  assert.deepEqual(join(queue, [codex('mine', 'Preamble.\nBATCH TITLE: Fix\nFINDING IDS: 1', dir)]), ['mine']);
});

test('the longer of two batch titles keeps its own worker, and the lane decides between two claims', (t) => {
  const { dir, worktree } = lane(t);
  const two = { workspace: dir, batches: [batch('a', 'Fix', null), batch('b', 'Fix parser', null)] };
  assert.deepEqual(join(two, [codex('p', 'BATCH TITLE: Fix parser FINDING IDS: 1', dir)]), [null, 'p']);
  const one = { workspace: dir, batches: [batch('b', 'Fix', worktree)] };
  const mine = codex('mine', 'BATCH TITLE: Fix FINDING IDS: 1', worktree);
  const elsewhere = codex('elsewhere', 'BATCH TITLE: Fix old FINDING IDS: 2', dir, T0 + 8000, T0 + 15 * MIN);
  assert.deepEqual(join(one, [elsewhere, mine]), ['mine']);
});

test('a packet after a preamble is still found when nothing stronger is', (t) => {
  const { dir } = lane(t);
  const queue = { workspace: dir, batches: [batch('b', 'Fix parser', null)] };
  assert.deepEqual(join(queue, [codex('late', 'Preamble. BATCH TITLE: Fix parser FINDING IDS: X', dir)]), ['late']);
});
