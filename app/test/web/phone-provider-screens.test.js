'use strict';

// What the phone draws for a window that is not Claude's: the cards that answer
// it, the controls it may offer, and the menus it asks for.

const test = require('node:test');
const assert = require('node:assert/strict');
const { component, nodes, text, named, webFile } = require('../support/jsx-component.js');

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

const session = (provider) => ({ id: ID, paneId: 'p1', workspaceId: 'w1', provider, home: `${provider}-home`, isLive: true, title: 'A chat' });

test('the phone mounts the answer card for a Gemini window and names Gemini', async (t) => {
  for (const [provider, label] of [['gemini', 'Gemini'], ['codex', 'Codex'], ['claude', 'Claude']]) {
    const screen = component(webFile('shell/AppShell.jsx'), 'SessionScreen');
    t.after(screen.unmount);
    const tree = await screen.settle({ client: client(), session: session(provider), onHeader() {} });
    assert.equal(named(tree, 'AskCard').length, 1, `${provider} gets the card`);
    assert.equal(text(nodes(tree).find((node) => node.props?.className === 'question-fold-text')), `${label} is asking you something`);
  }
});

test('the phone composer is told which program and plan the window runs', async (t) => {
  const screen = component(webFile('shell/AppShell.jsx'), 'SessionScreen');
  t.after(screen.unmount);
  const tree = await screen.settle({ client: client(), session: session('gemini'), onHeader() {} });
  const [composer] = named(tree, 'Composer');
  assert.equal(composer.props.provider, 'gemini');
  assert.equal(composer.props.home, 'gemini-home');
});

test('the composer asks for its own program\'s slash commands, never Claude\'s by default', async (t) => {
  const rpc = client();
  const before = { window: globalThis.window, localStorage: globalThis.localStorage };
  globalThis.window = { addEventListener() {}, removeEventListener() {}, innerHeight: 800 };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const composer = component(webFile('composer/Composer.jsx'), 'Composer', { context: rpc });
  t.after(() => { composer.unmount(); Object.assign(globalThis, before); });
  await composer.settle({ sessionId: 'pane:p1', paneId: 'p1', provider: 'gemini', home: 'g1' });
  const asked = rpc.calls.find((call) => call.method === 'capabilities:get');
  assert.deepEqual({ provider: asked.payload.provider, profileId: asked.payload.profileId }, { provider: 'gemini', profileId: 'g1' });
  const mode = rpc.calls.find((call) => call.method === 'capabilities:permission-mode');
  assert.deepEqual(mode.payload, { paneId: 'p1', sessionId: 'pane:p1' }, 'the session names the record its mode is in');
});

const options = {
  profiles: [],
  providers: {
    claude: { models: [{ value: 'opus', label: 'Opus' }], efforts: ['low', 'high'] },
    codex: { models: [{ value: 'gpt', label: 'GPT' }], efforts: ['low', 'high'] },
    gemini: { models: [{ value: 'flash', label: 'Flash' }], efforts: ['low', 'high'] },
    cursor: { models: [{ value: 'auto', label: 'Auto' }], efforts: [] },
  },
};

async function sheet(t, provider) {
  const rpc = client({ 'new-session:options': options, 'capabilities:permission-mode': { mode: provider === 'gemini' ? 'Accept edits' : 'default' } });
  const view = component(webFile('capability/CapabilitySheet.jsx'), 'CapabilitySheet');
  t.after(view.unmount);
  const tree = await view.settle({ open: true, client: rpc, session: session(provider), header: null, onClose() {} });
  const buttons = nodes(tree).filter((node) => node.type === 'button');
  return { rpc, tree, buttons, permission: buttons.find((node) => node.props.className === 'cap-permission') };
}

test('a Gemini or Cursor sheet offers no model, effort or permission control it would have to refuse', async (t) => {
  for (const [provider, label] of [['gemini', 'Gemini'], ['cursor', 'Cursor']]) {
    const { rpc, tree, buttons, permission } = await sheet(t, provider);
    assert.deepEqual(buttons.map(text).filter((value) => /^(Flash|Auto|Low|High)/.test(value)), [], `${provider} model and effort`);
    assert.match(text(tree), new RegExp(`Start a new ${label} session`));
    assert.equal(permission.props.disabled, true, `${provider} permission mode`);
    assert.doesNotMatch(text(permission), /Tap to cycle|Default/);
    if (provider === 'gemini') assert.match(text(permission), /Accept edits.*Set when it starts/);
    else assert.equal(rpc.calls.some((call) => call.method === 'capabilities:permission-mode'), false);
  }
});

test('Claude and Codex sheets keep their controls', async (t) => {
  const claude = await sheet(t, 'claude');
  assert.equal(claude.permission.props.disabled, false);
  const codex = await sheet(t, 'codex');
  assert.ok(codex.buttons.some((node) => text(node) === 'GPT'));
});
