import React, { useEffect, useRef, useState } from 'react';
import hits from './message-hits.cjs';
import './messages.css';

const none = { rows: [], next: null };
const waiting = { ...none, loading: true, pending: true };
const label = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', gemini: 'Gemini' };
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

// A late answer, even to the same query before a backspace, never
// replaces the newer one. Each page uses the last row's cursor.
export function useMessageSearch(query, read, catalog) {
  const [state, set] = useState(none);
  const current = useRef();
  const latest = useRef(catalog);
  latest.current = catalog;
  const [retry, refresh] = useState(0);
  useEffect(() => {
    if (!query) { set(none); return undefined; }
    const ticket = {};
    current.current = ticket;
    const load = async page => {
      if (ticket !== current.current || ticket.loading) return;
      ticket.loading = true;
      if (page.next) set({ ...page, loading: true });
      const started = latest.current;
      let result;
      try { result = await read(query, page.next); } catch { /* tell the reader below */ }
      if (ticket !== current.current) return;
      ticket.loading = false;
      // A result missing its session during startup is not a miss.
      // Retry on the next list, including one that arrived in flight.
      ticket.awaitList = result?.merging || result?.preparing;
      if (ticket.awaitList && started !== latest.current) { load(page); return; }
      if (!result?.ok) set({ ...page, query, retry, failed: true, preparing: result?.preparing });
      else set({ ...result, query, retry, rows: [...page.rows, ...result.rows] });
    };
    ticket.load = load;
    ticket.listed = () => { if (ticket.awaitList && !ticket.loading) load(none); };
    const timer = setTimeout(() => load(none), 18);
    return () => { clearTimeout(timer); current.current = null; };
  }, [query, read, retry]);
  useEffect(() => { current.current?.listed(); }, [catalog]);
  const page = !query ? none : state.query === query && state.retry === retry ? state
    : { ...waiting, rows: state.rows, query: state.query };
  return { ...page, more: () => current.current?.load(page), retry: () => refresh(n => n + 1) };
}

export function messageStatus(page) {
  if (page.merging) return 'Loading conversations…';
  if (page.preparing) return 'Preparing conversation search.';
  if (page.failed) return 'Messages could not be searched.';
  if (page.loading) return page.rows.length ? '' : 'Searching messages…';
  if (page.progress?.paused === 'space') return 'Indexing paused. Free some disk space and try again.';
  const { remaining, unread, total } = page.progress || {};
  if (remaining > 0) return 'Indexing older chats. ' + Math.max(0, total - remaining).toLocaleString() + ' of ' + total.toLocaleString() + ' ready.';
  if (unread > 0) return unread.toLocaleString() + (unread === 1 ? ' chat couldn’t be read.' : ' chats couldn’t be read.');
  return '';
}

export function ProjectName({ label }) {
  const cut = Math.max(label.lastIndexOf('/'), label.lastIndexOf('\\'));
  return <span className="hit-project" title={label}>
    {cut > 0 && <span>{label.slice(0, cut)}</span>}<b>{label.slice(Math.max(0, cut))}</b>
  </span>;
}

export const MessageHit = React.memo(function MessageHit({ hit, query }) {
  const { provider, speaker, at, fileTime, project, title } = hit;
  const by = speaker === 'worker' || (speaker === 'user' && hit.worker) ? 'Worker prompt' : speaker === 'user' ? 'You' : label[provider];
  const who = speaker === 'peer' ? hit.sender || 'Other session' : by;
  const where = [speaker !== 'assistant' && label[provider], title, project].filter(Boolean).join(' · ');
  return <span className="message-hit">
    <span className="hit-meta">
      <strong>{who}</strong>
      <span className="hit-place" title={where}>
        {speaker !== 'assistant' && <span className="hit-provider">{label[provider]}</span>}
        {project && <ProjectName label={project} />}
        {title && <span className="hit-title">{title}</span>}
      </span>
      <time dateTime={new Date(at ?? fileTime).toISOString()}>{at == null ? 'Saved ' : ''}{date.format(at ?? fileTime)}</time>
    </span>
    <span className="hit-sentence">
      {hits.excerpt(hit.snippet, query).map((p, i) => p.hit ? <mark key={i}>{p.text}</mark> : p.text)}
    </span>
  </span>;
});
