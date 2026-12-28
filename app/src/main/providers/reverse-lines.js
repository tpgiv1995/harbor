'use strict';

// Visit the lines of a file newest first, for a reader that wants the last
// record of some kind and cannot say how far back it is. The file is read in
// fixed-size pieces that never overlap, so the memory used is one piece plus the
// longest line, whatever the file weighs. `visit(line)` gets the raw bytes of a
// line that contains one of `marks` and answers true to stop.

const fs = require('node:fs');

const CHUNK = 1024 * 1024;

// push(chunk, isFileStart) takes the pieces from last to first; true when the
// visitor stopped it.
function createReverseLines(marks, visit) {
  let carry = []; // the end of a line whose beginning has not been read yet
  const offer = (line) => line.length > 0 && marks.some((mark) => line.includes(mark)) && visit(line) === true;
  return {
    push(chunk, isFileStart = false) {
      let end = chunk.length;
      const newlineBefore = () => (end > 0 ? chunk.lastIndexOf(0x0a, end - 1) : -1);
      for (let at = newlineBefore(); at >= 0; at = newlineBefore()) {
        const piece = chunk.subarray(at + 1, end);
        const line = carry.length ? Buffer.concat([piece, ...carry]) : piece;
        carry = [];
        if (offer(line)) return true;
        end = at;
      }
      if (end > 0) carry.unshift(chunk.subarray(0, end));
      return isFileStart && carry.length > 0 && offer(carry.length === 1 ? carry[0] : Buffer.concat(carry));
    },
  };
}

async function visitLinesFromEnd(file, marks, visit, { chunkBytes = CHUNK } = {}) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const lines = createReverseLines(marks, visit);
    for (let end = size; end > 0; end -= chunkBytes) {
      const start = Math.max(0, end - chunkBytes);
      const buffer = Buffer.allocUnsafe(end - start);
      let filled = 0;
      while (filled < buffer.length) {
        const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, start + filled);
        if (!bytesRead) throw new Error('it became shorter while it was read');
        filled += bytesRead;
      }
      if (lines.push(buffer, start === 0)) return;
    }
  } finally {
    await handle.close();
  }
}

module.exports = { visitLinesFromEnd };
