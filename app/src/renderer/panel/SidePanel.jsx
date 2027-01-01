import React, { useMemo, useEffect, useRef, useState } from 'react';
import { CloseMark } from '../Marks.jsx';
import { artifactUrl } from '../../shared/artifact-url.js';
import { Markdown } from '../stage/md.jsx';
import { TaskIcon } from '../stage/TaskCard.jsx';
import turnMeta from '../stage/turn-meta.cjs';
import { Side } from '../side/Side.jsx';
import { ChangeReview } from '../review/ChangeReview.jsx';
import { FileName } from './FileName.jsx';
import { Address, Preview as PagePreview, Tool } from './Preview.jsx';
import model from './panel-model.cjs';
import './panel.css';

const { message } = model;
const read = (args) => window.harbor.panel.read(args).catch(() => ({ ok: false, reason: message.error }));

// A request belongs to one selection. Never draw the previous file or let a
// late answer replace a newer one. No subscription per window or tree node.
function useRead({ sessionId, action, path, sinceKey, refresh }) {
  const [data, set] = useState(null);
  useEffect(() => {
    let live = true;
    read({ sessionId, action, path, sinceKey }).then((result) => { if (live) set({ ...result, scope: sinceKey }); });
    return () => { live = false; };
  }, [sessionId, action, path, sinceKey, refresh]);
  return data;
}
function Status({ data }) {
  return <p className="sp-status" role="status">{data ? data.reason || message.error : message.loading}</p>;
}

function Preview({ item, sessionId }) {
  const [src, set] = useState(item.small ? null : item.preview);
  useEffect(() => {
    let live = true;
    if (item.small) {
      read({ sessionId, path: item.path, action: 'small' }).then(({ image }) => { if (live) set(image ? 'harbor-image://img/' + image : item.preview); });
      return () => { live = false; };
    }
    if (!item.indexed || item.kind !== 'html') return undefined;
    window.harbor.artifacts.thumb({ path: item.path, mtimeMs: item.mtimeMs, kind: item.kind })
      .then((answer) => { if (live && answer?.thumbPath) set(artifactUrl(answer.thumbPath)); }).catch(() => {});
    return () => { live = false; };
  }, [sessionId, item.path, item.mtimeMs, item.small, item.indexed, item.kind]);
  return src ? <img loading="lazy" alt="" src={src} onError={() => set(null)} /> : <span className="sp-type">
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d={model.icon(item.kind)} /></svg>
  </span>;
}
function Artifacts({ sessionId, refresh, open, panel, visible, picking }) {
  const data = useRead({ sessionId, action: 'list', refresh });
  const at = panel.items[sessionId]?.at;
  useEffect(() => {
    if (visible && data?.ok && at && data.items.some((item) => item.pinned && item.at === at)) panel.mark([sessionId]);
  }, [data, sessionId, at, panel.mark, visible]);
  if (!data?.ok) return <Status data={data} />;
  const items = picking ? data.items.filter(row => ['html', 'image', 'url'].includes(row.kind)) : data.items;
  return <div className="sp-scroll">{items.length ? items.map((item) => (
    <button className="sp-artifact" type="button" key={item.path + item.at} title={item.path} onClick={() => open(item.path)}>
      <Preview item={item} sessionId={sessionId} />
      <span><b>{model.fileTitle(item.title, item.path) ? <FileName value={item.title} /> : item.title}</b><small>{picking && ({ html: 'Page', image: 'Picture', url: 'Website' }[item.kind] + ' · ')}{model.when(item.at)}{item.kind !== 'url' && ' · ' + model.size(item.bytes)}</small></span>
    </button>
  )) : <p className="sp-status">{picking ? 'No pages or pictures yet. Enter a web address above to open a page.' : message.empty}</p>}</div>;
}

function Branch({ sessionId, path, open, refresh }) {
  const [expanded, set] = useState(new Set());
  const data = useRead({ sessionId, path, action: 'tree', refresh });
  if (!data?.ok) return <Status data={data} />;
  return data.files.length ? data.files.map((entry) => {
    const shown = expanded.has(entry.path);
    return <div key={entry.path}>
      <button className="sp-file" type="button" title={entry.path} aria-expanded={entry.folder ? shown : undefined}
        onClick={() => {
          if (!entry.folder) { open(entry.path); return; }
          const next = new Set(expanded);
          if (!next.delete(entry.path)) next.add(entry.path);
          set(next);
        }}><svg className="conv-act-caret" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg><FileName value={entry.name} /></button>
      {shown && <div className="sp-nest"><Branch {...{ sessionId, open, refresh }} path={entry.path} /></div>}
    </div>;
  }) : <p className="sp-status">{message.noFiles}</p>;
}
function Page({ items, children, className, line }) {
  const [number, set] = useState(() => model.linePage(line));
  const container = useRef(null);
  React.useLayoutEffect(() => {
    if (line) container.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
  }, [line, number]);
  const { index, start, rows, more } = model.page(items, number);
  return <>
    <div key={index} ref={container} className={className}>{rows.map((item, i) => children(item, start + i))}</div>
    {(more > 0 || index > 0) && <div className="sp-pages">
      {index > 0 && <button type="button" onClick={() => set(index - 1)}>Previous</button>}
      {more > 0 && <button type="button" onClick={() => set(index + 1)}>{more.toLocaleString()} more</button>}
    </div>}
  </>;
}
function TextPage({ text, line: target }) {
  const lines = useMemo(() => text.split(/\r?\n/), [text]);
  return <Page line={target} items={lines} className="sp-scroll sp-code">{(line, index) =>
    <div aria-current={index + 1 === target ? 'true' : undefined} key={index}><span>{index + 1}</span>{line}</div>}</Page>;
}
function Matches({ sessionId, query, refresh, open }) {
  const data = useRead({ sessionId, action: 'search', refresh });
  if (!data?.ok) return <Status data={data} />;
  const rows = model.matchingFiles(data.files, query);
  return rows.length ? <Page key={query} items={rows}>{(entry) => <button type="button" className="sp-file" key={entry.path} onClick={() => open(entry.path)}><FileName value={entry.name} /></button>}</Page>
    : <p className="sp-status">{message.noFiles}</p>;
}
function Files(props) {
  const [query, set] = useState('');
  return <>
    <input className="sp-search" type="search" aria-label="Search by file name" placeholder="Search by file name" value={query} onChange={(e) => set(e.target.value)} />
    <div className="sp-scroll">{query ? <Matches {...props} query={query} /> : <Branch {...props} />}</div>
  </>;
}

function Review({ data, panel, sessionId, onSend, open, scope }) {
  const id = JSON.stringify([sessionId, scope]);
  const [notes, set] = useState(() => panel.notes.current.get(id) || []);
  const onNotes = (next) => {
    if (next.length) panel.notes.current.set(id, next);
    else panel.notes.current.delete(id);
    set(next);
  };
  return <ChangeReview changes={data?.ok ? data : null} loading={!data} error={data?.reason}
    {...{ notes, onNotes, onSend }} onOpenFile={open} onClose={panel.close} />;
}
function Changes({ blocks, ...props }) {
  const { panel, sessionId, refresh } = props;
  const specific = panel.request?.sessionId === sessionId && panel.request.since;
  const [scope, set] = useState(specific ? 'This turn' : 'Last turn');
  const sinceKey = model.reviewScope(blocks, scope, specific);
  const data = useRead({ sessionId, action: 'changes', sinceKey, refresh });
  const current = data?.scope === sinceKey ? data : null;
  return <>
    <div className="sp-actions">{[...(specific ? ['This turn'] : []), 'Last turn', 'Whole session'].map((label) => (
      <button type="button" key={label} aria-pressed={scope === label} onClick={() => set(label)}>{label}</button>
    ))}</div>
    <Review {...props} data={current} key={sinceKey || 'all'} scope={sinceKey} />
  </>;
}

function Viewer({ path, line, back, commentAtOpen, ...props }) {
  const { sessionId, refresh } = props;
  const data = useRead({ sessionId, path, action: 'view', refresh });
  const [error, set] = useState('');
  if (data?.ok && ['html', 'url', 'image'].includes(data.kind)) {
    return <PagePreview {...{ sessionId, data, back, panel: props.panel, commentAtOpen }} />;
  }
  const act = async (action) => set((await read({ sessionId, path, action })).reason || '');
  return <>
    <div className="sp-actions">
      <button type="button" onClick={back}>‹ Back</button>
      {data?.open && <button type="button" onClick={() => act('open')}>Open</button>}
      {data?.ok && <button type="button" onClick={() => act('show')}>Show in folder</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {!data?.ok ? <Status data={data} /> : <>
      <b className="sp-name" title={path}>{model.fileTitle(data.title, path) ? <FileName value={data.title} /> : data.title}</b>
      {data.cut && <p className="sp-status">{message.cut}</p>}
      {data.kind === 'video' && <video className="sp-media" controls src={data.url} />}
      {data.kind === 'pdf' && <iframe className="sp-media" title={data.title} src={data.url} />}
      {data.kind === 'markdown' && <div className="sp-scroll sp-md"><Markdown text={data.text} /></div>}
      {data.kind === 'binary' && <p className="sp-status">{message.binary}</p>}
      {data.kind === 'text' && <TextPage line={line} text={data.text} />}
      {data.kind === 'diff' && <Review {...props} data={data.changes} scope={path} />}
    </>}
  </>;
}
function Activity({ session, blocks, working }) {
  const { tasks, jobs, helpers, plan, summary } = model.activity(session, blocks, working, Date.now());
  return <div className="sp-scroll sp-activity">
    {tasks.length > 0 && <><b>Plan · {plan}</b>{tasks.map((task) => <div key={task.id}><TaskIcon status={task.status} live={false} /> {task.subject}</div>)}</>}
    {jobs.length > 0 && <><b>In the background</b>{jobs.map((job) => <div key={job.id}>{job.name}<small>{job.meta} {job.note}</small></div>)}</>}
    {helpers.length > 0 && <><b>Helpers</b>{helpers.map((row) => <div key={row.key}>{row.chip || row.said}<small>{turnMeta.subagentLabel(row.sub)}</small></div>)}</>}
    {summary && <><b>This turn</b><div>{summary}</div></>}
    {!tasks.length && !jobs.length && !helpers.length && !summary && <p>{message.noPlan}</p>}
  </div>;
}
function Content({ panel, session, data, onSend, pane, onQuote, picking, consume }) {
  const [stack, set] = useState(() => panel.request?.sessionId === session.id && panel.request.path
    ? [{ path: panel.request.path }] : []);
  const working = Boolean(data?.header?.working);
  const [revision, refresh] = useState(0);
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working) refresh((n) => n + 1);
    wasWorking.current = working;
  }, [working]);
  // While the session works, its list follows: at most every 5 seconds, only after another step, and only while the
  // list is what the panel shows. A turn can run for an hour, and the list used to wait for its end.
  const [made, look] = useState(0);
  const last = data?.blocks?.at(-1);
  const step = working && panel.tab === 'Artifacts' && !stack.length ? [data.blocks.length, last?.key, last?.status].join() : null;
  const due = useRef(null);
  useEffect(() => {
    if (step && !due.current) due.current = setTimeout(() => { due.current = null; look((n) => n + 1); }, 5000);
  }, [step]);
  useEffect(() => () => clearTimeout(due.current), []);
  const props = { sessionId: session.id, panel, onSend, blocks: data?.blocks || [],
    open: (path, line) => {
      if (picking) consume(panel.request);
      set((all) => [...all, { path, line, commentAtOpen: picking }]);
    }, refresh: revision + '/' + (panel.items[session.id]?.at || 0) };
  return <>
    <div hidden={Boolean(stack.length)} className="sp-base">
      {panel.tab === 'Artifacts' && <Address go={(url) => props.open(url)} />}
      {panel.tab === 'Artifacts' && picking &&
        <p className="sp-comment-intro">Choose a page or picture to comment on it.</p>}
      {panel.tab === 'Artifacts' && <Artifacts {...props} picking={picking} refresh={props.refresh + '/' + made} visible={!stack.length} />}
      {panel.tab === 'Changes' && <Changes {...props}
        refresh={[props.refresh, data?.header?.reviewRevision, data?.header?.rewindWarning].join('/')} key={Boolean(data?.header) ? 'ready' : 'opening'} />}
      {panel.tab === 'Files' && <Files {...props} />}
      {panel.tab === 'Ask' && <Side {...{ session, pane, onQuote }} onClose={panel.close} />}
      {panel.tab === 'Activity' && <Activity {...props} session={session} working={working} />}
    </div>
    {stack.length > 0 && <Viewer {...props} {...stack.at(-1)} key={stack.at(-1).path} back={() => set((all) => all.slice(0, -1))} />}
  </>;
}

export function SidePanel({ panel, session, data, onSend, pane, onQuote }) {
  const drag = useRef(null);
  const [dragging, cover] = useState(false);
  // One request covers one selection. Back returns to ordinary browsing.
  const [handled, consume] = useState(null);
  const picking = panel.request?.comments === true && panel.request.sessionId === session?.id && handled !== panel.request;
  useEffect(() => {
    if (panel.request?.comments && panel.request.sessionId !== session?.id) consume(panel.request);
  }, [panel.request, session?.id]);
  const ref = useRef(null);
  const [max, limit] = useState(0);
  React.useLayoutEffect(() => {
    const node = ref.current.parentElement;
    const observer = new ResizeObserver(() => limit(node.clientWidth));
    observer.observe(node);
    limit(node.clientWidth);
    return () => observer.disconnect();
  }, []);
  const width = panel.full ? max : Math.min(max || panel.width, panel.width);

  return <aside ref={ref} className="sp" style={{ width: panel.width }} tabIndex={-1} aria-label="Session tools"
    onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); panel.close(); } }}>
    <div role="separator" tabIndex={0} aria-label="Panel width" aria-orientation="vertical" aria-valuenow={width} aria-valuemin={320} aria-valuemax={max}
      className="sp-edge" title="Drag to resize. Double-click to reset." onDoubleClick={() => panel.resize()} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = width + e.clientX; cover(true); }}
      onLostPointerCapture={() => { drag.current = null; cover(false); }} onPointerMove={(e) => { if (drag.current !== null) panel.resize(drag.current - e.clientX, max); }}
      onKeyDown={(e) => { if (['ArrowLeft', 'ArrowRight'].includes(e.key)) panel.resize(width + (e.key === 'ArrowLeft' ? 20 : -20), max); }} />
    {dragging && <div className="sp-drag-cover" />}
    <div className="sp-head">
      <span title={session?.title}>{session?.title || session?.project || session?.id || 'Session tools'}</span>
      <Tool name={panel.full ? 'restore' : 'fill'} onClick={() => panel.fill(!panel.full)} />
      <button type="button" aria-label="Close panel" onClick={panel.close}><CloseMark /></button>
    </div>
    <nav className="sp-tabs">{model.tabs.map((tab) => (
      <button type="button" key={tab} aria-pressed={tab === panel.tab} onClick={() => panel.show(tab)}>{tab}</button>
    ))}</nav>
    {session ? <Content key={JSON.stringify([session.id, panel.tab, panel.request])} {...{ panel, session, data, onSend, pane, onQuote, picking, consume }} />
      : <p className="sp-status">{message.missing}</p>}
  </aside>;
}
