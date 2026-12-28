'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCodexUsage, READ_EVERY_MS } = require('../../src/main/providers/codex-usage.js');

const profiles = [{ id: 'personal', provider: 'claude' }, { id: 'cx', provider: 'codex' }, { id: 'cx2', provider: 'codex' }];
const START = Date.parse('2026-12-27T12:00:00Z');
const plan = (account, usedPct, over = {}) => ({ account, email: 'a@example.com', updatedAt: new Date(START).toISOString(),
  windows: [{ kind: 'weekly', usedPct, resetsAt: 1799021557, rolled: false }], ...over });
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('a Codex plan answers in the words the plan picker and the phone read, zero included', async () => {
  const both = [{ kind: 'fiveHour', usedPct: 7, resetsAt: 5, rolled: false }, { kind: 'weekly', usedPct: 41, resetsAt: 9, rolled: false }];
  const usage = createCodexUsage({ profiles, now: () => START,
    getPlans: async () => [plan('cx', 0), plan('cx2', 41, { windows: both }), plan(undefined, 5)] });
  const all = await usage({ wait: true });
  assert.deepEqual(Object.keys(all), ['cx', 'cx2'], 'a home that is no plan of this Harbor has no id to show it under');
  assert.deepEqual([all.cx.weeklyPct, all.cx.weeklyResetsAt, all.cx.fiveHourPct, all.cx.unavailable, all.cx.stale],
    [0, 1799021557, null, undefined, undefined]);
  assert.deepEqual([all.cx2.weeklyPct, all.cx2.fiveHourPct, all.cx2.fiveHourResetsAt], [41, 7, 5]);
});

test('the desktop never waits for the read, is told once when numbers change, and reads every five minutes at most', async () => {
  let time = START;
  let used = 10;
  let reads = 0;
  let told = 0;
  const usage = createCodexUsage({ profiles, now: () => time, onChange: () => { told += 1; },
    getPlans: async () => { reads += 1; return [plan('cx', used, { updatedAt: new Date(time).toISOString() })]; } });
  assert.deepEqual(await usage(), {});
  await settle();
  assert.equal((await usage()).cx.weeklyPct, 10);
  assert.deepEqual([reads, told], [1, 1]);
  time += READ_EVERY_MS;
  await usage(); await settle();
  assert.deepEqual([reads, told], [2, 1], 'the same numbers at a later time are no news');
  used = 11; time += READ_EVERY_MS;
  await usage(); await settle();
  assert.deepEqual([reads, told, (await usage()).cx.weeklyPct], [3, 2, 11]);
});

test('a read that fails keeps the last numbers and marks them old; a plan without numbers says why', async () => {
  let time = START;
  let fail = false;
  const usage = createCodexUsage({ profiles, now: () => time, getPlans: async () => {
    if (fail) throw new Error('offline');
    return [plan('cx', 33), plan('cx2', 0, { windows: [], unavailable: true, reason: 'Login token expired' })];
  } });
  await usage({ wait: true });
  fail = true; time += 20 * 60_000;
  const old = await usage({ wait: true });
  assert.deepEqual([old.cx.weeklyPct, old.cx.stale], [33, true]);
  assert.deepEqual([old.cx2.unavailable, old.cx2.reason, old.cx2.stale], [true, 'Login token expired', undefined]);
});

test('without a Codex plan set up nothing is read', async () => {
  const usage = createCodexUsage({ profiles: [profiles[0]], getPlans: () => assert.fail('read') });
  assert.deepEqual(await usage({ wait: true }), {});
});
