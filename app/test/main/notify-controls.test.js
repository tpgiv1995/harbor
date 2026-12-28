'use strict';
// Notifications a person controls: off, muted per window, clicked, and fed by the
// CLI's own status and by the questions Harbor holds. Off and muted are the two
// sides of the same check, so each case also proves the toast that does come.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createNotifier, createWindowStatus } = require('../../src/main/notify.js');
const { createMutedSessions, MAX_MUTED } = require('../../src/main/muted-sessions.js');
const { createPlatform } = require('../../src/main/platform/index.js');

function setup(t, options = {}) {
  const toasts = [];
  const badges = [];
  const state = { suppressed: new Set(), panes: new Map(), focused: null };
  const notifier = createNotifier({
    notify: (_title, body, about) => toasts.push([body, about.paneId]),
    setBadgeCount: (count) => badges.push(count),
    isSuppressed: (paneId) => state.suppressed.has(paneId),
    getPaneState: (paneId) => state.panes.get(paneId) || null,
    isWindowFocused: () => state.focused !== null,
    getFocusedPaneId: () => state.focused,
    ...options,
  });
  t.after(() => notifier.destroy());
  const say = (pane_id, agent_status, rest = {}) => notifier.onAgentStatusChanged({ data: { pane_id, agent_status, title: `Session ${pane_id}`, ...rest } });
  return { notifier, toasts, badges, state, say };
}

test('off or muted means no toast and no badge, also when switched off while one is due', (t) => {
  const { notifier, toasts, badges, state, say } = setup(t);
  state.suppressed.add('a');
  for (const pane of ['a', 'b']) { say(pane, 'working'); say(pane, 'idle'); }
  notifier._flushNow();
  assert.deepEqual(toasts, [['Session b finished', 'b']]);
  assert.equal(Math.max(...badges), 1);
  // Switched on again: what was skipped stays skipped, what comes next is told.
  state.suppressed.clear();
  notifier.onBackgroundChanged();
  notifier._flushNow();
  assert.equal(toasts.length, 1);
  say('a', 'working');
  say('a', 'idle');
  state.suppressed.add('a');
  notifier._flushNow();
  assert.equal(toasts.length, 1, 'switched off inside the five seconds');
  assert.equal(badges.at(-1), 1, 'b is still unseen, a is not counted');
});

test('a prompt says what it waits for, is not held back by work, and a click opens the window that needs you', (t) => {
  const { notifier, toasts, state, say } = setup(t);
  state.panes.set('b', { background: true, working: true });
  state.panes.set('worker', { delegatedBy: 'parent' });
  for (const pane of ['a', 'b', 'worker']) say(pane, 'working');
  say('a', 'idle');
  say('b', 'blocked', { waiting_for: 'permission prompt' });
  say('worker', 'blocked');
  notifier._flushNow();
  assert.deepEqual(toasts, [['1 session finished · 1 needs you', 'b']]);
  say('b', 'working');
  say('b', 'blocked', { waiting_for: 'permission prompt' });
  notifier._flushNow();
  assert.deepEqual(toasts[1], ['Session b needs you: permission prompt', 'b']);
});

test('answering a prompt takes its badge away; an unseen finish keeps its own', (t) => {
  const { notifier, badges, say } = setup(t);
  for (const pane of ['a', 'b']) say(pane, 'working');
  say('a', 'blocked');
  say('b', 'idle');
  notifier._flushNow();
  assert.equal(badges.at(-1), 2);
  say('a', 'working');
  assert.equal(badges.at(-1), 1);
});

test('a question Harbor holds is a prompt, although Claude itself says it is working', (t) => {
  const { notifier, toasts, state, say } = setup(t);
  state.panes.set('a', { title: 'Named by the rail' });
  notifier.onAsksChanged([{ sessionId: 's', paneId: 'a', workspaceId: 'w' }, { sessionId: 'elsewhere', paneId: null }]);
  say('a', 'working');
  notifier.onAsksChanged([{ sessionId: 's', paneId: 'a', workspaceId: 'w' }]);
  notifier._flushNow();
  assert.deepEqual(toasts, [['Named by the rail needs you', 'a']]);
  // Answered, and the turn ends.
  notifier.onAsksChanged([]);
  say('a', 'idle');
  notifier._flushNow();
  assert.deepEqual(toasts[1], ['Session a finished', 'a']);
  // Answered before the toast was due: nothing to say.
  notifier.onAsksChanged([{ paneId: 'a' }]);
  notifier.onAsksChanged([]);
  notifier._flushNow();
  assert.equal(toasts.length, 2);
});

test('the window you are looking at says nothing', (t) => {
  const { notifier, toasts, state, say } = setup(t);
  state.focused = 'a';
  for (const pane of ['a', 'b']) { say(pane, 'working'); say(pane, 'idle'); }
  notifier._flushNow();
  assert.deepEqual(toasts, [['Session b finished', 'b']]);
});

test('muted sessions survive a restart, and the file cannot grow without end', async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-muted-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state', 'muted-sessions.json');
  const muted = createMutedSessions({ file });
  muted.set('one', true);
  muted.set('two', true);
  muted.set('one', false);
  muted.set('', true);
  await muted.set(null, true);
  assert.deepEqual([await muted.list(), createMutedSessions({ file }).has('two'), muted.has('one')], [['two'], true, false]);
  for (let n = 0; n < MAX_MUTED + 5; n += 1) await muted.set(`s${n}`, true);
  assert.equal((await createMutedSessions({ file }).list()).length, MAX_MUTED);
  fs.writeFileSync(file, 'not json');
  assert.deepEqual(await createMutedSessions({ file }).list(), []);
});

test('a clicked notification calls back once, and one without a click handler needs none', () => {
  const shown = [];
  class Notification extends EventEmitter {
    constructor(options) { super(); this.options = options; }

    show() { shown.push(this); }
  }
  const platform = createPlatform(process.platform, { electron: { Notification, clipboard: {}, nativeImage: {} } });
  let clicks = 0;
  platform.notify('Harbor', 'A finished', { onClick: () => { clicks += 1; } });
  platform.notify('Harbor', 'plain');
  shown[0].emit('click');
  assert.deepEqual([shown.map((item) => item.options.body), clicks, shown[1].listenerCount('click')], [['A finished', 'plain'], 1, 0]);
});

test('an open Codex window tells each change once, and a resumed pane starts over', () => {
  const told = [];
  const say = createWindowStatus((event) => told.push([event.data.pane_id, event.data.agent_status]));
  say('s', { working: true }); // no pane yet
  say('s', { paneId: 'a', asks: false });
  say('s', { working: true });
  say('s', { paneId: 'a', asks: true });
  say('s', { working: true }); // the turn is still open while it asks
  say('s', { paneId: 'a', asks: false });
  say('s', { working: false });
  say('s', { paneId: 'b', asks: false });
  say('other', { paneId: 'c', asks: true }); // nothing written yet: the question is told all the same
  assert.deepEqual(told, [['a', 'working'], ['a', 'blocked'], ['a', 'working'], ['a', 'idle'], ['b', 'idle'], ['c', 'blocked']]);
});
