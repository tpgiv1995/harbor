import React, { memo } from 'react';
import { Markdown } from './md.jsx';
import messageTimes from './message-time.cjs';
import peer from './peer-message.cjs';
import './peer-message.css';

// What another session wrote to this one: one line until somebody wants the rest.
// Sessions that work together send each other long notes, and at full size those
// notes were most of what a conversation showed.
export const PeerMessage = memo(function PeerMessage({ block, open, onToggle, note = null, noteTitle = null, children = null }) {
  const { lead, body } = peer.parts(block.text, block.peerFrom || '');
  const from = block.peerFrom || 'Another session';
  const time = messageTimes.messageTime(block.ts);
  return (
    <div className={`conv-peer${open ? ' open' : ''}`} data-anchor={block.key}>
      <button type="button" className="conv-peer-head" aria-expanded={open} title={body} onClick={(event) => onToggle(`step:${block.key}`, event.currentTarget)}>
        <svg className="conv-peer-mark" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M2.5 3h11v7.5H7L4 13v-2.5H2.5z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
        <span className="conv-peer-name">{from}</span>
        {open ? null : <span className="conv-peer-lead">{lead}</span>}
        {note ? <span className="conv-peer-note" title={noteTitle || undefined}>{note}</span> : null}
        {time ? <time className="conv-peer-time" title={[noteTitle, time.title].filter(Boolean).join('\n')}>{time.label}</time> : null}
        <svg className="conv-act-caret" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open ? <div className="conv-peer-body"><Markdown text={body} preserveBreaks /></div> : null}
      {children}
    </div>
  );
});
