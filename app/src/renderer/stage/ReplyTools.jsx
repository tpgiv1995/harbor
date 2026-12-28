import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import './step-rows.css';
import { HeaderIcon } from '../Marks.jsx';
import model from './reply-tools.cjs';
import sinceLine from './since-line.cjs';

// Two tools of a conversation, for the desktop: copy
// a message whole (a reply or a prompt), and get back to the newest one.

// Copies the message the way selecting it and pressing Ctrl+C does: the same copy
// event reaches the conversation's own handler (copy-flavors.cjs), so it pastes
// with its formatting. The person's own selection is put back afterwards.
// A reply holds its own foot, which stays out; a prompt stands right before its line.
function copyMessage(button) {
  const foot = button.closest('.conv-reply-foot, .conv-turn-meta');
  const reply = button.closest('.conv-assistant');
  const message = reply || foot?.previousElementSibling;
  const selection = globalThis.getSelection?.();
  if (!message || !foot || !selection) return false;
  const kept = Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange());
  const range = document.createRange();
  range.selectNodeContents(message);
  if (reply) range.setEndBefore(foot);
  selection.removeAllRanges();
  selection.addRange(range);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  selection.removeAllRanges();
  for (const each of kept) selection.addRange(each);
  return ok;
}

export function CopyMessage({ onQuote, what = 'reply', when = '' }) {
  const [state, setState] = useState('idle');

  const says = state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy' : `Copy this ${what}`;
  // They stand where the message's time is and take its place under the pointer, so they need no room and lie on no words.
  // The time's own tooltip (the full date, what the task spent) is the second line of theirs.
  return (
    <span className="conv-tools">
      <button type="button" className={`conv-tool${state === 'copied' ? ' done' : state === 'failed' ? ' failed' : ''}`} data-tool="copy" data-copy="skip"
        onBlur={() => setState('idle')} onMouseLeave={() => setState('idle')} title={[says, when].filter(Boolean).join('\n')} aria-label={says}
        onClick={(event) => setState(copyMessage(event.currentTarget) ? 'copied' : 'failed')}>
        <HeaderIcon name={state === 'copied' ? 'check' : state === 'failed' ? 'close' : 'copy'} size={14} />
      </button>
      {onQuote && <button type="button" className="conv-tool" data-tool="quote" data-copy="skip" title={['Quote in the message box', when].filter(Boolean).join('\n')} aria-label={`Quote this ${what}`} onClick={onQuote}>
        <HeaderIcon name="quote" size={14} />
      </button>}
    </span>
  );
}


// Whether the window stands well above its newest message, and how many messages
// arrived since it left. `measure` runs on every scroll; a step that opens or a
// reply that grows moves the end without one, so it runs after each render too.
export function useAwayFromLatest({ scrollRef, blocks, follow, showPx }) {
  const [away, setAway] = useState(false);
  const lastSeen = useRef(null);
  const measure = useCallback(() => {
    const node = scrollRef.current;
    if (!node || node.clientHeight === 0) return;
    setAway(model.awayFromEnd(node, showPx));
  }, [scrollRef, showPx]);
  useLayoutEffect(measure);
  if (!away) lastSeen.current = blocks.length ? blocks[blocks.length - 1].key : null;
  const unseen = away ? model.newMessages(blocks, lastSeen.current) : 0;
  const jump = useCallback(() => { setAway(false); follow(); }, [follow]);
  return { away, unseen, measure, jump };
}

// One press reads back at most this many pages (80 messages each) to find where the new part starts.
const MOST_PAGES = 60;

// The way to the "New since you looked" line, in every window whose line is out of sight. Someone
// looking at the window (`looking`) is done with it once the line has been on the screen, by this
// button or by scrolling, and what arrives under their eyes is no reason for it. In the other windows
// it stands as long as the line is out of sight. `pages` is the window's earlier part; `short` says the
// new part starts before what is loaded, and then a press reads back to it first.
export function useSinceLine({ sessionId, scrollRef, since, looking, first, locate, pages, short, arrived }) {
  const line = useRef(null);
  const back = useRef({});
  const read = useRef(0);
  const [side, setSide] = useState(null);
  const [seeking, setSeeking] = useState(false);
  if (back.current.since !== since || back.current.looking !== looking) {
    back.current = { since, looking, at: looking ? Date.now() : Infinity, reached: false };
  }
  const anchor = first?.key;
  const open = Boolean(anchor) && Date.parse(first.ts) <= back.current.at;
  const measure = useCallback(() => {
    const node = scrollRef.current;
    if (!node || node.clientHeight === 0) return;
    const offer = open && line.current && !back.current.reached;
    const where = offer ? model.lineSide(line.current.getBoundingClientRect(), node.getBoundingClientRect()) : null;
    if (offer && !where && !short && looking) back.current.reached = true;
    if (offer && !back.current.reached) sinceLine.offered.add(sessionId); else sinceLine.offered.delete(sessionId);
    // In a grid so dense that a conversation shows a sliver, there is no room for the button.
    setSide(node.clientHeight < 48 ? null : where);
  }, [scrollRef, open, short, looking, sessionId]);
  useLayoutEffect(measure);
  useEffect(() => () => { sinceLine.offered.delete(sessionId); }, [sessionId]);
  // The place held is the message under the line, which stays when the line goes.
  const go = useCallback(() => {
    const row = line.current?.nextElementSibling;
    if (row) locate(anchor, 16 + row.getBoundingClientRect().top - line.current.getBoundingClientRect().top);
    measure();
    arrived();
  }, [locate, anchor, measure, arrived]);
  const { busy, error, load, rows } = pages;
  useEffect(() => {
    if (!seeking) return;
    if (short && !error && read.current < MOST_PAGES) {
      if (!busy) { read.current += 1; load(); }
      return;
    }
    read.current = 0;
    go();
    setSeeking(false);
  }, [seeking, short, busy, error, load, rows.length, go]);
  const jump = useCallback(() => { if (short) setSeeking(true); else go(); }, [short, go]);
  return { line, side, measure, jump, seeking };
}

export function JumpToLatest({ away, unseen, jump, since }) {
  if (!away && !since?.side) return null;
  return (
    <div className="conv-jump-dock" data-copy="skip">
      {since?.side && <button type="button" className="conv-jump conv-jump-since" disabled={since.seeking} onClick={since.jump} title="Go to where the new messages start" aria-label="Jump to new since you looked">
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d={since.side === 'above' ? 'M8 13V3.5M3.5 7.5 8 3l4.5 4.5' : 'M8 3v9.5M3.5 8.5 8 13l4.5-4.5'} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        <span>{since.seeking ? 'Reading…' : <>New<span className="conv-jump-more"> since you looked</span></>}</span>
      </button>}
      {away && <button type="button" className="conv-jump" onClick={jump} aria-label={unseen ? `Jump to latest, ${unseen} new` : 'Jump to latest'}>
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 3v9.5M3.5 8.5 8 13l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        {unseen ? `${unseen} new` : 'Latest'}
      </button>}
    </div>
  );
}
