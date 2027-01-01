'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { randomUUID } = require('node:crypto');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { openCatalog, catalogFile } = require('../../src/main/providers/catalog-store.js');
const { createWriter } = require('../../src/main/conversation-search/writer.cjs');
const { createSearch } = require('../../src/main/conversation-search/service.cjs');
const { indexFile, readSearch } = require('../../src/main/conversation-search/store.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'search-writer-'));
  const file = indexFile(dir, dir);
  const catalog = catalogFile(dir, dir);
  const owner = openCatalog({ file: catalog });
  const clean = [];
  t.after(async () => {
    for (const close of clean.reverse()) await close();
    owner.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 60 });
  });
  function put(lines, lastMs = 0, id = randomUUID()) {
    const name = path.join(dir, id + '.jsonl');
    const first = fs.existsSync(name) ? fs.statSync(name).size : 0;
    const time = new Date(Date.UTC(2026, 2, 4)).toISOString();
    for (const content of lines) fs.appendFileSync(name, JSON.stringify({ type: 'user', message: { content }, timestamp: time }) + '\n');
    const stat = fs.statSync(name, { bigint: true });
    const size = Number(stat.size);
    owner.save({ put: [{ provider: 'claude', path: name, sessionId: id, size, lastMs, ino: String(stat.ino), mtime: Number(stat.mtimeNs) / 1e9 }] });
    return { id, name, size, added: size - first };
  }
  const start = (options = {}) => {
    const writer = createWriter({ file, catalog, pace: async () => {}, ...options });
    assert.ok(writer);
    writer.reconcile();
    clean.push(() => writer.close());
    return writer;
  };
  function reader() {
    const view = readSearch(file);
    clean.push(() => view.close());
    return view;
  }
  return { dir, file, catalog, owner, clean, put, start, reader };
}

test('a process lost halfway through a log leaves a searchable checkpoint and resumes at its exact next byte', async t => {
  const { file, catalog, put, reader, start } = fixture(t);
  const log = put(Array.from({ length: 12 }, (_, i) => 'marker' + i + ' ' + 'shore '.repeat(20000)));
  const halt = new Worker(String.raw`
    const { parentPort, workerData } = require('node:worker_threads');
    const { openIndex } = require(workerData.store);
    const { updateLog } = require(workerData.update);
    const index = openIndex(workerData.file);
    updateLog(index, workerData.log, { save(item) {
      index.commit([item]);
      parentPort.postMessage(item.source.offset);
      return new Promise(resolve => parentPort.once('message', resolve));
    } });
  `, { eval: true, workerData: { file, store: require.resolve('../../src/main/conversation-search/store.cjs'),
    update: require.resolve('../../src/main/conversation-search/update.cjs'),
    log: { provider: 'claude', sessionId: log.id, path: log.name } } });
  let offset, view;
  try {
    [offset] = await once(halt, 'message');
    assert.ok(offset > 0 && offset < log.size);
    view = reader();
    assert.equal(view.search('marker0').rows.length, 1);
    assert.equal(view.search('marker11').rows.length, 0);
  } finally { await halt.terminate(); }
  const next = start();
  assert.equal(createWriter({ file, catalog }), null, 'only one writer at a time');
  await next.run();
  assert.equal(next.stats.bytes, log.size - offset);
  assert.equal(view.search('marker').rows.length, 12);
  assert.equal(view.status().remaining, 0);
});

test('a changed conversation interrupts the first fill, then the reader continues the large file without gaps', async t => {
  const { put, reader, start } = fixture(t);
  const big = put(Array.from({ length: 70 }, (_, i) => 'tide' + i + ' ' + 'waves '.repeat(7400)), 2);
  let short, bytes = 0, at = 0;
  const writer = start({ pace: async n => {
    bytes += n;
    if (n && !short) {
      short = put(['turnaround'], 3);
      writer.changed([short.id]);
    } else if (short && !at && view.search('turnaround').rows.length) at = bytes;
  } });
  const view = reader();
  await writer.run();
  assert.ok(at && at < big.size, 'the new answer should appear before the full large file is read');
  assert.equal(view.search('turnaround').rows.length, 1);
  assert.equal(view.search('tide69').rows.length, 1);
  assert.equal(writer.stats.bytes, big.size + short.size);
});

test('an append scans only its own bytes and deleting the log retires the result', async t => {
  const { file, owner, put, reader, start } = fixture(t);
  const source = put(['port', 'tide']);
  const writer = start(), view = reader();
  await writer.run();
  const first = view.search('port').rows[0];
  await writer.changed([source.id]);
  assert.equal(writer.stats.bytes, source.size);
  const edit = put(['starboard'], 10, source.id);
  await writer.changed([source.id]);
  assert.equal(writer.stats.bytes, source.size + edit.added);
  assert.equal(view.search('port').rows[0].id, first.id);
  assert.equal(view.search('starboard').rows.length, 1);
  assert.ok(fs.statSync(file).isFile());
  fs.unlinkSync(source.name);
  owner.save({ gone: [source.name] });
  await writer.changed([], [source.name]);
  assert.equal(view.search('port').rows.length, 0);
  assert.equal(view.locate(first.id, first.sessionId, first.match), undefined);
});

test('a broken text cache is set aside and rebuilt without changing the catalog or its source', async t => {
  const { file, put, start, reader, owner } = fixture(t);
  const message = put(['available']);
  fs.writeFileSync(file, 'broken cache');
  const writer = start();
  await writer.run();
  assert.equal(reader().search('available').rows[0].sessionId, message.id);
  assert.equal(fs.statSync(message.name).size, message.size);
  assert.equal(owner.count(), 1);
});

test('a stale choice cannot move to the replacement message that reused its millisecond', async t => {
  const { put, start, reader } = fixture(t);
  const source = put(['first']);
  const writer = start(), view = reader();
  await writer.run();
  const selected = view.search('first').rows[0];
  fs.unlinkSync(source.name);
  put(['other words'], 1, source.id);
  await writer.changed([source.id]);
  const current = view.search('other').rows[0];
  assert.equal(selected.id, current.id);
  assert.equal(view.locate(selected.id, selected.sessionId, selected.match), undefined);
  assert.equal(view.locate(current.id, current.sessionId, current.match).body, 'other words');
});

test('desktop and phone share the one text file, a sleeping phone relinquishes it, and the worker exits', async t => {
  const { dir, file, put, clean, owner } = fixture(t);
  const page = openCatalog({ file: catalogFile(dir, dir, 'phone') });
  clean.push(() => page.close());
  const log = put(['one more case']);
  page.save({ put: [owner.byPath(log.name)] });
  const writes = new (require('node:events').EventEmitter)();
  const scope = { cacheDir: dir, projectsDir: dir, onProgress: update => {
    if (!update.left) writes.emit('committed');
  } };
  const phone = createSearch({ ...scope, program: 'phone' });
  const desktop = createSearch(scope);
  clean.push(() => desktop.close(), () => phone.close());
  async function result(where, query, run) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const written = once(writes, 'committed', { signal: controller.signal });
      run();
      await written;
      return (await where.search(query)).rows[0];
    } finally { clearTimeout(timeout); }
  }
  const hit = await result(phone, 'one', () => phone.start());
  assert.equal(hit.sessionId, log.id);
  assert.ok(fs.existsSync(file));
  desktop.start();
  assert.equal((await desktop.search('case')).rows[0].id, hit.id);
  await phone.hold();
  put(['two fresh words'], 3, log.id);
  const update = await result(desktop, 'fresh', () => desktop.changed([log.id]));
  phone.wake();
  assert.equal((await phone.search('fresh')).rows[0].id, update.id);
  assert.equal((await phone.locate(log.id, { id: update.id, match: update.match })).body, 'two fresh words');
  await Promise.all([desktop.close(), phone.close()]);
  const available = createWriter({ file, catalog: catalogFile(dir, dir) });
  assert.ok(available);
  await available.close();
});

test('two profiles with the same session id follow the conversation that Harbor opens', async t => {
  const { dir, owner, start, reader } = fixture(t);
  const id = randomUUID();
  const copy = (name, text, mtime) => {
    const file = path.join(dir, name + '.jsonl');
    fs.writeFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: text } }) + '\n');
    owner.save({ put: [{ path: file, provider: 'codex', sessionId: id, mtime, size: fs.statSync(file).size }] });
    return file;
  };
  const visible = copy('visible', 'shore', 1);
  const newer = copy('newer', 'sea', 2);
  const choices = new Map([[id, visible]]);
  const w = start({ choices }), view = reader();
  await w.run();
  assert.equal(view.search('shore').rows.length, 1);
  assert.equal(view.search('sea').rows.length, 0);
  choices.set(id, newer);
  await w.changed([id]);
  assert.equal(view.search('shore').rows.length, 0);
  assert.equal(view.search('sea').rows.length, 1);
});

test('unread counts distinct logs and clears a transient failure', async t => {
  const { put, start, reader } = fixture(t);
  const source = put(['the buoy']);
  const backup = source.name + '.aside';
  fs.renameSync(source.name, backup);
  const writer = start(), view = reader();
  await writer.run();
  await writer.changed([source.id]);
  assert.equal(view.status().unread, 1);
  fs.renameSync(backup, source.name);
  await writer.changed([source.id]);
  assert.equal(view.status().unread, 0);
  assert.equal(view.search('buoy').rows.length, 1);
});

test('damage found by a search after both clients connected rebuilds the shared index once', async t => {
  const { dir, file, put, clean, owner } = fixture(t);
  const log = put(['lanterns across the water', 'the other shore']);
  const saved = fs.readFileSync(log.name);
  const writes = new (require('node:events').EventEmitter)();
  const onProgress = state => { if (!state.left && state.visited) writes.emit('ready'); };
  const desktop = createSearch({ cacheDir: dir, projectsDir: dir, onProgress });
  const phone = createSearch({ cacheDir: dir, projectsDir: dir, program: 'phone', onProgress });
  clean.push(() => desktop.close(), () => phone.close());
  async function settle(action) {
    const controller = new AbortController();
    const limit = setTimeout(() => controller.abort(), 6000);
    try {
      const ready = once(writes, 'ready', { signal: controller.signal });
      await action();
      await ready;
    } finally { clearTimeout(limit); }
  }
  await settle(() => desktop.start());
  const first = await desktop.search('shore');
  phone.start();
  assert.equal((await phone.search('shore')).rows[0].id, first.rows[0].id);
  const damage = new (require('node:sqlite').DatabaseSync)(file, { defensive: false });
  try {
    const result = damage.prepare("UPDATE speech_data SET block=X'00' WHERE id>10").run();
    assert.ok(result.changes > 0);
  } finally { damage.close(); }
  await settle(async () => { assert.equal((await phone.search('lanterns')).ok, false); });
  for (const app of [phone, desktop]) {
    const found = await app.search('lanterns');
    assert.equal(found.rows.length, 1);
    assert.equal(found.rows[0].sessionId, log.id);
  }
  assert.deepEqual(fs.readFileSync(log.name), saved);
  assert.equal(owner.count(), 1);
  assert.equal(fs.readdirSync(dir).filter(name => name.endsWith('.damaged')).length, 1);
});

test('a damaged index found when appending recovers the added words from the log', async t => {
  const { dir, file, put, clean } = fixture(t);
  const log = put(['a still river']);
  const writes = new (require('node:events').EventEmitter)();
  const app = createSearch({ cacheDir: dir, projectsDir: dir, onProgress: info => {
    if (!info.left && info.visited) writes.emit('done');
  } });
  clean.push(() => app.close());
  async function settle(run) {
    const control = new AbortController();
    const limit = setTimeout(() => control.abort(), 6000);
    try {
      const done = once(writes, 'done', { signal: control.signal });
      run();
      await done;
    } finally { clearTimeout(limit); }
  }
  await settle(() => app.start());
  assert.equal((await app.search('river')).rows.length, 1);
  const damage = new (require('node:sqlite').DatabaseSync)(file, { defensive: false });
  try { assert.ok(damage.prepare("UPDATE speech_data SET block=X'00' WHERE id=10").run().changes); }
  finally { damage.close(); }
  put(['the southern branch'], 20, log.id);
  await settle(() => app.changed({ ids: [log.id] }));
  assert.equal((await app.search('river')).rows.length, 1);
  assert.equal((await app.search('southern')).rows.length, 1);
  assert.equal(fs.readdirSync(dir).filter(name => name.endsWith('.damaged')).length, 1);
});

test('a full drive pauses the shared progress display until the next successful read', async t => {
  const { put, reader, start } = fixture(t);
  put(['near shore']);
  let full = true;
  const writer = start({ pace: async () => {
    if (full) throw Object.assign(Error('Low disk space'), { code: 'ENOSPC' });
  } });
  const view = reader();
  await assert.rejects(writer.run(), { code: 'ENOSPC' });
  assert.equal(view.status().paused, 'space');
  full = false;
  await writer.run();
  assert.equal(view.status().paused, undefined);
  assert.equal(view.search('shore').rows.length, 1);
});

test('a search while the writer is building its initial list cannot claim no matches', async t => {
  const { dir, file, catalog, put } = fixture(t);
  const log = put(['Welcome to the coast']);
  const writer = createWriter({ file, catalog, pace: async () => {} });
  const service = createSearch({ cacheDir: dir, projectsDir: dir });
  try {
    const first = await service.search('coast');
    assert.equal(first.preparing, true);
    writer.reconcile();
    assert.equal((await service.search('coast')).progress.remaining, 1);
    await writer.run();
    const ready = await service.search('coast');
    assert.ok(!ready.preparing);
    assert.equal(ready.progress.remaining, 0);
    assert.equal(ready.rows[0].sessionId, log.id);
  } finally { await service.close(); await writer.close(); }
});

test('a reader released after the last Windows sharing violation wakes the repair without another search',
  { skip: process.platform !== 'win32', timeout: 15000 }, async t => {
    const { dir, file, put, clean } = fixture(t);
    const log = put(['first light over the inlet']);
    const writes = new (require('node:events').EventEmitter)();
    const desktop = createSearch({
      cacheDir: dir, projectsDir: dir,
      onProgress(state) { if (!state.left && state.visited) writes.emit('ready'); },
      log(warning) { if (/EBUSY|EPERM|EACCES/.test(warning)) writes.emit('held'); },
    });
    clean.push(() => desktop.close());
    const ready = once(writes, 'ready');
    desktop.start();
    await ready;
    // The second process owns an actual SQLite handle. Hold the file
    // open until after Windows has refused the very last rename.
    const delayed = new Worker(String.raw`
      const fs = require('node:fs');
      const { workerData } = require('node:worker_threads');
      const watch = fs.watch;
      fs.watch = (name, options, fn) => watch(name, options, name.endsWith('.repair') ? () => {} : fn);
      require(workerData.service);
    `, { eval: true, workerData: {
      conversationSearch: 'read', file, service: require.resolve('../../src/main/conversation-search/service.cjs'),
    } });
    clean.push(() => delayed.terminate());
    const response = once(delayed, 'message');
    delayed.postMessage({ id: 1, query: 'light' });
    assert.equal((await response)[0].answer.rows.length, 1);
    const damage = new (require('node:sqlite').DatabaseSync)(file, { defensive: false });
    try { assert.ok(damage.prepare("UPDATE speech_data SET block=X'00' WHERE id>10").run().changes); }
    finally { damage.close(); }
    const rebuilt = once(writes, 'ready');
    const held = once(writes, 'held');
    assert.equal((await desktop.search('inlet')).ok, false);
    await held;
    delayed.postMessage({ close: true });
    await rebuilt;
    assert.equal((await desktop.search('inlet')).rows[0].sessionId, log.id);
    assert.equal(fs.readdirSync(dir).filter(name => name.endsWith('.damaged')).length, 1);
  });
