'use strict';

// Claude's sessions out of the catalog (history-catalog.js): the same answers as the list
// it replaces, only what changed after the first one, and the contract for main's rows:
// nothing missed, nothing dropped because a file would not answer or a save did not land.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { openCatalog } = require('../../src/main/providers/catalog-store.js');
const { createHistoryCatalog } = require('../../src/main/providers/history-catalog.js');
const { parseEmitTsv } = require('../../src/main/providers/history.js');
const { parseTranscript } = require('../../src/main/providers/claude-transcript.js');

const uuid = (n) => `${String(n).padStart(8, '0')}-1111-4222-8333-444444444444`;
const said = (text, at = '2026-12-26T10:00:00.000Z') => `${JSON.stringify({ type: 'user', timestamp: at, cwd: 'C:\\dev\\thing', entrypoint: 'cli', message: { role: 'user', content: text } })}\n`;

function setup(t) {
  const home = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-history-catalog-'));
  const open = [];
  t.after(() => { for (const one of open) one.close(); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const projectsDir = path.join(home, '.claude', 'projects');
  const cacheDir = path.join(home, '.cache', 'harbor');
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const refusing = new Set();
  const refuse = (name) => (target, ...rest) => { if (refusing.has(String(target))) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs[name](target, ...rest); };
  const lines = [];
  const options = { home, projectsDir, cacheDir, profiles: [], tempDir: path.join(home, 'temp'), refreshFloorMs: 0, log: (line) => lines.push(line), fs: { ...fs, statSync: refuse('statSync'), readdirSync: refuse('readdirSync'), readFileSync: refuse('readFileSync') } };
  const at = {
    home, projectsDir, cacheDir, refusing, lines,
    file: (n, folder = 'p1') => path.join(projectsDir, folder, `${uuid(n)}.jsonl`),
    write(n, text, folder = 'p1', when = null) { const file = at.file(n, folder); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); if (when) fs.utimesSync(file, when, when); return file; },
    titles: (titles) => fs.writeFileSync(path.join(cacheDir, 'session-titles.json'), JSON.stringify({ titles })),
    make(more) { const made = createHistoryCatalog({ ...options, ...more }); open.push(made); return made; },
    // What reading everything for the first time gives.
    fresh() { const first = createHistoryCatalog({ ...options, cacheDir: path.join(home, `fresh-${Math.random()}`), titlesFile: path.join(cacheDir, 'session-titles.json') }); settle(first); const lines = plain(first.changes()); first.close(); return lines; },
  };
  return at;
}
const settle = (catalog) => { for (let i = 0; catalog.work(1000); i += 1) assert.ok(i < 50, 'it comes to an end'); };
const plain = (answer) => answer.changed.map((line) => line.slice(0, line.lastIndexOf('\t'))).sort();
const idsOf = (answer) => answer.changed.map((line) => Number(line.slice(0, 8))).sort((a, b) => a - b);
const statesOf = (answer) => Object.fromEntries(Object.entries(answer).map(([id, { state }]) => [Number(id.slice(0, 8)), state]));
const titleOf = (answer) => answer.changed[0].split('\t')[3];

test('it gives every session once, then only what changed', (t) => {
  const at = setup(t);
  at.write(1, said('fix the ä thing\nplease\twith a tab') + said('and more', '2026-12-26T11:00:00.000Z'));
  at.write(2, said('second') + `${JSON.stringify({ type: 'custom-title', customTitle: 'My \\ name' })}\n`, 'p2');
  at.write(3, '');
  at.write(4, said(`fourth ${'😀 long '.repeat(200)}`));
  at.titles({ [uuid(1)]: 'A made up name', [uuid(2)]: 'never over a name somebody gave' });
  fs.writeFileSync(path.join(at.projectsDir, 'p1', 'notes.txt'), 'not a transcript');
  const catalog = at.make();
  const before = catalog.changes();
  assert.deepEqual([before.full, before.complete, before.changed], [true, false, []]);
  settle(catalog);
  const first = catalog.changes(before.cursor);
  assert.deepEqual([first.full, first.complete], [false, true]);
  assert.deepEqual(plain(first), at.fresh());
  assert.equal(plain(first).length, 4);
  const [one] = first.changed.filter((line) => line.startsWith(uuid(1)));
  assert.deepEqual(one.split('\t').slice(2, 11), ['thing', 'A made up name', 'fix the ä thing please with a tab', 'C:\\\\dev\\\\thing', at.file(1).replaceAll('\\', '\\\\'), 'cli', '2026-12-26T10:00:00.000Z', String(fs.statSync(at.file(1)).mtimeMs), '1']);
  assert.equal(titleOf({ changed: first.changed.filter((line) => line.startsWith(uuid(2))) }), 'My \\\\ name');
  assert.equal([...first.changed.find((line) => line.startsWith(uuid(4))).split('\t')[4]].length, 300, 'main gets of a prompt what the lists show');
  assert.ok(catalog.meta(uuid(4)).firstPrompt.length > 300);
  fs.appendFileSync(at.file(4), said('later', '2026-12-26T12:00:00.000Z'));
  fs.rmSync(at.file(3));
  catalog.noteChanged([`p1/${uuid(4)}.jsonl`, `p1\\${uuid(3)}.jsonl`, `p1/${uuid(4)}/subagents/agent-1.jsonl`]);
  settle(catalog);
  const next = catalog.changes(first.cursor);
  assert.deepEqual([next.full, idsOf(next), next.gone], [false, [4], [uuid(3)]]);
  const all = catalog.changes();
  assert.deepEqual([all.full, plain(all)], [true, at.fresh()]);
});

test('after a restart it answers before it has looked at one file', (t) => {
  const at = setup(t);
  for (let n = 1; n <= 5; n += 1) at.write(n, said(`prompt ${n}`));
  const one = at.make();
  settle(one);
  const lines = plain(one.changes());
  one.close();
  const opened = [];
  const watching = { ...fs, statSync: (...args) => { opened.push(args[0]); return fs.statSync(...args); } };
  const two = at.make({ fs: watching });
  const answer = two.changes();
  assert.deepEqual([plain(answer), answer.complete], [lines, false]);
  assert.equal(opened.filter((name) => String(name).endsWith('.jsonl')).length, 0);
  settle(two);
  const later = two.changes(answer.cursor);
  assert.deepEqual([later.changed, later.gone, later.complete], [[], [], true]);
});

test('whoever missed an answer gets everything', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  at.write(2, said('two'));
  const catalog = at.make();
  settle(catalog);
  const first = catalog.changes();
  fs.appendFileSync(at.file(1), said('more'));
  catalog.noteChanged([`p1/${uuid(1)}.jsonl`]);
  settle(catalog);
  assert.deepEqual(idsOf(catalog.changes(first.cursor)), [1]);
  assert.deepEqual(idsOf(catalog.changes(first.cursor)), [1, 2], 'the second answer was lost on the way');
  const { cursor } = catalog.changes();
  catalog.close();
  const again = at.make().changes(cursor);
  assert.deepEqual([again.full, idsOf(again)], [true, [1, 2]], 'and so does one of another thread');
});

test('a file or folder that would not answer keeps its sessions; one that is gone does not', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  at.write(2, said('two'), 'p2');
  at.write(3, said('three'), 'p3');
  const catalog = at.make();
  settle(catalog);
  const { cursor } = catalog.changes();
  at.refusing.add(at.file(1)).add(path.join(at.projectsDir, 'p2'));
  fs.rmSync(path.join(at.projectsDir, 'p3'), { recursive: true });
  catalog.noteChanged([null]);
  settle(catalog);
  const next = catalog.changes(cursor);
  assert.deepEqual([idsOf(next), next.gone, next.complete], [[1], [uuid(3)], true]);
  assert.deepEqual(parseEmitTsv(next.changed[0]).map(({ title, unread }) => [title, unread]), [['one', true]], 'the same row, and that its file does not answer');
  assert.deepEqual(statesOf(catalog.look([uuid(1)])), { 1: 'unknown' });
  at.refusing.add(at.projectsDir);
  catalog.noteChanged([null]);
  settle(catalog);
  const all = catalog.changes();
  assert.deepEqual(idsOf(all), [1, 2], 'not even when the whole folder is held');
  at.refusing.clear();
  assert.deepEqual(statesOf(catalog.look([uuid(1)])), { 1: 'known' });
  assert.deepEqual(parseEmitTsv(catalog.changes(all.cursor).changed[0])[0].unread, undefined, 'and that it does again');
});

test('what would not answer is asked again by itself', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-26T12:00:00Z') });
  const at = setup(t);
  at.write(1, said('one'));
  at.refusing.add(at.file(1));
  let woken = 0;
  const catalog = at.make({ onWork: () => { woken += 1; } });
  settle(catalog);
  assert.deepEqual(idsOf(catalog.changes()), []);
  t.mock.timers.tick(5000);
  assert.equal(woken, 1);
  settle(catalog);
  t.mock.timers.tick(9999);
  assert.equal(woken, 1, 'later each time');
  at.refusing.clear();
  t.mock.timers.tick(1);
  assert.equal(woken, 2);
  settle(catalog);
  assert.deepEqual(idsOf(catalog.changes()), [1]);
  t.mock.timers.tick(3_600_000);
  assert.equal(woken, 2, 'and then no more');
});

test('a session somebody holds is looked at first, and a new conversation is not "unknown"', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  const before = at.make();
  settle(before);
  before.close();
  fs.appendFileSync(at.file(1), said('written while Harbor was closed', '2026-12-26T15:00:00.000Z'));
  const catalog = at.make();
  assert.deepEqual(statesOf(catalog.look([uuid(9)], {}, { far: false })), { 9: 'unknown' }, 'not looked for everywhere while Harbor opens');
  const looked = catalog.look([uuid(1), uuid(9), 'pane:p1']);
  assert.deepEqual(statesOf({ [uuid(1)]: looked[uuid(1)], [uuid(9)]: looked[uuid(9)] }), { 1: 'known', 9: 'absent' }, 'every folder was asked for the one nobody knows');
  assert.equal(looked['pane:p1'].state, 'absent');
  assert.match(looked[uuid(1)].line, new RegExp(`${Date.parse('2026-12-26T15:00:00.000Z')}$`), 'with the row as it is now');
  assert.equal(new Date(catalog.changes().changed[0].split('\t').at(-1) * 1).toISOString(), '2026-12-26T15:00:00.000Z');
  at.write(8, said('begun while Harbor was closed'), 'C--dev-a-thing');
  assert.deepEqual(statesOf(catalog.look([uuid(8)], { [uuid(8)]: 'C:\\dev\\a thing' })), { 8: 'known' }, 'found in the folder its pane names');
  at.write(7, said('begun by hand somewhere else'), 'C--dev-other');
  assert.deepEqual(statesOf(catalog.look([uuid(7)], { [uuid(7)]: 'C:\\dev\\a thing' })), { 7: 'known' }, 'and in any other');
  fs.rmSync(at.file(1));
  assert.deepEqual(statesOf(catalog.look([uuid(1)])), { 1: 'absent' });
  at.refusing.add(path.join(at.projectsDir, 'p1', `${uuid(9)}.jsonl`));
  assert.deepEqual(statesOf(catalog.look([uuid(9)])), { 9: 'unknown' }, 'one folder would not say');
});

test('of two files of one session the newest counts, and the other when that one goes', (t) => {
  const at = setup(t);
  at.write(1, said('old place'), 'p1', new Date('2026-12-01'));
  at.write(1, said('new place'), 'p2', new Date('2026-12-02'));
  const catalog = at.make();
  settle(catalog);
  const first = catalog.changes();
  assert.deepEqual([first.changed.length, first.changed[0].split('\t')[4]], [1, 'new place']);
  fs.rmSync(at.file(1, 'p2'));
  catalog.noteChanged([`p2/${uuid(1)}.jsonl`]);
  settle(catalog);
  const next = catalog.changes(first.cursor);
  assert.deepEqual([next.changed[0].split('\t')[4], next.gone], ['old place', []]);
});

test('a generated name reaches its own session only, and goes when it is taken back', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  at.write(2, said('two'));
  const catalog = at.make();
  settle(catalog);
  const first = catalog.changes();
  at.titles({ [uuid(1)]: 'The first' });
  const named = catalog.changes(first.cursor);
  assert.deepEqual([idsOf(named), titleOf(named)], [[1], 'The first']);
  assert.equal(catalog.meta(uuid(1)).title, 'The first');
  fs.writeFileSync(path.join(at.cacheDir, 'session-titles.json'), '{ half');
  assert.equal(titleOf(catalog.changes(named.cursor)), 'one');
});

test('rows that could not be saved are shown all the same, and saved later', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  let fail = null;
  let clock = Date.now();
  const catalog = at.make({ now: () => clock, openCatalog: (options) => {
    const store = openCatalog(options);
    const { save } = store;
    store.save = (what) => { if (fail) throw Object.assign(new Error('no room'), { fault: fail }); return save(what); };
    return store;
  } });
  settle(catalog);
  const first = catalog.changes();
  fail = 'full';
  fs.appendFileSync(at.file(1), said('more', '2026-12-26T18:00:00.000Z'));
  at.write(2, said('two'));
  catalog.noteChanged([`p1/${uuid(1)}.jsonl`, `p1/${uuid(2)}.jsonl`]);
  settle(catalog);
  const next = catalog.changes(first.cursor);
  assert.deepEqual(idsOf(next), [1, 2]);
  assert.deepEqual(plain(catalog.changes()), at.fresh(), 'everything, too');
  assert.equal(catalog.meta(uuid(2)).firstPrompt, 'two');
  assert.equal(at.lines.filter((line) => /could not save \(full: no room\)/.test(line)).length, 1, 'said once');
  fs.appendFileSync(at.file(1), `${JSON.stringify({ type: 'custom-title', customTitle: 'named meanwhile' })}\n`);
  fs.rmSync(at.file(2));
  at.write(3, said('three'), 'p3');
  fs.mkdirSync(path.join(at.projectsDir, 'p4'));
  at.write(4, said('four'), 'p4');
  catalog.noteChanged(['p1', 'p3', 'p4']);
  settle(catalog);
  assert.deepEqual(idsOf(catalog.changes()), [1, 3, 4], 'one that went before it was saved is gone');
  assert.deepEqual(catalog.titleCandidateIds().map((id) => Number(id.slice(0, 8))).sort(), [3, 4], 'names are chosen from what is known, not from what is saved');
  fs.rmSync(path.join(at.projectsDir, 'p4'), { recursive: true });
  catalog.noteChanged([null]);
  settle(catalog);
  assert.deepEqual(idsOf(catalog.changes()), [1, 3]);
  fail = null;
  catalog.noteChanged(['p1']);
  settle(catalog);
  assert.equal(catalog.store.count(), 1, 'not tried again at every step');
  clock += 5000;
  settle(catalog);
  catalog.look([uuid(1)]);
  assert.equal(catalog.store.count(), 2);
});

test('a file found damaged while running: another name, everything again, nothing lost', (t) => {
  const at = setup(t);
  for (let n = 1; n <= 3; n += 1) at.write(n, said(`prompt ${n}`));
  let hurt = false;
  const catalog = at.make({ openCatalog: (options) => {
    const store = openCatalog(options);
    const { save } = store;
    store.save = (what) => { if (hurt) { hurt = false; throw Object.assign(new Error('malformed'), { fault: 'damaged' }); } return save(what); };
    return store;
  } });
  settle(catalog);
  const first = catalog.changes();
  hurt = true;
  fs.appendFileSync(at.file(2), said('more'));
  catalog.noteChanged([`p1/${uuid(2)}.jsonl`]);
  settle(catalog);
  const next = catalog.changes(first.cursor);
  assert.deepEqual([next.full, next.complete], [true, true]);
  assert.deepEqual(plain(next), at.fresh());
  assert.equal(fs.readdirSync(at.cacheDir).filter((name) => name.endsWith('.damaged')).length, 1);
});

test('the list of the version before fills it; its generated names are not taken for the file\'s own', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  at.write(2, said('two'));
  at.titles({ [uuid(1)]: 'A made up name' });
  const entry = (n, more) => { const file = at.file(n); const stat = fs.statSync(file); return [file, { ...parseTranscript(file), id: uuid(n), mt: stat.mtimeMs / 1000, sz: stat.size, ...more }]; };
  fs.writeFileSync(path.join(at.cacheDir, 'index.json'), JSON.stringify({ v: 2, files: { ...Object.fromEntries([
    entry(1, { title: 'A made up name' }), // it saved the generated names with the rest
    entry(2, { entrypoint: undefined }), // and had not finished every entry
  ]), [path.join(at.projectsDir, 'p1', 'broken.jsonl')]: { id: null } } }));
  const catalog = at.make();
  assert.deepEqual(idsOf(catalog.changes()), [1, 2], 'known before one file is read');
  settle(catalog);
  assert.equal(catalog.store.bySession(uuid(2))[0].entrypoint, 'cli', 'an unfinished entry is finished');
  assert.deepEqual(plain(catalog.changes()), at.fresh());
  at.titles({});
  assert.equal(titleOf({ changed: catalog.changes().changed.filter((line) => line.startsWith(uuid(1))) }), 'one');
});

test('no name is paid for before everything was looked at', (t) => {
  const at = setup(t);
  at.write(1, said('please do the first thing'));
  at.write(2, said('please do the second thing', '2026-12-20T10:00:00.000Z'));
  const catalog = at.make();
  assert.deepEqual(catalog.titleCandidateIds(), []);
  settle(catalog);
  assert.deepEqual(catalog.titleCandidateIds(), [uuid(1), uuid(2)]);
  assert.deepEqual(catalog.titleCandidateIds({ cutoff: Date.parse('2026-12-25') }), [uuid(1)]);
  assert.match(catalog.titleContexts([uuid(2), uuid(9)])[0].context, /the second thing/);
});

test('no transcripts folder: an empty list, not an error', (t) => {
  const at = setup(t);
  fs.rmSync(at.projectsDir, { recursive: true });
  const catalog = at.make();
  settle(catalog);
  const answer = catalog.changes();
  assert.deepEqual([answer.changed, answer.complete], [[], true]);
  assert.throws(() => catalog.meta(uuid(1)), /not found/);
  assert.match(catalog.preview(uuid(1)), /not in index yet/);
});

test('transcripts back from a backup are only checked; one replaced by a longer one is, from its start', (t) => {
  const at = setup(t);
  for (let n = 1; n <= 3; n += 1) at.write(n, said(`prompt ${n}`), 'p1', new Date(`2026-12-0${n}`));
  const catalog = at.make();
  settle(catalog);
  const { cursor } = catalog.changes();
  // The same bytes and times under other file numbers.
  const p1 = path.join(at.projectsDir, 'p1');
  const back = path.join(at.home, 'backup');
  fs.cpSync(p1, back, { recursive: true, preserveTimestamps: true });
  fs.rmSync(p1, { recursive: true });
  fs.renameSync(back, p1);
  const longer = path.join(at.home, 'other.jsonl');
  fs.writeFileSync(longer, said('another conversation altogether') + said('x'.repeat(4000)));
  fs.renameSync(longer, at.file(2));
  let opened = 0;
  const { openSync } = fs;
  t.mock.method(fs, 'openSync', (target, ...rest) => { if (String(target).startsWith(p1)) opened += 1; return openSync(target, ...rest); });
  catalog.noteChanged([null]);
  settle(catalog);
  const next = catalog.changes(cursor);
  assert.deepEqual(next.changed.map((line) => line.split('\t')[4]).sort(), ['another conversation altogether', 'prompt 1', 'prompt 3'], 'the others are what they were');
  const one = opened;
  assert.ok(one > 0);
  catalog.noteChanged([null]);
  settle(catalog);
  assert.equal(opened, one, 'nothing was opened that did not change');
});

test('a names file that is held for a moment keeps the names', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  at.titles({ [uuid(1)]: 'The first' });
  const catalog = at.make();
  settle(catalog);
  const { cursor } = catalog.changes();
  at.titles({ [uuid(1)]: 'The first, renamed' });
  const file = path.join(at.cacheDir, 'session-titles.json');
  at.refusing.add(file);
  assert.deepEqual(catalog.changes(cursor).changed, []);
  at.refusing.delete(file);
  assert.equal(titleOf(catalog.changes()), 'The first, renamed');
});

test('one session costs no look at the folders, however often it is asked for', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  let looks = 0;
  const counted = Object.fromEntries(['statSync', 'readdirSync'].map((name) => [name, (...args) => { if (String(args[0]).startsWith(at.projectsDir)) looks += 1; return fs[name](...args); }]));
  const catalog = at.make({ fs: { ...fs, ...counted } });
  settle(catalog);
  looks = 0;
  for (let i = 0; i < 1000; i += 1) catalog.meta(uuid(1));
  assert.throws(() => catalog.meta(uuid(9)), /not found/);
  assert.equal(looks, 0);
});

test('another file of the same size and time under the same name is noticed, also after a restart', (t) => {
  const at = setup(t);
  const when = new Date('2026-12-20T10:00:00Z');
  const typed = said('typed by hand');
  const run = typed.replace('"cli"', '"sdk"');
  assert.equal(run.length, typed.length);
  at.write(1, typed, 'p1', when);
  const before = at.make();
  settle(before);
  before.close();
  const other = path.join(at.home, 'other.jsonl');
  fs.writeFileSync(other, run);
  fs.utimesSync(other, when, when);
  fs.renameSync(other, at.file(1));
  const catalog = at.make();
  assert.equal(catalog.meta(uuid(1)).entrypoint, 'cli');
  settle(catalog);
  assert.equal(catalog.meta(uuid(1)).entrypoint, 'sdk');
});

test('a row out of the old list came without its file\'s identity: the file is read before anybody acts on it', (t) => {
  const at = setup(t);
  at.write(1, said('typed by hand').replace('"cli"', '"sdk"'));
  const stat = fs.statSync(at.file(1));
  fs.writeFileSync(path.join(at.cacheDir, 'index.json'), JSON.stringify({ v: 2, files: {
    [at.file(1)]: { ...parseTranscript(at.file(1)), entrypoint: 'cli', id: uuid(1), mt: stat.mtimeMs / 1000, sz: stat.size },
    [path.join(at.home, 'elsewhere', 'p1', `${uuid(5)}.jsonl`)]: { id: uuid(5), mt: 1, sz: 1, entrypoint: 'cli' },
  } }));
  const catalog = at.make();
  assert.deepEqual(idsOf(catalog.changes()), [1], 'and none of another transcripts folder');
  settle(catalog);
  assert.equal(catalog.meta(uuid(1)).entrypoint, 'cli');
  assert.equal(catalog.look([uuid(1)])[uuid(1)].line.split('\t')[7], 'sdk');
});

test('the list is whole only when the files of folders that went away were asked too', (t) => {
  const at = setup(t);
  for (let n = 1; n <= 3; n += 1) at.write(n, said(`prompt ${n}`), `p${n}`);
  const before = at.make();
  settle(before);
  before.close();
  fs.rmSync(path.join(at.projectsDir, 'p2'), { recursive: true });
  const catalog = at.make();
  while (!catalog.complete) catalog.work(0);
  assert.deepEqual(idsOf(catalog.changes()), [1, 3]);
});

test('one that never answers does not hold up the next one', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-26T12:00:00Z') });
  const at = setup(t);
  at.write(1, said('one'));
  at.write(2, said('two'));
  at.refusing.add(at.file(1));
  const catalog = at.make({ onWork: () => settle(catalog) });
  settle(catalog);
  for (let i = 0; i < 40; i += 1) t.mock.timers.tick(60_000);
  fs.appendFileSync(at.file(2), said('more', '2026-12-26T18:00:00.000Z'));
  at.refusing.add(at.file(2));
  catalog.noteChanged([`p1/${uuid(2)}.jsonl`]);
  settle(catalog);
  at.refusing.delete(at.file(2));
  t.mock.timers.tick(5000);
  assert.equal(new Date(Number(catalog.changes().changed[0].split('\t').at(-1))).toISOString(), '2026-12-26T18:00:00.000Z');
});

test('a database that would not answer for a moment costs nothing that was read', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-26T12:00:00Z') });
  const at = setup(t);
  const busy = new Set();
  const catalog = at.make({ onWork: () => settle(catalog), openCatalog: (options) => {
    const store = openCatalog(options);
    const { stampOf } = store;
    store.stampOf = (file) => { if (busy.delete(file)) throw Object.assign(new Error('database is locked'), { errcode: 5 }); return stampOf(file); };
    return store;
  } });
  settle(catalog);
  const { cursor } = catalog.changes();
  at.write(1, said('one'));
  at.write(2, said('two'));
  busy.add(at.file(2));
  catalog.noteChanged([`p1/${uuid(1)}.jsonl`, `p1/${uuid(2)}.jsonl`]);
  settle(catalog);
  t.mock.timers.tick(5000);
  assert.deepEqual(idsOf(catalog.changes(cursor)), [1, 2]);
});

test('one row that cannot be read is made again from its file', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  at.write(2, said('two'));
  const before = at.make();
  settle(before);
  const { file } = before.store;
  before.close();
  const db = new DatabaseSync(file);
  db.prepare("UPDATE transcript SET facts='{not json' WHERE session_id=?").run(uuid(1));
  db.close();
  const catalog = at.make();
  assert.deepEqual(idsOf(catalog.changes()), [1, 2]);
  settle(catalog);
  assert.deepEqual(plain(catalog.changes()), at.fresh());
  assert.equal(catalog.store.byPath(at.file(1)).reader, '1');
});

test('damage met while reading: it says so and mends itself, with nobody asking', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  let hurt = false;
  let told = 0;
  let woken = 0;
  const catalog = at.make({ onChanged: () => { told += 1; }, onWork: () => { woken += 1; }, openCatalog: (options) => {
    const store = openCatalog(options);
    const { claudeRows } = store;
    store.claudeRows = (...args) => { if (hurt) { hurt = false; throw Object.assign(new Error('malformed'), { errcode: 11 }); } return claudeRows(...args); };
    return store;
  } });
  settle(catalog);
  catalog.store.copy();
  at.write(2, said('two'));
  catalog.noteChanged([`p1/${uuid(2)}.jsonl`]);
  settle(catalog);
  [hurt, told, woken] = [true, 0, 0];
  const answer = catalog.changes();
  assert.deepEqual([idsOf(answer), answer.complete, told > 0, woken > 0], [[1], false, true, true]);
  settle(catalog);
  assert.deepEqual(plain(catalog.changes()), at.fresh());
});

test('the same transcripts folder spelled another way: the same rows, nothing read again', { skip: process.platform !== 'win32' }, (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  at.write(2, said('two'), 'p2');
  const before = at.make();
  settle(before);
  before.close();
  const spelled = at.projectsDir.toUpperCase();
  let opened = 0;
  const { openSync } = fs;
  t.mock.method(fs, 'openSync', (target, ...rest) => { if (String(target).endsWith('.jsonl')) opened += 1; return openSync(target, ...rest); });
  const catalog = at.make({ projectsDir: spelled });
  settle(catalog);
  assert.deepEqual([catalog.store.count(), opened], [2, 0]);
  assert.ok(catalog.meta(uuid(1)).path.startsWith(spelled + path.sep));
});

test('a plan that changed right after it was asked for is told', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-26T12:00:00Z') });
  const at = setup(t);
  const homes = ['a', 'b'].map((id) => ({ id, configHome: path.join(at.home, id) }));
  const ran = (id, ms) => { fs.mkdirSync(path.join(at.home, id), { recursive: true }); fs.appendFileSync(path.join(at.home, id, 'history.jsonl'), `${JSON.stringify({ sessionId: uuid(1), timestamp: ms })}\n`); };
  ran('a', 1000);
  let told = 0;
  const catalog = at.make({ profiles: homes, refreshFloorMs: 10_000, onChanged: () => { told += 1; } });
  assert.equal(catalog.buildHomeMap()[uuid(1)], 'a');
  ran('b', 2000);
  assert.equal(catalog.buildHomeMap()[uuid(1)], 'a');
  t.mock.timers.tick(10_050);
  assert.deepEqual([told, catalog.buildHomeMap()[uuid(1)]], [1, 'b']);
  t.mock.timers.tick(60_000);
  assert.equal(told, 1);
});

// The second review of the code (2026-12-26).
test('a new file that would not answer is not "there is none"', (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  const catalog = at.make();
  settle(catalog);
  at.write(2, said('two'));
  at.refusing.add(at.file(2));
  assert.deepEqual(statesOf(catalog.look([uuid(2)], { [uuid(2)]: 'p1' })), { 2: 'unknown' });
});

test('one whose time can be read and its text cannot is asked ever later, too', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-26T12:00:00Z') });
  const at = setup(t);
  const file = at.write(1, said('one'));
  const { openSync } = fs;
  t.mock.method(fs, 'openSync', (target, ...rest) => { if (String(target) === file) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return openSync(target, ...rest); });
  let woken = 0;
  const catalog = at.make({ onWork: () => { woken += 1; } });
  settle(catalog);
  t.mock.timers.tick(5000);
  settle(catalog);
  t.mock.timers.tick(9999);
  assert.equal(woken, 1);
  t.mock.timers.tick(1);
  assert.equal(woken, 2);
});

test('an old list that spells the folder another way, or holds what no column takes, is taken all the same', (t) => {
  const at = setup(t);
  const entry = (n, more) => { const file = at.write(n, said(`prompt ${n}`)); const stat = fs.statSync(file); return { ...parseTranscript(file), id: uuid(n), mt: stat.mtimeMs / 1000, sz: stat.size, ...more }; };
  const spelled = process.platform === 'win32' ? (file) => at.projectsDir.toUpperCase() + file.slice(at.projectsDir.length) : (file) => file;
  fs.writeFileSync(path.join(at.cacheDir, 'index.json'), JSON.stringify({ v: 2, files: { [spelled(at.file(1))]: entry(1), [at.file(2)]: entry(2, { cwd: { not: 'a folder' } }), [at.file(3)]: entry(3) } }));
  const catalog = at.make();
  assert.equal(catalog.store.kind, 'own');
  assert.deepEqual(idsOf(catalog.changes()), [1, 3], 'only the one is left out');
  settle(catalog);
  assert.deepEqual(plain(catalog.changes()).map((line) => line.toLowerCase()), at.fresh().map((line) => line.toLowerCase()));
  assert.equal(catalog.store.count(), 3, 'each once');
});

test('a second program that spells the folder another way reads nothing again', { skip: process.platform !== 'win32' }, (t) => {
  const at = setup(t);
  at.write(1, said('one'));
  const first = at.make();
  settle(first);
  let read = 0;
  const { openSync } = fs;
  t.mock.method(fs, 'openSync', (target, ...rest) => { if (/\.jsonl$/i.test(String(target))) read += 1; return openSync(target, ...rest); });
  const second = at.make({ projectsDir: at.projectsDir.toUpperCase() });
  settle(second);
  assert.deepEqual([second.store.kind, second.store.count(), read], ['private', 1, 0]);
});
test('a phone flush sees the held files in its first answer and only walks after uncertainty', async t => {
  const at = setup(t);
  const { createHistoryProvider } = require('../../src/main/providers/history.js');
  let report;
  const history = createHistoryProvider({ projectsPath: at.projectsDir, cacheDir: at.cacheDir, program: 'phone',
    profiles: [], watchFactory: (_, fn) => { report = fn; return { close() {} }; } });
  try {
    await history.listSessions();
    history.hold();
    await history.flush();
    at.write(1, said('named'));
    at.write(2, said('no report'));
    report('change', path.relative(at.projectsDir, at.file(1)));
    await history.flush();
    assert.deepEqual((await history.listSessions()).map(r => r.id), [uuid(1)]);
    const previous = (await history.listSessions())[0].lastActive;
    fs.appendFileSync(at.file(1), said('silent', '2026-12-27T11:00:00.000Z'));
    await history.flush(false, [uuid(1)]);
    assert.notEqual((await history.listSessions())[0].lastActive, previous);
    report('change', null);
    await history.flush(true);
    assert.deepEqual((await history.listSessions()).map(r => r.id).sort(), [uuid(1), uuid(2)]);
  } finally { await history.close(); }
});
