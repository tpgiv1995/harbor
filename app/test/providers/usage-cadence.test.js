'use strict';

// Claude usage reads: failure backoff, a 429's wait, a refused Keychain prompt
// that stays refused until the user refreshes, and a hidden window that asks
// less often. Every provider here gets an injected readFile and an injected
// fetchRemoteUsage (or fetchOauthUsage with an injected credential reader and
// fetchImpl) on a fake clock: nothing reaches the network or the Keychain.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');

const {
  createUsageProvider, fetchOauthUsage, keychainFailure,
  FAILURE_BACKOFF_BASE_MS, FAILURE_BACKOFF_MAX_MS, HIDDEN_STALE_AFTER_MS,
} = require('../../src/main/providers/usage.js');

const START = Date.parse('2026-10-19T12:00:00Z');
const MIN = 60 * 1000;
const enoent = () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };

function okAnswer(clock) {
  return {
    payload: { rate_limits: { five_hour: { used_percentage: 10 }, seven_day: { used_percentage: 5 } } },
    updatedAt: new Date(clock).toISOString(),
  };
}

// One Claude account on a fake clock. `answer(state)` is what the endpoint
// returns; `state.attempts` records the clock at every endpoint ask.
function rig({ answer, activity, files = {} } = {}) {
  const state = { clock: START, attempts: [] };
  const fileMap = new Map(Object.entries(files));
  const provider = createUsageProvider({
    homes: { a: '/fake-home/a' },
    teeDir: '/fake-tee',
    readFile: async (file) => (fileMap.has(file) ? fileMap.get(file) : enoent()),
    now: () => new Date(state.clock),
    activity,
    fetchRemoteUsage: async () => {
      state.attempts.push(state.clock);
      return answer(state);
    },
  });
  return { provider, state };
}

// The desktop app's load: the 60 s usage:update timer plus a focus read,
// i.e. two reads a minute. `everyMs` makes the clock finer when a test needs
// exact retry instants.
async function drive(provider, state, totalMs, { everyMs = MIN, readsPerStep = 2 } = {}) {
  const end = state.clock + totalMs;
  while (state.clock < end) {
    for (let i = 0; i < readsPerStep; i += 1) await provider.getUsage('a');
    state.clock += everyMs;
  }
}

const gaps = (times) => times.slice(1).map((t, i) => (t - times[i]) / 1000);

test('overlapping reads share one in-flight fetch and both get the numbers', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { provider, state } = rig({ answer: async (s) => { await gate; return okAnswer(s.clock); } });
  const first = provider.getUsage('a');
  const second = provider.getUsage('a');
  release();
  const results = await Promise.all([first, second]);
  assert.equal(state.attempts.length, 1);
  for (const r of results) {
    assert.notEqual(r.unavailable, true);
    assert.equal(r.fiveHourPct, 10);
    assert.equal(r.weeklyPct, 5);
  }
});

test('failures back off 60 s doubling to a 15 min cap, and a success resets it', async () => {
  let failing = true;
  const { provider, state } = rig({ answer: (s) => (failing ? { unavailable: true, reason: 'Claude usage request failed: HTTP 500' } : okAnswer(s.clock)) });
  await drive(provider, state, 120 * MIN, { everyMs: 10 * 1000, readsPerStep: 1 });
  assert.deepEqual(gaps(state.attempts), [60, 120, 240, 480, 900, 900, 900, 900, 900, 900]);
  assert.equal(FAILURE_BACKOFF_BASE_MS, 60 * 1000);
  assert.equal(FAILURE_BACKOFF_MAX_MS, 15 * 60 * 1000);
  const failingResult = await provider.getUsage('a');
  assert.equal(failingResult.unavailable, true);
  assert.match(failingResult.reason, /HTTP 500/);

  // Recovery: the next allowed ask succeeds and the cadence is the healthy
  // one again (stale after 3 min), not the 15 min backoff.
  failing = false;
  const before = state.attempts.length;
  await drive(provider, state, 40 * MIN, { everyMs: 10 * 1000, readsPerStep: 1 });
  const after = state.attempts.slice(before - 1);
  assert.ok(after.length >= 3, `expected healthy asks after recovery, got ${after.length - 1}`);
  const healthyGaps = gaps(after).slice(1);
  assert.ok(healthyGaps.every((g) => g <= 200), `healthy gaps ${healthyGaps}`);
  const ok = await provider.getUsage('a');
  assert.equal(ok.unavailable, undefined);
  assert.equal(ok.fiveHourPct, 10);
});

test('a manual refresh skips the backoff but never a 429 wait or the cooldown', async () => {
  let ms = 5 * MIN;
  const { provider, state } = rig({ answer: () => ({ unavailable: true, reason: 'HTTP 429', ...(ms ? { retryAfterMs: ms } : {}) }) });
  await provider.getUsage('a');
  assert.equal(state.attempts.length, 1);
  state.clock += 2 * MIN;
  await provider.getUsage('a', { manual: true });
  assert.equal(state.attempts.length, 1, 'inside the wait a 429 asked for, even a manual refresh waits');
  state.clock += 4 * MIN; // past that wait; from here every ask is a plain failure
  ms = null;
  await provider.getUsage('a', { manual: true });
  assert.equal(state.attempts.length, 2);
  state.clock += 70 * 1000;
  await provider.getUsage('a'); // the second failure in a row: 120 s now
  assert.equal(state.attempts.length, 3);
  state.clock += 70 * 1000;
  await provider.getUsage('a');
  assert.equal(state.attempts.length, 3, 'an automatic read respects the backoff');
  await provider.getUsage('a', { manual: true });
  assert.equal(state.attempts.length, 4, 'a manual one does not');
  state.clock += 20 * 1000;
  await provider.getUsage('a', { manual: true });
  assert.equal(state.attempts.length, 4, 'the 60 s per-account cooldown still holds');
});

test('keychainFailure marks a refused or timed-out prompt, not a missing or unreadable item', () => {
  assert.deepEqual(keychainFailure(Object.assign(new Error('User canceled'), { code: 128 })), { keychainError: 'security exited 128', keychainPrompt: true });
  assert.deepEqual(keychainFailure(Object.assign(new Error('killed'), { killed: true, code: null })), { keychainError: 'the Keychain prompt timed out', keychainPrompt: true });
  assert.deepEqual(keychainFailure(Object.assign(new Error('no item'), { code: 44 })), { keychainError: 'no Claude Code entry in the Keychain' });
  assert.deepEqual(keychainFailure(new SyntaxError('Unexpected token')), { keychainError: 'the Claude Code Keychain entry is not readable JSON' });
});

// The provider driving the real fetchOauthUsage, with an injected credential
// reader standing in for the Keychain and an injected fetchImpl.
function keychainRig({ readItem }) {
  let clock = START;
  const provider = createUsageProvider({
    homes: { a: '/fake-home/a' },
    teeDir: '/fake-tee',
    readFile: async () => enoent(),
    now: () => new Date(clock),
    fetchRemoteUsage: (home) => fetchOauthUsage(home, {
      reportUnavailable: true,
      now: () => new Date(clock),
      readCredentials: async () => {
        try { return JSON.parse(await readItem()); } catch (error) { return keychainFailure(error); }
      },
      fetchImpl: async () => ({ ok: true, json: async () => ({ five_hour: { utilization: 12 }, seven_day: { utilization: 34 } }) }),
    }),
  });
  return { provider, tick: (ms) => { clock += ms; } };
}

test('a refused Keychain prompt is not asked again until the user refreshes, and the row says so', async () => {
  let reads = 0;
  let deny = true;
  const { provider, tick } = keychainRig({
    readItem: async () => {
      reads += 1;
      if (deny) throw Object.assign(new Error('User canceled'), { code: 128 });
      return JSON.stringify({ claudeAiOauth: { accessToken: 'fixture', expiresAt: 9999999999999 } });
    },
  });
  for (let m = 0; m < 180; m += 1) {
    await provider.getUsage('a');
    await provider.getUsage('a');
    tick(MIN);
  }
  assert.equal(reads, 1, 'three hours of timer and focus reads asked the Keychain once');
  const row = await provider.getUsage('a');
  assert.equal(row.unavailable, true);
  assert.match(row.reason, /Keychain/);
  assert.match(row.reason, /refresh the title-bar Plan usage menu/);

  // The user opens the Plan usage menu (and allows the prompt this time).
  deny = false;
  const refreshed = await provider.getUsage('a', { manual: true });
  assert.equal(reads, 2);
  assert.equal(refreshed.unavailable, undefined);
  assert.equal(refreshed.fiveHourPct, 12);
});

test('a timed-out Keychain prompt is sticky too; a missing item only backs off', async () => {
  for (const [error, sticky] of [[Object.assign(new Error('killed'), { killed: true, code: null }), true], [Object.assign(new Error('no item'), { code: 44 }), false]]) {
    let reads = 0;
    const { provider, tick } = keychainRig({ readItem: async () => { reads += 1; throw error; } });
    for (let m = 0; m < 120; m += 1) { await provider.getUsage('a'); tick(MIN); }
    if (sticky) assert.equal(reads, 1, 'timeout: asked once');
    else assert.equal(reads, 11, 'missing item: not sticky, backed off (0, 1, 3, 7, 15, then every 15 min)');
  }
});

test('a hidden window asks every 30 min; a visible one keeps its 3 min, and showing it reads at once', async () => {
  const view = { visible: true };
  const { provider, state } = rig({ answer: (s) => okAnswer(s.clock), activity: () => view });
  await drive(provider, state, 120 * MIN);
  assert.equal(state.attempts.length, 30, 'visible: about every 4 min on the 60 s timer');
  view.visible = false;
  const before = state.attempts.length;
  await drive(provider, state, 120 * MIN);
  assert.equal(HIDDEN_STALE_AFTER_MS, 30 * MIN);
  assert.ok(state.attempts.length - before <= 4, `hidden: ${state.attempts.length - before} asks in two hours`);
  state.clock += 5 * MIN;
  view.visible = true;
  const shown = state.attempts.length;
  await provider.getUsage('a');
  assert.equal(state.attempts.length, shown + 1);
  // A hook that throws counts as visible.
  const broken = rig({ answer: (s) => okAnswer(s.clock) });
  broken.provider.setActivity(() => { throw new Error('boom'); });
  await drive(broken.provider, broken.state, 10 * MIN);
  assert.equal(broken.state.attempts.length, 3);
});

test('a plan that is not signed in, or whose access token lapsed, never backs off', async () => {
  for (const answer of [{ unavailable: true, signedOut: true, reason: 'not signed in' }, { unavailable: true, tokenLapsed: true, reason: 'lapsed' }]) {
    const { provider, state } = rig({ answer: () => answer });
    await drive(provider, state, 30 * MIN, { readsPerStep: 1 });
    assert.equal(state.attempts.length, 30, 'a new sign-in shows within a minute');
  }
});

test('the Plan usage menu passes its refresh through as manual', async (t) => {
  const { createPlanUsageProvider } = require('../../src/main/providers/plan-usage.js');
  const root = fs.mkdtempSync(path.join(realTmpDir(), 'plan-usage-manual-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const seen = [];
  const fetches = [];
  const plans = createPlanUsageProvider({
    home: root,
    env: { HARBOR_E2E: '1' },
    platform: 'linux',
    now: () => START,
    fetchImpl: async (url) => { fetches.push(url); throw new Error('no network in tests'); },
    profiles: [{ id: 'a', provider: 'claude' }],
    usageProvider: {
      getUsage: async (id, opts) => {
        seen.push(opts?.manual);
        return { fiveHourPct: 10, weeklyPct: 5, updatedAt: new Date(START - 10 * MIN).toISOString() };
      },
    },
  });
  await plans.getPlans();
  await plans.getPlans({ manual: true });
  assert.deepEqual(seen, [false, true]);
  assert.deepEqual(fetches, []);
});
