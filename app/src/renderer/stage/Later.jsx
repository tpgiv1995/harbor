import React, { useState, useEffect, useRef, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { planRowFor, sessionUsage } from '../folder-summary.cjs';
import later from './later.cjs';
import './later.css';

const change = (request) => window.harbor.session.later(request).catch((error) => ({ ok: false, reason: error.message }));

function Editor({ profiles, item, close, onSaved }) {
  const [date, setDate] = useState(() => later.localTime(item.at || Date.now() + 3600000));
  const [quick] = useState(() => later.quick());
  const [reset, setReset] = useState(0);
  const [choices, setChoices] = useState([]);
  const [text, setText] = useState(item.text);
  const field = useRef(null);
  useLayoutEffect(() => later.focusMessage(field.current), []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    window.harbor.usage.getPlans().then(({ plans }) => {
      const profile = profiles.find((p) => p.id === item.home || p.configHome === item.home);
      const row = planRowFor(plans, item.provider || 'claude', profile || { id: item.home });
      if (live) setChoices(later.resets(sessionUsage(row, item.sessionId)));
    }).catch(() => {});
    return () => { live = false; };
  }, [item.home, item.provider, item.sessionId, profiles]);
  useEffect(() => {
    const exit = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    window.addEventListener('keydown', exit, true);
    return () => window.removeEventListener('keydown', exit, true);
  }, [close]);
  const save = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const result = await change({ ...item, action: 'put', text, at: reset || Date.parse(date) });
    setBusy(false);
    if (!result.ok) { setError(result.reason); return; }
    if (!item.id) onSaved(item);
    close();
  };
  return createPortal(<div className="later-layer">
    <form className="later-form" role="dialog" aria-label="Send later" onSubmit={save}>
      <strong>Send later · {item.title}</strong>
      <textarea ref={field} rows={4} aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} />
      {item.attachments.length > 0 && <span>Attachments · {item.attachments.length}</span>}
      <label>At <input type="datetime-local" value={date} onChange={(e) => { setDate(e.target.value); setReset(0); }} /></label>
      <div>{quick.map(({ label, at }) => <button key={label} type="button" aria-pressed={reset === at}
        onClick={() => { setDate(later.localTime(at)); setReset(at); }}>{label}</button>)}</div>
      {choices.map(({ label, at }) => <button key={label + at} type="button" aria-pressed={reset === at}
        onClick={() => { setDate(later.localTime(at)); setReset(at); }}>{label} · {later.dateLabel(at)}</button>)}
      {error && <span role="alert">{error}</span>}
      <div><button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" disabled={busy}>{item.id ? 'Save changes' : 'Schedule'}</button></div>
    </form>
  </div>, document.body);
}

// The scheduled messages, for every window: { items, error, act }.
export function useLater(onTake) {
  const [data, set] = useState({ items: [] });
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    const off = window.harbor.session.onLater((update) => { current = false; set(update); });
    change({ action: 'list' }).then((list) => {
      if (current) set(list.ok ? list : { items: [], fault: list.reason });
    });
    return () => { current = false; off(); };
  }, []);
  const act = async (item, action) => {
    setError('');
    const answer = await change({ action, id: item.id, sessionId: item.sessionId });
    if (!answer.ok) setError(answer.reason);
    else if (action === 'remove') onTake(answer.row);
  };
  return { items: data.items, error: data.fault || error, act };
}

export function LaterEditor({ profiles, editor, edit, onSaved }) {
  return editor ? <Editor key={editor.id || editor.sessionId} profiles={profiles} item={editor} onSaved={onSaved} close={() => edit(null)} /> : null;
}

export function LaterRows({ scheduled: { error, act }, rows, sessionId, sessions, edit }) {
  return <section className="later-list" aria-label="Scheduled messages">
      {error && <div role="alert">{error}</div>}
      {rows.map((row) => {
        const title = sessions.get(row.sessionId)?.title || row.sessionId;
        return <div key={row.id} className="later-row">
          <span>{row.state === 'sending' ? 'Sending' : later.dateLabel(row.at)}</span>
          <b title={row.text}>{row.sessionId !== sessionId && title + ' · '}{row.text || 'Attachments'}</b>
          {row.reason && <span role="status">{row.reason}</span>}
          {row.state !== 'sending' && <>
            {row.state === 'ask' && <button type="button" onClick={() => act(row, 'send')}>Send now</button>}
            <button type="button" onClick={() => edit({ ...row, title })}>Edit</button>
            <button type="button" onClick={() => act(row, 'remove')}>Take back</button>
          </>}
        </div>;
      })}
  </section>;
}
