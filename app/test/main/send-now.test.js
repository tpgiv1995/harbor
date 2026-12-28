'use strict';

// Send now types the CLI's own chat:sendNow chord (Ctrl+X, a gap, Ctrl+S) into
// a pane whose Claude is holding a queued message. The chord only goes in when
// that is still true under the pane locks: Harbor's own send is not typing, the
// CLI's hint is drawn just above its prompt box, and the box holds no draft. The
// queued screen is a real 2.1.280 capture; scripts/drive-send-now-win.js proves
// the same against the installed CLI.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createSessionSend, createLinkRegistry, composerBox } = require('../../src/main/session-send.js');
const { sendNowChord, showsSendNowHint, CHORD_GAP_MS } = require('../../src/main/send-now.js');

// Every write the send engine can make (send log, unrecognized-screen
// captures) lands in this one directory, removed at the end.
const stateDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'harbor-send-now-test-'));
test.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));

const QUEUED = fs.readFileSync(path.join(__dirname, '../fixtures/composer-enter/queued-above-box-2.1.280.txt'), 'utf8');
const FULL_SCREEN = fs.readFileSync(path.join(__dirname, '../fixtures/composer-enter/queued-full-screen-2.1.321.txt'), 'utf8');
// 2.1.326 put "Queued" in front of the hint; these screens are 2.1.358's.
const real358 = (name) => fs.readFileSync(path.join(__dirname, `../fixtures/cli-2.1.358/${name}.txt`), 'utf8');
const EDGE = '─'.repeat(60);
const IDLE = `Claude is working\n${EDGE}\n❯ \n${EDGE}`;
const withDraft = (draft) => QUEUED.replace('Press up to edit queued messages', draft);

function makeSend({ screen = QUEUED, after = IDLE, controlled = 'pane-1', refuse = false, meta = async () => ({ cwd: '/work/toy' }), panes = [{ pane_id: 'pane-1', workspace_id: 'ws-1', agent_session: { kind: 'id', value: 's1' } }] } = {}) {
  const keys = [];
  const reads = [];
  const sleeps = [];
  const state = { controlledPaneId: controlled, screen };
  const send = createSessionSend({
    snapshot: async () => ({ panes, workspaces: [{ workspace_id: 'ws-1', label: 'toy' }] }),
    readPane: async (paneId, lines, source) => { reads.push(source); return state.screen; },
    terminalBridge: {
      getState: () => ({ controlledPaneId: state.controlledPaneId }),
      requestFocusPane: async ({ paneId }) => { state.controlledPaneId = paneId; return { ok: true }; },
      sendInput: (paneId, text) => {
        if (refuse || state.controlledPaneId !== paneId) return { ok: false, reason: 'pane is not focused for control' };
        keys.push(text);
        if (text === '\x13') state.screen = after;
        return { ok: true };
      },
    },
    launchActions: {},
    getSessionMeta: meta,
    links: createLinkRegistry(),
    projectLabelForCwd: () => 'toy',
    sleep: async (ms) => { sleeps.push(ms); },
    sendLogFile: path.join(stateDir, 'send-log.jsonl'),
    captureDir: path.join(stateDir, 'unrecognized-dialogs'),
  });
  return { send, keys, reads, sleeps, state };
}

const pane = { paneId: 'pane-1', workspaceId: 'ws-1' };

test('the chord goes in as two keys with a gap, and the hint going away is what counts as sent', async () => {
  const h = makeSend();
  assert.deepEqual(await h.send.sendNow({ sessionId: 's1', pane }), { ok: true });
  assert.deepEqual(h.keys, ['\x18', '\x13']);
  assert.equal(h.sleeps[0], CHORD_GAP_MS);
  assert.ok(h.reads.every((source) => source === 'visible'), 'the hint is read off the visible screen, never scrollback');
});

test('a chord Claude did not act on is reported, never called sent', async () => {
  const h = makeSend({ after: QUEUED });
  const result = await h.send.sendNow({ sessionId: 's1', pane });
  assert.equal(result.ok, false);
  assert.match(result.reason, /still shows the message as queued.*Stop button/);
  assert.deepEqual(h.keys, ['\x18', '\x13'], 'pressed once, never again');
});

test('Claude 2.1.358: the reworded row is a queued message, and only under one', async () => {
  for (const name of ['queued-one', 'queued-two']) {
    const h = makeSend({ screen: real358(name) });
    assert.deepEqual(await h.send.sendNow({ sessionId: 's1', pane }), { ok: true }, name);
    assert.deepEqual(h.keys, ['\x18', '\x13'], name);
  }
  const shows = (screen) => showsSendNowHint(composerBox(screen));
  assert.equal(shows(real358('queued-one').replace(/❯ a queued message/, '● a reply        ')), false, 'the row under a reply');
  assert.equal(shows(real358('queued-one').replace('Queued · ctrl+x ctrl+s', 'Waiting · ctrl+x ctrl+s')), false, 'another word in front');
});

// While the server held its reply, 2.1.358 kept the row after the chord (a real screen).
test('Claude 2.1.358: a chord it did not act on is reported as still queued, and Stop is named', async () => {
  const h = makeSend({ screen: real358('queued-two'), after: real358('queued-waiting-for-api') });
  const result = await h.send.sendNow({ sessionId: 's1', pane });
  assert.equal(result.ok, false);
  assert.match(result.reason, /still shows the message as queued.*Stop button/);
});

// Every wording of the hint in the box, read from the 2.1.321 and 2.1.358 programs.
const QUEUE_HINTS = [
  'Press up to edit queued messages',
  'Press up to edit queued messages, Enter to send them immediately',
  'Press up to edit queued messages, Enter to send them now',
  'Press up to select a queued message to edit, or Enter to send them now',
  'Press up to select a queued message, then Enter to edit it',
];
test('every wording of the queue hint is an empty box', async () => {
  for (const hint of [...QUEUE_HINTS, QUEUE_HINTS[1].replace(', ', ',\n  ')]) {
    const h = makeSend({ screen: withDraft(hint) });
    assert.deepEqual(await h.send.sendNow({ sessionId: 's1', pane }), { ok: true }, hint);
  }
});

test('a frame with no prompt box is not a yes: it waits for one, and says so when none comes', async () => {
  const blank = makeSend({ after: '\n\n' });
  const result = await blank.send.sendNow({ sessionId: 's1', pane });
  assert.equal(result.ok, false);
  assert.match(result.reason, /cannot see whether Claude took the message/);
  assert.deepEqual(blank.keys, ['\x18', '\x13'], 'pressed once, never again');
  // One blank redraw, then the box is back without the queued row.
  const redraw = makeSend();
  const frames = [QUEUED, '\n', IDLE];
  Object.defineProperty(redraw.state, 'screen', { get: () => (frames.length > 1 ? frames.shift() : frames[0]), set: () => {} });
  assert.deepEqual(await redraw.send.sendNow({ sessionId: 's1', pane }), { ok: true });
  assert.equal(frames.length, 1, 'it looked again after the blank frame');
});

test('a pane that closed or holds another conversation by now is not pressed', async () => {
  for (const panes of [[], [{ pane_id: 'pane-1', workspace_id: 'ws-1', agent_session: { kind: 'id', value: 'another' } }], [{ pane_id: 'pane-1', workspace_id: 'ws-1', agent: 'claude' }]]) {
    const h = makeSend({ panes });
    const result = await h.send.sendNow({ sessionId: 's1', pane });
    assert.equal(result.ok, false);
    assert.match(result.reason, /closed or started a different conversation, so nothing was pressed/);
    assert.deepEqual(h.keys, []);
  }
});

test('no hint on screen: nothing is pressed (queue already drained, or a count left by a dead CLI)', async () => {
  const h = makeSend({ screen: IDLE });
  const result = await h.send.sendNow({ sessionId: 's1', pane });
  assert.equal(result.ok, false);
  assert.match(result.reason, /nothing to send now.*Stop button/);
  assert.deepEqual(h.keys, []);
});

test('a draft in the terminal prompt box is never submitted by Send now', async () => {
  for (const screen of [withDraft('rm -rf the old build'), withDraft('Try "refactor <filepath>"'), withDraft('Press up to edit queued messages later'), withDraft('Press up to edit queued messages, Enter to send them now please'), QUEUED.replace(/❯(\s)Press up/, '!$1Press up')]) {
    const h = makeSend({ screen });
    const result = await h.send.sendNow({ sessionId: 's1', pane });
    assert.equal(result.ok, false);
    assert.match(result.reason, /unsent text in this session's own prompt box/);
    assert.deepEqual(h.keys, []);
  }
});

test('the hint counts only as its own row under a queued message', () => {
  const shows = (screen) => showsSendNowHint(composerBox(screen));
  assert.equal(shows(QUEUED), true);
  assert.equal(shows(FULL_SCREEN), true, 'the 2.1.321 full screen, blank rows between the message and the box');
  assert.equal(shows(QUEUED.replace(/❯ queued follow-up 38113 +/, '❯ a long queued message that\n  wraps onto a second row')), true);
  for (const words of ['ctrl+enter to send now', 'click to send now']) assert.equal(shows(QUEUED.replace('ctrl+x ctrl+s to send now', words)), true, words);
  assert.equal(shows(QUEUED.replace('ctrl+x ctrl+s to send now', 'alt+m to send now')), false, 'a chord Harbor does not know');
  assert.equal(shows(`The CLI says "ctrl+x ctrl+s to send now" here.\n${EDGE}\n❯ \n${EDGE}`), false, 'a reply that quotes it');
  assert.equal(shows(`● Press this:\n\n  ctrl+x ctrl+s to send now\n${EDGE}\n❯ \n${EDGE}`), false, 'the words on a row of their own, under no queued message');
  assert.equal(shows('  ctrl+x ctrl+s to send now'), false, 'no prompt box at all');
});

test('an unfocused pane is taken under control before the first key', async () => {
  const h = makeSend({ controlled: null });
  assert.deepEqual(await h.send.sendNow({ sessionId: 's1', pane }), { ok: true });
  assert.deepEqual(h.keys, ['\x18', '\x13']);
});

test('Send now refuses while Harbor is still typing a message into the same session', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  // The send parks on its first await, which is exactly "Harbor's send is in
  // flight" for the session.
  const h = makeSend({ meta: () => held });
  const inFlight = h.send.send({ sessionId: 's1', text: 'typed by Harbor', pane }).catch(() => {});
  const result = await h.send.sendNow({ sessionId: 's1', pane });
  assert.equal(result.ok, false);
  assert.match(result.reason, /still sending/);
  assert.equal(h.keys.includes('\x18'), false, 'no chord while the send is typing');
  h.state.screen = IDLE;
  release({ cwd: '/work/toy' });
  await inFlight;
});

test('no pane, or a pane that takes no keys: an answer, never a throw', async () => {
  const h = makeSend();
  assert.equal((await h.send.sendNow({ sessionId: 's1', pane: null })).ok, false);
  assert.deepEqual(h.keys, []);
  const refused = await makeSend({ refuse: true }).send.sendNow({ sessionId: 's1', pane });
  assert.equal(refused.ok, false);
});

test('the chord stops after a refused first key: a bare Ctrl+S is a different binding', async () => {
  const typed = [];
  await assert.rejects(sendNowChord(async (key) => { typed.push(key); throw new Error('refused'); }, async () => {}), /refused/);
  assert.deepEqual(typed, ['\x18']);
});
