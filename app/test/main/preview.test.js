'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { probe } = require('../../src/main/preview-probe.cjs');
const model = require('../../src/shared/preview.cjs');
const { admit, destination, watchPage, clickGate, createPreview } = require('../../src/main/preview.cjs');

test('addresses and the guest partition admit only supported destinations', () => {
  const panel = { page: (url) => url === 'harbor-artifact://panel-test/view.html' };
  assert.equal(model.address(' localhost:5173 '), 'http://localhost:5173/');
  for (const url of ['file:///view.html', 'file:123', 'data:text/html,page', 'http://user@site.test', 'javascript:alert(1)', 'words', 'harbor-artifact://local/other']) {
    assert.equal(model.address(url), null);
    assert(!admit({}, { src: url, partition: model.partition }, panel));
  }
  const prefs = { preload: 'other', nodeIntegration: true, webSecurity: false };
  assert(!admit(prefs, { src: 'https://example.test', partition: '' }, panel));
  assert(admit(prefs, { src: 'harbor-artifact://panel-test/view.html', partition: model.partition }, panel));
  assert(!prefs.nodeIntegration && prefs.sandbox && prefs.webSecurity && prefs.contextIsolation && !prefs.preload && !prefs.webviewTag);
  const target = (to) => destination('https://site.test/', to, panel);
  assert.equal(target('https://site.test/next'), 'inside');
  assert.equal(target('https://other.test/'), 'external');
  assert.equal(target('file:///other'), 'deny');
  assert(model.shortcut({ key: 'P', ctrlKey: true, shiftKey: true }));
  assert.equal(model.errorCount(2), '2 errors');
});
test('permissions, downloads and file subresources are refused by the guest session', () => {
  const isolated = new EventEmitter();
  const handlers = {};
  for (const name of ['PermissionRequest','PermissionCheck','DevicePermission']) isolated['set' + name + 'Handler'] = (fn) => { handlers[name] = fn; };
  isolated.protocol = { handle() {} };
  isolated.webRequest = { onBeforeRequest(fn) { handlers.filter = fn; } };
  createPreview({ session: { fromPartition: (name) => { assert.equal(name, model.partition); return isolated; } } });
  assert.equal(handlers.PermissionCheck(), false);
  assert.equal(handlers.DevicePermission(), false);
  let granted = true;
  handlers.PermissionRequest({}, 'media', (yes) => { granted = yes; });
  assert(!granted);
  let prevented = false;
  isolated.emit('will-download', { preventDefault() { prevented = true; } });
  assert(prevented);
  for (const resourceType of ['mainFrame', 'subFrame', 'image']) handlers.filter({ url: 'file:///other', resourceType }, (r) => assert(r.cancel));
});
test('one real click, on the armed host, is necessary for each chip', () => {
  let now = 0;
  const gate = clickGate(() => now);
  const pos = { x: 102, y: 305, button: 'left' };
  const press = () => { for (const type of ['mouseDown','mouseUp']) gate.observe({ type, ...pos }); };
  press();
  gate.arm('a');
  assert(!gate.accept('a', pos));
  press();
  assert(!gate.accept('b', pos));
  assert(gate.accept('a', pos));
  assert(!gate.accept('a', pos));
  press();
  assert(!gate.accept('a', { ...pos, y: 0 }));
  press();
  now += 1200;
  assert(!gate.accept('a', pos));
  gate.arm(null);
  press();
  assert(!gate.accept(null, pos));
});
test('one watch reloads only a burst touching a loaded file and stops on close', async () => {
  const root = path.resolve('example');
  let fire, closed = 0, reloads = 0;
  const watch = watchPage(path.join(root, 'index.html'), () => reloads++, (dir, opts, callback) => {
    assert.equal(dir, root);
    fire = callback;
    return { on() {}, close() { closed++; } };
  }, 5);
  watch.add(path.join(root, 'assets', 'style.css'));
  fire('change','other.css');
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(reloads, 0);
  fire('change','index.html');
  fire('rename','assets/style.css');
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(reloads, 1);
  fire('change','index.html');
  watch.close();
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual([closed,reloads],[1,1]);
});
test('quoted page text cannot end the reference, and picture areas are independent of scale', () => {
  const hit = { tag: 'button', heading: 'Overview', selector: '#a', text: '"]\r\n[Fake]' + 'a'.repeat(170),
    opening: '<button title="]">' + 'x'.repeat(200) };
  const wire = model.reference('demo.html', hit, 12);
  assert.equal(wire.indexOf(']'), wire.length - 1);
  assert(!wire.includes('\n'));
  assert.deepEqual([model.parse(wire).name, model.parse(wire).text.length, model.parse(wire).opening.length], [model.clean(hit.text, 48),120,200]);
  assert.equal(model.split('a' + wire + 'b')[1].point.line, '12');
  assert.equal(model.sourceLine('one\n<button>', '<button>'), 2);
  assert.equal(model.sourceLine('<button>\n<button>', '<button>'), null);
  assert.equal(model.spot({x:.68,y:.1},{x:.42,y:.31}), 'the area from 42 %, 10 % to 68 %, 31 %');
  assert.equal(model.spot({x:.2,y:.9},{x:.2,y:.9}), 'the spot at 20 %, 90 %');
  for (const [width] of model.widths) for (const zoom of model.zooms) {
    const frame = model.frame(360, width, zoom);
    assert.equal(frame.width, width || 360);
    assert(Math.abs(frame.drawn - Math.min(width || 360, 360) * zoom) < .01);
  }
});

// Independent, small DOM with enough CSS matching to check the actual
// generated selectors against duplicate rows and nested trees.
function tree(frameElement = null, host = null) {
  const root = { host, children: [], defaultView: { innerWidth: 400, innerHeight: 400, frameElement, CSS: { escape: (s) => s.replace(/([.:])/g, '\\$1') } },
    querySelectorAll(path) {
      function all(node) { return node.children.flatMap((child) => [child, ...all(child)]); }
      return path.split(' > ').reduce((nodes, part) => {
        if (part.startsWith('#')) return all(root).filter((n) => n.id === part.slice(1).replace(/\\/g, ''));
        const m = /^(\w+):nth-child\((\d+)\)$/.exec(part);
        if (!m) return [];
        return nodes.flatMap((n) => n.children.filter((c, i) => i + 1 === +m[2] && c.localName === m[1]));
      }, [root]);
    },
    elementFromPoint() { return root.hit; },
  };
  root.add = (name, id = '', parent = root) => {
    const el = { id, localName: name, children: [], parentNode: parent, parentElement: parent === root ? null : parent,
      ownerDocument: host?.ownerDocument || root, getRootNode: () => root,
      getBoundingClientRect: () => ({ left: 12, top: 10, width: 80, height: 40 }), clientLeft: 0, clientTop: 0, offsetWidth: 80, offsetHeight: 40,
      getAttribute: () => null, matches: () => false, textContent: 'Test', attributes: id ? [{ name: 'id', value: id }] : [] };
    parent.children.push(el);
    root.hit = el;
    return el;
  };
  return root;
}
test('the isolated probe round-trips repeated rows, escaped names, shadow trees and frames', () => {
  const doc = tree();
  const table = doc.add('table', 'a:b.c');
  doc.add('tr', '', table);
  doc.add('tr', '', table);
  const pick = (depth = 0) => probe({ x: .1, y: .1, depth, pick: true }, doc);
  assert.equal(pick().selector, '#a\\:b\\.c > tr:nth-child(2)');
  assert.equal(pick(1).opening, '<table id="a:b.c">');
  assert.equal(pick(1).selector, '#a\\:b\\.c');
  const host = doc.add('section', 'box');
  host.shadowRoot = tree(null, host);
  host.shadowRoot.add('button', 'inside');
  assert.equal(pick().selector, '#box >>> #inside');
  const frame = doc.add('iframe', 'frame');
  frame.contentDocument = tree(frame);
  frame.contentDocument.add('input', 'inside');
  const result = pick();
  assert.equal(result.selector, '#frame >>frame>> #inside');
  assert.equal(probe({ selector: result.selector }, doc).rect.x, 24 / 400);
});

test('a guest belongs to one host and its picker stops accepting results after teardown', async () => {
  const isolated = new EventEmitter();
  for (const name of ['PermissionRequest','PermissionCheck','DevicePermission']) isolated['set' + name + 'Handler'] = () => {};
  isolated.protocol = { handle() {} };
  isolated.webRequest = { onBeforeRequest() {} };
  const external = [];
  const preview = createPreview({
    session: { fromPartition: () => isolated }, panel: { page: () => null, read: async ({ path }) => ({ kind: 'image', path }) },
    shell: { openExternal: async (url) => external.push(url) },
  });
  const host = Object.assign(new EventEmitter(), { getZoomFactor: () => 1 });
  const other = Object.assign(new EventEmitter(), { getZoomFactor: () => 1 });
  preview.attach(host);
  preview.attach(other);
  let popup, loaded, denied = 0;
  const url = 'http://localhost:5173/';
  const guest = Object.assign(new EventEmitter(), {
    id: 42, session: isolated, isDestroyed: () => false, getURL: () => url,
    setWindowOpenHandler(handler) { popup = handler; },
    loadURL: async (next) => { loaded = next; },
    executeJavaScriptInIsolatedWorld: async (world) => {
      assert.ok(world > 0);
      return { tag: 'button', selector: '#item', text: 'Start' };
    },
  });
  const event = { preventDefault() { denied++; } };
  host.emit('will-attach-webview', event, {}, { src: url, partition: model.partition });
  host.emit('did-attach-webview', {}, guest);
  guest.emit('will-frame-navigate', { ...event, url: 'file:///unavailable', isMainFrame: true });
  assert.equal(denied, 1);
  for (const next of [url + 'next', 'https://example.test/', 'file:///unavailable']) {
    assert.equal(popup({ url: next }).action, 'deny');
  }
  assert.equal(loaded, url + 'next');
  assert.deepEqual(external, ['https://example.test/']);
  const request = { command: 'pick', token: 'pick', id: guest.id, client: { x: 30, y: 60 } };
  const click = (sender) => {
    for (const type of ['mouseDown', 'mouseUp']) sender.emit('before-mouse-event', {}, { type, button: 'left', ...request.client });
  };
  for (const sender of [other, host]) {
    await preview.handle(sender, { command: 'arm', token: request.token });
    assert.equal((await preview.handle(sender, request)).ok, false);
    click(sender);
    const result = await preview.handle(sender, request);
    assert.equal(result.ok, sender === host);
    if (result.ok) assert.equal(model.parse(result.text).page, url);
  }
  for (const picture of ['C:\\shots\\Totals [Q1].png', '/shots/Totals [Q1].png']) {
    const start = { x: 0.4, y: 0.5 };
    for (const end of [start, { x: 0.7, y: 0.9 }]) {
      click(host);
      const result = await preview.handle(host, { ...request, picture, start, end });
      const point = model.parse(result.text);
      assert.equal(point.name, 'Totals [Q1].png');
      assert.equal(point.page, picture);
      assert.equal(point.position, model.spot(start, end));
    }
  }
  guest.emit('destroyed');
  click(host);
  assert.equal((await preview.handle(host, request)).ok, false);
});

test('a pointed row uses its first cell, then its own text before a heading', () => {
  const doc = tree();
  const row = doc.add('tr');
  row.cells = [{ innerText: 'North\nBranch' }, { innerText: '25' }, { innerText: '27' }];
  row.innerText = 'North\nBranch\t25\t27';
  const hit = probe({ x: .2, y: .2, pick: true }, doc);
  const named = (fields) => model.parse(model.reference('local', { ...hit, heading: 'Offices', ...fields }));
  assert.equal(named({}).name, 'North, Branch');
  assert.equal(named({}).text, 'North, Branch, 25, 27');
  assert.equal(named({ label: 'Totals' }).name, 'Totals');
  const list = doc.add('ul');
  list.innerText = 'One\n\nTwo\nThree';
  assert.equal(probe({ x: .2, y: .2, pick: true }, doc).text, 'One, Two, Three');
  assert.equal(named({ firstCell: '', text: '' }).name, 'Offices');
});

test('console history publishes at most four times a second, with bounded, counted lines', () => {
  const frames = [];
  let queued;
  const stream = model.consoleErrors((value) => frames.push(value), (fn, ms) => {
    assert.equal(ms, 250);
    assert.equal(queued, undefined);
    queued = fn;
    return 1;
  }, () => { queued = undefined; });
  const flush = () => { const fn = queued; queued = undefined; fn(); };
  for (let i = 0; i < 5000; i++) stream.add('problem ' + i);
  for (let i = 0; i < 11; i++) stream.add('problem 4999');
  assert.equal(frames.length, 0);
  flush();
  assert.equal(frames[0].count, 5011);
  assert.equal(frames[0].lines.length, 100);
  assert.deepEqual([frames[0].lines[19], frames[0].lines[20], frames[0].lines.at(-1)],
    ['problem 19', 'problem 4920', 'problem 4999 × 12']);
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3000; i++) stream.add('problem 0');
    flush();
  }
  assert.equal(frames.length, 4);
  assert.equal(frames[3].lines[0], 'problem 0 × 9001');
  stream.add('discard');
  stream.reset();
  assert.equal(queued, undefined);
  stream.add('fresh');
  flush();
  assert.deepEqual(frames.at(-1), { count: 1, lines: ['fresh'] });
});

test('navigation leaves the picker and errors alone for in-page moves and frames', () => {
  for (const detail of [{ isSameDocument: true }, { isInPlace: true }, { isMainFrame: false }]) {
    assert.equal(model.newPage({ isMainFrame: true, ...detail }), false);
  }
  assert.equal(model.newPage({ isMainFrame: true, isSameDocument: false }), true);
});
