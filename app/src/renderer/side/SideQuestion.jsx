import React, { useEffect, useRef, useState } from 'react';
import model from './side-model.cjs';
import { Markdown } from '../stage/md.jsx';
import './side.css';

// A question beside the conversation. Draws what side-model says; keeps only the
// words being typed.
export function SideQuestion({
  thread, busy = false, supported = true, reason = '', onAsk, onCancel, onQuote, onClose,
}) {
  const view = model.panelView({
    thread, busy, supported, reason,
  });
  const [draft, setDraft] = useState('');
  const field = useRef(null);
  const list = useRef(null);
  const check = model.canAsk(draft, { busy, supported });
  const last = view.entries.at(-1);

  useEffect(() => { field.current?.focus(); }, [supported]);
  // Newest at the bottom, in view when it arrives.
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [view.entries.length, last?.answer, last?.status]);

  const submit = (event) => {
    event.preventDefault();
    if (!check.ok) return;
    onAsk(check.text);
    setDraft('');
  };
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.target === field.current) submit(event);
  };

  return (
    <section className="sq" aria-label={view.words.title} onKeyDown={onKeyDown}>
      <header className="sq-head">
        <div className="sq-titles">
          <h2 className="sq-title">{view.words.title}</h2>
          <p className="sq-note">{view.words.note}</p>
        </div>
      </header>

      <div className="sq-list" ref={list} aria-live="polite">
        {view.empty ? <p className="sq-empty">{view.empty}</p> : null}
        {view.entries.map((entry) => (
          <article className="sq-entry" key={entry.id}>
            <p className="sq-q">{entry.question}</p>
            {entry.answer ? <div className="sq-a"><Markdown text={entry.answer} preserveBreaks /></div> : null}
            {entry.asking ? (
              <div className="sq-wait">
                <span className="sq-status sq-work">{entry.status}</span>
                <button type="button" className="part-btn" onClick={onCancel}>{view.words.cancel}</button>
              </div>
            ) : null}
            {!entry.asking && entry.status ? <p className={`sq-status${entry.tone ? ` sq-${entry.tone}` : ''}`}>{entry.status}</p> : null}
            {entry.quote ? <button type="button" className="part-link sq-act" onClick={() => onQuote(entry.answer)}>{view.words.quote}</button> : null}
            {entry.again ? <button type="button" className="part-link sq-act" onClick={() => onAsk(entry.question)}>{view.words.again}</button> : null}
          </article>
        ))}
      </div>

      {view.notice ? <p className="sq-foot sq-warn">{view.notice}</p> : null}
      {view.blocked ? <p className="sq-foot">{view.blocked}</p> : null}
      {view.field ? (
        <form className="sq-form" onSubmit={submit}>
          {check.hint ? <p className="sq-hint">{check.hint}</p> : null}
          <textarea
            ref={field}
            className="sq-field"
            rows={2}
            value={draft}
            placeholder={view.field.placeholder}
            aria-label={view.field.placeholder}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="submit" className="part-btn main sq-send" disabled={!check.ok}>{view.words.ask}</button>
        </form>
      ) : null}
    </section>
  );
}
