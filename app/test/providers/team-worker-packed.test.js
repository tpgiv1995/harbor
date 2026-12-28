'use strict';

// The Team tailer reads a packed Codex log through the rollout reader, so a
// failure recorded in it is not lost. Fixtures are synthetic.

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createTailer } = require('../../src/main/providers/team-worker.js');
const { foldSnapshot } = require('../../src/main/providers/team-fold.js');

const noZstd = typeof zlib.zstdCompressSync !== 'function' && 'runtime has no zstd';
const event = (sec, payload) => `${JSON.stringify({ timestamp: `2026-12-20T12:00:0${sec}.000Z`, type: 'event_msg', payload })}\n`;
const failed = event(1, { type: 'task_started' }) + event(2, { type: 'task_complete', error: { message: 'test failure' } });

async function folder(t) {
  const dir = await fsp.mkdtemp(path.join(realTmpDir(), 'harbor-team-packed-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('a failure reads the same from a plain and a packed log', { skip: noZstd }, async (t) => {
  const dir = await folder(t);
  const plain = path.join(dir, 'rollout.jsonl');
  const packed = path.join(dir, 'rollout-b.jsonl.zst');
  await fsp.writeFile(plain, failed);
  await fsp.writeFile(packed, zlib.zstdCompressSync(Buffer.from(failed)));
  const tailer = createTailer();
  for (const file of [plain, packed]) {
    const { entry, changed } = await tailer.read(file, 'codex');
    assert.equal(changed, true);
    assert.equal(foldSnapshot(entry.fold).failure, 'test failure', path.extname(file));
    assert.equal(foldSnapshot(entry.fold).turnsEnded, 1);
  }
  assert.equal((await tailer.read(packed, 'codex')).changed, false, 'an unchanged packed log is not decoded again');
});

test('a packed log that was written again is folded once, from nothing', { skip: noZstd }, async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, 'rollout.jsonl.zst');
  const tailer = createTailer({ firstReadCap: 4096 });
  // Longer than the cap, with no newline after the last record.
  const long = event(0, { type: 'note', text: 'x'.repeat(8000) }) + failed.trimEnd();
  await fsp.writeFile(file, zlib.zstdCompressSync(Buffer.from(long)));
  assert.equal(foldSnapshot((await tailer.read(file, 'codex')).entry.fold).failure, 'test failure');
  await fsp.writeFile(file, zlib.zstdCompressSync(Buffer.from(`${long}\n${event(3, { type: 'task_started' })}${event(4, { type: 'task_complete' })}`)));
  const snapshot = foldSnapshot((await tailer.read(file, 'codex')).entry.fold);
  assert.equal(snapshot.failure, null);
  assert.equal(snapshot.turnsEnded, 2);
});
