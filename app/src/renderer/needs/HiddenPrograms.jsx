import React, { useEffect, useRef, useState } from 'react';
import { armedConfirmClick, DISARM_MS } from '../armed-confirm.cjs';
import { ProjectIcon } from '../stage/ProjectIcon.jsx';
import { SymbolIcon } from './IslandBody.jsx';
import { IDLE_MS, groups, many, size, summary } from './hidden-programs.cjs';

// The browsers agents run out of sight, in the Computer card. Main is asked while this is on screen and not
// otherwise: one look costs it about 60 ms in a thread of its own.
const EVERY_MS = 3000;

function Pages({ pages }) {
  return <ul className="hidden-program-pages" aria-label={many(pages.length, 'page', 'pages')}>
    {pages.map((page, i) => <li key={i} title={page.title}><span>{page.title}</span><small>{page.site}</small></li>)}
  </ul>;
}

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
  const items = answer?.items || [];
  const rows = groups(items, sessions, { known: places.current });
  places.current = [...new Set([...places.current, ...rows.flatMap((row) => [row.key, ...row.lines.map((line) => line.id)])])];
  const { hidden, idle } = summary(items);
  const end = async (key, ids, unusedMs) => {
    const click = armedConfirmClick(armed?.key === key ? armed : null, Date.now(), { key });
    arm(click.armed);
    if (!click.fire) return;
    const result = await window.harbor.hiddenPrograms.stop(ids, unusedMs).catch((e) => ({ ok: false, reason: e.message }));
    setError(result.ok ? '' : `Not closed: ${result.reason}`);
    again.current();
  };
  const closer = (key, ids, label, unusedMs) => <span className="hidden-program-end">{ids.length > 0 && <button type="button"
    className={armed?.key === key ? 'asks' : undefined} data-close={key}
    title="Ends it now. If the agent's script still needed it, the script stops with an error, and the agent may start it again."
    onClick={() => end(key, ids, unusedMs)}>{armed?.key === key ? ids.length > 1 ? `Close ${ids.length}?` : 'Close?' : label}</button>}</span>;
  const toggle = (key) => unfold(open === key ? null : key);

  return <section className="hidden-programs" aria-label="Browsers your agents opened">
    <div className="island-fact">Browsers your agents opened<strong>{!answer ? 'Looking…' : answer.failed ? 'Unavailable'
      : hidden.count ? `${hidden.count.toLocaleString('en-US')} hidden, ${size(hidden.memoryMB)}` : 'None hidden'}</strong></div>
    {answer?.failed && <p title={answer.failed}>Harbor could not read this computer&rsquo;s list of programs.</p>}
    {error && <p role="alert">{error}</p>}
    {idle.count > 0 && <div className="hidden-program-row hidden-program-idle">
      <span>{idle.count.toLocaleString('en-US')} not used for 10 minutes or more</span>
      <span className="hidden-program-size">{size(idle.memoryMB)}</span>
      {closer('idle', idle.ids, `Close ${idle.count > 1 ? idle.count.toLocaleString('en-US') : 'it'}`, IDLE_MS)}
    </div>}
    {rows.map((row) => {
      const folds = row.pages?.length > 0;
      return <div key={row.key} className="hidden-program" data-group={row.key}>
        <div className="hidden-program-row">
          <button type="button" className="needs-open" disabled={!row.session && !folds}
            aria-expanded={folds ? open === row.key : undefined}
            title={row.session ? 'Open this session' : folds ? 'Show the pages' : undefined}
            onClick={() => { if (row.session) { close(); onOpen(row.session.id); } else toggle(row.key); }}>
            <span className="needs-row-head">
              <span className="needs-icon">{row.linux ? <SymbolIcon name="Computer" /> : <ProjectIcon label={row.project} />}</span>
              <span className="needs-title" title={row.title}>{row.title}</span>
              {row.lines.length !== 1 && <span className="hidden-program-size">{size(row.memoryMB)}</span>}
            </span>
            {row.note.length > 0 && <span className="needs-line">{row.note.join(' · ')}</span>}
          </button>
          {closer(row.key, row.closes.length > 1 ? row.closes : [], 'Close all')}
        </div>
        {folds && open === row.key && <Pages pages={row.pages} />}
        {row.lines.map((line) => <React.Fragment key={line.id}>
          <div className="hidden-program-row hidden-browser" data-browser={line.id}>
            <div className="hidden-browser-what"><span className="hidden-browser-name" title={line.name}>{line.name}{line.kind && <small>{line.kind}</small>}
              {line.pages.length > 0 && <button type="button" aria-expanded={open === line.id} onClick={() => toggle(line.id)}>{many(line.pages.length, 'page', 'pages')}</button>}</span>
            <span className={`hidden-browser-use${line.idle ? ' idle' : ''}`}>{line.use}</span></div>
            <span className="hidden-program-size">{size(line.memoryMB)}</span>
            {closer(line.id, line.closes, 'Close')}
          </div>
          {open === line.id && <Pages pages={line.pages} />}
        </React.Fragment>)}
      </div>;
    })}
  </section>;
}
