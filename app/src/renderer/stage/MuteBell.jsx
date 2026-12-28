import React, { useSyncExternalStore } from 'react';
import { appPreferences, subscribePreferences } from '../app-preferences.cjs';

// A window's own notification switch (main/muted-sessions.js keeps the list). It is
// there only while notifications are on at all: with them off it would switch nothing.
let muted = new Set();
let unsaved = null; // the session whose last change could not be saved
let asked = false;
const listeners = new Set();
const tell = () => { for (const listener of listeners) listener(); };
const send = (change) => window.harbor.session.muted(change).then((list) => {
  if (!Array.isArray(list)) return;
  muted = new Set(list);
  if (change) unsaved = null;
  tell();
}, () => {
  if (change) unsaved = change.sessionId;
  else asked = false; // the list could not be read; the next window asks again
  tell();
});
function subscribe(listener) {
  listeners.add(listener);
  if (!asked) { asked = true; send(); }
  return () => listeners.delete(listener);
}

export function MuteBell({ sessionId }) {
  const on = useSyncExternalStore(subscribePreferences, () => appPreferences().notifications);
  const off = useSyncExternalStore(subscribe, () => muted.has(sessionId));
  const failed = useSyncExternalStore(subscribe, () => unsaved === sessionId);
  if (!on) return null;
  const does = off ? 'Notify me about this window again' : 'Mute notifications for this window';
  const label = failed ? `That was not saved. ${does}` : does;
  return (
    <button
      type="button"
      className={`ico tile-bell${off ? ' off' : ''}`}
      style={failed ? { color: 'var(--err)' } : undefined}
      title={label}
      aria-label={label}
      onClick={(event) => { event.stopPropagation(); send({ sessionId, muted: !off }); }}
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 1.8a4.2 4.2 0 0 0-4.2 4.2v2.5L2.4 11h11.2l-1.4-2.5V6A4.2 4.2 0 0 0 8 1.8Z" />
        <path d="M6.3 13a1.8 1.8 0 0 0 3.4 0" />
        {off ? <path d="M2.5 2.5l11 11" /> : null}
      </svg>
    </button>
  );
}
