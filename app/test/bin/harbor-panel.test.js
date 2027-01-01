'use strict';

// bin/harbor-panel, the store it writes and the diff reader the panel draws from.
// Every case runs against its own folder, never the real ~/.harbor/panel.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { realTmpDir } = require('../support/real-tmpdir.js');
const store = require('../../src/shared/panel-store.cjs');
const { patchFiles } = require('../../src/main/providers/patch-files.js');

const CLI = path.join(__dirname, '..', '..', '..', 'bin', 'harbor-panel');
const SESSION = '0a0a0a0a-1111-4222-8333-444444444444';

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-panel-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const panel = path.join(dir, 'panel');
  const run = (args, { env = {}, cwd = work } = {}) => {
    const clean = { ...process.env, HARBOR_PANEL_DIR: panel, CLAUDE_CODE_SESSION_ID: SESSION, ...env };
    delete clean.CODEX_THREAD_ID;
    if (env.CODEX_THREAD_ID) clean.CODEX_THREAD_ID = env.CODEX_THREAD_ID;
    const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: clean, cwd, windowsHide: true });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  const json = (args, options) => {
    const result = run(['--json', ...args], options);
    assert.equal(result.code, 0, result.err);
    return JSON.parse(result.out);
  };
  const git = (...args) => execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', windowsHide: true });
  const write = (name, text) => { const file = path.join(work, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
  return { work, panel, run, json, git, write };
}

test('a shown file is one item, and showing it again moves it to the end', async (t) => {
  const { panel, json, write } = sandbox(t);
  const page = write('two words.html', '<p>one</p>');
  write('b.md', '# b');
  const first = json(['show', 'two words.html', '--title', 'The  comparison']).item;
  assert.equal(first.title, 'The comparison');
  assert.equal(first.path, page);
  json(['show', 'b.md']);
  const again = json(['show', page]).item;
  assert.equal(again.id, first.id);
  assert.equal(again.title, 'The comparison', 'a title stays until another is given');
  assert.deepEqual((await store.readItems(panel, SESSION)).map((item) => item.title), ['b.md', 'The comparison']);
  assert.deepEqual(json(['remove', first.id]).removed, [first.id]);
  assert.equal(json(['list']).items.length, 1);
});

test('a running site is shown by its address, once', async (t) => {
  const { panel, json, run } = sandbox(t);
  const first = json(['show', 'http://localhost:5173/', '--title', 'The new form']).item;
  assert.deepEqual([first.kind, first.path, first.title], ['url', 'http://localhost:5173/', 'The new form']);
  assert.equal(json(['show', 'http://localhost:5173']).item.id, first.id);
  assert.equal(json(['show', 'https://example.com/a']).item.title, 'example.com');
  for (const wrong of ['file:///C:/x.html', 'https://name:word@example.com/', 'harbor-artifact://local/C:/x', 'javascript://x']) {
    const result = run(['show', wrong]);
    assert.equal(result.code, 1);
    assert.match(result.err, /starts with http/);
  }
  assert.deepEqual((await store.readItems(panel, SESSION)).map((item) => item.path), ['http://localhost:5173/', 'https://example.com/a']);
});

test('a diff holds what changed and the files git does not know yet', async (t) => {
  const { panel, work, json, run, git, write } = sandbox(t);
  git('init', '-q');
  write('a.txt', 'one\ntwo\nthree\n');
  write('keep.txt', 'same\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  assert.match(run(['diff']).err, /nothing changed/);
  write('a.txt', 'one\n2\nthree\n');
  write('sub/new.txt', 'fresh\n');
  const { item } = json(['diff', '--title', 'My change']);
  assert.equal(item.kind, 'diff');
  const read = patchFiles(fs.readFileSync(store.diffFile(panel, SESSION, item.id), 'utf8'), { root: item.path });
  assert.deepEqual(read.files.map((file) => [path.relative(work, file.path).replaceAll('\\', '/'), file.status, file.added, file.removed]), [['a.txt', 'edited', 1, 1], ['sub/new.txt', 'new', 1, 0]]);
  assert.deepEqual(read.files[0].hunks[0].lines.find((line) => line.t === 'add'), { t: 'add', old: null, new: 2, s: '2' });
  // Only the named file, and only from the folder it is named in.
  const one = json(['diff', '--', 'new.txt'], { cwd: path.join(work, 'sub') }).item;
  assert.deepEqual(patchFiles(fs.readFileSync(store.diffFile(panel, SESSION, one.id), 'utf8')).files.map((file) => file.path), ['sub/new.txt']);
  // A diff taken out leaves nothing behind.
  json(['remove', '--all']);
  assert.deepEqual(fs.readdirSync(path.join(panel, SESSION)), []);
});

test('it says why it refuses, and changes nothing', async (t) => {
  const { panel, run, write } = sandbox(t);
  write('a.md', 'a');
  const refused = (args, words, options) => { const result = run(args, options); assert.equal(result.code, 1); assert.match(result.err, words); };
  refused(['show', 'gone.md'], /there is no file/);
  refused(['show', '.'], /is a folder/);
  refused(['show'], /takes one file or web address/);
  refused(['diff'], /not a git folder/);
  refused(['remove', 'ffffffff'], /not in the side panel/);
  refused(['remove'], /name the items/);
  refused(['open'], /no command "open"/);
  refused(['show', 'a.md'], /no session/, { env: { CLAUDE_CODE_SESSION_ID: '' } });
  refused(['show', 'a.md', '--session', '../../x'], /no session/);
  assert.equal(fs.existsSync(panel), false);
  assert.equal(run(['show', 'a.md'], { env: { CLAUDE_CODE_SESSION_ID: '', CODEX_THREAD_ID: SESSION } }).code, 0, 'a Codex session is one too');
});

test('sessions that write at the same moment lose nothing, and the list stays bounded', async (t) => {
  const { panel } = sandbox(t);
  await Promise.all(Array.from({ length: 30 }, (_, i) => store.addFile(panel, SESSION, { path: `C:/x/${i}.md` })));
  assert.equal((await store.readItems(panel, SESSION)).length, 30);
  const old = await store.addDiff(panel, SESSION, { text: 'x', root: 'C:/x' });
  for (let i = 0; i < store.MAX_ITEMS; i += 1) await store.addFile(panel, SESSION, { path: `C:/y/${i}.md` });
  assert.equal((await store.readItems(panel, SESSION)).length, store.MAX_ITEMS);
  assert.equal(fs.existsSync(store.diffFile(panel, SESSION, old.id)), false, 'a diff that fell off the list is deleted');
  await assert.rejects(store.addDiff(panel, SESSION, { text: 'x'.repeat(store.MAX_DIFF_BYTES + 1), root: 'C:/x' }), /takes up to 4 MB/);
});

test('a damaged list is set aside, never written over, and an item of a later version stays', async (t) => {
  const { panel } = sandbox(t);
  const file = store.itemsFile(panel, SESSION);
  fs.mkdirSync(panel, { recursive: true });
  fs.writeFileSync(file, '{ broken');
  assert.deepEqual(await store.readItems(panel, SESSION), []);
  await store.addFile(panel, SESSION, { path: 'C:/x/a.md' });
  assert.equal((await store.readItems(panel, SESSION)).length, 1);
  const aside = fs.readdirSync(panel).filter((name) => name.endsWith('.damaged'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(panel, aside[0]), 'utf8'), '{ broken');
  assert.equal(store.sessionOfFile(aside[0]), null, 'the copy is nobody\'s list');
  const later = { id: 'zz', kind: 'board', extra: 7 };
  fs.writeFileSync(file, JSON.stringify({ version: 2, items: [later] }));
  await store.addFile(panel, SESSION, { path: 'C:/x/b.md' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).items[0], later);
  assert.deepEqual((await store.readItems(panel, SESSION)).map((item) => item.path), [path.resolve('C:/x/b.md')]);
  fs.rmSync(file);
  fs.mkdirSync(file);
  await assert.rejects(store.addFile(panel, SESSION, { path: 'C:/x/c.md' }), 'a list that cannot be read stops the change');
});

test('a patch is read by its counts, so a removed "-- x" line is never a file name', () => {
  const text = ['diff --git a/q.sql b/q.sql', '--- a/q.sql', '+++ b/q.sql', '@@ -1,3 +1,2 @@', ' select 1', '--- old note', '-+++ x', '+-- new', 'diff --git a/old.txt b/new.txt', 'similarity index 100%', 'rename from old.txt', 'rename to new.txt', 'diff --git a/p.png b/p.png', 'new file mode 100644', 'Binary files /dev/null and b/p.png differ', ''].join('\n');
  const { files } = patchFiles(text);
  assert.deepEqual(files.map((file) => [file.path, file.status, file.added, file.removed, file.from]), [['q.sql', 'edited', 1, 2, null], ['new.txt', 'edited', 0, 0, 'old.txt'], ['p.png', 'new', 0, 0, null]]);
  assert.match(files[2].note, /not a text file/);
});

test('Gemini tools use the verified current conversation for the panel and return address', t => {
  const { work, run, json, write } = sandbox(t);
  const { senderSession } = require('../../../bin/harbor-msg');
  const launchId = '11111111-2222-4333-8444-555555555555';
  const env = { CLAUDE_CODE_SESSION_ID: '', HARBOR_GEMINI_LAUNCH_ID: launchId, HARBOR_CONTEXT_DIR: work, HARBOR_GEMINI_HOME: work };
  const bind = (home) => write('gemini-launch-' + launchId + '.json', JSON.stringify({ launchId, home, conversation_id: SESSION }));
  bind(work);
  assert.equal(senderSession(null, env), SESSION);
  json(['show', write('test.html', 'hello')], { env });
  assert.equal(json(['list', '--session', SESSION]).items.length, 1);
  bind(path.dirname(work));
  assert.equal(senderSession(null, env), null);
  assert.equal(run(['list'], { env }).code, 1);
});
