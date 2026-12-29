'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { profilesToHomes } = require('./accounts.js');
const { deriveDefaults } = require('../config/defaults.js');

const MISSING_FIELDS_REASON = 'Claude statusline payload did not include 5-hour usage, weekly usage, and cost';
const NO_SAMPLE_REASON = 'Claude usage is unavailable. Check Claude CLI sign-in or its statusline usage feed.';
const NOT_CLAUDE_REASON = 'Not a Claude account: its plan usage reports in the title-bar usage menu';

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

// A statusline sample only lands while that account is actively running, so a
// quiet account's numbers go stale. But a window whose resets_at has PASSED
// has definitionally reset: usage is 0% until something runs again. Roll it
// instead of showing 12-hour-old percentages (live-caught on a profile at 103%
// half a day after its window reset).
function rollExpiredWindows(result, nowMs) {
  const nowSec = nowMs / 1000;
  if (finiteNumber(result.fiveHourResetsAt) && nowSec > result.fiveHourResetsAt) {
    result.fiveHourPct = 0;
    result.fiveHourRolled = true;
    delete result.fiveHourResetsAt; // no active window until next use
  }
  if (finiteNumber(result.weeklyResetsAt) && nowSec > result.weeklyResetsAt) {
    result.weeklyPct = 0;
    result.weeklyRolled = true;
    delete result.weeklyResetsAt;
  }
  return result;
}

function usageFromStatuslinePayload(payload, { email, updatedAt, nowMs = Date.now() } = {}) {
  const fiveHourPct = payload?.rate_limits?.five_hour?.used_percentage;
  const weeklyPct = payload?.rate_limits?.seven_day?.used_percentage;
  const cost = payload?.cost?.total_cost_usd;
  if (![fiveHourPct, weeklyPct, cost].some(finiteNumber)) {
    // Nothing usable at all: honest unavailable, but keep the freshness stamp.
    return { unavailable: true, reason: MISSING_FIELDS_REASON, email, updatedAt };
  }
  if (![fiveHourPct, weeklyPct, cost].every(finiteNumber)) {
    // Render what exists; missing fields stay undefined and the tile shows
    // them as pending rather than hiding the account.
    const partial = { email, updatedAt, partial: true };
    if (finiteNumber(fiveHourPct)) partial.fiveHourPct = fiveHourPct;
    if (finiteNumber(weeklyPct)) partial.weeklyPct = weeklyPct;
    if (finiteNumber(cost)) partial.cost = cost;
    const fiveHourResetsAtP = payload?.rate_limits?.five_hour?.resets_at;
    const weeklyResetsAtP = payload?.rate_limits?.seven_day?.resets_at;
    if (finiteNumber(fiveHourResetsAtP)) partial.fiveHourResetsAt = fiveHourResetsAtP;
    if (finiteNumber(weeklyResetsAtP)) partial.weeklyResetsAt = weeklyResetsAtP;
    return rollExpiredWindows(partial, nowMs);
  }
  const result = { fiveHourPct, weeklyPct, cost, email, updatedAt };
  const fiveHourResetsAt = payload?.rate_limits?.five_hour?.resets_at;
  const weeklyResetsAt = payload?.rate_limits?.seven_day?.resets_at;
  if (finiteNumber(fiveHourResetsAt)) result.fiveHourResetsAt = fiveHourResetsAt;
  if (finiteNumber(weeklyResetsAt)) result.weeklyResetsAt = weeklyResetsAt;
  return rollExpiredWindows(result, nowMs);
}

async function readEmail(home, readFile) {
  try {
    const config = JSON.parse(await readFile(path.join(home, '.claude.json'), 'utf8'));
    return config?.oauthAccount?.emailAddress || null;
  } catch {
    return null;
  }
}

// WHEN THE PLAN'S LOGIN ITSELF ENDS (2026-12-19). Claude ends every CLI login a
// fixed time after sign-in, about four weeks: the sign-in answer carries
// `refresh_token_expires_in`, the CLI saves it as `refreshTokenExpiresAt`, and
// renewing the access token never moves it (the daily credential backups show
// the refresh token changing every day under an unchanged end date). When the
// end passes, the CLI's next renewal is refused and it blanks both tokens and
// writes `loginEnded: "time_limit"`; until then the last access token still
// works for its remaining hours (`workingUntil`). Read-only, the FILE only:
// the macOS Keychain fallback is left out on purpose, because this runs on
// every usage read and a Keychain prompt a minute is not acceptable; a Mac's
// plans simply report no login date. null when the file cannot be read, so a
// fixture home or a read error is never drawn as "signed out".
function loginFromCredentials(creds, nowMs) {
  const oauth = creds?.claudeAiOauth;
  if (!oauth || typeof oauth !== 'object') return null;
  const endsAt = finiteNumber(oauth.refreshTokenExpiresAt) ? oauth.refreshTokenExpiresAt : null;
  const dead = oauth.loginEnded != null || oauth.refreshToken === '' || (!oauth.refreshToken && !oauth.accessToken);
  const login = { endsAt, ended: dead || (endsAt !== null && endsAt <= nowMs) };
  if (oauth.loginEnded != null) login.endedReason = String(oauth.loginEnded);
  if (login.ended && !dead && finiteNumber(oauth.expiresAt) && oauth.expiresAt > nowMs) login.workingUntil = oauth.expiresAt;
  return login;
}

// One read per plan per minute at most, per process (desktop and phone server):
// fifteen plans cost fifteen reads of a ~2 KB file a minute in each, and a new
// sign-in shows on the rail within a minute.
const LOGIN_READ_TTL_MS = 60 * 1000;

// The statusline tee (installed 2026-07-17 in ~/.claude/statusline-command.sh)
// persists the freshest payload per account here on every statusline render.

// The statusline repaints only on interactive activity, so a session driving
// a background workflow fleet burns tokens for an hour without producing a
// single new sample (live-caught 2026-07-24: a meter sat frozen at the
// boot render, 1 percent, while her real 5-hour window was at 68 percent).
// When the freshest sample is older than this, Harbor asks the OAuth usage
// endpoint directly with that home's own token.
const STALE_AFTER_MS = 3 * 60 * 1000;
const REMOTE_COOLDOWN_MS = 60 * 1000; // per-account floor between endpoint hits
const LOG_CAP_BYTES = 256 * 1024; // usage-debug.log rotates to .1 past this
// With the window hidden or minimised nobody reads the meters, so a sample may
// get this old before the endpoint is asked again; showing the window reads at
// once. The desktop app reports it through setActivity(); a provider that is
// told nothing (the phone server, tests) counts as visible. A visible window
// keeps STALE_AFTER_MS for EVERY plan, also one with no pane open here: headless
// workers spend plans that have no pane.
const HIDDEN_STALE_AFTER_MS = 30 * 60 * 1000;
// A read that keeps failing (network, a 5xx, a bad answer, the Keychain) used to
// be repeated on the cooldown, so a failing plan was asked more often than a
// healthy one. Each failure in a row doubles the wait, up to the same quarter
// hour a 429 is given, and a success resets it. A 429 keeps its own wait below,
// and a missing or lapsed sign-in is a local file read that costs nothing, so
// neither backs off: a new sign-in must show within a minute.
const FAILURE_BACKOFF_BASE_MS = 60 * 1000;
const FAILURE_BACKOFF_MAX_MS = 15 * 60 * 1000;
const KEYCHAIN_STICKY_HINT = 'Harbor will not ask the Keychain again until you refresh the title-bar Plan usage menu.';

// A READING OLDER THAN THIS IS MARKED STALE WHERE IT IS SHOWN (2026-11-23).
// A session was started on Claude C because the rail said its week was at about
// 20%; it was at 99%. The rail had been drawing a statusline sample from Nov 21
// (the plan's last interactive prompt, two hours into its new week) for two
// days, in full colour, while headless workers and lanes, which never draw a
// statusline, burned the week to 100%. The direct read below was failing with
// HTTP 429 the whole time, and a Harbor restart that morning had emptied the
// only good reading it held. Within a window usage only goes up, so an old
// number is a floor, never the answer; the rail now says so (`stale`, with
// `staleReason`) instead of presenting it as current. 15 minutes: a healthy
// endpoint re-reads every idle plan each minute, and an active plan's
// statusline lands every few seconds, so only a reading Harbor truly cannot
// refresh gets this old.
const SHOWN_STALE_MS = 15 * 60 * 1000;
// The wait to keep after an HTTP 429 that names none. The endpoint has answered
// 429 with Retry-After 817 s and 3600 s (2026-11-23); C:\tools\claude-usage
// keeps 900 s when the header is missing, and one rule across both readers of
// the same endpoint is the point.
const DEFAULT_RETRY_AFTER_MS = 15 * 60 * 1000;
// AND NO WAIT IS KEPT LONGER THAN THAT. A Retry-After is the provider's upper
// bound, not when it will answer: one plan was given 3600 s at 19:10Z and
// answered 200 at 19:52Z, both with and without the CLI headers, while the
// rail sat on "94%+" (it was 96%) for the whole hour. Fifteen minutes still
// gives a refusing account its quiet (four calls an hour, not sixty, the
// hammering that kept a plan at 429 for four hours) without leaving the rail
// stale for an hour after the refusals stop.
const MAX_RETRY_AFTER_MS = 15 * 60 * 1000;

// Retry-After is either delta seconds or an HTTP date (RFC 9110 10.2.3).
function parseRetryAfter(value, nowMs) {
  if (value == null || value === '') return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(String(value));
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : null;
}

// Direct read of the same endpoint the CLI's own rate_limits derive from.
// Read-only: the CLI owns token refresh, so an expired access token means
// skip, never a call that would 401. Any failure returns null and the caller
// keeps serving the stale statusline sample honestly.
// WHICH KEYCHAIN ITEM HOLDS A CONFIG HOME'S LOGIN. Claude Code names it per
// home (read from the installed CLI, 2026-10-05): the bare
// `Claude Code-credentials` when CLAUDE_CONFIG_DIR is unset, otherwise
// `Claude Code-credentials-<first 8 hex of sha256(CLAUDE_CONFIG_DIR)>`, where
// the hashed string is the variable exactly as given, NFC-normalized and not
// path-resolved. Harbor exports a profile's configHome verbatim as
// CLAUDE_CONFIG_DIR, so hashing that same string names the item its sessions
// signed in to. Reading only the bare item for `~/.claude` is what made a
// second account (`~/.claude-max`) read "not signed in" while it was. The
// default home tries the bare item first (a plain `claude` login), then its
// hashed twin (a login made with CLAUDE_CONFIG_DIR pointed at ~/.claude).
// Never another home's item: that would show one account's usage under
// another account's name.
const KEYCHAIN_SERVICE = 'Claude Code-credentials';
function keychainServicesFor(home, homedir = require('node:os').homedir()) {
  const hashed = `${KEYCHAIN_SERVICE}-${require('node:crypto').createHash('sha256').update(String(home).normalize('NFC')).digest('hex').slice(0, 8)}`;
  return path.resolve(home) === path.resolve(homedir, '.claude') ? [KEYCHAIN_SERVICE, hashed] : [hashed];
}

// THE PLAN A HOME IS SIGNED IN TO, and the Keychain item that matches it. The
// home's .claude.json names its account's plan (`oauthAccount.organizationType`:
// claude_team, claude_max, ...) and each Keychain item names the plan of the
// login it holds (`claudeAiOauth.subscriptionType`: team, max, ...). The two
// can disagree: the default home has two items (bare for a plain `claude`,
// hashed for sessions launched with CLAUDE_CONFIG_DIR) that may hold two
// different logins, and a login made in one home can end up in another's
// item. Null when the plan is not one of the known names.
const KNOWN_PLANS = new Set(['pro', 'max', 'team', 'enterprise']);
async function homePlan(home, readFile, homedir = require('node:os').homedir()) {
  // The default home's .claude.json may live beside it (~/.claude.json).
  const isDefaultHome = path.resolve(home) === path.resolve(homedir, '.claude');
  const files = [path.join(home, '.claude.json'), ...(isDefaultHome ? [path.join(homedir, '.claude.json')] : [])];
  for (const file of files) {
    try {
      const type = JSON.parse(await readFile(file, 'utf8'))?.oauthAccount?.organizationType;
      const plan = typeof type === 'string' ? type.replace(/^claude_/, '') : null;
      return KNOWN_PLANS.has(plan) ? plan : null;
    } catch { /* not this file */ }
  }
  return null;
}

// Which of a home's Keychain items to use (`readItem(service)` returns the
// item's JSON text). The first item holding a token on the home's plan wins,
// or on an unknown plan. An item without a token is the answer only when no
// item has one. When exactly one item holds a token, every item was read and
// its plan differs from the home's, that login is still the only one the home
// has (a plan can change before the CLI rewrites .claude.json), so it is used
// and marked `planMismatch: { keychain, home }`; the usage provider refuses it
// when another configured home is signed in to that plan, and otherwise shows
// the mismatch on the account's row. Two or more tokened items with none on
// the home's plan is an error rather than a guess.
async function pickKeychainCredentials(services, readItem, { plan = null } = {}) {
  let lastError = null;
  let tokenless = null;
  let readAll = true;
  const otherPlans = [];
  for (const service of services) {
    let creds;
    try {
      creds = JSON.parse(await readItem(service));
    } catch (error) {
      lastError = error;
      // 44 = no such item: try the next name. Anything else (a denied or
      // timed-out prompt) is an answer, not a reason to keep asking.
      if (error?.code === 44) continue;
      readAll = false;
      break;
    }
    if (creds?.claudeAiOauth?.accessToken) {
      const type = creds.claudeAiOauth.subscriptionType;
      if (!plan || !KNOWN_PLANS.has(type) || type === plan) return creds;
      otherPlans.push({ creds, type });
    } else {
      tokenless ??= creds;
    }
  }
  // A prompt that was refused or timed out is the answer, whatever an earlier
  // item held: reading on as "not signed in" would ask again every minute.
  if (!readAll) return keychainFailure(lastError);
  if (otherPlans.length === 1) {
    const [{ creds, type }] = otherPlans;
    return { ...creds, planMismatch: { keychain: type, home: plan } };
  }
  if (otherPlans.length > 1) {
    return { keychainError: `no Keychain login is on this home's ${plan} plan (found ${otherPlans.map((o) => o.type).join(', ')}); sign in again in this home` };
  }
  if (tokenless) return tokenless;
  return keychainFailure(lastError);
}

function planMismatchNote(mismatch) {
  if (!mismatch?.keychain || !mismatch?.home) return null;
  return `Plan mismatch: the Keychain login is on the ${mismatch.keychain} plan but this home's .claude.json says ${mismatch.home}`;
}

async function readClaudeCredentials(home, readFile) {
  try { return JSON.parse(await readFile(path.join(home, '.credentials.json'), 'utf8')); } catch {}
  // Claude Code itself owns these macOS Keychain entries. Never read them for
  // an injected test reader, and never for a folder that is not a real config
  // home: a custom home must hold its own `.claude.json` (the definition in
  // config/homes.js), so a test's made-up home or a stray path never reaches
  // the Keychain at all. The default home is exempt because its `.claude.json`
  // lives beside it (~/.claude.json), not inside it.
  if (process.platform !== 'darwin' || readFile !== fs.promises.readFile) return null;
  const isDefaultHome = path.resolve(home) === path.resolve(require('node:os').homedir(), '.claude');
  if (!isDefaultHome && !fs.existsSync(path.join(home, '.claude.json'))) return null;
  const execFile = require('node:util').promisify(require('node:child_process').execFile);
  const plan = await homePlan(home, readFile);
  return pickKeychainCredentials(keychainServicesFor(home), async (service) => {
    const { stdout } = await execFile('/usr/bin/security', ['find-generic-password', '-s', service, '-w'], { timeout: 5000, maxBuffer: 1024 * 1024 });
    return stdout;
  }, { plan });
}

// Say WHY instead of reading as "not signed in": a denied or timed-out
// Keychain prompt is a different fix from a missing login. An answer from a
// refused or unanswered prompt (Deny, Cancel, a timeout) also carries
// `keychainPrompt: true`: the usage provider does not ask again until the user
// refreshes by hand, because reading again on a timer re-prompts every minute.
// A missing item (44) or an unreadable one is not a prompt and only backs off.
function keychainFailure(lastError) {
  const unreadable = lastError instanceof SyntaxError;
  const why = lastError?.killed ? 'the Keychain prompt timed out'
    : lastError?.code === 44 ? 'no Claude Code entry in the Keychain'
      : unreadable ? 'the Claude Code Keychain entry is not readable JSON'
        : `security exited ${lastError?.code ?? 'abnormally'}`;
  const prompted = Boolean(lastError) && lastError.code !== 44 && !unreadable;
  return prompted ? { keychainError: why, keychainPrompt: true } : { keychainError: why };
}

async function fetchOauthUsage(home, { readFile = fs.promises.readFile, readCredentials, reportUnavailable = false, now = () => new Date(), fetchImpl = fetch } = {}) {
  let creds;
  try {
    creds = await (readCredentials ? readCredentials(home) : readClaudeCredentials(home, readFile));
  } catch {
    return null;
  }
  if (creds?.keychainError) return reportUnavailable ? { unavailable: true, reason: `Could not read Claude credentials from the macOS Keychain: ${creds.keychainError}`, ...(creds.keychainPrompt ? { sticky: true } : {}) } : null;
  const oauth = creds?.claudeAiOauth;
  if (!oauth?.accessToken) return reportUnavailable ? { unavailable: true, signedOut: true, reason: 'Claude is not signed in for usage access. Sign in with the Claude CLI, then refresh Harbor.' } : null;
  // An expired ACCESS token is not a sign-out: it lives about 8 hours and is
  // renewed from the refresh token beside it (the login itself runs for weeks;
  // `claude auth status` showed one valid to Dec 11 while its access token had
  // lapsed). `tokenLapsed` lets the provider ask the Claude CLI to renew it
  // (renewTokenWithCli below) instead of serving an old number.
  if (finiteNumber(oauth.expiresAt) && oauth.expiresAt <= now().getTime()) return reportUnavailable ? { unavailable: true, tokenLapsed: true, reason: 'This plan has been idle, so its short-lived access token lapsed (its login is fine); Harbor renews it through the Claude CLI before reading' } : null;
  // Each failure below used to collapse to `null`, which the panel rendered as
  // the generic "usage is unavailable" line: a network error, a 401/429 and a
  // body with no numbers all looked identical (2026-10-05, a live account
  // whose endpoint answered 200 from a shell read "unavailable" in the app).
  // When the caller asks for reasons, say which one it was.
  const failed = (reason) => (reportUnavailable ? { unavailable: true, reason } : null);
  let res;
  try {
    res = await fetchImpl('https://api.anthropic.com/api/oauth/usage', {
      headers: {
        authorization: `Bearer ${oauth.accessToken}`,
        'anthropic-beta': 'oauth-2025-04-20',
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    return failed(`Claude usage request failed: ${error?.name === 'TimeoutError' ? 'timed out after 10s' : (error?.cause?.code || error?.message || 'network error')}`);
  }
  // A 429 carries the provider's own wait, and every reader must honour it:
  // calling again inside it is what kept accounts at 429 for hours
  // (2026-11-23), because each early call is another refusal.
  if (res.status === 429) {
    const retryAfterMs = Math.min(parseRetryAfter(res.headers?.get?.('retry-after'), now().getTime()) ?? DEFAULT_RETRY_AFTER_MS, MAX_RETRY_AFTER_MS);
    return reportUnavailable
      ? { unavailable: true, status: 429, retryAfterMs, reason: 'Claude usage request failed: HTTP 429 (rate limited; Claude asked for a pause before the next read)' }
      : null;
  }
  if (!res.ok) return failed(`Claude usage request failed: HTTP ${res.status}`);
  let body;
  try {
    body = await res.json();
  } catch {
    return failed('Claude usage response was not JSON');
  }
  const mapWindow = (w) => {
    const out = {};
    if (finiteNumber(w?.utilization)) out.used_percentage = w.utilization;
    const resetsMs = w?.resets_at ? Date.parse(w.resets_at) : NaN;
    if (Number.isFinite(resetsMs)) out.resets_at = resetsMs / 1000;
    return out;
  };
  const rateLimits = {};
  if (body?.five_hour) rateLimits.five_hour = mapWindow(body.five_hour);
  if (body?.seven_day) rateLimits.seven_day = mapWindow(body.seven_day);
  if (!finiteNumber(rateLimits.five_hour?.used_percentage)
    && !finiteNumber(rateLimits.seven_day?.used_percentage)) return failed('Claude usage response carried no 5-hour or weekly numbers');
  const fetched = { payload: { rate_limits: rateLimits }, updatedAt: now().toISOString() };
  if (creds.planMismatch) fetched.planMismatch = creds.planMismatch;
  return fetched;
}

// RENEW AN IDLE PLAN'S ACCESS TOKEN THROUGH THE CLAUDE CLI ITSELF (2026-11-23).
// Harbor never refreshes a token or writes an auth file: the CLI owns that
// (with its own lock), and a second refresher racing it could rotate the
// refresh token out from under a live session. So an idle plan, whose access
// token lapses about 8 hours after its last session, could never be read, and
// the rail showed its last statusline number for days: nine of fifteen plans
// that day, e.g. Ocean "82%" at 94% and Patchy "76%" at 100%. It happens to a
// plan unused for a few days although its credentials are good. `claude -p
// /usage` is a LOCAL command in print mode (measured on
// 2.1.321: num_turns 0, total_cost_usd 0, no model call), and to answer it the
// CLI renews the token the way any session would. Guards: the API key is
// stripped (a key would bill the console and skip the plan's login), no
// transcript is kept, no MCP servers, hooks or settings load, the cwd is an
// empty folder, and a cheap model plus one turn bound the cost if a future CLI
// ever sent "/usage" to the model; a run that reports a turn or a cost
// returns `modelCall` and the provider stops renewing for good. Success is
// judged by the credentials file, never by the CLI's words: the token must now
// be unexpired.
const RENEW_TIMEOUT_MS = 120 * 1000;
function renewTokenWithCli(home, {
  resolveBin = async (env) => (await require('./model-catalog.js').resolveClaudeBinary(env))?.path || null,
  spawnImpl = require('node:child_process').spawn,
  env = process.env,
  cwdRoot,
  homedir = require('node:os').homedir(),
  readCredentials = async (dir) => JSON.parse(await fs.promises.readFile(path.join(dir, '.credentials.json'), 'utf8')),
  now = () => Date.now(),
  timeoutMs = RENEW_TIMEOUT_MS,
} = {}) {
  return (async () => {
    const bin = await resolveBin(env);
    if (!bin) return { ok: false, reason: 'the Claude CLI was not found' };
    const childEnv = { ...env };
    delete childEnv.ANTHROPIC_API_KEY;
    delete childEnv.ANTHROPIC_AUTH_TOKEN;
    delete childEnv.CLAUDE_CONFIG_DIR;
    // The default home is the CLI's own default (its .claude.json sits beside
    // it, not in it); every other home is named the way Harbor launches it.
    if (path.resolve(home) !== path.resolve(homedir, '.claude')) childEnv.CLAUDE_CONFIG_DIR = home;
    const cwd = path.join(cwdRoot || path.join(homedir, '.cache', 'harbor'), 'usage-renew-empty');
    await fs.promises.mkdir(cwd, { recursive: true });
    const args = ['-p', '/usage', '--output-format', 'json', '--no-session-persistence',
      '--strict-mcp-config', '--setting-sources', '', '--tools', '', '--max-turns', '1', '--model', 'haiku'];
    const run = await new Promise((resolve) => {
      let child;
      try {
        child = spawnImpl(bin, args, { cwd, env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) { resolve({ error: error.message }); return; }
      let out = '';
      let err = '';
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve({ error: `timed out after ${Math.round(timeoutMs / 1000)}s` }); }, timeoutMs);
      child.stdout.on('data', (chunk) => { if (out.length < 1 << 20) out += chunk; });
      child.stderr.on('data', (chunk) => { if (err.length < 1 << 16) err += chunk; });
      child.on('error', (error) => { clearTimeout(timer); resolve({ error: error.message }); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    });
    if (run.error) return { ok: false, reason: run.error };
    let result = null;
    try { result = JSON.parse(run.out); } catch { /* judged below */ }
    if (result && ((result.num_turns || 0) > 0 || (result.total_cost_usd || 0) > 0)) {
      return { ok: false, modelCall: true, reason: 'the Claude CLI sent /usage to the model instead of answering it locally' };
    }
    let creds = null;
    try { creds = await readCredentials(home); } catch { /* judged below */ }
    const expiresAt = creds?.claudeAiOauth?.expiresAt;
    if (finiteNumber(expiresAt) && expiresAt > now()) return { ok: true };
    const said = String(result?.result || run.err || '').trim().split('\n')[0].slice(0, 160);
    return { ok: false, reason: `the Claude CLI exited ${run.code} without renewing it${said ? `: ${said}` : ''}` };
  })().catch((error) => ({ ok: false, reason: error.message }));
}

const RENEW_COOLDOWN_MS = 30 * 60 * 1000; // per plan, success or failure
// How long a claim on a read counts as held: longer than the endpoint's own
// deadline, short enough that a process that died mid-read costs one cycle.
const CLAIM_STALE_MS = 30_000;
async function olderThan(file, ms) {
  try { return Date.now() - (await fs.promises.stat(file)).mtimeMs > ms; } catch { return true; }
}
const RENEW_CONCURRENCY = 3;

function createUsageProvider(options = {}) {
  const homes = options.homes || profilesToHomes(options.profiles);
  // Claude usage exists only for Claude homes. A codex profile is a real account
  // with a real home (Pat's config gained three on 2026-09-28), but that home has
  // no .claude.json, no statusline and no Claude OAuth token, so every read here
  // was a guaranteed miss that also spent the remote-fallback budget. Its usage
  // comes from plan-usage.js, which the title-bar menu already renders.
  const notClaude = new Set((options.profiles || [])
    .filter((profile) => profile?.provider && profile.provider !== 'claude')
    .map((profile) => profile.id));
  const readFile = options.readFile || fs.promises.readFile;
  const now = options.now || (() => new Date());
  const teeDir = options.teeDir || options.cacheDir || deriveDefaults().paths.cacheDir;
  // OPT-IN DIAGNOSTIC (the "Usage debug log" preference): one JSON line per
  // remote attempt and per unavailable answer, so a meter that reads
  // "unavailable" in the installed app can be diagnosed without a debugger.
  // Off unless `log: true`; capped at LOG_CAP_BYTES with one rotation (.1), so
  // it can never grow without bound. No token, header or response body is
  // written: only the account id, the outcome and the reason text.
  const logFile = options.log ? (options.logFile || path.join(teeDir, 'usage-debug.log')) : null;
  const logCap = options.logCapBytes ?? LOG_CAP_BYTES;
  const debug = (account, event, detail = {}) => {
    if (!logFile) return;
    try {
      const line = JSON.stringify({ at: now().toISOString(), pid: process.pid, account, event, ...detail });
      try { if (fs.statSync(logFile).size > logCap) fs.renameSync(logFile, `${logFile}.1`); } catch { /* no file yet */ }
      fs.appendFileSync(logFile, `${line}\n`);
    } catch { /* diagnostics must never break usage */ }
  };
  const staleAfterMs = options.staleAfterMs ?? STALE_AFTER_MS;
  const remoteCooldownMs = options.remoteCooldownMs ?? REMOTE_COOLDOWN_MS;
  // Pass fetchRemoteUsage: null to disable the direct endpoint fallback
  // (tests, E2E; real accounts must never be hit from a harness).
  const fetchRemoteUsage = options.fetchRemoteUsage === undefined
    ? (home) => fetchOauthUsage(home, { readFile, now, reportUnavailable: true })
    : options.fetchRemoteUsage;
  const samples = new Map();
  const remoteSamples = new Map();
  const lastRemoteAttempt = new Map();
  const remoteUnavailable = new Map();
  const remoteWaitUntil = new Map();
  // The read in flight per plan. Concurrent readers AWAIT it: the rail asks for
  // every plan at once on mount, on focus and on each update, so two reads
  // overlap, and the second used to see the cooldown, find no newer sample and
  // answer from the old state while the first was still fetching. Whichever
  // answer the renderer applied last won.
  const remotePending = new Map();
  // Per plan while its reads fail: { failures, backoffUntil, sticky }.
  const remoteHealth = new Map();
  let activity = typeof options.activity === 'function' ? options.activity : null;
  const windowHidden = () => {
    try { return activity?.()?.visible === false; } catch { return false; }
  };
  // THE LAST GOOD DIRECT READ, AND ANY 429 WAIT, ARE KEPT ON DISK (2026-11-23).
  // They lived only in this process's memory, so a Harbor restart dropped the
  // rail back to whatever the statusline file last held (two days old for
  // Claude C), and the phone server, a second process with its own provider,
  // neither saw the desktop's reads nor knew to wait. One small JSON per plan
  // under `<cacheDir>/usage-remote/`, read on every getUsage like the tee, is
  // shared by both processes and survives restarts. Opt-in by `cacheDir` (both
  // composition roots pass it) or `remoteDir`; a provider built with only a
  // `teeDir` (the unit fixtures) keeps nothing on disk.
  const remoteDir = options.remoteDir !== undefined
    ? options.remoteDir
    : options.cacheDir ? path.join(options.cacheDir, 'usage-remote') : null;
  const writeFileAtomic = options.writeFileAtomic || defaultWriteFileAtomic;
  // Renewing an idle plan's lapsed access token (renewTokenWithCli). On by
  // default only for a provider reading the real machine: the real endpoint,
  // real files, and a `cacheDir`, which only the two composition roots pass
  // (main/index.js, server/compose.js). Every fixture that injects a reader or
  // a fetcher, or names only a `teeDir`, gets none unless it passes
  // `renewLapsedToken` itself; E2E and HARBOR_NO_USAGE_FETCH pass
  // fetchRemoteUsage: null.
  const renewToken = options.renewLapsedToken !== undefined
    ? options.renewLapsedToken
    : (options.fetchRemoteUsage === undefined && !options.readFile && options.cacheDir)
      ? (home) => renewTokenWithCli(home, { cwdRoot: options.cacheDir || teeDir })
      : null;
  const renewCooldownMs = options.renewCooldownMs ?? RENEW_COOLDOWN_MS;
  const renewAttemptAt = new Map();
  const renewing = new Set();
  const renewResult = new Map();
  const renewQueue = [];
  let renewActive = 0;
  let renewDisabled = null;
  const loginReads = new Map();

  // The plan's login end date (loginFromCredentials), re-read at most once a
  // minute. The end-vs-now judgement is redone on every call, so a login
  // crosses into "ended" on time even between reads.
  async function readLogin(account, nowMs) {
    const cached = loginReads.get(account);
    let creds = cached && nowMs - cached.at < LOGIN_READ_TTL_MS ? cached.creds : undefined;
    if (creds === undefined) {
      try {
        creds = JSON.parse(await readFile(path.join(homes[account], '.credentials.json'), 'utf8'));
      } catch {
        creds = null;
      }
      loginReads.set(account, { at: nowMs, creds });
    }
    return loginFromCredentials(creds, nowMs);
  }

  const stampMs = (sample) => {
    const parsed = sample?.updatedAt ? Date.parse(sample.updatedAt) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  };

  async function readRemoteRecord(account) {
    if (!remoteDir) return null;
    try {
      const record = JSON.parse(await readFile(path.join(remoteDir, `${account}.json`), 'utf8'));
      return record && typeof record === 'object' ? record : null;
    } catch {
      return null;
    }
  }

  // Merge, never overwrite blindly: the other process may have written a
  // fresher reading or a longer wait since this one last looked.
  async function writeRemoteRecord(account, change) {
    if (!remoteDir) return;
    const current = (await readRemoteRecord(account)) || {};
    const next = { version: 1 };
    const keepCurrent = !change.dropPayload && current.payload && (!change.payload || stampMs(current) > stampMs(change));
    const kept = keepCurrent ? current : change.payload ? change : null;
    if (kept) {
      next.payload = kept.payload;
      next.updatedAt = kept.updatedAt;
      if (kept.planMismatch) next.planMismatch = kept.planMismatch;
    }
    const waits = [current.waitUntil, change.waitUntil].filter(finiteNumber);
    // A successful read ends the wait it was started after. One that was already
    // on its way when the other process was told to wait says nothing about it,
    // and a tie keeps the wait: no read starts while one stands.
    const outlived = change.payload && !finiteNumber(change.waitUntil) && !(current.waitSetAt >= (change.startedAt || 0));
    const waitUntil = outlived ? null : waits.length ? Math.max(...waits) : null;
    if (waitUntil) {
      next.waitUntil = waitUntil;
      const setAt = [current.waitSetAt, change.waitSetAt].filter(finiteNumber);
      if (setAt.length) next.waitSetAt = Math.max(...setAt);
    }
    // A reading taken back (another account's login) stays taken back in every
    // process: one that still holds it in memory drops it on seeing this.
    const refusedAt = Math.max(change.refusedAt || 0, current.refusedAt || 0);
    if (refusedAt && !(kept && stampMs(kept) > refusedAt)) next.refusedAt = refusedAt;
    const renewAt = [current.renewAttemptAt, change.renewAttemptAt].filter(finiteNumber);
    if (renewAt.length) next.renewAttemptAt = Math.max(...renewAt);
    try {
      await writeFileAtomic(path.join(remoteDir, `${account}.json`), JSON.stringify(next));
    } catch {
      // A failed write costs only the sharing; this process keeps its memory.
    }
  }

  // ONE READ PER PLAN AT A TIME, whichever process asks. The claim is a file only
  // one of them can create, so two that look at the same moment cannot both go on.
  // One left by a process that died is taken over after CLAIM_STALE_MS. Answers a
  // release function, or null when another process is reading; a store that cannot
  // be written claims nothing and reads alone, as before the store was shared.
  async function claimRead(account) {
    if (!remoteDir) return async () => {};
    const file = path.join(remoteDir, `${account}.reading`);
    const token = randomUUID();
    const holder = async (name) => { try { return JSON.parse(await fs.promises.readFile(name, 'utf8')); } catch { return null; } };
    const release = async () => { if ((await holder(file))?.token === token) await fs.promises.rm(file, { force: true }).catch(() => {}); };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await fs.promises.mkdir(remoteDir, { recursive: true });
        await fs.promises.writeFile(file, JSON.stringify({ token, at: now().getTime() }), { flag: 'wx' });
        return release;
      } catch (error) {
        if (error?.code !== 'EEXIST') return async () => {};
      }
      const held = await holder(file);
      const heldMs = finiteNumber(held?.at) ? now().getTime() - held.at : null;
      // An empty claim is one being written this instant.
      if (heldMs === null ? !(await olderThan(file, CLAIM_STALE_MS)) : heldMs >= 0 && heldMs < CLAIM_STALE_MS) return null;
      const aside = `${file}.${token}`;
      try { await fs.promises.rename(file, aside); } catch { return null; } // another process took it over first
      const taken = await holder(aside);
      if (taken?.token !== held?.token) { await fs.promises.rename(aside, file).catch(() => {}); return null; }
      await fs.promises.rm(aside, { force: true }).catch(() => {});
    }
    return null;
  }

  // A Keychain login on another plan than its home's (planMismatch) whose
  // plan another configured Claude home is signed in to is most likely THAT
  // account's login, so its numbers are not shown under this one's name.
  const labelOf = (account) => (options.profiles || []).find((p) => p?.id === account)?.label || account;
  async function otherHomeOnPlan(account, plan) {
    for (const [other, home] of Object.entries(homes)) {
      if (other === account || notClaude.has(other) || !home) continue;
      if (await homePlan(home, readFile) === plan) return labelOf(other);
    }
    return null;
  }

  function assertAccount(account) {
    if (!Object.hasOwn(homes, account)) throw new Error(`unknown account: ${account}`);
  }

  async function readTeeSample(account) {
    try {
      const raw = await readFile(path.join(teeDir, `usage-${account}.json`), 'utf8');
      const tee = JSON.parse(raw);
      if (!tee || typeof tee !== 'object') return null;
      return { payload: tee, updatedAt: tee.updated_at || null, email: tee.account_email || null };
    } catch {
      return null;
    }
  }

  const refusedFor = (owner, plan) => ({
    unavailable: true,
    otherAccount: true,
    reason: `This home's Keychain login is on the ${plan} plan, which ${owner} is signed in to, so its usage would be that account's. Sign in again in this home`,
  });

  // One read of the endpoint, and everything its answer changes.
  async function readRemote({ account, nowMs, login, stored }) {
    const release = await claimRead(account);
    // The other process has this one; its answer is in the store at the next read.
    if (!release) return null;
    try {
      // The claim was free, which can also mean the other process has just
      // finished: what it learned since `stored` was read decides again.
      const latest = await readRemoteRecord(account);
      if (finiteNumber(latest?.waitUntil) && now().getTime() < latest.waitUntil) return null;
      if (latest?.payload && stampMs(latest) > stampMs(stored)) {
        const sample = { payload: latest.payload, updatedAt: latest.updatedAt, ...(latest.planMismatch ? { planMismatch: latest.planMismatch } : {}) };
        remoteSamples.set(account, sample);
        return sample;
      }
      return await readClaimed({ account, nowMs, login, stored: latest });
    } finally { await release(); }
  }

  async function readClaimed({ account, nowMs, login, stored }) {
    let thrown = null;
    const fetched = await Promise.resolve().then(() => fetchRemoteUsage(homes[account])).catch((error) => { thrown = error; return null; });
    debug(account, 'remote', fetched?.payload ? { ok: true } : {
      ok: false,
      reason: fetched?.reason || null,
      thrown: thrown ? String(thrown?.message || thrown).slice(0, 400) : null,
      retryAfterMs: finiteNumber(fetched?.retryAfterMs) ? fetched.retryAfterMs : null,
    });
    // Refused: the login in this home's Keychain is most likely another account's.
    // The kept reading may be that account's too, so it goes, here and on disk.
    const owner = fetched?.payload && fetched.planMismatch ? await otherHomeOnPlan(account, fetched.planMismatch.keychain) : null;
    if (owner) {
      const refused = refusedFor(owner, fetched.planMismatch.keychain);
      remoteSamples.delete(account);
      remoteUnavailable.set(account, refused);
      await writeRemoteRecord(account, { dropPayload: true, refusedAt: now().getTime() });
      return refused;
    }
    if (fetched?.payload) {
      remoteHealth.delete(account);
      remoteUnavailable.delete(account);
      remoteWaitUntil.delete(account);
      remoteSamples.set(account, fetched);
      await writeRemoteRecord(account, {
        payload: fetched.payload, updatedAt: fetched.updatedAt, planMismatch: fetched.planMismatch, startedAt: nowMs,
      });
      return fetched;
    }
    if (fetched?.unavailable) {
      remoteUnavailable.set(account, fetched.sticky ? { ...fetched, reason: `${fetched.reason}. ${KEYCHAIN_STICKY_HINT}` } : fetched);
    }
    // A login past its end cannot be renewed; asking the CLI would only be refused.
    // A wait starts when the answer arrives (Retry-After is measured from
    // there). Counted from before the request, a slow refusal ends early.
    const answeredAt = now().getTime();
    if (fetched?.tokenLapsed && !login?.ended) await scheduleRenew(account, nowMs, stored);
    if (finiteNumber(fetched?.retryAfterMs)) {
      const until = answeredAt + fetched.retryAfterMs;
      remoteWaitUntil.set(account, until);
      await writeRemoteRecord(account, { waitUntil: until, waitSetAt: answeredAt });
    } else if (!fetched?.tokenLapsed && !fetched?.signedOut) {
      const failures = (remoteHealth.get(account)?.failures || 0) + 1;
      remoteHealth.set(account, {
        failures,
        backoffUntil: answeredAt + Math.min(FAILURE_BACKOFF_MAX_MS, FAILURE_BACKOFF_BASE_MS * 2 ** (failures - 1)),
        sticky: Boolean(fetched?.sticky),
      });
    }
    return fetched;
  }

  // One renewal per plan per cooldown, shared with the other process through
  // the store, at most RENEW_CONCURRENCY CLI runs at once. Never awaited by
  // getUsage: a run takes 5 to 35 s, and the rail's read waits on every plan.
  async function scheduleRenew(account, nowMs, stored) {
    if (typeof renewToken !== 'function' || renewDisabled || renewing.has(account)) return;
    const last = Math.max(renewAttemptAt.get(account) || 0, finiteNumber(stored?.renewAttemptAt) ? stored.renewAttemptAt : 0);
    if (nowMs - last < renewCooldownMs) return;
    renewAttemptAt.set(account, nowMs);
    renewing.add(account);
    await writeRemoteRecord(account, { renewAttemptAt: nowMs });
    renewQueue.push(account);
    pumpRenewals();
  }
  function pumpRenewals() {
    while (renewActive < RENEW_CONCURRENCY && renewQueue.length) {
      const account = renewQueue.shift();
      renewActive += 1;
      Promise.resolve(renewToken(homes[account]))
        .catch((error) => ({ ok: false, reason: error?.message || 'renewal failed' }))
        .then((result) => {
          renewResult.set(account, result || { ok: false, reason: 'renewal failed' });
          if (result?.modelCall) renewDisabled = result.reason;
          // A renewed token is read on the very next getUsage, not after the
          // endpoint cooldown the lapsed attempt started.
          if (result?.ok) { lastRemoteAttempt.delete(account); remoteUnavailable.delete(account); remoteHealth.delete(account); }
        })
        .finally(() => { renewing.delete(account); renewActive -= 1; pumpRenewals(); });
    }
  }

  return {
    // Settles once every queued renewal has finished (tests and probes).
    async settleRenewals() {
      while (renewing.size) await new Promise((resolve) => setTimeout(resolve, 5));
    },

    recordStatuslinePayload(account, payload) {
      assertAccount(account);
      samples.set(account, { payload, updatedAt: now().toISOString() });
    },

    // The desktop app says whether its window can be seen: fn() -> { visible }.
    setActivity(fn) {
      activity = typeof fn === 'function' ? fn : null;
    },

    // `manual: true` is a refresh the user asked for (opening the title-bar
    // Plan usage menu or pressing its Refresh). It clears the failure backoff
    // and a refused Keychain prompt's stop, never a 429 wait or the cooldown.
    async getUsage(account, { manual = false, includeEmail = true } = {}) {
      assertAccount(account);
      // A codex profile stays in the not-Claude lane on purpose (2026-10-06). A
      // per-profile `codex app-server` reader was offered for the rail, but it
      // spawns one CLI process per codex profile per minute, and on Windows a
      // kill reaches only the shim, so codex.exe and the MCP servers it starts
      // can outlive it. Codex plan usage already reaches the title-bar menu
      // through plan-usage.js, which reads rollouts and the usage endpoint
      // without starting the CLI.
      if (notClaude.has(account)) return { unavailable: true, notClaude: true, reason: NOT_CLAUDE_REASON, email: null };
      const email = includeEmail ? await readEmail(homes[account], readFile) : null;
      const nowMs = now().getTime();
      const login = await readLogin(account, nowMs);

      // Local sample precedence is unchanged (live statusline push, then the
      // tee file); a cached direct-endpoint sample beats either only when it
      // is strictly fresher.
      const mem = samples.get(account) || null;
      const tee = mem ? null : await readTeeSample(account);
      let chosen = mem
        ? { payload: mem.payload, updatedAt: mem.updatedAt, email }
        : tee
          ? { payload: tee.payload, updatedAt: tee.updatedAt, email: email || tee.email }
          : null;
      const local = chosen;
      const stored = await readRemoteRecord(account);
      let remote = remoteSamples.get(account);
      if (remote && finiteNumber(stored?.refusedAt) && stampMs(remote) <= stored.refusedAt) {
        remoteSamples.delete(account);
        remote = null;
      }
      if (stored?.payload && (!remote || stampMs(stored) > stampMs(remote))) {
        remote = { payload: stored.payload, updatedAt: stored.updatedAt, ...(stored.planMismatch ? { planMismatch: stored.planMismatch } : {}) };
        remoteSamples.set(account, remote);
      }
      if (remote && (!chosen || stampMs(remote) > stampMs(chosen))) {
        chosen = { payload: remote.payload, updatedAt: remote.updatedAt, email, remote };
      }
      // From the store's answer to the decision below nothing is awaited: another
      // reader can finish a read while this one waits on a file, and an answer
      // picked before that would be older than what this process already knows.
      const waitUntil = Math.max(remoteWaitUntil.get(account) || 0, finiteNumber(stored?.waitUntil) ? stored.waitUntil : 0);

      const withLogin = (value) => (login ? { ...value, login } : value);
      const age = chosen ? nowMs - stampMs(chosen) : Infinity;
      const failing = remoteHealth.get(account);
      if (manual && failing) remoteHealth.set(account, { ...failing, sticky: false, backoffUntil: 0 });
      const staleAfter = !manual && windowHidden() ? Math.max(staleAfterMs, HIDDEN_STALE_AFTER_MS) : staleAfterMs;
      const health = remoteHealth.get(account);
      let read = remotePending.get(account);
      if (!read && (age > staleAfter || (manual && failing)) && typeof fetchRemoteUsage === 'function'
        && nowMs >= waitUntil && !health?.sticky && nowMs >= (health?.backoffUntil || 0)
        && nowMs - (lastRemoteAttempt.get(account) || 0) >= remoteCooldownMs) {
        lastRemoteAttempt.set(account, nowMs);
        read = readRemote({ account, nowMs, login, stored }).finally(() => remotePending.delete(account));
        remotePending.set(account, read);
      }
      if (read) {
        const fetched = await read;
        // The kept reading was that other account's too: only the CLI's own sample stands.
        if (fetched?.otherAccount) chosen = local;
        if (fetched?.payload && (!chosen || stampMs(fetched) > stampMs(chosen))) {
          chosen = { payload: fetched.payload, updatedAt: fetched.updatedAt, email, remote: fetched };
        }
      }

      // A reading kept from before another home signed in to that plan is as much
      // that account's as a new one would be.
      const owner = chosen?.remote?.planMismatch ? await otherHomeOnPlan(account, chosen.remote.planMismatch.keychain) : null;
      if (owner) {
        remoteUnavailable.set(account, refusedFor(owner, chosen.remote.planMismatch.keychain));
        chosen = local;
      }

      if (!chosen) {
        debug(account, 'unavailable', {
          reason: remoteUnavailable.get(account)?.reason || 'no sample',
          waitLeftMs: Math.max(0, waitUntil - nowMs, (health?.backoffUntil || 0) - nowMs),
        });
      }
      if (!chosen) return withLogin({ ...(remoteUnavailable.get(account) || { unavailable: true, reason: NO_SAMPLE_REASON }), email });
      const result = withLogin(usageFromStatuslinePayload(chosen.payload, {
        email: includeEmail ? chosen.email || email : null,
        updatedAt: chosen.updatedAt,
        nowMs,
      }));
      // Numbers read with a Keychain login on another plan say so on the row. A
      // statusline sample is the CLI's own and never carries the mark.
      if (chosen.remote?.planMismatch) {
        result.planMismatch = chosen.remote.planMismatch;
        result.planMismatchNote = planMismatchNote(chosen.remote.planMismatch);
      }
      if (result.unavailable || nowMs - stampMs(chosen) <= SHOWN_STALE_MS) return result;
      // Old enough that the number is only a floor: say so, and say why no
      // newer reading exists, so the meter never passes for current.
      const activeWait = Math.max(remoteWaitUntil.get(account) || 0, waitUntil);
      result.stale = true;
      if (renewing.has(account)) {
        result.staleReason = 'Harbor is renewing this idle plan\'s sign-in through the Claude CLI (no usage cost); the live reading follows within a minute';
      } else if (activeWait > nowMs) {
        result.staleReason = 'Claude\'s usage service asked Harbor to pause reads for this plan (HTTP 429)';
        result.nextReadAt = new Date(activeWait).toISOString();
      } else if (typeof fetchRemoteUsage !== 'function') {
        result.staleReason = 'This Harbor does not read Claude\'s usage service';
      } else if (renewResult.get(account) && !renewResult.get(account).ok) {
        result.staleReason = `Harbor could not renew this idle plan's sign-in through the Claude CLI: ${renewResult.get(account).reason}`;
      } else if (remoteUnavailable.get(account)?.reason) {
        result.staleReason = remoteUnavailable.get(account).reason;
      }
      return result;
    },
  };
}

// tmp + rename, so a reader in the other process never sees half a file; the
// tmp is removed when the rename fails, so a failed write leaves nothing
// behind (the statusline tee's leftover `.tmp-*` files are that lesson).
async function defaultWriteFileAtomic(file, text) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  try {
    await fs.promises.writeFile(tmp, text, 'utf8');
    await fs.promises.rename(tmp, file);
  } catch (error) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

module.exports = {
  MISSING_FIELDS_REASON,
  NO_SAMPLE_REASON,
  NOT_CLAUDE_REASON,
  STALE_AFTER_MS,
  HIDDEN_STALE_AFTER_MS,
  REMOTE_COOLDOWN_MS,
  FAILURE_BACKOFF_BASE_MS,
  FAILURE_BACKOFF_MAX_MS,
  SHOWN_STALE_MS,
  DEFAULT_RETRY_AFTER_MS,
  MAX_RETRY_AFTER_MS,
  LOG_CAP_BYTES,
  createUsageProvider,
  fetchOauthUsage,
  keychainFailure,
  keychainServicesFor,
  loginFromCredentials,
  parseRetryAfter,
  renewTokenWithCli,
  RENEW_COOLDOWN_MS,
  pickKeychainCredentials,
  planMismatchNote,
  homePlan,
  usageFromStatuslinePayload,
};
