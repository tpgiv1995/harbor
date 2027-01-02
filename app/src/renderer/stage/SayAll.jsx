import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ProjectIcon } from './ProjectIcon.jsx';
import { Caret, CheckMark, CloseMark } from '../Marks.jsx';
import say from './say-all.cjs';
import './say-all.css';

// "Losing wifi" and "I'm back" from the message box's Commands list: one message to the ticked open sessions.
// Every rule is in say-all.cjs. `input` is what say.roster() reads, taken fresh on each render; `send(row, words)`
// is the command bar's send to that one session; `errorOf(id)` is a send that was found to have failed afterwards.
// The phone hands in its own `icon` and stands as a sheet (`phone`).
export function SayAll({ kind, input, send, errorOf, onClose, phone = false, icon = (label) => <ProjectIcon label={label} iconClass="say-all-icon" dotClass="say-all-swatch" /> }) {
  const [told] = useState(() => say.loadTold(window.localStorage));
  const { open, closed } = say.roster({ ...input, kind, told });
  const [ticks, setTicks] = useState(() => new Set(say.defaultTicks(kind, open, told)));
  const [words, setWords] = useState(() => say.loadText(kind, window.localStorage));
  const [results, setResults] = useState(() => new Map());
  const [running, setRunning] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const stop = useRef(false);
  const card = useRef(null);
  const rows = useRef(new Map());
  rows.current = new Map(open.map((row) => [row.key, row]));

  // Rows keep the place they had when the panel opened: nothing slides under the pointer while states change, and
  // one whose window closes after its turn stays, with what happened to it.
  const order = useRef([]);
  for (const row of open) if (!order.current.includes(row.key)) order.current.push(row.key);
  const shown = order.current.map((key) => {
    const result = results.get(key) || null;
    const live = rows.current.get(key);
    const row = live || result?.row;
    if (!row) return null;
    const late = result?.state === 'sent' ? errorOf(row.id) : null;
    return { row, gone: !live, result: late ? { state: 'skipped', reason: late } : result };
  }).filter(Boolean);

  const state = (entry) => entry.result?.state;
  const picked = shown.filter((e) => !e.gone && ticks.has(e.row.key) && !['sent', 'sending', 'waiting'].includes(state(e)));
  const tally = (name) => shown.filter((e) => state(e) === name).length;
  const sent = tally('sent');
  const skipped = tally('skipped');
  const waiting = tally('waiting');
  const pending = waiting + tally('sending');
  const closable = !running || waiting === 0;

  const close = useRef(onClose);
  close.current = () => { if (closable) onClose(); };
  useEffect(() => {
    card.current?.focus();
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.dispatchEvent(new Event('harbor-focus-composer'));
    };
  }, []);

  const write = (text) => { setWords(text); say.saveText(kind, text, window.localStorage); };
  const tick = (key, on) => setTicks((prev) => { const next = new Set(prev); if (on) next.add(key); else next.delete(key); return next; });

  const run = async () => {
    if (running || !picked.length || !words.trim()) return;
    const text = words;
    const started = new Map(picked.map((e) => [e.row.key, e.row]));
    const record = (key, outcome) => {
      const row = rows.current.get(key) || started.get(key);
      if (outcome.state === 'sent') {
        const held = say.loadTold(window.localStorage);
        say.saveTold(kind === 'wifi' ? say.addTold(held, row) : say.answerTold(held), window.localStorage);
      }
      setResults((prev) => new Map(prev).set(key, { ...outcome, row }));
    };
    stop.current = false;
    setRunning(true);
    setResults((prev) => {
      const next = new Map(prev);
      for (const [key, row] of started) next.set(key, { state: 'waiting', row });
      return next;
    });
    await say.sendInTurn([...started.keys()], {
      skip: (key) => (rows.current.has(key) ? rows.current.get(key).skip : 'Its window has closed'),
      send: (key) => send(rows.current.get(key), text),
      report: record,
      stopped: () => stop.current,
    });
    setRunning(false);
  };

  const summary = running ? `Sending: ${(sent + skipped).toLocaleString('en-US')} of ${(sent + skipped + pending).toLocaleString('en-US')} done`
    : [sent ? `Sent to ${say.count(sent, 'session')}.` : '', skipped ? `${say.count(skipped, 'session')} skipped.` : ''].filter(Boolean).join(' ');
  const done = !running && sent > 0 && picked.length === 0;
  const { title } = say.KINDS[kind];

  return createPortal(
    <div className={`say-all-layer${phone ? ' phone' : ''}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close.current(); }}>
      <div className="say-all" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={card}>
        <div className="say-all-head">
          <h2>{title}</h2>
          <span>{say.count(open.length, 'open session')}</span>
          <button type="button" className="say-all-x" aria-label="Close" title="Close" disabled={!closable} onClick={() => close.current()}><CloseMark /></button>
        </div>
        <div className="say-all-list">
          {shown.length === 0 ? <div className="say-all-none">No session is open.</div> : null}
          {shown.map(({ row, gone, result }) => (
            <label key={row.key} className="say-all-row" data-session-id={row.id} data-result={result?.state || undefined}>
              <input type="checkbox" checked={result?.state === 'sent' || ticks.has(row.key)}
                disabled={gone || ['sent', 'sending', 'waiting'].includes(result?.state)}
                onChange={(event) => tick(row.key, event.target.checked)} />
              <span className="say-all-pj">{icon(row.project)}</span>
              <span className="say-all-name">{row.title}</span>
              <span className="say-all-state"><span className={`sr-d ${row.state.light}`} aria-hidden="true" />{row.state.label}</span>
              {result ? (
                <span className={`say-all-note ${result.state}`} role="status">
                  {result.state === 'sent' ? <><CheckMark /><span>Sent</span></>
                    : result.state === 'sending' ? 'Sending…'
                      : result.state === 'waiting' ? 'Waiting its turn'
                        : `Skipped: ${result.reason}`}
                </span>
              ) : null}
            </label>
          ))}
          {closed.length ? (
            <div className="say-all-closed">
              <button type="button" aria-expanded={showClosed} onClick={() => setShowClosed((on) => !on)}>
                <Caret right={!showClosed} /><span>{`Not open: ${say.count(closed.length, 'session')}`}</span>
              </button>
              {showClosed ? closed.map((row) => (
                <div key={row.id} className="say-all-row off">
                  <span className="say-all-pj">{icon(row.project)}</span>
                  <span className="say-all-name">{row.title}</span>
                  <span className="say-all-state">{row.why}</span>
                </div>
              )) : null}
            </div>
          ) : null}
        </div>
        <label className="say-all-message">
          <span>Message</span>
          <textarea value={words} onChange={(event) => write(event.target.value)} />
        </label>
        <div className="say-all-foot">
          <span className="say-all-summary" role="status">{summary}</span>
          {done ? <button type="button" className="say-all-go" onClick={onClose}>Done</button> : <>
            {running && waiting > 0 ? <button type="button" onClick={() => { stop.current = true; }}>Stop</button>
              : <button type="button" onClick={onClose}>{running || sent ? 'Close' : 'Cancel'}</button>}
            <button type="button" className="say-all-go" disabled={running || !picked.length || !words.trim()} onClick={run}>
              {running ? 'Sending…' : say.sendLabel(picked.length)}
            </button>
          </>}
        </div>
      </div>
    </div>, document.body,
  );
}
