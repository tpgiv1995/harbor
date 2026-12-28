import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import earlier from './earlier.cjs';

const { EMPTY, shownRows, withPage, keepDropped, whyNot } = earlier;
// Pages read without being asked for, until the person is back at the latest message:
// past that the button waits for a click, so a run of hundreds of steps folded into a
// few lines never reads a whole file by itself.
const AUTO_PAGES = 4;
// A window that stays at its latest message lets the read-back part go past this.
const KEPT_ROWS = 600;

// The earlier part of one window's session (earlier.cjs). `read` is the client's own
// call; without one there is no button. `beforeRows` runs just before rows go in above.
export function useEarlier({ sessionId, blocks, completeFrom, read, beforeRows }) {
  const [state, setState] = useState(EMPTY);
  const previous = useRef(blocks);
  const latest = useRef(null);
  const asking = useRef(false);
  const autos = useRef(0);
  // Whether these rows were read while the window stood at its latest message.
  const atLatest = useRef(true);
  const life = completeFrom?.life ?? null;
  latest.current = { sessionId, state, blocks, life };

  const clear = useCallback(() => { autos.current = 0; atLatest.current = true; setState((now) => (now === EMPTY ? now : EMPTY)); }, []);
  useEffect(() => clear, [sessionId, clear]);
  // The file was rewritten under the window, so its rows are numbered anew.
  useEffect(() => { if (state.life !== null && life !== state.life) clear(); }, [life, state.life, clear]);
  useEffect(() => {
    const before = previous.current;
    previous.current = blocks;
    if (before !== blocks) setState((now) => keepDropped(now, before, blocks));
  }, [blocks]);

  const load = useCallback(async ({ auto = false, following = false } = {}) => {
    const from = latest.current;
    if (asking.current || !read || !from.state.hasMore) return;
    if (auto && (autos.current >= AUTO_PAGES || from.state.error)) return;
    if (auto) autos.current += 1;
    asking.current = true;
    setState((now) => ({ ...now, busy: true, error: '' }));
    let page;
    try { page = await read({ sessionId, ...(from.state.before ? { before: from.state.before } : {}) }); } catch { page = null; }
    asking.current = false;
    const now = latest.current;
    if (now.sessionId !== sessionId) return;
    if (from.life !== now.life || page?.reason === 'changed' || (page?.ok && page.life !== now.life)) {
      clear();
      return;
    }
    if (!page?.ok) { setState((was) => ({ ...was, busy: false, error: whyNot(page?.reason) })); return; }
    if (!following) atLatest.current = false;
    beforeRows?.();
    setState((was) => withPage(was, page, from.blocks, now.blocks));
  }, [read, sessionId, beforeRows, clear]);

  // Back at the latest message: what was read while scrolled up is let go.
  const settle = useCallback(() => {
    const { rows } = latest.current.state;
    if (rows.length && (!atLatest.current || rows.length > KEPT_ROWS)) clear();
  }, [clear]);

  const { rows, at } = useMemo(() => shownRows(state, blocks, completeFrom ?? null), [state, blocks, completeFrom]);
  const joins = useMemo(() => new Set([...(at > 0 && rows[at] ? [rows[at].key] : []), ...state.joins]), [state.joins, rows, at]);
  return { rows, at: read ? at : -1, joins, open: state.rows.length > 0, more: state.hasMore, busy: state.busy, error: state.error, load, settle };
}
