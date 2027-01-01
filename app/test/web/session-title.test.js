'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sessionTitle } = require('../../web/src/provider-labels.cjs');

test('a window nobody has written in yet says what it is', () => {
  assert.equal(sessionTitle({ id: 'live:p1', provider: 'codex', title: 'Live session' }), 'New Codex session');
  assert.equal(sessionTitle({ id: 'pane:p1', provider: 'gemini' }), 'New Gemini session');
  assert.equal(sessionTitle({ id: 'live:p1', title: 'Live session' }), 'New Claude session');
});

test('a session with a name keeps it', () => {
  assert.equal(sessionTitle({ id: 'live:p1', provider: 'codex', title: 'Fix the widget' }), 'Fix the widget');
  assert.equal(sessionTitle({ id: '01900000', provider: 'codex', title: 'Live session' }), 'Live session');
  assert.equal(sessionTitle({ id: '01900000', title: 'Parent', childTitle: 'Helper' }), 'Helper');
  assert.equal(sessionTitle({ id: '01900000' }), 'Untitled session');
});
