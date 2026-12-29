'use strict';

// The command line's list (history-index.js): it reads the file of a running Harbor and
// leaves it alone; with none running it looks at everything itself, saves, and lets go.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { catalogFile, openCatalog } = require('../../src/main/providers/catalog-store.js');
const { createHistoryCatalog } = require('../../src/main/providers/history-catalog.js');
const { createHistoryIndex } = require('../../src/main/providers/history-index.js');

const uuid = (n) => `${String(n).padStart(8, '0')}-1111-4222-8333-444444444444`;

function setup(t) {
  const home = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-command-list-'));
  const ends = [];
  t.after(() => { for (const end of ends) end(); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const options = { home, projectsDir: path.join(home, '.claude', 'projects'), cacheDir: path.join(home, '.cache'), profiles: [], tempDir: path.join(home, 'temp') };
  const say = (n, text, { cwd = 'C:\\dev\\thing', at = new Date() } = {}) => {
    const file = path.join(options.projectsDir, cwd.replace(/[^a-z0-9]/gi, '-'), `${uuid(n)}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ type: 'user', timestamp: at.toISOString(), cwd, message: { role: 'user', content: text } })}\n`);
    return file;
  };
  const harbor = (program) => {
    const catalog = createHistoryCatalog({ ...options, program });
    while (catalog.work(1000)) { /* on */ }
    ends.push(() => catalog.close());
    return catalog;
  };
  const list = createHistoryIndex(options);
  const ids = (...args) => list.run(['emit', '--all', ...args]).split('\n').filter(Boolean).map((line) => Number(line.slice(0, 8)));
  return { options, say, harbor, list, ids, file: (program = null) => catalogFile(options.cacheDir, options.projectsDir, program) };
}

test('with no Harbor running it looks at every file, saves what it read, and lets go', (t) => {
  const at = setup(t);
  at.say(1, 'first', { at: new Date('2026-12-01T10:00:00Z') });
  at.say(2, 'second', { at: new Date('2026-12-02T10:00:00Z') });
  assert.deepEqual(at.ids(), [2, 1], 'newest first');
  assert.equal(fs.existsSync(`${at.file()}-wal`), false);
  at.say(3, 'third');
  assert.deepEqual(at.ids(), [3, 2, 1]);
  const store = openCatalog({ file: at.file(), log: assert.fail });
  assert.deepEqual([store.kind, store.count()], ['own', 3]);
  store.close();
});

test('while Harbor runs its file is read and nothing else; a session begun just now is found by its name', (t) => {
  const at = setup(t);
  at.say(1, 'first');
  const harbor = at.harbor(null);
  at.say(2, 'begun this second');
  assert.deepEqual(at.ids(), [1], 'Harbor hears of it by itself');
  assert.equal(JSON.parse(at.list.run(['meta', uuid(2)])).firstPrompt, 'begun this second');
  assert.throws(() => at.list.run(['meta', uuid(9)]), /not found/);
  assert.equal(harbor.store.count(), 1);
  assert.equal(harbor.store.kind, 'own');
  assert.equal(fs.existsSync(at.options.tempDir), false, 'no copy either');
  assert.match(at.list.run(['preview', uuid(1)]), /first prompt:\n {2}first/);
});

test('with only the phone server running, its file is the one that is up to date', (t) => {
  const at = setup(t);
  at.say(1, 'first', { at: new Date('2026-12-01T10:00:00Z') });
  assert.deepEqual(at.ids(), [1], 'the desktop\'s file, from an earlier day');
  at.say(2, 'second');
  at.harbor('phone');
  assert.deepEqual(at.ids(), [2, 1]);
  const store = openCatalog({ file: at.file(), log: assert.fail });
  assert.equal(store.count(), 1, 'and the desktop\'s was left as it was');
  store.close();
});

test('the filters and the tree print what they always did', (t) => {
  const at = setup(t);
  at.say(1, 'an old one', { at: new Date(Date.now() - 20 * 86_400_000) });
  at.say(2, 'a new one\twith a tab');
  at.say(3, 'elsewhere', { cwd: 'C:\\dev\\other' });
  assert.deepEqual(at.ids('--since', '7d').sort(), [2, 3]);
  assert.deepEqual(at.ids('--project', 'OTHER'), [3]);
  assert.throws(() => at.ids('--since', 'soon'), /bad --since value: 'soon'/);
  assert.throws(() => at.ids('--since'), /requires a value/);
  assert.match(at.list.run(['emit']), new RegExp(`^${uuid(2)}\t\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d\t.{26}\ta new one with a tab$`, 'm'));
  const closed = at.list.run(['tree', '--all'], {});
  const label = closed.match(/^P:(.*thing)\t▸ .* 2 sessions/m)[1];
  assert.match(at.list.run(['tree'], { HIST_EXPANDED: label }), new RegExp(`▾ .*\nS:${uuid(2)}\t.*a new one with a tab\nS:${uuid(1)}\t.*an old one\n`));
  assert.match(closed, /F:-\t\+ {2}new session in any folder\.\.\.\n$/);
});

test('a command prints its answer and nothing else', (t) => {
  const at = setup(t);
  at.say(1, 'first');
  const program = `process.stdout.write(require(${JSON.stringify(require.resolve('../../src/main/providers/history-index.js'))}).createHistoryIndex(${JSON.stringify(at.options)}).run(['emit', '--all']))`;
  const ran = spawnSync(process.execPath, ['-e', program], { encoding: 'utf8', windowsHide: true });
  assert.deepEqual([ran.status, ran.stderr, ran.stdout.split('\t')[0]], [0, '', uuid(1)]);
});

test('if it makes the file, the other providers\' saved sessions are in it for Harbor\'s next start', (t) => {
  const at = setup(t);
  at.say(1, 'first');
  const log = path.join(at.options.home, '.codex', 'sessions', '2026', '12', '26', `rollout-2026-12-26T10-00-00-${uuid(7)}.jsonl`);
  fs.mkdirSync(at.options.cacheDir, { recursive: true });
  fs.writeFileSync(path.join(at.options.cacheDir, 'provider-row-facts.json'), JSON.stringify({ format: 'x', files: { [log]: { size: 5, mtimeMs: 6, facts: { cwd: 'C:\\dev\\thing', firstUser: 'a run' } } } }));
  assert.deepEqual(at.ids(), [1]);
  const store = openCatalog({ file: at.file(), log: assert.fail });
  assert.deepEqual([...store.otherRows()].map((row) => row.sessionId), [uuid(7)]);
  store.close();
});

test('one session asked for by its id is where its file is now, also beside a running Harbor', (t) => {
  const at = setup(t);
  const file = at.say(1, 'first');
  assert.deepEqual(at.ids(), [1]);
  const moved = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); return to; };
  const second = moved(file, path.join(at.options.projectsDir, 'elsewhere', path.basename(file)));
  assert.equal(JSON.parse(at.list.run(['meta', uuid(1)])).path, second);
  const harbor = at.harbor(null);
  const third = moved(second, path.join(at.options.projectsDir, 'and-again', path.basename(file)));
  assert.equal(JSON.parse(at.list.run(['meta', uuid(1)])).path, third);
  assert.equal(harbor.store.byPath(second).path, second, 'the running one finds out by itself');
});
test('a command reading only the resting phone catalog sees unreported changes without writing it', t => {
  const at = setup(t);
  const old = at.say(1, 'before');
  const phone = at.harbor('phone');
  fs.unlinkSync(old);
  at.say(2, 'during');
  assert.deepEqual(at.ids(), [2]);
  assert.ok(phone.store.byPath(old), 'the guest did not change the phone catalog');
});
