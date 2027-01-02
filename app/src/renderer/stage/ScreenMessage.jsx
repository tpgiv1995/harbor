import React from 'react';
import './screen-message.css';

export function screenMessage(text) {
  const match = /^\[Harbor screen job [a-f0-9]{24}, (watch|background)(, spoken)?\] Use the portal server screen yourself\. [^\n]+Never retry a stopped action\.\r?\n/.exec(text);
  if (!match) return null;
  const title = match[1] === 'watch' ? 'Watched task' : 'Background task';
  // The inline tool example can be wider than the message. Allow breaks
  // between its fields without adding any spaces to copied instructions.
  const instructions = match[0].trimEnd().split(/(?<=[:,])(?=\S)/);
  return <div className="screen-message">
    <details>
      <summary title="Show the screen instructions" data-copy="skip">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
          <rect x="1.5" y="2.5" width="13" height="9" rx="1.7" /><path d="M8 12v2m-4 0h8" />
        </svg>
        {match[2] ? title + ' by voice' : title}
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </summary>
      <div data-copy="skip">{instructions.map((part, i) => (
        <React.Fragment key={i}>{i > 0 && <wbr />}{part}</React.Fragment>
      ))}</div>
    </details>
    <div>{text.slice(match[0].length)}</div>
  </div>;
}
