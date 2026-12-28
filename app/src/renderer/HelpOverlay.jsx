import { createPortal } from 'react-dom';
import guide from './guide.cjs';
import React, { useEffect } from 'react';

// The whole app on one glass screen: open with F1, the titlebar ?, or the menu.
// This is the 5-minute onboarding surface; keep it accurate and keep it short.
// Every claim here must match real behavior (no aspirational copy).
function Key({ children }) {
  return <kbd className="help-key">{children}</kbd>;
}

export function HelpOverlay({ onClose }) {
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return createPortal(
    <div className="help-overlay" role="dialog" aria-modal="true" aria-label="Quick guide">
      <button type="button" tabIndex={-1} className="help-backdrop" aria-label="Close guide" onClick={onClose} />
      <div className="help-panel">
        <div className="help-head">
          <h2 className="help-title">Quick guide</h2>
          <span className="help-sub">Harbor</span>
          <button type="button" className="help-close" onClick={onClose}>Close</button>
        </div>
        <div className="guide-keys" role="group" aria-label="Keyboard shortcuts">
          {guide.keys.map(([key, action]) => <div key={key}><Key>{key}</Key><span>{action}</span></div>)}
        </div>
        <div className="help-grid">
          <section><h3>Six views</h3>
            {guide.views.map(([title, detail]) => <p key={title}><strong>{title}</strong> · {detail}</p>)}
          </section>
          {guide.topics.map(([title, lines]) => <section key={title}>
            <h3>{title}</h3>
            {lines.map((line) => <p key={line}>{line}</p>)}
          </section>)}
        </div>
      </div>
    </div>, document.body
  );
}
