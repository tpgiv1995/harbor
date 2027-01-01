import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Caret, CloseMark } from '../Marks.jsx';
import { commandText, pickForDraft } from './slash-tokens.cjs';
import './shared-commands.css';

// One picker in both composers. The button is present only on installations
// with a shared command list, and only for commands this session can use.
export function SharedCommands({ commands, text, lastPick, onPick, phone = false, onOpen, keepFocus }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, select] = useState(0);
  const trigger = useRef(null);
  const pop = useRef(null);
  const active = useRef(null);
  useLayoutEffect(() => () => { lastPick.current = ''; }, [lastPick]);
  const layout = useRef(null);
  const id = useId();
  const query = search.trim().toLowerCase();
  const rows = (commands || []).filter(c => !query || commandText(c).toLowerCase().includes(query)
    || c.description?.toLowerCase().includes(query));
  const index = selected < rows.length ? selected : 0;
  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  useLayoutEffect(() => {
    const prefix = lastPick.current;
    if (prefix && text !== prefix && !text.startsWith(prefix + ' ')) lastPick.current = '';
  }, [text, lastPick]);
  const pick = row => {
    const next = pickForDraft(text, row, lastPick.current);
    lastPick.current = next.prefix;
    setOpen(false);
    onPick(next.text);
  };
  useLayoutEffect(() => {
    if (!open || !commands?.length) return undefined;
    const button = trigger.current, panel = pop.current;
    const field = button.closest('.composer-card') || button.closest('.ubar')?.querySelector('.field');
    const shell = button.closest('.app-shell');
    const header = phone ? shell?.querySelector('.app-header') : null;
    const view = window.visualViewport;
    const list = panel.querySelector('.commands-rows');
    const place = () => {
      const rect = (field || button).getBoundingClientRect();
      const left = (view?.offsetLeft || 0) + 8;
      const top = (view?.offsetTop || 0) + 8;
      const w = (view?.width || window.innerWidth) - 16;
      const h = (view?.height || window.innerHeight) - 16;
      const tile = !phone && shell?.querySelector('.win2.sel')?.getBoundingClientRect();
      const width = phone ? Math.min(w, 440) : Math.min(w, 380, Math.max(290, tile?.width || w));
      const right = Math.min(left + w, rect.right);
      // Keep the draft in view. The phone keyboard moves the session header
      // and the composer independently, so measure both after each resize.
      const bottom = Math.min(top + h, Math.max(rect.top - 6, top + 180));
      const head = Math.min(bottom - 180, (header?.getBoundingClientRect().bottom || 0) + 6);
      const space = Math.min(bottom - Math.max(top, head), phone ? 410 : h * 0.52);
      panel.classList.toggle('compact', phone && space < 255);
      panel.style.width = width + 'px';
      panel.style.left = (phone ? left + (w - width) / 2 : Math.max(left, right - width)) + 'px';
      panel.style.bottom = window.innerHeight - bottom + 'px';
      panel.style.maxHeight = space + 'px';
      // Rows can wrap. At rest stop at the last complete row instead of
      // showing the top half of the next label. Scrolling remains free.
      list.style.maxHeight = '';
      const box = list.getBoundingClientRect();
      let height = 0;
      for (const row of list.children) {
        const end = row.getBoundingClientRect().bottom - box.top + list.scrollTop;
        if (end > box.height + 0.5) break;
        height = end;
      }
      if (height > 0) list.style.maxHeight = height + 'px';
    };
    layout.current = place;
    const outside = e => { if (!button.contains(e.target) && !panel.contains(e.target)) setOpen(false); };
    const observer = new ResizeObserver(place);
    observer.observe(button.parentElement);
    if (field) observer.observe(field);
    if (header) observer.observe(header);
    place();
    window.addEventListener('resize', place);
    view?.addEventListener('resize', place);
    view?.addEventListener('scroll', place);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    if (!phone) panel.querySelector('input').focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      layout.current = null;
      window.removeEventListener('resize', place);
      view?.removeEventListener('resize', place);
      view?.removeEventListener('scroll', place);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
    };
  }, [open, phone, commands?.length]);
  useLayoutEffect(() => { layout.current?.(); }, [search]);
  useLayoutEffect(() => { if (open) active.current?.scrollIntoView({ block: 'nearest' }); }, [index, search, open]);
  if (!commands?.length) return null;
  return <>
    <button type="button" className="commands-trigger" ref={trigger} aria-haspopup="dialog"
      onPointerDown={keepFocus} title="Shared commands" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => {
        if (!open) { setSearch(''); select(0); onOpen?.(); }
        setOpen(!open);
      }}>Commands <Caret /></button>
    {open && createPortal(
      <section role="dialog" aria-label="Shared commands" className={'commands-picker' + (phone ? ' phone' : '')}
        ref={pop} id={id} onKeyDown={e => {
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        }}>
        <div className="commands-heading">
          <strong>Shared commands <span>{query && rows.length.toLocaleString() + ' of '}{commands.length.toLocaleString()}</span></strong>
          <button type="button" aria-label="Close shared commands" onClick={close}><CloseMark /></button>
        </div>
        <input placeholder={commands.length === 1 ? 'Find a command' : 'Find ' + commands.length.toLocaleString() + ' commands'} aria-label="Find a shared command" value={search} autoComplete="off"
          spellCheck={false} onChange={e => { setSearch(e.target.value); select(0); }}
          role="combobox" aria-controls={id + '-list'} aria-expanded="true"
          aria-activedescendant={rows.length ? id + '-' + index : undefined}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || !rows.length) return;
            if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) pick(rows[index]); }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              select((index + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length);
            }
          }} />
        <div role="listbox" id={id + '-list'} aria-label="Add to your draft" className="commands-rows">
          {rows.map((row, i) => <button type="button" role="option" key={row.name} id={id + '-' + i}
            ref={i === index ? active : null} aria-selected={index === i} tabIndex={-1}
            onMouseDown={e => e.preventDefault()} onClick={() => pick(row)}>
            <span>{commandText(row)}</span>
            {row.description && <small>{row.description}</small>}
          </button>)}
        </div>
        {!rows.length && <p role="status">No matching commands. Try a shorter name.</p>}
      </section>, (phone && trigger.current?.closest('.app-shell')) || document.body)}
  </>;
}
