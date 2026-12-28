'use strict';

// Which chat the phone opens after it starts one. The next message goes there,
// so it is the pane the launch opened, or nothing: never the newest in the folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { component, nodes, webFile } = require('../support/jsx-component.js');
const { followedSessionId, moveDraft } = require('../../web/src/shell/session-follow.cjs');

const FOLDER = 'C:\\Toy';
const options = {
  profiles: [{ id: 'birch', label: 'Birch', provider: 'codex', isDefault: true }],
  defaults: { provider: 'codex', model: 'default' },
  providers: { codex: { models: [{ value: 'default' }] } },
};
const row = (id, paneId, provider = 'codex', extra = {}) => ({ id, paneId, provider, cwd: FOLDER, isLive: true, lastActiveMs: Date.now() + 1000, ...extra });
const modelOf = (rows) => ({ model: { projects: [{ label: 'Toy', sessions: rows }] } });

// `before` is what the phone listed when Start was pressed; `after` is what the
// server lists once the launch answered.
async function start(t, { launched, before = [], after = [], pushed = null }) {
  let listener = null;
  let started = false;
  const rpc = {
    getState: () => 'connected',
    onChannel: (channel, fn) => { if (channel === 'sidebar:update') listener = fn; return () => { listener = null; }; },
    call: async (method) => {
      if (method === 'new-session:options') return options;
      if (method === 'new-session:folder') return [FOLDER];
      if (method === 'new-session') { started = true; return launched; }
      if (method === 'sidebar:get-state') return modelOf(started ? [...before, ...after] : before);
      return null;
    },
  };
  const created = [];
  const props = { open: true, client: rpc, known: new Map(before.map((session) => [session.id, session])), onClose() {}, onCreated: (value) => created.push(value) };
  const sheet = component(webFile('newsession/NewSessionSheet.jsx'), 'NewSessionSheet');
  t.after(sheet.unmount);
  const tree = await sheet.settle(props);
  const done = nodes(tree).find((node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
  if (pushed) {
    for (let n = 0; n < 200 && !listener; n += 1) await new Promise((resolve) => setImmediate(resolve));
    for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(created.length, 0, 'it waits for the row of that pane');
    listener?.(modelOf([...before, ...after, ...pushed]));
  }
  await done;
  return created[0]?.sessionId ?? null;
}

test('the chat that opens is the one in the pane the launch named', async (t) => {
  const opened = await start(t, {
    launched: { sessionId: null, paneId: 'p9' },
    before: [row('old-codex', 'p1')],
    after: [row('busier-claude', 'p2', 'claude', { lastActiveMs: Date.now() + 60_000 })],
    pushed: [row('live:p9', 'p9')],
  });
  assert.equal(opened, 'live:p9');
});

test('a server that names no pane is matched only by the one chat it can be', async (t) => {
  const opened = await start(t, {
    launched: { sessionId: null },
    before: [row('old-codex', 'p1')],
    after: [row('claude-there', 'p2', 'claude'), row('live:p9', 'p9')],
  });
  assert.equal(opened, 'live:p9');
});

test('a server that names no pane and two new chats in the folder opens neither', async (t) => {
  const opened = await start(t, {
    launched: { sessionId: null },
    before: [row('old-codex', 'p1')],
    after: [row('live:p8', 'p8'), row('live:p9', 'p9')],
  });
  assert.equal(opened, null);
});

test('a claude launch still opens the id Harbor minted', async (t) => {
  assert.equal(await start(t, { launched: { sessionId: 'minted', paneId: 'p9' } }), 'minted');
});

test('a chat opened before it had an id follows its pane to the id it gets', () => {
  const list = (...rows) => new Map(rows.map((session) => [session.id, session]));
  assert.equal(followedSessionId('live:p9', list(row('real', 'p9'), row('other', 'p1'))), 'real');
  assert.equal(followedSessionId('pane:p9', list(row('live:p9', 'p9'))), 'live:p9');
  assert.equal(followedSessionId('live:p9', list(row('live:p9', 'p9'))), null, 'still listed under its own name');
  assert.equal(followedSessionId('live:p9', list(row('other', 'p1'))), null);
  assert.equal(followedSessionId('real', list(row('other', 'p1'))), null, 'a real id is never moved');
  const store = new Map([['harbor-draft:live:p9', 'half a message']]);
  moveDraft({ getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) }, 'live:p9', 'real');
  assert.deepEqual([...store], [['harbor-draft:real', 'half a message']]);
});

test('the shell follows the pane, and shows the list when no chat can be named', () => {
  const shell = fs.readFileSync(webFile('shell/AppShell.jsx'), 'utf8');
  assert.match(shell, /followedSessionId\(activeId, sessionsById\)/);
  assert.match(shell, /known=\{sessionsById\}/);
  assert.match(shell, /else setBrowseOpen\(true\)/);
});
