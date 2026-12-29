'use strict';
// The four status lights (renderer/sidebar/rail-status.cjs, 2026-12-29), in the order to act on them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { quietSince, railStatus } = require('../../src/renderer/sidebar/rail-status.cjs');

const NOW = Date.UTC(2026, 11, 29, 12), MIN = 60_000;
const light = (input) => railStatus({ now: NOW, ...input });
const kind = (input) => light(input).kind;

test('gold: an answer owed outranks everything, from either source', () => {
  assert.equal(kind({ runState: { kind: 'blocked' } }), 'blocked');
  assert.equal(kind({ runState: { kind: 'running', label: 'Working' }, attention: 'blocked' }), 'blocked');
  assert.equal(kind({ attention: 'blocked', dormant: true }), 'blocked');
});

test('blue: its turn, and the helpers and jobs it waits for, are the same light', () => {
  assert.equal(kind({ runState: { kind: 'running', label: 'Working' }, attention: 'finished' }), 'running');
  assert.equal(kind({ runState: { kind: 'background', label: 'waiting on 2 agents' }, attention: 'finished' }), 'running');
  assert.equal(kind({ runState: { kind: 'background', label: 'watching' }, sinceMs: NOW - 300 * MIN }), 'running', 'however long it takes');
});

test('green: finished and waiting, until it was seen and an hour went by', () => {
  const ready = { kind: 'ready' };
  assert.equal(kind({ runState: ready }), 'ready');
  assert.equal(kind({ runState: ready, sinceMs: NOW - 59 * MIN }), 'ready');
  assert.equal(kind({ runState: ready, sinceMs: NOW - 60 * MIN }), 'asleep');
  assert.equal(kind({ runState: ready, sinceMs: NOW - 300 * MIN, attention: 'finished' }), 'ready', 'nobody has looked yet');
  assert.equal(kind({ runState: ready, dormant: true, sinceMs: NOW - MIN }), 'ready', 'running again beats an old sleep');
});

test('grey: closed and asleep, seen or not, and the name says what is unread', () => {
  assert.equal(kind({ dormant: true }), 'asleep');
  assert.equal(kind({}), 'asleep');
  const unread = light({ attention: 'finished', dormant: true });
  assert.deepEqual([unread.kind, unread.unseen, unread.detail], ['asleep', true, 'Finished since you last looked']);
  assert.equal(light({ dormant: true }).unseen, false);
});

test('quiet is counted from the last word, or the end of the last turn when that is later', () => {
  assert.equal(quietSince({ lastActiveMs: 5, background: { lastTurnEndMs: 9 } }), 9);
  assert.equal(quietSince({ lastActiveMs: 5 }), 5);
  assert.equal(quietSince({}), null);
});

test('every state carries words for the tooltip and screen readers', () => {
  assert.equal(light({ runState: { kind: 'running', label: 'Compiling' } }).label, 'Working: Compiling');
  assert.equal(light({ runState: { kind: 'running', label: 'Working' } }).label, 'Working');
  assert.match(light({ dormant: true }).label, /^Asleep/);
  assert.equal(light({}).label, 'Not running');
  assert.equal(light({ runState: { kind: 'ready' }, sinceMs: NOW - 90 * MIN }).label, 'Quiet for over an hour');
  assert.equal(light({ runState: { kind: 'background', label: '2 tasks running', tooltip: 'npm test (bash, 3m)' } }).detail, 'npm test (bash, 3m)');
});

test('four lights and no other, in the same colors on every surface', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const desktop = read('src/renderer/styles.css'), tray = read('src/renderer/needs/needs-tray.css'), phone = read('web/src/styles.css');
  const rule = (css, selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, names]) => names.split(',').some((name) => name.trim() === selector)).map(([, , body]) => body).join(';');
  for (const [css, selector, color] of [
    [desktop, '.sr-d', '--live'], [desktop, '.sr-d.running', '--ac'], [desktop, '.sr-d.blocked', '--wait'], [desktop, '.sr-d.asleep', '--dormant'],
    [desktop, '.runstate-ready .runstate-dot', '--live'], [desktop, '.runstate-running .runstate-dot', '--ac'], [desktop, '.runstate-blocked .runstate-dot', '--wait'], [desktop, '.runstate-asleep .runstate-dot', '--dormant'],
    [tray, '.needs-dot', '--wait'], [tray, '.needs-dot.working', '--ac'], [tray, '.needs-dot.update', '--live'],
    [phone, '.session-dot.ready', '--live'], [phone, '.session-dot.running', '--ac'], [phone, '.session-dot.blocked', '--wait'], [phone, '.session-dot.asleep', '--dormant'],
    [phone, '.hdr-state-ready', '--live'], [phone, '.hdr-state-running', '--ac'], [phone, '.hdr-state-blocked', '--wait'], [phone, '.hdr-state-asleep', '--dormant'],
  ]) assert.match(rule(css, selector), new RegExp(`var\\(${color}\\)`), `${selector} is ${color}`);
  for (const css of [desktop, tray, phone]) assert.doesNotMatch(css, /75b9e8[^}]*\}\s*\.sr-d|\.(?:sr-d|needs-dot|session-dot|runstate|hdr-state)[^{}]*\{[^}]*(?:--finished|#75b9e8|#a98bff)/);
});
