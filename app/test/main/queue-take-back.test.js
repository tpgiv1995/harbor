'use strict';

// Take back: Claude hands its waiting messages back and Harbor empties its box.
// The rule every case here protects: a message is never lost and never sent
// twice. The stand-in draws the queue in both short and tall boxes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { realTmpDir } = require('../support/real-tmpdir.js');
const { fakeClaude, PEER } = require('../support/fake-claude-queue.js');
const { createSentPictures, takeBackFromClaude, readQueueRecords, waitingQueue, boxShows } = require('../../src/main/queue-take-back.js');
const { createSessionSend, createLinkRegistry, composerBox } = require('../../src/main/session-send.js');
const { noteQueuePop } = require('../../src/main/providers/queue-pop.js');
const { TranscriptParser } = require('../../src/main/providers/transcript.js');
const { sentWords } = require('../../src/main/providers/sent-words.js');

const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-take-back-test-'));
// The send log is written without being waited for: give it a moment, or it
// puts the folder back after this removed it.
test.after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 300));
  fs.rmSync(dir, { recursive: true, force: true });
});
function fixture(name) {
  const rule = '─'.repeat(120);
  const rows = name.startsWith('three') ? ['Press up to edit queued messages']
    : name.includes('tall') ? [...Array.from({ length: 24 }, (_, i) => 'line ' + (i + 37) + ' of a long pasted message that goes on and on'), '[Image #2] look at this picture']
      : ['first waiting message', 'second line one', 'second line two', 'third waiting message'];
  return [rule, '❯ ' + rows.join('\n  '), rule, '  ⏸ manual mode on'].join('\n');
}

const run = (cli, pictures) => takeBackFromClaude({
  pictures,
  file: cli.file,
  sleep: async () => {},
  press: async (keys) => cli.press(keys),
  look: async () => ({ blocked: cli.dialog, box: cli.dialog ? null : composerBox(cli.screen()) }),
});
const pressedNothing = (cli, result, reason) => {
  assert.equal(result.ok, false);
  assert.deepEqual(result.texts, []);
  assert.match(result.reason, reason);
  assert.deepEqual(cli.keys, [], 'no key may reach the program');
};

test('every waiting message comes back whole, the box ends empty, and nothing is submitted', async () => {
  const cli = fakeClaude(dir, { waiting: ['first one', 'second line one\nsecond line two', 'third, with é and 🎉'] });
  const result = await run(cli);
  assert.deepEqual(result, { ok: true, texts: ['first one', 'second line one\nsecond line two', 'third, with é and 🎉'], images: [], reason: null });
  assert.equal(cli.box, '');
  assert.equal(cli.keys.filter((k) => k === '\x1b[A').length, 1);
  assert.ok(cli.keys.every((k) => k === '\x1b[A' || /^\x7f+$/.test(k)), 'only Up and backspaces');
});

// Claude queues a message without its words while its prompt hooks have not seen
// it, and hands it back the same way (providers/sent-words.js).
test('a message queued without its words comes back with the ones Harbor sent, or stays where it is', async () => {
  sentWords.note('s', 'sent while it compacted', Date.parse('2026-12-25T10:00:00.900Z'));
  const known = fakeClaude(dir, { waiting: ['sent while it compacted', 'and one more'], wordless: ['sent while it compacted'] });
  const result = await run(known);
  assert.deepEqual([result.ok, result.texts], [true, ['sent while it compacted', 'and one more']]);
  assert.equal(known.box, '');

  // Harbor's words are not what the box shows: nothing is cleared.
  const other = fakeClaude(dir, { waiting: ['typed in the terminal'], wordless: ['typed in the terminal'] });
  const refused = await run(other);
  assert.deepEqual([refused.ok, refused.texts], [false, []]);
  assert.equal(other.box, 'typed in the terminal');
});

test('a paste Claude wrapped comes back as the words typed', async () => {
  const cli = fakeClaude(dir, { waiting: ['<pasted_content id="1">\nlong words\n</pasted_content id="1">\n'] });
  const result = await run(cli);
  assert.deepEqual(result.texts, ['long words']);
});

test('a draft already in Claude\'s box stops it before any key', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine'], draft: 'half typed in the terminal' });
  pressedNothing(cli, await run(cli), /unsent text/);
});

test('another session\'s typed message is never taken back', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine', '[from: Atlas (ledger)] the build passed'] });
  pressedNothing(cli, await run(cli), /from Atlas \(ledger\) waits.*Nothing was taken back/);
});

test('a waiting picture whose file Harbor does not have cannot come back, so nothing is pressed', async () => {
  const cli = fakeClaude(dir, { waiting: ['[Image #4] look at this'] });
  pressedNothing(cli, await run(cli), /does not have the file of a waiting picture/);
});

test('a waiting picture Harbor sent comes back beside its words', async () => {
  const sent = createSentPictures({ exists: () => true });
  sent.note('s', 'look at this', ['C:\\p\\one.png']);
  sent.note('s', '', ['C:\\p\\two.png', 'C:\\p\\three.png']);
  const cli = fakeClaude(dir, { waiting: ['[Image #4] look at this', 'words only', '[Image #5] [Image #6]'] });
  const result = await run(cli, (words, count) => sent.find('s', words, count));
  assert.deepEqual([result.ok, result.texts, result.images], [true, ['look at this', 'words only', ''], ['C:\\p\\one.png', 'C:\\p\\two.png', 'C:\\p\\three.png']]);
  assert.equal(cli.box, '');
});

test('the files of a sent picture: by its words and their number, and never a guess', () => {
  let there = true;
  const sent = createSentPictures({ exists: () => there });
  sent.note('s', 'see', ['a.png']);
  assert.deepEqual([sent.find('s', '[Image #9] see', 1), sent.find('s', '[Image #9] see', 2), sent.find('other', '[Image #9] see', 1), sent.find('s', '[Image #9] seen', 1)], [['a.png'], null, null, null]);
  sent.note('s', 'see', ['b.png']);
  assert.equal(sent.find('s', '[Image #9] see', 1), null, 'the same words with another picture');
  sent.note('t', 'see', ['a.png']);
  there = false;
  assert.equal(sent.find('t', '[Image #9] see', 1), null, 'a file that is gone');
});

test('with only another session\'s inbox message waiting there is nothing to take', async () => {
  const cli = fakeClaude(dir, { waiting: [PEER('Atlas', 'done')] });
  pressedNothing(cli, await run(cli), /stay where they are/);
});

test('with nothing waiting it says so', async () => {
  const cli = fakeClaude(dir);
  pressedNothing(cli, await run(cli), /nothing to take back/);
});

test('an inbox message beside mine stays queued, and the result says so', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine', PEER('Atlas', 'done')] });
  const result = await run(cli);
  assert.deepEqual(result.texts, ['mine']);
  assert.equal(result.ok, true);
  assert.equal(result.reason, 'The message from Atlas stays in Claude\'s queue');
  assert.equal(cli.queue.length, 1);
});

test('the send-now row proves a message waits once the hint in the box has stopped showing', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine'], hint: false });
  assert.deepEqual((await run(cli)).texts, ['mine']);
});

test('a screen that shows nothing waiting gets no Up, which would recall an old prompt', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine'] });
  cli.queue = []; // taken, the record not written yet
  pressedNothing(cli, await run(cli), /shows no message waiting/);
});

test('a question on screen gets no keys', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine'] });
  cli.dialog = true;
  pressedNothing(cli, await run(cli), /asking something/);
});

test('Claude reading the message first leaves its recalled history, which is put away', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine'] });
  cli.takesBeforeUp = true;
  const result = await run(cli);
  assert.equal(result.ok, false);
  assert.deepEqual(result.texts, []);
  assert.match(result.reason, /nothing to take back/);
  assert.deepEqual(cli.keys, ['\x1b[A', '\x1b[B']);
  assert.equal(cli.box, '');
});

test('without the records that prove what came back, nothing is cleared', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine'] });
  cli.writesRecords = false;
  const result = await run(cli);
  assert.equal(result.ok, false);
  assert.match(result.reason, /cleared nothing/);
  assert.equal(cli.box, 'mine', 'the one copy stays');
  assert.deepEqual(cli.keys, ['\x1b[A']);
});

test('a box holding more than what was handed back is left exactly as it is', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine'] });
  cli.alsoTyped = ' and words someone is typing';
  const result = await run(cli);
  assert.equal(result.ok, false);
  assert.deepEqual(result.texts, []);
  assert.match(result.reason, /left them there/);
  assert.equal(cli.box, 'mine and words someone is typing');
});

test('a box that will not empty still gives the words back, and says to clear it', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine'] });
  cli.ignoresBackspace = true;
  const result = await run(cli);
  assert.equal(result.ok, false);
  assert.deepEqual(result.texts, ['mine']);
  assert.match(result.reason, /Clear it in the >_ terminal/);
});

test('the queue is read from the transcript\'s end, and only whole lines', async () => {
  const cli = fakeClaude(dir, { waiting: ['one'] });
  fs.appendFileSync(cli.file, '{"type":"queue-operation","operation":"enq');
  const first = await readQueueRecords(cli.file);
  assert.equal(first.records.length, 1);
  fs.appendFileSync(cli.file, 'ueue","content":"two","timestamp":"2026-12-25T10:01:00Z"}\n');
  const next = await readQueueRecords(cli.file, first.end);
  assert.deepEqual(next.records.map((r) => r.content), ['two']);
});

test('what waits follows the window\'s own rules: taken, dequeued and handed back are gone', () => {
  const at = (s) => `2026-12-25T10:00:0${s}Z`;
  const op = (operation, content, s) => ({ type: 'queue-operation', operation, content, timestamp: at(s) });
  const waiting = waitingQueue([
    op('enqueue', 'taken', 1), op('enqueue', 'handed back', 2), op('enqueue', 'still here', 3),
    op('enqueue', '<task-notification>x</task-notification>', 4),
    op('remove', 'taken', 5), op('popAll', 'handed back', 6),
  ]);
  assert.deepEqual(waiting.map((w) => w.key), ['still here']);
});

test('the parser stops showing a taken-back message as waiting and leaves other sessions\' alone', () => {
  const parser = new TranscriptParser('claude');
  const op = (operation, content) => ({ type: 'queue-operation', operation, content, timestamp: '2026-12-25T10:00:00Z' });
  parser.applyLine(op('enqueue', 'mine'));
  parser.applyLine(op('enqueue', PEER('Atlas', 'done')));
  const changed = [];
  assert.equal(noteQueuePop(parser, op('popAll', 'mine'), changed), true);
  assert.equal(parser.header.queue.waiting, 1);
  assert.equal(parser.header.queue.from.peer, 1);
  const mine = parser.blocks.find((b) => b.text === 'mine');
  assert.equal(mine.queueState, 'taken-back');
  assert.deepEqual(changed, [mine.key]);
  assert.equal(noteQueuePop(parser, op('enqueue', 'x'), []), false);
});

test('2.1.321 queue shapes: the box before Up, after Up with three, and a tall box showing only its end', () => {
  const before = composerBox(fixture('three-queued-2.1.321.txt'));
  assert.equal(before.raw.trim(), 'Press up to edit queued messages');
  const after = composerBox(fixture('after-up-three-2.1.321.txt'));
  const texts = ['first waiting message', 'second line one\nsecond line two', 'third waiting message'];
  assert.equal(boxShows(after, texts), true);
  assert.equal(boxShows(after, texts.slice(0, 2)), false);
  const tall = composerBox(fixture('after-up-tall-2.1.321.txt'));
  const long = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a long pasted message that goes on and on`).join('\n');
  assert.equal(boxShows(tall, [long, '[Image #2] look at this picture']), true);
  assert.equal(boxShows(tall, ['something else entirely']), false);
});

// Through the send engine: its locks, its checks and its real screen reader.
function engine(cli, { agent = 'claude' } = {}) {
  const sessionId = '11111111-2222-3333-4444-555555555555';
  const send = createSessionSend({
    snapshot: async () => ({ panes: [{ pane_id: 'p1', workspace_id: 'w1', agent, agent_session: { kind: 'id', value: sessionId } }], workspaces: [{ workspace_id: 'w1', label: 'x' }] }),
    readPane: async () => cli.screen(),
    terminalBridge: { getState: () => ({ controlledPaneId: 'p1' }), requestFocusPane: async () => ({ ok: true }), sendInput: (_id, keys) => { cli.press(keys); return { ok: true }; }, ensureDialogSize: async () => ({ ok: true }) },
    launchActions: { resumeSession: async () => {} },
    getSessionMeta: async () => ({ path: cli.file, provider: agent }),
    links: createLinkRegistry(),
    projectLabelForCwd: () => 'x',
    setXClipboardImage: async () => {},
    sleep: async () => {},
    sendLogFile: path.join(dir, `engine-${Math.random().toString(36).slice(2)}`, 'send-log.jsonl'),
  });
  return { send, sessionId, pane: { paneId: 'p1', workspaceId: 'w1' } };
}

test('through the send engine, take back returns the words and empties the box', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine', 'also mine'] });
  const { send, sessionId, pane } = engine(cli);
  assert.deepEqual(await send.takeBack({ sessionId, pane }), { ok: true, texts: ['mine', 'also mine'], images: [], reason: null });
  assert.equal(cli.box, '');
});

test('the send engine refuses a program that is not Claude, and a session with no window', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine'] });
  const codex = engine(cli, { agent: 'codex' });
  pressedNothing(cli, await codex.send.takeBack({ sessionId: codex.sessionId, pane: codex.pane }), /Only Claude/);
  pressedNothing(cli, await codex.send.takeBack({ sessionId: codex.sessionId }), /no running window/);
});

test('the send engine refuses while Harbor is still sending to that session', async () => {
  const cli = fakeClaude(dir, { waiting: ['mine'] });
  const { send, sessionId, pane } = engine(cli);
  const sending = send.send({ sessionId, text: 'on its way', pane }).catch(() => {});
  const result = await send.takeBack({ sessionId, pane });
  assert.match(result.reason, /still sending/);
  assert.ok(!cli.keys.includes('\x1b[A'));
  await sending;
});

test('a closed pane after the pop still returns the words and receives no clearing keys', async () => {
  const cli = fakeClaude(dir, { waiting: ['return me'] });
  const result = await takeBackFromClaude({
    file: cli.file, sleep: async () => {}, press: async (keys) => cli.press(keys),
    look: async () => {
      if (cli.keys.length) throw Error('closed');
      return { box: composerBox(cli.screen()) };
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.texts, ['return me']);
  assert.equal(cli.keys.length, 1);
});
