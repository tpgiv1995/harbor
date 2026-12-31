'use strict';

// Gemini (Google's Antigravity CLI) in the plans dropdown: the CLI's own `agy -p /usage --output-format json`
// answer, shaped like the measured agy 1.5.14 output (2026-11-23), read only when the CLI is installed, never while
// usage checks are off, and never with a credential in the result.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createPlanUsageProvider, geminiWindows } = require('../../src/main/providers/plan-usage.js');

const NOW = Date.parse('2026-11-23T05:30:00Z');
const USAGE = {
  conversation_id: '', status: 'SUCCESS', response: '', num_turns: 0,
  command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen, Orchestrator (Neon), Gemini 3.8 Flash', buckets: [
      { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.985, reset_time: '2026-11-30T05:16:13Z' },
      { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.947, reset_time: '2026-11-23T10:16:13Z' },
    ] },
    { name: 'Claude and GPT models', buckets: [
      { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
      { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
    ] },
    { name: 'Gemini 4 Argon', buckets: [{ id: 'gemini-argon-wtu-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '2026-11-30T05:33:57Z' }] },
  ] } },
};

function fixture(t, { bin = true, config = true } = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'plan-usage-gemini-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const agy = path.join(root, 'tools', 'agy.exe');
  const agyHome = path.join(root, 'agy-home');
  if (bin) { fs.mkdirSync(path.dirname(agy), { recursive: true }); fs.writeFileSync(agy, ''); }
  if (config) { fs.mkdirSync(path.join(root, '.harbor'), { recursive: true }); fs.writeFileSync(path.join(root, '.harbor', 'gemini.json'), JSON.stringify({ bin: agy, home: agyHome })); }
  return { root, agy, agyHome };
}
const provider = (root, env, runGeminiUsage, more) => createPlanUsageProvider({ home: root, env, now: () => NOW, platform: 'win32', profiles: [], runGeminiUsage,
  usageProvider: { getUsage: async () => ({}) }, ...more });

test('gemini windows come from the Gemini models group only, as 5-hour and weekly used percentages with reset seconds', () => {
  const w = geminiWindows(USAGE);
  assert.deepEqual(w.map((x) => x.kind), ['fiveHour', 'weekly']);
  assert.equal(Math.round(w[0].usedPct * 10) / 10, 5.3);
  assert.equal(Math.round(w[1].usedPct * 10) / 10, 1.5);
  assert.equal(w[0].resetsAt, Date.parse('2026-11-23T10:16:13Z') / 1000);
  assert.equal(w[1].windowMinutes, 10080);
  // A group under another name is known by its models, in the names of 1.5.14 and of 1.6.4.
  for (const neon of ['Gemini 4 Neon', 'Gemini Neon']) {
    const renamed = structuredClone(USAGE);
    Object.assign(renamed.command.data.groups[0], { name: 'Shared', description: `Models within this group: ${neon}, Orchestrator (Neon)` });
    assert.deepEqual(geminiWindows(renamed), w, neon);
  }
  assert.equal(geminiWindows({ command: { data: { groups: [] } } }), null);
  assert.equal(geminiWindows({}), null);
});

test('gemini plan reads the configured CLI in its own home and reports the Gemini row', async (t) => {
  const { root, agy, agyHome } = fixture(t);
  const calls = [];
  const p = provider(root, { HARBOR_NO_USAGE_FETCH: '0' }, async (bin, home) => { calls.push([bin, home]); return { error: null, stdout: JSON.stringify(USAGE) }; });
  const plans = (await p.getPlans()).plans;
  const gemini = plans.find((x) => x.provider === 'gemini');
  assert.deepEqual(calls, [[agy, agyHome]]);
  assert.equal(gemini.label, 'Gemini');
  assert.equal(gemini.unavailable, false);
  assert.equal(gemini.windows.length, 2);
  assert.equal(gemini.reason, null);
  // The one-minute cooldown: a second open inside it does not run the CLI again.
  await p.getPlans();
  assert.equal(calls.length, 1);
});

test('gemini plan: no CLI installed means no row; usage checks off means no CLI run', async (t) => {
  const none = fixture(t, { bin: false });
  let ran = 0;
  const run = async () => { ran++; return { error: null, stdout: JSON.stringify(USAGE) }; };
  assert.equal((await provider(none.root, {}, run).getPlans()).plans.some((x) => x.provider === 'gemini'), false);
  const off = fixture(t);
  const plans = (await provider(off.root, { HARBOR_NO_USAGE_FETCH: '1' }, run).getPlans()).plans;
  const gemini = plans.find((x) => x.provider === 'gemini');
  assert.equal(gemini.unavailable, true);
  assert.match(gemini.reason, /disabled/);
  assert.equal(ran, 0);
});

test('gemini plan: a signed-out, broken or slow CLI gives an honest reason and no windows', async (t) => {
  const cases = [
    [{ error: null, stdout: JSON.stringify({ status: 'ERROR', error: 'authentication required' }) }, /signed out/],
    [{ error: null, stdout: 'not json' }, /no usage windows/],
    [{ error: Object.assign(new Error('timeout'), { killed: true }), stdout: '' }, /timed out after 10 seconds/],
  ];
  for (const [answer, reason] of cases) {
    const { root } = fixture(t);
    const gemini = (await provider(root, {}, async () => answer).getPlans()).plans.find((x) => x.provider === 'gemini');
    assert.equal(gemini.unavailable, true);
    assert.deepEqual(gemini.windows, []);
    assert.match(gemini.reason, reason);
  }
});

test('a plan-usage fixture may carry a gemini plan', async (t) => {
  const { root } = fixture(t, { bin: false, config: false });
  const file = path.join(root, 'fixture.json');
  fs.writeFileSync(file, JSON.stringify({ plans: [{ provider: 'gemini', id: 'gemini:default', label: 'Gemini', windows: [{ kind: 'weekly', usedPct: 2 }] }] }));
  const plans = (await createPlanUsageProvider({ home: root, env: { HARBOR_PLAN_USAGE_FIXTURE: file } }).getPlans()).plans;
  assert.equal(plans[0].provider, 'gemini');
});

test('gemini plan: a session used in the last minutes answers without starting the CLI; a refresh by hand still asks it', async (t) => {
  const { root, agyHome } = fixture(t);
  const context = path.join(root, 'context');
  fs.mkdirSync(context);
  const write = (id, over = {}) => {
    const file = path.join(context, `gemini-${id}.json`);
    fs.writeFileSync(file, JSON.stringify({ provider: 'gemini', home: root, quotaAtMs: NOW - 60_000,
      quota: { 'gemini-5h': { remaining_fraction: 0.6, reset_time: '2026-11-23T10:16:13Z' }, 'gemini-weekly': { remaining_fraction: 0.9, reset_time: '2026-11-30T05:16:13Z' } }, ...over }));
    fs.utimesSync(file, new Date(NOW), new Date(NOW));
  };
  let ran = 0;
  const read = async (options) => (await provider(root, { HARBOR_CONTEXT_DIR: context }, async () => { ran += 1; return { stdout: JSON.stringify(USAGE), error: null }; }).getPlans(options))
    .plans.find((plan) => plan.provider === 'gemini').windows.map((w) => Math.round(w.usedPct));
  write('4f6a8d10-2b3c-4d5e-8f70-000000000001');
  assert.deepEqual(await read(), [40, 10]);
  assert.equal(ran, 0);
  assert.deepEqual(await read({ manual: true }), [5, 2]);
  assert.equal(ran, 1);
  write('4f6a8d10-2b3c-4d5e-8f70-000000000001', { home: agyHome });
  assert.deepEqual(await read(), [5, 2], 'the folder the CLI is asked in is no account');
  // Another account's session, an old one, and one that does not say both windows are no answer.
  write('4f6a8d10-2b3c-4d5e-8f70-000000000001', { home: path.join(root, 'other') });
  assert.deepEqual(await read(), [5, 2]);
  write('4f6a8d10-2b3c-4d5e-8f70-000000000001', { quotaAtMs: NOW - 10 * 60_000 });
  assert.deepEqual(await read(), [5, 2]);
  write('4f6a8d10-2b3c-4d5e-8f70-000000000001', { quota: { 'gemini-5h': { remaining_fraction: 0.6, reset_time: '2026-11-23T10:16:13Z' } } });
  assert.deepEqual(await read(), [5, 2]);
});

test('gemini plan: whatever is newer stands, through a refresh by hand, a reset, and a sign-out', async (t) => {
  const { root } = fixture(t);
  const context = path.join(root, 'context');
  fs.mkdirSync(context);
  const file = path.join(context, 'gemini-4f6a8d10-2b3c-4d5e-8f70-000000000001.json');
  let clock = NOW; let ran = 0; let signedOut = false;
  const line = (quotaAtMs, reset = '2026-11-23T10:16:13Z', left = 0.6) => {
    fs.writeFileSync(file, JSON.stringify({ home: root, quotaAtMs, quota: { 'gemini-5h': { remaining_fraction: left, reset_time: reset }, 'gemini-weekly': { remaining_fraction: 0.9, reset_time: '2026-11-30T05:16:13Z' } } }));
    fs.utimesSync(file, new Date(clock), new Date(clock));
  };
  const plans = provider(root, { HARBOR_CONTEXT_DIR: context }, async () => { ran += 1; return { stdout: JSON.stringify(USAGE), error: null, signedOut }; }, { now: () => clock });
  const plan = async (options) => (await plans.getPlans(options)).plans.find((row) => row.provider === 'gemini');
  const read = async (options) => (await plan(options)).windows.map((w) => Math.round(w.usedPct));
  line(NOW - 60_000);
  assert.deepEqual(await read(), [40, 10]);
  assert.deepEqual(await read({ manual: true }), [5, 2]);
  assert.deepEqual(await read(), [5, 2], 'a refresh by hand is not undone by an older line');
  clock += 5000; line(clock);
  assert.deepEqual(await read(), [40, 10], 'a newer line stands again');
  assert.deepEqual(await read({ manual: true }), [40, 10], 'also when the CLI was asked less than a minute ago');
  line(clock + 60_000, undefined, 0.1);
  assert.deepEqual(await read(), [40, 10], 'a line from the future is none');
  fs.rmSync(file);
  assert.deepEqual(await read(), [40, 10], 'what was read stays when its line is gone');
  // The 5-hour window begins anew: neither the line nor the CLI's answer from before says anything about the new one.
  clock = Date.parse('2026-11-23T10:16:14Z'); line(clock - 5000);
  const before = ran;
  const [five] = (await plan()).windows;
  assert.equal(ran, before + 1, 'the CLI is asked');
  if (five.resetsAt === null) assert.equal(five.usedPct, 0);
  clock += 61_000; line(clock - 1000, '2026-11-23T15:16:13Z'); signedOut = true;
  assert.equal((await plan({ manual: true })).signedOut, true);
  assert.equal((await plan()).signedOut, true, 'an older line does not hide a sign-out');
});

test('gemini plan: a 5-hour window that begins anew does not bring back an older week', async (t) => {
  const { root } = fixture(t);
  const context = path.join(root, 'context');
  fs.mkdirSync(context);
  const reset = Date.parse('2026-11-23T10:16:13Z');
  let clock = reset - 30_000; let ran = 0;
  const body = JSON.parse(JSON.stringify(USAGE));
  const plans = provider(root, { HARBOR_CONTEXT_DIR: context }, async () => { ran += 1; return { stdout: JSON.stringify(body), error: null }; }, { now: () => clock });
  const read = async () => (await plans.getPlans()).plans.find((row) => row.provider === 'gemini').windows.map((w) => Math.round(w.usedPct));
  assert.deepEqual(await read(), [5, 2]);
  clock += 5000;
  const file = path.join(context, 'gemini-4f6a8d10-2b3c-4d5e-8f70-000000000001.json');
  fs.writeFileSync(file, JSON.stringify({ home: root, quotaAtMs: clock, quota: { 'gemini-5h': { remaining_fraction: 0.6, reset_time: '2026-11-23T10:16:13Z' }, 'gemini-weekly': { remaining_fraction: 0.6, reset_time: '2026-11-30T05:16:13Z' } } }));
  fs.utimesSync(file, new Date(clock), new Date(clock));
  assert.deepEqual(await read(), [40, 40]);
  clock = reset + 1000;
  assert.deepEqual(await read(), [0, 40]);
  assert.equal(ran, 1, 'inside the minute the CLI is left alone');
});
