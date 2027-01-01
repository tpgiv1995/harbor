'use strict';

// What the phone draws for a window that is not Claude's: the cards that answer
// it, the controls it may offer, and the menus it asks for.

const test = require('node:test');
const path = require('node:path');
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
    const [body] = named(await screen.settle({ client: client(), session: session(provider), onHeader() {} }), 'SessionBody');
    assert.equal(body.key, ID, 'built anew for another conversation');
    const inner = component(webFile('shell/AppShell.jsx'), 'SessionBody');
    t.after(inner.unmount);
    const tree = await inner.settle(body.props);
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

test('a Cursor sheet offers no model, effort or permission control it would have to refuse', async (t) => {
  const { rpc, tree, buttons, permission } = await sheet(t, 'cursor');
  assert.deepEqual(buttons.map(text).filter((value) => /^(Flash|Auto|Low|High)/.test(value)), []);
  assert.match(text(tree), /Start a new Cursor session/);
  assert.equal(permission.props.disabled, true);
  assert.doesNotMatch(text(permission), /Tap to cycle|Default/);
  assert.equal(rpc.calls.some((call) => call.method === 'capabilities:permission-mode'), false);
});

test('a Gemini sheet changes the running session: model with its effort, effort, and mode', async (t) => {
  const { rpc, buttons, permission } = await sheet(t, 'gemini');
  assert.match(text(permission), /Accept edits.*Tap to cycle/);
  assert.equal(permission.props.disabled, false);
  const model = buttons.find((node) => /^Flash/.test(text(node)));
  await model.props.onClick();
  assert.match(rpc.calls.findLast((call) => call.method === 'session:send').payload.text, /^\/model flash/);
  await permission.props.onClick();
  assert.ok(rpc.calls.findLast((call) => call.method === 'capabilities:cycle-permission-mode').payload.sessionId);
});

test('Claude and Codex sheets keep their controls', async (t) => {
  const claude = await sheet(t, 'claude');
  assert.equal(claude.permission.props.disabled, false);
  const codex = await sheet(t, 'codex');
  assert.ok(codex.buttons.some((node) => text(node) === 'GPT'));
});

test('a closed phone session reopens once with the selected changes and without sending a slash command', async t => {
  for (const provider of ['codex', 'gemini']) {
    const rpc = client({ 'new-session:folder': ['/project', '/extra'], 'resume-session': { ok: true } });
    const view = component(webFile('newsession/AccessFields.jsx'), 'ReopenSession');
    t.after(view.unmount);
    const permissions = require('../../src/shared/' + provider + '-permission.cjs')[provider.toUpperCase() + '_PERMISSIONS'];
    const providerOptions = { ...options.providers[provider], permissions };
    const props = { session: { id: ID, provider }, client: rpc, providerOptions, onClose() {},
      options: { launchChoices: true, providers: { [provider]: providerOptions } } };
    const tree = await view.settle(props);
    const fields = named(tree, 'AccessFields')[0];
    fields.props.change({ permission: 'ask', addDirs: ['/extra'] });
    nodes(tree).find(n => n.type === 'select').props.onChange({ target: { value: providerOptions.models[0].value } });
    const again = await view.settle(props);
    nodes(again).filter(n => n.type === 'select')[1].props.onChange({ target: { value: 'low' } });
    await nodes(await view.settle(props)).find(n => n.type === 'button').props.onClick();
    assert.deepEqual(rpc.calls.filter(call => ['session:send', 'resume-session'].includes(call.method)), [{
      method: 'resume-session', payload: { id: ID, overrides: { permission: 'ask', model: providerOptions.models[0].value, effort: 'low',
        ...(provider === 'gemini' ? { addDirs: ['/extra'] } : {}) } },
    }]);
  }
});

function phoneBox(t, { drafts = {}, answers = {} } = {}) {
  const rpc = client(answers);
  const before = { window: globalThis.window, localStorage: globalThis.localStorage };
  const follow = [];
  globalThis.window = Object.assign(new EventTarget(), { innerHeight: 800 });
  globalThis.window.addEventListener('harbor-conv-follow', event => follow.push(event.detail.sessionId));
  const key = (id) => `harbor-draft:${id}`;
  const held = new Map(Object.entries(drafts).map(([id, words]) => [key(id), words]));
  globalThis.localStorage = { getItem: (name) => held.get(name) ?? null, setItem: (name, value) => held.set(name, String(value)), removeItem: (name) => held.delete(name) };
  const box = component(webFile('composer/Composer.jsx'), 'Composer', { context: rpc });
  t.after(() => { globalThis.window = { removeEventListener() {} }; box.unmount(); Object.assign(globalThis, before); });
  let shown = null;
  const show = async (id) => { if (shown && shown !== id) box.remount(); shown = id; return box.settle({ sessionId: id, paneId: `p-${id}`, provider: 'claude' }); };
  const write = async (words) => {
    const input = nodes(await show(shown)).find((node) => node.props?.['aria-label'] === 'Message');
    input.props.onInput({ currentTarget: { nodeType: 1, childNodes: [{ nodeType: 3, data: words, nodeValue: words, textContent: words }] } });
    return show(shown);
  };
  return { rpc, box, show, write, follow, redraw: () => show(shown), draft: (id) => held.get(key(id)) || '' };
}
const pressSend = (tree) => nodes(tree).find((node) => /^Send/.test(node.props?.['aria-label'] || '')).props.onClick();

test('the sent words leave the box or the draft wherever they stand, and words written anew stay, whatever they begin with', async (t) => {
  // [what happens while `Never` is on its way from a, what a's draft is afterwards]
  for (const [what, steps, kept] of [
    ['another chat is open', async (p) => { await p.show('b'); }, ''],
    ['it was left and come back to', async (p) => { await p.show('b'); await p.show('a'); }, ''],
    ['more was written behind it', async (p) => { await p.write('Never and more'); await p.show('b'); }, 'and more'],
    ['it was written anew after coming back', async (p) => { await p.show('b'); await p.show('a'); await p.write(''); await p.write('Never deploy'); await p.show('b'); }, 'Never deploy'],
    ['the same whole text was written anew', async (p) => { await p.write('Never deploy'); await p.show('b'); await p.show('a'); await p.write(''); await p.write('Never deploy'); await p.show('b'); }, 'Never deploy'],
    ['the sent word itself was written anew', async (p) => { await p.write('Never deploy'); await p.show('b'); await p.show('a'); await p.write(''); await p.write('Never'); }, 'Never'],
    ['and the box is still open', async (p) => { await p.show('b'); await p.show('a'); await p.write(''); await p.write('Never deploy'); }, 'Never deploy'],
  ]) {
    let answer;
    const p = phoneBox(t, { drafts: { a: 'Never' }, answers: { 'session:send': () => new Promise((done) => { answer = done; }) } });
    const sending = pressSend(await p.show('a'));
    assert.deepEqual(p.follow, ['a'], 'leave a found passage when sending to its conversation');
    for (let i = 0; i < 20 && !answer; i += 1) await new Promise((done) => { setImmediate(done); });
    await steps(p);
    answer({ ok: true });
    await sending;
    await p.redraw();
    assert.equal(p.draft('a').trim(), kept, what);
  }
});

test('a box opened while a message is still on its way sends nothing until the answer is there', async (t) => {
  const answers = [];
  const p = phoneBox(t, { drafts: { a: 'Review the release.' }, answers: { 'session:send': () => new Promise((done) => { answers.push(done); }) } });
  const sent = () => p.rpc.calls.filter((call) => call.method === 'session:send').map((call) => call.payload.text);
  const first = pressSend(await p.show('a'));
  for (let i = 0; i < 20 && !answers.length; i += 1) await new Promise((done) => { setImmediate(done); });
  await p.write('Review the release. Send me the list.');
  await p.show('b');
  const again = nodes(await p.show('a')).find((node) => node.props?.className === 'composer-send');
  assert.deepEqual([again.props['aria-label'], again.props.disabled], ['Sending', true]);
  await again.props.onClick();
  assert.equal(sent().length, 1);
  answers[0]({ ok: true });
  await first;
  const second = pressSend(await p.redraw());
  for (let i = 0; i < 20 && answers.length < 2; i += 1) await new Promise((done) => { setImmediate(done); });
  answers[1]({ ok: true });
  await second;
  assert.match(sent()[1], /^Send me the list\./);
});

test('words written behind the first message of a new chat stay one message when the chat gets its name', async (t) => {
  let answer;
  const p = phoneBox(t, { drafts: { 'live:p1': 'Review the release.' }, answers: { 'session:send': () => new Promise((done) => { answer = done; }) } });
  const draw = (id) => p.box.settle({ sessionId: id, paneId: 'p1', provider: 'claude' });
  const sending = pressSend(await draw('live:p1'));
  for (let i = 0; i < 20 && !answer; i += 1) await new Promise((done) => { setImmediate(done); });
  const input = nodes(await draw('live:p1')).find((node) => node.props?.['aria-label'] === 'Message');
  const words = 'Review the release. Send me the list.';
  input.props.onInput({ currentTarget: { nodeType: 1, childNodes: [{ nodeType: 3, data: words, nodeValue: words, textContent: words }] } });
  await draw('live:p1');
  await draw('real');
  answer({ ok: true });
  await sending;
  await draw('real');
  assert.deepEqual([p.draft('real').trim(), p.draft('live:p1')], ['Send me the list.', '']);
});

test('a message that did not go in keeps its words', async (t) => {
  const p = phoneBox(t, { drafts: { a: 'Never' }, answers: { 'session:send': { ok: false, reason: 'no' } } });
  await pressSend(await p.show('a'));
  await p.show('b');
  assert.equal(p.draft('a'), 'Never');
});

test('the first draw of another conversation shows none of the messages that waited in the one before', async (t) => {
  const p = phoneBox(t, { answers: { 'session:send-queue': ({ sessionId }) => (sessionId === 'a' ? { count: 1, items: [{ id: 'one', status: 'queued', textPreview: 'A only' }] } : null) } });
  const shown = (tree) => /A only/.test(text(tree));
  assert.equal(shown(await p.box.settle({ sessionId: 'a', paneId: 'p1', provider: 'gemini' })), true);
  assert.equal(shown(p.box.render({ sessionId: 'b', paneId: 'p1', provider: 'gemini' })), false);
});

test('the phone\'s answer in one\'s own words names the ticks beside it', async (t) => {
  const menu = { question: 'Pick', multiSelect: true, options: [{ index: 1, label: 'Apple', checked: false }, { index: 2, label: 'Pear', checked: true }, { index: 3, label: 'Write-in...', isText: true }], keys: {}, gemini: { sign: 'this one' } };
  const rpc = client({ 'session:menu-state': menu, 'session:menu-answer': { ok: true } });
  const view = component(webFile('ask/AskCard.jsx'), 'AskCard', { context: rpc });
  const before = globalThis.document;
  globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  t.after(() => { view.unmount(); globalThis.document = before; });
  const props = { client: rpc, session: session('gemini'), sessionId: ID, paneId: 'p1', pane: { paneId: 'p1' }, provider: 'gemini' };
  const input = nodes(await view.settle(props)).find((node) => node.type === 'input' && node.props.className === 'ask-input');
  input.props.onChange({ target: { value: 'also grapes' } });
  await nodes(await view.settle(props)).find((node) => node.props?.['aria-label'] === 'Send this answer').props.onClick();
  const { action } = rpc.calls.find((call) => call.method === 'session:menu-answer').payload;
  assert.deepEqual([action.type, action.text, action.indexes, action.expect], ['text', 'also grapes', [2], 'this one']);
});

test('an approval goes out though its card is drawn anew meanwhile, and the new card says why one did not', async (t) => {
  const sent = [];
  let cycled;
  const props = (result) => ({ sessionId: ID, stepId: 'gemini-1-0', load: async () => ({ ok: true, waits: true, asked: { label: 'Plan', text: '# Plan\n\n1. Write it' } }),
    send: async (...args) => { sent.push(args); return result; }, cycle: () => new Promise((done) => { cycled = done; }) });
  const button = (tree, name) => nodes(tree).find((node) => node.type === 'button' && text(node) === name);
  for (const [result, shown] of [[{ ok: false, reason: 'The window was closed' }, /The window was closed/], [{ ok: true }, null]]) {
    const card = component(path.join(webFile(''), '../../src/renderer/stage/PlanCard.jsx'), 'PlanCard');
    t.after(card.unmount);
    const going = button(await card.settle(props(result)), 'Approve and accept edits').props.onClick();
    await new Promise((done) => { setImmediate(done); });
    card.remount();
    const between = await card.settle(props(result));
    assert.equal(button(between, 'Sending…').props.disabled, true, 'the new card knows that one is on its way');
    const before = sent.length;
    cycled({ ok: true, mode: 'Accept edits' });
    await going;
    assert.deepEqual([sent.length, sent.at(-1)[1]], [before + 1, { planStep: 'gemini-1-0' }]);
    const alert = nodes(await card.settle(props(result))).find((node) => node.props?.role === 'alert');
    if (shown) assert.match(text(alert), shown); else assert.equal(alert, undefined);
  }
});
