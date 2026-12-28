import { useState, useEffect, useRef } from 'react';
import { useCallback } from '../use-callback.js';
import model from './panel-model.cjs';

function saved(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* session only */ }
}

export function usePanel() {
  const [state, set] = useState(() => model.preferences(saved('harbor-panel')));
  const [items, setItems] = useState({});
  const [seen, setSeen] = useState(() => saved('harbor-panel-seen'));
  const [page, setPage] = useState(false);
  const [full, fill] = useState(false);
  const [request, setRequest] = useState(null);
  const notes = useRef(new Map());
  useEffect(() => save('harbor-panel', state), [state]);
  useEffect(() => save('harbor-panel-seen', seen), [seen]);
  useEffect(() => {
    const api = window.harbor?.panel;
    if (!api) return undefined;
    return model.watchBadges(api, setItems);
  }, []);
  const mark = useCallback((ids) => setSeen((old) => {
    const next = { ...old };
    for (const id of ids) if (items[id]) next[id] = items[id].at;
    return next;
  }), [items]);
  const close = useCallback(() => {
    set((old) => ({ ...old, open: false }));
    fill(false);
    setRequest(null);
    window.dispatchEvent(new Event('harbor-focus-composer'));
  }, []);
  const show = useCallback((tab, detail = {}) => {
    set((old) => ({ ...old, open: true, tab: tab || old.tab }));
    setRequest((old) => ({ ...detail, revision: (old?.revision || 0) + 1 }));
  }, []);
  const rename = useCallback((from, to) => {
    model.moveNotes(notes.current, from, to);
    setRequest((old) => old?.sessionId === from ? { ...old, sessionId: to } : old);
  }, []);
  const toggle = useCallback(() => { if (state.open) close(); else show(); }, [state.open, close, show]);
  const resize = useCallback((width, stage) => {
    fill(false);
    set((old) => ({ ...old, [page ? 'pageWidth' : 'width']: model.widthOf(width, stage) }));
  }, [page]);
  return { ...state, width: full ? '100%' : page ? state.pageWidth : state.width, setPage, full, fill, request, show, close, toggle, resize, items, seen, mark, notes, rename };
}
