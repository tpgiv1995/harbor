'use strict';

const points = require('./preview.cjs');

// A phone draft and a comment at a point share the same rules for
// text on blank lines and the extra final line under the caret.
const TEXT = 3;
const ELEMENT = 1;
const BLOCKS = new Set(['DIV', 'P', 'LI', 'PRE', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

// Serialize `root` up to an optional boundary (container, offset), using the
// browser's own rules for where lines break. Returns the text before the
// boundary, or all of it when there is none.
function serialize(root, stop) {
  let out = '';
  let pendingBreak = false; // a block just closed: the next content starts a line
  let done = false;
  const newline = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  const emit = (text) => {
    if (!text) return;
    if (pendingBreak) { newline(); pendingBreak = false; }
    out += text;
  };
  const walk = (node) => {
    const kids = node.childNodes || [];
    for (let i = 0; i < kids.length && !done; i += 1) {
      if (stop && node === stop.container && i === stop.offset) { done = true; return; }
      const child = kids[i];
      if (child.nodeType === TEXT) {
        const data = String(child.data || '').replace(/ /g, ' ');
        if (stop && child === stop.container) { emit(data.slice(0, stop.offset)); done = true; return; }
        emit(data);
      } else if (child.nodeType === ELEMENT) {
        const name = String(child.nodeName || '').toUpperCase();
        const point = name === 'SPAN' && child.getAttribute?.('data-point');
        if (point && points.parse(point)) {
          emit(point);
        } else if (name === 'BR') {
          if (pendingBreak) { newline(); pendingBreak = false; }
          out += '\n';
        } else if (BLOCKS.has(name)) {
          pendingBreak = false;
          newline();
          walk(child);
          pendingBreak = true;
        } else {
          walk(child);
        }
      }
    }
    if (stop && node === stop.container && !done) done = true;
  };
  walk(root);
  return out;
}

// The text in the box.
function readPlain(root) {
  const raw = serialize(root, null);
  return raw.endsWith('\n') ? raw.slice(0, -1) : raw;
}

// What the box must hold to show `text`: the text plus, when it ends on an
// empty line, the extra "\n" that gives that line a caret.
function displayText(text) {
  const value = String(text || '');
  return value.endsWith('\n') ? `${value}\n` : value;
}

module.exports = { serialize, readPlain, displayText };
