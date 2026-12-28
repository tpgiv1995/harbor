'use strict';

function windowsByUse(tiles, selected, recent) {
  const open = new Set(tiles.map(t => t.sessionId));
  const restored = [...tiles].sort((a, b) => (b.lastSel || 0) - (a.lastSel || 0));
  return [...new Set([selected, ...recent, ...restored.map(t => t.sessionId)])].filter(id => open.has(id));
}

function step(order, index, backwards) {
  return (index + (backwards ? -1 : 1) + order.length) % order.length;
}
module.exports = { windowsByUse, step };
