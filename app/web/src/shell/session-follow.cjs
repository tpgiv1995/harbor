'use strict';

// A window that has no session id yet goes by its pane (`pane:` at launch,
// `live:` as a rail row). The pane is the chat, so when the list renames it the
// phone moves with it, and takes the half-typed message along.

const PROVISIONAL = /^(?:pane|live):(.+)$/;

const switches = row => row?.provider === 'gemini' || (row?.provider === 'claude' && Boolean(row.claudeLine));

function followedSessionId(activeId, sessions, previous) {
  if (previous?.id === activeId && previous?.paneId && !sessions.get(activeId)?.paneId) {
    for (const row of sessions.values()) if (switches(row) && row.provider === previous.provider && row.paneId === previous.paneId) return row.id;
  }
  const paneId = PROVISIONAL.exec(String(activeId || ''))?.[1];
  if (!paneId || sessions.has(activeId)) return null;
  for (const session of sessions.values()) if (session.paneId === paneId) return session.id;
  return null;
}

// The words written under the old name go to the new one. Words that wait there already stay, behind them: a message on its way
// begins with its own words, and only there can they be taken out again.
function moveDraft(storage, from, to) {
  try {
    const text = storage.getItem(`harbor-draft:${from}`);
    if (!text) return;
    const waiting = storage.getItem(`harbor-draft:${to}`);
    storage.setItem(`harbor-draft:${to}`, waiting && waiting !== text ? `${text}\n\n${waiting}` : text);
    storage.removeItem(`harbor-draft:${from}`);
  } catch { /* storage blocked: the draft stays under the old name */ }
}

// The chats besides the open one that have got their lasting name, as [from, to]: what was written in them, and what is on its way
// from them, goes to it. One whose lasting name is open right now waits until it is not: that box would write over it.
function renamedChats(sessions, ids, open) {
  return [...new Set(ids)].map((id) => [id, id === open ? null : followedSessionId(id, sessions)]).filter(([, to]) => to && to !== open);
}
function unnamedDrafts(storage) {
  try { return Object.keys(storage).map((key) => /^harbor-draft:((?:pane|live):.+)$/.exec(key)?.[1]).filter(Boolean); } catch { return []; }
}

// A direct Claude's /clear and Gemini's /clear, /fork, and /resume give a window another conversation. What stands in its box belongs to the window, so it
// goes along, as on the desktop; a draft the other conversation already has stays, and then this one waits where it was written.
const goesAlong = ({ provider, claudeLine, from, to, waiting }) => switches({ provider, claudeLine }) && Boolean(from) && from === to && !waiting;

// The screen of a chat is built once per chat. A window that goes on to another conversation keeps it: built anew, the box
// lost its words, its caret, and the keyboard under the thumbs of whoever was writing. `kept` is what this returned before.
// One that has a draft of its own is built anew: two texts have no place in one box.
// A new chat that gets its name is the same chat, in every provider's window.
function chatMount(kept, session, activeId, waiting = '') {
  const unnamed = PROVISIONAL.exec(String(activeId || ''))?.[1] || null;
  const pane = unnamed || (switches(session) || PROVISIONAL.test(String(kept?.id || '')) ? session?.paneId || null : null);
  if (pane && !waiting && kept?.id !== activeId && PROVISIONAL.exec(String(kept?.id || ''))?.[1] === pane) return { ...kept, id: activeId, pane: unnamed || switches(session) ? pane : null };
  if (kept?.id === activeId) return pane && pane !== kept.pane ? { ...kept, pane } : kept;
  if (goesAlong({ provider: session?.provider, claudeLine: session?.claudeLine, from: kept?.pane, to: pane, waiting })) return { ...kept, id: activeId, pane };
  // Numbered: the box that began under this chat can have gone on to another one, and is not the one to come back to.
  const built = (kept?.built || 0) + 1;
  return { id: activeId, pane, built, key: `chat:${activeId || ''}:${built}` };
}

function draftOf(id) {
  try { return localStorage.getItem(`harbor-draft:${id}`) || ''; } catch { return ''; }
}

module.exports = { followedSessionId, renamedChats, unnamedDrafts, moveDraft, goesAlong, chatMount, draftOf };
