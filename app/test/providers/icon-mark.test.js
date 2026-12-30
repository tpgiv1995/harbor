'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encodePng, flatMark } = require('../support/flat-mark.js');
const { HUES, HUE_NAMES, decodePng, forSmallSizes, logoSvg, markPrompt, traceDrawing, traceInThread } = require('../../src/main/providers/icon-mark.js');

const numbers = (path) => path.match(/-?\d+(?:\.\d+)?/gu).map(Number);
const ringCount = (path) => path.split('M').length - 1;

test('a flat drawing becomes its parts: navy the ink, the color the main part, white inside it a hole', () => {
  const mark = traceDrawing(flatMark('teal'), 'teal');

  assert.equal(mark.hue, 'teal');
  assert.deepEqual(mark.l.map(([part]) => part), ['ink', 'main']);
  const [[, ink], [, main]] = mark.l;
  assert.equal(ringCount(ink), 2, 'the navy square and the white hole in it');
  assert.equal(ringCount(main), 1);
  // Centered on the 512 square, whatever the drawing's own margins were.
  const all = [...numbers(ink), ...numbers(main)];
  const xs = all.filter((_, i) => i % 2 === 0);
  const ys = all.filter((_, i) => i % 2 === 1);
  for (const axis of [xs, ys]) assert.ok(Math.abs((Math.min(...axis) + Math.max(...axis)) / 2 - 256) < 0.6);
  assert.ok(Math.max(...xs) - Math.min(...xs) <= 512 * 0.6 * 1.13);
});

test('a straight edge is one line and a corner stays a corner', () => {
  const [[, ink]] = traceDrawing(flatMark('green'), 'green').l;
  const [square] = ink.split('Z');
  assert.ok(numbers(square).length / 2 <= 12, `a square needs few points, got ${numbers(square).length / 2}: ${square}`);
});

test('an RGBA drawing on nothing is read as one on white', () => {
  const onWhite = traceDrawing(flatMark('gold'), 'gold');
  const onNothing = traceDrawing(flatMark('gold', { alpha: true }), 'gold');
  assert.deepEqual(onNothing, onWhite);
});

test('a picture that is not a mark on white is refused, so it never becomes an icon', () => {
  const full = encodePng(64, 64, () => [18, 58, 102]);
  assert.throws(() => traceDrawing(full, 'blue'), /has a background/u);
  assert.throws(() => traceDrawing(encodePng(64, 64, () => [255, 255, 255]), 'blue'), /empty/u);
  assert.throws(() => traceDrawing(Buffer.from('not a picture at all, not even close'), 'blue'), /not a PNG/u);
  assert.throws(() => traceDrawing(flatMark('blue'), 'beige'), /unknown color/u);
});

test('every filter a PNG row can have is undone', () => {
  const at = (x, y) => [(x * 7 + y * 3) % 256, (x * y) % 256, (x + y * 11) % 256];
  for (const filter of [0, 1, 2, 3, 4]) {
    const { width, height, rgb } = decodePng(encodePng(19, 13, at, { filter }));
    assert.deepEqual([width, height], [19, 13]);
    for (let y = 0; y < 13; y += 1) for (let x = 0; x < 19; x += 1) assert.deepEqual([...rgb.subarray((y * 19 + x) * 3, (y * 19 + x) * 3 + 3)], at(x, y), `filter ${filter} at ${x},${y}`);
  }
});

test('the thread gives the same answer, and an error comes back as one', async () => {
  assert.deepEqual(await traceInThread(flatMark('red'), 'red'), traceDrawing(flatMark('red'), 'red'));
  await assert.rejects(traceInThread(Buffer.from('no picture, but long enough to look at'), 'red'), /not a PNG/u);
});

test('the tile is the same for every icon, and only the color differs', () => {
  const tiles = HUE_NAMES.map((hue) => logoSvg({ hue, l: [['ink', 'M0 0L9 0L9 9Z'], ['main', 'M20 20L29 20L29 29Z']] }));
  for (const [i, svg] of tiles.entries()) {
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 512 512"/u);
    assert.ok(svg.includes(`data-hue="${HUE_NAMES[i]}"`));
    assert.ok(svg.includes(HUES[HUE_NAMES[i]].paint[1]));
    assert.equal(svg.match(/<path d="([^"]+)" fill="url\(#t\)"/u)[1], tiles[0].match(/<path d="([^"]+)" fill="url\(#t\)"/u)[1]);
    assert.doesNotMatch(svg, /<script|<image|href=/u);
  }
});

test('the image model is asked for the mark alone: no tile, no letters, the three fixed colors', () => {
  const prompt = markPrompt('a bold navy anchor', 'teal');
  assert.match(prompt, /a bold navy anchor/u);
  assert.match(prompt, /no text/u);
  assert.match(prompt, /no tile/u);
  for (const color of ['#123A66', ...HUES.teal.ask.filter((word) => word.startsWith('#'))]) assert.ok(prompt.includes(color));
});

// 2026-12-30: at 22 px on the dark list the new icons read as two thirds the size of the old ones.
test('for the small places the drawing is larger, never past the edge, and once only', () => {
  const scaleOf = (svg) => Number(/translate\(256 256\) scale\(([\d.]+)\)/.exec(svg)[1]);
  const icon = (half) => logoSvg({ hue: 'teal', l: [['ink', `M${256 - half} 200L${256 + half} 200L256 300Z`]] });
  const reach = (svg, half) => (half * scaleOf(svg)) / 256;
  assert.ok(Math.abs(reach(forSmallSizes(icon(158)), 158) - 0.76) < 0.002, 'the usual drawing: from 69% to 76%');
  assert.ok(Math.abs(scaleOf(forSmallSizes(icon(100))) / scaleOf(icon(100)) - 1.12) < 0.002, 'a small one grows no more than that');
  assert.equal(scaleOf(forSmallSizes(icon(200))), scaleOf(icon(200)), 'one that is large already stays');
  const once = forSmallSizes(icon(158));
  assert.equal(forSmallSizes(once), once);
  for (const other of ['<svg viewBox="0 0 9 9"><path d="M0 0h9"/></svg>', icon(158).replace('L256 300', 'l0 100')]) assert.equal(forSmallSizes(other), other);
});
