'use strict';

const { EventEmitter } = require('node:events');
const { createControlClient, createStreamSupervisor } = require('./session-daemon/factory.js');
const {
  focusedTabForWorkspace,
  layoutForTab,
} = require('../shared/terminal-layout.cjs');

const BACKFILL_LINES = 200;

// A FULLSCREEN CLAUDE KEEPS ITS OWN SCROLL POSITION, SO A >_ PEEK MUST NOT
// LEAVE IT SCROLLED AWAY (2026-10-22, a stale >_ view over a correct
// conversation view). Claude Code's fullscreen renderer ("tui": "fullscreen",
// and the default for a fresh install) draws on the alternate screen, turns on
// mouse reporting, and owns a virtual scrollback: a wheel or Page Up in the >_
// view scrolls the CLI itself, which stops following new output. That position
// is CLI state, not view state. It outlives the view, the CLI re-follows only
// when a TYPED prompt lands (a background task's turn does not), and Harbor's
// own pty resizes (the dialog size on focus, the view's fit on open) can hide
// the CLI's "N new messages" pill. So a scroll during a three-second peek can
// park a session's terminal for good: in the incident one sat on its last
// typed prompt for over an hour, with no pill, while the conversation view,
// read from the transcript, moved on. The daemon's modeled screen and the
// view both agreed with the CLI; the CLI was simply not at its bottom.
// Harbor's >_ view promised what an inline terminal gives for free: it opens
// on the live output, and scrolling inside it is the view's own business.
// For a claude pane that promise is now kept with the CLI's own
// "Jump to bottom" key (ctrl+End, the key its pill names), sent when the view
// opens and again when it closes. Measured on CLI 2.1.303: it re-follows a
// scrolled fullscreen view, is a no-op at the bottom, leaves a draft and its
// cursor alone, does nothing in the /model picker, and does nothing in the
// classic inline renderer. Codex and cursor panes are never sent it.
const LIVE_BOTTOM_KEY = '\x1b[1;5F';
const LIVE_BOTTOM_AGENTS = new Set(['claude']);

// A >_ VIEW STARTS WITH THE PANE'S INPUT MODES (2026-10-24). The view is a fresh
// xterm, and the CLI switched mouse reporting on long before it existed and
// repeats that only on some triggers, so a view used to open with clicks
// selecting text instead of reaching the CLI (a click on a /mcp row opens it in
// a real terminal). The daemon's screen model reports the modes it has seen
// (src/daemon/screen.js inputModes) and the backfill carries them as the same
// switches the CLI sent. Local to the view: the pty never sees these bytes. A
// keeper started before this change reports no modes, and the view behaves as
// it did (the session gets it on its next start).
const MOUSE_TRACKING_SET = { x10: 9, vt200: 1000, drag: 1002, any: 1003 };
const MOUSE_ENCODING_SET = { SGR: 1006, SGR_PIXELS: 1016, URXVT: 1015, UTF8: 1005 };
function modeSequence(modes) {
  if (!modes || typeof modes !== 'object') return '';
  const set = (n, on) => `\x1b[?${n}${on ? 'h' : 'l'}`;
  let out = '';
  const tracking = MOUSE_TRACKING_SET[modes.mouseTracking];
  if (tracking) {
    out += set(tracking, true);
    const encoding = MOUSE_ENCODING_SET[modes.mouseEncoding];
    if (encoding) out += set(encoding, true);
  } else if (modes.mouseTracking === 'none') {
    out += set(1003, false) + set(1002, false) + set(1000, false) + set(9, false);
  }
  if (typeof modes.bracketedPaste === 'boolean') out += set(2004, modes.bracketedPaste);
  if (typeof modes.applicationCursorKeys === 'boolean') out += set(1, modes.applicationCursorKeys);
  if (typeof modes.sendFocus === 'boolean') out += set(1004, modes.sendFocus);
  if (typeof modes.cursorHidden === 'boolean') out += set(25, !modes.cursorHidden);
  return out;
}

function layoutsToMap(layouts) {
  const map = {};
  for (const layout of layouts || []) map[layout.tab_id] = layout;
  return map;
}

function applyWorkspaceEvent(state, event) {
  const kind = event?.event;
  const data = event?.data || {};
  if (!kind?.startsWith('workspace.')) return state;

  const workspaces = [...state.workspaces];
  let focusedWorkspaceId = state.focusedWorkspaceId;

  if (kind === 'workspace.created') {
    const workspace = data.workspace;
    if (workspace && !workspaces.some((w) => w.workspace_id === workspace.workspace_id)) {
      workspaces.push(workspace);
    }
  } else if (kind === 'workspace.updated') {
    const workspace = data.workspace;
    if (workspace) {
      const idx = workspaces.findIndex((w) => w.workspace_id === workspace.workspace_id);
      if (idx >= 0) workspaces[idx] = workspace;
      else workspaces.push(workspace);
    }
  } else if (kind === 'workspace.closed') {
    const workspaceId = data.workspace_id || data.workspace?.workspace_id;
    return {
      ...state,
      workspaces: workspaces.filter((w) => w.workspace_id !== workspaceId),
      tabs: state.tabs.filter((t) => t.workspace_id !== workspaceId),
      focusedWorkspaceId: focusedWorkspaceId === workspaceId
        ? (workspaces.find((w) => w.workspace_id !== workspaceId)?.workspace_id ?? null)
        : focusedWorkspaceId,
    };
  } else if (kind === 'workspace.focused') {
    const workspaceId = data.workspace_id || data.workspace?.workspace_id;
    if (workspaceId) focusedWorkspaceId = workspaceId;
  }

  return { ...state, workspaces, focusedWorkspaceId };
}

function applyTabEvent(state, event) {
  const kind = event?.event;
  const data = event?.data || {};
  if (!kind?.startsWith('tab.')) return state;

  const tabs = [...state.tabs];

  if (kind === 'tab.created') {
    const tab = data.tab;
    if (tab && !tabs.some((t) => t.tab_id === tab.tab_id)) tabs.push(tab);
  } else if (kind === 'tab.closed') {
    const tabId = data.tab_id || data.tab?.tab_id;
    const layouts = { ...state.layouts };
    delete layouts[tabId];
    return { ...state, tabs: tabs.filter((t) => t.tab_id !== tabId), layouts };
  } else if (kind === 'tab.renamed' || kind === 'tab.moved' || kind === 'tab.focused') {
    const tab = data.tab;
    if (tab) {
      const idx = tabs.findIndex((t) => t.tab_id === tab.tab_id);
      if (idx >= 0) tabs[idx] = tab;
      else tabs.push(tab);
      // Focus is exclusive per workspace, but the daemon only sends the newly
      // focused tab: clear the stale flag on its siblings or two tabs stay
      // "focused" and the UI keeps rendering the old one.
      if (kind === 'tab.focused' && tab.focused !== false) {
        for (let i = 0; i < tabs.length; i += 1) {
          if (tabs[i].tab_id !== tab.tab_id
            && tabs[i].workspace_id === tab.workspace_id
            && tabs[i].focused) {
            tabs[i] = { ...tabs[i], focused: false };
          }
        }
      }
    }
  }

  return { ...state, tabs };
}

function applyLayoutEvent(state, event) {
  const kind = event?.event;
  const data = event?.data || {};
  if (kind !== 'layout.updated') return state;
  const layout = data.layout;
  if (!layout?.tab_id) return state;
  // A freshly created tab can transiently report an empty layout before the daemon
  // materializes its pane; never let that clobber a known-good layout (a tab
  // whose last pane truly closes is torn down via tab.closed, not this path).
  const existing = state.layouts[layout.tab_id];
  if (!layout.panes?.length && existing?.panes?.length) return state;
  return { ...state, layouts: { ...state.layouts, [layout.tab_id]: layout } };
}

// The geometry a driven pane is held at: big enough for Claude Code's
// AskUserQuestion dialog, which needs ~35 rows and clips into nothing in the
  // smallest historical pane size. See streams.ensureDialogSize for the measurement.
const DIALOG_SIZE = Object.freeze({ cols: 120, rows: 60 });

function createTerminalBridge(options = {}) {
  const emitter = new EventEmitter();
  const makeClient = options.createControlClient || createControlClient;
  const supervisor = (options.createStreamSupervisor || createStreamSupervisor)({
    sessionSocketPath: options.sessionSocketPath,
    sessionStorePolicy: options.sessionStorePolicy,
    env: options.env,
  });
  const processKill = options.processKill || process.kill.bind(process);
  const closePollIntervalMs = options.closePollIntervalMs ?? 100;
  const closePollAttempts = options.closePollAttempts ?? 30;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  let client = null;
  let subscription = null;
  let closed = false;
  let state = {
    workspaces: [],
    tabs: [],
    layouts: {},
    focusedWorkspaceId: null,
  };

  const visiblePanes = new Map();
  let controlledPaneId = null;
  // The tab that owns the controlled pane, resolved main-side where the
  // snapshot lives; the renderer keys its displayed tab off this.
  let controlledPaneTabId = null;
  const externalControl = new Map();

  const publish = () => {
    if (closed) return;
    emitter.emit('update', getState());
  };

  const getState = () => ({
    workspaces: state.workspaces,
    tabs: state.tabs,
    layouts: state.layouts,
    focusedWorkspaceId: state.focusedWorkspaceId,
    controlledPaneId,
    controlledPaneTabId,
    externalControl: Object.fromEntries(externalControl),
  });

  const seedFromSnapshot = (snapshot) => {
    const snap = snapshot?.snapshot || snapshot || {};
    state = {
      workspaces: snap.workspaces || [],
      tabs: snap.tabs || [],
      layouts: layoutsToMap(snap.layouts),
      focusedWorkspaceId: snap.focused_workspace_id
        || snap.workspaces?.find((w) => w.focused)?.workspace_id
        || snap.workspaces?.[0]?.workspace_id
        || null,
    };
  };

  const applyEvent = (event) => {
    if (event?.event === 'pane.resized') {
      noteDaemonPaneSize(event.data);
      return;
    }
    if (event?.event === 'pane.active') return; // the rail's
    state = applyWorkspaceEvent(state, event);
    state = applyTabEvent(state, event);
    state = applyLayoutEvent(state, event);
    publish();
  };

  const emitControlState = (paneId, status, reason = null) => {
    emitter.emit('control-state', { paneId, status, reason });
  };

  let reconnectTimer = null;
  let reconnectDelayIdx = 0;
  const RECONNECT_DELAYS = [2000, 5000, 10000, 30000];
  const attemptReconnect = async () => {
    reconnectTimer = null;
    if (closed) return;
    try {
      await connect();
      reconnectDelayIdx = 0;
      // Streams from before the disconnect are dead: rebuild every visible
      // pane's observer through the normal attach+backfill path.
      const panes = [...visiblePanes.entries()].map(([paneId, size]) => ({ paneId, ...size }));
      visiblePanes.clear();
      // reset, not detach: detach also stops listening, which left every
      // re-attached pane frozen (streams.js reset).
      supervisor.reset();
      // A re-attach is not an open: a human reading a scrolled view keeps
      // their place across a daemon reconnect.
      await applyVisiblePanes(panes, { reattach: true });
      emitter.emit('connection-restored');
    } catch {
      scheduleReconnect();
    }
  };
  const scheduleReconnect = () => {
    emitter.emit('connection-lost');
    clearTimeout(reconnectTimer);
    const delay = RECONNECT_DELAYS[Math.min(reconnectDelayIdx++, RECONNECT_DELAYS.length - 1)];
    reconnectTimer = setTimeout(attemptReconnect, delay);
    reconnectTimer.unref?.();
  };
  // Cut the backoff tail when the daemon is KNOWN healthy again (the wedge
  // recovery path pokes this after a successful recover). Strictly a no-op
  // unless a reconnect is actually pending: a healthy bridge is never yanked
  // through a detach/re-attach it did not need.
  const reconnectNow = () => {
    if (closed || !reconnectTimer) return;
    clearTimeout(reconnectTimer);
    reconnectDelayIdx = 0;
    attemptReconnect();
  };

  // Frames arriving before a pane's backfill has been emitted are held so
  // history always renders above live output (attach starts streaming
  // immediately while backfill awaits its own request).
  const heldFrames = new Map();
  const holdFrames = (paneId) => { if (!heldFrames.has(paneId)) heldFrames.set(paneId, []); };
  const releaseFrames = (paneId) => {
    const held = heldFrames.get(paneId);
    heldFrames.delete(paneId);
    for (const data of held || []) emitter.emit('frame', { paneId, data });
  };

  supervisor.on('exit', ({ paneId, source }) => {
    // An observer child dying while its pane is still on screen (daemon
    // bounce, EPIPE) must re-attach, not freeze the pane forever.
    if (source !== 'observe' || closed || !visiblePanes.has(paneId)) return;
    setTimeout(async () => {
      if (closed || !visiblePanes.has(paneId)) return;
      if (supervisor.observers?.has?.(paneId)) return; // already re-attached
      try {
        const size = visiblePanes.get(paneId);
        holdFrames(paneId);
        supervisor.attachObserver(paneId, size);
        emitter.emit('reset', { paneId });
        await backfillPane(paneId);
        releaseFrames(paneId);
      } catch (error) {
        heldFrames.delete(paneId);
        emitter.emit('error', error);
      }
    }, 1000).unref?.();
  });

  supervisor.on('frame', ({ paneId, bytes }) => {
    const data = bytes.toString('base64');
    if (heldFrames.has(paneId)) { heldFrames.get(paneId).push(data); return; }
    emitter.emit('frame', { paneId, data });
  });

  supervisor.on('denied', ({ paneId, reason }) => {
    externalControl.set(paneId, reason || 'controlled by terminal client');
    if (controlledPaneId === paneId) controlledPaneId = null;
    emitControlState(paneId, 'externally-controlled', reason);
  });

  supervisor.on('pane-gone', ({ paneId }) => {
    externalControl.delete(paneId);
    if (controlledPaneId === paneId) controlledPaneId = null;
    emitControlState(paneId, 'released');
  });

  supervisor.on('error', (e) => {
    // Spawn failures (ENOENT, EMFILE) must degrade a pane, never crash the app.
    emitter.emit('error', e);
  });

  supervisor.on('control-released', ({ paneId }) => {
    if (controlledPaneId === paneId) controlledPaneId = null;
    emitControlState(paneId, 'released');
  });

  // Frames were dropped upstream (the keeper sheds them while this app reads
  // slower than the session writes, by design since 2026-10-14; see the relay
  // notes in daemon.js). The view now misses output, so repaint it from the
  // pane's own history, the same path a re-attach takes. One resync at a time
  // per pane: a burst of warnings must not stack backfills.
  const resyncing = new Set();
  supervisor.on('warning', async ({ paneId, type }) => {
    if (type !== 'stream-degraded' || closed || !visiblePanes.has(paneId) || resyncing.has(paneId)) return;
    resyncing.add(paneId);
    try {
      holdFrames(paneId);
      emitter.emit('reset', { paneId });
      await backfillPane(paneId);
      releaseFrames(paneId);
    } catch (error) {
      heldFrames.delete(paneId);
      emitter.emit('error', error);
    } finally {
      resyncing.delete(paneId);
    }
  });

  // AN OPEN >_ VIEW TAKES ITS SIZE BACK (2026-11-06, after the view drew
  // scrambled lettering). The pty can be resized by another client while this
  // view is open: the phone server's own bridge grew a 154x35 pane to 120x60
  // for dialogs. xterm stayed at 154 columns while Claude drew for 120, so its
  // cursor moves landed on the wrong rows and the view filled with stray
  // letters until >_ was toggled. The daemon now refuses that dialog resize
  // while a view is open (daemon.js), and this catches every other kind: when
  // the daemon reports a size that is not this view's and it still is not
  // HEAL_CONFIRM_MS later (this bridge's own resizes land within a poll), the
  // view's size is put back and the view repainted from history, the same
  // resync a dropped-frame warning takes. At most once per HEAL_MIN_GAP_MS per
  // pane, so two views of one pane cannot flap it; the phone server turns this
  // off (server/compose.js) and the desktop view wins.
  const HEAL_CONFIRM_MS = options.healConfirmMs ?? 1500;
  const HEAL_MIN_GAP_MS = options.healMinGapMs ?? 10_000;
  const daemonPaneSize = new Map(); // paneId -> { cols, rows } last reported
  const healTimers = new Map();
  const lastHealAt = new Map();
  const viewDisagrees = (paneId) => {
    const view = visiblePanes.get(paneId);
    const held = daemonPaneSize.get(paneId);
    return Boolean(view && held && (view.cols !== held.cols || view.rows !== held.rows));
  };
  // A repair that has to wait (inside the per-pane gap, or while a resync or
  // this view's own resize is in flight) is scheduled again for when it may
  // run: the daemon reports a size only when it CHANGES, so a wrong size that
  // stays put would otherwise never be repaired (Astra review 2026-11-06).
  const scheduleHeal = (paneId, delay) => {
    if (closed || healTimers.has(paneId)) return;
    const timer = setTimeout(() => {
      healTimers.delete(paneId);
      healForeignResize(paneId).catch(() => {});
    }, Math.max(0, delay));
    timer.unref?.();
    healTimers.set(paneId, timer);
  };
  const healForeignResize = async (paneId) => {
    if (closed || !viewDisagrees(paneId)) return;
    if (resyncing.has(paneId) || observerResizeTimers.has(paneId)) { scheduleHeal(paneId, HEAL_CONFIRM_MS); return; }
    const last = lastHealAt.get(paneId);
    if (last != null && Date.now() - last < HEAL_MIN_GAP_MS) { scheduleHeal(paneId, last + HEAL_MIN_GAP_MS - Date.now()); return; }
    lastHealAt.set(paneId, Date.now());
    const view = visiblePanes.get(paneId);
    resyncing.add(paneId);
    try {
      holdFrames(paneId);
      supervisor.resize(paneId, { cols: view.cols, rows: view.rows });
      emitter.emit('reset', { paneId });
      await backfillPane(paneId);
      releaseFrames(paneId);
      emitter.emit('view-resized-back', { paneId, cols: view.cols, rows: view.rows });
    } catch (error) {
      heldFrames.delete(paneId);
      emitter.emit('error', error);
    } finally {
      resyncing.delete(paneId);
    }
  };
  const noteDaemonPaneSize = ({ pane_id: paneId, cols, rows } = {}) => {
    if (!paneId || !Number.isInteger(cols) || !Number.isInteger(rows)) return;
    daemonPaneSize.set(paneId, { cols, rows });
    if (options.healForeignResize === false || !viewDisagrees(paneId)) return;
    scheduleHeal(paneId, HEAL_CONFIRM_MS);
  };

  const backfillPane = async (paneId) => {
    if (!client) return;
    try {
      // recent_unwrapped: logical lines, so xterm re-wraps at the widget's
      // real width instead of inheriting the pane's historical wrap.
      // strip_ansi: cursor-positioning sequences in the history were emitted
      // for the source geometry and corrupt a differently-sized viewport;
      // scrollback is plain text, live frames keep full color.
      const res = await client.readPane(paneId, {
        source: 'recent_unwrapped',
        lines: BACKFILL_LINES,
        strip_ansi: true,
      });
      const text = res?.read?.text;
      // The pane's live input modes ride after the text (modeSequence above).
      const modes = modeSequence(res?.screen?.modes);
      // pane.read returns LF-terminated text; a terminal needs CRLF or every
      // line starts at the previous line's end column (staircase).
      if (text || modes) emitter.emit('backfill', { paneId, text: `${(text || '').replace(/\r?\n/g, '\r\n')}${modes}` });
    } catch (error) {
      emitter.emit('error', error);
    }
  };

  // BOTH VIEWS OF A SCREEN FROM ONE READ (2026-11-06). The daemon's `screen`
  // verb always answers with the recent scrollback AND the visible grid; a
  // caller that wanted one and then the other (session-send's question check
  // reads recent, then visible when recent has no dialog) paid two keeper
  // renders for the same instant. Same verb, same `lines`, same tailLines
  // trimming as two separate readPane calls; only the round trip is shared.
  const readScreens = async (paneId, lines) => {
    if (!client) throw new Error('terminal bridge not connected');
    const res = await client.readPane(paneId, { lines });
    return { recent: res?.read?.text || '', visible: res?.read?.visible || '' };
  };

  let visiblePanesChain = Promise.resolve();
  const setVisiblePanes = (panes = []) => {
    // Serialize: overlapping calls double-attach observers and double-backfill
    // (renderer fires on every layout event during boot).
    visiblePanesChain = visiblePanesChain.then(() => applyVisiblePanes(panes), () => applyVisiblePanes(panes));
    return visiblePanesChain;
  };

  // The agent the daemon recorded for a pane (claude, codex, cursor), read off
  // the snapshot this bridge already holds; null when the pane is unknown.
  const paneAgent = (paneId) => {
    for (const layout of Object.values(state.layouts || {})) {
      const pane = layout?.panes?.find((item) => item.pane_id === paneId);
      if (pane) return pane.agent ?? null;
    }
    return null;
  };

  // See LIVE_BOTTOM_KEY. Written straight to the daemon rather than through
  // sendInput: it belongs to no one's control, and the view that just closed
  // has given control up. A send in flight owns the pane, and its own typed
  // submit re-follows anyway, so it is left alone. A pane that already exited
  // has nothing to re-follow.
  // Never while another controller owns the pane (an adversarial review on
  // 2026-10-22 found the close-time key ignored external control), and the
  // lease is checked last, immediately before the write, so a send that took
  // the pane meanwhile keeps it. The key itself leaves a draft untouched
  // (measured), so the remaining gap cannot corrupt typed text.
  const returnToLiveBottom = async (paneId) => {
    if (closed || !client?.sendInput) return;
    if (!LIVE_BOTTOM_AGENTS.has(paneAgent(paneId))) return;
    try {
      const { sidebar } = options;
      if (sidebar && (!await sidebar.sure({ paneId }) || sidebar.isDelegatedPane(paneId))) return;
      if (closed || !LIVE_BOTTOM_AGENTS.has(paneAgent(paneId))) return;
      if (externalControl.has(paneId) || controlHolds.get(paneId)) return;
      await client.sendInput(paneId, { text: LIVE_BOTTOM_KEY });
    } catch { /* the session ended; there is no screen left to re-follow */ }
  };

  const applyVisiblePanes = async (panes = [], { reattach = false } = {}) => {
    const next = new Map();
    for (const pane of panes) {
      if (!pane?.paneId) continue;
      next.set(pane.paneId, {
        cols: pane.cols || 80,
        rows: pane.rows || 24,
      });
    }

    for (const paneId of visiblePanes.keys()) {
      if (!next.has(paneId)) {
        if (controlledPaneId === paneId) {
          // A send in flight leases control (see controlHolds): closing the view
          // must not revoke it mid-send any more than a blur may (adversarial
          // review, 2026-10-22: the send's next keystroke failed "pane is not
          // focused for control"). The release waits for the last lease.
          if (controlHolds.get(paneId)) pendingBlur.add(paneId);
          else {
            supervisor.releaseControl(paneId);
            controlledPaneId = null;
          }
        }
        supervisor.detach(paneId);
        // The view closed: whatever was scrolled inside it must not keep the
        // session's own screen parked (Harbor's pane readers, the window's
        // live work meter among them, read that screen's bottom rows). Not
        // awaited: a closing view never holds up the next one's attach.
        returnToLiveBottom(paneId);
      }
    }

    for (const [paneId, size] of next) {
      if (!visiblePanes.has(paneId)) {
        holdFrames(paneId);
        const observer = supervisor.attachObserver(paneId, size);
        if (!reattach) {
          // The view opens on the live output, not wherever an earlier peek
          // left the CLI. Only once the relay is up, so the CLI's repaint
          // reaches this view as frames (held until the backfill lands); a
          // relay that failed to come up gets no key (review, 2026-10-22).
          const relayUp = await observer?.ready;
          if (relayUp !== false) await returnToLiveBottom(paneId);
        }
        await backfillPane(paneId);
        releaseFrames(paneId);
      } else {
        const prev = visiblePanes.get(paneId);
        if (prev.cols !== size.cols || prev.rows !== size.rows) {
          supervisor.resize(paneId, size);
        }
      }
    }

    visiblePanes.clear();
    for (const [paneId, size] of next) visiblePanes.set(paneId, size);
  };

  const BLUR_RELEASE_MS = 450;

  const cancelPendingBlurRelease = () => {
    supervisor.cancelScheduledRelease?.();
  };

  const beginAcquireControl = (paneId, size) => {
    cancelPendingBlurRelease();
    externalControl.delete(paneId);

    const onDenied = (event) => {
      if (event.paneId !== paneId) return;
      externalControl.set(paneId, event.reason || 'controlled by terminal client');
      controlledPaneId = null;
      emitControlState(paneId, 'externally-controlled', event.reason);
      publish();
    };
    supervisor.once('denied', onDenied);
    setTimeout(() => supervisor.removeListener('denied', onDenied), 1500).unref();

    try {
      supervisor.acquireControl(paneId, size);
      controlledPaneId = paneId;
      emitControlState(paneId, 'controlled');
      publish();
    } catch (error) {
      supervisor.removeListener('denied', onDenied);
      emitControlState(paneId, 'error', error.message);
      throw error;
    }
  };

  const focusPane = async ({ paneId, workspaceId, cols, rows }) => {
    if (!client || !paneId) throw new Error('pane focus unavailable');
    typingPaneId = paneId;

    // Taking control RESIZES the pty, so the fallback here is not cosmetic: an
    // 80x24 default undid the dialog sizing the moment Pat clicked a window or
    // sent anything, and the next dialog clipped again (caught on the live
    // machine right after shipping the sizing, where the focused pane sat at 23
    // rows while every other pane was at 60). A pane with no ">_" view has no
    // human-chosen size to respect, so it keeps the dialog geometry.
    const size = {
      cols: cols || visiblePanes.get(paneId)?.cols || DIALOG_SIZE.cols,
      rows: rows || visiblePanes.get(paneId)?.rows || DIALOG_SIZE.rows,
    };

    // A dialog sizing may be holding a transient controller on this very pane;
    // Control is exclusive per pane, so acquiring on top of it is
    // refused and the pane gets marked externally-controlled. Waiting it out
    // (bounded by the sizer's own timeout) removes the race instead of leaving
    // it to the retry path.
    await supervisor.sizingFor?.(paneId);

    // Acquire control before focus RPCs so select->type does not wait on
    // workspace/tab switching. acquireControl swaps gracefully when another pane
    // is still held.
    if (!(controlledPaneId === paneId && supervisor.controller)) {
      beginAcquireControl(paneId, size);
    } else if (supervisor.controller) {
      supervisor.controller.size = size;
    }

    if (workspaceId && workspaceId !== state.focusedWorkspaceId) {
      await client.focusWorkspace(workspaceId);
      state = { ...state, focusedWorkspaceId: workspaceId };
      publish();
    }

    await client.focusPane(paneId);
    return { ok: true, paneId };
  };

  // A send in flight LEASES the pane's control: renderer blur (a menu click,
  // focus churn) must never release control between the acquire and the last
  // keystroke (live-caught as a flaky "pane is not focused for control").
  // Blur during a lease is deferred and applied when the last lease drops.
  const controlHolds = new Map();
  const pendingBlur = new Set();
  // The raw terminal the person has their cursor in. A send takes the one control
  // there is for its own pane; when it is done the terminal gets it back, or every
  // key typed there afterwards would be refused (2026-12-25).
  let typingPaneId = null;
  const giveBackControl = () => {
    if (!typingPaneId || typingPaneId === controlledPaneId || controlHolds.size || !visiblePanes.has(typingPaneId) || externalControl.has(typingPaneId)) return;
    try { beginAcquireControl(typingPaneId, visiblePanes.get(typingPaneId)); } catch { /* the pane is gone */ }
  };

  const doBlur = (paneId) => {
    cancelPendingBlurRelease();
    supervisor.releaseControl(paneId);
    controlledPaneId = null;
    emitControlState(paneId, 'released');
    publish(); // the renderer keys display state off controlledPaneId
  };

  const holdControl = (paneId) => {
    if (!paneId) return;
    cancelPendingBlurRelease();
    controlHolds.set(paneId, (controlHolds.get(paneId) || 0) + 1);
  };

  const releaseControlHold = (paneId) => {
    if (!paneId) return;
    const next = (controlHolds.get(paneId) || 0) - 1;
    if (next > 0) { controlHolds.set(paneId, next); return; }
    controlHolds.delete(paneId);
    if (pendingBlur.delete(paneId) && controlledPaneId === paneId) doBlur(paneId);
    giveBackControl();
  };

  const blurPane = (paneId) => {
    if (paneId === typingPaneId) typingPaneId = null;
    if (!paneId || controlledPaneId !== paneId) return { ok: true };
    if (controlHolds.get(paneId)) {
      pendingBlur.add(paneId);
      return { ok: true, deferred: true };
    }
    // Debounce: a quick reselect cancels this timer in beginAcquireControl.
    supervisor.scheduleReleaseControl?.(paneId, BLUR_RELEASE_MS);
    return { ok: true, debounced: true };
  };

  const controlReady = (paneId) => supervisor.controllerReady?.(paneId) ?? true;

  const sendInput = (paneId, text) => {
    if (externalControl.has(paneId)) {
      return { ok: false, reason: externalControl.get(paneId) };
    }
    if (controlledPaneId !== paneId) {
      return { ok: false, reason: 'pane is not focused for control' };
    }
    supervisor.sendInput(paneId, text);
    return { ok: true };
  };

  // The same write, ANSWERED (Sol's review, 2026-11-18): resolves once the
  // keeper has written the keys into the pane, or says why it could not (the
  // session exited, the keeper is gone). sendInput's success meant only "handed
  // to the daemon", so a send whose keys never arrived waited out the whole
  // stall window for text that was never typed.
  const sendInputAcked = async (paneId, text) => {
    if (externalControl.has(paneId)) return { ok: false, reason: externalControl.get(paneId) };
    if (controlledPaneId !== paneId) return { ok: false, reason: 'pane is not focused for control' };
    if (typeof supervisor.sendInputAcked !== 'function') { supervisor.sendInput(paneId, text); return { ok: true }; }
    try {
      await supervisor.sendInputAcked(paneId, text);
      return { ok: true, acked: true };
    } catch (error) {
      const message = String(error?.message || error);
      // An answer that never came (a timeout, a dropped daemon connection) may
      // follow a write the keeper DID make: uncertain, and never to be retried.
      // An answer that refused (the session exited, not controlling) is definite.
      const ambiguous = /timed out|connection closed|ECONNRESET|EPIPE|socket hang up/i.test(message);
      return { ok: false, ambiguous, reason: ambiguous ? `no answer from the session daemon: ${message}` : `the session did not take the keys: ${message}` };
    }
  };

  // Observer respawn is debounced per pane: window drags fire many resize
  // reports, and each observer respawn discards and re-renders the view.
  const observerResizeTimers = new Map();

  const resizePane = (paneId, size) => {
    const entry = visiblePanes.get(paneId);
    if (entry) {
      entry.cols = size.cols;
      entry.rows = size.rows;
    }
    if (controlledPaneId === paneId) {
      supervisor.resize(paneId, size);
    } else if (visiblePanes.has(paneId)) {
      clearTimeout(observerResizeTimers.get(paneId));
      observerResizeTimers.set(paneId, setTimeout(async () => {
        observerResizeTimers.delete(paneId);
        if (!visiblePanes.has(paneId) || controlledPaneId === paneId) return;
        try {
          holdFrames(paneId);
          supervisor.resize(paneId, size); // respawns the observer at the new viewport
          emitter.emit('reset', { paneId }); // renderer clears the stale-width buffer
          await backfillPane(paneId);
          releaseFrames(paneId);
        } catch (error) {
          heldFrames.delete(paneId);
          emitter.emit('error', error);
        }
      }, 300));
    }
    return { ok: true };
  };

  // Grow a pane so Claude's dialogs fit in it (see streams.ensureDialogSize for
  // the measurement). Three rules keep this from fighting anything:
  //
  //   * a pane with an open ">_" view is OWNED by that xterm's fit; the human
  //     is looking at a real terminal and its size is the size they chose.
  //   * a pane that has been sized is left alone, so a success never repeats.
  //   * a FAILED attempt (control refused, pane busy) is retried on a cooldown
  //     rather than never again, because "attempted once" is not "fixed".
  const DIALOG_SIZE_RETRY_MS = 15_000;
  const dialogSized = new Set(); // panes whose pty is known grown
  const dialogSizeTried = new Map(); // paneId -> last attempt ms
  const ensureDialogSize = async (paneId, opts = {}) => {
    if (!paneId) return { ok: false, reason: 'no pane' };
    if (visiblePanes.has(paneId)) return { ok: false, reason: 'the raw terminal owns this pane size' };
    if (dialogSized.has(paneId) && !opts.force) return { ok: false, reason: 'already sized' };
    const last = dialogSizeTried.get(paneId);
    if (last != null && Date.now() - last < DIALOG_SIZE_RETRY_MS) {
      return { ok: false, reason: 'attempted just now' };
    }
    dialogSizeTried.set(paneId, Date.now());
    try {
      const res = await supervisor.ensureDialogSize(paneId, DIALOG_SIZE);
      if (res?.ok) dialogSized.add(paneId);
      return res;
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  };

  // EVERY pane, not just the ones with a window open on them.
  //
  // Live-caught 2026-07-28, an hour after the sizing shipped: two of twelve
  // panes were still 23x54 because sizing only ran from the question card's
  // poll, and that poll only exists while a session has an OPEN WINDOW. A
  // session can be asked a question with its window closed, and Pat would open
  // it onto exactly the clipped dialog this was supposed to end. The pane is
  // Harbor's to size whether or not anything is looking at it, so a slow sweep
  // covers boot, panes created later, and any attempt that was refused the
  // first time. Serialized: twelve transient control attaches at once is a
  // storm, one at a time is unnoticeable.
  const SWEEP_MS = 20_000;
  let sweepTimer = null;
  let sweeping = false;
  const sizeAllPanes = async () => {
    if (sweeping || closed) return;
    sweeping = true;
    try {
      const paneIds = Object.values(state.layouts || {})
        .flatMap((layout) => (layout.panes || []).map((pane) => pane.pane_id))
        .filter(Boolean);
      for (const paneId of new Set(paneIds)) {
        if (closed) break;
        if (dialogSized.has(paneId) || visiblePanes.has(paneId)) continue;
        await ensureDialogSize(paneId);
      }
    } finally {
      sweeping = false;
    }
  };
  const startPaneSizeSweep = () => {
    if (sweepTimer) return;
    sizeAllPanes().catch(() => {});
    sweepTimer = setInterval(() => { sizeAllPanes().catch(() => {}); }, SWEEP_MS);
    sweepTimer.unref?.();
  };
  const stopPaneSizeSweep = () => {
    clearInterval(sweepTimer);
    sweepTimer = null;
  };

  const focusWorkspace = async (workspaceId) => {
    if (!client) throw new Error('workspace focus unavailable');
    await client.focusWorkspace(workspaceId);
    state = { ...state, focusedWorkspaceId: workspaceId };
    publish();
    return { ok: true, workspaceId };
  };

  const createWorkspace = async (params = {}) => {
    const res = await client.createWorkspace(params);
    publish();
    return res;
  };

  const closeWorkspace = async (workspaceId) => {
    await client.closeWorkspace(workspaceId);
    publish();
    return { ok: true };
  };

  const refreshLayout = async (tabId) => {
    if (!client || !tabId) return;
    try {
      const res = await client.exportLayout({ tab_id: tabId });
      if (res?.layout?.tab_id) {
        // Same guard as applyLayoutEvent: a transient empty export must not
        // clobber a known-good layout.
        const existing = state.layouts[res.layout.tab_id];
        if (!res.layout.panes?.length && existing?.panes?.length) return;
        state = {
          ...state,
          layouts: { ...state.layouts, [res.layout.tab_id]: res.layout },
        };
        publish();
      }
    } catch (error) {
      emitter.emit('error', error);
    }
  };

  const focusTab = async (tabId) => {
    await client.focusTab(tabId);
    // Reflect the switch locally after the ack: the UI must not depend on
    // daemon event delivery for its own action (same treatment tab.rename
    // needed; the events are late or absent under load).
    const target = state.tabs.find((t) => t.tab_id === tabId);
    if (target) {
      state = {
        ...state,
        tabs: state.tabs.map((t) => {
          if (t.tab_id === tabId) return { ...t, focused: true };
          if (t.workspace_id === target.workspace_id && t.focused) return { ...t, focused: false };
          return t;
        }),
      };
    }
    await refreshLayout(tabId);
    publish();
    return { ok: true, tabId };
  };

  const createTab = async (params = {}) => {
    const res = await client.createTab(params);
    publish();
    return res;
  };

  const closeTab = async (tabId) => {
    await client.closeTab(tabId);
    publish();
    return { ok: true, tabId };
  };

  const renameTab = async (tabId, label) => {
    await client.renameTab(tabId, label);
    // The daemon acks the rename but does not reliably emit a tab.renamed event for
    // it, so the incremental state never picks up the new label. Reflect it
    // locally (a later snapshot/event reconciles if the daemon disagrees).
    state = {
      ...state,
      tabs: state.tabs.map((t) => (t.tab_id === tabId ? { ...t, label } : t)),
    };
    publish();
    return { ok: true, tabId, label };
  };

  // The sidebar's open-session path. The pane's TAB may not be the front tab
  // of its workspace (the exact case a sidebar-only navigation hits all the
  // time), so resolve which tab owns the pane and bring IT forward first;
  // otherwise the wrong tab stays on screen while control lands on a hidden
  // pane (and the old focused-tab lookup mis-sized it to 80x24 on top).
  const findPaneTabId = async (paneId) => {
    for (const [tabId, layout] of Object.entries(state.layouts || {})) {
      if (layout?.panes?.some((p) => p.pane_id === paneId)) return tabId;
    }
    try {
      const res = await client.snapshot();
      const snap = res?.snapshot || res || {};
      // A reconnect can leave subscription-derived tab state empty while the
      // request socket already has a current snapshot. Keep the ownership
      // metadata needed by the last-tab workspace fallback.
      if (snap.tabs) state = { ...state, tabs: snap.tabs };
      return (snap.panes || []).find((p) => p.pane_id === paneId)?.tab_id || null;
    } catch {
      return null;
    }
  };

  const requestFocusPane = async ({ paneId, workspaceId }) => {
    cancelPendingBlurRelease();

    // Same rule as focusPane, and this is the path EVERY send takes: taking
    // control resizes the pty, so an 80x24 fallback here silently shrank the
    // pane back under the dialog. Caught on the live machine holding a working
    // pane at 24 rows while every other pane was at 60.
    const rendered = visiblePanes.get(paneId);
    let cols = rendered?.cols || DIALOG_SIZE.cols;
    let rows = rendered?.rows || DIALOG_SIZE.rows;

    await supervisor.sizingFor?.(paneId);

    // Pre-warm control with the renderer-reported size before tab/layout RPCs.
    if (!(controlledPaneId === paneId && supervisor.controller)) {
      beginAcquireControl(paneId, { cols, rows });
    }

    if (workspaceId) await focusWorkspace(workspaceId);
    const tabId = await findPaneTabId(paneId);
    if (tabId) {
      const tab = state.tabs.find((t) => t.tab_id === tabId);
      if (!tab || !tab.focused || tab.workspace_id !== (workspaceId || state.focusedWorkspaceId)) {
        await focusTab(tabId);
      }
      // A fresh tab's layout can lag its pane (live-caught): retry briefly so
      // the pane actually renders instead of leaving an empty grid.
      for (let attempt = 0; attempt < 10; attempt += 1) {
        if (state.layouts[tabId]?.panes?.length) break;
        await refreshLayout(tabId);
        if (state.layouts[tabId]?.panes?.length) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      controlledPaneTabId = tabId;
      const layout = layoutForTab(state.layouts, tabId);
      const paneLayout = layout?.panes?.find((p) => p.pane_id === paneId);
      const layoutCols = paneLayout?.rect?.width;
      const layoutRows = paneLayout?.rect?.height;
      if (layoutCols && layoutRows && (layoutCols !== cols || layoutRows !== rows)) {
        cols = layoutCols;
        rows = layoutRows;
        if (controlledPaneId === paneId) supervisor.resize(paneId, { cols, rows });
      }
    }

    // Daemon focus is UI state; control is already acquiring above.
    if (workspaceId && workspaceId !== state.focusedWorkspaceId) {
      await client.focusWorkspace(workspaceId);
      state = { ...state, focusedWorkspaceId: workspaceId };
      publish();
    }
    await client.focusPane(paneId);
    externalControl.delete(paneId);
    return { ok: true, paneId };
  };

  const paneInSnapshot = async (paneId) => {
    const res = await client.snapshot();
    const snap = res?.snapshot || res || {};
    return (snap.panes || []).some((pane) => pane.pane_id === paneId);
  };

  const pidAlive = (pid) => {
    if (!pid) return false;
    try { processKill(pid, 0); return true; }
    catch (error) {
      if (error?.code === 'ESRCH') return false;
      throw error;
    }
  };

  const verifyGone = async (paneId, shellPid = null) => {
    for (let attempt = 0; attempt < closePollAttempts; attempt += 1) {
      let panePresent = true;
      try { panePresent = await paneInSnapshot(paneId); } catch { /* retry */ }
      const processPresent = shellPid ? pidAlive(shellPid) : false;
      if (!panePresent && !processPresent) return true;
      if (attempt + 1 < closePollAttempts) await sleep(closePollIntervalMs);
    }
    return false;
  };

  // SIGTERM `target` (a negative pgid, or a bare pid), escalating to SIGKILL at
  // the poll midpoint, until `shellPid` is gone. Returns { gone, reason }.
  // Shared by the pane-signal fallback and the closePaneTab orphan reap so both
  // kill the same documented way.
  const killTarget = async (target, shellPid) => {
    try {
      processKill(target, 'SIGTERM');
    } catch (error) {
      if (error?.code !== 'ESRCH') return { gone: false, reason: `SIGTERM failed: ${error.message}` };
    }
    let processGone = !shellPid;
    for (let attempt = 0; attempt < closePollAttempts; attempt += 1) {
      if (!shellPid || !pidAlive(shellPid)) { processGone = true; break; }
      if (attempt === Math.floor(closePollAttempts / 2)) {
        // SIGTERM is ignorable (interactive shells ignore it); escalate.
        try { processKill(target, 'SIGKILL'); } catch { /* ESRCH is fine */ }
        if (shellPid && target !== shellPid) {
          try { processKill(shellPid, 'SIGKILL'); } catch { /* ESRCH is fine */ }
        }
      }
      if (attempt + 1 < closePollAttempts) await sleep(closePollIntervalMs);
    }
    return { gone: processGone };
  };

  const signalPane = async (paneId) => {
    let info;
    try {
      const res = await client.processInfo(paneId);
      info = res?.process_info || res?.processInfo || res;
    } catch (error) {
      return { ok: false, method: 'signal', verified: false, reason: `process info failed: ${error.message}` };
    }
    const shellPid = info?.shell_pid;
    const pgid = info?.foreground_process_group_id;
    const target = pgid ? -pgid : shellPid;
    if (!target) {
      return { ok: false, method: 'signal', verified: false, reason: 'no shell pid or process group found for pane' };
    }
    const { gone, reason } = await killTarget(target, shellPid);
    if (reason) return { ok: false, method: 'signal', verified: false, reason };
    if (!gone) {
      return { ok: false, method: 'signal', verified: false, reason: 'pane process survived SIGTERM and SIGKILL' };
    }
    // The daemon can keep a dead pane in its layout after the shell dies, and
    // the chip row only drops once the pane leaves the snapshot; reap it.
    try {
      if (await paneInSnapshot(paneId)) await client.closePane(paneId);
    } catch { /* best effort; verifyGone below is the arbiter */ }
    const verified = await verifyGone(paneId, shellPid);
    return verified
      ? { ok: true, method: 'signal', verified: true }
      : { ok: false, method: 'signal', verified: false, reason: 'pane process is dead but the pane did not leave the daemon snapshot' };
  };

  // Worker close from the chip menu. RPC acknowledgement is never success by
  // itself: each layer is followed by a fresh snapshot, then the documented
  // exact-process SIGTERM path if the daemon left the pane alive.
  const closePaneTab = async (paneId, { force = false } = {}) => {
    if (!client || !paneId) {
      return { ok: false, method: force ? 'signal' : 'pane', verified: false, reason: 'pane close unavailable' };
    }
    if (force) return signalPane(paneId);

    // Capture the pane's process BEFORE the close. A clean tab/pane close removes
    // the pane from the daemon but can ORPHAN its process: a worker's
    // `claude --resume` (and its MCP-server children) survives the pty teardown,
    // so pane-absence alone must never read as "worker killed". Once the pane is
    // gone processInfo can no longer resolve it, so the pid captured here is the
    // only handle left to verify the process actually died and reap it.
    let shellPid = null;
    let pgid = null;
    try {
      const res = await client.processInfo(paneId);
      const info = res?.process_info || res?.processInfo || res;
      shellPid = info?.shell_pid || null;
      pgid = info?.foreground_process_group_id || null;
    } catch { /* pane may already be gone; best effort */ }

    const tabId = await findPaneTabId(paneId);
    let method = tabId ? 'tab' : 'pane';
    try {
      if (tabId) {
        const tab = state.tabs.find((item) => item.tab_id === tabId);
        try {
          await client.closeTab(tabId);
        } catch (error) {
          if (/last tab/i.test(String(error?.message || '')) && tab?.workspace_id) {
            await client.closeWorkspace(tab.workspace_id);
          } else {
            throw error;
          }
        }
      } else {
        await client.closePane(paneId);
      }
      publish();
    } catch (error) {
      return { ok: false, method, verified: false, reason: error.message };
    }

    // Verified requires BOTH the pane gone AND, when the pid is known, the process
    // dead. A pane that leaves the snapshot while its process lives is a HALF
    // kill: escalate to an exact SIGTERM/SIGKILL on the captured target (the
    // process group so the worker's MCP children die with it), reap any lingering
    // pane, then re-verify.
    if (await verifyGone(paneId, shellPid)) return { ok: true, method, verified: true };
    if (shellPid && pidAlive(shellPid)) {
      const target = pgid ? -pgid : shellPid;
      const { gone } = await killTarget(target, shellPid);
      try {
        if (await paneInSnapshot(paneId)) await client.closePane(paneId);
      } catch { /* best effort; verifyGone below is the arbiter */ }
      if (gone && await verifyGone(paneId, shellPid)) {
        return { ok: true, method: `${method}+signal`, verified: true };
      }
      return { ok: false, method: `${method}+signal`, verified: false, reason: 'pane closed but its process survived SIGTERM and SIGKILL' };
    }
    return signalPane(paneId);
  };

  const connect = async () => {
    subscription?.close?.();
    client = makeClient({
      sessionSocketPath: options.sessionSocketPath,
      sessionStorePolicy: options.sessionStorePolicy,
      env: options.env,
    });
    {
      const boot = await client.bootstrap({
        onEvent: applyEvent,
        onResync: (freshSnapshot, { discarded }) => {
          if (discarded) console.log('terminal-bridge: resync after replay settle, discarded', discarded, 'events');
          seedFromSnapshot({ snapshot: freshSnapshot });
          publish();
        },
        onResyncError: (e) => emitter.emit('error', e),
      });
      subscription = boot.subscription;
      // Never crash the app on socket errors; reconnect on connection loss.
      subscription.on('error', (e) => emitter.emit('error', e));
      subscription.on('close', () => { if (!closed) scheduleReconnect(); });
      seedFromSnapshot(boot.snapshot);
      const tab = focusedTabForWorkspace(state.tabs, state.focusedWorkspaceId);
      if (tab?.tab_id && !state.layouts[tab.tab_id]) {
        await refreshLayout(tab.tab_id);
      } else {
        publish();
      }
    }
  };

  const start = async () => {
    try {
      await connect();
    } catch (error) {
      emitter.emit('error', error);
      publish();
    }
  };

  const close = () => {
    closed = true;
    clearTimeout(reconnectTimer);
    for (const timer of healTimers.values()) clearTimeout(timer);
    healTimers.clear();
    stopPaneSizeSweep();
    supervisor.detach();
    subscription?.close?.();
    subscription = null;
    client = null;
  };

  return {
    emitter,
    supervisor,
    start,
    close,
    reconnectNow,
    getState,
    setVisiblePanes,
    focusPane,
    blurPane,
    controlReady,
    holdControl,
    releaseControlHold,
    sendInput,
    sendInputAcked,
    readScreens,
    resizePane,
    ensureDialogSize,
    sizeAllPanes,
    startPaneSizeSweep,
    stopPaneSizeSweep,
    focusWorkspace,
    createWorkspace,
    closeWorkspace,
    focusTab,
    createTab,
    closeTab,
    renameTab,
    requestFocusPane,
    closePaneTab,
    seedFromSnapshot,
    applyEvent,
  };
}

module.exports = {
  createTerminalBridge,
  applyWorkspaceEvent,
  applyTabEvent,
  applyLayoutEvent,
  layoutsToMap,
  modeSequence,
};
