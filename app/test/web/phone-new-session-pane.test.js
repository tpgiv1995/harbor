'use strict';

// Which chat the phone opens after it starts one. The next message goes there,
// so it is the pane the launch opened, or nothing: never the newest in the folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { component, nodes, webFile } = require('../support/jsx-component.js');
const { followedSessionId, moveDraft, goesAlong, chatMount } = require('../../web/src/shell/session-follow.cjs');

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
  const switched = list({ ...row('next', 'p9'), provider: 'gemini' }, row('old', null));
  assert.equal(followedSessionId('old', switched, { id: 'old', paneId: 'p9', provider: 'gemini' }), 'next');
  const direct = { provider: 'claude', paneId: 'p9', claudeLine: true };
  const prior = { ...direct, id: 'old' };
  const after = { ...direct, id: 'new' };
  assert.equal(followedSessionId('old', list(after, row('old', null)), prior), 'new');
  assert.equal(followedSessionId('old', list({ ...after, claudeLine: false }), prior), null);
  assert.equal(followedSessionId('old', list(after, row('old', 'p2')), prior), null);
  const mount = chatMount(null, prior, 'old');
  assert.equal(chatMount(mount, after, 'new').key, mount.key);
  assert.notEqual(chatMount(mount, after, 'new', 'draft').key, mount.key);
  const store = new Map([['harbor-draft:live:p9', 'half a message']]);
  moveDraft({ getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) }, 'live:p9', 'real');
  assert.deepEqual([...store], [['harbor-draft:real', 'half a message']]);
  store.set('harbor-draft:live:p9', 'Check the totals.');
  moveDraft({ getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) }, 'live:p9', 'real');
  assert.deepEqual([...store], [['harbor-draft:real', 'Check the totals.\n\nhalf a message']], 'neither is lost, and what is being written comes first');
});

test('the shell follows the pane, and shows the list when no chat can be named', () => {
  const shell = fs.readFileSync(webFile('shell/AppShell.jsx'), 'utf8');
  assert.match(shell, /followedSessionId\(openId, sessionsById,/);
  assert.match(shell, /known=\{sessionsById\}/);
  assert.match(shell, /else setBrowseOpen\(true\)/);
});

test('words in a Gemini window go along when it shows another conversation, and nowhere else', () => {
  const at = { provider: 'gemini', from: 'p1', to: 'p1', waiting: '' };
  assert.equal(goesAlong(at), true);
  assert.equal(goesAlong({ ...at, to: 'p2' }), false, 'another window');
  assert.equal(goesAlong({ ...at, from: null, to: null }), false, 'two sessions without a window');
  assert.equal(goesAlong({ ...at, waiting: 'half a thought' }), false, 'that one has a draft of its own');
  assert.equal(goesAlong({ ...at, provider: 'claude' }), false);
});

test('the chat screen stays when a Gemini window goes on to another conversation, and is built anew for another chat', () => {
  const first = chatMount(null, { provider: 'gemini', paneId: 'p1' }, 'a');
  const gone = chatMount(first, { provider: 'gemini' }, 'a'); // its row loses the window a moment before the next one has it
  const next = chatMount(gone, { provider: 'gemini', paneId: 'p1' }, 'b');
  assert.deepEqual([first.key, gone.key, next.key], ['chat:a:1', 'chat:a:1', 'chat:a:1']);
  assert.equal(chatMount(next, { provider: 'gemini', paneId: 'p2' }, 'c').key, 'chat:c:2');
  assert.equal(chatMount(next, { provider: 'claude', paneId: 'p1' }, 'd').key, 'chat:d:2');
  assert.equal(chatMount(gone, { provider: 'gemini', paneId: 'p1' }, 'b', 'half a thought').key, 'chat:b:2', 'two drafts have no place in one box');
  assert.equal(chatMount(chatMount(next, undefined, 'old'), { provider: 'gemini', paneId: 'p1' }, 'b').key, 'chat:b:3', 'by way of another chat');
  assert.equal(chatMount(next, { provider: 'gemini' }, 'a').key, 'chat:a:2', 'the box that began under a is b\'s now: going back to a builds another');
});

test('a new chat that gets its name keeps its box, in every provider\'s window', () => {
  for (const provider of ['claude', 'codex', 'gemini']) {
    const first = chatMount(null, undefined, 'pane:p1');
    const listed = chatMount(first, { provider, paneId: 'p1' }, 'live:p1');
    const named = chatMount(listed, { provider, paneId: 'p1' }, 'real');
    assert.deepEqual([listed.key, named.key, named.id], [first.key, first.key, 'real'], provider);
    assert.notEqual(chatMount(listed, { provider, paneId: 'p1' }, 'real', 'words of its own').key, first.key);
    assert.notEqual(chatMount(listed, { provider, paneId: 'p2' }, 'other').key, first.key);
    assert.equal(chatMount(named, { provider, paneId: 'p1' }, 'next').key === first.key, provider === 'gemini', 'afterwards only Gemini goes on');
  }
});

test('only the message box outlives a switch: the conversation, its questions, and its plan are built per session', () => {
  const shell = fs.readFileSync(webFile('shell/AppShell.jsx'), 'utf8');
  const screen = shell.slice(shell.indexOf('export function SessionScreen'), shell.indexOf('function SessionBody'));
  assert.match(screen, /<SessionBody key=\{id\}/);
  assert.doesNotMatch(screen, /useTranscript|useHookAsks|AskCard|HookPrompt|PlanCard/);
});

test('a message on its way is found under every name its chat has had', () => {
  const way = require('../../web/src/composer/on-their-way.cjs');
  const [first, second] = [{}, {}];
  way.leave('pane:p1', first);
  way.rename('pane:p1', 'live:p1');
  way.rename('live:p1', 'real');
  assert.equal(way.take('pane:p1'), null);
  assert.equal(way.take('real'), first);
  way.leave('live:p1', first); // the box under the old name goes after the chat was renamed
  assert.equal(way.end(second), null);
  assert.equal(way.end(first), 'real');
  // The same window without a name once more, and then another conversation.
  way.current('live:p1');
  way.leave('live:p1', second);
  assert.deepEqual(way.waiting(), ['live:p1']);
  assert.equal(way.take('real'), null);
  way.rename('live:p1', 'next');
  assert.equal(way.take('next'), second);
});

test('a chat that gets its name while another one is open is followed too, unless its own box is open', () => {
  const { renamedChats, unnamedDrafts } = require('../../web/src/shell/session-follow.cjs');
  const list = new Map([['real', { id: 'real', paneId: 'p1' }], ['live:p2', { id: 'live:p2', paneId: 'p2' }], ['other', { id: 'other' }]]);
  assert.deepEqual(unnamedDrafts({ 'harbor-draft:live:p1': 'a', 'harbor-draft:real': 'b', 'harbor-draft:pane:p3': 'c', other: 'd' }), ['live:p1', 'pane:p3']);
  assert.deepEqual(renamedChats(list, ['live:p1', 'live:p1', 'live:p2', 'pane:p3', 'real'], 'other'), [['live:p1', 'real']]);
  assert.deepEqual(renamedChats(list, ['live:p1'], 'real'), []);
  assert.deepEqual(renamedChats(list, ['live:p1'], 'live:p1'), [], 'the open one is followed in its own draw');
});
