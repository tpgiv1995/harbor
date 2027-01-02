import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cards, entry, step } from './island.cjs';

export const paths = {
  Now: 'M2 10h4l3-7 3 14 3-7h3',
  // The dial's box is centred on 10: an open bottom drawn any higher floats above the row.
  Plans: 'M5 16A7 7 0 1 1 15 16M10 11.5l3-3.6',
  New: 'M3 15.5v-11h5l2 2h7v9zM8 10.7h4m-2-2v4',
  Windows: 'M3 3h14v14H3zM10 3v14M3 10h14',
  Screen: 'M3 3h14v10H3zM10 13v4m-4 0h8',
  Computer: 'M5 5h10v10H5zM8 8h4v4H8zM8 2v3m4-3v3M8 15v3m4-3v3M2 8h3m-3 4h3m10-4h3m-3 4h3',
  Previous: 'M12 5l-5 5 5 5', Next: 'M8 5l5 5-5 5', Close: 'M5 5l10 10M5 15 15 5', Plus: 'M10 3v14M3 10h14',
};
export function SymbolIcon({ name }) {
  return <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor"
    strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

// Only the shortcut lends the island focus. Pointer navigation leaves the
// command bar's selection and keyboard shortcuts alone.
export function useIsland(waiting, reset) {
  const bar = useRef(null);
  const prior = useRef(null);
  const [last, remember] = useState(() => {
    try { return entry(localStorage.getItem('harbor-island-card'), 0); } catch { return 'Now'; }
  });
  const [view, set] = useState({ shape: 'rest', card: 'Now', direction: 0 });
  const { card, shape } = view;
  const open = shape !== 'rest';
  const close = () => {
    if (prior.current && bar.current?.contains(document.activeElement)) prior.current.focus?.({ preventScroll: true });
    prior.current = null;
    set({ shape: 'rest', card, direction: 0 });
    reset();
  };
  const row = keyboard => {
    if (keyboard) prior.current = document.activeElement;
    set({ shape: 'row', card: entry(last, waiting), direction: 0 });
  };
  const choose = (name, direction = Math.sign(cards.indexOf(name) - cards.indexOf(card))) => {
    remember(name);
    try { localStorage.setItem('harbor-island-card', name); } catch { /* Remember in this window. */ }
    set({ shape: 'card', card: name, direction: shape === 'card' ? direction : 0 });
  };
  const next = delta => {
    const name = step(card, delta);
    if (shape === 'card') choose(name, delta);
    else set({ ...view, card: name });
  };
  // Only the keyboard has a step between a card and rest: its focus stays on the row.
  const back = () => {
    if (shape === 'card' && prior.current) set({ shape: 'row', card, direction: 0 });
    else close();
  };
  useLayoutEffect(() => {
    if (prior.current && open) bar.current.querySelector('[data-card="' + card + '"]')?.focus({ preventScroll: true });
  }, [view]);
  useEffect(() => {
    const key = e => {
      if (e.key !== 'Escape' && e.target.closest?.('.terminal-pane,.tile-tty,.xterm')) return;
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key === '.') {
        if (!e.repeat) { if (open) close(); else row(true); }
      } else if (open && e.key === 'Escape') back();
      else if (open && bar.current.contains(e.target) && !e.altKey && !e.ctrlKey && !e.metaKey &&
        !e.target.closest?.('[role="radiogroup"]') && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        next(e.key === 'ArrowLeft' ? -1 : 1);
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // The gauges are a button for the Computer card: their own click closes it again.
    const outside = e => { if (!bar.current?.contains(e.target) && !e.target.closest?.('.machine')) close(); };
    const plans = () => choose('Plans');
    const computer = () => { if (shape === 'card' && card === 'Computer') close(); else choose('Computer'); };
    window.addEventListener('keydown', key, true);
    window.addEventListener('harbor-open-plans', plans);
    window.addEventListener('harbor-open-computer', computer);
    if (open) window.addEventListener('pointerdown', outside, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('harbor-open-plans', plans);
      window.removeEventListener('harbor-open-computer', computer);
      window.removeEventListener('pointerdown', outside, true);
    };
  }, [view, waiting, last]);
  return { ...view, bar, open, waiting, row, back, next, choose, close };
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// A departing layer is inert and never keeps a live subscription. Snapshot
// just the transitioning region, including any partly completed slide.
function Layer({ children, motion, panel = false, ...props }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (reduced()) return;
    const distance = panel ? motion.current * 42 : 0;
    node.animate([{ opacity: 0, transform: 'translateX(' + distance + 'px)' }, { opacity: 1, transform: 'none' }],
      { duration: 200, easing: 'ease-out' });
    return () => {
      if (reduced() || !node.isConnected) return;
      const copy = node.cloneNode(true);
      copy.inert = true;
      copy.setAttribute('aria-hidden', 'true');
      const style = getComputedStyle(node);
      Object.assign(copy.style, { position: 'absolute', top: node.offsetTop + 'px', left: node.offsetLeft + 'px',
        width: node.offsetWidth + 'px', height: node.offsetHeight + 'px', pointerEvents: 'none',
        transform: style.transform, opacity: style.opacity });
      node.parentElement.append(copy);
      copy.scrollTop = node.scrollTop;
      const out = panel ? -motion.current * 42 : 0;
      const animation = copy.animate([{ opacity: 0, transform: 'translateX(' + out + 'px)' }], { duration: 175, fill: 'forwards' });
      animation.onfinish = animation.oncancel = () => copy.remove();
    };
  }, []);
  return <div ref={ref} {...props}>{children}</div>;
}

// One row, at rest and above a card: what goes on, then a button for every card. A button never moves,
// neither under the pointer nor when it is pressed: only the words before the buttons change.
function Row({ nav, line, count, told, search }) {
  const active = nav.shape === 'card';
  const chosen = nav.open ? nav.card : 'Now';
  const button = name => <button key={name} type="button" data-card={name} aria-label={name} title={name === 'Now' ? 'Now · ' + count : name}
    aria-description={name !== 'Now' ? undefined : nav.waiting ? nav.waiting + ' waiting' : count}
    aria-pressed={active && name === nav.card} tabIndex={name === chosen ? 0 : -1}
    onClick={() => nav.choose(name)}>
    <SymbolIcon name={name} />
  </button>;
  return <div className="island-row" role="group" aria-label="Island controls">
    {button('Now')}
    <div className="island-said">{nav.open ? <>
      <strong className="island-name">{nav.card}</strong>
      {active && <button type="button" aria-label="Previous card" onClick={() => nav.next(-1)}><SymbolIcon name="Previous" /></button>}
      {active && <button type="button" aria-label="Next card" onClick={() => nav.next(1)}><SymbolIcon name="Next" /></button>}
      {line && <span role="status" className="island-pending" title={line}>{line}</span>}
    </> : told}</div>
    {cards.filter(name => name !== 'Now').map(button)}
    {nav.open ? <button type="button" aria-label="Close island" onClick={nav.close}><SymbolIcon name="Close" /></button> : search}
  </div>;
}

export function IslandBody({ nav, children, pin, freeze, ...row }) {
  const { open, shape, card, bar, direction } = nav;
  const motion = useRef(0);
  motion.current = direction;
  const size = useRef(null);
  const pointer = useRef(null);
  const swiped = useRef(false);
  const wheel = useRef({ at: -Infinity, dx: 0 });
  useLayoutEffect(() => {
    const body = bar.current;
    const fit = () => {
      const { offsetWidth, offsetHeight } = size.current;
      body.style.width = offsetWidth + 2 + 'px';
      body.style.height = offsetHeight + 2 + 'px';
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(size.current);
    return () => observer.disconnect();
  }, []);
  return <div className="island-slot">
    <div className="island-body" ref={bar} data-shape={shape}
      onDoubleClick={e => e.stopPropagation()} onMouseDown={e => e.preventDefault()}
      onPointerEnter={() => { if (!open) freeze(true); }} onPointerLeave={() => freeze(false)}
      onPointerDown={e => { swiped.current = false; pointer.current = e.button === 0 && open ? [e.clientX, e.clientY] : null; }}
      onPointerMove={e => {
        if (!pointer.current || !(e.buttons & 1)) return;
        const dx = e.clientX - pointer.current[0];
        if (Math.abs(dx) > Math.max(32, Math.abs(e.clientY - pointer.current[1]) * 1.5)) {
          pointer.current = null;
          swiped.current = true;
          nav.next(dx < 0 ? 1 : -1);
        }
      }}
      onPointerUp={() => { pointer.current = null; }} onPointerCancel={() => { pointer.current = null; }}
      onClickCapture={e => { if (swiped.current && e.detail) { e.stopPropagation(); e.preventDefault(); } }}
      onWheel={e => {
        if (!open || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
        const w = wheel.current;
        if (e.timeStamp - w.at > 160) w.dx = 0;
        w.at = e.timeStamp;
        if (w.dx == null) return;
        w.dx += e.deltaX * (e.deltaMode ? 30 : 1);
        if (Math.abs(w.dx) >= 24) { nav.next(Math.sign(w.dx)); w.dx = null; }
      }}>
      <div ref={size} className="island-size">
        <Row nav={nav} {...row} />
        {shape === 'card' && <Layer key={card} motion={motion} panel className="needs-panel" role="region" aria-label={card}
          onPointerEnter={() => pin(true)} onPointerLeave={() => pin(false)}>
          {children}
        </Layer>}
      </div>
    </div>
  </div>;
}
