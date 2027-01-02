import React, { useEffect, useState } from 'react';
import { SayAll } from '../../../src/renderer/stage/SayAll.jsx';
import { runStateCue } from '../../../src/shared/session-run-state.cjs';
import { quietSince, railStatus } from '../../../src/renderer/sidebar/rail-status.cjs';
import { deviceOf, markSentFrom } from '../../../src/shared/sent-from.cjs';
import { ProjectIcon } from '../rail/ProjectIcon.jsx';

// "Losing wifi" and "I'm back" on the phone: the desktop's own panel and rules (stage/SayAll.jsx, say-all.cjs), with what the
// phone knows of each session. Every send is the message box's own, to a session with a live window; it never wakes one.
const paneOf = (session) => (session.paneId ? { paneId: session.paneId, workspaceId: session.workspaceId || null } : null);

export function SayAllSheet({ kind, client, sessions, headerOf, iconUrl, onClose }) {
  const [failed, setFailed] = useState(() => new Map());
  useEffect(() => client.onChannel('send:status', (next) => {
    if (next?.phase === 'error') setFailed((was) => new Map(was).set(next.sessionId, next.detail));
  }), [client]);
  const send = async (row, text) => {
    const session = sessions.get(row.id);
    const pane = session && paneOf(session);
    if (!pane) return { ok: false, reason: 'Its window has closed' };
    return client.call('session:send', { sessionId: session.id, text: markSentFrom(text, deviceOf(navigator)), images: [], pane,
      detectedHome: session.home, provider: session.provider || 'claude', liveOnly: true }).catch((error) => ({ ok: false, reason: String(error?.message || error) }));
  };
  return <SayAll phone kind={kind} send={send} errorOf={(id) => failed.get(id) || null} onClose={onClose}
    icon={(label) => <ProjectIcon label={label} url={iconUrl(label)} iconClass="say-all-icon" dotClass="say-all-swatch" />}
    input={{ sessions, paneOf, headerOf,
      lightOf: (session) => railStatus({ runState: runStateCue(session), dormant: session.dormant, sinceMs: quietSince(session) }),
      blocked: (session) => runStateCue(session)?.kind === 'blocked' }} />;
}
