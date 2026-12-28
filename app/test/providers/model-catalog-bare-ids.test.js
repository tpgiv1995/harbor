'use strict';

// Claude Code 2.1.339 compiles the bundle ahead of time. 2.1.346 keeps only 2 of its 20 model ids as quoted
// strings; the rest are bare constants packed end to end. Contexts below are byte excerpts from the real
// 2.1.346 binary (read as latin1) and from the 2.1.295 case that taught the quote rule ("Haiku 3.55").

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractIdsFromText } = require('../../src/main/providers/model-catalog.js');

const ids = (text) => [...extractIdsFromText(text)].sort();

test('bare ids packed end to end are found, each ending where the next constant begins', () => {
  assert.deepEqual(ids('provider_idstier_10_50_cache_read_0_25claude-haiku-5-5claude-sonnet-5-5anthropic.claude-opus-4-1-20250805-v1:0last_reply'),
    ['claude-haiku-5-5', 'claude-sonnet-5-5']);
  assert.deepEqual(ids('claude-sonnet-4-5claude-opus-4-8'), ['claude-opus-4-8', 'claude-sonnet-4-5']);
  assert.deepEqual(ids('claude-opus-5-5haiku45sonnet46'), ['claude-opus-5-5']);
});

test('dated snapshots, regional Bedrock ids, doc slugs and a two-digit tail are never ids', () => {
  assert.deepEqual(ids('claude-opus-4-5-20251101'), []);
  assert.deepEqual(ids('us.anthropic.claude-haiku-5-5us.anthropic.claude-fable-5-1'), []);
  assert.deepEqual(ids('claude-haiku-4-5@20251001'), []);
  assert.deepEqual(ids('claude-fable-5-mythos-5'), []);
  assert.deepEqual(ids('claude-haiku-3-55'), [], '"Haiku 3.55" (2.1.295) must stay unreachable');
});

test('quoted ids still count, as before', () => {
  assert.deepEqual(ids('x"claude-opus-5"y'), ['claude-opus-5']);
  assert.deepEqual(ids('"claude-fable-5-2"'), ['claude-fable-5-2']);
});
