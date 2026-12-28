'use strict';

function nextChoice(key, at, length) {
  if (key === 'ArrowDown') return Math.max(-1, at - 1);
  return Math.min(length - 1, at + 1);
}
function signature(text, attachments) {
  return JSON.stringify([text, ...attachments.map(a => a.path)]);
}
function accepts(e, blocked, text, attachments, prior) {
  if (blocked || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.nativeEvent?.isComposing) return false;
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return false;
  if (prior) return prior === signature(text, attachments);
  return e.key === 'ArrowUp' && !text && !attachments.length;
}
module.exports = { accepts, nextChoice, signature };
