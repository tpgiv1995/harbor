'use strict';

// The phone's answer card: what was typed stays until the answer is confirmed,
// and every answer says which session it is for.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { component, nodes, webFile } = require('../support/jsx-component.js');

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function client(answers = {}) {
  const calls = [];
  return {
    calls,
    getState: () => 'connected',
    onChannel: () => () => {},
    onConnection: () => () => {},
    call: async (method, payload) => {
      calls.push({ method, payload });
      const answer = answers[method];
      if (answer !== undefined) return typeof answer === 'function' ? answer(payload) : answer;
      if (method === 'capabilities:get') return { ok: true, capabilities: { models: { families: [], versions: [] }, commands: [], plugins: [] } };
      if (method === 'ask:list') return [];
      return null;
    },
  };
}

// The card listens for the app coming back to the screen.
globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };

// Codex draws "None of the above" and the answer of one's own on the same number.
const codexQuestion = {
  question: 'Which one?',
  codex: { sign: 's1' },
  options: [
    { index: 1, label: 'None of the above', isText: false },
    { index: 1, label: 'Type your own answer', isText: true },
  ],
  keys: { notes: true },
};

async function card(t, answer) {
  const rpc = client({ 'session:menu-state': codexQuestion, 'session:menu-answer': answer });
  const view = component(webFile('ask/AskCard.jsx'), 'AskCard');
  t.after(view.unmount);
  const props = { client: rpc, pane: { paneId: 'p1', workspaceId: 'w1' }, sessionId: ID, provider: 'codex' };
  const tree = await view.settle(props);
  return { rpc, view, props, tree };
}
const answers = (rpc) => rpc.calls.filter((call) => call.method === 'session:menu-answer');
const input = (tree, placeholder) => nodes(tree).find((node) => node.type === 'input' && node.props.placeholder.startsWith(placeholder));

test('a typed answer that did not land stays in the box, and says which session it was for', async (t) => {
  for (const answer of [{ ok: false, reason: 'the question moved' }, () => { throw new Error('connection dropped'); }]) {
    const { rpc, view, props, tree } = await card(t, answer);
    input(tree, 'Type your own').props.onChange({ target: { value: 'my words' } });
    const typed = view.render(props);
    await nodes(typed).find((node) => node.props?.['aria-label'] === 'Send this answer').props.onClick();
    const after = await view.settle(props);
    assert.equal(input(after, 'Type your own').props.value, 'my words');
    assert.equal(answers(rpc)[0].payload.sessionId, ID);
  }
});

test('a note that did not land stays in the box', async (t) => {
  const { rpc, view, props, tree } = await card(t, { ok: false, reason: 'no' });
  nodes(tree).find((node) => node.props?.className === 'ask-note-btn').props.onClick();
  let next = view.render(props);
  input(next, 'Note on').props.onChange({ target: { value: 'a note' } });
  next = view.render(props);
  input(next, 'Note on').props.onKeyDown({ key: 'Enter', preventDefault() {} });
  const after = await view.settle(props);
  assert.equal(input(after, 'Note on')?.props.value, 'a note');
  assert.equal(answers(rpc)[0].payload.sessionId, ID);
});

test('two rows on one number are drawn as two rows, and a note opens under one of them', async (t) => {
  const { view, props, tree } = await card(t, { ok: true });
  const keys = nodes(tree).filter((node) => node.props?.className === 'ask-item').map((node) => node.key);
  assert.equal(keys.length, 2);
  assert.equal(new Set(keys).size, 2);
  nodes(tree).find((node) => node.props?.className === 'ask-note-btn').props.onClick();
  const open = view.render(props);
  assert.equal(nodes(open).filter((node) => node.type === 'input' && node.props.placeholder.startsWith('Note on')).length, 1);
});

test('every phone answer names its session', () => {
  const source = fs.readFileSync(webFile('ask/AskCard.jsx'), 'utf8');
  const calls = source.match(/client\.call\('session:menu-answer', \{[^}]*\}/g);
  assert.ok(calls.length >= 1);
  for (const call of calls) assert.match(call, /sessionId/);
});
