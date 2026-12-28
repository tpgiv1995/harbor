'use strict';

// Codex moves a rollout between sessions/YYYY/MM/DD and archived_sessions when a
// chat is archived or restored. An open window follows the file. Fixtures are
// synthetic, in a temporary Codex home.

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createTranscriptProvider } = require('../../src/main/providers/transcript.js');

const ID = '01990000-0000-7000-8000-000000000001';
const NAME = `rollout-2026-12-20T10-00-00-${ID}.jsonl`;
const noZstd = typeof zlib.zstdCompressSync !== 'function' && 'runtime has no zstd';
const answer = (n, text) => `${JSON.stringify({
  timestamp: `2026-12-20T10:00:0${n}.000Z`,
  type: 'event_msg',
  payload: { type: 'item_completed', item: { type: 'AgentMessage', id: `a${n}`, content: [{ type: 'Text', text }] } },
})}\n`;

async function codexHome(t) {
  const home = await fsp.mkdtemp(path.join(realTmpDir(), 'harbor-codex-moved-'));
  t.after(() => fsp.rm(home, { recursive: true, force: true }));
  const archive = path.join(home, '.codex', 'archived_sessions');
  const dated = path.join(home, '.codex', 'sessions', '2026', '12', '20');
  await fsp.mkdir(archive, { recursive: true });
  await fsp.mkdir(dated, { recursive: true });
  return { home, archive, dated };
}

async function openWindow(t, home, file) {
  const texts = new Map();
  const errors = [];
  const provider = createTranscriptProvider({ getSessionMeta: async () => ({ path: file, provider: 'codex' }), contextCacheDir: path.join(home, 'context') });
  t.after(() => provider.closeAll());
  provider.emitter.on('error', (error) => errors.push(error));
  provider.emitter.on('update', (update) => {
    if (update.replace) texts.clear();
    for (const block of update.replace || [...(update.append || []), ...(update.changed || [])]) {
      if (block.kind === 'assistant') texts.set(block.key, block.text);
    }
  });
  await provider.open(ID);
  return { provider, errors, texts: () => [...texts.values()] };
}

test('an archived chat keeps updating after it is restored, and after it is archived again', async (t) => {
  const { home, archive, dated } = await codexHome(t);
  const archived = path.join(archive, NAME);
  const restored = path.join(dated, NAME);
  await fsp.writeFile(archived, answer(1, 'first'));
  const window = await openWindow(t, home, archived);
  assert.deepEqual(window.texts(), ['first']);

  await fsp.rename(archived, restored);
  await fsp.appendFile(restored, answer(2, 'second'));
  await window.provider.refresh(ID);
  assert.deepEqual(window.texts(), ['first', 'second']);

  await fsp.rename(restored, archived);
  await fsp.appendFile(archived, answer(3, 'third'));
  await window.provider.refresh(ID);
  assert.deepEqual(window.texts(), ['first', 'second', 'third']);
  assert.deepEqual(window.errors, []);
});

test('a compressed archived chat keeps updating once it is restored as plain text', { skip: noZstd }, async (t) => {
  const { home, archive, dated } = await codexHome(t);
  const archived = path.join(archive, `${NAME}.zst`);
  await fsp.writeFile(archived, zlib.zstdCompressSync(Buffer.from(answer(1, 'first'))));
  const window = await openWindow(t, home, archived);
  assert.deepEqual(window.texts(), ['first']);

  await fsp.rm(archived);
  await fsp.writeFile(path.join(dated, NAME), answer(1, 'first') + answer(2, 'second'));
  await window.provider.refresh(ID);
  assert.deepEqual(window.texts(), ['first', 'second']);
  assert.deepEqual(window.errors, []);
});
