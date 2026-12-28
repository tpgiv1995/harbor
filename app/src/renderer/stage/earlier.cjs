'use strict';

// WHAT CAME BEFORE. A window holds the newest part of a long session, whole from one
// row on (header.completeFrom: that row's number, and the life of the reading that
// numbered it), and above that at most a few prompts and pictures. The rest is in the
// session's own file and is read back page by page (transcript.js earlier).
// Pure: use-earlier.js keeps the state and asks for the pages.

const EMPTY = Object.freeze({ rows: [], joins: [], edge: null, life: null, before: null, hasMore: true, busy: false, error: '' });
const seqOf = (block) => Number(String(block.key).slice(1));

function liveAfter(blocks, edge) {
  if (edge === null || edge === undefined || edge < 0) return blocks;
  const from = blocks.findIndex((block) => seqOf(block) > edge);
  return from < 0 ? [] : from ? blocks.slice(from) : blocks;
}

// The rows to draw and the one the button stands above. Between the few old prompts
// that are kept and the pages read so far, there is still a gap while there is more.
function shownRows(state, blocks, completeFrom) {
  if (!state.rows.length || (completeFrom !== undefined && state.life != null && state.life !== completeFrom?.life)) {
    const live = completeFrom ? liveAfter(blocks, completeFrom.seq) : blocks;
    return { rows: blocks, at: completeFrom && blocks.length ? blocks.length - live.length : -1 };
  }
  const live = liveAfter(blocks, state.edge);
  const firstTs = state.rows.find((row) => row.ts)?.ts;
  const kept = state.hasMore && firstTs ? blocks.slice(0, blocks.length - live.length).filter((row) => row.ts && row.ts < firstTs) : [];
  return { rows: [...kept, ...state.rows, ...live], at: kept.length };
}

// A page went in front. `asked` is what the window held when it was asked for: a row
// it lost since then was not on the page.
function withPage(state, page, asked, blocks) {
  if (state.life != null && page.life !== state.life) return EMPTY;
  const next = {
    ...state, rows: [...page.blocks, ...state.rows], before: page.before, hasMore: Boolean(page.hasMore), busy: false, error: '',
    edge: state.edge ?? page.edge, life: page.life,
  };
  // Runs of steps never join across a page's end: a folded line whose key changed
  // would lose the place of someone reading there.
  const below = state.rows[0] || liveAfter(blocks, next.edge)[0];
  next.joins = below ? [below.key, ...state.joins] : state.joins;
  return keepDropped(next, asked, blocks);
}

// The live window dropped rows while earlier ones are on screen: they stay, or a hole
// would open between the two.
function keepDropped(state, previous, blocks) {
  if (!state.rows.length) return state;
  const live = new Set(blocks.map((block) => block.key));
  // A newly compacted run still represents the rows it replaced. Moving
  // the page edge past them would also hide the first row and its totals.
  const folds = blocks.filter((row) => row.kind === 'run');
  const dropped = liveAfter(previous, state.edge).filter((block) => !live.has(block.key) &&
    !folds.some((fold) => seqOf(fold) <= seqOf(block) && seqOf(block) <= fold.through));
  if (!dropped.length) return state;
  return { ...state, rows: [...state.rows, ...dropped], edge: Math.max(state.edge ?? -1, ...dropped.map(seqOf)) };
}

const whyNot = (reason) => (reason === 'gone' ? 'The session’s file is gone.' : reason === 'not open' ? 'Reopen this window to read further back.' : 'The earlier messages could not be read. Try again.');

module.exports = { EMPTY, liveAfter, shownRows, withPage, keepDropped, whyNot };
