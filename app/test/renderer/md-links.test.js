'use strict';

// Links in conversation prose (2026-12-25). A list drew `[text](address)` as a
// link while a paragraph, a heading, a table cell and bold text showed the
// markdown itself, and no stylesheet gave a link a color, so the ones that were
// drawn stood in Chromium's dark blue on a near-black window.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { buildSync } = require('esbuild');

const APP = path.resolve(__dirname, '../..');
const bundle = buildSync({
  stdin: {
    contents: "import React from 'react'; import { renderToStaticMarkup } from 'react-dom/server'; import { Markdown } from './src/renderer/stage/md.jsx'; export const draw = (text) => renderToStaticMarkup(<Markdown text={text} />);",
    resolveDir: APP, loader: 'jsx',
  },
  bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty' },
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
const { draw } = mod.exports;
const web = (href, text) => `<a class="md-link" href="${href}" target="_blank" rel="noopener noreferrer" title="${href}">${text}</a>`;

test('a web link is a link in a paragraph, a heading, a table, bold text and a list alike', () => {
  const link = web('https://example.com/ui', 'Example UI');
  const md = '[Example UI](https://example.com/ui)';
  assert.equal(draw(`Open ${md} first.`), `<p class="md-p">Open ${link} first.</p>`);
  assert.equal(draw(`## See ${md}`), `<p class="md-h">See ${link}</p>`);
  assert.match(draw(`| Site | Why |\n| --- | --- |\n| ${md} | nearest |`), new RegExp(`<td>${link.replace(/[/.?]/g, '\\$&')}</td>`));
  assert.equal(draw(`**${md} is the one.**`), `<p class="md-p"><strong>${link} is the one.</strong></p>`);
  assert.ok(draw(`- ${md}: small`).includes(`<li>${link}: small</li>`));
});

test('an address keeps its balanced parentheses, and marks inside a link are drawn', () => {
  assert.equal(draw('[Harbor](https://example.com/wiki/Harbor_(port)).'), `<p class="md-p">${web('https://example.com/wiki/Harbor_(port)', 'Harbor')}.</p>`);
  assert.equal(draw('[`md.jsx`](https://example.com/a)'), `<p class="md-p">${web('https://example.com/a', '<code>md.jsx</code>')}</p>`);
});

test('a file on disk or any other address is text with its path on hover, never a link a click ignores', () => {
  for (const href of ['/C:/dev/app/one.js', 'C:/dev/app/one.js', 'docs/one.md', 'javascript:alert`1`', 'file:///C:/dev/one.js']) {
    const wanted = `<span class="md-file" title="${href}">one</span>`;
    assert.equal(draw(`See [one](${href}) now`), `<p class="md-p">See ${wanted} now</p>`);
    assert.ok(draw(`- [one](${href})`).includes(`<li>${wanted}</li>`));
  }
});

test('brackets that are not links stay as they were written, and a wall of them is read at once', () => {
  assert.equal(draw('an array a[0] (first), a [note] and `[x](y)`'), '<p class="md-p">an array a[0] (first), a [note] and <code>[x](y)</code></p>');
  const started = Date.now();
  draw('['.repeat(200_000));
  draw('[a]('.repeat(50_000));
  assert.ok(Date.now() - started < 2000, 'reading time grows with the length, not its square');
});

test('both apps give every link a color of their own', () => {
  for (const file of ['src/renderer/styles.css', 'web/src/conversation/conversation.css']) {
    const css = fs.readFileSync(path.join(APP, file), 'utf8');
    assert.match(css, /(?:^|\n)a, a:visited \{\n {2}color: var\(--ac2\);/, file);
  }
});

// A list is read by the composer's parser, which stopped the address at its
// first closing bracket and left the second one standing after the link.
test('a list, a nested list and a table cell keep the same balanced address', () => {
  const md = '[test](https://example.com/term_(city))';
  const link = web('https://example.com/term_(city)', 'test');
  assert.ok(draw(`- ${md}`).includes(`<li>${link}</li>`));
  assert.ok(draw(`- one\n  - ${md}`).includes(`<li>${link}</li>`));
  assert.ok(draw(`1. ${md} and (more)`).includes(`<li>${link} and (more)</li>`));
  assert.ok(draw(`| Page |\n| --- |\n| ${md} |`).includes(`<td>${link}</td>`));
});

// Code written in prose has a link's shape and no address: it was drawn as the
// label alone ("arr0"), with the argument gone.
test('brackets whose address does not look like one stay as they were written', () => {
  const plain = (html) => html.replaceAll('<!-- -->', '');
  for (const md of ['arr[0](x)', 'handlers[name](event)', 'table[i](a, b)', 'x[0]()']) {
    assert.equal(plain(draw(`Call ${md} then.`)), `<p class="md-p">Call ${md} then.</p>`, md);
    assert.ok(plain(draw(`- ${md}`)).includes(`<li>${md}</li>`), md);
    assert.ok(plain(draw(`| a |\n| --- |\n| ${md} |`)).includes(`<td>${md}</td>`), md);
  }
  assert.equal(plain(draw('a[0](x) and **b** [c](#top)')), '<p class="md-p">a[0](x) and <strong>b</strong> <span class="md-file" title="#top">c</span></p>');
  for (const href of ['one.md', 'docs/one', '#part', 'mailto:a@example.com', 'C:\\dev\\one.js']) {
    assert.ok(draw(`See [one](${href})`).includes(`title="${href}"`), href);
  }
});
