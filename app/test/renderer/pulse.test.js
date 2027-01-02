'use strict';
// The pulse of a working dot (renderer/pulse.js): one timer for all, none when there is nothing to show.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FILE = path.join(__dirname, '../../src/renderer/pulse.js');
let reduce = false, observer;
globalThis.matchMedia = () => ({ matches: reduce });
globalThis.document = { hidden: false, addEventListener(name, fn) { this[name] = fn; } };
globalThis.IntersectionObserver = class {
  constructor(fn) { this.fn = fn; this.watched = new Set(); observer = this; }
  observe(dot) { this.watched.add(dot); }
  unobserve(dot) { this.watched.delete(dot); }
  show(dot, isIntersecting = true) { this.fn([{ target: dot, isIntersecting }]); }
};
const dot = () => ({ style: {} });
let count = 0;
async function load(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  reduce = false; document.hidden = false;
  // A fresh copy for each test: the module keeps the one timer.
  return import(`${pathToFileURL(FILE).href}?copy=${count += 1}`);
}

const shown = (one) => Math.round(Number(one.style.opacity) * 100) / 100;
test('five steps down, a hold, five up, a hold, and every dot shows the same', async (t) => {
  const { pulse, pulseState } = await load(t);
  const a = dot(), b = dot();
  pulse(a); pulse(b);
  assert.equal(pulseState().running, false, 'nothing runs before a dot is in sight');
  observer.show(a); observer.show(b);
  const values = [shown(a)];
  for (let i = 0; i < 4; i += 1) { t.mock.timers.tick(50); values.push(shown(a)); }
  assert.deepEqual(values, [0.9, 0.8, 0.7, 0.6, 0.5]);
  assert.equal(b.style.opacity, a.style.opacity);
  t.mock.timers.tick(1299);
  assert.equal(shown(a), 0.5, 'it holds');
  t.mock.timers.tick(1);
  for (let i = 0; i < 4; i += 1) t.mock.timers.tick(50);
  assert.equal(shown(a), 1);
  assert.ok(Number(a.style.opacity) < 1, 'never quite 1: crossing it costs');
  const late = dot(); pulse(late); observer.show(late);
  assert.equal(late.style.opacity, a.style.opacity, 'one that comes later joins in step');
});

test('no timer when nothing works, when it is scrolled away, or when the window is hidden', async (t) => {
  const { pulse, restPulse, pulseState } = await load(t);
  const a = dot();
  const off = pulse(a); observer.show(a);
  assert.deepEqual(pulseState(), { dots: 1, running: true });
  observer.show(a, false);
  assert.deepEqual(pulseState(), { dots: 0, running: false });
  observer.show(a);
  restPulse(true);
  assert.equal(pulseState().running, false);
  assert.equal(a.style.opacity, '', 'a resting dot is a full one');
  t.mock.timers.tick(10_000);
  assert.equal(a.style.opacity, '');
  restPulse(false);
  assert.equal(pulseState().running, true);
  document.hidden = true; document.visibilitychange();
  assert.equal(pulseState().running, false);
  document.hidden = false; document.visibilitychange();
  off();
  assert.deepEqual(pulseState(), { dots: 0, running: false });
  assert.deepEqual([a.style.opacity, a.style.willChange, observer.watched.size], ['', '', 0]);
});

test('somebody who asked their computer for less motion gets a still dot', async (t) => {
  const { pulse, pulseState } = await load(t);
  reduce = true;
  const a = dot(); pulse(a); observer.show(a);
  assert.deepEqual(pulseState(), { dots: 0, running: false });
});

test('only a working dot pulses, and nothing else in either client is moved by a timer', () => {
  const root = path.join(__dirname, '../..');
  const uses = [];
  const walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.jsx$/.test(entry.name)) for (const line of fs.readFileSync(full, 'utf8').split('\n')) if (/ref=\{[^}]*\bpulse\b/.test(line)) uses.push([path.relative(root, full).replace(/\\/g, '/'), line.trim()]);
  } };
  walk(path.join(root, 'src/renderer')); walk(path.join(root, 'web/src'));
  assert.deepEqual([...new Set(uses.map(([file]) => file))].sort(), ['src/renderer/needs/NeedsTray.jsx', 'src/renderer/sidebar/Sidebar.jsx', 'src/renderer/stage/SessionTile.jsx', 'web/src/rail/SessionRow.jsx', 'web/src/shell/AppShell.jsx', 'web/src/shell/SessionMeta.jsx']);
  for (const [file, line] of uses) assert.match(line, /=== '(running|background)' \? pulse : undefined|needs-dot working/, file);
});
