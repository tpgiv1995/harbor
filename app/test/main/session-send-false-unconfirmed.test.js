'use strict';

// Two delivered sends that read "could not confirm the message reached the
// session" (2026-12-28), replayed in the shapes their transcripts hold:
// 1. Claude 2.1.358 writes a queue record WITHOUT the message's words while
//    its prompt hooks have not seen it yet (a turn just starting, a compaction).
// 2. Codex 0.177+ copies a pasted picture to a temp file of its own and records
//    that path, not the one Harbor pasted.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { createSessionSend, createLinkRegistry } = require('../../src/main/session-send.js');
const { createSentWords, sentWords } = require('../../src/main/providers/sent-words.js');
const { TranscriptParser } = require('../../src/main/providers/transcript.js');

const RULE = '─'.repeat(60);
const dirs = [];
test.after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });
const tempDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-false-unconfirmed-')); dirs.push(dir); return dir; };

// Claude's prompt box: what is typed stands in it; Enter moves it above the box,
// where a queued message waits. `onEnter` writes what Claude writes.
function claudeHarness({ onEnter = () => {}, takes = true } = {}) {
  const dir = tempDir();
  const transcript = path.join(dir, 't.jsonl');
  fs.writeFileSync(transcript, '');
  const state = { controlledPaneId: 'pane-1', draft: '', above: 'conversation' };
  const append = (record) => fs.appendFileSync(transcript, `${JSON.stringify(record)}\n`);
  const deps = {
    snapshot: async () => ({ panes: [{ pane_id: 'pane-1', workspace_id: 'ws-1' }], workspaces: [{ workspace_id: 'ws-1', label: 'harbor' }] }),
    terminalBridge: {
      getState: () => ({ controlledPaneId: state.controlledPaneId }),
      requestFocusPane: async ({ paneId }) => { state.controlledPaneId = paneId; return { ok: true }; },
      sendInput: (paneId, text) => {
        if (text === '\r') {
          if (takes && state.draft) { state.above += `\n\n❯ ${state.draft}\n  ctrl+x ctrl+s to send now`; state.draft = ''; onEnter(append); }
        } else if (!/^[\x00-\x1f\x7f]/.test(text) || text.startsWith('\x1b[200~')) state.draft += text.replace(/\x1b\[20[01]~/g, '');
        return { ok: true };
      },
      ensureDialogSize: async () => ({ ok: true }),
    },
    launchActions: { resumeSession: async () => {} },
    getSessionMeta: async () => ({ cwd: '/x', path: transcript, provider: 'claude' }),
    links: createLinkRegistry(),
    projectLabelForCwd: () => 'harbor',
    sleep: async () => {},
    imageFileReady: async () => true,
    captureDir: path.join(dir, 'captures'),
    sendLogFile: path.join(dir, 'send-log.jsonl'),
    readPane: async () => `${state.above}\n${RULE}\n❯ ${state.draft}\n${RULE}`,
  };
  return { deps, transcript, append };
}

async function sendAndWait(h, sessionId, text, { budget = 700, wait = 1100 } = {}) {
  process.env.HARBOR_CONFIRM_TIMEOUT_MS = String(budget);
  try {
    const send = createSessionSend(h.deps);
    const statuses = [];
    send.emitter.on('status', (value) => statuses.push(value));
    await send.send({ sessionId, text, pane: { paneId: 'pane-1' } });
    await new Promise((resolve) => setTimeout(resolve, wait));
    return statuses;
  } finally {
    delete process.env.HARBOR_CONFIRM_TIMEOUT_MS;
  }
}

const textless = (sessionId, at = Date.now()) => ({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(at).toISOString(), sessionId });
const failed = (statuses) => statuses.filter((one) => one.phase === 'error');

test('a send Claude queues without its words, the moment its Enter was taken, is delivered', async () => {
  const h = claudeHarness({ onEnter: (append) => append(textless('s-queued')) });
  const statuses = await sendAndWait(h, 's-queued', 'use the second printer for these');
  assert.deepEqual(failed(statuses), []);
  assert.equal(statuses.at(-1).phase, 'sent');
});

test('a wordless queue record from another moment, or a message still in the prompt, confirms nothing', async () => {
  for (const [name, at] of [['before the Enter', -60_000], ['long after it', 60_000]]) {
    const h = claudeHarness({ onEnter: (append) => append(textless('s-other', Date.now() + at)) });
    const statuses = await sendAndWait(h, 's-other', 'use the second printer for these');
    assert.equal(failed(statuses).length, 1, name);
  }
  // Claude never took the Enter: the prompt still holds the message.
  const held = claudeHarness({ takes: false });
  held.append(textless('s-held', Date.now() + 200));
  assert.equal(failed(await sendAndWait(held, 's-held', 'use the second printer for these', { wait: 1400 })).length, 1, 'still in the prompt');
  // A queue record that has words is still judged by them.
  const named = claudeHarness({ onEnter: (append) => append({ ...textless('s-named'), content: 'something else' }) });
  assert.equal(failed(await sendAndWait(named, 's-named', 'use the second printer for these')).length, 1, 'other words');
});

test('of two quick sends, a wordless queue record confirms only the one typed last before it', async () => {
  // Claude takes the first Enter and records nothing; the second one's record has no words.
  let enters = 0;
  const h = claudeHarness({ onEnter: (append) => { enters += 1; if (enters === 2) append(textless('s-two')); } });
  process.env.HARBOR_CONFIRM_TIMEOUT_MS = '700';
  try {
    const send = createSessionSend(h.deps);
    const settled = [];
    const prepared = { path: h.transcript, preSize: 0 };
    await send.send({ sessionId: 's-two', text: 'the first of the two', pane: { paneId: 'pane-1' } });
    const firstAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 30));
    await send.send({ sessionId: 's-two', text: 'the second of the two', pane: { paneId: 'pane-1' } });
    const span = (words) => ({ from: firstAt - 5000, to: firstAt + 5000, owns: (at) => sentWords.find('s-two', at) === words });
    for (const words of ['the first of the two', 'the second of the two']) {
      settled.push(await send.confirmDelivery('s-two', words, { prepared, timeoutMs: 700, entered: span(words) }).catch((error) => error.code));
    }
    assert.deepEqual(settled, ['UNCONFIRMED', true]);
  } finally {
    delete process.env.HARBOR_CONFIRM_TIMEOUT_MS;
  }
});

test('the window draws a wordless queued message with the words Harbor sent, once', async () => {
  const sessionId = 's-window';
  const text = 'print the short list first';
  const h = claudeHarness({ onEnter: (append) => append(textless(sessionId)) });
  await sendAndWait(h, sessionId, text);
  const parser = new TranscriptParser('claude');
  const lines = fs.readFileSync(h.transcript, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  for (const line of lines) parser.applyLine(line);
  assert.deepEqual(parser.blocks.map((b) => [b.text, b.queueState]), [[text, 'waiting']]);
  assert.deepEqual(parser.header.queue.from, { you: 1, peer: 0, task: 0 });
  // The idle path: a dequeue, then the turn's own record.
  const later = new Date(Date.now() + 2000).toISOString();
  parser.applyLine({ type: 'queue-operation', operation: 'dequeue', timestamp: later, sessionId });
  parser.applyLine({ type: 'user', message: { role: 'user', content: text }, origin: { kind: 'human' }, promptSource: 'queued', timestamp: later, uuid: 'u1' });
  assert.deepEqual(parser.blocks.map((b) => [b.text, b.queueState]), [[text, 'delivered']], 'one bubble, not two');
  assert.equal(parser.header.queue, null);
});

test('a wordless queued message Harbor did not send is counted as a person\'s and settles when Claude takes it', () => {
  const at = '2026-12-29T02:23:52.273Z';
  const op = (operation, content) => ({ type: 'queue-operation', operation, ...(content === undefined ? {} : { content }), timestamp: at, sessionId: 's-unknown' });
  // Mid-turn: by then the hooks have seen it, so the pick-up names it.
  const midTurn = new TranscriptParser('claude');
  midTurn.applyLine(op('enqueue'));
  assert.deepEqual(midTurn.header.queue.from, { you: 1, peer: 0, task: 0 });
  midTurn.applyLine(op('remove', '<cross-session-message from-name="lead">hold</cross-session-message>'));
  assert.equal(midTurn.header.queue.waiting, 1, 'another session\'s message is not this one');
  midTurn.applyLine(op('remove', 'print the long list'));
  assert.equal(midTurn.header.queue, null, 'nothing waits for ever');
  midTurn.applyLine({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'print the long list', origin: { kind: 'human' } }, timestamp: at, uuid: 'q1' });
  assert.deepEqual(midTurn.blocks.map((b) => b.text), ['print the long list']);
  // Between turns.
  const idle = new TranscriptParser('claude');
  idle.applyLine(op('enqueue'));
  idle.applyLine(op('dequeue'));
  idle.applyLine({ type: 'user', message: { role: 'user', content: 'print the long list' }, origin: { kind: 'human' }, promptSource: 'queued', timestamp: at, uuid: 'u1' });
  assert.deepEqual(idle.blocks.map((b) => b.text), ['print the long list']);
  assert.equal(idle.header.queue, null);
});

test('words Claude recorded differently from what Harbor typed still make one bubble', () => {
  sentWords.note('s-differs', 'print the list', Date.parse('2026-12-29T02:23:52.100Z'));
  const op = (operation, content) => ({ type: 'queue-operation', operation, ...(content === undefined ? {} : { content }), timestamp: '2026-12-29T02:23:52.273Z', sessionId: 's-differs' });
  const recorded = 'print the list (checked)';
  const attachment = { type: 'attachment', attachment: { type: 'queued_command', prompt: recorded, origin: { kind: 'human' } }, timestamp: '2026-12-29T02:24:10.000Z', uuid: 'q1' };
  const midTurn = new TranscriptParser('claude');
  for (const line of [op('enqueue'), op('remove', recorded), attachment]) midTurn.applyLine(line);
  assert.deepEqual(midTurn.blocks.map((b) => [b.text, b.queueState]), [[recorded, 'delivered']]);
  const idle = new TranscriptParser('claude');
  for (const line of [op('enqueue'), op('dequeue'), { type: 'user', message: { role: 'user', content: recorded }, origin: { kind: 'human' }, promptSource: 'queued', timestamp: '2026-12-29T02:24:10.000Z', uuid: 'u1' }]) idle.applyLine(line);
  assert.deepEqual(idle.blocks.map((b) => [b.text, b.queueState]), [[recorded, 'delivered']]);
});

test('sent words answer only for their own session and moment, and are bounded', () => {
  const words = createSentWords({ keep: 2, sessions: 2, windowMs: 1000 });
  words.note('a', 'first', 1000);
  words.note('a', 'second', 1500);
  assert.equal(words.find('a', 1400), 'first');
  assert.equal(words.find('a', 1600), 'second');
  assert.equal(words.find('a', 900), null, 'typed after the record');
  assert.equal(words.find('a', 9000), null, 'long before the record');
  assert.equal(words.find('b', 1600), null);
  words.note('a', 'third', 1700);
  assert.equal(words.find('a', 1400), null, 'the oldest is let go');
  words.note('b', 'x', 1);
  words.note('c', 'y', 1);
  assert.equal(words.find('a', 1800), null, 'the oldest session is let go');
});

// 2. CODEX'S OWN COPY.
const codexTurn = (file, caption) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [
  { type: 'input_text', text: `<image name=[Image #1] path="${file}">` },
  { type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'original' },
  { type: 'input_text', text: '</image>' },
  { type: 'input_text', text: `[Image #1] ${caption}` },
] } });

test('a picture Codex copied to its own temp file confirms when it is the same picture', async () => {
  const dir = tempDir();
  const transcript = path.join(dir, 't.jsonl');
  const pasted = path.join(dir, 'paste-1.png');
  const copy = path.join(dir, 'codex-clipboard-DYnW69.png');
  const caption = 'where does this message come from';
  await fsp.writeFile(pasted, Buffer.from('the picture that was sent'));
  const send = createSessionSend(claudeHarness().deps);
  const confirm = async (record) => {
    await fsp.writeFile(transcript, `${JSON.stringify(record)}\n`);
    return send.confirmDelivery('s', caption, { prepared: { path: transcript, preSize: 0 }, timeoutMs: 900, images: 1, paths: [pasted] });
  };
  const unconfirmed = (error) => error.code === 'UNCONFIRMED';

  await fsp.writeFile(copy, Buffer.from('the picture that was sent'));
  assert.equal(await confirm(codexTurn(copy, caption)), true, 'the same bytes');
  assert.equal(await confirm({ type: 'event_msg', payload: { type: 'user_message', message: `[Image #1] ${caption}`, local_images: [copy] } }), true, 'a user_message naming the copy');

  // Same caption, same length, another picture.
  const other = path.join(dir, 'codex-clipboard-Zz91Qa.png');
  await fsp.writeFile(other, Buffer.from('the picture that was SENT'));
  await assert.rejects(confirm(codexTurn(other, caption)), unconfirmed, 'another picture');
  await assert.rejects(confirm(codexTurn(path.join(dir, 'codex-clipboard-gone00.png'), caption)), unconfirmed, 'a copy that cannot be read proves nothing');
  const elsewhere = path.join(dir, 'older.png');
  await fsp.copyFile(pasted, elsewhere);
  await assert.rejects(confirm(codexTurn(elsewhere, caption)), unconfirmed, 'only a file Codex itself wrote is compared');
});
