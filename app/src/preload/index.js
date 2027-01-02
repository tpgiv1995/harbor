'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Only the isolated preload sees a physical button or F9. The agent-facing
// portal has no counterpart to either operation, even when it knows a job id.
let press = null, speech = null;
if (typeof window !== 'undefined') {
  const record = (event) => {
    if (!event.isTrusted || event.repeat) return;
    const action = event.type === 'click' ? event.target?.closest?.('[data-screen-press]')?.dataset?.screenPress :
      event.key === 'F9' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey ? 'voice' : null;
    press = action && { action, at: performance.now() };
  };
  window.addEventListener('keydown', record, true);
  window.addEventListener('click', record, true);
}
async function screenTask(payload) {
  const invoke = () => ipcRenderer.invoke('session:screen', payload);
  const consume = action => {
    const seen = press;
    press = null;
    return seen?.action === action && performance.now() - seen.at < 500;
  };
  const denied = { ok: false, reason: 'Screen control needs your press in Harbor. Use the button or press F9.' };
  if (payload.action === 'choose') {
    speech = null;
    if (!payload.spoken) return invoke();
    if (!consume('voice')) return denied;
    const ticket = { sessionId: payload.sessionId, at: performance.now() };
    speech = ticket;
    const reply = await invoke();
    if (reply.ok && speech === ticket) ticket.choice = reply.id;
    return reply;
  }
  if (payload.action === 'start') {
    const permit = speech;
    speech = null;
    if (payload.spoken) {
      if (!permit?.choice || permit.choice !== payload.choice || permit.sessionId !== payload.sessionId ||
          performance.now() - permit.at > 90000) return denied;
    } else if (!consume('start')) return denied;
  }
  if (payload.action === 'cancel' || payload.action === 'stop') speech = null;
  return invoke();
}

const api = {
  win: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    getBounds: () => ipcRenderer.invoke('window:get-bounds'),
    setBounds: (bounds) => ipcRenderer.send('window:set-bounds', bounds),
    menuAction: (action) => ipcRenderer.send('window:menu-action', action),
    openBoard: () => ipcRenderer.invoke('window:open-board'),
    onMaximizeChange: (listener) => {
      const handler = (_event, maximized) => listener(maximized);
      ipcRenderer.on('window:maximize-changed', handler);
      return () => ipcRenderer.removeListener('window:maximize-changed', handler);
    },
    onUpdateAvailable: (listener) => {
      const handler = () => listener();
      ipcRenderer.on('app:update-available', handler);
      return () => ipcRenderer.removeListener('app:update-available', handler);
    },
  },
  badge: {
    set: (payload) => ipcRenderer.send('taskbar-badge:set', payload),
  },
  sidebar: {
    getState: () => ipcRenderer.invoke('sidebar:get-state'),
    messages: (query, before) => ipcRenderer.invoke('sidebar:get-state', { scope: 'messages', query, before }),
    onUpdate: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('sidebar:update', handler);
      return () => ipcRenderer.removeListener('sidebar:update', handler);
    },
  },
  pane: {
    focus: (payload) => ipcRenderer.invoke('pane:focus', payload),
  },
  session: {
    recentProjects: () => ipcRenderer.invoke('new-session:recent'),
    resume: (payload) => ipcRenderer.invoke('resume-session', payload),
    takeover: (payload) => ipcRenderer.invoke('session:takeover', payload),
    newInProject: (payload) => ipcRenderer.invoke('new-session', payload),
    newOptions: () => ipcRenderer.invoke('new-session:options'),
    onModelsChanged: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('provider-models:changed', handler);
      return () => ipcRenderer.removeListener('provider-models:changed', handler);
    },
    newFolder: (payload) => ipcRenderer.invoke('new-session:folder', payload),
    pickFolder: () => ipcRenderer.invoke('pick-folder'),
    messagePath: () => ipcRenderer.invoke('session:message-path'),
    pickFiles: () => ipcRenderer.invoke('pick-files'),
    preview: (payload) => ipcRenderer.invoke('session:preview', payload),
    folderFacts: (dir, options) => ipcRenderer.invoke('session:folder-facts', { ...options, dir }),
    send: (payload) => ipcRenderer.invoke('session:send', payload),
    later: (payload) => ipcRenderer.invoke('session:later', payload),
    onLater: (listener) => {
      const handler = (_event, value) => listener(value);
      ipcRenderer.on('later:changed', handler);
      return () => ipcRenderer.removeListener('later:changed', handler);
    },
    menuState: (payload) => ipcRenderer.invoke('session:menu-state', payload),
    suggestion: (payload) => ipcRenderer.invoke('session:suggestion', payload),
    resumeMode: (sessionId) => ipcRenderer.invoke('session:resume-mode', sessionId),
    workMeter: (payload) => ipcRenderer.invoke('session:work-meter', payload),
    answerMenu: (payload) => ipcRenderer.invoke('session:menu-answer', payload),
    getSendQueue: (payload) => ipcRenderer.invoke('session:send-queue', payload),
    cancelSend: (payload) => ipcRenderer.invoke('session:cancel-send', payload),
    editSend: (payload) => ipcRenderer.invoke('session:edit-send', payload),
    moveSend: (payload) => ipcRenderer.invoke('session:move-send', payload),
    takeBack: (payload) => ipcRenderer.invoke('session:take-back', payload),
    screen: screenTask,
    onScreenChange(listener) {
      const changed = () => listener();
      ipcRenderer.on('screen:changed', changed);
      return () => ipcRenderer.removeListener('screen:changed', changed);
    },
    sideQuestion: (payload) => ipcRenderer.invoke('session:side-question', payload),
    interrupt: (payload) => ipcRenderer.invoke('session:interrupt', payload),
    sendNow: (payload) => ipcRenderer.invoke('session:send-now', payload),
    remove: (payload) => ipcRenderer.invoke('session:delete', payload),
    rename: (payload) => ipcRenderer.invoke('session:rename', payload),
    setRailPromoted: (payload) => ipcRenderer.invoke('session:set-rail-promoted', payload),
    runWorkflow: (payload) => ipcRenderer.invoke('workflow:run', payload),
    workflowRuns: (payload) => ipcRenderer.invoke('session:workflow-runs', payload),
    onLaunched: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('session:launched', handler);
      return () => ipcRenderer.removeListener('session:launched', handler);
    },
    // A clicked notification: main has brought Harbor forward and names the session.
    onReveal: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('session:reveal', handler);
      return () => ipcRenderer.removeListener('session:reveal', handler);
    },
    muted: (change) => ipcRenderer.invoke('notify:muted', change),
    onSendStatus: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('send:status', handler);
      return () => ipcRenderer.removeListener('send:status', handler);
    },
  },
  clipboard: {
    saveImage: (payload) => ipcRenderer.invoke('clipboard:save-image', payload),
    readImage: () => ipcRenderer.invoke('clipboard:read-image'),
    imageDataUri: (payload) => ipcRenderer.invoke('clipboard:image-data-uri', payload),
    writeFormatted: (payload) => ipcRenderer.invoke('clipboard:write-formatted', payload),
    // The board's Copy as PNG / Copy as image: a rendered data URL onto this
    // machine's clipboard, so a board pastes straight into Teams or Outlook.
    writeImage: (payload) => ipcRenderer.invoke('clipboard:write-image', payload),
  },
  contextMenu: {
    // Spelling suggestions exist ONLY inside Chromium's context-menu params;
    // there is no API to ask for them, so main pushes a finished menu model and
    // the renderer draws it in Slate rather than as a native GTK popup.
    onShow: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('context-menu:show', handler);
      return () => ipcRenderer.removeListener('context-menu:show', handler);
    },
    replaceMisspelling: (text) => ipcRenderer.invoke('context-menu:replace-misspelling', { text }),
    addToDictionary: (word) => ipcRenderer.invoke('context-menu:add-to-dictionary', { word }),
    editAction: (action) => ipcRenderer.invoke('context-menu:edit-action', { action }),
    spellStatus: () => ipcRenderer.invoke('context-menu:spell-status'),
  },
  files: {
    // A dropped non-image file is delivered to the session as its absolute
    // path, and a File object has carried no `path` property since Electron 32:
    // webUtils is the only way to recover it, and it lives on this side of the
    // bridge. Returns '' for anything the OS did not hand us (a synthetic File
    // in a harness, a drag from inside the page), which the caller reports
    // honestly instead of inventing a path.
    pathFor: (file) => {
      try { return webUtils.getPathForFile(file) || ''; } catch { return ''; }
    },
  },
  perf: {
    // Fire-and-forget: a renderer that just stalled must not then wait on IPC.
    stall: (payload) => ipcRenderer.send('perf:stall', payload),
  },
  voice: {
    // Returns a short-lived client secret only; the API key stays in main.
    token: (payload) => ipcRenderer.invoke('voice:token', payload),
    voices: () => ipcRenderer.invoke('voice:voices'),
  },
  whisper: {
    transcribe: (payload) => ipcRenderer.invoke('whisper:transcribe', payload),
  },
  transcript: {
    select: (payload) => ipcRenderer.invoke('transcript:select', payload),
    open: (payload) => ipcRenderer.invoke('transcript:open', payload),
    step: (payload) => ipcRenderer.invoke('transcript:step', payload),
    plan: (payload) => ipcRenderer.invoke('transcript:plan', payload),
    run: (payload) => ipcRenderer.invoke('transcript:run', payload),
    messages: (payload) => ipcRenderer.invoke('transcript:messages', payload),
    earlier: (payload) => ipcRenderer.invoke('transcript:earlier', payload),
    close: (payload) => ipcRenderer.invoke('transcript:close', payload),
    onUpdate: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('transcript:update', handler);
      return () => ipcRenderer.removeListener('transcript:update', handler);
    },
  },
  links: {
    get: () => ipcRenderer.invoke('links:get'),
    onUpdate: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('links:update', handler);
      return () => ipcRenderer.removeListener('links:update', handler);
    },
  },
  diag: {
    log(events) { ipcRenderer.send('diag:input', events); },
  },
  panel: {
    onPreview(listener) {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('panel:preview', handler);
      return () => ipcRenderer.removeListener('panel:preview', handler);
    },
    read: (payload) => ipcRenderer.invoke('panel:read', payload),
    onChange: (listener) => {
      const handler = (_event, update) => listener(update);
      ipcRenderer.on('panel:changed', handler);
      return () => ipcRenderer.removeListener('panel:changed', handler);
    },
  },
  artifacts: {
    list: () => ipcRenderer.invoke('artifacts:list'),
    thumb: (payload) => ipcRenderer.invoke('artifacts:thumb', payload),
    openExternal: (payload) => ipcRenderer.invoke('artifacts:open-external', payload),
    showInFolder: (payload) => ipcRenderer.invoke('artifacts:show-in-folder', payload),
  },
  tasks: {
    read: () => ipcRenderer.invoke('tasks:read'),
    mutate: (op) => ipcRenderer.invoke('tasks:mutate', op),
    reveal: () => ipcRenderer.invoke('tasks:reveal'),
    onChange: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('tasks:changed', handler);
      return () => ipcRenderer.removeListener('tasks:changed', handler);
    },
  },
  notes: {
    read: () => ipcRenderer.invoke('notes:read'),
    mutate: (op) => ipcRenderer.invoke('notes:mutate', op),
    onChange: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('notes:changed', handler);
      return () => ipcRenderer.removeListener('notes:changed', handler);
    },
  },
  whiteboard: {
    list: () => ipcRenderer.invoke('whiteboard:list'),
    read: (payload) => ipcRenderer.invoke('whiteboard:read', payload),
    write: (payload) => ipcRenderer.invoke('whiteboard:write', payload),
    create: (payload) => ipcRenderer.invoke('whiteboard:create', payload),
    rename: (payload) => ipcRenderer.invoke('whiteboard:rename', payload),
    delete: (payload) => ipcRenderer.invoke('whiteboard:delete', payload),
    onChange: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('whiteboard:changed', handler);
      return () => ipcRenderer.removeListener('whiteboard:changed', handler);
    },
  },
  // Provider CLI update checker. install() is the ONLY method that changes what
  // is on disk, and nothing in this surface calls it: it exists so a click can.
  cliUpdates: {
    getState: () => ipcRenderer.invoke('cli-updates:get-state'),
    check: () => ipcRenderer.invoke('cli-updates:check'),
    notes: (payload) => ipcRenderer.invoke('cli-updates:notes', payload),
    install: (payload) => ipcRenderer.invoke('cli-updates:install', payload),
    dismiss: (payload) => ipcRenderer.invoke('cli-updates:dismiss', payload),
    configDiff: (payload) => ipcRenderer.invoke('cli-updates:config-diff', payload),
    restoreConfig: (payload) => ipcRenderer.invoke('cli-updates:restore-config', payload),
    onChanged: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('cli-updates:changed', handler);
      return () => ipcRenderer.removeListener('cli-updates:changed', handler);
    },
  },
  projectIcons: {
    list: () => ipcRenderer.invoke('project-icons:list'),
    reveal: () => ipcRenderer.invoke('project-icons:reveal'),
    onUpdate: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('project-icons:update', handler);
      return () => ipcRenderer.removeListener('project-icons:update', handler);
    },
  },
  workers: {
    close: (payload) => ipcRenderer.invoke('worker:close', payload),
  },
  usage: {
    getAll: () => ipcRenderer.invoke('usage:get-all'),
    getPlans: (options) => ipcRenderer.invoke('usage:get-plans', options),
    getLean: () => ipcRenderer.invoke('usage:get-lean'),
    setLean: (mode) => ipcRenderer.invoke('usage:set-lean', mode),
    // One project override's switch, through the same local-only channel.
    setLeanProject: (id, enabled) => ipcRenderer.invoke('usage:set-lean', { project: id, enabled }),
    onUpdate: (listener) => {
      const handler = () => listener();
      ipcRenderer.on('usage:update', handler);
      return () => ipcRenderer.removeListener('usage:update', handler);
    },
  },
  // The machine's commit charge (the number Windows enforces), sampled by
  // main every 30s, with processor and RAM under `load` every 3s; the title
  // bar's gauges read it.
  systemMemory: {
    get: () => ipcRenderer.invoke('system-memory:get'),
    onUpdate: (listener) => {
      const handler = (_event, sample) => listener(sample);
      ipcRenderer.on('system-memory:update', handler);
      return () => ipcRenderer.removeListener('system-memory:update', handler);
    },
  },
  // The browsers agents run without a window: asked only while the Computer card is open.
  hiddenPrograms: {
    look: () => ipcRenderer.invoke('hidden-programs:look'),
    stop: (ids, unusedMs) => ipcRenderer.invoke('hidden-programs:stop', { ids, unusedMs }),
  },
  // Questions from the hook lane (bin/harbor-ask-hook -> main/providers/ask-inbox.js).
  asks: {
    list: () => ipcRenderer.invoke('ask:list'),
    answer: (payload) => ipcRenderer.invoke('ask:answer', payload),
    decline: (payload) => ipcRenderer.invoke('ask:decline', payload),
    onChanged: (listener) => {
      const handler = (_event, list) => listener(list);
      ipcRenderer.on('ask:changed', handler);
      return () => ipcRenderer.removeListener('ask:changed', handler);
    },
  },
  accounts: {
    readEmails: () => ipcRenderer.invoke('accounts:read-emails'),
  },
  // First-run setup. Note what is NOT here: there is no channel that carries a
  // credential in either direction. The wizard points at config homes and
  // starts the vendors' own login commands; Claude, codex and cursor each keep
  // their own sign-in, and Harbor never sees one.
  setup: {
    onPreferences: (listener) => {
      const handler = (_event, prefs) => listener(prefs);
      ipcRenderer.on('preferences:changed', handler);
      return () => ipcRenderer.removeListener('preferences:changed', handler);
    },
    state: () => ipcRenderer.invoke('setup:state'),
    detect: () => ipcRenderer.invoke('setup:detect'),
    readHome: (payload) => ipcRenderer.invoke('setup:read-home', payload),
    catalog: (payload) => ipcRenderer.invoke('setup:catalog', payload),
    geminiHook: (payload) => ipcRenderer.invoke('setup:gemini-hook', payload),
    pickFolder: (payload) => ipcRenderer.invoke('setup:pick-folder', payload),
    login: (payload) => ipcRenderer.invoke('setup:login', payload),
    symlinkPlan: (payload) => ipcRenderer.invoke('setup:symlink-plan', payload),
    symlinkApply: (payload) => ipcRenderer.invoke('setup:symlink-apply', payload),
    preview: (payload) => ipcRenderer.invoke('setup:preview', payload),
    save: (payload) => ipcRenderer.invoke('setup:save', payload),
    savePreferences: (payload) => ipcRenderer.invoke('setup:save-preferences', payload),
    onOpen: (listener) => {
      const handler = () => listener();
      ipcRenderer.on('setup:open', handler);
      return () => ipcRenderer.removeListener('setup:open', handler);
    },
  },
  // Connections: Harbor's own /mcp (main/providers/mcp-connections.js).
  connections: {
    list: (payload) => ipcRenderer.invoke('connections:list', payload),
    signIn: (payload) => ipcRenderer.invoke('connections:sign-in', payload),
    cancel: (payload) => ipcRenderer.invoke('connections:cancel', payload),
    signOut: (payload) => ipcRenderer.invoke('connections:sign-out', payload),
    act: (payload) => ipcRenderer.invoke('connections:act', payload),
    jobs: (payload) => ipcRenderer.invoke('connections:jobs', payload),
    openUrl: (payload) => ipcRenderer.invoke('connections:open-url', payload),
    onUpdate: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('connections:update', handler);
      return () => ipcRenderer.removeListener('connections:update', handler);
    },
  },
  capabilities: {
    get: (payload) => ipcRenderer.invoke('capabilities:get', payload),
    permissionMode: (payload) => ipcRenderer.invoke('capabilities:permission-mode', payload),
    cyclePermissionMode: (payload) => ipcRenderer.invoke('capabilities:cycle-permission-mode', payload),
  },
  terminal: {
    getState: () => ipcRenderer.invoke('terminal:get-state'),
    setVisiblePanes: (panes) => ipcRenderer.invoke('terminal:set-visible-panes', panes),
    focusPane: (payload) => ipcRenderer.invoke('terminal:focus-pane', payload),
    blurPane: (payload) => ipcRenderer.invoke('terminal:blur-pane', payload),
    sendInput: (payload) => ipcRenderer.invoke('terminal:send-input', payload),
    resizePane: (payload) => ipcRenderer.invoke('terminal:resize-pane', payload),
    focusWorkspace: (payload) => ipcRenderer.invoke('terminal:focus-workspace', payload),
    createWorkspace: (payload) => ipcRenderer.invoke('terminal:create-workspace', payload),
    closeWorkspace: (payload) => ipcRenderer.invoke('terminal:close-workspace', payload),
    focusTab: (payload) => ipcRenderer.invoke('terminal:focus-tab', payload),
    createTab: (payload) => ipcRenderer.invoke('terminal:create-tab', payload),
    closeTab: (payload) => ipcRenderer.invoke('terminal:close-tab', payload),
    renameTab: (payload) => ipcRenderer.invoke('terminal:rename-tab', payload),
    onUpdate: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('terminal:update', handler);
      return () => ipcRenderer.removeListener('terminal:update', handler);
    },
    onFrame: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('terminal:frame', handler);
      return () => ipcRenderer.removeListener('terminal:frame', handler);
    },
    onBackfill: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('terminal:backfill', handler);
      return () => ipcRenderer.removeListener('terminal:backfill', handler);
    },
    onReset: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('terminal:reset', handler);
      return () => ipcRenderer.removeListener('terminal:reset', handler);
    },
    onControlState: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('terminal:control-state', handler);
      return () => ipcRenderer.removeListener('terminal:control-state', handler);
    },
  },
  daemon: {
    getBanner: () => ipcRenderer.invoke('daemon:get-banner'),
    details: () => ipcRenderer.invoke('daemon:details'),
    retry: () => ipcRenderer.invoke('daemon:retry'),
    onBanner: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('daemon:banner', handler);
      return () => ipcRenderer.removeListener('daemon:banner', handler);
    },
  },
  orchestration: {
    listRuns: () => ipcRenderer.invoke('orchestration:list-runs'),
    listDelegations: () => ipcRenderer.invoke('orchestration:list-delegations'),
    listSubSessions: (request) => ipcRenderer.invoke('orchestration:list-sub-sessions', request),
    getSession: (id) => ipcRenderer.invoke('orchestration:get-session', { id }),
    getData: (payload) => ipcRenderer.invoke('orchestration:get-data', payload),
    watch: (payload) => ipcRenderer.invoke('orchestration:watch', payload),
    unwatch: () => ipcRenderer.invoke('orchestration:unwatch'),
    watchSummaries: (payload) => ipcRenderer.invoke('orchestration:watch-summaries', payload),
    unwatchSummaries: () => ipcRenderer.invoke('orchestration:unwatch-summaries'),
    kickoffResearch: (payload) => ipcRenderer.invoke('orchestration:kickoff-research', payload),
    kickoffExecute: (payload) => ipcRenderer.invoke('orchestration:kickoff-execute', payload),
    sessionPreview: (payload) => ipcRenderer.invoke('orchestration:session-preview', payload),
    // The team chart: one read, a watch that pushes every change, and pins.
    team: () => ipcRenderer.invoke('orchestration:team'),
    watchTeam: () => ipcRenderer.invoke('orchestration:team-watch'),
    unwatchTeam: () => ipcRenderer.invoke('orchestration:team-unwatch'),
    onTeamUpdate: (callback) => {
      const handler = (_event, team) => callback(team);
      ipcRenderer.on('orchestration:team-update', handler);
      return () => ipcRenderer.removeListener('orchestration:team-update', handler);
    },
    teamPins: () => ipcRenderer.invoke('orchestration:team-pins'),
    teamPin: (id) => ipcRenderer.invoke('orchestration:team-get-pin', { id }),
    pinTeam: (label) => ipcRenderer.invoke('orchestration:team-pin', { label }),
    unpinTeam: (id) => ipcRenderer.invoke('orchestration:team-unpin', { id }),
    onUpdate: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('orchestration:update', handler);
      return () => ipcRenderer.removeListener('orchestration:update', handler);
    },
    onSummaries: (listener) => {
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on('orchestration:summaries', handler);
      return () => ipcRenderer.removeListener('orchestration:summaries', handler);
    },
  },
};

if (process.env.HARBOR_E2E === '1') {
  api.e2e = {
    getLaunchCalls: () => ipcRenderer.invoke('e2e:get-launch-calls'),
    setLink: (payload) => ipcRenderer.invoke('e2e:set-link', payload),
    setAskTranscript: (payload) => ipcRenderer.invoke('e2e:set-ask-transcript', payload),
    emitLaunched: (payload) => ipcRenderer.invoke('e2e:emit-launched', payload),
    getMetrics: () => ipcRenderer.invoke('e2e:get-metrics'),
    sessionOwnerPid: (payload) => ipcRenderer.invoke('e2e:session-owner-pid', payload),
    markInteractive: () => ipcRenderer.invoke('e2e:mark-interactive'),
    quit: () => ipcRenderer.invoke('e2e:quit'),
  };
}

contextBridge.exposeInMainWorld('harbor', Object.freeze(api));
