'use strict';

// Messages that wait in Gemini's own queue: shown, taken back, sent now, and sent on after Stop (2026-12-31). The stand-in
// window does what agy 1.6.7 was measured to do with each key.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createSessionSend, createLinkRegistry } = require('../../src/main/session-send.js');
const { waitingMessages } = require('../../src/main/providers/gemini-queue.js');
const { createTranscriptProvider } = require('../../src/main/providers/transcript.js');
const { withWaiting, queueItems, queueView } = require('../../src/renderer/stage/queue-model.cjs');
const { sendNowCount } = require('../../src/renderer/stage/send-now.cjs');
const { queueChip, queueStateLabel } = require('../../src/renderer/stage/turn-meta.cjs');

const ID = '11111111-aaaa-4aaa-8aaa-111111111111';
const RULE = '─'.repeat(120);
const until = async (check) => { for (let i = 0; i < 300; i += 1) { const seen = await check(); if (seen) return seen; await new Promise((done) => { setTimeout(done, 10); }); } throw new Error('did not happen'); };

function rig(t, { queue = [], draft = '', bound = 'alt+m', keepsQueue = false } = {}) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-queue-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = path.join(dir, '.gemini', 'antigravity-cli');
  const contextDir = path.join(dir, 'context');
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(contextDir, { recursive: true });
  const history = path.join(store, 'history.jsonl');
  const say = (display, more = {}) => fs.appendFileSync(history, `${JSON.stringify({ display, timestamp: 1798760278000, workspace: 'C:\\work', conversationId: ID, ...more })}\n`);
  const state = { queue: [...queue], draft, keys: [], turn: true, sent: [] };
  const line = () => fs.writeFileSync(path.join(contextDir, `gemini-${ID}.json`), JSON.stringify({ provider: 'gemini', conversation_id: ID, agent_state: state.turn ? 'working' : 'idle', pending_input_count: state.queue.length, writtenAtMs: Date.now(), writtenAt: new Date().toISOString() }));
  say('the first prompt');
  for (const text of queue) say(text);
  say('/model gemini-4-neon-high', { type: 'slash_command' });
  say('a message of another conversation', { conversationId: ID.replaceAll('1', '2') });
  line();
  const press = (keys) => {
    state.keys.push(keys);
    if (keys === '\x1b[A') state.onUp?.();
    if (keys === '\x1b[A' && state.queue.length && !state.draft) { state.draft = state.queue.join('\n'); state.queue = []; } else if (/^\x7f+$/.test(keys)) state.draft = state.draft.slice(0, Math.max(0, state.draft.length - keys.length));
    else if (keys === '\x1bm') { if (!keepsQueue) { state.sent.push(state.queue.join('\n')); state.queue = []; } } else if (keys === '\x1b') { state.turn = false; state.draft = state.queue.join('\n'); state.queue = []; } else if (keys === '\r') { state.sent.push(state.draft); state.draft = ''; } else state.draft += keys;
    line();
    return { ok: true };
  };
  const rows = () => state.queue.map((text, i) => (state.lastRowOnly && i < state.queue.length - 1 ? '' : `▸ ${text.split('\n')[0]}${text.includes('\n') ? '...' : ''}${i === state.queue.length - 1 ? ` (${bound} to send immediately)` : ''}\n`)).join('');
  const deps = {
    snapshot: async () => ({ panes: [{ pane_id: 'pane-1', workspace_id: 'ws-1', agent: 'gemini', provider_home: dir, agent_session: { value: ID } }], workspaces: [] }),
    readPane: async () => (state.onLook?.(), `> the first prompt\n\n${state.turn ? '⣻ Running command... 3s\n' : '  ⎿  Interrupted · What should Antigravity CLI do instead?\n'}${rows()}${state.picture ? '  ▸ 📎 1 media attached (clipboard, 817 B, image/png)  (ctrl+o to expand)\n' : ''}${RULE}\n>${state.draft ? ` ${state.placeholder || state.draft.split('\n').join('\n  ')}` : ''}\n${RULE}\n${state.turn ? 'esc to cancel' : '? for shortcuts'}`),
    terminalBridge: { getState: () => ({ controlledPaneId: 'pane-1' }), requestFocusPane: async () => ({ ok: true }), sendInput: (_pane, keys) => (state.refuse?.(keys) ? { ok: false, reason: 'not the controlling client' } : press(keys)) },
    launchActions: {}, getSessionMeta: async () => ({ cwd: dir, provider: 'gemini' }), links: createLinkRegistry(), projectLabelForCwd: () => 'proof',
    sleep: async () => {}, captureDir: path.join(dir, 'captures'), sendLogFile: path.join(dir, 'send-log.jsonl'), contextDir,
  };
  const pane = { paneId: 'pane-1', workspaceId: 'ws-1' };
  const send = createSessionSend(deps);
  return { dir, store, history, contextDir, state, say, line, send, back: () => send.takeBack({ sessionId: ID, pane }), now: () => send.sendNow({ sessionId: ID, pane }) };
}

test('what waits is the newest messages of this conversation, never a command agy ran itself', async (t) => {
  const r = rig(t, { queue: ['first\nwith two lines', 'second'] });
  const read = (count) => waitingMessages({ count, file: r.history, conversationId: ID }).then((list) => list.map((message) => message.text));
  assert.deepEqual(await read(2), ['first\nwith two lines', 'second']);
  assert.deepEqual(await read(1), ['second']);
  assert.deepEqual(await read(0), []);
  assert.deepEqual(await waitingMessages({ count: 2, file: path.join(r.dir, 'none.jsonl'), conversationId: ID }), []);
});

test('take back hands over every waiting message and leaves the box empty', async (t) => {
  const r = rig(t, { queue: ['first\nwith two lines', 'second'] });
  assert.deepEqual(await r.back(), { ok: true, texts: ['first\nwith two lines', 'second'], images: [], reason: '' });
  assert.deepEqual([r.state.draft, r.state.queue, r.state.sent], ['', [], []]);
  assert.equal((await r.back()).ok, false, 'and there is nothing left to take');
});

test('take back presses nothing when it cannot be sure', async (t) => {
  for (const [options, words] of [
    [{ queue: ['one'], draft: 'half a thought' }, /unsent text/],
    [{ queue: ['one', '[from: Backend] please look'] }, /message from Backend waits/],
    [{ queue: [] }, /no message waiting/],
  ]) {
    const r = rig(t, options);
    assert.match((await r.back()).reason, words);
    assert.deepEqual(r.state.keys, []);
  }
});

test('send now is agy\'s own key, pressed only where agy names it, and believed only when the row is gone', async (t) => {
  const r = rig(t, { queue: ['one', 'two'] });
  assert.deepEqual(await r.now(), { ok: true });
  assert.deepEqual([r.state.keys, r.state.sent], [['\x1bm'], ['one\ntwo']]);
  const bound = rig(t, { queue: ['one'], bound: 'ctrl+g' });
  assert.equal((await bound.now()).ok, false);
  assert.deepEqual(bound.state.keys, []);
  // alt+m would hand over the words in the box too.
  const draft = rig(t, { queue: ['one'], draft: 'half a thought' });
  assert.match((await draft.now()).reason, /unsent text/);
  assert.deepEqual(draft.state.keys, []);
  assert.match((await rig(t, { queue: ['one'], keepsQueue: true }).now()).reason, /still shows the message as waiting/);
});

test('Stop ends the turn, and what waited goes in, as it does with Claude', async (t) => {
  const r = rig(t, { queue: ['one', 'two'] });
  assert.equal((await r.send.interrupt('pane-1')).ok, true);
  await until(() => r.state.sent.length);
  assert.deepEqual([r.state.sent, r.state.draft, r.state.turn], [['one\ntwo'], '', false]);
  const none = rig(t);
  await none.send.interrupt('pane-1');
  await new Promise((done) => { setTimeout(done, 50); });
  assert.deepEqual(none.state.keys, ['\x1b'], 'with nothing waiting it is one Escape');
});

test('the window, the header, and the waiting panel show them until the turn takes them', async (t) => {
  const r = rig(t, { queue: ['fix the title', '[from: Backend] the tests pass'] });
  const logs = path.join(r.store, 'brain', ID, '.system_generated', 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const file = path.join(logs, 'transcript_full.jsonl');
  const step = (index, content) => fs.appendFileSync(file, `${JSON.stringify({ step_index: index, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-31T23:00:00Z', content: `<USER_REQUEST>\n${content}\n</USER_REQUEST>` })}\n`);
  step(0, 'the first prompt');
  const transcripts = createTranscriptProvider({ getSessionMeta: async () => ({ path: file, provider: 'gemini' }), contextCacheDir: r.contextDir, home: r.dir });
  t.after(() => transcripts.closeAll?.());
  let last = null;
  transcripts.emitter.on('update', (update) => { last = update; });
  await transcripts.open(ID, { provider: 'gemini' });
  const { queue } = await until(() => last?.header?.queue && last.header);
  assert.deepEqual([queue.waiting, queue.from], [2, { you: 1, peer: 1 }]);
  const blocks = withWaiting([{ kind: 'user', key: 'a', text: 'the first prompt' }], queue.items);
  assert.deepEqual(blocks.slice(1).map((block) => [block.text, block.queueState, block.peerFrom || null]), [['fix the title', 'waiting', null], ['the tests pass', 'waiting', 'Backend']]);
  assert.deepEqual(queueItems({ blocks }).map((item) => [item.where, item.text, item.peerName]), [['agent', 'fix the title', null], ['agent', 'the tests pass', 'Backend']]);
  assert.equal(sendNowCount({ header: { working: true, queue }, provider: 'gemini', drivable: true }), 2);
  assert.match(queueChip(queue, { provider: 'gemini' }).title, /^2 messages wait for Gemini's turn to end \(1 from you, 1 from other sessions\)/);
  assert.equal(queueStateLabel(blocks[1], 'gemini'), 'Waiting: Gemini reads this when its turn ends');

  r.state.queue = [];
  r.line();
  step(4, 'fix the title\n[from: Backend] the tests pass');
  await transcripts.refresh(ID);
  await until(() => !last.header.queue);
  assert.equal(withWaiting(last.blocks || [], last.header.queue?.items).some((block) => block.queueState === 'waiting'), false);
});

test('the waiting panel offers to take them back, as it does for Claude', () => {
  const items = ['one', 'two'].map((text, i) => ({ id: `q${i}`, where: 'agent', text }));
  const one = queueView({ items: items.slice(0, 1), agentName: 'Gemini' });
  assert.deepEqual([one.takeBackLabel, one.rows[0].actions, one.hint], ['Take back', ['takeback'], null]);
  const two = queueView({ items, agentName: 'Gemini' });
  assert.deepEqual([two.takeBackAll, two.hint], ['Take all back', null]);
  assert.match(queueView({ items, agentName: 'Codex' }).hint, /open the >_ terminal/);
});

test('take back hands over what the box holds, whatever the count said a moment ago', async (t) => {
  const r = rig(t, { queue: ['old', 'new'] });
  const tee = path.join(r.contextDir, `gemini-${ID}.json`);
  fs.writeFileSync(tee, JSON.stringify({ ...JSON.parse(fs.readFileSync(tee, 'utf8')), pending_input_count: 1 }));
  assert.deepEqual((await r.back()).texts, ['old', 'new']);
  assert.equal(r.state.draft, '');
});

test('Stop never sends words that were not waiting, and says so when what waited was not sent', async (t) => {
  const said = (r) => { const list = []; r.send.emitter.on('status', (event) => list.push([event.phase, event.detail])); return list; };
  // Somebody's own draft stands in the box: agy puts the queue behind it.
  const draft = rig(t, { queue: ['one'], draft: 'half a thought' });
  const told = said(draft);
  await draft.send.interrupt('pane-1');
  await until(() => told.length);
  assert.deepEqual([draft.state.sent, told[0][0]], [[], 'error']);
  assert.match(told[0][1], /already/);
  // Another text than what waited.
  const other = rig(t, { queue: ['one'] });
  const heard = said(other);
  other.state.queue = ['a paste nobody sent'];
  await other.send.interrupt('pane-1');
  await until(() => heard.length);
  assert.deepEqual([other.state.sent, other.state.draft], [[], 'a paste nobody sent']);
  assert.match(heard[0][1], /stands unsent in Gemini's own box/);
});

test('another session\'s message that the count did not know yet is never taken away', async (t) => {
  const r = rig(t, { queue: ['[from: Backend] please look', 'mine'] });
  const tee = path.join(r.contextDir, `gemini-${ID}.json`);
  fs.writeFileSync(tee, JSON.stringify({ ...JSON.parse(fs.readFileSync(tee, 'utf8')), pending_input_count: 1 }));
  assert.match((await r.back()).reason, /message from Backend waits/);
  assert.deepEqual([r.state.keys, r.state.queue.length], [[], 2]);
  // It arrives while the key is on its way: both wait again.
  const late = rig(t, { queue: ['mine'] });
  late.state.onUp = () => { late.say('[from: Backend] please look'); late.state.queue.push('[from: Backend] please look'); };
  const result = await late.back();
  assert.equal(result.ok, false);
  assert.match(result.reason, /Backend waited in Gemini's queue too|did not show the messages/);
});

test('a paste of another size than what waited is not sent after Stop', async (t) => {
  for (const [drawn, sends] of [[1336, false], [1305, true]]) {
    const r = rig(t, { queue: ['x'.repeat(1300)] });
    r.state.placeholder = `[Pasted text #1 ${drawn} chars]`;
    const told = [];
    r.send.emitter.on('status', (event) => told.push(event.phase));
    await r.send.interrupt('pane-1');
    await until(() => r.state.sent.length || told.length);
    assert.deepEqual([r.state.sent.length, told.includes('error')], sends ? [1, false] : [0, true], String(drawn));
  }
});

test('words somebody puts in the box while it is emptied are theirs', async (t) => {
  const r = rig(t, { queue: ['what waited'] });
  let looks = 0;
  r.state.onLook = () => { if (r.state.draft && (looks += 1) === 2) r.state.draft = 'quite another thought'; };
  const result = await r.back();
  assert.deepEqual([result.ok, result.texts, r.state.draft], [true, ['what waited'], 'quite another thought']);
  assert.match(result.reason, /still in Gemini's own box/);
});

test('Stop sees a waiting row when the count is late and the key has another name', async (t) => {
  const r = rig(t, { queue: ['one'], bound: 'ctrl+g' });
  const tee = path.join(r.contextDir, `gemini-${ID}.json`);
  fs.writeFileSync(tee, JSON.stringify({ ...JSON.parse(fs.readFileSync(tee, 'utf8')), pending_input_count: 0 }));
  await r.send.interrupt('pane-1');
  await until(() => r.state.sent.length);
  assert.deepEqual(r.state.sent, ['one']);
});

test('a shorter text in the place of what came back is never deleted, nor sent by a second try', async (t) => {
  const r = rig(t, { queue: ['never deploy'] });
  let looks = 0;
  r.state.onLook = () => { if (r.state.draft && (looks += 1) === 2) r.state.draft = 'deploy'; };
  const result = await r.back();
  assert.deepEqual([result.texts, r.state.draft], [['never deploy'], 'deploy']);
  assert.ok(!r.state.keys.some((keys) => keys.startsWith('\x7f')));
  // Both wait again by one Enter. It is refused once, and the box holds somebody's words when it is tried again.
  const peer = rig(t, { queue: ['[from: Backend] hello', 'mine'] });
  const tee = path.join(peer.contextDir, `gemini-${ID}.json`);
  fs.writeFileSync(tee, JSON.stringify({ ...JSON.parse(fs.readFileSync(tee, 'utf8')), pending_input_count: 1 }));
  peer.state.lastRowOnly = true;
  peer.state.refuse = (keys) => { if (keys !== '\r' || peer.state.refused) return false; peer.state.refused = true; peer.state.draft = 'new unsent words'; return true; };
  assert.equal((await peer.back()).ok, false);
  assert.equal(peer.state.refused, true);
  assert.deepEqual([peer.state.sent, peer.state.draft], [[], 'new unsent words']);
});

test('another text of the newest messages in the place of what came back is not it', async (t) => {
  const put = (r, text) => { let looks = 0; r.state.onLook = () => { if (r.state.draft && (looks += 1) === 2) r.state.draft = text; }; };
  // The last of two stands there alone.
  const last = rig(t, { queue: ['never', 'deploy'] });
  put(last, 'deploy');
  assert.deepEqual([(await last.back()).texts, last.state.draft], [['never', 'deploy'], 'deploy']);
  // An earlier message and the one that waited.
  const more = rig(t, { queue: ['ship'] });
  fs.writeFileSync(more.history, '');
  for (const text of ['hold', 'ship']) more.say(text);
  put(more, 'hold\nship');
  const result = await more.back();
  assert.deepEqual([result.texts, more.state.draft], [['ship'], 'hold\nship']);
  assert.match(result.reason, /still in Gemini's own box/);
  // The second try of an Enter.
  const peer = rig(t, { queue: ['[from: Backend] hello', 'mine'] });
  const tee = path.join(peer.contextDir, `gemini-${ID}.json`);
  fs.writeFileSync(tee, JSON.stringify({ ...JSON.parse(fs.readFileSync(tee, 'utf8')), pending_input_count: 1 }));
  peer.state.lastRowOnly = true;
  peer.state.refuse = (keys) => { if (keys !== '\r' || peer.state.refused) return false; peer.state.refused = true; peer.state.draft = 'mine'; return true; };
  assert.equal((await peer.back()).ok, false);
  assert.deepEqual([peer.state.refused, peer.state.sent, peer.state.draft], [true, [], 'mine']);
});

test('what came back is in hand from the first look, and a text or a picture put beside it is not sent or deleted', async (t) => {
  const late = (r, count) => { const tee = path.join(r.contextDir, `gemini-${ID}.json`); fs.writeFileSync(tee, JSON.stringify({ ...JSON.parse(fs.readFileSync(tee, 'utf8')), pending_input_count: count })); r.state.lastRowOnly = true; };
  const then = (r, change) => { let looks = 0; r.state.onLook = () => { if (r.state.draft && (looks += 1) === 2) change(r.state); }; };
  const two = rig(t, { queue: ['never', 'deploy'] });
  late(two, 1);
  then(two, (state) => { state.draft = 'deploy'; });
  const result = await two.back();
  assert.deepEqual([result.texts, two.state.draft], [['never', 'deploy'], 'deploy']);
  assert.match(result.reason, /still in Gemini's own box/);

  const space = rig(t, { queue: ['[from: Backend] hello', 'now here'] });
  late(space, 1);
  space.state.refuse = (keys) => { if (keys !== '\r' || space.state.refused) return false; space.state.refused = true; space.state.draft = '[from: Backend] hello\nnowhere'; return true; };
  assert.equal((await space.back()).ok, false);
  assert.deepEqual([space.state.refused, space.state.sent], [true, []]);

  const picture = rig(t, { queue: ['[from: Backend] hello', 'mine'] });
  late(picture, 1);
  picture.state.refuse = (keys) => { if (keys !== '\r' || picture.state.refused) return false; picture.state.refused = picture.state.picture = true; return true; };
  assert.equal((await picture.back()).ok, false);
  assert.deepEqual([picture.state.refused, picture.state.sent], [true, []]);

  const stopped = rig(t, { queue: ['review this'] });
  then(stopped, (state) => { state.picture = true; });
  const told = [];
  stopped.send.emitter.on('status', (event) => told.push(event.phase));
  await stopped.send.interrupt('pane-1');
  await until(() => told.length || stopped.state.sent.length);
  assert.deepEqual([stopped.state.sent, stopped.state.draft], [[], 'review this']);
});

test('a longer text of older messages, or a picture over the words "(attached media)", is not what came back', async (t) => {
  const r = rig(t, { queue: ['never', 'deploy'] });
  const tee = path.join(r.contextDir, `gemini-${ID}.json`);
  fs.writeFileSync(tee, JSON.stringify({ ...JSON.parse(fs.readFileSync(tee, 'utf8')), pending_input_count: 1 }));
  fs.writeFileSync(r.history, '');
  for (const text of ['do not', 'never', 'deploy']) r.say(text);
  r.state.lastRowOnly = true;
  let looks = 0;
  r.state.onLook = () => { if (r.state.draft && (looks += 1) === 2) r.state.draft = 'do not\nnever\ndeploy'; };
  const result = await r.back();
  assert.deepEqual([result.texts, r.state.draft], [['never', 'deploy'], 'do not\nnever\ndeploy']);

  const stopped = rig(t, { queue: ['(attached media)'] });
  let seen = 0;
  stopped.state.onLook = () => { if (stopped.state.draft && (seen += 1) === 2) { stopped.state.draft = 'private'; stopped.state.picture = true; } };
  const told = [];
  stopped.send.emitter.on('status', (event) => told.push(event.phase));
  await stopped.send.interrupt('pane-1');
  await until(() => told.length || stopped.state.sent.length);
  assert.deepEqual([stopped.state.sent, stopped.state.draft], [[], 'private']);
});

test('a long queue is emptied in steps, each only while the rest of it stands there to the letter', async (t) => {
  const long = ['Open Release Notes.docx and check the dates.', `Review the release checklist.\n${'Check the migration against a copy of the database. '.repeat(9).trim()}`];
  const fine = rig(t, { queue: long });
  assert.deepEqual(await fine.back(), { ok: true, texts: long, images: [], reason: '' });
  assert.ok(fine.state.keys.filter((keys) => keys.startsWith('\x7f')).length > 1);
  const r = rig(t, { queue: long });
  r.state.onLook = () => { if (r.state.draft && r.state.draft.length < 200) r.state.draft = 'Open ReleaseNotes.docx'; };
  const result = await r.back();
  assert.deepEqual([result.texts, r.state.draft], [long, 'Open ReleaseNotes.docx']);
  assert.match(result.reason, /still in Gemini's own box/);
});
