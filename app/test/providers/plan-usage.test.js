'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createPlanUsageProvider, discoverCodexHomes, windowsFromLimits, readRolloutSample,
  jwtClaims, resetCredits, cursorWindow, codexHomeLabel, TAIL_BYTES } = require('../../src/main/providers/plan-usage.js');

const NOW = Date.parse('2026-10-01T12:00:00Z');
const io = fs.promises;
const jwt = (claims) => `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.synthetic`;
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'plan-usage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, value) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value)); };
  return { root, put };
}
const event = (limits, time = NOW - 60000) => JSON.stringify({ type: 'event_msg', timestamp: new Date(time).toISOString(), payload: { type: 'token_count', rate_limits: limits } });
const limits = { limit_id: 'codex', plan_type: 'example-plan', primary: { used_percent: 53, window_minutes: 10080, resets_at: NOW / 1000 + 600 }, secondary: null };

test('plan-usage discovers both home suffixes, env and configured homes, ignores missing and empty dirs, deduplicates', async (t) => {
  const { root, put } = fixture(t);
  for (const dir of ['.codex', '.codex-extra', 'custom', '.codex-empty', '.codexBad']) fs.mkdirSync(path.join(root, dir));
  put('.codex/auth.json', {}); put('.codex-extra/sessions/.keep', ''); put('custom/auth.json', {});
  const homes = await discoverCodexHomes({ io, home: root, env: { CODEX_HOME: path.join(root, 'custom') },
    profiles: [{ provider: 'codex', configHome: path.join(root, '.codex') }, { provider: 'codex', configHome: path.join(root, 'missing') }], platform: process.platform });
  assert.deepEqual(homes.map((p) => path.basename(p)).sort(), ['.codex', '.codex-extra', 'custom']);
});

test('plan-usage names a codex home from its folder; a one- or two-letter suffix is drawn in capitals', () => {
  assert.equal(codexHomeLabel('C:\\Users\\me\\.codex'), 'Default');
  assert.equal(codexHomeLabel('C:\\Users\\me\\.codex-studio'), 'Studio');
  assert.equal(codexHomeLabel('C:\\Users\\me\\.codex-pro'), 'Pro');
  assert.equal(codexHomeLabel('C:\\Users\\me\\.codex-iv'), 'IV');
  assert.equal(codexHomeLabel('/home/me/.codex-x'), 'X');
});

test('plan-usage classifies windows by minutes, including weekly primary and expired secondary', () => {
  const windows = windowsFromLimits({ ...limits, secondary: { used_percent: 99, window_minutes: 300, resets_at: NOW / 1000 - 1 } }, NOW);
  assert.deepEqual(windows.map((w) => [w.kind, w.usedPct, w.resetsAt, w.rolled]), [['fiveHour', 0, null, true], ['weekly', 53, NOW / 1000 + 600, false]]);
  const endpoint = windowsFromLimits({ primary_window: { used_percent: 15, limit_window_seconds: 604800, reset_at: NOW / 1000 + 600 } }, NOW, true);
  assert.equal(endpoint[0].kind, 'weekly');
  assert.equal(windowsFromLimits({ primary: { used_percent: 8, window_minutes: 60 } }, NOW)[0].kind, 'other');
});

test('plan-usage reads a bounded tail of a large rollout and uses the event timestamp', async (t) => {
  const { root, put } = fixture(t);
  put('sessions/2026/10/01/rollout-a.jsonl', `${JSON.stringify({ payload: 'x'.repeat(2 * TAIL_BYTES) })}\n${event(limits)}\n`);
  let readBytes = 0; let position = 0; let closed = false;
  const counted = { ...io, open: async (...args) => { const h = await io.open(...args); return {
    stat: () => h.stat(), close: async () => { closed = true; await h.close(); },
    read: async (buffer, offset, length, pos) => { readBytes += length; position = pos; return h.read(buffer, offset, length, pos); },
  }; } };
  const sample = await readRolloutSample(root, counted, NOW);
  assert.equal(sample.windows[0].usedPct, 53); assert.equal(sample.updatedAt, new Date(NOW - 60000).toISOString());
  assert.equal(readBytes, TAIL_BYTES); assert.ok(position > 0); assert.equal(closed, true);
});

test('plan-usage compares event times across rollouts, ignores other meters and malformed tails', async (t) => {
  const { root, put } = fixture(t);
  put('sessions/2026/09/01/rollout-old.jsonl', `${event({ ...limits, primary: { ...limits.primary, used_percent: 75 } })}\n`);
  put('sessions/2026/10/01/rollout-new.jsonl', `${event(limits, NOW - 300000)}\n${event({ ...limits, limit_id: 'code-review' }, NOW)}\n{incomplete`);
  assert.equal((await readRolloutSample(root, io, NOW)).windows[0].usedPct, 75);
});

test('plan-usage reuses Claude provider, keeps unavailable profiles and exposes no JWT or account id', async (t) => {
  const { root, put } = fixture(t); const calls = [];
  const token = jwt({ email: 'user@example.com' });
  put('.codex/auth.json', { tokens: { id_token: token, access_token: 'synthetic-secret', account_id: 'synthetic-id' } });
  put('.codex/sessions/2026/10/01/rollout-a.jsonl', event(limits));
  const provider = createPlanUsageProvider({ home: root, env: { HARBOR_E2E: '1' }, io, now: () => NOW,
    profiles: [{ id: 'a', label: 'Example', provider: 'claude' }, { id: 'b', provider: 'claude' }],
    usageProvider: { getUsage: async (id) => { calls.push(id); return id === 'a' ? { fiveHourPct: 42, weeklyPct: 64, weeklyResetsAt: NOW / 1000 + 1000, updatedAt: new Date(NOW).toISOString() } : { unavailable: true, reason: 'No sample' }; } } });
  const result = await provider.getPlans(); assert.deepEqual(calls, ['a', 'b']);
  assert.equal(result.plans[0].windows[0].usedPct, 42); assert.equal(result.plans[1].reason, 'No sample');
  assert.equal(result.plans.find((p) => p.provider === 'codex').email, 'user@example.com');
  assert.equal(result.plans.find((p) => p.provider === 'cursor').unavailable, true);
  const serialized = JSON.stringify(result);
  for (const secret of [token, 'synthetic-secret', 'synthetic-id']) assert.ok(!serialized.includes(secret));
  assert.deepEqual(jwtClaims('malformed'), {});
  assert.deepEqual(jwtClaims(jwt(null)), {});
  assert.deepEqual(jwtClaims(jwt([])), {});
});

test('plan-usage reset count is authoritative, expiry only considers available future credits', () => {
  assert.deepEqual(resetCredits({ available_count: 2, credits: [
    { status: 'used', expires_at: new Date(NOW + 1000).toISOString() },
    { status: 'available', expires_at: new Date(NOW + 60000).toISOString() },
    { status: 'available', expires_at: new Date(NOW + 120000).toISOString() },
  ] }, NOW), { available: 2, nextExpiresAt: NOW / 1000 + 60 });
  assert.equal(resetCredits({}, NOW), null);
  assert.deepEqual(resetCredits({ available_count: 0 }, NOW), { available: 0, nextExpiresAt: null });
});

test('plan-usage Cursor meters included usage in cents and respects the reported percentage', () => {
  const w = cursorWindow({ billingCycleEnd: String(NOW + 86400000), planUsage: { includedSpend: 500, limit: 2000, totalPercentUsed: 30 } });
  assert.equal(w.usedPct, 30); assert.equal(w.used, 5); assert.equal(w.limit, 20); assert.equal(w.resetsAt, (NOW + 86400000) / 1000);
  assert.equal(cursorWindow({ planUsage: { includedSpend: 500, limit: 2000 } }).usedPct, 25);
  assert.equal(cursorWindow({}), null); assert.equal(cursorWindow({ planUsage: { limit: 0 } }), null);
});

test('plan-usage fixture fails closed and never reads homes', async (t) => {
  const { root, put } = fixture(t); put('fixture.json', { generatedAt: new Date(NOW).toISOString(), plans: [] });
  const provider = createPlanUsageProvider({ home: root, env: { HARBOR_PLAN_USAGE_FIXTURE: path.join(root, 'fixture.json') },
    io: { readFile: io.readFile, readdir: () => { throw Error('Must not discover'); } } });
  assert.deepEqual((await provider.getPlans()).plans, []);
  put('fixture.json', '{invalid'); await assert.rejects(provider.getPlans(), /fixture is unreadable or invalid/);
});

test('plan-usage coalesces concurrent reads', async (t) => {
  const { root } = fixture(t); let calls = 0;
  const provider = createPlanUsageProvider({ home: root, env: { HARBOR_E2E: '1' }, now: () => NOW,
    profiles: [{ id: 'a', provider: 'claude' }], usageProvider: { getUsage: async () => { calls++; return {}; } } });
  await Promise.all([provider.getPlans(), provider.getPlans()]); assert.equal(calls, 1);
});

test('plan-usage reads independent Claude accounts together and marks missing freshness', async (t) => {
  const { root } = fixture(t); const started = []; const releases = [];
  const provider = createPlanUsageProvider({ home: root, env: { HARBOR_E2E: '1' }, now: () => NOW,
    profiles: ['a', 'b', 'c'].map((id) => ({ id, provider: 'claude' })),
    usageProvider: { getUsage: (id) => { started.push(id); return new Promise((resolve) => releases.push(resolve)); } } });
  const result = provider.getPlans();
  assert.deepEqual(started, ['a', 'b', 'c'], 'all calls start before any completes');
  releases.forEach((resolve) => resolve({ fiveHourPct: 42, updatedAt: null }));
  const plan = (await result).plans[0];
  assert.equal(plan.stale, true); assert.equal(plan.reason, 'Usage sample has no timestamp.');
});

test('plan-usage never samples a sessions store that two Codex homes share', async (t) => {
  const { root, put } = fixture(t);
  put('.codex/auth.json', { tokens: { id_token: jwt({ email: 'one@example.com' }) } });
  put('.codex/sessions/2026/10/01/rollout-a.jsonl', event(limits));
  put('.codex-work/auth.json', { tokens: { id_token: jwt({ email: 'two@example.com' }) } });
  fs.symlinkSync(path.join(root, '.codex/sessions'), path.join(root, '.codex-work/sessions'));
  put('.codex-solo/auth.json', { tokens: { id_token: jwt({ email: 'solo@example.com' }) } });
  put('.codex-solo/sessions/2026/10/01/rollout-b.jsonl', event(limits));
  const provider = createPlanUsageProvider({ home: root, env: { HARBOR_E2E: '1' }, io, now: () => NOW,
    usageProvider: { getUsage: async () => ({ unavailable: true }) } });
  const codex = (await provider.getPlans()).plans.filter((p) => p.provider === 'codex');
  const byEmail = Object.fromEntries(codex.map((p) => [p.email, p]));
  // Both sharers skip the mixed store, so neither shows the other account's numbers.
  for (const email of ['one@example.com', 'two@example.com']) {
    assert.equal(byEmail[email].source, null, `${email} must not read the shared store`);
    assert.deepEqual(byEmail[email].windows, []);
  }
  // A home with its own store still samples it.
  assert.equal(byEmail['solo@example.com'].source, 'rollout');
  assert.equal(byEmail['solo@example.com'].windows[0].usedPct, 53);
});

// 2026-12-19: a Claude plan's login end reaches the title-bar plans menu
// through the same signedOut / signInNotice fields Cursor's sign-in uses.
test('plan-usage: an ended Claude login is signed out with no numbers; one ending within three days keeps them and warns', async (t) => {
  const { root } = fixture(t);
  const samples = {
    ended: { fiveHourPct: 0, weeklyPct: 98, updatedAt: new Date(NOW).toISOString(), login: { endsAt: NOW - 3600e3, ended: true, endedReason: 'time_limit' } },
    ending: { fiveHourPct: 12, weeklyPct: 25, updatedAt: new Date(NOW).toISOString(), login: { endsAt: NOW + 4 * 3600e3, ended: false } },
    fine: { fiveHourPct: 1, weeklyPct: 2, updatedAt: new Date(NOW).toISOString(), login: { endsAt: NOW + 20 * 86400e3, ended: false } },
    none: { fiveHourPct: 1, weeklyPct: 2, updatedAt: new Date(NOW).toISOString() },
  };
  const provider = createPlanUsageProvider({ home: root, env: { HARBOR_E2E: '1' }, io, now: () => NOW,
    profiles: Object.keys(samples).map((id) => ({ id, provider: 'claude' })),
    usageProvider: { getUsage: async (id) => samples[id] } });
  const plans = Object.fromEntries((await provider.getPlans()).plans.filter((p) => p.provider === 'claude').map((p) => [p.id, p]));
  assert.equal(plans.ended.signedOut, true);
  assert.equal(plans.ended.unavailable, true);
  assert.deepEqual(plans.ended.windows, []);
  assert.match(plans.ended.reason, /^Signed out: this plan's login ended on /);
  assert.equal(plans.ending.signedOut, undefined);
  assert.equal(plans.ending.windows.length, 2);
  assert.match(plans.ending.signInNotice, /^Login ends .* \(in 4h\)\./);
  assert.equal(plans.fine.signInNotice, undefined);
  assert.equal(plans.fine.signInExpiresAt, NOW + 20 * 86400e3);
  for (const key of ['signedOut', 'signInNotice', 'signInExpiresAt']) assert.equal(Object.hasOwn(plans.none, key), false, `a plan with no login gained ${key}`);
});

test('a Claude plan read with a Keychain login on another plan says so on its row', async (t) => {
  const { root } = fixture(t);
  const note = "Plan mismatch: the Keychain login is on the max plan but this home's .claude.json says team";
  const provider = createPlanUsageProvider({ home: root, env: { HARBOR_E2E: '1' }, io, now: () => NOW,
    profiles: [{ id: 'a', label: 'Team', provider: 'claude' }],
    usageProvider: { getUsage: async () => ({ fiveHourPct: 17, weeklyPct: 12, updatedAt: new Date(NOW).toISOString(), planMismatch: { keychain: 'max', home: 'team' }, planMismatchNote: note }) } });
  const claude = (await provider.getPlans()).plans.find((p) => p.provider === 'claude');
  assert.equal(claude.signInNotice, note);
  assert.equal(claude.unavailable, false);
});

function meterFixture(t, time = NOW, livePanes = () => []) {
  const { root, put } = fixture(t);
  const logs = [], stats = [], opened = [];
  const counted = {
    ...io,
    stat(file, ...args) {
      if (file.endsWith('.jsonl')) stats.push(file);
      return io.stat(file, ...args);
    },
    open(file, ...args) { opened.push(file); return io.open(file, ...args); },
  };
  function write(name, pct, age, hint = false) {
    const relative = '.codex/' + name;
    const file = path.join(root, relative);
    put(relative, event({ ...limits, primary: { ...limits.primary, used_percent: pct } }, time - age));
    const at = new Date(time - age);
    fs.utimesSync(file, at, at);
    if (hint) logs.push({ file, mtimeMs: at.getTime() });
    return file;
  }
  const provider = createPlanUsageProvider({ home: root, env: { HARBOR_NO_USAGE_FETCH: '1' },
    io: counted, now: () => time, codexLogs: () => logs, livePanes });
  return { root, provider, stats, opened, write, logs, counted, advance(ms) { time += ms; } };
}

test('Team, rail and menu share one read of the newest eight, including a resumed old log', async t => {
  const f = meterFixture(t);
  for (let i = 0; i < 200; i++) f.write('sessions/2025/01/01/rollout-' + i + '.jsonl', 3, 86400000);
  const expected = [];
  for (let i = 0; i < 8; i++) {
    expected.push(f.write('sessions/2026/10/01/rollout-' + i + '.jsonl', 10 + i, 30000 + 1000 * i, true));
  }
  f.write('sessions/2026/10/01/rollout-stale.jsonl', 2, 700000);
  f.write('sessions/2026/10/01/rollout-packed.jsonl.zst', 99, 1, true);
  f.write('archived_sessions/rollout-archive.jsonl', 98, 2, true);
  f.write('sessions/2026/10/01/other.jsonl', 97, 3, true);
  expected.unshift(f.write('sessions/2025/01/01/rollout-resumed.jsonl', 76, 5000, true));
  const oracle = await readRolloutSample(path.join(f.root, '.codex'), io, NOW);
  const [a, b, all] = await Promise.all([f.provider.getCodexPlans(), f.provider.getCodexPlans(), f.provider.getPlans()]);
  const menu = all.plans.find(p => p.provider === 'codex');
  const { home, ...rail } = a[0];
  assert.equal(home, path.join(f.root, '.codex'));
  assert.deepEqual(a, b);
  assert.deepEqual(rail, menu);
  assert.deepEqual(menu.windows, oracle.windows);
  assert.equal(menu.windows[0].usedPct, 76);
  assert.deepEqual([f.stats.length, f.opened.length], [10, 8]);
  assert.deepEqual(f.opened, expected.slice(0, 8));
});

test('offline fallback walks once per fifteen minutes and the original windows age between walks', async t => {
  const f = meterFixture(t);
  f.write('sessions/2025/01/01/rollout-old.jsonl', 45, 800000);
  const read = async () => (await f.provider.getCodexPlans())[0];
  const first = await read();
  assert.equal(first.stale, true);
  assert.equal(first.windows[0].usedPct, 45);
  assert.match(first.reason, /disabled/);
  f.advance(700000);
  const held = await read();
  assert.equal(held.updatedAt, first.updatedAt);
  assert.equal(held.windows[0].rolled, true);
  assert.equal(f.stats.length, 1);
  f.advance(200000);
  await read();
  assert.equal(f.stats.length, 2);
});

test('a refresh just after local midnight also checks the day before yesterday', async t => {
  const f = meterFixture(t, new Date(2026, 9, 1, 0, 3).getTime());
  f.write('sessions/2026/09/29/rollout-old.jsonl', 87, 20000);
  f.write('sessions/2026/09/30/rollout-other.jsonl', 19, 610000);
  f.write('sessions/2026/09/28/rollout-older.jsonl', 20, 900000);
  const [plan] = await f.provider.getCodexPlans();
  assert.equal(plan.windows[0].usedPct, 87);
  assert.equal(f.opened.length, 2);
  assert.equal(f.stats.length, 2);
});

test('each home contributes its eight newest eligible rail paths plus live logs, with no age cutoff', async t => {
  const f = meterFixture(t, NOW, () => [{ agent_session: 'open' }]);
  const held = [];
  for (let i = 0; i < 10; i++) {
    const file = f.write('sessions/2025/02/01/rollout-' + i + '.jsonl', 20 + i, (10 - i) * 1000);
    held.push(file);
    f.logs.push({ file, mtimeMs: NOW - 86400000 - i * 1000, sessionId: i === 9 ? 'open' : String(i) });
  }
  // More recent entries from another home or an ineligible store take no slots here.
  f.write('archived_sessions/rollout-archive.jsonl', 99, 100, true);
  f.write('sessions/2025/02/01/rollout-packed.jsonl.zst', 98, 100, true);
  const other = path.join(f.root, '.codex-second', 'sessions', '2025', '02', '01', 'rollout-other.jsonl');
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.writeFileSync(other, event(limits));
  f.logs.push({ file: other, mtimeMs: NOW - 1234567 });
  const plans = await f.provider.getCodexPlans();
  const planFor = name => plans.find(p => path.basename(p.home) === name);
  assert.equal(planFor('.codex').windows[0].usedPct, 29);
  assert.equal(planFor('.codex-second').windows[0].usedPct, 53);
  assert.deepEqual(f.stats.slice().sort(), [...held.slice(0, 8), held[9], other].sort());
  assert.deepEqual(f.opened.filter(file => file !== other), [held[9], ...held.slice(1, 8).reverse()]);
  await f.provider.getCodexPlans();
  assert.equal(f.opened.length, 9);
});

test('a cached tail survives falling below eighth place only while it remains a candidate', async t => {
  const f = meterFixture(t);
  const first = f.write('sessions/2025/08/20/rollout-first.jsonl', 21, 60000, true);
  const read = () => f.provider.getCodexPlans();
  await read();
  const others = Array.from({ length: 8 }, (_, i) =>
    f.write('sessions/2026/10/01/rollout-' + i + '.jsonl', 50, 1000 + i * 100));
  await read();
  fs.unlinkSync(others[0]);
  await read();
  assert.equal(f.opened.filter(file => file === first).length, 1);
  const hint = f.logs.pop();
  await read();
  f.logs.push(hint);
  await read();
  assert.equal(f.opened.filter(file => file === first).length, 2);
});

test('replacement at equal size and time and a short read both require a new tail', async t => {
  const f = meterFixture(t);
  const file = f.write('sessions/2026/10/01/rollout-original.jsonl', 24, 2000);
  const read = async () => (await f.provider.getCodexPlans())[0].windows[0].usedPct;
  assert.equal(await read(), 24);
  const replacement = f.write('replacement', 38, 2000);
  fs.renameSync(replacement, file);
  assert.equal(await read(), 38);
  fs.appendFileSync(file, '\n' + event({ ...limits, primary: { ...limits.primary, used_percent: 71 } }, NOW));
  const open = f.counted.open;
  f.counted.open = async (...args) => {
    const handle = await open(...args);
    const readPart = handle.read.bind(handle);
    handle.read = (buf, offset, size, pos) => readPart(buf, offset, size - 8, pos);
    return handle;
  };
  await f.provider.getCodexPlans();
  const attempts = f.opened.length;
  f.counted.open = open;
  assert.equal(await read(), 71);
  assert.equal(await read(), 71);
  assert.equal(f.opened.length - attempts, 1);
});

test('a successful retry in the full walk keeps the candidate until sign-in changes', async t => {
  const f = meterFixture(t);
  f.write('sessions/2026/10/01/rollout-retry.jsonl', 22, 1000);
  const open = f.counted.open;
  let attempts = 0;
  f.counted.open = async (...args) => {
    if (++attempts === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return open(...args);
  };
  const read = async () => (await f.provider.getCodexPlans())[0].windows[0].usedPct;
  assert.equal(await read(), 22);
  assert.equal(attempts, 2);
  assert.equal(await read(), 22);
  assert.equal(attempts, 2);
  fs.writeFileSync(path.join(f.root, '.codex', 'auth.json'), JSON.stringify({ tokens: { account_id: 'second' } }));
  assert.equal(await read(), 22);
  assert.equal(attempts, 3);
});

test('offline discovery can find an unreported resume without reopening the stale tail', async t => {
  const f = meterFixture(t);
  f.write('sessions/2026/10/01/rollout-stale.jsonl', 15, 240000);
  f.write('sessions/2025/07/01/rollout-silent.jsonl', 69, 60000);
  const [plan] = await f.provider.getCodexPlans();
  assert.equal(plan.windows[0].usedPct, 69);
  assert.equal(plan.stale, false);
  assert.equal(plan.reason, null);
  assert.equal(f.opened.length, 2);
});

test('a newly shared sessions store cannot serve a retained fallback', async t => {
  const f = meterFixture(t);
  f.write('sessions/2025/01/01/rollout-private.jsonl', 67, 800000);
  assert.equal((await f.provider.getCodexPlans())[0].windows[0].usedPct, 67);
  const second = path.join(f.root, '.codex-second');
  fs.mkdirSync(second);
  fs.symlinkSync(path.join(f.root, '.codex', 'sessions'), path.join(second, 'sessions'), 'junction');
  const both = await f.provider.getCodexPlans();
  assert.deepEqual(both.map(p => p.windows), [[], []]);
  assert.equal(f.opened.length, 1);
});

test('a live resume can beat a still-fresh sample before the rail hears the write', async t => {
  const f = meterFixture(t, NOW, () => [{ agent_session: { value: 'open' } }]);
  f.write('sessions/2026/10/01/rollout-current.jsonl', 31, 90000);
  const file = f.write('sessions/2025/08/20/rollout-resumed.jsonl', 62, 5000);
  f.logs.push({ file, sessionId: 'open', mtimeMs: NOW - 86400000 });
  const [plan] = await f.provider.getCodexPlans();
  assert.equal(plan.windows[0].usedPct, 62);
  assert.equal(f.stats.length, 2);
});
