'use strict';

// The helper agents a Gemini session starts, and its card on the team chart (2026-12-31). The records are invented, in the
// shapes agy 1.6.4 and 1.6.7 write: 34 real helpers' records were read for them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { until: eventually } = require('../support/until.js');
const { scanRows } = require('../../src/main/providers/delegations-worker.js');
const { ageDelegationGroups, delegationSummaries } = require('../../src/main/providers/delegations.js');
const { createFold, applyLine, foldSnapshot } = require('../../src/main/providers/team-fold.js');
const { createTailer } = require('../../src/main/providers/team-worker.js');
const { createTeamProvider, recentSubSessions } = require('../../src/main/providers/team.js');
const { createStoreMeta } = require('../../src/main/providers/gemini-store.js');
const { modelLabel } = require('../../src/shared/team-model.cjs');

const LEAD = '65b59eed-6f72-48e4-8cbb-ed1fc4518228';
const HELPERS = ['1acd2941-7fda-4104-8524-6b50705354c3', '2acd2941-7fda-4104-8524-6b50705354c3', '3acd2941-7fda-4104-8524-6b50705354c3', '4acd2941-7fda-4104-8524-6b50705354c3'];
const NOW = Date.now();
const min = 60_000;

const at = (agoMs) => new Date(NOW - agoMs).toISOString();
const step = (step_index, agoMs, type, extra) => ({ step_index, type, status: 'DONE', source: 'MODEL', created_at: at(agoMs), ...extra });
const model = 'gemini-4-hydrogen-tiered-low';
const asks = (n, ago, ...calls) => step(n, ago, 'PLANNER_RESPONSE', { model, tool_calls: calls });
const says = (n, ago, content) => step(n, ago, 'PLANNER_RESPONSE', { model, content });
const answer = (n, ago, extra) => step(n, ago, 'GENERIC', { content: 'ok', ...extra });
const person = (n, ago, text) => step(n, ago, 'USER_INPUT', { source: 'USER_EXPLICIT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
const message = (n, ago, sender, text) => step(n, ago, 'SYSTEM_MESSAGE', { source: 'SYSTEM', content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=${at(ago)} sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${text}\n</SYSTEM_MESSAGE>` });
const run = (line) => ({ name: 'run_command', args: { CommandLine: line } });

function store(t) {
  const root = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-helpers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const dir = (id) => path.join(root, 'brain', id, '.system_generated');
  const file = (id) => path.join(dir(id), 'logs', 'transcript_full.jsonl');
  const save = (id, steps) => { fs.mkdirSync(path.dirname(file(id)), { recursive: true }); fs.writeFileSync(file(id), steps.map((one) => `${JSON.stringify(one)}\n`).join('')); };
  const helper = (id, role, state = 'ALIVE') => {
    fs.mkdirSync(path.join(dir(LEAD), 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(dir(LEAD), 'subagents', `${id}.json`), JSON.stringify({ conversationId: id, subagentDescriptor: { typeName: 'self', role }, state: `SUBAGENT_STATE_${state}` }));
  };
  const row = (id, extra) => ({ id, provider: 'gemini', path: file(id), title: id.slice(0, 4), lastWriteMs: NOW, ...extra });
  return { root, file, save, helper, row };
}

test('each helper\'s state is what its own record and its session say', async (t) => {
  const s = store(t);
  const [works, done, stopped, wokenAgain] = HELPERS;
  s.save(LEAD, [person(0, 9 * min, 'Paint the boat'), says(1, 8 * min, 'Four painters work.')]);
  s.save(works, [message(0, 5 * min, LEAD, 'Paint the hull'), asks(1, 1000, run('paint hull'))]);
  s.save(done, [message(0, 5 * min, LEAD, 'Paint the mast'), asks(1, 4 * min, run('paint mast')), answer(2, 3 * min), says(3, 2 * min, 'It is white.')]);
  s.save(stopped, [message(0, 5 * min, LEAD, 'Paint the deck'), asks(1, 4 * min, run('paint deck')), answer(2, 3 * min)]);
  s.save(wokenAgain, [message(0, 5 * min, LEAD, 'Paint the oars'), says(1, 4 * min, 'Done.'), message(2, 2000, LEAD, 'A second coat'), asks(3, 1000, run('paint oars'))]);
  for (const id of HELPERS) s.helper(id, id === stopped ? 'Deck painter' : 'Painter', id === stopped || id === done ? 'KILLED' : 'ALIVE');
  const rows = [s.row(LEAD), ...HELPERS.map((id) => s.row(id, { nativeParent: LEAD }))];
  const look = async (live) => (await scanRows(rows, live, NOW, { contextCacheDir: s.root, homes: [] })).built.groups;
  const [group, ...others] = await look([LEAD]);
  assert.equal(others.length, 0);
  assert.equal(group.parentId, LEAD);
  const state = Object.fromEntries(group.agents.map((agent) => [agent.sessionId, agent.state]));
  assert.deepEqual(state, { [works]: 'running', [done]: 'done', [stopped]: 'stopped', [wokenAgain]: 'running' }, 'one that ended well and was put away after that is done');
  assert.ok(group.agents.every((agent) => agent.provider === 'gemini' && agent.linked && agent.model === model));
  assert.deepEqual(delegationSummaries([group], NOW, [LEAD]).get(LEAD), { total: 4, running: 2 });
  // The session's window closed: nothing it left can go on.
  const closed = ageDelegationGroups([group], NOW + 11 * min, []);
  assert.deepEqual(closed[0].agents.map((agent) => agent.state).sort(), ['done', 'ended', 'ended', 'stopped']);
});

test('a helper of a helper hangs under it, and a session without any is no group', async (t) => {
  const s = store(t);
  const [first, second] = HELPERS;
  s.save(LEAD, [person(0, min, 'go')]);
  s.save(first, [message(0, min, LEAD, 'a'), asks(1, 1000, run('x'))]);
  s.save(second, [message(0, min, first, 'b'), asks(1, 1000, run('y'))]);
  const { built, parents } = await scanRows([s.row(LEAD), s.row(first, { nativeParent: LEAD }), s.row(second, { nativeParent: first }), s.row(HELPERS[3])], [], NOW, { contextCacheDir: s.root, homes: [] });
  assert.deepEqual(built.groups.map((group) => [group.parentId, group.agents.map((agent) => [agent.id, agent.children.map((child) => child.id)])]), [[LEAD, [[first, [second]]]]]);
  assert.deepEqual(parents, [], 'what a window still runs stays its status line\'s to say');
});

test('a helper goes by the role it was given', async (t) => {
  const s = store(t);
  s.helper(HELPERS[0], '  Harbor   painter ');
  const meta = createStoreMeta({ root: s.root });
  assert.equal(await meta.roleOf(LEAD, HELPERS[0]), 'Harbor painter');
  assert.equal(await meta.roleOf(LEAD, HELPERS[1]), null);
  s.helper(HELPERS[1], 'Late painter');
  assert.equal(await meta.roleOf(LEAD, HELPERS[1]), 'Late painter', 'its file can come after its record');
});

test('the chart\'s card: model, effort, the open command, the last words', () => {
  const fold = createFold();
  const feed = (...steps) => { for (const one of steps) applyLine(fold, JSON.stringify(one), 'gemini'); return foldSnapshot(fold); };
  let card = feed(person(0, 9000, 'Paint the hull blue'), asks(1, 8000, run('npm test'), { name: 'edit_file', args: { Path: 'C:\\work\\hull.js', Target: 'a', Replacement: 'b' } }));
  assert.deepEqual([card.model, card.effort, card.working, card.lastPrompt], ['gemini-4-hydrogen', 'low', true, 'Paint the hull blue']);
  assert.equal(modelLabel(card.model), 'Gemini 4 Hydrogen');
  assert.deepEqual(card.openTools.map((tool) => [tool.name, tool.summary]), [['Bash', 'npm test'], ['Edit', 'hull.js']]);
  card = feed(answer(3, 7000), answer(2, 6000, { status: 'RUNNING' }));
  assert.deepEqual([card.openTools.length, card.working], [0, true], 'a command that went behind holds nobody up');
  card = feed(says(4, 5000, 'It is blue.'));
  assert.deepEqual([card.working, card.lastText, card.turnsEnded], [false, 'It is blue.', 1]);
  card = feed(message(5, 4000, HELPERS[0], 'The mast is white.'), asks(6, 3000, run('ls')));
  assert.deepEqual([card.working, card.lastPrompt], [true, 'Paint the hull blue'], 'a helper\'s report starts a turn and is nobody\'s request');
  const child = createFold();
  applyLine(child, JSON.stringify(message(0, 1000, LEAD, 'Paint the mast')), 'gemini');
  assert.equal(child.lastPrompt, 'Paint the mast');
});

test('the tailer reads a Gemini record on from where it stopped', async (t) => {
  const s = store(t);
  s.save(LEAD, [person(0, 9000, 'go'), asks(1, 8000, run('ls'))]);
  const tailer = createTailer();
  assert.equal(foldSnapshot((await tailer.read(s.file(LEAD), 'gemini')).entry.fold).openTools.length, 1);
  fs.appendFileSync(s.file(LEAD), `${JSON.stringify(answer(2, 7000))}\n${JSON.stringify(says(3, 6000, 'Listed.'))}\n`);
  const { fold } = (await tailer.read(s.file(LEAD), 'gemini')).entry;
  assert.deepEqual([fold.lastText, fold.working, Object.keys(fold.open).length], ['Listed.', false, 0]);
});

test('on the chart: the real worker feeds the card, a stopped turn is idle, its helper hangs in the tray, its plan is read', { timeout: 30_000 }, async (t) => {
  const s = store(t);
  s.save(LEAD, [person(0, 5000, 'Paint the boat'), asks(1, 4000, run('npm run paint'))]);
  s.save(HELPERS[0], [message(0, 3000, LEAD, 'Paint the hull'), asks(1, 2000, run('ls'))]);
  const rows = [s.row(LEAD, { title: 'Paint the boat', cwd: 'C:\\work\\boat', profileId: 'g2' }), s.row(HELPERS[0], { title: 'Harbor painter', nativeParent: LEAD, delegatedBy: LEAD, headless: true })];
  assert.deepEqual(recentSubSessions(rows, NOW).map((row) => [row.id, row.kind, row.parentId]), [[HELPERS[0], 'sub-agent', LEAD]]);
  let idle = null;
  const bridge = { emitter: new EventEmitter(), listDelegations: () => [], getHistoryRows: () => rows, getHistoryRow: (id) => rows.find((row) => row.id === id) || null, geminiIdleSince: () => idle,
    getLivePanes: () => [{ pane_id: 'p1', agent: 'gemini', agent_session: LEAD, cwd: 'C:\\work\\boat', created_at: at(10_000), argv: ['agy.exe'] }] };
  const asked = [];
  const team = createTeamProvider({ bridge, cacheDir: s.root, projectsRoot: s.root, launchesFile: path.join(s.root, 'launches.jsonl'), env: { HARBOR_TEAM_NO_PROCESS_SCAN: '1' },
    profiles: [{ id: 'g2', provider: 'gemini', configHome: s.root }], usageProvider: { getUsage: async (id) => { asked.push(id); return null; } },
    planUsageProvider: { getCodexPlans: async () => [], getGeminiPlans: async () => [{ account: 'g2', windows: [{ kind: 'weekly', usedPct: 41, resetsAt: 7 }, { kind: 'fiveHour', usedPct: 12, resetsAt: 8 }], updatedAt: at(0) }] } });
  t.after(() => team.close());
  await team.start();
  t.after(team.subscribe(() => {}));
  const card = () => team.get()?.members?.[LEAD];
  await eventually(() => card()?.openTools?.length === 1 && card()?.usage, 'the card');
  assert.deepEqual([card().provider, card().modelLabel, card().effort, card().status.kind, card().name], ['gemini', 'Gemini 4 Hydrogen', 'low', 'tool', 'Paint the boat']);
  assert.deepEqual(card().subWorkers.map((sub) => [sub.name, sub.provider, sub.kindText]), [['Harbor painter', 'gemini', 'Sub-agent']]);
  assert.deepEqual([card().usage.weeklyPct, card().usage.fiveHourPct], [41, 12]);
  assert.deepEqual(asked, [], 'Claude\'s usage reader is not asked about a Google account');
  // Esc: the record keeps its open call for good; agy's status line says the window waits.
  idle = NOW;
  team.recompute();
  assert.deepEqual([card().status.kind, card().openTools.length], ['idle', 0]);
});

test('permission denial stops a helper despite ALIVE, another tool error and later work do not', async t => {
  const s = store(t), id = HELPERS[0], fold = createFold();
  s.save(LEAD, [person(0, min, 'go')]);
  s.save(id, []);
  s.helper(id, 'Builder');
  const states = async (...steps) => {
    for (const event of steps) {
      applyLine(fold, JSON.stringify(event), 'gemini');
      fs.appendFileSync(s.file(id), JSON.stringify(event) + '\n');
    }
    const rows = [s.row(LEAD), s.row(id, { nativeParent: LEAD })];
    const { built } = await scanRows(rows, [LEAD], NOW, { homes: [], contextCacheDir: s.root });
    const card = foldSnapshot(fold);
    return [built.groups[0].agents[0].state, card.working, card.openTools.length];
  };
  assert.deepEqual(await states(asks(1, 5000, run('a')), answer(2, 4000, { status: 'ERROR', error: 'file missing' })), ['running', true, 0]);
  assert.deepEqual(await states(asks(3, 3000, run('b')), answer(4, 2000, {
    status: 'ERROR', error: 'permission check failed: user denied permission to run command: b',
  })), ['stopped', false, 0]);
  assert.deepEqual(await states(asks(5, 1000, run('c'))), ['running', true, 1]);
});

test('a declined command also stops the transcript tail until the next working step', async t => {
  const { readTranscriptTailSignal } = require('../../src/main/providers/transcript.js');
  const s = store(t), id = HELPERS[0];
  const steps = [message(0, min, LEAD, 'go'), asks(1, 3000, run('x')),
    answer(2, 2000, { status: 'ERROR', error: 'permission check failed: user denied permission to run command: x' })];
  s.save(id, steps);
  const tail = () => readTranscriptTailSignal(s.file(id), 'gemini');
  assert.equal((await tail()).turnEnd, 'aborted');
  s.save(id, [...steps, asks(3, 1000, run('y'))]);
  assert.equal((await tail()).lastSignal, 'tool-pending');
});

test('direct lookups reuse a missing helper until its file arrives', async t => {
  const s = store(t);
  const meta = createStoreMeta({ root: s.root });
  const spy = t.mock.method(fs.promises, 'readFile');
  for (let n = 0; n < 3; n++) assert.equal(await meta.roleOf(LEAD, HELPERS[0]), null);
  assert.equal(spy.mock.callCount(), 1);
  s.helper(HELPERS[0], 'Painter');
  assert.equal(await meta.roleOf(LEAD, HELPERS[0]), 'Painter');
});

test('a helper without agy\'s own file is looked for once a minute, not on every listing', async (t) => {
  const s = store(t);
  const helper = HELPERS[0];
  s.save(LEAD, [person(0, 9 * min, 'Paint the boat'), says(1, 8 * min, 'One painter works.')]);
  s.save(helper, [message(0, 5 * min, LEAD, 'Paint the hull'), asks(1, 1000, run('paint hull'))]);
  const look = async (now) => (await scanRows([s.row(LEAD), s.row(helper, { nativeParent: LEAD })], [LEAD], now, { contextCacheDir: s.root, homes: [] })).built.groups[0].agents[0].state;
  assert.equal(await look(NOW), 'running');
  s.helper(helper, 'Painter', 'KILLED');
  assert.equal(await look(NOW + 1000), 'running', 'not read again yet');
  assert.equal(await look(NOW + 61_000), 'stopped');
});
