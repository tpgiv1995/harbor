'use strict';
const { subSessionReadOnly } = require('../shared/sub-sessions.cjs');
const { normalizePreferences } = require('../shared/preferences.cjs');

const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createRailRest } = require('./rail-rest.js');
const { createRouter } = require('../main/rpc/router.js');
const { METHOD_CHANNELS } = require('../main/rpc/channels.js');
const { createConfigStore, resolveConfigFile } = require('../main/config/store.js');
const { STILL_READING, createSidebarBridge } = require('../main/sidebar-bridge.js');
const { createLiveSessions } = require('../main/providers/live-sessions.js');
const { createGeminiWaits } = require('../main/providers/gemini-waits.js');
const { createTerminalBridge } = require('../main/terminal-bridge.js');
const { createControlClient, pingDaemonOnce, resolveSessionBackend } = require('../main/session-daemon/factory.js');
const { daemonSendReads } = require('../main/session-daemon/send-reads.js');
const { createLaunchActions } = require('../main/actions/launch.js');
const { createPlanChange } = require('../main/actions/change-plan.js');
const { createSessionOperationGate, gateLaunchActions, createSessionOwnerProbe, createTakeoverOwner, createTakeoverHandler, startResumeFollowup } = require('../main/actions/takeover.js');
const { createPlatform } = require('../main/platform/index.js');
const { createVoiceRealtime } = require('../main/voice-realtime.js');
const { createWhisperTranscriber } = require('../main/whisper-transcription.js');
const { resolveContextDir, resolveSignalPolicy, resolveLaunchPolicy, resolveSessionStorePolicy, createSignalGuard, createInjectableExecFile } = require('../main/isolation.js');
const { defaultUserDataDir } = require('../shared/tasks-file.cjs');
const { projectLabelForCwd: sharedProjectLabelForCwd } = require('../shared/project-label.cjs');
const { createTranscriptProvider, findProviderTranscript } = require('../main/providers/transcript.js');
const { createAskTranscriptResolver } = require('../main/ask-transcript-path.js');
const { createPendingAskReader } = require('../main/providers/pending-ask.js');
const { createAskInbox } = require('../main/providers/ask-inbox.js');
const { createSessionSend, createLinkRegistry } = require('../main/session-send.js');
const { createHistoryProvider } = require('../main/providers/history.js');
const { createUsageProvider } = require('../main/providers/usage.js');
const { createPlanUsageProvider } = require('../main/providers/plan-usage.js');
const { createCodexUsage } = require('../main/providers/codex-usage.js');
const { createSystemMemoryProvider } = require('../main/providers/system-memory.js');
const { createAccountsProvider, readAccountEmails } = require('../main/providers/accounts.js');
const { createCapabilitiesProvider, newSessionOptions } = require('../main/providers/capabilities.js');
const planModels = require('../main/providers/plan-models.js');
const { createWorkflowRuns } = require('../main/providers/workflow-runs.js');
const { createArtifactsProvider } = require('../main/providers/artifacts.js');
const { createArtifactThumbs } = require('../main/providers/artifact-thumbs.js');
const { createProjectIconProvider } = require('../main/providers/project-icons.js');
const { createTaskStore } = require('../main/providers/tasks.js');
const { createNoteStore } = require('../main/providers/notes.js');
const { createWhiteboardStore } = require('../main/providers/whiteboard.js');
const { startSessionDaemon } = require('../main/lifecycle.js');
const { createAppShim } = require('./app-shim.js');
const { createArtifactHandler } = require('./http/artifacts.js');
const { createIconHandler } = require('./http/icons.js');
const { createTranscriptImageHandler } = require('./http/transcript-images.js');
const { createStaticHandler } = require('./http/static.js');
const { crossOriginRequestAllowed, setAssetSecurityHeaders, refuseCrossOrigin } = require('./http/request-guard.js');
const { createWebSocketTransport, createSelfOriginHostsCache } = require('./transport/ws.js');
const { createClientResources } = require('./client-resources.js');
const { ensureServerToken } = require('./transport/auth.js');
const { createTailnetAuthorizer, resolveAllowedLogins } = require('./transport/tailnet-identity.js');
const { createImageUploader } = require('./upload.js');
const { projectRail, createContextReader } = require('./phone-rail.js');
const { createLinkWatchdog, createLoopLagMonitor } = require('./link-watchdog.js');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

// Tailscale hands every node an address in the CGNAT range 100.64.0.0/10, which
// is the range this server is allowed to bind because reaching it requires
// already being on the tailnet. It used to be a LITERAL '100.x.y.z' in the
// allow-set: the publish-time scrub rewrote a real address, and since the check
// is exact-membership the entry could then never match any address at all, so
// the documented direct-tailnet bind was refused for everyone (including the
// author) with a message naming an impossible string. A range test is both the
// correct check and immune to the scrub, because there is no address in it to
// anonymize.
function isTailscaleCgnat(host) {
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(host));
  if (!octets) return false;
  const parts = octets.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return false;
  // 100.64.0.0/10 is 100.64.x.x through 100.127.x.x inclusive.
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function assertSafeBind(host) {
  if (!LOOPBACK_HOSTS.has(host) && !isTailscaleCgnat(host)) {
    throw new Error(`harbor-server: refusing unsafe bind address '${host}'; use localhost or a Tailscale address in 100.64.0.0/10`);
  }
  return host;
}

// The Origin allowlist in transport/ws.js is built mostly from the live bound
// socket, but that alone misses `setup/mobile.md`'s recommended phone setup:
// keep the loopback bind and put `tailscale serve --https=443` in front of
// it, which terminates HTTPS at the tailnet's MagicDNS name and proxies to
// loopback. A phone reaching the PWA that way opens its WebSocket from
// its MagicDNS name on port 443 (`https://your-machine.your-tailnet.ts.net`,
// say), neither of which is what
// this process itself is bound to, so the bind-derived check alone would
// refuse that exact documented flow and break the phone.
//
// Discovered the same way `resolveAllowedLogins` (transport/tailnet-identity.js)
// discovers the node's own login: `tailscale status --json` is the one place
// this codebase already trusts the CLI's self-report, so this reuses that
// shape rather than inventing a second way to ask. A missing `tailscale`
// binary, a `tailscale down` node, or a malformed reply all degrade to null
// rather than throwing; that only means the Serve/MagicDNS origin is not
// allowed, while loopback and a direct tailnet-IP bind keep working exactly
// as before, because they never depended on this.
async function resolveSelfMagicDnsName({ env = process.env, execFileImpl = execFile } = {}) {
  return new Promise((resolve) => {
    execFileImpl('tailscale', ['status', '--json'], { timeout: 5000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) { resolve(null); return; }
      try {
        const parsed = JSON.parse(String(stdout));
        const name = parsed?.Self?.DNSName;
        // Tailscale reports the MagicDNS name fully-qualified, with a
        // trailing dot; a browser's Origin header never carries one, so
        // comparing against the raw value would refuse every real request.
        resolve(typeof name === 'string' && name.trim() ? name.trim().replace(/\.+$/, '').toLowerCase() : null);
      } catch { resolve(null); }
    });
  });
}

async function waitForDaemon({ env, sessionStorePolicy }) {
  const client = createControlClient({ env, sessionStorePolicy });
  try {
    try { await client.ping(); return; } catch { /* start below */ }
    startSessionDaemon();
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      try { await client.ping(); return; } catch { /* keep polling */ }
    }
    throw new Error('harbor-server: session daemon did not become available');
  } finally {
    client.close?.();
  }
}

// THE canonical rule, from shared/project-label.cjs, not a copy of it. This file
// carried its own hand-copied version, which is precisely the shape the
// 2026-08-05 incident in that module's header is about: two labellers for one
// directory split it into two rail groups. A local copy that merely happens to
// agree today is the same defect waiting.
function projectLabelForCwd(cwd) {
  return sharedProjectLabelForCwd(cwd, os.homedir());
}

async function candidateProjectFolders(sidebar, { sessionId } = {}) {
  const candidates = [];
  if (sessionId) {
    const meta = await sidebar.getSessionMeta(sessionId).catch(() => null);
    if (path.isAbsolute(meta?.cwd || '')) candidates.push(path.normalize(meta.cwd));
  }
  const projects = sidebar.getState()?.model?.projects || [];
  const sessions = projects.flatMap((project) => project.sessions || [])
    .filter((session) => path.isAbsolute(session?.cwd || ''))
    .sort((left, right) => (right.lastActiveMs || 0) - (left.lastActiveMs || 0));
  for (const session of sessions) candidates.push(path.normalize(session.cwd));
  // A deleted folder is not a candidate (2026-10-06), the rule the desktop's
  // `new-session:folder` already keeps: offering one only led to a refused
  // launch. On Pat's machine 147 of 434 session folders were gone (finished
  // orchestration worktrees, the retired Dropbox tree), all listed on the phone.
  const unique = [...new Set(candidates)];
  const alive = await Promise.all(unique.map((folder) => fs.stat(folder)
    .then((stat) => stat.isDirectory(), () => false)));
  return unique.filter((_folder, index) => alive[index]);
}

// The phone's folder picker is limited to projects the server offered. A folder previously
// granted on desktop can also stay on that conversation, even if it has no rail row.
function phoneDirs(dirs, candidates) {
  if (!Array.isArray(dirs) || dirs.some(dir => typeof dir !== 'string' || !path.isAbsolute(dir) || !candidates.includes(path.normalize(dir)))) {
    throw new Error('Choose a candidate project folder for each extra folder.');
  }
  return [...new Set(dirs.map(dir => path.normalize(dir)))];
}

async function composeServer(options = {}) {
  const env = options.env || process.env;
  const logger = options.logger || console;
  const userDataDir = path.resolve(options.userDataDir || env.HARBOR_USER_DATA_DIR || defaultUserDataDir({ env }));
  const defaultUserDataPath = defaultUserDataDir({ env });
  const profile = { userDataPath: userDataDir, defaultUserDataPath };
  const contextDir = resolveContextDir(env);
  const contextPct = createContextReader(contextDir);
  const signalPolicy = resolveSignalPolicy({ ...profile, contextDir });
  const launchPolicy = resolveLaunchPolicy(profile);
  const sessionStorePolicy = resolveSessionStorePolicy({ ...profile, env });
  const signalCalls = [];
  const guardedKill = createSignalGuard({
    policy: signalPolicy,
    processKill: (pid, signal) => {
      signalCalls.push([pid, signal]);
      try { return process.kill(pid, signal); }
      catch (error) {
        if (error?.code === 'ESRCH' && signal === 0) return;
        throw error;
      }
    },
  });
  const injectableExecFile = createInjectableExecFile(launchPolicy, {
    env,
    fakeLaunch: env.HARBOR_E2E_FAKE_LAUNCH === '1',
    onFakeLaunch: options.onFakeLaunch,
  });
  const app = createAppShim({ userDataDir });
  const configStore = createConfigStore({ app, env, file: options.configFile });
  const config = await configStore.load();
  resolveSessionBackend(env);
  if (!options.skipDaemonStart && env.HARBOR_NO_DAEMON_START !== '1') {
    await waitForDaemon({ env, sessionStorePolicy });
  }

  const router = createRouter();
  const liveSessions = options.sidebar ? null : createLiveSessions({
    lineEnv: env,
    homes: (config.profiles || []).filter((profile) => profile?.configHome && (!profile.provider || profile.provider === 'claude')).map((profile) => profile.configHome),
    onChange: ids => {
      sidebar.outsideChanged(ids);
      // Only the light changes immediately. The whole rail stays on its
      // two-second budget, even when several sessions start at once.
      for (const state of sidebar.paneStatuses(ids)) {
        if (state.claudeLineAt) sessionPush('sidebar:update', { sessionState: {
          sessionId: state.sessionId, paneId: state.pane_id, at: state.claudeLineAt, status: state.agent_status,
        } });
      }
    },
  });
  const geminiWaits = options.sidebar ? null : createGeminiWaits({ contextDir, onChange: (ids) => sidebar.outsideChanged(ids) });
  const sidebar = options.sidebar || createSidebarBridge({
    liveSessions,
    geminiWaits,
    ownerOptions: { contextCacheDir: contextDir, homes: env.HARBOR_BEACON_HOMES?.split(path.delimiter).filter(Boolean) },
    delegationLinksFile: env.HARBOR_DELEGATIONS_FILE || path.join(config.paths.cacheDir, 'delegation-links.json'),
    // The SAME names file the app writes (session-names.js), so a session
    // renamed on the desktop shows its name on the phone.
    sessionNamesFile: env.HARBOR_SESSION_NAMES_FILE || path.join(path.dirname(resolveConfigFile({ file: options.configFile, env, app })), 'session-names.json'),
    // And the same pins: a session shown in the rail on the desktop is listed and
    // writable on the phone.
    railPromotionsFile: env.HARBOR_RAIL_PROMOTIONS_FILE || path.join(path.dirname(resolveConfigFile({ file: options.configFile, env, app })), 'rail-promotions.json'),
    daemonOptions: { env, sessionStorePolicy },
    // The SAME labeller index.js passes. Without it the bridge's provider
    // history fell back to naming a cwd by its last segment alone, so a codex
    // or cursor session in the same folder as a claude one landed under `site`
    // while the claude rows sat under `demo/site`: one project, two rail
    // groups, on the phone only.
    projectLabelForCwd,
    history: options.history || createHistoryProvider({
      search: true,
      projectsPath: config.paths.projectsDir,
      cacheDir: config.paths.cacheDir,
      profiles: config.profiles,
      titlesFile: env.HARBOR_TITLES_FILE || path.join(config.paths.cacheDir, 'session-titles.json'),
      // A catalog file of its own: one program per file (catalog-store.js).
      program: 'phone',
      providers: {
        metadataFile: path.join(config.paths.cacheDir, 'provider-session-metadata.json'),
        factsFile: path.join(config.paths.cacheDir, 'provider-row-facts.json'),
      },
    }),
    // THE PROVIDER HALF OF THE BRIDGE'S OPTIONS, AS main/index.js PASSES IT
    // (2026-10-31: Codex sessions were missing on mobile, or showed as
    // a hung live session). Each composition root hand-lists these, and this
    // one had none of them.
    // `profiles` is the cause: provider history and the provider session
    // linker take every Codex home from it, and without it both fall back to
    // the single default ~/.codex. Pat has three Codex homes, so the phone
    // listed 435 Codex sessions where the desktop listed 4,079, and each live
    // pane in the other two homes was a row titled "Live session" with no
    // history behind it (no title, no prompt, no transcript to open).
    // The scan cache is what makes a restart seconds. It is shared with the desktop:
    // every entry is validated against its file's size and time, and each write is a
    // whole file renamed into place, so the worst a race costs is a rescan.
    profiles: config.profiles,
    delegationScanCacheFile: path.join(config.paths.cacheDir, 'background-fold-3.json'),
  });
  const artifacts = options.artifacts || createArtifactsProvider({
    getSessionLabel: (id) => sidebar.getSessionLabel?.(id),
    codexLogs: () => sidebar.codexLogs?.() ?? null,
    geminiLogs: () => sidebar.geminiLogs?.() ?? null,
    roots: env.HARBOR_ARTIFACTS_ROOTS
      ? env.HARBOR_ARTIFACTS_ROOTS.split(path.delimiter).filter(Boolean)
      : [config.paths.projectsDir],
    cacheFile: env.HARBOR_ARTIFACTS_CACHE || path.join(config.paths.cacheDir, 'artifacts-index.json'),
  });
  const icons = options.icons || createProjectIconProvider({ app, configuredDir: config.paths.projectIconsDir, scheme: 'harbor-icon' });
  const tasks = options.tasks || createTaskStore({ app, env, configuredFile: config.paths.tasksFile });
  const notes = options.notes || createNoteStore({ app, env, configuredFile: config.paths.notesFile });
  const whiteboard = options.whiteboard || createWhiteboardStore({ app, env, configuredDir: config.paths.boardsDir });
  // healForeignResize off: the desktop app's open >_ view takes its size back
  // when another client changes it (terminal-bridge, 2026-11-06); a second
  // process doing the same for its own views would flap a pane both show.
  const terminalBridge = options.terminalBridge || createTerminalBridge({ env, sessionStorePolicy, processKill: guardedKill, healForeignResize: false });
  // The desktop's Preferences window writes config.json while this server runs, so
  // the file is read again as a conversation opens; unreadable, what was last
  // known stands.
  const configFile = resolveConfigFile({ file: options.configFile, env, app });
  let preferences = normalizePreferences(config?.preferences);
  const refreshPreferences = async () => {
    try { preferences = normalizePreferences(JSON.parse(await fs.readFile(configFile, 'utf8')).preferences); } catch { /* as it was */ }
  };
  const transcript = options.transcript || createTranscriptProvider({
    messageLocation: (id, hit) => sidebar.messageLocation(id, hit),
    geminiModelsFile: config.paths.cacheDir && path.join(config.paths.cacheDir, 'gemini-models.json'),
    // The phone draws the checklist, not the edited-files card.
    turnCards: () => preferences.turnCards,
    editsCard: false,
    getSessionMeta: (id) => sidebar.getSessionMeta(id),
    codexPaneSince: (id) => sidebar.codexPaneSince?.(id),
    geminiPaneStatus: (id) => sidebar.geminiPaneStatus?.(id),
    contextCacheDir: contextDir,
  });
  // What each connected client has acquired, so it can be given back when that
  // client goes away. Register a releaser here for any method added later that
  // opens, attaches, or subscribes to something on a client's behalf.
  const clientResources = createClientResources({
    releasers: { transcript: (sessionId) => transcript.close(sessionId) },
    logger,
  });
  const links = options.links || createLinkRegistry();
  const rail = createRailRest({
    sidebar, enabled: env.HARBOR_SERVER_REST !== '0', logger, clock: options.railClock, waitMs: options.railWaitMs,
    hasTranscripts: () => clientResources.clientCount() > 0,
    links, reconcile: () => askInbox.reconcile(),
    publish: () => {
      router.emit('links:update', links.all());
      router.emit('ask:changed', askInbox.list());
    },
    pushSidebar: ({ delta, ...snapshot }) => router.emit('sidebar:update', projectRail(snapshot, {}, { contextPct })),
  });
  const sessionPush = (channel, payload) => {
    if (rail.canPush) router.emit(channel, payload);
  };

  // EACH TRANSCRIPT GOES ONLY TO THE CLIENTS HOLDING IT (2026-10-21 audit).
  // Every socket used to receive every open session's updates, filtered on the
  // phone after the bytes had crossed the link: a busy chat or a second device
  // slowed an unrelated conversation, and a Notes-only viewer got full
  // transcripts it never asked for. Delivery now asks clientResources, plus the
  // opens still in flight (an open's first snapshot is emitted before it
  // returns, so its requester is not a holder yet). A re-open of a session
  // already open re-emits a snapshot synchronously inside transcript.open();
  // that one is tagged for its requester alone, since every other holder is
  // already current. An open whose client left mid-flight gives its ref back.
  const local = Symbol('local transcript caller');
  const opening = new Map(); // clientId -> Set of { sessionId, gone }
  const snapshotFor = new WeakMap(); // emitted payload -> the one client it is for
  let openingNow = null;
  const isOpening = (clientId, sessionId) => {
    for (const pending of opening.get(clientId) || []) if (pending.sessionId === sessionId) return true;
    return false;
  };
  const deliverPush = (clientId, channel, args) => {
    if (channel !== 'transcript:update') return true;
    const payload = args?.[0];
    if (!payload?.sessionId) return true;
    if (snapshotFor.has(payload)) return snapshotFor.get(payload) === clientId;
    return clientResources.holds(clientId, 'transcript', payload.sessionId) || isOpening(clientId, payload.sessionId);
  };
  // Only an authenticated, current phone preview can start the
  // offscreen reader. The ordinary desktop panel remains local.
  const commentPanel = require('../main/panel.js').createPanel({
    artifacts, meta: id => sidebar.getSessionMeta(id), made: transcript.made,
  });
  const points = require('./phone-points.cjs').phonePoints({ panel: commentPanel });
  const clientGone = (clientId) => {
    points.release(clientId);
    for (const pending of opening.get(clientId) || []) pending.gone = true;
    opening.delete(clientId);
    clientResources.releaseAll(clientId);
    rail.gone(clientId);
  };
  const sendClient = options.sendClient || createControlClient({ env, sessionStorePolicy });
  const platform = options.platform || createPlatform(process.platform, { env, processKill: guardedKill });
  // ONE ownership ladder for the two consumers that need it (see index.js and
  // actions/launch.js): adopt-on-send before it may signal, and resume before
  // it may overrule bin/claude-sessions' transcript-mtime live guard.
  const sessionOwnerProbe = options.sessionOwnerProbe || createSessionOwnerProbe({
    contextDir,
    readFile: fs.readFile,
    statFile: (target) => fs.stat(target),
    platform: { processInfo: (pid) => platform.processInfo(pid) },
    scanForSessionOwner: (sessionId) => platform.findSessionOwner(sessionId),
  });
  const launchActions = options.launchActions || createLaunchActions({
    isReadOnly: id => sidebar.isDelegated?.(id),
    execFile: injectableExecFile,
    profiles: config.profiles,
    isSessionUnowned: async (id) => (await sessionOwnerProbe(id)).ownerGone,
  });
  const pendingAsk = createPendingAskReader();
  const askTranscript = createAskTranscriptResolver({
    getSessionMeta: (id) => sidebar.getSessionMeta(id),
    findTranscript: findProviderTranscript,
  });
  // One gate per session for every resume this server starts: the resume
  // button, adopt-on-send (takeoverHandler) and the send engine's own resumes.
  const operationGate = createSessionOperationGate();
  const sessionSend = options.sessionSend || createSessionSend({
    liveSessions,
    claudeLine: require('../main/claude-line/client.cjs').createClaudeLine({
      env,
      enabled: async () => { await refreshPreferences(); return !preferences.claudeTerminalInput; },
    }),
    // The same reads as the desktop's engine, the dim-suggestion read included:
    // without it every phone send into a box showing Claude's suggested prompt
    // was refused as "already has text" (2026-11-20, send-reads.js).
    ...daemonSendReads(sendClient),
    terminalBridge,
    launchActions: gateLaunchActions(launchActions, operationGate),
    getSessionMeta: (id) => sidebar.getSessionMeta(id),
    isReadOnly: (id, paneId) => Boolean(sidebar.isDelegated?.(id) || (paneId && sidebar.isDelegatedPane?.(paneId))),
    resolveTranscriptPath: (id) => askTranscript.resolve(id),
    recheckProviderTitle: paneId => sidebar.recheckProviderTitle?.(paneId),
    links,
    projectLabelForCwd,
  });
  const liveAskFor = async (sessionId) => {
    const transcriptPath = await askTranscript.resolve(sessionId);
    return transcriptPath ? pendingAsk.readAsync(transcriptPath) : null;
  };
  const usage = options.usage || createUsageProvider({
    profiles: config.profiles,
    cacheDir: config.paths.cacheDir,
    fetchRemoteUsage: env.HARBOR_NO_USAGE_FETCH === '1' ? null : undefined,
  });
  const codexPlans = createPlanUsageProvider({
    usageProvider: usage, profiles: config.profiles, env,
    configuredBin: config.providers?.gemini?.bin,
    codexLogs: () => sidebar.codexLogs?.() ?? null,
    livePanes: () => sidebar.getLivePanes?.() ?? [],
  });
  const codexUsage = options.codexUsage || createCodexUsage({ profiles: config.profiles, getPlans: () => codexPlans.getCodexPlans(), getGeminiPlans: codexPlans.getGeminiPlans });
  // No notifier here: the phone reads the meter, the desktop toasts.
  const systemMemory = options.systemMemory || createSystemMemoryProvider({ intervalMs: 60_000, log: (line) => logger?.warn?.(line) });
  const accountsProvider = options.accountsProvider || createAccountsProvider({
    history: { sessionMeta: (id) => sidebar.getSessionMeta(id) },
    profiles: config.profiles,
  });
  const capabilities = options.capabilities || createCapabilitiesProvider({ accounts: accountsProvider, contextDir, configFile, profiles: () => config.profiles || [] });
  const workflowRuns = options.workflowRuns || createWorkflowRuns({
    getSessionMeta: (id) => sidebar.getSessionMeta(id),
    findTranscript: findProviderTranscript,
  });
  const artifactThumbs = options.artifactThumbs || createArtifactThumbs({
    cacheDir: path.join(config.paths.cacheDir, 'artifact-thumbs'),
  });
  const takeoverOwner = options.takeoverOwner || createTakeoverOwner({
    isReadOnly: id => sidebar.isDelegated?.(id),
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
  const takeoverHandler = options.takeoverHandler || createTakeoverHandler({
    operationGate,
    takeoverOwner,
    paneIdSet: () => sessionSend.paneIdSet(),
    getSessionMeta: (id) => sidebar.getSessionMeta(id),
    resumeSession: (args) => launchActions.resumeSession(args),
    findFreshPane: (args) => sessionSend.findFreshPane(args),
    setPaneLink: (id, pane) => links.set(id, pane),
    requestFocusPane: (pane) => terminalBridge.requestFocusPane(pane),
    waitForResumedClaudeReady: (paneId, workspaceId) => sessionSend.waitForResumedClaudeReady(paneId, workspaceId),
    emitStatus: (payload) => { sessionSend.logStatus?.(payload); sessionPush('send:status', payload); },
    emitLaunched: (payload) => sessionPush('session:launched', payload),
  });
  const voice = options.voice || createVoiceRealtime({ env });
  const whisperTranscriber = options.whisperTranscriber || createWhisperTranscriber({ env });
  const uploadImage = options.uploadImage || createImageUploader({ userDataDir });
  const askInbox = createAskInbox({
    sidebar,
    env,
    dir: env.HARBOR_ASK_DIR || (userDataDir !== defaultUserDataPath ? path.join(userDataDir, 'asks') : undefined),
    observeOnly: true,
    ownsSession: (id) => {
      // A question can stay open all evening. During rest the published
      // model is frozen, but the bridge still knows the live panes by id.
      const session = rail.state === 'resting' && sidebar.getSession ? sidebar.getSession(id)
        : (sidebar.getState()?.model?.projects || []).flatMap(project => project.sessions || []).find(row => row.id === id);
      if (!session?.isLive || !session.paneId || subSessionReadOnly(session)) return null;
      return { paneId: session.paneId, workspaceId: session.workspaceId || null };
    },
  });
  askInbox.emitter.on('changed', list => sessionPush('ask:changed', list));

  const changePlan = createPlanChange({ profiles: config.profiles, sidebar, sessionSend, sessionOwnerProbe,
    launchActions, links, emitLaunched: payload => sessionPush('session:launched', payload) });
  const handlers = {
    'panel:point': (payload, ctx) => points.handle(payload, ctx),
    // The phone's projection (phone-rail.js): live rows plus the drawer's window,
    // or a capped search across all history. Never the whole history model.
    'sidebar:get-state': (payload) => payload?.scope === 'messages'
      ? sidebar.searchMessages(payload)
      : projectRail(sidebar.getState(), payload || {}, { contextPct }),
    // The live task meter under the window header, parsed off the pane's
    // status line: numbers only, read-only (channels.js moved it to remote-safe
    // 2026-10-11 so the phone header can show it).
    'session:work-meter': async (payload = {}) => {
      if (sidebar.isDelegatedPane?.(payload?.pane?.paneId)) return null;
      try { return await sessionSend.getWorkMeter?.(payload) ?? null; } catch { return null; }
    },
    'new-session:options': async () => {
      await planModels.refresh(config.profiles);
      return { ...newSessionOptions(config), launchChoices: true };
    },
    'new-session:folder': (payload = {}) => candidateProjectFolders(sidebar, payload),
    'new-session': async (payload = {}) => {
      const folder = path.normalize(String(payload.folder || ''));
      const candidates = await candidateProjectFolders(sidebar, payload);
      if (!path.isAbsolute(folder) || !candidates.includes(folder)) {
        throw new Error(`new-session folder is not a candidate project folder: ${payload.folder || '(missing)'}`);
      }
      return launchActions.newSession({
        account: payload.account,
        cwd: folder,
        provider: payload.provider,
        model: payload.model,
        effort: payload.effort,
        ...(payload.permission != null ? { permission: payload.permission } : {}),
        ...(payload.provider === 'codex' && payload.search === true ? { search: true } : {}),
        ...(payload.addDirs != null ? { addDirs: phoneDirs(payload.addDirs, candidates) } : {}),
      });
    },
    'pane:focus': (payload) => sidebar.focusLivePane(payload || {}),
    'session:preview': ({ sessionId } = {}) => sidebar.getSessionPreview(sessionId),
    'artifacts:list': () => artifacts.list(),
    'project-icons:list': async () => {
      const listed = await icons.list(); const mapped = {};
      for (const [slug, source] of Object.entries(listed.icons)) {
        const { pathname, search } = new URL(source);
        // The ?v= stamp stays: the phone keeps an icon for a year, so a replaced one needs a new address.
        mapped[slug] = `/icons/${encodeURIComponent(decodeURIComponent(pathname.replace(/^\/+/, '')))}${search}`;
      }
      return { ...listed, icons: mapped };
    },
    'tasks:read': () => tasks.read(),
    'tasks:mutate': (op) => tasks.mutate(op),
    'notes:read': () => notes.read(),
    'notes:mutate': (op) => notes.mutate(op),
    'whiteboard:list': () => whiteboard.list(),
    'whiteboard:read': (payload) => whiteboard.read(payload),
    // Opens are OWNED by the caller (see server/client-resources.js). Without
    // that, a client that vanishes pins the entry forever: its fs watcher and
    // its 5s poller keep re-reading the transcript for the life of the process,
    // and the refcount can never reach zero again, so even an honest close from
    // another client cannot free it.
    'transcript:open': async (payload = {}, ctx = {}) => {
      const { clientId } = ctx;
      const { sessionId } = payload;
      if (payload.hit != null) {
        if (clientId && !clientResources.holds(clientId, 'transcript', sessionId)) return { ok: false };
        return transcript.messages({ sessionId, hit: payload.hit });
      }
      const pending = { sessionId, gone: false };
      if (clientId) {
        if (!opening.has(clientId)) opening.set(clientId, new Set());
        opening.get(clientId).add(pending);
      }
      try {
        await refreshPreferences();
        openingNow = clientId ? { clientId, sessionId } : null;
        const opened = transcript.open(sessionId, { ...payload, window: payload.window || { blocks: 60 } });
        openingNow = null;
        const result = await opened;
        if (result?.ok !== false) {
          if (pending.gone) transcript.close(sessionId);
          else clientResources.acquire(clientId || local, 'transcript', sessionId);
        }
        return result;
      } finally {
        openingNow = null;
        opening.get(clientId)?.delete(pending);
        if (opening.get(clientId)?.size === 0) opening.delete(clientId);
      }
    },
    'transcript:run': (payload = {}, ctx = {}) => {
      if (ctx.clientId && !clientResources.holds(ctx.clientId, 'transcript', payload.sessionId)) return { ok: false };
      return transcript.run(payload);
    },
    'transcript:plan': (payload = {}, ctx = {}) => {
      if (ctx.clientId && !clientResources.holds(ctx.clientId, 'transcript', payload.sessionId)) return { ok: false };
      return transcript.plan(payload);
    },
    'transcript:close': ({ sessionId } = {}, ctx = {}) => {
      // A caller with an identity may only close what it actually holds, so one
      // client can no longer decrement another's refcount and strand the entry.
      // A caller with NO identity (the local/desktop path) keeps the old
      // behaviour exactly.
      if (ctx.clientId && !clientResources.release(ctx.clientId, 'transcript', sessionId)) {
        return { ok: true, ignored: 'not held by this client' };
      }
      if (!ctx.clientId) clientResources.release(local, 'transcript', sessionId);
      return transcript.close(sessionId);
    },
    'session:menu-state': async (payload = {}) => {
      try {
        const ask = !payload.provider || payload.provider === 'claude' ? (await liveAskFor(payload.sessionId))?.questions || null : null;
        if (sidebar.isDelegated?.(payload.sessionId) || sidebar.isDelegatedPane?.(payload.pane?.paneId)) return null;
        return await sessionSend.getMenu({ ...payload, ask });
      } catch { return null; }
    },
    'session:menu-answer': async (payload) => {
      if (sidebar.isDelegated?.(payload?.sessionId)) return { ok: false, reason: 'Delegated agents are read-only.' };
      try { return await sessionSend.answerMenu(payload); }
      catch (error) { return { ok: false, reason: error.message }; }
    },
    'session:send': async (payload) => {
      if (sidebar.isDelegated?.(payload?.sessionId)) throw new Error('Delegated agents are read-only. Send instructions to their parent session.');
      try { return await sessionSend.send(payload); }
      catch (error) {
        // The code travels with the refusal, and keys whose acknowledgement
        // never came, and any refusal after an Enter was pressed, are "unknown", so
        // a caller never sends a second copy of a message that may have been
        // submitted (Sol's review, rounds three and four).
        return { ok: false, reason: error.message, code: error.code || null, submission: error.submission || (error.code === 'INPUT_UNCONFIRMED' ? 'unknown' : null), clearedInto: error.clearedInto || null };
      }
    },
    'orchestration:list-delegations': () => sidebar.listDelegations(),
    'orchestration:list-sub-sessions': (request) => sidebar.listSubSessions(request),
    'orchestration:get-session': ({ id }) => sidebar.lookupSession ? sidebar.lookupSession(id) : sidebar.getSession(id),
    'session:send-queue': ({ sessionId } = {}) => sessionSend.getQueueState(sessionId),
    'session:cancel-send': ({ sessionId, sendId } = {}) => sessionSend.cancelQueued(sessionId, sendId),
    'session:interrupt': async ({ paneId, sessionId = null } = {}) => {
      if (sidebar.isDelegatedPane?.(paneId)) return { ok: false, reason: 'Delegated agents are read-only.' };
      if (!paneId) return { ok: false, reason: 'no live pane to interrupt' };
      // In a side chat with the keyboard Escape would stop the chat's answer, not the turn.
      const stuck = await Promise.resolve(sessionSend.giveBackKeyboard?.(paneId)).then(() => null, (error) => error);
      if (sidebar.isDelegatedPane?.(paneId)) return { ok: false, reason: 'Delegated agents are read-only.' };
      return stuck ? { ok: false, reason: stuck.message } : sessionSend.interrupt(paneId, null, { sessionId });
    },
    'session:send-now': ({ sessionId, paneId, workspaceId } = {}) => (
      sidebar.isDelegatedPane?.(paneId) || (sessionId && sidebar.isDelegated?.(sessionId))
        ? { ok: false, reason: 'Delegated agents are read-only.' }
        : sessionSend.sendNow({ sessionId, pane: { paneId, workspaceId } })
    ),
    'usage:get-all': async () => {
      const [claude, codex] = await Promise.all([
        Promise.all(config.profiles.map(async ({ id }) => [id, await usage.getUsage(id)])), codexUsage({ wait: true }),
      ]);
      return { ...Object.fromEntries(claude), ...codex };
    },
    // The commit meter for the phone: plain Node has no Electron memory API,
    // so this provider falls back to one hidden CIM read per tick.
    'system-memory:get': async () => systemMemory.current() || (await systemMemory.tick()),
    // Observe only requests already claimed by a fresh desktop. The server
    // never claims a request or keeps the desktop's heartbeat alive.
    'ask:list': () => { askInbox.scan(); return askInbox.list(); },
    'ask:answer': ({ id, ...payload } = {}) => { askInbox.scan(); return askInbox.answer(id, payload); },
    'ask:decline': ({ id, reason } = {}) => { askInbox.scan(); return askInbox.decline(id, reason); },
    // No folder from the phone: it would name one for this machine to read.
    'capabilities:get': async ({ sessionId, provider, profileId } = {}) => {
      try { return { ok: true, capabilities: await capabilities.get(sessionId, { provider, profileId }) }; }
      catch (error) { return { ok: false, reason: error.message }; }
    },
    'capabilities:permission-mode': async ({ paneId, sessionId } = {}) => {
      if (!paneId) return { mode: null };
      try { return await sessionSend.readPermissionMode(paneId, { sessionId }); }
      catch (error) { return { mode: null, reason: error.message }; }
    },
    'capabilities:cycle-permission-mode': async ({ paneId, workspaceId, sessionId } = {}) => {
      if (sidebar.isDelegatedPane?.(paneId)) return { ok: false, reason: 'Delegated agents are read-only.' };
      if (!paneId) return { ok: false, reason: 'no pane to cycle' };
      try { return { ok: true, ...await sessionSend.cyclePermissionMode(paneId, workspaceId, { sessionId }) }; }
      catch (error) { return { ok: false, reason: error.message }; }
    },
    'resume-session': async ({ id, detectedHome, movePlan, overrides } = {}) => operationGate.run(id, async () => {
      if (sidebar.isDelegated?.(id)) return { ok: false, reason: 'Delegated agents are read-only.' };
      if (movePlan) return changePlan({ id, detectedHome, movePlan });
      const meta = await sidebar.getSessionMeta(id).catch(() => null);
      const preIds = typeof sessionSend.paneIdSet === 'function' ? await sessionSend.paneIdSet() : null;
      if (sidebar.isDelegated?.(id)) return { ok: false, reason: 'Delegated agents are read-only.' }; // since
      if (overrides) {
        if (!['codex', 'gemini'].includes(meta?.provider)) throw new Error('Cannot reopen this session with these settings.');
        if (overrides.addDirs != null) {
          if (meta.provider !== 'gemini') throw new Error('Codex keeps its original folders.');
          const candidates = await candidateProjectFolders(sidebar, { sessionId: id });
          candidates.push(...require('../main/providers/gemini-launch.js').lastGeminiDirs(id, { contextDir }));
          overrides = { ...overrides, addDirs: phoneDirs(overrides.addDirs, candidates) };
        }
      }
      const result = meta?.provider && meta.provider !== 'claude'
        ? await launchActions.resumeProviderSession({ provider: meta.provider, cwd: meta.cwd, id, profileId: meta.profileId, configHome: meta.configHome, ...(overrides ? { overrides } : {}) })
        : await launchActions.resumeSession({ id, detectedHome });
      if (preIds && typeof sessionSend.findFreshPane === 'function') {
        rail.run(() => startResumeFollowup({
          sessionId: id,
          emitStatus: (payload) => sessionPush('send:status', payload),
          run: async () => {
            const fresh = await sessionSend.findFreshPane({ preIds, cwd: meta?.cwd || null, sessionId: id, paneId: result?.paneId });
            if (!fresh) return;
            links.set(id, fresh);
            await terminalBridge.requestFocusPane?.(fresh).catch(() => {});
            const ready = meta?.provider && meta.provider !== 'claude'
              ? await sessionSend.waitForProviderReady(fresh.paneId)
              : await sessionSend.waitForResumedClaudeReady(fresh.paneId, fresh.workspaceId);
            if (!ready) throw new Error(`Session resumed, but ${meta?.provider || 'Claude'} never became ready`);
            sessionPush('session:launched', { sessionId: id, ...fresh, cwd: meta?.cwd || null, resumed: true, ...(meta?.provider ? { provider: meta.provider } : {}) });
          },
        }));
      }
      return result;
    }, { changes: Boolean(movePlan || overrides) }),
    'session:takeover': (payload = {}) => sidebar.isDelegated?.(payload.sessionId)
      ? { ok: false, reason: 'Delegated agents are read-only.' } : takeoverHandler(payload),
    'voice:voices': () => voice.voices(),
    'voice:token': async (payload = {}) => {
      try { return await voice.mintToken(payload); }
      catch (error) { return { ok: false, reason: error?.message || 'could not start a voice session' }; }
    },
    'whisper:transcribe': async (payload = {}) => {
      try { return await whisperTranscriber(payload); }
      catch (error) { return { ok: false, reason: error?.message || 'Whisper transcription failed.' }; }
    },
    'upload:image': (payload = {}) => uploadImage(payload),
    'session:workflow-runs': ({ sessionId } = {}) => workflowRuns.runsForSession(sessionId),
    'session:set-rail-promoted': ({ sessionId, promoted } = {}) => sidebar.setRailPromoted(sessionId, promoted !== false),
    'links:get': () => links.all(),
    'accounts:read-emails': () => options.accounts?.readEmails
      ? options.accounts.readEmails()
      : readAccountEmails({ profiles: config.profiles }),
    'artifacts:thumb': async ({ path: target, mtimeMs, kind } = {}) => {
      if (!artifacts.isServable(target)) return { ok: false, thumbPath: null };
      return { ok: true, thumbPath: await artifactThumbs.thumbFor({ path: target, mtimeMs, kind }) };
    },
  };
  // Before anything is written to a session, what kind it is, from its file as it is now.
  const WRITES = ['session:send', 'session:menu-state', 'session:menu-answer', 'session:interrupt', 'session:send-now',
    'session:takeover', 'resume-session', 'capabilities:cycle-permission-mode'];
  for (const method of WRITES) {
    const handler = handlers[method];
    handlers[method] = async (...args) => {
      if (await sidebar.sure?.(args[0]) !== false) return handler(...args);
      return method === 'session:menu-state' ? null : { ok: false, reason: STILL_READING };
    };
  }
  for (const { method } of METHOD_CHANNELS) {
    const handler = handlers[method] || (() => { throw new Error(`RPC method '${method}' is not available in the headless composition`); });
    router.register(method, (...args) => rail.call(method, handler, args));
  }
  // An EventEmitter that emits 'error' with NO registered listener THROWS, and
  // in this process that kills harbor-server outright. The desktop root has
  // always registered one (main/index.js: `sidebarBridge.emitter.on('error',
  // ...)`); this root never did, so the SAME recoverable condition was a logged
  // warning on the desktop and a fatal crash on the phone.
  //
  // Live-caught 2026-08-03 15:23:32: one python3 child failed inside
  // history.sessionHomes(), refreshHistory's .catch re-emitted it as 'error',
  // nothing was listening, and the server exited 1 while Pat's phone was on it.
  // The journal shows the signature plainly: "Emitted 'error' event at:".
  //
  // The python runner (d4849e1) bounds the SPAWNS; it does not make a spawn
  // FAILURE non-fatal. That is this listener's job. Degrade and log: the rail
  // keeps serving its last good state and the next refresh retries.
  //
  // This is the fifth time a new composition root has missed something the
  // desktop root has (cf. resolveSignalPolicy, the fourth time this repo lost
  // isolation). Anything wired below that can emit 'error' needs a listener
  // here, not just its happy-path channel.
  // The links that wedge are the long-lived daemon clients the sidebar and
  // terminal bridges hold (link-watchdog.js). Off under every harness: a test
  // composition must never exit its runner.
  const harnessed = env.HARBOR_E2E === '1' || env.HARBOR_NO_DAEMON_START === '1' || options.skipDaemonStart;
  // This process's own event-loop lag, logged when it passes a second. A stall
  // here looks exactly like a slow daemon from inside (every request deadline
  // fires at once when the loop resumes), so the log line is what tells the
  // two apart, and the watchdog below refuses to count such echoes.
  const loopLag = options.loopLag !== undefined ? options.loopLag : (harnessed ? null : createLoopLagMonitor({
    log: (message) => console.error(`harbor-server: ${message}`),
  }));
  const linkWatchdog = options.linkWatchdog !== undefined ? options.linkWatchdog : (harnessed ? null : createLinkWatchdog({
    ping: () => pingDaemonOnce({ env, sessionStorePolicy }),
    exit: (code) => process.exit(code),
    log: (message) => console.error(`harbor-server: ${message}`),
    loopLag,
  }));
  const onSubsystemError = (source) => (error) => {
    console.error(`harbor-server: ${source} error (continuing):`, error?.message || error);
    if (source === 'sidebar' || source === 'terminal-bridge') linkWatchdog?.note(source, error);
  };
  sidebar.emitter?.on('error', onSubsystemError('sidebar'));
  transcript.emitter?.on('error', onSubsystemError('transcript'));
  terminalBridge.emitter?.on('error', onSubsystemError('terminal-bridge'));

  // Trailing-edge throttle, not just the client-side coalesce fixed earlier
  // (2026-08-07): the sidebar model recomputes on every session/pane change
  // with no rate limit, and on a night this busy (77 projects, 891 sessions,
  // this very conversation forking a new one on every reply) that model
  // fires far faster than a real phone connection over Tailscale can drain
  // it. The client-side fix stopped the DOUBLE send (push + refetch); this
  // stops the push itself from outrunning a slow link. Always the LATEST
  // payload, never a stale one, and the trailing update always lands even
  // if changes stop mid-window.
  sidebar.emitter?.on('update', rail.update);
  transcript.emitter?.on('update', (payload) => {
    if (openingNow && Array.isArray(payload?.replace) && payload.sessionId === openingNow.sessionId) {
      snapshotFor.set(payload, openingNow.clientId);
    }
    sessionPush('transcript:update', payload);
  });
  sessionSend.emitter?.on('status', (payload) => sessionPush('send:status', payload));
  sidebar.emitter?.on('provider-session-linked', link => {
    require('../main/providers/provider-link-events.js').publishProviderLink(link, links, sessionPush);
  });
  sidebar.emitter?.on('provider-session-restored', link => {
    require('../main/providers/provider-link-events.js').restoreProviderLink(link, links, sessionPush);
  });
  links.emitter?.on('update', () => { if (rail.canPush) router.emit('links:update', links.all()); });
  icons.watch?.((payload) => router.emit('project-icons:update', payload));
  tasks.subscribe?.((doc) => router.emit('tasks:changed', { doc }));
  notes.subscribe?.((doc) => router.emit('notes:changed', { doc }));
  askInbox.start();
  // Serve independent calls during boot. A rail that cannot start is a failed boot, which index.js
  // turns into a restart (railReady).
  const railReady = rail.start((async () => {
    await sidebar.start?.();
    liveSessions?.start().catch(() => {});
    geminiWaits?.start().catch(() => {});
    await terminalBridge.start?.();
  })());
  railReady.then(warmArtifacts, () => {});
  // The Files index warms after the server answers, as on the desktop (main/index.js).
  // Awaited here it kept a restarted server from answering any phone until it was done
  // (17 s on a normal start, 34 s when the index had to be rebuilt, 2026-12-25).
  let artifactsWarm = null;
  let closed = false;
  function warmArtifacts() {
    if (closed) return;
    artifactsWarm = setTimeout(() => {
      rail.run(() => artifacts.list()).catch((error) => logger.warn(`harbor-server: the Files index did not build: ${error?.message || error}`));
    }, options.artifactsWarmMs ?? 8000);
    artifactsWarm.unref?.();
  }

  const artifactHandler = createArtifactHandler({ provider: artifacts });
  const iconHandler = createIconHandler({ provider: icons });
  const transcriptImageHandler = createTranscriptImageHandler();
  // dist-web, NOT dist/web: the desktop renderer builds into dist/ and vite
  // empties that directory, so the mobile client was deleted by every
  // `npm run build`, and therefore by every E2E gate run. The server then
  // answered a bare "not found" on every path and the installed phone app
  // looked dead, as seen on 2026-08-02.
  const webDist = options.webDist
    || env.HARBOR_WEB_DIST
    || path.join(__dirname, '../../dist-web');
  // A missing client is a BUILD problem. Say so at startup rather than 404ing
  // every request and leaving whoever opens the app to guess.
  if (!require('node:fs').existsSync(path.join(webDist, 'index.html'))) {
    logger.warn(`harbor-server: no built client at ${webDist}; run \`npm run build:web\`. Serving 404 until then.`);
  }
  const staticHandler = createStaticHandler({ root: webDist, logger });
  // Tailscale already authenticated the DEVICE before its packets could route
  // here, so a caller it identifies as this node's owner does not also have to
  // carry a bearer token. Discovered, never hardcoded: see
  // transport/tailnet-identity.js.
  const allowedLogins = options.allowedTailnetLogins || await resolveAllowedLogins({ env, logger });
  // trustedPeerUids is the uid tailscaled runs as. A harness stands in for
  // tailscaled by declaring its own uid, which is why it is injectable.
  const tailnetAuth = createTailnetAuthorizer({ allowedLogins, trustedPeerUids: options.trustedPeerUids || null });
  if (allowedLogins.length) logger.info?.(`harbor-server: tailnet authentication enabled for ${allowedLogins.join(', ')}`);
  // See resolveSelfMagicDnsName above: this is the third name (alongside
  // loopback and whatever this process is bound to) the Origin check in
  // transport/ws.js will accept a WebSocket handshake from, and the same
  // name the HTTP asset guard below accepts an Origin header from.
  // `options.selfOriginHosts` lets a test or harness supply one directly
  // rather than shelling out to a real `tailscale` binary that likely is not
  // installed there, the same escape `options.allowedTailnetLogins` gives
  // `resolveAllowedLogins` above.
  //
  // Discovery is NOT a one-shot at compose time. A server that starts before
  // the Tailscale service is up would otherwise refuse every phone browser
  // upgrade (Origin = MagicDNS name via `tailscale serve`) until restarted.
  // Both the WebSocket transport and the HTTP guard re-ask through this
  // getter (each on its own TTL-cache, see createSelfOriginHostsCache in
  // ws.js). A pinned `options.selfOriginHosts` stays pinned.
  const resolveMagicDns = options.resolveSelfMagicDnsName || resolveSelfMagicDnsName;
  const resolveSelfOriginHosts = options.selfOriginHosts
    ? async () => options.selfOriginHosts
    : async () => {
      const name = await resolveMagicDns({ env });
      return name ? [name] : [];
    };
  // Seed once so the first handshake/request after a healthy start does not
  // wait on a cold `tailscale status` when discovery already succeeded here.
  const selfOriginHosts = await resolveSelfOriginHosts();
  // A SEPARATE cache instance from the one the WebSocket transport builds for
  // itself below (see the comment on createSelfOriginHostsCache in ws.js):
  // same resolver, same seed, independent TTL timer, so an HTTP request
  // never blocks on the WS side's refresh or vice versa.
  const httpSelfOriginHosts = createSelfOriginHostsCache({
    resolveSelfOriginHosts,
    initial: selfOriginHosts,
    ttlMs: options.selfOriginHostsTtlMs,
    emptyTtlMs: options.selfOriginHostsEmptyTtlMs,
  });
  const server = http.createServer(async (req, res) => {
    // `/health` and `/whoami` carry no per-user content (a static `ok`, and
    // the tailnet-auth verdict `/whoami` is deliberately meant to answer
    // before any token exists, see below), so only the three routes that
    // actually serve indexed files or the PWA bundle need the cross-origin
    // guard. See http/request-guard.js for what this checks and why an
    // allowlisted `Origin` check alone is not the right fix here.
    const pathname = (() => {
      try { return new URL(req.url, 'http://harbor.local').pathname; }
      catch { return req.url || ''; }
    })();
    if (pathname !== '/health' && pathname !== '/whoami') {
      const bound = server.address();
      const originCtx = {
        boundHost: bound?.address ?? null,
        boundPort: bound?.port ?? null,
        selfOriginHosts: await httpSelfOriginHosts(),
      };
      if (!crossOriginRequestAllowed(req, originCtx)) {
        logger.warn?.(`harbor-server: refused cross-origin request for '${pathname}' (sec-fetch-site '${req.headers['sec-fetch-site'] || ''}', origin '${req.headers.origin || ''}')`);
        refuseCrossOrigin(res);
        return;
      }
      setAssetSecurityHeaders(res);
    }
    if (await artifactHandler(req, res)) return;
    if (await iconHandler(req, res)) return;
    if (await transcriptImageHandler(req, res)) return;
    if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, rail: rail.state })); return; }
    // The client asks this BEFORE it decides to show a token prompt, so it must
    // never be cached: a stale 'not authenticated' would resurrect the very
    // prompt this exists to remove, which is the same class of bug as the
    // frozen service worker.
    if (req.url === '/whoami') {
      const verdict = tailnetAuth(req);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({
        authenticated: verdict.ok,
        method: verdict.ok ? 'tailnet' : null,
        login: verdict.login,
        name: verdict.name,
        tokenRequired: !verdict.ok,
      }));
      return;
    }
    if (await staticHandler(req, res)) return;
    res.writeHead(404); res.end('not found');
  });
  const token = await ensureServerToken(userDataDir);
  const ws = createWebSocketTransport({
    server, router, token, tailnetAuth, selfOriginHosts,
    resolveSelfOriginHosts,
    selfOriginHostsTtlMs: options.selfOriginHostsTtlMs,
    selfOriginHostsEmptyTtlMs: options.selfOriginHostsEmptyTtlMs,
    queueLimit: options.queueLimit,
    // Default (8MB) sized for a normal client; a phone over Tailscale during
    // an exceptionally busy night (2026-08-07: 77 projects, 891 sessions) can
    // legitimately need more headroom to drain a burst before it's declared
    // "too slow" and dropped. Raised, not removed: an actually-wedged client
    // still gets closed, just at a threshold sized for real bursts instead
    // of a guess.
    queueMaxBytes: options.queueMaxBytes || 32 * 1024 * 1024,
    heartbeatMs: options.heartbeatMs,
    onClientConnected: rail.connected,
    onClientGone: clientGone,
    deliverPush,
    logger,
  });
  return {
    app, config, router, server, token, userDataDir, transcript, clientResources, railReady,
    isolation: { signalPolicy, launchPolicy, guardedKill, signalCalls, injectableExecFile, launchActions },
    async listen({ host = env.HARBOR_SERVER_HOST || '127.0.0.1', port = Number(env.HARBOR_SERVER_PORT || 8787) } = {}) {
      assertSafeBind(host);
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
      return server.address();
    },
    async close() {
      closed = true;
      points.close();
      rail.close();
      clearTimeout(artifactsWarm);
      askInbox.stop();
      loopLag?.close?.();
      transcript.closeAll?.(); terminalBridge.close?.(); liveSessions?.close(); geminiWaits?.close(); await sidebar.close?.(); tasks.close?.(); notes.close?.();
      await ws.close(); await new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { LOOPBACK_HOSTS, isTailscaleCgnat, assertSafeBind, composeServer, resolveSelfMagicDnsName };
