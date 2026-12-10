#!/usr/bin/env node
'use strict';

// harbor-control-mcp: a local stdio MCP server that lets a Claude Code session
// list Harbor's panes, open a new Claude pane with an opening brief, and (only
// when asked to) type into a live pane. It drives the running Harbor through
// the second-instance control flags (app/src/main/control-intent.js):
//
//   Harbor --new-session --home=<id> --cwd=<abs> [--model=] [--effort=] [--prompt-file=<abs>] --intent-id=<id> --no-focus-steal
//   Harbor --send --session=<uuid> --text-file=<abs> --intent-id=<id> --no-focus-steal
//
// and reads the outcome Harbor writes to <control dir>/results/<intent-id>.json.
// No dependencies: the MCP stdio transport (newline-delimited JSON-RPC 2.0) is
// implemented here. No network listener. Run it with Harbor's own binary:
//
//   ELECTRON_RUN_AS_NODE=1 <Harbor binary> <Resources>/bin/harbor-control-mcp.cjs
//
// (plain `node` works too). `--install` registers exactly that command.
//
// What it will not do: put a prompt or text on argv (they go by an owner-only
// file Harbor reads once and deletes), log a prompt or text, read anything from
// a Claude home except `sessions/<pid>.json` (pid, sessionId),
// `projects/*/<session>.jsonl` (first user prompt, for a title) and
// `.claude.json` (oauthAccount.organizationName, and mcpServers for --install),
// or touch credentials. Every guard below runs before Harbor is called.
//
// Policy (optional) <Harbor userData>/control-policy.json:
//   { "expectedOrgs": { "<profile id>": { "equals": "..." } | { "notStartsWith": "..." } },
//     "cwdAllow": ["<abs dir>"], "cwdAllowTrees": ["<abs dir>"], "maxLive": 4, "maxPerHour": 10 }
// Without it: no organization check, any existing folder strictly inside the
// home directory, at most 4 live control-opened panes and 10 launches an hour.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { spawn, execFile } = require('node:child_process');

const APP = path.resolve(__dirname, '../app');
const { defaultConfigFile } = require(path.join(APP, 'src/shared/tasks-file.cjs'));
const { SessionClient } = require(path.join(APP, 'src/daemon/client.js'));
const { snapshotProcessTable } = require(path.join(APP, 'src/daemon/orphan-sweep.js'));
const {
  CONTROL_DIR, MAX_TEXT_BYTES, validIntentId, ensurePrivateDir,
} = require(path.join(APP, 'src/main/control-intent.js'));
const { claudeConfigFile } = require('./harbor-bin.cjs');

const SERVER_NAME = 'harbor-control';
const SERVER_VERSION = '1.0.0';
const PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18'];
const LATEST_PROTOCOL = '2025-06-18';

// Harbor writes the result after the brief is typed into the new pane, with
// its own 180 s cap; wait a little past that before falling back.
const RESULT_WAIT_MS = 190_000;
const FALLBACK_WAIT_MS = 10_000;
const POLL_MS = 200;
// A second instance forwards its argv and exits at once. One that is still
// running after this is the first instance (Harbor was not running): leave it.
const LAUNCH_EXIT_WAIT_MS = 15_000;
const UNKNOWN_PANE_LIVE_S = 600;
const HOUR_S = 3600;
const DEFAULT_MAX_LIVE = 4;
const DEFAULT_MAX_PER_HOUR = 10;
// No leading '-' (no flag injection), nothing a shell or Harbor would read as syntax.
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/;
const EFFORT_RE = /^[a-z]{1,16}$/;
const SAFE_SESSION_RE = /^[A-Za-z0-9-]{8,80}$/;
const TITLE_SCAN_BYTES = 256 * 1024;
const TITLE_SCAN_LINES = 200;
// Variables that tie a process to the session that started it. A Harbor that
// cold-starts from this call must not inherit them (or run as plain Node).
const CHILD_ENV_DROP = [
  'ELECTRON_RUN_AS_NODE', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CONFIG_DIR', 'CODEX_THREAD_ID',
];

const IS_WIN = process.platform === 'win32';

// ---------------------------------------------------------------- paths ----

function normCase(p, platform = process.platform) {
  return platform === 'win32' ? p.toLowerCase() : p;
}

function samePath(a, b, platform = process.platform) {
  return normCase(path.resolve(a), platform) === normCase(path.resolve(b), platform);
}

// Strictly below `parent` (the parent itself is not inside).
function isStrictlyInside(child, parent, platform = process.platform) {
  const rel = path.relative(normCase(parent, platform), normCase(child, platform));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function realDir(p) {
  try {
    const real = await fsp.realpath(p);
    const stat = await fsp.stat(real);
    return stat.isDirectory() ? real : null;
  } catch {
    return null;
  }
}

function readJsonSync(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function policyFileFor(configFile) {
  return path.join(path.dirname(configFile), 'control-policy.json');
}

// The Harbor binary to run as a second instance. HARBOR_BIN wins; then the
// packaged layout this script sits in (<app>/Resources/bin on macOS,
// <install>/resources/bin on Windows and Linux); then the Electron binary this
// script is running under.
function resolveHarborBin({
  env = process.env, scriptDir = __dirname, platform = process.platform,
  execPath = process.execPath, versions = process.versions, exists = fs.existsSync,
} = {}) {
  if (env.HARBOR_BIN) return exists(env.HARBOR_BIN) ? path.resolve(env.HARBOR_BIN) : null;
  const resources = path.dirname(scriptDir);
  if (exists(path.join(resources, 'app', 'package.json'))) {
    const install = path.dirname(resources);
    let candidate = null;
    if (platform === 'darwin' && path.basename(install) === 'Contents') {
      const macos = path.join(install, 'MacOS');
      candidate = exists(path.join(macos, 'Harbor')) ? path.join(macos, 'Harbor') : null;
      if (!candidate) {
        try { candidate = fs.readdirSync(macos).map((n) => path.join(macos, n))[0] || null; } catch { /* none */ }
      }
    } else if (platform === 'win32') {
      candidate = path.join(install, 'Harbor.exe');
    } else if (platform !== 'darwin') {
      candidate = path.join(install, 'harbor');
    }
    if (candidate && exists(candidate)) return candidate;
  }
  if (versions && versions.electron && execPath) return execPath;
  return null;
}

function childEnv(env = process.env) {
  const out = { ...env };
  for (const key of CHILD_ENV_DROP) delete out[key];
  return out;
}

// ----------------------------------------------------------- real effects ----

async function realListPanes() {
  const client = new SessionClient();
  try {
    const result = await client.request('list');
    return Array.isArray(result?.sessions) ? result.sessions : [];
  } finally {
    client.close();
  }
}

function parsePsTable(text) {
  const table = new Map();
  for (const line of String(text).split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)/);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]) });
  }
  return table;
}

function ancestorChain(table, pid, max = 64) {
  const chain = [];
  const seen = new Set([pid]);
  let current = pid;
  for (let i = 0; i < max; i += 1) {
    const ppid = table.get(current)?.ppid;
    if (!ppid || ppid <= 1 || seen.has(ppid)) break;
    chain.push(ppid);
    seen.add(ppid);
    current = ppid;
  }
  return chain;
}

async function realAncestors() {
  let table = null;
  if (IS_WIN) {
    table = await snapshotProcessTable();
  } else {
    table = await new Promise((resolve) => {
      execFile('ps', ['-A', '-o', 'pid=,ppid='], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        resolve(error ? null : parsePsTable(stdout));
      });
    });
  }
  return table ? ancestorChain(table, process.pid) : [];
}

function realRunHarbor(args, { bin = resolveHarborBin(), waitMs = LAUNCH_EXIT_WAIT_MS } = {}) {
  if (!bin) {
    return Promise.reject(new Error('cannot find the Harbor binary; set HARBOR_BIN to its absolute path'));
  }
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { env: childEnv(), stdio: 'ignore', detached: true, windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.unref();
      resolve({ running: true });
    }, waitMs);
    child.once('error', (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (code === 0) resolve({ code });
      else reject(new Error(`Harbor exited with ${signal || `code ${code}`}`));
    });
  });
}

// ---------------------------------------------------------------- policy ----

class PolicyError extends Error {}

function checkCount(value, name) {
  if (!Number.isInteger(value) || value < 0) throw new PolicyError(`${name} must be a whole number >= 0`);
  return value;
}

function checkDirList(value, name) {
  if (!Array.isArray(value) || !value.every((d) => typeof d === 'string' && path.isAbsolute(d))) {
    throw new PolicyError(`${name} must be a list of absolute folders`);
  }
  return value;
}

// Fail closed: a policy file that exists but cannot be read or understood
// refuses every launch instead of falling back to the defaults.
function loadPolicy({ policyFile, home }) {
  const defaults = {
    source: 'default', expectedOrgs: {}, cwdAllow: [], cwdAllowTrees: [home],
    maxLive: DEFAULT_MAX_LIVE, maxPerHour: DEFAULT_MAX_PER_HOUR,
  };
  let text;
  try {
    text = fs.readFileSync(policyFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return defaults;
    throw new PolicyError(`cannot read ${policyFile}: ${error.code || error.message}`);
  }
  let raw;
  try { raw = JSON.parse(text); } catch { throw new PolicyError(`${policyFile} is not valid JSON`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PolicyError(`${policyFile} must hold a JSON object`);
  const policy = { ...defaults, source: policyFile };
  if (raw.expectedOrgs !== undefined) {
    if (!raw.expectedOrgs || typeof raw.expectedOrgs !== 'object' || Array.isArray(raw.expectedOrgs)) {
      throw new PolicyError('expectedOrgs must be an object keyed by profile id');
    }
    for (const [id, rule] of Object.entries(raw.expectedOrgs)) {
      const keys = rule && typeof rule === 'object' ? Object.keys(rule) : [];
      const ok = keys.length === 1 && ['equals', 'notStartsWith'].includes(keys[0])
        && typeof rule[keys[0]] === 'string' && rule[keys[0]].length > 0;
      if (!ok) throw new PolicyError(`expectedOrgs.${id} must be {"equals": "..."} or {"notStartsWith": "..."}`);
    }
    policy.expectedOrgs = raw.expectedOrgs;
  }
  // Naming either folder list replaces the home-directory default entirely.
  if (raw.cwdAllow !== undefined || raw.cwdAllowTrees !== undefined) {
    policy.cwdAllow = raw.cwdAllow === undefined ? [] : checkDirList(raw.cwdAllow, 'cwdAllow');
    policy.cwdAllowTrees = raw.cwdAllowTrees === undefined ? [] : checkDirList(raw.cwdAllowTrees, 'cwdAllowTrees');
  }
  if (raw.maxLive !== undefined) policy.maxLive = checkCount(raw.maxLive, 'maxLive');
  if (raw.maxPerHour !== undefined) policy.maxPerHour = checkCount(raw.maxPerHour, 'maxPerHour');
  return policy;
}

// ------------------------------------------------------------ controller ----

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

function createController({
  home = os.homedir(),
  configFile = defaultConfigFile(),
  policyFile = null,
  controlDir = CONTROL_DIR,
  defaultCwd = process.cwd(),
  listPanes = realListPanes,
  runHarbor = (args) => realRunHarbor(args),
  ancestors = realAncestors,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  resultWaitMs = RESULT_WAIT_MS,
  fallbackWaitMs = FALLBACK_WAIT_MS,
  platform = process.platform,
} = {}) {
  const policyPath = policyFile || policyFileFor(configFile);
  const ledgerPath = path.join(controlDir, 'ledger.jsonl');
  const resultsDir = path.join(controlDir, 'results');
  const nowS = () => now() / 1000;

  // Profiles Harbor would launch as Claude: the same rule as control-intent.js
  // resolveProfile (a profile with no provider is a Claude profile).
  function claudeProfiles() {
    const config = readJsonSync(configFile) || {};
    return (Array.isArray(config.profiles) ? config.profiles : [])
      .filter((p) => p && typeof p.id === 'string' && p.id && (p.provider || 'claude') === 'claude')
      .map((p) => ({ id: p.id, configHome: typeof p.configHome === 'string' && p.configHome ? p.configHome : null }));
  }

  function allProfiles() {
    const config = readJsonSync(configFile) || {};
    return (Array.isArray(config.profiles) ? config.profiles : []).filter((p) => p && typeof p.id === 'string');
  }

  // Only oauthAccount.organizationName is used.
  function orgName(profile) {
    const data = profile.configHome ? readJsonSync(claudeConfigFile(profile.configHome)) : null;
    const name = data?.oauthAccount?.organizationName;
    return typeof name === 'string' ? name : null;
  }

  function checkOrg(profile, policy) {
    const rule = policy.expectedOrgs[profile.id];
    if (!rule) return null;
    const org = orgName(profile);
    if (org == null) return `cannot read the signed-in organization for profile "${profile.id}"; refusing`;
    const ok = 'equals' in rule ? org === rule.equals : !org.startsWith(rule.notStartsWith);
    if (ok) return null;
    const expected = 'equals' in rule ? `exactly "${rule.equals}"` : `not starting with "${rule.notStartsWith}"`;
    return `account drift: profile "${profile.id}" is signed in to "${org}", expected ${expected}; refusing`;
  }

  async function checkCwd(cwd, policy) {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return { error: 'cwd must be an absolute path' };
    const real = await realDir(cwd);
    if (!real) return { error: `cwd does not exist or is not a directory: ${cwd}` };
    for (const dir of policy.cwdAllow) {
      const allowed = await realDir(dir);
      if (allowed && samePath(real, allowed, platform)) return { cwd: real };
    }
    for (const dir of policy.cwdAllowTrees) {
      const tree = await realDir(dir);
      if (tree && isStrictlyInside(real, tree, platform)) return { cwd: real };
    }
    const where = policy.source === 'default' ? `inside ${home}` : `allowed by ${policy.source}`;
    return { error: `cwd is not in the allowlist (must be a folder ${where}): ${real}` };
  }

  // <configHome>/sessions/<pid>.json: only pid and sessionId are used.
  function sessionIndex(profiles) {
    const byPid = new Map();
    const bySid = new Map();
    for (const profile of profiles) {
      if (!profile.configHome) continue;
      const dir = path.join(profile.configHome, 'sessions');
      let names = [];
      try { names = fs.readdirSync(dir); } catch { continue; }
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const data = readJsonSync(path.join(dir, name));
        if (!data || typeof data !== 'object') continue;
        const pid = data.pid;
        const sid = typeof data.sessionId === 'string' ? data.sessionId : null;
        if (Number.isInteger(pid)) byPid.set(pid, { profile: profile.id, sessionId: sid });
        if (sid) bySid.set(sid, profile.id);
      }
    }
    return { byPid, bySid };
  }

  function findTranscript(profiles, sid) {
    if (!sid || !SAFE_SESSION_RE.test(sid)) return null;
    for (const profile of profiles) {
      if (!profile.configHome) continue;
      const root = path.join(profile.configHome, 'projects');
      let dirs = [];
      try { dirs = fs.readdirSync(root); } catch { continue; }
      for (const dir of dirs) {
        const file = path.join(root, dir, `${sid}.jsonl`);
        if (fs.existsSync(file)) return { profile: profile.id, file };
      }
    }
    return null;
  }

  // The first real user prompt, 80 characters, for telling panes apart.
  function titleOf(file) {
    let text;
    try {
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(TITLE_SCAN_BYTES);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        text = buf.subarray(0, n).toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return null;
    }
    const lines = text.split('\n').slice(0, TITLE_SCAN_LINES);
    for (const line of lines) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row?.type !== 'user') continue;
      let content = row.message?.content;
      if (Array.isArray(content)) content = content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join(' ');
      if (typeof content === 'string' && content.trim() && !content.trimStart().startsWith('<')) {
        return content.split(/\s+/).filter(Boolean).join(' ').slice(0, 80);
      }
    }
    return null;
  }

  function readLedger() {
    let text = '';
    try { text = fs.readFileSync(ledgerPath, 'utf8'); } catch { return []; }
    const rows = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row && typeof row === 'object') {
          // Seconds; a millisecond stamp from another writer is converted.
          if (typeof row.ts === 'number' && row.ts > 1e11) row.ts /= 1000;
          rows.push(row);
        }
      } catch { /* a torn line is skipped */ }
    }
    return rows;
  }

  async function ensureControlDir() {
    await ensurePrivateDir(controlDir);
  }

  async function appendLedger(row) {
    await ensureControlDir();
    const handle = await fsp.open(ledgerPath, 'a', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(row)}\n`);
    } finally {
      await handle.close();
    }
    if (platform !== 'win32') await fsp.chmod(ledgerPath, 0o600);
  }

  async function writeTextFile(prefix, text) {
    await ensureControlDir();
    const real = await fsp.realpath(controlDir);
    const file = path.join(real, `${prefix}-${crypto.randomBytes(12).toString('hex')}.txt`);
    const handle = await fsp.open(file, 'wx', 0o600);
    try {
      await handle.writeFile(Buffer.from(text, 'utf8'));
    } finally {
      await handle.close();
    }
    if (platform !== 'win32') await fsp.chmod(file, 0o600);
    return file;
  }

  async function waitResult(intentId, timeoutMs) {
    const file = path.join(resultsDir, `${intentId}.json`);
    const deadline = now() + timeoutMs;
    for (;;) {
      let text = null;
      try { text = await fsp.readFile(file, 'utf8'); } catch { /* not yet */ }
      if (text != null) {
        try {
          const data = JSON.parse(text);
          await fsp.unlink(file).catch(() => {});
          return data;
        } catch { /* half written: Harbor renames atomically, so retry */ }
      }
      if (now() >= deadline) return null;
      await sleep(POLL_MS);
    }
  }

  async function findCaller(index) {
    let chain = [];
    try { chain = await ancestors(); } catch { return null; }
    for (const pid of chain || []) {
      const hit = index.byPid.get(pid);
      if (hit?.sessionId) return hit;
    }
    return null;
  }

  function checkCaps(rows, liveIds, policy) {
    const t = nowS();
    const lastHour = rows.filter((r) => typeof r.ts === 'number' && t - r.ts < HOUR_S).length;
    if (lastHour >= policy.maxPerHour) {
      return `launch cap reached: ${lastHour} in the last hour (max ${policy.maxPerHour})`;
    }
    let live = 0;
    for (const row of rows) {
      if (row.paneId) live += liveIds.has(row.paneId) ? 1 : 0;
      else if (typeof row.ts === 'number' && t - row.ts < UNKNOWN_PANE_LIVE_S) live += 1; // pane never seen: assume live for 10 min
    }
    if (live >= policy.maxLive) return `live control-opened panes cap reached: ${live} (max ${policy.maxLive})`;
    return null;
  }

  function attribute(row, profiles, index, everyProfile) {
    const agent = row.agent || null;
    const sid = typeof row.agent_session === 'string' ? row.agent_session : null;
    if (agent && agent !== 'claude') {
      const same = everyProfile.filter((p) => p.provider === agent);
      return { profile: same.length === 1 ? same[0].id : 'unknown', transcript: null };
    }
    const transcript = findTranscript(profiles, sid);
    const profile = index.byPid.get(row.pid)?.profile || (sid && index.bySid.get(sid)) || transcript?.profile || 'unknown';
    return { profile, transcript };
  }

  // ---- tool: harbor_list_sessions
  async function listSessions() {
    let rows;
    try {
      rows = await listPanes();
    } catch (error) {
      return fail(`cannot list Harbor panes (is Harbor's session daemon running?): ${error.code || error.message}`);
    }
    const profiles = claudeProfiles();
    const index = sessionIndex(profiles);
    const ledger = readLedger();
    const spawned = new Set(ledger.flatMap((r) => [r.paneId, r.sessionId]).filter(Boolean));
    const everyProfile = allProfiles();
    const panes = [];
    for (const row of rows || []) {
      if (!row || row.exit) continue;
      const sid = typeof row.agent_session === 'string' ? row.agent_session : null;
      const { profile, transcript } = attribute(row, profiles, index, everyProfile);
      panes.push({
        paneId: row.id ?? null,
        sessionId: sid,
        cwd: row.cwd ?? null,
        profile,
        agent: row.agent ?? null,
        status: row.agent_status ?? null,
        created_at: row.created_at ?? null,
        title: transcript ? titleOf(transcript.file) : null,
        spawned_by_control: Boolean((row.id && spawned.has(row.id)) || (sid && spawned.has(sid))),
      });
    }
    return { ok: true, count: panes.length, panes };
  }

  async function fallbackFind(beforeIds, cwd) {
    const deadline = now() + fallbackWaitMs;
    for (;;) {
      try {
        for (const row of (await listPanes()) || []) {
          if (!row || row.exit || beforeIds.has(row.id) || typeof row.cwd !== 'string') continue;
          const real = await realDir(row.cwd);
          if (real && samePath(real, cwd, platform)) return { ok: true, paneId: row.id, sessionId: row.agent_session || null };
        }
      } catch { /* keep polling */ }
      if (now() >= deadline) return null;
      await sleep(500);
    }
  }

  // ---- tool: harbor_new_session
  async function newSession({ profile, cwd, prompt, model, effort } = {}) {
    if (typeof profile !== 'string' || !profile) return fail('profile is required');
    if (prompt != null && typeof prompt !== 'string') return fail('prompt must be a string');
    if (prompt != null && Buffer.byteLength(prompt, 'utf8') > MAX_TEXT_BYTES) return fail(`prompt exceeds ${MAX_TEXT_BYTES / 1024} KB`);
    if (model != null && (typeof model !== 'string' || !MODEL_RE.test(model))) return fail('invalid model value');
    if (effort != null && (typeof effort !== 'string' || !EFFORT_RE.test(effort))) return fail('invalid effort value');
    let policy;
    try {
      policy = loadPolicy({ policyFile: policyPath, home });
    } catch (error) {
      return fail(`control policy error, refusing: ${error.message}`);
    }
    const profiles = claudeProfiles();
    const chosen = profiles.find((p) => p.id === profile);
    if (!chosen) {
      return fail(`"${profile}" is not a Claude profile in Harbor's config (Claude profiles: ${profiles.map((p) => p.id).join(', ') || 'none'})`);
    }
    const target = await checkCwd(cwd == null || cwd === '' ? defaultCwd : cwd, policy);
    if (target.error) return fail(target.error);
    const orgError = checkOrg(chosen, policy);
    if (orgError) return fail(orgError);

    const index = sessionIndex(profiles);
    const caller = await findCaller(index);
    const ledger = readLedger();
    if (caller && ledger.some((r) => r.sessionId && r.sessionId === caller.sessionId)) {
      return fail('depth limit: this session was itself opened by harbor-control and may not open more');
    }
    let before;
    try {
      before = await listPanes();
    } catch (error) {
      return fail(`cannot list Harbor panes (is Harbor's session daemon running?): ${error.code || error.message}`);
    }
    const beforeIds = new Set((before || []).map((r) => r?.id).filter(Boolean));
    const liveIds = new Set((before || []).filter((r) => r && !r.exit).map((r) => r.id));
    const capError = checkCaps(ledger, liveIds, policy);
    if (capError) return fail(capError);

    const intentId = crypto.randomBytes(16).toString('hex');
    if (!validIntentId(intentId)) return fail('internal: bad intent id');
    const args = ['--new-session', `--home=${chosen.id}`, `--cwd=${target.cwd}`];
    if (model) args.push(`--model=${model}`);
    if (effort) args.push(`--effort=${effort}`);
    let promptFile = null;
    try {
      if (prompt && prompt.trim()) {
        promptFile = await writeTextFile('prompt', prompt);
        args.push(`--prompt-file=${promptFile}`);
      }
    } catch (error) {
      return fail(`cannot write the prompt file: ${error.code || error.message}`);
    }
    args.push(`--intent-id=${intentId}`, '--no-focus-steal');
    const dropPrompt = async () => { if (promptFile) await fsp.unlink(promptFile).catch(() => {}); };
    try {
      await runHarbor(args);
    } catch (error) {
      await dropPrompt();
      return fail(`failed to run Harbor: ${error.message}`, { intentId });
    }

    let result = await waitResult(intentId, resultWaitMs);
    let note = null;
    if (result == null) {
      await dropPrompt();
      result = await fallbackFind(beforeIds, target.cwd);
      note = `no result from Harbor within ${Math.round(resultWaitMs / 1000)} s; found the pane by polling the pane list (the brief may not have been typed)`;
      if (result == null) {
        // Harbor may still open it: an unknown pane counts as live for 10 minutes.
        await appendLedger({
          ts: nowS(), intentId, profile: chosen.id, cwd: target.cwd, paneId: null, sessionId: null,
          callerSessionId: caller?.sessionId || null,
        }).catch(() => {});
        return fail(`timed out: no result from Harbor and no new pane in ${target.cwd}`, { intentId });
      }
    } else if (!result.ok) {
      return fail(result.error || 'Harbor refused the launch', { code: result.code || null, intentId });
    }
    await appendLedger({
      ts: nowS(), intentId, profile: chosen.id, cwd: target.cwd, paneId: result.paneId || null,
      sessionId: result.sessionId || null, callerSessionId: caller?.sessionId || null,
    });
    const out = {
      ok: true, paneId: result.paneId || null, sessionId: result.sessionId || null, cwd: target.cwd,
      profile: chosen.id, model: result.model || model || null, effort: result.effort || effort || null, intentId,
    };
    if (result.promptDelivered != null) out.promptDelivered = result.promptDelivered;
    if (note) out.note = note;
    if (!caller) out.caller_note = 'the calling session could not be identified, so the depth guard was not applied';
    return out;
  }

  // ---- tool: harbor_send
  async function send({ session, text, as_user: asUser = false } = {}) {
    if (typeof session !== 'string' || !session) return fail('session is required');
    if (typeof text !== 'string' || !text.trim()) return fail('text is empty');
    if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) return fail(`text exceeds ${MAX_TEXT_BYTES / 1024} KB`);
    const listing = await listSessions();
    if (!listing.ok) return listing;
    const wanted = session.toLowerCase();
    const pane = listing.panes.find((p) => [p.sessionId, p.paneId].some((v) => typeof v === 'string' && v.toLowerCase() === wanted));
    if (!pane) return fail('no live Harbor pane holds that session or pane id');
    const info = {
      paneId: pane.paneId, sessionId: pane.sessionId, cwd: pane.cwd, profile: pane.profile, title: pane.title,
    };
    if (asUser !== true) {
      return {
        ok: true,
        sent: false,
        session: info,
        guidance: 'Not sent. To talk to another Claude session, use Claude Code\'s native SendMessage: run ListAgents '
          + 'and pick the peer for this session by name (SendMessage addresses peers by name, not by session id; '
          + 'the cwd and title above help you match). Call harbor_send with as_user=true only when the user asked '
          + 'you to type into that pane as them.',
      };
    }
    if (pane.agent && pane.agent !== 'claude') return fail(`that pane runs ${pane.agent}, not Claude`, { session: info });
    if (!pane.sessionId) return fail('that pane has no Claude session id yet', { session: info });
    const intentId = crypto.randomBytes(16).toString('hex');
    let textFile;
    try {
      textFile = await writeTextFile('send', text);
    } catch (error) {
      return fail(`cannot write the text file: ${error.code || error.message}`);
    }
    const args = ['--send', `--session=${pane.sessionId}`, `--text-file=${textFile}`, `--intent-id=${intentId}`, '--no-focus-steal'];
    try {
      await runHarbor(args);
    } catch (error) {
      await fsp.unlink(textFile).catch(() => {});
      return fail(`failed to run Harbor: ${error.message}`, { intentId, session: info });
    }
    const result = await waitResult(intentId, resultWaitMs);
    if (result == null) {
      await fsp.unlink(textFile).catch(() => {});
      return fail('timed out waiting for Harbor\'s result', { intentId, session: info });
    }
    if (!result.ok) return fail(result.error || 'Harbor refused the send', { code: result.code || null, intentId, session: info });
    return { ok: true, sent: true, session: info, intentId };
  }

  return {
    listSessions, newSession, send, claudeProfiles, loadPolicy: () => loadPolicy({ policyFile: policyPath, home }),
    checkCwd, checkOrg, orgName, policyPath, ledgerPath,
  };
}

// --------------------------------------------------------- MCP transport ----

function toolDefinitions(profileIds = []) {
  const profile = { type: 'string', description: 'Harbor profile id of a Claude profile.' };
  if (profileIds.length) profile.enum = profileIds;
  return [
    {
      name: 'harbor_list_sessions',
      description: 'List the live Harbor panes (read-only): paneId, sessionId, cwd, profile, agent, status, created_at, '
        + 'title (first prompt), spawned_by_control.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    {
      name: 'harbor_new_session',
      description: 'Open a new, visible Harbor Claude pane for a Harbor profile in a folder, optionally with an opening '
        + 'prompt typed in as its first message (at most 64 KB; never put secrets in it). Returns paneId and sessionId. '
        + 'The folder defaults to this session\'s folder and must pass the control policy.',
      inputSchema: {
        type: 'object',
        properties: {
          profile,
          cwd: { type: 'string', description: 'Absolute folder for the new pane.' },
          prompt: { type: 'string', description: 'Opening prompt for the new session.' },
          model: { type: 'string', description: 'Model name; defaults to Harbor\'s new-session default.' },
          effort: { type: 'string', description: 'Effort level (e.g. low, medium, high, xhigh, max); defaults to Harbor\'s.' },
        },
        required: ['profile'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    {
      name: 'harbor_send',
      description: 'Type text into a live Harbor Claude pane, found by Claude session id or pane id. With as_user=false '
        + '(the default) nothing is sent: it returns the pane and guidance to use native SendMessage. as_user=true types '
        + 'the text as the user; use it only when the user asked for that.',
      inputSchema: {
        type: 'object',
        properties: {
          session: { type: 'string', description: 'Claude session id or Harbor pane id.' },
          text: { type: 'string', description: 'Text to type (at most 64 KB).' },
          as_user: { type: 'boolean', default: false, description: 'Type it into the pane as the user.' },
        },
        required: ['session', 'text'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
  ];
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

// One JSON-RPC message in, at most one out (null for a notification).
async function handleMessage(message, controller) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') {
    return rpcError(message && typeof message === 'object' && !Array.isArray(message) ? message.id : null, -32600, 'Invalid Request');
  }
  const { id, method, params } = message;
  const isNotification = id === undefined;
  if (typeof method !== 'string') return isNotification ? null : rpcError(id, -32600, 'Invalid Request');
  if (isNotification) return null; // notifications/initialized, notifications/cancelled, ...
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST_PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: 'Harbor control: list Harbor panes, open a Claude pane with a brief, or type into a pane as the user.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list': {
      let ids = [];
      try { ids = controller.claudeProfiles().map((p) => p.id); } catch { /* no enum */ }
      return reply({ tools: toolDefinitions(ids) });
    }
    case 'tools/call': {
      const name = params?.name;
      const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      const tools = {
        harbor_list_sessions: () => controller.listSessions(),
        harbor_new_session: () => controller.newSession(args),
        harbor_send: () => controller.send(args),
      };
      if (!Object.hasOwn(tools, name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
      let result;
      try {
        result = await tools[name]();
      } catch (error) {
        result = fail(`internal error: ${error.message}`);
      }
      return reply({
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        ...(result && result.ok === false ? { isError: true } : {}),
      });
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

function serve({ controller = createController(), input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  let pending = 0;
  let closed = false;
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const write = (msg) => { if (msg) output.write(`${JSON.stringify(msg)}\n`); };
  const settle = () => { if (closed && pending === 0) resolveDone(); };
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      write(rpcError(null, -32700, 'Parse error'));
      return;
    }
    if (Array.isArray(message)) {
      write(rpcError(null, -32600, 'Batches are not supported'));
      return;
    }
    pending += 1;
    handleMessage(message, controller)
      .then(write, (error) => write(rpcError(message?.id, -32603, `Internal error: ${error.message}`)))
      .finally(() => { pending -= 1; settle(); });
  });
  rl.on('close', () => { closed = true; settle(); });
  return done;
}

// ------------------------------------------------------------ --install ----

function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

function registrationTargets({ home, profiles, platform = process.platform }) {
  const files = [path.join(home, '.claude.json')];
  for (const profile of profiles) if (profile.configHome) files.push(claudeConfigFile(profile.configHome));
  const seen = new Set();
  const out = [];
  for (const file of files) {
    let key = path.resolve(file);
    try { key = fs.realpathSync(key); } catch { /* missing: reported later */ }
    key = normCase(key, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path.resolve(file));
  }
  return out;
}

function atomicWrite(file, text, mode) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.harbor-control-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    if (process.platform !== 'win32') fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* gone */ }
    throw error;
  }
}

function backupPath(file, when) {
  let candidate = `${file}.bak-harbor-control-${when}`;
  for (let i = 1; fs.existsSync(candidate); i += 1) candidate = `${file}.bak-harbor-control-${when}-${i}`;
  return candidate;
}

// Add (or remove) mcpServers["harbor-control"] in each Claude config file.
// Other keys are kept as they are; a file that changes underneath (Claude Code
// rewrites it often) is re-read and the edit applied again.
function updateRegistrations({
  mode, home = os.homedir(), configFile = defaultConfigFile(), harborBin = resolveHarborBin(),
  scriptPath = path.resolve(__filename), dryRun = false, now = new Date(), log = (line) => process.stdout.write(`${line}\n`),
  platform = process.platform,
}) {
  const install = mode === 'install';
  let entry = null;
  if (install) {
    if (!harborBin) throw new Error('cannot find the Harbor binary; run this with Harbor (ELECTRON_RUN_AS_NODE=1 <Harbor> <this script>) or set HARBOR_BIN');
    entry = { type: 'stdio', command: harborBin, args: [scriptPath], env: { ELECTRON_RUN_AS_NODE: '1' } };
    log(`${dryRun ? '[dry run] ' : ''}registration: ${JSON.stringify({ [SERVER_NAME]: entry })}`);
  }
  const controller = createController({ home, configFile });
  const targets = registrationTargets({ home, profiles: controller.claudeProfiles(), platform });
  const when = stamp(now);
  const report = [];
  for (const file of targets) {
    let outcome;
    for (let attempt = 0; attempt < 3 && !outcome; attempt += 1) {
      let original;
      let stat;
      try {
        original = fs.readFileSync(file, 'utf8');
        stat = fs.statSync(file);
      } catch (error) {
        outcome = error.code === 'ENOENT' ? 'skipped (no file)' : `skipped (cannot read: ${error.code})`;
        break;
      }
      let data;
      try { data = JSON.parse(original); } catch { outcome = 'skipped (not valid JSON; left alone)'; break; }
      if (!data || typeof data !== 'object' || Array.isArray(data)) { outcome = 'skipped (not a JSON object)'; break; }
      const servers = data.mcpServers && typeof data.mcpServers === 'object' && !Array.isArray(data.mcpServers) ? data.mcpServers : null;
      const current = servers ? servers[SERVER_NAME] : undefined;
      if (install && JSON.stringify(current) === JSON.stringify(entry)) { outcome = 'unchanged (already registered)'; break; }
      if (!install && current === undefined) { outcome = 'unchanged (not registered)'; break; }
      if (data.mcpServers !== undefined && !servers) { outcome = 'skipped (mcpServers is not an object)'; break; }
      const next = { ...data, mcpServers: { ...(servers || {}) } };
      if (install) next.mcpServers[SERVER_NAME] = entry;
      else delete next.mcpServers[SERVER_NAME];
      const verb = install ? (current === undefined ? 'added' : 'updated') : 'removed';
      if (dryRun) { outcome = `would be ${verb}`; break; }
      const indent = /^\{\s*\n(\s+)"/.exec(original)?.[1] || '  ';
      const text = JSON.stringify(next, null, indent.includes('\t') ? '\t' : indent.length) + (original.endsWith('\n') ? '\n' : '');
      // Someone else wrote it since we read it: read and apply again.
      if (fs.readFileSync(file, 'utf8') !== original) continue;
      const backup = backupPath(file, when);
      fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
      if (platform !== 'win32') fs.chmodSync(backup, stat.mode & 0o777);
      atomicWrite(file, text, stat.mode & 0o777);
      outcome = `${verb} (backup ${backup})`;
    }
    outcome ||= 'skipped (kept changing while being edited)';
    report.push({ file, outcome });
    log(`${file}: ${outcome}`);
  }
  return { entry, report };
}

function writePolicyFromCurrent({
  home = os.homedir(), configFile = defaultConfigFile(), force = false, dryRun = false,
  log = (line) => process.stdout.write(`${line}\n`),
}) {
  const controller = createController({ home, configFile });
  const file = controller.policyPath;
  if (fs.existsSync(file) && !force) {
    throw new Error(`${file} already exists; pass --force to replace it`);
  }
  const expectedOrgs = {};
  for (const profile of controller.claudeProfiles()) {
    const org = controller.orgName(profile);
    if (org) expectedOrgs[profile.id] = { equals: org };
    else log(`profile "${profile.id}": no signed-in organization found; no check pinned for it`);
  }
  const policy = {
    expectedOrgs, cwdAllowTrees: [home], maxLive: DEFAULT_MAX_LIVE, maxPerHour: DEFAULT_MAX_PER_HOUR,
  };
  const text = `${JSON.stringify(policy, null, 2)}\n`;
  if (dryRun) {
    log(`[dry run] would write ${file}:\n${text}`);
    return { file, policy };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, text, 0o600);
  log(`wrote ${file}:\n${text}`);
  return { file, policy };
}

const USAGE = `harbor-control-mcp: a local stdio MCP server for Harbor (list panes, open a Claude pane with a brief, type into a pane).

Usage:
  harbor-control-mcp.cjs                      serve MCP over stdio (what an MCP client runs)
  harbor-control-mcp.cjs --install [--dry-run]
      register "${SERVER_NAME}" in mcpServers of ~/.claude.json and of every Claude profile's
      <configHome>/.claude.json (each file is backed up first as <file>.bak-harbor-control-<stamp>)
  harbor-control-mcp.cjs --uninstall [--dry-run]
      remove that registration the same way
  harbor-control-mcp.cjs --write-policy-from-current [--force] [--dry-run]
      write <Harbor userData>/control-policy.json pinning each Claude profile's current organization
  harbor-control-mcp.cjs --help

Run it with Harbor's binary: ELECTRON_RUN_AS_NODE=1 <Harbor binary> <path to this script>.
Environment: HARBOR_BIN (the Harbor binary to launch), HARBOR_CONFIG_FILE (Harbor's config.json).
Policy: see the comment at the top of this file, or docs/CONFIGURATION.md.
`;

function main(argv = process.argv.slice(2)) {
  const flags = new Set(argv);
  const known = new Set(['--help', '-h', '--install', '--uninstall', '--write-policy-from-current', '--dry-run', '--force']);
  const unknown = argv.filter((a) => !known.has(a));
  if (flags.has('--help') || flags.has('-h')) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (unknown.length) {
    process.stderr.write(`unknown argument: ${unknown[0]}\n\n${USAGE}`);
    return 2;
  }
  const modes = ['--install', '--uninstall', '--write-policy-from-current'].filter((m) => flags.has(m));
  if (modes.length > 1) {
    process.stderr.write(`choose one of ${modes.join(', ')}\n`);
    return 2;
  }
  const dryRun = flags.has('--dry-run');
  try {
    if (modes[0] === '--install') { updateRegistrations({ mode: 'install', dryRun }); return 0; }
    if (modes[0] === '--uninstall') { updateRegistrations({ mode: 'uninstall', dryRun }); return 0; }
    if (modes[0] === '--write-policy-from-current') { writePolicyFromCurrent({ force: flags.has('--force'), dryRun }); return 0; }
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  if (dryRun || flags.has('--force')) {
    process.stderr.write(`--dry-run/--force only go with --install, --uninstall or --write-policy-from-current\n`);
    return 2;
  }
  serve().then(() => process.exit(0));
  return null;
}

if (require.main === module) {
  const code = main();
  if (code != null) process.exitCode = code;
}

module.exports = {
  RESULT_WAIT_MS, FALLBACK_WAIT_MS, MODEL_RE, EFFORT_RE, SERVER_NAME, CHILD_ENV_DROP,
  createController, loadPolicy, PolicyError, handleMessage, serve, toolDefinitions,
  resolveHarborBin, childEnv, parsePsTable, ancestorChain, isStrictlyInside, samePath,
  updateRegistrations, registrationTargets, writePolicyFromCurrent, policyFileFor, stamp, main, USAGE,
};
