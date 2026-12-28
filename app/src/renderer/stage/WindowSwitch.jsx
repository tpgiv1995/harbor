import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ProjectIcon } from './ProjectIcon.jsx';
import order from './window-order.cjs';
import './window-switch.css';

export function SessionLine({ session, state, age }) {
  return <>
    <ProjectIcon label={session.project} />
    <span className="switch-name">{session.title || session.childTitle || session.firstPrompt || session.project}</span>
    <span className="switch-state">{state}</span>
    {age && <span className="switch-state">{age}</span>}
  </>;
}

export function WindowSwitch({ tiles, selectedId, select, sessions, stateFor, concealed }) {
  const recent = useRef([]);
  const cycle = useRef(null);
  const [list, show] = useState(null);
  const active = useRef(null);
  useLayoutEffect(() => {
    recent.current = order.windowsByUse(tiles, selectedId, recent.current);
  }, [selectedId, tiles]);
  useLayoutEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }); }, [list]);
  useEffect(() => {
    const finish = id => {
      cycle.current = null;
      show(null);
      if (id && recent.current.includes(id)) {
        select(id);
        requestAnimationFrame(() => window.dispatchEvent(new Event('harbor-focus-composer')));
      }
    };
    const cancel = () => finish(null);
    const down = e => {
      if (cycle.current && e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancel();
        return;
      }
      if (e.key !== 'Tab' || !e.ctrlKey || e.altKey || e.metaKey || recent.current.length < 2) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const prev = cycle.current;
      const ids = prev?.ids || recent.current;
      cycle.current = { ids, index: order.step(ids, prev?.index || 0, e.shiftKey) };
      if (prev) show(cycle.current);
    };
    const up = e => {
      const choice = cycle.current;
      if (choice && e.key === 'Control') finish(choice.ids[choice.index]);
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', cancel);
    };
  }, [select]);
  if (!list || concealed) return null;
  return createPortal(<div className="window-switch" role="listbox" aria-label="Open windows">
    {list.ids.map((id, i) => {
      const session = sessions.get(id);
      return session && <div key={id} role="option" aria-selected={i === list.index}
        ref={i === list.index ? active : null} className="switch-line">
        <SessionLine session={session} state={stateFor(session)} />
      </div>;
    })}
  </div>, document.body);
}
