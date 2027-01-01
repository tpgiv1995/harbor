'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { phonePoints } = require('../../src/server/phone-points.cjs');
const { authorizeMethod } = require('../../src/server/transport/auth.js');

const entry = { title: 'Ferry', kind: 'url', path: 'http://localhost:4040/boats' };
const wait = () => {
  let resolve;
  return { promise: new Promise(yes => { resolve = yes; }), resolve };
};

function setup(t, overrides = {}) {
  const calls = [], pages = [], previews = [];
  const panel = {
    async read(payload) {
      calls.push(payload);
      if (payload.action === 'list') return { ok: true, items: [entry, { kind: 'text', path: 'notes.txt' }] };
      return { ok: true, ...entry, url: entry.path };
    },
    page: () => null,
  };
  const start = async () => {
    const page = {
      closed: 0,
      close() { page.closed++; },
      async send(req) {
        previews.push(req);
        return req.command === 'pick' ? { ok: true, text: 'a reference' } :
          { ok: true, revision: previews.length, width: 390, height: 620, base64: 'YQ==' };
      },
    };
    pages.push(page);
    return page;
  };
  const api = phonePoints({ panel, start, images: { put: () => ({ id: 'image' }) }, ...overrides });
  t.after(() => api.close());
  const ask = (command, extra = {}, clientId = 'a') => api.handle({ sessionId: 'one', command, ...extra }, { clientId });
  return { api, panel, ask, calls, pages, previews };
}

test('only a signed-in phone can request a preview, while the desktop panel stays local', () => {
  assert.throws(() => authorizeMethod('panel:point'), /authentication required/);
  assert.equal(authorizeMethod('panel:point', { authenticated: true }).capability, 'mutating');
  assert.throws(() => authorizeMethod('panel:read', { authenticated: true }), /local-only/);
});

test('a client can only point at its own current frame in the selected session', async t => {
  const { api, ask, calls, pages, previews } = setup(t);
  assert.equal((await ask('list', {}, '')).ok, false);
  const { items, key } = await ask('list');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Ferry');
  assert.equal(items[0].path, undefined);
  const open = { key, index: 0, width: 390, height: 620, path: 'ignored', url: 'ignored' };
  for (const index of [2, NaN, -1, '0', 'length']) assert.equal((await ask('open', { ...open, index })).ok, false);
  assert.equal((await ask('open', open, 'b')).ok, false);
  assert.equal((await ask('open', { ...open, sessionId: 'two' })).ok, false);
  assert.equal(calls.length, 1);
  const { frame, image } = await ask('open', open);
  assert.equal(image, 'image');
  assert.equal(calls[1].path, entry.path);
  assert.equal(previews[0].subject.url, entry.path);
  const hit = { key, x: 0.5, y: 0.25, frame };
  for (const x of [-1, 2, '3', NaN]) assert.equal((await ask('pick', { ...hit, x })).ok, false);
  assert.equal((await ask('pick', hit, 'b')).ok, false);
  assert.equal((await ask('pick', hit)).text, 'a reference');
  const send = pages[0].send;
  const marks = [{ anchor: 0, rect: { x: .2, y: -.1, w: .3, h: .1 } }];
  pages[0].send = async req => ({ ...await send(req), marks });
  const next = await ask('scroll', { ...hit, distance: 123, marks: [], selector: '#first' });
  assert.notEqual(frame, next.frame);
  assert.deepEqual(next.marks, marks);
  assert.equal(previews.at(-1).selector, undefined);
  assert.equal(previews.at(-1).marks, undefined);
  assert.equal(previews.at(-1).distance, 123);
  assert.equal((await ask('pick', hit)).ok, false);
  assert.equal((await ask('pick', { ...hit, frame: next.frame })).ok, true);
  await ask('list');
  assert.equal(pages[0].closed, 1);
  assert.equal((await ask('pick', hit)).ok, false);
  assert.equal((await ask('close', { key })).ok, false);
  api.release('a');
  assert.equal(pages[0].closed, 1);
});

test('disconnect during startup releases the page even if it returns late', async t => {
  const began = wait(), later = wait();
  let stopped = 0;
  const { api, ask } = setup(t, {
    start() { began.resolve(); return later.promise; },
  });
  const { key } = await ask('list');
  const opening = ask('open', { key, index: 0 });
  await began.promise;
  api.release('a');
  later.resolve({ close() { stopped++; } });
  assert.equal((await opening).ok, false);
  assert.equal(stopped, 1);
});

test('an older list completing late cannot close a newer preview or restore it after disconnect', async t => {
  const { api, panel, ask, pages } = setup(t);
  const waitList = wait();
  const original = panel.read;
  panel.read = () => waitList.promise;
  const prior = ask('list', { sessionId: 'old' });
  panel.read = original;
  const { key } = await ask('list');
  const view = await ask('open', { key, index: 0 });
  waitList.resolve({ ok: true, items: [entry] });
  assert.equal((await prior).ok, false);
  assert.equal((await ask('pick', { key, frame: view.frame, x: .1, y: .1 })).ok, true);
  api.close();
  assert.equal(pages[0].closed, 1);
});

test('a late response cannot replace the snapshot of a different file', async t => {
  const { ask, panel, pages } = setup(t);
  const { key } = await ask('list');
  const waiting = wait();
  const read = panel.read;
  panel.read = () => waiting.promise;
  const prior = ask('open', { key, index: 0 });
  panel.read = read;
  const now = await ask('open', { key, index: 0 });
  waiting.resolve({ ok: true, ...entry, url: entry.path });
  assert.equal((await prior).ok, false);
  assert.equal(now.ok, true);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].closed, 0);
});

test('the next preview reclaims only marked work from an ended owner', async t => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const { previewProfile, discardProfile } = require('../../src/server/phone-points.cjs');
  const scratch = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'preview-cleanup-'));
  t.after(() => fs.rm(scratch, { recursive: true, force: true }));
  const left = await previewProfile(scratch);
  const alive = await previewProfile(scratch);
  const unowned = await fs.mkdtemp(path.join(path.dirname(left), 'page-1234-'));
  assert.equal((await fs.stat(left)).isDirectory(), true);
  await fs.writeFile(path.join(left, 'Cache'), 'temporary page');
  const next = await previewProfile(scratch, (pid, name) => pid === process.pid && name !== path.basename(left));
  await assert.rejects(fs.stat(left), { code: 'ENOENT' });
  for (const dir of [alive, next, unowned]) assert.ok((await fs.stat(dir)).isDirectory());
  await discardProfile(unowned, scratch);
  assert.ok((await fs.stat(unowned)).isDirectory());
});
