'use strict';

// The ordinary message box owns every saved comment. If someone edited
// one there, a stale pin can never replace their new text.
function revise(draft, before, after, separator = false) {
  if (!before) return draft + (draft && !draft.endsWith('\n') ? '\n' : '') + after;
  const at = draft.indexOf(before);
  if (at < 0 || draft.lastIndexOf(before) !== at) return null;
  let left = draft.slice(0, at), right = draft.slice(at + before.length);
  if (left && !left.endsWith('\n') || right && !right.startsWith('\n')) return null;
  if (!after && right) right = right.slice(1);
  else if (!after && left && separator) left = left.slice(0, -1);
  return left + after + right;
}

function place(bounds, box, x, y, mark = null) {
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
  const low = mark && mark.h < (bounds.bottom - bounds.top) / 2 ? Math.max(y, mark.y + mark.h) : y;
  const high = mark ? Math.min(y, mark.y) : y;
  const below = bounds.bottom - low;
  const above = high - bounds.top;
  const up = below < box.height + 18 && above > below;
  return {
    left: clamp(x - box.width / 2, bounds.left, bounds.right - box.width),
    top: clamp(up ? high - box.height - 18 : low + 18, bounds.top, bounds.bottom - box.height),
  };
}

module.exports = { revise, place };
