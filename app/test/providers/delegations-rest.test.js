'use strict';

// The background pass asks every file, but cheaply (delegations-worker.js, 2026-12-26):
// a file at rest once a minute, every other one on every pass, and its saved list is
// written at most once in a while.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createScanner } = require('../../src/main/providers/delegations-worker.js');

const HOUR = 3_600_000;
const line = (at, more) => `${JSON.stringify({ type: 'event_msg', timestamp: new Date(at).toISOString(), ...more })}\n`;
const started = (at) => line(at, { payload: { type: 'task_started' } });
const done = (at) => line(at, { payload: { type: 'task_complete' } });

function setup(t, text, ageMs) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-rest-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.jsonl');
  let now = Date.now();
  fs.writeFileSync(file, text(now - ageMs));
  fs.utimesSync(file, new Date(now - ageMs), new Date(now - ageMs));
  let asked = 0;
  const scan = createScanner({ clock: () => now, stat: (target) => { asked += 1; return fs.statSync(target); } });
  const pass = async (hint) => { const before = asked; const entry = await scan(file, 'codex', hint); return { entry, asked: asked - before }; };
  return { dir, file, scan, pass, later: (ms) => { now += ms; } };
}

test('a file at rest is asked once a minute; one that is live, open, recent or whose row moved, on every pass', async (t) => {
  const rest = setup(t, done, 2 * HOUR);
  assert.equal((await rest.pass()).asked, 1);
  rest.later(12_000);
  assert.equal((await rest.pass()).asked, 0, 'at rest');
  assert.equal((await rest.pass({ live: true })).asked, 1, 'live');
  assert.equal((await rest.pass({ mark: 'moved' })).asked, 1, 'its row moved');
  assert.equal((await rest.pass({ mark: 'moved' })).asked, 0);
  rest.later(60_000);
  assert.equal((await rest.pass({ mark: 'moved' })).asked, 1, 'a minute has gone by');
  const open = setup(t, started, 5 * HOUR);
  await open.pass();
  assert.equal((await open.pass()).asked, 1, 'a turn is open in it, however old');
  const recent = setup(t, done, HOUR / 2);
  await recent.pass();
  assert.equal((await recent.pass()).asked, 1, 'written to within the hour');
});

test('a writer that never closes its file is seen: at once while it is live, within a minute otherwise', async (t) => {
  const at = setup(t, done, 2 * HOUR);
  await at.pass();
  const handle = fs.openSync(at.file, 'a');
  t.after(() => fs.closeSync(handle));
  fs.writeSync(handle, started(Date.now()));
  assert.equal((await at.pass({ live: true })).entry.signal.working, true);
  const quiet = setup(t, done, 2 * HOUR);
  await quiet.pass();
  const other = fs.openSync(quiet.file, 'a');
  t.after(() => fs.closeSync(other));
  fs.writeSync(other, started(Date.now()));
  quiet.later(60_000);
  assert.equal((await quiet.pass()).entry.signal.working, true);
});

test('the saved list is written at once, then at most once per interval, and a file that was not asked stays in it', async (t) => {
  const at = setup(t, done, 2 * HOUR);
  const cache = path.join(at.dir, 'fold.json');
  const saved = () => Object.keys(JSON.parse(fs.readFileSync(cache, 'utf8')).files);
  await at.pass();
  await at.scan.save(cache, { everyMs: 900_000 });
  assert.deepEqual(saved(), [at.file]);
  const first = fs.statSync(cache).mtimeMs;
  at.later(12_000);
  assert.equal((await at.pass()).asked, 0);
  await at.scan.save(cache, { everyMs: 900_000 });
  fs.appendFileSync(at.file, started(Date.now()));
  assert.equal((await at.pass({ mark: 'moved' })).entry.signal.working, true);
  await at.scan.save(cache, { everyMs: 900_000 });
  assert.equal(fs.statSync(cache).mtimeMs, first, 'not yet');
  at.later(900_000);
  await at.pass({ mark: 'moved' });
  await at.scan.save(cache, { everyMs: 900_000 });
  const body = JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.equal(body.files[at.file].signal.working, true, 'what the waiting passes saw is in it');
  assert.equal(body.files[at.file].offset, fs.statSync(at.file).size);
});

test('a file that is gone is an error to the pass, as before', async (t) => {
  const at = setup(t, done, 60_000);
  await at.pass();
  fs.rmSync(at.file);
  await assert.rejects(at.pass(), { code: 'ENOENT' });
});

// 2026-12-26, the review of the pass above.
test('an append that could not be read to its end is read again whole, and counted once', async (t) => {
  const command = (n) => line(Date.now(), { payload: { type: 'item_completed', item: { type: 'CommandExecution', id: `j${n}`, command: ['bash', '-lc', `codex exec "Task ${n}"`], status: 'completed', exit_code: 0, cwd: 'C:/x' } } });
  const at = setup(t, () => command(0), 1000);
  assert.equal((await at.pass()).entry.signal.commands.length, 1);
  const pad = line(Date.now(), { payload: { type: 'agent_message', message: 'x'.repeat(70_000) } });
  fs.appendFileSync(at.file, command(1) + pad + command(2));
  const open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args);
    const read = handle.read.bind(handle);
    let calls = 0;
    handle.read = (...rest) => { calls += 1; if (calls > 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return read(...rest); };
    return handle;
  }, { times: 1 });
  assert.equal((await at.pass()).entry.signal.commands.length, 1, 'what was known stays for this pass');
  assert.equal(at.scan.nextMs(), 5000, 'and it is asked again soon');
  assert.deepEqual((await at.pass()).entry.signal.commands.map((row) => row.id), ['cmd:j0', 'cmd:j1', 'cmd:j2']);
});

test('a save is done when the file is there, and a later one never lands first', async (t) => {
  const at = setup(t, started, 1000);
  const cache = path.join(at.dir, 'cache.json');
  await at.pass();
  const gate = Promise.withResolvers();
  const write = fs.promises.writeFile;
  t.mock.method(fs.promises, 'writeFile', async (...args) => { await gate.promise; return write(...args); }, { times: 1 });
  const first = at.scan.write(cache);
  const second = at.scan.write(cache).then((saved) => ({ saved, there: fs.existsSync(cache) }));
  setTimeout(gate.resolve, 20);
  assert.equal(await first, true);
  assert.deepEqual(await second, { saved: true, there: true });
});

test('a pass says when it wants the next one: within a minute while something is live or unfinished', async (t) => {
  const open = setup(t, started, 1000);
  await open.pass();
  assert.equal(open.scan.nextMs(), 60_000);
  open.scan.endPass();
  assert.equal(open.scan.nextMs(), null);
  const rest = setup(t, done, 2 * HOUR);
  await rest.pass();
  assert.equal(rest.scan.nextMs(), null, 'nothing is open in it');
  const old = setup(t, started, 8 * HOUR);
  await old.pass();
  assert.equal(old.scan.nextMs(), null, 'left open long ago');
});

test('a file that will not answer keeps what is known about it; one that is gone does not', async (t) => {
  let code = null;
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-kept-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.jsonl');
  fs.writeFileSync(file, started(Date.now()));
  const scan = createScanner({ stat: (target) => { if (code) throw Object.assign(new Error(code), { code }); return fs.statSync(target); } });
  const first = await scan(file, 'codex');
  code = 'EPERM';
  assert.equal(await scan(file, 'codex'), first);
  await assert.rejects(scan(path.join(dir, 'b.jsonl'), 'codex'), /EPERM/, 'nothing is known about this one');
  code = 'ENOENT';
  await assert.rejects(scan(file, 'codex'), /ENOENT/);
  // One that never answers is asked ever later, not every five seconds for two days.
  code = null;
  scan.endPass();
  await scan(file, 'codex');
  code = 'EPERM';
  const waits = [];
  for (let i = 0; i < 9; i += 1) { scan.endPass(); await scan(file, 'codex'); waits.push(scan.nextMs() / 1000); }
  assert.deepEqual(waits, [5, 10, 20, 40, 80, 160, 320, 640, 640]);
  code = null;
  scan.endPass();
  await scan(file, 'codex');
  code = 'EPERM';
  scan.endPass();
  await scan(file, 'codex');
  assert.equal(scan.nextMs(), 5000, 'it answered in between');
});
