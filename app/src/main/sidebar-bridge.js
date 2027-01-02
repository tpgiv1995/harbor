'use strict';

const { EventEmitter } = require('node:events');
const fsp = require('node:fs/promises');
const { createControlClient } = require('./session-daemon/factory.js');
const { createHistoryProvider } = require('./providers/history.js');
const { buildProviderPreview } = require('./providers/provider-preview.js');
const { geminiAgentStatus } = require('./providers/gemini-waits.js');
const { keepPermissionOfPane } = require('./providers/gemini-launch.js');
const { acquireStoreLock, saveUnderLock, withFreshDocument, textOf } = require('./store-lock.js');
const { createProviderSessionLinker, codexTitleIndex } = require('./providers/provider-session-link.js');
const { mergeSidebarModel, paneProvider, sleptSince } = require('../shared/sidebar-model.cjs');
const { readSessionNames, setSessionName: saveSessionName, applySessionNames } = require('./session-names.js');
const { watchPath: watchSessionNames } = require('./watch-path.js');
const { basename: fileBasename, dirname: fileDirname } = require('node:path');
const { parseLocalDateTime } = require('../shared/date-roll.cjs');
const { freshWorking } = require('../shared/claude-turn-state.cjs');
const { awaitsWork, neverEnds } = require('../shared/session-run-state.cjs');
const { createDelegationIndex, buildDelegationGroups, ageDelegationGroups, delegationSummaries, readDelegationLinks, mergeDelegationLinks } = require('./providers/delegations.js');
const { createSingleFlight } = require('./single-flight.js');
const { createSidebarPublisher } = require('../shared/sidebar-sync.cjs');
const { isSubSession, subSessionReadOnly, interactiveAgentArgv, listSubSessions } = require('../shared/sub-sessions.cjs');
const path = require('node:path');
const { watchPath } = require('./watch-path.js');

// The home map the rail renders from, with launch-known accounts filled in
// where the index has nothing to say yet. Returns the SAME object when there is
// nothing to add, so an idle publish allocates nothing.
function withLaunchedHomes(homes, launched) {
  if (!launched || launched.size === 0) return homes;
  let merged = null;
  for (const [id, home] of launched) {
    // A key the index HAS answers for itself, including a deliberate null: the
    // index looked and found no home, which is a fact, not a gap.
    if (!home || Object.hasOwn(homes, id)) continue;
    merged = merged || { ...homes };
    merged[id] = home;
  }
  return merged || homes;
}

function extractLiveState(snapshot) {
  const snap = snapshot?.snapshot || snapshot || {};
  return {
    workspaces: snap.workspaces || [],
    panes: (snap.panes || []).filter((pane) => pane.agent_session || pane.agent),
  };
}

function applyPaneEvent(state, event) {
  const kind = event?.event;
  const data = event?.data || {};
  if (!kind?.startsWith('pane.')) return state;

  const panes = [...state.panes];
  const workspaces = [...state.workspaces];

  if (kind === 'pane.created' || kind === 'pane.updated') {
    const pane = data.pane;
    if (!pane) return state;
    const idx = panes.findIndex((p) => p.pane_id === pane.pane_id);
    if (idx >= 0) {
      // Preserve agent facts learned from pane.agent_detected: pane.updated
      // records do not always carry them. EXPLICIT nulls are the agent
      // exiting (the CLI crashed or quit back to the shell) and must clear
      // the facts: keeping them left a crashed session green for 90 minutes
      // and routed its next send into bash (live-caught 2026-07-22).
      const merged = { ...panes[idx], ...pane };
      if (!merged.agent && !merged.agent_session) {
        return { workspaces, panes: panes.filter((p) => p.pane_id !== pane.pane_id) };
      }
      panes[idx] = merged;
    } else if (pane.agent_session || pane.agent) {
      // Same filter as the snapshot path: plain shell panes are not sessions
      // and must not light a project live.
      panes.push(pane);
    }
    return { workspaces, panes };
  }

  if (kind === 'pane.agent_detected') {
    // A claude (or other agent) appeared in an existing pane. The event body
    // carries agent + pane_id but no pane record (verified live 2026-07-17).
    const paneId = data.pane_id;
    if (!paneId) return state;
    const idx = panes.findIndex((p) => p.pane_id === paneId);
    if (idx >= 0) panes[idx] = { ...panes[idx], agent: data.agent || panes[idx].agent };
    else panes.push({ pane_id: paneId, workspace_id: data.workspace_id, agent: data.agent });
    return { workspaces, panes };
  }

  if (kind === 'pane.agent_status_changed') {
    const paneId = data.pane_id;
    const agentStatus = data.agent_status;
    if (!paneId || !agentStatus) return state;
    const idx = panes.findIndex((p) => p.pane_id === paneId);
    if (idx < 0) return state;
    if (agentStatus === 'unknown') {
      // 'unknown' means no foreground agent owns this pane: the CLI
      // exited or crashed back to the shell. A plain shell pane is not a
      // session (same filter as the snapshot path), so drop it; re-detection
      // re-adds it via pane.agent_detected. Keeping stale agent facts kept a
      // crashed session green for 90 minutes and routed its next send into
      // bash (live-caught 2026-07-22).
      return { workspaces, panes: panes.filter((p) => p.pane_id !== paneId) };
    }
    if (panes[idx].agent_status === agentStatus) return state;
    panes[idx] = { ...panes[idx], agent_status: agentStatus };
    return { workspaces, panes };
  }

  if (kind === 'pane.active') {
    const idx = panes.findIndex((p) => p.pane_id === data.pane_id);
    if (idx < 0) return state;
    panes[idx] = { ...panes[idx], last_activity_at: data.last_activity_at };
    return { workspaces, panes };
  }

  if (kind === 'pane.closed') {
    const paneId = data.pane_id || data.pane?.pane_id;
    return { workspaces, panes: panes.filter((p) => p.pane_id !== paneId) };
  }

  return state;
}

function applyWorkspaceEvent(state, event) {
  const kind = event?.event;
  const data = event?.data || {};
  if (!kind?.startsWith('workspace.')) return state;

  const panes = [...state.panes];
  const workspaces = [...state.workspaces];

  if (kind === 'workspace.closed') {
    const workspaceId = data.workspace_id || data.workspace?.workspace_id;
    return {
      workspaces: workspaces.filter((w) => w.workspace_id !== workspaceId),
      panes: panes.filter((p) => p.workspace_id !== workspaceId),
    };
  }

  if (kind === 'workspace.created') {
    const workspace = data.workspace;
    if (!workspace) return state;
    if (!workspaces.some((w) => w.workspace_id === workspace.workspace_id)) {
      workspaces.push(workspace);
    }
    return { workspaces, panes };
  }

  if (kind === 'workspace.updated') {
    const workspace = data.workspace;
    if (!workspace) return state;
    const idx = workspaces.findIndex((w) => w.workspace_id === workspace.workspace_id);
    if (idx >= 0) workspaces[idx] = workspace;
    else workspaces.push(workspace);
    return { workspaces, panes };
  }

  return state;
}

function createSidebarBridge(options = {}) {
  const history = options.history || createHistoryProvider();
  // Codex/cursor sessions ride their own transcript stores; without these
  // rows the rail was Claude-only and non-Claude windows had no identity.
  const providerHistory = options.providerHistory === undefined ? history.providerHistory || null : options.providerHistory;
  // Every file of every provider was asked for once (CATALOG.md, contract 1).
  const listComplete = () => history.isComplete?.() !== false && providerHistory?.isComplete?.() !== false;
  const makeClient = options.createControlClient || createControlClient;
  const emitter = new EventEmitter();
  const publisher = createSidebarPublisher();
  // Only the phone server holds refreshes. Watches and daemon events still
  // update their inputs. One merge on release replaces every skipped patch.
  let refreshesHeld = false;
  let releasing = false;
  let paneRows = new Map();
  let liveState = { workspaces: [], panes: [] };
  let historySessions = [];
  let historyById = new Map();
  // CUSTOM NAMES (session-names.js): `historySessions` is the last history pass with each
  // named session's title swapped in, and swapped again whenever a name changes.
  const sessionNamesFile = options.sessionNamesFile || null;
  let namesTimer = null;
  let renames = Promise.resolve(); // a quit waits for them
  let sessionNames = readSessionNames(sessionNamesFile);
  let namesUnread = !sessionNames; // held at the start: read again soon, not at the next rename
  sessionNames ||= {};
  let sessionNamesWatcher = null;
  // RAIL PROMOTIONS: a person's standing exception to the sub-session rule.
  // Machine-made sessions (codex </dev/null exec roots, headless Claude, batch workers)
  // leave the rail by the 2026-10-11 rule, and that rule also hid agent threads
  // a person talks to directly (2026-10-31). The file beside config.json
  // names the sessions a person pinned; a pinned row is an ordinary
  // conversation: listed, resumable, writable. The file is the record, so a
  // hand edit or a script works too, and the bridge re-reads it on change.
  const railPromotionsFile = options.railPromotionsFile || null;
  let railPromotions = new Map(); // session id -> { at }
  let railPromotionsWatcher = null; let railPromotionsTimer = null;
  const railPromotionsLock = `${railPromotionsFile}.lock`;
  // Throws for a file that is there and cannot be read: its pins are not gone.
  const readRailPromotions = async (text) => {
    if (!railPromotionsFile) return new Map();
    if (text === undefined) text = await textOf(railPromotionsFile);
    if (text === null) return new Map();
    let parsed;
    try { parsed = JSON.parse(text); } catch (error) {
      throw new Error(`the list of pinned sessions cannot be read and was left as it is (${railPromotionsFile}: ${error.message})`);
    }
    return new Map(Object.entries(parsed?.sessions || {}).filter(([id]) => id).map(([id, entry]) => [id, { at: entry?.at || null }]));
  };
  const stampRailPromotions = () => {
    for (const row of historySessions) row.railPromoted = railPromotions.has(row.id);
  };
  // `was` is the text this change was made from; a file changed by then is read again (store-lock.js).
  const writeRailPromotions = (lock, promotions, was) => {
    const sessions = Object.fromEntries([...promotions].sort(([a], [b]) => a.localeCompare(b)));
    return saveUnderLock(lock, railPromotionsFile, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`, { was });
  };
  // The pin decides whether a session can be written to, so it counts only once
  // it is saved. Changes run one at a time on top of what the FILE holds, under a
  // lock every process takes, because the phone server writes it too.
  let railPromotionChange = Promise.resolve();
  const setRailPromoted = (sessionId, promoted = true) => {
    const id = String(sessionId || '').trim();
    if (!id || /^(pane|live):/.test(id)) return Promise.reject(new Error('a rail promotion needs a real session id'));
    const change = railPromotionChange.then(async () => {
      const withPin = (pins) => {
        if (!promoted) pins.delete(id);
        else if (!pins.has(id)) pins.set(id, { at: new Date().toISOString() });
        return pins;
      };
      let next;
      if (!railPromotionsFile) next = withPin(new Map(railPromotions));
      else {
        const lock = await acquireStoreLock(railPromotionsLock);
        if (!lock) throw new Error('the list of pinned sessions is busy; try again');
        try {
          next = await withFreshDocument(async () => {
            const was = await textOf(railPromotionsFile);
            const pins = withPin(await readRailPromotions(was));
            await writeRailPromotions(lock, pins, was);
            return pins;
          });
        } finally { await lock.release(); }
      }
      railPromotions = next;
      stampRailPromotions();
      publish();
      return { ok: true, sessionId: id, promoted: railPromotions.has(id) };
    });
    railPromotionChange = change.catch(() => {});
    return change;
  };
  // One that would not be read is read again: a pin that was taken off elsewhere is what
  // makes a worker read-only.
  const reloadRailPromotions = async (tries = 0) => {
    let next;
    try { next = await readRailPromotions(); } catch {
      if (closed) return;
      clearTimeout(railPromotionsTimer);
      railPromotionsTimer = setTimeout(() => reloadRailPromotions(tries + 1), Math.min(30_000, 250 * 2 ** tries));
      railPromotionsTimer.unref?.();
      return;
    }
    const before = [...railPromotions.keys()].sort().join('\n');
    railPromotions = next;
    if (before !== [...next.keys()].sort().join('\n')) { stampRailPromotions(); publish(); }
  };
  const watchRailPromotions = () => {
    if (!railPromotionsFile || railPromotionsWatcher) return;
    try {
      railPromotionsWatcher = watchPath(path.dirname(railPromotionsFile), {}, (_event, filename) => {
        if (filename && String(filename) !== path.basename(railPromotionsFile)) return;
        clearTimeout(railPromotionsTimer);
        railPromotionsTimer = setTimeout(() => reloadRailPromotions(), 150);
      });
    } catch { railPromotionsWatcher = null; }
  };
  const delegationIndex = options.delegationIndex === null ? null : options.delegationIndex || createDelegationIndex(options.ownerOptions, { cacheFile: options.delegationScanCacheFile || null });
  let delegationGroups = [];
  // Identity outlives the 48h evidence window. Keep only child -> parent ids,
  // never commands or prompts, in the relocated cache selected by composition.
  let delegationLinks = null; let linksStamp = null;
  let linksUnread = Boolean(options.delegationLinksFile); // whose helper a session is, is not known
  let linksTimer = null; let linksTries = 0;
  // The other Harbor program writes that file too: read again when it is another one.
  const readLinks = async () => {
    if (!options.delegationLinksFile) { delegationLinks ??= {}; return; }
    try {
      const stat = await fsp.stat(options.delegationLinksFile).catch((error) => { if (error?.code === 'ENOENT') return null; throw error; });
      const stamp = stat ? `${stat.size}:${stat.mtimeMs}:${stat.ino}` : '-';
      if (stamp !== linksStamp) {
        delegationLinks = await readDelegationLinks(options.delegationLinksFile);
        linksStamp = stamp;
        const updates = {};
        for (const row of historySessions) {
          const parent = parentOf(row);
          if (seededHistory === historySessions && parent !== row.delegatedBy) updates[row.id] = parent;
          row.delegatedBy = parent;
        }
        seededHistory = historySessions;
        if (Object.keys(updates).length) delegationIndex?.updateLinks?.(updates);
      }
      linksUnread = false;
      clearTimeout(linksTimer);
      linksTimer = null;
    } catch (error) {
      // They may have changed. Read again on a clock of their own: a pass that goes well
      // would set back one it shared.
      linksUnread = true;
      if (!closed && !linksTimer) {
        linksTimer = setTimeout(() => {
          linksTimer = null;
          readLinks().then(() => refreshDelegations()).catch(() => {});
        }, Math.min(60_000, 1000 * 2 ** linksTries));
        linksTimer.unref?.();
        linksTries += 1;
      }
      throw error;
    }
    linksTries = 0;
  };
  // What a session's own files say comes before what Harbor saw. Gemini writes it in its
  // database, Codex in the transcript.
  const parentOf = (row) => row.lineage?.parentThreadId || row.nativeParent
    || (row.provider === 'gemini' && row.headless === false && !row.headlessPending ? null : delegationLinks?.[row.id]) || null;
  let seededHistory = null; let previousEvidenceIds = new Set(); let summaryIds = new Set();
  const sessionId = (p) => typeof p?.agent_session === 'string' ? p.agent_session : p?.agent_session?.value;
  const interactivePanes = new Map();
  // A Codex or Gemini pane names the home it started in; the plan of that home
  // is its row's until the history index answers for the session.
  const samePlace = (folder) => { const full = path.resolve(String(folder)); return process.platform === 'win32' ? full.toLowerCase() : full; };
  const planByHome = new Map((options.profiles || []).filter((profile) => profile?.configHome && (profile.provider === 'codex' || profile.provider === 'gemini'))
    .map((profile) => [`${profile.provider} ${samePlace(profile.configHome)}`, profile.id]));
  const withPanePlan = (pane) => {
    const plan = pane.provider_home ? planByHome.get(`${paneProvider(pane)} ${samePlace(pane.provider_home)}`) : null;
    const status = geminiStatusFor(pane);
    if (status) pane = { ...pane, agent_status: geminiAgentStatus(status) };
    return plan ? { ...pane, profile_id: plan } : pane;
  };
  const withClaudeState = pane => options.liveSessions?.withClaudeState?.(pane) || pane;
  const resolvedPanes = () => (providerLinker ? providerLinker.apply(liveState.panes) : liveState.panes)
    .map(withClaudeState)
    .map((pane) => { const seen = interactivePanes.get(pane.pane_id); return { ...pane, isLiveInteractive: seen?.interactive === true && seen.session === sessionId(pane) }; });
  const liveSessionIds = () => resolvedPanes().map(sessionId).filter(Boolean);
  // The titler asks `isDelegated` of every candidate in one go (about 10,000), and each answer
  // used to resolve all panes again, with a process probe per pane: 390,000 probes a minute, and
  // the main thread, which every keystroke passes through, stood still for 0.6 to 1.1 s a pass
  // (2027-01-02). One stretch of work resolves them once. Nothing is kept past the stretch.
  let panesNow = null;
  const lastPaneOf = (id) => {
    if (panesNow?.from !== liveState.panes) {
      if (!panesNow) queueMicrotask(() => { panesNow = null; });
      panesNow = { from: liveState.panes, byId: new Map(resolvedPanes().map((pane) => [sessionId(pane), pane])) };
    }
    return panesNow.byId.get(id);
  };
  // The next look at the background when no event asks for one first (delegations-worker.js).
  let delegationTimer = null;
  const lookAgain = (ms) => {
    clearTimeout(delegationTimer);
    if (closed || refreshesHeld || !(ms > 0)) return;
    delegationTimer = setTimeout(() => refreshDelegations().catch((error) => emitter.emit('error', error)), ms);
    delegationTimer.unref?.();
  };
  // MAY ANYTHING BE WRITTEN TO THIS SESSION? Harbor opens on what it knew, and a session
  // can have become some agent's while it was closed. So the first action on each session
  // asks its own file (`sure`, a few milliseconds); from then on the watch over the files
  // says when one changes. What stands against a session stands against that one alone: a
  // file that does not answer, a list that is late. Then the program in its pane decides,
  // because one that a person sits at is a person's; and without that nothing is written.
  const bornMs = Date.now();
  let settled = false; // every file was asked for, and the first links are drawn
  let listedOnce = false; // that was so before; what was known then holds until it is asked again
  const checks = new Map(); // session id -> what its file last answered: 'known' | 'absent' | 'unknown'
  const vouched = new Map(); // session id -> the pane whose program a person sits at
  const real = (id) => Boolean(id) && !/^(pane|live):/.test(id);
  const vouchedFor = (id, pane) => Boolean(pane) && vouched.get(id) === pane.pane_id;
  const begunHere = (id, pane) => launchedHomes.has(id) || Date.parse(pane?.created_at || '') > bornMs;
  const unsure = (id, pane) => {
    if (!real(id) || vouchedFor(id, pane)) return false;
    const row = historyById.get(id);
    if (linksUnread || (row ? row.unread : checks.get(id) === 'unknown')) return true;
    // A whole list knows the sessions that are in it. One that is not may have begun since.
    return Boolean(history.look) && !(listedOnce && row) && !checks.has(id) && !begunHere(id, pane);
  };
  // Its file was not asked yet, also when there may be none.
  const unasked = (id, pane) => Boolean(history.look) && !checks.has(id) && !vouchedFor(id, pane);
  const OWN_FIELDS = new Set(['home', 'delegatedBy', 'railPromoted', 'background', 'ownerEvidence', 'delegationSummary']);
  // What a look found stands at once; the next refresh puts it in its place.
  const takeLooked = (answer) => {
    let fresh = false;
    for (const [id, { state, row }] of Object.entries(answer)) {
      checks.set(id, state);
      let held = historyById.get(id);
      if (!row) { if (held && state === 'unknown') held.unread = true; continue; }
      if (state === 'unknown') row.unread = true;
      const [named] = applySessionNames([row], sessionNames);
      if (held) {
        delegationIndex?.replacing?.(held, { ...named, delegatedBy: parentOf(named) });
        for (const key of Object.keys(held)) if (!OWN_FIELDS.has(key) && !Object.hasOwn(named, key)) delete held[key];
        Object.assign(held, named);
      } else {
        held = { ...named, home: homes[id] ?? null };
        historyById.set(id, held);
        historySessions = [...historySessions, held];
      }
      held.delegatedBy = parentOf(held);
      held.railPromoted = railPromotions.has(id);
      fresh = true;
    }
    if (fresh && !closed) publish();
  };
  // Which program a session runs, where that is known: only that one's files are asked.
  const programsOf = (ids) => {
    const panes = new Map(resolvedPanes().map((pane) => [sessionId(pane), pane]));
    const programs = {};
    for (const id of ids) {
      const [pane, row] = [panes.get(id), historyById.get(id)];
      const program = (pane?.provider || pane?.agent) ? paneProvider(pane) : row && (row.provider || 'claude');
      if (program) programs[id] = program;
    }
    return programs;
  };
  const looking = new Map(); // what was asked -> its answer on the way
  // True: every one of them was answered for. False: the lists did not answer.
  const lookAt = (ids, how) => {
    const key = `${ids.join()} ${Boolean(how)}`;
    if (looking.has(key)) return looking.get(key);
    const cwds = Object.fromEntries(resolvedPanes().filter((pane) => ids.includes(sessionId(pane))).map((pane) => [sessionId(pane), pane.cwd || null]));
    const programs = programsOf(ids);
    const asked = Promise.resolve().then(() => history.look(ids, cwds, { ...how, programs })).then((answer) => { takeLooked(answer); return true; }).catch((error) => {
      if (!closed) emitter.emit('error', error);
      return false;
    }).finally(() => looking.delete(key));
    looking.set(key, asked);
    return asked;
  };
  const atMost = (promise, ms) => {
    let timer = null;
    return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer));
  };
  // Those that run now are looked at before the others, and before the window opens.
  const lookAtLive = async () => {
    if (settled || !history.look) return;
    const ids = [...new Set([...liveSessionIds(), ...Object.keys(dormantSessions || {}), ...railPromotions.keys()])];
    const programs = programsOf(ids);
    // Each program's by themselves: a slow store holds up only its own.
    const groups = [...new Set(ids.map((id) => programs[id]))].map((program) => ids.filter((id) => programs[id] === program));
    await atMost(Promise.all(groups.map((group) => lookAt(group, { far: false }))), 1500);
  };
  // A pane that has another conversation since (a /clear), which no list has yet: asked once
  // by itself, so that its questions show before somebody writes to it.
  const lookedNew = new Set();
  const lookAtNew = () => {
    if (!settled || !history.look) return;
    const ids = resolvedPanes().filter((pane) => real(sessionId(pane)) && !historyById.has(sessionId(pane)) && !checks.has(sessionId(pane)) && !begunHere(sessionId(pane), pane))
      .map(sessionId).filter((id) => !lookedNew.has(id));
    for (const id of ids) { lookedNew.add(id); lookAt([id], { far: false }); }
  };
  // The program in the pane, by its own command line. Unknown is no.
  const somebodySitsAt = async (id, pane) => {
    if (!pane) return false;
    const provider = pane.agent || historyById.get(id)?.provider || 'claude';
    const result = daemonClient?.processInfo ? await atMost(daemonClient.processInfo(pane.pane_id), 1500).catch(() => null) : null;
    const lines = ((result?.process_info || result || {}).foreground_processes || []).map((proc) => proc.argv);
    // What the pane was opened with, when nobody says what runs in it now.
    return [...lines, ...(result ? [] : [pane.argv])].map((argv) => interactiveAgentArgv(provider, argv)).find((value) => value !== null) === true;
  };
  // Before an action, with whatever names the session or its pane. False: it could not be
  // found out in five seconds. Who comes while another waits for the same answer waits with
  // it, so that two messages are not swapped.
  const waitingFor = new Map();
  const sure = (target) => {
    const [asked, paneId] = [target?.sessionId || target?.id || '', target?.paneId || target?.pane?.paneId || ''];
    const key = paneId || resolvedPanes().filter((pane) => sessionId(pane) === asked).at(-1)?.pane_id || asked;
    if (waitingFor.has(key)) return waitingFor.get(key);
    const answer = findOut(target).finally(() => waitingFor.delete(key));
    waitingFor.set(key, answer);
    return answer;
  };
  const findOut = async (target) => {
    const paneId = target?.paneId || target?.pane?.paneId || null;
    const asked = target?.sessionId || target?.id || null;
    const named = () => {
      const panes = resolvedPanes();
      const found = new Map([[asked, panes.filter((pane) => sessionId(pane) === asked).at(-1)]]);
      const pane = paneId && panes.find((item) => item.pane_id === paneId);
      if (pane) found.set(sessionId(pane), pane);
      return [...found].filter(([id]) => real(id));
    };
    const open = (now) => now.filter(([id, pane]) => unsure(id, pane) || unasked(id, pane)).map(([id]) => id);
    let now = named();
    // The pane spoke for it so far; its file is asked again without making anybody wait.
    const spoken = now.filter(([id, pane]) => vouchedFor(id, pane) && !['known', 'absent'].includes(checks.get(id))).map(([id]) => id);
    if (spoken.length && history.look) lookAt(spoken);
    let ids = open(now);
    if (!ids.length) return !closed;
    const end = Date.now() + (options.sureMs ?? 5000);
    for (let failed = 0; ids.length; now = named(), ids = open(now)) {
      const left = end - Date.now();
      if (closed) return false;
      if (left <= 0) break;
      if (linksUnread) await atMost(readLinks().catch(() => {}), left);
      const answered = history.look ? await atMost(lookAt(ids), left) : true;
      if (answered === false) failed += 1;
      now = named();
      // What no file says, the program in the pane does, and at once.
      for (const [id, pane] of now) if (unsure(id, pane) && await somebodySitsAt(id, pane)) vouched.set(id, pane.pane_id);
      if (answered === undefined || failed > 1) break; // it takes too long, or the lists are down
      if (open(now).length) await new Promise((resolve) => { setTimeout(resolve, Math.min(250, Math.max(0, end - Date.now()))); });
    }
    for (const [id, pane] of named()) {
      if (unsure(id, pane)) return false;
      if (!checks.has(id) && settled && historyById.has(id)) checks.set(id, 'known'); // by the list, which is whole
    }
    return true;
  };
  const refreshDelegations = createSingleFlight(async () => {
    if (closed || refreshesHeld) return;
    // Another thread, or another file under it, has begun its look at everything: what was
    // found out before may have changed while nobody watched.
    // The next action asks each session again. A message already waiting for its turn goes
    // by what was known when it was sent, and those that run are asked now.
    if (settled && !listComplete()) { settled = false; checks.clear(); lookAtLive(); }
    if (!delegationIndex) { settled = listComplete(); listedOnce ||= settled; return; }
    // Links that cannot be read are unknown, not none, and must not hold up the rail: this
    // pass goes with what is known, and they are read again soon and before any action.
    try { await readLinks(); } catch (error) {
      if (releasing) throw error;
      emitter.emit('error', error);
    }
    if (refreshesHeld) return;
    delegationLinks ??= {};
    const liveIds = liveSessionIds();
    // Durable exact links must reach the evidence scan on its first pass too.
    if (seededHistory !== historySessions) {
      for (const row of historySessions) row.delegatedBy = parentOf(row);
      seededHistory = historySessions;
    }
    // Links by folder and time are drawn from ALL sessions. One drawn while some are still
    // missing can name the wrong parent, and it is saved for good (CATALOG.md, contract 1).
    if (!listComplete()) return;
    const liveSince = Object.fromEntries(resolvedPanes().filter((pane) => ['gemini', 'codex'].includes(pane.agent) && sessionId(pane)).map(pane => [
      sessionId(pane), pane.gemini_launch_id ? { launchId: pane.gemini_launch_id, since: Date.parse(pane.created_at) || 0 } : Date.parse(pane.created_at) || 0,
    ]));
    const result = await delegationIndex.scan(historySessions, liveIds, liveSince).catch((error) => { settled = true; listedOnce = true; throw error; });
    if (closed || refreshesHeld) return;
    lookAgain(result.nextMs);
    const built = result.built || buildDelegationGroups(result.parents, result.providers);
    // Partial evidence cannot overturn a saved parent. An unsuccessful print resume
    // or a chat still in its classification grace period says nothing about ownership.
    const updates = Object.fromEntries(Object.entries(built.delegatedBy).filter(([id, parent]) =>
      delegationLinks[id] !== parent && !(result.provisional && delegationLinks[id])));
    if (!result.provisional) for (const dispatch of built.dispatches) {
      const id = dispatch.resumeId;
      if (!id || !delegationLinks[id] || built.delegatedBy[id]) continue;
      if (dispatch.provider === 'gemini' && (!historyById.has(id) || historyById.get(id).headlessPending
        || (!dispatch.conversationId && dispatch.status !== 'completed'))) continue;
      updates[id] = null;
    }
    if (Object.keys(updates).length) {
      try {
        if (options.delegationLinksFile) delegationLinks = await mergeDelegationLinks(options.delegationLinksFile, updates);
        else for (const [id, parent] of Object.entries(updates)) { if (parent) delegationLinks[id] = parent; else delete delegationLinks[id]; }
        delegationIndex.updateLinks?.(updates);
      } catch (error) { emitter.emit('error', error); } // not saved, so the next pass finds the same updates
    }
    const dispatched = new Set(built.dispatches.map((d) => `${d.parentId}:${d.id}`));
    for (const parent of result.parents) for (const task of parent.background.tasks) task.delegated = dispatched.has(`${parent.id}:${task.id}`);
    delegationGroups = built.groups;
    settled = true;
    listedOnce = true;
    const parents = new Map(result.parents.map((p) => [p.id, p]));
    const summaries = delegationSummaries(delegationGroups, Date.now(), liveSessionIds());
    const changedIds = new Set([...previousEvidenceIds, ...parents.keys(), ...Object.keys(updates), ...summaryIds, ...summaries.keys()]);
    previousEvidenceIds = new Set(parents.keys()); summaryIds = new Set(summaries.keys());
    const patches = new Map();
    let membershipChanged = false;
    for (const id of changedIds) {
      const row = historyById.get(id); if (!row) continue;
      const wasSubSession = isSubSession(row);
      const background = parents.get(row.id)?.background;
      row.ownerEvidence = parents.get(row.id)?.ownerEvidence;
      if (background) row.background = { ...background, tasks: undefined, outstanding: (background.outstanding || []).map(({ command, prompt, rounds, ...task }) => (neverEnds({ ...task, command }) ? { ...task, standing: true } : task)) };
      // Only an open Gemini or Codex window has an entry; what a closed one ran died with it.
      else if (row.provider === 'gemini' || row.provider === 'codex') row.background = null;
      row.delegatedBy = parentOf(row);
      membershipChanged ||= wasSubSession !== isSubSession(row);
      patches.set(id, { background: row.background || null, ownerEvidence: row.ownerEvidence || null,
        delegatedBy: row.delegatedBy || null, isSubSession: isSubSession(row), delegationSummary: summaries.get(id) || null });
    }
    // Evidence refreshes may follow an idle event. Reuse the resident rail
    // rows here, rather than rebuilding and diffing the whole history again.
    if (refreshesHeld || releasing) return;
    if (membershipChanged) { publish(); return; }
    const delta = publisher.patchRows(patches);
    if (delta) emitter.emit('update', { ...publisher.getState(), delta });
  });
  // indexerSessionCount keeps its contract: harbor-index.py's CLAUDE session
  // count (the boot spec compares it against `emit --all` directly); provider
  // rows ride historySessions but never inflate it.
  let claudeHistoryCount = 0;
  let homes = {};
  // The account of a session Harbor launched ITSELF, held until the history
  // index learns it independently. A row's home comes from the index, the index
  // is built from transcript files, and a claude session writes no transcript
  // until its first message: the gap is minutes, and it is not blank, because
  // an unknown home resolves to the DEFAULT profile's badge. So a session
  // started on the third plan wore the first plan's letter (2026-08-09, Pat
  // clicked the rail's `S` five times in two minutes because a badge naming the
  // wrong plan and a button that did nothing look exactly alike).
  const launchedHomes = new Map();
  let daemonClient = null;
  let subscription = null;
  let refreshTimer = null;
  let statusPublishTimer = null;
  let closed = false;
  // Which sessions the daemon put to sleep (daemon/dormant-ledger.js), so the
  // rail can tell "Harbor put this to sleep" from "not running" (2026-10-06).
  // Read on connect and then every 15 s: a sleep is decided on the daemon's
  // own sweep, minutes apart, so this is one small request on a slow clock.
  // A daemon that predates the verb stops the polling until the next connect.
  let dormantSessions = {};
  let dormantTimer = null;
  let dormantSupported = true;
  const DORMANT_POLL_MS = 15_000;

  // Agent detection names a codex/cursor pane's agent but not its session, so those
  // windows had no transcript and fell back to the raw terminal. The linker
  // resolves the id from the CLI's own argv and files.
  let lookupCodexTitle = () => null;
  const providerLinker = options.providerSessionLinker === null ? null : (
    options.providerSessionLinker || createProviderSessionLinker({
      profiles: options.profiles,
      contextDir: options.ownerOptions?.contextCacheDir,
      listPanes: () => liveState.panes,
      paneAgentProcess: async (paneId) => {
        if (!daemonClient) return null;
        const res = await daemonClient.processInfo(paneId);
        const procs = (res?.process_info || res || {}).foreground_processes || [];
        // The deepest foreground child is the agent itself (`node …/bin/codex`
        // spawns the real binary); its start is the pane's agent clock.
        const proc = procs[procs.length - 1];
        if (!proc?.pid) return null;
        // On Linux the /proc/<pid> directory is created at fork, so its mtime
        // IS the process start time (checked against `ps -o lstart`).
        const stat = Number.isFinite(proc.startedMs) ? null : await fsp.stat(`/proc/${proc.pid}`).catch(() => null);
        const startedMs = Number.isFinite(proc.startedMs) ? proc.startedMs : stat?.mtimeMs;
        if (!Number.isFinite(startedMs)) return null;
        return {
          pid: proc.pid,
          startedMs,
          cwd: proc.cwd || null,
          argv: proc.argv || [],
        };
      },
      readPaneText: async (paneId) => {
        if (!daemonClient) return '';
        const res = await daemonClient.readPane(paneId, {
          source: 'recent', lines: 120, strip_ansi: true,
        });
        return res?.read?.text || '';
      },
      annotateSessionIdentity: async (paneId, identity) => {
        if (!daemonClient) throw new Error('provider identity annotation unavailable while daemon is disconnected');
        const contextDir = options.ownerOptions?.contextCacheDir;
        const result = await daemonClient.annotateSessionIdentity(paneId, identity);
        if (identity.agent === 'gemini' && contextDir && identity.agentSession) {
          const pane = liveState.panes.find(item => item.pane_id === paneId);
          try { keepPermissionOfPane(identity.agentSession, pane?.argv, { contextDir,
            launchMs: pane?.gemini_launch_ms || Date.parse(pane?.created_at) || 0, launchId: pane?.gemini_launch_id }); }
          catch (error) { emitter.emit('error', error); }
        }
        return result;
      },
      rememberLink: (fact) => providerHistory?.rememberLink(fact),
      lookupSessionMeta: id => providerHistory?.metaFor?.(id) || null,
      lookupRememberedLink: id => providerHistory?.rememberedLinkFor?.(id) || null,
      lookupTitle: (prefix, home) => lookupCodexTitle(prefix, home),
    })
  );

  let paneSet = '';
  const refreshInteractivePanes = async () => {
    const client = daemonClient; if (!client?.processInfo || closed || refreshesHeld) return;
    let changed = false;
    const panes = resolvedPanes();
    for (const pane of panes) {
      if (!isSubSession(historyById.get(sessionId(pane)))) continue;
      const old = interactivePanes.get(pane.pane_id);
      const session = sessionId(pane);
      const same = old?.session === session; // another conversation in the pane is another process
      if (same && (old.pending || Date.now() - old.at < 15_000)) continue;
      const entry = { ...(same ? old : null), session, at: Date.now(), pending: true }; interactivePanes.set(pane.pane_id, entry);
      try {
        const result = await client.processInfo(pane.pane_id);
        if (closed || client !== daemonClient || interactivePanes.get(pane.pane_id) !== entry) continue;
        const processes = (result?.process_info || result || {}).foreground_processes || [];
        const provider = pane.agent || historyById.get(sessionId(pane))?.provider || 'claude';
        // Tools and MCP servers can be below the agent in this chain. The
        // first matching agent owns the pane, not its newest tool child.
        const mode = processes.map((proc) => interactiveAgentArgv(provider, proc.argv)).find((value) => value !== null);
        const interactive = mode === true;
        changed ||= Boolean(old?.interactive) !== interactive;
        entry.interactive = interactive;
      } catch {
        changed ||= Boolean(entry.interactive);
        entry.interactive = false;
      }
      finally { entry.pending = false; }
    }
    if (changed && !closed) publish();
  };
  // The pane here a live Claude process runs in. By its process too: a Claude pane
  // keeps the id it was launched with after a /clear, while the process, and its
  // status file, move on to a new session.
  const paneOfLive = (entry) => liveState.panes.find((pane) => sessionId(pane) === entry.sessionId
    || pane.pid === entry.pid || entry.held?.includes(sessionId(pane))) || null;
  // A session with no pane here that the CLI itself lists as running. Only one a
  // person sits at: a headless run is its launcher's, not a row's, to speak for.
  const outsideStatus = (id) => {
    const entry = options.liveSessions?.get(id);
    return entry?.entrypoint === 'cli' && !paneOfLive(entry) ? { status: entry.status, waitingFor: entry.waitingFor } : null;
  };
  // A Gemini window's request, by the record of its status line (gemini-waits.js). One an earlier launch left says nothing.
  const geminiPane = (id) => resolvedPanes().find((pane) => pane.agent === 'gemini' && !pane.exited && sessionId(pane) === id) || null;
  const geminiStatusFor = pane => {
    if (!pane || pane.agent !== 'gemini' || pane.exited) return null;
    const status = options.geminiWaits?.get(sessionId(pane));
    if (!status || (pane.gemini_launch_id ? status.launchId !== pane.gemini_launch_id : status.atMs < Date.parse(pane.created_at || ''))) return null;
    return status;
  };
  const geminiPaneStatus = id => options.geminiWaits?.get(id) ? geminiStatusFor(geminiPane(id)) : null;
  const geminiWaitsHere = id => Boolean(geminiPaneStatus(id)?.waits);
  const waitsHere = (id) => {
    if (geminiWaitsHere(id)) return true;
    if (linePanes.has(id)) return linePanes.get(id).agent_status === 'blocked';
    const entry = options.liveSessions?.get(id);
    return entry?.entrypoint === 'cli' && entry.status === 'blocked' && Boolean(paneOfLive(entry));
  };
  let linePanes = new Map();
  const trackLines = panes => {
    linePanes = new Map(panes.filter(p => p.claudeLine).map(p => [sessionId(p), p]));
  };
  const outsideChanged = (ids) => {
    if (closed || refreshesHeld || releasing) return;
    const panes = resolvedPanes();
    const live = new Set(panes.map(sessionId).filter(Boolean));
    const previous = linePanes;
    trackLines(panes);
    // A change in ownership needs the model's ordinary merge. A state
    // change touches only that one row, including before its first prompt.
    if (ids.some(id => (previous.has(id) && !linePanes.has(id)) ||
      (linePanes.has(id) && paneRows.get(linePanes.get(id).pane_id) !== id))) return publish();
    const patches = new Map();
    for (const id of ids) {
      const status = live.has(id) && geminiPaneStatus(id);
      const line = linePanes.get(id);
      if (line) {
        pendingStatuses.delete(id);
        patches.set(id, { waits: line.agent_status === 'blocked', agentStatus: line.agent_status, claudeLine: true, claudeLineAt: line.claudeLineAt });
      } else if (status) patches.set(id, { waits: status.waits, agentStatus: geminiAgentStatus(status) });
      else if (historyById.has(id)) patches.set(id, live.has(id) ? { waits: waitsHere(id) } : { outside: outsideStatus(id) });
    }
    const delta = publisher.patchRows(patches);
    if (delta) emitter.emit('update', { ...publisher.getState(), delta });
  };
  const publish = () => {
    if (closed || refreshesHeld || releasing) return;
    const ids = new Set(liveState.panes.map((p) => p.pane_id));
    for (const id of interactivePanes.keys()) if (!ids.has(id)) interactivePanes.delete(id);
    for (const [id, paneId] of vouched) if (!ids.has(paneId)) vouched.delete(id);
    const nextPaneSet = JSON.stringify([...ids].sort());
    if (nextPaneSet !== paneSet) { paneSet = nextPaneSet; emitter.emit('panes-changed'); }
    refreshInteractivePanes();
    lookAtNew();
    // The header agents chip is aged on every publish, the overview's rule:
    // shown while a group is active or recently done, gone after.
    const summaries = delegationSummaries(delegationGroups, Date.now(), liveSessionIds());
    summaryIds = new Set(summaries.keys());
    for (const row of historySessions) row.delegationSummary = summaries.get(row.id) || null;
    const livePanes = resolvedPanes();
    trackLines(livePanes);
    const liveIds = new Set(livePanes.map((p) => typeof p.agent_session === 'string' ? p.agent_session : p.agent_session?.value));
    const railHistory = historySessions.filter((row) => !isSubSession(row) || liveIds.has(row.id));
    const model = mergeSidebarModel({
      historySessions: railHistory,
      // The daemon does not name a codex/cursor session; the linker fills the id in
      // from the CLI's own files so those panes merge with their history row
      // instead of floating as anonymous live: entries.
      livePanes: livePanes.map(withPanePlan),
      workspaces: liveState.workspaces,
      // FILL only, the same contract the window's launch facts follow: the
      // index is a real fact about a session on disk and outranks the argv,
      // because a session can be moved or reconfigured after it starts.
      homes: withLaunchedHomes(homes, launchedHomes),
      dormantSessions,
      outsideStatus,
      waitsHere,
    });
    const delta = publisher.publish({
      model,
      historyCount: railHistory.length,
      indexerSessionCount: claudeHistoryCount,
    });
    const previousRows = paneRows;
    paneRows = new Map();
    for (const project of publisher.getState().model.projects) for (const row of project.sessions) {
      if (row.paneId) paneRows.set(row.paneId, row.id);
    }
    // A live Claude can change identity without changing its process.
    // Keep the open window and its draft on that pane. No earlier row
    // means no window transition to announce on initial discovery.
    for (const [id, p] of linePanes) {
      const prior = previousRows.get(p.pane_id);
      if (!prior || prior === id || liveIds.has(prior) || paneRows.get(p.pane_id) !== id) continue;
      emitter.emit('provider-session-linked', {
        provider: 'claude', sessionId: id, previousSessionId: prior,
        paneId: p.pane_id, workspaceId: p.workspace_id, cwd: p.cwd,
      });
    }
    // Deliver a change of name before the row that retires the old one.
    // Otherwise the old window briefly appears to be an outside session.
    if (delta) emitter.emit('update', { ...publisher.getState(), delta });
  };

  // Agent status can chatter during tool transitions. Collapse a same-frame
  // burst into one sidebar render while still forwarding every raw event to
  // the notification driver.
  const pendingStatuses = new Map();
  let statusNeedsMerge = false;
  const scheduleStatusPublish = (event) => {
    if (refreshesHeld || releasing) return;
    const { pane_id: paneId, agent_status: status } = event.data;
    if (status === 'unknown' || !paneRows.has(paneId)) statusNeedsMerge = true;
    else pendingStatuses.set(paneRows.get(paneId), { agentStatus: status });
    if (statusPublishTimer) return;
    statusPublishTimer = setTimeout(() => {
      statusPublishTimer = null;
      if (statusNeedsMerge) publish();
      else {
        const summaries = delegationSummaries(delegationGroups, Date.now(), liveSessionIds());
        for (const id of new Set([...summaryIds, ...summaries.keys()])) pendingStatuses.set(id, { ...pendingStatuses.get(id), delegationSummary: summaries.get(id) || null });
        summaryIds = new Set(summaries.keys());
        const delta = publisher.patchRows(pendingStatuses);
        if (delta) emitter.emit('update', { ...publisher.getState(), delta });
      }
      pendingStatuses.clear();
      statusNeedsMerge = false;
    }, 16);
    statusPublishTimer.unref?.();
  };

  const onPaneAgentStatus = (event) => {
    const previousState = liveState;
    liveState = applyPaneEvent(liveState, event);
    if (linePanes.has(paneRows.get(event.data.pane_id))) return;
    emitter.emit('pane-agent-status', event);
    if (liveState !== previousState) scheduleStatusPublish(event);
  };

  // Where the last refresh spent its time, for the lifecycle log's
  // window-created line (the launch waits on the first refresh).
  let refreshTimings = null;
  let providerRows = [];
  const refreshHistory = createSingleFlight(async () => {
    const periodic = refreshesHeld;
    const count = periodic ? await history.flush?.(false, liveSessionIds()) : 0;
    const refreshStarted = Date.now();
    const [sessions, homeMap] = await Promise.all([
      history.listSessions(),
      history.sessionHomes(periodic || releasing),
    ]);
    const claudeDone = Date.now();
    // A list that would not answer is what it was: a worker missing from it would take
    // messages. It is asked again soon.
    let providersFailed = false;
    if (providerHistory) {
      // Cursor never records its cwd. The folders of the sessions are in the catalog; the
      // ones only a live pane tells of come from here.
      const knownCwds = new Set((liveState.workspaces || []).map((workspace) => workspace?.cwd).filter(Boolean));
      try {
        providerRows = await providerHistory.listSessions({ knownCwds: [...knownCwds], force: periodic || releasing });
      } catch (error) {
        if (periodic || releasing) throw error;
        providersFailed = true;
        emitter.emit('error', error);
      }
    }
    // As both have them at this moment: a look at one session may have come in while the
    // other list was waited for, and is newer than the answer that began before it.
    const claudeRows = (history.currentRows?.() || sessions).map((row) => ({ ...row, home: homeMap[row.id] ?? null }));
    if (providerHistory?.currentRows) providerRows = providerHistory.currentRows();
    historySessions = applySessionNames([...claudeRows, ...providerRows], sessionNames);
    // A title that begins with an id names a session only when all of them are known.
    lookupCodexTitle = providerHistory?.isComplete?.() === false ? () => null : codexTitleIndex(providerRows);
    historyById = new Map(historySessions.map((row) => [row.id, row]));
    stampRailPromotions();
    claudeHistoryCount = claudeRows.length;
    homes = homeMap;
    if (historyRetryTimer) { clearTimeout(historyRetryTimer); historyRetryTimer = null; }
    if (providersFailed) scheduleHistoryRetry(); else historyFailures = 0;
    // Hand each session back to the index the moment it can answer for itself,
    // so the overlay stays the size of the launches still waiting on a first
    // message rather than growing for the life of the process.
    for (const id of launchedHomes.keys()) {
      if (Object.hasOwn(homeMap, id)) launchedHomes.delete(id);
    }
    if (periodic || refreshesHeld) return count;
    if (releasing) {
      if (!listComplete()) throw new Error('The catalog is still rebuilding');
      await providerLinker?.resolveTitlesNow?.();
    }
    const providersDone = Date.now();
    await refreshDelegations();
    refreshTimings = {
      claudeHistoryMs: claudeDone - refreshStarted,
      providerHistoryMs: providersDone - claudeDone,
      backgroundScanMs: Date.now() - providersDone,
    };
    publish();
    if (settled && history.words) {
      // A rollout copied between plans can have two active files. Use
      // the same winner as getSessionMeta, even if its copy is older.
      const copies = new Map();
      if (historyById.size < historySessions.length) {
        for (const row of providerRows) {
          const chosen = historyById.get(row.id)?.path;
          if (chosen && row.path !== chosen) copies.set(row.id, chosen);
        }
      }
      history.words.start(copies);
    }
    emitter.emit('history-refreshed');
    if (!releasing) providerLinker?.resolveTitlesNow?.();
  });

  // A refresh that failed is retried on the bridge's own clock. The fs watcher
  // would trigger one too, but only when a transcript changes; on a quiet
  // machine a failed boot refresh would otherwise leave the rail without its
  // history rows until something happened to be written.
  const historyRetryMs = Array.isArray(options.historyRetryMs) && options.historyRetryMs.length
    ? options.historyRetryMs
    : [5000, 15_000, 30_000];
  let historyRetryTimer = null;
  let historyFailures = 0;
  const scheduleHistoryRetry = () => {
    if (closed || refreshesHeld || historyRetryTimer) return;
    const delay = historyRetryMs[Math.min(historyFailures, historyRetryMs.length - 1)];
    historyFailures += 1;
    historyRetryTimer = setTimeout(() => {
      historyRetryTimer = null;
      refreshHistory().catch((error) => {
        emitter.emit('error', error);
        scheduleHistoryRetry();
      });
    }, delay);
    historyRetryTimer.unref?.();
  };

  const scheduleRefresh = () => {
    if (refreshesHeld || closed) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshHistory().catch((error) => {
        emitter.emit('error', error);
        scheduleHistoryRetry();
      });
    }, 250);
  };

  let reconnectTimer = null;
  let reconnectDelayIdx = 0;
  const RECONNECT_DELAYS = [2000, 5000, 10000, 30000];
  const scheduleReconnect = () => {
    clearTimeout(reconnectTimer);
    const delay = RECONNECT_DELAYS[Math.min(reconnectDelayIdx++, RECONNECT_DELAYS.length - 1)];
    reconnectTimer = setTimeout(async () => {
      if (closed) return;
      try {
        await connectDaemon();
        reconnectDelayIdx = 0;
      } catch {
        scheduleReconnect();
      }
    }, delay);
    reconnectTimer.unref?.();
  };

  const refreshDormant = async () => {
    const client = daemonClient;
    if (closed || !client?.dormantSessions) return;
    let next;
    try {
      next = await client.dormantSessions();
    } catch (error) {
      if (/unsupported verb/.test(String(error?.message))) dormantSupported = false;
      return;
    }
    if (closed || client !== daemonClient) return;
    const fresh = next && typeof next === 'object' ? next : {};
    if (JSON.stringify(fresh) === JSON.stringify(dormantSessions)) return;
    dormantSessions = fresh;
    publish();
  };

  const connectDaemon = async () => {
    subscription?.close?.();
    clearInterval(dormantTimer);
    dormantTimer = null;
    dormantSupported = true;
    interactivePanes.clear();
    daemonClient = makeClient(options.daemonOptions || {});
    try {
      const boot = await daemonClient.bootstrap({
        onResyncError: (e) => emitter.emit('error', e),
        onResync: (freshSnapshot, { discarded }) => {
          if (discarded) console.log('sidebar-bridge: resync after replay settle, discarded', discarded, 'events');
          liveState = extractLiveState({ snapshot: freshSnapshot });
          interactivePanes.clear();
          publish();
        },
        onEvent: (event) => {
          liveState = applyWorkspaceEvent(liveState, event);
          if (event?.event === 'pane.closed') {
            const pane = resolvedPanes().find((item) => item.pane_id === event.data?.pane_id);
            emitter.emit('pane-closed', { paneId: event.data?.pane_id, sessionId: pane ? sessionId(pane) : null });
          }
          if (event?.event === 'pane.agent_status_changed') {
            onPaneAgentStatus(event);
          } else if (event?.event === 'pane.active') {
            // A session with a transcript is aged by that; only a pane without
            // one shows this clock, so only that one is worth a publish.
            liveState = applyPaneEvent(liveState, event);
            const pane = liveState.panes.find((item) => item.pane_id === event.data?.pane_id);
            const known = pane?.agent_session?.value;
            if (!refreshesHeld && pane && !(known && historySessions.some((row) => row.id === known))) publish();
          } else {
            if (event?.event === 'pane.agent_detected' || (event?.event === 'pane.updated' && Object.hasOwn(event.data?.pane || {}, 'agent'))) {
              const changedPane = event.data?.pane_id || event.data?.pane?.pane_id;
              interactivePanes.delete(changedPane);
              for (const [id, paneId] of vouched) if (paneId === changedPane) vouched.delete(id); // another program may be in it
            }
            liveState = applyPaneEvent(liveState, event);
            if (event?.event === 'pane.created' || event?.event === 'pane.updated') providerLinker?.resolveTitlesNow?.();
            publish();
          }
        },
      });
      subscription = boot.subscription;
      subscription.on('error', (e) => emitter.emit('error', e));
      subscription.on('close', () => { if (!closed) scheduleReconnect(); });
      liveState = extractLiveState(boot.snapshot);
      // The subscription was seeded with this snapshot, so it reports only
      // what changes after it. Whoever reads its status events (the notifier)
      // needs the same starting point, on a reconnect as much as at boot, or a
      // pane already working when it connected never toasts its finish.
      emitter.emit('daemon-snapshot', boot.snapshot);
      publish();
      providerLinker?.resolveTitlesNow?.();
      {
        dormantTimer = setInterval(() => { if (dormantSupported) refreshDormant(); refreshInteractivePanes(); }, DORMANT_POLL_MS);
        dormantTimer.unref?.();
        refreshDormant();
      }
    } catch (error) {
      emitter.emit('daemon-error', error);
      publish();
      throw error;
    }
  };

  const reapplySessionNames = (names) => {
    sessionNames = names;
    historySessions = applySessionNames(historySessions, sessionNames);
    historyById = new Map(historySessions.map((row) => [row.id, row]));
    publish();
  };
  // The app and the phone server each build a rail from the same names file,
  // so each watches it: a rename made in one shows in the other.
  const watchNames = () => {
    if (closed || !sessionNamesFile || sessionNamesWatcher) return;
    const base = fileBasename(sessionNamesFile);
    try {
      const read = (tries = 0) => {
        clearTimeout(namesTimer);
        if (closed) return;
        const next = readSessionNames(sessionNamesFile);
        // Held for a moment: what is on the screen stays, and it is read again.
        if (!next && tries < 6) { namesTimer = setTimeout(read, 250 * 2 ** tries, tries + 1); namesTimer.unref?.(); }
        if (next && JSON.stringify(next) !== JSON.stringify(sessionNames)) reapplySessionNames(next);
      };
      sessionNamesWatcher = watchSessionNames(fileDirname(sessionNamesFile), {}, (_event, filename) => {
        if (!filename || String(filename) === base) read();
      });
      if (namesUnread) { namesUnread = false; namesTimer = setTimeout(read, 250, 1); namesTimer.unref?.(); }
    } catch { sessionNamesWatcher = null; }
  };

  const start = async () => {
    // Pins are a preference: a damaged file costs them, never the start. It is
    // left as it is, and read again when it changes.
    try { railPromotions = await readRailPromotions(); } catch (error) { emitter.emit('error', error); reloadRailPromotions(1); }
    watchRailPromotions();
    history.on('history-changed', scheduleRefresh);
    // A new conversation has its file now, and with it what it is.
    history.on('named', (id) => { if (checks.get(id) === 'absent') checks.delete(id); });
    watchNames();
    if (providerHistory) {
      providerHistory.emitter.on('changed', scheduleRefresh);
      providerHistory.start();
    }
    if (providerLinker) {
      // A newly named session needs its history row too: the rail merges the
      // live pane onto that row, and the window opens its transcript by id.
      providerLinker.emitter.on('link', (link) => {
        emitter.emit('provider-session-linked', link);
        scheduleRefresh();
      });
      providerLinker.emitter.on('changed', publish);
      providerLinker.emitter.on('error', (error) => emitter.emit('error', error));
      providerLinker.emitter.on('restore', link => emitter.emit('provider-session-restored', link));
      options.geminiWaits?.onLaunch?.(() => providerLinker.resolveNow());
      providerLinker.start();
    }
    // Two independent halves, each degrading on its own. A history failure at
    // boot (the index worker losing a cache-file race, 2026-09-04) used to
    // reject start() itself, which rejected the boot chain and exited Harbor
    // with no window: the daemon was fine, every session was alive, and the
    // rail simply never got the chance to say so. History now costs its rows
    // until the retry lands; the daemon connect is never gated on it.
    // Nor is the window: a disk that takes its time costs the rows until they are there.
    await atMost(refreshHistory().catch((error) => {
      emitter.emit('error', error);
      scheduleHistoryRetry();
    }), options.openWithinMs ?? 8000);
    const daemonStarted = Date.now();
    try {
      await connectDaemon();
      await lookAtLive();
    } catch {
      // Degraded boot (daemon absent): history works; reconnect keeps trying.
      scheduleReconnect();
    }
    daemonConnectMs = Date.now() - daemonStarted;
  };
  let daemonConnectMs = null;

  const focusLivePane = async ({ paneId, workspaceId }) => {
    if (!daemonClient || !paneId) throw new Error('pane focus unavailable');
    if (workspaceId) await daemonClient.focusWorkspace(workspaceId);
    return daemonClient.focusPane(paneId);
  };

  // Asked twice, answers with the one closing: the second asker waits for the same saves.
  let closing = null;
  const close = () => (closing ||= shut());
  const shut = () => {
    closed = true;
    sessionNamesWatcher?.close?.();
    sessionNamesWatcher = null;
    clearTimeout(railPromotionsTimer);
    railPromotionsWatcher?.close();
    railPromotionsWatcher = null;
    clearTimeout(refreshTimer);
    clearTimeout(delegationTimer);
    clearTimeout(linksTimer);
    clearTimeout(statusPublishTimer);
    clearTimeout(reconnectTimer);
    clearTimeout(historyRetryTimer);
    historyRetryTimer = null;
    clearInterval(dormantTimer);
    dormantTimer = null;
    history.removeAllListeners('history-changed');
    history.removeAllListeners('named');
    clearTimeout(namesTimer);
    const saves = [renames, railPromotionChange, history.close?.()];
    providerHistory?.emitter.removeAllListeners('changed');
    saves.push(providerHistory?.close());
    saves.push(delegationIndex?.close());
    providerLinker?.emitter.removeAllListeners();
    saves.push(providerLinker?.close());
    subscription?.close?.();
    subscription = null;
    daemonClient = null;
    // Settles when what the lists held is on the disk; each part bounds its own wait.
    return Promise.allSettled(saves);
  };

  return {
    emitter,
    start,
    refreshHistory,
    holdRefreshes() {
      refreshesHeld = true;
      clearTimeout(refreshTimer);
      clearTimeout(historyRetryTimer);
      historyRetryTimer = null;
      clearTimeout(delegationTimer);
      clearTimeout(statusPublishTimer);
      statusPublishTimer = null;
      statusNeedsMerge = false;
      pendingStatuses.clear();
      history.hold?.();
    },
    async releaseRefreshes() {
      const count = await history.flush?.(true, liveSessionIds());
      if (closed) return;
      refreshesHeld = false;
      releasing = true;
      // An earlier negative lookup or foreground check cannot authorize
      // the first action after a gap in reporting.
      checks.clear();
      vouched.clear();
      interactivePanes.clear();
      try {
        await refreshHistory();
        await refreshInteractivePanes();
      } finally { releasing = false; }
      publish();
      return count;
    },
    startTimings: () => ({ ...refreshTimings, daemonConnectMs }),
    refreshDelegations,
    listDelegations: () => ageDelegationGroups(delegationGroups, Date.now(), liveSessionIds()),
    listSubSessions: (request) => {
      const live = new Map();
      for (const pane of resolvedPanes()) live.set(sessionId(pane), pane);
      return listSubSessions(historySessions.map((row) => ({ ...row, isLive: live.has(row.id), agentStatus: live.get(row.id)?.agent_status,
        dormant: !live.has(row.id) && sleptSince(dormantSessions[row.id], parseLocalDateTime(row.lastActive)?.getTime() || 0),
      })), request);
    },
    // A pick can arrive between a watch report and the next merged list,
    // including during the first walk. Look up only the named conversation.
    // A short lookup that found nothing cannot authorize an action.
    async lookupSession(id) {
      if (history.look && !historyById.has(id) && /^[a-f0-9-]{36}$/i.test(id)) {
        const answer = await history.look([id], {}, { far: false });
        if (answer[id]?.state === 'known') takeLooked(answer);
      }
      return this.getSession(id);
    },
    getSession: (id) => {
      const row = historyById.get(id);
      if (!row) return null;
      const panes = resolvedPanes();
      return mergeSidebarModel({ historySessions: [row], homes, workspaces: liveState.workspaces, dormantSessions,
        livePanes: panes.filter((p) => (typeof p.agent_session === 'string' ? p.agent_session : p.agent_session?.value) === id),
      }).projects.flatMap((p) => p.sessions).find((s) => s.id === id) || null;
    },
    getHistoryRows: () => historySessions,
    // A person's own name for a session; an empty title removes it.
    setSessionName: (sessionId, title) => {
      const rename = async () => {
        try {
          const { names, title: saved } = await saveSessionName(sessionNamesFile, sessionId, title);
          watchNames();
          reapplySessionNames(names);
          return { ok: true, title: saved };
        } catch (error) {
          return { ok: false, reason: String(error?.message || error) };
        }
      };
      const done = rename();
      renames = Promise.all([renames, done]);
      return done;
    },
    setRailPromoted,
    railPromoted: (id) => railPromotions.has(id),
    // Search is another projection of the session list. Join just this
    // page to the actual rows, including conversations outside the rail.
    async searchMessages({ query, before } = {}) {
      if (!history.words || typeof query !== 'string') return { ok: false, rows: [] };
      const result = await history.words.search(query, before);
      const rows = [];
      for (const hit of result.rows || []) {
        const row = historyById.get(hit.sessionId);
        if (!row || (row.provider || 'claude') !== hit.provider) continue;
        rows.push({ ...hit, worker: isSubSession(row), project: row.project, title: row.title || row.firstPrompt || '' });
      }
      // The other client can already have indexed a conversation
      // while this client's first list is still on its way.
      const merging = !settled && rows.length < (result.rows?.length || 0);
      return { ...result, rows, merging };
    },
    messageLocation: (id, hit) => Number.isSafeInteger(hit?.id) && typeof hit.match === 'string' && historyById.has(id)
      ? history.words?.locate(id, hit) : null,
    getSessionLabel: (id) => {
      const row = historyById.get(id);
      return row ? { title: row.title, project: row.project } : null;
    },
    // Asked before every action on a session (index.js, server/compose.js), and `settled`
    // by whoever needs to know of all of them who is somebody's helper.
    sure,
    settled: () => settled,
    isDelegatedPane: (paneId) => {
      const pane = resolvedPanes().find((p) => p.pane_id === paneId);
      const id = typeof pane?.agent_session === 'string' ? pane.agent_session : pane?.agent_session?.value;
      return unsure(id, pane) || subSessionReadOnly({ ...historyById.get(id), isLive: Boolean(pane), isLiveInteractive: pane?.isLiveInteractive });
    },
    isDelegated: (id) => {
      const pane = lastPaneOf(id);
      return unsure(id, pane) || subSessionReadOnly({ ...historyById.get(id), isLive: Boolean(pane), isLiveInteractive: pane?.isLiveInteractive });
    },
    notificationState: (paneId) => {
      const pane = resolvedPanes().find((p) => p.pane_id === paneId);
      if (!pane) return { alive: false };
      const id = typeof pane.agent_session === 'string' ? pane.agent_session : pane.agent_session?.value;
      const row = historyById.get(id);
      const readOnly = subSessionReadOnly({ ...row, isLive: true, isLiveInteractive: pane.isLiveInteractive });
      const status = geminiStatusFor(pane);
      return { alive: true, sessionId: id || null, title: row?.title || null, delegatedBy: readOnly ? (row?.delegatedBy || 'sub-session') : null, working: status ? Boolean(status.working) : pane.agent_status === 'working' || freshWorking(row?.background),
        background: awaitsWork(row?.background) };
    },
    // Called by the launch flow with the profile it actually passed to the CLI
    // as `--home`. Publishing immediately is the point: the rail row for the new
    // pane arrives from the daemon within seconds, long before any transcript.
    noteLaunchedHome: (sessionId, profileId) => {
      if (!sessionId || !profileId) return;
      // A provisional id is a PANE, not a session, and the home map is keyed by
      // session id, so such an entry could never match a row and would never be
      // pruned either (the prune asks whether the index has learned the id).
      // The real id arrives on the same launch's second event.
      if (/^(pane|live):/.test(sessionId)) return;
      launchedHomes.set(sessionId, profileId);
      publish();
    },
    // The profile a pane was launched with, until the index learns the session.
    getLaunchedHome: (sessionId) => launchedHomes.get(sessionId) || null,
    onPaneAgentStatus,
    focusLivePane,
    close,
    // Claude ids resolve through the indexer; codex/cursor ids through the
    // provider scan (path + provider, so transcript open needs no hints).
    getSessionMeta: async (id) => {
      const indexed = historyById.get(id);
      // The bulk index refresh already has these facts. Orch summary polls
      // and send lookups must not enqueue one worker RPC per historical row.
      if (indexed?.meta) return { ...indexed.meta, home: indexed.home ?? null };
      const providerMeta = providerHistory?.metaFor(id);
      if (providerMeta) return providerMeta;
      try {
        return await history.sessionMeta(id);
      } catch (error) {
        const providerMeta = providerHistory?.metaFor(id);
        if (providerMeta) return providerMeta;
        throw error;
      }
    },
    outsideChanged,
    // What the CLI says of the sessions that run in a pane here, as the pane
    // events the notifier reads. The rail takes only "it waits" (waitsHere): a
    // window's own transcript says more about the rest.
    paneStatuses: (ids) => ids.flatMap((id) => {
      const gemini = geminiPane(id);
      // Nothing else tells the notifier what a Gemini pane does, and it speaks up only for one it has seen at work.
      if (gemini) {
        const status = geminiStatusFor(gemini);
        if (!status) return [];
        const said = { pane_id: gemini.pane_id, workspace_id: gemini.workspace_id, sessionId: id };
        if (status.idle && !status.waits) return [{ ...said, agent_status: 'idle', waiting_for: null }];
        return [{ ...said, agent_status: 'working', waiting_for: null }, ...(status.waits ? [{ ...said, agent_status: 'blocked', waiting_for: 'permission prompt' }] : [])];
      }
      const line = linePanes.get(id);
      if (line) return [{ pane_id: line.pane_id, workspace_id: line.workspace_id, sessionId: id,
        agent_status: line.agent_status, waiting_for: line.waiting_for, claudeLineAt: line.claudeLineAt }];
      const entry = options.liveSessions?.get(id);
      const pane = entry?.entrypoint === 'cli' ? paneOfLive(entry) : null;
      return pane ? [{ pane_id: pane.pane_id, workspace_id: pane.workspace_id, agent_status: entry.status, waiting_for: entry.waitingFor }] : [];
    }),
    // When the live pane that holds this Codex session was started, or null.
    codexPaneSince: (id) => {
      const pane = resolvedPanes().find((p) => p.agent === 'codex' && sessionId(p) === id);
      const since = Date.parse(pane?.created_at || '');
      return Number.isFinite(since) ? since : null;
    },
    codexLogs: () => providerHistory?.codexLogs?.() ?? null,
    geminiLogs: () => providerHistory?.geminiLogs?.() ?? null,
    // Since when agy's own status line has called this open window idle, or null.
    geminiPaneStatus,
    geminiIdleSince: (id) => {
      const seen = geminiPaneStatus(id);
      return seen?.idle ? seen.atMs : null;
    },
    // The Claude index never holds another provider's id and answered "not in
    // index yet" for every Codex worker; those are read from their own log.
    getSessionPreview: (id) => {
      const meta = providerHistory?.metaFor(id);
      return meta?.path ? buildProviderPreview({ id, meta, row: historyById.get(id) || null }) : history.sessionPreview(id);
    },
    // A send is the moment a codex pane's first prompt hits disk; resolving
    // right then names the session in seconds instead of at the next tick.
    resolveProviderSessions: () => providerLinker?.resolveNow() ?? false,
    // Is a Gemini window open whose conversation is not known yet? Then it is looked for now (ask-inbox.js).
    awaitsGeminiLink() {
      if (!resolvedPanes().some((pane) => pane.agent === 'gemini' && !pane.exited && !sessionId(pane))) return false;
      providerLinker?.resolveNow()?.catch?.(() => {});
      return true;
    },
    recheckProviderTitle: paneId => providerLinker?.recheckTitle?.(paneId) ?? false,
    providerSessionForPane: (paneId) => providerLinker?.get(paneId) ?? null,
    getLivePaneIds: () => liveState.panes.map((pane) => pane.pane_id),
    // The team chart (providers/team.js): live agent panes with the linker's
    // session ids applied, and the daemon's resident process verbs
    // (proc-find / proc-tree / proc-info), asked through THIS client's socket.
    getLivePanes: () => resolvedPanes(),
    daemonRequest: (verb, params) => {
      if (!daemonClient?.request) return Promise.reject(new Error('daemon not connected'));
      return daemonClient.request(verb, params);
    },
    getHistoryRow: (id) => historyById.get(id),
    getState: () => publisher.getState(),
  };
}

// For a session whose file would not say what it is.
const STILL_READING = 'Harbor could not read this session just now, so nothing was sent. Try again in a moment';

module.exports = {
  STILL_READING,
  createSidebarBridge,
  withLaunchedHomes,
  extractLiveState,
  applyPaneEvent,
  applyWorkspaceEvent,
};
