'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The buttons at the right end of the text box take their size and place from one rule. A rule further down that set
// them again for one button put the live voice button higher than its neighbours (2026-12-26).
const CONTROLS = ['.ubar .attach', '.compose-mic', '.compose-format-toggle', '.compose-live-voice'];

test('the buttons beside the text box get their size and place from one rule', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../../src/renderer/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const setting = [];
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const names = selectors.split(',').map((one) => one.trim()).filter((one) => CONTROLS.includes(one));
    const sized = body.match(/(?:^|[;\s])(?:flex|width|height|margin[a-z-]*|align-self|position|top|transform)\s*:[^;]+/g);
    if (names.length && sized) setting.push(names);
  }
  assert.deepEqual(setting, [CONTROLS]);
});
