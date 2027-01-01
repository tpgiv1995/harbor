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

test('both launch and Later use the account of the clicked meter, even for a renamed primary', async (t) => {
  const { root } = fixture(t);
  const profiles = ['one', 'two'].map((id, i) => ({ id, provider: 'gemini', configHome: i ? path.join(root, id) : root }));
  const source = provider(root, {}, async () => ({ stdout: JSON.stringify(USAGE) }), { profiles });
  const rows = (await source.getPlans()).plans.filter(p => p.provider === 'gemini');
  assert.deepEqual(rows.map(p => p.account), ['one', 'two']);
  const { planRowFor } = require('../../src/renderer/folder-summary.cjs');
  assert.equal(planRowFor(rows, 'gemini', profiles[1]), rows[1]);
  assert.equal(planRowFor(rows, 'gemini', { id: 'removed' }), null);
  const { resolveNewSessionDefaults } = require('../../src/renderer/new-session-defaults.cjs');
  for (const account of [null, 'removed']) {
    assert.ok(resolveNewSessionDefaults({ request: { provider: 'gemini', exactPlan: true, account },
      options: { providers: { gemini: { profiles } } } }).unavailable);
  }
});

test('rail and phone use the same profile projection and share reads with Plans', async (t) => {
  const { root } = fixture(t);
  const profiles = [{ id: 'blue', provider: 'gemini', configHome: root }];
  let calls = 0;
  const source = provider(root, {}, async () => { calls++; return { stdout: JSON.stringify(USAGE) }; }, { profiles });
  const { createCodexUsage } = require('../../src/main/providers/codex-usage.js');
  const usage = createCodexUsage({ profiles, getGeminiPlans: source.getGeminiPlans, now: () => NOW });
  const [phone] = await Promise.all([usage({ wait: true }), source.getPlans()]);
  assert.equal(phone.blue?.provider, 'gemini');
  assert.equal(Math.round(phone.blue.fiveHourPct), 5);
  assert.deepEqual(await usage(), phone);
  assert.equal(calls, 1);
});

test('two sessions supply different fresh windows and an old week cannot borrow a fresh timestamp', async (t) => {
  const { root } = fixture(t);
  const dir = path.join(root, 'context');
  fs.mkdirSync(dir);
  const write = (i, kind, left, at) => {
    const file = path.join(dir, 'gemini-4f6a8d10-2b3c-4d5e-8f70-00000000000' + i + '.json');
    fs.writeFileSync(file, JSON.stringify({ home: root, writtenAtMs: NOW, quotaAtMs: at,
      quota: { [kind]: { remaining_fraction: left, reset_time: '2026-11-30T05:16:13Z' } } }));
    fs.utimesSync(file, new Date(NOW), new Date(NOW));
  };
  let calls = 0, clock = NOW;
  const source = provider(root, { HARBOR_CONTEXT_DIR: dir }, async () => { calls++; return { stdout: '' }; }, { now: () => clock });
  write(1, 'gemini-weekly', 0.5, NOW - 175000);
  write(2, 'gemini-5h', 0.25, NOW);
  const read = async () => (await source.getGeminiPlans())[0].windows.map(w => w.usedPct);
  assert.deepEqual(await read(), [75, 50]);
  assert.equal(calls, 0);
  clock += 10000;
  assert.deepEqual(await read(), [75]);
});

test('the selected partner pool, tier and estimated session cost reach the plan and meter', async (t) => {
  const { root } = fixture(t);
  const dir = path.join(root, 'context');
  fs.mkdirSync(dir);
  const id = '4f6a8d10-2b3c-4d5e-8f70-000000000001';
  const { buildTeeRecord } = require('../../src/main/providers/gemini-status-tee.cjs');
  const record = buildTeeRecord({ conversation_id: id, plan_tier: 'Pro', cost: { total_usd: 1.25 },
    model: { quota_bucket: '3p-weekly' }, quota: { 'gemini-weekly': { remaining_fraction: 1 },
      '3p-5h': { disabled: true, remaining_fraction: 0 }, '3p-weekly': { remaining_fraction: 0.25, reset_time: '2026-11-30T05:16:13Z' } } },
    { home: root, now: NOW });
  const file = path.join(dir, 'gemini-' + id + '.json');
  fs.writeFileSync(file, JSON.stringify(record));
  fs.utimesSync(file, new Date(NOW), new Date(NOW));
  const [row] = await provider(root, { HARBOR_CONTEXT_DIR: dir }, async () => ({ stdout: '' })).getGeminiPlans();
  assert.deepEqual([row.planType, row.cost, row.pool, row.windows.map(w => w.usedPct)], ['Pro', 1.25, '3p', [75]]);
});

test('expired and structured CLI authentication failures give sign-in recovery', async (t) => {
  const { root } = fixture(t);
  for (const failure of [{ stdout: 'AGY_ERROR: {\"code\":401}' }, { stderr: 'AGY_ERROR: {"status":"UNAUTHENTICATED"}' }, { stdout: '{"error":{"message":"Token expired"}}' }]) {
    const [row] = await provider(root, {}, async () => failure).getGeminiPlans();
    assert.equal(row.signedOut, true);
    assert.match(row.reason, /sign in/i);
  }
});

test('a menu refresh updates the rail immediately and a disabled CLI window clears its previous figure', async t => {
  const { root } = fixture(t);
  const profiles = [{ id: 'sky', provider: 'gemini', configHome: root }];
  let clock = NOW;
  const body = structuredClone(USAGE);
  const source = provider(root, {}, async () => ({ stdout: JSON.stringify(body) }), {
    profiles, now: () => clock, onGeminiPlans: plans => meter.updateGemini(plans),
  });
  const { createCodexUsage } = require('../../src/main/providers/codex-usage.js');
  const meter = createCodexUsage({ profiles, getGeminiPlans: source.getGeminiPlans, now: () => clock });
  assert.equal(Math.round((await meter({ wait: true })).sky.fiveHourPct), 5);
  body.command.data.groups[0].buckets[1].disabled = true;
  clock += 61000;
  await source.getPlans({ manual: true });
  assert.equal((await meter()).sky.fiveHourPct, null);
  assert.equal(Math.round((await meter()).sky.weeklyPct), 2);
});

test('two open windows on one account show their own pool and cost on selection', async t => {
  const { root } = fixture(t);
  const dir = path.join(root, 'context');
  fs.mkdirSync(dir);
  const ids = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
  const reset_time = '2026-11-30T05:16:13Z';
  for (const [index, id] of ids.entries()) {
    const file = path.join(dir, 'gemini-' + id + '.json');
    fs.writeFileSync(file, JSON.stringify({ home: root, quotaAtMs: NOW, writtenAtMs: NOW - index,
      quotaBucket: index ? '3p-weekly' : 'gemini-weekly', cost: index + 1,
      quota: { 'gemini-weekly': { remaining_fraction: 0.75, reset_time }, '3p-weekly': { remaining_fraction: 0.25, reset_time } } }));
    fs.utimesSync(file, new Date(NOW), new Date(NOW));
  }
  const profiles = [{ provider: 'gemini', id: 'sky', configHome: root }];
  const source = provider(root, { HARBOR_CONTEXT_DIR: dir }, async () => ({ stdout: '' }), { profiles });
  const { createCodexUsage } = require('../../src/main/providers/codex-usage.js');
  const { sessionUsage } = require('../../src/renderer/folder-summary.cjs');
  const meter = createCodexUsage({ profiles, getGeminiPlans: source.getGeminiPlans, now: () => NOW });
  const { sky } = await meter({ wait: true });
  const [plan] = await source.getGeminiPlans();
  for (const [index, id] of ids.entries()) {
    const reading = sessionUsage(sky, id);
    assert.deepEqual([reading.weeklyPct, reading.cost], [index ? 75 : 25, index + 1]);
    assert.equal(sessionUsage(plan, id).windows[0].usedPct, reading.weeklyPct);
  }
});

test('the rail\'s refresh starts agy once in 30 minutes at most, and keeps what it knew with its own time', async (t) => {
  const { root } = fixture(t);
  let ran = 0;
  let time = NOW;
  const plans = provider(root, { HARBOR_CONTEXT_DIR: path.join(root, 'context') }, async () => { ran += 1; return { stdout: JSON.stringify(USAGE), error: null }; }, { now: () => time });
  const quiet = async () => (await plans.getGeminiPlans({ quiet: true }))[0];
  const first = await quiet();
  assert.deepEqual([ran, first.unavailable, first.updatedAt], [1, false, new Date(NOW).toISOString()]);
  for (let minute = 1; minute < 30; minute += 1) { time = NOW + minute * 60_000; await quiet(); }
  const later = await quiet();
  assert.deepEqual([ran, later.windows.map((w) => Math.round(w.usedPct)), later.updatedAt], [1, [5, 2], first.updatedAt]);
  time = NOW + 30 * 60_000;
  await quiet();
  assert.equal(ran, 2);
  time += 2 * 60_000;
  await plans.getGeminiPlans();
  assert.equal(ran, 2, 'a menu that is opened uses a reading of the last three minutes');
  time += 2 * 60_000;
  await plans.getGeminiPlans();
  assert.equal(ran, 3, 'and otherwise asks now');
});

test('an idle session keeps only its own pool and cost, even on the first read', async t => {
  const { root } = fixture(t);
  const dir = path.join(root, 'context');
  fs.mkdirSync(dir);
  const idle = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const busy = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const write = (id, pool, cost, time, quota) => {
    const file = path.join(dir, 'gemini-' + id + '.json');
    fs.writeFileSync(file, JSON.stringify({ home: root, quotaAtMs: time, writtenAtMs: time, quotaBucket: pool + '-weekly', cost, quota }));
    fs.utimesSync(file, new Date(time), new Date(time));
  };
  const bucket = remaining_fraction => ({ remaining_fraction, reset_time: '2026-11-30T05:16:13Z' });
  let reads = 0;
  const io = { ...fs.promises, readFile(file, ...args) {
    if (String(file).includes(idle)) reads++;
    return fs.promises.readFile(file, ...args);
  } };
  write(idle, 'gemini', 1, NOW - 181000, { 'gemini-weekly': bucket(0) });
  write(busy, '3p', 2, NOW, { 'gemini-weekly': bucket(0.75), '3p-weekly': bucket(0.25) });
  let now = NOW;
  const profiles = [{ provider: 'gemini', id: 'sky', configHome: root }];
  const source = provider(root, { HARBOR_CONTEXT_DIR: dir }, async () => ({ stdout: '' }), { profiles, io, now: () => now });
  const { createCodexUsage } = require('../../src/main/providers/codex-usage.js');
  const { sessionUsage } = require('../../src/renderer/folder-summary.cjs');
  const meter = createCodexUsage({ profiles, getGeminiPlans: source.getGeminiPlans, now: () => NOW });
  const { sky } = await meter({ wait: true });
  const mine = sessionUsage(sky, idle);
  assert.deepEqual([mine.pool, mine.cost, mine.weeklyPct], ['gemini', 1, 25]);
  const [plan] = await source.getGeminiPlans();
  assert.equal(sessionUsage(plan, idle).windows[0].usedPct, 25);
  for (const data of [sky, plan]) {
    const missing = sessionUsage(data, 'unknown');
    assert.ok(missing.cost == null && missing.pool == null && missing.weeklyPct == null && !missing.windows?.length);
    assert.equal(sessionUsage(data, busy).cost, 2);
  }
  assert.equal(reads, 1, 'unchanged idle record is not read again');
  now += 181000;
  const [quiet] = await source.getGeminiPlans({ quiet: true });
  assert.deepEqual(sessionUsage(quiet, idle).windows, [], 'no stale pool reading on the rail');
  fs.unlinkSync(path.join(dir, 'gemini-' + idle + '.json'));
  assert.equal(sessionUsage((await source.getGeminiPlans())[0], idle).cost, null);
});
