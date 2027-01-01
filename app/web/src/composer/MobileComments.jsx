import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { CommentBox, CommentIcon, Pins, useComments } from '../../../src/renderer/panel/PointComments.jsx';
import './mobile-comments.css';

function Icon({ name }) {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" width="20" height="20">
    <path d={{
      back: 'M12.5 4 6.5 10l6 6', close: 'M5 5l10 10M5 15 15 5',
      next: 'm8 5 5 5-5 5', refresh: 'M17 8a7 7 0 1 0-.8 6M17 3v5h-5',
      html: 'M5 2h7l4 4v12H5ZM12 2v5h4M8 10h5M8 13h4',
      url: 'M9 6l2-2a4 4 0 0 1 5.7 5.7l-2 2M11 14l-2 2a4 4 0 1 1-5.7-5.7l2-2M7 13l6-6',
      image: 'M2 3.5h16v13H2zM2 14l5-5 4 4 3-3 4 4M13 7h.1',
    }[name]} />
  </svg>;
}

function position(node, e) {
  const { x, y, width, height } = node.getBoundingClientRect();
  const unit = n => Math.max(0, Math.min(1, n));
  return { x: unit((e.clientX - x) / width), y: unit((e.clientY - y) / height) };
}
const loadError = 'Couldn’t open the preview. Check the connection and try again.';

export function MobileComments({ client, sessionId, close, count }) {
  const [list, show] = useState(null);
  const [index, select] = useState(null);
  const [frame, draw] = useState(null);
  const [error, warn] = useState('');
  const [action, setAction] = useState('list');
  const [again, retry] = useState(0);
  const [area, outline] = useState(null);
  const surface = useRef(null), stage = useRef(null), press = useRef(null);
  const serial = useRef(0), restingWidth = useRef(null);
  const notes = useComments(sessionId, close);
  const item = index == null ? null : list?.items[index];
  const image = item?.kind === 'image';

  const ask = useCallback(async payload => {
    try { return await client.call('panel:point', { sessionId, ...payload }); }
    catch { return { ok: false, reason: loadError }; }
  }, [client, sessionId]);
  useEffect(() => {
    let active = true, key;
    const release = () => { if (key) ask({ command: 'close', key }); };
    setAction('list');
    warn('');
    ask({ command: 'list' }).then(result => {
      key = result?.key;
      if (!active) { release(); return; }
      if (result?.ok) show(result);
      else warn(result?.reason || loadError);
      setAction('');
    });
    return () => { active = false; serial.current++; release(); };
  }, [ask, again]);

  function back() {
    serial.current++;
    notes.clear();
    select(null);
    draw(null);
    warn('');
    setAction('');
    show(null);
    retry(n => n + 1);
  }
  function request(next, scroll) {
    const id = ++serial.current;
    warn('');
    // Measure with the controls already in the layout.
    if (!scroll) flushSync(() => { select(next); notes.clear(); draw(null); });
    const box = stage.current.getBoundingClientRect();
    const payload = scroll ? { command: 'scroll', frame: frame.frame, ...scroll } :
      { command: 'open', index: next, width: box.width, height: box.height };
    setAction(payload.command);
    ask({ key: list.key, ...payload }).then(result => {
      if (id !== serial.current) return;
      if (result?.ok) {
        if (scroll) {
          const places = new Map(result.marks?.map(mark => [mark.anchor, mark.rect]));
          for (const pin of notes.pins) notes.locate(pin.id, places.get(pin.anchor) || null);
        }
        draw(result);
      }
      else warn(result?.reason || loadError);
      setAction('');
    });
  }
  function begin(e) {
    if (action || press.current || e.button !== 0 || !e.isPrimary || !e.nativeEvent.isTrusted) return;
    // A compatibility mousedown after touchend would take the caret
    // straight back out of the editor opened by this tap.
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: position(surface.current, e) };
  }
  function move(e) {
    if (!image || press.current?.id !== e.pointerId) return;
    const { start } = press.current;
    const end = position(surface.current, e);
    const pct = n => n * 100 + '%';
    outline({ left: pct(Math.min(start.x, end.x)), top: pct(Math.min(start.y, end.y)),
      width: pct(Math.abs(start.x - end.x)), height: pct(Math.abs(start.y - end.y)) });
  }
  function cancel() { press.current = null; outline(null); }
  function end(e) {
    const from = press.current;
    if (!from || e.pointerId !== from.id || !e.nativeEvent.isTrusted) return;
    cancel();
    const pos = position(surface.current, e);
    const dx = e.clientX - from.x, dy = e.clientY - from.y;
    const moved = Math.hypot(dx, dy) > 8;
    if (!image && moved) {
      if (Math.abs(dy) > Math.abs(dx)) request(index, { ...from.start, distance: -dy * frame.height / surface.current.clientHeight });
      return;
    }
    const start = moved ? from.start : pos;
    notes.start(pos, ask({ command: 'pick', key: list.key, frame: frame.frame, start, ...pos }), image ? start : null);
  }
  const at = notes.note?.pos.y;
  const hint = notes.pins.length ? 'Tap another spot or edit a pin.' : image ? 'Tap or drag over an area.' : 'Tap a spot to comment.';
  const title = item?.title || 'Comment on a page or picture';
  return createPortal(<div className="phone-points" role="dialog" aria-label="Comment on a page or picture" aria-modal="true"
    onKeyDown={e => { if (e.key === 'Escape' && !notes.note) { e.stopPropagation(); close(); } }}>
    <div className="pp-head">
      {item && <button type="button" onClick={back} aria-label="Back to pages and pictures"><Icon name="back" /></button>}
      <strong>{title}</strong>
      {item && <button type="button" onClick={() => request(index)} disabled={Boolean(action)} aria-label="Refresh preview"><Icon name="refresh" /></button>}
      <button type="button" onClick={close} aria-label="Close preview"><Icon name="close" /></button>
    </div>
    <div className={'pp-stage' + (item ? ' pp-view' : '')} ref={stage}>
      {action && action !== 'scroll' && <div role="status" className="pp-status">{action === 'list' ? 'Finding pages and pictures…' : 'Loading preview…'}</div>}
      {error && <div className="pp-status" role="alert">{error}<button type="button" onClick={back}>Try again</button></div>}
      {!item && list && !error && (list.items.length ? list.items.map((row, index) =>
        <button type="button" className="pp-item" key={index} onClick={() => request(index)}>
          <Icon name={row.kind} />
          <span>{row.title}<small>{{ image: 'Picture', html: 'Page', url: 'Website' }[row.kind]}</small></span>
          <Icon name="next" />
        </button>) : <p className="pp-empty">No pages or pictures yet. Ask the agent to put one in the side panel.</p>)}
      {item && frame && !error && <div className="pp-frame" ref={surface}
        onPointerDownCapture={() => { restingWidth.current = surface.current.clientWidth; }}
        style={{ aspectRatio: frame.width + ' / ' + frame.height, ...(at != null
          ? { position: 'absolute', maxHeight: 'none', width: restingWidth.current || '100%', top: 0,
            transform: 'translateY(min(0px, calc(' + at * 100 + 'cqh - ' + at * 100 + '%)))' }
          : { width: 'min(100%, ' + frame.width / frame.height * 100 + 'cqh)' }) }}>
        <img alt={title} key={frame.image} src={'/transcript-images/' + frame.image} draggable={false}
          onError={() => warn('This preview expired. Open the page or picture again.')} />
        <div className="pp-glass" onPointerDown={begin} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} />
        {area && <div className="pp-area" style={area} />}
        <Pins notes={notes} />
      </div>}
    </div>
    {item && !notes.note && <div className="pp-foot">
      <span>{hint}{frame?.more && !image ? ' Swipe to scroll.' : ''}</span>
      <button type="button" onClick={close}>{count ? 'Review message (' + count.toLocaleString() + ')' : 'Done'}</button>
    </div>}
    <CommentBox notes={notes} surface={surface} phone />
  </div>, document.body);
}
