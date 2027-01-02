'use strict';
const { subSessionReadOnly } = require('../shared/sub-sessions.cjs');

// Sends and screen reads run here; never below the batch work sessions start
// (daemon/interactive-priority.js).
require('../daemon/interactive-priority.js').raiseToInteractive();
const { app, crashReporter, BrowserWindow, Menu, ipcMain: electronIpcMain, dialog, clipboard, nativeImage, Notification, powerMonitor, protocol, session, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
// Before anything can spawn: a Finder/Dock launch carries launchd's bare PATH,
// which cannot find claude, codex or anything Homebrew installed (login-path.js).
const loginPath = require('./login-path.js').applyLoginPath();
console.log(`PATH: ${loginPath.source}`);
console.log(`SSH_AUTH_SOCK: ${loginPath.sshAuthSock}`);
const { STILL_READING, createSidebarBridge } = require('./sidebar-bridge.js');
const { projectLabelForCwd: sharedProjectLabelForCwd } = require('../shared/project-label.cjs');
const {
  ARTIFACT_SCHEME,
  artifactUrl,
  filePathFromUrlPath,
} = require('../shared/artifact-url.cjs');
const { createHistoryProvider } = require('./providers/history.js');
const { createSystemMemoryProvider } = require('./providers/system-memory.js');
const { createLoadReader } = require('./providers/system-load.js');
const { createHiddenPrograms } = require('./providers/hidden-programs.js');
const { createAskInbox } = require('./providers/ask-inbox.js');
const { createTitlesProvider, createDescriber, scheduleTitler: scheduleTitlesProvider } = require('./providers/titles.js');
const { createConfigStore, resolveConfigFile } = require('./config/store.js');
const { scriptInvocation } = require('./script-exec.js');
const { createLaunchActions, resolveProviderProfile } = require('./actions/launch.js');
const {
  createSessionOwnerProbe,
  createTakeoverOwner,
  createTakeoverHandler,
  createSessionOperationGate,
  gateLaunchActions,
  startResumeFollowup,
} = require('./actions/takeover.js');
const { platform } = require('./platform/index.js');
const {
  resolveContextDir, resolveSignalPolicy, resolveLaunchPolicy, resolveDialogPolicy, resolveSessionStorePolicy,
  createSignalGuard, createDialogGuard, createInjectableExecFile, resolveE2eFakeLaunch, resolveOwnBrowsers,
} = require('./isolation.js');
const {
  createOrchestrationActions,
  checkExecuteMutex,
  createExecuteReservations,
  createLruCache,
} = require('./actions/orchestration.js');
const { createTerminalBridge } = require('./terminal-bridge.js');
const { deleteSessionTranscript } = require('./session-delete.js');
const { createControlClient, pingDaemonOnce } = require('./session-daemon/factory.js');
const { startLagMonitor } = require('./lag-monitor.js');
const { createGpuTelemetry } = require('./gpu-telemetry.js');
const { createCrashCapture } = require('./crash-capture.js');
const { createUsageProvider } = require('./providers/usage.js');
const { createTeamProvider } = require('./providers/team.js');
const { createLiveSessions } = require('./providers/live-sessions.js');
const { readGeminiStop } = require('./providers/gemini-turns.js');
const { createGeminiWaits } = require('./providers/gemini-waits.js');
const { normalizePreferences } = require('../shared/preferences.cjs');
const { createPlanUsageProvider } = require('./providers/plan-usage.js');
const { createCodexUsage } = require('./providers/codex-usage.js');
const { resolveLeanFile, readLean, writeLean, writeLeanProject } = require('./providers/provider-lean.js');
const { createWorkflowRuns } = require('./providers/workflow-runs.js');
const { readAccountEmails, createAccountsProvider } = require('./providers/accounts.js');
const { createSingleFlight } = require('./single-flight.js');
const {
  configureModelCatalog, createCapabilitiesProvider, newSessionOptions, modelCatalog, MODEL_VERSION_SEED,
} = require('./providers/capabilities.js');
const { compareVersionsDesc, resolveClaudeBinary } = require('./providers/model-catalog.js');
const planModels = require('./providers/plan-models.js');
const { createMcpConnections } = require('./providers/mcp-connections.js');
const { createGeminiConnections } = require('./providers/gemini-mcp.js');
const { geminiServerContext } = require('./providers/gemini-commands.js');
const { resolveGeminiConfig, geminiAccountRoot, runAgyCommand } = require('./providers/gemini-config.js');
const { createCliUpdateChecker } = require('./providers/cli-updates.js');
const { createHarborRelease } = require('./providers/harbor-release.js');
const { createDelegateProvider, deriveRun, findQueueForWorkspace, isBatchRun, geminiLaneBindings, queuePath, sameWorkspace } = require('./providers/delegate.js');
const { createTranscriptProvider, waitForHandoffPath, findProviderTranscript, readTranscriptTailSignal } = require('./providers/transcript.js');
const { createAskTranscriptResolver } = require('./ask-transcript-path.js');
const { createPendingAskReader } = require('./providers/pending-ask.js');
const { lastPermissionMode, resumeModeArgs } = require('./providers/claude-resume-mode.js');
const { createSessionSend, createLinkRegistry } = require('./session-send.js');
const { revealNewSessionWindow } = require('./new-session-window.cjs');
const { resolveWorkflowLaunch, checkWorkflow, waitForWorkflow } = require('./workflows.js');
const {
  startSessionDaemon,
  parseSecondInstanceArgs,
  buildSecondInstancePayload,
} = require('./lifecycle.js');
const { createControlIntents, isControlIntent, refuseColdStart } = require('./control-intent.js');
const { ASKING_PROVIDERS, createNotifier, createWindowStatus, createStatusQueue } = require('./notify.js');
const { createMutedSessions } = require('./muted-sessions.js');
const { canReceivePush, planRendererRecovery } = require('./renderer-recovery.js');
const { createBootRecovery } = require('./boot-recovery.js');
const { createArtifactsProvider } = require('./providers/artifacts.js');
const { createTaskStore } = require('./providers/tasks.js');
const { createNoteStore } = require('./providers/notes.js');
const { createWhiteboardStore } = require('./providers/whiteboard.js');
const { createArtifactThumbs } = require('./providers/artifact-thumbs.js');
const { createProjectIconProvider } = require('./providers/project-icons.js');
const { createIconGenerator, scheduleIconGen } = require('./providers/icon-gen.js');
const { createLeave } = require('./leave.js');
const { createDaemonWatchdog } = require('./daemon-watchdog.js');
const { createWedgeRecovery } = require('./wedge-recovery.js');
const {
  createImageWriter,
  createImageReader,
  registerClipboardImageIpc,
} = require('./clipboard-images.js');
const { registerWhisperIpc } = require('./whisper-transcription.js');
const { registerVoiceIpc } = require('./voice-realtime.js');
const { registerContextMenuIpc, attachContextMenu } = require('./context-menu.js');
const { registerSetupIpc } = require('./setup/ipc.js');
const { createRouter } = require('./rpc/router.js');
const { bindIpcMain } = require('./rpc/ipc-transport.js');
const { isShellNavigation, navigationReplacesPage } = require('./shell-navigation.js');
const { safeExternalUrl } = require('../shared/elicitation.cjs');

const rpcRouter = createRouter();
const ipcMain = {
  handle(method, handler) {
    rpcRouter.register(method, (payload, ctx) => handler(ctx.event, payload));
  },
  on(method, handler) {
    rpcRouter.register(method, (payload, ctx) => handler(ctx.event, payload));
  },
};

// The platform layer owns clipboard and notification capability; it needs the
// Electron bindings injected once, here at the composition root, so the adapters
// stay unit-testable without Electron.
platform.configureElectron({ clipboard, nativeImage, Notification });

let harborConfig = null;
let configStore = null;

function configuredProfileId(id) {
  if (!harborConfig) return id || null;
  return harborConfig.profiles.find((profile) => profile.id === id)?.id
    || harborConfig.profiles.find((profile) => profile.isDefault)?.id
    || harborConfig.profiles[0]?.id
    || null;
}

// The Artifacts view renders agent-produced files through this scheme instead
// of file://. Indexed files use the local host and session panel previews
// use a separate host authorized for that file and its local assets.
// Registration must happen before app ready. The scheme NAME and the
// path rule both live in ../shared/artifact-url so the renderer that builds a
// URL and this handler that serves it cannot drift apart.
// Per-project icons come from the user's own directory rather than the bundle,
// so they need a scheme too. Same posture as artifacts: the handler serves only
// a file the index found in that one folder, and never a path composed from
// anything the renderer said.
const ICON_SCHEME = 'harbor-icon';
// Transcript images (2026-11-05): conversation blocks carry a reference and the
// bytes live once in providers/image-store.js; a window loads an image through
// this scheme only when it draws it. Serves only an id the store holds.
const IMAGE_SCHEME = 'harbor-image';
protocol.registerSchemesAsPrivileged([
  { scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: ARTIFACT_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: ICON_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

function broadcastDaemonBanner() {
  sendToRenderer('daemon:banner', daemonBanner);
}

// Ping the session daemon and start it when needed. HARBOR_NO_DAEMON_START=1
// keeps harnesses from touching the real daemon. `recover: true` routes the
// start through `harbor-sessiond recover` (the wedge lane: identity-verified
// put-down of a mute owner, then start) and waits longer, because recover's
// hysteresis and release waits legitimately take ~15-25s where a plain start
// answers in ~1s. Boot-time connects stay plain `start`: there is no wedge
// evidence at boot, and recover's hysteresis would slow every cold start.
async function connectDaemon({ recover = false } = {}) {
  const pingOnce = async () => {
    try {
      await pingDaemonOnce({ env: process.env, sessionStorePolicy });
      return null;
    } catch (error) { return error; }
  };
  let failure = await pingOnce();
  if (failure && process.env.HARBOR_NO_DAEMON_START !== '1') {
    console.log(`session daemon not answering; ${recover ? 'recovering' : 'starting'} via harbor-sessiond`);
    try { startSessionDaemon(undefined, { recover }); } catch (error) {
      console.warn(`harbor-sessiond ${recover ? 'recover' : 'start'} failed:`, error.message);
    }
    const attempts = recover ? 160 : 20;
    for (let attempt = 0; attempt < attempts && failure; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      failure = await pingOnce();
    }
  }
  if (!failure) {
    daemonBanner = 'ok';
    return true;
  }
  daemonBanner = { error: `connect_failed: ${failure.message}` };
  broadcastDaemonBanner();
  return false;
}

// E2E instances must never share the real profile: the renderer persists the
// stage (localStorage) there, and a test run would restore; or clobber;
// Pat's actual open windows.
if (process.env.HARBOR_E2E === '1') {
  // A pinned profile lets a harness keep state that is expensive to rebuild
  // per run (the spellchecker's downloaded .bdic dictionary is the reason this
  // exists). Still never the real profile: the default stays per-pid throwaway.
  app.setPath('userData', process.env.HARBOR_E2E_USER_DATA
    || path.join(os.tmpdir(), `harbor-e2e-${process.pid}`));
}

// A harness has no microphone, and live voice mode needs one. Chromium's fake
// capture device supplies a synthetic stream so the WebRTC handshake, the data
// channel and the tool loop can all be driven for real; only the audio is fake.
// E2E ONLY: Pat's own runs must use his actual microphone and be asked properly.
if (process.env.HARBOR_E2E === '1') {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}

const smokeMode = process.argv.includes('--smoke');
// Out-of-band restarts (daemon watchdog, ship-loop relaunches) come up WITHOUT
// taking focus: mutter maps an unfocused window below the focused one, so a
// game keeps the screen. This replaces the accidental protection the game's
// always-on-top used to provide (its focus-denial side effect died with the
// 2026-07-15 toast fix; live-caught 2026-07-24 when a restart landed on the
// game). Pat's own launches and clicks keep normal focus.
const noFocusSteal = process.argv.includes('--no-focus-steal');
const verifyMode = process.argv.includes('--verify-sidebar');
const verifyTerminalMode = process.argv.includes('--verify-terminal');
const verifyMetersMode = process.argv.includes('--verify-meters');
const verifyOrchMode = process.argv.includes('--verify-orch');
const stressMode = process.argv.includes('--stress-terminal');
const e2eMode = process.env.HARBOR_E2E === '1';

// How this process started and how it ended, durably (2026-09-04: six boots in
// eighteen minutes, two with no window, nothing anywhere saying why; the app
// is launched from a shortcut, so stdout is the void). Same gating as the
// freeze log: off under E2E unless a harness relocates it, HARBOR_NO_PERF_LOG
// silences it, HARBOR_LIFECYCLE_LOG names the file outright.
const { createLifecycleLog } = require('./lifecycle-log.js');
const lifecycle = createLifecycleLog({
  file: process.env.HARBOR_LIFECYCLE_LOG
    || path.join(process.env.HARBOR_PERF_LOG_DIR || path.join(os.homedir(), '.cache', 'harbor', 'perf'), 'lifecycle.jsonl'),
  enabled: process.env.HARBOR_NO_PERF_LOG !== '1'
    && !(e2eMode && !process.env.HARBOR_PERF_LOG_DIR && !process.env.HARBOR_LIFECYCLE_LOG),
});
const errorText = (error) => (error && (error.stack || error.message)) ? String(error.stack || error.message).slice(0, 2000) : String(error);
const e2eFakeLaunch = resolveE2eFakeLaunch(process.env);
const appStartMs = Date.now();
let coldStartInteractiveMs = null;
const e2eLaunchCalls = [];
let previewSent;

let mainWindow = null;
let preview = null;
let bootRecovery = null;
let sidebarBridge = null;
let liveSessions = null;
let geminiWaits = null;
let terminalBridge = null;

// Push an IPC message to the renderer only if the window is still alive. A bare
// window.webContents.send(...) guards a null window but NOT a destroyed
// webContents: during a reload or quit, an in-flight pane-stream frame, status,
// or update can arrive after teardown and throw "Object has been destroyed",
// which surfaces as an uncaught-exception dialog (live-caught). Route every
// push through this guard instead.
function sendToRenderer(channel, ...args) {
  rpcRouter.emit(channel, ...args);
}

function getRendererWebContents() {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  const wc = mainWindow.webContents;
  // isDestroyed() alone is NOT enough: a CRASHED renderer leaves a WebContents
  // that reports itself healthy while the frame underneath is gone, and
  // Electron then prints the failure from inside send() where no try/catch of
  // ours can reach it. That is the 704 log lines of 2026-08-10. See
  // renderer-recovery.js.
  return canReceivePush(wc) ? wc : null;
}
// Assigned at the composition root, but it resolves the SAME policy on demand
// if called before that, so no ordering change can ever leave a native dialog
// unguarded (see main/isolation.js).
let assertDialogAllowed = (what) => createDialogGuard({
  policy: resolveDialogPolicy({
    userDataPath: app.getPath('userData'),
    defaultUserDataPath: path.join(app.getPath('appData'), app.getName()),
  }),
})(what);
// A link opening in the default browser is a real effect on this machine, so
// it answers to the same launch policy as a session launch: a harness records
// it (HARBOR_E2E_FAKE_LAUNCH) and any other isolated profile refuses it. That
// is what keeps a drive that clicks a link from putting a browser over Pat's
// screen. Resolved per call, like assertDialogAllowed, so it is guarded from
// the first window onward.
function openExternalLink(url) {
  if (e2eFakeLaunch) {
    e2eLaunchCalls.push({ command: 'open-external', argv: [url], ts: Date.now() });
    return;
  }
  const policy = resolveLaunchPolicy({
    userDataPath: app.getPath('userData'),
    defaultUserDataPath: path.join(app.getPath('appData'), app.getName()),
  });
  if (!policy.allowed) {
    console.warn('isolation:', policy.reason, '(blocked opening a link)');
    return;
  }
  shell.openExternal(url).catch((error) => console.warn('could not open link:', error.message));
}
let launchActions = null;
let takeoverHandler = null;
// Module scope on purpose: the E2E seam that asks whether a session still has a
// live owner is registered in registerIpc(), which runs long before the probe is
// built, so a function-scoped binding would make that handler a silent no-op.
let sessionOwnerProbe = null;
const sessionOperationGate = createSessionOperationGate();
let orchActions = null;
let delegateProvider = null;
// The Orch view's team chart (providers/team.js), and the one desktop
// subscription that pushes its changes.
let teamProvider = null;
let teamUnsubscribe = null;
// registerIpc's run lister, reachable by the team provider created earlier.
let orchListRuns = null;
let orchWatcher = null;
let orchSummaryWatchers = [];
let orchSummaryExpiryTimer = null;
let usageProvider = null;
let codexUsage = async () => ({});
let planUsageProvider = null;
let cliUpdates = null;
let transcriptProvider = null;
let taskStore = null;
let noteStore = null;
let whiteboardStore = null;
// The live AskUserQuestion, read off the session's transcript file whenever the
// question card polls. Transcript paths are cached per session id; the reader
// caches the parse per file identity.
const pendingAskReader = createPendingAskReader();
// Which transcript the question card reads, and the two rules that keep it
// finding one: the index is a cache rather than the source of truth, and a miss
// is never remembered. Both are proven in test/main/ask-transcript-path.test.js;
// see that module's header for the incident.
const askTranscript = createAskTranscriptResolver({
  getSessionMeta: (sessionId) => sidebarBridge?.getSessionMeta?.(sessionId),
  findTranscript: findProviderTranscript,
});
async function liveAskFor(sessionId) {
  const transcriptPath = await askTranscript.resolve(sessionId);
  if (!transcriptPath) return null;
  return pendingAskReader.readAsync(transcriptPath);
}
let sideQuestion = null;
let screenControl = null, previousWindow = () => null;
let sessionSend = null;
let sendLater = null;
const wayOut = createLeave({
  stopMessages: () => sendLater?.stop(),
  saveLists: () => sidebarBridge?.close(),
  relaunch: (args) => app.relaunch({ args }),
  exit: () => app.exit(0),
});
let capabilitiesProvider = null;
let connectionsProvider = null;
let geminiConnections = null;
let paneLinks = null;
let stopMainLagMonitor = null;
let usageTimer = null;
let daemonWatchdog = null;
let notifier = null;
let mutedSessions = null;
let codexWindowStatus = () => {};
// Set once the app is on its way out, so a renderer dying as part of the quit
// is not mistaken for a crash worth recovering from.
let shuttingDown = false;
// Renderer deaths in the current streak, for the crash-loop bound.
let rendererDeaths = { count: 0, at: 0 };
let badgeUnsupportedLogged = false;
let daemonBanner = null; // 'ok' | { error, protocol?, schemaVersion? }
let systemMemory = null; // the commit meter (providers/system-memory.js)
let hiddenPrograms = null; // the browsers agents run without a window (providers/hidden-programs.js)
let askInbox = null; // questions arriving through bin/harbor-ask-hook (providers/ask-inbox.js)
let sessionStorePolicy = null;
let pendingNewSessionIntent = null;
const controlIntents = createControlIntents(); // queues until bound to the send engine

function setAppBadgeCount(count) {
  // On Windows the taskbar badge IS the overlay icon the renderer draws
  // (taskbar-badge:set), and app.setBadgeCount is NOT a no-op there: it writes
  // the same overlay slot, so notify's count (0 the moment Harbor has focus)
  // wiped the blue/amber badge every few seconds. Filmed 2026-10-04: the
  // overlay applied, setBadgeCount(0) erased it, and only a fresh set brought
  // it back. That wipe-and-resend cycle was the 2026-09-29 blinking; once
  // repeats were deduped it became "no badge at all".
  if (process.platform === 'win32') return;
  try {
    const supported = app.setBadgeCount(count);
    if (supported === false && !badgeUnsupportedLogged) {
      badgeUnsupportedLogged = true;
      console.warn('taskbar badge count is unsupported by this desktop environment');
    }
  } catch (error) {
    if (!badgeUnsupportedLogged) {
      badgeUnsupportedLogged = true;
      console.warn('taskbar badge count could not be updated:', error.message);
    }
  }
}

async function workflowRefusal({ sessionId, pane }) {
  if (!await sidebarBridge.sure({ sessionId, pane })) return STILL_READING;
  if (sidebarBridge.isDelegated(sessionId) || (pane && sidebarBridge.isDelegatedPane(pane.paneId))) {
    return 'Delegated agents are read-only.';
  }
  return null;
}

// One launch path for every new-session entry point (rail +P/+T, stage slot,
// app menu, Copilot-key chord). Claude Code does NOT write the session JSONL
// until the first message (live-caught 2026-07-18). Claude now receives a
// caller-minted id at launch, so its fresh pane opens on that real id. Codex
// cannot receive an id at launch, so it still opens on a provisional pane key
// and upgrades when the first message materializes its rollout.
async function launchNewSession({
  account, cwd, provider = 'claude', model, effort = 'default', command = null, prompt = null, stageSlot, firstCommand,
  permission = null, search = false, addDirs = [], background = false, onRevealed = null,
}) {
  // A Gemini profile may name its own profile root (agy keeps its store under
  // <root>\.gemini); its new conversation is looked for there, never in the
  // default profile. A Codex plan's rollouts are under its own home the same way,
  // the one bin/ai launches it on.
  const providerHome = provider === 'gemini'
    ? ((harborConfig?.profiles || []).find((p) => p.provider === 'gemini' && p.id === account)?.configHome || os.homedir())
    : provider === 'codex' ? resolveProviderProfile(harborConfig?.profiles || [], account, 'codex')?.configHome : undefined;
  const [preIds, knownIds] = await Promise.all([
    sessionSend.paneIdSet(),
    provider === 'claude'
      ? Promise.resolve(new Set())
      : sessionSend.listTranscriptIds(cwd, provider, providerHome),
  ]);
  const sinceMs = Date.now();
  const result = await launchActions.newSession({ account, cwd, provider, model, effort, prompt, permission, search, addDirs, separate: background });
  revealNewSessionWindow({
    result,
    provider,
    cwd,
    account,
    model,
    effort,
    stageSlot,
    background,
    preIds,
    knownIds,
    sinceMs,
    providerHome,
    findFreshPane: (args) => sessionSend.findFreshPane(args),
    findFreshTranscript: (args) => sessionSend.findFreshTranscript(args),
    setLink: (id, pane) => paneLinks.set(id, pane),
    focusPane: (pane) => terminalBridge.requestFocusPane(pane),
    emitLaunched: (payload) => {
      // The rail draws its own badge from the sidebar model, not from the
      // window's launch facts, so telling only the renderer left the rail row
      // wearing the default plan's letter for the whole pre-transcript gap.
      sidebarBridge?.noteLaunchedHome?.(payload.sessionId, payload.account);
      sendToRenderer('session:launched', firstCommand && !prompt && !payload.replacesKey
        ? { ...payload, firstCommand } : payload);
    },
    onPaneReady: async (sessionId, fresh) => {
      // Effort is applied by the LAUNCH FLAG now (bin/ai passes --effort straight
      // to the claude CLI), not by typing "/effort <level>" once the composer
      // settles. That send was the 5-10s lag after every new session, and it
      // wiped whatever Pat had started typing in the meantime (2026-07-27): the
      // command materialized the transcript, the window's id upgraded from
      // pane:<id> to the real session id, and his draft was keyed to the old one.
      // Nothing here should ever write into a session Pat is already typing into.
      let commandError = null;
      if (command) {
        try {
          const reason = await workflowRefusal({ sessionId, pane: fresh });
          if (reason) throw new Error(reason);
          const ready = await waitForWorkflow(sessionSend, provider, fresh.paneId);
          if (!ready) throw new Error(`${provider} did not become ready`);
          const sent = await sessionSend.send({ sessionId, text: command, pane: fresh, provider, strictTarget: background });
          if (!sent?.ok) throw new Error(sent?.reason || `could not send ${command}`);
        } catch (error) {
          commandError = error;
          sendToRenderer('send:status', {
            sessionId, phase: 'error', detail: `Preset command failed: ${error.message}`,
          });
        }
      }
      onRevealed?.({ sessionId, paneId: fresh.paneId, error: commandError });
    },
    refreshHistory: () => sidebarBridge?.refreshHistory?.() || Promise.resolve(),
  }).then(() => onRevealed?.({ error: new Error('the new pane did not appear') }), (error) => {
    // (onRevealed keeps its first answer: a pane that was revealed already said so.)
    console.error('new-session window reveal failed:', error.message);
    onRevealed?.({ error });
  });
  return result;
}

function runNewSessionIntent(intent) {
  launchNewSession(intent).catch((err) => {
    console.error('new-session intent failed:', err.message);
    // The user pressed a chord and nothing appeared: say why, once.
    platform.notify('Harbor', `New session failed: ${err.message}`);
  });
}

function broadcastUsageUpdate() {
  if (!mainWindow) return;
  sendToRenderer('usage:update');
}

// THE canonical rule, from shared/project-label.cjs, not a copy of it. Both this
// file and src/server/compose.js kept their own hand-written version, each
// missing the Windows drive-letter branch the shared module has, which is
// exactly the two-labellers-for-one-directory shape that module's header
// records as a live incident (2026-08-05: one folder appeared as two rail
// groups because the sessiond adapter and the history index disagreed).
function projectLabelForCwd(cwd) {
  return sharedProjectLabelForCwd(cwd, os.homedir());
}

const WINDOW_STATE_PATH = path.join(os.homedir(), '.cache', 'harbor', 'window-state.json');
const windowPresentation = require('./window-presentation.js');

function readWindowState() {
  try { return JSON.parse(require('node:fs').readFileSync(WINDOW_STATE_PATH, 'utf8')); }
  catch { return null; }
}

function persistWindowState(window) {
  try {
    // While maximized, getBounds() is the full screen rect; save the normal
    // bounds so un-maximizing later restores the real size.
    const state = windowPresentation.savedState(window);
    require('node:fs').mkdirSync(path.dirname(WINDOW_STATE_PATH), { recursive: true });
    require('node:fs').writeFileSync(WINDOW_STATE_PATH, JSON.stringify(state));
  } catch { /* never let state saving break the app */ }
}

function clampToDisplay(saved) {
  try {
    const { screen } = require('electron');
    const display = screen.getDisplayMatching(saved);
    const area = display.workArea;
    const intersects = saved.x < area.x + area.width && saved.x + saved.width > area.x
      && saved.y < area.y + area.height && saved.y + saved.height > area.y;
    if (intersects) return saved;
  } catch { /* fall through to centered default */ }
  return { width: saved.width, height: saved.height };
}

async function captureScreenshot(window, filename) {
  const image = await window.webContents.capturePage();
  const verifySubdir = e2eMode ? 'e2e' : '';
  const verifyDirectory = path.join(__dirname, '../../verify', verifySubdir);
  await fs.mkdir(verifyDirectory, { recursive: true });
  const target = path.join(verifyDirectory, filename);
  await fs.writeFile(target, image.toPNG());
  return target;
}

function markColdStartInteractive() {
  if (!e2eMode || coldStartInteractiveMs != null) return;
  coldStartInteractiveMs = Date.now() - appStartMs;
}

async function runVerifySidebar(window) {
  await new Promise((resolve) => setTimeout(resolve, 4000));
  const paths = [];
  paths.push(await captureScreenshot(window, 'sidebar-default.png'));
  await window.webContents.executeJavaScript(`
    document.querySelector('.sidebar-search-input')?.focus();
    const input = document.querySelector('.sidebar-search-input');
    if (input) {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      nativeSetter.call(input, 'cdt');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  `);
  await new Promise((resolve) => setTimeout(resolve, 800));
  paths.push(await captureScreenshot(window, 'sidebar-search.png'));
  await window.webContents.executeJavaScript(`
    document.querySelector('[data-filter="7d"]')?.click();
  `);
  await new Promise((resolve) => setTimeout(resolve, 800));
  paths.push(await captureScreenshot(window, 'sidebar-filter-7d.png'));
  await window.webContents.executeJavaScript(`
    const older = document.querySelector('.sidebar-older-button');
    if (older) older.click();
  `);
  await new Promise((resolve) => setTimeout(resolve, 800));
  paths.push(await captureScreenshot(window, 'sidebar-older-expanded.png'));
  const stats = await window.webContents.executeJavaScript(`
    ({
      sessionRows: document.querySelectorAll('.sidebar-session-row').length,
      indexerCount: window.__harborSidebarStats?.indexerSessionCount ?? null,
    })
  `);
  console.log('VERIFY_SCREENSHOTS', JSON.stringify(paths));
  console.log('VERIFY_STATS', JSON.stringify(stats));
  app.exit(0);
}

async function runVerifyTerminal(window) {
  await new Promise((resolve) => setTimeout(resolve, stressMode ? 7000 : 5000));
  const domProbe = await window.webContents.executeJavaScript(`
    ({
      paneCount: document.querySelectorAll('.terminal-pane').length,
      empty: document.querySelector('.terminal-empty')?.textContent ?? null,
      wsTabs: document.querySelectorAll('.terminal-workspace-tab').length,
      tabTabs: document.querySelectorAll('.terminal-tab').length,
    })
  `);
  console.log('VERIFY_TERMINAL_DOM_PROBE', JSON.stringify(domProbe));
  if (!domProbe.paneCount) {
    throw new Error('no terminal pane found');
  }
  const paths = [];
  paths.push(await captureScreenshot(window, 'terminal-3panes.png'));

  await window.webContents.executeJavaScript(`
    (async () => {
      const pane = document.querySelector('.terminal-pane');
      if (!pane) throw new Error('no terminal pane found');
      pane.click();
      await new Promise((resolve) => setTimeout(resolve, 500));
    })()
  `);

  let focusedPaneId = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    focusedPaneId = terminalBridge.getState().controlledPaneId;
    if (focusedPaneId) break;
  }
  if (!focusedPaneId) {
    const bridgeState = terminalBridge.getState();
    const layout = Object.values(bridgeState.layouts || {})[0];
    focusedPaneId = layout?.panes?.[0]?.pane_id || null;
    if (focusedPaneId) {
      await terminalBridge.focusPane({ paneId: focusedPaneId, cols: 80, rows: 24 });
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  const roundtripMarker = `harbor_roundtrip_${Date.now()}`;
  console.log('VERIFY_TERMINAL_CONTROL', JSON.stringify({
    focusedPaneId,
    externalControl: terminalBridge.getState().externalControl,
  }));
  if (focusedPaneId) {
    const sendResult = terminalBridge.sendInput(focusedPaneId, `echo ${roundtripMarker}\r`);
    console.log('VERIFY_TERMINAL_SEND', JSON.stringify(sendResult));
    await new Promise((resolve) => setTimeout(resolve, stressMode ? 4000 : 1500));
    let echoed = false;
    const deadline = Date.now() + (stressMode ? 8000 : 2000);
    const verifyClient = createControlClient({ env: process.env, sessionStorePolicy });
    while (Date.now() < deadline) {
      echoed = await window.webContents.executeJavaScript(`
        (() => {
          const rows = Array.from(document.querySelectorAll('.terminal-pane .xterm-rows'));
          return rows.some((el) => (el.textContent || '').includes(${JSON.stringify(roundtripMarker)}));
        })()
      `);
      if (echoed) break;
      try {
        const readRes = await verifyClient.readPane(focusedPaneId, {
          source: 'recent',
          lines: 30,
          strip_ansi: true,
        });
        echoed = (readRes?.read?.text || '').includes(roundtripMarker);
      } catch {
        // keep polling
      }
      if (echoed) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    verifyClient.close();
    console.log('VERIFY_TERMINAL_ROUNDTRIP', JSON.stringify({ marker: roundtripMarker, echoed }));
    if (!echoed) {
      console.error('typed input roundtrip failed: marker not visible in focused pane');
      app.exit(1);
      return;
    }
  }

  await window.setContentSize(1400, 900);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  paths.push(await captureScreenshot(window, 'terminal-resized.png'));

  const paneCount = await window.webContents.executeJavaScript(`
    document.querySelectorAll('.terminal-pane').length
  `);

  // The renderer's lag monitor is off in the real app; this run is what reads it.
  await window.webContents.executeJavaScript('window.__harborLagStart && window.__harborLagStart()');
  const durationMs = stressMode ? 12000 : 6000;
  await new Promise((resolve) => setTimeout(resolve, durationMs));

  const rendererLag = await window.webContents.executeJavaScript(`
    window.__harborLagReport ? window.__harborLagReport() : null
  `);
  const mainLag = stopMainLagMonitor ? stopMainLagMonitor() : null;

  console.log('VERIFY_TERMINAL_SCREENSHOTS', JSON.stringify(paths));
  console.log('VERIFY_TERMINAL_PANES', paneCount);
  console.log('VERIFY_TERMINAL_LAG', JSON.stringify({ main: mainLag, renderer: rendererLag }));

  if (rendererLag && rendererLag.p95Ms >= 100) {
    console.error(`renderer p95 lag ${rendererLag.p95Ms}ms exceeds 100ms threshold`);
    app.exit(1);
    return;
  }
  if (mainLag && mainLag.p95Ms >= 100) {
    console.error(`main p95 lag ${mainLag.p95Ms}ms exceeds 100ms threshold`);
    app.exit(1);
    return;
  }

  app.exit(0);
}

async function runVerifyMeters(window) {
  await new Promise((resolve) => setTimeout(resolve, 4500));
  const meterData = await window.webContents.executeJavaScript(`
    (() => {
      const tiles = Array.from(document.querySelectorAll('.meter-tile'));
      return tiles.map((t) => ({
        account: t.dataset.account,
        email: t.querySelector('.meter-email')?.textContent ?? null,
        fiveHour: t.querySelector('[data-metric="5h"] .meter-value')?.textContent ?? null,
        weekly: t.querySelector('[data-metric="wk"] .meter-value')?.textContent ?? null,
        cost: t.querySelector('[data-metric="cost"] .meter-value')?.textContent ?? null,
        unavailable: t.querySelector('.meter-unavailable') !== null,
      }));
    })()
  `);
  console.log('VERIFY_METERS_DATA', JSON.stringify(meterData));
  const paths = [];
  paths.push(await captureScreenshot(window, 'header-meters.png'));
  await window.webContents.executeJavaScript(`
    document.querySelector('.sidebar-new-row')?.scrollIntoView();
  `);
  await new Promise((resolve) => setTimeout(resolve, 500));
  paths.push(await captureScreenshot(window, 'new-session-split.png'));
  console.log('VERIFY_METERS_SCREENSHOTS', JSON.stringify(paths));
  app.exit(0);
}

async function runVerifyOrch(window) {
  await new Promise((resolve) => setTimeout(resolve, 4500));
  // Open the orch panel for this project (harbor)
  await window.webContents.executeJavaScript(`
    (async () => {
      const model = await window.harbor.sidebar.getState();
      const proj = (model.model.projects || []).find(p => p.label === 'harbor');
      if (!proj) throw new Error('harbor project not found in sidebar');
      window.__orchTestProject = proj;
      if (typeof window.__openOrchForTest !== 'function') throw new Error('__openOrchForTest not mounted');
      window.__openOrchForTest(proj);
    })()
  `);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const orchVisible = await window.webContents.executeJavaScript(`
    document.querySelector('.orch-panel') !== null
  `);
  if (!orchVisible) throw new Error('orch panel did not appear');
  const paths = [];
  paths.push(await captureScreenshot(window, 'orch-panel.png'));

  // Fill in goal textarea for kickoff screenshot
  await window.webContents.executeJavaScript(`
    const ta = document.querySelector('.orch-goal-textarea');
    if (ta) {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      nativeSetter.call(ta, 'Test goal for screenshot');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  `);
  await new Promise((resolve) => setTimeout(resolve, 400));
  paths.push(await captureScreenshot(window, 'orch-kickoff.png'));

  // Force mutex blocked state for the execute button
  await window.webContents.executeJavaScript(`
    window.__forceOrchMutex && window.__forceOrchMutex('An orchestrate-execution session is already open in this workspace.');
  `);
  await new Promise((resolve) => setTimeout(resolve, 400));
  paths.push(await captureScreenshot(window, 'orch-mutex-refusal.png'));

  console.log('VERIFY_ORCH_SCREENSHOTS', JSON.stringify(paths));
  app.exit(0);
}

async function captureSmoke(window) {
  await new Promise((resolve) => setTimeout(resolve, 3000));
  await captureScreenshot(window, 'smoke.png');
  // app.exit orphans stream children; detach first so no observer outlives us.
  try { terminalBridge?.close?.(); sidebarBridge?.close?.(); } catch { /* exiting */ }
  app.exit(0);
}

function broadcastSidebarUpdate(payload) {
  if (!mainWindow) return;
  sendToRenderer('sidebar:update', payload.delta || payload);
}

function broadcastTerminalUpdate(payload) {
  if (!mainWindow) return;
  sendToRenderer('terminal:update', payload);
}

// One freeze log for every process (renderer stalls arrive over IPC; main
// stalls, GPU/child deaths and renderer-unresponsive events are recorded
// here), so a capture always says WHICH layer froze. Never any conversation
// text.
function appendPerfLine(payload) {
  // HARBOR_PERF_LOG_DIR relocates the log (and re-enables it under E2E), so a
  // harness can prove the capture pipeline end to end without ever writing
  // into the real freeze evidence.
  const dirOverride = process.env.HARBOR_PERF_LOG_DIR;
  if (process.env.HARBOR_NO_PERF_LOG === '1' || (e2eMode && !dirOverride)) return;
  try {
    const dir = dirOverride || path.join(os.homedir(), '.cache', 'harbor', 'perf');
    require('node:fs').mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'renderer-stalls.jsonl');
    try {
      if (require('node:fs').statSync(file).size > 2 * 1024 * 1024) {
        require('node:fs').renameSync(file, `${file}.1`);
      }
    } catch { /* no file yet */ }
    require('node:fs').appendFileSync(file, `${JSON.stringify(payload)}\n`);
    console.warn(`perf: ${payload?.kind} ${payload?.ms ?? ''}ms`, JSON.stringify(payload?.context || payload?.details || {}));
  } catch { /* logging must never break the app */ }
}

// One V8 heap snapshot per boot at a high-water heap mark, OPT-IN ONLY:
// HARBOR_HEAP_SNAPSHOT_MB=<threshold>. It named the 2026-09-06 renderer OOM
// (the useCallback closure-context chain, see renderer/use-callback.js), but a
// heap snapshot is stop-the-world for the renderer: writing the 1745MB heap
// took 40s and a 2.1GB file, and it looked like Harbor had frozen entirely,
// twice in one afternoon (lifecycle.jsonl: heap-snapshot writing 19:58:35Z ->
// written 19:59:15Z; the second at 21:09:46Z he killed after 22s). Never arm
// it by default again. When armed, it disarms after firing so a busy renderer
// is snapshotted at most once. The .heapsnapshot lands in the same
// non-virtualized ~/.cache/harbor tree as the crash dumps; load it in Chrome
// DevTools -> Memory -> Load (or stream it with a script: a 2GB file will not
// JSON.parse), sort by Retained Size. Off under HARBOR_NO_PERF_LOG / E2E.
const HEAP_SNAPSHOT_MB = Number(process.env.HARBOR_HEAP_SNAPSHOT_MB) || 0;
let heapSnapshotArmed = HEAP_SNAPSHOT_MB > 0;
function maybeSnapshotRendererHeap(usedHeapMB) {
  if (!heapSnapshotArmed) return;
  if (!Number.isFinite(usedHeapMB) || usedHeapMB < HEAP_SNAPSHOT_MB) return;
  if (process.env.HARBOR_NO_PERF_LOG === '1' || (e2eMode && !process.env.HARBOR_PERF_LOG_DIR)) return;
  const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
  if (!wc || typeof wc.takeHeapSnapshot !== 'function') return;
  heapSnapshotArmed = false; // fire once per boot, before the await
  try {
    const dir = path.join(os.homedir(), '.cache', 'harbor', 'crashdumps');
    require('node:fs').mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `renderer-${Date.now()}-${Math.round(usedHeapMB)}MB.heapsnapshot`);
    lifecycle.note('heap-snapshot', { usedHeapMB: Math.round(usedHeapMB), file, status: 'writing' });
    wc.takeHeapSnapshot(file)
      .then(() => lifecycle.note('heap-snapshot', { usedHeapMB: Math.round(usedHeapMB), file, status: 'written' }))
      .catch((error) => lifecycle.note('heap-snapshot', { file, status: `failed: ${(error && error.message) || error}` }));
  } catch (error) {
    lifecycle.note('heap-snapshot', { status: `failed: ${(error && error.message) || error}` });
  }
}

// The renderer watchdog cannot see a blocked MAIN process, and a blocked main
// process produces Pat's exact symptom: input dispatch to the renderer rides
// through this process, so a block here queues X11 auto-repeat keydowns while
// the renderer's own timers stay perfectly healthy. hrtime is monotonic and
// excludes suspend, so sleep/resume can never write a fake freeze.
function startMainStallWatch() {
  const { stallFromTick } = require('../renderer/perf-watch.cjs');
  let last = process.hrtime.bigint();
  const timer = setInterval(() => {
    const now = process.hrtime.bigint();
    const gapMs = Number((now - last) / 1000000n);
    last = now;
    const stall = stallFromTick({ now: gapMs, last: 0, tickMs: 250 });
    if (stall) appendPerfLine({ ...stall, kind: 'blocked-main-process' });
  }, 250);
  timer.unref?.();
  return () => clearInterval(timer);
}

// Rendering-mode telemetry. Reads through appendPerfLine so a GPU death and the
// stall it caused land in ONE log, already correlated by timestamp: that
// correlation is how the 2026-07-28 freeze was finally explained, and it should
// not have taken two days of forensics. Bound to the same HARBOR_NO_PERF_LOG /
// E2E gating as every other perf line, by virtue of sharing the writer.
const gpuTelemetry = createGpuTelemetry({
  getFeatureStatus: () => app.getGPUFeatureStatus(),
  getGpuInfo: (kind) => app.getGPUInfo(kind),
  // Chromium's own process table, so "is there a GPU process" stops being a
  // question answered by enumerating /proc. Measured under xvfb 2026-07-30:
  // 127us, against 3.9us for the feature status and 1.5ms for getGPUInfo.
  getAppMetrics: () => app.getAppMetrics(),
  log: appendPerfLine,
  // Test seams, same shape as every other HARBOR_* override: a drive cannot
  // wait half an hour to prove the watcher writes anything.
  pollMs: Number(process.env.HARBOR_GPU_POLL_MS) || undefined,
  heartbeatMs: Number(process.env.HARBOR_GPU_HEARTBEAT_MS) || undefined,
});

function registerIpc() {
  // The realistic Linux paste path is clipboard.readImage() (screenshot tools
  // populate the system clipboard, not the DOM paste event). In E2E, fake a
  // non-empty clipboard image so that path resolves to a fixed test path.
  const e2eClipboardPath = process.env.HARBOR_E2E_CLIPBOARD_PATH;
  const writeClipboardImage = e2eClipboardPath
    ? async () => e2eClipboardPath
    : createImageWriter({ keep: sendLater.keepsAttachment });
  const pickedPictures = new Set();
  registerClipboardImageIpc(electronIpcMain, {
    router: rpcRouter,
    saveImage: writeClipboardImage,
    readImage: e2eClipboardPath
      ? () => ({ isEmpty: () => false, toPNG: () => Buffer.from([0]) })
      : () => clipboard.readImage(),
    // Lets the composer open a pending attachment and look at it. Bounded to
    // the paste cache the writer above owns; the E2E stand-in path lives
    // outside it, so it is named explicitly rather than widening the rule.
    readImageDataUri: createImageReader({
      pickedPictures, allowPaths: e2eClipboardPath ? [e2eClipboardPath] : [],
    }),
  });
  ipcMain.handle('clipboard:write-formatted', (_event, payload = {}) => {
    const { html, text } = payload;
    const limit = 2 * 1024 * 1024;
    if (typeof html !== 'string' || typeof text !== 'string') {
      throw new TypeError('clipboard:write-formatted requires string html and text');
    }
    if (Buffer.byteLength(html, 'utf8') >= limit || Buffer.byteLength(text, 'utf8') >= limit) {
      throw new RangeError('clipboard:write-formatted payloads must each be under 2MB');
    }
    clipboard.write({ html, text });
    return { ok: true };
  });
  // The board's Copy as PNG / Copy as image (Miro findings 56, 63). The renderer
  // hands over a rendered `data:image/png;base64,...` URL and main is the only
  // side that may touch the OS clipboard. It answers `{ ok }` rather than
  // throwing so a failed copy surfaces as the board's own honest status pill,
  // and it refuses anything that is not a decodable image rather than silently
  // clearing whatever the user already had on the clipboard.
  ipcMain.handle('clipboard:write-image', (_event, payload = {}) => {
    const { dataURL } = payload;
    if (typeof dataURL !== 'string' || !dataURL.startsWith('data:image/')) {
      throw new TypeError('clipboard:write-image requires a data:image/... URL');
    }
    if (dataURL.length >= 64 * 1024 * 1024) throw new RangeError('clipboard:write-image payload must be under 64MB');
    try {
      const image = nativeImage.createFromDataURL(dataURL);
      if (!image || image.isEmpty()) return { ok: false };
      clipboard.writeImage(image);
      return { ok: true };
    } catch { return { ok: false }; }
  });
  // A harness never opens a real voice call: it costs money, needs the network
  // and would make the suite depend on a third party. Off by default under E2E,
  // the same posture as the usage fetch. BOTH voice features answer to this one
  // switch: dictation is a paid OpenAI call too, and it was reachable from a
  // harness with nothing able to turn it off until 2026-09-03.
  const voiceEnv = {
    ...process.env,
    HARBOR_NO_VOICE: process.env.HARBOR_NO_VOICE ?? (e2eMode ? '1' : '0'),
  };
  registerWhisperIpc(electronIpcMain, { router: rpcRouter, env: voiceEnv });
  // Live voice mode: main mints the short-lived realtime credential so the real
  // OpenAI key never reaches the renderer (see voice-realtime.js).
  registerVoiceIpc(electronIpcMain, { router: rpcRouter, env: voiceEnv });
  registerContextMenuIpc(electronIpcMain, {
    router: rpcRouter,
    getWebContents: () => mainWindow?.webContents || null,
    getSession: () => mainWindow?.webContents?.session || null,
    userDataPath: app.getPath('userData'),
  });

  ipcMain.handle('sidebar:get-state', (_event, request) => request?.scope === 'messages'
    ? sidebarBridge.searchMessages(request) : sidebarBridge.getState());
  ipcMain.handle('daemon:get-banner', () => daemonBanner);
  ipcMain.handle('daemon:details', async () => {
    const health = await pingDaemonOnce({ env: process.env, sessionStorePolicy, requestTimeoutMs: 3000 });
    // The owner record supplies a date only for the process that just answered.
    const { root } = require('../daemon/paths.js').resolvePaths(process.env);
    const owner = await fs.readFile(path.join(root, 'owner.json'), 'utf8').then(JSON.parse).catch(() => null);
    return { sessions: health.sessions, since: owner && owner.pid === health.pid ? owner.started_at_epoch_ms : null };
  });
  ipcMain.handle('daemon:retry', async () => {
    const ok = await connectDaemon();
    if (ok) {
      // Bridges were built against a dead socket; a clean relaunch (912 ms cold
      // start) is the reliable way to rewire everything. Tear down streams
      // first so no observer children outlive this process.
      try { terminalBridge?.close?.(); } catch {}
      lifecycle.note('relaunch', { why: 'daemon:retry' });
      wayOut.leave({ reopen: process.argv.slice(1) });
    }
    return daemonBanner;
  });

  // Custom-titlebar window controls (frameless window owns its own chrome).
  ipcMain.on('window:minimize', () => mainWindow?.minimize());
  ipcMain.on('window:toggle-maximize', () => {
    if (!mainWindow) return;
    windowPresentation.toggleMaximized(mainWindow);
    sendToRenderer('window:maximize-changed', windowPresentation.isMaximized(mainWindow));
  });
  ipcMain.on('window:close', () => mainWindow?.close());
  // Pop a board out into its own OS window (see createBoardWindow). User-initiated
  // (a click in the board header), so showing the window is intended; it never
  // focuses or restacks the MAIN window.
  ipcMain.handle('window:open-board', () => { createBoardWindow(); return { ok: true }; });

  // Windows exposes one taskbar overlay per window. Updating it must remain a
  // passive status operation: never focus, flash, show, or restack the window.
  // No repeat guard here on purpose: an identical set on a showing overlay is
  // invisible (filmed 2026-10-04), and applying every set the renderer sends
  // lets a reloaded renderer heal an overlay something else cleared.
  ipcMain.on('taskbar-badge:set', (_event, payload = {}) => {
    if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed()) return;
    if (!payload.dataUrl) {
      mainWindow.setOverlayIcon(null, '');
      return;
    }
    try {
      const image = nativeImage.createFromDataURL(payload.dataUrl);
      if (!image.isEmpty()) mainWindow.setOverlayIcon(image, String(payload.description || ''));
    } catch { /* Ignore a malformed or stale renderer update. */ }
  });

  // Renderer stalls, appended for the next freeze report (see
  // renderer/perf-watch.js). One line per stall over the threshold, capped so a
  // pathological day cannot fill the disk, and never any conversation text.
  ipcMain.on('perf:stall', (_event, payload) => {
    appendPerfLine({
      ms: payload?.ms, at: payload?.at, kind: payload?.kind, context: payload?.context,
    });
    // Opt-in heap snapshot at a high-water mark (HARBOR_HEAP_SNAPSHOT_MB); a
    // no-op by default, because the write freezes the renderer for tens of
    // seconds (see maybeSnapshotRendererHeap).
    if (payload?.kind === 'renderer-memory') maybeSnapshotRendererHeap(payload.context?.usedHeapMB);
  });
  ipcMain.handle('window:is-maximized', () => Boolean(mainWindow && windowPresentation.isMaximized(mainWindow)));
  // Custom edge/corner resize grips drive the frameless window directly, so
  // resizing never depends on the window manager honoring undecorated edges.
  ipcMain.handle('window:get-bounds', () => mainWindow?.getBounds() || null);
  ipcMain.on('window:set-bounds', (_event, bounds) => {
    // Ignore grip-resize while maximized so isMaximized() can't desync from an
    // arbitrarily-sized window (the restore glyph would otherwise lie).
    if (mainWindow && !mainWindow.isDestroyed() && bounds && !windowPresentation.isMaximized(mainWindow)) {
      mainWindow.setBounds(bounds);
    }
  });

  // Titlebar app-menu actions (the clean replacement for the removed menu bar).
  ipcMain.on('window:menu-action', (_event, action) => {
    const wc = mainWindow?.webContents;
    if (!wc || mainWindow.isDestroyed()) return;
    switch (action) {
      case 'reload': {
        // A renderer reload never fires the blur/release path (live-caught
        // 2026-07-18 under CDP), so a controlled pane would stay leased by a
        // renderer that no longer exists. Release through the normal debounced
        // blur first; a post-reload re-select of the same pane re-acquires.
        const controlled = terminalBridge?.getState?.().controlledPaneId;
        if (controlled) terminalBridge.blurPane(controlled);
        wc.reload();
        break;
      }
      // Full relaunch: a renderer reload does NOT pick up main-process changes
      // (the reason a build-on-disk needs more than wc.reload). Pat clicks this
      // himself, so it never steals his screen the way an out-of-band restart
      // would.
      // Pat asked for this restart, so the new window may come forward: a
      // --no-focus-steal inherited from a scripted launch is dropped here, or
      // his own Restart would come back behind whatever he had (2026-11-04).
      case 'restart': wayOut.leave({ reopen: process.argv.slice(1).filter((arg) => arg !== '--no-focus-steal') }); break;
      case 'devtools': wc.toggleDevTools(); break;
      case 'zoom-in': wc.setZoomLevel(Math.min(3, wc.getZoomLevel() + 0.5)); break;
      case 'zoom-out': wc.setZoomLevel(Math.max(-3, wc.getZoomLevel() - 0.5)); break;
      case 'zoom-reset': wc.setZoomLevel(0); break;
      case 'fullscreen': mainWindow.setFullScreen(!mainWindow.isFullScreen()); break;
      case 'quit': app.quit(); break;
      case 'about': showAboutDialog(); break;
      default: break;
    }
  });

  if (e2eMode) {
    ipcMain.handle('e2e:get-launch-calls', () => e2eLaunchCalls);
    ipcMain.handle('e2e:get-metrics', () => ({
      ...(previewSent ? { previewSent } : {}),
      coldStartInteractiveMs,
      rssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
    }));
    ipcMain.handle('e2e:mark-interactive', () => {
      markColdStartInteractive();
      return { coldStartInteractiveMs };
    });
    // Test seam: is any LIVE process holding this session id right now?
    //
    // The resume specs pick a real session out of the real corpus, which is the
    // point (they are proving behaviour against real transcripts), but it makes
    // the answer depend on what the developer happens to be running: a session
    // open in a terminal outside Harbor is not `isLive` to the rail, and yet the
    // owner scan finds its process and correctly refuses to call the owner gone.
    // The spec then fails for the most confusing possible reason, which is that
    // it was right. This repo already refuses to let a suite depend on what the
    // user did five minutes ago; the same rule applies to what they are doing
    // right now. It calls the PRODUCTION probe, so a spec that skips a candidate
    // skips it for exactly the reason the product would.
    // It asks the SCAN, not the full ownership ladder, because the full ladder
    // needs a statusline tee and answers "cannot tell" without one, which would
    // make a spec skip every candidate on a machine that has no tees. The scan
    // answers the only question a spec needs: is a live process holding this id.
    ipcMain.handle('e2e:session-owner-pid', async (_event, { sessionId } = {}) => {
      try { return { ok: true, pid: (await platform.findSessionOwner(sessionId)) || null }; }
      catch (error) { return { ok: false, pid: null, reason: error.message }; }
    });
    // Test seam: E2E runs fake launches, so nothing ever populates the link
    // registry; this lets a spec pair a REAL harness pane with a session and
    // exercise the live command-bar path end to end.
    ipcMain.handle('e2e:set-link', (_event, { sessionId, paneId, workspaceId }) => {
      paneLinks.set(sessionId, { paneId, workspaceId });
      return paneLinks.all();
    });
    // Stand in for the AskUserQuestion a session's transcript would carry, so
    // the in-window card's question/option merge can be driven against a REAL
    // pty dialog without writing into Pat's actual transcript store. Only the
    // transcript READ is substituted here; the parse, the merge, the card and
    // the answer all run for real.
    // Point a session's question lookup at a transcript the harness wrote.
    // Only WHICH FILE is substituted: the production reader still stats it,
    // reads its tail, decides which question is unanswered and merges it onto
    // the pane. That distinction is the lesson of 2026-07-27. The seam used to
    // hand over a ready-made question payload, so the read itself was never
    // gated, and the read is exactly what failed Pat in the field.
    ipcMain.handle('e2e:set-ask-transcript', (_event, { sessionId, transcriptPath }) => {
      if (!sessionId) return false;
      askTranscript.set(sessionId, transcriptPath);
      return true;
    });
    // Replay the second half of a new-session launch: the moment the transcript
    // materializes and the window's provisional pane:<id> becomes the real
    // session id. Driving the real event is the only way to prove a draft
    // survives that swap, and a draft dying there is what ate Pat's typing.
    ipcMain.handle('e2e:emit-launched', (_event, payload) => {
      sendToRenderer('session:launched', payload);
      return true;
    });
    ipcMain.handle('e2e:quit', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.destroy();
      }
      mainWindow = null;
      shutdownApp();
      app.quit();
      return { ok: true };
    });
  }

  // The sessions muted with a window's bell; with a change, after making it.
  ipcMain.handle('notify:muted', (_event, change) => {
    if (change) mutedSessions.set(change.sessionId, change.muted === true);
    return mutedSessions.list();
  });
  ipcMain.handle('pane:focus', async (_event, { paneId, workspaceId }) => {
    notifier?.acknowledgePane(paneId);
    return terminalBridge.requestFocusPane({ paneId, workspaceId });
  });

  // Before anything is written to a session, what kind it is, from its file as it is now
  // (sidebar-bridge.js, `sure`). Once everything was looked at this costs nothing.
  const handleSurely = (channel, handler) => ipcMain.handle(channel, async (event, payload) => {
    if (await sidebarBridge.sure(payload)) return handler(event, payload);
    if (channel === 'session:menu-state') return null;
    if (['resume-session', 'session:takeover'].includes(channel)) throw new Error(STILL_READING);
    return { ok: false, texts: [], answer: '', partial: false, reason: STILL_READING };
  });
  handleSurely('resume-session', async (_event, { id, detectedHome, overrides = null, movePlan }) => sessionOperationGate.run(id, async () => {
    if (sidebarBridge.isDelegated(id)) throw new Error('Delegated agents are read-only. Send instructions to their parent session.');
    if (movePlan) {
      const change = require('./actions/change-plan.js').createPlanChange({
        profiles: harborConfig.profiles, sidebar: sidebarBridge, sessionSend, sessionOwnerProbe,
        launchActions, links: paneLinks, emitLaunched: payload => sendToRenderer('session:launched', { ...payload, account: payload.home }),
      });
      return change({ id, detectedHome, movePlan });
    }
    // Snapshot BEFORE the launch so the fresh pane is identifiable the moment
    // the daemon creates it (no waiting on slow agent detection).
    const [preIds, meta] = await Promise.all([
      sessionSend.paneIdSet(),
      sidebarBridge.getSessionMeta(id).catch(() => null),
    ]);
    if (sidebarBridge.isDelegated(id)) throw new Error('Delegated agents are read-only. Send instructions to their parent session.'); // since
    // Codex/cursor resume rides bin/ai; claude rides bin/claude-sessions.
    if (meta?.provider && meta.provider !== 'claude') {
      const result = await launchActions.resumeProviderSession({
        provider: meta.provider, cwd: meta.cwd, id,
        ...(meta.profileId ? { profileId: meta.profileId } : {}),
        ...(meta.configHome ? { configHome: meta.configHome } : {}),
        // What the config popover changed on a closed codex or gemini session.
        ...(overrides && ['codex', 'gemini'].includes(meta.provider) ? { overrides } : {}),
      });
      startResumeFollowup({
        sessionId: id,
        emitStatus: (payload) => sendToRenderer('send:status', payload),
        run: async () => {
        const fresh = await sessionSend.findFreshPane({ preIds, cwd: meta?.cwd || null, sessionId: id, paneId: result.paneId });
        if (!fresh) return;
        paneLinks.set(id, fresh);
        terminalBridge.requestFocusPane({
          paneId: fresh.paneId,
          workspaceId: fresh.workspaceId,
        }).catch(() => {});
        const ready = await sessionSend.waitForProviderReady(fresh.paneId);
        if (!ready) {
          sendToRenderer('send:status', {
            sessionId: id,
            phase: 'error',
            detail: `Session resumed, but ${meta.provider} never became ready`,
          });
          return;
        }
        sendToRenderer('session:launched', {
          sessionId: id, paneId: fresh.paneId, cwd: meta?.cwd || null, resumed: true,
          provider: meta.provider,
        });
        },
      });
      return result;
    }
    const result = await launchActions.resumeSession({ id, detectedHome });
    // Link the fresh pane to the session the moment it exists so the command
    // bar can drive it without waiting on agent detection (60-150s lag).
    startResumeFollowup({
      sessionId: id,
      emitStatus: (payload) => sendToRenderer('send:status', payload),
      run: async () => {
      const fresh = await sessionSend.findFreshPane({ preIds, cwd: meta?.cwd || null, sessionId: id, paneId: result.paneId });
      if (!fresh) return;
      paneLinks.set(id, fresh);
      terminalBridge.requestFocusPane({
        paneId: fresh.paneId,
        workspaceId: fresh.workspaceId,
      }).catch(() => {});
      const ready = await sessionSend.waitForResumedClaudeReady(fresh.paneId, fresh.workspaceId);
      if (!ready) {
        sendToRenderer('send:status', {
          sessionId: id,
          phase: 'error',
          detail: 'Session resumed, but Claude never became ready',
        });
        return;
      }
      sendToRenderer('session:launched', {
        sessionId: id, paneId: fresh.paneId, cwd: meta?.cwd || null, resumed: true,
      });
      },
    });
    return result;
  }, { changes: Boolean(overrides || movePlan) }));

  handleSurely('session:takeover', async (_event, { sessionId }) => {
    if (sidebarBridge.isDelegated(sessionId)) throw new Error('Delegated agents are read-only. Send instructions to their parent session.');
    return takeoverHandler({ sessionId });
  });

  ipcMain.handle('session:folder-facts', (_event, { dir, geminiRules } = {}) => geminiRules
    ? require('./providers/gemini-config.js').geminiProjectNotice(dir)
    : require('./providers/folder-facts.js').folderFacts(dir));
  ipcMain.handle('session:preview', async (_event, { sessionId, peek }) => {
    if (peek) return transcriptProvider.preview(sessionId).catch(() => ({}));
    const text = await sidebarBridge.getSessionPreview(sessionId).catch(() => null);
    return { text };
  });

  ipcMain.handle('new-session', async (_event, {
    account, folder, sessionId, provider, model, effort, prompt, stageSlot, permission, search, addDirs, firstCommand,
  }) => {
    let cwd;
    if (folder) {
      cwd = folder;
    } else if (sessionId) {
      const meta = await sidebarBridge.getSessionMeta(sessionId).catch(() => null);
      cwd = meta?.cwd || os.homedir();
    } else {
      cwd = os.homedir();
    }
    // The launch floor for every entry point: a cwd that does not exist on THIS
    // machine (a migrated session's /home/you/... path is the live-caught case,
    // 2026-08-12) must refuse here with the path named, not crash a keeper five
    // seconds from now. The daemon carries the same check; this one is what the
    // popover can show.
    const stat = await fs.stat(cwd).catch(() => null);
    if (!stat?.isDirectory()) {
      throw new Error(`cannot start a session in ${cwd}: the folder does not exist on this machine — pick a folder`);
    }
    return launchNewSession({ account, cwd, provider, model, effort, prompt, stageSlot, permission, search, addDirs, firstCommand });
  });
  ipcMain.handle('workflow:run', async (_event, { id, current = {} }) => {
    const launch = resolveWorkflowLaunch(id, current, harborConfig);
    if (!launch.cwd) return { ok: false, reason: 'workflow requires a project folder' };
    try {
      const stat = await fs.stat(launch.cwd);
      if (!stat.isDirectory()) return { ok: false, reason: `workflow project is not a folder: ${launch.cwd}` };
    } catch {
      return { ok: false, reason: `workflow project folder does not exist: ${launch.cwd}` };
    }

    await checkWorkflow(launch, (sessionId, hints) => capabilitiesProvider.get(sessionId, hints));
    if (id === 'handoff') {
      const reason = await workflowRefusal(current);
      if (reason) return { ok: false, reason };
      const meta = await sidebarBridge.getSessionMeta(current.sessionId).catch(() => null);
      if (!meta?.path) return { ok: false, reason: 'selected session transcript path is unknown' };
      const before = await fs.stat(meta.path).then((stat) => stat.size).catch(() => 0);
      const sent = await sessionSend.send({
        sessionId: current.sessionId,
        text: '/handoff',
        pane: current.pane,
        detectedHome: current.account,
        provider: current.provider || 'claude',
      }).catch((error) => ({ ok: false, reason: error.message }));
      if (!sent?.ok) return sent;
      const handoffPath = await waitForHandoffPath(meta.path, before).catch((error) => null);
      if (!handoffPath) return { ok: false, reason: 'handoff completed without reporting a handoff file path' };
      launch.command = `/pickup ${handoffPath}`;
    }

    await launchNewSession(launch);
    return { ok: true, command: launch.command, cwd: launch.cwd };
  });
  ipcMain.handle('new-session:options', async () => {
    await planModels.refresh(harborConfig?.profiles);
    return newSessionOptions(harborConfig);
  });
  ipcMain.handle('new-session:recent', () => {
    const { isSubSession } = require('../shared/sub-sessions.cjs');
    const { recentProjects } = require('../shared/recent-projects.cjs');
    return recentProjects(sidebarBridge.getHistoryRows(), row =>
      row.cwd && path.isAbsolute(row.cwd) && !row.isInternalSession && !isSubSession(row));
  });
  ipcMain.handle('new-session:folder', async (_event, { sessionId }) => {
    const meta = sessionId ? await sidebarBridge.getSessionMeta(sessionId).catch(() => null) : null;
    if (!meta?.cwd) return null;
    // A foreign-era or since-deleted cwd is not a candidate folder: answering
    // null sends the caller to the folder picker instead of into a refused
    // launch (the 2026-08-12 shape: a Linux-era session's cwd inherited by a
    // Windows new-session).
    const stat = await fs.stat(meta.cwd).catch(() => null);
    return stat?.isDirectory() ? meta.cwd : null;
  });

  // ---- Slate conversation surface ----
  ipcMain.handle('transcript:select', (_event, { sessionId }) => transcriptProvider.select(sessionId));
  ipcMain.handle('transcript:open', (_event, payload) => payload?.hit != null
    ? transcriptProvider.messages({ sessionId: payload.sessionId, hit: payload.hit })
    : transcriptProvider.open(payload.sessionId, payload));
  ipcMain.handle('transcript:run', (_event, payload) => transcriptProvider.run(payload));
  ipcMain.handle('transcript:step', (_event, payload) => transcriptProvider.step(payload));
  ipcMain.handle('transcript:plan', (_event, payload) => transcriptProvider.plan(payload));
  ipcMain.handle('transcript:messages', (_event, payload) => transcriptProvider.messages(payload));
  ipcMain.handle('transcript:earlier', (_event, payload) => transcriptProvider.earlier(payload));
  ipcMain.handle('transcript:close', (_event, { sessionId }) => transcriptProvider.close(sessionId));

  ipcMain.handle('session:later', (_event, args) => sendLater.change(args));
  handleSurely('session:send', async (_event, payload) => {
    // E2E only: report the send as delivered after a delay, touching no pane, so
    // a drive can reproduce what the renderer does while a real send is still in
    // flight (scripts/drive-draft-clear-win.js). Inert outside HARBOR_E2E.
    const fakeSendMs = e2eMode ? Number(process.env.HARBOR_E2E_FAKE_SEND_MS || 0) : 0;
    if (fakeSendMs > 0) {
      if (process.env.HARBOR_E2E_PREVIEW === '1') previewSent = payload.text;
      await new Promise((resolve) => setTimeout(resolve, fakeSendMs));
      return { ok: true, fake: true };
    }
    try {
      if (sidebarBridge.isDelegated(payload?.sessionId)) throw new Error('Delegated agents are read-only. Send instructions to their parent session.');
      const result = await sessionSend.send(payload);
      // A codex/cursor session first exists on disk when its first prompt
      // lands, and the daemon has not named it: the send IS the moment to look. A
      // window that opened as a bare pane becomes its real session here,
      // without waiting for the 5s tick.
      if (result?.ok && String(payload?.sessionId || '').startsWith('pane:')) {
        setTimeout(() => sidebarBridge?.resolveProviderSessions?.(), 2500);
      }
      return result;
    } catch (error) {
      return { ok: false, reason: error.message, code: error.code || null, submission: error.submission || null };
    }
  });
  // Interactive select menus: the command bar polls menu-state for the selected
  // pane and answers it in place, so a session parked on a menu is never a
  // dead-end that forces the raw terminal.
  handleSurely('session:menu-state', async (_event, payload) => {
    try {
      // The question's own text and options come from the session's transcript,
      // where Claude recorded the AskUserQuestion in full. The pane can only
      // show what fits its viewport, and a clipped dialog left the card with no
      // question at all (2026-07-27).
      //
      // Read from the FILE, not from the transcript provider's streamed
      // `pendingAsk`. That cache was the first shape of this fix and it failed
      // Pat the same day: it is only as current as the last tail read that
      // landed, and his window was thirteen minutes behind the question the
      // card was asking about. The file cannot lag, and a cache keyed on its
      // size+mtime keeps this poll at a stat. See providers/pending-ask.js.
      // Only Claude writes one there.
      const ask = !payload?.provider || payload.provider === 'claude' ? (await liveAskFor(payload?.sessionId))?.questions || null : null;
      // A poll can resize the pane, dismiss a notice or walk a question batch.
      if (sidebarBridge.isDelegated(payload?.sessionId) || sidebarBridge.isDelegatedPane(payload?.pane?.paneId)) return null;
      const menu = await sessionSend.getMenu({ ...payload, ask });
      if (ASKING_PROVIDERS.has(payload?.provider)) codexWindowStatus(payload.sessionId, { paneId: payload.pane?.paneId, asks: Boolean(menu) });
      return menu;
    } catch {
      return null;
    }
  });
  // Claude's predicted next prompt for the selected pane (dim in its composer);
  // the command bar shows it as ghost text and Tab fills it in.
  ipcMain.handle('session:suggestion', async (_event, payload) => {
    try {
      if (sidebarBridge.isDelegated(payload?.sessionId)) return null;
      return await sessionSend.getSuggestion(payload);
    } catch {
      return null;
    }
  });
  // The flags that bring a session back in the mode it was left in, for the
  // rail's copied resume command; null when the launch mode is the right one.
  ipcMain.handle('session:resume-mode', async (_event, sessionId) => {
    const meta = await sidebarBridge.getSessionMeta(sessionId);
    if (meta?.provider === 'gemini') {
      const plan = harborConfig.profiles.find(p => p.provider === 'gemini' && p.id === (meta.profileId || meta.home));
      if (!meta.configHome && meta.profileId && !plan) return null;
      return { cwd: meta.cwd, invocation: scriptInvocation(launchActions.AI_BIN), platform: process.platform, configHome: meta.configHome || plan?.configHome };
    }
    return resumeModeArgs(await lastPermissionMode(meta?.path || ''));
  });
  // Claude's live working meter for a window header (elapsed + tokens so far).
  ipcMain.handle('session:work-meter', async (_event, payload) => {
    try { return await sessionSend.getWorkMeter(payload); } catch { return null; }
  });
  handleSurely('session:menu-answer', async (_event, payload) => {
    try {
      if (sidebarBridge.isDelegated(payload?.sessionId)) throw new Error('Delegated agents are read-only.');
      // A sheet delivery navigates the batch by matching what the pane shows
      // against what the transcript says was asked, so the question set comes
      // from the same on-demand file read the card itself is built from. The
      // renderer never supplies question text; it only says which numbers.
      const ask = payload?.action?.type === 'sheet'
        ? (await liveAskFor(payload?.sessionId))?.questions || null
        : null;
      return await sessionSend.answerMenu({ ...payload, ask });
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  });
  ipcMain.handle('session:send-queue', (_event, { sessionId }) => (
    sessionSend.getQueueState(sessionId)
  ));
  ipcMain.handle('session:cancel-send', (_event, { sessionId, sendId }) => (
    sessionSend.cancelQueued(sessionId, sendId)
  ));
  // Change what waits: Harbor's own queue, and "Take back" from Claude's.
  ipcMain.handle('session:edit-send', (_event, { sessionId, sendId, text } = {}) => (
    sessionSend.editQueued(sessionId, sendId, text)
  ));
  ipcMain.handle('session:move-send', (_event, { sessionId, sendId, by } = {}) => (
    sessionSend.moveQueued(sessionId, sendId, by)
  ));
  handleSurely('session:take-back', (_event, { sessionId, paneId, workspaceId } = {}) => {
    if (sidebarBridge.isDelegatedPane(paneId) || (sessionId && sidebarBridge.isDelegated(sessionId))) {
      return { ok: false, texts: [], reason: 'Delegated agents are read-only.' };
    }
    return sessionSend.takeBack({ sessionId, pane: { paneId, workspaceId } });
  });
  ipcMain.handle('session:screen', async (event, payload) => {
    const contents = mainWindow?.webContents;
    if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) {
      return { ok: false, reason: 'Use the main Harbor window.' };
    }
    return (await screenControl)?.owner(payload) || { ok: true, configured: false };
  });
  // A question beside the conversation (Claude's /btw, main/side-question.js).
  handleSurely('session:side-question', (_event, { sessionId, paneId, text, cancel } = {}) => {
    if (sidebarBridge.isDelegatedPane(paneId) || (sessionId && sidebarBridge.isDelegated(sessionId))) {
      return { ok: false, answer: '', partial: false, reason: 'Delegated agents are read-only.' };
    }
    return cancel ? sideQuestion.cancel({ sessionId }) : sideQuestion.ask({ sessionId, paneId, text });
  });
  handleSurely('session:interrupt', async (_event, { paneId, sessionId = null }) => {
    if (sidebarBridge.isDelegatedPane(paneId)) return { ok: false, reason: 'Delegated agents are read-only.' };
    if (!paneId) return { ok: false, reason: 'no live pane to interrupt' };
    (await screenControl)?.interrupt?.(paneId);
    // In a side chat with the keyboard Escape would stop the chat's answer, not the turn.
    const stuck = await sessionSend.giveBackKeyboard(paneId).then(() => null, (error) => error);
    if (stuck) return { ok: false, reason: stuck.message };
    if (sidebarBridge.isDelegatedPane(paneId)) return { ok: false, reason: 'Delegated agents are read-only.' };
    return sessionSend.interrupt(paneId, null, { sessionId });
  });
  // Hand the messages waiting in Claude's own queue to the running turn (the
  // CLI's ctrl+x ctrl+s chord; see sessionSend.sendNow).
  handleSurely('session:send-now', (_event, { sessionId, paneId, workspaceId } = {}) => {
    if (sidebarBridge.isDelegatedPane(paneId) || (sessionId && sidebarBridge.isDelegated(sessionId))) {
      return { ok: false, reason: 'Delegated agents are read-only.' };
    }
    return sessionSend.sendNow({ sessionId, pane: { paneId, workspaceId } });
  });

  // Delete a session for good: moves its transcript to a recoverable trash
  // folder (see session-delete.js). The rail's fs-watch drops the row once the
  // file is gone; the renderer also hides it optimistically.
  ipcMain.handle('session:delete', (_event, { sessionId, isLive } = {}) => (
    deleteSessionTranscript({ sessionId, isLive })
  ));

  // A person's own name for a session (session-names.js): the rail row's and
  // the window header's pencil. The bridge owns the file and the publish, so
  // every surface that shows the title changes at once.
  ipcMain.handle('session:rename', (_event, { sessionId, title } = {}) => (
    sidebarBridge.setSessionName(sessionId, title)
  ));

  // A person pins a machine-made session to the rail, or sends it back to the
  // Orch sub-sessions list. The bridge owns the record and the publish.
  ipcMain.handle('session:set-rail-promoted', (_event, { sessionId, promoted } = {}) => (
    sidebarBridge.setRailPromoted(sessionId, promoted !== false)
  ));

  // Capability menu: fs-only enumeration (renderer stays fs-free), plus the two
  // pty-touching permission-mode operations (scrape + shift+tab cycle).
  ipcMain.handle('capabilities:get', async (_event, { sessionId, provider, profileId, cwd } = {}) => {
    try {
      return { ok: true, capabilities: await capabilitiesProvider.get(sessionId, { provider, profileId, cwd }) };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  });
  // Connections (Harbor's own /mcp): every fact from the Claude CLI for the
  // session's home and folder; see main/providers/mcp-connections.js.
  const connectionsCall = (name) => async (_event, payload) => {
    try {
      const from = payload?.provider === 'gemini' ? geminiConnections : connectionsProvider;
      if (!from) throw new Error('connections are still starting');
      return { ok: true, ...(await from[name](payload || {})) };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  };
  ipcMain.handle('connections:list', connectionsCall('list'));
  ipcMain.handle('connections:sign-in', connectionsCall('signIn'));
  ipcMain.handle('connections:sign-out', connectionsCall('signOut'));
  ipcMain.handle('connections:act', connectionsCall('act'));
  ipcMain.handle('connections:cancel', (_event, payload) => connectionsProvider?.cancel(payload || {}) || { ok: false });
  ipcMain.handle('connections:jobs', (_event, payload) => ({ ok: true, jobs: connectionsProvider?.jobs(payload || {}) || [] }));
  // Only the addresses the CLI itself handed out (a sign-in page, a claude.ai
  // page to disconnect a connector), through the guarded opener.
  ipcMain.handle('connections:open-url', (_event, { url } = {}) => {
    if (!/^https?:\/\//i.test(String(url || ''))) return { ok: false, reason: 'not a web address' };
    openExternalLink(String(url));
    return { ok: true };
  });
  ipcMain.handle('capabilities:permission-mode', async (_event, { paneId, sessionId }) => {
    if (!paneId) return { mode: null };
    try {
      return await sessionSend.readPermissionMode(paneId, { sessionId });
    } catch (error) {
      return { mode: null, reason: error.message };
    }
  });
  handleSurely('capabilities:cycle-permission-mode', async (_event, { paneId, workspaceId, sessionId }) => {
    if (sidebarBridge.isDelegatedPane(paneId)) return { ok: false, reason: 'Delegated agents are read-only.' };
    if (!paneId) return { ok: false, reason: 'no pane to cycle' };
    try {
      const res = await sessionSend.cyclePermissionMode(paneId, workspaceId, { sessionId });
      return { ok: true, ...res };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  });

  ipcMain.handle('links:get', () => paneLinks.all());

  // Input flight recorder sink: bounded JSONL under ~/.cache/harbor.
  const diagPath = path.join(os.homedir(), '.cache', 'harbor', 'input-diag.jsonl');
  ipcMain.on('diag:input', (_event, events) => {
    try {
      if (!Array.isArray(events) || !events.length) return;
      const fsSync = require('node:fs');
      fsSync.mkdirSync(path.dirname(diagPath), { recursive: true });
      try {
        if (fsSync.statSync(diagPath).size > 2_000_000) {
          fsSync.renameSync(diagPath, `${diagPath}.1`);
        }
      } catch { /* fresh file */ }
      fsSync.appendFileSync(diagPath, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    } catch { /* diagnostics must never hurt the app */ }
  });

  ipcMain.handle('worker:close', async (_event, { paneId, force = false }) => {
    try {
      const result = await terminalBridge.closePaneTab(paneId, { force });
      if (result.ok && result.verified) {
        paneLinks.dropPane(paneId);
      }
      return result;
    } catch (error) {
      return {
        ok: false,
        method: force ? 'signal' : 'pane',
        verified: false,
        reason: error.message,
      };
    }
  });

  // A harness can supply the answer the OS dialog would have given. Checked
  // BEFORE the guard on purpose: with an answer in hand no portal call is made
  // at all, so there is nothing to refuse. It is also what lets the guard be
  // proven two-sided, by showing a drive really does reach the picker.
  const fakeDialogAnswer = () => (e2eMode && process.env.HARBOR_E2E_FAKE_DIALOG) || null;

  ipcMain.handle('session:message-path', () => path.resolve(__dirname, '../../../bin/harbor-msg'));
  ipcMain.handle('pick-files', async () => {
    const faked = fakeDialogAnswer();
    if (faked) { pickedPictures.add(faked); return [faked]; }
    // Throws loudly rather than routing to the desktop portal (see
    // main/isolation.js): under a harness the picker would open on the real
    // desktop and block this process awaiting an answer.
    assertDialogAllowed('pick-files');
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled || !result.filePaths?.length) return null;
    for (const file of result.filePaths) pickedPictures.add(file);
    return result.filePaths;
  });

  ipcMain.handle('system-memory:get', () => systemMemory?.current() || null);
  ipcMain.handle('hidden-programs:look', () => hiddenPrograms?.look() || { supported: false, items: [] });
  ipcMain.handle('hidden-programs:stop', (_event, { ids, unusedMs } = {}) => hiddenPrograms?.stop(ids, unusedMs) || { ok: false, reason: 'Harbor is still starting' });
  // The hook lane for questions: list what is pending, answer, or decline.
  ipcMain.handle('ask:list', () => askInbox?.list() || []);
  ipcMain.handle('ask:answer', (_event, { id, ...payload } = {}) => (
    askInbox ? askInbox.answer(id, payload) : { ok: false, reason: 'the ask inbox is not running' }
  ));
  ipcMain.handle('ask:decline', (_event, { id, reason } = {}) => (
    askInbox ? askInbox.decline(id, reason) : { ok: false, reason: 'the ask inbox is not running' }
  ));
  ipcMain.handle('usage:get-all', async () => ({
    ...Object.fromEntries(await Promise.all(harborConfig.profiles.map(async ({ id }) => (
      [id, await usageProvider.getUsage(id)]
    )))),
    ...await codexUsage(),
  }));

  ipcMain.handle('usage:get-plans', (_event, options) => planUsageProvider.getPlans({ manual: options?.manual === true }));
  // The heavy-lifting setting (shared/provider-lean.cjs). Resolved per call so
  // a relocated profile keeps its own file (providers/provider-lean.js).
  const leanFile = () => resolveLeanFile({
    userDataPath: app.getPath('userData'),
    defaultUserDataPath: path.join(app.getPath('appData'), app.getName()),
  });
  ipcMain.handle('usage:get-lean', () => readLean(leanFile()));
  // A string is the setting; { project, enabled } is one project override's
  // switch (the plans menu's Project routes, 2026-11-23). Both stay local-only.
  ipcMain.handle('usage:set-lean', (_event, value) => (value && typeof value === 'object'
    ? writeLeanProject(leanFile(), value.project, value.enabled)
    : writeLean(leanFile(), value)));
  ipcMain.handle('accounts:read-emails', () => readAccountEmails({ profiles: harborConfig.profiles }));

  ipcMain.handle('pick-folder', async () => {
    const faked = fakeDialogAnswer();
    if (faked) return faked;
    assertDialogAllowed('pick-folder');
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths?.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('terminal:get-state', () => terminalBridge.getState());
  ipcMain.handle('terminal:set-visible-panes', (_event, panes) => terminalBridge.setVisiblePanes(panes));
  ipcMain.handle('terminal:focus-pane', (_event, payload) => terminalBridge.focusPane(payload));
  ipcMain.handle('terminal:blur-pane', (_event, payload) => terminalBridge.blurPane(payload.paneId));
  const keysInTurn = require('./in-turn.js').createInTurn();
  ipcMain.handle('terminal:send-input', (_event, payload) => keysInTurn(payload.paneId, async () => {
    if (!await sidebarBridge.sure(payload)) return { ok: false, reason: STILL_READING };
    return sidebarBridge.isDelegatedPane(payload.paneId) ? { ok: false, reason: 'Delegated agents are read-only.' } : terminalBridge.sendInput(payload.paneId, payload.text);
  }));
  ipcMain.handle('terminal:resize-pane', (_event, payload) => terminalBridge.resizePane(payload.paneId, payload));
  ipcMain.handle('terminal:focus-workspace', (_event, payload) => terminalBridge.focusWorkspace(payload.workspaceId));
  ipcMain.handle('terminal:create-workspace', (_event, payload) => terminalBridge.createWorkspace(payload));
  ipcMain.handle('terminal:close-workspace', (_event, payload) => terminalBridge.closeWorkspace(payload.workspaceId));
  ipcMain.handle('terminal:focus-tab', (_event, payload) => terminalBridge.focusTab(payload.tabId));
  ipcMain.handle('terminal:create-tab', (_event, payload) => terminalBridge.createTab(payload));
  ipcMain.handle('terminal:close-tab', (_event, payload) => terminalBridge.closeTab(payload.tabId));
  ipcMain.handle('terminal:rename-tab', (_event, payload) => terminalBridge.renameTab(payload.tabId, payload.label));

  // Orchestration IPC
  async function orchGetProjectRoot(sessionId) {
    const meta = await sidebarBridge.getSessionMeta(sessionId).catch(() => null);
    return meta?.cwd || null;
  }

  // Parsed-liveness cache keyed by transcript size+mtime. Safe because the run
  // derivation degrades any signal by its AGE (WORKING_FRESH_MS in delegate.js),
  // so a cached verdict for an unchanged file can never render fresher than its
  // own mtime allows. Bounded (LRU, 200 paths): the corpus of orch workers
  // only grows, and a plain Map kept every transcript any poll ever read.
  // An entry holds at most 2 KB of the worker's final reply.
  const orchLivenessCache = createLruCache();
  const ORCH_LIVENESS_CONCURRENCY = 6;

  async function orchHistoryRows(queues = []) {
    // Only pending/active batches need worker liveness: done ones render from
    // queue facts, and blocked/failed/error ones have no live worker to find.
    // Counting failed as needing liveness reopened the full-corpus sweep for
    // as long as a failed batch sat in any queue (round-2 review catch).
    const needsLiveness = (value) => ['pending', 'active', ''].includes(String(value || '').toLowerCase());
    const exactIds = new Set(queues.flatMap((queue) => queue?.batches || []).map((batch) => batch.last_session_id).filter(Boolean));
    // Scope BEFORE reading anything: the title-join only matters for batches
    // still in flight, so sessions older than the oldest incomplete dispatch
    // (minus slack) are never read. Without this floor every historical orch
    // worker in the corpus was re-read and re-parsed on every poll, a tax that
    // grew with each run ever executed (caught in review, 2026-08-25).
    const DISPATCH_SLACK_MS = 15 * 60 * 1000;
    const incompleteBatches = queues.flatMap((queue) => (queue?.batches || [])
      .filter((batch) => needsLiveness(batch.status)));
    const dispatchStamps = incompleteBatches
      .map((batch) => Date.parse(batch.last_dispatched_at || batch.started_at || '') || 0)
      .filter(Boolean);
    // No incomplete batches: only identity joins matter. Incomplete batches
    // with no stamps at all: the join itself tolerates a missing stamp, so the
    // floor must not exclude everything the join would accept.
    const windowFloorMs = incompleteBatches.length === 0
      ? Infinity
      : (dispatchStamps.length ? Math.min(...dispatchStamps) - DISPATCH_SLACK_MS : 0);
    // Lane worktrees of in-flight batches: a worker started there is that
    // batch's worker even without the BATCH TITLE: prefix (codex workers).
    // The basename gate keeps realpath off every other session on each poll.
    const laneGate = (batches) => {
      const worktrees = batches.map((batch) => batch.worktree).filter(Boolean);
      const names = new Set(worktrees.map((worktree) => path.basename(String(worktree)).toLowerCase()));
      return (cwd) => Boolean(cwd) && names.has(path.basename(String(cwd)).toLowerCase())
        && worktrees.some((worktree) => sameWorkspace(cwd, worktree));
    };
    const inLane = laneGate(incompleteBatches);
    const lanes = new Set(incompleteBatches.map(batch => batch.lane).filter(Boolean));
    const bound = lanes.size ? geminiLaneBindings() : null;
    const boundLane = row => {
      if (!bound || row.provider !== 'gemini' || !isBatchRun(row)) return null;
      const binding = bound.get(row.id);
      return binding && sameWorkspace(binding.configHome, row.configHome || os.homedir()) ? binding.lane : null;
    };
    const titledWorker = (session) => {
      const prompt = String(session.firstPrompt || session.title || '');
      return /^BATCH TITLE:/i.test(prompt) || (isBatchRun(session) && /BATCH TITLE:/i.test(prompt));
    };
    const candidates = sidebarBridge.getHistoryRows().filter((session) => (
      exactIds.has(session.id) || lanes.has(boundLane(session))
      || ((session.lastActiveMs || Date.parse(session.lastActive) || 0) >= windowFloorMs
        && (session.isChildTask || titledWorker(session) || (isBatchRun(session) && inLane(session.cwd))))
    ));
    // `finished` is read by the join for ACTIVE batches only (delegate.js
    // joinBatchesToSessions), so only a session that can join one is read:
    // an active batch's last_session_id, or the title join's own prefix test.
    // Every other candidate still joins on identity and mtime, unread. Reading
    // all 759 candidates' tails cost ~3.5s of main thread per broadcast
    // (profiled 2026-10-09) to compute a verdict nothing looked at.
    const activeBatches = queues.flatMap((queue) => queue?.batches || [])
      .filter((batch) => String(batch.status || 'pending').toLowerCase() === 'active');
    const activeExactIds = new Set(activeBatches.map((batch) => batch.last_session_id).filter(Boolean));
    const activeTitleNeedles = activeBatches.filter((batch) => batch.title)
      .map((batch) => `batch title: ${String(batch.title).trim()}`.toLowerCase());
    const inActiveLane = laneGate(activeBatches);
    const needsFinished = (session) => activeExactIds.has(session.id) || lanes.has(boundLane(session))
      || activeTitleNeedles.some((needle) => {
        const prompt = String(session.firstPrompt || session.title || '').trim().toLowerCase();
        return prompt.startsWith(needle) || (isBatchRun(session) && prompt.includes(needle));
      })
      || (isBatchRun(session) && inActiveLane(session.cwd));
    // Bounded fan-out: the candidates can be every orch worker in the corpus
    // (the zero floor for an unstamped batch), and a fresh launch has no
    // cache, so one Promise.all opened and read all of them at once.
    const joinCandidate = async (session) => {
      const meta = await sidebarBridge.getSessionMeta(session.id).catch(() => null);
      if (!meta?.path) return { ...session, id: session.id };
      const stat = needsFinished(session) ? await fs.stat(meta.path).catch(() => null) : null;
      // Only content-derived facts are cached; anything computed against the
      // wall clock would come back stale from a cache hit. The join derives
      // freshness from signalAt at its own read of the clock.
      let finished = null; let turnEnd = null; let turnError = null; let resultText = null;
      const provider = meta.provider || session.provider || 'claude';
      const stop = stat && provider === 'gemini' ? await readGeminiStop(meta.path, resolveContextDir(process.env)) : null;
      const cached = orchLivenessCache.get(meta.path);
      if (!needsFinished(session)) {
        // No active batch can join this session, so its verdict is never read.
      } else if (cached && stat && cached.stopAt === stop?.at && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
        ({ finished, turnEnd, turnError, resultText } = cached);
      } else {
        try {
          // The TAIL only (readTranscriptTailSignal): this used to read and
          // parse the whole file, and a codex worker log runs to hundreds of MB.
          // On 2026-10-09 that crashed two launches in a row with a main-process
          // heap OOM (the doctrine in docs/claude/views.md). The same tail says
          // how the last turn ended and what the worker last said.
          const tail = await readTranscriptTailSignal(meta.path, provider, undefined, stop);
          finished = tail.lastSignal === 'idle';
          ({ turnEnd, turnError, resultText } = tail);
          if (stat) orchLivenessCache.set(meta.path, { stopAt: stop?.at, size: stat.size, mtimeMs: stat.mtimeMs, finished, turnEnd, turnError, resultText });
        } catch { /* The join still has identity and mtime if parsing fails. */ }
      }
      return {
        ...session,
        ...meta,
        id: session.id,
        boundLane: boundLane(session),
        firstPrompt: session.firstPrompt || session.title,
        start: meta.start || session.startedAt || null,
        signalAt: stat?.mtimeMs || meta.mt || null,
        finished,
        turnEnd,
        turnError,
        resultText,
      };
    };
    const joined = new Array(candidates.length);
    let nextCandidate = 0;
    const drain = async () => {
      while (nextCandidate < candidates.length) {
        const index = nextCandidate;
        nextCandidate += 1;
        joined[index] = await joinCandidate(candidates[index]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(ORCH_LIVENESS_CONCURRENCY, candidates.length) }, drain));
    return joined;
  }

  async function orchDeriveQueue(queue, now = Date.now(), suppliedRows = null) {
    const events = await delegateProvider.getEvents(queue?.queue_id);
    return deriveRun(queue, suppliedRows || await orchHistoryRows([queue]), events, now);
  }

  async function orchBuildPayload(projectLabel, projectRoot) {
    const queue = await delegateProvider.getQueue(projectRoot);
    const { summary, events, liveBatches } = await orchDeriveQueue(queue);
    const mutex = checkExecuteMutex({
      projectLabel,
      projectRoot,
      terminalState: terminalBridge.getState(),
      queue,
      executionCommand: orchActions?.EXECUTION_COMMAND,
      researchCommand: orchActions?.RESEARCH_COMMAND,
    });
    return { queue: { ...queue, batches: (queue.batches || []).map((batch) => ({
      ...batch,
      ...(liveBatches.find((row) => row.batchId === batch.id) || {}),
      last_session_id: batch.last_session_id || liveBatches.find((row) => row.batchId === batch.id)?.sessionId || null,
    })) }, mutex, projectRoot, summary, events, liveBatches };
  }

  const stopOrchSummaryWatchers = () => {
    for (const close of orchSummaryWatchers) close();
    orchSummaryWatchers = [];
    clearTimeout(orchSummaryExpiryTimer);
    orchSummaryExpiryTimer = null;
  };

  const buildOrchSummaries = async (workspaces) => {
    const queues = await delegateProvider.listQueues();
    const historyRows = await orchHistoryRows(queues);
    const resolved = new Map();
    const entries = await Promise.all(workspaces.map(async (workspace) => {
      const key = process.platform === 'win32' ? path.resolve(workspace).toLowerCase() : path.resolve(workspace);
      if (!resolved.has(key)) {
        resolved.set(key, (async () => {
          const queue = findQueueForWorkspace(queues, workspace) || await delegateProvider.getQueue(workspace);
          const events = await delegateProvider.getEvents(queue.queue_id);
          return deriveRun(queue, historyRows, events).summary;
        })());
      }
      return [workspace, await resolved.get(key)];
    }));
    return Object.fromEntries(entries.filter(([, summary]) => summary?.visible));
  };

  ipcMain.handle('orchestration:watch-summaries', async (_event, { workspaces = [] } = {}) => {
    stopOrchSummaryWatchers();
    const unique = [...new Set(workspaces.filter(Boolean))];
    // Reuse this callback across all queue watches so they share one clock.
    // A change during a build still gets one trailing build.
    const broadcast = createSingleFlight(() => buildOrchSummaries(unique).then((summaries) => {
      sendToRenderer('orchestration:summaries', summaries);
      clearTimeout(orchSummaryExpiryTimer);
      const expiry = Object.values(summaries)
        .filter((summary) => summary.remaining === 0 && summary.updatedAt)
        .reduce((nearest, summary) => Math.min(nearest, summary.updatedAt + 10 * 60 * 1000), Infinity);
      if (Number.isFinite(expiry)) {
        orchSummaryExpiryTimer = setTimeout(broadcast, Math.max(50, expiry - Date.now() + 50));
        orchSummaryExpiryTimer.unref?.();
      }
      return summaries;
    }).catch(() => ({})));
    orchSummaryWatchers = unique.map((workspace) => delegateProvider.watchQueue(workspace, broadcast));
    return broadcast();
  });

  ipcMain.handle('orchestration:unwatch-summaries', () => {
    stopOrchSummaryWatchers();
    return { ok: true };
  });

  ipcMain.handle('orchestration:list-delegations', () => sidebarBridge.listDelegations());
  ipcMain.handle('orchestration:list-sub-sessions', (_event, request) => sidebarBridge.listSubSessions(request));
  ipcMain.handle('orchestration:get-session', (_event, { id }) => sidebarBridge.lookupSession(id));
  async function listOrchestrationRuns() {
    const queues = await delegateProvider.listQueues();
    const historyRows = await orchHistoryRows(queues);
    const rows = await Promise.all(queues.map((queue) => orchDeriveQueue(queue, Date.now(), historyRows)));
    return rows.filter((run) => run.summary?.visible)
      .sort((a, b) => (a.summary.state === 'live' ? -1 : 1) - (b.summary.state === 'live' ? -1 : 1)
        || b.summary.updatedAt - a.summary.updatedAt);
  }
  orchListRuns = listOrchestrationRuns;
  ipcMain.handle('orchestration:list-runs', () => listOrchestrationRuns());

  ipcMain.handle('orchestration:team', () => teamProvider?.get() || null);
  ipcMain.handle('orchestration:team-watch', () => {
    if (!teamProvider) return { ok: false, reason: 'The team chart is not running.' };
    teamUnsubscribe?.();
    teamUnsubscribe = teamProvider.subscribe((team) => sendToRenderer('orchestration:team-update', team));
    return { ok: true };
  });
  ipcMain.handle('orchestration:team-unwatch', () => { teamUnsubscribe?.(); teamUnsubscribe = null; return { ok: true }; });
  ipcMain.handle('orchestration:team-pins', () => teamProvider?.listPins() || []);
  ipcMain.handle('orchestration:team-get-pin', (_event, { id } = {}) => teamProvider?.getPin(id) || null);
  ipcMain.handle('orchestration:team-pin', (_event, { label } = {}) => teamProvider?.pin(label) || { ok: false, reason: 'The team chart is not running.' });
  ipcMain.handle('orchestration:team-unpin', (_event, { id } = {}) => teamProvider?.unpin(id) || { ok: false, reason: 'The team chart is not running.' });

  ipcMain.handle('orchestration:get-data', async (_event, { projectLabel, sessionId, projectRoot: suppliedRoot }) => {
    const projectRoot = suppliedRoot || await orchGetProjectRoot(sessionId);
    if (!projectRoot) return { error: 'Could not determine project root from session' };
    return orchBuildPayload(projectLabel, projectRoot);
  });

  ipcMain.handle('orchestration:watch', async (_event, { projectLabel, sessionId, projectRoot: suppliedRoot }) => {
    if (orchWatcher) { orchWatcher(); orchWatcher = null; }
    const projectRoot = suppliedRoot || await orchGetProjectRoot(sessionId);
    if (!projectRoot) return { ok: false, reason: 'Could not determine project root' };

    const broadcastUpdate = () => orchBuildPayload(projectLabel, projectRoot)
      .then((payload) => sendToRenderer('orchestration:update', payload))
      .catch(() => {});

    const initialPayload = await orchBuildPayload(projectLabel, projectRoot);
    orchWatcher = delegateProvider.watchQueue(projectRoot, broadcastUpdate, initialPayload.queue?.queue_id);
    return { ok: true, ...initialPayload };
  });

  ipcMain.handle('orchestration:unwatch', () => {
    if (orchWatcher) { orchWatcher(); orchWatcher = null; }
    return { ok: true };
  });

  // Orchestration is optional and may have failed to build (no launcher, no
  // profile with a config home). Refusing here by name beats a TypeError with
  // no explanation, and the Orch view surfaces `error` to the user.
  const ORCH_UNAVAILABLE = { error: 'Orchestration is not configured: Harbor could not build it from this config. Check orchestration.launcher and your default plan, or turn the Orch view off in the setup wizard.' };

  ipcMain.handle('orchestration:kickoff-research', async (_event, { projectLabel, sessionId, goal }) => {
    if (!orchActions) return ORCH_UNAVAILABLE;
    const projectRoot = await orchGetProjectRoot(sessionId);
    if (!projectRoot) return { error: 'Could not determine project root' };
    return orchActions.kickoffResearch({ projectRoot, projectLabel, goal });
  });

  let executeKickoffInFlight = false;
  // Covers the ~1 s between a successful kickoff and the bridge's next poll
  // reporting the new pane (see createExecuteReservations).
  const executeReservations = createExecuteReservations();
  ipcMain.handle('orchestration:kickoff-execute', async (_event, { projectLabel, sessionId }) => {
    if (!orchActions) return ORCH_UNAVAILABLE;
    if (executeKickoffInFlight) return { blocked: true, reason: 'An execute kickoff is already in progress.' };
    executeKickoffInFlight = true;
    try {
      const projectRoot = await orchGetProjectRoot(sessionId);
      if (!projectRoot) return { error: 'Could not determine project root' };
      const queue = await delegateProvider.getQueue(projectRoot);
      // Fresh state check with no await between it and the kickoff; the pane
      // created by kickoffExecute is the durable reservation once the bridge
      // reports it, and executeReservations covers the gap before that.
      const terminalState = terminalBridge.getState();
      const mutex = checkExecuteMutex({
        projectLabel,
        projectRoot,
        terminalState,
        queue,
        executionCommand: orchActions.EXECUTION_COMMAND,
        researchCommand: orchActions.RESEARCH_COMMAND,
      });
      if (mutex.blocked) return { blocked: true, reason: mutex.reason };
      const reserved = executeReservations.blockedReason(projectRoot, terminalState);
      if (reserved) return { blocked: true, reason: reserved };
      const launched = await orchActions.kickoffExecute({ projectRoot, projectLabel });
      executeReservations.reserve(projectRoot, launched);
      return launched;
    } finally {
      executeKickoffInFlight = false;
    }
  });

  ipcMain.handle('orchestration:session-preview', async (_event, { sessionId }) => {
    const text = await sidebarBridge.getSessionPreview(sessionId).catch(() => null);
    return { text };
  });

  bindIpcMain(rpcRouter, electronIpcMain, getRendererWebContents);
}

// The frameless window renders no menu bar; this menu exists ONLY to preserve a
// few safe accelerators. Terminal-hostile default accelerators are DELIBERATELY
// not bound so those keystrokes reach xterm instead of the chrome: Ctrl+C/V
// (interrupt / paste; xterm owns these), Ctrl+A (start of line), Ctrl+R
// (reverse-search), Ctrl+W (delete word), Ctrl+Z (suspend), Ctrl+M (carriage
// return), Ctrl+Q (XON). Reload and Quit are moved to Shift variants.
function installAppMenu() {
  const template = [
    {
      label: 'View',
      submenu: [
        { role: 'toggleDevTools' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        {
          label: 'Force Reload',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => {
            // Same guard as the titlebar menu's reload: release the controlled
            // pane through the normal blur path first, or the reloaded
            // renderer leaves the old lease orphaned in the supervisor.
            const controlled = terminalBridge?.getState?.().controlledPaneId;
            if (controlled) terminalBridge.blurPane(controlled);
            mainWindow?.webContents.reloadIgnoringCache();
          },
        },
      ],
    },
    {
      label: 'App',
      submenu: [
        // The wizard is re-openable for the whole life of the install, not just
        // on first run: adding a plan or changing a launcher must never mean
        // hand-editing config.json.
        { label: 'Setup wizard…', click: () => sendToRenderer('setup:open') },
        { type: 'separator' },
        { role: 'quit', accelerator: 'CmdOrCtrl+Shift+Q' },
      ],
    },
  ];
  // macOS routes Cmd+C/V/X/A/Z only through menu roles; without an Edit menu
  // they do nothing anywhere in the app. Cmd never collides with xterm's Ctrl
  // keys, and xterm handles the native copy/paste events these roles fire.
  if (process.platform === 'darwin') {
    template.unshift({
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { role: 'pasteAndMatchStyle' }, { role: 'selectAll' },
      ],
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Desktop-quality session names: the Node titler asks Haiku for a short title
// per session (cached on disk; the history index overlays them on every emit). Runs
// in the background after the sidebar updates, so new sessions get real names
// within a minute; without an API key it exits quietly and raw prompts remain.
// The build-time icon set, so the generator does not pay for an icon a fork
// already bundles. It ships EMPTY in this repo on purpose (an icon set is named
// for someone's real projects), so on a normal checkout this is [].
function bundledIconSlugs() {
  try {
    return require('node:fs').readdirSync(path.join(__dirname, '../../assets/project-icons'))
      .filter((name) => path.extname(name))
      .map((name) => name.slice(0, -path.extname(name).length).toLowerCase());
  } catch {
    return [];
  }
}

// At most one titling pass in flight. The titler now spawns a Claude Code CLI
// per title (to bill Pat's plan, not the API console), which is far heavier than
// the old HTTP call; without this guard the per-sidebar-update scheduling could
// stack many concurrent passes and spawn a storm of CLIs. A pass that fires while
// one is busy simply skips; the next free pass re-reads the index and catches up.
let titlerBusy = false;
// ONE QUEUED PASS AT A TIME (2026-10-09). This runs on every rail update,
// about twice a second, and each call armed its own 15s timer, so the moment
// a pass finished the next timer fired: the titler re-read the 3MB index and
// the titles file back to back for as long as Harbor ran (profiled, a few
// hundred ms of main thread every few seconds). An update now queues a pass
// only when none is waiting, and a firing pass clears the queue first, so a
// session that appears mid-pass is still titled by the next one.
let titlerQueued = false;
// The index the rail runs on answers which sessions want a name. A pass that found none
// is followed by the next one a minute later at the earliest: it is asked on every rail
// update, and a new conversation is named soon enough within that minute.
let titleIndex = null;
let titlerFoundNoneAt = -Infinity;
let titlerAskedAgain = false; // while a pass was running
function scheduleTitler() {
  // Who is somebody's helper is known only once all of them were looked at; no helper gets a paid name.
  if (titlerQueued || !titleIndex || !sidebarBridge?.settled()) return;
  titlerQueued = true;
  const provider = createTitlesProvider({
    index: titleIndex.index,
    titlesFile: titleIndex.titlesFile,
    isKnown: (id) => Boolean(sidebarBridge?.getHistoryRow(id)),
    isDelegated: (id) => sidebarBridge?.isDelegated(id),
  });
  const scheduled = scheduleTitlesProvider({
    env: process.env,
    e2eMode,
    notBeforeMs: titlerFoundNoneAt + 60_000 - Date.now(),
    run: async () => {
      titlerQueued = false;
      if (titlerBusy) { titlerAskedAgain = true; return { skipped: 'busy' }; }
      titlerBusy = true;
      try {
        const result = await provider.run({ days: 30 });
        if (result.candidates === 0) titlerFoundNoneAt = Date.now();
        return result;
      } finally {
        titlerBusy = false;
        if (titlerAskedAgain) { titlerAskedAgain = false; scheduleTitler(); }
      }
    },
    onResult: (result) => {
      if (result.skipped || !(result.titled || result.failed)) return;
      console.log(`harbor-titles: titled ${result.titled}, failed ${result.failed}, cached total ${result.cached}`);
      if (result.titled > 0) sidebarBridge?.refreshHistory?.().catch(() => {});
    },
  });
  // Disabled (env or E2E): nothing was armed, so nothing is waiting.
  if (!scheduled.scheduled) titlerQueued = false;
}

// A rebuild landing in dist/ while the app runs used to be invisible: the
// window kept serving the old bundle and fixes "never arrived". Watch dist/
// and tell the renderer so one click loads the new build. The watcher rides
// through a rebuild wiping dist/assets (see dist-watcher.js).
function watchDistForUpdates() {
  if (process.env.VITE_DEV_SERVER_URL || e2eMode) return;
  const { createDistWatcher } = require('./dist-watcher.js');
  createDistWatcher(path.join(__dirname, '../../dist'), () => {
    // A window that never came up is healed by the very build this announces;
    // a healthy window keeps the renderer-side ribbon (distChanged no-ops).
    bootRecovery?.distChanged();
    sendToRenderer('app:update-available');
  });
}

function showAboutDialog() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // Same class as the pickers: a native modal awaiting a human. Warn and skip
  // rather than throw, because nothing is waiting on this one's result.
  try {
    assertDialogAllowed('about dialog');
  } catch (error) {
    console.warn('isolation:', error.message);
    return;
  }
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'About Harbor',
    message: 'Harbor',
    detail: 'A desktop head for agent sessions on Harbor sessiond.\n\n'
      + `Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node ${process.versions.node}`,
    buttons: ['OK'],
    noLink: true,
  }).catch(() => {});
}

const boardWindows = new Set();
const sharing = require('../shared/sharing.cjs');
app.on('browser-window-created', (_event, win) => {
  sharing.protect([win], harborConfig?.preferences?.contentProtection);
});
function syncSharing() {
  const prefs = normalizePreferences(harborConfig.preferences);
  sharing.protect(BrowserWindow.getAllWindows(), prefs.contentProtection);
  sendToRenderer('preferences:changed', prefs);
  for (const win of boardWindows) if (!win.isDestroyed()) win.webContents.send('preferences:changed', prefs);
}

// A board popped out into its own OS window: the same renderer bundle loaded with
// ?window=board, which renders ONLY the whiteboard (renderer/index.jsx branches on
// it). Board data is file-backed over the whiteboard:* IPC, so it works across
// windows with no shared in-memory state. Native frame on purpose (OS controls to
// move it to another screen); the same navigation/window-open guards as the shell.
function createBoardWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 640,
    minHeight: 480,
    // Under E2E the window opens OFFSCREEN so a drive can attach to it and
    // screenshot it without a window ever flashing on the user's screen.
    ...(e2eMode ? { x: -4200, y: 120 } : {}),
    backgroundColor: '#0b0e12',
    icon: path.join(__dirname, '../../assets/icon-512.png'),
    title: 'Harbor Board',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isShellNavigation(url, win.webContents.getURL())) return;
    event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  boardWindows.add(win);
  win.on('closed', () => boardWindows.delete(win));
  win.once('ready-to-show', () => {
    if (e2eMode) win.showInactive();
    else win.show();
  });
  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(`${process.env.VITE_DEV_SERVER_URL}?window=board`);
  } else {
    win.loadFile(path.join(__dirname, '../../dist/index.html'), { query: { window: 'board' } });
  }
  return win;
}

function createWindow() {
  const savedStateRaw = e2eMode ? null : readWindowState();
  const savedState = savedStateRaw ? { maximized: savedStateRaw.maximized, ...clampToDisplay(savedStateRaw) } : null;
  const window = new BrowserWindow({
    width: savedState?.width || 1600,
    height: savedState?.height || 1000,
    ...(savedState && Number.isFinite(savedState.x) ? { x: savedState.x, y: savedState.y } : {}),
    // A harness window (HARBOR_E2E) is BORN fully offscreen. Drives used to
    // reposition it with a post-boot SetWindowPos, which raced the first
    // paint: the app window flashed on the user's screen once per run, a hard
    // rule violation on this box (nothing may ever show, focus, or restack a
    // window over Pat's fullscreen game). CDP input dispatch and
    // Page.captureScreenshot both work at this position; the drives prove it
    // on every run.
    ...(e2eMode ? { x: -4200, y: 100 } : {}),
    backgroundColor: '#05080c',
    icon: path.join(__dirname, '../../assets/icon-512.png'),
    // Born HIDDEN, harness or not, and shown from ready-to-show. show:true at
    // construction ACTIVATES the window on Windows, offscreen or not: the
    // 2026-11-04 foreground log caught a harness Harbor at x=-4200 taking the
    // foreground from Pat's real Harbor mid-sentence.
    show: false,
    // Own the whole window: no OS titlebar, no 1995 grey chrome, no default
    // menu bar. A custom in-renderer titlebar provides brand + window controls;
    // edge-resize stays native (frameless Linux windows resize from the edges).
    frame: false,
    autoHideMenuBar: true,
    minWidth: 960,
    minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      // Chromium's built-in PDF viewer (an internal extension) renders PDF
      // artifacts INSIDE the Artifacts view; without this flag a PDF frame
      // just downloads.
      plugins: true,
      // A MINIMIZED HARBOR KEEPS ITS PICTURE (2026-10-31, from a screen
      // recording: every restore showed a second or two of black first). With
      // throttling on, Chromium drops a
      // minimized window's frame and redraws the whole stage on restore: 1.0 to
      // 1.3 s of bare background, logged as compositor-stall lines in
      // perf/renderer-stalls.jsonl while the renderer's JS sat idle. Off, the
      // frame stays current; toggled on the live window, Pat saw the same
      // restore drop to about 0.2 s. Chromium draws only when something
      // changes, so a minimized Harbor draws only as its sessions update.
      backgroundThrottling: false,
    },
  });

  mainWindow = window;
  if (process.platform === 'win32') previousWindow = require('./screen/desktop.cjs').lastWindow(window);
  preview.attach(window.webContents);
  // Windows is signing out or shutting down: no quit event follows, so what can still be
  // saved is saved here.
  window.on('session-end', () => { wayOut.closeDown(); });
  // A page that is loaded again has no team chart open, whatever the one before it had.
  window.webContents.on('did-navigate', () => { teamUnsubscribe?.(); teamUnsubscribe = null; });

  // Spellcheck is Chromium's, drawn as its own red squiggle under the composer
  // text. The language is PINNED rather than left to the system locale so the
  // behaviour is the same on every machine and in every harness.
  //
  // On Linux the dictionary is a .bdic Chromium fetches once into
  // userData/Dictionaries, so first run needs network. A failed fetch means no
  // squiggles; `context-menu:spell-status` reports that state rather than
  // letting it pass for a working feature.
  //
  // E2E gets a THROWAWAY userData per launch, so leaving this on would mean a
  // fresh download on every one of the suite's ~34 app boots. Tests must not
  // depend on the network (the same reason the usage fetch is off here), so it
  // is opt-in per spec; an empty language list disables the checker outright.
  const spellcheckOn = !e2eMode || process.env.HARBOR_E2E_SPELLCHECK === '1';
  try {
    window.webContents.session.setSpellCheckerLanguages(spellcheckOn ? ['en-US'] : []);
  } catch (error) {
    console.warn('[harbor] spellchecker language could not be set:', error.message);
  }
  attachContextMenu(window.webContents, {
    send: (payload) => sendToRenderer('context-menu:show', payload),
  });

  // Live voice mode needs the microphone, and Electron denies media permission
  // by default. Grant ONLY the microphone, and only to Harbor's own loaded
  // document: everything else (camera, screen capture, geolocation, notifications
  // via the page, MIDI) stays denied, so a compromised artifact frame cannot ask
  // for something the app never uses. Nothing here is a portal call, so this
  // does not reopen the 2026-07-26 file-chooser hole.
  try {
    window.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const fromHarbor = webContents === window.webContents;
      const audioOnly = permission === 'media'
        && details?.mediaTypes?.includes('audio')
        && !details.mediaTypes.includes('video');
      callback(Boolean(fromHarbor && audioOnly));
    });
    window.webContents.session.setPermissionCheckHandler((webContents, permission, _origin, details) => (
      webContents === window.webContents
      && permission === 'media'
      && details?.mediaType !== 'video'
    ));
  } catch (error) {
    console.warn('[harbor] media permission handler could not be installed:', error.message);
  }

  // Keep the renderer's maximize/restore control glyph in sync with real state.
  const sendMaxState = () => {
    if (window.isDestroyed()) return;
    // null is neither: out of sight. The page cannot tell by itself (backgroundThrottling is off above), and the
    // pulse of the working dots rests then (renderer/pulse.js).
    sendToRenderer('window:maximize-changed', window.isMinimized() || !window.isVisible() ? null : windowPresentation.isMaximized(window));
  };
  for (const event of ['maximize', 'unmaximize', 'minimize', 'restore', 'hide', 'show']) window.on(event, sendMaxState);
  // A harness copy keeps its badge to itself. Windows groups every window of one
  // AppUserModelID under one taskbar button and shows the newest overlay any of
  // them set, so a copy's sample questions stood on the real Harbor's button and
  // stayed after the copy was closed (2026-12-28, filmed). The call is still made,
  // so a drive can wrap and record it.
  if (e2eMode) window.setOverlayIcon = () => {};
  window.once('ready-to-show', () => {
    if (noFocusSteal || e2eMode) {
      // ORDER IS THE BUG THIS FIXES (2026-07-27, a restart landed on top of
      // a full-screen game and interrupted it): maximizing a window that is ALREADY
      // MAPPED asks mutter to activate it, so `showInactive()` followed by
      // `maximize()` handed over the screen the flag existed to protect.
      // Maximizing while still hidden shows it unfocused instead.
      // WINDOWS IS DIFFERENT (2026-11-04): maximize() is ShowWindow(SW_MAXIMIZE),
      // which ACTIVATES the window whether it was hidden or not, so every
      // flagged relaunch took the foreground anyway (foreground log: the
      // restarted Harbor came forward with no input from Pat). There it fills
      // the work area UNFOCUSED and becomes truly maximized the first time Pat
      // activates it, which looks the same and steals nothing.
      const previousActive = platform.readActiveWindow();
      if (savedState?.maximized && !e2eMode && process.platform === 'win32') {
        windowPresentation.showInactiveMaximized(window, require('electron').screen, sendMaxState);
      } else if (savedState?.maximized && !e2eMode) window.maximize();
      else window.showInactive();
      // And the outcome is CHECKED rather than assumed: a flag driving a WM
      // hint is a proxy, and believing the proxy is what put the window on his
      // game. If X says we became the active window anyway, the screen goes
      // straight back to whoever had it, which restacks them above us too.
      platform.focusGuard(window, { previousActive });
    } else {
      window.show();
      if (savedState?.maximized) window.maximize();
    }
    markColdStartInteractive();
  });
  window.on('focus', () => {
    notifier?.acknowledgeAll();
    broadcastUsageUpdate();
    cliUpdates?.reconcile().catch((error) => console.warn(`cli-updates: local reconcile failed: ${error.message}`));
  });
  if (!e2eMode) {
    let persistTimer = null;
    const schedulePersist = () => {
      clearTimeout(persistTimer);
      persistTimer = setTimeout(() => persistWindowState(window), 500);
    };
    window.on('resize', schedulePersist);
    window.on('move', schedulePersist);
    window.on('close', () => persistWindowState(window));
  }

  // The floor under drag-and-drop (2026-07-25: a window was lost and there was
  // no telling which). Chromium's default for a file dropped
  // on a window is to NAVIGATE at it, which replaces the whole app with the
  // file and takes the rail, the stage and every open window with it. The
  // renderer preventDefaults every drop, but a single gap there used to cost a
  // window, so the main process refuses the navigation outright: this app never
  // navigates anywhere after its own load.
  window.webContents.on('will-navigate', (event, url) => {
    if (isShellNavigation(url, window.webContents.getURL())) return;
    event.preventDefault();
    console.warn('blocked navigation away from the app shell:', url.slice(0, 200));
  });
  // Links in a conversation open in the default browser (2026-10-09). They
  // render with target="_blank" (renderer/stage/md.jsx), so a click arrives
  // HERE as a new-window request and never starts a navigation of the app
  // page, which is what froze every open window that night (see
  // shell-navigation.js). Only http and https leave the app, and no window
  // ever opens here.
  window.webContents.setWindowOpenHandler(({ url }) => {
    const external = safeExternalUrl(url);
    if (external) openExternalLink(external);
    else console.warn('blocked a new window request:', String(url).slice(0, 200));
    return { action: 'deny' };
  });

  // Chromium's own verdict that the renderer hung, from outside the renderer:
  // pairs with (or contradicts) the in-renderer watchdog in the freeze log.
  window.webContents.on('unresponsive', () => {
    appendPerfLine({ at: new Date().toISOString(), kind: 'renderer-unresponsive' });
  });

  // Rendering mode, recorded once the window has actually painted. Before the
  // first paint Chromium has not decided, so an earlier read reports nothing
  // useful. See gpu-telemetry.js for why this exists at all.
  window.webContents.once('did-finish-load', () => {
    gpuTelemetry?.readStatus('boot');
    // The boot read alone is blind to the leading hypothesis: a GPU process
    // torn down by a suspend emits no crash event, so nothing would ever log
    // it. The watcher writes only on change (plus a slow heartbeat), and
    // powerMonitor brackets the sleep with a reading on each side.
    gpuTelemetry?.start();
    try {
      powerMonitor.on('suspend', () => { gpuTelemetry?.handleSuspend(); });
      powerMonitor.on('resume', () => { gpuTelemetry?.handleResume(); });
    } catch { /* powerMonitor is unavailable on some headless stacks */ }
  });
  window.webContents.on('responsive', () => {
    appendPerfLine({ at: new Date().toISOString(), kind: 'renderer-responsive' });
  });

  // The renderer is this process's only transcript client, and it tracks what
  // it has open in RENDERER memory (openTranscriptsRef). A reload or a renderer
  // crash resets that ref to empty while main still holds every refcount from
  // the previous life; the restored stage then re-opens the same sessions and
  // the old refs are stranded, so each one keeps an fs watcher and a 5s poller
  // re-reading its transcript for as long as the app runs. That is the same
  // defect the mobile server had, arriving through a reload instead of a
  // dropped socket. Drop them BEFORE the new page runs: whatever it wants, it
  // asks for again.
  const dropStrandedTranscripts = (why) => {
    const open = transcriptProvider?.openCount?.() || 0;
    if (!open) return;
    console.warn(`harbor: releasing ${open} transcript(s) stranded by ${why}`);
    // dropAll, NOT closeAll: this is a transient loss of the renderer, and the
    // restored page re-opens what it wants at once. closeAll latches the
    // provider `closed`, which silenced every future emit and left every tile
    // on "Loading transcript…" until the whole app was reopened (2026-09-05).
    transcriptProvider?.dropAll();
  };
  // Only a navigation that REPLACES the page strands its transcripts. A link,
  // a dropped file, or any address will-navigate refuses fires this event too,
  // BEFORE the refusal, and the page survives it; releasing on those froze
  // every open window for good (2026-10-09, measured in shell-navigation.js).
  window.webContents.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
    if (navigationReplacesPage({ url, currentUrl: window.webContents.getURL(), isMainFrame, isSameDocument: isInPlace })) {
      dropStrandedTranscripts('a renderer reload');
    }
  });
  const stopScreen = () => screenControl?.then(s => s?.owner({ action: 'stop' }));
  window.on('closed', stopScreen);
  window.webContents.on('did-start-navigation', (_event, _url, inPlace, main) => {
    if (main && !inPlace) stopScreen();
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    stopScreen();
    const reason = details?.reason || 'unknown';
    dropStrandedTranscripts(`the renderer going away (${reason})`);
    // A DEAD RENDERER MUST NOT LEAVE A WINDOWLESS PROCESS. Before this, the
    // main process simply carried on: no window, no recovery, and still
    // holding the single-instance lock, so clicking the launcher did nothing
    // and the only way back was finding the pid (2026-08-10, Harbor kept
    // closing unexpectedly). Reload first, because that restores the
    // window without touching the daemon, the sessions or the drafts; give up
    // only on a genuine crash loop, and QUIT when giving up so the lock is
    // released and one click gets a working window.
    const now = Date.now();
    const plan = planRendererRecovery({
      reason,
      shuttingDown,
      attempts: rendererDeaths.count,
      sinceLastMs: rendererDeaths.at ? now - rendererDeaths.at : Number.POSITIVE_INFINITY,
    });
    rendererDeaths = { count: plan.attempts, at: now };
    console.warn(`harbor: ${plan.why}`);
    lifecycle.note('render-process-gone', { reason, exitCode: details?.exitCode, action: plan.action, why: plan.why });
    if (plan.action === 'ignore') return;
    // Say it out loud either way: a window that vanishes and silently comes
    // back is still an unexplained event to whoever was looking at it.
    platform.notify(
      plan.action === 'quit' ? 'Harbor stopped' : 'Harbor recovered',
      plan.action === 'quit'
        ? `Its window kept crashing (${reason}). Start Harbor again from the taskbar.`
        : `Its window crashed (${reason}) and was reloaded. Sessions were not affected.`,
    );
    if (plan.action === 'quit') { app.quit(); return; }
    // This reload can land on a mid-wipe dist like any load; hand the boot
    // watch back to bootRecovery so a black post-crash window still heals.
    bootRecovery?.rearm();
    if (!window.isDestroyed()) window.reload();
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    window.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    // A LAUNCH THAT RACES A REBUILD MUST HEAL ITSELF (2026-08-29, Harbor
    // opened to a black screen). Vite wipes and renames dist's hashed
    // assets, so a launch mid-build loads an index.html whose chunks are gone:
    // the page finishes loading, React never mounts, and the window shows the
    // body background forever, because the update ribbon needs a mounted
    // renderer and render-process-gone never fires for an empty page. The
    // recovery lives in boot-recovery.js: probe the mount after every load,
    // retry a load that failed or never mounted on a steady cadence, and
    // retry immediately when the dist watcher reports a settled new build.
    // Once mounted ONCE it disarms; a healthy window is never reloaded.
    const indexPath = path.join(__dirname, '../../dist/index.html');
    bootRecovery?.close();
    bootRecovery = createBootRecovery({
      attemptLoad: () => {
        if (!window.isDestroyed()) window.loadFile(indexPath).catch(() => { /* did-fail-load carries the verdict */ });
      },
      probeMount: async () => {
        if (window.isDestroyed() || !canReceivePush(window.webContents)) return false;
        const children = await window.webContents
          .executeJavaScript('(() => { const r = document.getElementById("root"); return r ? r.children.length : 0; })()')
          .catch(() => 0);
        return children > 0;
      },
    });
    window.webContents.on('did-finish-load', () => bootRecovery?.loadFinished());
    window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
      if (isMainFrame) bootRecovery?.loadFailed({ errorCode, errorDescription });
    });
    window.on('closed', () => { bootRecovery?.close(); });
    window.loadFile(indexPath).catch(() => { /* did-fail-load carries the verdict */ });
  }

  window.webContents.once('did-finish-load', () => {
    if (smokeMode) {
      captureSmoke(window).catch((error) => {
        console.error(error);
        app.exit(1);
      });
      return;
    }
    if (verifyMode) {
      runVerifySidebar(window).catch((error) => {
        console.error(error);
        app.exit(1);
      });
      return;
    }
    if (verifyMetersMode) {
      runVerifyMeters(window).catch((error) => {
        console.error(error);
        app.exit(1);
      });
      return;
    }
    if (verifyTerminalMode) {
      runVerifyTerminal(window).catch((error) => {
        console.error(error);
        app.exit(1);
      });
    }
    if (verifyOrchMode) {
      runVerifyOrch(window).catch((error) => {
        console.error(error);
        app.exit(1);
      });
    }
  });
}

// Windows binds notifications and taskbar identity to an explicit
// AppUserModelID. Without one, Electron Notifications never display there, and
// a pinned shortcut never groups with the running window, because the process
// is electron.exe so the implicit exe-path identity is Electron's, not
// Harbor's. The value matches build.appId in package.json so the dev checkout
// and the packaged app present as the same application; any pinned shortcut
// must stamp the same id (System.AppUserModel.ID) for grouping to hold.
if (process.platform === 'win32') app.setAppUserModelId('com.harbor.desktop');

// Single-instance lock (R9/S8). Second invocation focuses the existing window
// or launches a new session, then exits. Skipped in E2E so Playwright can launch
// isolated instances without fighting an existing harbor process.
// The payload is parsed from OUR OWN process.argv (never Chromium-mangled) and
// delivered to the first instance via additionalData; the argv fallback in the
// handler only trusts equals-form flags (see parseSecondInstanceArgs).
const secondInstancePayload = buildSecondInstancePayload(process.argv);
const gotSingleInstanceLock = e2eMode ? true : app.requestSingleInstanceLock(secondInstancePayload);
// Another program may drive a Harbor that is running (control-intent.js); it never
// starts one. The lock is let go first, so a real start in the same moment wins it.
const controlOnly = !e2eMode && gotSingleInstanceLock && isControlIntent(secondInstancePayload);
if (controlOnly) {
  app.releaseSingleInstanceLock();
  refuseColdStart(secondInstancePayload).finally(() => app.exit(0));
} else if (!e2eMode && !gotSingleInstanceLock) {
  app.quit();
} else if (!e2eMode) {
  app.on('second-instance', (_event, argv, _wd, additionalData) => {
    const parsed = (additionalData && additionalData.action)
      ? additionalData
      : parseSecondInstanceArgs(argv);
    console.log('second-instance parsed:', JSON.stringify(parsed),
      additionalData?.action ? '(from additionalData)' : '(argv fallback)');
    lifecycle.note('second-instance', { action: parsed?.action || null, noFocusSteal: Boolean(parsed?.noFocusSteal) });
    // Started while this one is leaving: opened when it has gone.
    if (!isControlIntent(parsed) && wayOut.openWhenGone([...process.argv.slice(1).filter((arg) => arg !== '--no-focus-steal'),
      ...(parsed.noFocusSteal ? ['--no-focus-steal'] : [])])) return;
    // A relaunch that races a not-yet-dead instance lands HERE, and this used
    // to focus unconditionally: the ship-loop restart that took Pat's screen
    // off a full-screen game could do it through this path even with the flag set on
    // both processes. The incoming launch says what it wanted.
    if (mainWindow && !parsed.noFocusSteal && !isControlIntent(parsed)) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
    if (isControlIntent(parsed)) controlIntents.handle(parsed); // strict: never the default-profile fallback
    else if (parsed.action === 'new-session') {
      const intent = { account: configuredProfileId(parsed.home), cwd: parsed.cwd };
      if (launchActions) runNewSessionIntent(intent);
      else pendingNewSessionIntent = intent; // chord landed during startup
    }
  });
}

// Last-resort safety net: Electron pops a modal "A JavaScript error occurred in
// the main process" dialog on any uncaught exception. During teardown and daemon
// hiccups a stray async throw (a pane-stream callback firing into a
// half-destroyed window) would surface that dialog over whatever Pat is doing.
// The real causes are guarded at their source (sendToRenderer, stream error
// handlers); this only keeps an unforeseen edge case from interrupting him. It
// LOGS everything so real bugs are still visible in the console/log.
process.on('uncaughtException', (error) => {
  console.error('uncaughtException (suppressed dialog):', error?.stack || error);
  lifecycle.note('uncaught-exception', { error: errorText(error) });
});

// A dying helper process (the GPU process above all: the freeze evidence
// includes GetVSyncParametersIfAvailable warnings) leaves a line in the freeze
// log, so a stall entry can be correlated with the layer that actually died.
app.on('child-process-gone', (_event, details) => {
  appendPerfLine({
    at: new Date().toISOString(),
    kind: 'child-process-gone',
    details: {
      type: details?.type,
      reason: details?.reason,
      exitCode: details?.exitCode,
      serviceName: details?.serviceName || undefined,
    },
  });
  // A GPU death additionally re-reads the rendering mode a beat later, because
  // the crash line alone never said whether Chromium respawned the process or
  // fell back to software for the rest of the session.
  gpuTelemetry?.handleChildProcessGone(details);
});
process.on('unhandledRejection', (reason) => {
  console.error('unhandledRejection:', reason?.stack || reason);
  lifecycle.note('unhandled-rejection', { error: errorText(reason) });
});

app.whenReady().then(async () => {
  if (controlOnly) return;
  lifecycle.note('boot', {
    argv: process.argv.slice(1),
    electron: process.versions.electron,
    userData: app.getPath('userData'),
  });

  // Crash evidence (2026-09-05): arm Crashpad BEFORE the first window so the
  // renderer it spawns is instrumented. Off by default in Electron, so a
  // renderer death currently leaves only an undecodable exit code (0xFFFF7003);
  // this makes the next one drop a local-only minidump naming the faulting
  // module. Dumps land in the readable ~/.cache/harbor tree, not the Roaming
  // userData default the MSIX container mirrors. Off under E2E like the perf log.
  if (!e2eMode) {
    createCrashCapture({
      crashReporter,
      app,
      dumpDir: process.env.HARBOR_CRASHDUMP_DIR
        || path.join(os.homedir(), '.cache', 'harbor', 'crashdumps'),
      log: (line) => {
        const { kind = 'crash-capture', at: _at, ...rest } = line;
        lifecycle.note(kind, rest);
      },
    }).arm();
  }

  configStore = createConfigStore({ app });
  harborConfig = await configStore.load();
  configureModelCatalog(harborConfig);
  const { createCursorModelCatalog } = require('./providers/cursor-model-catalog.js');
  const { createCodexModelDiscovery } = require('./providers/codex-model-catalog.js');
  const { createGeminiModelCatalog } = require('./providers/gemini-model-catalog.js');
  const { createProviderModelRefresh } = require('./providers/provider-model-refresh.js');
  const providerCatalogs = {
    claude: modelCatalog,
    cursor: createCursorModelCatalog({
      cacheFile: path.join(harborConfig.paths.cacheDir, 'cursor-models.json'),
      bin: harborConfig.providers?.cursor?.bin,
    }),
    codex: createCodexModelDiscovery({ profiles: harborConfig.profiles, bin: harborConfig.providers?.codex?.bin }),
    // agy models -> gemini-models.json (providers/gemini-model-catalog.js).
    gemini: createGeminiModelCatalog({
      profiles: harborConfig.profiles,
      cacheFile: path.join(harborConfig.paths.cacheDir, 'gemini-models.json'),
      bin: harborConfig.providers?.gemini?.bin,
    }),
  };
  for (const id of Object.keys(providerCatalogs)) {
    if (harborConfig.providers?.[id]?.enabled === false) delete providerCatalogs[id];
  }
  const refreshProviderModels = createProviderModelRefresh({
    catalogs: providerCatalogs,
    defer: true,
    notify: (payload) => sendToRenderer('provider-models:changed', payload),
    log: (message) => console.warn(message),
  });
  const refreshOtherModels = async (alreadyRefreshed = []) => {
    const state = await cliUpdates.state();
    await Promise.all(['codex', 'cursor', 'gemini'].filter((provider) => !alreadyRefreshed.includes(provider)).map((provider) => refreshProviderModels({
      provider, installed: state.providers[provider]?.installed,
    })));
  };
  // The lag monitor is a 16 ms timer that never stops, and its report is read
  // only by --verify-terminal. Everywhere else it woke the main process 62 times
  // a second for nothing; the stall watch below is the always-on instrument.
  if (verifyTerminalMode) stopMainLagMonitor = startLagMonitor('main');
  startMainStallWatch();
  installAppMenu();

  // Model catalog: learn the model list from the installed Claude CLI so a
  // model released today reaches the menus without a Harbor code change
  // (built 2026-07-24, the day Opus 5 shipped and the hand-pinned list missed
  // it). Failure is honest and non-fatal: the shipped seed list stands.
  if (!e2eMode && process.env.HARBOR_NO_MODEL_DISCOVERY !== '1') {
    const notifiedFile = path.join(os.homedir(), '.cache', 'harbor', 'claude-models-notified.json');
    // Toast only ids newer than the seed's family flagship: a first scan also
    // "adds" old ids the seed never listed (opus 4.0), and those are not news.
    const seedFlagship = new Map();
    for (const m of MODEL_VERSION_SEED) {
      if (!seedFlagship.has(m.family) || compareVersionsDesc(m.id, seedFlagship.get(m.family)) < 0) {
        seedFlagship.set(m.family, m.id);
      }
    }
    const refreshModels = async () => {
      try {
        const result = await modelCatalog.refresh();
        sendToRenderer('provider-models:changed', { provider: 'claude' });
        if (!result.ok) {
          console.warn(`model catalog: ${result.reason}; menus stay on the shipped list`);
          return;
        }
        if (!result.added.length) return;
        console.log(`model catalog: CLI knows models beyond the shipped list: ${result.added.join(', ')}`);
        let notified = [];
        try { notified = JSON.parse(await fs.readFile(notifiedFile, 'utf8')); } catch { /* first time */ }
        const news = result.added.filter((id) => {
          const flagship = seedFlagship.get(String(id).match(/^claude-([a-z]+)-/)?.[1]);
          return flagship && compareVersionsDesc(id, flagship) < 0 && !notified.includes(id);
        });
        if (!news.length) return;
        platform.notify('New Claude model available', `${news.join(', ')} is now in Harbor's model menus.`);
        await fs.mkdir(path.dirname(notifiedFile), { recursive: true }).catch(() => {});
        await fs.writeFile(notifiedFile, JSON.stringify([...notified, ...news])).catch(() => {});
      } catch (error) {
        console.warn('model catalog refresh failed:', error.message);
      }
    };
    refreshModels();
    // Cursor needs the network; let daemon connect finish before its boot read.
    const firstOtherModels = setTimeout(() => {
      refreshProviderModels.start().then(refreshOtherModels).catch(console.warn);
    }, 90_000);
    firstOtherModels.unref?.();
    const modelTimer = setInterval(() => {
      refreshModels();
      refreshOtherModels().catch(console.warn);
    }, 6 * 60 * 60 * 1000);
    modelTimer.unref?.();
  }

  // Provider CLI update checker (2026-09-03): claude, codex and cursor, checked
  // automatically and NEVER installed automatically. Same posture as the model
  // catalog above (boot plus every six hours, off under E2E, an env kill
  // switch, failure honest and non-fatal), with two deliberate differences:
  // the first check waits 90 seconds so it never competes with the daemon
  // connect, and there is NO OS notification. The title-bar chip is the whole
  // notice; a toast for something the user must not be nagged into installing
  // would be the wrong pressure.
  const updatesFixture = process.env.HARBOR_CLI_UPDATES_FIXTURE || null;
  // configuredBin: the updater must inspect and upgrade the SAME binary the
  // launcher (bin/harbor-bin.cjs providerBin) runs, which is the wizard-saved
  // path when there is one, not whatever PATH happens to resolve first. Read
  // live so a setup save is seen without a restart.
  cliUpdates = createCliUpdateChecker({
    log: (message) => console.warn(message),
    configuredBin: (id) => harborConfig?.providers?.[id]?.bin ?? null,
    configuredHomes: (id) => (harborConfig?.profiles || []).filter((p) => p.provider === id).map((p) => p.configHome),
  });
  // Harbor's own newest version stands in the same notice, as `harbor` beside the providers.
  const harborRelease = createHarborRelease({ appDir: path.join(__dirname, '../..'), packaged: app.isPackaged, running: app.getVersion(), log: (message) => console.warn(message) });
  const withHarbor = async (state) => ({ ...state, harbor: await harborRelease.state() });
  const tellUpdates = async (state) => sendToRenderer('cli-updates:changed', await withHarbor(state || await cliUpdates.state()));
  cliUpdates.subscribe((state) => { tellUpdates(state).catch(console.warn); });
  cliUpdates.onInstalledChanged((change) => { refreshProviderModels(change).catch(console.warn); });
  if ((!e2eMode || updatesFixture) && process.env.HARBOR_NO_UPDATE_CHECK !== '1') {
    const delayMs = Number(process.env.HARBOR_UPDATE_CHECK_DELAY_MS)
      || (updatesFixture ? 400 : 90_000);
    const runCheck = () => {
      cliUpdates.check().catch((error) => {
        console.warn(`cli-updates: check failed: ${error.message}`);
      });
      harborRelease.check().then(() => tellUpdates()).catch(console.warn);
    };
    const firstCheck = setTimeout(runCheck, delayMs);
    firstCheck.unref?.();
    const updateTimer = setInterval(runCheck, 6 * 60 * 60 * 1000);
    updateTimer.unref?.();
  }

  const earlyProfile = {
    userDataPath: app.getPath('userData'),
    defaultUserDataPath: path.join(app.getPath('appData'), app.getName()),
  };
  sessionStorePolicy = resolveSessionStorePolicy({ ...earlyProfile, env: process.env });
  await connectDaemon();

  // The direct-endpoint fallback hits real accounts; harnesses must never do
  // that, so it is off under E2E and behind an env kill switch.
  usageProvider = createUsageProvider(
    (e2eMode || process.env.HARBOR_NO_USAGE_FETCH === '1')
      ? { fetchRemoteUsage: null, profiles: harborConfig.profiles, cacheDir: harborConfig.paths.cacheDir }
      : {
        profiles: harborConfig.profiles,
        cacheDir: harborConfig.paths.cacheDir,
        log: normalizePreferences(harborConfig.preferences).usageDebugLog,
      },
  );
  planUsageProvider = createPlanUsageProvider({
    usageProvider, profiles: harborConfig.profiles,
    configuredBin: harborConfig.providers?.gemini?.bin,
    onGeminiPlans: plans => codexUsage.updateGemini(plans),
    codexLogs: () => sidebarBridge?.codexLogs() ?? null,
    livePanes: () => sidebarBridge?.getLivePanes() ?? [],
  });
  codexUsage = createCodexUsage({ profiles: harborConfig.profiles, getPlans: () => planUsageProvider.getCodexPlans(), getGeminiPlans: () => planUsageProvider.getGeminiPlans({ quiet: true }), onChange: broadcastUsageUpdate });
  // One decision, made once, for every path that can touch state belonging to
  // processes this app did not start (see main/isolation.js): where the
  // statusline context tees are read from, whether a pid learned there may be
  // signaled, and whether bin/ may be shelled out to for a real launch.
  const contextDir = resolveContextDir(process.env);
  const profile = {
    userDataPath: app.getPath('userData'),
    defaultUserDataPath: path.join(app.getPath('appData'), app.getName()),
  };
  const signalPolicy = resolveSignalPolicy({ ...profile, contextDir });
  const launchPolicy = resolveLaunchPolicy(profile);
  const dialogPolicy = resolveDialogPolicy(profile);
  if (!signalPolicy.allowed) console.warn('isolation:', signalPolicy.reason);
  if (!launchPolicy.allowed) console.warn('isolation:', launchPolicy.reason);
  if (!dialogPolicy.allowed) console.warn('isolation:', dialogPolicy.reason);
  if (!sessionStorePolicy.allowed) console.warn('isolation:', sessionStorePolicy.reason);
  if (signalPolicy.optIn || launchPolicy.optIn || dialogPolicy.optIn) console.warn('isolation: real-machine effects explicitly opted in');
  assertDialogAllowed = createDialogGuard({ policy: dialogPolicy });
  const guardedKill = createSignalGuard({ policy: signalPolicy, processKill: process.kill.bind(process) });

  // First-run setup. Registered here rather than earlier because it needs the
  // two policies above: its folder picker is a native dialog and its sign-in
  // buttons are real launches against real accounts, so both go through the
  // same guards the rest of the app uses instead of a second set of rules.
  registerSetupIpc({
    ipcMain: electronIpcMain,
    router: rpcRouter,
    dialog,
    app,
    getConfig: () => harborConfig,
    saveConfig: async (next) => {
      const saved = await configStore.save(next);
      harborConfig = saved;
      syncSharing();
      return saved;
    },
    patchConfig: async (blocks) => {
      harborConfig = await configStore.patch(blocks);
      if (blocks.preferences) syncSharing();
      return harborConfig;
    },
    // FINISHING THE WIZARD HAS TO CHANGE THE RUNNING APP, and until 2026-08-07
    // it changed only the file and one variable. `launchActions`, `orchActions`,
    // `historyProvider`, `usageProvider` and the capabilities provider are all
    // constructed ONCE, near the bottom of this file, from a snapshot of
    // `harborConfig` taken before the window exists. Nothing subscribed to
    // `configStore`'s own `change` event and this hook was accepted by
    // `registerSetupIpc` but never supplied, so the modules that launch a
    // session, kick off orchestration and read usage kept the pre-wizard
    // profile list until the user happened to quit and reopen. On a FIRST run
    // that is every one of them: the wizard is what created the profiles.
    // The renderer's own `window.location.reload()` cannot fix it, because the
    // stale state is in this process.
    //
    // Relaunching is the same answer `daemon:retry` and the menu's Restart
    // already give for "the bridges were built against the wrong thing", and it
    // is honest: the app comes back on exactly the config just written. The
    // no-focus-steal flag is carried through for the same reason the watchdog
    // carries it, so an out-of-band restart never takes the screen.
    //
    // A harness cannot survive its own subject exiting, so `HARBOR_E2E_RELAUNCH_LOG`
    // records the relaunch instead of performing it, for a future drive that
    // wants to prove the hook fired without dying.
    //
    // WHAT IS ACTUALLY PROVEN TODAY, stated plainly because the alternative is a
    // comment describing a test nobody wrote: `test/setup/ipc.test.js` proves
    // behaviourally that `setup:save` calls `onCompleted` with the saved config
    // and does NOT call it on a rejected save, and proves STRUCTURALLY that this
    // file passes the hook and that the hook relaunches and fails closed under
    // the harness. Nothing yet drives the wizard to Finish through a real
    // Electron boot and observes the relaunch, because that spec would have to
    // survive the process exiting; the log seam above is what it would use.
    // FAIL CLOSED UNDER THE HARNESS, like every sibling guard in this file. The
    // daemon watchdog's identical relaunch is gated on `!e2eMode`, and the
    // signal, launch and dialog policies all refuse the real effect on an
    // isolated profile and require an explicit opt-in. A single-purpose opt-OUT
    // would have meant the first spec that ever drives the wizard to Finish
    // exits the Electron process Playwright is attached to, mid-suite, with
    // nothing to catch it. The log path stays as the way a drive can prove the
    // hook fired.
    onCompleted: () => {
      const relaunchLog = process.env.HARBOR_E2E_RELAUNCH_LOG;
      if (relaunchLog) {
        try { require('node:fs').appendFileSync(relaunchLog, `setup-completed ${Date.now()}\n`); } catch { /* best effort */ }
        return;
      }
      if (e2eMode) return;
      wayOut.leave({ reopen: [...new Set([...process.argv.slice(1), '--no-focus-steal'])] });
    },
    assertDialogAllowed,
    launchPolicy,
  });

  const injectableExecFile = createInjectableExecFile(launchPolicy, {
    env: process.env,
    fakeLaunch: e2eFakeLaunch,
    onFakeLaunch: (record) => e2eLaunchCalls.push({ ...record, ts: Date.now() }),
  });
  // ONE ownership ladder, shared by the two things that need it: adopt-on-send
  // before it may signal, and resume before it may overrule bin/claude-sessions'
  // transcript-mtime live guard. Built here, ahead of both, so neither can grow
  // its own copy. It only ever READS (/proc plus signal 0, which every liveness
  // probe needs and the signal guard always permits); the kill stays behind
  // assertSignalsAllowed below, and an isolated profile still cannot launch.
  sessionOwnerProbe = createSessionOwnerProbe({
    contextDir,
    readFile: fs.readFile,
    statFile: (target) => fs.stat(target),
    // The wrapper stays read-only on purpose, but it must carry the
    // platform's own process-question deadline: win32's honest CIM cost is
    // seconds, and the probe's /proc-calibrated 3000ms default refused every
    // Windows probe (2026-08-21). Undefined on POSIX, where that default
    // stands.
    platform: {
      processInfo: (pid) => platform.processInfo(pid),
      processQuestionDeadlineMs: platform.processQuestionDeadlineMs,
    },
    // Best-effort double-writer guard for the owner-gone fall-through: any
    // live claude-ish process still carrying this session id (a concurrent
    // resume, an outside `claude --resume <id>`) blocks the fall-through with
    // an honest, retryable refusal. It is never used to pick a kill target.
    scanForSessionOwner: (sessionId) => platform.findSessionOwner(sessionId),
  });
  launchActions = createLaunchActions({
    isReadOnly: id => sidebarBridge.isDelegated(id),
    execFile: injectableExecFile,
    profiles: harborConfig.profiles,
    // Anything short of proof leaves the guard standing; resumeSession treats
    // every throw as "not proven" rather than as a failed resume.
    isSessionUnowned: async (id) => (await sessionOwnerProbe(id)).ownerGone,
  });
  // THE ORCH VIEW IS OPTIONAL, SO IT MUST NOT BE ABLE TO STOP HARBOR STARTING.
  // `createOrchestrationActions` throws when it has no launcher or no profile
  // with a config home, and that throw used to propagate straight out of app
  // startup: a config that named a blank launcher (which a hand-edit produces,
  // and which the config documentation now invites) meant the window never
  // appeared at all, over a tab the user may have turned off. A failure here
  // leaves `orchActions` null, which the two kickoff handlers refuse by name
  // (`ORCH_UNAVAILABLE`, added with this), and says why in the log.
  try {
    orchActions = createOrchestrationActions({
      config: harborConfig,
      env: process.env,
      sessionStorePolicy,
      // A win32 kickoff is an ordinary new session (see launchInSession), opened
      // the way every other one is: its window comes up and names its plan.
      host: { launchSession: (request) => launchNewSession(request) },
    });
  } catch (error) {
    orchActions = null;
    console.error('orchestration is unavailable and the Orch view will refuse:', error.message);
  }
  const delegateStateDir = e2eMode ? process.env.HARBOR_DELEGATE_STATE_DIR : null;
  const resolvedDelegateStateDir = delegateStateDir || harborConfig.paths.delegateStateDir;
  delegateProvider = createDelegateProvider({
    stateDir: resolvedDelegateStateDir,
    queuePathFor: (workspace) => queuePath(workspace, resolvedDelegateStateDir),
  });
  // Decided once, for the index that shows the names and the titler that writes them.
  const titlesFile = process.env.HARBOR_TITLES_FILE || path.join(harborConfig.paths.cacheDir, 'session-titles.json');
  const historyProvider = createHistoryProvider({
    search: true,
    projectsPath: harborConfig.paths.projectsDir,
    cacheDir: harborConfig.paths.cacheDir,
    profiles: harborConfig.profiles,
    titlesFile,
    providers: {
      metadataFile: path.join(harborConfig.paths.cacheDir, 'provider-session-metadata.json'),
      // What the version before the catalog had saved, taken over once.
      factsFile: path.join(harborConfig.paths.cacheDir, 'provider-row-facts.json'),
    },
  });
  titleIndex = { index: historyProvider.titleIndex, titlesFile };
  const noteStatuses = (ids) => {
    sidebarBridge.outsideChanged(ids);
    for (const data of sidebarBridge.paneStatuses(ids)) notifierQueue({ event: 'pane.agent_status_changed', data });
  };
  liveSessions = createLiveSessions({
    lineEnv: e2eMode && !process.env.HARBOR_SESSIOND_DIR ? null : process.env,
    homes: e2eMode ? [] : (harborConfig.profiles || []).filter((profile) => profile?.configHome && (!profile.provider || profile.provider === 'claude')).map((profile) => profile.configHome),
    onChange: noteStatuses,
  });
  geminiWaits = createGeminiWaits({ contextDir, onChange: noteStatuses });
  sidebarBridge = createSidebarBridge({
    liveSessions,
    geminiWaits,
    ownerOptions: { contextCacheDir: contextDir },
    daemonOptions: { env: process.env, sessionStorePolicy },
    projectLabelForCwd,
    history: historyProvider,
    profiles: harborConfig.profiles,
    // The scan of the background resumes from disk instead of starting cold on every
    // launch (2026-10-09). A harness (E2E) never persists it.
    delegationScanCacheFile: e2eMode ? null : path.join(harborConfig.paths.cacheDir, 'background-fold-3.json'),
    delegationLinksFile: process.env.HARBOR_DELEGATIONS_FILE || path.join(harborConfig.paths.cacheDir, 'delegation-links.json'),
    // A person's own session names live beside config.json: state, not a cache.
    sessionNamesFile: process.env.HARBOR_SESSION_NAMES_FILE || path.join(path.dirname(resolveConfigFile({ app })), 'session-names.json'),
    // A person's rail pins live beside config.json: state, not a cache.
    railPromotionsFile: process.env.HARBOR_RAIL_PROMOTIONS_FILE || path.join(path.dirname(resolveConfigFile({ app })), 'rail-promotions.json'),
  });
  terminalBridge = createTerminalBridge({
    sidebar: sidebarBridge,
    env: process.env,
    sessionStorePolicy,
    // Sibling of the takeover kill: closePaneTab escalates SIGTERM/SIGKILL onto
    // a pane's captured pid, which is a real process whenever the socket points
    // at the real daemon.
    processKill: guardedKill,
  });

  // The Orch view's team chart (2026-11-02): composed from the bridge's panes
  // and history, the launch records, the daemon's process verbs and the
  // usage providers, on events. Its descriptions are the titler's second call.
  const teamDescriber = createDescriber({
    cacheDir: harborConfig.paths.cacheDir,
    e2eMode,
    onUpdate: () => teamProvider?.scheduleRecompute(),
  });
  teamProvider = createTeamProvider({
    bridge: sidebarBridge,
    cacheDir: harborConfig.paths.cacheDir,
    projectsRoot: harborConfig.paths.projectsDir,
    profiles: harborConfig.profiles,
    usageProvider,
    // plan-usage.js gates its own network reads (HARBOR_E2E, HARBOR_NO_USAGE_FETCH)
    // and still reads local rollouts, so a harness gets real local numbers.
    planUsageProvider,
    listRuns: () => (orchListRuns ? orchListRuns() : Promise.resolve([])),
    projectLabelForCwd,
    describer: teamDescriber,
  });

  sidebarBridge.emitter.on('update', broadcastSidebarUpdate);
  sidebarBridge.emitter.on('history-refreshed', scheduleTitler);
  sidebarBridge.emitter.on('error', (error) => {
    console.error('sidebar error', error);
    lifecycle.note('sidebar-error', { error: errorText(error) });
  });
  // The index worker's own warnings (a cache write that lost a race) land in
  // the same durable log; the worker's console is stderr, which is the void.
  historyProvider.on('log', (line) => {
    console.warn(line);
    lifecycle.note('history-index', { message: String(line).slice(0, 500) });
  });

  // A codex/cursor pane just got its real session id. Two windows can be
  // showing that pane under a provisional key: the fresh-launch one
  // (pane:<id>) and one opened from the rail's anonymous live row
  // (live:<id>). Both upgrade in place, exactly like a claude session whose
  // transcript materialized, so the conversation renders where the terminal
  // fallback used to sit.
  sidebarBridge.emitter.on('provider-session-linked', link => {
    require('./providers/provider-link-events.js').publishProviderLink(link, paneLinks, sendToRenderer);
    if (link.provider === 'gemini') noteStatuses([link.sessionId]);
  });
  sidebarBridge.emitter.on('provider-session-restored', link => {
    require('./providers/provider-link-events.js').restoreProviderLink(link, paneLinks, sendToRenderer);
  });

  // Conversation-surface plumbing: transcript tailing, the command-bar send
  // engine, and the provisional session<->pane link registry.
  transcriptProvider = createTranscriptProvider({
    messageLocation: (id, hit) => sidebarBridge.messageLocation(id, hit),
    geminiModelsFile: path.join(harborConfig.paths.cacheDir, 'gemini-models.json'),
    turnCards: () => normalizePreferences(harborConfig.preferences).turnCards,
    getSessionMeta: (id) => sidebarBridge.getSessionMeta(id),
    codexPaneSince: (id) => sidebarBridge.codexPaneSince(id),
    geminiPaneStatus: (id) => sidebarBridge.geminiPaneStatus(id),
    contextCacheDir: contextDir,
    // Slow and failed transcript opens, with the step that took the time: the
    // evidence for the next window stuck on "No transcript yet".
    onOpenTiming: ({ sessionId, ok, ms, reason, steps }) => appendPerfLine({
      kind: 'transcript-open', ms, at: new Date().toISOString(), context: { sessionId, ok, reason, ...steps },
    }),
  });
  transcriptProvider.emitter.on('update', (payload) => {
    sendToRenderer('transcript:update', payload);
    codexWindowStatus(payload.sessionId, { working: Boolean(payload.header?.working) });
  });
  transcriptProvider.emitter.on('error', (error) => console.warn('transcript error:', error.message));
  paneLinks = createLinkRegistry();
  paneLinks.emitter.on('update', () => {
    sendToRenderer('links:update', paneLinks.all());
  });
  const sendClient = createControlClient({ env: process.env, sessionStorePolicy });
  sessionSend = createSessionSend({
    liveSessions,
    claudeLine: require('./claude-line/client.cjs').createClaudeLine({
      enabled: () => !normalizePreferences(harborConfig.preferences).claudeTerminalInput,
    }),
    // Shared with the phone server's send engine (server/compose.js).
    ...require('./session-daemon/send-reads.js').daemonSendReads(sendClient),
    terminalBridge,
    launchActions: gateLaunchActions(launchActions, sessionOperationGate),
    getSessionMeta: (id) => sidebarBridge.getSessionMeta(id),
    isReadOnly: (id, paneId) => sidebarBridge.isDelegated(id) || Boolean(paneId && sidebarBridge.isDelegatedPane(paneId)),
    resolveTranscriptPath: (id) => askTranscript.resolve(id),
    recheckProviderTitle: paneId => sidebarBridge.recheckProviderTitle(paneId),
    links: paneLinks,
    projectLabelForCwd,
    setXClipboardImage: (imagePath) => platform.clipboardImage(imagePath),
  });
  const screenPolicy = resolveLaunchPolicy({
    userDataPath: app.getPath('userData'), defaultUserDataPath: path.join(app.getPath('appData'), app.getName()),
  });
  screenControl = require('./screen/desktop.cjs').desktopScreen({
    allowed: !e2eMode && screenPolicy.allowed && !screenPolicy.optIn,
    sender: sessionSend, sidebar: sidebarBridge, readOnly: subSessionReadOnly, last: () => previousWindow(),
    notify: () => sendToRenderer('screen:changed', {}),
  }).catch(() => null);
  sideQuestion = require('./side-question.js').createSideQuestion({ sessionSend });
  sessionSend.emitter.on('status', (payload) => {
    sendToRenderer('send:status', payload);
  });
  controlIntents.bind({
    allowed: () => ({ enabled: harborConfig?.control?.enabled === true, typing: harborConfig?.control?.allowTyping === true }),
    profiles: () => harborConfig?.profiles || [],
    newSessionOptions: () => (harborConfig ? newSessionOptions(harborConfig) : null),
    launchNewSession,
    listPanes: async () => { const res = await sendClient.snapshot(); return (res?.snapshot || res || {}).panes || []; },
    isDelegated: async (id) => !(await sidebarBridge.sure({ sessionId: id })) || sidebarBridge.isDelegated(id),
    send: (payload) => sessionSend.send(payload),
    log: (message) => lifecycle.note('control-intent', { message }),
  });
  const takeoverOwner = createTakeoverOwner({
    isReadOnly: id => sidebarBridge.isDelegated(id),
    ownerProbe: sessionOwnerProbe,
    platform: {
      killProcess: (pid, signal) => platform.killProcess(pid, signal),
    },
    processKill: guardedKill,
    assertSignalsAllowed: () => {
      if (!signalPolicy.allowed) throw new Error(signalPolicy.reason);
    },
    sleep: () => new Promise((resolve) => setTimeout(resolve, 150)),
  });
  takeoverHandler = createTakeoverHandler({
    operationGate: sessionOperationGate,
    takeoverOwner,
    paneIdSet: () => sessionSend.paneIdSet(),
    getSessionMeta: (id) => sidebarBridge.getSessionMeta(id),
    resumeSession: (args) => launchActions.resumeSession(args),
    findFreshPane: (args) => sessionSend.findFreshPane(args),
    setPaneLink: (id, pane) => paneLinks.set(id, pane),
    requestFocusPane: (pane) => terminalBridge.requestFocusPane(pane),
    waitForResumedClaudeReady: (paneId, workspaceId) => (
      sessionSend.waitForResumedClaudeReady(paneId, workspaceId)
    ),
    emitStatus: (payload) => {
      sessionSend?.logStatus?.(payload);
      sendToRenderer('send:status', payload);
    },
    emitLaunched: (payload) => sendToRenderer('session:launched', payload),
  });

  // Workflow-run visibility: the strip and inspector in each session window
  // read run state straight from the files next to the transcript.
  const workflowRuns = createWorkflowRuns({
    getSessionMeta: (id) => sidebarBridge.getSessionMeta(id),
    findTranscript: findProviderTranscript,
  });
  ipcMain.handle('session:workflow-runs', (_event, { sessionId } = {}) => (
    workflowRuns.runsForSession(sessionId)
  ));

  // Artifacts view plumbing: transcript-driven discovery of agent-produced
  // files, served to the renderer ONLY through the allowlisted scheme.
  const artifactsProvider = createArtifactsProvider({
    getSessionLabel: (id) => sidebarBridge.getSessionLabel(id),
    codexLogs: () => sidebarBridge.codexLogs() ?? null,
    geminiLogs: () => sidebarBridge.geminiLogs() ?? null,
    roots: [harborConfig.paths.projectsDir],
    cacheFile: path.join(harborConfig.paths.cacheDir, 'artifacts-index.json'),
  });
  // Grid previews: HTML artifacts render in a short-lived OFFSCREEN window
  // (loaded through the same allowlisted scheme as the viewer, with the same
  // no-navigation posture) and get captured; PDFs and videos convert via
  // poppler/ffmpeg inside the thumbs provider.
  const captureHtmlThumb = async (filePath) => {
    const sourceUrl = artifactUrl(filePath, ARTIFACT_SCHEME);
    const win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    try {
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event) => event.preventDefault());
      await win.loadURL(sourceUrl);
      // Charts and fonts paint a beat after load; capture the settled page.
      await new Promise((resolve) => setTimeout(resolve, 900));
      const image = await win.webContents.capturePage();
      return image.resize({ width: 480 }).toPNG();
    } finally {
      win.destroy();
    }
  };
  const artifactThumbs = createArtifactThumbs({ captureHtml: captureHtmlThumb });
  ipcMain.handle('artifacts:thumb', async (_event, { path: target, mtimeMs, kind } = {}) => {
    // Generators only ever run on indexed artifacts, never an arbitrary path.
    if (!artifactsProvider.isServable(target)) return { ok: false, thumbPath: null };
    const thumbPath = await artifactThumbs.thumbFor({ path: target, mtimeMs, kind });
    return { ok: true, thumbPath };
  });
  const panel = require('./panel.js').createPanel({
    shell, artifacts: artifactsProvider, meta: (id) => sidebarBridge.getSessionMeta(id),
    changes: (args) => transcriptProvider.changes(args),
    made: transcriptProvider.made,
    thumbnail: async (file) => {
      const { imageStore } = require('./providers/image-store.js');
      // Ask the OS for a small image. Only its content id crosses IPC.
      const image = await nativeImage.createThumbnailFromPath(file, { width: 192, height: 120 });
      if (image.isEmpty()) return null;
      return imageStore.put('image/png', image.toPNG().toString('base64')).id;
    },
  });
  ipcMain.handle('panel:read', (event, args) => {
    if (args?.action === 'picture') return transcriptProvider.restoreImage(args.sessionId, args.id);
    if (args?.action === 'preview') return preview.handle(event.sender, args).catch(() => ({ ok: false }));
    return panel.read(args);
  });
  panel.watch((update) => sendToRenderer('panel:changed', update))
    .then((close) => app.once('before-quit', close))
    .catch((error) => console.warn('Panel watch failed', error.message));
  const ARTIFACT_MIME = {
    html: 'text/html', htm: 'text/html', png: 'image/png', jpg: 'image/jpeg',
    jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', css: 'text/css',
    js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
    csv: 'text/csv', ico: 'image/x-icon', avif: 'image/avif', ttf: 'font/ttf', otf: 'font/otf',
    wasm: 'application/wasm', map: 'application/json', mp3: 'audio/mpeg', wav: 'audio/wav',
    txt: 'text/plain', woff: 'font/woff', woff2: 'font/woff2',
  };
  const serveArtifact = async (request, guest = false) => {
    try {
      const url = new URL(request.url);
      // One shared rule with the renderer that built this URL. Decoding it
      // here as decodeURIComponent(url.pathname) assumed a POSIX path: it
      // produced '.' for every Windows request, which the allowlist then
      // refused, so the whole Files view served nothing but 403s.
      const requested = filePathFromUrlPath(url.pathname);
      if (!requested) return new Response('not found', { status: 404 });
      const filePath = path.resolve(requested);
      // Indexed artifacts (and their sibling assets), plus the generated
      // thumbnail cache; everything else is refused.
      const isThumb = filePath.startsWith(`${artifactThumbs.cacheDir}${path.sep}`);
      const preview = url.hostname.startsWith('panel-');
      if (guest && !preview) return new Response('forbidden', { status: 403 });
      if (!preview && !isThumb && !artifactsProvider.isServable(filePath)) return new Response('forbidden', { status: 403 });
      // `fs` in this file is node:fs/promises, so there is no `fs.promises`.
      // Written as fs.promises.realpath this threw a TypeError on EVERY request,
      // the catch below turned it into a 404, and the whole artifact scheme went
      // dark: images, HTML and PDFs all stopped rendering, thumbnails included.
      // The symlink check itself is correct and stays; only the call was wrong.
      let resolvedPath = filePath;
      try { resolvedPath = await fs.realpath(filePath); } catch { return new Response('not found', { status: 404 }); }
      if (preview ? !panel.serves(url.hostname, resolvedPath, filePath)
        : !isThumb && resolvedPath !== path.resolve(filePath) && !artifactsProvider.isServable(resolvedPath)) {
        return new Response('forbidden', { status: 403 });
      }
      const stat = await fs.stat(resolvedPath);
      if (!stat.isFile()) return new Response('not a file', { status: 404 });
      const mime = ARTIFACT_MIME[path.extname(resolvedPath).slice(1).toLowerCase()] || 'application/octet-stream';
      // CORS open on purpose: only allowlisted files are ever served, and an
      // open header lets the app (and harness assertions) fetch them.
      const baseHeaders = {
        'content-type': mime,
        'accept-ranges': 'bytes',
        ...(guest ? { 'cache-control': 'no-store' } : { 'access-control-allow-origin': '*' }),
      };
      // Range support: the PDF viewer and <video> both seek. Serve the exact
      // slice from disk instead of buffering the file per request.
      const rangeHeader = request.headers.get('range');
      const rangeMatch = rangeHeader ? rangeHeader.match(/^bytes=(\d*)-(\d*)$/) : null;
      if (rangeMatch && (rangeMatch[1] || rangeMatch[2])) {
        const start = rangeMatch[1] ? Number(rangeMatch[1]) : Math.max(0, stat.size - Number(rangeMatch[2]));
        const end = rangeMatch[1] && rangeMatch[2] ? Math.min(Number(rangeMatch[2]), stat.size - 1) : stat.size - 1;
        if (!Number.isFinite(start) || start > end || start >= stat.size) {
          return new Response('bad range', { status: 416, headers: { 'content-range': `bytes */${stat.size}` } });
        }
        const length = Math.min(end - start + 1, 32 * 1024 * 1024);
        const handle = await fs.open(resolvedPath, 'r');
        try {
          const buffer = Buffer.alloc(length);
          await handle.read(buffer, 0, length, start);
          return new Response(buffer, {
            status: 206,
            headers: {
              ...baseHeaders,
              'content-range': `bytes ${start}-${start + length - 1}/${stat.size}`,
              'content-length': String(length),
            },
          });
        } finally {
          await handle.close();
        }
      }
      if (stat.size > 128 * 1024 * 1024) return new Response('too large', { status: 413 });
      const data = await fs.readFile(resolvedPath);
      return new Response(data, { headers: baseHeaders });
    } catch {
      return new Response('not found', { status: 404 });
    }
  };
  protocol.handle(ARTIFACT_SCHEME, (request) => serveArtifact(request));
  preview = require('./preview.cjs').createPreview({
    session, shell, panel, serve: serveArtifact, notify: (payload) => sendToRenderer('panel:preview', payload),
  });
  // An artifact's HTML may pull CDN subresources (scripts, styles), which is
  // what opening it in a browser would do; but the artifact FRAME itself must
  // always stay a local artifact document. Blocking http(s) and file subframe
  // documents keeps a link inside an artifact from turning the viewer into a
  // browser or a local-file reader, alongside the standing guards
  // (will-navigate refusal, window-open denial, the HTML iframe sandbox, and
  // the scheme allowlist). The file:// block matters now that the PDF frame
  // is unsandboxed so the Chromium PDF viewer can run in it.
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'file:///*'] },
    (details, callback) => callback({ cancel: details.resourceType === 'subFrame' }),
  );
  // Per-project icons. The set lives in the user's data directory, so it is not
  // repo content and cannot be deleted by work on the repo, which is exactly how
  // it was lost on 2026-07-29: the share pass removed 53 icons named for real
  // projects and the build-time glob had nothing left to resolve.
  const projectIcons = createProjectIconProvider({
    configuredDir: harborConfig.paths.projectIconsDir,
    scheme: ICON_SCHEME,
  });
  protocol.handle(ICON_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      const file = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      // Answers only for a filename the index found in the icons directory, so
      // no renderer string ever composes a served path.
      const filePath = await projectIcons.filePathFor(file);
      if (!filePath) return new Response('forbidden', { status: 403 });
      const data = await fs.readFile(filePath);
      return new Response(data, {
        headers: {
          'content-type': projectIcons.mimeFor(file) || 'application/octet-stream',
          // The URL carries the file's mtime, so a hit is only ever the same
          // bytes; a replaced icon arrives under a new URL.
          'cache-control': 'public, max-age=31536000, immutable',
        },
      });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
  protocol.handle(IMAGE_SCHEME, async (request) => {
    try {
      const { imageStore } = require('./providers/image-store.js');
      const { readLocalImage } = require('./providers/local-images.js');
      const id = new URL(request.url).pathname.replace(/^\/+/, '');
      const hit = imageStore.get(id) || await readLocalImage(id);
      if (!hit) return new Response('not found', { status: 404 });
      return new Response(hit.bytes, {
        headers: {
          'content-type': hit.mediaType,
          // The id is a hash of the bytes, so a hit is only ever the same image.
          'cache-control': hit.fresh ? 'no-store' : 'public, max-age=31536000, immutable',
          // Read back by canvas for Copy image on formats Electron cannot copy.
          'access-control-allow-origin': '*',
        },
      });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
  ipcMain.handle('project-icons:list', () => projectIcons.list());
  ipcMain.handle('project-icons:reveal', async () => {
    await projectIcons.list(); // creates the directory if it does not exist yet
    shell.openPath(projectIcons.dir);
    return { ok: true, dir: projectIcons.dir };
  });
  // Watch, so dropping a PNG in shows up without a restart.
  projectIcons.watch((payload) => sendToRenderer('project-icons:update', payload));
  // A project with no icon of its own gets one generated for it. It asks the
  // SAME provider what already exists, so the generator and the renderer can
  // never disagree about which projects still need one.
  scheduleIconGen({
    env: process.env,
    e2eMode,
    run: () => createIconGenerator({
      iconsDir: projectIcons.dir,
      cacheDir: harborConfig.paths.cacheDir,
      listIcons: () => projectIcons.list(),
      // Claude's sessions, once all of them are known.
      listSessions: () => (sidebarBridge?.settled() ? sidebarBridge.getHistoryRows().filter((row) => row.meta).map((row) => ({ id: row.id, cwd: row.cwd, start: row.meta.start, last: row.lastActive, entrypoint: row.entrypoint })) : []),
      bundledSlugs: bundledIconSlugs(),
    }).run(),
    onResult: (result) => {
      if (result.skipped || !result.generated) return;
      console.log(`harbor icon-gen: generated ${result.generated} project icon(s)`);
      // The folder watcher normally carries this, but a watch is a best-effort
      // feature (it is allowed to fail to a no-op), and an icon generated for a
      // project sitting on screen is exactly when the repaint has to happen.
      projectIcons.invalidate();
      projectIcons.list().then((payload) => sendToRenderer('project-icons:update', payload)).catch(() => {});
    },
  });
  // Tasks. Plain JSON in the user's own config directory, same posture as the
  // project icons above: user data, not repo content, and readable without
  // Harbor running. The store owns atomicity and corrupt-file recovery; the
  // shared reducer owns what every operation MEANS, so main and the renderer
  // cannot disagree about it.
  taskStore = createTaskStore({ configuredFile: harborConfig.paths.tasksFile });
  ipcMain.handle('tasks:read', () => taskStore.read());
  ipcMain.handle('tasks:mutate', (_event, op) => taskStore.mutate(op));
  ipcMain.handle('tasks:reveal', async () => {
    // The file may not exist until the first task is added; showing the folder
    // is still the useful answer, and it is never a dead click.
    shell.showItemInFolder(taskStore.file);
    return { ok: true, file: taskStore.file };
  });
  // An edit made outside Harbor (a script, jq, another agent) repaints the view
  // rather than being silently overwritten by the next mutation.
  taskStore.subscribe((doc) => sendToRenderer('tasks:changed', { doc }));
  noteStore = createNoteStore({ configuredFile: harborConfig.paths.notesFile });
  ipcMain.handle('notes:read', () => noteStore.read());
  ipcMain.handle('notes:mutate', (_event, op) => noteStore.mutate(op));
  noteStore.subscribe((doc) => sendToRenderer('notes:changed', { doc }));
  whiteboardStore = createWhiteboardStore({ configuredDir: harborConfig.paths.boardsDir });
  ipcMain.handle('whiteboard:list', () => whiteboardStore.list());
  ipcMain.handle('whiteboard:read', (_event, payload) => whiteboardStore.read(payload));
  ipcMain.handle('whiteboard:write', (_event, payload) => whiteboardStore.write(payload));
  ipcMain.handle('whiteboard:create', (_event, payload) => whiteboardStore.create(payload));
  ipcMain.handle('whiteboard:rename', (_event, payload) => whiteboardStore.rename(payload));
  ipcMain.handle('whiteboard:delete', (_event, payload) => whiteboardStore.delete(payload));
  // A board written outside Harbor (bin/harbor-board) reaches the open canvas
  // instead of being silently overwritten by its next debounced save (b6 H1).
  whiteboardStore.subscribe((payload) => sendToRenderer('whiteboard:changed', payload));
  ipcMain.handle('artifacts:list', () => artifactsProvider.list());
  // Provider CLI updates. install/restore-config are the only two that change
  // anything on disk, and both are reachable ONLY from a click in the chip.
  ipcMain.handle('cli-updates:get-state', async () => withHarbor(await cliUpdates.state()));
  ipcMain.handle('cli-updates:check', async () => {
    const [state] = await Promise.all([cliUpdates.check(), harborRelease.check()]);
    return withHarbor(state);
  });
  ipcMain.handle('cli-updates:notes', (_event, { provider } = {}) => cliUpdates.releaseNotes(provider));
  ipcMain.handle('cli-updates:install', (_event, { provider, version } = {}) => cliUpdates.install(provider, version));
  ipcMain.handle('cli-updates:dismiss', async (_event, { provider, version } = {}) => {
    if (provider !== 'harbor') return cliUpdates.dismiss(provider, version);
    const answer = await harborRelease.dismiss(version);
    await tellUpdates();
    return answer;
  });
  ipcMain.handle('cli-updates:config-diff', (_event, { provider, snapshotId } = {}) => cliUpdates.configDiff(provider, snapshotId));
  ipcMain.handle('cli-updates:restore-config', (_event, { provider, snapshotId } = {}) => cliUpdates.restoreConfig(provider, snapshotId));
  ipcMain.handle('artifacts:open-external', async (_event, { path: target } = {}) => {
    if (!artifactsProvider.isServable(target)) return { ok: false, reason: 'not an indexed artifact' };
    const error = await shell.openPath(target);
    return error ? { ok: false, reason: error } : { ok: true };
  });
  ipcMain.handle('artifacts:show-in-folder', (_event, { path: target } = {}) => {
    if (!artifactsProvider.isServable(target)) return { ok: false, reason: 'not an indexed artifact' };
    shell.showItemInFolder(target);
    return { ok: true };
  });
  // Warm the index in the background so the first view open lands on the disk
  // cache instead of a cold multi-second corpus scan. Harness runs only scan
  // when they brought their own fabricated roots.
  if (!e2eMode || process.env.HARBOR_ARTIFACTS_ROOTS) {
    const warmTimer = setTimeout(() => { artifactsProvider.list().catch(() => {}); }, 8000);
    warmTimer.unref?.();
  }

  // Capability enumeration for the command-bar menu: resolves each session's
  // profile config home and reads models/plugins/commands fresh.
  const accountsProvider = createAccountsProvider({
    history: { sessionMeta: (id) => sidebarBridge.getSessionMeta(id) },
    profiles: harborConfig.profiles,
    launchedHome: (id) => sidebarBridge?.getLaunchedHome?.(id) ?? null,
  });
  capabilitiesProvider = createCapabilitiesProvider({ accounts: accountsProvider, configFile: resolveConfigFile({ app }), profiles: () => harborConfig.profiles || [] });
  connectionsProvider = createMcpConnections({
    // The session's config home (the same resolution the capability menu
    // uses, with the window's plan as the fallback a brand-new session needs)
    // and its folder (the transcript's, else the live pane's).
    resolveContext: async ({ sessionId, cwd, home } = {}) => {
      const resolved = await accountsProvider.resolveSession(sessionId).catch(() => null);
      const profile = (harborConfig.profiles || []).find((p) => p.id === (resolved?.account || home) && (p.provider || 'claude') === 'claude');
      // The Claude CLI runs in this home, so another provider's is no answer.
      const configHome = ((resolved?.provider || 'claude') === 'claude' && resolved?.home) || profile?.configHome || null;
      let dir = null;
      for (const candidate of [resolved?.meta?.cwd, cwd]) {
        if (typeof candidate !== 'string' || !candidate) continue;
        try { if ((await fs.stat(candidate)).isDirectory()) { dir = candidate; break; } } catch { /* gone */ }
      }
      return { home: configHome, cwd: dir || configHome, account: resolved?.account || profile?.id || null };
    },
    claudeBin: async () => (await resolveClaudeBinary(process.env))?.path || null,
    // A harness may run only a pinned stand-in CLI, never the real one.
    allowRun: () => {
      const policy = resolveLaunchPolicy({ userDataPath: app.getPath('userData'), defaultUserDataPath: path.join(app.getPath('appData'), app.getName()) });
      if (policy.allowed || process.env.HARBOR_CLAUDE_BIN) return { allowed: true };
      return { allowed: false, reason: 'refusing to run the real Claude CLI from an isolated Harbor profile (pin HARBOR_CLAUDE_BIN to a stand-in)' };
    },
    openExternal: (url) => openExternalLink(url),
    sendCommand: async ({ sessionId, pane, text }) => {
      if (!(await sidebarBridge.sure({ sessionId, pane })) || sidebarBridge.isDelegated(sessionId)) return { ok: false, reason: 'Delegated agents are read-only.' };
      return sessionSend.send({ sessionId, pane, text, provider: 'claude' });
    },
    transcriptPathFor: (sessionId) => askTranscript.resolve(sessionId),
    onUpdate: (job) => sendToRenderer('connections:update', job),
  });
  geminiConnections = createGeminiConnections({
    resolveContext: async ({ sessionId, cwd, home } = {}) => {
      const resolved = await accountsProvider.resolveSession(sessionId, { provider: 'gemini', profileId: home }).catch(() => null);
      let dir = null;
      for (const candidate of [resolved?.meta?.cwd, cwd]) {
        if (!dir && typeof candidate === 'string' && candidate && await fs.stat(candidate).then((info) => info.isDirectory(), () => false)) dir = candidate;
      }
      return geminiServerContext({ accountRoot: geminiAccountRoot(resolved?.home), cwd: dir });
    },
    holdPrompt: async (at, work, options) => {
      if (!(await sidebarBridge.sure({ sessionId: at.sessionId, pane: { paneId: at.paneId } })) || sidebarBridge.isDelegated(at.sessionId)) return { ok: false, reason: 'Delegated agents are read-only' };
      return sessionSend.holdPrompt(at, work, options);
    },
    run: async (ctx, args) => {
      const policy = resolveLaunchPolicy({ userDataPath: app.getPath('userData'), defaultUserDataPath: path.join(app.getPath('appData'), app.getName()) });
      if (!policy.allowed && !process.env.HARBOR_AGY_BIN) return { ok: false, reason: 'refusing to run the real Gemini CLI from an isolated Harbor profile' };
      const cli = await resolveGeminiConfig({ configuredBin: harborConfig.providers?.gemini?.bin });
      return cli?.bin ? runAgyCommand({ bin: cli.bin, account: ctx.account, args }) : { ok: false, reason: 'the Gemini CLI was not found on this machine' };
    },
  });

  // Notification driver (R8): Electron supplies the native implementation. Off
  // until the user turns it on (preferences.notifications), and never from a harness.
  const notificationsOn = () => !e2eMode && normalizePreferences(harborConfig.preferences).notifications;
  mutedSessions = createMutedSessions({ file: path.join(path.dirname(resolveConfigFile({ app })), 'muted-sessions.json') });
  // Only the user's own click on a notification comes here: Harbor never brings
  // its window forward by itself.
  const revealPane = (paneId) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    const { sessionId } = sidebarBridge.notificationState(paneId);
    if (sessionId) sendToRenderer('session:reveal', { sessionId });
  };
  notifier = createNotifier({
    hideContents: () => normalizePreferences(harborConfig.preferences).hideContents !== 'off',
    isSuppressed: (paneId) => !notificationsOn() || mutedSessions.has(sidebarBridge.notificationState(paneId).sessionId),
    getPaneState: (paneId) => sidebarBridge.notificationState(paneId),
    getFocusedPaneId: () => terminalBridge?.getState().controlledPaneId ?? null,
    isWindowFocused: () => mainWindow?.isFocused() ?? false,
    getWorkspaceLabel: (workspaceId) => terminalBridge?.getState().workspaces
      ?.find((w) => w.workspace_id === workspaceId)?.label || '',
    setBadgeCount: setAppBadgeCount,
    notify: (title, body, { paneId }) => platform.notify(title, body, { onClick: () => revealPane(paneId) }),
  });
  // Read the append before an idle event can claim completion. The history
  // watcher is debounced and can otherwise arrive after the toast window.
  // Only a completion needs the fresh background verdict. Tool-transition
  // chatter must not scan the entire delegation corpus on every status.
  const enqueueNotification = createStatusQueue({
    scanFor: (data) => (notificationsOn() && (data.agent_status === 'idle' || data.agent_status === 'done')
      ? sidebarBridge.refreshDelegations() : null),
    deliver: (event) => (event.snapshot ? notifier.seedFromSnapshot(event.snapshot) : notifier.onAgentStatusChanged(event)),
  });
  // Observe each turn before the potentially asynchronous notification scan.
  // The daemon, the direct line, and the transcript all feed this one place.
  const notifierQueue = (event) => {
    const data = event?.data;
    if (data?.pane_id && data.agent_status) screenControl?.then(s => s?.status?.(data.pane_id, data.agent_status));
    enqueueNotification(event);
  };
  codexWindowStatus = createWindowStatus(notifierQueue);
  sidebarBridge.emitter.on('pane-agent-status', (event) => {
    // agent_status 'unknown' means no foreground agent owns the pane: the CLI
    // exited or crashed back to the shell. A provisional session link kept
    // through that would route the next send into bash (live-caught
    // 2026-07-22), so the link dies with the agent.
    const data = event?.data || {};
    if (data.agent_status === 'unknown' && data.pane_id) paneLinks?.dropPane(data.pane_id);
    notifierQueue(event);
  });
  sidebarBridge.emitter.on('pane-closed', ({ paneId, sessionId }) => paneLinks?.ended(paneId, sessionId));
  sidebarBridge.emitter.on('update', () => notifier.onBackgroundChanged());
  sidebarBridge.emitter.on('panes-changed', () => notifier.onBackgroundChanged());

  // ONE status feed. The sidebar bridge's bootstrap subscription is reconnected
  // by the bridge and hands pane.agent_status_changed to onPaneAgentStatus ->
  // 'pane-agent-status' -> the notifier. A second subscription per live-pane set
  // used to feed the same door, rebuilt unseeded on each pane-set change, so it
  // replayed every pane's events into the bridge and would deliver each status
  // twice. The notifier is seeded from the snapshot the bridge's subscription
  // was seeded with, at boot and on every reconnect, through the same queue: an
  // idle from before the reconnect that is still waiting on its scan would
  // otherwise land after the seed and be announced for a pane that is working.
  sidebarBridge.emitter.on('daemon-snapshot', (snapshot) => notifierQueue({ snapshot }));

  terminalBridge.emitter.on('update', broadcastTerminalUpdate);
  terminalBridge.emitter.on('frame', (payload) => sendToRenderer('terminal:frame', payload));
  terminalBridge.emitter.on('backfill', (payload) => sendToRenderer('terminal:backfill', payload));
  terminalBridge.emitter.on('reset', (payload) => sendToRenderer('terminal:reset', payload));
  terminalBridge.emitter.on('control-state', (payload) => sendToRenderer('terminal:control-state', payload));
  terminalBridge.emitter.on('error', (error) => console.error('terminal error', error));
  terminalBridge.emitter.on('connection-lost', () => {
    daemonBanner = { error: 'connection_lost: the session daemon went away; reconnecting...' };
    broadcastDaemonBanner();
  });
  terminalBridge.emitter.on('connection-restored', () => {
    daemonBanner = 'ok';
    broadcastDaemonBanner();
  });

  // Nobody reads the meters while the window is hidden (usage.js HIDDEN_STALE_AFTER_MS).
  const windowInSight = () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized());
  usageProvider.setActivity(() => ({ visible: windowInSight() }));
  usageTimer = setInterval(broadcastUsageUpdate, 60_000);

  // The commit meter (2026-09-04): the number Windows enforces, sampled every
  // 30s from Electron's own memory info (no spawn), pushed to the rail, and
  // toasted ONCE per crossing of 85%. Harnesses get the meter but no toast.
  // Processor and RAM come with it every 3 s while the window is in sight, and
  // only when a figure on screen would change.
  systemMemory = createSystemMemoryProvider({
    load: createLoadReader(),
    watched: windowInSight,
    readSpace: async () => {
      const profile = os.homedir();
      const stats = await fs.statfs(profile);
      return { drive: path.parse(profile).root.replace(/\\$/, ''), freeGB: stats.bavail * stats.bsize / 1024 ** 3 };
    },
    notify: e2eMode ? null : (title, body) => platform.notify(title, body),
    log: (line) => { console.warn(line); lifecycle.note('system-memory', { message: line }); },
  });
  hiddenPrograms = createHiddenPrograms({ kill: guardedKill, own: resolveOwnBrowsers(profile), log: (message) => lifecycle.note('hidden-programs', { message }) });
  systemMemory.subscribe((sample) => sendToRenderer('system-memory:update', sample));
  systemMemory.start();

  // THE HOOK LANE FOR QUESTIONS (2026-09-05). bin/harbor-ask-hook hands each
  // AskUserQuestion here as JSON; the inbox claims the ones whose session this
  // Harbor is showing (the sidebar bridge's live panes are the truth), the
  // window renders a real form, and the answer travels back through the hook
  // as the tool's own input. Under E2E, HARBOR_E2E_ASK_OWN_ALL=1 claims every
  // request so a drive can seed one without a daemon.
  askInbox = createAskInbox({
    sidebar: sidebarBridge,
    env: process.env,
    openExternal: (url) => shell.openExternal(url),
    ownsSession: (sessionId) => {
      if (e2eMode && process.env.HARBOR_E2E_ASK_OWN_ALL === '1') return { paneId: null, workspaceId: null };
      const model = sidebarBridge?.getState?.()?.model;
      const livePanes = new Set();
      for (const project of model?.projects || []) {
        for (const session of project.sessions || []) {
          if (session.isLive && session.paneId) livePanes.add(session.paneId);
          if (session.id !== sessionId) continue;
          // An orchestration worker opens read-only, so a question it asked
          // would be claimed and then hidden; leave workers to the CLI's own
          // dialog (and the driver that watches their panes), as before.
          if (subSessionReadOnly(session)) return null;
          if (session.isLive && session.paneId) return { paneId: session.paneId, workspaceId: session.workspaceId || null };
        }
      }
      // A window still under its provisional key (pane:<id>) while the model
      // learns the real session id: the launch registry already pairs the
      // real id with its pane, so a first-turn question is still Harbor's,
      // but ONLY while that pane is live in the model. A link outlives its
      // pane by up to fifteen minutes, and the same session id can be resumed
      // outside Harbor in that window; claiming it there would suppress the
      // CLI's own dialog with no Harbor pane behind it (review round 2).
      const link = paneLinks?.get?.(sessionId);
      if (link?.paneId && livePanes.has(link.paneId)) return { paneId: link.paneId, workspaceId: link.workspaceId || null };
      return null;
    },
    awaitsLink: () => sidebarBridge?.awaitsGeminiLink?.() ?? false,
    log: (line) => { console.warn(line); lifecycle.note('ask-inbox', { message: String(line).slice(0, 300) }); },
  });
  askInbox.emitter.on('changed', (list) => sendToRenderer('ask:changed', list));
  askInbox.emitter.on('changed', (list) => notifier.onAsksChanged(list));
  askInbox.start();

  // Mid-session wedge detection (live-caught 2026-07-21): a wedged daemon
  // keeps its established connections open, so connection-lost never fires
  // and the running app dies silently until the next user action times out.
  // Active probe instead: on two consecutive ping failures, recover the
  // daemon IN PLACE through `harbor-sessiond recover` (wedge-recovery.js owns
  // the policy). No app relaunch (2026-08-30): every recovery lane now ends
  // with the wedged process DEAD, so the bridges' close-triggered reconnect
  // fires and rebuilds observers; the old relaunch existed only because a
  // wedge's connections never closed. `daemon:retry` keeps its relaunch as
  // the manual last resort.
  // Disabled for harnesses: they own their daemon and their app lifetime.
  if (!e2eMode && process.env.HARBOR_NO_DAEMON_START !== '1') {
    daemonWatchdog = createDaemonWatchdog({
      // 30 s, like daemon-watch: a busy daemon answers late, only a wedged one
      // never answers (2026-10-14).
      ping: () => pingDaemonOnce({ env: process.env, sessionStorePolicy, requestTimeoutMs: 30_000 }),
      onWedge: createWedgeRecovery({
        connectDaemon,
        setBanner: (banner) => { daemonBanner = banner; broadcastDaemonBanner(); },
        reconnectNow: () => terminalBridge?.reconnectNow?.(),
        log: (msg) => console.warn(msg),
      }),
      log: (msg) => console.warn(msg),
    });
    daemonWatchdog.start();
  }

  const attachments = require('../renderer/stage/command-bar-attachments.cjs');
  sendLater = require('./send-later.js').createLater({
    file: path.join(path.dirname(resolveConfigFile({ app })), 'scheduled-messages.json'),
    emit: (value) => sendToRenderer('later:changed', value),
    deliver: async (item) => {
      const { sessionId } = item;
      if (!(await sidebarBridge.sure({ sessionId }))) throw Error(STILL_READING);
      const row = sidebarBridge.getState().model.projects.flatMap((group) => group.sessions).find((session) => session.id === sessionId);
      if (!row || subSessionReadOnly(row) || sidebarBridge.isDelegated(sessionId) || row.outside?.status === 'working') {
        throw Error('Open the session and check it before sending.');
      }
      if (item.home && row.home && row.home !== item.home) throw Error('This session changed plans. Check it before sending.');
      return sessionSend.send({
        sessionId, provider: row.provider || item.provider, detectedHome: row.home || item.home,
        pane: row.paneId ? { paneId: row.paneId, workspaceId: row.workspaceId } : null,
        text: attachments.composeOutgoingText(item.text, item.attachments),
        images: attachments.imageAttachmentPaths(item.attachments),
      });
    },
  });
  registerIpc();
  // Startup phases land on the window-created lifecycle line, so a slow
  // launch names its own slow step (2026-10-09: launches had grown from
  // seconds to over a minute with nothing recording where it went).
  const bridgesStarted = Date.now();
  const bootPhases = { beforeBridgesMs: Math.round(process.uptime() * 1000) };
  await Promise.all([
    sidebarBridge.start().finally(() => {
      bootPhases.sidebarMs = Date.now() - bridgesStarted;
      liveSessions.start().catch((error) => console.warn(`live sessions: ${error.message}`));
      geminiWaits.start().catch((error) => console.warn(`gemini waits: ${error.message}`));
    }),
    terminalBridge.start().finally(() => { bootPhases.terminalMs = Date.now() - bridgesStarted; }),
  ]);
  // Hold EVERY driven pane at a size Claude's dialogs fit in, not just the ones
  // a window happens to be open on. Live-caught 2026-07-28: sizing ran only
  // from the question card's poll, so two of Pat's twelve panes stayed at
  // 23x54 and the first dialog either of them drew would have clipped exactly
  // as before. Serialized and idempotent; a pane with the ">_" view open is
  // left at the size that xterm fitted.
  if (!e2eMode) terminalBridge.startPaneSizeSweep();
  broadcastSidebarUpdate(sidebarBridge.getState());
  broadcastTerminalUpdate(terminalBridge.getState());
  powerMonitor.on('suspend', () => sendLater.suspend());
  powerMonitor.on('resume', () => sendLater.resume());
  await sendLater.start();
  createWindow();
  lifecycle.note('window-created', {
    daemon: daemonBanner === 'ok' ? 'ok' : (daemonBanner?.error || 'unknown'),
    historyRows: sidebarBridge.getState().historyCount,
    sinceBootMs: Math.round(process.uptime() * 1000),
    phases: { ...bootPhases, ...sidebarBridge.startTimings?.() },
  });
  watchDistForUpdates();
  scheduleTitler();
  teamProvider?.start().catch((error) => lifecycle.note('team-error', { error: errorText(error) }));

  // Cold-start chord (R10): when Ctrl/Alt+Copilot LAUNCHES the app (no prior
  // instance to forward to), our own argv carries the intent; act on it now.
  if (!e2eMode && secondInstancePayload?.action === 'new-session') {
    runNewSessionIntent({
      account: configuredProfileId(secondInstancePayload.home),
      cwd: secondInstancePayload.cwd,
    });
  }
  if (pendingNewSessionIntent) {
    runNewSessionIntent(pendingNewSessionIntent);
    pendingNewSessionIntent = null;
  }
}).catch((error) => {
  console.error('app startup failed', error);
  lifecycle.note('startup-failed', { error: errorText(error) });
  app.exit(1);
});

app.on('will-quit', (event) => {
  if (wayOut.hasLeft() || !sidebarBridge) return;
  event.preventDefault();
  wayOut.leave();
});

function shutdownApp() {
  shuttingDown = true;
  clearInterval(usageTimer);
  systemMemory?.stop();
  hiddenPrograms?.close();
  askInbox?.stop();
  daemonWatchdog?.stop();
  notifier?.destroy();
  if (orchWatcher) {
    orchWatcher();
    orchWatcher = null;
  }
  for (const close of orchSummaryWatchers) close();
  orchSummaryWatchers = [];
  clearTimeout(orchSummaryExpiryTimer);
  orchSummaryExpiryTimer = null;
  taskStore?.close();
  noteStore?.close();
  whiteboardStore?.close();
  teamProvider?.close();
  // The terminals and the transcripts last: a message on its way is still being typed into
  // the one and looked for in the other.
  wayOut.closeDown().then(() => {
    liveSessions?.close();
    geminiWaits?.close();
    transcriptProvider?.closeAll();
    terminalBridge?.close();
  });
}

app.on('before-quit', () => {
  shuttingDown = true;
  lifecycle.note('before-quit', {});
  screenControl?.then(control => control?.close());
});

app.on('window-all-closed', () => {
  lifecycle.note('window-all-closed', { quits: platform.shouldQuitOnWindowAllClosed() });
  shutdownApp();
  if (platform.shouldQuitOnWindowAllClosed()) app.quit();
});
