'use strict';

// A message an agent hands over in a fenced block is drawn and copied as a message;
// a command, code, a path or columns stay a code box (2026-12-28).

const test = require('node:test');
const assert = require('node:assert/strict');

const path = require('node:path');
const { buildSync } = require('esbuild');

const { messageOf, messageFlavors } = require('../../src/renderer/stage/message-card.cjs');

const bundle = buildSync({
  stdin: {
    contents: "import React from 'react'; import { renderToStaticMarkup } from 'react-dom/server'; import { Markdown } from './src/renderer/stage/md.jsx'; export const draw = (text) => renderToStaticMarkup(<Markdown text={text} />);",
    resolveDir: path.resolve(__dirname, '../..'), loader: 'jsx',
  },
  bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', loader: { '.css': 'empty' },
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
const { draw } = mod.exports;

const DRAFT = [
  "this is great, i'm good with pretty much all of it. owner approves their own stuff works for me",
  '',
  "other stuff i'd add to the roles:",
  '- required reviewer on the page code (it can be set by folder, so nothing else slows down)',
  "- being able to open pull requests, since i'm read only today",
  '',
  'want to write it up together and send one version?',
].join('\n');

test('a draft in a text block is a message, and so is any block whose label says so', () => {
  for (const label of ['text', '', 'txt', 'TEXT']) assert.deepEqual(messageOf(label, DRAFT), { marked: false }, label);
  for (const label of ['message', 'teams', 'email', 'Reply', 'draft']) assert.deepEqual(messageOf(label, 'ok, thanks'), { marked: true }, label);
  assert.ok(messageOf('text', 'Hi Sam,\n\nCould you send me the file you used last week? The one on the site is older.\n\nThanks,\nAlex'));
  assert.ok(messageOf('text', 'git says the branch is gone, can you take a look when you get a minute?'), 'a sentence may open with the name of a tool');
  assert.ok(messageOf('text', 'here is the page: https://example.com/a/b?x=1 and it opens without a sign-in'));
  assert.ok(messageOf('text', 'I put it together, see what you think:\n\nhttps://example.com/plan\nC:\\work\\plan.pdf'), 'a page and a file on lines of their own');
  assert.ok(messageOf('text', 'Two parts: a one-time setup, then you work like normal.\n\n1. Open the folder that holds the file\n2. Press Sync'));
});

test('commands, code, paths, columns and short facts stay a code box', () => {
  const code = {
    'a command': 'git push --force-with-lease origin main',
    'a command with a file': 'node C:/dev/app/scripts/run.mjs the first and the second one',
    'a command that carries words': 'send-text send --to sam --text "hello there, can you call me back please"',
    'a prompt': '$ ls the folder where all of it is',
    'a path': 'C:\\dev\\app\\docs\\the plan for the next big release.md',
    'an address': 'http://127.0.0.1:8962/',
    'a sign-in': 'User: sam@example.com\nCode: 4471',
    'columns': 'Name      Owner     State of the work as of today\nBackups   Sam       done and checked by two people',
    'a drawn tree': 'app\n├── src the code that runs in the window\n└── test the tests that go with it',
    'JSON': '{ "name": "the name of the app that is shown", "on": true }',
    'JavaScript': 'const said = "all of it is done and checked by now";',
    'a tag': '<p>all of it is done and checked by now</p>',
    'a table in Markdown': '| Item | Who has it and since when it is so |\n| --- | --- |',
    'nothing': '\n  \n',
  };
  for (const [what, text] of Object.entries(code)) assert.equal(messageOf('text', text), null, what);
  for (const label of ['js', 'powershell', 'bash', 'json', 'diff', 'markdown']) assert.equal(messageOf(label, DRAFT), null, label);
});

test('the copy carries bullets and empty lines as real formatting, and no look of its own', () => {
  const { html, text } = messageFlavors(DRAFT);
  assert.match(html, /<ul[^>]*><li[^>]*>required reviewer on the page code [^<]*<\/li><li[^>]*>being able to open pull requests[^<]*<\/li><\/ul>/);
  assert.match(html, /<\/ul><p[^>]*><br><\/p><p[^>]*>want to write it up/, 'an empty line is a line that can be clicked into, not a margin');
  assert.doesNotMatch(html, /color|background|font|<pre|<code/);
  assert.equal(text, DRAFT, 'a text block pastes its own words, untouched, where formatting is not taken');
});

test('a labelled message is Markdown: bold is bold where it can be, and no asterisks where it cannot', () => {
  const { html, text } = messageFlavors('**Friday** works.\n\n- bring the *old* file\n', { marked: true });
  assert.match(html, /<strong>Friday<\/strong> works\./);
  assert.match(html, /<li[^>]*>bring the <em>old<\/em> file<\/li>/);
  assert.equal(text, 'Friday works.\n\n- bring the old file');
});

test('Windows line ends make no difference', () => {
  const draft = DRAFT.replace(/\n/g, '\r\n');
  assert.ok(messageOf('text', draft));
  assert.deepEqual(messageFlavors(draft), messageFlavors(DRAFT));
});

test('the window draws a message as words with real bullets, and a command beside it as code', () => {
  const html = draw(`I would send this:\n\n\`\`\`text\n${DRAFT}\n\`\`\`\n\nThen run:\n\n\`\`\`text\ngit push --force-with-lease origin main\n\`\`\``);
  assert.equal(html.match(/class="md-message"/g)?.length, 1);
  assert.match(html, /<ul class="md-list"><li>required reviewer on the page code/);
  assert.match(html, /<button[^>]*data-copy="skip"[^>]*>Copy<\/button>/, 'a copy of the whole reply leaves the button out');
  assert.equal(html.match(/<pre class="md-code">/g)?.length, 1);
  assert.match(html, /<pre class="md-code">git push --force-with-lease origin main<\/pre>/);
});

test('single line breaks a person would type stay, as in a name under a greeting', () => {
  assert.match(draw('```message\nThanks,\nAlex\n```'), /Thanks,<br\/>Alex/);
});

test('a block still being written is not a message yet', () => {
  assert.doesNotMatch(draw(`Here it is:\n\n\`\`\`text\n${DRAFT}`), /md-message/);
});
