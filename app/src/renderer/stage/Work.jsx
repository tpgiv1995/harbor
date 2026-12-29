import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { TaskCard } from './TaskCard.jsx';
import { FileName } from '../panel/FileName.jsx';
import { Caret, StepRow, StepSource } from './StepRows.jsx';
import { spell } from './turn-run.cjs';
import messageTimes from './message-time.cjs';
import './work.css';
import './output-lines.css';

const { messageTime } = messageTimes;

// Keep large lists within reach of their own disclosure. Only mount the
// next page when requested, so a single click cannot draw hundreds of steps.
function Entries({ rows, render }) {
  const [limit, show] = useState(20);
  return <div className="work-entries">{rows.slice(0, limit).map(render)}
    {rows.length > limit && <button className="work-next" type="button" onClick={() => show(limit + 20)}>
      Show {Math.min(20, rows.length - limit)} more
    </button>}
  </div>;
}

export function Evidence({ steps }) {
  const [opened, set] = useState(null);
  return <Entries rows={steps} render={(block) => <StepRow key={block.key} block={block}
    open={opened === block.key} onToggle={() => set(opened === block.key ? null : block.key)} />} />;
}

export const WorkTime = createContext(null);
export function LiveLine({ work, fallback }) {
  const [expanded, show] = useState(false);
  const now = useContext(WorkTime) || Date.now();
  const elapsed = work.due <= now ? null : spell(now - Date.parse(work.since));
  const text = [work.label, work.title, work.line || (!work.title && fallback)].filter(Boolean).join(' · ') || 'Working';
  const line = <span className="live-work" title={text}>
    <i aria-hidden="true" /><span className="conv-working-text">{text}</span>{elapsed && <small>{elapsed}</small>}
  </span>;
  return <div data-anchor="working" className="turn-work" data-copy="skip">
    {work.points.length ? <details onToggle={(event) => show(event.currentTarget.open)}><summary><Caret />{line}</summary>
      {expanded && <TaskCard tasks={work.points} live detail={(steps) => <Evidence steps={steps} />} />}
    </details> : line}
  </div>;
}

function MadeFile({ file, open }) {
  const ref = useRef(null);
  const source = useContext(StepSource);
  const tile = source?.tile;
  const [item, set] = useState(null);
  const name = file.split(/[\\/]/).at(-1);
  useEffect(() => {
    if (!tile || !open) return;
    let live = true;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      tile(file).then((value) => { if (live) set(value); })
        .catch(() => { if (live) set({ ok: false }); });
    });
    observer.observe(ref.current);
    return () => { live = false; observer.disconnect(); };
  }, [file, tile, Boolean(open)]);
  const label = <FileName value={name} />;
  if (!open || !tile || item?.ok === false) return <span className="made-name" title={file}>{label}</span>;
  return <button type="button" className="made-file" ref={ref} title={file} aria-label={'Open ' + name}
    onClick={() => open(item?.path || file)}>
    <span className="made-preview" aria-hidden="true">
      {item?.image ? <img alt="" src={'harbor-image://img/' + item.image} decoding="async"
        onError={() => set({ ...item, image: null })} /> : item && <>
        <svg width="24" height="28" viewBox="0 0 24 28" fill="none" stroke="currentColor" strokeWidth="1.4">
          <path d="M4 1h10l6 6v20H4zM14 1v6h6" />
          {item.kind === 'image' ? <path d="M6 21l6-7 6 7M8 11h2" /> : <path d="M8 13h8M8 17h8M8 21h5" />}
        </svg>
        <small>{name.split('.').at(-1).toUpperCase()}</small>
      </>}
    </span>{label}
  </button>;
}

export function Made({ files, open }) {
  const [more, set] = useState(false);
  const render = (file) => <MadeFile file={file} open={open} key={file} />;
  return <div className={'turn-made' + (more ? ' more' : '')} data-count={Math.min(files.length, 5)}>
    {files.slice(0, more ? files.length : 4).map(render)}
    {[1, 2, 3].map((n) => files.length > n && <button type="button" className={'made-more n' + n} key={'more' + n}
      aria-expanded={more} aria-label={more ? 'Collapse files' : 'Show ' + (files.length - n) + ' more files'}
      onClick={() => set(!more)}>{more ? <Caret /> : '+' + (files.length - n)}</button>)}
  </div>;
}

const count = (n, noun, end = '') => n ? n.toLocaleString() + ' ' + noun + (n === 1 ? '' : 's') + end : '';
export function ResultLine({ result: r, onReview, onFile, at = null }) {
  const [part, set] = useState(null);
  const [more, expand] = useState(false);
  const choose = (key) => set(part === key ? null : key);
  const pairs = [
    ['steps', [r.time, r.tokens && r.tokens + ' tokens'].filter(Boolean).join(' · ')], ['files', count(r.files, 'file', ' changed')],
    ['tests', r.failed ? count(r.failed, 'test', ' failed') : count(r.passed, 'test', ' passed')],
    ['revisions', count(r.commits, 'commit')], ['saved', count(r.pictures, 'picture')],
    ['sources', count(r.sources.length, 'source')],
  ].filter(([, label]) => label);
  return <div className="turn-result" data-copy="skip">
    <div className={'turn-totals' + (more ? ' more' : '')}>
      {at && <span className="turn-clock" aria-hidden="true">{at}</span>}
      {pairs.map(([key, label]) => {
      const review = key === 'files' && onReview;
      return <button data-part={key} key={key} type="button" aria-expanded={review ? undefined : part === key}
        onClick={() => review ? onReview(r.since) : choose(key)}>{label}</button>;
    })}
      {pairs.length > 1 && <button type="button" className="totals-more" aria-expanded={more} aria-label={more ? 'Collapse results' : 'More'}
        onClick={() => { expand(!more); set(null); }}>{!more && 'More'}<Caret /></button>}
    </div>
    {part === 'sources' ? <Entries rows={r.sources} render={({ url, title }) => {
      const site = new URL(url);
      return <a key={url} href={url} rel="noopener noreferrer" target="_blank">
        {title || site.pathname.split('/').filter(Boolean).at(-1) || site.hostname} <small>{site.hostname}</small>
      </a>;
    }} /> : part === 'saved' ? <Made files={r.saved.filter((f) => /\.(png|jpe?g|webp|gif|svg)$/i.test(f))} open={onFile} />
      : part && <Evidence key={part} steps={part === 'files' ? r.steps.filter((b) => b.changes) : r[part]} />}
  </div>;
}

export function Additions({ item, view, onFile, onReview }) {
  const rows = item.blocks || [item.block];
  const files = rows.flatMap((b) => view.made.get(b.key) || []);
  const result = view.after.get(rows.at(-1).key);
  if (!files.length && !result) return null;
  // What a finished answer took runs on from the time under it, on one line: "8:28 AM · 1 min 23 s". The time itself is
  // the message's own (its buttons take its place), so this line only keeps the room for it.
  const last = rows.at(-1);
  const at = result && !files.length && last.kind === 'assistant' ? messageTime(last.ts)?.label : null;
  return <div className={'turn-work' + (at ? ' timed' : '') + (at?.length > 8 ? ' dated' : '')} data-anchor={'result-' + rows[0].key}>
    {!!files.length && <Made files={[...new Set(files)]} open={onFile} />}
    {result && <ResultLine result={result} at={at} onFile={onFile} onReview={onReview} />}
  </div>;
}
