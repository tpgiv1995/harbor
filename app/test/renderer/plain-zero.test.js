'use strict';

// No zero in Harbor has a line or a dot through it. Figures, times and labels use the page's own font; only
// code keeps a code font, Harbor Mono, whose zero is plain. Until 2026-12-26 the code font's files held a few
// Cyrillic letters and no digit, so Windows drew every figure in Consolas.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const APP = path.join(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(APP, file), 'utf8');
const sheets = (dir) => fs.readdirSync(path.join(APP, dir), { recursive: true })
  .map((file) => path.join(dir, String(file))).filter((file) => file.endsWith('.css'));
const bare = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const MARKED = /Consolas|Cascadia|Menlo|JetBrains|SF ?Mono|SFMono|Geist Mono|Plex|ui-monospace|Fira|Comic Shanns/i;

test('no sheet names a font whose zero is marked', () => {
  for (const file of [...sheets('src/renderer'), ...sheets('web/src')]) assert.doesNotMatch(bare(read(file)), MARKED, file);
});

// The three files as built from IBM Plex Mono 2.5.0; their zero was checked to be two outlines, the ring alone.
test('the code font is the one with the plain zero', () => {
  const HASHES = {400: '8950a59caba88227', 500: '2893554999f641cb', 600: 'dd73e614ba11ff82'};
  for (const [weight, hash] of Object.entries(HASHES)) {
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(APP, `assets/fonts/HarborMono-${weight}.woff2`))).digest('hex').slice(0, 16), hash);
  }
  assert.match(read('src/renderer/styles.css'), /--font-mono: 'Harbor Mono',/);
  assert.match(read('web/src/tokens.css'), /--font-mono: 'Harbor Mono',/);
});

// A figure in a code font is a rule somebody adds later: these are the places that show code, a command or a path.
test('only code uses the code font', () => {
  const CODE = /(^|[\s,>])(code|pre)\b|command|\.md-code|\.conv-act-(chip|code)|\.conv-step-text|\.ask-screen|\.slash-ac-name|\.upd-(cmd|output|diff-path|diff-line)|\.cap-cmd-name|\.orch-(batch-error|preview-text)|\.config-dir|\.color-picker-hex|\.tcd-mono|\.setup-(json|plan-title|cat-name)|\.sf-(input\.mono|detect-value)|\.conn-(target|group-path)|\.prompt-path|\.conv-edit-name|\.sp-code|^\.rv$/;
  const others = [];
  for (const file of sheets('src/renderer')) {
    for (const [, selector, body] of bare(read(file)).matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
      const name = selector.trim().replace(/\s+/g, ' ');
      if (body.includes('var(--font-mono') && !CODE.test(name)) others.push(`${file}: ${name}`);
    }
  }
  assert.deepEqual(others, []);
});

// tabular-nums makes a colon and a point as wide as a digit in the page's font: "6 : 16 PM", "2 . 1 . 310".
test('times, versions and percents keep their natural spacing', () => {
  const css = bare(read('src/renderer/styles.css')) + bare(read('src/renderer/stage/peer-message.css'));
  for (const name of ['.conv-time-reply', '.conv-turn-meta', '.conv-peer-time', '.plan-usage-percent', '.plan-usage-reset', '.upd-versions', '.sr-tm', '.machine b', '.machine-levels strong']) {
    const rules = [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter(([, selector]) => selector.trim() === name);
    assert.ok(rules.length, name);
    for (const [, , body] of rules) assert.doesNotMatch(body, /tabular-nums/, name);
  }
});

test('the period of a list number stays beside its number, on both screens', () => {
  for (const file of ['src/renderer/styles.css', 'web/src/tokens.css']) assert.match(bare(read(file)), /::marker\s*\{\s*font-variant-numeric:\s*normal;/, file);
});

test('the terminal takes its digits from it, and changes over when it opened too early', async () => {
  const font = require('../../src/renderer/terminal/terminal-font.cjs');
  assert.match(font.FONT_FAMILY, /^'Harbor Mono',/);
  assert.doesNotMatch(font.FALLBACKS, /Harbor Mono/);
  let there = false;
  const fonts = { check: () => there, load: async () => { there = true; } };
  assert.equal(font.loaded(fonts), false);
  assert.equal(await font.load(fonts), true);
  assert.equal(await font.load({ check: () => false, load: async () => { throw new Error('gone'); } }), false);
});
