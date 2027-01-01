'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { deviceOf, dropSentFrom, markSentFrom } = require('../../src/shared/sent-from.cjs');
const { TranscriptParser } = require('../../src/main/providers/transcript.js');
const { parseTranscript } = require('../../src/main/providers/claude-transcript.js');
const { realTmpDir } = require('../support/real-tmpdir.js');

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/19.2 Safari/605.1.15';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36';

test('a phone, a tablet and a computer are told apart', () => {
  assert.equal(deviceOf({ userAgent: IPHONE, maxTouchPoints: 5 }), 'phone');
  assert.equal(deviceOf({ userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 10) Chrome/143.0 Mobile Safari/537.36', maxTouchPoints: 5 }), 'phone');
  assert.equal(deviceOf({ userAgent: MAC, maxTouchPoints: 5 }), 'tablet'); // an iPad calls itself a Mac
  assert.equal(deviceOf({ userAgent: MAC, maxTouchPoints: 0 }), '');
  assert.equal(deviceOf({ userAgent: WINDOWS, maxTouchPoints: 10 }), ''); // a laptop with a touch screen
});

test('the mark ends the message, stays out of commands, and comes off whole', () => {
  assert.equal(markSentFrom('ship it', 'phone'), 'ship it [sent from phone]');
  assert.equal(markSentFrom('two things:\n- one\n- two', 'phone'), 'two things:\n- one\n- two\n\n[sent from phone]');
  assert.equal(markSentFrom('', 'phone'), '[sent from phone]'); // a picture alone
  for (const command of ['/compact', ' /model opus', '!git status']) assert.equal(markSentFrom(command, 'phone'), command);
  assert.equal(markSentFrom('from the desk', ''), 'from the desk');
  for (const words of ['ship it', 'two things:\n- one\n- two', '', 'I wrote [sent from phone] in the middle', '  indented   ', 'two lines\n\n\n', 'code\t\n ', ' \t']) {
    assert.equal(dropSentFrom(markSentFrom(words, 'phone')), words);
  }
});

const user = (text, more = {}) => ({ type: 'user', uuid: `u-${text.length}`, timestamp: '2026-12-30T06:00:00.000Z', message: { role: 'user', content: text }, ...more });

test('Harbor shows the words without the mark, taken at once or in the middle of work', () => {
  const parser = new TranscriptParser('claude');
  parser.applyLine(user('ship it [sent from phone]'));
  const waiting = 'and the other one too [sent from phone]';
  parser.applyLine({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-30T06:00:05.000Z', content: waiting });
  assert.deepEqual(parser.blocks.filter((b) => b.kind === 'user').map((b) => b.text), ['ship it', 'and the other one too']);
  parser.applyLine({ type: 'queue-operation', operation: 'remove', timestamp: '2026-12-30T06:00:08.000Z', content: waiting, reason: 'absorbed_mid_turn' });
  parser.applyLine({ type: 'attachment', timestamp: '2026-12-30T06:00:05.000Z', attachment: { type: 'queued_command', prompt: waiting, commandMode: 'prompt', origin: { kind: 'human' } } });
  const said = parser.blocks.filter((b) => b.kind === 'user');
  assert.deepEqual(said.map((b) => b.text), ['ship it', 'and the other one too']); // one bubble, not two
  assert.equal(said[1].queueState, 'delivered');
});

test('a Codex message loses the mark too, and a session is not named after it', () => {
  const codex = new TranscriptParser('codex');
  codex.applyLine({ type: 'event_msg', timestamp: '2026-12-30T06:00:00.000Z', payload: { type: 'user_message', message: 'ship it [sent from phone]' } });
  assert.deepEqual(codex.blocks.filter((b) => b.kind === 'user').map((b) => b.text), ['ship it']);
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-sent-from-'));
  try {
    const file = path.join(dir, '11111111-1111-4111-8111-111111111111.jsonl');
    fs.writeFileSync(file, `${JSON.stringify(user('Fix the export [sent from phone]', { cwd: dir }))}\n`);
    const facts = parseTranscript(file);
    assert.equal(facts.first_prompt, 'Fix the export');
    assert.deepEqual(facts.recent, ['Fix the export']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
