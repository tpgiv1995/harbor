'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The buttons at the right end of the text box take their size and place from one rule. A rule further down that set
// them again for one button put it higher than its neighbours (2026-12-26).
const CONTROLS = ['.ubar .attach', '.compose-format-toggle'];
const css = fs.readFileSync(path.resolve(__dirname, '../../src/renderer/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

test('the buttons beside the text box get their size and place from one rule', () => {
  const setting = [];
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const names = selectors.split(',').map((one) => one.trim()).filter((one) => CONTROLS.includes(one));
    const sized = body.match(/(?:^|[;\s])(?:flex|width|height|margin[a-z-]*|align-self|position|top|transform)\s*:[^;]+/g);
    if (names.length && sized) setting.push(names);
  }
  assert.deepEqual(setting, [CONTROLS]);
});

// The words being typed stay where they are, whatever Harbor has to say beside them (2026-12-30). The room for the
// controls had the width of its content, so a status word that came and went broke every line somewhere else.
// scripts/drive-look-win.js --scenes steady measures it in the window; this keeps the rule written down.
test("the buttons beside the text have one width, and what comes and goes stands on the line under the box", () => {
  const columns = [...css.matchAll(/\.ubar \.field\s*\{[^{}]*?grid-template-columns:\s*([^;}]+)/g)].map(([, value]) => value.trim());
  assert.equal(columns.length, 1);
  assert.match(columns[0], /^minmax\(0, 1fr\) \d+px$/);
  const bar = fs.readFileSync(path.resolve(__dirname, '../../src/renderer/stage/CommandBar.jsx'), 'utf8');
  const line = bar.indexOf('<div className="compose-line">');
  const box = bar.slice(bar.indexOf('<div className="compose-input-wrap">'), line);
  assert.ok(line > 0 && box.includes('<ComposeEditor') && box.includes('<div className="compose-acts">'));
  assert.doesNotMatch(box, /role="(status|alert)"/);
  assert.ok(bar.indexOf('className="ustat-phase"') > line);
});
