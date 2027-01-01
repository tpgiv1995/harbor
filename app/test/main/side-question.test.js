'use strict';

// Generated examples of the two CLI layouts.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  createSideQuestion, readPanel, isOurQuestion, newRows, answerMarkdown, cleanQuestion,
} = require('../../src/main/side-question.js');
const { createSessionSend, composerBox } = require('../../src/main/session-send.js');
const { realTmpDir } = require('../support/real-tmpdir.js');

function capture(name) {
  if (name === 'narrow-asking') return panelScreen('Question…', [], { asking: true });
  return promptScreen(name === 'idle-draft' ? 'unfinished text' : '').replaceAll(RULE, '─'.repeat(120));
}
function recording(name) {
  const full = name.startsWith('full');
  const narrow = name === 'narrow-markdown';
  const question = name === 'default-short' ? 'Which file did I ask you to read?' : 'Explain this example';
  const pages = [];
  if (name.endsWith('long')) {
    const lines = numbers(full ? 75 : 90).split('\n');
    for (let i = 0; i < lines.length - 3; i += 16) pages.push(lines.slice(i, i + 21));
  } else if (narrow) {
    pages.push(['The retry policy lives at C:/Users/someone/AppData', '/Local/Temp/very-long-folder-name/retry-policy.js',
      'and controls how failed requests are repeated.', '', '- Attempts', '  - Capped at three tries per request', '- Delay grows',
      '', 'const delay = (attempt) => 2 ** attempt * 100;', 'const shouldRetry = (err) => err.code ===', '"ETIMEDOUT";',
      '', '┌─────────────┬───────┐', '│   Setting   │ Value │', '├─────────────┼───────┤',
      '│ maxAttempts │ 3     │', '├─────────────┼───────┤', '│ baseDelayMs │ 100   │', '└─────────────┴───────┘']);
  } else if (name === 'full-failed') pages.push(['(API error: 400 Example failure)']);
  else if (full) pages.push(["You asked me to read docs/nothing.md, which doesn't exist."]);
  else pages.push(['You asked me to read docs/nothing.md. A search found no such file in the working directory.']);
  const draw = (body) => {
    let frame = panelScreen(question, body || [], { asking: !body });
    if (!full) frame = frame.split('\n').map((line) => line.replace(/^  /, '')).join('\n');
    if (narrow) frame = frame.replace(' · Esc to close', '\n  · Esc to close');
    if (name === 'full-during-turn') frame = frame.replace('● done', '· Working…');
    return frame;
  };
  return { question, frames: [promptScreen(''), promptScreen('/btw ' + question), draw(null), ...pages.map(draw), promptScreen('')] };
}

const DOWN = '\x1b[B';
const ESC = '\x1b';
const squash = (s) => s.replace(/\s+/g, '');

function fakeClock() {
  let now = 0;
  return { clock: () => now, sleep: async (ms) => { now += ms; } };
}

// The module against one io, with no locks: what it types is recorded.
function asker(io) {
  const time = fakeClock();
  const keys = [];
  const wrapped = { cols: io.cols ?? 120, screen: async () => io.screen(), type: async (data) => { keys.push(data); io.type(data); } };
  const side = createSideQuestion({ sessionSend: { holdPrompt: async (_target, fn) => fn(wrapped) }, ...time });
  return { side, keys, ask: (text, extra = {}) => side.ask({ sessionId: 's1', paneId: 'p1', text, ...extra }) };
}

// Plays a recording: the typed line, Enter, the panel, each arrow, Escape.
function replay(frames, cols = 120) {
  let at = 0;
  const find = (from, test_) => { const i = frames.findIndex((f, n) => n >= from && test_(f)); return i < 0 ? at : i; };
  return {
    cols,
    screen() {
      const frame = frames[at];
      if (readPanel(frame)?.state === 'asking' && at < frames.length - 1) at += 1;
      return frame;
    },
    type(data) {
      if (data.startsWith('/btw ')) at = find(0, (f) => composerBox(f)?.inside === squash(data));
      else if (data === '\r') at = find(at, (f) => Boolean(readPanel(f)));
      else if (data === ESC) at = frames.length - 1;
      else if (data === DOWN) {
        const body = readPanel(frames[at])?.body.join('\n');
        at = find(at + 1, (f) => { const p = readPanel(f); return p && p.body.join('\n') !== body; });
      }
    },
  };
}
const play = async (name, cols) => {
  const data = recording(name);
  const h = asker(replay(data.frames, cols));
  return { ...h, result: await h.ask(data.question) };
};
const numbers = (n) => [...Array.from({ length: n }, (_, i) => String(i + 1)), 'END OF LIST'].join('\n');

test('a short answer is read from the panel, and the panel is closed', async () => {
  const { result, keys } = await play('default-short');
  assert.deepEqual(result, { ok: true, answer: 'You asked me to read docs/nothing.md. A search found no such file in the working directory.', partial: false, reason: '' });
  assert.equal(keys[0], '/btw Which file did I ask you to read? ', 'one typed line');
  assert.ok(!keys.join('').includes('\x1b[200~'), 'never pasted: a pasted /btw goes into the conversation');
  assert.deepEqual(keys.slice(1), ['\r', DOWN, DOWN, ESC], 'the end is asked twice, then the panel is closed');
});

test('a long answer comes back whole, rows out of view included (both renderers)', async () => {
  for (const [name, count] of [['default-long', 90], ['full-long', 75]]) {
    const { result, keys } = await play(name);
    assert.equal(result.answer, numbers(count), name);
    assert.equal(result.partial, false, name);
    assert.equal(keys.at(-1), ESC, name);
  }
});

test('a question asked while a turn runs is answered', async () => {
  const { result } = await play('full-during-turn');
  assert.equal(result.ok, true);
  assert.equal(result.answer, 'You asked me to read docs/nothing.md, which doesn\'t exist.');
});

test('the program\'s own failure line is a failure, not an answer', async () => {
  const { result, keys } = await play('full-failed');
  assert.equal(result.ok, false);
  assert.equal(result.answer, '');
  assert.match(result.reason, /^Claude could not answer: API error: 400 .*Ask again/);
  assert.equal(keys.at(-1), ESC);
});

test('a narrow pane: wrapped lines rejoined, a cut word made whole, the table rebuilt, code lines kept', async () => {
  const { result } = await play('narrow-markdown', 54);
  assert.equal(result.ok, true);
  assert.ok(result.answer.includes('The retry policy lives at C:/Users/someone/AppData/Local/Temp/very-long-folder-name/retry-policy.js and controls how failed requests are repeated.'), result.answer);
  assert.ok(result.answer.includes('- Attempts\n  - Capped at three tries per request\n- Delay grows'), result.answer);
  assert.ok(result.answer.includes('2 ** attempt * 100;\nconst shouldRetry'), 'two full-width code lines stay two lines');
  assert.ok(result.answer.includes('| Setting | Value |\n| --- | --- |\n| maxAttempts | 3 |\n| baseDelayMs | 100 |'), result.answer);
});

test('the panel is read in both renderers and a narrow pane, and nothing else is one', () => {
  const asking = readPanel(capture('narrow-asking'));
  assert.equal(asking.state, 'asking');
  assert.ok(asking.question.endsWith('…'));
  assert.equal(readPanel(capture('idle-empty')), null);
  assert.equal(readPanel(capture('idle-draft')), null);
  assert.equal(readPanel('  Manage MCP servers\n\n    ❯ one\n\n  ↑/↓ to navigate · Esc to close'), null, 'another panel with the same key line');
  const done = recording('narrow-markdown').frames.map(readPanel).find((p) => p?.state === 'answered');
  assert.ok(done, 'the key line wrapped over two rows still ends the answer');
});

test('an answer is taken only under its own question', () => {
  assert.ok(isOurQuestion({ question: 'what is on row 3?' }, 'what is on row 3?'));
  assert.ok(isOurQuestion({ question: 'what is on…' }, 'what is on row 3?'), 'cut by the pane');
  assert.ok(!isOurQuestion({ question: 'what is on row 2?' }, 'what is on row 3?'));
  assert.ok(!isOurQuestion({ question: 'what is on' }, 'what is on row 3?'), 'not cut, so it must be the whole line');
  assert.ok(!isOurQuestion({ question: '…' }, 'anything'));
});

test('scroll windows are joined by their overlap, or not at all', () => {
  assert.deepEqual(newRows(['a', 'b', 'c', 'd', 'e'], ['d', 'e', 'f', 'g', 'h']), ['f', 'g', 'h']);
  assert.deepEqual(newRows(['a', 'b', 'c', 'd', 'e'], ['b', 'c', 'd', 'e', 'f']), ['f']);
  assert.equal(newRows(['a', 'b', 'c', 'd', 'e'], ['v', 'w', 'x', 'y', 'z']), null);
});

test('rows that merely end early are not joined', () => {
  assert.equal(answerMarkdown(['    one short line', '    Another one'], { indent: 4, cols: 120 }), 'one short line\nAnother one');
});

test('the question is one clean line', () => {
  assert.equal(cleanQuestion('  what\nis\tthis\u200b file\u0007now? \r\n'), 'what is this file now?');
});

// ── A scripted program, for what a recording cannot show on demand ──
const RULE = '─'.repeat(60);
const promptScreen = (inside) => `● done\n\n${RULE}\n❯ ${inside}\n${RULE}\n  ⏵⏵ auto mode on`;
const panelScreen = (question, body, { asking = false } = {}) => [
  '● done', '▔'.repeat(60), '', `    /btw ${question}`, '', ...(asking ? ['      ✽ Answering…', '', '    Esc to close'] : [...body.map((l) => `      ${l}`), '', '    ↑/↓ to scroll · c to copy · f to fork · Esc to close']),
].join('\n');

function program({ box = (line) => line, swallow = 0, opens = true, answerAfter = 0, closesAfter = null, windows = [['yes']] } = {}) {
  let state = 'idle';
  let line = '';
  let swallowed = 0;
  let reads = 0;
  let at = 0;
  return {
    screen() {
      const question = line.replace(/^\/btw /, '');
      if (state === 'idle') return promptScreen('');
      if (state === 'typed') return promptScreen(box(line));
      reads += 1;
      if (closesAfter !== null && reads > closesAfter) return promptScreen('');
      return panelScreen(question, windows[at], { asking: reads <= answerAfter });
    },
    type(data) {
      if (data.startsWith('/btw ')) { line = data.trimEnd(); state = 'typed'; }
      else if (data === '\r') {
        if (swallowed < swallow) swallowed += 1;
        else if (opens) state = 'panel';
      } else if (data === ESC) state = 'idle';
      else if (data === DOWN) at = Math.min(at + 1, windows.length - 1);
    },
  };
}

test('Enter is not pressed unless the box shows exactly the typed line', async () => {
  const h = asker(program({ box: (line) => `old words ${line}` }));
  const result = await h.ask('where?');
  assert.equal(result.ok, false);
  assert.match(result.reason, /did not press Enter/);
  assert.deepEqual(h.keys, ['/btw where? ']);
});

test('a swallowed Enter gets one more, only while the box holds the line', async () => {
  const h = asker(program({ swallow: 1 }));
  assert.equal((await h.ask('where?')).ok, true);
  assert.equal(h.keys.filter((k) => k === '\r').length, 2);
});

test('when the side view does not open, nothing more is typed, no Escape included', async () => {
  const h = asker(program({ opens: false }));
  const result = await h.ask('where?');
  assert.equal(result.ok, false);
  assert.match(result.reason, /did not open.*still in the terminal/);
  assert.deepEqual(h.keys, ['/btw where? ', '\r', '\r']);
});

test('a panel closed in the terminal ends the wait, with no key sent into the prompt', async () => {
  const h = asker(program({ answerAfter: 100, closesAfter: 3 }));
  const result = await h.ask('where?');
  assert.match(result.reason, /closed in the terminal/);
  assert.ok(!h.keys.includes(ESC) && !h.keys.includes(DOWN));
});

test('a panel that goes away while the answer is read gives part of it, and no Escape', async () => {
  const h = asker(program({ closesAfter: 3, windows: [['a', 'b', 'c', 'd', 'e']] }));
  const result = await h.ask('where?');
  assert.equal(result.partial, true);
  assert.equal(result.answer, 'a\nb\nc\nd\ne');
  assert.ok(!h.keys.includes(ESC) && !h.keys.includes(DOWN));
});

test('no answer in time closes the panel and says so', async () => {
  const h = asker(program({ answerAfter: Infinity }));
  const result = await h.ask('where?');
  assert.match(result.reason, /No answer came in time/);
  assert.equal(h.keys.at(-1), ESC);
});

test('Cancel closes the panel; a second question waits its turn', async () => {
  const fake = program({ answerAfter: Infinity });
  let h = null;
  let second = null;
  const io = { ...fake, screen: () => { if (h.keys.includes('\r') && !second) { second = h.ask('another?'); h.side.cancel({ sessionId: 's1' }); } return fake.screen(); } };
  h = asker(io);
  assert.deepEqual(await h.ask('where?'), { ok: false, answer: '', partial: false, reason: 'Cancelled' });
  assert.match((await second).reason, /already waiting/);
  assert.equal(h.keys.at(-1), ESC);
  assert.equal(h.side.cancel({ sessionId: 's1' }).ok, false, 'nothing left to cancel');
});

test('windows that do not overlap are reported as part of an answer', async () => {
  const h = asker(program({ windows: [['a', 'b', 'c', 'd', 'e'], ['q', 'r', 's', 't', 'u']] }));
  const result = await h.ask('where?');
  assert.equal(result.ok, true);
  assert.equal(result.partial, true);
  assert.equal(result.answer, 'a\nb\nc\nd\ne');
  assert.match(result.reason, /Only part of this answer/);
});

test('an empty or over-long question types nothing', async () => {
  const h = asker(program());
  assert.match((await h.ask('  \n ')).reason, /Type a question/);
  assert.match((await h.ask('x'.repeat(601))).reason, /600 characters/);
  assert.match((await h.ask('where?', { paneId: null })).reason, /no running window/);
  assert.deepEqual(h.keys, []);
});

// ── holdPrompt in session-send: who may be typed into ──
function harness({ screen, agent = 'claude', suggestion = null }) {
  const keys = [];
  const state = { screen };
  const captureDir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-side-'));
  const send = createSessionSend({
    snapshot: async () => ({ panes: state.closed ? [] : [{ pane_id: 'p1', workspace_id: 'w1', agent }], workspaces: [{ workspace_id: 'w1' }] }),
    readPane: async () => state.screen,
    readSuggestion: async () => suggestion,
    terminalBridge: {
      ensureDialogSize: async () => ({ ok: true }), holdControl() {}, releaseControlHold() {}, controlReady: () => true,
      getState: () => ({ controlledPaneId: 'p1' }), requestFocusPane: async () => ({ ok: true }),
      sendInput: (_pane, data) => { keys.push(data); return { ok: true }; },
    },
    launchActions: {},
    getSessionMeta: () => null,
    links: { get: () => null, set: () => {}, dropPane: () => {} },
    projectLabelForCwd: () => 'test',
    captureDir,
  });
  const owns = (s) => Boolean(readPanel(s));
  const hold = (fn) => send.holdPrompt({ sessionId: 's1', paneId: 'p1' }, fn, { owns });
  return { send, hold, keys, state, cleanup: () => fs.rmSync(captureDir, { recursive: true, force: true }) };
}
const refusedFor = async (options, reason) => {
  const h = harness(options);
  try {
    let ran = false;
    const result = await h.hold(async () => { ran = true; return { ok: true }; });
    assert.equal(ran, false, `refused: ${reason}`);
    assert.equal(result.ok, false);
    assert.match(result.reason, reason);
    assert.deepEqual(h.keys, []);
  } finally { h.cleanup(); }
};

test('a draft, a waiting question, an open panel, no prompt or another program: nothing is typed', async () => {
  await refusedFor({ screen: capture('idle-draft') }, /unsent text/);
  await refusedFor({ screen: fs.readFileSync(path.join(__dirname, '../fixtures/provider-dialogs/claude-bash-permission-2.1.286.txt'), 'utf8') }, /question or approval is waiting/);
  await refusedFor({ screen: recording('default-short').frames.map((f) => [f, readPanel(f)]).find(([, p]) => p?.state === 'answered')[0] }, /already open/);
  await refusedFor({ screen: 'loading' }, /prompt box is not on screen/);
  await refusedFor({ screen: capture('idle-empty'), agent: 'codex' }, /work in Claude and Gemini sessions/);
});

test('an empty box, or one showing only a predicted prompt, is lent with the pane\'s width', async () => {
  for (const options of [{ screen: capture('idle-empty') }, { screen: promptScreen('run the tests'), suggestion: 'run the tests' }]) {
    const h = harness(options);
    try {
      let cols = 0;
      const result = await h.hold(async (io) => { cols = io.cols; await io.type('x'); return { ok: true }; });
      assert.deepEqual(result, { ok: true });
      assert.equal(cols, options.suggestion ? 60 : 120);
      assert.deepEqual(h.keys, ['x']);
    } finally { h.cleanup(); }
  }
});

test('while the panel is lent the window draws no card for it; before and after it would', async () => {
  const frame = recording('default-short').frames.map((f) => [f, readPanel(f)]).find(([, p]) => p?.state === 'answered')[0];
  const h = harness({ screen: capture('idle-empty') });
  const menu = () => h.send.getMenu({ pane: { paneId: 'p1', workspaceId: 'w1' }, observe: true });
  try {
    const result = await h.hold(async () => {
      h.state.screen = frame;
      return { ok: true, card: await menu() };
    });
    assert.deepEqual(result, { ok: true, card: null });
    assert.ok(await menu(), 'a panel Harbor did not open still gets its card');
  } finally { h.cleanup(); }
});

test('closing a lent pane before a key stops the side question', async () => {
  const h = harness({ screen: capture('idle-empty') });
  try {
    const result = await h.hold(async (io) => {
      h.state.closed = true;
      await io.type('x');
      return { ok: true };
    });
    assert.equal(result.ok, false);
    assert.deepEqual(h.keys, []);
  } finally { h.cleanup(); }
});
