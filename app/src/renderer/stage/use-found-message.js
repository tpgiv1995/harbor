import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import hits from '../jump/message-hits.cjs';

// A pick can precede the tile, or arrive in an already open one. There
// is only one destination. Never persist a query in the window layout.
let destination = null;
const listeners = new Set();
function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function revealMessage(hit, query) {
  destination = { sessionId: hit.sessionId, hit: { id: hit.id, match: hit.match }, query };
  for (const listener of listeners) listener();
}

export function useFoundMessage({ sessionId, ready, life, rows, read, closeFind }) {
  const request = useSyncExternalStore(subscribe, () => destination?.sessionId === sessionId ? destination : null);
  const [archive, setArchive] = useState(null);
  const [loaded, setLoaded] = useState(null);
  const display = useCallback(value => {
    setLoaded(null);
    setArchive(value);
  }, []);
  const [target, point] = useState(null);
  const [problem, warn] = useState('');
  const last = useRef(null);
  const current = useRef();
  current.current = { rows, read, closeFind };
  useEffect(() => {
    display(null);
    point(null);
    warn('');
  }, [sessionId, life, display]);
  useEffect(() => {
    const resume = e => {
      if (e.detail?.sessionId !== sessionId) return;
      if (destination?.sessionId === sessionId) destination = null;
      display(null);
      point(null);
      warn('');
    };
    window.addEventListener('harbor-conv-follow', resume);
    return () => window.removeEventListener('harbor-conv-follow', resume);
  }, [sessionId, display]);
  useEffect(() => {
    if (!request || !ready) return undefined;
    let active = true;
    last.current = request;
    current.current.closeFind?.();
    warn('');
    const arrive = page => {
      if (!active || request !== destination) return;
      destination = null;
      if (!page?.ok) {
        warn(page ? 'That message has changed or is no longer available.' : 'Couldn’t load this message. Check the connection.');
        return;
      }
      const here = request.query && page.sourceKey != null && current.current.rows.some(b => b.key === page.sourceKey);
      setLoaded(here ? { previous: page.previous, next: page.next, latest: current.current.rows.at(-1)?.key } : null);
      setArchive(previous => here ? null : { ...page,
        latest: !request.query && previous ? previous.latest : current.current.rows.at(-1)?.key });
      const peer = page.blocks.find(b => b.key === 'selected-message')?.peer;
      point({ key: here ? page.sourceKey : 'selected-message', query: request.query, peer });
    };
    current.current.read({ sessionId, hit: request.hit }).then(arrive, () => arrive(null));
    return () => { active = false; };
  }, [request, ready, life, sessionId]);
  const retry = () => {
    const item = last.current;
    if (item?.sessionId === sessionId) revealMessage({ sessionId, ...item.hit }, item.query);
  };
  const move = hit => revealMessage({ sessionId, ...hit }, '');
  return { archive, loaded, display, target, point, problem, retry, move, busy: Boolean(request) };
}

// Respect the shared reading-place keeper, even when a hit is far down
// a long reply. Highlight ranges without modifying React's text nodes.
function findWord(row, query) {
  if (!row || !query) return null;
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const lines = [];
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('[data-copy="skip"], button, [aria-hidden="true"], time')) continue;
    lines.push({ node, at: text.length });
    text += node.data + ' ';
  }
  const span = hits.passage(text, query);
  if (!span) return null;
  const first = lines.findLast(part => part.at <= span.start);
  const last = lines.findLast(part => part.at < span.end);
  const range = document.createRange();
  range.setStart(first.node, span.start - first.at);
  range.setEnd(last.node, span.end - last.at);
  return range.getClientRects().length ? range : null;
}

export function useFoundPlace({ target, point, locate, contentRef, opened, toggle }) {
  const expanded = useRef(null);
  const peerKey = target?.peer ? 'step:' + target.key : null;
  const closed = peerKey && !opened.has(peerKey);
  useLayoutEffect(() => {
    if (!target || !contentRef.current) return undefined;
    if (closed && expanded.current !== target) {
      expanded.current = target;
      toggle(peerKey);
      return undefined;
    }
    const row = [...contentRef.current.children].find(child => child.dataset.anchor === String(target.key));
    const range = findWord(row, target.query);
    const inside = range ? range.getBoundingClientRect().top - row.getBoundingClientRect().top : 0;
    locate(target.key, 16 - Math.max(0, inside - 60));
    if (row) row.dataset.flash = 'true';
    const highlight = range && globalThis.Highlight && new Highlight(range);
    if (highlight) CSS.highlights?.set('harbor-search', highlight);
    const timer = setTimeout(() => point(null), target.query ? 4000 : 1800);
    return () => {
      clearTimeout(timer);
      if (row) delete row.dataset.flash;
      if (highlight && CSS.highlights?.get('harbor-search') === highlight) CSS.highlights.delete('harbor-search');
    };
  }, [target, point, locate, contentRef, closed, peerKey, toggle]);
}
