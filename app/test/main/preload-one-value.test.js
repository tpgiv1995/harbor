'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

// The router between a window and main (rpc/ipc-transport.js) carries ONE value. A second argument is dropped without
// an error: "only the unused ones" never arrived, and Close took every browser it was given (2027-01-01).
test('every call from a window to main carries one value', () => {
  const text = fs.readFileSync(path.join(__dirname, '../../src/preload/index.js'), 'utf8');
  const calls = [...text.matchAll(/ipcRenderer\.(?:invoke|send)\(/g)];
  assert.ok(calls.length > 100);
  const two = [];
  for (const call of calls) {
    let depth = 1;
    let commas = 0;
    let quote = null;
    let at = call.index + call[0].length;
    const from = at;
    for (; depth > 0; at += 1) {
      const c = text[at];
      if (quote) { if (c === '\\') at += 1; else if (c === quote) quote = null; continue; }
      if (c === "'" || c === '"' || c === '`') quote = c;
      else if ('([{'.includes(c)) depth += 1;
      else if (')]}'.includes(c)) depth -= 1;
      else if (c === ',' && depth === 1 && !/^\s*\)/.test(text.slice(at + 1))) commas += 1;
    }
    if (commas > 1) two.push(text.slice(from, at - 1));
  }
  assert.deepEqual(two, []);
});
