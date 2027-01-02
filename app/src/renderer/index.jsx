import { subSessionReadOnly } from '../shared/sub-sessions.js';
import { useSidebarState } from './sidebar/store.js';
import modelNames from '../shared/model-name.cjs';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { replyStore } from './stage/use-question-reply.js';
import { useScreenStatus } from './stage/ScreenControl.jsx';
import { useTerminalDialogs } from './stage/use-dialog-state.js';
import later from './stage/later.cjs';
import { lastReply } from './stage/step-rows.cjs';
import conversationTools from './stage/conversation-tools.cjs';
import replyTools from './stage/reply-tools.cjs';
import { revealMessage } from './stage/use-found-message.js';
import { Jump } from './jump/Jump.jsx';
import jumpModel from './jump/jump-model.cjs';
import { useRetainedAdds } from './RetainedAdds.jsx';
import panelRules from './panel/panel-model.cjs';
import { moveQuestions } from './side/Side.jsx';
import { usePanel } from './panel/use-panel.js';
import { useCallback } from './use-callback.js';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Sidebar } from './sidebar/Sidebar.jsx';
import { Stage } from './stage/Stage.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';
import { TitleBar } from './TitleBar.jsx';
import { ResizeGrips } from './ResizeGrips.jsx';
import { OrchPanel } from './orchestration/OrchPanel.jsx';
import { SayAll } from './stage/SayAll.jsx';
import { OrchProjectPicker } from './orchestration/OrchProjectPicker.jsx';
import { backgroundBusy, runStateCue } from '../shared/session-run-state.cjs';
import { quietSince, railStatus } from './sidebar/rail-status.cjs';
import { restPulse } from './pulse.js';
import { applyTranscriptUpdate } from '../shared/transcript-blocks.cjs';
import { OrchLiveRuns } from './orchestration/OrchLiveRuns.jsx';
import { ArtifactsView } from './artifacts/ArtifactsView.jsx';
import { TasksView } from './tasks/TasksView.jsx';
import { NotesView } from './notes/NotesView.jsx';
import { WhiteboardView } from './whiteboard/WhiteboardView.jsx';
import { useTasks, useToday } from './tasks/use-tasks.js';
import tasksModel from '../shared/tasks-model.cjs';
import { HelpOverlay } from './HelpOverlay.jsx';
import { PreferencesDialog } from './setup/PreferencesDialog.jsx';
import { ContextMenu } from './ContextMenu.jsx';
import firstCommandModel from './stage/first-command.cjs';
import { NewSessionConfig } from './NewSessionConfig.jsx';
import { watchProviderOptions } from './provider-options.cjs';
import { GeminiProjectNotice } from './needs/IslandCards.jsx';
import { resolveNewSessionDefaults } from './new-session-defaults.cjs';
import { recentProjects } from '../shared/recent-projects.cjs';
import { useTerminalBridge } from './terminal/useTerminalBridge.js';
import draftStore from './draft-store.cjs';
import { useDraftStore } from './use-draft-store.js';
import { appendTranscription } from './stage/command-bar-attachments.cjs';
import { useFileDrop } from './use-file-drop.js';
import { useVoiceAgent } from './voice/useVoiceAgent.js';
import voiceToolsModule from './voice/voice-tools.cjs';
import { createStallContext, installPerfWatch } from './perf-watch.js';
import { planProvisionalUpgrades } from './stage/provisional-upgrade.cjs';
import { createUnboundWatch } from './stage/unbound-watch.cjs';
import { terminalView } from './stage/terminal-view.cjs';
import { launchedRow, mergeLaunchMeta, recordLaunch, withLaunchFacts } from './stage/launch-meta.cjs';
import { bulkStage, finishedWindows, resolveStage, pickEviction, placeNewTile, placeBackgroundTile, placeDraggedTile } from './stage/stage-resolve.cjs';
import { externalLiveFromHeader } from '../shared/session-liveness.js';
import { ProfilesProvider, useProfiles } from './providers.js';
import { SetupGate } from './setup/SetupWizard.jsx';

const { emptyDraft, isEmptyDraft, resolveDraftAlias, textAfterSend } = draftStore;
import gridNav from './stage/grid-nav.cjs';
import unseenCompletions from './stage/unseen-completions.cjs';
import taskbarBadge from './stage/taskbar-badge.cjs';
import handoffChainLib from './stage/handoff-chain.cjs';
import * as sidebarModelShared from '../shared/sidebar-model.js';
import './styles.css';
import './reading-theme.css';
import './sharing.css';
import { WindowSwitch } from './stage/WindowSwitch.jsx';
import sharing from '../shared/sharing.cjs';
import sinceLine from './stage/since-line.cjs';
import terminalFont from './terminal/terminal-font.cjs';
import { appPreferences, subscribePreferences, applyPreferences, rememberedTheme, rememberedMode, preferenceWriter } from './app-preferences.cjs';

const {
  loadSeenStore, seedSeenStore, markSeen, attentionFor, badgeCounts, needsYouIds,
} = unseenCompletions;
const { TASKBAR_BADGE_COLORS, planTaskbarBadge, createTaskbarBadgeScheduler } = taskbarBadge;
// One scheduler for the renderer's lifetime: it remembers what the taskbar
// shows and which change is on its way (taskbar-badge.cjs).
const updateTaskbarBadge = createTaskbarBadgeScheduler({
  send: (payload) => window.harbor.badge?.set(payload),
  render: renderTaskbarBadge,
});
const { createChain, chainTick, chainSendResult } = handoffChainLib;
const { isOrchestrationCwd } = sidebarModelShared;

function renderTaskbarBadge(plan) {
  if (plan.kind === 'clear') return { dataUrl: null, description: plan.description };
  // The taskbar consumes a 16 CSS-pixel overlay. A 2x backing store keeps the
  // circle and type crisp at both 16 and 32 physical pixels.
  const logicalPx = 16;
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = logicalPx * scale;
  canvas.height = logicalPx * scale;
  const context = canvas.getContext('2d');
  context.scale(scale, scale);
  context.fillStyle = TASKBAR_BADGE_COLORS[plan.kind][0];
  context.beginPath();
  context.arc(8, 8, 7.5, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = TASKBAR_BADGE_COLORS[plan.kind][1];
  context.font = `700 ${plan.label.length > 1 ? 8 : 10}px Inter, sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(plan.label, 8, 8.25);
  return { dataUrl: canvas.toDataURL('image/png'), description: plan.description };
}

const TILE_STORE_KEY = 'harbor-slate-stage';
// Which sessions finished while Pat was away. See stage/unseen-completions.cjs
// for why this is a durable watermark rather than a watched transition.
const SEEN_STORE_KEY = 'harbor-seen';
const { addRecent } = jumpModel;
const JUMP_RECENT_KEY = 'harbor-jump-recent';
const readRecent = () => { try { const kept = JSON.parse(localStorage.getItem(JUMP_RECENT_KEY) || '[]'); return Array.isArray(kept) ? kept : []; } catch { return []; } };
const VIEW_STORE_KEY = 'harbor-view';
const VIEWS = ['agents', 'tasks', 'notes', 'board', 'orch', 'artifacts'];
const VIEW_NAMES = { agents: 'Agents', tasks: 'Tasks', notes: 'Notes', board: 'Board', orch: 'Orchestration', artifacts: 'Files' };
const NEW_SESSION_DEFAULT_KEY = 'harbor-new-session-default';
const STAGE_LAYOUT_KEY = 'harbor-stage-layout';
const MAX_TILES = 16;
const VOICE_TOOL_NAMES = voiceToolsModule.TOOL_NAMES;

// Electron wraps a main-process throw as "Error invoking remote method 'x':
// Error: <msg>". The wrapper is noise to a human reading the status bar (one
// read on 2026-08-12 looked like Harbor was broken rather than refusing);
// keep only the message.
function ipcErrorMessage(error) {
  return String(error?.message || error)
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

function readNewSessionDefault() {
  try {
    const stored = JSON.parse(localStorage.getItem(NEW_SESSION_DEFAULT_KEY) || 'null');
    return stored;
  } catch {
    return null;
  }
}

function startLagMonitor(processName) {
  let expected = performance.now();
  const samples = [];
  const tick = () => {
    const now = performance.now();
    const lag = Math.max(0, now - expected - 16);
    samples.push(lag);
    if (samples.length > 600) samples.shift();
    expected = now + 16;
    window.requestAnimationFrame(tick);
  };
  window.requestAnimationFrame(tick);
  window.__harborLagReport = () => {
    const sorted = [...samples].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] || 0;
    const avg = sorted.reduce((sum, v) => sum + v, 0) / (sorted.length || 1);
    return { process: processName, count: sorted.length, avgMs: avg, p95Ms: p95 };
  };
}

function announce(detail) {
  window.dispatchEvent(new CustomEvent('harbor-action', { detail }));
}

// A rebuild landed in dist/ while this window is running: say so, one click to
// load it. Closes the stale-build-on-screen gap for renderer changes.
function UpdateBanner() {
  const [visible, setVisible] = useState(false);
  useEffect(() => window.harbor.win?.onUpdateAvailable?.(() => setVisible(true)), []);
  if (!visible) return null;
  return (
    <div className="update-banner" role="status">
      <span>A newer Harbor build is on disk. Restart to use it (applies every fix, not just the UI).</span>
      <span className="update-banner-actions">
        <button type="button" className="update-banner-btn" onClick={() => window.harbor.win?.menuAction?.('restart')}>
          Restart now
        </button>
        <button type="button" className="update-banner-dismiss" aria-label="Dismiss" onClick={() => setVisible(false)}>
          &times;
        </button>
      </span>
    </div>
  );
}

function restoreTiles() {
  try {
    const raw = JSON.parse(localStorage.getItem(TILE_STORE_KEY) || 'null');
    if (!raw || !Array.isArray(raw.tiles)) return { tiles: [], selectedId: null, focusedId: null };
    const used = new Set();
    const seenSessionIds = new Set();
    const tiles = raw.tiles.slice(0, MAX_TILES).map((t, i) => {
      const sessionId = String(t.sessionId);
      if (seenSessionIds.has(sessionId)) return null;
      seenSessionIds.add(sessionId);
      let slot = Number.isInteger(t.slot) && t.slot >= 0 && t.slot < MAX_TILES && !used.has(t.slot)
        ? t.slot : null;
      if (slot === null) { slot = 0; while (used.has(slot)) slot += 1; }
      used.add(slot);
      return { sessionId, tty: false, lastSel: 0, slot };
    }).filter(Boolean);
    return {
      tiles,
      selectedId: raw.selectedId || raw.tiles[0]?.sessionId || null,
      focusedId: tiles.some((t) => t.sessionId === raw.focusedId) ? raw.focusedId : null,
    };
  } catch {
    return { tiles: [], selectedId: null, focusedId: null };
  }
}

function readStoredStageLayout() {
  try {
    const stored = localStorage.getItem(STAGE_LAYOUT_KEY);
    return gridNav.STAGE_LAYOUTS.includes(stored) ? stored : 'tiles';
  } catch {
    return 'tiles';
  }
}

function readStoredView() {
  try {
    const stored = localStorage.getItem(VIEW_STORE_KEY);
    return VIEWS.includes(stored) ? stored : 'agents';
  } catch {
    return 'agents';
  }
}

function App() {
  const preferences = React.useSyncExternalStore(subscribePreferences, appPreferences);
  const concealed = preferences.hideContents !== 'off';
  const { profiles, defaultProfileId } = useProfiles();
  const sidebarState = useSidebarState();
  const [appTestModel, setAppTestModel] = useState(null);
  const sidebarModel = appTestModel || sidebarState.model;
  const sidebarModelLoaded = appTestModel != null || sidebarState.loaded;
  const [view, setViewState] = useState(readStoredView);
  const [stageLayout, setStageLayout] = useState(readStoredStageLayout);
  const [gridSize, setGridSize] = useState(null);
  const [starts, setStarts] = useState(() => {
    try { return recentProjects(JSON.parse(localStorage.getItem('harbor-starts') || '[]')); } catch { return []; }
  });
  const chooseStageLayout = useCallback((next) => {
    setStageLayout(next);
    try { localStorage.setItem(STAGE_LAYOUT_KEY, next); } catch { /* layout just won't restore */ }
  }, []);
  // Defaults TRUE so the tab never flickers away for the overwhelming majority
  // who have orchestration on; only an explicit false from config removes it.
  const [orchEnabled, setOrchEnabled] = useState(true);
  const [orchProject, setOrchProject] = useState(null);
  const [delegationFocus, setDelegationFocus] = useState(null);
  const [orchSummaries, setOrchSummaries] = useState({});
  const [helpOpen, setHelpOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const toggleJump = useCallback(() => setJumpOpen((open) => !open), []);
  const [shareError, setShareError] = useState(false);
  useEffect(() => {
    const error = () => setShareError(true);
    const clear = () => setShareError(false);
    window.addEventListener('harbor-sharing-saved', clear);
    window.addEventListener('harbor-sharing-error', error);
    return () => {
      window.removeEventListener('harbor-sharing-error', error);
      window.removeEventListener('harbor-sharing-saved', clear);
    };
  }, []);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [links, setLinks] = useState({});
  const [stage, setStage] = useState(restoreTiles);
  const [orchSessions, setOrchSessions] = useState(() => new Map());
  const [transcripts, setTranscripts] = useState(() => new Map());
  const [sendStates, setSendStates] = useState(() => new Map());
  const [configRequest, setConfigRequest] = useState(null);
  const searchRef = useRef(null);
  const pinnedTestModelRef = useRef(false);
  // Facts about launches this window initiated (account, cwd, model, effort),
  // keyed by the launched id; synthesis source for windows the model can't
  // describe yet. A ref, because most readers are event handlers, so anything
  // RENDERED from it needs an explicit version bump to repaint (the alternative,
  // waiting for the next sidebar update to churn the memo, is how a chip sits
  // stale for seconds after Harbor already knows better).
  const launchMetaRef = useRef(new Map());
  const firstCommands = useRef(new Map());
  const consumeFirst = useCallback(ticket => {
    for (const [key, pending] of firstCommands.current) {
      if (pending === ticket) {
        firstCommands.current.delete(key);
        bumpLaunchFacts();
      }
    }
  }, []);
  const [launchFactsVersion, setLaunchFactsVersion] = useState(0);
  const bumpLaunchFacts = useCallback(() => setLaunchFactsVersion((n) => n + 1), []);
  // The launch carries an ALIAS ('opus'); the chip should read like every other
  // chip ('Opus 5'). The new-session registry is where that label already comes
  // from, so the popover and the chip cannot disagree about what a model is
  // called, and an unknown value renders as itself rather than as nothing.
  const [newSessionOptions, setNewSessionOptions] = useState(null);
  useEffect(() => {
    return watchProviderOptions({ api: window.harbor, onOptions: setNewSessionOptions });
  }, []);
  const modelLabel = useCallback((model, provider = 'claude') => {
    if (!model || model === 'default') return null;
    const rows = newSessionOptions?.providers?.[provider]?.models || [];
    return rows.find((row) => row.value === model)?.label || modelNames.modelName(model);
  }, [newSessionOptions]);
  const bridge = useTerminalBridge();
  const { getDraft, patchDraft, clearDraft, renameDraft } = useDraftStore();
  const getDraftRef = useRef(getDraft);
  getDraftRef.current = getDraft;
  // provisional session id -> the real UUID it upgraded to. A dictation started
  // in a brand-new session captures its provisional id; by the time Whisper
  // returns, the draft may have been renamed to the real id, so appendSessionDraft
  // resolves through this before writing, or the transcript lands on a dead id
  // (2026-09-03 round-2 fix).
  const draftAliasRef = useRef(new Map());
  // The last draft that went along with a window into another Gemini conversation: { from, to, at }.
  const movedDraftRef = useRef(null);
  // Tasks live at the app root rather than inside their view, because the tab
  // itself carries the "something is due" badge and has to know without the
  // view being open.
  const tasks = useTasks();
  const today = useToday();
  const taskAlert = useMemo(() => {
    if (!tasks.doc) return 0;
    const stats = tasksModel.counts(tasks.doc, today);
    return stats.overdue + stats.dueToday;
  }, [tasks.doc, today]);

  // `tiles`, `selectedId` and `focusedId` are DERIVED from the persisted stage
  // further down (after sessionsById exists), never read raw: see resolveStage.

  const setView = useCallback((next) => {
    if (!VIEWS.includes(next)) return;
    if (next === 'orch' && !orchEnabled) return;
    setViewState(next);
    try { localStorage.setItem(VIEW_STORE_KEY, next); } catch { /* view just won't restore */ }
  }, [orchEnabled]);

  // Orchestration is optional. Read what setup decided, and if it is off, make
  // the Orch view unreachable rather than merely unadvertised: a stored view of
  // 'orch' from before it was disabled would otherwise restore straight into a
  // panel with no launcher behind it, which is exactly the dead end the tab was
  // removed to prevent.
  useEffect(() => {
    let active = true;
    window.harbor.setup?.state?.()
      .then((state) => { if (active) setOrchEnabled(state?.orchestrationEnabled !== false); })
      .catch(() => { /* absent channel means an older config: leave it enabled */ });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (orchEnabled || view !== 'orch') return;
    setOrchProject(null);
    setViewState('agents');
    try { localStorage.setItem(VIEW_STORE_KEY, 'agents'); } catch { /* best effort */ }
  }, [orchEnabled, view]);

  // The in-window Orch buttons land directly on a project's
  // panel; the title-bar toggle lands on the picker.
  const openOrch = useCallback((proj) => {
    if (!orchEnabled) return;
    setOrchProject(proj || null);
    setViewState('orch');
    try { localStorage.setItem(VIEW_STORE_KEY, 'orch'); } catch { /* best effort */ }
  }, [orchEnabled]);

  // Harness only. The monitor is a requestAnimationFrame loop that never ends,
  // so in the real app it woke the main thread at the display rate (240 times a
  // second on Pat's panel) for a report only harnesses read. The e2e specs get
  // it from boot; --verify-terminal and the drive scripts ask for it.
  useEffect(() => {
    window.__harborLagStart = () => { if (!window.__harborLagReport) startLagMonitor('renderer'); };
    if (window.harbor?.e2e) window.__harborLagStart();
  }, []);

  // Input flight recorder: every pointer gesture and drag decision lands in
  // ~/.cache/harbor/input-diag.jsonl so a report of a drag doing nothing can
  // be read from disk instead of guessed at. Tiny, silent, always on.
  useEffect(() => {
    const buffer = [];
    window.__harborDiag = { push: (e) => { buffer.push({ ...e, at: Date.now() }); } };
    const rec = (e) => buffer.push({
      k: e.type,
      pointerType: e.pointerType,
      button: e.button,
      target: String(e.target?.className || e.target?.nodeName || '?').slice(0, 50),
      x: Math.round(e.clientX || 0),
      y: Math.round(e.clientY || 0),
      at: Date.now(),
    });
    for (const t of ['pointerdown', 'pointerup', 'pointercancel']) window.addEventListener(t, rec, true);
    const timer = setInterval(() => {
      if (!buffer.length) return;
      const batch = buffer.splice(0, buffer.length);
      window.harbor.diag?.log(batch);
    }, 1500);
    return () => {
      clearInterval(timer);
      for (const t of ['pointerdown', 'pointerup', 'pointercancel']) window.removeEventListener(t, rec, true);
      delete window.__harborDiag;
    };
  }, []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'F1') {
        event.preventDefault();
        event.stopPropagation();
        setHelpOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  useEffect(() => {
    window.__openOrchForTest = (proj) => openOrch(proj);
    if (window.harbor.e2e) {
      // A test-injected model is sticky: real sidebar pushes must not clobber
      // it mid-test (the harness daemon publishes within milliseconds of boot).
      window.__setSidebarModelForTest = (model) => {
        pinnedTestModelRef.current = model != null;
        // null releases the pin and restores reality, so a fabrication cannot
        // leak a stale model into every scenario that runs after it.
        setAppTestModel(model);
      };
      // Pending hook-lane questions, permission prompts and send states, so a
      // capture drive can draw the cards without a live CLI behind them.
      window.__setAsksForTest = (list) => setAsks(Array.isArray(list) ? list : []);
      window.__setSendStateForTest = (sessionId, state) => setSendStates((prev) => {
        const next = new Map(prev);
        if (state) next.set(sessionId, state); else next.delete(sessionId);
        return next;
      });
      window.__setTranscriptForTest = (sessionId, data) => {
        setTranscripts((prev) => {
          const next = new Map(prev);
          next.set(sessionId, {
            blocks: data?.blocks || [],
            header: data?.header || null,
            missing: data?.missing,
          });
          return next;
        });
      };
    }
    return () => {
      delete window.__openOrchForTest;
      delete window.__setSidebarModelForTest;
      delete window.__setTranscriptForTest;
      delete window.__setAsksForTest;
      delete window.__setSendStateForTest;
    };
  }, [openOrch]);

  useEffect(() => {
    window.harbor.links.get().then(setLinks).catch(() => {});
    return window.harbor.links.onUpdate(setLinks);
  }, []);

  // Questions that arrived through the hook lane (main/providers/ask-inbox.js):
  // the pending set, keyed by session, drives the form in the window and the
  // amber "needs your answer" cue in the rail. Nothing here reads a pty.
  const [asks, setAsks] = useState([]);
  useEffect(() => { replyStore.reconcile(asks); }, [asks]);
  useEffect(() => {
    if (!window.harbor.asks) return undefined;
    window.harbor.asks.list().then((list) => setAsks(Array.isArray(list) ? list : [])).catch(() => {});
    return window.harbor.asks.onChanged((list) => setAsks(Array.isArray(list) ? list : []));
  }, []);
  const terminalDialogs = useTerminalDialogs();
  const asksBySession = useMemo(() => {
    const map = new Map();
    for (const ask of asks) if (ask?.sessionId && !ask.answered && !map.has(ask.sessionId)) map.set(ask.sessionId, ask);
    return map;
  }, [asks]);

  // Every session by id, workers included: tiles resolve their session facts
  // (title, project, account, live pane) straight from the sidebar model.
  const { sessionsById, railIds, workers } = useMemo(() => {
    const railIds = new Set();
    const workers = [];
    const map = new Map(orchSessions);
    for (const project of sidebarModel.projects || []) {
      for (const session of project.sessions || []) {
        map.set(session.id, session);
        railIds.add(session.id);
        if (session.isLive && session.isChildTask && session.paneId) workers.push(session);
      }
    }
    return { sessionsById: map, railIds, workers };
  }, [sidebarModel, orchSessions]);

  // Opened sub-sessions are fetched individually, never smuggled back into
  // rail history. Restored windows recover the same way after a reload.
  const missingRailSessions = useMemo(() => {
    return stage.tiles.map((tile) => tile.sessionId).filter((id) => !railIds.has(id)).join('\n');
  }, [stage.tiles, railIds]);
  useEffect(() => {
    let active = true;
    const wanted = missingRailSessions ? missingRailSessions.split('\n') : [];
    const refresh = () => Promise.all(wanted.map(async (sessionId) => {
      const row = await window.harbor.orchestration.getSession?.(sessionId).catch(() => null);
      if (active && row) setOrchSessions((previous) => new Map(previous).set(row.id, row));
    }));
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => { active = false; clearInterval(timer); };
  }, [missingRailSessions]);



  // ---- the stage the app operates on, resolved from the persisted store ----
  // A tile is resolvable when the model names its session, or when it is a
  // synthetic window the model cannot know yet (a pane-keyed provisional, a
  // just-launched session). Everything downstream (the grid, keyboard nav,
  // transcript subscriptions, the command bar target) sees only resolvable
  // tiles; the STORE keeps the rest, hidden, until their sessions return.
  // Live-caught 2026-09-04: the old cull-and-persist wiped fourteen open
  // windows over a model that was short for one refresh. Never delete a
  // persisted tile from a model snapshot again (stage-resolve.cjs).
  const isTileResolvable = useCallback((id) => (
    id.startsWith('pane:') || id.startsWith('live:') || launchMetaRef.current.has(id) || sessionsById.has(id)
  // launchFactsVersion is the signal that launchMetaRef changed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [sessionsById, launchFactsVersion]);
  const isTileResolvableRef = useRef(isTileResolvable);
  isTileResolvableRef.current = isTileResolvable;
  const resolvedStage = useMemo(() => resolveStage({
    tiles: stage.tiles,
    selectedId: stage.selectedId,
    focusedId: stage.focusedId || null,
    isResolvable: isTileResolvable,
  }), [stage, isTileResolvable]);
  const { tiles, selectedId, focusedId } = resolvedStage;
  const panel = usePanel();
  const renameSession = useCallback((from, to) => {
    if (from === to) return;
    firstCommandModel.move(firstCommands.current, from, to);
    renameDraft(from, to);
    draftAliasRef.current.set(from, to);
    moveQuestions(from, to);
    panel.rename(from, to);
  }, [renameDraft, panel.rename]);

  // ---- "finished while you were away" ----------------------------------
  // The store is seeded ONCE, on first run, so shipping this does not light up
  // every session already in the rail. Everything after that is a comparison
  // between the session's transcript clock and the last time Pat looked at it,
  // which is the only formulation that survives Harbor being closed.
  const [seenStore, setSeenStore] = useState(() => {
    try {
      return seedSeenStore(loadSeenStore(JSON.parse(localStorage.getItem(SEEN_STORE_KEY) || 'null')), Date.now());
    } catch {
      return seedSeenStore(loadSeenStore(null), Date.now());
    }
  });
  useEffect(() => {
    try { localStorage.setItem(SEEN_STORE_KEY, JSON.stringify(seenStore)); } catch { /* quota */ }
  }, [seenStore]);

  // Looking at a session IS checking it: the mark is refreshed on every update
  // while it stays selected, so a turn that finishes in the window Pat is
  // watching never gets a badge the moment he looks away.
  useEffect(() => {
    if (!selectedId || view !== 'agents' || preferences.hideContents === 'all') return;
    setSeenStore((prev) => markSeen(prev, selectedId, Date.now()));
  }, [selectedId, transcripts, sidebarModel, view, preferences.hideContents]);

  // The "New since you looked" line keeps its own times (since-line.cjs).
  const [looks, setLooks] = useState(() => sinceLine.start(seenStore));
  const [keyboard, setKeyboard] = useState(() => document.hasFocus());
  useEffect(() => {
    const read = () => setKeyboard(document.hasFocus());
    window.addEventListener('focus', read);
    window.addEventListener('blur', read);
    return () => { window.removeEventListener('focus', read); window.removeEventListener('blur', read); };
  }, []);
  const readable = view === 'agents' && preferences.hideContents !== 'all' ? selectedId : null;
  useEffect(() => {
    setLooks((prev) => sinceLine.look(prev, keyboard ? readable : null, Date.now(), { away: !keyboard }));
  }, [keyboard, readable]);

  const resolvePane = useCallback((session) => {
    if (session?.paneId) return { paneId: session.paneId, workspaceId: session.workspaceId };
    const link = links[session?.id];
    return link?.paneId ? { paneId: link.paneId, workspaceId: link.workspaceId } : null;
  }, [links]);

  // "Live outside Harbor": the transcript is hot but no daemon pane exists;
  // a Ptyxis-run claude. The header policy (beacon-dead outranks a stale
  // working flag) lives in shared/session-liveness so it is unit-tested.
  const isExternalLive = useCallback((session) => {
    if (resolvePane(session)) return false;
    return externalLiveFromHeader(transcripts.get(session.id)?.header, Date.now(), links[session?.id]?.endedAt);
  }, [resolvePane, transcripts, links]);

  // ---- stage state ----
  const persist = (next) => {
    try {
      localStorage.setItem(TILE_STORE_KEY, JSON.stringify({
        tiles: next.tiles.map((t) => ({ sessionId: t.sessionId, slot: t.slot })),
        selectedId: next.selectedId,
        focusedId: next.focusedId || null,
      }));
    } catch { /* storage full/blocked: stage just won't restore */ }
  };

  const setStagePersist = (updater) => {
    setStage((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      persist(next);
      return next;
    });
  };

  const openSession = useCallback((session, preferredSlot, { background = false, reading = false } = {}) => {
    if (!session?.id || (session.isWindowsEra && !reading)) return;
    if (background) {
      setStagePersist((prev) => placeBackgroundTile(prev, session.id, { isResolvable: isTileResolvableRef.current, maxTiles: MAX_TILES }));
      return;
    }
    // Opening a window from any view lands on the stage; a window opened into
    // a hidden view would read as a dead click.
    setView('agents');
    setStagePersist((prev) => {
      const existing = prev.tiles.find((t) => t.sessionId === session.id);
      const focus = reading && prev.focusedId ? { focusedId: session.id } : {};
      if (existing) {
        return { ...prev, ...focus, selectedId: session.id, tiles: prev.tiles.map((t) => (t === existing ? { ...t, ...(reading && { tty: false }), lastSel: Date.now() } : t)) };
      }
      let tiles = [...prev.tiles];
      if (tiles.length >= MAX_TILES) {
        // Make room: a hidden tile (its session absent from the model) goes
        // first, then the least-recently-selected window that is not the
        // active one. This is the ONLY place, besides an explicit close,
        // that removes a tile from the store.
        const evict = pickEviction({ tiles, selectedId: prev.selectedId, isResolvable: isTileResolvableRef.current });
        tiles = tiles.filter((t) => t !== evict);
      }
      tiles = placeNewTile({
        tiles,
        tile: { sessionId: session.id, tty: false, lastSel: Date.now() },
        preferredSlot,
        isResolvable: isTileResolvableRef.current,
        maxTiles: MAX_TILES,
      });
      return { ...prev, ...focus, tiles, selectedId: session.id };
    });
  }, [setView]);

  const closeTile = useCallback((sessionId) => {
    if (panel.open && sessionId === selectedId) panel.close();
    setStagePersist((prev) => {
      // Preserve the survivors' current visual order (including drag moves),
      // then remove any gap left by the closed window. Sparse slots are useful
      // while arranging windows, but should not survive a close.
      const tiles = prev.tiles
        .filter((t) => t.sessionId !== sessionId)
        .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))
        .map((tile, slot) => (tile.slot === slot ? tile : { ...tile, slot }));
      const selectedId = prev.selectedId === sessionId
        ? (tiles[tiles.length - 1]?.sessionId || null)
        : prev.selectedId;
      const focusedId = prev.focusedId === sessionId ? null : prev.focusedId;
      if (tiles.length === prev.tiles.length) return prev;
      return { ...prev, tiles, selectedId, focusedId, justClosed: {
        tiles: prev.tiles, closed: [sessionId], selectedId: prev.selectedId, focusedId: prev.focusedId,
      } };
    });
  }, [panel.open, panel.close, selectedId]);

  const selectTile = useCallback((sessionId) => {
    setStagePersist((prev) => (prev.selectedId === sessionId
      ? prev
      : {
        ...prev,
        selectedId: sessionId,
        // In focus mode, switching windows (Ctrl+N, rail click) moves the
        // focus with the selection: the alternative is selecting an invisible
        // window, which reads as a dead command bar.
        focusedId: prev.focusedId ? sessionId : prev.focusedId,
        tiles: prev.tiles.map((t) => (t.sessionId === sessionId ? { ...t, lastSel: Date.now() } : t)),
      }));
  }, []);

  const toggleFocus = useCallback((sessionId) => {
    setStagePersist((prev) => ({
      ...prev,
      focusedId: prev.focusedId === sessionId ? null : sessionId,
      selectedId: sessionId,
      tiles: prev.tiles.map((t) => (t.sessionId === sessionId ? { ...t, lastSel: Date.now() } : t)),
    }));
  }, []);

  // Harness hook: open a session window by id without depending on which rows
  // the virtualized rail currently renders.
  useEffect(() => {
    window.__harborOpenSession = (id) => openSession({ id });
    return () => { delete window.__harborOpenSession; };
  }, [openSession]);

  const toggleTty = useCallback((sessionId) => {
    setStagePersist((prev) => ({
      ...prev,
      tiles: prev.tiles.map((t) => (t.sessionId === sessionId ? { ...t, tty: !t.tty } : t)),
    }));
  }, []);

  // There is deliberately NO effect here that removes tiles whose session is
  // missing from the model. That effect existed until 2026-09-04, meant to
  // run once real data was in, and the first model to arrive is not always real
  // data: a boot whose history refresh failed, a get-state that rejected, an
  // index pass that skipped a project. Each of those shrank the model for one
  // update, the cull persisted the shrink, and Pat opened Harbor to "Nothing
  // on the stage" over fourteen live sessions. Absent tiles are now hidden by
  // resolveStage above and come back with their sessions.

  // A provisional window adopts its real session id from the MODEL, not only
  // from the launch that opened it.
  //
  // A new session opens as a `pane:<paneId>` window Pat can type into at once,
  // and the id upgrade was emitted only by the launch flow, which watches for a
  // fresh transcript for 45 seconds and then gives up. Live-caught 2026-07-28,
  // and it looked exactly like lost work: he composed for twenty minutes, and
  // by the time he pressed Enter nobody was watching. The send landed and a
  // real session went to work on it, but the window kept the provisional id,
  // and provisional ids are excluded from transcript subscriptions, so it sat
  // on "Fresh session. Type below to start it." while his message ran out of
  // sight.
  //
  // The sidebar model carries the daemon's own pane-to-session pairing and
  // arrives continuously, so reading it here has no timeout to outlive and no
  // startup race to lose: a window already sitting wrong heals on the next
  // update. Doing this in the renderer instead of over IPC is deliberate; the
  // main-side version announced the pairing once, before the renderer had
  // restored its stage, and then never again.
  useEffect(() => {
    if (!sidebarModelLoaded) return;
    const plan = planProvisionalUpgrades({ ...stage, sessions: sessionsById.values() });
    if (!plan) return;
    for (const [from, to] of plan.renames) renameSession(from, to);
    setStagePersist((prev) => {
      const current = prev === stage ? plan : planProvisionalUpgrades({ ...prev, sessions: sessionsById.values() });
      return current ? { ...prev, tiles: current.tiles, selectedId: current.selectedId, focusedId: current.focusedId } : prev;
    });
  }, [sidebarModelLoaded, sessionsById, stage, renameSession]);

  // ---- transcript subscriptions follow the open tile set ----
  const openTranscriptsRef = useRef(new Map());
  const [transcriptRetry, setTranscriptRetry] = useState(0);
  useEffect(() => {
    window.harbor.transcript.select({ sessionId: selectedId }).catch(() => {});
  }, [selectedId]);
  useEffect(() => {
    const want = new Set(tiles.map((t) => t.sessionId)
      .filter((id) => !String(id).startsWith('live:') && !String(id).startsWith('pane:')));
    const ordered = [...want].sort((a, b) => Number(b === selectedId) - Number(a === selectedId));
    for (const id of ordered) {
      if (!openTranscriptsRef.current.has(id)) {
        const ticket = {};
        openTranscriptsRef.current.set(id, ticket);
        const session = sessionsById.get(id);
        const launch = launchMetaRef.current.get(id);
        window.harbor.transcript.open({
          sessionId: id,
          provider: session?.provider || launch?.provider || 'claude',
          cwd: session?.cwd || launch?.cwd || null,
          model: launch?.model || null,
        }).then((res) => {
          if (openTranscriptsRef.current.get(id) !== ticket) return res?.ok;
          // No transcript on disk (a live session that has not spoken yet):
          // say so instead of showing "Loading…" forever.
          if (res && res.ok === false) {
            setTranscripts((prev) => {
              const next = new Map(prev);
              if (!next.has(id)) next.set(id, { blocks: [], header: null, missing: true });
              return next;
            });
            // ...but "not yet" is not "never". A brand-new session writes its
            // transcript on its FIRST MESSAGE, so an open attempted before that
            // legitimately fails, and this used to be permanent: the id stayed
            // in the open set, nothing retried, and the window sat on "No
            // transcript yet" while the session filled up out of sight
            // (live-caught twice on 2026-07-28). Forget it so the next pass
            // tries again.
            openTranscriptsRef.current.delete(id);
          }
          return res?.ok;
        }).catch(() => {
          if (openTranscriptsRef.current.get(id) === ticket) openTranscriptsRef.current.delete(id);
        });
      }
    }
    for (const id of openTranscriptsRef.current.keys()) {
      if (!want.has(id)) {
        openTranscriptsRef.current.delete(id);
        // Main owns the pending reference even during discovery. Release
        // it now so a closed window never waits for a scan slot.
        window.harbor.transcript.close({ sessionId: id }).catch(() => {});
        setTranscripts((prev) => {
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
        // A closed window's launch metadata and dictation alias are dead with
        // it; both Maps were only ever written, never deleted, so they grew for
        // the life of the process as sessions came and went (2026-09-06 leak
        // sweep). Release them here, on the same pass that forgets the transcript.
        firstCommands.current.delete(id);
        launchMetaRef.current.delete(id);
        draftAliasRef.current.delete(id);
      }
    }
  }, [tiles, sessionsById, transcriptRetry, selectedId]);

  // Re-run the open pass on a slow tick, so a transcript that appears after its
  // window opened is picked up even when nothing else in the model changes.
  useEffect(() => {
    const timer = setInterval(() => setTranscriptRetry((n) => n + 1), 3000);
    return () => clearInterval(timer);
  }, []);
  // A window stuck without its conversation for 45 s leaves a line in the perf
  // log saying which half held it (stage/unbound-watch.cjs).
  const unboundWatchRef = useRef(null);
  if (!unboundWatchRef.current) unboundWatchRef.current = createUnboundWatch();
  useEffect(() => {
    for (const event of unboundWatchRef.current({ tiles, transcripts, sessions: sessionsById, now: Date.now() })) {
      window.harbor.perf?.stall?.({ ...event, at: new Date().toISOString() });
    }
    // Checked on the retry tick only; the tick re-reads the current values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transcriptRetry]);

  // Renderer stall capture: cheap always-on, so the next freeze Pat hits leaves
  // a measurement behind (see perf-watch.js).
  const stallContext = useRef(null);
  if (!stallContext.current) stallContext.current = createStallContext();
  useEffect(() => installPerfWatch(stallContext.current), []);

  useEffect(() => window.harbor.transcript.onUpdate((update) => {
    if (!openTranscriptsRef.current.has(update.sessionId)) return;
    stallContext.current.noteTranscript();
    setTranscripts((prev) => {
      const next = new Map(prev);
      const current = next.get(update.sessionId) || { blocks: [], header: null };
      const blocks = applyTranscriptUpdate(current.blocks, update);
      next.set(update.sessionId, { blocks, header: update.header || current.header });
      return next;
    });
  }), []);

  // Heap decomposition cross-check (2026-09-06). The renderer OOMs with the DOM
  // flat, so the leak is JS objects; this measures how much of the heap the
  // transcripts state actually accounts for. If these bytes stay small while
  // usedHeapMB climbs to the ceiling, the leak is provably OUTSIDE the
  // transcripts Map (points at a per-update accumulator elsewhere); if they
  // track it, the Map is not as bounded as believed. Every 30s off a ref, so it
  // never runs on the ~2/sec update path.
  const transcriptsRef = useRef(transcripts);
  transcriptsRef.current = transcripts;
  useEffect(() => {
    const report = window.harbor?.perf?.stall;
    if (typeof report !== 'function') return undefined;
    const timer = setInterval(() => {
      let sessions = 0; let blocks = 0; let textBytes = 0; let imageBytes = 0; let imageBlocks = 0;
      for (const data of transcriptsRef.current.values()) {
        sessions += 1;
        for (const b of (data?.blocks || [])) {
          blocks += 1;
          if (b.text) textBytes += b.text.length;
          if (b.images?.length) { imageBlocks += 1; for (const img of b.images) imageBytes += (img.size || img.dataUri?.length || 0); }
        }
      }
      try {
        report({ kind: 'transcript-size', at: new Date().toISOString(), context: {
          sessions, blocks, imageBlocks,
          textMB: Math.round(textBytes / 1048576), imageMB: Math.round(imageBytes / 1048576),
        } });
      } catch { /* logging must never break the app */ }
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  // ---- send status ----
  useEffect(() => window.harbor.session.onSendStatus((status) => {
    stallContext.current?.noteStatus();
    if (window.__harborUiDebug) console.log('[ui] status arrived', JSON.stringify(status), Date.now());
    setSendStates((prev) => {
      const next = new Map(prev);
      next.set(status.sessionId, status);
      return next;
    });
    if (status.phase === 'sent') {
      setLooks((prev) => sinceLine.answered(prev, [status.sessionId], Date.now()));
      setTimeout(() => setSendStates((prev) => {
        if (prev.get(status.sessionId)?.phase !== 'sent') return prev;
        const next = new Map(prev);
        next.delete(status.sessionId);
        return next;
      }), 2500);
    }
  }), []);

  // A launch the main process completed (new session or resume) opens its
  // window without further clicks; the fresh session is never invisible.
  // New sessions arrive twice: a provisional pane-keyed window first (Claude
  // writes no transcript until the first message), then an in-place UPGRADE
  // to the real session id once the transcript materializes.
  useEffect(() => window.harbor.session.onLaunched((info) => {
    if (info.cwd && !info.resumed && !info.replacesKey && !info.background) {
      setStarts(old => recentProjects([{ cwd: info.cwd, at: Date.now() }, ...old]));
    }
    // The upgrade carries the launch config FORWARD onto the real id. A window
    // learns that id two ways, and only one of them knows what it was launched
    // with: the launch flow's own event has model/effort, the daemon's
    // pane-to-session pairing has neither and can arrive first (2026-08-02: new
    // sessions showed no model at all). Merging keeps
    // the chip honest for the whole stretch before the first message writes a
    // transcript to read it from.
    if (info.resumed) firstCommands.current.delete(info.sessionId);
    else if (info.firstCommand && !info.replacesKey) firstCommands.current.set(info.sessionId, { command: info.firstCommand });
    recordLaunch(launchMetaRef.current, info);
    bumpLaunchFacts();
    if (info.replacesKey) {
      // The draft moves WITH the window. Drafts key to the session id, so an
      // id upgrade orphaned whatever Pat had typed into the provisional window
      // and the composer, reading the new id, blanked itself mid-sentence
      // (2026-07-27). This runs before the id swap so the text is already under
      // the new key when the composer re-reads it.
      // A conversation switch (/clear, /resume in the window) leaves the old conversation a row of its own, so no alias leads away
      // from it. What stands in the box goes along with the box, as everywhere else: words typed while the switch was on its
      // way were gone from it (2026-12-31). A draft the other conversation already has stays, and then this one waits where
      // it was written.
      if (info.provider === 'gemini' && /^(pane|live):/.test(info.sessionId)) draftAliasRef.current.delete(info.sessionId);
      if (!['gemini', 'claude'].includes(info.provider) || /^(pane|live):/.test(info.replacesKey)) renameSession(info.replacesKey, info.sessionId);
      else if (isEmptyDraft(getDraftRef.current(info.sessionId))) {
        renameDraft(info.replacesKey, info.sessionId);
        movedDraftRef.current = { from: info.replacesKey, to: info.sessionId, at: Date.now() };
      }
      setStage((prev) => {
        // Pat closed the provisional window: do not resurrect it.
        if (!prev.tiles.some((t) => t.sessionId === info.replacesKey)) return prev;
        // A window for the real id may ALREADY be open (he reopened the session
        // from the rail while its launch was still provisional). Upgrading
        // blindly then leaves two windows claiming one session, which is a
        // broken state: two transcripts of the same file, two composers, two
        // drafts, and every `[data-session-id]` lookup ambiguous. The upgraded
        // window wins the id and the older duplicate goes, because the upgraded
        // one is the one Pat has been typing into. Gate-caught 2026-07-28.
        const upgraded = prev.tiles
          .filter((t) => t.sessionId !== info.sessionId || t.sessionId === info.replacesKey)
          .map((t) => (t.sessionId === info.replacesKey ? { ...t, sessionId: info.sessionId } : t));
        const next = {
          ...prev,
          tiles: upgraded,
          focusedId: prev.focusedId === info.replacesKey ? info.sessionId : prev.focusedId,
          selectedId: prev.selectedId === info.replacesKey || prev.selectedId === info.sessionId
            ? info.sessionId
            : prev.selectedId,
        };
        persist(next);
        return next;
      });
      return;
    }
    openSession({ id: info.sessionId, provider: info.provider }, info.stageSlot, { background: Boolean(info.background) });
  }), [openSession, renameSession, renameDraft]);

  // openSession needs real session facts once the model catches up; a launched
  // id may not be in the model yet. Synthesize a minimal session row until the
  // indexer emits it.
  const sessionsWithSynthetic = useMemo(() => {
    const map = new Map(sessionsById);
    for (const tile of tiles) {
      const raw = launchMetaRef.current.get(tile.sessionId);
      const meta = raw && raw.model && !raw.modelLabel
        ? { ...raw, modelLabel: modelLabel(raw.model, raw.provider || 'claude') }
        : raw;
      const known = map.get(tile.sessionId);
      if (known) {
        // A row the model DOES describe still says nothing about the model or
        // effort: the rail is about identity. Fill those from the launch (never
        // overwrite; a real fact outranks the argv), or a window whose id has
        // upgraded loses the only description it had.
        map.set(tile.sessionId, withLaunchFacts(known, meta));
        continue;
      }
      map.set(tile.sessionId, launchedRow({
        id: tile.sessionId,
        meta,
        live: sessionsById.get(tile.sessionId.replace(/^pane:/, 'live:')),
        profiles,
        defaultProfileId,
      }));
    }
    return map;
  }, [sessionsById, tiles, profiles, defaultProfileId, launchFactsVersion, modelLabel]);

  // sessionId -> 'finished' | 'blocked', for the rail rows and the window
  // headers. Working/blocked come from the OPEN transcript where there is one
  // and from the daemon's agent status otherwise: agent detection lags 60-150s,
  // and this feature is about promptness (same reason the voice settle-watcher
  // reads the transcript).
  const { attention, attentionDescriptors, workingIds, turnKey } = useMemo(() => {
    const map = new Map();
    const descriptors = [];
    const workingIds = [];
    const turns = [];
    // The taskbar badge only speaks for sessions OPEN AS WINDOWS (badgeCounts
    // skips descriptors without open); the rail pips keep the wider per-row
    // semantics. Tiles persist in localStorage, so this survives a relaunch.
    const openIds = new Set(tiles.map((tile) => tile.sessionId));
    for (const [id, session] of sessionsWithSynthetic) {
      const header = transcripts.get(id)?.header || null;
      const descriptor = {
        id,
        open: openIds.has(id),
        isHistorical: Boolean(session.isHistorical),
        activeMs: Math.max(session.lastActiveMs, session.background?.lastTurnEndMs || 0),
        working: runStateCue(session, null, header)?.kind === 'running',
        background: backgroundBusy(session, header),
        // A question waiting in the hook lane is the strongest blocked signal
        // there is: Claude is inside the tool call until the form answers.
        blocked: asksBySession.has(session.id) || terminalDialogs.has(id) || session.waits === true || (header ? Boolean(header.blocked) : session.agentStatus === 'blocked'),
        blockedOutside: session.outside?.status === 'blocked',
        // A window that is still a bare pane, or a sub-session fetched on its
        // own, has no row in the rail to list.
        listed: railIds.has(id),
        isSelected: id === selectedId,
        // Orchestration workers and BATCH TITLE children finish all day; they
        // are not waiting for Pat, and counting them pinned the badge at 9+.
        excluded: subSessionReadOnly(session)
          || isOrchestrationCwd({ cwd: session.cwd, label: session.project }),
      };
      descriptors.push(descriptor);
      if (descriptor.open && descriptor.working) turns.push(id);
      if (descriptor.open && !descriptor.blocked && !descriptor.blockedOutside && (descriptor.working || descriptor.background)) workingIds.push(id);
      const state = attentionFor(descriptor, seenStore);
      if (state) map.set(id, state);
    }
    return { attention: map, attentionDescriptors: descriptors, workingIds, turnKey: turns.join('\n') };
  }, [sessionsWithSynthetic, railIds, transcripts, selectedId, seenStore, tiles, asksBySession, terminalDialogs]);

  // Every session waiting on you right now, from the same evidence as the
  // badge. Voice mode, the handoff chain and the command bar read this, never
  // the transcript header alone: the header's blocked flag is set by nothing
  // on the session daemon, so a session at a permission prompt read as
  // "working" to all three (2026-10-14).
  const waitingIds = useMemo(
    () => new Set(attentionDescriptors.filter((d) => d.blocked).map((d) => d.id)),
    [attentionDescriptors],
  );

  // The sessions the title bar's "needs you" tray lists. Keyed by the ids, so a
  // transcript update that changes nothing hands on the same Set.
  const needsYouKey = needsYouIds(attentionDescriptors).join('\n');
  const needsYou = useMemo(() => new Set(needsYouKey ? needsYouKey.split('\n') : []), [needsYouKey]);

  // A clicked notification opens the window it was about.
  const revealRef = useRef(null);
  revealRef.current = (id) => { const session = sessionsWithSynthetic.get(id); if (session) { setView('agents'); openSession(session); } };
  useEffect(() => window.harbor.session.onReveal(({ sessionId }) => revealRef.current?.(sessionId)), []);

  // Taskbar status projects the same descriptors as the rail pips, with one
  // deliberate difference (badgeCounts): blocked is a LIVE state that ignores
  // selection and the seen store, because the badge exists for when Pat is
  // alt-tabbed away and an unanswered question needs him regardless of which
  // window happens to be selected. The scheduler coalesces bursts into one
  // native set, sends only real changes, and never lets an update that changes
  // nothing restart its clock: this effect runs on every transcript update, and
  // re-arming a timer here starved the badge whenever any open window was
  // streaming (taskbar-badge.cjs).
  useEffect(() => {
    updateTaskbarBadge(planTaskbarBadge(badgeCounts(attentionDescriptors, seenStore)));
  }, [attentionDescriptors, seenStore]);

  // An open window reads its own conversation and knows at once that a turn began; the list hears of it a minute or two
  // later. So the window tells the list, and the two lights are one.
  const turnIds = useMemo(() => new Set(turnKey.split('\n').filter(Boolean)), [turnKey]);

  useEffect(() => window.harbor.win?.onMaximizeChange?.((state) => restPulse(state === null)), []); // null: minimized

  // Diagnostic, same posture as __harborSidebarStats: a marker that silently
  // fails to appear is indistinguishable from "nothing is waiting", so the
  // inputs to that decision are inspectable from a drive.
  useEffect(() => {
    window.__harborAttention = {
      seededAtMs: seenStore.seededAtMs,
      sessions: sessionsWithSynthetic.size,
      marked: [...attention.entries()],
    };
  }, [attention, seenStore, sessionsWithSynthetic]);

  const summaryWorkspaces = useMemo(() => [...new Set(tiles.map((tile) => (
    sessionsWithSynthetic.get(tile.sessionId)?.cwd
  )).filter(Boolean))], [sessionsWithSynthetic, tiles]);
  const summaryWorkspaceKey = summaryWorkspaces.join('\n');

  useEffect(() => {
    let active = true;
    const unsubscribe = window.harbor.orchestration.onSummaries((summaries) => {
      if (active) setOrchSummaries(summaries || {});
    });
    window.harbor.orchestration.watchSummaries({ workspaces: summaryWorkspaces })
      .then((summaries) => { if (active) setOrchSummaries(summaries || {}); })
      .catch(() => { if (active) setOrchSummaries({}); });
    return () => {
      active = false;
      unsubscribe();
      window.harbor.orchestration.unwatchSummaries().catch(() => {});
    };
  }, [summaryWorkspaceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- control discipline: the selected tile's pane holds control ----
  const prevControlRef = useRef(null);
  const selectedSession = sessionsWithSynthetic.get(selectedId) || null;
  const selectedPaneId = selectedSession ? resolvePane(selectedSession)?.paneId || null : null;
  useEffect(() => {
    const session = selectedSession;
    const pane = session ? resolvePane(session) : null;
    if (pane?.paneId) {
      if (prevControlRef.current !== pane.paneId) {
        prevControlRef.current = pane.paneId;
        window.harbor.pane.focus({ paneId: pane.paneId, workspaceId: pane.workspaceId }).catch(() => {});
      }
    } else if (prevControlRef.current) {
      window.harbor.terminal.blurPane({ paneId: prevControlRef.current }).catch(() => {});
      prevControlRef.current = null;
    }
  }, [selectedSession, selectedPaneId, resolvePane]);

  // ---- rendered terminals are the only pty streams the renderer consumes ----
  // "Rendered" by the SAME rule the tile draws with (terminal-view.cjs): the
  // explicit >_ toggle AND the codex/cursor fallback. Registering only the
  // toggle left every fallback terminal observerless: no backfill, no frames,
  // an empty black box over a live session (2026-08-08).
  const paneSizesRef = useRef(new Map());
  const ttyPaneIds = useMemo(() => tiles
    .filter((t) => {
      const session = sessionsWithSynthetic.get(t.sessionId);
      if (!session) return false;
      return terminalView({
        session,
        data: transcripts.get(session.id) || null,
        pane: resolvePane(session),
        tty: Boolean(t.tty),
      }).showTerminal;
    })
    .map((t) => {
      const session = sessionsWithSynthetic.get(t.sessionId);
      return session ? resolvePane(session)?.paneId : null;
    })
    .filter(Boolean), [tiles, sessionsWithSynthetic, transcripts, resolvePane]);
  const ttyKey = ttyPaneIds.join(',');
  useEffect(() => {
    const panes = ttyPaneIds.map((paneId) => ({
      paneId,
      ...(paneSizesRef.current.get(paneId) || {}),
    }));
    window.harbor.terminal.setVisiblePanes(panes).catch(() => {});
  }, [ttyKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const pendingInputRef = useRef(new Map());
  const xterm = useMemo(() => ({
    onFrame: bridge.onFrame,
    onBackfill: bridge.onBackfill,
    onReset: bridge.onReset,
    onFocusPane: async (paneId, size) => {
      if (size) paneSizesRef.current.set(paneId, size);
      await bridge.focusPane({ paneId, cols: size?.cols, rows: size?.rows });
    },
    onBlurPane: async (paneId) => { await bridge.blurPane({ paneId }); },
    onResizePane: (paneId, size) => {
      paneSizesRef.current.set(paneId, size);
      bridge.resizePane({ paneId, ...size });
    },
    onSendInput: async (paneId, text) => {
      const result = await bridge.sendInput({ paneId, text });
      if (result?.ok === false && /not focused for control/.test(result.reason || '')) {
        const pending = pendingInputRef.current.get(paneId) || { chunks: [], at: Date.now() };
        if (Date.now() - pending.at < 2000) {
          pending.chunks.push(text);
          pendingInputRef.current.set(paneId, pending);
        }
      }
    },
  }), [bridge]);

  useEffect(() => bridge.onControlState(({ paneId, status }) => {
    if (status !== 'controlled') return;
    const pending = pendingInputRef.current.get(paneId);
    pendingInputRef.current.delete(paneId);
    if (pending && Date.now() - pending.at < 2000) {
      for (const chunk of pending.chunks) bridge.sendInput({ paneId, text: chunk });
    }
  }), [bridge]);

  // ---- command bar actions ----
  // Every command-bar dispatch (plain message, /model, /effort) goes through
  // one path so a slash-command that fails to land surfaces the SAME honest
  // error line as a message, instead of index.jsx's old swallowed .catch that
  // let a silently-failed /model read as success.
  const dispatchToSelected = useCallback(async (text, images = []) => {
    const session = sessionsWithSynthetic.get(selectedId);
    if (!session) return false;
    const result = await window.harbor.session.send({
      sessionId: session.id,
      text,
      images,
      pane: resolvePane(session),
      detectedHome: session.home,
      provider: session.provider || 'claude',
    }).catch((error) => ({ ok: false, reason: String(error?.message || error) }));
    if (!result?.ok) {
      setSendStates((prev) => {
        const next = new Map(prev);
        next.set(session.id, { sessionId: session.id, phase: 'error', detail: result?.reason || 'send failed' });
        return next;
      });
      return false;
    }
    return true;
  }, [selectedId, sessionsWithSynthetic, resolvePane]);

  const sendToSelected = useCallback((text, images) => dispatchToSelected(text, images), [dispatchToSelected]);

  const interruptSelected = useCallback(async () => {
    const session = sessionsWithSynthetic.get(selectedId);
    const pane = session ? resolvePane(session) : null;
    if (!pane?.paneId) return { ok: false, reason: 'no live pane to interrupt' };
    return window.harbor.session.interrupt({ paneId: pane.paneId, sessionId: session.id });
  }, [selectedId, sessionsWithSynthetic, resolvePane]);

  // A refusal (nothing queued any more, Harbor still typing, a draft in the
  // terminal) shows on the command bar like a failed send, so no click is silent.
  const sendNowSelected = useCallback(async () => {
    const session = sessionsWithSynthetic.get(selectedId);
    const pane = session ? resolvePane(session) : null;
    if (!pane?.paneId) return { ok: false, reason: 'no live pane to send into' };
    const result = await window.harbor.session.sendNow({
      sessionId: session.id, paneId: pane.paneId, workspaceId: pane.workspaceId,
    }).catch((error) => ({ ok: false, reason: String(error?.message || error) }));
    setSendStates((prev) => {
      const next = new Map(prev);
      if (!result?.ok) next.set(session.id, { sessionId: session.id, phase: 'error', detail: result?.reason || 'Send now failed' });
      else if (prev.get(session.id)?.phase === 'error') next.delete(session.id);
      else return prev;
      return next;
    });
    return result;
  }, [selectedId, sessionsWithSynthetic, resolvePane]);

  const cancelQueuedSend = useCallback(async (sendId) => {
    if (!selectedId || !sendId) return { ok: false, reason: 'queued message not found' };
    return window.harbor.session.cancelSend({ sessionId: selectedId, sendId });
  }, [selectedId]);

  // ---- "Losing wifi" and "I'm back" ---------------------------------------
  // One message to several sessions (stage/SayAll.jsx, say-all.cjs). Each one
  // is the command bar's own send to one session, with liveOnly so that a
  // window that closed since the list was drawn is never resumed.
  const [sayAll, setSayAll] = useState(null);
  const sayTo = useCallback(async (row, text) => {
    const session = sessionsWithSynthetic.get(row.id);
    const pane = session ? resolvePane(session) : null;
    if (!pane?.paneId) return { ok: false, reason: 'Its window has closed' };
    window.dispatchEvent(new CustomEvent('harbor-conv-follow', { detail: { sessionId: session.id } }));
    return window.harbor.session.send({
      sessionId: session.id,
      text,
      images: [],
      pane,
      detectedHome: session.home,
      provider: session.provider || 'claude',
      liveOnly: true,
    }).catch((error) => ({ ok: false, reason: String(error?.message || error) }));
  }, [sessionsWithSynthetic, resolvePane]);

  // ---- live voice mode ----------------------------------------------------
  // Pat talks to a realtime OpenAI voice agent that can READ and DRIVE his open
  // Claude sessions (chosen 2026-07-27; Anthropic has no voice API to
  // speak them directly). These are the only capabilities it gets, and each one
  // reuses the exact path the keyboard uses, so a spoken send carries every
  // guard a typed one does and shows up in the conversation the same way.
  const voiceSessions = useCallback(async () => tiles.map((tile) => {
    const session = sessionsWithSynthetic.get(tile.sessionId);
    if (!session) return null;
    const data = transcripts.get(session.id);
    const header = data?.header || null;
    const state = waitingIds.has(session.id) ? 'waiting on you'
      : header?.working ? 'working'
        : session.isLive || resolvePane(session) ? 'ready' : 'not running';
    return {
      id: session.id,
      ...voiceToolsModule.voiceIdentity(session),
      project: !session.project || session.project === '~' ? 'home' : session.project,
      title: session.isChildTask && session.childTitle ? session.childTitle : session.title,
      state,
      model: header?.model?.name || session.model || null,
      contextPct: typeof header?.contextPct === 'number' ? header.contextPct : null,
      selected: session.id === selectedId,
    };
  }).filter(Boolean), [tiles, sessionsWithSynthetic, transcripts, resolvePane, selectedId, waitingIds]);

  const voiceRead = useCallback(async (sessionId, limit) => {
    const blocks = transcripts.get(sessionId)?.blocks || [];
    return voiceToolsModule.voiceMessages(blocks, limit);
  }, [transcripts]);

  const voiceSend = useCallback(async (sessionId, text) => {
    const session = sessionsWithSynthetic.get(sessionId);
    if (!session) return { ok: false, reason: 'that session window is not open any more' };
    return window.harbor.session.send({
      sessionId: session.id,
      text,
      images: [],
      pane: resolvePane(session),
      detectedHome: session.home,
      provider: session.provider || 'claude',
    }).catch((error) => ({ ok: false, reason: String(error?.message || error) }));
  }, [sessionsWithSynthetic, resolvePane]);

  const voiceInterrupt = useCallback(async (sessionId) => {
    const session = sessionsWithSynthetic.get(sessionId);
    const pane = session ? resolvePane(session) : null;
    if (!pane?.paneId) return { ok: false, reason: 'that session has no live pane to interrupt' };
    return window.harbor.session.interrupt({ paneId: pane.paneId, sessionId: session.id });
  }, [sessionsWithSynthetic, resolvePane]);

  const voiceSelect = useCallback(async (sessionId) => {
    setStage((prev) => {
      if (!prev.tiles.some((tile) => tile.sessionId === sessionId)) return prev;
      const next = { ...prev, selectedId: sessionId };
      persist(next);
      return next;
    });
  }, []);

  const voice = useVoiceAgent({
    getSessions: voiceSessions,
    readSession: voiceRead,
    sendToSession: voiceSend,
    interruptSession: voiceInterrupt,
    selectSession: voiceSelect,
  });

  // E2E seam: the harness has no microphone, so a drive injects what Pat would
  // have SAID over the live data channel and then asserts on the real tool calls
  // that follow. Only the speech is substituted; the connection, the model and
  // every tool are the real thing.
  useEffect(() => {
    if (!window.harbor?.e2e) return undefined;
    window.__harborVoice = voice;
    // The audited tool surface, so a spec can assert the model is never handed
    // anything that could close a window or kill a process.
    window.__harborVoiceTools = VOICE_TOOL_NAMES;
    return () => { delete window.__harborVoice; delete window.__harborVoiceTools; };
  }, [voice]);

  // Notice a session settling so the voice can report back on what it started.
  // Keyed on the working flag going false, read from the transcript rather than
  // from daemon agent status, because agent detection can lag and the
  // whole point is to hear the outcome promptly.
  const wasWorkingRef = useRef(new Map());
  useEffect(() => {
    const previous = wasWorkingRef.current;
    const next = new Map();
    for (const [sessionId, data] of transcripts) {
      const working = Boolean(data?.header?.working);
      next.set(sessionId, working);
      if (previous.get(sessionId) === true && !working) {
        const blocks = data?.blocks || [];
        const last = lastReply(blocks);
        const session = sessionsWithSynthetic.get(sessionId);
        voice.sessionSettled(sessionId, session?.title || 'a session', last?.text || '');
      }
    }
    wasWorkingRef.current = next;
  }, [transcripts, sessionsWithSynthetic, voice]);

  // ---- one-click handoff chain -------------------------------------------
  // /handoff -> /compact -> /pickup driven into ONE session (a button rather
  // than a pure command, 2026-08-29). The planner is pure
  // (stage/handoff-chain.cjs); this owns the clock and the sends. Sends go by
  // the chain's own session id, so switching windows mid-chain never
  // retargets it, and they call session.send directly rather than
  // dispatchToSelected so a routine mid-compaction refusal retries quietly
  // instead of painting an error line. /pickup carries no path on purpose:
  // the pickup command itself loads the newest handoff file.
  const [handoffChains, setHandoffChains] = useState(() => new Map());
  const chainWorldRef = useRef({ transcripts, sessions: sessionsWithSynthetic, chains: handoffChains, waitingIds });
  useEffect(() => {
    chainWorldRef.current = { transcripts, sessions: sessionsWithSynthetic, chains: handoffChains, waitingIds };
  }, [transcripts, sessionsWithSynthetic, handoffChains, waitingIds]);
  const chainSendsInFlightRef = useRef(new Set());

  const applyChainSendResult = useCallback((sessionId, result) => {
    chainSendsInFlightRef.current.delete(sessionId);
    setHandoffChains((prev) => {
      const chain = prev.get(sessionId);
      if (!chain) return prev;
      const now = Date.now();
      const advanced = chainSendResult(chain, { ...result, now });
      if (advanced === chain) return prev;
      const next = new Map(prev);
      next.set(sessionId, advanced.status === 'active' ? advanced : { ...advanced, endedAt: now });
      return next;
    });
  }, []);

  const chainSend = useCallback(async (sessionId, text) => {
    const session = chainWorldRef.current.sessions.get(sessionId);
    if (!session) return { ok: false, reason: 'the session is no longer open' };
    const result = await window.harbor.session.send({
      sessionId: session.id,
      text,
      images: [],
      pane: resolvePane(session),
      detectedHome: session.home,
      provider: session.provider || 'claude',
    }).catch((error) => ({ ok: false, submission: 'unknown', reason: String(error?.message || error) }));
    return { ok: Boolean(result?.ok), reason: result?.reason, code: result?.code, submission: result?.submission };
  }, [resolvePane]);

  useEffect(() => {
    if (!handoffChains.size) return undefined;
    const timer = setInterval(() => {
      const now = Date.now();
      const { transcripts: snapshot, chains, waitingIds: waiting } = chainWorldRef.current;
      const updates = new Map();
      const sends = [];
      for (const [id, chain] of chains) {
        if (chain.status !== 'active') {
          // Terminal chains linger on the status row, then sweep themselves.
          const ttl = chain.status === 'failed' ? 30_000 : 6_000;
          if (now - (chain.endedAt || 0) > ttl) updates.set(id, null);
          continue;
        }
        if (chainSendsInFlightRef.current.has(id)) continue;
        const data = snapshot.get(id);
        const header = data?.header || null;
        const out = chainTick(chain, {
          now,
          working: Boolean(header?.working),
          blocked: waiting.has(id),
          missing: !data,
        });
        if (out.state !== chain) {
          updates.set(id, out.state.status === 'active' ? out.state : { ...out.state, endedAt: now });
        }
        if (out.action?.type === 'send') {
          chainSendsInFlightRef.current.add(id);
          sends.push([id, out.action.text]);
        }
      }
      if (updates.size) {
        setHandoffChains((prev) => {
          const next = new Map(prev);
          for (const [id, state] of updates) {
            if (state === null) next.delete(id);
            else next.set(id, state);
          }
          return next;
        });
      }
      for (const [id, text] of sends) {
        chainSend(id, text).then((result) => applyChainSendResult(id, result));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [handoffChains.size, chainSend, applyChainSendResult]);

  const startHandoffChain = useCallback((sessionId) => {
    if (!sessionId) return;
    setHandoffChains((prev) => {
      if (prev.get(sessionId)?.status === 'active') return prev;
      const next = new Map(prev);
      next.set(sessionId, createChain({ sessionId, now: Date.now() }));
      return next;
    });
  }, []);

  // A failed resume used to be swallowed whole (.catch(() => {}) plus an
  // ignored result), so a resume that refused looked identical to one that
  // worked: nothing on screen either way. It reports like a send now.
  const resumeSelected = useCallback(async () => {
    const session = sessionsWithSynthetic.get(selectedId);
    if (!session) return;
    const result = await window.harbor.session.send({
      sessionId: session.id,
      text: '',
      resumeOnly: true,
      pane: resolvePane(session),
      detectedHome: session.home,
      // Was omitted, so resuming a dead codex or cursor session was driven as
      // claude: the wrong resume binary aimed at a foreign session id.
      provider: session.provider || 'claude',
    }).catch((error) => ({ ok: false, reason: String(error?.message || error) }));
    if (result?.ok) return;
    setSendStates((prev) => {
      const next = new Map(prev);
      next.set(session.id, {
        sessionId: session.id,
        phase: 'error',
        detail: result?.reason || 'resume failed',
      });
      return next;
    });
  }, [selectedId, sessionsWithSynthetic, resolvePane]);

  const takeoverSelected = useCallback(async (draft = '', images = []) => {
    const session = sessionsWithSynthetic.get(selectedId);
    if (!session) return false;
    if (session.provider === 'gemini') return false;
    const result = await window.harbor.session.takeover({ sessionId: session.id })
      .then(() => ({ ok: true }))
      .catch((error) => ({ ok: false, reason: ipcErrorMessage(error) }));
    if (!result.ok) {
      setSendStates((prev) => {
        const next = new Map(prev);
        next.set(session.id, { sessionId: session.id, phase: 'error', detail: result.reason });
        return next;
      });
      return false;
    }
    if (draft || images.length) return dispatchToSelected(draft, images);
    return true;
  }, [selectedId, sessionsWithSynthetic, dispatchToSelected]);

  // Reconfiguring an EXISTING session's model/effort IS a message, not a new
  // launch: a session in an outside terminal is adopted first, a dead one
  // resumes first, a drivable one takes it directly. The adopt/resume happens
  // ONCE (on the first delivery), then both switches deliver into the now-live
  // pane the main side resolves from its link registry, so a model+effort
  // change never tries to adopt twice. Without this, changing an outside
  // session's model launched a brand-new session instead (live-caught
  // 2026-07-20).
  const reconfigureSelected = useCallback(async ({ model, effort, permission, addDirs, command = null, closedSessionId = null } = {}) => {
    const session = sessionsWithSynthetic.get(selectedId);
    if (!session) return false;
    // A permission mode is set when codex starts, so one chosen for a closed
    // session means nothing to one that is open by now. Say so: a full-access
    // session must never look as if it had just become read-only.
    if (closedSessionId && (session.id !== closedSessionId || resolvePane(session))) {
      throw new Error('This session was opened in the meantime, so nothing was changed. Close these settings and open them again.');
    }
    if (session.provider !== 'gemini' && isExternalLive(session)) {
      const adopted = await takeoverSelected('');
      if (!adopted) return false;
    }
    let ok = true;
    if (['codex', 'gemini'].includes(session.provider) && !resolvePane(session)) {
      // Closed: codex or agy takes the changes on the resume itself. A refusal throws,
      // and the popover shows it.
      await window.harbor.session.resume({ id: session.id, detectedHome: session.home, overrides: { model, effort, permission, addDirs } });
    } else if (command) {
      ok = Boolean(await dispatchToSelected(command));
    } else if (session.provider === 'codex') {
      const args = [model, effort && '--reasoning=' + effort].filter(Boolean);
      if (args.length) ok = Boolean(await dispatchToSelected('/model ' + args.join(' ')));
    } else {
      if (model) ok = Boolean(await dispatchToSelected('/model ' + model));
      if (effort) ok = Boolean(await dispatchToSelected('/effort ' + effort)) && ok;
    }
    // A session with no transcript yet (a new one, which is exactly where this
    // matters) has nothing to report the switch back from, so what was applied
    // is recorded here. Only on success, and only what was actually sent: a
    // chip claiming a model the send refused would be worse than the old
    // silence.
    if (ok && (model || effort)) {
      launchMetaRef.current.set(session.id, mergeLaunchMeta(
        launchMetaRef.current.get(session.id),
        {
          model: model || null,
          modelLabel: model ? modelLabel(model, session.provider || 'claude') : null,
          effort: effort || null,
        },
      ));
      bumpLaunchFacts();
    }
    return ok;
  }, [selectedId, sessionsWithSynthetic, isExternalLive, takeoverSelected, dispatchToSelected,
    resolvePane, modelLabel, bumpLaunchFacts]);

  const runWorkflow = useCallback(async (id) => {
    const session = sessionsWithSynthetic.get(selectedId);
    if (!session) return false;
    const header = transcripts.get(session.id)?.header || null;
    const result = await window.harbor.session.runWorkflow({
      id,
      current: {
        sessionId: session.id,
        cwd: session.cwd,
        account: session.home,
        provider: session.provider || 'claude',
        model: header?.model?.id || null,
        effort: header?.effort || 'default',
        pane: resolvePane(session),
      },
    }).catch((error) => ({ ok: false, reason: String(error?.message || error) }));
    if (!result?.ok) {
      setSendStates((prev) => {
        const next = new Map(prev);
        next.set(session.id, { sessionId: session.id, phase: 'error', detail: result?.reason || 'workflow failed' });
        return next;
      });
      return false;
    }
    return true;
  }, [selectedId, sessionsWithSynthetic, transcripts, resolvePane]);

  const openNewSession = useCallback(async (input) => {
    const request = typeof input === 'string' ? { account: input } : (input || {});
    let folder = request.folder;
    let sessionId = request.sessionId;
    if (!folder && !sessionId && selectedId) {
      const selected = sessionsWithSynthetic.get(selectedId);
      // A foreign-era session's cwd (/home/you/... seen from Windows, or
      // C:\... seen from Linux) does not exist on this machine: inheriting it
      // is what bricked every new-session attempt on 2026-08-12 (CreateProcess
      // error 2 in the keeper). Fall through to the picker instead.
      const inheritable = selected && !selected.isWindowsEra;
      folder = inheritable ? (selected.cwd || null) : null;
      sessionId = (folder || !inheritable) ? null : selected?.id;
    }
    if (!folder && sessionId) {
      folder = sessionsWithSynthetic.get(sessionId)?.cwd || null;
      if (!folder) folder = await window.harbor.session.newFolder({ sessionId });
    }
    if (!folder) folder = await window.harbor.session.pickFolder();
    if (!folder) return;
    let options;
    try {
      options = await window.harbor.session.newOptions();
    } catch (error) {
      setConfigRequest({ folder, unavailable: `Could not load providers: ${ipcErrorMessage(error)}` });
      return;
    }
    const defaults = resolveNewSessionDefaults({ request, stored: readNewSessionDefault(), options });
    if (request.exactPlan && (defaults.provider !== request.provider || (request.account && defaults.account !== request.account))) {
      setConfigRequest({ folder, unavailable: 'This plan is no longer available. Choose another plan.' });
      return;
    }
    if (request.immediate && !defaults.unavailable) {
      const firstCommand = firstCommandModel.enabled(folder)
        ? await firstCommandModel.lookup(window.harbor, appPreferences().firstCommand, folder, defaults.provider, defaults.account) : '';
      return window.harbor.session.newInProject({
        ...defaults,
        ...(firstCommand ? { firstCommand } : {}),
        folder,
        sessionId,
        stageSlot: request.stageSlot,
      }).catch((error) => {
        // A refused one-click launch (dead folder, bin/ai failure) must say so
        // where sends already do, not die as an unhandled rejection.
        const anchor = sessionId || selectedId;
        if (anchor) {
          setSendStates((prev) => {
            const next = new Map(prev);
            next.set(anchor, { sessionId: anchor, phase: 'error', detail: ipcErrorMessage(error) });
            return next;
          });
        }
        return null;
      });
    }
    setConfigRequest({ ...defaults, folder, stageSlot: request.stageSlot });
  }, [selectedId, sessionsWithSynthetic]);

  // Opening a window's config SELECTS that window first, so the modal's live
  // model/effort changes (which target the selected session) always land on
  // the window whose chip was clicked, not whatever was selected before.
  const openSessionConfig = useCallback((request) => {
    if (request.session?.id) selectTile(request.session.id);
    setConfigRequest({ ...request, outsideGemini: request.session?.provider === 'gemini' && isExternalLive(request.session) });
  }, [selectTile, isExternalLive]);

  // Windows OWN grid cells. Dropping onto another window slides the windows
  // between into the cell left behind (never a swap); dropping into an empty
  // cell moves the window and the windows after the cell it left slide back to
  // close it (2026-10-07: no gap left behind, slide rather than swap).
  // The whole rule, and why a last window can still sit bottom-right with three
  // open, lives in stage-resolve.cjs placeDraggedTile.
  const placeTile = useCallback((sessionId, cell) => {
    setStagePersist((prev) => {
      const tiles = placeDraggedTile({ tiles: prev.tiles, sessionId, cell, isResolvable: isTileResolvableRef.current, maxTiles: MAX_TILES });
      return tiles === prev.tiles ? prev : { ...prev, tiles, movedFrom: prev.tiles };
    });
  }, []);

  const undoGrid = useCallback((saved, move) => {
    setStagePersist((prev) => {
      if (move) {
        if (prev.movedFrom !== saved || prev.tiles.length !== saved.length) return prev;
        const slots = new Map(saved.map((tile) => [tile.sessionId, tile.slot]));
        const tiles = prev.tiles.map((tile) => ({ ...tile, slot: slots.get(tile.sessionId) ?? tile.slot }));
        return { ...prev, tiles, movedFrom: null };
      }
      if (prev.justClosed !== saved) return prev;
      return bulkStage(prev, 'reopen', { selectedId: prev.selectedId, isResolvable: isTileResolvableRef.current,
        resolve: (key) => resolveDraftAlias(draftAliasRef.current, key) });
    });
  }, []);
  useEffect(() => {
    const saved = stage.justClosed;
    if (!saved) return;
    const count = saved.closed.length;
    announce({ text: count === 1 ? 'Closed one window' : 'Closed ' + count + ' windows',
      label: 'Undo', run: () => undoGrid(saved, false), saved });
  }, [stage.justClosed, undoGrid]);
  useEffect(() => {
    const saved = stage.movedFrom;
    if (saved) announce({ text: 'Moved a session', label: 'Undo', run: () => undoGrid(saved, true), saved });
  }, [stage.movedFrom, undoGrid]);

  // ---- keyboard: ^1-9 select tiles, Alt+arrows move spatially, ^K search ----
  const ARROW_DIRECTIONS = {
    ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
  };
  useEffect(() => {
    const onKey = (event) => {
      if (event.metaKey || document.body.hasAttribute('data-comment-open')) return;
      if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggleJump();
        return;
      }
      if (jumpOpen) return;
      const toolsKey = panelRules.ownsShortcut(view, Boolean(event.target?.closest?.('.terminal-pane, .tile-tty, .xterm')), event);
      if (toolsKey && event.key.toLowerCase() === 'f' && selectedId && !concealed) {
        event.preventDefault();
        event.stopPropagation();
        window.dispatchEvent(new CustomEvent('harbor-find', { detail: selectedId }));
        return;
      }
      if (toolsKey && event.key === 'F6' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        const id = replyTools.nextWaiting(needsYou, selectedId);
        if (!id) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) revealRef.current?.(id);
        return;
      }
      // Alt+arrows move the selection around the stage grid (2026-07-25;
      // moved off Ctrl the same day because the auto-focused composer needs
      // Ctrl+arrows for word-jump). Capture-phase and preventDefault so the
      // shortcut works even with focus in the composer or a terminal.
      if (event.altKey && !event.ctrlKey && !event.shiftKey && ARROW_DIRECTIONS[event.key]) {
        if (view !== 'agents' || tiles.length === 0) return;
        const slots = tiles.map((t, i) => (Number.isInteger(t.slot) ? t.slot : i));
        const selectedTile = tiles.find((t) => t.sessionId === selectedId);
        event.preventDefault();
        event.stopPropagation();
        if (!selectedTile) {
          const first = [...tiles].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))[0];
          if (first) selectTile(first.sessionId);
          return;
        }
        if (stageLayout === 'focus' || stageLayout === 'board') {
          const order = [...tiles].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))
            .map(({ sessionId: id }) => ({ id, lane: waitingIds.has(id) ? 0 : workingIds.includes(id) ? 1 : 2 }));
          const next = gridNav.navigatePlaced({ layout: stageLayout, windows: order, selectedId, direction: ARROW_DIRECTIONS[event.key] });
          if (next) selectTile(next);
          return;
        }
        const { cols, rows, offset } = gridNav.gridPage(Math.max(tiles.length, Math.max(...slots) + 1), stageLayout, gridSize, selectedTile.slot);
        const target = gridNav.navigateSlot({
          slots: slots.map(slot => slot - offset),
          fromSlot: (selectedTile.slot ?? 0) - offset,
          direction: ARROW_DIRECTIONS[event.key],
          cols,
          rows,
        });
        if (target === null) return;
        const targetTile = tiles.find((t, i) => (Number.isInteger(t.slot) ? t.slot : i) === target + offset);
        if (targetTile) selectTile(targetTile.sessionId);
        return;
      }
      // Alt+Enter: the selected window takes the whole stage, and again puts it
      // back. F11 stays the whole app. Capture-phase like Alt+arrows, so it works
      // with focus in the composer or a terminal and neither of them sees the key.
      if (event.altKey && !event.ctrlKey && !event.shiftKey && event.key === 'Enter') {
        if (view !== 'agents' || tiles.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const selectedTile = tiles.find((t) => t.sessionId === selectedId)
          || [...tiles].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))[0];
        if (selectedTile) toggleFocus(selectedTile.sessionId);
        return;
      }
      if (!event.ctrlKey || event.altKey) return;
      if (!event.defaultPrevented && event.shiftKey && event.key.toLowerCase() === 'p' && view === 'agents'
        && selectedId && !concealed && !event.target?.closest?.('.terminal-pane, .tile-tty, .xterm')) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          const detail = { sessionId: selectedId, comments: true, toggle: true };
          if (window.dispatchEvent(new CustomEvent('harbor-point-mode', { detail, cancelable: true }))) panel.show('Artifacts', detail);
        }
        return;
      }
      if (toolsKey && event.key === ';' && view === 'agents' && selectedId) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          if (panel.open && panel.tab === 'Ask') panel.close();
          else panel.show('Ask');
        }
        return;
      }
      if (toolsKey && event.key.toLowerCase() === 'j' && view === 'agents') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) panel.toggle();
        return;
      }
      if (event.key >= '1' && event.key <= '9') {
        const bySlot = [...tiles].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
        const tile = bySlot[Number(event.key) - 1];
        if (tile) {
          event.preventDefault();
          event.stopPropagation();
          selectTile(tile.sessionId);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [tiles, selectTile, toggleFocus, view, selectedId, stageLayout, gridSize, waitingIds, workingIds, panel.toggle, panel.tab, panel.show, panel.close, panel.open, jumpOpen, toggleJump, needsYou, concealed]);
  useEffect(() => {
    try { localStorage.setItem('harbor-starts', JSON.stringify(starts)); } catch { /* Keep this window's starts. */ }
  }, [starts]);

  const openOrchSession = useCallback(async (id) => {
    const row = sessionsById.get(id) || await window.harbor.orchestration.getSession?.(id);
    if (!row) return;
    setOrchSessions((previous) => new Map(previous).set(id, row));
    openSession(row);
  }, [sessionsById, openSession]);

  // ---- title bar data ----
  const openSessionIds = useMemo(() => new Set(tiles.map((t) => t.sessionId)), [tiles]);
  const selectedDraft = selectedId ? getDraft(selectedId) : emptyDraft();
  // Both take an optional sessionId: work that finishes after an await (a send
  // resolving) must name the window it started in, because these callbacks run
  // the LATEST render's closure and selectedId may be another window by then.
  // Typing omits it and lands in the selected window, as before.
  const onDraftChange = useCallback((patch, sessionId, expected) => {
    const id = sessionId ? resolveDraftAlias(draftAliasRef.current, sessionId) : selectedId;
    if (!id || (expected !== undefined && getDraft(id)?.text !== expected)) return;
    patchDraft(id, patch);
  }, [getDraft, patchDraft, selectedId]);
  // `sent` is what a send took out of the box; what was typed meanwhile stays.
  const onDraftClear = useCallback((sessionId, sent, watch = null) => {
    const left = watch?.left || ((now) => textAfterSend(now, sent));
    if (sessionId) {
      let id = resolveDraftAlias(draftAliasRef.current, sessionId);
      // The send that made the switch ends after its words went along.
      const moved = movedDraftRef.current;
      if (sent && watch && moved?.from === id && moved.at >= watch.since && !getDraft(id).text.startsWith(sent)) id = moved.to;
      if (sent === undefined) clearDraft(id);
      // At once: a key pressed while this waited for its turn read the box with the sent words still in it and put them back,
      // and the next Enter sent both messages as one (2026-12-31).
      else flushSync(() => patchDraft(id, (draft) => ({ text: left(draft.text) })));
      return;
    }
    if (!selectedId) return;
    // Clear the draft under the id it lives under NOW, not the one captured when
    // the send began. A brand-new session's first send races its provisional->
    // real id upgrade: by the time onSend resolves the draft may have been
    // renamed off `pane:<id>` onto the real session id, so clearing the captured
    // provisional id was a no-op and the just-sent text stayed in the box
    // (2026-09-16). Resolving through the same alias map the dictation path uses
    // lands the clear on the moved draft in either ordering.
    clearDraft(resolveDraftAlias(draftAliasRef.current, selectedId));
  }, [clearDraft, getDraft, patchDraft, selectedId]);
  // Append dictated text to a SPECIFIC session's draft, reading that session's
  // latest text at call time. A recording bound to session A must land in A even
  // after the rail switches to B, so this is keyed by id rather than by the
  // current selection (2026-09-03).
  const appendSessionDraft = useCallback((sessionId, transcript, quoted = false) => {
    if (!sessionId || !transcript) return;
    // Follow any provisional -> real id upgrade that happened while recording, so
    // the transcript lands on the live session and not a dead provisional id.
    const id = resolveDraftAlias(draftAliasRef.current, sessionId);
    const current = getDraft(id);
    patchDraft(id, { text: quoted ? conversationTools.appendQuote(current.text, transcript) : appendTranscription(current.text, transcript) });
  }, [getDraft, patchDraft]);

  const closeJump = useCallback(() => setJumpOpen(false), []);
  const [recentIds, setRecentIds] = useState(readRecent);
  useEffect(() => {
    if (!selectedId) return;
    setRecentIds((prev) => {
      const next = addRecent(prev, selectedId);
      try { localStorage.setItem(JUMP_RECENT_KEY, JSON.stringify(next)); } catch { /* remembered for this run only */ }
      return next;
    });
  }, [selectedId]);
  const [jumpFiles, setJumpFiles] = useState({ files: null, error: '' });
  useEffect(() => {
    if (!jumpOpen || concealed) return undefined;
    let on = true;
    setJumpFiles({ files: null, error: '' });
    window.harbor.artifacts.list().then((result) => {
      if (on) setJumpFiles({ error: '', files: (result?.artifacts || []).map((file) => ({ path: file.path, name: file.name, ms: file.mtimeMs, project: file.sessionProject, sessionTitle: file.sessionTitle })) });
    }).catch((error) => { if (on) setJumpFiles((prev) => ({ ...prev, error: String(error?.message || error) })); });
    return () => { on = false; };
  }, [jumpOpen, concealed]);
  const jumpLabels = useMemo(() => {
    if (!jumpOpen) return null;
    const dates = sidebarModelShared.regroupSidebarModel(sidebarModel, { grouping: 'date' });
    let archived;
    try { archived = new Set(JSON.parse(localStorage.getItem('harbor-archived') || '[]')); } catch { archived = new Set(); }
    return { archived, groups: jumpModel.railLabels(sidebarModel.projects || [], dates.projects) };
  }, [jumpOpen, sidebarModel]);
  const lightFor = (session) => railStatus({ runState: runStateCue(session, null, transcripts.get(session.id)?.header),
    attention: needsYou.has(session.id) ? 'blocked' : attention.get(session.id), dormant: session.dormant, sinceMs: quietSince(session) });
  const stateFor = (session) => {
    const { kind, unseen } = lightFor(session);
    return { blocked: 'Needs you', running: 'Working', ready: unseen ? 'Finished' : 'Ready', asleep: 'Idle' }[kind];
  };
  const jumpSessions = useMemo(() => (!jumpOpen || concealed ? [] : [...sessionsWithSynthetic.values()].filter((session) => !session.isWindowsEra).map((session) => ({
    hasJobs: session.background?.outstanding?.some((job) => job.blocking !== false),
    railLabels: jumpLabels.groups.get(session.id),
    id: session.id, project: session.project, title: session.title || session.childTitle, firstPrompt: session.firstPrompt, provider: session.provider,
    isLive: session.isLive, isArchived: session.isArchived || jumpLabels.archived.has(session.id), lastActiveMs: session.lastActiveMs,
    state: { blocked: 'needs', running: 'working', ready: 'done', asleep: 'idle' }[lightFor(session).kind],
  }))), [jumpOpen, concealed, jumpLabels, sessionsWithSynthetic, needsYou, transcripts, attention]);
  const screenStatus = useScreenStatus(jumpOpen ? readable : null);
  const screenAvailable = !!(screenStatus?.configured && screenStatus.eligible);
  const jumpCommands = useMemo(() => jumpModel.commandsFor({
    selected: selectedId, orchEnabled, profiles, canReopen: Boolean(stage.justClosed), screenAvailable,
  }), [selectedId, orchEnabled, profiles, stage.justClosed, screenAvailable]);
  const [showMyDay, setShowMyDay] = useState(false);
  const taskAdds = useRetainedAdds('harbor-failed-desktop-task-adds', tasks.mutate);
  const onJumpOpen = useCallback((item, { beside }) => {
    const { id } = item;
    if (item.kind === 'command' && id === 'hide') { cycleSharing(); return; }
    if (item.kind === 'command' && id === 'protect') { saveSharing({ contentProtection: !writer.requested().contentProtection }); return; }
    if (item.kind === 'message') {
      setOrchSessions(previous => new Map(previous).set(id, item.session));
      openSession(item.session, undefined, { reading: true });
      revealMessage(item.hit, item.query);
    } else if (item.kind === 'session') {
      setView('agents');
      openSession(sessionsWithSynthetic.get(id), undefined, { background: beside });
    } else if (item.kind === 'file') window.harbor.artifacts.openExternal({ path: id });
    else if (id === 'task:add') {
      setShowMyDay(true);
      taskAdds.add({ type: 'task.add', title: item.text, listId: tasks.doc?.lists?.[0]?.id || null, myDay: true });
      setView('tasks');
    } else if (id === 'new') openNewSession();
    else if (id === 'prefs' || id.startsWith('pref-')) setPrefsOpen(true);
    else if (id === 'plans' || id.startsWith('plan-')) window.dispatchEvent(new Event('harbor-open-plans'));
    else if (id === 'help') setHelpOpen(true);
    else if (id === 'search') searchRef.current?.focus();
    else if (id === 'rail') window.dispatchEvent(new Event('harbor-rail-toggle'));
    else if (VIEWS.includes(id)) setView(id);
    else {
      setView('agents');
      if (['open-waiting', 'close-finished', 'keep-one', 'reopen'].includes(id)) {
        const finished = finishedWindows(attentionDescriptors, sessionsWithSynthetic, transcripts, sendStates);
        const waiting = [...needsYou].filter((key) => !sessionsWithSynthetic.get(key)?.isWindowsEra);
        setStagePersist((prev) => bulkStage(prev, id, {
          selectedId, waiting, finished, maxTiles: MAX_TILES, isResolvable: isTileResolvableRef.current,
          resolve: (key) => resolveDraftAlias(draftAliasRef.current, key),
        }));
      }
      if (id.startsWith('layout-')) {
        chooseStageLayout(id.slice(7));
        if (focusedId) toggleFocus(focusedId);
      }
      if (id === 'side') panel.show('Ask');
      if (id === 'changes') panel.show('Changes');
      if (id === 'panel') panel.toggle();
      if (id === 'screen') window.dispatchEvent(new CustomEvent('harbor-screen', { detail: selectedId }));
      if (id === 'comment') {
        const detail = { sessionId: selectedId, comments: true };
        if (window.dispatchEvent(new CustomEvent('harbor-point-mode', { detail, cancelable: true }))) panel.show('Artifacts', detail);
      }
      if (id === 'focus') toggleFocus(selectedId);
      if (id === 'terminal') toggleTty(selectedId);
      if (id === 'close') closeTile(selectedId);
    }
  }, [sessionsWithSynthetic, openSession, selectedId, taskAdds, tasks.doc, openNewSession, setView, panel, chooseStageLayout, focusedId, toggleFocus, toggleTty, closeTile,
    attentionDescriptors, transcripts, sendStates, needsYou]);

  const drop = useFileDrop({
    sessionId: selectedId,
    sessionTitle: selectedSession?.title || null,
    getDraft,
    patchDraft,
  });

  return (
    <div className="app-root" data-dropping={drop.active ? drop.prompt.kind : undefined}>
      <TitleBar
        jumpOpen={jumpOpen} onToggleJump={toggleJump}
        sharing={preferences} shareError={shareError}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenPreferences={() => setPrefsOpen(true)}
        onNewSession={openNewSession}
        profiles={profiles}
        needs={concealed ? null : {
          starts, gridSize, saveSharing, cycleSharing,
          command: id => onJumpOpen({ kind: 'command', id }, {}),
          chooseGrid: size => {
            setView('agents');
            chooseStageLayout('tiles');
            setGridSize(size);
            if (focusedId) toggleFocus(focusedId);
          },
          ids: needsYou, workingIds, transcripts, workers, selectedId: view === 'agents' ? selectedId : null,
          justClosed: stage.justClosed, movedFrom: stage.movedFrom,
          agents: view === 'agents',
          attention,
          openIds: openSessionIds,
          said: (id) => {
            const last = transcripts.get(id)?.blocks?.findLast((b) => (b.kind === 'assistant' && b.text && !b.pictureOf) || (b.kind === 'user' && !b.steer && !(b.queued && b.queueState === 'waiting')));
            return last?.kind === 'assistant' ? last.text : '';
          },
          panel,
          onSeen: (ids) => {
            const now = Date.now();
            setSeenStore((old) => ids.reduce((store, id) => markSeen(store, id, now), old));
            setLooks((prev) => sinceLine.answered(prev, ids, now));
          },
          sessions: sessionsWithSynthetic,
          asks: asksBySession,
          onOpen: (id) => revealRef.current?.(id),
          onAnswer: (id, payload) => window.harbor.asks.answer({ id, ...payload }),
        }}
        stageLayout={view === 'agents' ? focusedId ? 'one' : stageLayout : null}
        onCommand={(id) => onJumpOpen({ kind: 'command', id }, {})}
        workers={workers}
        onOpenWorker={openSession}
      />
      {view === 'agents' && <WindowSwitch tiles={tiles} selectedId={selectedId} sessions={sessionsWithSynthetic}
        stateFor={stateFor} select={selectTile} concealed={concealed} />}
      {jumpOpen && <Jump concealed={concealed} key={preferences.hideContents} sessions={jumpSessions} files={concealed ? [] : jumpFiles.files} filesError={!concealed && jumpFiles.error}
        commands={jumpCommands} recent={recentIds.filter((id) => id !== selectedId)} onOpen={onJumpOpen} onClose={closeJump} />}
      <ResizeGrips />
      <ContextMenu />
      {sayAll && !concealed ? (
        <SayAll
          key={sayAll}
          kind={sayAll}
          input={{
            sessions: sessionsWithSynthetic,
            tiles,
            paneOf: resolvePane,
            headerOf: (session) => transcripts.get(session.id)?.header || null,
            lightOf: lightFor,
            blocked: (session) => waitingIds.has(session.id),
            elsewhere: (pane) => Boolean(bridge.state.externalControl?.[pane.paneId]),
            outside: isExternalLive,
          }}
          send={sayTo}
          errorOf={(id) => (sendStates.get(id)?.phase === 'error' ? sendStates.get(id).detail : null)}
          onClose={() => setSayAll(null)}
        />
      ) : null}
      {helpOpen ? <HelpOverlay onClose={() => setHelpOpen(false)} /> : null}
      {prefsOpen ? <PreferencesDialog save={saveSharing} onClose={() => setPrefsOpen(false)} /> : null}
      {configRequest ? (
        <NewSessionConfig
          firstCommand={preferences.firstCommand}
          request={configRequest}
          onClose={() => setConfigRequest(null)}
          onStart={(payload) => window.harbor.session.newInProject({ ...payload, stageSlot: configRequest.stageSlot })}
          onReconfigure={reconfigureSelected}
        />
      ) : null}
      <main className="app-shell">
        <Sidebar
          concealed={concealed}
          onOpenSession={openSession}
          onCloseSession={closeTile}
          openSessionIds={openSessionIds}
          selectedSessionId={selectedId}
          attention={attention}
          needsYou={needsYou}
          turnIds={turnIds}
          searchRef={searchRef}
          onNewSession={openNewSession}
          view={view}
          onViewChange={setView}
          orchEnabled={orchEnabled}
          taskAlert={taskAlert}
        />
        <section className="workspace">
          <UpdateBanner />
          <div className="center-pane" aria-label="Workspace">
            <ErrorBoundary key={view} name={VIEW_NAMES[view] || 'Agents'}>
            {view === 'orch' ? (
              orchProject ? (
                <OrchPanel
                  project={orchProject}
                  onClose={() => { setOrchProject(null); setView('agents'); }}
                />
              ) : (
                <OrchLiveRuns projects={sidebarModel.projects} onPick={setOrchProject} focusParentId={delegationFocus} onOpenSession={openOrchSession} />
              )
            ) : view === 'tasks' ? (
              <TasksView
                showMyDay={showMyDay} onMyDayShown={() => setShowMyDay(false)}
                additions={taskAdds}
                doc={tasks.doc}
                today={today}
                recovery={tasks.recovery}
                error={tasks.error}
                notice={tasks.notice}
                dismissNotice={tasks.dismissNotice}
                mutate={tasks.mutate}
              />
            ) : view === 'notes' ? (
              <NotesView />
            ) : view === 'board' ? (
              <WhiteboardView />
            ) : view === 'artifacts' ? (
              <ArtifactsView sessionsById={sessionsWithSynthetic} />
            ) : (
              <Stage
                firstTicket={firstCommands.current.get(selectedId)} consumeFirst={consumeFirst}
                stateFor={stateFor} concealed={concealed}
                looks={looks}
                onScheduled={(item) => {
                  announce({ text: 'Message set for later', label: 'Open', id: item.sessionId, waiting: true });
                  const current = getDraft(item.sessionId);
                  if (current.text === item.text && current.attachments.length === item.attachments.length &&
                    item.attachments.every((a, i) => a.path === current.attachments[i].path)) clearDraft(item.sessionId);
                }}
                onTakeLater={(item) => {
                  announce({ text: 'Message back in draft', label: 'Open', id: item.sessionId });
                  patchDraft(item.sessionId, later.restored(getDraft(item.sessionId), item));
                  revealRef.current?.(item.sessionId);
                }}
                hideContents={preferences.hideContents}
                panel={panel}
                tiles={tiles}
                asksBySession={asksBySession}
                waitingIds={waitingIds}
                workingIds={workingIds}
                sessionsById={sessionsWithSynthetic}
                transcripts={transcripts}
                selectedId={selectedId}
                attention={attention}
                resolvePane={resolvePane}
                sendStates={sendStates}
                externalControl={bridge.state.externalControl || {}}
                focusedId={focusedId}
                onSelect={selectTile}
                onPlace={placeTile}
                layout={stageLayout}
                gridSize={gridSize}
                onClose={closeTile}
                onToggleTty={toggleTty}
                onToggleFocus={toggleFocus}
                onNewSession={openNewSession}
                onSend={sendToSelected}
                onInterrupt={interruptSelected}
                onSendNow={sendNowSelected}
                liveVoice={voice}
                onCancelQueued={cancelQueuedSend}
                onResume={resumeSelected}
                onTakeover={takeoverSelected}
                onRunWorkflow={runWorkflow}
                onOpenConfig={openSessionConfig}
                handoffChains={handoffChains}
                onHandoffChain={startHandoffChain}
                onSayAll={concealed ? undefined : setSayAll}
                onOpenDelegations={(id) => { if (!orchEnabled) return; setDelegationFocus(id); openOrch(null); }}
                orchSummaries={orchSummaries}
                onOpenOrch={(session) => openOrch({
                  label: session.project || 'Project',
                  sessions: [session],
                  queueId: orchSummaries[session.cwd]?.queueId || null,
                })}
                draft={selectedDraft}
                onDraftChange={onDraftChange}
                onDraftClear={onDraftClear}
                appendSessionDraft={appendSessionDraft}
                xterm={xterm}
                isExternalLive={isExternalLive}
              />
            )}
            </ErrorBoundary>
          </div>
        </section>
      </main>
      {drop.active ? (
        <div className={`drop-zone drop-zone-${drop.prompt.kind}`} aria-hidden="true">
          <div className="drop-zone-card">
            <span className="drop-zone-glyph">{drop.prompt.kind === 'refused' ? '✕' : '⤓'}</span>
            <span className="drop-zone-text">{drop.prompt.text}</span>
          </div>
        </div>
      ) : null}
      {selectedSession?.provider === 'gemini' && selectedSession.cwd && !drop.report &&
        <GeminiProjectNotice key={selectedSession.cwd} dir={selectedSession.cwd} />}
      {drop.report ? (
        <div className="drop-toast" role="status">{drop.report}</div>
      ) : null}
    </div>
  );
}

// A popped-out board window (main loads index.html?window=board) renders ONLY the
// whiteboard, filling the OS window: no rail, no titlebar, no session plumbing.
// Board data is file-backed over IPC, so it needs none of the app shell.
const isBoardWindow = new URLSearchParams(window.location.search).get('window') === 'board';

// The opt-in preferences (theme, resume-command flags) belong to the document,
// not to App. Main's answer comes after the first paint, so the theme it named
// last time is applied first and a chosen theme never flashes the default
// palette. A missing channel keeps the defaults.
applyPreferences({ theme: rememberedTheme(), hideContents: rememberedMode() });
const writer = preferenceWriter((preferences) => window.harbor.setup.savePreferences({ preferences }));
window.harbor?.setup?.onPreferences?.((prefs) => writer.receive(prefs));
async function saveSharing(change) {
  const result = await writer.update(change);
  if (change.hideContents || 'contentProtection' in change) {
    window.dispatchEvent(new Event(result?.ok ? 'harbor-sharing-saved' : 'harbor-sharing-error'));
  }
  return result;
}
const cycleSharing = () => saveSharing({ hideContents: sharing.nextMode(writer.requested().hideContents) });
window.addEventListener('keydown', (event) => {
  if (event.key !== 'F8' || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!event.repeat) cycleSharing();
}, true);
window.harbor?.setup?.state?.()
  .then((state) => writer.receive(state?.preferences, true))
  .catch(() => { /* what is applied stays */ });

terminalFont.load(document.fonts); // there before the first terminal opens
createRoot(document.getElementById('root')).render(
  isBoardWindow ? (
    <React.StrictMode>
      <div className="board-window">
        <ErrorBoundary name="Board"><WhiteboardView /></ErrorBoundary>
      </div>
    </React.StrictMode>
  ) : (
    <React.StrictMode>
      <ProfilesProvider>
        <div className="ground" aria-hidden="true" />
        <App />
        {/* Deliberately a SIBLING of App, not a gate around it: first run must
            not entangle itself with the rail, the stage or their persisted
            state, and the wizard is a full-surface overlay either way. */}
        <SetupGate />
      </ProfilesProvider>
    </React.StrictMode>
  ),
);
