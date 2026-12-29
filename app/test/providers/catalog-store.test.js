'use strict';

// The session catalog's file (catalog-store.js): rows come back exactly as they went in,
// a pass is saved whole or not at all, one program owns the file, and a file that is
// damaged, held, full or forbidden never stops Harbor and never loses more than a copy can.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { catalogFile, openCatalog } = require('../../src/main/providers/catalog-store.js');

const row = (n, more) => ({
  provider: 'claude', path: `C:\\x\\${n}.jsonl`, sessionId: `s${n}`, size: 100 + n, mtime: 1798285256.0761758 + n, ino: '15762598715153516', reader: 'a1',
  lastMs: 1000 + n, start: '2026-12-26T10:00:00.000Z', cwd: 'C:\\dev\\thing', title: `Title ${n}`, entrypoint: 'cli', parentId: null,
  facts: { last: '2026-12-26T10:00:01.123Z', title_offset: 5, native_title: null }, first: 'Umlaut ä, emoji 🗼, tab\tand\nline', recent: ['one', 'two'], ...more,
});

function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-catalog-'));
  const open = [];
  t.after(() => { for (const store of open) store.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const lines = [];
  const file = path.join(dir, 'catalog.db');
  const make = (more) => { const store = openCatalog({ file, tempDir: path.join(dir, 'temp'), log: (line) => lines.push(line), busyMs: 100, ...options, ...more }); open.push(store); return store; };
  return { dir, file, lines, make, all: (store) => [...store.rows()].sort((a, b) => b.lastMs - a.lastMs) };
}

test('a row comes back exactly as it went in, also after a restart', (t) => {
  const at = setup(t);
  const store = at.make();
  const rows = [row(3), row(2, { title: null, first: null, recent: [], ino: null, cwd: null, facts: {} }), row(1, { provider: 'codex', parentId: 's3', lastMs: 1.5 })];
  store.save({ put: rows, meta: { looked: 7 } });
  assert.deepEqual(at.all(store), rows, 'newest first');
  store.close();
  const again = at.make();
  assert.equal(again.kind, 'own');
  assert.deepEqual(at.all(again), rows);
  assert.equal(again.meta('looked'), 7);
  assert.equal(again.meta('nothing'), null);
  assert.deepEqual(again.byPath(rows[0].path), rows[0]);
  assert.equal(again.byPath('nowhere'), null);
});

test('a changed file replaces its row and its prompts, a gone one takes both with it', (t) => {
  const at = setup(t);
  const store = at.make();
  store.save({ put: [row(1), row(2), row(4, { sessionId: 's1' })] });
  assert.deepEqual(store.bySession('s1').map((r) => r.path).sort(), [row(1).path, row(4).path], 'two files of one session');
  store.save({ put: [row(1, { size: 999, first: 'new', recent: [] })], gone: [row(2).path, 'never there'] });
  assert.deepEqual(store.byPath(row(1).path), row(1, { size: 999, first: 'new', recent: [] }));
  assert.equal(store.count(), 2);
  assert.deepEqual([...store.files()].map((f) => [f.path, f.size, f.mtime, f.ino]).sort(), [[row(1).path, 999, row(1).mtime, row(1).ino], [row(4).path, 104, row(4).mtime, row(4).ino]]);
  store.close();
  const raw = new DatabaseSync(at.file, { readOnly: true });
  assert.equal(raw.prepare('SELECT count(*) n FROM prompt').get().n, 2);
  raw.close();
});

test('a pass that fails in the middle leaves nothing of itself', (t) => {
  const at = setup(t);
  const store = at.make();
  store.save({ put: [row(1)] });
  assert.throws(() => store.save({ put: [row(2), row(1, { title: 'changed' }), row(3, { sessionId: null })], meta: { looked: 1 } }), (error) => error.fault === 'other');
  assert.deepEqual(at.all(store), [row(1)]);
  assert.equal(store.meta('looked'), null);
  store.save({ put: [row(2)] });
  assert.equal(store.count(), 2, 'and the next one works');
});

test('a new file is filled from the lists of the version before, once, first entry wins', (t) => {
  const at = setup(t);
  let asked = 0;
  const seed = () => { asked += 1; return [row(1), row(2), row(1, { title: 'second' })]; };
  const store = at.make({ seeds: [seed] });
  assert.deepEqual(at.all(store), [row(2), row(1)]);
  store.close();
  assert.equal(at.make({ seeds: [seed] }).count(), 2);
  assert.equal(asked, 1);
  const bad = setup(t);
  assert.equal(bad.make({ seeds: [() => { throw new Error('unreadable'); }] }).count(), 0, 'an empty one still opens');
  assert.match(bad.lines[0], /could not be read whole: unreadable/);
});

test('a second program works on a copy of its own, which goes when it closes', (t) => {
  const at = setup(t);
  const first = at.make();
  first.save({ put: [row(1)] });
  const second = at.make();
  assert.deepEqual([first.kind, second.kind], ['own', 'private']);
  assert.match(at.lines[0], /another Harbor has it open/);
  assert.deepEqual(at.all(second), [row(1)], 'it starts with what is known');
  second.save({ put: [row(2)] });
  assert.equal(first.count(), 1);
  second.close();
  assert.equal(fs.existsSync(second.file), false);
  first.save({ put: [row(3)] });
  first.close();
  assert.equal(at.make().kind, 'own', 'free again');
});

test('a program killed in the middle of saving leaves a file with one whole pass, free to own', async (t) => {
  const at = setup(t);
  const rounds = Number(process.env.HARBOR_CATALOG_KILLS || 12);
  let last = 0;
  for (let round = 0; round < rounds; round += 1) {
    const child = spawn(process.execPath, ['--no-warnings', path.join(__dirname, '..', 'support', 'catalog-writer.cjs'), at.file, '10', String(last + 1)], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
    const [kind] = await once(child.stdout, 'data');
    assert.equal(String(kind).trim(), 'own', `round ${round}`);
    await new Promise((resolve) => setTimeout(resolve, 5 + (round * 13) % 60));
    child.kill('SIGKILL');
    await once(child, 'exit');
    const store = at.make();
    assert.equal(store.kind, 'own', 'nobody has to clean up after it');
    const rows = at.all(store);
    const pass = store.meta('pass');
    if (pass !== null) {
      assert.ok(pass >= last, 'nothing saved before is lost');
      assert.deepEqual([...new Set(rows.map((r) => `${r.size} ${r.first}`))], [`${pass} ${pass}`], 'never half a pass');
      last = pass;
    }
    store.close();
  }
  assert.ok(last > 0);
});

test('a damaged file is set aside and yesterday\'s copy takes its place under a new name', (t) => {
  const at = setup(t);
  let store = at.make();
  store.save({ put: Array.from({ length: 400 }, (_, i) => row(i)) });
  assert.equal(store.copy(), true);
  const name = store.name;
  store.save({ put: [row(900)] });
  store.close();
  const bytes = fs.readFileSync(at.file);
  bytes.fill(0x5a, 0, 4096);
  fs.writeFileSync(at.file, bytes);
  store = at.make({ seeds: [() => { throw new Error('the copy comes first'); }] });
  assert.equal(store.kind, 'own');
  assert.equal(store.count(), 400);
  assert.notEqual(store.name, name);
  assert.equal(fs.readdirSync(at.dir).filter((n) => /\.damaged$/.test(n)).length, 1);
  assert.match(at.lines.at(-1), /was damaged; it was set aside/);
  store.save({ put: [row(901)] });
  assert.equal(store.count(), 401);
});

test('damage met while running is said as such, and repair opens a sound file', (t) => {
  const at = setup(t);
  const store = at.make();
  store.save({ put: Array.from({ length: 3000 }, (_, i) => row(i)) });
  store.copy();
  store.close();
  const size = fs.statSync(at.file).size;
  const handle = fs.openSync(at.file, 'r+');
  for (let page = 3; page * 4096 < size; page += 1) fs.writeSync(handle, Buffer.alloc(4096, 0x5a), 0, 4096, page * 4096);
  fs.closeSync(handle);
  const hurt = at.make();
  assert.throws(() => hurt.save({ put: [row(1)] }), (error) => error.fault === 'damaged');
  const name = hurt.name;
  hurt.repair();
  assert.notEqual(hurt.name, name);
  assert.equal(hurt.count(), 3000);
  hurt.save({ put: [row(5000)] });
  assert.equal(hurt.count(), 3001);
});

test('a copy that does not pass its checks never replaces a good one, and is never restored', (t) => {
  const at = setup(t);
  const store = at.make();
  store.save({ put: [row(1)] });
  assert.equal(store.copy(), true);
  store.save({ put: [row(2)] });
  assert.equal(store.copy(), true);
  store.close();
  fs.writeFileSync(at.file, 'not a database, not even close to being one, and long enough to be looked at');
  fs.writeFileSync(`${at.file}.copy`, 'neither is this');
  const next = at.make({ seeds: [() => [row(7)]] });
  assert.deepEqual(at.all(next), [row(7)], 'filled as a new one is');
});

test('a full disk is said as such, saves nothing, and does not stop the next save', (t) => {
  const at = setup(t);
  let limit = null;
  class Small extends DatabaseSync { exec(sql) { if (limit && sql === 'BEGIN IMMEDIATE') super.exec(`PRAGMA max_page_count=${limit}`); return super.exec(sql); } }
  const store = at.make({ DatabaseSync: Small });
  store.save({ put: [row(1)] });
  limit = 20;
  assert.throws(() => store.save({ put: Array.from({ length: 500 }, (_, i) => row(i + 10)) }), (error) => error.fault === 'full');
  assert.deepEqual(at.all(store), [row(1)]);
  limit = 1_000_000;
  store.save({ put: Array.from({ length: 500 }, (_, i) => row(i + 10)) });
  assert.equal(store.count(), 501);
});

test('a folder that cannot hold a file: a private one, and with no temp folder either, memory', (t) => {
  const at = setup(t);
  const blocked = path.join(at.dir, 'a-file');
  fs.writeFileSync(blocked, 'x');
  const priv = at.make({ file: path.join(blocked, 'catalog.db'), seeds: [() => [row(1)]] });
  assert.equal(priv.kind, 'private');
  assert.deepEqual(at.all(priv), [row(1)]);
  const memory = at.make({ file: path.join(blocked, 'catalog.db'), tempDir: path.join(blocked, 'temp'), seeds: [() => [row(1), row(2)]] });
  assert.equal(memory.kind, 'memory');
  assert.equal(memory.count(), 2);
  memory.save({ put: [row(3)] });
  assert.equal(memory.count(), 3);
  assert.equal(memory.copy(), false);
});

test('other transcripts, or another program, have another file', () => {
  const [a, b] = ['one', 'two'].map((name) => catalogFile('C:/cache', path.join(realTmpDir(), name)));
  assert.notEqual(a, b);
  assert.match(path.basename(a), /^catalog-1-[0-9a-f]{8}\.db$/);
  assert.match(path.basename(catalogFile('C:/cache', realTmpDir(), 'phone')), /^catalog-1-[0-9a-f]{8}-phone\.db$/);
});

test('a program on a file of its own takes the real one when it is free, and gives the other up', (t) => {
  const at = setup(t);
  const lines = [];
  const first = at.make({ seeds: [() => [row(1)]] });
  const second = at.make({ log: (line) => lines.push(line) });
  second.save({ put: [row(2)] });
  const { file, name } = second;
  assert.equal(second.kind, 'private');
  assert.equal(second.comeBack(), false, 'still held');
  first.save({ put: [row(3)] });
  first.close();
  assert.equal(second.comeBack(), true);
  assert.deepEqual([second.kind, [...second.rows()].map((item) => item.sessionId).sort(), second.name !== name, fs.existsSync(file)],
    ['own', [row(1).sessionId, row(3).sessionId].sort(), true, false]);
  assert.match(lines.at(-1), /free again/);
  assert.equal(second.comeBack(), false, 'nothing more to do');
  assert.equal(at.make().kind, 'private', 'it is its owner now');
});

test('a reader that finds the file of a running Harbor damaged leaves it where it is', (t) => {
  const at = setup(t);
  const owner = at.make({ seeds: [() => [row(1)]] });
  const guest = at.make({ guestOf: [owner.file] });
  assert.equal(guest.kind, 'guest');
  guest.repair();
  assert.equal(guest.kind, 'private');
  assert.equal(owner.count(), 1);
  assert.deepEqual(fs.readdirSync(path.dirname(owner.file)).filter((name) => name.endsWith('.damaged')), []);
});

test('a lock file with something in it locks nothing: a reader goes on, and an owner makes it anew', (t) => {
  const at = setup(t);
  at.make().close();
  fs.writeFileSync(`${at.file}.owner`, 'not a database, and long enough to be seen as one'.repeat(20));
  const reader = at.make({ file: path.join(at.dir, 'another.db'), guestOf: [at.file] });
  assert.equal(reader.kind, 'own', 'nobody has that file open');
  const store = at.make();
  assert.equal(store.kind, 'own');
  assert.equal(at.make().kind, 'private', 'and it locks again');
});

test('a file whose own name cannot be read is damaged, and yesterday\'s copy takes its place', (t) => {
  const at = setup(t);
  const store = at.make();
  store.save({ put: [row(1)] });
  store.copy();
  store.close();
  const db = new DatabaseSync(at.file);
  db.exec("UPDATE meta SET value='{half' WHERE key='name'");
  db.close();
  const again = at.make();
  assert.deepEqual([again.kind, again.count(), typeof again.name], ['own', 1, 'string']);
  assert.match(at.lines.join('\n'), /damaged/);
});

test('a name that would not be read just now is no damage', (t) => {
  const at = setup(t);
  at.make().close();
  let refuse = true;
  class Refusing extends DatabaseSync {
    prepare(sql) {
      if (refuse && !this.readOnlyFor && sql.includes('FROM meta')) { refuse = false; throw Object.assign(new Error('disk I/O error'), { errcode: 10 }); }
      return super.prepare(sql);
    }
  }
  assert.equal(at.make({ DatabaseSync: Refusing }).kind, 'private');
  assert.deepEqual(fs.readdirSync(at.dir).filter((name) => name.endsWith('.damaged')), []);
});
