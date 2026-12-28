'use strict';

// The phone wears the desktop's look (docs/claude/views.md): the same colors under the same names, no yellow of
// Harbor's own, and signs that are drawn, never typed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = path.join(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(APP, file), 'utf8').replace(/\r\n/g, '\n');
const files = (dir, end) => fs.readdirSync(path.join(APP, dir), { recursive: true }).map(String)
  .filter((file) => end.test(file)).map((file) => path.join(dir, file));
const bare = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const root = (css) => Object.fromEntries([...bare(css).match(/:root\s*\{([\s\S]*?)\n\}/)[1].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

test('a color means the same on both screens', () => {
  const desktop = root(read('src/renderer/styles.css'));
  const phone = root(read('web/src/tokens.css'));
  for (const name of ['--tx', '--sub', '--ac', '--ac2', '--ac-rgb', '--sel', '--sel-rgb', '--live', '--warn', '--warn-rgb', '--err', '--err-text', '--finished', '--dormant', '--font-ui', '--text-soft']) {
    assert.equal(phone[name], desktop[name], name);
  }
});

// Hue 20 to 75 with some strength to it is amber, orange or yellow. A plan's or a project's own color arrives as data.
test('the phone has no yellow, amber or orange of its own', () => {
  const warm = (r, g, b) => {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (max < 40 || d / max < 0.25 || max !== r) return false;
    const hue = 60 * ((g - b) / d);
    return hue >= 20 && hue <= 75;
  };
  const found = [];
  for (const file of files('web/src', /\.(css|jsx|js|cjs)$/)) {
    const text = bare(read(file));
    for (const [hit, hex] of text.matchAll(/#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?\b/g)) {
      if (warm(...[0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)))) found.push(`${file}: ${hit}`);
    }
    for (const [hit, r, g, b] of text.matchAll(/rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/g)) if (warm(+r, +g, +b)) found.push(`${file}: ${hit}`);
  }
  assert.deepEqual(found, []);
});

test('signs on the phone are drawn, never typed', () => {
  const found = [];
  for (const file of files('web/src', /\.jsx$/)) {
    for (const [hit] of bare(read(file)).matchAll(/>[^<\n]*[\u2190-\u21ff\u2300-\u23ff\u25a0-\u27bf\u2b00-\u2bff\u00d7][^<\n]*<|'[\u2190-\u21ff\u2300-\u23ff\u25a0-\u27bf\u2b00-\u2bff\u00d7]'/g)) found.push(`${file}: ${hit.trim()}`);
  }
  assert.deepEqual(found, []);
});

test('every name a phone rule uses is defined on the phone', () => {
  const css = files('web/src', /\.css$/).map((file) => bare(read(file))).join('\n');
  const jsx = files('web/src', /\.(jsx|js)$/).map(read).join('\n');
  const missing = new Set();
  for (const [, name, fallback] of css.matchAll(/var\((--[\w-]+)\s*(,)?/g)) {
    if (!fallback && !css.includes(`${name}:`) && !jsx.includes(name)) missing.add(name);
  }
  assert.deepEqual([...missing], []);
});
