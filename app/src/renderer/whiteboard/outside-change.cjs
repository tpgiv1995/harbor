'use strict';

const { mergeBoardScene } = require('./board-files.cjs');

// The board on screen was changed by another program: the fresh board to hand to the canvas.
// What waits to be saved goes FIRST, while the store still knows which board it was drawn on:
// its merge keeps both sides. Read first, and the store takes the fresh board for that one, so
// the waiting save, which has none of the change, puts the board back as it was.
async function takeOutsideChange({ id, read, flushSave, pendingRef }) {
  await flushSave();
  const result = await read({ id });
  const waiting = pendingRef.current;
  if (result?.ok && waiting?.id === id) {
    // Drawn while the board was read, or refused a moment ago: it takes the change in here.
    pendingRef.current = { ...waiting, scene: {
      ...waiting.scene,
      elements: mergeBoardScene(waiting.scene.elements, result.board.elements).elements,
      files: { ...result.board.files, ...waiting.scene.files },
    } };
  }
  return result;
}

module.exports = { takeOutsideChange };
