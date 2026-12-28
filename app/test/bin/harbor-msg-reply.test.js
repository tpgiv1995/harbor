'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const msg = require('../../../bin/harbor-msg');
const thread = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const laneEnv = { CODEX_THREAD_ID: thread, CB_LANE: 'reader-7', CB_LANE_RUN: '2' };
const laneReturn = 'node C:/tools/cb-lane/tell.mjs reader-7 --from <your name> --file <your reply file>';
const standard = id => 'node C:/dev/harbor/bin/harbor-msg send --to ' + id;
const format = (env, replyTo = null, from = 'Reader') =>
  msg.contentFor({ home: 'fixture' }, 'receipt requested', { from, replyTo, env });

test('a running Codex lane supplies its real name in the reply command', () => {
  const text = format(laneEnv, null, 'another-name');
  assert.ok(text.includes(laneReturn));
  assert.equal(text.includes(standard(thread)), false);
  assert.ok(text.includes('from-session="' + thread + '"'));
  assert.ok(text.includes('receipt requested'));
  assert.equal(text.split('To reply').length, 2);
});

test('the same sender has a usable reply command on the pane route', () => {
  assert.ok(msg.replyLine(thread, laneEnv).includes(laneReturn));
  assert.ok(msg.replyLine(thread, { ...laneEnv, CODEX_THREAD_ID: thread.toUpperCase() }).includes(laneReturn));
});

test('the caller can still specify a return address', () => {
  for (const target of [other, thread]) {
    const text = format(laneEnv, target);
    assert.ok(text.includes(standard(target)));
    assert.equal(text.includes('tell.mjs'), false);
  }
});

test('unmanaged Codex and Claude senders keep the original address', () => {
  for (const env of [{ CODEX_THREAD_ID: thread }, { ...laneEnv, CLAUDE_CODE_SESSION_ID: thread, CODEX_THREAD_ID: undefined }]) {
    assert.ok(format(env).includes(standard(thread)));
  }
  assert.equal(format({}).includes('To reply'), false);
});

test('the lane name and run must both identify an ordinary active lane', () => {
  for (const CB_LANE of ['', 'bad name', '-flag', '..', 'bad/name', 'reader-7\nextra']) {
    assert.ok(format({ ...laneEnv, CB_LANE }).includes(standard(thread)));
  }
  for (const CB_LANE_RUN of ['', '0', 'no', undefined]) {
    assert.ok(format({ ...laneEnv, CB_LANE_RUN }).includes(standard(thread)));
  }
});
