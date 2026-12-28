'use strict';

// A window that has no session id yet goes by its pane (`pane:` at launch,
// `live:` as a rail row). The pane is the chat, so when the list renames it the
// phone moves with it, and takes the half-typed message along.

const PROVISIONAL = /^(?:pane|live):(.+)$/;

function followedSessionId(activeId, sessions) {
  const paneId = PROVISIONAL.exec(String(activeId || ''))?.[1];
  if (!paneId || sessions.has(activeId)) return null;
  for (const session of sessions.values()) if (session.paneId === paneId) return session.id;
  return null;
}

function moveDraft(storage, from, to) {
  try {
    const text = storage.getItem(`harbor-draft:${from}`);
    if (!text) return;
    if (!storage.getItem(`harbor-draft:${to}`)) storage.setItem(`harbor-draft:${to}`, text);
    storage.removeItem(`harbor-draft:${from}`);
  } catch { /* storage blocked: the draft stays under the old name */ }
}

module.exports = { followedSessionId, moveDraft };
