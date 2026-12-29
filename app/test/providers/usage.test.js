'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  createUsageProvider,
  loginFromCredentials,
  usageFromStatuslinePayload,
} = require('../../src/main/providers/usage.js');

test('usageFromStatuslinePayload ports the exact statusline JSON fields', () => {
  assert.deepEqual(usageFromStatuslinePayload({
    cost: { total_cost_usd: 12.345 },
    rate_limits: {
      five_hour: { used_percentage: 42.8 },
      seven_day: { used_percentage: 71 },
    },
  }, { email: 'pat@example.com', updatedAt: '2026-07-17T07:00:00.000Z' }), {
    fiveHourPct: 42.8,
    weeklyPct: 71,
    cost: 12.345,
    email: 'pat@example.com',
    updatedAt: '2026-07-17T07:00:00.000Z',
  });
});

test('usageFromStatuslinePayload: nothing usable is unavailable with freshness', () => {
  assert.deepEqual(usageFromStatuslinePayload({ rate_limits: {} }, { email: 'pat@example.com', updatedAt: 't1' }), {
    unavailable: true,
    reason: 'Claude statusline payload did not include 5-hour usage, weekly usage, and cost',
    email: 'pat@example.com',
    updatedAt: 't1',
  });
});

test('usageFromStatuslinePayload renders partial fields instead of hiding the account', () => {
  const partial = usageFromStatuslinePayload(
    { rate_limits: { five_hour: { used_percentage: 42 } } },
    { email: 'pat@example.com', updatedAt: 't2' },
  );
  assert.equal(partial.partial, true);
  assert.equal(partial.fiveHourPct, 42);
  assert.equal(partial.weeklyPct, undefined);
  assert.equal(partial.cost, undefined);
  assert.equal(partial.updatedAt, 't2');
});

test('provider keeps samples separate per account and reads each account email', async () => {
  const files = new Map([
    [path.join('/personal', '.claude.json'), '{"oauthAccount":{"emailAddress":"personal@example.com"}}'],
    [path.join('/team', '.claude.json'), '{"oauthAccount":{"emailAddress":"team@example.com"}}'],
  ]);
  const usage = createUsageProvider({
    homes: { personal: '/personal', team: '/team' },
    readFile: async (file) => files.get(file),
    now: () => new Date('2026-07-17T07:00:00.000Z'),
  });
  usage.recordStatuslinePayload('team', {
    cost: { total_cost_usd: 3 },
    rate_limits: { five_hour: { used_percentage: 20 }, seven_day: { used_percentage: 30 } },
  });
  assert.deepEqual(await usage.getUsage('team'), {
    fiveHourPct: 20,
    weeklyPct: 30,
    cost: 3,
    email: 'team@example.com',
    updatedAt: '2026-07-17T07:00:00.000Z',
  });
  const personal = await usage.getUsage('personal');
  assert.equal(personal.unavailable, true);
  assert.equal(personal.email, 'personal@example.com');
  assert.match(personal.reason, /Claude is not signed in/);
});

test('a codex profile is answered as not-Claude without touching its home or the endpoint', async () => {
  const reads = [];
  const fetches = [];
  const usage = createUsageProvider({
    profiles: [
      { id: 'personal', provider: 'claude', configHome: '/personal' },
      { id: 'codex-second', provider: 'codex', configHome: '/codex-second' },
    ],
    teeDir: '/tee',
    readFile: async (file) => { reads.push(file); const e = new Error('missing'); e.code = 'ENOENT'; throw e; },
    fetchRemoteUsage: async (home) => { fetches.push(home); return null; },
  });
  const codex = await usage.getUsage('codex-second');
  assert.equal(codex.unavailable, true);
  assert.equal(codex.notClaude, true);
  assert.match(codex.reason, /Not a Claude account/);
  assert.deepEqual(reads, []);
  assert.deepEqual(fetches, []);
  // The Claude profile beside it still goes through the normal path.
  const personal = await usage.getUsage('personal');
  assert.equal(personal.notClaude, undefined);
  assert.deepEqual(fetches, ['/personal']);
});

test('provider rejects unknown accounts', async () => {
  const usage = createUsageProvider();
  await assert.rejects(() => usage.getUsage('unknown'), /unknown account/);
  assert.throws(() => usage.recordStatuslinePayload('unknown', {}), /unknown account/);
});

// ---- direct-endpoint fallback (live-caught 2026-07-24: the statusline only
// repaints on interactive activity, so a workflow-fleet session left the
// third-pool account's meter frozen at its boot render, 1 percent, while its
// real window was 68) --

function remoteFixture({ tee, fetches, nowIso = '2026-07-24T22:50:00.000Z', cooldownMs, staleMs } = {}) {
  const files = new Map([
    [path.join('/plan3', '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'third@example.com' } })],
  ]);
  if (tee) files.set(path.join('/tee', 'usage-plan3.json'), JSON.stringify(tee));
  const calls = [];
  return {
    calls,
    usage: createUsageProvider({
      homes: { plan3: '/plan3' },
      teeDir: '/tee',
      readFile: async (file) => {
        if (!files.has(file)) { const e = new Error('missing'); e.code = 'ENOENT'; throw e; }
        return files.get(file);
      },
      now: () => new Date(nowIso),
      staleAfterMs: staleMs ?? 3 * 60 * 1000,
      remoteCooldownMs: cooldownMs ?? 60 * 1000,
      fetchRemoteUsage: async (home) => {
        calls.push(home);
        const next = fetches?.shift();
        return next === undefined ? null : next;
      },
    }),
  };
}

test('a stale tee sample triggers the direct endpoint and the fresh result wins', async () => {
  const { usage, calls } = remoteFixture({
    tee: {
      account_email: 'third@example.com',
      updated_at: '2026-07-24T21:18:49-05:00',
      rate_limits: { five_hour: { used_percentage: 1 }, seven_day: { used_percentage: 21 } },
      cost: { total_cost_usd: 0 },
    },
    nowIso: '2026-07-24T22:50:00.000-05:00',
    fetches: [{
      payload: { rate_limits: { five_hour: { used_percentage: 68, resets_at: 1784963400 }, seven_day: { used_percentage: 4 } } },
      updatedAt: '2026-07-24T22:50:00.000-05:00',
    }],
  });
  const result = await usage.getUsage('plan3');
  assert.deepEqual(calls, ['/plan3']);
  assert.equal(result.fiveHourPct, 68);
  assert.equal(result.weeklyPct, 4);
  assert.equal(result.updatedAt, '2026-07-24T22:50:00.000-05:00');
});

test('a failed direct fetch keeps serving the stale sample honestly', async () => {
  const { usage, calls } = remoteFixture({
    tee: {
      updated_at: '2026-07-24T21:18:49-05:00',
      rate_limits: { five_hour: { used_percentage: 1 }, seven_day: { used_percentage: 21 } },
      cost: { total_cost_usd: 0 },
    },
    nowIso: '2026-07-24T22:50:00.000-05:00',
    fetches: [null],
  });
  const result = await usage.getUsage('plan3');
  assert.deepEqual(calls, ['/plan3']);
  assert.equal(result.fiveHourPct, 1);
  assert.equal(result.updatedAt, '2026-07-24T21:18:49-05:00');
});

test('the cooldown holds: repeated stale reads fire one fetch, later reads reuse the cached remote sample', async () => {
  const { usage, calls } = remoteFixture({
    nowIso: '2026-07-24T22:50:00.000-05:00',
    fetches: [{
      payload: { rate_limits: { five_hour: { used_percentage: 68 }, seven_day: { used_percentage: 4 } } },
      updatedAt: '2026-07-24T22:50:00.000-05:00',
    }],
  });
  const first = await usage.getUsage('plan3');
  const second = await usage.getUsage('plan3');
  assert.deepEqual(calls, ['/plan3']);
  assert.equal(first.fiveHourPct, 68);
  assert.equal(second.fiveHourPct, 68);
});

test('fetchRemoteUsage: null disables the fallback entirely (E2E, harnesses)', async () => {
  const usage = createUsageProvider({
    homes: { plan3: '/plan3' },
    teeDir: '/tee',
    readFile: async () => { const e = new Error('missing'); e.code = 'ENOENT'; throw e; },
    now: () => new Date('2026-07-24T22:50:00.000-05:00'),
    fetchRemoteUsage: null,
  });
  const result = await usage.getUsage('plan3');
  assert.equal(result.unavailable, true);
});

const { fetchOauthUsage } = require('../../src/main/providers/usage.js');

test('fetchOauthUsage maps the endpoint response into the statusline payload shape', async () => {
  const result = await fetchOauthUsage('/plan3', {
    readFile: async () => JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: 9999999999999 } }),
    now: () => new Date('2026-07-24T22:50:00.000Z'),
    fetchImpl: async (url, opts) => {
      assert.match(url, /api\/oauth\/usage/);
      assert.equal(opts.headers.authorization, 'Bearer tok');
      return {
        ok: true,
        json: async () => ({
          five_hour: { utilization: 68.0, resets_at: '2026-07-25T07:09:59.812960+00:00' },
          seven_day: { utilization: 4.0, resets_at: '2026-08-01T02:59:59.812986+00:00' },
        }),
      };
    },
  });
  assert.equal(result.payload.rate_limits.five_hour.used_percentage, 68);
  assert.equal(result.payload.rate_limits.five_hour.resets_at, Date.parse('2026-07-25T07:09:59.812960+00:00') / 1000);
  assert.equal(result.payload.rate_limits.seven_day.used_percentage, 4);
  assert.equal(result.updatedAt, '2026-07-24T22:50:00.000Z');
});

test('fetchOauthUsage never calls the endpoint with an expired token', async () => {
  const result = await fetchOauthUsage('/plan3', {
    readFile: async () => JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: 1000 } }),
    now: () => new Date('2026-07-24T22:50:00.000Z'),
    fetchImpl: async () => { throw new Error('must not be called'); },
  });
  assert.equal(result, null);
});

// 2026-10-05: every endpoint failure collapsed to null, so the panel showed one
// generic "unavailable" line for a timeout, a 429 and an empty body alike.
test('fetchOauthUsage names the failure when asked for reasons, and stays null when not', async () => {
  const creds = async () => ({ claudeAiOauth: { accessToken: 'fixture', expiresAt: 9999999999999 } });
  const cases = [
    [async () => { const e = new Error('fetch failed'); e.cause = { code: 'ENOTFOUND' }; throw e; }, /request failed: ENOTFOUND/],
    [async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }, /timed out after 10s/],
    [async () => ({ ok: false, status: 429 }), /HTTP 429 \(rate limited/],
    [async () => ({ ok: false, status: 401 }), /HTTP 401$/],
    [async () => ({ ok: true, json: async () => { throw new Error('bad'); } }), /not JSON/],
    [async () => ({ ok: true, json: async () => ({ five_hour: null }) }), /no 5-hour or weekly numbers/],
  ];
  for (const [fetchImpl, reason] of cases) {
    const loud = await fetchOauthUsage('/claude', { readCredentials: creds, reportUnavailable: true, fetchImpl });
    assert.equal(loud.unavailable, true);
    assert.match(loud.reason, reason);
    assert.equal(await fetchOauthUsage('/claude', { readCredentials: creds, fetchImpl }), null);
  }
});

test('a Keychain read failure is reported as such, not as "not signed in"', async () => {
  const r = await fetchOauthUsage('/claude', {
    readCredentials: async () => ({ keychainError: 'the Keychain prompt timed out' }),
    reportUnavailable: true,
    fetchImpl: async () => { throw new Error('must not call'); },
  });
  assert.equal(r.unavailable, true);
  assert.match(r.reason, /macOS Keychain: the Keychain prompt timed out/);
});

test('keychainServicesFor names each config home its own Claude Code credential item', () => {
  const { keychainServicesFor } = require('../../src/main/providers/usage.js');
  const sha8 = (s) => require('node:crypto').createHash('sha256').update(s).digest('hex').slice(0, 8);
  // A custom home reads ONLY its own hashed item, never the default account's.
  assert.deepEqual(keychainServicesFor('/Users/x/.claude-max', '/Users/x'),
    [`Claude Code-credentials-${sha8('/Users/x/.claude-max')}`]);
  // A literal pin, so a naming change is caught here. The formula was checked
  // against a real Keychain item on 2026-10-05; the path is neutral.
  assert.deepEqual(keychainServicesFor('/Users/demo/.claude-max', '/Users/demo'),
    ['Claude Code-credentials-2683c6ee']);
  // The default home: the bare item first, then its hashed twin.
  assert.deepEqual(keychainServicesFor('/Users/x/.claude', '/Users/x'),
    ['Claude Code-credentials', `Claude Code-credentials-${sha8('/Users/x/.claude')}`]);
});

// ---- 2026-11-23: the rail said Claude C's week was about 20% while it was at
// 99%. The direct read kept failing with HTTP 429 (and was retried inside the
// provider's own wait every minute), a restart had emptied the only good read,
// and the rail drew a two-day-old statusline sample as if it were current.

const fs = require('node:fs');
const os = require('node:os');
const { parseRetryAfter, SHOWN_STALE_MS, DEFAULT_RETRY_AFTER_MS, MAX_RETRY_AFTER_MS } = require('../../src/main/providers/usage.js');

const OLD_TEE = {
  updated_at: '2026-11-21T10:00:00.000Z',
  rate_limits: { five_hour: { used_percentage: 0 }, seven_day: { used_percentage: 20, resets_at: Date.parse('2026-11-28T08:00:00Z') / 1000 } },
  cost: { total_cost_usd: 0 },
};

function clockFixture({ tee = OLD_TEE, fetches = [], remoteDir, startIso = '2026-11-23T05:40:00.000Z' } = {}) {
  let nowMs = Date.parse(startIso);
  const files = new Map([[path.join('/tee', 'usage-planc.json'), JSON.stringify(tee)]]);
  const calls = [];
  const realRead = fs.promises.readFile;
  const usage = createUsageProvider({
    homes: { planc: '/planc' },
    teeDir: '/tee',
    remoteDir: remoteDir || null,
    // Fixture files are in memory; the shared store is a real temp folder.
    readFile: async (file, enc) => {
      if (remoteDir && file.startsWith(remoteDir)) return realRead(file, enc);
      if (!files.has(file)) { const e = new Error('missing'); e.code = 'ENOENT'; throw e; }
      return files.get(file);
    },
    now: () => new Date(nowMs),
    fetchRemoteUsage: async (home) => { calls.push(home); const next = fetches.shift(); return next === undefined ? null : next; },
  });
  return { usage, calls, advance: (ms) => { nowMs += ms; }, nowMs: () => nowMs };
}

const RATE_LIMITED = (retryAfterMs) => ({ unavailable: true, status: 429, retryAfterMs, reason: 'Claude usage request failed: HTTP 429 (rate limited; Claude asked for a pause before the next read)' });
const GOOD_READ = (iso, weekly) => ({ payload: { rate_limits: { five_hour: { used_percentage: 0 }, seven_day: { used_percentage: weekly } } }, updatedAt: iso });

test('a 429 is honoured: no endpoint call inside the provider\'s wait, one call after it', async () => {
  const { usage, calls, advance } = clockFixture({ fetches: [RATE_LIMITED(14 * 60 * 1000), GOOD_READ('2026-11-23T05:55:00.000Z', 99)] });
  await usage.getUsage('planc');
  assert.equal(calls.length, 1);
  // Past the 60 s cooldown but inside the 14-minute wait: still no call.
  for (const step of [2, 5, 6]) { advance(step * 60 * 1000); await usage.getUsage('planc'); }
  assert.equal(calls.length, 1, 'called the endpoint again inside the Retry-After wait');
  advance(2 * 60 * 1000); // 15 minutes in: the wait is over
  const result = await usage.getUsage('planc');
  assert.equal(calls.length, 2);
  assert.equal(result.weeklyPct, 99);
});

test('an old reading is marked stale with the reason and the next read time; a fresh one is not', async () => {
  const { usage } = clockFixture({ fetches: [RATE_LIMITED(14 * 60 * 1000)] });
  const stale = await usage.getUsage('planc');
  assert.equal(stale.weeklyPct, 20, 'the old number is still shown, as a floor');
  assert.equal(stale.stale, true);
  assert.match(stale.staleReason, /HTTP 429/);
  assert.equal(stale.nextReadAt, new Date(Date.parse('2026-11-23T05:40:00.000Z') + 14 * 60 * 1000).toISOString());

  const fresh = clockFixture({ tee: { ...OLD_TEE, updated_at: '2026-11-23T05:39:00.000Z' } });
  const result = await fresh.usage.getUsage('planc');
  assert.equal(result.stale, undefined);
  assert.equal(result.staleReason, undefined);
});

test('a reading just inside the stale line is not marked, just past it is', async () => {
  const at = (ageMs) => clockFixture({ tee: { ...OLD_TEE, updated_at: new Date(Date.parse('2026-11-23T05:40:00.000Z') - ageMs).toISOString() } });
  assert.equal((await at(SHOWN_STALE_MS).usage.getUsage('planc')).stale, undefined);
  assert.equal((await at(SHOWN_STALE_MS + 60 * 1000).usage.getUsage('planc')).stale, true);
});

test('the last good read and the 429 wait survive a restart and reach the other process', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-usage-remote-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remoteDir = path.join(root, 'usage-remote');
  const desktop = clockFixture({ remoteDir, fetches: [GOOD_READ('2026-11-23T05:40:00.000Z', 97)] });
  assert.equal((await desktop.usage.getUsage('planc')).weeklyPct, 97);
  assert.equal(JSON.parse(fs.readFileSync(path.join(remoteDir, 'planc.json'), 'utf8')).payload.rate_limits.seven_day.used_percentage, 97);

  // A restarted Harbor (or the phone server) whose own read is refused still
  // shows the kept 97%, not the two-day-old statusline 20%.
  const restarted = clockFixture({ remoteDir, startIso: '2026-11-23T05:50:00.000Z', fetches: [RATE_LIMITED(30 * 60 * 1000)] });
  const shown = await restarted.usage.getUsage('planc');
  assert.equal(shown.weeklyPct, 97);
  assert.equal(restarted.calls.length, 1);

  // The wait it was given is on disk, so a third process makes no call at all,
  // and the kept reading survives the 429 write.
  const phone = clockFixture({ remoteDir, startIso: '2026-11-23T06:00:00.000Z', fetches: [GOOD_READ('x', 1)] });
  const phoneShown = await phone.usage.getUsage('planc');
  assert.equal(phone.calls.length, 0, 'the other process ignored the stored wait');
  assert.equal(phoneShown.weeklyPct, 97);
  assert.equal(phoneShown.stale, true);
  assert.match(phoneShown.staleReason, /HTTP 429/);
  assert.equal(fs.readdirSync(remoteDir).filter((name) => name.includes('.tmp-')).length, 0, 'a tmp file was left behind');
});

test('fetchOauthUsage hands back the provider\'s Retry-After on a 429 (seconds, HTTP date, or the default)', async () => {
  const creds = async () => ({ claudeAiOauth: { accessToken: 'fixture', expiresAt: 9999999999999 } });
  const now = () => new Date('2026-11-23T17:53:00.000Z');
  const answer = (value) => async () => ({ ok: false, status: 429, headers: { get: (name) => (name === 'retry-after' ? value : null) } });
  const read = (value) => fetchOauthUsage('/claude', { readCredentials: creds, reportUnavailable: true, now, fetchImpl: answer(value) });
  assert.equal((await read('817')).retryAfterMs, 817_000);
  assert.equal(parseRetryAfter('Mon, 23 Nov 2026 18:53:00 GMT', Date.parse('2026-11-23T17:53:00.000Z')), 3_600_000);
  assert.equal((await read(null)).retryAfterMs, DEFAULT_RETRY_AFTER_MS);
  // A long Retry-After is kept only up to the cap (2026-11-23: one plan was told
  // 3600 s at 19:10Z, answering 200 at 19:52Z while the rail sat on "94%+").
  assert.equal(MAX_RETRY_AFTER_MS, 15 * 60 * 1000);
  assert.equal((await read('3600')).retryAfterMs, MAX_RETRY_AFTER_MS);
  assert.equal((await read('Mon, 23 Nov 2026 18:53:00 GMT')).retryAfterMs, MAX_RETRY_AFTER_MS);
  assert.equal(parseRetryAfter('garbage', 0), null);
  // A non-429 failure carries no wait.
  const other = await fetchOauthUsage('/claude', { readCredentials: creds, reportUnavailable: true, now, fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(other.retryAfterMs, undefined);
});

// ---- 2026-11-23, the same afternoon: the stale marks above were honest but not
// the fix. Nine idle plans showed "N%+" because their ACCESS token had lapsed
// (the login was fine), and Harbor never refreshes a token. It happens when a
// plan has not been used for a few days though its credentials are good.
// The provider now asks the Claude CLI to renew it (`claude -p /usage`, a local
// command, no model call) and reads the live number right after.

const { renewTokenWithCli, RENEW_COOLDOWN_MS } = require('../../src/main/providers/usage.js');
const { EventEmitter } = require('node:events');

const LAPSED = { unavailable: true, tokenLapsed: true, reason: 'lapsed' };

test('a lapsed token is renewed through the CLI once, and the live reading follows on the next read', async () => {
  const renewals = [];
  let release;
  const files = new Map([[path.join('/tee', 'usage-planc.json'), JSON.stringify(OLD_TEE)]]);
  let nowMs = Date.parse('2026-11-23T05:40:00.000Z');
  const fetches = [LAPSED, GOOD_READ('2026-11-23T05:41:00.000Z', 94)];
  const fetched = [];
  const provider = createUsageProvider({
    homes: { planc: '/planc' },
    teeDir: '/tee',
    readFile: async (file) => { if (!files.has(file)) { const e = new Error('missing'); e.code = 'ENOENT'; throw e; } return files.get(file); },
    now: () => new Date(nowMs),
    fetchRemoteUsage: async (home) => { fetched.push(home); return fetches.shift() ?? null; },
    renewLapsedToken: (home) => { renewals.push(home); return new Promise((resolve) => { release = resolve; }); },
  });
  const first = await provider.getUsage('planc');
  assert.deepEqual(renewals, ['/planc']);
  assert.equal(first.stale, true);
  assert.match(first.staleReason, /renewing this idle plan's sign-in through the Claude CLI/);
  // While it runs, later reads neither start a second renewal nor call the endpoint early.
  nowMs += 30 * 1000;
  await provider.getUsage('planc');
  assert.deepEqual(renewals, ['/planc']);
  release({ ok: true });
  await provider.settleRenewals();
  // The very next read fetches (no 60 s endpoint cooldown after a renewal) and shows the live number.
  nowMs += 5 * 1000;
  const after = await provider.getUsage('planc');
  assert.equal(fetched.length, 2);
  assert.equal(after.weeklyPct, 94);
  assert.equal(after.stale, undefined);
});

test('a failed renewal says why, and is not retried inside the cooldown', async () => {
  const renewals = [];
  let nowMs = Date.parse('2026-11-23T05:40:00.000Z');
  const provider = createUsageProvider({
    homes: { planc: '/planc' },
    teeDir: '/tee',
    readFile: async (file) => { if (file === path.join('/tee', 'usage-planc.json')) return JSON.stringify(OLD_TEE); const e = new Error('missing'); e.code = 'ENOENT'; throw e; },
    now: () => new Date(nowMs),
    fetchRemoteUsage: async () => LAPSED,
    renewLapsedToken: async (home) => { renewals.push(home); return { ok: false, reason: 'the Claude CLI was not found' }; },
  });
  await provider.getUsage('planc');
  await provider.settleRenewals();
  nowMs += 2 * 60 * 1000;
  const shown = await provider.getUsage('planc');
  assert.match(shown.staleReason, /could not renew .*the Claude CLI was not found/);
  assert.equal(renewals.length, 1);
  nowMs += RENEW_COOLDOWN_MS;
  await provider.getUsage('planc');
  await provider.settleRenewals();
  assert.equal(renewals.length, 2);
});

test('a renewal that turned into a model call stops all further renewals', async () => {
  const renewals = [];
  let nowMs = Date.parse('2026-11-23T05:40:00.000Z');
  const provider = createUsageProvider({
    homes: { a: '/a', b: '/b' },
    teeDir: '/tee',
    readFile: async () => { const e = new Error('missing'); e.code = 'ENOENT'; throw e; },
    now: () => new Date(nowMs),
    fetchRemoteUsage: async () => LAPSED,
    renewLapsedToken: async (home) => { renewals.push(home); return { ok: false, modelCall: true, reason: 'model call' }; },
  });
  await provider.getUsage('a');
  await provider.settleRenewals();
  await provider.getUsage('b');
  await provider.settleRenewals();
  assert.deepEqual(renewals, ['/a']);
});

test('the default provider renews only on the real machine: an injected reader or fetcher never starts the CLI', async () => {
  // No renewLapsedToken passed: a fixture that injects its reader and fetcher
  // must get no renewer, so a lapsed reading is reported, never "renewing".
  const provider = createUsageProvider({
    homes: { planc: '/planc' },
    teeDir: '/tee',
    readFile: async (file) => { if (file === path.join('/tee', 'usage-planc.json')) return JSON.stringify(OLD_TEE); const e = new Error('missing'); e.code = 'ENOENT'; throw e; },
    now: () => new Date('2026-11-23T05:40:00.000Z'),
    fetchRemoteUsage: async () => LAPSED,
  });
  const shown = await provider.getUsage('planc');
  await provider.settleRenewals();
  assert.equal(shown.stale, true);
  assert.equal(shown.staleReason, 'lapsed');
});

function fakeSpawn({ stdout, code = 0, onSpawn }) {
  return (bin, args, opts) => {
    onSpawn?.(bin, args, opts);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => { child.stdout.emit('data', stdout); child.emit('close', code); });
    return child;
  };
}

test('renewTokenWithCli runs /usage locally, windowless, without the API key, and trusts only the credentials file', async (t) => {
  const seen = [];
  const cwdRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-renew-'));
  t.after(() => fs.rmSync(cwdRoot, { recursive: true, force: true }));
  const base = {
    resolveBin: async () => 'C:/fake/claude.exe',
    env: { ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', CLAUDE_CONFIG_DIR: '/elsewhere', PATH: 'p' },
    cwdRoot,
    homedir: '/users/x',
    now: () => 1000,
  };
  const ok = await renewTokenWithCli('/users/x/.claude-ocean', {
    ...base,
    spawnImpl: fakeSpawn({ stdout: JSON.stringify({ num_turns: 0, total_cost_usd: 0, result: 'Current week: 94% used' }), onSpawn: (...a) => seen.push(a) }),
    readCredentials: async () => ({ claudeAiOauth: { expiresAt: 2000 } }),
  });
  assert.deepEqual(ok, { ok: true });
  const [bin, args, opts] = seen[0];
  assert.equal(bin, 'C:/fake/claude.exe');
  assert.deepEqual(args.slice(0, 2), ['-p', '/usage']);
  for (const flag of ['--no-session-persistence', '--strict-mcp-config', '--output-format']) assert.ok(args.includes(flag), flag);
  assert.equal(opts.windowsHide, true);
  assert.equal(opts.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(opts.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(opts.env.CLAUDE_CONFIG_DIR, '/users/x/.claude-ocean');
  assert.equal(fs.readdirSync(opts.cwd).length, 0, 'the CLI must start in an empty folder');

  // The default home is the CLI's own default: no CLAUDE_CONFIG_DIR at all.
  seen.length = 0;
  await renewTokenWithCli('/users/x/.claude', { ...base, spawnImpl: fakeSpawn({ stdout: '{"num_turns":0}', onSpawn: (...a) => seen.push(a) }), readCredentials: async () => ({ claudeAiOauth: { expiresAt: 2000 } }) });
  assert.equal(seen[0][2].env.CLAUDE_CONFIG_DIR, undefined);

  // A model call is reported as such, whatever the token says.
  const model = await renewTokenWithCli('/users/x/.claude-ocean', { ...base, spawnImpl: fakeSpawn({ stdout: JSON.stringify({ num_turns: 1, total_cost_usd: 0.5 }) }), readCredentials: async () => ({ claudeAiOauth: { expiresAt: 2000 } }) });
  assert.equal(model.ok, false);
  assert.equal(model.modelCall, true);

  // A clean exit with the token still lapsed is a failure, with the CLI's own words.
  const stuck = await renewTokenWithCli('/users/x/.claude-ocean', { ...base, spawnImpl: fakeSpawn({ stdout: JSON.stringify({ num_turns: 0, result: 'Not logged in' }) }), readCredentials: async () => ({ claudeAiOauth: { expiresAt: 500 } }) });
  assert.equal(stuck.ok, false);
  assert.match(stuck.reason, /without renewing it: Not logged in/);

  const missing = await renewTokenWithCli('/users/x/.claude-ocean', { ...base, resolveBin: async () => null });
  assert.deepEqual(missing, { ok: false, reason: 'the Claude CLI was not found' });
});

// 2026-12-19: Claude ends every CLI login about four weeks after sign-in
// (refreshTokenExpiresAt), and renewing the access token never moves it. The
// rail could not tell an ended plan from a failed usage read.
test('loginFromCredentials reads the end date, an ended login, and the hours a just-ended one still works', () => {
  const now = Date.parse('2026-12-20T03:30:00Z');
  const live = { claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: now + 3600e3, refreshTokenExpiresAt: Date.parse('2027-01-15T19:28:26Z') } };
  assert.deepEqual(loginFromCredentials(live, now), { endsAt: Date.parse('2027-01-15T19:28:26Z'), ended: false });
  // What the CLI writes when the end passes: both tokens blanked, loginEnded set.
  const blanked = { claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0, refreshTokenExpiresAt: Date.parse('2026-12-19T01:35:07Z'), loginEnded: 'time_limit' } };
  assert.deepEqual(loginFromCredentials(blanked, now), { endsAt: Date.parse('2026-12-19T01:35:07Z'), ended: true, endedReason: 'time_limit' });
  // Past the end before the CLI has tried to renew: ended, but the access token answers until it lapses.
  const pastEnd = { claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: now + 3600e3, refreshTokenExpiresAt: now - 60e3 } };
  assert.deepEqual(loginFromCredentials(pastEnd, now), { endsAt: now - 60e3, ended: true, workingUntil: now + 3600e3 });
  assert.equal(loginFromCredentials(null, now), null);
  assert.equal(loginFromCredentials({ mcpOAuth: {} }, now), null);
});

function loginFixture({ creds, fetches = [], startIso = '2026-12-20T03:30:00.000Z' }) {
  const files = new Map([[path.join('/tee', 'usage-planc.json'), JSON.stringify(OLD_TEE)]]);
  if (creds !== undefined) files.set(path.join('/planc', '.credentials.json'), JSON.stringify(creds));
  let nowMs = Date.parse(startIso);
  const renewals = [];
  const provider = createUsageProvider({
    homes: { planc: '/planc' },
    teeDir: '/tee',
    readFile: async (file) => { if (!files.has(file)) { const e = new Error('missing'); e.code = 'ENOENT'; throw e; } return files.get(file); },
    now: () => new Date(nowMs),
    fetchRemoteUsage: async () => fetches.shift() ?? null,
    renewLapsedToken: async (home) => { renewals.push(home); return { ok: false, reason: 'refused' }; },
  });
  return { provider, files, renewals, advance: (ms) => { nowMs += ms; } };
}

test('every usage read carries the plan\'s login, and a new sign-in shows within a minute', async () => {
  const ended = { claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0, refreshTokenExpiresAt: Date.parse('2026-12-19T01:35:07Z'), loginEnded: 'time_limit' } };
  const { provider, files, advance } = loginFixture({ creds: ended });
  const before = await provider.getUsage('planc');
  assert.equal(before.login.ended, true);
  assert.equal(typeof before.weeklyPct, 'number', 'the usage fields are untouched; the surfaces decide what to draw');
  // A new sign-in: the file changes, and the cached read gives way within the minute.
  files.set(path.join('/planc', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: Date.parse('2026-12-20T11:30:00Z'), refreshTokenExpiresAt: Date.parse('2027-01-17T03:31:00Z') } }));
  advance(30 * 1000);
  assert.equal((await provider.getUsage('planc')).login.ended, true, 'read again inside the minute');
  advance(31 * 1000);
  const after = await provider.getUsage('planc');
  assert.deepEqual(after.login, { endsAt: Date.parse('2027-01-17T03:31:00Z'), ended: false });
});

test('a home whose credentials cannot be read reports no login at all, never "signed out"', async () => {
  const { provider } = loginFixture({});
  const result = await provider.getUsage('planc');
  assert.equal(Object.hasOwn(result, 'login'), false);
  assert.equal(typeof result.weeklyPct, 'number');
});

test('an ended login is not sent to the CLI for renewal; a live one with a lapsed token is', async () => {
  const endedByDate = { claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: Date.parse('2026-12-20T01:00:00Z'), refreshTokenExpiresAt: Date.parse('2026-12-20T02:54:03Z') } };
  const ended = loginFixture({ creds: endedByDate, fetches: [LAPSED] });
  await ended.provider.getUsage('planc');
  await ended.provider.settleRenewals();
  assert.deepEqual(ended.renewals, [], 'asked the CLI to renew a login past its end');
  const live = loginFixture({ creds: { claudeAiOauth: { ...endedByDate.claudeAiOauth, refreshTokenExpiresAt: Date.parse('2027-01-15T00:00:00Z') } }, fetches: [LAPSED] });
  await live.provider.getUsage('planc');
  await live.provider.settleRenewals();
  assert.deepEqual(live.renewals, ['/planc']);
});

// ---- the opt-in usage debug log (preferences.usageDebugLog) ---------------

test('the usage debug log is written only when asked for, carries no token, and is capped', async (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-usage-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const make = (log, logCapBytes) => createUsageProvider({
    homes: { a: '/a' },
    teeDir: dir,
    log,
    logCapBytes,
    readFile: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
    remoteCooldownMs: 0,
    fetchRemoteUsage: async () => ({ unavailable: true, reason: 'Claude usage request failed: HTTP 401' }),
  });
  const file = path.join(dir, 'usage-debug.log');
  await make(false).getUsage('a');
  assert.equal(fs.existsSync(file), false, 'off by default: nothing is written');

  await make(true).getUsage('a');
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((line) => line.event), ['remote', 'unavailable']);
  assert.equal(lines[0].ok, false);
  assert.match(lines[0].reason, /HTTP 401/);
  assert.equal(lines[0].account, 'a');

  // Past the cap the file rotates to .1 once instead of growing.
  const capped = make(true, 64);
  for (let i = 0; i < 5; i += 1) await capped.getUsage('a');
  assert.ok(fs.existsSync(`${file}.1`));
  assert.ok(fs.statSync(file).size < 64 + 400);
});

// ---- which Keychain item a home uses, and a login on another plan --------
// readItem is an injected fake: no Keychain is read here.

const { pickKeychainCredentials, homePlan, fetchOauthUsage: fetchUsage } = require('../../src/main/providers/usage.js');

const item = (subscriptionType, accessToken = 'synthetic-token') => JSON.stringify({ claudeAiOauth: { accessToken, subscriptionType } });
const missing = () => { const e = new Error('no item'); e.code = 44; throw e; };
const reader = (items) => async (service) => {
  const value = items[service];
  if (value instanceof Error) throw value;
  if (value === undefined) missing();
  return value;
};

test('the Keychain item on the home\'s plan wins over another plan\'s login', async () => {
  const creds = await pickKeychainCredentials(['bare', 'hashed'], reader({ bare: item('max'), hashed: item('team', 'team-token') }), { plan: 'team' });
  assert.equal(creds.claudeAiOauth.accessToken, 'team-token');
  assert.equal(creds.planMismatch, undefined);
  // An unknown home plan or item plan never blocks the first token.
  assert.equal((await pickKeychainCredentials(['bare'], reader({ bare: item('max') }), { plan: null })).planMismatch, undefined);
  assert.equal((await pickKeychainCredentials(['bare'], reader({ bare: item('future') }), { plan: 'team' })).planMismatch, undefined);
  // A tokenless item is the answer only when no item holds a token.
  const tokenless = JSON.stringify({ claudeAiOauth: { subscriptionType: 'team' } });
  assert.equal((await pickKeychainCredentials(['bare', 'hashed'], reader({ bare: tokenless, hashed: item('team', 'later') }), { plan: 'team' })).claudeAiOauth.accessToken, 'later');
});

test('the only login, on another plan, is used and marked as a plan mismatch', async () => {
  const creds = await pickKeychainCredentials(['bare', 'hashed'], reader({ hashed: item('max') }), { plan: 'team' });
  assert.equal(creds.claudeAiOauth.accessToken, 'synthetic-token');
  assert.deepEqual(creds.planMismatch, { keychain: 'max', home: 'team' });
});

test('a mismatched login is not used when another item could not be read, or when several disagree', async () => {
  const denied = Object.assign(new Error('denied'), { code: 51 });
  // A refused prompt is the answer even after an item that holds no token.
  const afterEmpty = await pickKeychainCredentials(['bare', 'hashed'], reader({ bare: JSON.stringify({ claudeAiOauth: {} }), hashed: denied }), { plan: 'team' });
  assert.equal(afterEmpty.keychainPrompt, true);
  const partial = await pickKeychainCredentials(['bare', 'hashed'], reader({ bare: item('max'), hashed: denied }), { plan: 'team' });
  assert.equal(partial.planMismatch, undefined);
  assert.match(partial.keychainError, /security exited 51/);
  const several = await pickKeychainCredentials(['bare', 'hashed'], reader({ bare: item('max'), hashed: item('pro') }), { plan: 'team' });
  assert.match(several.keychainError, /no Keychain login is on this home's team plan \(found max, pro\)/);
});

test('homePlan reads organizationType, the default home from beside it too', async () => {
  const files = new Map([
    [path.join('/u/.claude-work', '.claude.json'), JSON.stringify({ oauthAccount: { organizationType: 'claude_team' } })],
    [path.join('/u', '.claude.json'), JSON.stringify({ oauthAccount: { organizationType: 'claude_max' } })],
    [path.join('/u/.claude-odd', '.claude.json'), JSON.stringify({ oauthAccount: { organizationType: 'something_else' } })],
  ]);
  const readFile = async (file) => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files.get(file); };
  assert.equal(await homePlan('/u/.claude-work', readFile, '/u'), 'team');
  assert.equal(await homePlan('/u/.claude', readFile, '/u'), 'max');
  assert.equal(await homePlan('/u/.claude-odd', readFile, '/u'), null);
  assert.equal(await homePlan('/u/.claude-none', readFile, '/u'), null);
});

test('fetchOauthUsage carries a plan mismatch onto the sample it fetched', async () => {
  const fetched = await fetchUsage('/claude', {
    readCredentials: async () => ({ claudeAiOauth: { accessToken: 'synthetic-token' }, planMismatch: { keychain: 'max', home: 'team' } }),
    fetchImpl: async () => ({ ok: true, json: async () => ({ five_hour: { utilization: 17 }, seven_day: { utilization: 12 } }) }),
  });
  assert.equal(fetched.payload.rate_limits.five_hour.used_percentage, 17);
  assert.deepEqual(fetched.planMismatch, { keychain: 'max', home: 'team' });
});

function mismatchFixture({ otherPlan }) {
  const files = new Map([
    [path.join('/team', '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'team@example.com', organizationType: 'claude_team' } })],
    [path.join('/other', '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'other@example.com', organizationType: `claude_${otherPlan}` } })],
  ]);
  return createUsageProvider({
    profiles: [
      { id: 'team', label: 'Team', configHome: '/team' },
      { id: 'other', label: 'Other', configHome: '/other' },
      { id: 'cx', label: 'Codex', provider: 'codex', configHome: '/cx' },
    ],
    teeDir: '/tee',
    readFile: async (file) => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files.get(file); },
    now: () => new Date('2026-10-16T12:00:00.000Z'),
    fetchRemoteUsage: async (home) => (home === '/team' ? {
      payload: { rate_limits: { five_hour: { used_percentage: 17 }, seven_day: { used_percentage: 12 } } },
      updatedAt: '2026-10-16T12:00:00.000Z',
      planMismatch: { keychain: 'max', home: 'team' },
    } : null),
  });
}

test('a mismatched login shows its numbers with the mismatch when no other home is on its plan', async () => {
  const result = await mismatchFixture({ otherPlan: 'pro' }).getUsage('team');
  assert.equal(result.fiveHourPct, 17);
  assert.deepEqual(result.planMismatch, { keychain: 'max', home: 'team' });
  assert.match(result.planMismatchNote, /Plan mismatch: the Keychain login is on the max plan but this home's \.claude\.json says team/);
});

test('a mismatched login on another configured home\'s plan is refused, never shown under this name', async () => {
  const result = await mismatchFixture({ otherPlan: 'max' }).getUsage('team');
  assert.equal(result.unavailable, true);
  assert.equal(result.fiveHourPct, undefined);
  assert.match(result.reason, /on the max plan, which Other is signed in to/);
  assert.equal(result.email, 'team@example.com');
});

test('a refused login takes the reading it left on disk with it, for the other process too', async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-usage-mismatch-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const at = Date.parse('2026-10-16T12:00:00.000Z');
  let nowMs = at;
  const plans = { '/other': 'pro' };
  const make = () => createUsageProvider({
    profiles: [{ id: 'team', label: 'Team', configHome: '/team' }, { id: 'other', label: 'Other', configHome: '/other' }],
    cacheDir,
    readFile: async (file) => {
      if (String(file).startsWith(cacheDir)) return fs.promises.readFile(file, 'utf8');
      const home = file === path.join('/team', '.claude.json') ? 'team' : file === path.join('/other', '.claude.json') ? plans['/other'] : null;
      if (!home) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return JSON.stringify({ oauthAccount: { emailAddress: 'someone@example.com', organizationType: `claude_${home}` } });
    },
    now: () => new Date(nowMs),
    fetchRemoteUsage: async (home) => (home === '/team' ? {
      payload: { rate_limits: { five_hour: { used_percentage: 17 }, seven_day: { used_percentage: 12 } } },
      updatedAt: new Date(nowMs).toISOString(), planMismatch: { keychain: 'max', home: 'team' },
    } : null),
  });
  const first = make();
  assert.equal((await first.getUsage('team')).fiveHourPct, 17);
  assert.ok((await make().getUsage('team')).planMismatchNote, 'a second process sees the mark with the kept reading');
  plans['/other'] = 'max'; // the other home signs in to that plan
  nowMs += 60 * 60_000;
  const refused = await first.getUsage('team');
  assert.equal(refused.unavailable, true, 'not the kept reading');
  assert.match(refused.reason, /which Other is signed in to/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cacheDir, 'usage-remote', 'team.json'), 'utf8')).payload, undefined);
});

test('twenty Team usage events refresh both windows without reading the profile for email', async t => {
  const fs = require('node:fs');
  const { realTmpDir } = require('../support/real-tmpdir.js');
  const { createTeamProvider } = require('../../src/main/providers/team.js');
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-team-meter-'));
  const time = Date.now();
  const reset = Math.ceil(time / 1000) + 5000;
  let reads = 0, changed;
  const usage = createUsageProvider({
    homes: { slot: dir }, cacheDir: dir, fetchRemoteUsage: null, now: () => new Date(time),
    readFile: async file => {
      if (path.basename(file) === '.claude.json') {
        reads++;
        return '{"oauthAccount":{"emailAddress":"slot@example.invalid"}}';
      }
      return '{}';
    },
  });
  const publish = pct => usage.recordStatuslinePayload('slot', { rate_limits: {
    five_hour: { used_percentage: pct, resets_at: reset },
    seven_day: { used_percentage: 42, resets_at: reset + 10 },
  } });
  publish(0);
  const team = createTeamProvider({
    profiles: [{ id: 'slot', provider: 'claude' }], usageProvider: usage,
    cacheDir: dir, launchesFile: path.join(dir, 'launches.jsonl'), projectsRoot: dir,
    platform: 'test', WorkerClass: null,
    bridge: {
      getLivePanes: () => [{ pane_id: 'p', agent_session: 's', agent: 'claude', cwd: dir }],
      getHistoryRow: () => ({ home: 'slot', cwd: dir }),
    },
    watchImpl(file, cb) { if (file === dir && typeof cb === 'function') changed = cb; return { close() {} }; },
  });
  t.after(() => { team.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await team.start();
  await new Promise(resolve => setImmediate(resolve));
  reads = 0;
  for (let i = 1; i <= 20; i++) {
    publish(i);
    changed('change', 'usage-slot.json');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(team._state().usage.slot, { fiveHourPct: i, fiveHourResetsAt: reset,
      weeklyPct: 42, weeklyResetsAt: reset + 10, updatedAtMs: time });
  }
  assert.equal(reads, 0);
  assert.equal((await usage.getUsage('slot')).email, 'slot@example.invalid');
  assert.equal(reads, 1);
});
