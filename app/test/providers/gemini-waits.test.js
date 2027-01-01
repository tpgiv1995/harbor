'use strict';

// Which Gemini sessions have a permission request up, told by the folder their status records are in: nothing runs on a
// clock, a burst of writes is read once, and the other programs' records in that folder are not opened.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { until } = require('../support/until.js');
const { createGeminiWaits } = require('../../src/main/providers/gemini-waits.js');

const A = '32fe68ca-b177-4dba-86f4-6272f59c04b9';
const B = '11111111-2222-4333-8444-555555555555';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function rig(t, files = {}) {
  const contextDir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'harbor-gemini-waits-'));
  t.after(() => fs.rmSync(contextDir, { recursive: true, force: true }));
  const put = (id, waits) => fs.writeFileSync(path.join(contextDir, `gemini-${id}.json`), typeof waits === 'string' ? waits : JSON.stringify({ tool_confirmation_pending: waits, writtenAtMs: 5 }));
  for (const [id, waits] of Object.entries(files)) put(id, waits);
  fs.writeFileSync(path.join(contextDir, `${B}.json`), '{}');
  const changes = [];
  const read = [];
  let heard;
  const waits = createGeminiWaits({
    contextDir, everyMs: 5, onChange: (ids) => changes.push(ids),
    watch: (_dir, _options, listener) => { heard = listener; return { close() {}, on() {} }; },
    readFile: (file) => { read.push(path.basename(file)); return fs.promises.readFile(file, 'utf8'); },
  });
  t.after(() => waits.close());
  const settle = async () => { await pause(30); await waits.settled(); };
  return { contextDir, waits, changes, read, put, settle, hear: (name) => heard('rename', name) };
}

test('a request that is up when Harbor starts is known, and only Gemini records are read', async (t) => {
  const r = rig(t, { [A]: true });
  await r.waits.start();
  await r.settle();
  assert.deepEqual(r.waits.get(A), { waits: true, idle: false, atMs: 5 });
  assert.deepEqual(r.changes, [[A]]);
  assert.deepEqual(r.read, [`gemini-${A}.json`]);
});

test('each change is told once, however often the record is written', async (t) => {
  const r = rig(t, { [A]: false });
  await r.waits.start();
  await r.settle();
  assert.deepEqual(r.changes, []);
  r.put(A, true);
  for (let i = 0; i < 20; i += 1) r.hear(`gemini-${A}.json`);
  await r.settle();
  assert.equal(r.read.length, 2, 'the burst is one read');
  r.hear(`gemini-${A}.json`);
  r.hear(`gemini-${A}.json.tmp-12`);
  r.hear(`${B}.json`);
  await r.settle();
  assert.deepEqual(r.changes, [[A]]);
  r.put(A, '{"tool_conf');
  r.hear(`gemini-${A}.json`);
  await r.settle();
  assert.equal(r.waits.get(A).waits, true, 'a record nobody can read just now changes nothing');
  fs.rmSync(path.join(r.contextDir, `gemini-${A}.json`));
  r.hear(`gemini-${A}.json`);
  await r.settle();
  assert.deepEqual(r.changes, [[A], [A]]);
  assert.equal(r.waits.get(A).waits, false);
});

test('a failed watch is replaced and the missed finish is delivered once', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-rewatch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const watchers = [];
  const changes = [];
  const state = (agent_state) => fs.writeFileSync(path.join(dir, 'gemini-' + A + '.json'), JSON.stringify({ agent_state }));
  const waits = createGeminiWaits({ contextDir: dir, everyMs: 5, retryMs: 5, onChange: ids => changes.push(ids),
    watch() { const watcher = new (require('node:events').EventEmitter)(); watchers.push(watcher); return watcher; } });
  t.after(() => waits.close());
  state('working');
  await waits.start();
  await until(() => changes.length, 'the first state');
  assert.deepEqual(changes, [[A]]);
  watchers[0].emit('error', new Error('overflow'));
  state('idle');
  await until(() => watchers.length === 2 && changes.length === 2, 'a new watch and the finish');
  await pause(30);
  assert.deepEqual(changes, [[A], [A]]);
  assert.equal(waits.get(A).idle, true);
});
