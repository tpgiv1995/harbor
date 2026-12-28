'use strict';

// Stage grid geometry and spatial window navigation (Alt+arrows). CommonJS
// so the tests require it directly, the same split file-drop.cjs uses; the
// Stage imports gridDimensions from here too, so navigation math and the
// rendered grid can never disagree about shape.

// Stage layouts: 'tiles' is the adaptive grid below; 'columns' lays every
// window out as a full-height column in one row, left to right. 'focus' and
// 'board' order the windows by something else than their slot: see place().
const STAGE_LAYOUTS = ['tiles', 'focus', 'columns', 'board'];
const LANES = ['Needs you', 'Working', 'Finished'];
const sizes = [1, 2, 4, 9, 16];

// A smaller grid follows the selection. Keep the real slots for launches,
// moves and keyboard navigation. The final page ends at the sixteenth slot.
function gridPage(count, layout, size, selected = 0) {
  const fixed = layout === 'tiles' && sizes.includes(size);
  const offset = fixed ? Math.min(16 - size, Math.floor(selected / size) * size) : 0;
  return { ...gridDimensions(fixed ? size : count, layout), offset };
}

// Adaptive grid: every tile in a layout shares identical cell size.
function gridDimensions(count, layout = 'tiles') {
  if (layout === 'columns') return { cols: Math.max(1, count), rows: 1 };
  if (count <= 1) return { cols: 1, rows: 1 };
  if (count === 2) return { cols: 2, rows: 1 };
  if (count <= 4) return { cols: 2, rows: 2 };
  if (count <= 6) return { cols: 3, rows: 2 };
  if (count <= 9) return { cols: 3, rows: 3 };
  if (count <= 12) return { cols: 4, rows: 3 };
  return { cols: 4, rows: 4 };
}

const DELTAS = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

// The next occupied cell in a straight line from the current one, skipping
// holes, stopping at the grid edge. Straight-line on purpose: the answer to
// "which window is to my right" must be predictable from the screen, never a
// nearest-neighbor guess that jumps rows.
function navigateSlot({ slots, fromSlot, direction, cols, rows }) {
  const delta = DELTAS[direction];
  if (!delta || !Number.isInteger(fromSlot) || !Number.isInteger(cols) || cols < 1 || rows < 1) return null;
  const occupied = new Set((slots || []).filter((slot) => Number.isInteger(slot)));
  let col = fromSlot % cols;
  let row = Math.floor(fromSlot / cols);
  for (;;) {
    col += delta[0];
    row += delta[1];
    if (col < 0 || col >= cols || row < 0 || row >= rows) return null;
    const slot = row * cols + col;
    if (occupied.has(slot)) return slot;
  }
}

// Where each window stands in the two layouts that do not follow the slots.
// `windows` is [{ id, lane }] in slot order. 'focus': the selected window is
// large on the left and the rest stand in a list beside it. 'board': one column
// for each lane that has a window. The slots themselves are never changed, so
// going back to the grid finds every window where it was.
function place(layout, windows, selectedId) {
  const cells = new Map();
  if (layout === 'focus') {
    const lead = windows.find((one) => one.id === selectedId) || windows[0];
    const rest = windows.filter((one) => one !== lead);
    const rows = Math.max(1, rest.length);
    if (lead) cells.set(lead.id, { col: 0, row: 0, span: rows, lead: true });
    rest.forEach((one, row) => cells.set(one.id, { col: 1, row, span: 1 }));
    return { cols: rest.length ? 2 : 1, rows, cells, lanes: [] };
  }
  const lanes = LANES.map((name, lane) => ({ name, lane, ids: windows.filter((one) => one.lane === lane).map((one) => one.id) }))
    .filter((lane) => lane.ids.length);
  const rows = Math.max(1, ...lanes.map((lane) => lane.ids.length));
  // Two rows fill the stage, so a window alone in its lane takes both.
  lanes.forEach((lane, col) => lane.ids.forEach((id, row) => cells.set(id, { col, row, span: lane.ids.length === 1 ? Math.min(2, rows) : 1 })));
  return { cols: Math.max(1, lanes.length), rows, cells, lanes };
}

// Alt+arrows there. In 'focus' the list is walked in slot order, since the
// window one lands on becomes the large one; on the board a lane is walked up
// and down, and sideways goes to the nearest window of the next lane.
function navigatePlaced({ layout, windows, selectedId, direction }) {
  const delta = DELTAS[direction];
  if (!delta) return null;
  if (layout === 'focus') return windows[windows.findIndex((one) => one.id === selectedId) + delta[0] + delta[1]]?.id || null;
  const { cells } = place(layout, windows, selectedId);
  const from = cells.get(selectedId);
  if (!from) return null;
  const near = [...cells].filter(([, cell]) => (delta[0] ? cell.col === from.col + delta[0] : cell.col === from.col && Math.sign(cell.row - from.row) === delta[1]))
    .sort(([, a], [, b]) => Math.abs(a.row - from.row) - Math.abs(b.row - from.row));
  return near[0]?.[0] || null;
}

module.exports = { STAGE_LAYOUTS, LANES, gridDimensions, navigateSlot, navigatePlaced, place, gridPage, sizes };
