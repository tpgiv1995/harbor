import React, { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CheckMark } from '../../../src/renderer/Marks.jsx';
import './plus-menu.css';

// What goes into a message, in words (2027-01-01): the same lines as the + menu on the desktop (stage/CommandBar.jsx).
// It lies OVER the conversation, above the message box, so nothing that is being typed moves when it opens.
export function PlusMenu({ button, items, keepFocus, close }) {
  const menu = useRef(null);
  const end = useRef(close);
  end.current = close;
  useLayoutEffect(() => {
    const view = window.visualViewport;
    const card = button.closest('.composer-card');
    const place = () => {
      const rect = card.getBoundingClientRect();
      const node = menu.current;
      node.style.left = rect.left + 'px';
      node.style.width = Math.min(rect.width, 320) + 'px';
      node.style.bottom = window.innerHeight - rect.top + 6 + 'px';
      node.style.maxHeight = rect.top - (view?.offsetTop || 0) - 14 + 'px';
    };
    const outside = (e) => { if (!button.contains(e.target) && !menu.current.contains(e.target)) end.current(); };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end.current(); } };
    const observer = new ResizeObserver(place);
    observer.observe(card);
    place();
    window.addEventListener('resize', place);
    view?.addEventListener('resize', place);
    view?.addEventListener('scroll', place);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      view?.removeEventListener('resize', place);
      view?.removeEventListener('scroll', place);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [button]);
  return createPortal(<div className="composer-menu" role="menu" aria-label="Add to message" ref={menu}>
    {items.map(({ id, label, icon, run, on, disabled }) => <button type="button" key={id} data-act={id} disabled={disabled}
      role={on === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={on}
      onPointerDown={keepFocus} onClick={() => { close(); run(); }}>{icon}<span>{label}</span>{on && <CheckMark size={14} />}</button>)}
  </div>, button.closest('.app-shell') || document.body);
}
