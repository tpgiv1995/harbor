'use strict';

// bin/harbor-control-mcp.cjs: the local MCP server that drives Harbor's
// second-instance control flags. Every effect is injected: the pane list is an
// array, "Harbor" is a function that writes the result file the real one
// would, the clock is a number. No Harbor, daemon or real Claude home is ever
// touched; the two subprocess specs run with a throwaway HOME and config.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { PassThrough } = require('node:stream');

const { realTmpDir } = require('../support/real-tmpdir.js');
const mcp = require('../../../bin/harbor-control-mcp.cjs');

const SCRIPT = path.resolve(__dirname, '../../../bin/harbor-control-mcp.cjs');
const POSIX = process.platform !== 'win32';
const POSIX_ONLY = { skip: !POSIX && 'POSIX file modes and symlinks' };
const SID = (n) => `11111111-2222-4333-8444-${String(n).padStart(12, '0')}`;
const mode = (file) => fs.statSync(file).mode & 0o777;

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function pane(id, sid, cwd, { pid = 1, agent = 'claude', exit = null } = {}) {
  return {
    id, agent_session: sid, cwd, agent, pid, exit, agent_status: 'idle',
    created_at: '2026-01-01T00:00:00.000Z', argv: ['claude', '--model', 'opus', 'argv-must-not-leak'],
  };
}

// A throwaway machine: a home with two Claude homes and a Codex home, Harbor's
// config, a control dir, folders inside and outside the home, and a fake Harbor.
function world(t, { extraProfiles = [] } = {}) {
  const root = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-ctlmcp-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const home = path.join(root, 'home');
  const homes = { work: path.join(home, '.claude-work'), personal: path.join(home, '.claude-personal') };
  const orgs = { work: 'Example Work Org', personal: "someone@example.com's Organization" };
  for (const [id, dir] of Object.entries(homes)) {
    fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
    writeJson(path.join(dir, '.claude.json'), { oauthAccount: { organizationName: orgs[id] }, untouched: { keep: true } });
  }
  const userData = path.join(root, 'userData');
  const configFile = path.join(userData, 'config.json');
  writeJson(configFile, {
    profiles: [
      { id: 'work', provider: 'claude', configHome: homes.work },
      { id: 'personal', configHome: homes.personal }, // no provider: Harbor treats it as Claude
      { id: 'codex', provider: 'codex', configHome: path.join(home, '.codex') },
      ...extraProfiles,
    ],
  });
  const controlDir = path.join(root, 'control');
  const proj = path.join(home, 'projects', 'app');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const w = {
    root, home, homes, orgs, userData, configFile, controlDir, proj, outside,
    policyFile: path.join(userData, 'control-policy.json'),
    ledgerFile: path.join(controlDir, 'ledger.jsonl'),
    panes: [], runs: [], briefs: [], result: 'ok', clock: 1_800_000_000_000, callers: [], newPaneOnRun: true, runError: null,
  };
  w.runHarbor = async (args) => {
    w.runs.push(args);
    if (w.runError) throw w.runError;
    const flag = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;
    const intent = flag('--intent-id');
    const cwd = flag('--cwd');
    const textFile = flag('--prompt-file') || flag('--text-file');
    if (textFile) {
      // What Harbor does: read once, unlink.
      w.briefs.push({ text: fs.readFileSync(textFile, 'utf8'), mode: mode(textFile), dir: path.dirname(textFile) });
      fs.unlinkSync(textFile);
    }
    if (cwd && w.newPaneOnRun) w.panes.push(pane(`pane-${w.panes.length}`, SID(w.panes.length), cwd));
    if (w.result === 'none') return;
    const body = w.result === 'ok'
      ? (cwd
        ? { ok: true, action: 'new-session', paneId: w.panes.at(-1).id, sessionId: w.panes.at(-1).agent_session, cwd, model: 'opus', effort: 'high', promptDelivered: Boolean(textFile) }
        : { ok: true, action: 'send', paneId: 'pane-x', sessionId: flag('--session') })
      : { ok: false, action: cwd ? 'new-session' : 'send', code: 'UNKNOWN_PROFILE', error: 'UNKNOWN_PROFILE: refused by Harbor' };
    writeJson(path.join(controlDir, 'results', `${intent}.json`), body);
  };
  w.controller = (overrides = {}) => mcp.createController({
    home, configFile, controlDir, defaultCwd: proj,
    listPanes: async () => {
      if (w.listError) throw w.listError;
      return w.panes.map((p) => ({ ...p }));
    },
    runHarbor: w.runHarbor,
    ancestors: async () => w.callers,
    now: () => w.clock,
    sleep: async (ms) => { w.clock += ms; },
    resultWaitMs: 1000,
    fallbackWaitMs: 1000,
    ...overrides,
  });
  w.sessionFile = (profile, pid, sessionId) => writeJson(path.join(homes[profile], 'sessions', `${pid}.json`), { pid, sessionId, cwd: proj, status: 'idle' });
  w.ledger = (rows) => {
    fs.mkdirSync(controlDir, { recursive: true });
    fs.writeFileSync(w.ledgerFile, rows.map((r) => `${JSON.stringify(r)}\n`).join(''), { mode: 0o600 });
  };
  w.ledgerRows = () => fs.readFileSync(w.ledgerFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  w.policy = (value) => fs.writeFileSync(w.policyFile, typeof value === 'string' ? value : JSON.stringify(value));
  w.nowS = () => w.clock / 1000;
  return w;
}

// ---- harbor_list_sessions ---------------------------------------------------

test('list attributes each pane to its profile, skips exited panes and never returns argv', async (t) => {
  const w = world(t);
  w.sessionFile('work', 111, SID(1));
  w.sessionFile('personal', 222, SID(2));
  const transcriptDir = path.join(w.homes.personal, 'projects', '-proj');
  writeJson(path.join(transcriptDir, `${SID(3)}.jsonl`), { type: 'summary' });
  w.panes = [
    pane('pa', SID(1), w.proj, { pid: 111 }), // by pid
    pane('pb', SID(2), w.proj, { pid: 999 }), // by the session file's sessionId
    pane('pc', SID(3), w.proj, { pid: 5 }), // by where its transcript lives
    pane('pd', SID(4), w.proj, { pid: 6 }), // nothing knows it
    pane('pe', null, w.proj, { pid: 7, agent: 'codex' }), // the only codex profile
    pane('pf', SID(5), w.proj, { pid: 8, exit: { code: 0, at: 'x' } }),
  ];
  const out = await w.controller().listSessions();
  assert.equal(out.ok, true);
  assert.equal(out.count, 5);
  assert.deepEqual(Object.fromEntries(out.panes.map((p) => [p.paneId, p.profile])), {
    pa: 'work', pb: 'personal', pc: 'personal', pd: 'unknown', pe: 'codex',
  });
  assert.equal(JSON.stringify(out).includes('argv-must-not-leak'), false);
  assert.deepEqual(Object.keys(out.panes[0]).sort(), ['agent', 'created_at', 'cwd', 'paneId', 'profile', 'sessionId', 'spawned_by_control', 'status', 'title']);
});

test('list titles a pane by its first real prompt (80 chars) and flags control-opened panes', async (t) => {
  const w = world(t);
  const file = path.join(w.homes.work, 'projects', '-p', `${SID(1)}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    { type: 'user', message: { content: '<command-name>/clear</command-name>' } },
    { type: 'user', message: { content: [{ type: 'text', text: `  hello\n  ${'x'.repeat(200)}` }] } },
  ].map((r) => JSON.stringify(r)).join('\n'));
  w.ledger([{ ts: 1, paneId: 'pa', sessionId: SID(1) }]);
  w.panes = [pane('pa', SID(1), w.proj), pane('pb', SID(2), w.proj)];
  const [a, b] = (await w.controller().listSessions()).panes;
  assert.equal(a.title.length, 80);
  assert.ok(a.title.startsWith('hello xxx'));
  assert.equal(a.spawned_by_control, true);
  assert.equal(b.spawned_by_control, false);
  assert.equal(b.title, null);
});

test('a daemon that cannot be reached is reported, not thrown', async (t) => {
  const w = world(t);
  w.listError = Object.assign(new Error('connect ENOENT'), { code: 'ENOENT' });
  const out = await w.controller().listSessions();
  assert.equal(out.ok, false);
  assert.match(out.error, /cannot list Harbor panes.*ENOENT/);
});

// ---- profile and organization guards ----------------------------------------

test('the profile must be a configured Claude profile; nothing runs otherwise', async (t) => {
  const w = world(t);
  const c = w.controller();
  for (const profile of ['codex', 'nope', 'WORK', '']) {
    const r = await c.newSession({ profile, cwd: w.proj });
    assert.equal(r.ok, false, profile);
  }
  assert.match((await c.newSession({ profile: 'codex', cwd: w.proj })).error, /not a Claude profile.*work, personal/);
  assert.equal(w.runs.length, 0);
  assert.equal((await c.newSession({ profile: 'personal', cwd: w.proj })).ok, true); // no provider = Claude
});

test('with no policy file there is no organization check', async (t) => {
  const w = world(t);
  writeJson(path.join(w.homes.work, '.claude.json'), { oauthAccount: { organizationName: 'Somewhere Else' } });
  assert.equal((await w.controller().newSession({ profile: 'work', cwd: w.proj })).ok, true);
});

test('expectedOrgs refuses account drift (equals and notStartsWith) and passes a match', async (t) => {
  const w = world(t);
  w.policy({ expectedOrgs: { work: { equals: 'Example Work Org' }, personal: { notStartsWith: 'Example' } } });
  const c = w.controller();
  assert.equal((await c.newSession({ profile: 'work', cwd: w.proj })).ok, true);
  assert.equal((await c.newSession({ profile: 'personal', cwd: w.proj })).ok, true);
  writeJson(path.join(w.homes.work, '.claude.json'), { oauthAccount: { organizationName: 'Example Work Org 2' } });
  writeJson(path.join(w.homes.personal, '.claude.json'), { oauthAccount: { organizationName: 'Example Work Org' } });
  const runs = w.runs.length;
  const work = await c.newSession({ profile: 'work', cwd: w.proj });
  const personal = await c.newSession({ profile: 'personal', cwd: w.proj });
  assert.match(work.error, /account drift.*"Example Work Org 2".*exactly "Example Work Org"/);
  assert.match(personal.error, /account drift.*not starting with "Example"/);
  assert.equal(w.runs.length, runs);
});

test('an organization that cannot be read is refused only when a rule names that profile', async (t) => {
  const w = world(t);
  fs.unlinkSync(path.join(w.homes.work, '.claude.json'));
  w.policy({ expectedOrgs: { work: { equals: 'Example Work Org' } } });
  assert.match((await w.controller().newSession({ profile: 'work', cwd: w.proj })).error, /cannot read the signed-in organization/);
  w.policy({ expectedOrgs: { personal: { equals: "someone@example.com's Organization" } } });
  assert.equal((await w.controller().newSession({ profile: 'work', cwd: w.proj })).ok, true);
});

test('only oauthAccount.organizationName is used from a Claude home config', (t) => {
  const w = world(t);
  writeJson(path.join(w.homes.work, '.claude.json'), { oauthAccount: { organizationName: 7, emailAddress: 'a@b.c' } });
  const c = w.controller();
  assert.equal(c.orgName({ id: 'work', configHome: w.homes.work }), null);
  assert.equal(c.orgName({ id: 'personal', configHome: w.homes.personal }), w.orgs.personal);
});

test('a policy file that is unreadable or malformed refuses every launch (fail closed)', async (t) => {
  const w = world(t);
  const bad = [
    '{not json', '[]',
    { expectedOrgs: { work: { equals: 'a', notStartsWith: 'b' } } },
    { expectedOrgs: { work: { equals: '' } } },
    { expectedOrgs: { work: { contains: 'x' } } },
    { maxLive: -1 }, { maxPerHour: 1.5 }, { cwdAllow: ['relative/dir'] }, { cwdAllowTrees: 'not-a-list' },
  ];
  for (const value of bad) {
    w.policy(value);
    const r = await w.controller().newSession({ profile: 'work', cwd: w.proj });
    assert.equal(r.ok, false, JSON.stringify(value));
    assert.match(r.error, /control policy error/);
  }
  assert.equal(w.runs.length, 0);
});

test('the policy defaults: no org rules, folders strictly inside home, 4 live, 10 an hour', (t) => {
  const w = world(t);
  const policy = mcp.loadPolicy({ policyFile: w.policyFile, home: w.home });
  assert.deepEqual(policy, {
    source: 'default', expectedOrgs: {}, cwdAllow: [], cwdAllowTrees: [w.home], maxLive: 4, maxPerHour: 10,
  });
  assert.equal(mcp.policyFileFor(w.configFile), w.policyFile);
});

// ---- folder guard ---------------------------------------------------------------

test('default folder rule: an existing absolute folder strictly inside home; the session folder when omitted', async (t) => {
  const w = world(t);
  const c = w.controller();
  assert.match((await c.newSession({ profile: 'work', cwd: w.outside })).error, /not in the allowlist/);
  assert.match((await c.newSession({ profile: 'work', cwd: w.home })).error, /not in the allowlist/);
  assert.match((await c.newSession({ profile: 'work', cwd: path.join(w.proj, 'missing') })).error, /does not exist/);
  assert.match((await c.newSession({ profile: 'work', cwd: 'projects/app' })).error, /absolute/);
  assert.equal(w.runs.length, 0);
  const omitted = await c.newSession({ profile: 'work' });
  assert.equal(omitted.ok, true);
  assert.equal(omitted.cwd, fs.realpathSync(w.proj));
});

test('a symlink inside the allowed tree that points outside it is refused', POSIX_ONLY, async (t) => {
  const w = world(t);
  const link = path.join(w.home, 'projects', 'escape');
  fs.symlinkSync(w.outside, link);
  const r = await w.controller().newSession({ profile: 'work', cwd: link });
  assert.match(r.error, /not in the allowlist/);
  assert.equal(w.runs.length, 0);
});

test('cwdAllow is exact, cwdAllowTrees is strictly below, and naming either replaces the home default', async (t) => {
  const w = world(t);
  const exact = path.join(w.outside, 'exact');
  const tree = path.join(w.outside, 'tree');
  fs.mkdirSync(path.join(exact, 'child'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'child'), { recursive: true });
  w.policy({ cwdAllow: [exact], cwdAllowTrees: [tree] });
  const c = w.controller();
  assert.equal((await c.newSession({ profile: 'work', cwd: exact })).ok, true);
  assert.match((await c.newSession({ profile: 'work', cwd: path.join(exact, 'child') })).error, /allowlist/);
  assert.equal((await c.newSession({ profile: 'work', cwd: path.join(tree, 'child') })).ok, true);
  assert.match((await c.newSession({ profile: 'work', cwd: tree })).error, /allowlist/);
  assert.match((await c.newSession({ profile: 'work', cwd: w.proj })).error, /allowlist/); // home no longer implied
});

// ---- caps -------------------------------------------------------------------------

test('at most maxLive control-opened panes may be alive; exited ones free a slot', async (t) => {
  const w = world(t);
  w.panes = [0, 1, 2, 3].map((i) => pane(`p${i}`, SID(i), w.proj));
  w.ledger([0, 1, 2, 3].map((i) => ({ ts: w.nowS() - 4000, paneId: `p${i}`, sessionId: SID(i) })));
  assert.match((await w.controller().newSession({ profile: 'work', cwd: w.proj })).error, /live control-opened panes cap reached: 4/);
  w.panes[0].exit = { code: 0, at: 'x' };
  assert.equal((await w.controller().newSession({ profile: 'work', cwd: w.proj })).ok, true);
});

test('at most maxPerHour launches in a rolling hour', async (t) => {
  const w = world(t);
  w.ledger(Array.from({ length: 10 }, (_, i) => ({ ts: w.nowS() - 100, paneId: `gone${i}` })));
  assert.match((await w.controller().newSession({ profile: 'work', cwd: w.proj })).error, /10 in the last hour/);
  w.ledger(Array.from({ length: 10 }, (_, i) => ({ ts: w.nowS() - 3700, paneId: `gone${i}` })));
  assert.equal((await w.controller().newSession({ profile: 'work', cwd: w.proj })).ok, true);
});

test('a launch whose pane was never seen counts as live for 10 minutes', async (t) => {
  const w = world(t);
  w.ledger(Array.from({ length: 4 }, () => ({ ts: w.nowS() - 300, paneId: null })));
  assert.match((await w.controller().newSession({ profile: 'work', cwd: w.proj })).error, /live/);
  w.ledger(Array.from({ length: 4 }, () => ({ ts: w.nowS() - 700, paneId: null })));
  assert.equal((await w.controller().newSession({ profile: 'work', cwd: w.proj })).ok, true);
});

test('the policy can tighten the caps, and millisecond ledger stamps are read as seconds', async (t) => {
  const w = world(t);
  w.policy({ maxPerHour: 1, maxLive: 9 });
  w.ledger([{ ts: w.clock - 60_000, paneId: 'gone' }]);
  assert.match((await w.controller().newSession({ profile: 'work', cwd: w.proj })).error, /1 in the last hour \(max 1\)/);
  w.policy({ maxLive: 0 });
  w.ledger([]);
  assert.match((await w.controller().newSession({ profile: 'work', cwd: w.proj })).error, /max 0/);
});

// ---- depth ------------------------------------------------------------------------

test('depth 1: a session that harbor-control opened may not open more', async (t) => {
  const w = world(t);
  w.sessionFile('work', 4242, SID(42));
  w.callers = [10, 4242];
  w.ledger([{ ts: w.nowS() - 5000, paneId: 'old', sessionId: SID(42) }]);
  const r = await w.controller().newSession({ profile: 'work', cwd: w.proj });
  assert.match(r.error, /depth limit/);
  assert.equal(w.runs.length, 0);
});

test('a caller the user opened may launch, and is recorded as the caller', async (t) => {
  const w = world(t);
  w.sessionFile('personal', 4242, SID(42));
  w.callers = [4242];
  const r = await w.controller().newSession({ profile: 'work', cwd: w.proj });
  assert.equal(r.ok, true);
  assert.equal(r.caller_note, undefined);
  assert.equal(w.ledgerRows().at(-1).callerSessionId, SID(42));
});

test('a caller that cannot be identified may launch, with a note', async (t) => {
  const w = world(t);
  w.callers = [77, 78];
  const r = await w.controller().newSession({ profile: 'work', cwd: w.proj });
  assert.equal(r.ok, true);
  assert.match(r.caller_note, /could not be identified/);
  const broken = await world(t).controller({ ancestors: async () => { throw new Error('ps gone'); } }).newSession({ profile: 'work' });
  assert.equal(broken.ok, true);
});

// ---- values ---------------------------------------------------------------------

test('model and effort values cannot carry flags or spaces', async (t) => {
  const w = world(t);
  const c = w.controller();
  for (const model of ['--dangerously-skip-permissions', '-opus', 'x --cwd=/etc', 'a b', 'x'.repeat(65), '']) {
    if (model === '') continue;
    assert.match((await c.newSession({ profile: 'work', cwd: w.proj, model })).error, /invalid model/, model);
  }
  for (const effort of ['--x', 'HIGH', 'x high', 'max;rm']) {
    assert.match((await c.newSession({ profile: 'work', cwd: w.proj, effort })).error, /invalid effort/, effort);
  }
  assert.equal(w.runs.length, 0);
  assert.equal((await c.newSession({ profile: 'work', cwd: w.proj, model: 'claude-opus-5-5[1m]', effort: 'xhigh' })).ok, true);
  assert.ok(w.runs[0].includes('--model=claude-opus-5-5[1m]'));
});

test('a prompt over 64 KB is refused before anything is written', async (t) => {
  const w = world(t);
  const r = await w.controller().newSession({ profile: 'work', cwd: w.proj, prompt: 'é'.repeat(32 * 1024 + 1) });
  assert.match(r.error, /exceeds 64 KB/);
  assert.equal(w.runs.length, 0);
  assert.equal(fs.existsSync(w.controlDir), false);
});

// ---- harbor_new_session -----------------------------------------------------------

test('a launch passes the flags, carries the prompt by an owner-only file, and records a ledger row', async (t) => {
  const w = world(t);
  const brief = 'Read the runbook and report. TOKEN-LIKE-WORD';
  const r = await w.controller().newSession({ profile: 'work', cwd: w.proj, prompt: brief, model: 'opus', effort: 'high' });
  assert.equal(r.ok, true);
  assert.equal(r.paneId, 'pane-0');
  assert.equal(r.sessionId, SID(0));
  assert.equal(r.promptDelivered, true);
  assert.match(r.intentId, /^[0-9a-f]{32}$/);
  const args = w.runs[0];
  assert.deepEqual(args.slice(0, 5), ['--new-session', '--home=work', `--cwd=${fs.realpathSync(w.proj)}`, '--model=opus', '--effort=high']);
  assert.ok(args.some((a) => a.startsWith('--prompt-file=')));
  assert.deepEqual(args.slice(-2), [`--intent-id=${r.intentId}`, '--no-focus-steal']);
  assert.equal(args.some((a) => a.includes('runbook')), false, 'the prompt is never on argv');
  assert.equal(w.briefs[0].text, brief);
  assert.equal(w.briefs[0].dir, fs.realpathSync(w.controlDir));
  const row = w.ledgerRows()[0];
  assert.deepEqual(Object.keys(row).sort(), ['callerSessionId', 'cwd', 'intentId', 'paneId', 'profile', 'sessionId', 'ts']);
  assert.equal(row.paneId, 'pane-0');
  assert.equal(row.ts, w.nowS());
  assert.equal(fs.readFileSync(w.ledgerFile, 'utf8').includes('runbook'), false, 'the prompt is never logged');
  assert.equal(fs.existsSync(path.join(w.controlDir, 'results', `${r.intentId}.json`)), false, 'the result is consumed');
  if (POSIX) {
    assert.equal(w.briefs[0].mode, 0o600);
    assert.equal(mode(w.controlDir), 0o700);
    assert.equal(mode(w.ledgerFile), 0o600);
  }
});

test('a launch without a prompt sends no prompt file', async (t) => {
  const w = world(t);
  assert.equal((await w.controller().newSession({ profile: 'work', cwd: w.proj, prompt: '   ' })).ok, true);
  assert.equal(w.runs[0].some((a) => a.startsWith('--prompt-file')), false);
  assert.equal(w.runs[0].some((a) => a.startsWith('--model')), false);
});

test('a refusal from Harbor is returned with its code and leaves no ledger row', async (t) => {
  const w = world(t);
  w.result = 'fail';
  const r = await w.controller().newSession({ profile: 'work', cwd: w.proj });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'UNKNOWN_PROFILE');
  assert.match(r.error, /refused by Harbor/);
  assert.equal(fs.existsSync(w.ledgerFile), false);
});

test('Harbor failing to start is reported and the prompt file is removed', async (t) => {
  const w = world(t);
  w.runError = new Error('spawn ENOENT');
  const r = await w.controller().newSession({ profile: 'work', cwd: w.proj, prompt: 'brief' });
  assert.match(r.error, /failed to run Harbor: spawn ENOENT/);
  assert.deepEqual(fs.readdirSync(w.controlDir).filter((n) => n.endsWith('.txt')), []);
  assert.equal(fs.existsSync(w.ledgerFile), false);
});

test('the result wait defaults past Harbor\'s 180 s cap, then falls back to the pane list', async (t) => {
  assert.ok(mcp.RESULT_WAIT_MS >= 190_000);
  const w = world(t);
  w.result = 'none';
  const start = w.clock;
  const r = await w.controller({ resultWaitMs: undefined }).newSession({ profile: 'work', cwd: w.proj });
  assert.ok(w.clock - start >= 190_000, `waited ${w.clock - start} ms`);
  assert.equal(r.ok, true);
  assert.equal(r.paneId, 'pane-0');
  assert.match(r.note, /polling the pane list/);
  assert.equal(w.ledgerRows()[0].paneId, 'pane-0');
});

test('no result and no new pane: an error, the brief removed, and the launch still counted', async (t) => {
  const w = world(t);
  w.result = 'none';
  w.newPaneOnRun = false;
  w.panes = [pane('older', SID(9), w.proj)]; // already there before: not the new one
  // A Harbor that never read its brief.
  w.runHarbor = async (args) => { w.runs.push(args); };
  const r = await w.controller().newSession({ profile: 'work', cwd: w.proj, prompt: 'brief' });
  assert.match(r.error, /timed out/);
  assert.deepEqual(fs.readdirSync(w.controlDir).filter((n) => n.endsWith('.txt')), []);
  const row = w.ledgerRows()[0];
  assert.equal(row.paneId, null);
  assert.equal(row.intentId, r.intentId);
});

// ---- harbor_send --------------------------------------------------------------------

test('send by default only returns the pane and SendMessage guidance', async (t) => {
  const w = world(t);
  w.panes = [pane('p0', SID(0), w.proj)];
  const r = await w.controller().send({ session: SID(0), text: 'hi' });
  assert.equal(r.ok, true);
  assert.equal(r.sent, false);
  assert.match(r.guidance, /SendMessage/);
  assert.match(r.guidance, /ListAgents/);
  assert.equal(r.session.paneId, 'p0');
  assert.equal(w.runs.length, 0);
});

test('send as_user types through a text file, found by session or pane id', async (t) => {
  const w = world(t);
  w.panes = [pane('p0', SID(0), w.proj)];
  const r = await w.controller().send({ session: SID(0).toUpperCase(), text: 'hello there', as_user: true });
  assert.equal(r.ok, true);
  assert.equal(r.sent, true);
  const args = w.runs[0];
  assert.equal(args[0], '--send');
  assert.ok(args.includes(`--session=${SID(0)}`));
  assert.ok(args.some((a) => a.startsWith('--text-file=')));
  assert.ok(args.includes('--no-focus-steal'));
  assert.equal(args.some((a) => a.includes('hello there')), false);
  assert.equal(w.briefs[0].text, 'hello there');
  if (POSIX) assert.equal(w.briefs[0].mode, 0o600);
  assert.equal((await w.controller().send({ session: 'p0', text: 'again', as_user: true })).sent, true);
});

test('send refuses empty or oversize text, unknown sessions and panes without a Claude session', async (t) => {
  const w = world(t);
  w.panes = [pane('p0', SID(0), w.proj), pane('p1', null, w.proj), pane('p2', SID(2), w.proj, { agent: 'codex' })];
  const c = w.controller();
  assert.match((await c.send({ session: SID(0), text: '  \n', as_user: true })).error, /empty/);
  assert.match((await c.send({ session: SID(0), text: '', as_user: false })).error, /empty/);
  assert.match((await c.send({ session: SID(0), text: 'x'.repeat(64 * 1024 + 1), as_user: true })).error, /64 KB/);
  assert.match((await c.send({ session: SID(7), text: 'x', as_user: true })).error, /no live Harbor pane/);
  assert.match((await c.send({ session: 'p1', text: 'x', as_user: true })).error, /no Claude session id/);
  assert.match((await c.send({ session: SID(2), text: 'x', as_user: true })).error, /runs codex/);
  assert.equal(w.runs.length, 0);
  w.result = 'fail';
  const refused = await c.send({ session: SID(0), text: 'x', as_user: true });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'UNKNOWN_PROFILE');
});

// ---- MCP protocol -------------------------------------------------------------------

test('initialize, ping, tools/list and errors follow MCP JSON-RPC', async (t) => {
  const w = world(t);
  const c = w.controller();
  const call = (message) => mcp.handleMessage({ jsonrpc: '2.0', ...message }, c);
  const init = await call({ id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't' } } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.equal(init.result.serverInfo.name, 'harbor-control');
  assert.equal((await call({ id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })).result.protocolVersion, '2025-06-18');
  assert.equal(await call({ method: 'notifications/initialized' }), null);
  assert.deepEqual(await call({ id: 3, method: 'ping' }), { jsonrpc: '2.0', id: 3, result: {} });
  const { tools } = (await call({ id: 4, method: 'tools/list' })).result;
  assert.deepEqual(tools.map((tool) => tool.name), ['harbor_list_sessions', 'harbor_new_session', 'harbor_send']);
  for (const tool of tools) assert.equal(tool.inputSchema.type, 'object');
  assert.deepEqual(tools[1].inputSchema.properties.profile.enum, ['work', 'personal']);
  assert.deepEqual(tools[1].inputSchema.required, ['profile']);
  assert.deepEqual(tools[2].inputSchema.required, ['session', 'text']);
  assert.equal((await call({ id: 5, method: 'resources/list' })).error.code, -32601);
  assert.equal((await call({ id: 6, method: 'tools/call', params: { name: 'nope', arguments: {} } })).error.code, -32602);
  assert.equal((await mcp.handleMessage({ id: 7, method: 'ping' }, c)).error.code, -32600);
  assert.equal((await mcp.handleMessage([1], c)).error.code, -32600);
});

test('tools/call returns the outcome as JSON text and marks refusals isError', async (t) => {
  const w = world(t);
  w.panes = [pane('p0', SID(0), w.proj)];
  const c = w.controller();
  const listed = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'harbor_list_sessions', arguments: {} } }, c);
  assert.equal(listed.result.isError, undefined);
  assert.equal(listed.result.content[0].type, 'text');
  assert.equal(JSON.parse(listed.result.content[0].text).panes[0].paneId, 'p0');
  const refused = await mcp.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'harbor_new_session', arguments: { profile: 'codex' } } }, c);
  assert.equal(refused.result.isError, true);
  assert.equal(JSON.parse(refused.result.content[0].text).ok, false);
  const opened = await mcp.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'harbor_new_session', arguments: { profile: 'work', prompt: 'go' } } }, c);
  assert.equal(JSON.parse(opened.result.content[0].text).ok, true);
});

test('the stdio framing is one JSON message per line, in and out', async (t) => {
  const w = world(t);
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', (chunk) => { text += chunk; });
  const done = mcp.serve({ controller: w.controller(), input, output });
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n\n`);
  input.write('{broken\n');
  input.write(`${JSON.stringify([{ jsonrpc: '2.0', id: 9, method: 'ping' }])}\n`);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'abc', method: 'ping' })}\r\n`);
  input.end();
  await done;
  const lines = text.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(text.endsWith('\n'), true);
  assert.equal(lines.length, 4);
  assert.deepEqual(lines.map((l) => l.id ?? null).sort(), [1, null, null, 'abc'].sort());
  assert.ok(lines.some((l) => l.error?.code === -32700));
  assert.ok(lines.some((l) => l.error?.code === -32600));
});

function isolatedEnv(w, extra = {}) {
  const env = { ...process.env, HOME: w.home, USERPROFILE: w.home, HARBOR_CONFIG_FILE: w.configFile, HARBOR_NO_DAEMON_START: '1', ...extra };
  for (const key of Object.keys(env)) {
    if (/^HARBOR_SESSIOND|^CLAUDE_CODE_|^CLAUDE_CONFIG_DIR$/.test(key)) delete env[key];
  }
  return env;
}

test('as a process: it serves initialize and tools/list over stdio and exits when stdin closes', async (t) => {
  const w = world(t);
  const child = spawn(process.execPath, [SCRIPT], { env: isolatedEnv(w), cwd: w.proj, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.on('close', (status) => { clearTimeout(timer); resolve(status); });
  });
  assert.equal(code, 0, stderr);
  assert.equal(stderr, '');
  const lines = stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.id), [1, 2]);
  assert.deepEqual(lines[1].result.tools[1].inputSchema.properties.profile.enum, ['work', 'personal']);
});

test('as a process: --help acts on nothing, an unknown argument is a usage error', (t) => {
  const w = world(t);
  const help = spawnSync(process.execPath, [SCRIPT, '--install', '--help'], { env: isolatedEnv(w), encoding: 'utf8', timeout: 20_000 });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--install \[--dry-run\]/);
  assert.equal(fs.readFileSync(path.join(w.homes.work, '.claude.json'), 'utf8').includes('harbor-control'), false);
  const bad = spawnSync(process.execPath, [SCRIPT, '--instal'], { env: isolatedEnv(w), encoding: 'utf8', timeout: 20_000 });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown argument: --instal/);
});

// ---- --install / --uninstall --------------------------------------------------------

function installWorld(t) {
  // A profile whose configHome IS the home: its .claude.json is ~/.claude.json, edited once.
  const w = world(t, { extraProfiles: [{ id: 'plain', provider: 'claude', configHome: null }] });
  const cfg = JSON.parse(fs.readFileSync(w.configFile, 'utf8'));
  cfg.profiles.find((p) => p.id === 'plain').configHome = w.home;
  writeJson(w.configFile, cfg);
  w.userJson = path.join(w.home, '.claude.json');
  writeJson(w.userJson, { numStartups: 3, mcpServers: { other: { command: 'x', args: [] } }, projects: { '/a': { trust: true } } });
  fs.chmodSync(w.userJson, 0o600);
  fs.unlinkSync(path.join(w.homes.personal, '.claude.json')); // a home that never signed in
  w.bin = path.join(w.root, 'Harbor');
  fs.writeFileSync(w.bin, '');
  w.logs = [];
  w.register = (options) => mcp.updateRegistrations({
    home: w.home, configFile: w.configFile, harborBin: w.bin, scriptPath: SCRIPT,
    now: new Date(2026, 0, 2, 3, 4, 5), log: (line) => w.logs.push(line), ...options,
  });
  w.backups = () => [w.home, w.homes.work, w.homes.personal].flatMap((d) => fs.readdirSync(d).filter((n) => n.includes('.bak-harbor-control-')).map((n) => path.join(d, n)));
  return w;
}

test('--install adds the stdio entry to ~/.claude.json and each Claude home, backing each file up first', (t) => {
  const w = installWorld(t);
  const before = fs.readFileSync(w.userJson, 'utf8');
  const { entry, report } = w.register({ mode: 'install' });
  assert.deepEqual(entry, { type: 'stdio', command: w.bin, args: [SCRIPT], env: { ELECTRON_RUN_AS_NODE: '1' } });
  // ~/.claude.json once (the "plain" profile is the same file), work, personal (missing).
  assert.deepEqual(report.map((r) => r.file), [w.userJson, path.join(w.homes.work, '.claude.json'), path.join(w.homes.personal, '.claude.json')]);
  assert.match(report[0].outcome, /^added \(backup .*\.bak-harbor-control-20260102-030405\)$/);
  assert.equal(report[2].outcome, 'skipped (no file)');
  const user = JSON.parse(fs.readFileSync(w.userJson, 'utf8'));
  assert.deepEqual(user.mcpServers['harbor-control'], entry);
  assert.deepEqual(user.mcpServers.other, { command: 'x', args: [] });
  assert.equal(user.numStartups, 3);
  assert.deepEqual(user.projects, { '/a': { trust: true } });
  const work = JSON.parse(fs.readFileSync(path.join(w.homes.work, '.claude.json'), 'utf8'));
  assert.deepEqual(work.mcpServers, { 'harbor-control': entry });
  assert.deepEqual(work.oauthAccount, { organizationName: w.orgs.work });
  const backups = w.backups();
  assert.equal(backups.length, 2);
  assert.equal(fs.readFileSync(backups.find((b) => b.startsWith(w.userJson)), 'utf8'), before);
  if (POSIX) {
    assert.equal(mode(w.userJson), 0o600);
    for (const b of backups) assert.equal(mode(b), 0o600);
  }
  assert.deepEqual(fs.readdirSync(w.home).filter((n) => n.endsWith('.tmp')), []);
});

test('--install again changes nothing; --dry-run writes nothing; --uninstall removes only its key', (t) => {
  const w = installWorld(t);
  const dry = w.register({ mode: 'install', dryRun: true });
  assert.deepEqual(dry.report.map((r) => r.outcome).slice(0, 2), ['would be added', 'would be added']);
  assert.deepEqual(w.backups(), []);
  assert.equal(fs.readFileSync(w.userJson, 'utf8').includes('harbor-control'), false);
  w.register({ mode: 'install' });
  const again = w.register({ mode: 'install', now: new Date(2026, 0, 3) });
  assert.deepEqual(again.report.map((r) => r.outcome).slice(0, 2), ['unchanged (already registered)', 'unchanged (already registered)']);
  assert.equal(w.backups().length, 2);
  const removed = w.register({ mode: 'uninstall', now: new Date(2026, 0, 4) });
  assert.match(removed.report[0].outcome, /^removed/);
  const user = JSON.parse(fs.readFileSync(w.userJson, 'utf8'));
  assert.deepEqual(user.mcpServers, { other: { command: 'x', args: [] } });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.homes.work, '.claude.json'), 'utf8')).mcpServers, {});
  assert.equal(w.register({ mode: 'uninstall' }).report[0].outcome, 'unchanged (not registered)');
});

test('--install leaves a file it cannot parse alone, and refuses without a Harbor binary', (t) => {
  const w = installWorld(t);
  fs.writeFileSync(path.join(w.homes.work, '.claude.json'), '{ half');
  const { report } = w.register({ mode: 'install' });
  assert.equal(report[1].outcome, 'skipped (not valid JSON; left alone)');
  assert.equal(fs.readFileSync(path.join(w.homes.work, '.claude.json'), 'utf8'), '{ half');
  assert.throws(() => w.register({ mode: 'install', harborBin: null }), /cannot find the Harbor binary/);
});

test('as a process: --install --dry-run prints the registration and touches nothing', (t) => {
  const w = installWorld(t);
  const before = fs.readFileSync(w.userJson, 'utf8');
  const r = spawnSync(process.execPath, [SCRIPT, '--install', '--dry-run'], { env: isolatedEnv(w, { HARBOR_BIN: w.bin }), encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr);
  const line = r.stdout.split('\n').find((l) => l.startsWith('[dry run] registration: '));
  assert.deepEqual(JSON.parse(line.slice('[dry run] registration: '.length)), {
    'harbor-control': { type: 'stdio', command: w.bin, args: [SCRIPT], env: { ELECTRON_RUN_AS_NODE: '1' } },
  });
  assert.match(r.stdout, /would be added/);
  assert.equal(fs.readFileSync(w.userJson, 'utf8'), before);
  assert.deepEqual(w.backups(), []);
});

// ---- --write-policy-from-current ------------------------------------------------------

test('--write-policy-from-current pins each profile\'s current organization and will not overwrite', (t) => {
  const w = world(t);
  fs.unlinkSync(path.join(w.homes.personal, '.claude.json'));
  const logs = [];
  const { file, policy } = mcp.writePolicyFromCurrent({ home: w.home, configFile: w.configFile, log: (l) => logs.push(l) });
  assert.equal(file, w.policyFile);
  assert.deepEqual(policy, { expectedOrgs: { work: { equals: w.orgs.work } }, cwdAllowTrees: [w.home], maxLive: 4, maxPerHour: 10 });
  assert.ok(logs.some((l) => /"personal": no signed-in organization/.test(l)));
  const loaded = mcp.loadPolicy({ policyFile: file, home: w.home });
  assert.deepEqual(loaded.expectedOrgs, policy.expectedOrgs);
  if (POSIX) assert.equal(mode(file), 0o600);
  assert.throws(() => mcp.writePolicyFromCurrent({ home: w.home, configFile: w.configFile, log: () => {} }), /already exists; pass --force/);
  writeJson(path.join(w.homes.personal, '.claude.json'), { oauthAccount: { organizationName: 'Later Org' } });
  const forced = mcp.writePolicyFromCurrent({ home: w.home, configFile: w.configFile, force: true, log: () => {} });
  assert.deepEqual(forced.policy.expectedOrgs.personal, { equals: 'Later Org' });
});

// ---- launching Harbor -------------------------------------------------------------------

test('the Harbor binary: HARBOR_BIN, then the packaged layout, then the Electron running the script', (t) => {
  const w = world(t);
  const touch = (p) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); return p; };
  const mac = path.join(w.root, 'Harbor.app', 'Contents');
  touch(path.join(mac, 'Resources', 'app', 'package.json'));
  const macBin = touch(path.join(mac, 'MacOS', 'Harbor'));
  const win = path.join(w.root, 'win');
  touch(path.join(win, 'resources', 'app', 'package.json'));
  const winBin = touch(path.join(win, 'Harbor.exe'));
  const lin = path.join(w.root, 'linux');
  touch(path.join(lin, 'resources', 'app', 'package.json'));
  const linBin = touch(path.join(lin, 'harbor'));
  const plain = { env: {}, versions: { node: '22' }, execPath: '/usr/bin/node' };
  assert.equal(mcp.resolveHarborBin({ ...plain, scriptDir: path.join(mac, 'Resources', 'bin'), platform: 'darwin' }), macBin);
  assert.equal(mcp.resolveHarborBin({ ...plain, scriptDir: path.join(win, 'resources', 'bin'), platform: 'win32' }), winBin);
  assert.equal(mcp.resolveHarborBin({ ...plain, scriptDir: path.join(lin, 'resources', 'bin'), platform: 'linux' }), linBin);
  assert.equal(mcp.resolveHarborBin({ ...plain, env: { HARBOR_BIN: linBin }, scriptDir: path.join(mac, 'Resources', 'bin'), platform: 'darwin' }), linBin);
  assert.equal(mcp.resolveHarborBin({ ...plain, env: { HARBOR_BIN: path.join(w.root, 'missing') }, scriptDir: w.root }), null);
  assert.equal(mcp.resolveHarborBin({ ...plain, scriptDir: path.join(w.root, 'checkout', 'bin') }), null);
  assert.equal(mcp.resolveHarborBin({ env: {}, versions: { electron: '40' }, execPath: macBin, scriptDir: path.join(w.root, 'checkout', 'bin') }), macBin);
});

test('Harbor is launched without ELECTRON_RUN_AS_NODE or the calling session\'s identity', () => {
  const env = mcp.childEnv({
    PATH: '/bin', HOME: '/h', ELECTRON_RUN_AS_NODE: '1', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's',
    CLAUDE_CODE_MESSAGING_SOCKET: '/s', CLAUDE_CODE_MESSAGING_TOKEN: 't', CLAUDE_CONFIG_DIR: '/c', CODEX_THREAD_ID: 'c',
  });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h' });
});

test('the caller is found by walking parent pids, stopping at init and at a cycle', () => {
  const table = mcp.parsePsTable('  10     1\n 20    10\n 30    20\n 40    30\n bad line\n 50 60\n 60 50\n');
  assert.deepEqual(mcp.ancestorChain(table, 40), [30, 20, 10]);
  assert.deepEqual(mcp.ancestorChain(table, 50), [60]);
  assert.deepEqual(mcp.ancestorChain(table, 999), []);
});

test('folder containment is strict and path-shape aware', () => {
  assert.equal(mcp.isStrictlyInside('/a/b/c', '/a/b', 'linux'), true);
  assert.equal(mcp.isStrictlyInside('/a/b', '/a/b', 'linux'), false);
  assert.equal(mcp.isStrictlyInside('/a/bc', '/a/b', 'linux'), false);
  assert.equal(mcp.isStrictlyInside('/a/b/../x', '/a/b', 'linux'), false);
});
