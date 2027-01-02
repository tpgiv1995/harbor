'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { sharedDataDir } = require('../../shared/tasks-file.cjs');
const { createScreen } = require('./service.cjs');
const { sessionForProcess, listen } = require('./peer.cjs');
const { createHost } = require('./host.cjs');

function find(sidebar, match) {
  for (const project of sidebar.getState()?.model?.projects || []) {
    const session = project.sessions.find(s => s.isLive && s.paneId && match(s));
    if (session) return session;
  }
  return null;
}

function screenSession(sidebar, id) {
  const pane = /^(?:live|pane):([^:]+)$/.exec(id || '')?.[1];
  return find(sidebar, row => pane ? row.paneId === pane : row.id === id);
}

function windowsForVoice(windows, last) {
  return windows.map(w => ({ ...w, preferred: !w.remote && (w.id === last ||
    (typeof last === 'number' && w.previous === true)) }))
    .sort((a, b) => Number(!!a.pinned) - Number(!!b.pinned));
}

// WM_ACTIVATE can omit the HWND across input queues. WM_ACTIVATEAPP
// supplies the prior GUI thread. Resolve its active HWND only on demand.
// The top of the Z order may just be a pinned utility.
function lastWindow(window) {
  let previous = null;
  window.hookWindowMessage?.(0x1c, (w, l) => {
    previous = w[0] && l.length >= 4 ? l.readUInt32LE(0) || null : null;
  });
  window.hookWindowMessage?.(6, (w, l) => {
    if (!w[0]) { previous = null; return; }
    const value = l.length >= 4 && l.readUInt32LE(0);
    if (value) previous = 'w-' + value;
  });
  return () => previous;
}

async function desktopScreen({ allowed, sender, sidebar, readOnly, notify, directory = sharedDataDir(), adapter, name,
  last = () => null }) {
  const off = {
    owner: ({ action } = {}) => action === 'get' ? { ok: true, configured: false } :
      { ok: false, reason: 'Set up screen control on Windows first. See the Screen control section in the Harbor setup guide.' },
    close() {},
  };
  if (process.platform !== 'win32' || (!allowed && !adapter)) return off;
  if (!adapter) {
    try {
      const config = JSON.parse(await fs.readFile(path.join(directory, 'screen.json'), 'utf8'));
      if (![config.guard, config.deskdive, config.appdesk].every(file => typeof file === 'string' && path.isAbsolute(file)) ||
          !/^[a-f0-9]{64}$/.test(config.guardHash)) return off;
      adapter = createHost(config);
    } catch { return off; }
  }
  let delivering = false;
  const service = createScreen({
    configured: true, launch: adapter.launch, stateChanged: notify,
    windows: async () => {
      const active = last();
      return windowsForVoice(await adapter.windows(active), active);
    },
    eligible: id => {
      const row = screenSession(sidebar, id);
      return !!row && !readOnly(row) && !sidebar.isDelegated(id) && !sidebar.isDelegatedPane(row.paneId);
    },
    target: async sessionId => {
      const initial = sessionId && screenSession(sidebar, sessionId);
      if (!initial || !await sidebar.sure({ sessionId, paneId: initial.paneId })) return null;
      const row = screenSession(sidebar, sessionId);
      if (!row || initial.paneId !== row.paneId || readOnly(row) || sidebar.isDelegated(row.id) || sidebar.isDelegatedPane(row.paneId)) return null;
      return { sessionId: row.id, paneId: row.paneId, provider: row.provider || 'claude', workspaceId: row.workspaceId || null,
        working: row.agentStatus === 'working' || row.agentStatus === 'blocked' };
    },
    fromPane: pane => find(sidebar, s => s.paneId === pane)?.id,
    deliver(row, text) {
      // send enqueues synchronously. Exempt only this one enqueue, never
      // another message arriving while this one's confirmation is pending.
      delivering = true;
      try {
        return sender.send({
          sessionId: row.sessionId, provider: row.provider, liveOnly: true, strictTarget: true, onlyPane: row.paneId,
          pane: { paneId: row.paneId, workspaceId: row.workspaceId }, text,
        });
      } finally { delivering = false; }
    },
  });
  let endpoint;
  try {
    endpoint = await listen({
      name, paneFor: pid => sessionForProcess(pid, sidebar.getLivePaneIds()), invoke: service.agent,
    });
  } catch { service.close(); return off; }
  const submitted = (id, pane) => { if (!delivering) service.submitted(id, pane); };
  sender.emitter.on('submitted', submitted);
  const drop = ({ paneId }) => service.drop(paneId);
  sidebar.emitter.on('pane-closed', drop);
  sidebar.emitter.on('panes-changed', notify);
  sidebar.emitter.on('provider-session-linked', notify);
  return {
    owner: service.owner, interrupt: service.interrupt, status: service.status,
    close() {
      sidebar.emitter.off('pane-closed', drop);
      sidebar.emitter.off('panes-changed', notify);
      sidebar.emitter.off('provider-session-linked', notify);
      sender.emitter.off('submitted', submitted);
      service.close();
      endpoint.close();
    },
  };
}
module.exports = { desktopScreen, screenSession, windowsForVoice, lastWindow };
