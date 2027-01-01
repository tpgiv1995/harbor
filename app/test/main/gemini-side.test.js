'use strict';

// A side question in a Gemini window (2026-12-31). The reader runs on agy 1.6.7's own screens; the asking runs against a
// window that draws the same panel and takes the same keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readGeminiSide } = require('../../src/main/gemini-side.js');
const { createSideQuestion } = require('../../src/main/side-question.js');
const { createSessionSend, createLinkRegistry, geminiBoxMatch } = require('../../src/main/session-send.js');
const { realTmpDir } = require('../support/real-tmpdir.js');

const shots = Object.fromEntries([...fs.readFileSync(path.join(__dirname, '../fixtures/gemini-167/side-question.txt'), 'utf8').matchAll(/^##### (.*)\n([\s\S]*?)(?=\n#####|$(?![\s\S]))/gm)].map((m) => [m[1], m[2]]));
const RULE = '─'.repeat(100);

test('the panel is read off agy\'s own screens', () => {
  const asking = readGeminiSide(shots.asking);
  assert.deepEqual([asking.question, asking.state], ['What is 2 plus 2? One digit.', 'asking']);
  assert.deepEqual(readGeminiSide(shots['answered in a turn']), { question: 'What is 2 plus 2? One digit.', body: ['  4'], state: 'answered', folded: false });
  assert.equal(readGeminiSide(shots['answered at rest']).question, 'And 3 plus 3?');
  assert.equal(readGeminiSide(shots.dismissed), null);
  const folded = readGeminiSide(shots.folded);
  assert.equal(folded.folded, true);
  assert.match(folded.question, /then a two column table with 3 rows, then a js code block with 3 lines\.$/, 'a long question goes over two rows');
  const top = readGeminiSide(shots['open at the top']);
  assert.deepEqual([top.from, top.to, top.of, top.body.length, top.body[0]], [1, 29, 70, 29, '  1 apple']);
  const down = readGeminiSide(shots['open further down']);
  assert.deepEqual([down.from, down.to, down.body[0], down.body.at(-1)], [31, 59, '  31 ear', '  59 horn']);
});

// A window with agy's panel: what is typed lands in the box, Enter asks, Tab opens, Page Down moves by the rows in view.
function rig(t, { answer = ['4'], working = false, slow = 0, stuck = false, box = '', dialog = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-side-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const VIEW = 12;
  const state = { draft: box, asked: null, open: false, at: 0, waits: slow, keys: [], stopped: false };
  const panel = () => {
    if (state.asked === null) return '';
    const head = [` ┃ /btw ${state.asked}`, ' ┃'];
    if (state.waits > 0) { state.waits -= 1; return [...head, ' ┃ ⣷  Working... (enter/esc to cancel)', ''].join('\n'); }
    if (answer.length <= VIEW) return [...head, ...answer.map((row) => ` ┃   ${row}`), ' ┃ tab to expand · enter/esc to dismiss', ''].join('\n');
    const rows = answer.slice(state.at, state.at + VIEW).map((row) => ` ┃   ${row}`);
    return [...head, ...rows, state.open ? ` ┃ ↑/↓ to scroll (${state.at + 1}-${Math.min(answer.length, state.at + VIEW)} of ${answer.length}) — tab to collapse · enter/esc to dismiss`
      : ' ┃ ... (truncated) — tab to expand · enter/esc to dismiss', ''].join('\n');
  };
  const send = createSessionSend({
    snapshot: async () => ({ panes: [{ pane_id: 'pane-1', workspace_id: 'ws-1', agent: 'gemini' }], workspaces: [] }),
    readPane: async () => dialog || `> hello\n\n  hi\n\n${working ? '⣾ Running command... 6s\n' : ''}${panel()}${RULE}\n>${state.draft ? ` ${state.draft}` : ''}\n${RULE}\n${working ? 'esc to cancel' : '? for shortcuts'}`,
    terminalBridge: {
      getState: () => ({ controlledPaneId: 'pane-1' }), requestFocusPane: async () => ({ ok: true }),
      sendInput: (_pane, keys) => {
        state.keys.push(keys);
        if (keys === '\r') { state.asked = state.draft.replace(/^\/btw /, ''); state.draft = ''; } else if (keys === '\t') state.open = true;
        else if (keys === '\x1b[6~') { if (!stuck) state.at = Math.min(answer.length - VIEW, state.at + VIEW); } else if (keys === '\x1b') { if (state.asked === null) state.stopped = true; state.asked = null; } else state.draft += keys;
        return { ok: true };
      },
    },
    launchActions: {}, getSessionMeta: async () => ({ cwd: dir, provider: 'gemini' }), links: createLinkRegistry(), projectLabelForCwd: () => 'proof',
    sleep: async () => {}, captureDir: path.join(dir, 'captures'), sendLogFile: path.join(dir, 'send-log.jsonl'), contextDir: path.join(dir, 'context'),
  });
  let now = 0;
  const side = createSideQuestion({ sessionSend: send, clock: () => now, sleep: async (ms) => { now += ms; } });
  return { state, side, ask: (text) => side.ask({ sessionId: 'pane:pane-1', paneId: 'pane-1', text }) };
}

for (const working of [false, true]) {
  test(`a side question is answered ${working ? 'while Gemini works, and the turn is not touched' : 'at rest'}`, async (t) => {
    const r = rig(t, { working, slow: 4 });
    assert.deepEqual(await r.ask('What is 2 plus 2?'), { ok: true, answer: '4', partial: false, reason: '' });
    assert.deepEqual(r.state.keys, ['/btw What is 2 plus 2?', '\r', '\x1b']);
    assert.equal(r.state.stopped, false);
  });
}

test('a long answer is opened and read to its last row, none twice and none missed', async (t) => {
  const answer = Array.from({ length: 41 }, (_, i) => `- row ${i + 1}`);
  const result = await rig(t, { answer }).ask('List them');
  assert.equal(result.partial, false);
  assert.equal(result.answer, answer.join('\n'));
  const half = await rig(t, { answer, stuck: true }).ask('List them');
  assert.equal(half.partial, true);
  assert.match(half.reason, /Only part of this answer/);
});

test('cancelling presses Escape on the panel, and never when it is gone', async (t) => {
  const r = rig(t, { slow: 1000 });
  const asked = r.ask('Slow one');
  setImmediate(() => r.side.cancel({ sessionId: 'pane:pane-1' }));
  const result = await asked;
  assert.equal(result.ok, false);
  assert.equal(r.state.stopped, false);
  assert.equal(r.state.asked, null);
});

test('nothing is typed over a draft, or while a request waits', async (t) => {
  const draft = rig(t, { box: 'half a thought' });
  assert.match((await draft.ask('x?')).reason, /unsent text/);
  assert.deepEqual(draft.state.keys, []);
  const asked = rig(t, { dialog: fs.readFileSync(path.join(__dirname, '../fixtures/gemini-box/agy-1.5.14-permission-prompt-120.txt'), 'utf8') });
  assert.match((await asked.ask('x?')).reason, /Answer it first/);
  assert.deepEqual(asked.state.keys, []);
});

test('the message box is still read as the box while the panel stands over it', () => {
  assert.equal(geminiBoxMatch(shots['answered in a turn'], { text: '' }).state, 'empty');
  assert.equal(geminiBoxMatch(shots['open further down'], { text: '' }).state, 'empty');
});
