'use strict';

// Editing and reordering Harbor's own queue: messages not yet typed. Every
// refusal leaves the queue as it was, and what is typed later is what the queue
// says now.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { realTmpDir } = require('../support/real-tmpdir.js');
const { createSessionSend, createLinkRegistry } = require('../../src/main/session-send.js');

const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-queue-edit-test-'));
// The send log is written without being waited for: give it a moment, or it
// puts the folder back after this removed it.
test.after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 300));
  fs.rmSync(dir, { recursive: true, force: true });
});
const tick = () => new Promise((resolve) => setImmediate(resolve));

// A pane whose first screen read hangs, so the first message stays "sending"
// and the rest wait behind it.
// Released after the test even when an assertion fails: a held send keeps its
// pane lock open, and the run would hang instead of failing.
async function held(t, texts) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let reads = 0;
  let draft = ''; // the prompt box shows what was typed, as the send gate requires
  const typed = [];
  const rule = '\u2500'.repeat(60);
  const send = createSessionSend({
    snapshot: async () => ({ panes: [{ pane_id: 'p1', workspace_id: 'w1' }], workspaces: [{ workspace_id: 'w1', label: 'x' }] }),
    readPane: async () => { reads += 1; if (reads === 1) await gate; return `conversation\n${rule}\n\u276f ${draft}\n${rule}`; },
    terminalBridge: {
      getState: () => ({ controlledPaneId: 'p1' }),
      requestFocusPane: async () => ({ ok: true }),
      sendInput: (_id, text) => {
        typed.push(text);
        draft = text === '\r' ? '' : draft + text.replace(/\x1b\[20[01]~/g, '');
        return { ok: true };
      },
      ensureDialogSize: async () => ({ ok: true }),
    },
    launchActions: { resumeSession: async () => {} },
    getSessionMeta: async () => ({}),
    links: createLinkRegistry(),
    projectLabelForCwd: () => 'x',
    setXClipboardImage: async () => {},
    sleep: async () => {},
    sendLogFile: path.join(dir, `q-${Math.random().toString(36).slice(2)}`, 'send-log.jsonl'),
  });
  const statuses = [];
  send.emitter.on('status', (value) => statuses.push(value));
  const done = [];
  for (const entry of texts) {
    const payload = typeof entry === 'string' ? { text: entry } : entry;
    done.push(send.send({ sessionId: 's', pane: { paneId: 'p1' }, ...payload }).catch((error) => error));
    await tick();
  }
  const ids = () => send.getQueueState('s').items.map((item) => item.id);
  const words = () => send.getQueueState('s').items.map((item) => item.text);
  const finish = async () => { release(); await Promise.all(done); return typed.filter((t) => t !== '\r').map((t) => t.replace(/\x1b\[20[01]~/g, '')); };
  t.after(finish);
  return { send, statuses, ids, words, finish };
}

test('the queue says each message whole, how many pictures it has and whether it is another session\'s', async (t) => {
  const long = `a long message ${'x'.repeat(200)}`;
  const q = await held(t, ['first', long, { text: 'from an agent', strictTarget: false, images: [] }, { text: '[from: Atlas] hello' }]);
  const items = q.send.getQueueState('s').items;
  assert.equal(items[1].text, long);
  assert.equal(items[1].images, 0);
  assert.equal(items[1].peer, false);
  assert.equal(items[3].peer, true);
  await q.finish();
});

test('an edit keeps the place, goes out on the status event and is what gets typed', async (t) => {
  const q = await held(t, ['first', 'second', 'third']);
  const [, second] = q.ids();
  const before = q.statuses.at(-1);
  assert.deepEqual(q.send.editQueued('s', second, 'second, better'), { ok: true, was: 'second' });
  const after = q.statuses.at(-1);
  assert.equal(after.phase, before.phase, 'the line on screen does not change');
  assert.equal(after.detail, before.detail);
  assert.equal(after.queue.items[1].text, 'second, better');
  assert.equal(after.queue.items[1].textPreview, 'second, better');
  assert.deepEqual(await q.finish(), ['first', 'second, better', 'third']);
});

test('the message being typed cannot be edited or moved, and nothing changes', async (t) => {
  const q = await held(t, ['first', 'second']);
  const [first] = q.ids();
  const events = q.statuses.length;
  assert.deepEqual(q.send.editQueued('s', first, 'other'), { ok: false, reason: 'It is being sent now' });
  assert.deepEqual(q.send.moveQueued('s', first, 1), { ok: false, reason: 'It is being sent now' });
  assert.deepEqual(q.words(), ['first', 'second']);
  assert.equal(q.statuses.length, events);
  assert.deepEqual(await q.finish(), ['first', 'second']);
});

test('an empty edit is refused unless pictures stay with it, and a gone message says so', async (t) => {
  const q = await held(t, ['first', 'second', { text: 'with a picture', images: ['C:\\work\\a.png'] }]);
  const [, second, third] = q.ids();
  assert.match(q.send.editQueued('s', second, '   ').reason, /Use Remove/);
  assert.equal(q.words()[1], 'second');
  assert.equal(q.send.editQueued('s', third, '').ok, true);
  assert.equal(q.send.getQueueState('s').items[2].images, 1, 'the picture stays');
  q.send.cancelQueued('s', second);
  assert.deepEqual(q.send.editQueued('s', second, 'x'), { ok: false, reason: 'That message is no longer waiting' });
  q.send.cancelQueued('s', third);
  await q.finish();
});

test('another session\'s message is left as written', async (t) => {
  const q = await held(t, ['first', { text: 'agent says', strictTarget: true }]);
  const [, agent] = q.ids();
  assert.match(q.send.editQueued('s', agent, 'changed').reason, /another session/);
  assert.equal(q.words()[1], 'agent says');
  q.send.cancelQueued('s', agent);
  await q.finish();
});

test('moving reorders what is typed, and never passes the one being sent or the end', async (t) => {
  const q = await held(t, ['first', 'second', 'third']);
  const [, second, third] = q.ids();
  assert.deepEqual(q.send.moveQueued('s', second, -1), { ok: false, reason: 'It already goes next' });
  assert.deepEqual(q.send.moveQueued('s', third, 1), { ok: false, reason: 'It is already last' });
  assert.equal(q.send.moveQueued('s', third, -2).ok, false);
  assert.deepEqual(q.words(), ['first', 'second', 'third']);
  assert.deepEqual(q.send.moveQueued('s', third, -1), { ok: true });
  assert.deepEqual(q.statuses.at(-1).queue.items.map((i) => i.text), ['first', 'third', 'second']);
  assert.deepEqual(await q.finish(), ['first', 'third', 'second']);
});
