import React, { useEffect, useRef, useState } from 'react';
import { armedConfirmClick, DISARM_MS } from '../armed-confirm.cjs';
import { ProjectIcon } from '../stage/ProjectIcon.jsx';
import { SymbolIcon } from './IslandBody.jsx';
import { IDLE_MS, cpu, many, rows, size, summary } from './hidden-programs.cjs';

// Who uses this computer, in the Computer card: each session's share of the processor and its memory, and the browsers
// its agents run out of sight. Main is asked while this is on screen and not otherwise: one look costs it about 30 ms
// in a thread of its own.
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
  const { loud, quiet, others } = rows(answer, sessions, { known: places.current });
  places.current = [...new Set([...places.current, ...[...loud, ...quiet].flatMap((row) => [row.key, ...row.lines.map((line) => line.id)])])];
  const { hidden, idle } = summary(items);
  const end = async (key, ids, unusedMs) => {
    const click = armedConfirmClick(armed?.key === key ? armed : null, Date.now(), { key });
    arm(click.armed);
    if (!click.fire) return;
    const result = await window.harbor.hiddenPrograms.stop(ids, unusedMs).catch((e) => ({ ok: false, reason: e.message }));
    setError(result.ok ? '' : `Not closed: ${result.reason}`);
    again.current();
  };
  const cells = (one, key, ids, label, unusedMs) => <>
    <span className="use-cpu">{cpu(one.cpuPct)}</span>
    <span className="use-size">{size(one.memoryMB)}</span>
    <span className="use-end">{ids.length > 0 && <button type="button"
      className={armed?.key === key ? 'asks' : undefined} data-close={key}
      title="Ends it now. If the agent's script still needed it, the script stops with an error, and the agent may start it again."
      onClick={() => end(key, ids, unusedMs)}>{armed?.key === key ? ids.length > 1 ? `Close ${ids.length}?` : 'Close?' : label}</button>}</span>
  </>;
  const toggle = (key) => unfold(open === key ? null : key);
  const draw = (row) => {
    const folds = row.pages.length > 0;
    return <div key={row.key} className="hidden-program" data-group={row.key}>
      <div className="use-row">
        <button type="button" className="needs-open" disabled={!row.session && !folds}
          aria-expanded={folds ? open === row.key : undefined}
          title={row.session ? 'Open this session' : folds ? 'Show the pages' : undefined}
          onClick={() => { if (row.session) { close(); onOpen(row.session.id); } else toggle(row.key); }}>
          <span className="needs-row-head">
            <span className="needs-icon">{row.linux ? <SymbolIcon name="Computer" /> : <ProjectIcon label={row.project} />}</span>
            <span className="needs-title" title={row.says || row.title}>{row.title}</span>
          </span>
          {row.note.length > 0 && <span className="needs-line">{row.note.join(' · ')}</span>}
        </button>
        {cells(row, row.key, row.closes.length > 1 ? row.closes : [], `Close ${row.closes.length}`)}
      </div>
      {folds && open === row.key && <Pages pages={row.pages} />}
      {row.lines.map((line) => <React.Fragment key={line.id}>
        <div className="use-row use-line" data-browser={line.browser ? line.id : undefined}>
          <div className="use-what"><span className="use-name" title={line.name}>{line.name}{line.kind && <small>{line.kind}</small>}
            {line.pages.length > 0 && <button type="button" aria-expanded={open === line.id} onClick={() => toggle(line.id)}>{many(line.pages.length, 'page', 'pages')}</button>}</span>
          {line.use && <span className={`use-last${line.idle ? ' idle' : ''}`}>{line.use}</span>}</div>
          {cells(line, line.id, line.closes, 'Close')}
        </div>
        {open === line.id && <Pages pages={line.pages} />}
      </React.Fragment>)}
    </div>;
  };

  return <section className="hidden-programs" aria-label="What each session uses">
    <div className="use-row use-head"><strong>What each session uses</strong>{answer && !answer.failed && <>
      <span className="use-cpu">CPU</span><span className="use-size">Memory</span><span className="use-end" /></>}</div>
    {!answer && <p>Looking…</p>}
    {answer?.failed && <p title={answer.failed}>Harbor could not read this computer&rsquo;s list of programs.</p>}
    {error && <p role="alert">{error}</p>}
    {idle.count > 0 && <div className="use-row use-idle">
      <span>{many(idle.count, 'hidden browser', 'hidden browsers')} not used for 10 minutes or more</span>
      {cells({ memoryMB: idle.memoryMB }, 'idle', idle.ids, `Close ${idle.count > 1 ? idle.count.toLocaleString('en-US') : 'it'}`, IDLE_MS)}
    </div>}
    {loud.map(draw)}
    {quiet.length > 0 && <div className="hidden-program" data-group="quiet"><div className="use-row">
      <button type="button" className="needs-open" aria-expanded={open === 'quiet'} onClick={() => toggle('quiet')}>
        <span className="needs-row-head"><span className="needs-icon"><svg className="use-fold" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 2 6.5 5 3.5 8" /></svg></span>
          <span className="needs-title">{many(quiet.length, 'quiet session', 'quiet sessions')}</span></span>
      </button>
      {cells({ cpuPct: quiet.reduce((sum, row) => sum + (row.cpuPct || 0), 0), memoryMB: quiet.reduce((sum, row) => sum + row.memoryMB, 0) }, 'quiet', [])}
    </div></div>}
    {open === 'quiet' && quiet.map(draw)}
    {others.map(draw)}
  </section>;
}
