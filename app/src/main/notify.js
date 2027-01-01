'use strict';

// Notification driver for R8: fires an Electron notification when a pane transitions from
// working to idle/done/blocked AND is not the focused pane (window unfocused
// counts as all panes unfocused).  Multiple completions within COALESCE_MS are
// batched into one summary toast.
//
// Part of Harbor (see README.md).

const COALESCE_MS = 5000;
const NOTIFY_STATUSES = new Set(['idle', 'done', 'blocked']);
const WORKING = 'working';

function createNotifier(opts = {}) {
  // Injected by caller (or defaults from the module).
  const getFocusedPaneId = opts.getFocusedPaneId || (() => null);
  const isWindowFocused = opts.isWindowFocused || (() => false);
  const getWorkspaceLabel = opts.getWorkspaceLabel || (() => '');
  const notify = opts.notify || (() => {
    throw new Error('notification capability unavailable');
  });
  const setBadgeCount = opts.setBadgeCount || (() => {});
  const getPaneState = opts.getPaneState || (() => null);
  // Notifications off, or this window muted: no toast and no badge for it. Asked
  // when something happens AND when its toast is due, so switching off in between
  // counts and switching on never replays what was skipped.
  const isSuppressed = opts.isSuppressed || (() => false);
  const deferred = new Map();
  // Work still running holds a finish back. A prompt waits on the user now, so
  // only a machine-made session's prompt is held: it is not the user's to answer.
  const held = (paneId, status) => {
    const state = getPaneState(paneId);
    return state?.delegatedBy || (status !== 'blocked' && (state?.background || state?.working));
  };

  // pane_id -> last known agent_status
  const prevStatus = new Map();
  const conversations = new Map();
  // Pending entries for the current coalesce window
  let pending = [];
  let coalesceTimer = null;
  // Panes with a completion the user has not yet seen. A Set keeps the badge
  // aligned with agents/sessions rather than repeated completion events.
  const unacknowledgedPanes = new Set();
  // Panes with a question Harbor itself holds (onAsksChanged).
  const asking = new Set();

  function updateBadge() {
    setBadgeCount(unacknowledgedPanes.size);
  }

  // Told only while the pane is still there, and still on the conversation the
  // entry was about. A pane that only now learned its id is the same one.
  const gone = (entry) => {
    const state = getPaneState(entry.paneId);
    return state?.alive === false || Boolean(entry.sessionId && state?.sessionId && state.sessionId !== entry.sessionId);
  };
  const sessionOf = (paneId) => getPaneState(paneId)?.sessionId || null;

  function acknowledgePane(paneId) {
    if (!unacknowledgedPanes.delete(paneId)) return;
    updateBadge();
  }

  function acknowledgeAll() {
    if (!unacknowledgedPanes.size) return;
    unacknowledgedPanes.clear();
    updateBadge();
  }

  // A pane that stopped on a prompt is waiting for the user, not finished.
  function fireToast(entries) {
    let title = 'Harbor';
    let body;
    if (entries.length === 1) {
      const { sessionTitle, project, status, waitingFor } = entries[0];
      const name = project ? `${sessionTitle} (${project})` : sessionTitle;
      body = status === 'blocked' ? `${name} needs you${waitingFor ? `: ${waitingFor}` : ''}` : `${name} finished`;
    } else {
      const blocked = entries.filter((entry) => entry.status === 'blocked').length;
      const finished = entries.length - blocked;
      body = [finished ? `${finished} session${finished === 1 ? '' : 's'} finished` : null,
        blocked ? `${blocked} need${blocked === 1 ? 's' : ''} you` : null].filter(Boolean).join(' · ');
    }
    if (opts.hideContents?.()) body = require('../shared/sharing.cjs').notice(entries.some((entry) => entry.status === 'blocked'));
    // A click opens the window that needs you, else the first that finished.
    notify(title, body, { paneId: (entries.find((entry) => entry.status === 'blocked') || entries[0]).paneId });
  }

  function flushPending() {
    coalesceTimer = null;
    if (!pending.length) return;
    const due = pending.splice(0);
    const entries = due.filter((entry) => !isSuppressed(entry.paneId) && !gone(entry));
    for (const { paneId } of due) if (!entries.some((entry) => entry.paneId === paneId)) unacknowledgedPanes.delete(paneId);
    // A prompt is only worth a toast while the pane is still sitting on it.
    // One answered inside the window has moved on, and the finish that may
    // have followed it speaks for the pane instead.
    const prompting = new Set(entries
      .filter((entry) => entry.status === 'blocked' && prevStatus.get(entry.paneId) === 'blocked')
      .map((entry) => entry.paneId));
    const batch = entries.filter((entry) => {
      const prompt = entry.status === 'blocked';
      if (prompt && !prompting.has(entry.paneId)) return false;
      // A prompt still on screen says more than the turn before it ending.
      if (!prompt && prompting.has(entry.paneId)) return false;
      if (!held(entry.paneId, entry.status)) return true;
      deferred.set(entry.paneId, entry);
      unacknowledgedPanes.delete(entry.paneId);
      return false;
    });
    // An answered prompt no longer counts toward the badge, unless the pane
    // has something else to show (a finish in this batch, or a deferral).
    const shown = new Set(batch.map((entry) => entry.paneId));
    for (const entry of entries) {
      if (entry.status !== 'blocked' || prompting.has(entry.paneId)) continue;
      if (!shown.has(entry.paneId) && !deferred.has(entry.paneId)) unacknowledgedPanes.delete(entry.paneId);
    }
    updateBadge();
    if (batch.length) fireToast(batch);
  }

  // One slot per pane for a prompt and one for a finish, the newer entry
  // replacing the older in its slot. Keeping only the FIRST entry per pane
  // meant a prompt that arrived within the window of a finish was never
  // announced. The two slots are settled at flush (flushPending).
  function enqueue(entry) {
    const blocked = entry.status === 'blocked';
    pending = pending.filter((item) => item.paneId !== entry.paneId || (item.status === 'blocked') !== blocked);
    pending.push(entry);
    if (!coalesceTimer) {
      coalesceTimer = setTimeout(flushPending, COALESCE_MS);
    }
  }

  // Call on every pane.agent_status_changed event from the daemon subscription.
  // event: { event: 'pane.agent_status_changed', data: { pane_id, agent_status, title?, workspace_label? } }
  function onAgentStatusChanged(event) {
    const data = event?.data || {};
    const paneId = data.pane_id;
    const newStatus = data.agent_status;
    if (!paneId || !newStatus) return;

    // A scan can delay a finish until after an in-pane Gemini switch.
    if (data.sessionId) {
      const current = sessionOf(paneId);
      if (current && current !== data.sessionId) return;
      if (conversations.has(paneId) && conversations.get(paneId) !== data.sessionId) {
        prevStatus.delete(paneId);
        deferred.delete(paneId);
        acknowledgePane(paneId);
      }
      conversations.set(paneId, data.sessionId);
    }

    // Claude reports "working" for as long as Harbor holds its question.
    if (newStatus === WORKING && asking.has(paneId)) return;
    const prev = prevStatus.get(paneId);
    prevStatus.set(paneId, newStatus);
    // Its prompt was answered: nothing is owed there any more.
    if (prev === 'blocked' && newStatus === WORKING) acknowledgePane(paneId);

    // A pane that was seen before and has just stopped or started asking. The
    // step between can be missed: a turn that ends on the answer to a prompt goes
    // straight from blocked to idle, and a prompt can follow a finish at once.
    // Only from a state that is known: a pane whose agent was not recognised yet
    // was not seen working.
    if (prev === newStatus || !(prev === WORKING || prev === 'blocked' || settled(prev)) || (settled(prev) && settled(newStatus))) return;
    if (!NOTIFY_STATUSES.has(newStatus)) return;

    // Skip if this pane is the focused pane AND the window has OS focus.
    // When the window is unfocused, all panes count as unfocused (R8).
    if (isWindowFocused() && paneId === getFocusedPaneId()) return;
    if (isSuppressed(paneId)) { deferred.delete(paneId); return; }

    const waitingFor = data.waiting_for || null;
    const sessionTitle = data.title || getPaneState(paneId)?.title || `pane ${String(paneId).slice(0, 8)}`;
    // Wire events carry workspace_id, not a label (schema-verified); resolve
    // through the injected lookup.
    const project = getWorkspaceLabel(data.workspace_id) || '';
    if (held(paneId, newStatus)) { deferred.set(paneId, { paneId, sessionTitle, project, status: newStatus, waitingFor, sessionId: sessionOf(paneId) }); return; }
    deferred.delete(paneId);
    if (!unacknowledgedPanes.has(paneId)) {
      unacknowledgedPanes.add(paneId);
      updateBadge();
    }
    enqueue({ paneId, sessionTitle, project, status: newStatus, waitingFor, sessionId: sessionOf(paneId) });
  }

  // The questions Harbor holds for its panes (providers/ask-inbox.js). Claude is
  // inside a hook until one is answered, so its own status says "working" all the
  // while: each new one is a pane that started asking, and one that went is a pane
  // back at work.
  function onAsksChanged(asks) {
    const open = new Map((asks || []).filter((ask) => ask?.paneId && !ask.answered).map((ask) => [ask.paneId, ask]));
    for (const paneId of [...asking]) {
      if (open.has(paneId)) continue;
      asking.delete(paneId);
      onAgentStatusChanged({ data: { pane_id: paneId, agent_status: WORKING } });
    }
    for (const [paneId, ask] of open) {
      if (asking.has(paneId)) continue;
      asking.add(paneId);
      prevStatus.set(paneId, WORKING);
      onAgentStatusChanged({ data: { pane_id: paneId, workspace_id: ask.workspaceId, agent_status: 'blocked' } });
    }
  }

  const settled = (status) => status === 'idle' || status === 'done';

  function onBackgroundChanged() {
    for (const paneId of conversations.keys()) if (getPaneState(paneId)?.alive === false) conversations.delete(paneId);
    // A pane that closed takes what was waiting for it along.
    for (const paneId of new Set([...pending.map((entry) => entry.paneId), ...unacknowledgedPanes])) {
      if (getPaneState(paneId)?.alive !== false) continue;
      pending = pending.filter((entry) => entry.paneId !== paneId);
      unacknowledgedPanes.delete(paneId);
      asking.delete(paneId);
      prevStatus.delete(paneId);
    }
    for (const [paneId, entry] of deferred) {
      const state = getPaneState(paneId);
      if (gone(entry) || state?.delegatedBy || isSuppressed(paneId)) { deferred.delete(paneId); continue; }
      if (held(paneId, entry.status)) continue;
      // The final idle event owns the transition if it has not arrived yet.
      if (prevStatus.get(paneId) === WORKING) continue;
      deferred.delete(paneId);
      if (isWindowFocused() && paneId === getFocusedPaneId()) continue;
      unacknowledgedPanes.add(paneId);
      enqueue(entry);
    }
    updateBadge();
  }

  // Seed previous-status map from a session.snapshot so the first event for
  // a long-running pane is treated correctly.
  function seedFromSnapshot(snapshot) {
    for (const pane of snapshot?.panes || []) {
      if (pane.pane_id && pane.agent_status) {
        prevStatus.set(pane.pane_id, pane.agent_status);
      }
    }
    for (const agent of snapshot?.agents || []) {
      const paneId = agent.pane_id;
      const status = agent.agent_status || agent.status;
      if (paneId && status) prevStatus.set(paneId, status);
    }
    // What was about to be said was true before the snapshot. A pane it shows at
    // work has not finished; the finish that follows will speak for itself.
    const stale = (paneId) => prevStatus.get(paneId) === WORKING;
    for (const paneId of new Set([...pending.map((entry) => entry.paneId), ...deferred.keys()].filter(stale))) {
      pending = pending.filter((entry) => entry.paneId !== paneId);
      deferred.delete(paneId);
      unacknowledgedPanes.delete(paneId);
    }
    updateBadge();
  }

  function destroy() {
    if (coalesceTimer) { clearTimeout(coalesceTimer); coalesceTimer = null; }
    pending = [];
    prevStatus.clear();
    conversations.clear();
    deferred.clear();
    asking.clear();
    unacknowledgedPanes.clear();
    setBadgeCount(0);
  }

  // Exposed for tests
  function _flushNow() { flushPending(); }
  function _pendingCount() { return pending.length; }

  return {
    onAgentStatusChanged,
    onAsksChanged,
    onBackgroundChanged,
    seedFromSnapshot,
    acknowledgePane,
    acknowledgeAll,
    destroy,
    _flushNow,
    _pendingCount,
  };
}

// The programs that keep no status file of their own: an open window says they ask (for Gemini, so does Harbor's record of
// its status line, gemini-waits.js).
const ASKING_PROVIDERS = new Set(['codex', 'gemini']);

// An open window's own reading of its session says when it works, ends its turn
// or stops on a question: `working` from the transcript, `asks` from the window's
// look at the pane, which only those programs report (so any other session's
// `working` is kept and never told). Tells `deliver` each change once. A question
// can come before a chat has written anything, so it does not wait for `working`.
function createWindowStatus(deliver) {
  const windows = new Map(); // session id -> { paneId, working, asks, said }
  return (sessionId, now) => {
    const before = windows.get(sessionId) || {};
    const next = { ...before, ...now };
    if (next.paneId !== before.paneId) next.said = null;
    // The same pane under another id (a chat that just got its own) keeps what
    // was said of it, so an answered question is taken back.
    if (now.paneId && !next.said) {
      for (const [id, other] of windows) {
        if (id === sessionId || other.paneId !== now.paneId) continue;
        next.said = other.said;
        windows.delete(id);
      }
    }
    windows.set(sessionId, next);
    if (!next.paneId) return;
    let status;
    if (next.asks) status = 'blocked';
    else if (next.working !== undefined) status = next.working ? 'working' : 'idle';
    else if (next.said === 'blocked') status = 'working';
    else return;
    if (status === next.said) return;
    next.said = status;
    deliver({ event: 'pane.agent_status_changed', data: { pane_id: next.paneId, agent_status: status } });
  };
}

// Hands status events to `deliver` one at a time, in arrival order, after the
// scan `scanFor(data)` returns for that event (or none). Without the queue, a
// `working` that arrived while the idle before it waited on its scan was
// delivered first: the notifier ended on the stale idle, toasted a finish for
// a pane that was working again, and missed the real finish after it. A scan
// that rejects (or throws) still delivers its event, and so does one that never
// settles: the queue is shared by every pane, so one hung scan would otherwise
// silence them all.
const SCAN_WAIT_MS = 15_000;
function createStatusQueue({ scanFor = () => null, deliver, scanWaitMs = SCAN_WAIT_MS }) {
  let queue = Promise.resolve();
  const capped = (work) => {
    if (!work) return null;
    let timer;
    const limit = new Promise((resolve) => { timer = setTimeout(resolve, scanWaitMs); timer.unref?.(); });
    return Promise.race([Promise.resolve(work).catch(() => {}), limit]).finally(() => clearTimeout(timer));
  };
  return (event) => {
    let scan;
    try { scan = capped(scanFor(event?.data || {})); }
    catch { scan = null; }
    queue = queue.then(() => scan)
      .finally(() => deliver(event))
      .catch(() => {});
    return queue;
  };
}

module.exports = { ASKING_PROVIDERS, createNotifier, createWindowStatus, createStatusQueue, COALESCE_MS, NOTIFY_STATUSES, WORKING };
