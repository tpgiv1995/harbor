'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createLater } = require('../../src/main/send-later.js');
const m = require('../../src/renderer/stage/later.cjs');

async function clock(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(realTmpDir(), 'later-'));
  const file = path.join(dir, 'messages.json');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let now = 1000;
  const timers = new Map();
  const sent = [];
  let posted, settled;
  const settle = async () => {
    if (posted?.items.some((row) => row.state === 'sending')) await new Promise((resolve) => { settled = resolve; });
    settled = null;
  };
  const start = async () => {
    const service = createLater({ file, ...options, now: () => now, emit(value) { posted = value; if (!value.items.some((row) => row.state === 'sending')) settled?.(); },
      schedule(fn, delay) { timers.set(fn, delay); return fn; }, cancel(fn) { timers.delete(fn); },
      async deliver(row) { sent.push(row); return row.text === 'fail' ? { ok: false, reason: 'refused' } : { ok: true }; } });
    await service.start();
    return service;
  };
  let service = await start();
  return {
    file, timers, sent, set(at) { now = at; },
    async restart() { service.stop(); service = await start(); },
    async wake(at) { service.suspend(); now = at; await service.resume(); },
    async tick(at) {
      now = at;
      assert.equal(timers.size, 1);
      await [...timers.keys()][0]();
      await settle();
      await service.change({ action: 'list' });
    },
    settle,
    change: (payload) => service.change({ sessionId: 'target', ...payload }),
    list: async () => (await service.change({ action: 'list' })).items,
    posted: () => posted,
  };
}

test('only the next deadline is armed, an edit moves it and a take-back cancels it', async (t) => {
  const c = await clock(t);
  const a = await c.change({ action: 'put', text: 'one', at: 1500 });
  const b = await c.change({ action: 'put', text: 'two', at: 1800 });
  assert.deepEqual([...c.timers.values()], [500]);
  await c.change({ action: 'put', id: a.row.id, at: 2200, text: 'changed' });
  assert.deepEqual([...c.timers.values()], [800]);
  assert(!(await c.change({ action: 'remove', id: b.row.id, sessionId: 'other' })).ok);
  assert.equal((await c.change({ action: 'remove', id: b.row.id })).row.text, 'two');
  await c.restart();
  assert.deepEqual([...c.timers.values()], [1200]);
  await c.tick(2200);
  assert.deepEqual(c.sent.map((row) => row.text), ['changed']);
  assert.deepEqual(await c.list(), []);
  assert.equal(c.timers.size, 0);
});

test('missed sends at boot, wake and after a late callback ask, never automatically replay', async (t) => {
  const c = await clock(t);
  for (const at of [1200, 2000, 3000]) await c.change({ action: 'put', text: 'sample', at });
  c.set(1300);
  await c.restart();
  await c.wake(2500);
  await c.tick(603001);
  assert.equal(c.sent.length, 0);
  assert.deepEqual((await c.list()).map((r) => r.state), ['ask', 'ask', 'ask']);
  const { id } = (await c.list())[0];
  await c.change({ action: 'send', id });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await c.list()).length, 2);
  assert.equal(c.sent.length, 1);
  assert(!(await c.change({ action: 'send', id })).ok);
});

test('a failed send is retained and a crash after claiming a send cannot repeat it', async (t) => {
  const c = await clock(t);
  assert(!(await c.change({ action: 'put', text: 'old', at: 800 })).ok);
  assert(!(await c.change({ action: 'put', text: '', at: 1800 })).ok);
  const image = path.join(path.dirname(c.file), 'demo.png');
  await fs.writeFile(image, 'image');
  const { row } = await c.change({ action: 'put', text: 'fail', at: 1400, attachments: [{ path: image, kind: 'image', thumbDataUri: 'extra' }] });
  await c.tick(1400);
  assert.equal(c.posted().items[0].reason, 'refused');
  assert(!JSON.stringify(row).includes('extra'));
  await fs.writeFile(c.file, JSON.stringify([{ ...row, state: 'sending' }]));
  await c.restart();
  assert.equal((await c.list())[0].state, 'ask');
  assert.equal(c.sent.length, 1);
});

test('reset choices use future instants, late rows stay visible, return preserves another draft', () => {
  assert.deepEqual(m.resets({ fiveHourResetsAt: 10, weeklyResetsAt: 20 }, 11000).map((r) => r.at), [80000]);
  const time = new Date(2026, 11, 26, 15, 45).getTime();
  assert.equal(Date.parse(m.localTime(time)), time);
  assert.match(m.dateLabel(time), /45/);
  const row = { state: 'ask', text: 'new', attachments: [{ path: 'new.png' }] };
  assert.deepEqual(m.visible([row, { sessionId: 'other' }], 's'), [row]);
  assert.deepEqual(m.restored({ text: 'old', attachments: [] }, row), { text: 'old\n\nnew', attachments: row.attachments });
});

test('provider windows use their own reset times, including monthly plans', () => {
  assert.deepEqual(m.resets({ windows: [{ kind: 'monthly', resetsAt: 9 }] }, 10), [{ label: 'Monthly reset', at: 69000 }]);
});

test('awake callbacks through ten minutes late send, and later callbacks ask', async (t) => {
  const c = await clock(t);
  for (const at of [1500, 2000, 4500]) await c.change({ action: 'put', text: String(at), at });
  await c.tick(602000);
  assert.deepEqual(c.sent.map((r) => r.at), [2000, 4500]);
  assert.equal((await c.list())[0].state, 'ask');
});
test('a failed claim waits for its own deadline while the next message keeps its time', async () => {
  let now = 0, fail = false;
  const timers = new Map(), sent = [];
  const service = createLater({ file: 'unused', now: () => now, emit() {},
    schedule(fn, delay) { timers.set(fn, delay); return fn; }, cancel(fn) { timers.delete(fn); },
    async write() { if (fail) throw Error('busy'); },
    async deliver(row) { sent.push(row.at); return { ok: true }; } });
  for (const at of [100, 300]) await service.change({ action: 'put', sessionId: 'test', text: 'Example', at });
  fail = true;
  now = 100;
  await [...timers.keys()][0]();
  assert.deepEqual(sent, []);
  assert.deepEqual([...timers.values()], [200]);
  fail = false;
  now = 300;
  await [...timers.keys()][0]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [300]);
  assert.deepEqual([...timers.values()], [4800]);
  now = 5100;
  await [...timers.keys()][0]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [300, 100]);
  assert.equal((await service.change({ action: 'list' })).items.length, 0);
  service.stop();
});
test('quick times use the local calendar and reset requests add a minute', () => {
  const now = new Date(2026, 11, 31, 12, 0).getTime();
  assert.deepEqual(m.quick(now).map((item) => item.at), [now + 3600000,
    new Date(2026, 11, 31, 22).getTime(), new Date(2027, 0, 1, 8).getTime()]);
  assert.equal(m.quick(new Date(2026, 11, 31, 23).getTime()).length, 2);
  assert.equal(m.resets({ fiveHourResetsAt: 200 }, 0)[0].at, 260000);
});

test('a missing scheduled attachment asks before delivery, including a manual retry', async (t) => {
  const c = await clock(t);
  const image = path.join(path.dirname(c.file), 'draft.png');
  await fs.writeFile(image, 'image');
  const { row } = await c.change({ action: 'put', at: 2000, text: 'with file', attachments: [{ kind: 'image', path: image }] });
  await c.restart();
  await fs.unlink(image);
  await c.tick(2000);
  assert.equal(c.sent.length, 0);
  const [held] = await c.list();
  assert.equal(held.state, 'ask');
  assert.match(held.reason, /draft.png/);
  assert.deepEqual(held.attachments, row.attachments);
  await c.change({ action: 'send', id: row.id });
  await c.settle();
  assert.equal(c.sent.length, 0);
  assert.equal((await c.list())[0].state, 'ask');
  await fs.writeFile(image, 'restored');
  await c.change({ action: 'send', id: row.id });
  await c.settle();
  assert.equal(c.sent.length, 1);
  assert.deepEqual(c.sent[0].attachments, row.attachments);
});

test('the scheduled text starts focused and scrolled to the end, including a final emoji', () => {
  const calls = [];
  const field = { value: 'first\nlast 🌐', scrollHeight: 123, focus() { calls.push('focus'); },
    setSelectionRange(start, end) { calls.push([start, end]); } };
  m.focusMessage(field);
  assert.deepEqual(calls, ['focus', [field.value.length, field.value.length]]);
  assert.equal(field.scrollTop, field.scrollHeight);
});

async function refusal(t, stage) {
  const dir = await fs.mkdtemp(path.join(realTmpDir(), 'later-write-'));
  const file = path.join(dir, 'messages.json');
  let time = 1000, failures = 0, armed = false, service;
  const timers = new Map(), sent = [];
  const failed = Promise.withResolvers();
  const secondDone = Promise.withResolvers();
  const boot = async () => {
    service?.stop();
    service = createLater({ file, now: () => time, emit({ items, fault }) {
      if (fault) failed.resolve();
      if (sent.length && !items.some((row) => row.text === 'second')) secondDone.resolve();
    },
      schedule(fn, delay) { timers.set(fn, delay); return fn; }, cancel(fn) { timers.delete(fn); },
      async write(target, rows) {
        const first = rows.find((r) => r.text === 'first');
        if (armed && (stage === 'claim' && first?.state === 'sending' ||
          stage === 'uncertain' && first?.state === 'ask' || stage === 'removal' && !first)) {
          armed = false;
          failures++;
          throw Error('write refused');
        }
        await fs.writeFile(target, JSON.stringify(rows));
      },
      async deliver(row) {
        const disk = JSON.parse(await fs.readFile(file, 'utf8'));
        sent.push([row.text, disk.find((item) => item.id === row.id)?.state]);
        return { ok: stage !== 'uncertain' || row.text !== 'first' };
      },
    });
    await service.start();
  };
  await boot();
  t.after(async () => { service.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  const change = (args) => service.change({ sessionId: 's', ...args });
  const { row } = await change({ action: 'put', text: 'first', at: 2000 });
  await change({ action: 'put', text: 'second', at: 3000 });
  const tick = async (at) => {
    time = at;
    assert.equal(timers.size, 1);
    await [...timers.keys()][0]();
  };
  armed = true;
  await tick(2000);
  await failed.promise;
  assert.equal(failures, 1);
  return { change, tick, sent, id: row.id, boot, wake: () => { service.suspend(); return service.resume(); },
    secondDone: secondDone.promise, next: () => [...timers.values()][0], list: async () => (await change({ action: 'list' })).items };
}

for (const stage of ['claim', 'uncertain', 'removal']) {
  for (const action of ['list', 'put', 'remove', 'restart', 'sleep']) {
    test(stage + ' write refused followed by ' + action + ' never starts another delivery', async (t) => {
      const c = await refusal(t, stage);
      if (action === 'restart') await c.boot();
      else if (action === 'sleep') await c.wake();
      else {
        const result = await c.change({ action, ...(action === 'list' ? {} : { id: c.id, text: 'edited', at: 12000 }) });
        assert.equal(result.ok, action === 'list' || stage !== 'removal');
      }
      const rows = await c.list();
      const first = rows.find((r) => r.id === c.id);
      if (stage === 'removal' || action === 'remove') assert.equal(first, undefined);
      else if (action === 'put') assert.equal(first.text, 'edited');
      else if (stage === 'claim' && action === 'list') assert.equal(first.state, 'waiting');
      else assert.equal(first.state, 'ask');
      const expected = stage === 'claim' ? [] : [['first', 'sending']];
      assert.deepEqual(c.sent, expected);
      assert.equal(c.next(), 1000);
      await c.tick(3000);
      await c.secondDone;
      assert.deepEqual(c.sent, [...expected, ['second', 'sending']]);
    });
  }
}

test('refused claims back off on a timer and expire into a single decision after ten minutes', async () => {
  let time = 0, pending, refuse = false;
  const delivered = [];
  const service = createLater({ file: 'unused', now: () => time, emit() {},
    schedule(fn, delay) { pending = { fn, delay }; }, cancel() { pending = null; },
    async write() { if (refuse) throw Error('busy'); },
    async deliver(row) { delivered.push(row); return { ok: true }; } });
  await service.change({ action: 'put', sessionId: 's', at: 1000, text: 'one' });
  time = 1000;
  refuse = true;
  for (const delay of [5000, 10000, 20000, 40000, 60000, 60000]) {
    await pending.fn();
    assert.equal(pending?.delay, delay);
    time += delay;
  }
  refuse = false;
  time = 601001;
  await pending.fn();
  assert.equal((await service.change({ action: 'list' })).items[0].state, 'ask');
  assert.equal(pending, null);
  assert.deepEqual(delivered, []);
});

test('the scheduled file is flushed and renamed before delivery', async (t) => {
  const c = await clock(t);
  const write = fs.writeFile;
  const rename = fs.rename;
  const calls = [];
  t.mock.method(fs, 'writeFile', async (file, data, options) => {
    if (String(file).startsWith(c.file + '.')) calls.push(['write', options.flush, JSON.parse(data)[0]?.state]);
    return write(file, data, options);
  });
  t.mock.method(fs, 'rename', async (a, b) => {
    if (b === c.file) calls.push(['rename', c.sent.length]);
    return rename(a, b);
  });
  await c.change({ action: 'put', text: 'test', at: 2000 });
  await c.tick(2000);
  assert.deepEqual(calls.slice(2, 6), [['write', true, 'sending'], ['rename', 0], ['write', true, 'sent'], ['rename', 1]]);
});

test('a successful schedule owns the picture even if the paste is deleted immediately', async (t) => {
  const pasteDir = await fs.mkdtemp(path.join(realTmpDir(), 'later-paste-'));
  t.after(() => fs.rm(pasteDir, { recursive: true, force: true }));
  const c = await clock(t, { pasteDir });
  const source = path.join(pasteDir, 'paste-123.png');
  const external = path.join(path.dirname(c.file), 'other.png');
  await fs.writeFile(source, 'original');
  await fs.writeFile(external, 'external');
  const schedule = () => c.change({ action: 'put', text: 'files', at: 3000, attachments: [
    { kind: 'image', path: source }, { kind: 'image', path: external },
  ] });
  const a = (await schedule()).row, b = (await schedule()).row;
  const saved = a.attachments[0].path;
  assert.equal(path.basename(path.dirname(saved)), 'scheduled-attachments');
  assert.notEqual(saved, b.attachments[0].path);
  await fs.unlink(source);
  assert.equal((await schedule()).ok, false);
  assert.equal((await fs.readdir(path.dirname(saved))).length, 2);
  await c.restart();
  assert.equal(await fs.readFile(saved, 'utf8'), 'original');
  assert.equal(a.attachments[1].path, external);
  const edit = await c.change({ action: 'put', id: a.id, text: 'edit', at: 4000 });
  assert.equal(edit.row.attachments[0].path, saved);
  const taken = await c.change({ action: 'remove', id: a.id });
  const back = taken.row.attachments[0].path;
  assert.equal(path.dirname(back), pasteDir);
  assert.match(path.basename(back), /^paste-\d+\.png$/);
  assert.equal(await fs.readFile(back, 'utf8'), 'original');
  await assert.rejects(fs.stat(saved), { code: 'ENOENT' });
  await c.tick(3000);
  assert.deepEqual(c.sent[0].attachments, b.attachments);
  assert.deepEqual(await fs.readdir(path.dirname(saved)), []);
  assert.equal(await fs.readFile(external, 'utf8'), 'external');
});

test('a refused schedule or take-back cleans up only its new copy', async (t) => {
  const pasteDir = await fs.mkdtemp(path.join(realTmpDir(), 'later-copy-'));
  t.after(() => fs.rm(pasteDir, { recursive: true, force: true }));
  let fail = true;
  const c = await clock(t, { pasteDir, async write(file, rows) {
    if (fail) throw Error('busy');
    await fs.writeFile(file, JSON.stringify(rows));
  } });
  const source = path.join(pasteDir, 'paste-1.jpg');
  await fs.writeFile(source, 'original');
  const schedule = () => c.change({ action: 'put', at: 2000, text: '', attachments: [{ kind: 'image', path: source }] });
  assert.equal((await schedule()).ok, false);
  const owned = path.join(path.dirname(c.file), 'scheduled-attachments');
  assert.deepEqual(await fs.readdir(owned), []);
  fail = false;
  const { row } = await schedule();
  fail = true;
  assert.equal((await c.change({ action: 'remove', id: row.id })).ok, false);
  assert.deepEqual(await fs.readdir(pasteDir), ['paste-1.jpg']);
  assert.equal(await fs.readFile(row.attachments[0].path, 'utf8'), 'original');
  assert.equal((await c.list()).length, 1);
});

test('a sleep during the claim prevents delivery even if resume arrives before the write returns', async (t) => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let timer, now = 1000;
  const sent = [];
  const dir = await fs.mkdtemp(path.join(realTmpDir(), 'claim-sleep-'));
  const service = createLater({ file: path.join(dir, 'messages.json'), now: () => now,
    schedule(fn) { timer = fn; }, cancel() {}, emit() {},
    async write(file, rows) {
      if (rows[0]?.state === 'sending') { entered.resolve(); await release.promise; }
      await fs.writeFile(file, JSON.stringify(rows));
    },
    async deliver(row) { sent.push(row); return { ok: true }; },
  });
  t.after(async () => { service.stop(); await fs.rm(dir, { recursive: true, force: true }); });
  await service.start();
  await service.change({ sessionId: 's', action: 'put', at: 2000, text: 'waiting' });
  now = 2000;
  const tick = timer();
  await entered.promise;
  service.suspend();
  const wake = service.resume();
  release.resolve();
  await Promise.all([tick, wake]);
  assert.deepEqual(sent, []);
  assert.equal((await service.change({ action: 'list' })).items[0].state, 'ask');
});

for (const success of [true, false]) {
  test('a refused ' + (success ? 'removal' : 'decision') + ' retries only the write while idle', async () => {
    let time = 1000, timer, fail = true, deliveries = 0, disk;
    const failed = Promise.withResolvers();
    const service = createLater({ file: 'unused', now: () => time,
      schedule(fn, delay) { timer = { fn, delay }; }, cancel() { timer = null; },
      emit({ fault }) { if (fault) failed.resolve(); },
      async write(file, rows) {
        if (fail && (!rows.length || rows[0].state === 'ask')) {
          fail = false;
          throw Error('refused');
        }
        disk = structuredClone(rows);
      },
      async deliver() { deliveries++; return { ok: success }; },
    });
    await service.change({ action: 'put', sessionId: 'one', at: 2000, text: 'scheduled' });
    time = 2000;
    await timer.fn();
    await failed.promise;
    assert.equal(disk[0].state, success ? 'sent' : 'sending');
    assert.equal(timer.delay, 5000);
    time += timer.delay;
    await timer.fn();
    assert.equal(deliveries, 1);
    assert.deepEqual(disk.map((row) => row.state), success ? [] : ['ask']);
    assert.equal(timer, null);
    service.stop();
  });
}

// 2026-12-26: a Harbor that was closing sent a message the next one had taken back.
test('a Harbor that is leaving takes nothing up, and finishes and writes down what it had sent', async (t) => {
  const dir = await fs.mkdtemp(path.join(realTmpDir(), 'later-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const gate = Promise.withResolvers();
  const timers = new Set();
  const file = path.join(dir, 'other.json');
  let now = 1000;
  const sent = [];
  const service = createLater({ file, now: () => now, emit() {}, schedule(fn) { timers.add(fn); return fn; }, cancel(fn) { timers.delete(fn); },
    async deliver(row) { sent.push(row.text); await gate.promise; return { ok: true }; } });
  await service.start();
  await service.change({ action: 'put', sessionId: 'target', text: 'first', at: 2000 });
  await service.change({ action: 'put', sessionId: 'target', text: 'second', at: 9000 });
  now = 2000;
  await [...timers][0]();
  let stopped = false;
  const stop = service.stop().then(() => { stopped = true; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(stopped, false, 'a message is on its way');
  gate.resolve();
  await stop;
  assert.deepEqual(sent, ['first']);
  assert.equal(timers.size, 0, 'nothing is armed any more');
  const left = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual((left.items || left).map((row) => row.text), ['second'], 'the sent one is written down as sent');
  const late = await service.change({ action: 'put', sessionId: 'target', text: 'third', at: 9500 });
  assert.deepEqual([late.ok, late.reason], [false, 'Harbor is closing.']);
});
