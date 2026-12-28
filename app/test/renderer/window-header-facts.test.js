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
