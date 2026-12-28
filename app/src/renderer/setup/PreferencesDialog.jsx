import React, { useEffect, useRef, useState } from 'react';
import './setup.css';
import { createPortal } from 'react-dom';
import { PreferencesCard } from './PreferencesCard.jsx';
import { appPreferences, subscribePreferences } from '../app-preferences.cjs';

// The app menu's Preferences: the same card the setup wizard shows, on its own,
// because the wizard rewrites the whole config on Finish and nobody should have
// to walk seven screens to turn one thing on. Each click saves at once, and main
// changes only the `preferences` block of the file (setup:save-preferences).
export function PreferencesDialog({ onClose, save }) {
  const [prefs, setPrefs] = useState(() => appPreferences());
  useEffect(() => subscribePreferences(() => setPrefs(appPreferences())), []);
  const [problem, setProblem] = useState(null);

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  // One save at a time, in click order. The switches show the click at once and
  // settle on what was saved when the last one has answered.
  const last = useRef(0);
  const setPref = async (change) => {
    const ticket = ++last.current;
    setPrefs((shown) => ({ ...shown, ...change }));
    const result = await save(change);
    if (ticket !== last.current) return;
    setProblem(result?.ok ? null : 'Not saved. ' + (result?.reason || 'Harbor did not answer'));
    setPrefs(appPreferences());
  };

  return createPortal(
    <div className="help-overlay share-preferences" role="dialog" aria-modal="true" aria-label="Preferences">
      <button type="button" tabIndex={-1} className="help-backdrop" aria-label="Close preferences" onClick={onClose} />
      <div className="help-panel prefs-panel">
        <div className="help-head">
          <h2 className="help-title">Preferences</h2>
          <span className="help-sub">All off by default. Each change is saved at once.</span>
          <button type="button" className="help-close" onClick={onClose} autoFocus>Close</button>
        </div>
        {problem ? <p className="prefs-problem" role="alert">{problem}</p> : null}
        <PreferencesCard prefs={prefs} setPref={setPref} />
      </div>
    </div>, document.body
  );
}
