'use strict';

// The lines of a text, for every count and for the preview under it. The line end that closes the last line begins no
// other: a file written as "one\n" has one line (it read "2 lines" until 2026-12-31).
function linesOf(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}
const countLines = (text) => linesOf(text).length;

module.exports = { linesOf, countLines };
