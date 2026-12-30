'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  mergeSidebarModel,
  regroupSidebarModel,
  filterProjects,
  flattenSidebarRows,
  isWindowsEra,
  isChildTask,
  isOrchestrationCwd,
  childTaskTitle,
  isScratchProject,
  isScratchSession,
  projectRootSessionId,
} = require('../../src/shared/sidebar-model.cjs');
const { cutoffForFilter } = require('../../src/shared/date-roll.cjs');
const { parseEmitTsv } = require('../../src/main/providers/history.js');
const fs = require('node:fs');
const path = require('node:path');

const sidebarSource = fs.readFileSync(
  path.resolve(__dirname, '../../src/renderer/sidebar/Sidebar.jsx'),
  'utf8',
);

const emitRows = (...rows) => parseEmitTsv(rows.join('\n'));

// Since 2026-11-19 a project row carries ONE launch control (renderLaunchSplit),
// and its plan picker lists every configured Claude plan.
test('project launch actions offer every configured Claude plan through the plan picker', () => {
  assert.match(sidebarSource, /renderLaunchSplit\('project'/);
  assert.match(sidebarSource, /launchPlan\.direct\.map\(\(profile\)/);
});

const history = [
  { id: 'a', lastActive: '2026-07-17 08:00', project: 'alpha', title: 'Alpha one', home: 'team' },
  { id: 'b', lastActive: '2026-07-16 22:00', project: 'alpha', title: 'Alpha two', home: 'personal' },
  { id: 'c', lastActive: '2026-07-10 12:00', project: 'beta', title: 'Beta task', home: null },
  { id: 'd', lastActive: '2026-06-01 09:00', project: 'win: old', title: 'Windows session', home: null },
];

test('merge joins live panes by agent session id and workspace label', () => {
  const model = mergeSidebarModel({
    historySessions: history,
    homes: { a: 'team', b: 'personal' },
    workspaces: [{ workspace_id: 'w1', label: 'alpha' }],
    livePanes: [{
      pane_id: 'p1',
      workspace_id: 'w1',
      agent_session: { kind: 'id', value: 'a', agent: 'claude', source: 'test' },
      terminal_title: 'Live alpha',
    }],
  });
  const alpha = model.projects.find((p) => p.label === 'alpha');
  assert.equal(alpha.sessions.find((s) => s.id === 'a').isLive, true);
  assert.equal(alpha.sessions.find((s) => s.id === 'a').paneId, 'p1');
  assert.ok(model.liveProjects.includes('alpha'));
});

test('merge dedupes by session id and sorts projects and sessions by last-active desc', () => {
  const model = mergeSidebarModel({ historySessions: history });
  assert.deepEqual(model.projects.map((p) => p.label), ['alpha', 'beta', 'win: old']);
  assert.deepEqual(model.projects[0].sessions.map((s) => s.id), ['a', 'b']);
});

test('orchestration debris collapses into one project group without changing session identity', () => {
  const model = mergeSidebarModel({
    historySessions: [
      { id: 'root', lastActive: '2026-08-22 12:00', project: 'C--dev--orch-batch-7', cwd: 'C:\\dev\\.orch\\batch-7', title: 'Root batch' },
      { id: 'repo', lastActive: '2026-08-22 11:00', project: 'C--dev--orch-batch-fwscrub-widget-chatbot', cwd: 'C:\\dev\\.orch\\batch-fwscrub\\widget-chatbot', title: 'Repo batch' },
      { id: 'nested', lastActive: '2026-08-22 10:00', project: 'C--dev-misc-ad-hoc--orch-b1-foundation', cwd: 'C:\\dev\\misc-ad-hoc\\.orch\\b1-foundation', title: 'Nested batch' },
      { id: 'label-only', lastActive: '2026-08-22 09:00', project: 'C--dev-missing--orch-b4', cwd: null, title: 'Missing cwd' },
      // A cursor seat's worktree was deleted after the merge, so its cwd is
      // unrecoverable and its label is cursor's run-collapsed munge.
      { id: 'cursor-lane', lastActive: '2026-08-22 08:45', project: 'C-dev-orch-e1-widgetpicker', cwd: null, title: 'Cursor seat, worktree gone' },
      // The research workspace shape: orchestration scratch under the app's
      // own cache, no .orch segment anywhere in the path.
      { id: 'research', lastActive: '2026-08-22 08:40', project: 'harbor/orch-research-2026-01-01', cwd: 'C:\\Users\\user\\.cache\\harbor\\orch-research-2026-01-01', title: 'Research workspace' },
      { id: 'probe', lastActive: '2026-08-22 08:35', project: 'orch-research-2026-01-01/probe', cwd: 'C:\\Users\\user\\.cache\\harbor\\orch-research-2026-01-01\\probe', title: 'Probe session' },
      { id: 'cache-label', lastActive: '2026-08-22 08:30', project: 'C--Users-user--cache-harbor-orch-research-2026-01-01', cwd: null, title: 'Claude munge of the research workspace, cwd lost' },
      { id: 'harbor', lastActive: '2026-08-22 08:00', project: 'harbor', cwd: 'C:\\dev\\harbor', title: 'Harbor' },
      { id: 'normal-nested', lastActive: '2026-08-22 07:00', project: 'tools/widget', cwd: 'C:\\dev\\tools\\widget', title: 'Widget' },
      { id: 'near-miss', lastActive: '2026-08-22 06:00', project: 'C--dev-orchestrator-tools', cwd: null, title: 'orch prefix without the bare token' },
      { id: 'foreign', lastActive: '2026-08-22 05:00', project: 'linux: C--dev--orch-old', cwd: null, title: 'Foreign era' },
    ],
  });

  const orchestration = model.projects.find((project) => project.label === 'Orchestration');
  assert.ok(orchestration);
  assert.equal(orchestration.isOrchestration, true);
  assert.deepEqual(
    orchestration.sessions.map((session) => session.id),
    ['root', 'repo', 'nested', 'label-only', 'cursor-lane', 'research', 'probe', 'cache-label'],
  );
  assert.equal(orchestration.sessions.find((session) => session.id === 'nested').id, 'nested', 'a grouped session still resolves by its original id');
  assert.ok(flattenSidebarRows(model, { collapsedProjects: new Set() }).rows.some(
    (row) => row.kind === 'session' && row.session.id === 'nested',
  ), 'an expanded orchestration group exposes an openable session row');
  assert.ok(model.projects.some((project) => project.label === 'harbor'));
  assert.ok(model.projects.some((project) => project.label === 'tools/widget'));
  assert.ok(model.projects.some((project) => project.label === 'C--dev-orchestrator-tools'));
  assert.ok(model.projects.some((project) => project.label === 'linux: C--dev--orch-old' && project.isWindowsEra));
});

test('orchestration classification keys on the orch path token and stays platform-pure', () => {
  assert.equal(isOrchestrationCwd({ cwd: 'C:\\dev\\.orch\\batch-7' }), true);
  assert.equal(isOrchestrationCwd({ cwd: 'C:/dev/.orch/batch-fwscrub/widget-chatbot' }), true);
  assert.equal(isOrchestrationCwd({ cwd: '/home/pat/dev/misc/.orch/b1-foundation' }), true);
  // The research workspace: an orch- prefixed SEGMENT is orchestration even
  // with no .orch anywhere above it (live-caught 2026-08-23 as four ungrouped
  // rail groups; ~/.cache/harbor/orch-research-<date> and its probe subdir).
  assert.equal(isOrchestrationCwd({ cwd: 'C:\\Users\\user\\.cache\\harbor\\orch-research-2026-01-01' }), true);
  assert.equal(isOrchestrationCwd({ cwd: 'C:\\Users\\user\\.cache\\harbor\\orch-research-2026-01-01\\probe' }), true);
  // Munged labels, kept when a row loses its cwd. Claude munges every
  // character ('\.orch\' -> '--orch-'); cursor collapses runs ('\.orch\' ->
  // '-orch-'), so in munge space a dot-dir and a bare orch- segment read the
  // same. The dash-delimited token 'orch' is the rule for both spellings.
  assert.equal(isOrchestrationCwd({ label: 'C--dev-misc-ad-hoc--orch-b1-foundation' }), true);
  assert.equal(isOrchestrationCwd({ label: 'C-dev-orch-e1-widgetpicker' }), true);
  assert.equal(isOrchestrationCwd({ label: 'C--Users-user--cache-harbor-orch-research-2026-01-01' }), true);
  // A name that merely CONTAINS orch never shortens to the bare token.
  assert.equal(isOrchestrationCwd({ label: 'C--dev-orchestrator-tools' }), false);
  assert.equal(isOrchestrationCwd({ label: 'C-dev-pytorch-lab' }), false);
  // A real cwd keeps the distinction the munges lose: a project honestly
  // named with an interior '-orch-' fragment is not orchestration scratch.
  assert.equal(isOrchestrationCwd({ cwd: 'C:\\dev\\smart-orch-tools' }), false);
  assert.equal(isOrchestrationCwd({ cwd: 'C:\\dev\\harbor' }), false);
  assert.equal(isOrchestrationCwd({ cwd: 'C:\\dev\\tools\\widget' }), false);
  assert.equal(isOrchestrationCwd({ label: 'win: C--dev--orch-old' }), false);
  assert.equal(isOrchestrationCwd({ label: 'linux: C--dev--orch-old' }), false);
});

test('the Orchestration project is included in boot-time default collapse', () => {
  assert.match(sidebarSource, /project\.isOrchestration[\s\S]{0,120}!project\.hasLive/);
});

test('merge defaults session providers to claude and preserves explicit providers', () => {
  const model = mergeSidebarModel({
    historySessions: [
      { id: 'claude-history', lastActive: '2026-07-17 08:00', project: 'alpha', title: 'Claude history' },
      { id: 'openai-history', lastActive: '2026-07-17 09:00', project: 'alpha', title: 'OpenAI history', provider: 'openai' },
    ],
    workspaces: [{ workspace_id: 'w1', label: 'beta' }],
    livePanes: [
      { pane_id: 'p1', workspace_id: 'w1', terminal_title: 'Unmatched live pane', agent_session: { kind: 'id', value: 'claude-live' } },
      { pane_id: 'p2', workspace_id: 'w1', terminal_title: 'Cursor live pane', provider: 'cursor', agent_session: { kind: 'id', value: 'cursor-live' } },
    ],
  });
  const sessions = model.projects.flatMap((project) => project.sessions);
  assert.equal(sessions.find((session) => session.id === 'claude-history').provider, 'claude');
  assert.equal(sessions.find((session) => session.id === 'openai-history').provider, 'openai');
  assert.equal(sessions.find((session) => session.id === 'claude-live').provider, 'claude');
  assert.equal(sessions.find((session) => session.id === 'cursor-live').provider, 'cursor');
});

test('a codex row\'s home is the plan its transcript was found under, never the default claude plan', () => {
  const model = mergeSidebarModel({
    historySessions: [
      { id: 'codex-a', lastActive: '2026-07-17 09:00', project: 'alpha', title: 'Codex A', provider: 'codex', profileId: 'codex-alpha' },
      { id: 'codex-none', lastActive: '2026-07-17 08:30', project: 'alpha', title: 'Codex none', provider: 'codex', profileId: null },
      { id: 'claude-a', lastActive: '2026-07-17 08:00', project: 'alpha', title: 'Claude A', home: 'team' },
      { id: 'codex-launched', lastActive: '2026-07-17 07:00', project: 'alpha', title: 'Codex launched', provider: 'codex' },
    ],
    homes: { 'codex-launched': 'codex-work', 'codex-a': 'personal' },
  });
  const byId = new Map(model.projects.flatMap((project) => project.sessions).map((session) => [session.id, session]));
  assert.equal(byId.get('codex-a').home, 'codex-alpha', 'the scanned home outranks any launch overlay');
  assert.equal(byId.get('codex-none').home, null, 'no home stays no home, so no wrong badge is drawn');
  assert.equal(byId.get('claude-a').home, 'team', 'claude rows are unchanged');
  assert.equal(byId.get('codex-launched').home, 'codex-work', 'a Harbor launch still names the home until the scan can');
});

test('merge keeps project grouping as the default', () => {
  const model = mergeSidebarModel({ historySessions: history });
  assert.equal(model.grouping, 'project');
  assert.deepEqual(model.projects.map((p) => p.label), ['alpha', 'beta', 'win: old']);
});

test('date grouping uses the 06:00 display day and orders days and sessions newest first', () => {
  const now = new Date(2026, 6, 18, 10, 0, 0);
  const model = mergeSidebarModel({
    grouping: 'date',
    now,
    historySessions: [
      { id: 'old', lastActive: '2026-07-16 20:00', project: 'beta', title: 'Old' },
      { id: 'y-late', lastActive: '2026-07-18 05:59', project: 'alpha', title: 'Before roll' },
      { id: 'today-old', lastActive: '2026-07-18 06:00', project: 'beta', title: 'At roll' },
      { id: 'today-new', lastActive: '2026-07-18 09:00', project: 'alpha', title: 'Newest' },
      { id: 'y-early', lastActive: '2026-07-17 07:00', project: 'gamma', title: 'Yesterday' },
    ],
  });
  assert.equal(model.grouping, 'date');
  assert.deepEqual(model.projects.map((p) => p.label), ['Today', 'Yesterday', 'Jul 16']);
  assert.deepEqual(model.projects[0].sessions.map((s) => s.id), ['today-new', 'today-old']);
  assert.deepEqual(model.projects[1].sessions.map((s) => s.id), ['y-late', 'y-early']);
  assert.equal(model.projects[0].isDateGroup, true);
});

test('date grouping search matches the session project and keeps child exclusion semantics', () => {
  const model = mergeSidebarModel({
    grouping: 'date',
    now: new Date(2026, 6, 18, 10, 0, 0),
    historySessions: [
      { id: 'normal', lastActive: '2026-07-18 08:00', project: 'harbor', title: 'Normal task' },
      { id: 'worker', lastActive: '2026-07-18 07:00', project: 'harbor', title: 'BATCH TITLE: Hidden worker' },
    ],
  });
  const filtered = filterProjects(model, { query: 'harbor' });
  assert.deepEqual(filtered.projects.flatMap((p) => p.sessions.map((s) => s.id)), ['normal', 'worker']);
  const hidden = flattenSidebarRows(filtered, {});
  assert.deepEqual(hidden.rows.filter((r) => r.kind === 'session').map((r) => r.session.id), ['normal']);
  const searching = flattenSidebarRows(filtered, { includeChildren: true });
  assert.deepEqual(searching.rows.filter((r) => r.kind === 'session').map((r) => r.session.id), ['normal', 'worker']);
});

test('regrouping a merged model preserves live metadata while switching modes', () => {
  const projectModel = mergeSidebarModel({
    now: new Date(2026, 6, 18, 10, 0, 0),
    historySessions: [{ id: 'live', lastActive: '2026-07-18 08:00', project: 'alpha', title: 'Running' }],
    workspaces: [{ workspace_id: 'workspace', label: 'alpha' }],
    livePanes: [{ pane_id: 'pane', workspace_id: 'workspace', agent_session: { kind: 'id', value: 'live' } }],
  });
  const dateModel = regroupSidebarModel(projectModel, { grouping: 'date', now: new Date(2026, 6, 18, 10, 0, 0) });
  assert.equal(dateModel.projects[0].label, 'Today');
  assert.equal(dateModel.projects[0].sessions[0].paneId, 'pane');
  assert.equal(dateModel.projects[0].sessions[0].isLive, true);
  assert.equal(dateModel.liveProjects[0], 'alpha');
});

test('owned sessions carry the daemon pane agent status', () => {
  const model = mergeSidebarModel({
    now: new Date(2026, 6, 18, 10, 0, 0),
    historySessions: [{ id: 'live', lastActive: '2026-07-18 08:00', project: 'alpha', title: 'Running' }],
    workspaces: [{ workspace_id: 'workspace', label: 'alpha' }],
    livePanes: [{
      pane_id: 'pane',
      workspace_id: 'workspace',
      agent_session: { kind: 'id', value: 'live' },
      agent_status: 'working',
    }],
  });
  assert.equal(model.projects[0].sessions[0].agentStatus, 'working');
});

test('date groups retain the 12-session older expander independently per day', () => {
  const historySessions = Array.from({ length: 14 }, (_, i) => ({
    id: `today-${i}`,
    lastActive: `2026-07-18 ${String(19 - i).padStart(2, '0')}:00`,
    project: i % 2 ? 'alpha' : 'beta',
    title: `Today ${i}`,
  })).concat({ id: 'yesterday', lastActive: '2026-07-17 12:00', project: 'alpha', title: 'Yesterday' });
  const model = mergeSidebarModel({ grouping: 'date', now: new Date(2026, 6, 18, 20, 0, 0), historySessions });
  const flattened = flattenSidebarRows(model);
  assert.equal(flattened.rows.filter((r) => r.kind === 'session' && r.project.label === 'Today').length, 12);
  assert.ok(flattened.rows.some((r) => r.kind === 'older' && r.project.label === 'Today' && r.hiddenCount === 2));
  assert.equal(flattened.rows.filter((r) => r.kind === 'session' && r.project.label === 'Yesterday').length, 1);
});

test('ESM and CommonJS sidebar model twins have identical logic bodies', () => {
  const shared = path.resolve(__dirname, '../../src/shared');
  const esm = fs.readFileSync(path.join(shared, 'sidebar-model.js'), 'utf8')
    .replace("import { isSubSession, listedByDefault } from './sub-sessions.js';", "const { isSubSession, listedByDefault } = require('./sub-sessions.cjs');")
    .replace(/import \{([\s\S]*?)\} from '\.\/date-roll\.js';/, "const {$1} = require('./date-roll.cjs');")
    .replace(/export const /g, 'const ')
    .replace(/export function /g, 'function ')
    .trim();
  const cjs = fs.readFileSync(path.join(shared, 'sidebar-model.cjs'), 'utf8')
    .replace(/^'use strict';\n\n/, '')
    .replace(/\n\nmodule\.exports = \{[\s\S]*?\n\};\s*$/, '')
    .trim();
  assert.equal(cjs, esm);
});

test('filter applies 7d rolling window and search across project and title', () => {
  const model = mergeSidebarModel({ historySessions: history });
  // Pin "now" so this stays deterministic: the fixtures are fixed dates and a
  // real clock would drift beta out of the 7-day window over time.
  const now = new Date(2026, 6, 17, 0, 0, 0);
  const filtered = filterProjects(model, {
    filter: { kind: 'rolling', days: 7 },
    query: 'beta',
    now,
  });
  assert.equal(filtered.projects.length, 1);
  assert.equal(filtered.projects[0].label, 'beta');
});

test('rolling filter keeps stale live sessions and sorts retained sessions by recency', () => {
  const model = {
    projects: [{
      label: 'alpha',
      sessions: [
        { id: 'stale-live', project: 'alpha', title: 'Still running', lastActive: '2026-07-10 08:00', lastActiveMs: Date.parse('2026-07-10T08:00:00'), isLive: true },
        { id: 'recent', project: 'alpha', title: 'Recent', lastActive: '2026-07-18 09:00', lastActiveMs: Date.parse('2026-07-18T09:00:00'), isLive: false },
        { id: 'newest', project: 'alpha', title: 'Newest', lastActive: '2026-07-19 09:00', lastActiveMs: Date.parse('2026-07-19T09:00:00'), isLive: false },
        { id: 'stale-dead', project: 'alpha', title: 'Inactive', lastActive: '2026-07-16 07:59', lastActiveMs: Date.parse('2026-07-16T07:59:00'), isLive: false },
      ],
    }],
  };

  const filtered = filterProjects(model, {
    filter: { kind: 'rolling', days: 2 },
    now: new Date(2026, 6, 19, 8, 0, 0),
  });

  assert.deepEqual(filtered.projects[0].sessions.map((session) => session.id), [
    'newest',
    'recent',
    'stale-live',
  ]);
  assert.equal(filtered.projects[0].hasLive, true);
});

test('project with only live sessions in the filtered view retains its historical cwd anchor', () => {
  const model = mergeSidebarModel({
    now: new Date(2026, 6, 20, 12, 0, 0),
    historySessions: emitRows(
      'historical\t2026-07-01 08:00\tdev\tOld transcript\t\t/home/you/dev',
    ),
    workspaces: [{ workspace_id: 'workspace', label: 'dev', cwd: '/home/you/dev' }],
    livePanes: [{
      pane_id: 'pane', workspace_id: 'workspace', terminal_title: 'Live only',
      agent_session: { kind: 'id', value: 'unindexed-live' },
    }],
  });

  const filtered = filterProjects(model, {
    filter: { kind: 'rolling', days: 2 },
    now: new Date(2026, 6, 20, 12, 0, 0),
  });

  assert.deepEqual(filtered.projects[0].sessions.map((session) => session.id), ['unindexed-live']);
  assert.equal(filtered.projects[0].newSessionCwd, '/home/you/dev');
});

test('project whose historical sessions are filtered out retains its full-corpus cwd anchor', () => {
  const model = mergeSidebarModel({
    historySessions: emitRows(
      'recent\t2026-07-20 10:00\twiki\tRecent\t\t',
      'old\t2026-06-01 10:00\twiki\tOld\t\t/home/you/Documents/Notes/Wiki',
    ),
  });

  const filtered = filterProjects(model, {
    filter: { kind: 'rolling', days: 2 },
    now: new Date(2026, 6, 20, 12, 0, 0),
  });

  assert.deepEqual(filtered.projects[0].sessions.map((session) => session.id), ['recent']);
  assert.equal(filtered.projects[0].newSessionCwd, '/home/you/Documents/Notes/Wiki');
});

test('all-live project falls back to resolvable workspace cwd and never invents one', () => {
  const model = mergeSidebarModel({
    workspaces: [
      { workspace_id: 'resolved', label: 'resolved-live', cwd: '/home/you/dev/resolved-live' },
      { workspace_id: 'unresolved', label: 'unresolved-live' },
    ],
    livePanes: [
      { pane_id: 'resolved-pane', workspace_id: 'resolved', agent_session: { kind: 'id', value: 'resolved-agent' } },
      { pane_id: 'unresolved-pane', workspace_id: 'unresolved', agent_session: { kind: 'id', value: 'unresolved-agent' } },
    ],
  });

  assert.equal(model.projects.find((project) => project.label === 'resolved-live').newSessionCwd, '/home/you/dev/resolved-live');
  assert.equal(model.projects.find((project) => project.label === 'unresolved-live').newSessionCwd, null);
});

test('date groups remain without project-scoped new-session cwd anchors', () => {
  const model = mergeSidebarModel({
    grouping: 'date',
    now: new Date(2026, 6, 20, 12, 0, 0),
    historySessions: emitRows(
      'dated\t2026-07-20 10:00\tdev\tDated\t\t/home/you/dev',
    ),
  });

  assert.equal(model.projects[0].isDateGroup, true);
  assert.equal(model.projects[0].newSessionCwd, null);
});

test('search matches the raw first prompt even when the title is generated', () => {
  const model = mergeSidebarModel({
    historySessions: [
      {
        id: 'g',
        lastActive: '2026-07-17 09:00',
        project: 'gamma',
        title: 'Fix sidebar tab focus bug',
        firstPrompt: 'the herdr pane focuses the wrong tab when I dblclick',
        home: 'team',
      },
    ],
  });
  const byTitle = filterProjects(model, { query: 'tab focus' });
  assert.equal(byTitle.projects.length, 1);
  const byPrompt = filterProjects(model, { query: 'dblclick' });
  assert.equal(byPrompt.projects.length, 1, 'first-prompt text still searchable');
  const miss = filterProjects(model, { query: 'nonexistent-needle' });
  assert.equal(miss.projects.length, 0);
});

test('today filter respects 06:00 display day at 05:30', () => {
  const model = mergeSidebarModel({ historySessions: history });
  const now = new Date(2026, 6, 17, 5, 30, 0);
  const cutoff = cutoffForFilter({ kind: 'today' }, now);
  const filtered = filterProjects(model, { filter: { kind: 'today' }, now });
  const keptIds = filtered.projects.flatMap((p) => p.sessions.map((s) => s.id));
  assert.ok(keptIds.includes('b'));
  assert.ok(!keptIds.includes('c'));
  assert.ok(cutoff.getDate() === 16);
});

test('search matches project label without matching title', () => {
  const model = mergeSidebarModel({ historySessions: history });
  const filtered = filterProjects(model, { query: 'win:' });
  assert.equal(filtered.projects.length, 1);
  assert.equal(filtered.projects[0].label, 'win: old');
});

test('flatten emits older expander after default visible cap', () => {
  const sessions = Array.from({ length: 14 }, (_, i) => ({
    id: `s${i}`,
    project: 'alpha',
    title: `Title ${i}`,
    lastActive: `2026-07-${String(17 - i).padStart(2, '0')} 10:00`,
    lastActiveMs: Date.parse(`2026-07-${String(17 - i).padStart(2, '0')}T10:00:00`),
    isLive: false,
    isWindowsEra: false,
  }));
  const model = {
    projects: [{
      label: 'alpha',
      sessions,
      sessionCount: sessions.length,
      lastActiveMs: sessions[0].lastActiveMs,
      hasLive: false,
      isWindowsEra: false,
    }],
  };
  const collapsed = flattenSidebarRows(model, {
    collapsedProjects: new Set(),
    expandedOlder: new Set(),
    liveProjects: [],
  });
  assert.ok(collapsed.rows.some((row) => row.kind === 'older'));
  assert.equal(collapsed.sessionRowCount, 12);
  const expanded = flattenSidebarRows(model, {
    collapsedProjects: new Set(),
    expandedOlder: new Set(['alpha']),
    liveProjects: [],
  });
  assert.equal(expanded.sessionRowCount, 14);
  assert.ok(!expanded.rows.some((row) => row.kind === 'older'));
});

test('era sessions are flagged from either direction of the migration', () => {
  assert.equal(isWindowsEra('win: example-app'), true);
  // The Linux install's history, seen from the Windows host (2026-08-12): the
  // flag means "foreign era", and only its name predates the second migration.
  assert.equal(isWindowsEra('linux: dev/example-app'), true);
  assert.equal(isWindowsEra('example-app'), false);
});

test('child-task detection keys on the BATCH TITLE prefix', () => {
  assert.equal(isChildTask('BATCH TITLE: Do a thing FINDING IDS: X'), true);
  assert.equal(isChildTask('  BATCH TITLE: leading space'), true);
  assert.equal(isChildTask('Just a normal session'), false);
  assert.equal(isChildTask(''), false);
  assert.equal(isChildTask(null), false);
});

test('child-task title strips the prefix and trailing batch metadata', () => {
  assert.equal(
    childTaskTitle('BATCH TITLE: Notes census isolation (P1) FINDING IDS: C-2 PRIORITY: P1 GOAL: stop it'),
    'Notes census isolation (P1)',
  );
  assert.equal(childTaskTitle('BATCH TITLE: No markers here'), 'No markers here');
  // Non-child titles pass through untouched.
  assert.equal(childTaskTitle('regular title'), 'regular title');
});

test('merge tags child-task sessions from their title', () => {
  const model = mergeSidebarModel({
    historySessions: [
      { id: 'w1', lastActive: '2026-07-17 06:00', project: 'example-app', title: 'BATCH TITLE: Do X FINDING IDS: A', home: 'team' },
      { id: 'n1', lastActive: '2026-07-17 07:00', project: 'example-app', title: 'Pat started this', home: 'team' },
    ],
  });
  const proj = model.projects.find((p) => p.label === 'example-app');
  const w1 = proj.sessions.find((s) => s.id === 'w1');
  const n1 = proj.sessions.find((s) => s.id === 'n1');
  assert.equal(w1.isChildTask, true);
  assert.equal(w1.childTitle, 'Do X');
  assert.equal(n1.isChildTask, false);
  assert.equal(n1.childTitle, null);
});

function projectWithChildren() {
  const sessions = [
    { id: 'n1', project: 'p', title: 'Normal one', lastActiveMs: 100, isLive: false, isWindowsEra: false, isChildTask: false },
    { id: 'w1', project: 'p', title: 'BATCH TITLE: A', childTitle: 'A', lastActiveMs: 90, isLive: false, isWindowsEra: false, isChildTask: true },
    { id: 'w2', project: 'p', title: 'BATCH TITLE: B', childTitle: 'B', lastActiveMs: 80, isLive: false, isWindowsEra: false, isChildTask: true },
  ];
  return { projects: [{ label: 'p', sessions, sessionCount: sessions.length, lastActiveMs: 100, hasLive: false, isWindowsEra: false }] };
}

test('flatten excludes orchestration child tasks from the browser by default', () => {
  const { rows, sessionRowCount } = flattenSidebarRows(projectWithChildren(), {});
  assert.ok(!rows.some((r) => r.kind === 'child-group'), 'no child-group node');
  assert.ok(!rows.some((r) => r.kind === 'session' && r.session.isChildTask), 'no BATCH session rows inline');
  assert.equal(sessionRowCount, 1); // only the one non-child session
  assert.equal(rows.find((r) => r.kind === 'project').hasChildren, true, 'project flags it has workers');
});

test('flatten includes child tasks when includeChildren (search) is set', () => {
  const { rows, sessionRowCount } = flattenSidebarRows(projectWithChildren(), { includeChildren: true });
  const childRows = rows.filter((r) => r.kind === 'session' && r.session.isChildTask);
  assert.equal(childRows.length, 2);
  assert.equal(sessionRowCount, 3);
  assert.deepEqual(childRows.map((r) => r.session.id), ['w1', 'w2']);
});

test('a live child task is also excluded from the browser by default', () => {
  const model = projectWithChildren();
  model.projects[0].sessions[1].isLive = true; // w1 is now running
  const { rows } = flattenSidebarRows(model, {});
  assert.ok(!rows.some((r) => r.kind === 'session' && r.session.isChildTask), 'no BATCH row, live or not');
});

test('the visible cap counts regular sessions only; children never appear by default', () => {
  const sessions = [];
  for (let i = 0; i < 14; i += 1) {
    sessions.push({ id: `n${i}`, project: 'p', title: `N${i}`, lastActiveMs: 1000 - i, isLive: false, isWindowsEra: false, isChildTask: false });
  }
  for (let i = 0; i < 5; i += 1) {
    sessions.push({ id: `w${i}`, project: 'p', title: `BATCH TITLE: W${i}`, childTitle: `W${i}`, lastActiveMs: 500 - i, isLive: false, isWindowsEra: false, isChildTask: true });
  }
  const model = { projects: [{ label: 'p', sessions, sessionCount: sessions.length, lastActiveMs: 1000, hasLive: false, isWindowsEra: false }] };
  const { rows, sessionRowCount } = flattenSidebarRows(model, {});
  assert.equal(sessionRowCount, 12); // 12 of the 14 regulars; children excluded
  assert.ok(rows.some((r) => r.kind === 'older' && r.hiddenCount === 2));
  assert.ok(!rows.some((r) => r.kind === 'child-group'), 'no child-group');
  assert.ok(!rows.some((r) => r.kind === 'session' && r.session.isChildTask), 'no child rows');
});

test('a project with a live session can still be manually collapsed (regression)', () => {
  const model = {
    projects: [{
      label: 'live-proj',
      sessions: [{ id: 's1', title: 'running', isLive: true, home: 'team', isWindowsEra: false, isChildTask: false }],
      sessionCount: 1,
      lastActiveMs: 1000,
      hasLive: true,
      isWindowsEra: false,
    }],
    liveProjects: ['live-proj'],
  };
  // Default (not collapsed) shows the session.
  const expanded = flattenSidebarRows(model, { collapsedProjects: new Set(), liveProjects: ['live-proj'] });
  assert.ok(expanded.rows.some((r) => r.kind === 'session'), 'expanded live project shows its session');
  // The user explicitly collapsing it MUST win, even though it has a live session
  // (previously the caret was a dead button on any running project).
  const collapsed = flattenSidebarRows(model, { collapsedProjects: new Set(['live-proj']), liveProjects: ['live-proj'] });
  assert.equal(collapsed.rows.find((r) => r.kind === 'project').collapsed, true, 'live project collapses on user toggle');
  assert.ok(!collapsed.rows.some((r) => r.kind === 'session'), 'no session rows while collapsed');
});

test('live pane provider comes from the herdr-detected agent, never defaults codex/cursor to claude', () => {
  const { paneProvider } = require('../../src/shared/sidebar-model.cjs');
  assert.equal(paneProvider({ agent: 'claude' }), 'claude');
  assert.equal(paneProvider({ agent: 'codex' }), 'codex');
  assert.equal(paneProvider({ agent: 'cursor' }), 'cursor');
  assert.equal(paneProvider({ agent: 'cursor-agent' }), 'cursor');
  assert.equal(paneProvider({ agent: 'CODEX' }), 'codex', 'case-insensitive');
  assert.equal(paneProvider({}), 'claude', 'no agent facts: claude default stands');
  assert.equal(paneProvider({ provider: 'codex', agent: 'claude' }), 'codex', 'explicit provider wins');

  const model = mergeSidebarModel({
    historySessions: [],
    livePanes: [{
      pane_id: 'w9:p1',
      workspace_id: 'w9',
      agent: 'codex',
      agent_session: null,
      agent_status: 'idle',
      terminal_title: 'Wiki',
    }],
    workspaces: [{ workspace_id: 'w9', label: 'wiki', cwd: '/home/user/wiki' }],
    homes: {},
  });
  const session = model.projects.flatMap((p) => p.sessions)[0];
  assert.equal(session.provider, 'codex', 'live codex pane rows carry provider codex');
});

test('provider history rows merge like claude rows and keep their provider', () => {
  const model = mergeSidebarModel({
    historySessions: [
      { id: 'aaaa', lastActive: '2026-07-24 10:00', project: 'widget', title: 'Fix tests', firstPrompt: 'Fix', cwd: '/w', provider: 'codex' },
      { id: 'bbbb', lastActive: '2026-07-24 11:00', project: 'widget', title: 'Review auth', firstPrompt: 'Review', cwd: '/w', provider: 'cursor' },
    ],
    livePanes: [],
    workspaces: [],
    homes: {},
  });
  const sessions = model.projects.flatMap((p) => p.sessions);
  assert.deepEqual(sessions.map((s) => s.provider).sort(), ['codex', 'cursor']);
  assert.ok(sessions.every((s) => s.isHistorical), 'provider rows are reopenable history');
});

// The rail's Orch chip used to be gated on the P/T/S launch anchor, which
// requires a DEAD session because it carries the home a new session inherits.
// Orchestration only needs a project root, so that gate hid the chip from every
// project whose sessions were all live (live-caught 2026-07-25: Pat's
// NOTES/WIKI group had one session and it was running).
test('a project root resolves from a LIVE session, so an all-live project still gets Orch', () => {
  const allLive = { sessions: [
    { id: 'live:w4:p1', isLive: true },
    { id: 'aaaa-1111', isLive: true },
  ] };
  assert.equal(projectRootSessionId(allLive), 'aaaa-1111');
});

test('a project root never resolves to a live: pane row, which holds no session id', () => {
  assert.equal(projectRootSessionId({ sessions: [{ id: 'live:w4:p1', isLive: true }] }), null);
  assert.equal(projectRootSessionId({ sessions: [{ id: 'bbbb-2222', isWindowsEra: true }] }), null);
  assert.equal(projectRootSessionId({ sessions: [] }), null);
  assert.equal(projectRootSessionId(undefined), null);
});

// The rail's per-project Orch chip is gone since 2026-10-29 (Pat trimmed the
// row to the Claude plans and "+O"); the Orch view's project picker is the way
// in, and it keeps the rule the chip had: gate on the project root, which a
// LIVE session answers, never on the dead-session launch anchor.
test('Orch opens from the picker, gated on the project root; the rail row has no Orch chip', () => {
  assert.ok(!/canOrch|sidebar-orch-btn/.test(sidebarSource), 'the rail project row grew an Orch chip back');
  const pickerSource = fs.readFileSync(
    path.resolve(__dirname, '../../src/renderer/orchestration/OrchProjectPicker.jsx'),
    'utf8',
  );
  assert.match(pickerSource, /projectRootSessionId\(project\)/, 'the picker resolves the root itself');
  assert.doesNotMatch(pickerSource, /newSessionId|newSessionCwd/, 'the picker never uses the dead-session anchor');
});

// Throwaway working directories are not projects. The batch-1..13 port
// orchestration put about a dozen dead lane worktrees in Pat's rail as top-level
// projects; these are the rules that keep them out without making any session
// unreachable.

test('a delegate lane worktree is not a project in the rail', () => {
  const model = mergeSidebarModel({
    now: new Date(2026, 6, 29, 10, 0, 0),
    historySessions: [
      { id: 'real', lastActive: '2026-07-29 09:00', project: 'harbor', title: 'Real work' },
      {
        id: 'lane',
        lastActive: '2026-07-29 08:00',
        project: 'claude-delegate-lanes-wza1m_a9/lane-batch-11',
        cwd: '/tmp/claude-delegate-lanes-wza1m_a9/lane-batch-11',
        title: 'Cross-platform bin/',
      },
    ],
  });
  const filtered = filterProjects(model, {});
  assert.deepEqual(filtered.projects.map((p) => p.label), ['harbor']);
});

test('searching re-includes a lane, so nothing becomes unreachable', () => {
  const model = mergeSidebarModel({
    now: new Date(2026, 6, 29, 10, 0, 0),
    historySessions: [{
      id: 'lane',
      lastActive: '2026-07-29 08:00',
      project: 'claude-delegate-lanes-wza1m_a9/lane-batch-11',
      cwd: '/tmp/claude-delegate-lanes-wza1m_a9/lane-batch-11',
      title: 'Cross-platform bin/',
    }],
  });
  assert.deepEqual(filterProjects(model, { query: 'lane-batch' }).projects.map((p) => p.label),
    ['claude-delegate-lanes-wza1m_a9/lane-batch-11']);
  assert.deepEqual(filterProjects(model, { query: 'cross-platform' }).projects.map((p) => p.label),
    ['claude-delegate-lanes-wza1m_a9/lane-batch-11']);
});

test('a cursor lane row is recognized from its munged label, having no cwd at all', () => {
  // cursor never records a cwd, so when the temp dir is gone the munged project
  // dir name is the only evidence left. These rows cannot even be resumed.
  assert.equal(isScratchProject({ label: 'tmp-claude-delegate-lanes-wm4md8e0-lane-batch-8', cwd: null }), true);
  assert.equal(isScratchProject({ label: 'TMP-CLAUDE-DELEGATE-LANES-X', cwd: null }), true);
});

test('probe directories and application state directories are not projects', () => {
  assert.equal(isScratchProject({ label: 'tmp/cardprobe', cwd: '/tmp/cardprobe' }), true);
  assert.equal(isScratchProject({ label: 'tmp/dlgprobe' }), true);
  assert.equal(isScratchProject({ label: '.gameclient', cwd: '/home/someone/.gameclient' }), true);
  assert.equal(isScratchProject({ label: 'scratchpad', cwd: '/tmp/claude-1000/x/scratchpad' }), true);
  assert.equal(isScratchProject({ label: 'x', cwd: '/var/tmp/x' }), true);
  assert.equal(isScratchProject({ label: 'x', cwd: 'C:\\Users\\pat\\AppData\\Local\\Temp\\x' }), true);
});

// 2026-12-30: 33 Cursor workers, each in its own folder under one project's scratch
// folder, stood in the rail as 33 projects.
test('a folder under a scratch folder is not a project, by its path or by its munged name', () => {
  for (const cwd of ['S:\\widget\\scratch\\pool\\w1', 'C:\\dev\\_scratch', '/home/someone/dev/.scratch/x', 'D:/work/scratchpad/y']) {
    assert.equal(isScratchProject({ label: 'pool/w1', cwd }), true, cwd);
  }
  assert.equal(isScratchProject({ label: 'S-widget-scratch-pool-w1', cwd: null }), true);
  assert.equal(isScratchProject({ label: 'C-Users-pat-AppData-Local-Temp-probe', cwd: null }), true);
  assert.equal(isScratchProject({ label: '(unknown)', cwd: null }), true, 'a transcript that names no folder');
  // A running one is always listed: an agent nobody can see is a dead end.
  assert.equal(isScratchSession({ project: 'pool/w1', cwd: 'S:\\widget\\scratch\\pool\\w1', isLive: true }), false);
});

test('a worker started in a run\'s own documents belongs to Orchestration, a project named so does not', () => {
  assert.equal(isOrchestrationCwd({ cwd: 'C:\\dev\\widget\\docs\\orchestration\\2026-10-22-sweep\\private\\w1' }), true);
  assert.equal(isOrchestrationCwd({ label: 'C-dev-widget-docs-orchestration-2026-10-22-sweep-w1' }), true);
  assert.equal(isOrchestrationCwd({ cwd: 'C:\\dev\\orchestration' }), false);
  assert.equal(isOrchestrationCwd({ cwd: 'C:\\dev\\widget\\docs' }), false);
});

test('real projects are never mistaken for scratch, including near-miss names', () => {
  for (const project of [
    { label: 'scratch-card-game', cwd: 'C:\\dev\\scratch-card-game' },
    { label: 'from-scratch', cwd: 'C:\\dev\\from-scratch' },
    { label: 'from-scratch' },
    { label: 'harbor', cwd: '/home/someone/dev/harbor' },
    { label: 'Report-Builder', cwd: '/home/someone/dev/Report-Builder' },
    { label: 'Notes/Wiki', cwd: '/home/someone/Documents/Notes/Wiki' },
    { label: '~', cwd: '/home/someone' },
    { label: 'example-chatbot/example-chatbot' },
    // Anchored patterns: a real project may legitimately start with 'tmp' or
    // carry 'temp' inside a segment.
    { label: 'tmpl-engine', cwd: '/home/someone/dev/tmpl-engine' },
    { label: 'template-lab', cwd: '/home/someone/dev/template-lab' },
    { label: 'dev/contemplate', cwd: '/home/someone/dev/contemplate' },
  ]) {
    assert.equal(isScratchProject(project), false, `${project.label} must stay a project`);
  }
  assert.equal(isScratchProject({}), false);
  assert.equal(isScratchProject(), false);
});

test('a LIVE session in a temp directory is never hidden', () => {
  // An invisible running agent is a dead end: the rail is the only browser, so
  // liveness outranks the tidiness rule no matter where the agent runs.
  const model = {
    projects: [{
      label: 'tmp/cardprobe',
      sessions: [{
        id: 'live-probe',
        project: 'tmp/cardprobe',
        cwd: '/tmp/cardprobe',
        title: 'Running right now',
        isLive: true,
        lastActive: '2026-07-29 09:00',
        lastActiveMs: new Date(2026, 6, 29, 9, 0, 0).getTime(),
      }],
    }],
  };
  const filtered = filterProjects(model, {});
  assert.deepEqual(filtered.projects.map((p) => p.label), ['tmp/cardprobe']);
  assert.equal(isScratchSession(model.projects[0].sessions[0]), false);
});

test('under date grouping the rule hides the scratch session, not the whole day', () => {
  const model = mergeSidebarModel({
    grouping: 'date',
    now: new Date(2026, 6, 29, 10, 0, 0),
    historySessions: [
      { id: 'real', lastActive: '2026-07-29 09:00', project: 'harbor', title: 'Real work' },
      {
        id: 'lane',
        lastActive: '2026-07-29 08:30',
        project: 'claude-delegate-lanes-x/lane-batch-1',
        cwd: '/tmp/claude-delegate-lanes-x/lane-batch-1',
        title: 'Worker',
      },
    ],
  });
  const filtered = filterProjects(model, {});
  assert.equal(filtered.projects.length, 1, 'the day group survives');
  assert.deepEqual(filtered.projects[0].sessions.map((s) => s.id), ['real']);
});

test('internal approval reviews stay indexed but appear in the rail only when searched', () => {
  const sessions = [
    { id: 'human', title: 'Fix the sidebar', project: 'widget', lastActiveMs: 1 },
    { id: 'review', title: 'Action review: Fix the sidebar', project: 'widget', isInternalSession: true, lastActiveMs: 2 },
  ];
  const model = { projects: [{ label: 'widget', sessions }] };
  assert.deepEqual(filterProjects(model, { filter: { kind: 'all' } }).projects[0].sessions.map(s => s.id), ['human']);
  assert.equal(filterProjects(model, { filter: { kind: 'all' }, query: 'Action review' }).projects[0].sessions[0].id, 'review');
  assert.equal(model.projects[0].sessions.length, 2);
});

// Asleep vs not running (2026-10-06): the daemon's sleep ledger marks a row
// dormant only while nothing has happened in it since the sleep, and never
// while it is live.
test('a row is dormant only when Harbor put it to sleep after its last turn and it is not live', () => {
  const local = (text) => {
    const [d, t] = text.split(' ');
    const [y, mo, da] = d.split('-').map(Number);
    const [h, mi] = t.split(':').map(Number);
    return new Date(y, mo - 1, da, h, mi).getTime();
  };
  const historySessions = [
    { id: 'slept', lastActive: '2026-10-06 09:00', project: 'p', title: 'slept' },
    { id: 'resumed', lastActive: '2026-10-06 12:00', project: 'p', title: 'resumed after the sleep' },
    { id: 'live', lastActive: '2026-10-06 09:00', project: 'p', title: 'running again' },
    { id: 'closed', lastActive: '2026-10-06 09:00', project: 'p', title: 'closed by hand' },
  ];
  const asleepAt = new Date(local('2026-10-06 10:05')).toISOString();
  const dormantSessions = { slept: { at: asleepAt }, resumed: { at: asleepAt }, live: { at: asleepAt } };
  const livePanes = [{ pane_id: 'p1', workspace_id: 'w', agent: 'claude', agent_session: { kind: 'id', value: 'live' } }];
  const model = mergeSidebarModel({ historySessions, livePanes, workspaces: [{ workspace_id: 'w', label: 'p' }], dormantSessions });
  const byId = Object.fromEntries(model.projects.flatMap((p) => p.sessions).map((s) => [s.id, s]));
  assert.equal(byId.slept.dormant, true);
  assert.equal(byId.resumed.dormant, false, 'a later turn means it was resumed since');
  assert.equal(byId.live.dormant, false, 'live beats an old sleep');
  assert.equal(byId.closed.dormant, false, 'not in the ledger');
  assert.equal(mergeSidebarModel({ historySessions }).projects[0].sessions[0].dormant, false, 'no ledger, no dormant');
});

// A live pane with no history row (never prompted, or started without a known
// session id) used to be stamped with the render time, so every such pane read
// "Live session · just now" at the top of its project however long it had sat.
test('an untitled live pane ages by the keeper clock, not the render time', () => {
  const { formatRelative } = require('../../src/shared/date-roll.cjs');
  const now = new Date('2026-01-10T12:00:00Z');
  const workspaces = [{ workspace_id: 'w1', label: 'alpha' }, { workspace_id: 'w2', label: 'alpha' }, { workspace_id: 'w3', label: 'alpha' }];
  const livePanes = [
    { pane_id: 'p1', workspace_id: 'w1', agent: 'claude', created_at: '2026-01-10T09:59:50.000Z', last_activity_at: '2026-01-10T10:00:00.000Z' },
    { pane_id: 'p2', workspace_id: 'w2', agent: 'claude', created_at: '2026-01-09T08:00:00.000Z' },
    { pane_id: 'p3', workspace_id: 'w3', agent: 'claude' },
  ];
  const model = mergeSidebarModel({ now, workspaces, livePanes });
  const rows = new Map(model.projects.find((p) => p.label === 'alpha').sessions.map((s) => [s.id, s]));
  assert.equal(rows.get('live:p1').title, 'Live session');
  assert.equal(rows.get('live:p1').lastActiveMs, Date.parse('2026-01-10T10:00:00.000Z'));
  assert.equal(rows.get('live:p2').lastActiveMs, Date.parse('2026-01-09T08:00:00.000Z'), 'created_at when no activity was recorded');
  // lastActive is the LOCAL "YYYY-MM-DD HH:MM" a history row carries, so the
  // rail reads it as two hours old, not as hours away in the wrong direction.
  assert.match(rows.get('live:p1').lastActive, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(formatRelative(rows.get('live:p1').lastActive, now), '2h ago');
  // A pane record with neither field still falls back to `now`.
  assert.equal(rows.get('live:p3').lastActiveMs, now.getTime());
  assert.deepEqual([...rows.keys()], ['live:p3', 'live:p1', 'live:p2']);
  // A later render does not move a pane that did nothing.
  const later = mergeSidebarModel({ now: new Date('2026-01-10T15:00:00Z'), workspaces, livePanes });
  const again = new Map(later.projects.find((p) => p.label === 'alpha').sessions.map((s) => [s.id, s]));
  assert.deepEqual(again.get('live:p1'), rows.get('live:p1'));
});

test('archived codex chats stay indexed but appear in the rail only when searched, unless live', () => {
  const sessions = [
    { id: 'active', title: 'Fix the sidebar', project: 'widget', lastActiveMs: 1 },
    { id: 'archived', title: 'Old spike', project: 'widget', isArchived: true, lastActiveMs: 2 },
    { id: 'archived-live', title: 'Resumed spike', project: 'widget', isArchived: true, isLive: true, lastActiveMs: 3 },
  ];
  const model = { projects: [{ label: 'widget', sessions }] };
  assert.deepEqual(filterProjects(model, { filter: { kind: 'all' } }).projects[0].sessions.map(s => s.id), ['archived-live', 'active']);
  assert.equal(filterProjects(model, { filter: { kind: 'all' }, query: 'Old spike' }).projects[0].sessions[0].id, 'archived');
  // The flag rides from the provider row into the model.
  const merged = mergeSidebarModel({
    historySessions: [{ id: 'x', title: 'Old spike', project: 'widget', lastActive: '2026-10-15 10:00', provider: 'codex', archived: true }],
    livePanes: [],
  });
  assert.equal(merged.projects[0].sessions[0].isArchived, true);
});
