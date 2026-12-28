'use strict';

// Where the opt-in per-turn cards stand in a conversation (the parser half is
// main/providers/turn-cards.js). Pure functions over the parsed blocks, shared
// by the desktop and the phone conversation.

const NO_CARDS = Object.freeze([]);

// The parser writes a turn's `edits` block at the turn's first edit and keeps it
// current. It is drawn where the turn ENDS: after the last block with the same
// turn number (a queued message drawn inside a turn can belong to the next one,
// so the numbers are not in runs). The newest turn's card waits for the turn to
// finish. A conversation without cards comes back as the very same array.
function placeTurnCards(blocks, running) {
  let latest = 0;
  let has = false;
  for (const block of blocks || []) {
    if (block.turnNo > latest) latest = block.turnNo;
    if (block.kind === 'edits') has = true;
  }
  const liveTurn = running && latest > 0 ? latest : null;
  if (!has) return { blocks: blocks || NO_CARDS, cardAfter: null, liveTurn };
  const rest = blocks.filter((block) => block.kind !== 'edits');
  const lastOf = new Map();
  for (const block of rest) if (block.turnNo) lastOf.set(block.turnNo, block.key);
  const cardAfter = new Map(); // block key -> the edits block drawn after it
  for (const card of blocks) {
    if (card.kind !== 'edits' || card.turnNo === liveTurn || !card.files?.length) continue;
    const after = lastOf.get(card.turnNo);
    if (after) cardAfter.set(after, card);
  }
  return { blocks: rest, cardAfter, liveTurn };
}

// The cards due after one drawn item (`keys`: the blocks it draws). A run of
// actions can hold the end of one turn and the start of the next, which a
// background result opened, so an item can close more than one.
function cardsAfterItem(cardAfter, keys) {
  if (!cardAfter) return NO_CARDS;
  const cards = keys.map((key) => cardAfter.get(key)).filter(Boolean);
  return cards.length ? cards : NO_CARDS;
}

function editTotals(rows) {
  let added = 0;
  let removed = 0;
  for (const row of rows || []) {
    added += row.added || 0;
    removed += row.removed || 0;
  }
  return { added, removed };
}

// A short label by extension; null means the generic file glyph.
const BADGES = {
  js: 'JS', cjs: 'JS', mjs: 'JS', jsx: 'JSX', ts: 'TS', tsx: 'TSX', mts: 'TS', cts: 'TS',
  py: 'PY', pyi: 'PY', md: 'MD', mdx: 'MD', markdown: 'MD', txt: 'TXT',
  json: 'JSON', jsonl: 'JSON', yaml: 'YML', yml: 'YML', toml: 'TOML',
  css: 'CSS', scss: 'CSS', html: 'HTML', htm: 'HTML', sh: 'SH', bash: 'SH', zsh: 'SH', ps1: 'PS',
  go: 'GO', rs: 'RS', rb: 'RB', java: 'JAVA', swift: 'SWIFT', sql: 'SQL', ipynb: 'NB',
};

function fileBadge(filePath) {
  const name = String(filePath || '').split(/[\\/]/).pop();
  const dot = name.lastIndexOf('.');
  return dot > 0 ? BADGES[name.slice(dot + 1).toLowerCase()] || null : null;
}

function filesLabel(n) {
  return `Edited ${n} file${n === 1 ? '' : 's'}`;
}

module.exports = { placeTurnCards, cardsAfterItem, editTotals, fileBadge, filesLabel };
