'use strict';

// What waits to be sent, as QueueList draws it: order, words and which actions
// each row may offer.

const test = require('node:test');
const assert = require('node:assert/strict');

const { queueItems, queueView, editKey, editVerdict } = require('../../src/renderer/stage/queue-model.cjs');

const held = (id, text, extra = {}) => ({ id, where: 'agent', text, images: 0, state: 'waiting', fromPeer: false, ...extra });
const own = (id, text, extra = {}) => ({ id, where: 'harbor', text, images: 0, state: 'queued', fromPeer: false, ...extra });

test('nothing waiting draws nothing', () => {
  assert.equal(queueView({ items: [] }), null);
});

test('Claude\'s messages go first, and only the first says it goes next', () => {
  const view = queueView({ items: [own('s1', 'mine later'), held('b1', 'already with Claude')] });
  assert.equal(view.title, '2 waiting');
  assert.deepEqual(view.rows.map((r) => [r.id, r.tag]), [['b1', 'goes next'], ['s1', null]]);
});

test('where a message waits is said only when the two places are mixed', () => {
  const mixed = queueView({ items: [held('b1', 'a'), own('s1', 'b')] });
  assert.deepEqual(mixed.rows.map((r) => r.held), ['Claude has it', null]);
  assert.equal(mixed.note, null);
  const all = queueView({ items: [held('b1', 'a'), held('b2', 'b')] });
  assert.deepEqual(all.rows.map((r) => r.held), [null, null]);
  assert.equal(all.note, 'Claude has them');
});

test('the message being sent offers nothing; a waiting one can be edited, moved and removed', () => {
  const view = queueView({ items: [own('s1', 'a', { state: 'sending' }), own('s2', 'b'), own('s3', 'c')] });
  assert.equal(view.rows[0].tag, 'being sent');
  assert.deepEqual(view.rows[0].actions, []);
  assert.deepEqual(view.rows[1].actions, ['edit', 'remove'], 'it cannot pass the one being sent');
  assert.deepEqual(view.rows[2].actions, ['edit', 'up', 'remove']);
});

test('one message with Claude has Take back on its row; several have one Take all back', () => {
  const one = queueView({ items: [held('b1', 'a')] });
  assert.deepEqual(one.rows[0].actions, ['takeback']);
  assert.equal(one.takeBackAll, null);
  const two = queueView({ items: [held('b1', 'a'), held('b2', 'b')] });
  assert.deepEqual(two.rows.flatMap((r) => r.actions), []);
  assert.equal(two.takeBackAll, 'Take all back');
});

test('another session\'s message is named and offers no edit, remove or take back', () => {
  const view = queueView({ items: [held('b1', 'done', { fromPeer: true, peerName: 'Atlas' }), own('s1', '[from: Ledger] ready', { fromPeer: true })] });
  assert.deepEqual(view.rows.map((r) => r.from), ['From Atlas', 'From Ledger']);
  assert.equal(view.rows[1].line, 'ready');
  assert.deepEqual(view.rows.flatMap((r) => r.actions), []);
  assert.equal(view.takeBackAll, null);
});

test('a message with a picture can be taken back like any other', () => {
  const view = queueView({ items: [held('b1', '[Image #3] see this')] });
  assert.equal(view.rows[0].line, 'see this');
  assert.equal(view.rows[0].pictureText, '1 picture');
  assert.deepEqual(view.rows[0].actions, ['takeback']);
  assert.equal(view.hint, null);
});

test('another program shows what it holds and offers no take back', () => {
  const view = queueView({ items: [held('b1', 'a')], agentName: 'Codex' });
  assert.equal(view.note, 'Codex has it');
  assert.deepEqual(view.rows[0].actions, []);
  assert.match(view.hint, /a message Codex holds, open the >_ terminal/);
});

test('the first line is the row and the whole message is its title', () => {
  const [row] = queueView({ items: [own('s1', '\nfirst line\nsecond line')] }).rows;
  assert.equal(row.line, 'first line');
  assert.equal(row.full, 'first line\nsecond line');
  assert.equal(queueView({ items: [own('s1', '', { images: 2 })] }).rows[0].line, 'Pictures, no words');
});

test('more than three rows fold, and open again', () => {
  const items = ['a', 'b', 'c', 'd', 'e'].map((t) => own(t, t));
  const shut = queueView({ items });
  assert.equal(shut.rows.length, 3);
  assert.deepEqual(shut.fold, { label: 'Show 2 more', open: false });
  const open = queueView({ items, expanded: true });
  assert.equal(open.rows.length, 5);
  assert.equal(open.fold.label, 'Show fewer');
  assert.equal(queueView({ items: items.slice(0, 3) }).fold, null);
});

test('an open row is a field; if its message goes out, the typed words stay', () => {
  const items = [own('s1', 'a'), own('s2', 'b')];
  const view = queueView({ items, editing: { id: 's2', draft: 'b better' } });
  assert.equal(view.rows[1].edit.draft, 'b better');
  assert.equal(view.rows[1].edit.locked, null);
  assert.deepEqual(view.rows[1].actions, []);
  const sending = queueView({ items: [own('s2', 'b', { state: 'sending' })], editing: { id: 's2', draft: 'b better' } });
  assert.match(sending.rows[0].edit.locked, /already being sent/);
  const gone = queueView({ items: [], editing: { id: 's2', draft: 'b better' } });
  assert.equal(gone.title, 'Nothing waiting');
  assert.equal(gone.rows[0].edit.draft, 'b better');
  assert.match(gone.rows[0].edit.locked, /already went out/);
});

test('Enter saves, Shift+Enter is a new line, Escape leaves it', () => {
  assert.equal(editKey({ key: 'Enter' }), 'save');
  assert.equal(editKey({ key: 'Enter', shiftKey: true }), null);
  assert.equal(editKey({ key: 'Escape' }), 'cancel');
  assert.equal(editKey({ key: 'Enter', isComposing: true }), null);
  assert.equal(editKey({ key: 'a' }), null);
});

test('saving nothing new just closes; an empty message without pictures is not saved', () => {
  assert.deepEqual(editVerdict({ original: 'a', draft: 'a' }), { action: 'close' });
  assert.equal(editVerdict({ original: 'a', draft: '  ' }).action, 'stay');
  assert.deepEqual(editVerdict({ original: 'a', draft: '', pictures: 1 }), { action: 'save', text: '' });
  assert.deepEqual(editVerdict({ original: 'a', draft: 'b' }), { action: 'save', text: 'b' });
});

test('items come from Harbor\'s queue and from the blocks Claude still holds, once each', () => {
  const items = queueItems({
    blocks: [
      { key: 'b1', kind: 'user', text: 'with Claude', queued: true, queueState: 'waiting' },
      { key: 'b2', kind: 'user', text: 'already read', queued: true, queueState: 'delivered' },
      { key: 'b3', kind: 'user', text: 'being typed', queued: true, queueState: 'waiting' },
      { key: 'b4', kind: 'user', text: 'hi', queued: true, queueState: 'waiting', peer: true, peerFrom: 'Atlas' },
    ],
    sendQueue: { items: [
      { id: 'send-1', status: 'sending', text: 'being typed' },
      { id: 'send-2', status: 'queued', text: 'next one', images: 1, peer: false },
      { id: 'send-3', status: 'queued', text: '', images: 0 },
    ] },
  });
  assert.deepEqual(items.map((i) => [i.id, i.where]), [['b1', 'agent'], ['b3', 'agent'], ['b4', 'agent'], ['send-2', 'harbor']]);
  assert.equal(items[2].peerName, 'Atlas');
  assert.equal(items[3].images, 1);
});

test('a terminal send status cannot leave its old sending row in the waiting list', () => {
  const { queueItems } = require('../../src/renderer/stage/queue-model.cjs');
  const sendQueue = { items: [{ id: 'a', text: 'first', status: 'sending' }, { id: 'b', text: 'second', status: 'queued' }] };
  assert.deepEqual(queueItems({ sendQueue, phase: 'sent' }).map((item) => item.id), ['b']);
});
