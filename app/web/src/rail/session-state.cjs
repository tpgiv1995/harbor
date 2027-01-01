'use strict';

// A light is a small, replaceable update for one live session. Do not let
// it travel to a new pane, move a row, or overwrite a newer snapshot.
function withSessionState(model, event) {
  if (!event?.sessionId || !event.paneId || !Number.isFinite(event.at)) return model;
  for (const project of model?.projects || []) {
    const row = project.sessions?.find(s => s.id === event.sessionId && s.paneId === event.paneId);
    if (!row?.isLive || row.provider && row.provider !== 'claude' || row.claudeLineAt >= event.at) continue;
    const next = { ...row, agentStatus: event.status, waits: event.status === 'blocked', claudeLine: true, claudeLineAt: event.at };
    const sessions = project.sessions.map(s => s === row ? next : s);
    return { ...model, projects: model.projects.map(p => p === project ? { ...p, sessions } : p) };
  }
  return model;
}
module.exports = { withSessionState };
