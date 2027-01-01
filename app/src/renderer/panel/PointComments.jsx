import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useCallback } from '../use-callback.js';
import model from '../../shared/preview.cjs';
import comments from './comments.cjs';
import { readPlain, displayText } from '../../shared/editable-text.cjs';
import './comments.css';

export function CommentIcon({ size = 16 }) {
  return <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 15 2.5 18V5A2.5 2.5 0 0 1 5 2.5h10A2.5 2.5 0 0 1 17.5 5v7.5A2.5 2.5 0 0 1 15 15H6ZM7 8.75h6M10 5.75v6" />
  </svg>;
}

// A synchronous handoff to the mounted composer for this session.
// No send, second draft, or delayed write to a newly selected window.
export function useCommentDraft(sessionId, text, setText, disabled) {
  const current = useRef();
  current.current = { text, setText, disabled };
  useLayoutEffect(() => {
    if (!sessionId) return undefined;
    const receive = ({ detail }) => {
      if (!detail || detail.sessionId !== sessionId || detail.accepted) return;
      const draft = current.current;
      if (draft.disabled) return;
      const next = comments.revise(draft.text, detail.before, detail.after, detail.separator);
      if (next === null) { detail.changed = true; return; }
      detail.separator = detail.before ? detail.separator : Boolean(draft.text && !draft.text.endsWith('\n'));
      draft.text = next;
      draft.setText(next);
      if (!detail.before) detail.number = model.split(next).filter(part => part.point?.page === detail.page).length;
      detail.accepted = true;
    };
    window.addEventListener('harbor-point-comment', receive);
    return () => window.removeEventListener('harbor-point-comment', receive);
  }, [sessionId]);
}

export function useComments(sessionId, finished) {
  const [pins, pin] = useState([]);
  const [note, open] = useState(null);
  const [error, warn] = useState('');
  const serial = useRef(0);
  const cancel = useCallback(() => { serial.current++; open(null); warn(''); }, []);
  const clear = useCallback(() => { cancel(); pin([]); }, [cancel]);
  // A file save can reload the guest halfway through a sentence. Keep
  // both the active editor and the captured reference to the old page.
  const pageChanged = useCallback(() => {
    pin([]);
    open(prev => prev && { ...prev, detached: true });
  }, []);
  const start = useCallback((pos, request, from) => {
    const id = ++serial.current;
    warn('');
    const area = from && Math.max(Math.abs(from.x - pos.x), Math.abs(from.y - pos.y)) >= .005;
    const rect = area ? { x: Math.min(pos.x, from.x), y: Math.min(pos.y, from.y),
      w: Math.abs(pos.x - from.x), h: Math.abs(pos.y - from.y) } : undefined;
    const center = rect ? { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 } : pos;
    open({ pos: center, id, words: '', rect, area });
    request.then(result => {
      if (serial.current !== id) return;
      const point = result?.ok && model.parse(result.text);
      if (point) open(prev => prev && { ...prev, reference: result.text, point, rect: result.rect || prev.rect,
        location: result.rect?.w ? (pos.x - result.rect.x) / result.rect.w : null, anchor: result.anchor });
      else warn(result?.reason || 'Couldn’t find that spot. Cancel and choose it again.');
    }, () => { if (serial.current === id) warn('Couldn’t reach this page. Cancel and try again.'); });
  }, []);
  const edit = pin => { warn(''); open(pin); };
  const save = (words, remove = false) => {
    if (!note?.reference || (!remove && !words.trim())) return;
    const before = note.message ? note : null;
    const after = remove ? '' : note.reference + ' ' + words;
    const detail = { sessionId, page: note.point.page, before: before?.message, after, separator: before?.separator };
    window.dispatchEvent(new CustomEvent('harbor-point-comment', { detail }));
    if (!detail.accepted) {
      warn(detail.changed ? 'This comment changed. Edit it in the message box.' : 'This message box is unavailable. Your comment is still here.');
      return;
    }
    const saved = { ...note, words, message: after, separator: detail.separator, number: note.number ?? detail.number };
    if (!note.detached) pin(all => {
      if (remove) return all.filter(p => p.id !== note.id).map(p =>
        p.number > note.number ? { ...p, number: p.number - 1 } : p);
      return before ? all.map(p => p.id === note.id ? saved : p) : [...all, saved];
    });
    cancel();
  };
  const sent = useCallback(e => {
    if (e.detail?.sessionId !== sessionId) return;
    clear();
    finished?.();
  }, [sessionId, clear, finished]);
  useEffect(() => {
    window.addEventListener('harbor-conv-follow', sent);
    return () => window.removeEventListener('harbor-conv-follow', sent);
  }, [sent]);
  const locate = useCallback((id, rect) => pin(all => all.map(p => p.id === id ? { ...p, rect,
    pos: rect ? { x: rect.x + rect.w * (p.location ?? .5), y: rect.y + rect.h / 2 } : p.pos } : p)), []);
  return { start, cancel, clear, pageChanged, pins, note, edit, save, error, locate };
}

const percent = n => 'clamp(15px, ' + Math.max(0, Math.min(1, n)) * 100 + '%, calc(100% - 15px))';
function pinStyle(p) {
  const box = p.rect;
  if (box === null || (box && (box.x >= 1 || box.y >= 1 || box.x + box.w <= 0 || box.y + box.h <= 0))) {
    return { display: 'none' };
  }
  const top = box?.w > 0 && box?.h > 0 && (p.area || box.h < .65);
  return { left: percent(p.pos.x), top: percent(top ? box.y : p.pos.y) };
}
function SelectedSpot({ note, saved }) {
  const { rect } = note;
  if (note.detached || !rect?.w || !rect?.h || (!note.area && rect.w * rect.h > .9)) return null;
  const pct = n => n * 100 + '%';
  return <span className={saved ? 'spot-target saved' : 'spot-target'} aria-hidden="true" style={{
    left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h),
  }} />;
}
export function Pins({ notes }) {
  // Immediately after a swipe the browser can deliver both touch
  // events but suppress the compatibility click. Use the tap itself.
  const touch = useRef(null);
  const down = e => {
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    e.preventDefault();
    touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const up = (e, pin) => {
    const from = touch.current;
    if (!from || e.pointerId !== from.id) return;
    touch.current = null;
    if (Math.hypot(e.clientX - from.x, e.clientY - from.y) <= 8) notes.edit(pin);
  };
  return <>
    {notes.pins.map(p => p.area && p.id !== notes.note?.id && <SelectedSpot key={p.id} note={p} saved />)}
    {notes.pins.map(p =>
      <button type="button" className="spot-pin" key={p.id} title={p.words}
        onPointerDown={down} onPointerUp={e => up(e, p)} onPointerCancel={() => { touch.current = null; }}
        onClick={e => { if (e.detail === 0 || e.nativeEvent.pointerType !== 'touch') notes.edit(p); }}
        style={pinStyle(p)}
        aria-label={'Edit comment ' + p.number.toLocaleString() + ' on ' + p.point.name}>
        {p.number.toLocaleString()}
      </button>)}
    {notes.note && <SelectedSpot note={notes.note} />}
    {notes.note && !notes.note.detached && !notes.note.message && <span className="spot-pin spot-current" aria-hidden="true"
      style={pinStyle(notes.note)} />}
  </>;
}

function CommentField({ surface, notes, phone }) {
  const { note, save, cancel, error } = notes;
  const frame = useRef(null), field = useRef(null), pressedHere = useRef(false);
  const [text, update] = useState(note.words);
  const [style, place] = useState({ visibility: 'hidden' });
  useLayoutEffect(() => {
    document.body.setAttribute('data-comment-open', '');
    field.current.textContent = displayText(note.words);
    return () => document.body.removeAttribute('data-comment-open');
  }, [note.id]);
  useLayoutEffect(() => {
    const card = frame.current, area = surface.current, input = field.current;
    if (!card || !area || !input) return undefined;
    const fit = () => {
      const box = area.getBoundingClientRect();
      const screen = window.visualViewport;
      const left = screen?.offsetLeft || 0, top = screen?.offsetTop || 0;
      const right = left + (screen?.width || innerWidth), bottom = top + (screen?.height || innerHeight);
      const limits = { left: Math.max(left + 8, Math.min(box.left + 8, right - card.offsetWidth - 8)),
        right: Math.min(right - 8, Math.max(box.right - 8, left + card.offsetWidth + 8)),
        top: top + 8, bottom: bottom - 8 };
      if (box.height > card.offsetHeight + 32 && box.top >= top && box.bottom <= bottom) {
        limits.top = box.top + 8;
        limits.bottom = box.bottom - 8;
      }
      const { x, y } = note.pos;
      const mark = !note.detached && note.rect && note.rect.h < .65
        ? { y: box.top + note.rect.y * box.height, h: note.rect.h * box.height } : null;
      place(comments.place(limits, card.getBoundingClientRect(), box.left + x * box.width, box.top + y * box.height, mark));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(area);
    observer.observe(card);
    window.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('scroll', fit);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fit);
      window.visualViewport?.removeEventListener('resize', fit);
      window.visualViewport?.removeEventListener('scroll', fit);
    };
  }, [note, surface]);
  const shown = style.visibility !== 'hidden';
  useLayoutEffect(() => {
    if (!shown) return;
    field.current?.focus({ preventScroll: true });
    if (note.words && field.current) window.getSelection()?.collapse(field.current, field.current.childNodes.length);
  }, [shown]);
  const add = () => save(text);
  // A touch click can be retargeted to the editor that opened on the
  // very same pointerup. Only a fresh press can activate its buttons.
  const guard = e => {
    if (e.detail && !pressedHere.current) { e.preventDefault(); e.stopPropagation(); }
  };
  return <div className={'spot-layer' + (phone ? ' spot-phone' : '')}
    onPointerDownCapture={e => {
      pressedHere.current = true;
      if (e.target.closest('button, .spot-input, .spot-card *[role=alert]')) return;
      e.preventDefault();
      field.current?.focus({ preventScroll: true });
    }}
    onPointerCancelCapture={() => { pressedHere.current = false; }}
    onMouseDownCapture={e => {
      guard(e);
      if (!e.target.closest('button, .spot-input')) e.preventDefault();
    }} onClickCapture={e => { guard(e); pressedHere.current = false; }}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Tab') {
        const stops = [...frame.current.querySelectorAll('[contenteditable],button:enabled')];
        const next = stops.indexOf(e.target) + (e.shiftKey ? -1 : 1);
        e.preventDefault();
        stops[(next + stops.length) % stops.length]?.focus({ preventScroll: true });
      } else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
      else if (e.key === 'Enter' && !e.shiftKey && e.target === field.current) {
        e.preventDefault();
        if (!e.repeat) add();
      }
    }}>
    <section className="spot-card" ref={frame} style={style} role="dialog" aria-label="Comment" aria-modal="true">
      <div className="spot-label"><CommentIcon /><strong>{note.point ? model.caption(note.point) : 'Finding this spot…'}</strong></div>
      <div ref={field} role="textbox" aria-multiline="true" aria-label="Comment" className="spot-input"
        contentEditable="plaintext-only" data-placeholder="What should change?" autoCorrect="on" autoCapitalize="sentences"
        enterKeyHint="done" onInput={e => update(readPlain(e.currentTarget))} />
      {note.detached && !error && <div className="spot-info" role="status">The page reloaded. Your comment still points to the earlier version.</div>}
      {error && <div className="spot-error" role="alert">{error}</div>}
      <div className="spot-actions">
        {note.message && <button type="button" className="spot-remove" onClick={() => save('', true)}>Remove</button>}
        <button type="button" onClick={cancel}>Cancel</button>
        <button type="button" className="spot-add" disabled={!text.trim() || !note.reference} onClick={add}>
          {note.message ? 'Save' : 'Add to message'}
        </button>
      </div>
    </section>
  </div>;
}

export function CommentBox({ notes, surface, phone = false }) {
  return notes.note && createPortal(<CommentField key={notes.note.id} {...{ surface, notes, phone }} />, document.body);
}
