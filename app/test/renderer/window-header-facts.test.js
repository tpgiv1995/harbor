'use strict';

// Every window header shows the project, the title, the state and its time, the
// model and effort, the context and the plan, with sixteen windows open and while
// the window waits for an answer too. The sizes were measured in the real screen;
// what a rule can break here is hiding one of them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = ['styles.css', 'stage/window.css'].map((file) => fs.readFileSync(path.join(__dirname, '../../src/renderer', file), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
const FACTS = /\.(?:wh-meta|wh-top|pj|ti-row|ti|runstate|work-meter|model|model-name|eff|model-acct|gauge|cache-chip)$/;

test('no rule hides a fact in a window header', () => {
  const hidden = [];
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/display:\s*none/.test(body)) continue;
    for (const selector of selectors.split(/,(?![^(]*\))/).map((one) => one.trim())) if (/\.(?:win2|wh)\b/.test(selector) && FACTS.test(selector)) hidden.push(selector);
  }
  assert.deepEqual(hidden, []);
});

test('sixteen windows keep the whole chip line by size alone', () => {
  assert.match(css, /@container win \(max-width: 359px\)/);
  assert.match(css, /@container win \(max-width: 315px\)/);
});

// 2026-12-28: a name was cut because the project, the state and the buttons stood in its way.
test('two lines: the project with the facts, then the name with its buttons, and the name never wraps', () => {
  const jsx = fs.readFileSync(path.join(__dirname, '../../src/renderer/stage/SessionTile.jsx'), 'utf8');
  const at = (name) => { const i = jsx.indexOf(`className="${name}"`); assert.ok(i > 0, name); return i; };
  const order = ['wh-top', 'pj', 'wh-facts', 'wh-meta', 'ti-row', 'wh-state', 'wh-ctl'].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(css, /\.wh \.ti\s*\{[^}]*white-space:\s*nowrap/);
  assert.doesNotMatch(css, /\.wh \.pj\s*\{[^}]*max-width/, 'no fixed limit on a project name');
});

test('a small window shows its buttons under the pointer, to the keyboard, and when one has something to say', () => {
  assert.match(css, /\.wh:not\(:hover, :has\(\.wh-ctl :focus-visible\)\) \.ico:not\(\.on, \.off, :has\(> i\)\) \{ position: absolute;[^}]*opacity: 0; pointer-events: none; \}/);
  // A browser drops a :has() inside a :has() without a word: the button that stayed lost its place at the right end (2026-12-28).
  for (const [, inner] of css.matchAll(/:has\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)) assert.doesNotMatch(inner, /:has\(/, inner);
});

test('ready is a dot and no word', () => {
  const jsx = fs.readFileSync(path.join(__dirname, '../../src/renderer/stage/SessionTile.jsx'), 'utf8');
  assert.match(jsx, /runState\.kind !== 'ready' \|\| quiet\) \? <span className=\{`runstate-verb/);
});
