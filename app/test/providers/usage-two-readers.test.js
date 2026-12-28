'use strict';

// One plan, several readers: windows of one Harbor that ask at the same moment,
// and the desktop app beside the phone server, which share only the store under
// usage-remote/. No reader may answer from before what its process already
// knows, both processes must not ask the endpoint for one reading, and neither
// may wipe out the other's instruction to wait.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUsageProvider, fetchOauthUsage, FAILURE_BACKOFF_BASE_MS } = require('../../src/main/providers/usage.js');

const T0 = Date.parse('2026-12-25T06:00:00.000Z');
const reading = (percent, at) => ({
  payload: { rate_limits: { five_hour: { used_percentage: percent, resets_at: Math.floor(T0 / 1000) + 3600 }, seven_day: { used_percentage: percent, resets_at: Math.floor(T0 / 1000) + 86400 } } },
  updatedAt: new Date(at).toISOString(),
});
const gate = () => { let open; const wait = new Promise((resolve) => { open = resolve; }); return { wait, open }; };
const weekOf = (result) => result.weeklyPct;

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-usage-two-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const clock = { now: T0 };
  const make = (fetchRemoteUsage, extra = {}) => createUsageProvider({
    homes: { plan: path.join(root, 'home') }, teeDir: path.join(root, 'tee'), remoteDir: path.join(root, 'usage-remote'),
    now: () => new Date(clock.now), fetchRemoteUsage, renewLapsedToken: null, ...extra,
  });
  const storeFiles = () => fs.readdirSync(path.join(root, 'usage-remote')).sort();
  const stored = () => JSON.parse(fs.readFileSync(path.join(root, 'usage-remote', 'plan.json'), 'utf8'));
  return { root, clock, make, stored, storeFiles };
}

test('a reader held up on a file answers with what another reader fetched meanwhile', async (t) => {
  const { root, make, clock } = setup(t);
  const slow = gate();
  let held = false;
  const provider = make(async () => reading(37, clock.now), {
    readFile: async (file, enc) => {
      // Only the first look at the credentials is slow.
      if (String(file).endsWith('.credentials.json') && !held) { held = true; await slow.wait; }
      return fs.promises.readFile(file, enc);
    },
  });
  fs.mkdirSync(path.join(root, 'home'), { recursive: true });
  const first = provider.getUsage('plan');
  while (!held) await new Promise((resolve) => setImmediate(resolve));
  const second = await provider.getUsage('plan');
  slow.open();
  const late = await first;
  assert.equal(second.unavailable, undefined);
  assert.equal(weekOf(late), weekOf(second), 'not "unavailable", not older');
});

test('while one process is asking, the other does not', async (t) => {
  const { make, clock, storeFiles } = setup(t);
  const slow = gate();
  let asked = 0;
  const desktop = make(async () => { asked += 1; await slow.wait; return reading(41, clock.now); });
  const phone = make(async () => { asked += 1; return reading(41, clock.now); });
  const pending = desktop.getUsage('plan');
  while (!asked) await new Promise((resolve) => setImmediate(resolve));
  await phone.getUsage('plan');
  assert.equal(asked, 1);
  slow.open();
  await pending;
  assert.deepEqual(storeFiles(), ['plan.json'], 'the claim ends with the read');
  assert.equal(weekOf(await phone.getUsage('plan')), 41, 'and its reading is there for both');
  assert.equal(asked, 1);
});

test('a read that was already on its way does not end a wait the other process was given', async (t) => {
  const { root, make, clock, stored } = setup(t);
  const slow = gate();
  const desktop = make(async () => { await slow.wait; return reading(20, clock.now); });
  const phone = make(async () => ({ unavailable: true, reason: 'HTTP 429', retryAfterMs: 10 * 60_000 }));
  const pending = desktop.getUsage('plan');
  const file = path.join(root, 'usage-remote', 'plan.reading');
  while (!fs.existsSync(file)) await new Promise((resolve) => setImmediate(resolve));
  // The desktop's claim has run out (a very slow read), so the phone asks and is told to wait.
  clock.now += 31_000;
  await phone.getUsage('plan');
  const until = stored().waitUntil;
  assert.equal(until, clock.now + 10 * 60_000);
  slow.open();
  await pending;
  assert.equal(stored().waitUntil, until, 'the wait stands');
  assert.equal(stored().payload.rate_limits.seven_day.used_percentage, 20, 'and the reading is kept');
  // A read started after the wait ran out ends it.
  clock.now += 11 * 60_000;
  const later = make(async () => reading(22, clock.now));
  await later.getUsage('plan');
  assert.equal(stored().waitUntil, undefined);
});

test('two processes that ask at the same moment make one request between them', async (t) => {
  const { make, clock, storeFiles } = setup(t);
  for (let round = 0; round < 25; round += 1) {
    let asked = 0;
    const ask = async () => { asked += 1; await new Promise((resolve) => setTimeout(resolve, 5)); return reading(10 + round, clock.now); };
    await Promise.all([make(ask), make(ask), make(ask)].map((provider) => provider.getUsage('plan')));
    assert.equal(asked, 1, `round ${round}`);
    assert.deepEqual(storeFiles(), ['plan.json']);
    clock.now += 60 * 60_000;
  }
});

test('a wait given at the same millisecond a read finishes still stands', async (t) => {
  const { root, make, clock, stored } = setup(t);
  const slow = gate();
  const desktop = make(async () => { await slow.wait; return reading(20, clock.now); });
  const pending = desktop.getUsage('plan');
  const file = path.join(root, 'usage-remote', 'plan.reading');
  while (!fs.existsSync(file)) await new Promise((resolve) => setImmediate(resolve));
  fs.writeFileSync(path.join(root, 'usage-remote', 'plan.json'), JSON.stringify({ version: 1, waitUntil: clock.now + 600_000, waitSetAt: clock.now }));
  slow.open();
  await pending;
  assert.equal(stored().waitUntil, clock.now + 600_000);
});

test('a claim left by a process that died is taken over; one still being written is not', async (t) => {
  const { root, make, clock, storeFiles } = setup(t);
  fs.mkdirSync(path.join(root, 'usage-remote'));
  const file = path.join(root, 'usage-remote', 'plan.reading');
  let asked = 0;
  const ask = async () => { asked += 1; return reading(5, clock.now); };
  fs.writeFileSync(file, '');
  await make(ask).getUsage('plan');
  assert.equal(asked, 0);
  fs.writeFileSync(file, JSON.stringify({ token: 'gone', at: clock.now - 31_000 }));
  await make(ask).getUsage('plan');
  assert.equal(asked, 1);
  assert.deepEqual(storeFiles(), ['plan.json']);
});

test('a reading taken back as another account\'s is gone from every process, and a kept one is judged again', async (t) => {
  const { root, clock, stored } = setup(t);
  for (const [home, plan] of [['home', 'claude_max'], ['other', 'claude_max']]) {
    fs.mkdirSync(path.join(root, home));
    fs.writeFileSync(path.join(root, home, '.claude.json'), JSON.stringify({ oauthAccount: { organizationType: plan } }));
  }
  const homes = { plan: path.join(root, 'home'), other: path.join(root, 'other') };
  const make = (fetchRemoteUsage) => createUsageProvider({
    homes, teeDir: path.join(root, 'tee'), remoteDir: path.join(root, 'usage-remote'), now: () => new Date(clock.now), fetchRemoteUsage, renewLapsedToken: null,
  });
  const mismatched = () => ({ ...reading(99, clock.now), planMismatch: { keychain: 'team', home: 'max' } });
  let phoneReads = mismatched;
  const phone = make(async () => phoneReads());
  assert.equal(weekOf(await phone.getUsage('plan')), 99, 'no other home is on that plan yet, so it is shown with its mark');
  fs.writeFileSync(path.join(root, 'other', '.claude.json'), JSON.stringify({ oauthAccount: { organizationType: 'claude_team' } }));
  assert.match((await phone.getUsage('plan')).reason, /that account's/, 'the kept reading is judged again');
  fs.writeFileSync(path.join(root, 'other', '.claude.json'), JSON.stringify({ oauthAccount: { organizationType: 'claude_max' } }));
  assert.equal(weekOf(await phone.getUsage('plan')), 99);
  fs.writeFileSync(path.join(root, 'other', '.claude.json'), JSON.stringify({ oauthAccount: { organizationType: 'claude_team' } }));
  clock.now += 10 * 60_000;
  await make(async () => mismatched()).getUsage('plan');
  assert.equal(stored().payload, undefined);
  fs.writeFileSync(path.join(root, 'other', '.claude.json'), JSON.stringify({ oauthAccount: { organizationType: 'claude_max' } }));
  phoneReads = () => null;
  const quiet = await phone.getUsage('plan');
  assert.equal(quiet.weeklyPct, undefined, 'the other process gives up its copy as well');
});

test('a reader held up before its claim decides again from what the other process learned', async (t) => {
  for (const [answer, expected] of [
    [() => ({ unavailable: true, reason: 'HTTP 429', retryAfterMs: 10 * 60_000 }), null],
    [(clock) => reading(63, clock.now), 63],
  ]) {
    const { make, clock, storeFiles } = setup(t);
    const slow = gate();
    let held = false;
    let asked = 0;
    const late = make(async () => { asked += 1; return reading(1, clock.now); }, {
      readFile: async (file, enc) => {
        const text = await fs.promises.readFile(file, enc).catch(() => null);
        // It has looked at the empty store and not been told yet.
        if (String(file).endsWith('plan.json') && !held) { held = true; await slow.wait; }
        if (text === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return text;
      },
    });
    const pending = late.getUsage('plan');
    while (!held) await new Promise((resolve) => setImmediate(resolve));
    await make(async () => answer(clock)).getUsage('plan');
    slow.open();
    const result = await pending;
    assert.equal(asked, 0, 'no second request');
    assert.equal(expected === null ? result.unavailable : weekOf(result), expected ?? true);
    assert.deepEqual(storeFiles(), ['plan.json']);
  }
});

// The wait a refusal carries starts when the refusal arrives. Counted from
// before the request, a slow answer shortens it by as long as the answer took,
// and the next reader asks again inside it.
for (const [shape, header] of [['seconds', () => '120'], ['a date', (answeredAt) => new Date(answeredAt + 120_000).toUTCString()]]) {
  test(`a Retry-After in ${shape} on a slow refusal is counted from the answer`, async (t) => {
    const { make, clock, stored } = setup(t);
    let asked = 0;
    const refused = () => fetchOauthUsage('/claude', {
      readCredentials: async () => ({ claudeAiOauth: { accessToken: 'fixture', expiresAt: T0 + 86400_000 } }),
      reportUnavailable: true,
      now: () => new Date(clock.now),
      fetchImpl: async () => {
        asked += 1;
        clock.now += 8_000; // the endpoint takes eight seconds to say no
        const value = header(clock.now);
        return { ok: false, status: 429, headers: { get: () => value } };
      },
    });
    const desktop = make(refused);
    await desktop.getUsage('plan');
    const answeredAt = clock.now;
    assert.equal(stored().waitUntil, answeredAt + 120_000);
    const phone = make(refused);
    clock.now = answeredAt + 119_000;
    await phone.getUsage('plan');
    await desktop.getUsage('plan');
    assert.equal(asked, 1, 'asked again inside the wait the endpoint gave');
    clock.now = answeredAt + 120_000;
    await phone.getUsage('plan');
    assert.equal(asked, 2);
  });
}

test('our own back-off after a failed read is counted from the failure, not from the request', async (t) => {
  const { make, clock } = setup(t);
  let asked = 0;
  const provider = make(async () => { asked += 1; clock.now += 10_000; return { unavailable: true, reason: 'timed out after 10s' }; });
  await provider.getUsage('plan');
  const failedAt = clock.now;
  clock.now = failedAt + FAILURE_BACKOFF_BASE_MS - 1;
  await provider.getUsage('plan');
  assert.equal(asked, 1);
  clock.now = failedAt + FAILURE_BACKOFF_BASE_MS;
  await provider.getUsage('plan');
  assert.equal(asked, 2);
});
