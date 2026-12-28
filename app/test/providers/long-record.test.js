'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { getPrefixSeed, MAX_INITIAL_BYTES } = require('../../src/main/providers/transcript.js');

test('a record spanning eight chunks is assembled at most once', async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-long-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'fixture.jsonl');
  const prompt = { type: 'user', message: { role: 'user', content: 'Read this' } };
  const huge = { type: 'api-request-blob', data: 'x'.repeat(8 * MAX_INITIAL_BYTES) };
  const reply = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Ready.' }] } };
  fs.writeFileSync(file, [prompt, huge, reply].map((row) => JSON.stringify(row)).join('\n') + '\n');
  const size = fs.statSync(file).size;
  let bytes = 0;
  const concat = Buffer.concat;
  Buffer.concat = (...args) => {
    const result = concat(...args);
    if (result.length >= MAX_INITIAL_BYTES) bytes += result.length;
    return result;
  };
  try {
    const seed = await getPrefixSeed(file, size);
    assert.equal(seed.blocks.at(-1).text, 'Ready.');
    assert.ok(bytes <= size, 'assembled ' + bytes + ' bytes for a file of ' + size);
  } finally { Buffer.concat = concat; }
});
