'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createPanel, canOpen, kind, MAX_TEXT, AGE } = require('../../src/main/panel.js');
const store = require('../../src/shared/panel-store.cjs');

const id = 'sample-123';
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(realTmpDir(), 'panel-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'work');
  const dir = path.join(base, 'store');
  await fs.mkdir(root);
  await fs.mkdir(dir);
  const calls = [];
  const found = [];
  const edits = [];
  const api = createPanel({ dir, thumbnail: async (file) => { calls.push(file); return 'sample'; }, meta: async () => ({ cwd: root }),
    artifacts: { list: async () => ({ artifacts: found }) },
    shell: { openPath: (p) => calls.push(p) && '', showItemInFolder: (p) => calls.push(p) },
    changes: async ({ sinceKey }) => ({ ok: true, files: edits, sinceKey }),
    names: async () => ['notes.md', 'test/demo.js'],
  });
  const read = (action, file, more) => api.read({ action, path: file, sessionId: id, ...more });
  async function write(name, text = 'sample') {
    const file = path.join(base, name);
    await fs.writeFile(file, text);
    return file;
  }
  return { root, dir, found, calls, edits, api, read, write };
}

test('real folder, individual changes and session artifacts are the only external reads', async (t) => {
  const { root, found, edits, read, write } = await fixture(t);
  const outside = await write('elsewhere.txt');
  const inner = await write('work/demo.md');
  assert.equal((await read('view', inner)).kind, 'markdown');
  assert.equal((await read('view', outside)).ok, false);
  found.push({ sessionId: 'another', path: outside });
  assert.equal((await read('view', outside)).ok, false);
  edits.push({ path: outside });
  assert.equal((await read('view', outside)).text, 'sample');
  assert.equal((await read('changes', null, { sinceKey: 'turn' })).sinceKey, 'turn');
  edits.length = 0;
  await fs.symlink(path.dirname(root), path.join(root, 'escape'), 'junction');
  assert.equal((await read('tree', path.join(root, 'escape'))).ok, false);
  assert.equal((await read('view', path.join(root, 'escape', 'elsewhere.txt'))).ok, false);
  assert.equal((await read('tree')).files.some((f) => f.path === inner), true);
  assert.deepEqual((await read('search', null, { query: 'DEMO' })).files.map((f) => f.name), ['test/demo.js']);
});
test('only documents can open, scripts can be revealed, binary and long text are labelled', async (t) => {
  const { read, write, calls } = await fixture(t);
  for (const ext of ['cmd', 'ps1', 'bat', 'exe', 'js', 'lnk', 'sh', 'com', 'url']) assert.equal(canOpen('a.' + ext), false);
  const script = await write('work/a.cmd');
  assert.equal((await read('open', script)).ok, false);
  await read('show', script);
  const big = await write('work/b.txt', 'a'.repeat(MAX_TEXT - 1) + '…');
  const body = await read('view', big);
  assert.equal(body.cut, true);
  assert.equal(body.text.length, MAX_TEXT - 1);
  await read('open', big);
  assert.deepEqual(calls, [script, big]);
  for (const bytes of [Buffer.from([0, 1]), Buffer.from([255])]) {
    assert.equal((await read('view', await write('work/z', bytes))).kind, 'binary');
  }
});
test('a media host authorizes only its file and real assets within the session', async (t) => {
  const { api, read, write } = await fixture(t);
  const page = await write('work/view.html');
  const host = new URL((await read('view', page)).url).hostname;
  assert(api.serves(host, page));
  assert(api.serves(host, await write('work/pic.png')));
  assert(!api.serves(host, await write('other.png')));
  assert(!api.serves('panel-unknown', page));
  assert.deepEqual(['a.pdf', 'a.png', 'a.webm', 'a.htm', 'a.patch'].map(kind), ['pdf', 'image', 'video', 'html', 'diff']);
});
test('one pinned copy first, saved patches, newest indexed files and expiry without source deletion', async (t) => {
  const { dir, root, read, write, found } = await fixture(t);
  const a = await write('first.txt'), b = await write('second.png'), c = await write('third.pdf');
  const old = await write('old.txt');
  const item = (path, mtimeMs) => ({ path, mtimeMs, sessionId: id });
  found.push(item(a, 9), item(b, 5), item(c, 8));
  const diff = store.diffFile(dir, id, 'aaaaaaaa');
  await fs.mkdir(path.dirname(diff));
  await fs.writeFile(diff, '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n');
  const items = [old, a, root].map((file, i) => ({ id: ['eeeeeeee', 'bbbbbbbb', 'aaaaaaaa'][i], kind: i === 2 ? 'diff' : 'file',
    path: file, title: 'Item ' + i, at: Date.now() - (i ? 100 - i : AGE + 1) }));
  await fs.writeFile(store.itemsFile(dir, id), JSON.stringify({ items }));
  assert.equal((await read('updates')).updates[0].title, 'Item 2');
  assert.deepEqual((await read('list')).items.map((i) => i.path), [diff, a, c, b]);
  assert.equal((await read('view', diff)).changes.files.length, 1);
  assert.equal((await store.readItems(dir, id)).length, 2);
  assert.equal(await fs.readFile(old, 'utf8'), 'sample');
});

test('a saved item wakes the one folder watcher and removing it clears the update', { timeout: 5000 }, async (t) => {
  const { api, dir } = await fixture(t);
  let accept;
  const next = () => new Promise((resolve) => { accept = resolve; });
  const stop = await api.watch((row) => accept?.(row));
  t.after(stop);
  const item = { id: 'defab123', at: Date.now(), title: 'Example', kind: 'file', path: path.join(dir, 'test.txt') };
  const added = next();
  const temp = path.join(dir, 'write.tmp');
  await fs.writeFile(temp, JSON.stringify({ items: [item] }));
  await fs.rename(temp, store.itemsFile(dir, id));
  assert.deepEqual(await added, { sessionId: id, title: 'Example', at: item.at });
  const gone = next();
  await fs.unlink(store.itemsFile(dir, id));
  assert.equal((await gone).at, 0);
});

test('pruning covers inactive sessions and their patches, leaving unrelated files alone', async (t) => {
  const { read, write, dir } = await fixture(t);
  const inactive = 'inactive-123';
  await fs.mkdir(path.join(dir, inactive));
  const old = await write('store/' + inactive + '.json', '{"items":[]}');
  const patch = await write('store/' + inactive + '/deadbeef.diff');
  const other = await write('store/' + inactive + '/other.md');
  const when = new Date(Date.now() - AGE - 60000);
  for (const file of [old, patch, other]) await fs.utimes(file, when, when);
  assert((await read('list')).ok);
  for (const file of [old, patch]) await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  assert.equal(await fs.readFile(other, 'utf8'), 'sample');
});

test('outside pages get assets only from their own real directory', async (t) => {
  const { dir, found, read, write, api } = await fixture(t);
  const page = await write('store/demo.html');
  found.push({ sessionId: id, path: page });
  const host = new URL((await read('view', page)).url).hostname;
  assert(api.serves(host, path.join(dir, 'style.css')));
  assert(!api.serves(host, path.resolve(dir, '../style.css')));
});
test('logs respect byte order marks, and the tree omits Git metadata', async (t) => {
  const { read, write } = await fixture(t);
  await write('work/.git');
  assert(!(await read('tree')).files.some((f) => f.name === '.git'));
  const text = 'Line 1 · sample';
  for (const bytes of [Buffer.from('\ufeff' + text), Buffer.from('\ufeff' + text, 'utf16le'), Buffer.from('\ufeff' + text, 'utf16le').swap16()]) {
    assert.equal((await read('view', await write('work/log', bytes))).text, text);
  }
});

test('web addresses share the artifact list and disk pages get stable individual origins', async (t) => {
  const { write, dir, api, read } = await fixture(t);
  const file = await write('work/page.html');
  const other = await write('work/other.html');
  await store.addUrl(dir, id, { url: 'http://localhost:5173' });
  assert.equal((await read('list')).items[0].path, 'http://localhost:5173/');
  assert.equal((await read('view', 'http://localhost:5173')).kind, 'url');
  const first = (await read('view', file)).url;
  assert.equal((await read('view', file)).url, first);
  const linked = await api.linked(new URL('./other.html', first).href);
  assert.equal(linked, (await read('view', other)).url);
  assert.notEqual(new URL(first).hostname, new URL(linked).hostname);
  assert.equal(api.page(first).file, file);
  assert.equal(await api.linked(new URL('../outside.html', first).href), null);
  assert.equal(api.page('file:///unrelated'), null);
});

test('a page may load data, fonts and media but no dot names or hidden directories', async (t) => {
  const { api, read, root, write } = await fixture(t);
  const page = (await read('view', await write('work/index.html'))).url;
  const host = new URL(page).hostname;
  for (const ext of ['json','csv','txt','ico','avif','ttf','otf','wasm','map','mp3','wav','js','css']) {
    const asset = path.join(root, 'data.' + ext);
    const hidden = path.join(root, '.data.' + ext);
    assert(api.serves(host, asset));
    assert(!api.serves(host, hidden));
    assert(!api.serves(host, asset, hidden));
    assert(!api.serves(host, path.join(root, '.data', 'show.' + ext)));
    assert(!api.serves(host, path.resolve(root, '../other.' + ext)));
  }
  await write('work/.hidden.html');
  assert.equal(await api.linked(new URL('.hidden.html', page).href), null);
});

test('a broken watch reattaches before one full badge read and stops retrying on close', async (t) => {
  const { api, dir } = await fixture(t);
  const { EventEmitter } = require('node:events');
  const { watchBadges } = require('../../src/renderer/panel/panel-model.cjs');
  const watchers = [];
  let retry, post, result, reads = 0, settle;
  const next = () => new Promise((done) => { settle = done; });
  const ready = next();
  const unsubscribe = watchBadges({
    read(args) { reads++; return api.read(args); },
    onChange(fn) { post = fn; return () => {}; },
  }, (apply) => { result = apply(result); settle(); });
  t.after(unsubscribe);
  await ready;
  const stop = await api.watch(post, {
    observe() {
      const watcher = new EventEmitter();
      watcher.close = () => { watcher.closed = true; };
      watchers.push(watcher);
      return watcher;
    },
    schedule(fn) { retry = fn; return 1; }, cancel() { retry = null; },
  });
  watchers[0].emit('error', Error('lost'));
  assert.ok(watchers[0].closed);
  await store.addUrl(dir, id, { url: 'http://localhost:5000/' });
  const back = next();
  await retry();
  await back;
  assert.equal(watchers.length, 2);
  assert.equal(reads, 2);
  assert.ok(result[id].at);
  watchers[1].emit('error', Error('lost'));
  stop();
  assert.equal(retry, null);
});

test('the panel asks the index for this session for listing and reading outside files', async (t) => {
  const { dir, root, write } = await fixture(t);
  const file = await write('older.png');
  const calls = [];
  const api = createPanel({ dir, meta: async () => ({ cwd: root }), changes: async () => ({ files: [] }),
    artifacts: { async list(filter) {
      calls.push(filter);
      return { artifacts: filter?.sessionId === id ? [{ sessionId: id, path: file, name: 'older.png' }] : [] };
    } },
  });
  const list = await api.read({ sessionId: id, action: 'list' });
  assert.equal(list.items[0]?.path, file);
  assert.equal((await api.read({ sessionId: id, action: 'view', path: file })).kind, 'image');
  assert.deepEqual(calls, [{ sessionId: id }, { sessionId: id }]);
});

test('a visible tile checks its own session, scales only pictures and never reads document bodies', async (t) => {
  const { write, read, calls } = await fixture(t);
  const png = await write('work/picture.png');
  const page = await write('work/page.html');
  const outside = await write('private.png');
  assert.deepEqual(await read('tile', 'picture.png'), { ok: true, path: png, kind: 'image', image: 'sample' });
  assert.deepEqual(await read('tile', page), { ok: true, path: page, kind: 'html' });
  assert.equal((await read('tile', outside)).ok, false);
  assert.equal((await read('tile', 'missing.pdf')).ok, false);
  assert.equal((await read('tile', '//server/image.png')).ok, false);
  assert.deepEqual(calls, [png]);
});

test('a confirmed write outside the folder can be previewed without a history or artifact scan', async (t) => {
  const { write, dir } = await fixture(t);
  const file = await write('outside.png');
  const panel = createPanel({ dir, meta: () => { throw Error('unexpected lookup'); },
    made: (session, target) => session === id && target === file, thumbnail: async () => 'picture' });
  const tile = (sessionId) => panel.read({ action: 'tile', sessionId, path: file });
  assert.equal((await tile(id)).image, 'picture');
  assert.equal((await tile('other')).ok, false);
  await fs.unlink(file);
  assert.equal((await tile(id)).ok, false);
});

test('a big picture of the list comes small, a redrawn one has another address, and only a listed one is answered', async (t) => {
  const { found, read, write, calls } = await fixture(t);
  const big = await write('elsewhere.png', Buffer.alloc(1048577)), other = await write('unlisted.png');
  found.push({ sessionId: id, path: big, name: 'elsewhere.png' });
  assert.equal((await read('small', big)).ok, false, 'not listed yet');
  const [item] = (await read('list')).items;
  assert.equal(item.small, true);
  assert.equal((await read('small', big)).image, 'sample');
  assert.deepEqual(calls, [big]);
  assert.equal((await read('small', other)).ok, false);
  await fs.writeFile(big, 'redrawn');
  await fs.utimes(big, new Date(), new Date(Date.now() + 5000));
  const [again] = (await read('list')).items;
  assert.equal(again.small, false);
  assert.notEqual(again.preview, item.preview);
});
