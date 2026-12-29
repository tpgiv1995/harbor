'use strict';

// The side chat of Claude Code 2.1.358 (src/main/side-chat.js). The screens are
// built to the layout measured on the real program; every word in them is invented.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sideChat, withoutSideChat, keptAnswers, KEYS } = require('../../src/main/side-chat.js');
const { createSideQuestion, readPanel } = require('../../src/main/side-question.js');
const { composerBox, createSessionSend, createLinkRegistry } = require('../../src/main/session-send.js');
const { showsSendNowHint } = require('../../src/main/send-now.js');
const { realTmpDir } = require('../support/real-tmpdir.js');

const COLUMN = 70;
const rule = '─'.repeat(120);
// Padded to the column as a terminal draws it: some characters take two.
const fill = (text) => text + ' '.repeat(COLUMN - [...text].reduce((n, c) => n + (/[\p{Emoji_Presentation}\u4e00-\u9fff]/u.test(c) ? 2 : /[\ufe0f]/u.test(c) ? 0 : 1), 0));
function chatScreen({ left = [], chat = [], hint = 'esc to go back · ctrl+x x to close', box = '', height = 20 } = {}) {
  const right = [...chat];
  while (right.length < height - 4) right.push('');
  right.push('─'.repeat(49), ' ❯ Ask a side question ⏎', '─'.repeat(49), `   ${hint}`);
  const rows = right.map((text, i) => `${fill(left[i] || '')}│${text}`.trimEnd());
  return [...rows, rule, `❯ ${box}`, rule, '  ⏵⏵ bypass permissions on'].join('\n');
}
const plain = (box = '') => ['● done', '', rule, `❯ ${box}`, rule, '  ⏵⏵ bypass permissions on'].join('\n');

test('who has the keyboard is read from the chat\'s own key line', () => {
  const chat = [' ❯ Which file was it?', '', ' ● notes.md'];
  assert.deepEqual(sideChat(chatScreen({ chat })), { keyboard: true, answering: false, rows: ['❯ Which file was it?', '', '● notes.md', ...Array(13).fill('')] });
  assert.equal(sideChat(chatScreen({ chat, hint: 'esc to stop · ctrl+x x to close' })).answering, true);
  assert.equal(sideChat(chatScreen({ chat, hint: 'ctrl+x tab to type here · /btw to hide' })).keyboard, false);
  assert.equal(sideChat(chatScreen({ chat, left: ['✅ all tests pass, 漢字 and more', '● more'] })).keyboard, true, 'wide characters beside it');
  // The trap this file exists for: the conversation's own box still reads as an empty, ready one.
  assert.equal(composerBox(chatScreen({ chat })).inside, '');
});

test('a plain screen, a panel and a reply that quotes such a chat are not one', () => {
  assert.equal(sideChat(plain()), null);
  assert.equal(sideChat(''), null);
  const quoted = ['● The new screen looks like this:', '', ...Array(12).fill('  some prose'), '  │─────────────────────', '  │ ❯ Ask a side question', '  │─────────────────────', '  │   esc to go back · ctrl+x x to close', plain()].join('\n');
  assert.equal(sideChat(quoted), null);
  // A whole diagram in the same words, too small and with nothing of the layout around it.
  const drawing = ['│ left   │ right', '│────────│────────────────────', '│        │ ❯ box', '│────────│────────────────────', '│        │ esc to go back', '', plain()].join('\n');
  assert.equal(sideChat(drawing), null);
});

test('wide characters, a tall draft and a low window hide nothing', () => {
  for (const mark of ['✅ passed', '漢字漢字漢字', '🚀 ✅ 漢', '⚠\ufe0f careful']) {
    const screen = chatScreen({ left: Array(20).fill(mark), chat: [' ❯ Which file?'] });
    assert.equal(sideChat(screen)?.keyboard, true, mark);
    assert.equal(withoutSideChat(screen).split('\n')[17], mark, 'beside its own box too');
  }
  const draft = chatScreen({ chat: [' ❯ Which file?'] }).split('\n');
  const box = draft.findIndex((line) => line.includes('Ask a side question'));
  draft.splice(box, 1, ...Array.from({ length: 20 }, (_, i) => `${' '.repeat(COLUMN)}│ ${i ? ' ' : '❯'} a long draft, row ${i}`));
  assert.equal(sideChat(draft.join('\n'))?.keyboard, true);
  assert.equal(sideChat(chatScreen({ height: 4 }))?.keyboard, true, 'only its box is left');
});

test('the conversation\'s rows are read without the chat\'s half', () => {
  const left = ['❯ first', '', '● 漢字 done', '', '  ❯ the waiting message', '    ⎿  Queued · ctrl+x ctrl+s to send now'];
  const screen = withoutSideChat(chatScreen({ left, chat: [' ❯ Which file?', '', ' ● notes.md │ and a bar'] }));
  assert.deepEqual(screen.split('\n').slice(0, 6), left);
  assert.ok(showsSendNowHint(composerBox(screen)), 'the queued message is seen beside the chat');
  assert.equal(showsSendNowHint(composerBox(chatScreen({ left }))), false, 'which the raw screen hides');
  assert.equal(withoutSideChat(plain('x')), plain('x'));
});

const record = (value, at = Date.now()) => `${JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'system', subtype: 'informational', content: '', pluginRow: { plugin: 'cc-plugin-btw', name: 'state:kept', data: { key: 'chat', id: 'btw-1', ...(value ? { value } : {}) } } })}\n`;

test('the answer comes from the transcript: whole, its own question, only what was written after the question', async () => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'side-chat-'));
  try {
    const file = path.join(dir, 's.jsonl');
    fs.writeFileSync(file, record([{ question: 'Which file?', calls: [], answer: 'an answer from yesterday' }], Date.now() - 86_400_000));
    const kept = await keptAnswers(() => file, Date.now());
    assert.equal(await kept('Which file?'), null, 'an older answer to the same question is not this one');
    const long = `# Files\n\n- größe.md\n- ${'x'.repeat(5 * 1024 * 1024)}`; // longer than one read
    const line = record([{ question: 'Another one', calls: [], answer: 'no' }, { question: 'Which  file?', calls: [], answer: long }]);
    const bytes = Buffer.from(`{"type":"assistant"}\n${line}`);
    const cut = bytes.indexOf('größe') + 3; // in the middle of a character
    fs.appendFileSync(file, bytes.subarray(0, cut));
    assert.equal(await kept('Which file?'), null, 'half a line is not read');
    fs.appendFileSync(file, bytes.subarray(cut));
    assert.equal(await kept('Which file?'), long);
    fs.appendFileSync(file, record(null));
    assert.equal(await kept('Which file?'), long, 'closing the chat takes nothing back');
    // Replaced by a longer and by a shorter file: old answers stay old, a new one is found.
    const other = await keptAnswers(() => file, Date.now());
    const old = record([{ question: 'Which file?', calls: [], answer: 'old' }], Date.now() - 60_000);
    fs.writeFileSync(`${file}.new`, old + `${'{"type":"assistant"}\n'.repeat(400_000)}`);
    fs.renameSync(`${file}.new`, file);
    assert.equal(await other('Which file?'), null, 'an old answer in a longer file');
    fs.writeFileSync(`${file}.new`, old + record([{ question: 'Which file?', calls: [], answer: 'new' }], Date.now() + 5));
    fs.renameSync(`${file}.new`, file);
    assert.equal(await other('Which file?'), 'new');
    // Written over in place, and longer than before.
    const inPlace = path.join(dir, 'in-place.jsonl');
    fs.writeFileSync(inPlace, '{"type":"assistant","n":1}\n');
    const over = await keptAnswers(() => inPlace, Date.now());
    fs.writeFileSync(inPlace, record([{ question: 'Which file?', calls: [], answer: 'in place' }], Date.now() + 5));
    assert.equal(await over('Which file?'), 'in place');
    // A transcript that does not exist yet when the question goes in.
    let at = null;
    const later = await keptAnswers(async () => at, Date.now());
    assert.equal(await later('Which file?'), null);
    at = path.join(dir, 'later.jsonl');
    fs.writeFileSync(at, record([{ question: 'Which file?', calls: [], answer: 'first' }], Date.now() + 5));
    assert.equal(await later('Which file?'), 'first');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A window that behaves as the real one did, driven through the production question.
function harness({ onAsk, file = null }) {
  let now = 0;
  const state = { mode: 'plain', box: '', chord: false, keys: [] };
  const screen = () => {
    if (state.mode === 'plain') return plain(state.box);
    const hint = { answering: 'esc to stop · ctrl+x x to close', done: 'esc to go back · ctrl+x x to close', left: 'ctrl+x tab to type here · /btw to hide' }[state.mode];
    return chatScreen({ hint, chat: [' ❯ Which file?', '', ...(state.mode === 'answering' ? [' · Answering…'] : [' ● not the whole answer'])] });
  };
  const type = async (keys) => {
    state.keys.push(keys);
    if (state.chord) { state.chord = false; if (keys === KEYS.close && state.mode !== 'left') state.mode = 'plain'; else if (keys === KEYS.other) state.mode = state.mode === 'left' ? 'done' : 'left'; return; }
    if (keys === KEYS.chord) { state.chord = true; return; }
    if (keys === '\r') { state.box = ''; state.mode = 'answering'; onAsk?.(state); return; }
    state.box = keys.trimEnd();
  };
  const side = createSideQuestion({
    clock: () => now,
    sleep: async (ms) => { now += ms; state.tick?.(now); },
    sessionSend: { holdPrompt: (_target, fn, { owns }) => { state.owns = owns; return fn({ screen: async () => screen(), type, cols: 120, transcript: () => file }); } },
  });
  return { state, side, screen };
}

// The production send path against a window whose side chat has the keyboard.
function window(state) {
  const typed = [];
  let chord = false;
  const { emitter, ...send } = createSessionSend({
    isReadOnly: (_, paneId) => paneId === 'p' && state.readOnly,
    snapshot: async () => ({ panes: [{ pane_id: 'p', workspace_id: 'w', agent: 'claude', agent_session: { value: 's' } }] }),
    readPane: async () => { if (state.blindAfter && typed.length > 1) return ''; if (state.blanks > 0) { state.blanks -= 1; return ''; } return state.open ? chatScreen({ hint: state.focus ? 'esc to go back · ctrl+x x to close' : 'ctrl+x tab to type here · /btw to hide' }) : plain(); },
    terminalBridge: {
      getState: () => ({ controlledPaneId: 'p' }), requestFocusPane: async () => ({ ok: true }), ensureDialogSize: async () => ({ ok: true }),
      sendInput: (_id, keys) => {
        typed.push([state.open && state.focus ? 'chat' : 'conversation', keys]);
        if (chord) { chord = false; if (keys === KEYS.other && !state.stuck) state.focus = !state.focus; } else if (keys === KEYS.chord) chord = true;
        return { ok: true };
      },
    },
    launchActions: { resumeSession: async () => {} }, getSessionMeta: async () => null, links: createLinkRegistry(),
    projectLabelForCwd: () => 'x', sleep: async () => { await null; }, setXClipboardImage: async () => {},
  });
  return { send, typed };
}

test('a pin lost while reading the side chat prevents the keyboard chord', async () => {
  const state = { open: true, focus: true };
  const { send, typed } = window(state);
  const handoff = send.giveBackKeyboard('p');
  state.readOnly = true;
  await assert.rejects(handoff, { code: 'READ_ONLY' });
  assert.deepEqual(typed, []);
});

test('the keyboard is handed back once, for a Stop and a send at the same moment, and after unreadable frames', async () => {
  const state = { open: true, focus: true, blanks: 2 };
  const { send, typed } = window(state);
  await Promise.all([send.giveBackKeyboard('p'), send.giveBackKeyboard('p')]);
  assert.deepEqual(typed, [['chat', KEYS.chord], ['chat', KEYS.other]]);
  await send.giveBackKeyboard('p');
  assert.equal(typed.length, 2, 'nothing is pressed when the conversation has it');
  Object.assign(state, { focus: true, stuck: true });
  await assert.rejects(send.giveBackKeyboard('p'), /side chat in this window has the keyboard/);
  // Screens nobody can read after the keys are no proof that it worked.
  const blind = { open: true, focus: true, stuck: true, blanks: 0 };
  const other = window(blind);
  const press = other.send.giveBackKeyboard('p');
  blind.blindAfter = true;
  await assert.rejects(press, /side chat in this window has the keyboard/);
});

test('a side question beside a chat that is already open is refused before a key is pressed', async () => {
  for (const [focus, says] of [[true, /Ctrl\+X, then X/], [false, /Type \/btw there/]]) {
    const { send, typed } = window({ open: true, focus });
    const side = createSideQuestion({ sessionSend: send });
    const result = await side.ask({ sessionId: 's', paneId: 'p', text: 'Which file?' });
    assert.equal(result.ok, false);
    assert.match(result.reason, says);
    assert.deepEqual(typed, []);
  }
});

test('a side question in a wide window: the whole answer, and the chat is closed', async () => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'side-chat-'));
  try {
    const file = path.join(dir, 's.jsonl');
    fs.writeFileSync(file, '');
    const h = harness({ file, onAsk: (state) => { state.tick = (now) => { if (now > 1000 && state.mode === 'answering') { state.mode = 'done'; fs.appendFileSync(file, record([{ question: 'Which file?', calls: [], answer: 'notes.md\n\n- line two' }])); } }; } });
    const result = await h.side.ask({ sessionId: 's', paneId: 'p', text: 'Which file?' });
    assert.deepEqual(result, { ok: true, answer: 'notes.md\n\n- line two', partial: false, reason: '' });
    assert.equal(h.state.mode, 'plain');
    assert.deepEqual(h.state.keys, ['/btw Which file? ', '\r', KEYS.chord, KEYS.close]);
    h.state.mode = 'done';
    assert.equal(h.state.owns(h.screen()), true, 'the window draws no card for it');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a chat that stops without an answer, or is left by hand, never passes for one', async () => {
  const stopped = harness({ onAsk: (state) => { state.tick = (now) => { if (now > 1000 && state.mode === 'answering') state.mode = 'done'; }; } });
  const result = await stopped.side.ask({ sessionId: 's', paneId: 'p', text: 'Which file?' });
  assert.equal(result.ok, false);
  assert.match(result.reason, /without a whole answer: not the whole answer$/);
  assert.equal(stopped.state.mode, 'plain');
  // Cancelled while the keyboard is back in the conversation: it is taken over first, then closed.
  const cancelled = harness({ onAsk: (state) => { state.tick = (now) => { if (now > 600 && state.mode === 'answering') { state.mode = 'left'; cancelled.side.cancel({ sessionId: 's' }); } }; } });
  const other = await cancelled.side.ask({ sessionId: 's', paneId: 'p', text: 'Which file?' });
  assert.deepEqual([other.ok, other.reason], [false, 'Cancelled']);
  assert.deepEqual(cancelled.state.keys.slice(-4), [KEYS.chord, KEYS.other, KEYS.chord, KEYS.close]);
});

test('the narrow panel of 2.1.358: its key line is lower case and a longer answer has an arrow', () => {
  const panel = readPanel(['● done', '▔'.repeat(60), '  /btw Which file?', '', '    - one', '    - two                                                   ↓', '', '  ↑/↓ to scroll · c to copy · f to fork · esc to close'].join('\n'));
  assert.deepEqual([panel.state, panel.body], ['answered', ['    - one', '    - two']]);
  const arrow = readPanel(['● done', '▔'.repeat(60), '  /btw Up or down?', '', '    ↓', '', '  c to copy · esc to close'].join('\n'));
  assert.deepEqual(arrow.body, ['    ↓'], 'an answer that is an arrow');
});
