'use strict';
// The ask inbox (2026-09-05): Harbor's side of the hook lane. A request file
// from the hook becomes a claim and a pending question for a session Harbor
// shows; the answer or decline becomes the file the hook turns into the
// tool's own input; a request nobody is waiting on is dropped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const proto = require('../../src/shared/ask-protocol.cjs');
const { createAskInbox, normalizeQuestions } = require('../../src/main/providers/ask-inbox.js');
const { until } = require('../support/until.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hb-ask-inbox-'));
}

const TOOL_INPUT = {
  questions: [
    { question: 'Which path?', header: 'Path', multiSelect: false, options: [{ label: 'Fast', description: 'a' }, { label: 'Careful (Recommended)', description: 'b', preview: '┌─┐' }] },
  ],
};

function request(dir, id, sessionId, extra = {}) {
  proto.writeJsonAtomic(proto.filesFor(dir, id).request, {
    v: 1, id, at: Date.now(), hookPid: process.pid, sessionId, transcriptPath: null, cwd: 'C:\\dev\\proj', toolUseId: id, toolInput: TOOL_INPUT, ...extra,
  });
}

test('a request for a session Harbor shows is claimed and listed with its questions normalized', () => {
  const dir = tmpDir();
  const inbox = createAskInbox({ dir, ownsSession: (id) => (id === 'sess-1' ? { paneId: 'pane-1', workspaceId: 'ws-1' } : null), pollMs: 3_600_000, heartbeatMs: 3_600_000 });
  const changes = [];
  inbox.emitter.on('changed', (list) => changes.push(list));
  inbox.start();
  assert.ok(fs.existsSync(proto.heartbeatPath(dir)), 'the heartbeat is written on start');
  request(dir, 'toolu_1', 'sess-1');
  inbox.scan();
  assert.ok(fs.existsSync(proto.filesFor(dir, 'toolu_1').claim), 'claimed');
  const [entry] = inbox.list();
  assert.equal(entry.sessionId, 'sess-1');
  assert.equal(entry.paneId, 'pane-1');
  assert.equal(entry.questions[0].options[1].preview, '┌─┐');
  assert.equal(entry.questions[0].options[1].label, 'Careful (Recommended)');
  assert.equal(changes.length, 1);
  inbox.stop();
  assert.equal(fs.existsSync(proto.heartbeatPath(dir)), false, 'stopping removes the heartbeat so waiting hooks step aside');
});

test('a request for a session Harbor does not show gets a PASS, no claim, nothing listed', () => {
  const dir = tmpDir();
  const inbox = createAskInbox({ dir, ownsSession: () => null, pollMs: 3_600_000, heartbeatMs: 3_600_000 });
  inbox.start();
  request(dir, 'toolu_2', 'someone-elses');
  inbox.scan();
  const files = proto.filesFor(dir, 'toolu_2');
  assert.equal(fs.existsSync(files.claim), false);
  assert.ok(fs.existsSync(files.pass), 'an explicit pass, so the hook steps aside now instead of at its deadline');
  assert.deepEqual(inbox.list(), []);
  assert.ok(fs.existsSync(files.request), 'the hook withdraws its own request; the inbox never deletes a live one');
  inbox.stop();
});

test('an answer after the hook died is refused by name, never reported as sent', () => {
  const dir = tmpDir();
  let alive = true;
  const inbox = createAskInbox({ dir, ownsSession: () => ({ paneId: 'p' }), pollMs: 3_600_000, heartbeatMs: 3_600_000, pidAlive: () => alive });
  inbox.start();
  request(dir, 'toolu_8', 'sess-1', { hookPid: 888 });
  inbox.scan();
  alive = false; // the hook stepped aside at its deadline a beat before the claim landed
  const result = inbox.answer('toolu_8', { answers: { 'Which path?': 'Fast' } });
  assert.equal(result.ok, false);
  assert.match(result.reason, /timed out/);
  assert.equal(fs.existsSync(proto.filesFor(dir, 'toolu_8').answer), false, 'no answer file is written for nobody');
  // The refusal is delivered to a card that is STILL mounted (round 2: a
  // publish from inside the reply unmounted the form before it could show
  // the reason); the next scan is what drops the dead entry.
  assert.equal(inbox.list().length, 1, 'the card stays until the next scan so the reason can be read');
  inbox.scan();
  assert.deepEqual(inbox.list(), [], 'then the card is gone');
  inbox.stop();
});

test('answer writes the file the hook consumes, and the entry leaves once the hook removes the request', () => {
  const dir = tmpDir();
  const inbox = createAskInbox({ dir, ownsSession: () => ({ paneId: 'p' }), pollMs: 3_600_000, heartbeatMs: 3_600_000 });
  inbox.start();
  request(dir, 'toolu_3', 'sess-1');
  inbox.scan();
  const result = inbox.answer('toolu_3', { answers: { 'Which path?': 'Careful (Recommended)' }, annotations: { 'Which path?': { notes: 'note' } } });
  assert.deepEqual(result, { ok: true });
  const written = proto.readJson(proto.filesFor(dir, 'toolu_3').answer);
  assert.deepEqual(written.answers, { 'Which path?': 'Careful (Recommended)' });
  assert.deepEqual(written.annotations, { 'Which path?': { notes: 'note' } });
  assert.equal(inbox.list()[0].answered, true);
  // The hook consumes the files.
  for (const file of Object.values(proto.filesFor(dir, 'toolu_3'))) { try { fs.unlinkSync(file); } catch { /* absent */ } }
  inbox.scan();
  assert.deepEqual(inbox.list(), []);
  inbox.stop();
});

test('decline writes a deny, while malformed answer payloads are refused', () => {
  const dir = tmpDir();
  const inbox = createAskInbox({ dir, ownsSession: () => ({ paneId: 'p' }), pollMs: 3_600_000, heartbeatMs: 3_600_000 });
  inbox.start();
  request(dir, 'toolu_4', 'sess-1');
  inbox.scan();
  assert.equal(inbox.answer('toolu_4', {}).ok, false);
  assert.deepEqual(inbox.decline('toolu_4', 'Reply instead: do the fast path but tell me first'), { ok: true });
  assert.equal(proto.readJson(proto.filesFor(dir, 'toolu_4').answer).decline, 'Reply instead: do the fast path but tell me first');
  assert.equal(inbox.answer('nope', { answers: { a: 'b' } }).ok, false);
  inbox.stop();
});

test('all skipped questions submit empty answers and preserve notes', t => {
  const dir = tmpDir();
  const inbox = createAskInbox({ dir, ownsSession: () => ({paneId:'p'}) });
  t.after(() => inbox.stop());
  inbox.start(); request(dir,'skip-all','sess-1'); inbox.scan();
  assert.deepEqual(inbox.answer('skip-all',{answers:{},annotations:{'Which path?':{notes:'Discuss the toy colors'}}}),{ok:true});
  const answer=proto.readJson(proto.filesFor(dir,'skip-all').answer);
  assert.deepEqual(answer.answers,{});
  assert.equal(answer.annotations['Which path?'].notes,'Discuss the toy colors');
  inbox.stop();
});

test('a ghost request (hook process gone, or older than the ceiling) is dropped, never shown', () => {
  const dir = tmpDir();
  const inbox = createAskInbox({ dir, ownsSession: () => ({ paneId: 'p' }), pollMs: 3_600_000, heartbeatMs: 3_600_000, pidAlive: (pid) => pid !== 424242 });
  inbox.start();
  request(dir, 'toolu_5', 'sess-1', { hookPid: 424242 });
  request(dir, 'toolu_6', 'sess-1', { at: Date.now() - proto.REQUEST_MAX_AGE_MS - 1000 });
  inbox.scan();
  assert.deepEqual(inbox.list(), []);
  assert.equal(fs.existsSync(proto.filesFor(dir, 'toolu_5').request), false);
  assert.equal(fs.existsSync(proto.filesFor(dir, 'toolu_6').request), false);
  inbox.stop();
});

test('a pending question whose hook dies while waiting is dropped with its files, never left on screen', () => {
  const dir = tmpDir();
  let alive = true;
  const inbox = createAskInbox({ dir, ownsSession: () => ({ paneId: 'p' }), pollMs: 3_600_000, heartbeatMs: 3_600_000, pidAlive: () => alive });
  const changes = [];
  inbox.emitter.on('changed', (list) => changes.push(list.length));
  inbox.start();
  request(dir, 'toolu_7', 'sess-1', { hookPid: 777 });
  inbox.scan();
  assert.equal(inbox.list().length, 1, 'claimed while the hook lives');
  alive = false; // the CLI was killed; the hook went with it
  inbox.scan();
  assert.deepEqual(inbox.list(), [], 'gone from the pending set');
  const files = proto.filesFor(dir, 'toolu_7');
  assert.equal(fs.existsSync(files.request), false);
  assert.equal(fs.existsSync(files.claim), false);
  assert.deepEqual(changes, [1, 0], 'the renderer was told both ways');
  inbox.stop();
});

test('normalizeQuestions is total: junk in, a renderable shape out', () => {
  assert.deepEqual(normalizeQuestions(null), []);
  const [q] = normalizeQuestions({ questions: [{ question: ' Q ', options: [{ label: ' A ' }, null] }] });
  assert.equal(q.question, 'Q');
  assert.equal(q.header, '');
  assert.equal(q.multiSelect, false);
  assert.deepEqual(q.options.map((o) => o.label), ['A', '']);
});

test('the periodic heartbeat never writes synchronously, and a stopped inbox leaves no heartbeat behind', async () => {
  // 2026-12-06: the 5 s beat ran writeJsonAtomic on Electron's main thread and
  // was the call Harbor froze in for 12-16 s whenever C:'s NTFS journal filled.
  // After the first (synchronous) beat in start(), the sync writer throws: the
  // old timer would hit it on every beat; the async beat keeps the file fresh.
  const dir = tmpDir();
  const inbox = createAskInbox({ dir, ownsSession: () => null, pollMs: 3_600_000, heartbeatMs: 25 });
  const realSync = proto.writeJsonAtomic;
  let syncBeats = 0;
  try {
    inbox.start();
    assert.ok(fs.existsSync(proto.heartbeatPath(dir)), 'the first beat is written on start');
    const first = fs.statSync(proto.heartbeatPath(dir)).mtimeMs;
    const firstAt = proto.readJson(proto.heartbeatPath(dir)).at;
    proto.writeJsonAtomic = () => { syncBeats += 1; throw new Error('synchronous heartbeat write'); };
    await until(() => syncBeats || proto.readJson(proto.heartbeatPath(dir))?.at > firstAt, 'a beat after the first');
    assert.equal(syncBeats, 0, 'no periodic beat used the synchronous writer');
    const later = proto.readJson(proto.heartbeatPath(dir));
    assert.ok(later && later.at > firstAt && fs.statSync(proto.heartbeatPath(dir)).mtimeMs >= first, 'the async beats kept the heartbeat fresh');
    assert.deepEqual(later.lanes, proto.LANES, 'the async beat carries the lanes the hook checks');
  } finally {
    proto.writeJsonAtomic = realSync;
    inbox.stop();
  }
  await new Promise((resolve) => setTimeout(resolve, 150)); // let any beat in flight at stop() land
  await until(() => !fs.readdirSync(dir).some((n) => n.endsWith('.tmp')) && !fs.existsSync(proto.heartbeatPath(dir)), 'the beat in flight is cleared away');
  assert.equal(fs.existsSync(proto.heartbeatPath(dir)), false, 'a beat landing after stop() is removed again');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), [], 'no temporary files are left');
});

test('the poll and the folder watcher never list the folder synchronously, and still pick up a request', async () => {
  // 2026-12-19: this listing ran every second on the main thread of BOTH
  // Harbor processes, and the folder is the one NTFS holds while it flushes a
  // full journal (the heartbeat is replaced in it every 5 s). The phone server
  // froze 5-27 s at those moments, mostly with no phone connected. After the
  // first (synchronous) scan in start(), a synchronous listing throws.
  const dir = tmpDir();
  const inbox = createAskInbox({ dir, ownsSession: (id) => (id === 'sess-async' ? { paneId: 'pane-a', workspaceId: null } : null), pollMs: 25, heartbeatMs: 3_600_000 });
  const realReaddirSync = fs.readdirSync;
  let syncListings = 0;
  try {
    inbox.start();
    fs.readdirSync = (...args) => {
      if (String(args[0]) === dir) { syncListings += 1; throw new Error('synchronous listing of the asks folder'); }
      return realReaddirSync(...args);
    };
    request(dir, 'toolu_async', 'sess-async');
    const deadline = Date.now() + 3000;
    while (!inbox.list().length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    await inbox.settle();
    assert.equal(syncListings, 0, 'no poll or watcher scan listed the folder synchronously');
    assert.equal(inbox.list()[0]?.id, 'toolu_async', 'the background listing still found and claimed the request');
    assert.ok(fs.existsSync(proto.filesFor(dir, 'toolu_async').claim), 'claimed');
  } finally {
    fs.readdirSync = realReaddirSync;
    inbox.stop();
  }
  await inbox.settle();
});
