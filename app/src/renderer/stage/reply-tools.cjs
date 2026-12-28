'use strict';

const { isMessage } = require('./step-rows.cjs');

function newMessages(blocks, lastKey) {
  const from = blocks.findIndex((block) => block.key === lastKey);
  return from < 0 ? 0 : blocks.slice(from + 1).filter(isMessage).length;
}

function nextWaiting(ids, current) {
  const order = [...ids];
  return order.length ? order[(order.indexOf(current) + 1) % order.length] : null;
}

function awayFromEnd({ scrollHeight, scrollTop, clientHeight }, limit) {
  return clientHeight > 0 && scrollHeight - scrollTop - clientHeight > (limit ?? Math.max(120, clientHeight / 2));
}

// Where the "New since you looked" line stands from what the window shows: 'above', 'below',
// or null when it can be seen. Both are { top, bottom } in the same coordinates.
function lineSide(line, view) {
  if (line.bottom <= view.top) return 'above';
  return line.top >= view.bottom ? 'below' : null;
}
module.exports = { newMessages, nextWaiting, awayFromEnd, lineSide };
