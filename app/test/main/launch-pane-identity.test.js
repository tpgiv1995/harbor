'use strict';

// Two launches in one project (two accounts, or a read-only one beside a
// full-access one) look the same from outside. Each must end up on the pane it
// started, and its conversation on the pane that holds it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createSessionSend } = require('../../src/main/session-send.js');
const { createLaunchActions } = require('../../src/main/actions/launch.js');
const { revealNewSessionWindow } = require('../../src/main/new-session-window.cjs');

const ID_A = '01a14044-00e0-7391-b24b-00000000000a';
const ID_B = '01a14055-00e0-7391-b24b-00000000000b';
const pane = (id, extra = {}) => ({ pane_id: id, workspace_id: `w-${id}`, agent: 'codex', ...extra });
const sendsFor = (panes) => createSessionSend({
  sleep: async () => {},
  snapshot: async () => ({ workspaces: panes().map((p) => ({ workspace_id: p.workspace_id })), panes: panes() }),
});

test('a lost pin during an owner probe stops both takeover and resume', async () => {
  const { createTakeoverOwner } = require('../../src/main/actions/takeover.js');
  const effects = [];
  let readOnly = false;
  const isReadOnly = id => id === ID_A && readOnly;
  const launch = createLaunchActions({
    profiles: [], isReadOnly,
    isSessionUnowned: async () => { readOnly = true; return true; },
    execFile: (...args) => { effects.push('resume'); args.at(-1)(null, '', ''); },
  });
  const takeover = createTakeoverOwner({
    isReadOnly, sleep: async () => {},
    ownerProbe: async () => { readOnly = true; return { pid: 71, ownerGone: false }; },
    platform: { killProcess: async () => { effects.push('end'); return { died: true }; } },
  });
  await assert.rejects(launch.resumeSession({ id: ID_A }), /read-only/);
  readOnly = false;
  await assert.rejects(takeover(ID_A), /read-only/);
  const provider = createLaunchActions({ profiles: [], isReadOnly, execFile: assert.fail });
  await assert.rejects(provider.resumeProviderSession({ provider: 'codex', id: ID_A, cwd: __dirname }), /read-only/);
  assert.deepEqual(effects, []);
  await launch.resumeSession({ id: ID_B, liveOk: true });
  assert.deepEqual(effects, ['resume']);
});

test('a launch and a resume name the pane they started', async (t) => {
  const cwd = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-pane-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  let out = '';
  const launch = createLaunchActions({
    profiles: [{ id: 'codex-one', provider: 'codex', configHome: cwd }],
    isSessionUnowned: async () => true,
    execFile: (...args) => args.at(-1)(null, out, ''),
  });
  out = 'started codex in sessiond session pane-9\n';
  assert.equal((await launch.newSession({ account: 'codex-one', cwd, provider: 'codex' })).paneId, 'pane-9');
  assert.equal((await launch.resumeProviderSession({ provider: 'codex', cwd, id: ID_A, configHome: cwd })).paneId, 'pane-9');
  out = 'resumed (team) in sessiond session pane-8\r\n';
  assert.equal((await launch.resumeSession({ id: ID_B })).paneId, 'pane-8');
  // Two callers of one resume get the same answer.
  const [first, second] = await Promise.all([1, 2].map(() => launch.resumeProviderSession({ provider: 'codex', cwd, id: '01a14066-00e0-7391-b24b-00000000000c', configHome: cwd })));
  assert.deepEqual(second, first);
  assert.equal(second.paneId, 'pane-8');
  out = '';
  assert.equal((await launch.newSession({ account: 'codex-one', cwd, provider: 'codex', effort: 'high' })).paneId, null);
});

test('two launches at once each find their own pane', async () => {
  const sends = sendsFor(() => [pane('first'), pane('second')]);
  const find = (paneId) => sends.findFreshPane({ preIds: new Set(), cwd: '/work', paneId });
  assert.deepEqual(await Promise.all([find('second'), find('first')]), [
    { paneId: 'second', workspaceId: 'w-second' }, { paneId: 'first', workspaceId: 'w-first' },
  ]);
  // The list of panes from before the launch could not be read: the name is enough.
  assert.deepEqual(await sends.findFreshPane({ preIds: null, paneId: 'second' }), { paneId: 'second', workspaceId: 'w-second' });
  assert.equal(await sends.findFreshPane({ preIds: new Set(), paneId: 'not-there', timeoutMs: 5 }), null);
});

test('the window of a launch opens on the pane it reported', async () => {
  const asked = [];
  await revealNewSessionWindow({
    result: { paneId: 'second' }, provider: 'codex', cwd: '/work', preIds: new Set(), knownIds: new Set(), sinceMs: 0,
    findFreshPane: async (args) => { asked.push(args.paneId); return { paneId: args.paneId, workspaceId: 'w' }; },
    findFreshTranscript: async (args) => { asked.push(args.paneId); return null; },
    setLink() {}, focusPane() {}, emitLaunched() {}, onPaneReady: async () => {}, refreshHistory: async () => {},
  });
  assert.deepEqual(asked, ['second', 'second']);
});

test('a new conversation goes to the pane that holds it', async (t) => {
  const home = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-pane-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const now = new Date();
  const day = path.join(home, 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'));
  fs.mkdirSync(day, { recursive: true });
  const write = (id) => fs.writeFileSync(path.join(day, `rollout-x-${id}.jsonl`), `${JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/work' } })}\n`);
  let panes = [];
  const sends = sendsFor(() => panes);
  const find = (paneId) => sends.findFreshTranscript({ cwd: '/work', provider: 'codex', sinceMs: Date.now() - 1000, knownIds: new Set(), timeoutMs: 60, home, paneId });

  write(ID_A);
  // Codex shows each pane's thread in its title.
  panes = [pane('one', { codex_title: { prefix: ID_A.slice(0, 29) } }), pane('two', { codex_title: { prefix: ID_B.slice(0, 29) } })];
  assert.equal(await find('one'), ID_A);
  assert.equal(await find('two'), null, 'its own is not written yet, and this one is not it');
  write(ID_B);
  assert.equal(await find('two'), ID_B);

  // An older Codex shows none: a conversation another pane is known to hold is still not ours.
  fs.rmSync(path.join(day, `rollout-x-${ID_B}.jsonl`));
  panes = [pane('one', { agent_session: { kind: 'id', value: ID_A } }), pane('two')];
  assert.equal(await find('two'), null);
  // Two that say nothing yet, in one folder: neither takes it (2026-12-25).
  panes = [pane('one', { cwd: '/work' }), pane('two', { cwd: '/work' })];
  assert.equal(await find('two'), null);
  assert.equal(await find('one'), null);
  panes = [pane('one', { cwd: '/elsewhere' }), pane('two', { cwd: '/work' })];
  assert.equal(await find('two'), ID_A, 'a chat in another folder is no rival');
  // The pane already says it holds another chat.
  panes = [pane('two', { cwd: '/work', agent_session: { kind: 'id', value: ID_B } })];
  assert.equal(await find('two'), null);
  // A worker nobody watches wrote this one.
  fs.writeFileSync(path.join(day, `rollout-x-${ID_A}.jsonl`), `${JSON.stringify({ type: 'session_meta', payload: { id: ID_A, cwd: '/work', originator: 'codex_exec', source: 'exec' } })}\n`);
  panes = [pane('two', { cwd: '/work' })];
  assert.equal(await find('two'), null);
  // The pane was closed before anything was said in it.
  panes = [pane('one')];
  assert.equal(await find('two'), null);
});
