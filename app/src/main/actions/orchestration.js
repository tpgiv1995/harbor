'use strict';
const { legacyConfig } = require('../config/migrate.js');
const { createControlClient } = require('../session-daemon/factory.js');
const { shellWords, canonicalCwd } = require('../providers/delegations.js');

function sanitizeGoal(goal) {
  // Control characters (\r, \n, C0) could break out of the pane's prompt
  // context; the single-quote escaping below handles everything printable.
  return String(goal).replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

// The command is run INSIDE a pane that already exists, so Harbor's own
// launcher has to be told to stay there. `bin/ai` without `--here` starts a new
// session in the daemon, which inside an already-created pane
// would open a second one and leave this pane empty. A launcher the user
// supplied instead of ours has never heard of `--here`, so it gets exactly what
// it got before: the config home and the prompt.
const SHIPPED_LAUNCHER = require('node:path').resolve(__dirname, '../../../../bin/ai');
const WINDOWS_LAUNCHER_EXTENSIONS = ['.cmd', '.exe', '.bat'];

function launcherFlags(launcher) {
  const value = String(launcher || '').replace(/\\/g, '/');
  if (!value) return [];
  // IDENTITY, not a name. This asks whether the launcher IS the file this
  // repository ships, because `--here` is our flag and a launcher the user
  // supplied has never heard of it. An earlier version accepted any `ai` inside
  // a directory called `bin`, which matches `~/.local/bin/ai` and
  // `/usr/local/bin/ai`: precisely where somebody's own unrelated `ai`
  // dispatcher lives, and this field invites customising. The only tolerance is
  // a Windows wrapper extension on the same path, and a case-insensitive
  // compare, because that filesystem is.
  const shipped = SHIPPED_LAUNCHER.replace(/\\/g, '/');
  const same = (candidate) => candidate.toLowerCase() === shipped.toLowerCase();
  if (same(value)) return ['--here'];
  for (const extension of WINDOWS_LAUNCHER_EXTENSIONS) {
    if (same(value.slice(0, -extension.length)) && value.toLowerCase().endsWith(extension)) return ['--here'];
  }
  return [];
}

// The pane runs this as a SHELL STRING (`$SHELL -lc`, session-daemon/client.js)
// with none of the caller's env, so `bin/ai`'s `#!/bin/sh` → `exec node`
// polyglot has to resolve `node` from the login shell's own PATH. That is the
// exact packaged-app 127 the daemon start was cured of (script-exec.js) — and
// this lane kept it, invisibly, because the static exec guard only matches
// execFile call sites. Under Electron the SHIPPED launcher is therefore run
// through the Electron binary as node, inline in the string; a user-supplied
// launcher is not ours to reinterpret and keeps the bare form, as does every
// non-Electron caller (CLI, tests). win32 panes do not take this path at all.
function launcherCommand(launcher, {
  electron = Boolean(process.versions.electron),
  execPath = process.execPath,
  platform = process.platform,
} = {}) {
  const flags = launcherFlags(launcher);
  const interpret = flags.length > 0 && electron && platform !== 'win32';
  const head = interpret
    ? `ELECTRON_RUN_AS_NODE=1 ${shellQuote(execPath)} ${shellQuote(launcher)}`
    : `${launcher}`;
  return `${head} ${flags.map((flag) => `${flag} `).join('')}`;
}

// THE ROLE IS IN THE ARGV, BECAUSE THAT IS THE ONLY LABEL A PANE HAS. sessiond
// labels a tab with its joined argv (`session-daemon/client.js`
// snapshotFromSessions), so a mutex looking for a tab LABELLED
// `orchestrate-execution` never matched a real pane, and two Execute clicks
// started two orchestrators against one queue. Every kickoff leads its shell
// string with an inert env assignment naming its role, and the mutex reads the
// label back as shell words: a goal cannot forge the marker, because a goal is
// always inside one quoted word.
const ROLE_ENV = 'HARBOR_ORCH_ROLE';
const roleAssignment = (role) => `${ROLE_ENV}=${role}`;

function buildResearchCommand(launcher, home, researchCommand, goal, overrides = {}) {
  const escaped = sanitizeGoal(goal).replace(/'/g, "'\\''");
  return `${roleAssignment('research')} ${launcherCommand(launcher, overrides)}--home ${shellQuote(home)} '${researchCommand} ${escaped}'`;
}

function buildExecuteCommand(launcher, home, executionCommand, overrides = {}) {
  return `${roleAssignment('execution')} ${launcherCommand(launcher, overrides)}--home ${shellQuote(home)} ${shellQuote(executionCommand)}`;
}

function isExecutionTabLabel(label, executionCommand = '/orchestrate-execution', researchCommand = '/orchestrate-research') {
  const words = shellWords(String(label || ''));
  if (words.includes(roleAssignment('execution'))) return true;
  if (words.includes(roleAssignment('research'))) return false;
  // No role word: a win32 pane (its label is the CLI's own argv) or one started
  // before the marker existed. The FIRST workflow command is the one
  // the pane runs; a goal that mentions the other comes after it.
  const first = words.find((word) => word === executionCommand || word === researchCommand);
  return Boolean(executionCommand) && first === executionCommand;
}

// What a pane was started to do, from its argv: a shell command line carries the
// role word; a session started directly has the workflow command as its opening
// prompt, the last word, so a prompt that only talks about the command, wherever
// it does, is not one. A tab without its argv is read by its label.
function isExecutionTab(tab, executionCommand = '/orchestrate-execution', researchCommand = '/orchestrate-research') {
  const argv = Array.isArray(tab?.argv) ? tab.argv.map(String) : [];
  if (!argv.length) return isExecutionTabLabel(tab?.label, executionCommand, researchCommand);
  if (argv.length > 2 && /^-l?c$/.test(argv[1])) return isExecutionTabLabel(argv[2], executionCommand, researchCommand);
  const prompt = argv.at(-1).trim();
  return Boolean(executionCommand) && (prompt === executionCommand || prompt.startsWith(`${executionCommand} `));
}

function checkExecuteMutex({ projectLabel, projectRoot = null, terminalState, queue, executionCommand, researchCommand }) {
  // EVERY workspace of the project, not the first: sessiond makes one
  // workspace per session, so with any other pane open in the project the
  // execution pane sat in a workspace `.find` never reached. The root decides
  // when both sides name one: two folders can share a label, and a label can
  // change. The label is only for a workspace without a folder.
  const root = projectRoot ? canonicalCwd(projectRoot) : null;
  const workspaceIds = new Set((terminalState?.workspaces || [])
    .filter((w) => (root && w.cwd ? canonicalCwd(w.cwd) === root : Boolean(projectLabel) && w.label === projectLabel))
    .map((w) => w.workspace_id));
  const orchTab = (terminalState?.tabs || []).find(
    (t) => workspaceIds.has(t.workspace_id) && isExecutionTab(t, executionCommand, researchCommand),
  );
  if (orchTab) {
    return {
      blocked: true,
      reason: 'An orchestrate-execution session is already open in this workspace.',
    };
  }
  const activeBatches = (queue?.batches || []).filter((b) => b.status === 'active');
  if (activeBatches.length > 0) {
    // Not "wait for completion": the executing session that owns these
    // batches dispatches the ready ones as each lands, and telling the user to
    // wait for the whole wave was the sequential habit itself (2026-10-12).
    const count = activeBatches.length;
    return {
      blocked: true,
      reason: `${count} batch${count === 1 ? ' is' : 'es are'} active under the execution session running this queue; it starts the ready ones as capacity frees. A second execution would claim the same batches, so Execute opens again once none is active.`,
    };
  }
  return { blocked: false, reason: null };
}

// The pane kickoffExecute creates is the durable reservation, but main only
// learns of it on the terminal bridge's next poll (~1 s). Until then the mutex
// reads an empty project, so a second Execute in that gap started a second
// orchestrator. A reservation per project root covers the gap: it holds until
// the bridge shows the launched tab or pane, or until ttlMs passes (a pane
// that never shows up must not lock Execute forever).
const EXECUTE_RESERVATION_MS = 15_000;

function createExecuteReservations({ ttlMs = EXECUTE_RESERVATION_MS, now = Date.now } = {}) {
  const held = new Map();
  const keyOf = (projectRoot) => canonicalCwd(projectRoot);
  const panesOf = (terminalState) => Object.values(terminalState?.layouts || {}).flatMap((layout) => layout?.panes || []);
  const bridgeShows = (entry, terminalState) => (
    (entry.tabId && (terminalState?.tabs || []).some((tab) => tab.tab_id === entry.tabId))
    || ((entry.paneId || entry.sessionId) && panesOf(terminalState)
      .some((pane) => (entry.paneId && pane.pane_id === entry.paneId) || (entry.sessionId && pane.agent_session?.value === entry.sessionId)))
  );
  function blockedReason(projectRoot, terminalState) {
    if (!projectRoot) return null;
    const at = now();
    for (const [key, entry] of held) {
      if (at - entry.at >= ttlMs || bridgeShows(entry, terminalState)) held.delete(key);
    }
    return held.has(keyOf(projectRoot))
      ? 'An orchestrate-execution session was just started in this workspace and is still opening.'
      : null;
  }
  function reserve(projectRoot, launched = {}) {
    if (!projectRoot) return;
    held.set(keyOf(projectRoot), { at: now(), tabId: launched?.tab_id || null, paneId: launched?.pane_id || null, sessionId: launched?.sessionId || null });
  }
  return { blockedReason, reserve, size: () => held.size };
}

// The Orch view's parsed-liveness cache (index.js) is keyed by transcript
// path, and the corpus of orch workers only grows, so a plain Map kept one
// entry for every worker transcript any poll ever read. Least recently used,
// capped.
const ORCH_LIVENESS_CACHE_MAX = 200;

function createLruCache(max = ORCH_LIVENESS_CACHE_MAX) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      map.delete(key);
      map.set(key, value);
      while (map.size > max) map.delete(map.keys().next().value);
      return this;
    },
    has: (key) => map.has(key),
    get size() { return map.size; },
  };
}

function createOrchestrationActions(options = {}) {
  const config = options.config || legacyConfig();
  const launcher = options.launcher || config.orchestration?.launcher;
  // Both workflow commands are Claude's; a default that is a Codex, Cursor or
  // Gemini plan cannot run them.
  const plans = (config.profiles || []).filter((item) => !item?.provider || item.provider === 'claude');
  const profile = plans.find((item) => item.isDefault) || plans[0];
  if (!launcher || !profile?.configHome) throw new TypeError('orchestration requires a launcher and profile');
  const controlClient = options.controlClient || createControlClient({
    env: options.env || process.env,
    sessionStorePolicy: options.sessionStorePolicy,
  });

  // WIN32 HAS NO LOGIN SHELL TO HAND A STRING TO. The daemon client runs a
  // string as `[$SHELL || '/bin/bash', '-lc', string]`; SHELL is unset for an
  // app started from Explorer and there is no /bin/bash, so neither kickoff
  // could start a pane on Windows. There a kickoff is an ordinary new session
  // with the workflow command as its opening prompt, through the launch path
  // every other session takes: `bin/ai` hands the CLI to the daemon itself,
  // so no console host sits between the pane and the CLI. A launcher the user
  // supplied is given to the daemon as an argv.
  const { platform = process.platform, launchSession = null } = options.host || {};
  async function launchInSession({ projectRoot, command, prompt, tabLabel }) {
    if (platform === 'win32' && launcherFlags(launcher).length) {
      if (!launchSession) throw new Error('this Harbor cannot start a session here');
      const launched = await launchSession({ account: profile.id, cwd: projectRoot, provider: 'claude', prompt });
      return {
        tab_id: null, pane_id: null, sessionId: launched?.sessionId || null, command: prompt, cwd: projectRoot, tabLabel, account: profile.id,
      };
    }
    const created = await controlClient.createWorkspace(platform === 'win32'
      ? { cwd: projectRoot, argv: [launcher, '--home', profile.configHome, prompt] }
      : { cwd: projectRoot, command });
    const paneId = created?.pane_id || created?.id;
    if (!paneId) throw new Error(`session daemon spawn returned no pane_id (got: ${JSON.stringify(created)})`);
    return {
      tab_id: created.tab_id || paneId,
      pane_id: paneId,
      command,
      cwd: projectRoot,
      tabLabel,
      account: profile.id,
    };
  }

  async function kickoffResearch({ projectRoot, projectLabel, goal }) {
    if (!projectRoot) throw new TypeError('kickoffResearch requires projectRoot');
    if (!projectLabel) throw new TypeError('kickoffResearch requires projectLabel');
    const trimmedGoal = String(goal || '').trim();
    if (!trimmedGoal) throw new TypeError('kickoffResearch requires a non-empty goal');
    const command = buildResearchCommand(
      launcher, profile.configHome, config.orchestration.researchCommand, trimmedGoal,
    );
    return launchInSession({
      projectRoot, command, tabLabel: 'orchestrate-research',
      prompt: `${config.orchestration.researchCommand} ${sanitizeGoal(trimmedGoal)}`,
    });
  }

  async function kickoffExecute({ projectRoot, projectLabel }) {
    if (!projectRoot) throw new TypeError('kickoffExecute requires projectRoot');
    if (!projectLabel) throw new TypeError('kickoffExecute requires projectLabel');
    const command = buildExecuteCommand(
      launcher, profile.configHome, config.orchestration.executionCommand,
    );
    return launchInSession({
      projectRoot, command, tabLabel: 'orchestrate-execution',
      prompt: config.orchestration.executionCommand,
    });
  }

  return {
    kickoffResearch,
    kickoffExecute,
    LAUNCHER: launcher,
    EXECUTION_COMMAND: config.orchestration.executionCommand,
    RESEARCH_COMMAND: config.orchestration.researchCommand,
    CONTROL_CLIENT: controlClient,
  };
}

module.exports = {
  LAUNCHER: legacyConfig().orchestration.launcher,
  ROLE_ENV,
  buildResearchCommand,
  buildExecuteCommand,
  isExecutionTabLabel,
  isExecutionTab,
  launcherFlags,
  checkExecuteMutex,
  createExecuteReservations,
  EXECUTE_RESERVATION_MS,
  createLruCache,
  ORCH_LIVENESS_CACHE_MAX,
  createOrchestrationActions,
};
