'use strict';

// Codex outputs in the Files view. Fixtures are SYNTHETIC rollouts in the
// record shapes Codex writes, never copied transcript content.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { until: eventually } = require('../support/until.js');
const { createArtifactsProvider, codexRecordOutputs } = require('../../src/main/providers/artifacts.js');

const THREAD = '01a14044-00e0-7391-b24b-ca59c663338f';
const OTHER = '019f4d0b-373e-7102-969b-2b45933cbdfb';
const line = (type, payload, timestamp) => `${JSON.stringify({ timestamp, type, payload })}\n`;
const item = (value, at) => line('event_msg', { type: 'item_completed', item: value }, at);

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-artifacts-codex-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const work = path.join(tmp, 'work');
  const out = path.join(work, 'out');
  const images = path.join(tmp, '.codex', 'generated_images', THREAD);
  for (const dir of [out, images]) fs.mkdirSync(dir, { recursive: true });
  for (const name of ['report.html', 'chart.png', 'refused.html', 'mentioned.html', 'later.pdf']) fs.writeFileSync(path.join(out, name), 'x');
  fs.writeFileSync(path.join(images, 'exec-1.png'), 'x');
  const start = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const rollout = [
    line('session_meta', { id: THREAD, timestamp: start, cwd: work, base_instructions: { text: 'x'.repeat(20000) } }, start),
    line('turn_context', { turn_id: 't1', cwd: out }, start),
    item({ type: 'FileChange', id: 'f1', status: 'completed', changes: {
      'report.html': { type: 'add', content: '<h1>r</h1>' },
      [path.join(out, 'old-name.png')]: { type: 'update', unified_diff: '', move_path: path.join(out, 'chart.png') },
      [path.join(out, 'gone.html')]: { type: 'delete', content: '' },
    } }, start),
    item({ type: 'FileChange', id: 'f2', status: 'declined', changes: { [path.join(out, 'refused.html')]: { type: 'add', content: '' } } }, start),
    item({ type: 'Extension', id: 'g1', savedPath: path.join(images, 'exec-1.png') }, start),
    item({ type: 'CommandExecution', id: 'x1', command: `open ${path.join(out, 'mentioned.html')}`, aggregated_output: path.join(out, 'mentioned.html') }, start),
  ].join('');
  const file = path.join(tmp, `rollout-2026-07-10T12-20-08-${THREAD}.jsonl`);
  fs.writeFileSync(file, rollout);
  const log = (target, sessionId = THREAD) => { const stat = fs.statSync(target); return { file: target, sessionId, size: stat.size, mtimeMs: stat.mtimeMs }; };
  let now = Date.now();
  const provider = (options) => createArtifactsProvider({ roots: [path.join(tmp, 'no-claude')], cacheFile: path.join(tmp, 'cache.json'), now: () => now, ...options });
  // A collection finishes behind the answer it was asked by, and dates itself just
  // before it is kept. The next one starts only after that, so its date is the proof.
  const names = async (files) => {
    for (let pass = 0; pass < 2; pass += 1) {
      now += 61_000;
      await eventually(async () => (await files.list()).scannedAt === now, 'a collection');
    }
    return (await files.list()).artifacts.map((artifact) => artifact.name).sort();
  };
  return { tmp, work, out, start, file, rollout, log, provider, names };
}

test('only what Codex records as written counts', () => {
  const at = (name) => path.resolve('/w', name);
  const outputs = (value, cwd = at('')) => codexRecordOutputs({ type: 'event_msg', payload: { type: 'item_completed', item: value } }, cwd);
  assert.deepEqual(outputs({ type: 'FileChange', changes: {
    [at('a.html')]: { type: 'add' },
    [at('b.png')]: { type: 'update', move_path: at('c.png') },
    [at('d.html')]: { type: 'delete' },
    [at('e.txt')]: { type: 'add' },
    [at('node_modules/x.html')]: { type: 'add' },
    'sub/r.html': { type: 'add' },
  } }), [at('a.html'), at('c.png'), at('sub/r.html')]);
  assert.deepEqual(outputs({ type: 'FileChange', changes: { 'r.html': { type: 'add' } } }, null), [], 'a relative path with no folder is dropped, never guessed');
  for (const status of ['failed', 'declined']) assert.deepEqual(outputs({ type: 'FileChange', status, changes: { [at('a.html')]: { type: 'add' } } }), [], status);
  for (const key of ['savedPath', 'saved_path']) assert.deepEqual(outputs({ type: 'Extension', [key]: at('i.png') }), [at('i.png')], key);
  assert.deepEqual(outputs({ type: 'CommandExecution', command: 'open /w/q.html', aggregated_output: '/w/q.html' }), []);
  assert.deepEqual(outputs({ type: 'Extension', savedPath: '\\\\host\\share\\i.png' }), process.platform === 'win32' ? [] : [at('\\\\host\\share\\i.png')], 'a network path is never looked for');
  assert.deepEqual(outputs({ type: 'Extension', savedPath: '//host/share/i.png' }), []);
  assert.deepEqual(codexRecordOutputs(null, at('')), []);
});

test('a Codex session lists the files it wrote and the pictures it made, under its own id and folder', async (t) => {
  const { out, work, file, log, provider } = fixture(t);
  const files = provider({ codexLogs: () => [log(file)] });
  const { artifacts } = await files.list();
  assert.deepEqual(artifacts.map((artifact) => artifact.name).sort(), ['chart.png', 'exec-1.png', 'report.html']);
  for (const artifact of artifacts) assert.deepEqual([artifact.sessionId, artifact.cwd], [THREAD, work]);
  assert.equal(files.isServable(path.join(out, 'report.html')), true);
});

test('a compressed log is read the same way', { skip: typeof zlib.zstdCompressSync !== 'function' && 'runtime has no zstd' }, async (t) => {
  const { tmp, rollout, log, provider } = fixture(t);
  const packed = path.join(tmp, `rollout-2026-07-10T12-20-08-${THREAD}.jsonl.zst`);
  fs.writeFileSync(packed, zlib.zstdCompressSync(Buffer.from(rollout)));
  assert.equal((await provider({ codexLogs: () => [log(packed)] }).list()).artifacts.length, 3);
});

test('a log that grew is read from where the last read ended', async (t) => {
  const { out, start, file, log, provider, names } = fixture(t);
  const files = provider({ codexLogs: () => [log(file)] });
  await files.list();
  const held = fs.statSync(file).size;
  // The part already read is overwritten with something that names nothing: only
  // a read from the start could notice.
  fs.writeFileSync(file, `${' '.repeat(held - 1)}\n`);
  const written = item({ type: 'FileChange', id: 'f3', changes: { 'later.pdf': { type: 'add' } } }, start);
  fs.appendFileSync(file, written.slice(0, 40));
  assert.deepEqual(await names(files), ['chart.png', 'exec-1.png', 'report.html'], 'half a line says nothing yet');
  fs.appendFileSync(file, written.slice(40));
  assert.deepEqual(await names(files), ['chart.png', 'exec-1.png', 'later.pdf', 'report.html'], 'relative to the folder the earlier read learned');
});

test('one pass reads its share, newest first, and the next carries on', async (t) => {
  const { tmp, out, start, file, log, provider, names } = fixture(t);
  const newer = path.join(tmp, `rollout-2026-07-11T12-20-08-${OTHER}.jsonl`);
  fs.writeFileSync(newer, line('session_meta', { id: OTHER, timestamp: start, cwd: out }, start) + item({ type: 'FileChange', id: 'n', changes: { 'later.pdf': { type: 'add' } } }, start));
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(file, old, old);
  const files = provider({ codexPassBytes: 1, codexLogs: () => [log(file), log(newer, OTHER)] });
  assert.deepEqual((await files.list()).artifacts.map((artifact) => artifact.name), ['later.pdf']);
  assert.deepEqual(await names(files), ['chart.png', 'exec-1.png', 'later.pdf', 'report.html']);
});

test('what is known stays while the rail has not listed yet, and goes when its log leaves the window', async (t) => {
  const { file, log, provider, names } = fixture(t);
  let logs = [log(file)];
  const files = provider({ codexLogs: () => logs });
  assert.equal((await names(files)).length, 3);
  logs = null;
  assert.equal((await names(files)).length, 3);
  logs = [{ ...log(file), mtimeMs: Date.now() - 15 * 24 * 60 * 60 * 1000 }];
  assert.deepEqual(await names(files), []);
});

test('an index written before Codex was read is kept, not thrown away', async (t) => {
  const { tmp, out, file, log, provider, names } = fixture(t);
  const claude = path.join(tmp, 'no-claude', 'project', `${OTHER}.jsonl`);
  fs.mkdirSync(path.dirname(claude), { recursive: true });
  fs.writeFileSync(claude, '{}\n');
  const stat = fs.statSync(claude);
  // Its transcript names nothing any more, so this entry can only come from the index.
  fs.writeFileSync(path.join(tmp, 'cache.json'), JSON.stringify({ version: 3, files: {
    [claude]: { size: stat.size, mtimeMs: stat.mtimeMs, candidates: [path.join(out, 'mentioned.html')], cwd: out, startMs: null, parsedBytes: stat.size },
  } }));
  const files = provider({ codexLogs: () => [log(file)] });
  assert.deepEqual(await names(files), ['chart.png', 'exec-1.png', 'mentioned.html', 'report.html']);
  const mentioned = (await files.list()).artifacts.find((artifact) => artifact.name === 'mentioned.html');
  assert.equal(mentioned.sessionId, OTHER);
});

// The desktop and the phone server keep one index file between them.
const indexed = (tmp) => Object.keys(JSON.parse(fs.readFileSync(path.join(tmp, 'cache.json'), 'utf8')).files);
// The index is written after the answer, and on a busy machine it takes its time.
async function until(tmp, right) {
  for (let i = 0; ; i += 1) {
    let list = null;
    try { list = indexed(tmp); } catch { /* not in place yet */ }
    if (list && right(list)) return;
    if (i === 200) assert.fail(`the index still holds ${list ? list.join(', ') : 'nothing readable'}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
function claudeSession(tmp, work, name) {
  const dir = path.join(tmp, 'claude', 'proj');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.jsonl`);
  fs.appendFileSync(file, `${JSON.stringify({ type: 'user', cwd: work, timestamp: new Date().toISOString(), message: { content: 'hi' } })}\n`);
  return file;
}

test('a program that cannot see the Codex logs yet keeps what the other one wrote about them', async (t) => {
  const { tmp, work, file, log, provider, names } = fixture(t);
  const roots = [path.join(tmp, 'claude')];
  claudeSession(tmp, work, 'one');
  const early = provider({ roots, codexLogs: () => null }); // its rail has not listed
  const late = provider({ roots, codexLogs: () => [log(file)] });
  await names(late);
  assert.ok(indexed(tmp).includes(file));
  const second = claudeSession(tmp, work, 'two');
  assert.deepEqual(await names(early), ['chart.png', 'exec-1.png', 'report.html'], 'and shows them');
  assert.ok(indexed(tmp).includes(second), 'it did write');
  assert.ok(indexed(tmp).includes(file), 'and left the Codex log in');
});

test('the index is put in place whole, and an unreadable one does not cost what is known', async (t) => {
  const { tmp, work, file, log, provider, names } = fixture(t);
  const roots = [path.join(tmp, 'claude')];
  claudeSession(tmp, work, 'one');
  const cacheFile = path.join(tmp, 'cache.json');
  const written = [];
  const writeFile = fs.promises.writeFile;
  t.mock.method(fs.promises, 'writeFile', (target, ...args) => { written.push(target); return writeFile(target, ...args); });
  const files = provider({ roots, codexLogs: () => [log(file)] });
  await names(files);
  assert.ok(written.length > 0);
  assert.ok(!written.includes(cacheFile), 'a reader never finds half an index');
  fs.writeFileSync(cacheFile, '{"version":3,"files":{"C:');
  const second = claudeSession(tmp, work, 'two');
  assert.deepEqual(await names(files), ['chart.png', 'exec-1.png', 'report.html']);
  const all = [file, second, path.join(path.dirname(second), 'one.jsonl')].sort();
  await until(tmp, (list) => String(list.sort()) === String(all));
  assert.deepEqual(fs.readdirSync(tmp).filter((name) => name.startsWith('cache.json')), ['cache.json'], 'nothing is left beside it');
});

test('a log that left the window is not brought back by the other program', async (t) => {
  const { tmp, work, file, log, provider, names } = fixture(t);
  const roots = [path.join(tmp, 'claude')];
  claudeSession(tmp, work, 'one');
  await names(provider({ roots, codexLogs: () => [log(file)] }));
  const other = provider({ roots, codexLogs: () => [] });
  await names(other);
  await until(tmp, (list) => !list.includes(file));
});
