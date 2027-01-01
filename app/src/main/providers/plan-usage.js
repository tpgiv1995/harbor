'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { cursorAuthFile } = require('../../shared/cursor-auth.cjs');
const { nativeAgy, resolveGeminiConfig, folderKey, geminiAccountRoot, geminiAccountArgs, geminiChildEnv } = require('./gemini-config.js');
const { contextDirFromEnv } = require('./gemini-status-tee.cjs');
// The rail's own wording for a plan's login end (usage-reset.cjs), so the
// title-bar menu, the rail and the phone say it the same way.
const { loginNotice } = require('../../renderer/sidebar/usage-reset.cjs');

const STALE_MS = 180_000;
const ROLLOUT_LIMIT = 8;
const MIDNIGHT_GRACE_MINUTES = 10;
const FALLBACK_WALK_MS = 15 * 60_000;
const COOLDOWN_MS = 60_000;
const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
const CODEX_RESETS_URL = 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits';
const CURSOR_USAGE_URL = 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage';
const CURSOR_EXCHANGE_URL = 'https://api2.cursor.sh/auth/exchange_user_api_key';
// cursor-agent's own margin: a token with under five minutes left is renewed.
const CURSOR_TOKEN_MARGIN_MS = 300_000;
const TAIL_BYTES = 512 * 1024;
const CURSOR_SIGN_IN_WARN_DAYS = 7;
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const stamp = (s) => Date.parse(s) || 0;
const hash = (s) => createHash('sha256').update(s).digest('hex');

function jwtClaims(token) {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' && !Array.isArray(claims) ? claims : {};
  } catch {
    return {};
  }
}

function windowsFromLimits(limits, nowMs, endpoint = false) {
  return [endpoint ? limits?.primary_window : limits?.primary, endpoint ? limits?.secondary_window : limits?.secondary]
    .filter(Boolean).map((w) => {
      const minutes = endpoint ? w.limit_window_seconds / 60 : w.window_minutes;
      const reset = w.reset_at ?? w.resets_at;
      const rolled = finite(reset) && reset < nowMs / 1000;
      let kind = 'other';
      if (minutes === 300) kind = 'fiveHour';
      else if (minutes === 10080) kind = 'weekly';
      let usedPct = finite(w.used_percent) ? w.used_percent : null;
      let resetsAt = finite(reset) ? reset : null;
      if (rolled) {
        usedPct = 0;
        resetsAt = null;
      }
      return {
        kind,
        windowMinutes: finite(minutes) ? minutes : null,
        usedPct,
        resetsAt,
        rolled,
      };
    }).filter((w) => w.usedPct !== null)
    .sort((a, b) => (a.windowMinutes || Infinity) - (b.windowMinutes || Infinity));
}

// The dropdown's name for a codex home: `.codex` is Default, `.codex-work` is
// Work. bin/harbor-lean names seats with the same function. A suffix of one or
// two letters reads as an abbreviation and is drawn in capitals (`.codex-iv`
// is IV, matching the Claude plan of the same name, 2026-11-09).
function codexHomeLabel(dir) {
  const name = path.basename(dir);
  const derived = name === '.codex' ? 'Default' : name.replace(/^\.codex-/, '');
  if (/^[a-z]{1,2}$/i.test(derived)) return derived.toUpperCase();
  return derived.charAt(0).toUpperCase() + derived.slice(1);
}

async function discoverCodexHomes({ io, home, env, profiles, platform }) {
  const candidates = [
    path.join(home, '.codex'),
    env.CODEX_HOME,
    ...profiles.filter((p) => p.provider === 'codex').map((p) => p.configHome),
  ];
  try {
    for (const name of await io.readdir(home)) {
      if (/^\.codex(-[\w.-]+)?$/.test(name)) candidates.push(path.join(home, name));
    }
  } catch { /* configured homes still work when discovery is refused */ }
  const seen = new Set();
  const homes = [];
  for (const candidate of candidates.filter(Boolean)) {
    try {
      const resolved = await io.realpath(candidate);
      const key = platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seen.has(key) || !(await io.stat(resolved)).isDirectory()) continue;
      const valid = await Promise.all(['auth.json', 'sessions'].map(async (name) => {
        try {
          const s = await io.stat(path.join(resolved, name));
          return name === 'sessions' ? s.isDirectory() : s.isFile();
        } catch {
          return false;
        }
      }));
      if (!valid.some(Boolean)) continue;
      seen.add(key);
      homes.push(resolved);
    } catch { /* missing configured homes are not plans */ }
  }
  return homes;
}

// Group once across all homes. Packed logs and archives cannot displace an
// ordinary rollout. Rail times select hints only, never the final reading.
function railCandidates(logs, live, key) {
  const groups = new Map();
  for (const log of logs) {
    const dated = /[\\/]\d{4}[\\/]\d{2}[\\/]\d{2}[\\/]rollout-[^\\/]*\.jsonl$/.exec(log.file);
    if (!dated) continue;
    const root = key(log.file.slice(0, dated.index));
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(log);
  }
  const candidates = new Map();
  for (const [root, group] of groups) {
    group.sort((a, b) => b.mtimeMs - a.mtimeMs);
    candidates.set(root, group.filter((log, index) => index < ROLLOUT_LIMIT || live.has(log.sessionId)));
  }
  return candidates;
}

function candidatePaths(root, time, logs) {
  const days = new Set();
  const pad = n => String(n).padStart(2, '0');
  const date = new Date(time);
  const nearMidnight = date.getHours() === 0 && date.getMinutes() < MIDNIGHT_GRACE_MINUTES;
  for (let i = 0; i < (nearMidnight ? 3 : 2); i++) {
    days.add(path.join(root, String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate())));
    date.setDate(date.getDate() - 1);
  }
  const files = new Set(logs.map(({ file }) => path.join(root, path.relative(root, file))));
  const dirs = new Set();
  for (const day of [...days, ...Array.from(files, file => path.dirname(file))]) {
    dirs.add(day);
    dirs.add(path.dirname(day));
    dirs.add(path.dirname(path.dirname(day)));
  }
  return { dirs, includes: file => files.has(file) || days.has(path.dirname(file)) };
}

// Use exact file IDs and times. On Windows size can change while mtime stands still.
function tailStamp(stat) {
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs ?? stat.mtimeMs, stat.size].join(':');
}

async function newestRollouts(home, io, candidates) {
  const files = [];
  async function visit(dir, depth) {
    let entries;
    try {
      entries = await io.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (depth < 3 && entry.isDirectory() && (depth === 0 ? /^\d{4}$/ : /^\d{2}$/).test(entry.name)) {
        if (!candidates || candidates.dirs.has(file)) await visit(file, depth + 1);
      } else if (depth === 3 && entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) {
        if (candidates && !candidates.includes(file)) continue;
        try {
          const stat = await io.stat(file, { bigint: true });
          files.push({ file, mtime: stat.mtimeNs ?? stat.mtimeMs, stamp: tailStamp(stat) });
        } catch { /* disappeared */ }
      }
    }
  }
  await visit(path.join(home, 'sessions'), 0);
  return files.sort((a, b) => Number(b.mtime - a.mtime));
}

async function readRolloutTail(file, io, nowMs) {
  let newest = null;
  let handle;
  try {
    handle = await io.open(file, 'r');
    const stat = await handle.stat({ bigint: true });
    const size = Number(stat.size);
    const start = Math.max(0, size - TAIL_BYTES);
    const bytes = Buffer.alloc(Math.min(size, TAIL_BYTES));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);
    if (bytesRead !== bytes.length) return undefined;
    let tail = bytes.subarray(0, bytesRead).toString('utf8');
    if (start) tail = tail.slice(tail.indexOf('\n') + 1);
    for (const line of tail.split('\n')) {
      if (!line.includes('"token_count"') || !line.includes('"rate_limits"')) continue;
      try {
        const e = JSON.parse(line);
        const limits = e.payload?.rate_limits;
        if (e.type !== 'event_msg' || e.payload?.type !== 'token_count' || !limits
          || (limits.limit_id && limits.limit_id !== 'codex')) continue;
        const windows = windowsFromLimits(limits, nowMs);
        if (!windows.length || !stamp(e.timestamp) || (newest && stamp(newest.updatedAt) >= stamp(e.timestamp))) continue;
        newest = {
          windows,
          planType: typeof limits.plan_type === 'string' ? limits.plan_type : null,
          source: 'rollout',
          updatedAt: e.timestamp,
        };
      } catch { /* truncated or malformed event */ }
    }
    // The file may have been replaced between discovery and open. Only the
    // handle identifies the bytes just read. A successful empty tail counts.
    return { stamp: tailStamp(stat), sample: newest };
  } catch { return undefined; /* a failed read can be tried again on fallback */ }
  finally {
    try {
      await handle?.close();
    } catch { /* a close failure must not hide the other plans */ }
  }
}

async function readRolloutSample(home, io, nowMs, { candidates, tails = new Map(), full = false } = {}) {
  const files = await newestRollouts(home, io, full ? null : candidates);
  if (!full && tails.size) {
    // A tail can leave the newest eight and return without changing.
    const current = new Map(files.map(item => [item.file, item.stamp]));
    for (const [file, held] of tails) if (current.get(file) !== held.stamp) tails.delete(file);
  }
  let newest = null;
  for (const { file, stamp: version } of files.slice(0, ROLLOUT_LIMIT)) {
    let held = tails.get(file);
    if (held?.stamp !== version) {
      tails.delete(file);
      held = await readRolloutTail(file, io, nowMs);
      // A fallback may retry a failed candidate, or find a log outside the set.
      if (held && candidates?.includes(file)) tails.set(file, held);
    }
    const sample = held?.sample;
    if (sample && (!newest || stamp(sample.updatedAt) > stamp(newest.updatedAt))) newest = sample;
  }
  return newest;
}

function resetCredits(body, nowMs) {
  if (!Number.isSafeInteger(body?.available_count) || body.available_count < 0) return null;
  const expiries = (Array.isArray(body.credits) ? body.credits : [])
    .filter((c) => c?.status === 'available').map((c) => stamp(c.expires_at) / 1000)
    .filter((s) => s > nowMs / 1000);
  return {
    available: body.available_count,
    nextExpiresAt: body.available_count && expiries.length ? Math.min(...expiries) : null,
  };
}

function cursorWindow(body) {
  const p = body?.planUsage;
  if (!p) return null;
  let pct = null;
  if (finite(p.totalPercentUsed)) pct = p.totalPercentUsed;
  else if (finite(p.includedSpend) && finite(p.limit) && p.limit > 0) pct = p.includedSpend / p.limit * 100;
  if (pct === null) return null;
  const endMs = Number(body.billingCycleEnd);
  return {
    kind: 'monthly',
    usedPct: pct,
    includedPct: pct,
    autoPct: finite(p.autoPercentUsed) ? p.autoPercentUsed : null,
    apiPct: finite(p.apiPercentUsed) ? p.apiPercentUsed : null,
    resetsAt: endMs > 0 && Number.isFinite(endMs) ? endMs / 1000 : null,
    windowMinutes: null,
    used: finite(p.includedSpend) ? p.includedSpend / 100 : null,
    limit: finite(p.limit) ? p.limit / 100 : null,
    unit: 'USD',
  };
}


// Cache the promise before starting work so overlapping callers share the
// pending read as well as its answer. No caller can observe an empty result.
function createRequestCache(now) {
  const entries = new Map();
  return async function cachedRequest(key, identity, request) {
    const prior = entries.get(key);
    if (prior && now() - prior.at < COOLDOWN_MS) {
      if (prior.identity !== identity) {
        return { value: null, reason: 'CLI sign-in changed; retry after the one-minute cooldown.' };
      }
      return prior.result;
    }
    const result = Promise.resolve().then(request);
    entries.set(key, { at: now(), identity, result });
    return result;
  };
}

// Gemini (Google's Antigravity CLI, `agy`): `agy -p /usage --output-format json` is answered by the CLI itself (no
// model turn, no tokens) with the account's quota groups, each a weekly and a 5-hour bucket of `remaining_fraction`
// and `reset_time` (measured on agy 1.5.14, 2026-11-23). Harbor runs it on demand,
// through the shared one-minute cooldown, bounded to 10 seconds, with the CLI's self-updater switched off, and never
// reads or passes the CLI's credentials. The window kinds match the Claude rows.
const GEMINI_WINDOWS = { '5h': ['fiveHour', 300], weekly: ['weekly', 10080] };
function geminiBuckets(body, pool) {
  const groups = body?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  // agy 1.6.4 dropped the 4 from the displayed names. Prefer the bucket id.
  const group = groups.find(g => Array.isArray(g?.buckets) && g.buckets.some(b => b?.id === pool + '-' + b?.window))
    || (pool === 'gemini' && groups.find(g => /^gemini models$/i.test(g?.name) || /gemini (?:4 )?neon/i.test(g?.description)));
  return Array.isArray(group?.buckets) ? group.buckets : [];
}

function geminiWindow(suffix, bucket) {
  const kind = GEMINI_WINDOWS[suffix];
  if (!kind || bucket?.disabled || !finite(bucket?.remaining_fraction)) return null;
  const reset = stamp(bucket.reset_time);
  return { kind: kind[0], windowMinutes: kind[1], usedPct: Math.max(0, Math.min(100, (1 - bucket.remaining_fraction) * 100)),
    resetsAt: reset > 0 ? Math.floor(reset / 1000) : null, rolled: false };
}

function geminiWindows(body, pool = 'gemini') {
  const windows = (geminiBuckets(body, pool) || []).map(b => geminiWindow(b?.window, b)).filter(Boolean);
  return windows.length ? windows.sort((a, b) => a.windowMinutes - b.windowMinutes) : null;
}

// A redraw dates the session, never its allowances. Two sessions may each
// have the newest reading for a different window of the same account.
const STATUS_LINE_MS = 3 * 60_000;
// A look nobody asked for (the rail's refresh, once a minute) starts agy for an account no more often than Harbor renews an
// idle Claude plan (usage.js). Between two, what was last read stays up with its time.
const GEMINI_QUIET_MS = 30 * 60_000;
async function statusLineUsage(contextDir, nowMs, io, platform, identities) {
  const accounts = new Map();
  const files = new Set(await io.readdir(contextDir).catch(() => []));
  for (const name of identities.keys()) if (!files.has(name)) identities.delete(name);
  for (const name of files) {
    if (!/^gemini-[0-9a-f-]{36}\.json$/i.test(name)) continue;
    const file = path.join(contextDir, name);
    try {
      // An idle chat still owns its cost and pool. Keep only those facts for an
      // unchanged old file, never its allowances. The tee replaces files by rename.
      const stat = await io.stat(file);
      const stamp = [stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size].join(':');
      const fresh = nowMs - stat.mtimeMs <= STATUS_LINE_MS;
      let identity = identities.get(name);
      let record;
      if (fresh || identity?.stamp !== stamp) {
        record = JSON.parse(await io.readFile(file, 'utf8'));
        if (!record.home) continue;
        const pool = /^([a-z0-9-]+)-(5h|weekly)$/.exec(record.quotaBucket)?.[1] || null;
        identity = { stamp, key: folderKey(record.home, platform), pool, cost: finite(record.cost) ? record.cost : null };
        identities.set(name, identity);
      }
      const { key, pool, cost } = identity;
      const seen = accounts.get(key) || { buckets: new Map(), sessions: {} };
      accounts.set(key, seen);
      seen.sessions[name.slice(7, -5)] = { pool, cost };
      if (!fresh) continue;
      const written = record.writtenAtMs ?? record.quotaAtMs;
      if (written <= nowMs && nowMs - written <= STATUS_LINE_MS && written >= (seen.written || 0)) {
        Object.assign(seen, { written, pool, planType: record.planType, cost });
      }
      for (const [id, bucket] of Object.entries(record.quota || {})) {
        const atMs = record.bucketTimes?.[id] ?? record.quotaAtMs;
        if (atMs <= nowMs && nowMs - atMs <= STATUS_LINE_MS && atMs > (seen.buckets.get(id)?.atMs || 0)) {
          seen.buckets.set(id, { bucket, atMs });
        }
      }
    } catch { /* being replaced: the next look has it */ }
  }
  return accounts;
}

function runAgyUsage(bin, agyHome, account = null) {
  return new Promise((resolve) => {
    const { execFile } = require('node:child_process');
    const root = account ? null : agyHome;
    let signedOut = false;
    const args = [...geminiAccountArgs(account), '-p', '/usage', '--output-format', 'json', '--settings', '{"disableSlashCommands":false}'];
    const child = execFile(bin, args, {
      cwd: account || root || undefined,
      env: { ...geminiChildEnv(process.env, { root, account }), ...(root ? { HOME: root } : {}) },
      windowsHide: true, timeout: 10_000, maxBuffer: 1 << 20, encoding: 'utf8',
    }, (error, stdout, stderr) => resolve({ error, stderr, stdout: String(stdout || ''), signedOut }));
    // Signed out, agy prints a sign-in link and waits for a code nobody will type, so that is the answer.
    let said = '';
    child.stderr?.on('data', (text) => {
      if (signedOut) return;
      said = (said + text).slice(-2000);
      if (/Authentication required/i.test(said)) { signedOut = true; child.kill(); }
    });
  });
}

function createPlanUsageProvider({
  usageProvider,
  profiles = [],
  io = fs.promises,
  codexLogs = () => null,
  livePanes = () => [],
  home = os.homedir(),
  env = process.env,
  platform = process.platform,
  now = Date.now,
  fetchImpl = globalThis.fetch,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  configuredBin, onGeminiPlans, runGeminiUsage = runAgyUsage,
} = {}) {
  let flight;
  const cachedRequest = createRequestCache(now);
  const offline = env.HARBOR_E2E === '1' || env.HARBOR_NO_USAGE_FETCH === '1';

  async function readJson(file) {
    try {
      return JSON.parse(await io.readFile(file, 'utf8'));
    } catch {
      return null;
    }
  }

  function tokenReason(token, provider) {
    if (offline) return 'Online usage checks are disabled.';
    if (typeof token !== 'string' || !token) return 'No CLI access token is available.';
    const exp = jwtClaims(token).exp;
    if (finite(exp) && exp * 1000 <= now()) return `Login token expired; it refreshes the next time ${provider} runs.`;
    return null;
  }

  // Credentials go only to fixed provider routes. Refuse redirects so neither
  // the bearer token nor the account header can travel to another host.
  async function request(url, token, accountId, normalize) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimer(() => {
        controller.abort();
        resolve({ value: null, reason: 'Usage endpoint timed out after 10 seconds.' });
      }, 10_000);
    });
    const operation = (async () => {
      try {
        const headers = { authorization: `Bearer ${token}` };
        const options = { method: 'GET', headers, signal: controller.signal, redirect: 'error' };
        if (url === CURSOR_USAGE_URL) {
          options.method = 'POST';
          options.body = '{}';
          headers['content-type'] = 'application/json';
          headers['connect-protocol-version'] = '1';
          headers['x-cursor-client-type'] = 'cli';
        } else {
          headers['user-agent'] = 'codex-cli';
          if (accountId) headers['ChatGPT-Account-Id'] = accountId;
        }
        const response = await fetchImpl(url, options);
        if (!response.ok) {
          const status = Number.isInteger(response.status) ? ` (HTTP ${response.status})` : '';
          return { value: null, reason: `Usage endpoint refused the read${status}.` };
        }
        const value = normalize(await response.json(), now());
        return { value, reason: value ? null : 'Usage endpoint returned no readable plan data.' };
      } catch {
        // Response text and exception messages can contain credentials.
        return { value: null, reason: 'Usage endpoint could not be read.' };
      }
    })();
    try {
      return await Promise.race([deadline, operation]);
    } finally {
      clearTimer(timer);
    }
  }

  // `identitySeed` names the account when the token alone does not: a Cursor
  // API-key sign-in mints a new hour-long token on every exchange, and each new
  // token would otherwise read as "sign-in changed" inside the cooldown.
  async function remote(key, url, token, accountId, normalize, identitySeed) {
    const reason = tokenReason(token, url === CURSOR_USAGE_URL ? 'cursor' : 'codex');
    if (reason) return { value: null, reason };
    const identity = hash(identitySeed || `${token}\0${accountId || ''}`);
    return cachedRequest(key, identity, () => request(url, token, accountId, normalize));
  }

  // A Cursor User API key (Pat's choice, 2026-10-13) is traded for a token at
  // Cursor's own fixed route, exactly as cursor-agent does. Those tokens last ONE
  // hour and cursor-agent renews its stored copy only while it runs, so between
  // runs the stored token is usually expired; reading that as "usage unknown"
  // would send every mechanical job to Claude, so nothing would run Cursor, so
  // nothing would renew it. The traded token stays in memory: a reader inside the
  // Claude Code container (bin/harbor-lean) that wrote auth.json would fork it.
  let traded = null;
  function cursorKeyToken(apiKey) {
    const keyHash = hash(`cursor-api-key\0${apiKey}`);
    if (traded?.keyHash === keyHash && (traded.pending || traded.exp * 1000 - now() > CURSOR_TOKEN_MARGIN_MS)) {
      return traded.pending || Promise.resolve({ token: traded.token, reason: null });
    }
    const pending = exchangeCursorKey(apiKey).then((result) => {
      traded = result.token ? { keyHash, token: result.token, exp: result.exp } : null;
      return result;
    });
    traded = { keyHash, pending };
    return pending;
  }

  async function exchangeCursorKey(apiKey) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimer(() => {
        controller.abort();
        resolve({ token: null, reason: 'Cursor API key exchange timed out after 10 seconds.' });
      }, 10_000);
    });
    const operation = (async () => {
      try {
        const response = await fetchImpl(CURSOR_EXCHANGE_URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: '{}',
          signal: controller.signal,
          redirect: 'error',
        });
        if (response.status === 401 || response.status === 403) {
          return {
            token: null,
            refused: true,
            reason: `Cursor refused its stored API key (HTTP ${response.status}); it may have been revoked. Make a new one at cursor.com/dashboard/api and sign in with it.`,
          };
        }
        if (!response.ok) {
          const status = Number.isInteger(response.status) ? ` (HTTP ${response.status})` : '';
          return { token: null, reason: `Cursor API key exchange failed${status}.` };
        }
        const body = await response.json();
        const token = typeof body?.accessToken === 'string' && body.accessToken ? body.accessToken : null;
        if (!token) return { token: null, reason: 'Cursor API key exchange returned no token.' };
        const exp = jwtClaims(token).exp;
        return { token, exp: finite(exp) ? exp : now() / 1000 + 3600, reason: null };
      } catch {
        // Response text and exception messages can contain credentials.
        return { token: null, reason: 'Cursor API key exchange could not be completed.' };
      }
    })();
    try {
      return await Promise.race([deadline, operation]);
    } finally {
      clearTimer(timer);
    }
  }

  function endpointSample(body, time) {
    const windows = windowsFromLimits(body?.rate_limit, time, true);
    if (!windows.length) return null;
    return {
      windows,
      planType: typeof body.plan_type === 'string' ? body.plan_type : null,
      source: 'endpoint',
      updatedAt: new Date(time).toISOString(),
    };
  }

  // Remember a fallback's own event time, never the time we looked for it.
  // A failed endpoint still gets its ordinary retry on every eligible call.
  const readings = new Map();
  async function codexPlan(dir, time, store, logs) {
    const auth = await readJson(path.join(dir, 'auth.json'));
    const claims = jwtClaims(auth?.tokens?.id_token);
    const token = auth?.tokens?.access_token;
    const accountId = typeof auth?.tokens?.account_id === 'string' ? auth.tokens.account_id : null;
    // A sessions store shared by two Codex homes (one account's `sessions` linked to
    // another's, so the rail shows every account's history) holds rollouts from BOTH
    // logins, and a rollout's rate_limits name no account. Sampling it would show
    // whichever account ran last under every plan, so a shared store is never sampled:
    // each plan asks the usage endpoint with its own token instead.
    const identity = hash(JSON.stringify([store, accountId, claims.sub, claims.email, accountId ? null : token]));
    if (!store || readings.get(dir)?.identity !== identity) readings.delete(dir);
    const reading = readings.get(dir) || { identity, tails: new Map(), fallback: null };
    if (store) readings.set(dir, reading);
    const candidates = store && candidatePaths(path.join(dir, 'sessions'), time, logs);
    const local = { candidates, tails: reading.tails };
    let sample = store ? await readRolloutSample(dir, io, time, local) : null;
    const needsUsage = !sample || time - stamp(sample.updatedAt) > STALE_MS;
    const [usage, credits] = await Promise.all([
      needsUsage ? remote(`${dir}:usage`, CODEX_USAGE_URL, token, accountId, endpointSample) : null,
      remote(`${dir}:resets`, CODEX_RESETS_URL, token, accountId, resetCredits),
    ]);
    if (usage?.value && (!sample || stamp(usage.value.updatedAt) >= stamp(sample.updatedAt))) sample = usage.value;
    if (store && needsUsage && !usage?.value) {
      let held = reading.fallback;
      if (!held || time < held.at || time - held.at >= FALLBACK_WALK_MS) {
        const found = await readRolloutSample(dir, io, time, { ...local, full: true });
        held = { at: time, sample: found };
        reading.fallback = held;
      }
      if (held.sample && (!sample || stamp(held.sample.updatedAt) > stamp(sample.updatedAt))) sample = held.sample;
    }
    // Do not regress to an older fallback when a log leaves the candidates.
    const held = reading.fallback;
    if (held && sample?.source === 'rollout' && stamp(sample.updatedAt) > stamp(held.sample?.updatedAt)) held.sample = sample;
    let resets = credits.value;
    let resetsReason = credits.reason;
    // The cached count is authoritative only until its first known expiry.
    // A minimum expiry alone cannot tell us how many credits have expired.
    if (resets?.nextExpiresAt && resets.nextExpiresAt <= now() / 1000) {
      resets = null;
      resetsReason = 'Cached reset credits have expired; refresh after the one-minute cooldown.';
    }
    const stale = !!sample && now() - stamp(sample.updatedAt) > STALE_MS;
    // Cached windows can expire during the cooldown too.
    const windows = (sample?.windows || []).map((window) => {
      if (finite(window.resetsAt) && window.resetsAt < now() / 1000) {
        return { ...window, usedPct: 0, resetsAt: null, rolled: true };
      }
      return { ...window };
    });
    let reason = sample && !stale ? null : usage?.reason || null;
    if (!sample && !reason) reason = 'No readable Codex usage sample.';
    if (stale && !reason) reason = 'Usage sample is older than three minutes.';
    return {
      provider: 'codex',
      id: `codex:${hash(dir).slice(0, 16)}`,
      label: codexHomeLabel(dir),
      email: typeof claims.email === 'string' ? claims.email : null,
      planType: sample?.planType || null,
      windows,
      resets,
      resetsReason,
      source: sample?.source || null,
      updatedAt: sample?.updatedAt || null,
      stale,
      unavailable: !sample,
      reason,
    };
  }

  // The last GOOD Cursor reading, with its time (Pat, 2026-11-23: an unreadable read must not keep Cursor off while
  // there is headroom). Each good reading is saved in the shared state
  // folder; a failed read hands it back with whether the sign-in key is stored, and provider-lean.cjs routes on it
  // (Cursor stays on when the key is stored and that reading was under 90%). Usage numbers only, never a credential.
  const cursorLastFile = env.HARBOR_CURSOR_LAST_FILE || path.join(home, '.harbor', 'cursor-usage-last.json');
  async function cursorLastGood() {
    const saved = await readJson(cursorLastFile);
    if (!(saved && finite(saved.monthlyPct) && saved.monthlyPct >= 0 && typeof saved.at === 'string' && !Number.isNaN(Date.parse(saved.at)))) return null;
    // The two pools ride with the reading (2026-11-24, OO 695), so a failed live read cannot route onto a spent pool.
    return { monthlyPct: saved.monthlyPct, at: saved.at,
      ...(finite(saved.autoPct) ? { autoPct: saved.autoPct } : {}), ...(finite(saved.apiPct) ? { apiPct: saved.apiPct } : {}),
      ...(finite(saved.resetsAt) ? { resetsAt: saved.resetsAt } : {}) };
  }
  async function saveCursorLastGood(sample) {
    const monthly = (sample?.windows || []).find((w) => w && w.kind === 'monthly');
    if (!monthly || !finite(monthly.usedPct) || typeof sample.updatedAt !== 'string') return;
    try {
      const prior = await readJson(cursorLastFile);
      // Harbor reads every few minutes: an unchanged reading is rewritten only when the saved one is 10 minutes old.
      if (prior && prior.monthlyPct === monthly.usedPct && prior.apiPct === monthly.apiPct && prior.autoPct === monthly.autoPct && now() - Date.parse(prior.at) < 10 * 60_000) return;
      await io.mkdir(path.dirname(cursorLastFile), { recursive: true });
      const tmp = `${cursorLastFile}.${process.pid}.tmp`;
      await io.writeFile(tmp, JSON.stringify({ monthlyPct: monthly.usedPct, at: sample.updatedAt,
        ...(finite(monthly.autoPct) ? { autoPct: monthly.autoPct } : {}), ...(finite(monthly.apiPct) ? { apiPct: monthly.apiPct } : {}),
        ...(finite(monthly.resetsAt) ? { resetsAt: monthly.resetsAt } : {}) }));
      await io.rename(tmp, cursorLastFile);
    } catch { /* best effort: the next good read writes it */ }
  }

  async function cursorPlan() {
    const file = cursorAuthFile(home, env, platform);
    const auth = await readJson(file);
    // A build that defaults to the OS secret store (2026.11.22, 2026.12.10) leaves only this marker in auth.json: the
    // sign-in is in auth.dpapi, which Harbor does not read. Say that, instead of a bare "usage could not be read".
    if (auth?.storedIn === 'os-secret-store' && !auth.accessToken && !auth.apiKey) {
      const moved = 'Cursor moved its sign-in into the Windows secret store, where Harbor cannot read it. Put it back with cursor-login.mjs apikey (it runs with AGENT_CLI_CREDENTIAL_STORE=file).';
      return cursorShape({ email: null, login: { expiresAt: null, signedOut: moved, notice: null }, reason: moved });
    }
    let token = auth?.accessToken;
    const claims = jwtClaims(token);
    // A browser sign-in never renews itself: cursor-agent refreshes its token
    // only when an API key is stored beside it, and the access and refresh
    // tokens of a browser login share one expiry (60 days). So "it refreshes the
    // next time cursor runs" is false for it, and an expired one silently kept
    // every mechanical job off Cursor from 2026-10-11 until Pat noticed (2026-10-13).
    const login = offline ? { expiresAt: null, signedOut: null, notice: null } : cursorLogin(auth, claims);
    if (login.signedOut) {
      return cursorShape({ email: typeof claims.email === 'string' ? claims.email : null, login, reason: login.signedOut });
    }
    const apiKey = typeof auth?.apiKey === 'string' && auth.apiKey ? auth.apiKey : null;
    if (apiKey && !offline) {
      const exp = jwtClaims(token).exp;
      if (typeof token !== 'string' || !token || !finite(exp) || exp * 1000 - now() < CURSOR_TOKEN_MARGIN_MS) {
        const fresh = await cursorKeyToken(apiKey);
        if (!fresh.token) {
          const email = typeof claims.email === 'string' ? claims.email : null;
          return cursorShape({ email, login: { expiresAt: null, signedOut: fresh.refused ? fresh.reason : null, notice: null }, reason: fresh.reason,
            keyPresent: true, lastGood: fresh.refused ? null : await cursorLastGood() });
        }
        token = fresh.token;
      }
    }
    const seed = apiKey ? `cursor-api-key\0${apiKey}` : undefined;
    const result = await remote(`cursor:${file}`, CURSOR_USAGE_URL, token, null, (body, time) => {
      const window = cursorWindow(body);
      if (!window) return null;
      return {
        windows: [window],
        email: typeof body.email === 'string' ? body.email : null,
        updatedAt: new Date(time).toISOString(),
      };
    }, seed);
    const sample = result.value;
    if (sample) await saveCursorLastGood(sample);
    const email = sample?.email || (typeof claims.email === 'string' ? claims.email : null);
    // With usage checks off nothing was read, so nothing is said about the key or an earlier reading.
    return cursorShape({ email, sample, login, reason: result.reason,
      keyPresent: offline ? undefined : Boolean(apiKey), lastGood: sample || offline ? null : await cursorLastGood() });
  }

  // When the browser sign-in ends, and the notice Pat sees for the last week
  // before it does. An API-key sign-in renews itself, so it has neither.
  function cursorLogin(auth, claims) {
    const exp = finite(claims.exp) ? claims.exp : null;
    if (!auth?.accessToken || exp === null || (typeof auth.apiKey === 'string' && auth.apiKey)) {
      return { expiresAt: null, signedOut: null, notice: null };
    }
    const day = new Date(exp * 1000).toISOString().slice(0, 10);
    if (exp * 1000 <= now()) {
      return {
        expiresAt: exp,
        signedOut: `Cursor is signed out: its sign-in expired on ${day} and does not renew itself. Sign in again with cursor-agent login.`,
        notice: null,
      };
    }
    const daysLeft = (exp * 1000 - now()) / 86_400_000;
    const notice = daysLeft <= CURSOR_SIGN_IN_WARN_DAYS
      ? `Cursor's sign-in ends on ${day} and does not renew itself. Sign in again before then with cursor-agent login.`
      : null;
    return { expiresAt: exp, signedOut: null, notice };
  }

  function cursorShape({ email, sample = null, login, reason, keyPresent, lastGood = null }) {
    return {
      provider: 'cursor',
      id: 'cursor:default',
      label: 'Cursor',
      email,
      planType: null,
      windows: sample?.windows || [],
      resets: null,
      source: sample ? 'endpoint' : null,
      updatedAt: sample?.updatedAt || null,
      unavailable: !sample,
      reason,
      signedOut: Boolean(login.signedOut),
      signInExpiresAt: login.expiresAt,
      signInNotice: login.notice,
      ...(keyPresent === undefined ? {} : { keyPresent: Boolean(keyPresent) }),
      lastGood: lastGood || null,
    };
  }
  // Where Gemini's CLI is: the one shared resolver (gemini-config.js); no CLI found means no Gemini row at all.
  function geminiConfig() {
    return resolveGeminiConfig({ env, home, platform, io, configuredBin });
  }

  // One row for the sign-in this Windows user has and one for each profile that is an account of its own. A single profile
  // on another folder is the only account there is, so the first row then stands for nobody and is left out.
  const identities = new Map();
  let geminiFlight;
  function geminiPlans({ manual = false, quiet = false } = {}) {
    if (manual || quiet) return readGeminiPlans(manual, quiet);
    geminiFlight ??= readGeminiPlans(false).finally(() => { geminiFlight = null; });
    return geminiFlight;
  }

  async function readGeminiPlans(manual, quiet = false) {
    const cfg = await geminiConfig();
    if (!cfg) return [];
    const named = profiles.filter(p => p?.provider === 'gemini');
    const seen = offline ? new Map() : await statusLineUsage(contextDirFromEnv(env), now(), io, platform, identities);
    return Promise.all((named.length ? named : [{}]).map(profile => {
      const account = geminiAccountRoot(profile.configHome, { home, platform });
      return geminiPlan(cfg, { manual, quiet, seen: seen.get(folderKey(account || home, platform)), profile, account });
    }));
  }

  const meterId = (profile, account) => account ? 'gemini:' + profile.id : 'gemini:default';
  const geminiKnown = new Map();
  async function geminiPlan(cfg, { profile, seen, account, manual, quiet }) {
    const id = meterId(profile, account);
    const label = profile.label || profile.id || 'Gemini';
    const key = folderKey(account || home, platform);
    if (!geminiKnown.has(key)) geminiKnown.set(key, { windows: new Map(), signedOutMs: 0, askedMs: -Infinity });
    const known = geminiKnown.get(key);
    const current = seen?.pool || 'gemini';
    const pools = new Set([current, ...Object.values(seen?.sessions || {}).map(s => s.pool).filter(Boolean)]);
    const observe = (pool, suffix, bucket, atMs) => {
      if (!GEMINI_WINDOWS[suffix] || (!bucket?.disabled && !finite(bucket?.remaining_fraction))) return;
      const name = pool + '-' + suffix;
      if (atMs > known.signedOutMs && !(known.windows.get(name)?.atMs > atMs)) {
        known.windows.set(name, { window: geminiWindow(suffix, bucket), atMs });
      }
    };
    const reading = (pool, suffix) => {
      const row = known.windows.get(pool + '-' + suffix);
      return row && (quiet || now() - row.atMs <= STATUS_LINE_MS) && row.atMs > known.signedOutMs ? row : null;
    };
    const suffixes = Object.keys(GEMINI_WINDOWS);
    const sample = (pool, allowOld = false) => {
      const fresh = suffixes.map(suffix => reading(pool, suffix)).filter(row => row?.window && (allowOld || now() - row.atMs <= STATUS_LINE_MS));
      const windows = fresh.map(({ window }) => window.resetsAt && window.resetsAt * 1000 <= now()
        ? { ...window, usedPct: 0, resetsAt: null, rolled: true } : window);
      return { windows, unavailable: !windows.length,
        updatedAt: fresh.length ? new Date(Math.min(...fresh.map(r => r.atMs))).toISOString() : null };
    };
    const shape = (reason, signedOut = false) => {
      const samples = Object.fromEntries([...pools].map(pool => [pool, sample(pool)]));
      const main = quiet ? sample(current, true) : samples[current];
      return {
        provider: 'gemini', id, account: profile.id || null, label, email: profile.email || null,
        planType: signedOut ? null : seen?.planType || null, pool: current,
        ...(finite(seen?.cost) && !signedOut ? { cost: seen.cost } : {}),
        ...(!signedOut && seen?.sessions ? { sessions: seen.sessions, pools: samples } : {}),
        ...main, resets: null, source: main.unavailable ? null : 'cli',
        reason: main.unavailable ? reason : null, ...(signedOut ? { signedOut: true } : {}),
      };
    };
    if (offline) return shape('Online usage checks are disabled.');
    try { nativeAgy(cfg.bin, platform); } catch (error) { return shape(error.message); }
    for (const pool of pools) for (const suffix of suffixes) {
      const row = seen?.buckets.get(pool + '-' + suffix);
      if (row) observe(pool, suffix, row.bucket, row.atMs);
    }
    const complete = [...pools].every(pool => suffixes.every(suffix => {
      const row = reading(pool, suffix);
      return row && now() - row.atMs <= STATUS_LINE_MS && (!row.window || row.window.resetsAt * 1000 > now());
    }));
    if (!manual && complete) return shape('No enabled Gemini usage windows.');
    const signedOut = `${label} is signed out. Open Setup and sign in with Google for this plan.`;
    if (quiet && now() - known.askedMs < GEMINI_QUIET_MS) {
      const out = known.signedOutMs && [...pools].every(pool => sample(pool).unavailable);
      return shape(out ? signedOut : 'No reading yet. Open the plans to read it now.', Boolean(out));
    }
    known.askedMs = now();
    const result = await cachedRequest(`gemini:${key}`, `${cfg.bin}\0${account || cfg.agyHome || ''}`, async () => {
      const run = await runGeminiUsage(cfg.bin, cfg.agyHome, account);
      if (run.signedOut) return { signedOut: true, atMs: now() };
      let body = null;
      try { body = JSON.parse(run.stdout); } catch { body = null; }
      const failure = [run.stderr, run.error?.message, body ? JSON.stringify(body.error) : run.stdout].join(' ');
      if (/sign(?:ed)? (?:in|out)|unauthenticated|authentication (?:required|failed)|invalid_grant|(?:token|login|credential|session).*expired|\b401\b/i.test(failure)) {
        return { signedOut: true, atMs: now() };
      }
      if (body?.command?.data?.groups) return { body, atMs: now() };
      if (run.error?.killed) return { reason: 'Gemini usage read timed out after 10 seconds.' };
      return { reason: 'Gemini CLI reported no usage windows.' };
    });
    if (result.signedOut) known.signedOutMs = result.atMs;
    for (const pool of pools) for (const bucket of geminiBuckets(result.body, pool) || []) {
      observe(pool, bucket?.window, bucket, result.atMs);
    }
    if (known.signedOutMs && !(result.atMs > known.signedOutMs) && [...pools].every(pool => sample(pool).unavailable)) return shape(signedOut, true);
    return shape(result.reason || 'Gemini CLI reported no usage windows.');
  }

  async function collect({ manual = false } = {}) {
    if (env.HARBOR_PLAN_USAGE_FIXTURE) {
      const fixture = await readJson(env.HARBOR_PLAN_USAGE_FIXTURE);
      if (!Array.isArray(fixture?.plans) || !fixture.plans.every((p) => p && ['claude', 'codex', 'cursor', 'gemini'].includes(p.provider)
        && typeof p.id === 'string' && typeof p.label === 'string' && Array.isArray(p.windows)
        && p.windows.every((w) => w && typeof w.kind === 'string' && (w.usedPct == null || finite(w.usedPct))))) {
        throw new Error('Plan usage fixture is unreadable or invalid.');
      }
      for (const profile of profiles.filter(p => p.provider === 'gemini')) {
        const id = meterId(profile, geminiAccountRoot(profile.configHome, { home, platform }));
        const row = fixture.plans.find(plan => plan.provider === 'gemini' && plan.id === id);
        if (row) row.account = profile.id;
      }
      return fixture;
    }
    const time = now();
    // Share the existing provider's independent per-account timeout budget.
    const plans = Promise.all(profiles.filter((p) => !p.provider || p.provider === 'claude').map(async (p) => {
      let sample;
      try {
        // Opening this menu or pressing its Refresh is the user's own
        // refresh: it may retry a failing or refused read (usage.js).
        sample = await usageProvider.getUsage(p.id, { manual });
      } catch {
        sample = { unavailable: true, reason: 'Claude usage could not be read.' };
      }
      const windows = [['fiveHour', 300], ['weekly', 10080]]
        .filter(([kind]) => finite(sample?.[`${kind}Pct`]))
        .map(([kind, windowMinutes]) => ({
          kind,
          windowMinutes,
          usedPct: sample[`${kind}Pct`],
          resetsAt: sample[`${kind}ResetsAt`] || null,
          rolled: !!sample[`${kind}Rolled`],
        }));
      // A plan whose login has ended shows no numbers, only that it is signed
      // out and what to do (usage.js loginFromCredentials, 2026-12-19); one
      // ending within three days keeps its numbers and gains the warning line
      // the menu already draws for Cursor's sign-in.
      const notice = loginNotice(sample?.login, time);
      if (notice?.state === 'ended') windows.length = 0;
      let reason = notice?.state === 'ended' ? notice.text : (sample?.reason || null);
      if (!reason) {
        if (!windows.length) reason = 'No Claude plan windows reported.';
        else if (!stamp(sample.updatedAt)) reason = 'Usage sample has no timestamp.';
        else if (time - stamp(sample.updatedAt) > STALE_MS) reason = sample.staleReason ? `Usage sample is older than three minutes: ${sample.staleReason}.` : 'Usage sample is older than three minutes.';
      }
      return {
        provider: 'claude',
        id: p.id,
        label: p.label || p.id,
        email: sample?.email || null,
        planType: null,
        windows,
        resets: null,
        source: 'claude-usage',
        updatedAt: sample?.updatedAt || null,
        stale: !!windows.length && (!stamp(sample?.updatedAt) || time - stamp(sample.updatedAt) > STALE_MS),
        unavailable: !windows.length,
        reason,
        // Only when there is a login to speak of, so a plan without one keeps
        // exactly the shape it always had.
        ...(finite(sample?.login?.endsAt) ? { signInExpiresAt: sample.login.endsAt } : {}),
        ...(notice?.state === 'ended' ? { signedOut: true } : {}),
        // Numbers read with a Keychain login on another plan than the home's say so
        // on the row too (usage.js planMismatch), not only in a tooltip.
        ...(notice?.state === 'ending' || sample?.planMismatchNote
          ? { signInNotice: [notice?.state === 'ending' ? notice.text : null, sample?.planMismatchNote].filter(Boolean).join('. ') }
          : {}),
      };
    }));
    const [claudePlans, codexPlans, cursor, gemini] = await Promise.all([plans, allCodexPlans(time), cursorPlan(), geminiPlans({ manual })]);
    onGeminiPlans?.(gemini);
    return { generatedAt: new Date(now()).toISOString(), plans: [...claudePlans, ...codexPlans, cursor, ...gemini] };
  }

  // The rail, Team and the plans menu can all arrive together. Share the
  // discovery and sample, projecting private home paths only for local callers.
  let codexFlight;
  async function allCodexPlans(time, withHome = false) {
    codexFlight ??= readCodexPlans(time).finally(() => { codexFlight = null; });
    const plans = await codexFlight;
    return withHome ? plans : plans.map(({ home, ...plan }) => plan);
  }
  async function readCodexPlans(time) {
    const homes = await discoverCodexHomes({ io, home, env, profiles, platform });
    const stores = await Promise.all(homes.map(async (dir) => {
      try {
        const store = await io.realpath(path.join(dir, 'sessions'));
        return platform === 'win32' ? store.toLowerCase() : store;
      } catch {
        return null;
      }
    }));
    for (const dir of readings.keys()) if (!homes.includes(dir)) readings.delete(dir);
    // An open writer may resume a much older log without a watch event.
    // Another fresh sample would mask it and prevent an endpoint lookup.
    const live = new Set((livePanes() || []).map(pane => typeof pane.agent_session === 'string'
      ? pane.agent_session : pane.agent_session?.value).filter(Boolean));
    const key = root => platform === 'win32' ? root.toLowerCase() : root;
    const byRoot = railCandidates(codexLogs() || [], live, key);
    const shared = (store) => !!store && stores.filter((other) => other === store).length > 1;
    return Promise.all(homes.map(async (dir, index) => {
      const logs = byRoot.get(key(path.join(dir, 'sessions'))) || [];
      const plan = await codexPlan(dir, time, shared(stores[index]) ? null : stores[index], logs);
      // The usage id identifies a meter. Only a configured profile id can launch.
      const same = (a, b) => platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
      const profile = profiles.find(p => p.provider === 'codex' && p.configHome && same(path.resolve(p.configHome), dir));
      if (profile) plan.account = profile.id;
      return { ...plan, home: dir };
    }));
  }
  return {
    // Codex plans alone, for bin/harbor-lean: the same reads the dropdown makes
    // (a rollout under three minutes old, else the usage endpoint) plus each
    // plan's reset credits, with no Claude or Cursor reads. Each plan also names
    // its codex home here, which the dropdown payload deliberately does not.
    async getCodexPlans() {
      if (env.HARBOR_PLAN_USAGE_FIXTURE) return (await collect()).plans.filter((p) => p.provider === 'codex');
      return allCodexPlans(now(), true);
    },
    // Gemini's accounts alone, for the team chart, each with the profile it belongs to.
    async getGeminiPlans(options) {
      return env.HARBOR_PLAN_USAGE_FIXTURE ? (await collect()).plans.filter(p => p.provider === 'gemini') : geminiPlans(options);
    },
    // Cursor alone, for bin/harbor-lean's mechanical-work route: one read-only
    // request to Cursor's own usage endpoint, no Claude or Codex reads.
    async getCursorPlan() {
      if (env.HARBOR_PLAN_USAGE_FIXTURE) return (await collect()).plans.find((p) => p.provider === 'cursor') || null;
      return cursorPlan();
    },
    getPlans(options = {}) {
      if (!flight) {
        flight = collect({ manual: options?.manual === true }).finally(() => {
          flight = null;
        });
      }
      return flight;
    },
  };
}

module.exports = { createPlanUsageProvider, createRequestCache, codexHomeLabel, discoverCodexHomes, readRolloutSample, windowsFromLimits, jwtClaims, resetCredits, cursorWindow, cursorAuthFile, geminiWindows, TAIL_BYTES };
