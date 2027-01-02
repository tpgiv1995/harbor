import React, { useEffect, useRef, useState } from 'react';
import { armedConfirmClick, DISARM_MS } from '../armed-confirm.cjs';
import { ProjectIcon } from '../stage/ProjectIcon.jsx';
import { SymbolIcon } from './IslandBody.jsx';
import { groups, many, since, size, summary } from './hidden-programs.cjs';

// The browsers agents run out of sight, in the Computer card. Main is asked while this is on screen and not
// otherwise: one look costs it about 60 ms in a thread of its own.
const EVERY_MS = 3000;

export function HiddenPrograms({ sessions, onOpen, close }) {
  const [answer, set] = useState(null);
  const [armed, arm] = useState(null);
  const [open, unfold] = useState(null);
  const [error, setError] = useState('');
  const again = useRef(null);
  const places = useRef([]);
  useEffect(() => {
    const api = window.harbor.hiddenPrograms;
    if (!api) return undefined;
    let live = true;
    let timer = null;
    const look = async () => {
      clearTimeout(timer);
      if (!document.hidden) {
        const found = await api.look().catch((e) => ({ supported: true, failed: e.message, items: [] }));
        if (!live) return;
        set(found);
      }
      clearTimeout(timer);
      timer = setTimeout(look, EVERY_MS);
    };
    again.current = look;
    look();
    return () => { live = false; clearTimeout(timer); };
  }, []);
  useEffect(() => {
    if (!armed) return undefined;
    const timer = setTimeout(() => arm(null), DISARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  if (!window.harbor.hiddenPrograms || answer?.supported === false) return null;
  const rows = groups(answer?.items || [], sessions, places.current);
  places.current = [...new Set([...places.current, ...rows.map((row) => row.key)])];
  const all = summary(answer?.items || []);
  const end = async (row) => {
    const click = armedConfirmClick(armed?.key === row.key ? armed : null, Date.now(), { key: row.key });
    arm(click.armed);
    if (!click.fire) return;
    const result = await window.harbor.hiddenPrograms.stop(row.closes).catch((e) => ({ ok: false, reason: e.message }));
    setError(result.ok ? '' : `Not closed: ${result.reason}`);
    again.current();
  };
  return <section className="hidden-programs" aria-label="Browsers your agents opened">
    <div className="island-fact">Browsers your agents opened<strong>{!answer ? 'Looking…' : answer.failed ? 'Unavailable'
      : all.count ? `${all.count.toLocaleString('en-US')} hidden, ${size(all.memoryMB)}` : 'None hidden'}</strong></div>
    {answer?.failed && <p title={answer.failed}>Harbor could not read this computer&rsquo;s list of programs.</p>}
    {error && <p role="alert">{error}</p>}
    {rows.map((row) => {
      const folds = row.pages.length > 0;
      const asks = armed?.key === row.key;
      const line = [...row.what, `since ${since(row.since)}`, row.busy >= 1 && `${row.busy}% CPU`].filter(Boolean).join(' · ');
      return <div key={row.key} className="hidden-program" data-group={row.key}>
        <div className="hidden-program-row">
          <button type="button" className="needs-open" disabled={!row.session && !folds}
            aria-expanded={folds ? open === row.key : undefined}
            title={row.session ? 'Open this session' : folds ? 'Show the pages' : undefined}
            onClick={() => { if (row.session) { close(); onOpen(row.session.id); } else unfold(open === row.key ? null : row.key); }}>
            <span className="needs-row-head">
              <span className="needs-icon">{row.linux ? <SymbolIcon name="Computer" /> : <ProjectIcon label={row.project} />}</span>
              <span className="needs-title" title={row.title}>{row.title}</span>
              <span className="hidden-program-size">{size(row.memoryMB)}</span>
            </span>
            <span className="needs-line">{line}</span>
          </button>
          <span className="hidden-program-end">{row.closes.length > 0 && <button type="button" className={asks ? 'asks' : undefined}
            title="Ends them now. The agent's script stops with an error, and the agent may start it again."
            onClick={() => end(row)}>{asks ? `Close ${row.closes.length}?` : 'Close'}</button>}</span>
        </div>
        {folds && open === row.key && <ul className="hidden-program-pages" aria-label={many(row.pages.length, 'page', 'pages')}>
          {row.pages.map((page, i) => <li key={i} title={page.title}><span>{page.title}</span><small>{page.site}</small></li>)}
        </ul>}
      </div>;
    })}
  </section>;
}
