import { markPicture } from '../stage/ImagePreview.jsx';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useCallback } from '../use-callback.js';
import { createPortal } from 'react-dom';
import model from '../../shared/preview.cjs';
import artifacts from '../../shared/artifact-url.cjs';
import './preview.css';
import { CommentBox, CommentIcon, Pins, useComments } from './PointComments.jsx';

const { words } = model;
const request = (args) => window.harbor.panel.read({ action: 'preview', ...args }).catch(() => ({ ok: false }));
const sendDraft = (sessionId, text, chip = false) => window.dispatchEvent(new CustomEvent('harbor-insert', { detail: { sessionId, text, chip } }));
const icons = {
  back: 'M10 3 5 8l5 5', forward: 'M6 3l5 5-5 5', reload: 'M14 6A6 6 0 1 0 14 10M14 2v4h-4',
  open: 'M7 3H2v11h11V9M9 2h5v5M14 2 7 9', menu: 'M2 4h12M2 8h12M2 12h12',
  point: 'M8 1v4M8 11v4M1 8h4M11 8h4M13 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
  fill: 'M6 2H2v4M10 2h4v4M2 10v4h4M10 14h4v-4', restore: 'M2 6h4V2M14 6h-4V2M2 10h4v4M14 10h-4v4',
};
export function Tool({ name, ...props }) {
  return <button type="button" title={words[name]} aria-label={words[name]} {...props}>
    <svg className="mark" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d={icons[name]} />
    </svg>
  </button>;
}

export function Address({ initial = '', go }) {
  const [text, set] = useState(initial);
  const [invalid, reject] = useState(false);
  useEffect(() => { set(initial); reject(false); }, [initial]);
  return <form className="pv-address" onSubmit={(e) => {
    e.preventDefault();
    const url = model.address(text);
    if (url) go(url);
    else reject(true);
  }}><input aria-label={words.address} placeholder={words.address} value={text} spellCheck={false}
    title={invalid ? words.invalid : initial || words.address} aria-invalid={invalid}
    onFocus={(e) => e.target.select()} onChange={(e) => { set(e.target.value); reject(false); }} />
    {invalid && <small role="alert">{words.invalid}</small>}
  </form>;
}
function position(event, node) {
  const r = node.getBoundingClientRect();
  return { x: (event.clientX - r.left) / r.width, y: (event.clientY - r.top) / r.height };
}
function area(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}
const percent = (value) => value * 100 + '%';
function Marker({ hit }) {
  if (!hit?.rect) return null;
  const { x, y, w, h } = hit.rect;
  return <div className="pv-mark" style={{ left: percent(x), top: percent(y), width: percent(w), height: percent(h) }}>
    <span style={y < .065 ? { top: '100%' } : { bottom: '100%' }}>{hit.label}</span>
  </div>;
}

export function Preview({ sessionId, data, back, panel, commentAtOpen = false }) {
  const image = data.kind === 'image';
  const [address, show] = useState(data.url);
  const [width, changeWidth] = useState(0);
  const [zoom, changeZoom] = useState(1);
  const [available, measure] = useState({ w: 320, h: 400 });
  const [state, update] = useState({});
  const [menu, popup] = useState(null);
  const [errors, report] = useState({ count: 0, lines: [] });
  const [history] = useState(() => model.consoleErrors(report));
  useEffect(() => history.reset, [history]);
  const [active, setActive] = useState(false);
  const notes = useComments(sessionId, () => arm(false));
  const [hit, mark] = useState(null);
  const [generation, rebuild] = useState(0);
  const token = useRef(null);
  const stage = useRef(null);
  const surface = useRef(null);
  const mount = useRef(null);
  const guest = useRef(null);
  const cursor = useRef(null);
  const pressed = useRef(null);
  const sequence = useRef(0);
  const current = useRef(data.url);
  const local = !model.address(address);
  const file = image ? data.path : local ? artifacts.filePathFromUrlPath(new URL(address).pathname) : '';
  const frame = model.frame(available.w, width, zoom);
  const id = () => { try { return guest.current?.getWebContentsId(); } catch { return null; } };
  const arm = useCallback((on, reloading = false) => {
    sequence.current++;
    pressed.current = cursor.current = null;
    mark(null);
    if (reloading) notes.pageChanged();
    else if (!on) notes.clear();
    setActive(on);
    token.current = on ? crypto.randomUUID() : null;
    request({ command: 'arm', token: token.current });
  }, []);
  useLayoutEffect(() => {
    panel.setPage(true);
    measure({ w: stage.current.clientWidth, h: stage.current.clientHeight });
    const observer = new ResizeObserver(([entry]) => measure({ w: entry.contentRect.width, h: entry.contentRect.height }));
    observer.observe(stage.current);
    return () => { observer.disconnect(); panel.setPage(false); arm(false); };
  }, [panel.setPage, arm]);
  const begin = useCallback(toggle => {
    if (!notes.note) arm(toggle ? !active : true);
  }, [arm, active, notes.note]);
  useEffect(() => {
    const request = e => {
      if (sessionId === e.detail?.sessionId) { e.preventDefault(); begin(e.detail.toggle); }
    };
    window.addEventListener('harbor-point-mode', request);
    return () => window.removeEventListener('harbor-point-mode', request);
  }, [begin, sessionId]);
  const auto = useRef(commentAtOpen);
  useEffect(() => {
    if (image) {
      if (auto.current) { auto.current = false; arm(true); }
      return undefined;
    }
    const view = document.createElement('webview');
    guest.current = view;
    view.setAttribute('partition', model.partition);
    view.setAttribute('allowpopups', '');
    view.setAttribute('src', current.current);
    let failed = false;
    const sync = () => {
      if (failed) return;
      if (guest.current !== view) return;
      const url = view.getURL();
      if (url && url !== 'about:blank') {
        current.current = url;
        show(url);
      }
      update({ back: view.canGoBack(), forward: view.canGoForward() });
    };
    view.addEventListener('did-start-navigation', (e) => {
      if (!model.newPage(e)) return;
      failed = false;
      // A save can replace the guest at any moment. Keep the click
      // shield in place across a reload, even before the next dom-ready.
      arm(Boolean(token.current) && e.url === current.current, true);
      history.reset();
      report({ count: 0, lines: [] });
      popup(null);
      update((was) => ({ back: was.back, forward: was.forward })); // Back means back while a page loads too
    });
    view.addEventListener('did-navigate', sync);
    view.addEventListener('did-navigate-in-page', sync);
    view.addEventListener('dom-ready', () => {
      if (guest.current === view && !view.getURL().startsWith('chrome-error:')) {
        sync();
        if (auto.current) { auto.current = false; arm(true); }
      }
    });
    view.addEventListener('did-fail-load', (e) => {
      if (e.isMainFrame && e.errorCode !== -3) {
        failed = true;
        current.current = e.validatedURL || current.current;
        show(current.current);
        update({ error: words.failed, back: view.canGoBack() });
      }
    });
    view.addEventListener('render-process-gone', () => { arm(false, true); update({ error: words.stopped }); });
    view.addEventListener('console-message', (e) => {
      if (e.level === 3 || e.level === 'error') history.add(e.message);
    });
    mount.current.appendChild(view);
    return () => { guest.current = null; history.reset(); view.remove(); };
  }, [generation, image, arm, history]);

  const probe = useCallback(async (pos, highlight = false) => {
    const n = ++sequence.current;
    const result = await request({ ...pos, command: highlight ? 'highlight' : 'inspect', id: id(), token: token.current });
    if (sequence.current === n) {
      if (cursor.current && result.hit) cursor.current.depth = result.hit.depth;
      mark(result.hit || null);
    }
  }, []);
  useEffect(() => {
    const keys = (e) => {
      if (notes.note) return;
      if (e.key === 'Escape' && (active || menu)) {
        e.preventDefault(); e.stopPropagation(); popup(null); arm(false);
      }
      if (!active || image || !cursor.current || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      cursor.current.depth = Math.max(0, cursor.current.depth + (e.key === 'ArrowUp' ? 1 : -1));
      probe(cursor.current);
    };
    const hover = (e) => {
      if (active) return;
      sequence.current++;
      const point = model.parse(e.target.closest?.('[data-point]')?.dataset.point);
      if (!point) { mark(null); return; }
      if (image && point.page === file) {
        const values = point.position?.match(/\d+/g)?.map((n) => Number(n) / 100);
        if (values) mark({ label: point.name, rect: area({ x: values[0], y: values[1] }, { x: values[2] ?? values[0], y: values[3] ?? values[1] }) });
      } else if (!image && point.selector) probe({ selector: point.selector, target: point.page }, true);
    };
    const off = window.harbor.panel.onPreview((e) => {
      if (id() !== e.id || notes.note) return;
      // Subsequent arrows and Escape belong to the host while pointing.
      stage.current?.focus({ preventScroll: true });
      arm(!active);
    });
    window.addEventListener('keydown', keys, true);
    document.addEventListener('mouseover', hover);
    return () => { off(); window.removeEventListener('keydown', keys, true); document.removeEventListener('mouseover', hover); };
  }, [active, arm, file, image, menu, probe, notes.note]);
  const reposition = useCallback(async () => {
    if (!active || image || !notes.pins.length) return;
    const key = token.current;
    await Promise.all(notes.pins.map(async pin => {
      const result = await request({ command: 'highlight', id: id(), target: pin.point.page, selector: pin.point.selector });
      if (key === token.current) notes.locate(pin.id, result.hit?.rect || null);
    }));
  }, [active, image, notes.locate]);
  useEffect(() => {
    if (!active || image) return undefined;
    const frame = requestAnimationFrame(reposition);
    return () => cancelAnimationFrame(frame);
  }, [active, image, available.w, available.h, zoom, width, reposition]);
  useEffect(() => {
    const node = surface.current;
    if (!node || !active || image) return undefined;
    let frame, distance = 0, at;
    const key = token.current;
    const wheel = e => {
      if (!e.isTrusted || e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      e.stopPropagation();
      const box = node.getBoundingClientRect();
      const factor = e.deltaMode === 2 ? box.height : e.deltaMode === 1 ? 16 : 1;
      distance += e.deltaY * factor * node.clientHeight / Math.max(1, box.height);
      at = position(e, node);
      if (frame) return;
      frame = requestAnimationFrame(async () => {
        frame = null;
        if (!key || key !== token.current) return;
        const change = request({ command: 'scroll', id: id(), token: key, ...at, distance });
        distance = 0;
        sequence.current++;
        mark(null);
        if ((await change).ok && key === token.current) {
          reposition();
          if (cursor.current) probe(cursor.current);
        }
      });
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => { node.removeEventListener('wheel', wheel); cancelAnimationFrame(frame); };
  }, [active, image, probe, reposition]);
  const stop = (e) => {
    if (e.button !== 0 || !pressed.current || !e.nativeEvent.isTrusted) return;
    const end = position(e, surface.current);
    const start = pressed.current;
    pressed.current = null;
    const keep = e.shiftKey;
    const key = token.current;
    const picked = request({ command: 'pick', id: id(), sessionId, token: key, picture: image ? file : null, start, end,
      client: { x: e.clientX, y: e.clientY }, ...end, depth: cursor.current?.depth || 0 });
    sequence.current++; cursor.current = null; mark(null);
    // Shift retains the quick, reference-only gesture.
    if (keep) picked.then(result => {
      if (key === token.current && result.ok) sendDraft(sessionId, result.text, true);
    });
    else notes.start(end, picked, image ? start : null);
  };
  const pop = (kind, e) => {
    const r = e.currentTarget.getBoundingClientRect();
    popup({ kind, right: Math.max(8, innerWidth - r.right), top: r.bottom + 4 });
  };
  const act = (action) => {
    window.harbor.panel.read({ sessionId, action, path: file || address }).then((result) => {
      if (!result.ok) history.add(result.reason);
    });
    popup(null);
  };
  return <>
    <div className="sp-actions pv-bar">
      <Tool name="back" onClick={() => state.back ? guest.current.goBack() : back()} />
      {!image && <>
        <Tool name="forward" disabled={!state.forward} onClick={() => guest.current.goForward()} />
        <Tool name="reload" onClick={() => state.error ? rebuild((n) => n + 1) : guest.current.reloadIgnoringCache()} />
      </>}
      {active ? <span className="pv-name pv-tip" role="status">
        {notes.pins.length ? 'Add a spot or edit a pin' : image ? 'Click or drag over a spot' : 'Click a spot to comment'}
      </span> : image ? <span className="pv-name" title={file}>{data.title}</span> :
        <Address initial={file ? file.split(/[\\/]/).at(-1) : address} go={(url) => guest.current.loadURL(url).catch(() => {})} />}
      {errors.count > 0 && <button type="button" className="pv-errors" onClick={(e) => pop('errors', e)}>{model.errorCount(errors.count)}</button>}
      <button type="button" className="pv-comment" title={active ? 'Stop commenting (Escape)' : 'Point at it (Ctrl+Shift+P)'}
        aria-pressed={active} onMouseDown={e => e.preventDefault()} onClick={() => arm(!active)}>
        <CommentIcon />{active ? 'Done' : 'Comment'}
      </button>
      {(!file || data.open) && <Tool name="open" onClick={() => act('open')} />}
      <Tool name="menu" aria-expanded={Boolean(menu)} onClick={(e) => pop('options', e)} />
    </div>
    {menu && createPortal(<div className="pv-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) popup(null); }}>
      <div className="pv-menu" style={{ right: menu.right, top: menu.top }} role="dialog">
        {menu.kind === 'errors' ? <>
          {errors.lines.map((error, i) => <p key={i}>{error}</p>)}
          <button type="button" onClick={() => { sendDraft(sessionId, [file || address, model.errorCount(errors.count), ...errors.lines].join('\n')); popup(null); }}>{words.errors}</button>
        </> : <>
          {!image && <><span>{words.width}</span>{model.widths.map(([n, name]) =>
            <button type="button" key={n} aria-pressed={width === n} onClick={() => { changeWidth(n); popup(null); }}>{name}</button>)}</>}
          <span>{words.zoom}</span><div>{model.zooms.map((n) =>
            <button type="button" key={n} aria-pressed={zoom === n} onClick={() => { changeZoom(n); popup(null); }}>{n * 100}%</button>)}</div>
          {image && <button type="button" onClick={() => { popup(null); markPicture(data.url, data.title); }}>Mark up</button>}
          {file && <button type="button" onClick={() => act('show')}>{words.folder}</button>}
        </>}
      </div>
    </div>, document.body)}
    <CommentBox notes={notes} surface={surface} />
    <div className="pv-space" ref={stage} tabIndex={-1}>
      <div className={image ? undefined : 'pv-clip'} style={image ? undefined : { width: frame.drawn, height: available.h }}>
      <div ref={surface} className={'pv-surface' + (image ? ' picture' : '')} style={image ? { zoom } :
        { width: frame.width, height: Math.max(1, available.h / frame.scale), transform: 'scale(' + frame.scale + ')' }}>
        {image ? <img src={data.url} alt={data.title} style={{ maxWidth: available.w, maxHeight: available.h }} /> : <div className="pv-mount" ref={mount} />}
        {active && <div className="pv-glass" onPointerMove={(e) => {
          const pos = position(e, surface.current);
          if (cursor.current?.x === pos.x && cursor.current?.y === pos.y) return;
          cursor.current = { ...pos, depth: 0 };
          if (!image) probe(cursor.current);
          else mark({ label: model.pictureName(file), rect: area(pressed.current || pos, pos) });
        }} onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          pressed.current = position(e, surface.current);
        }} onPointerUp={stop} onPointerCancel={() => { pressed.current = null; mark(null); }}
          onPointerLeave={() => {
            if (!pressed.current) { sequence.current++; cursor.current = null; mark(null); }
          }} />}
        {active && <Pins notes={notes} />}
        {image && <Marker hit={hit} />}
      </div>
      {!image && <Marker hit={hit} />}
      </div>
      {state.error && <div role="alert" className="pv-failure">{state.error}
        <button type="button" onClick={() => rebuild((n) => n + 1)}>{words.reload}</button>
      </div>}
    </div>
  </>;
}
