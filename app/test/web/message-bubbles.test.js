'use strict';

// The phone and the desktop show who wrote a message with the same colors (2026-12-28). The two apps keep their own
// token sheets, so a change to one is easy to forget in the other.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const APP = path.resolve(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(APP, file), 'utf8');
const value = (css, name) => new RegExp(`\\n\\s*--${name}:\\s*([^;]+);`).exec(css)?.[1];

test('a message has the same colors on the phone as on the desktop', () => {
  const desktop = read('src/renderer/styles.css');
  const phone = read('web/src/tokens.css');
  for (const name of ['mine', 'mine-ln', 'mine-tx', 'mine-link', 'step', 'step-sub']) {
    assert.ok(value(desktop, name), `the desktop sets --${name}`);
    assert.equal(value(phone, name), value(desktop, name), `--${name}`);
  }
});

test('the phone never draws a message from another session as the person\'s own', () => {
  const source = read('web/src/conversation/Conversation.jsx');
  const peer = source.indexOf("block.kind === 'user' && block.peer");
  assert.ok(peer > 0 && peer < source.indexOf('className={`conv-user'), 'a peer message is taken before the prompt bubble');
});
