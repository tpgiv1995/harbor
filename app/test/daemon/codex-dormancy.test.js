'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { awaitingAnswer, sweepDormancy, resolveDormancyPolicy, HOUR_MS, providerTranscriptFresh } = require('../../src/daemon/dormancy.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const chooser = 'Here are a few ways I can help:\nChoosing a rewrite sends it in a new chat.\n› 1. Overview\n  2. Recovery\n  enter select · esc back';
const selections = [
  'c continue in new chat · n start fresh · esc other chats',
  'c continue in new chat · n start fresh\n  · esc other chats',
  'n start fresh · esc other chats',
  'r retry   f fork   ←/esc command center   ⌃c/q exit   ⌃t\n  transcript',
  'r retry   f fork   esc/ctrl+c/q exit   ctrl+t transcript',
  'r retry   f fork   esc command center   ⌃c/q exit   ← transcript',
  'c continue in new chat · n start\n  fresh · esc other\n  chats',
  'r retry   f fork   ←/esc command\n  center   ⌃c/q exit   ⌃t transcript',
  'arrows/hjkl/w/b/e move · 0/$/g/G ends · v/space/V mark · / find · enter/q/esc close',
  'v mark · enter/q close',
  'y/ctrl+c copy · enter copy & latest · esc clear · q close',
  'enter copy · q close',
  'Find: sample\nenter accept · esc cancel',
];
const idle = 'Completed synthetic response\n› Ask Codex to do anything\n  GPT-6-Sol low · ~/project';

test('Codex recourse and selection await input, while an idle composer can sleep', () => {
  for (const screen of [chooser, ...selections]) {
    assert.equal(awaitingAnswer(screen, 'codex'), true, screen);
    assert.equal(awaitingAnswer(screen, 'other'), false, 'Codex-specific chrome stays provider-scoped');
    assert.equal(awaitingAnswer(screen + '\n' + 'old output\n'.repeat(30) + idle, 'codex'), false, 'old overlays do not keep a session alive forever');
  }
  assert.equal(awaitingAnswer(idle, 'codex'), false);
  // A pane taller than what is written in it: the blank rows below hide nothing.
  const question = 'Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel';
  assert.equal(awaitingAnswer(question, 'claude'), true);
  assert.equal(awaitingAnswer(`${question}${'\n'.repeat(40)}`, 'claude'), true);
  assert.equal(awaitingAnswer('Please read the transcript', 'codex'), false);
  assert.equal(awaitingAnswer('› Please read the transcript\n  GPT-6-Sol low · ~/project', 'codex'), false);
});

test('dormancy sweep preserves Codex choices and read-only notices and still sleeps an idle pane', async () => {
  const now = Date.now(), watch = new Map(), ended = [];
  const screens = { choice: chooser, provider: selections[1], writer: selections[3], idle };
  const states = Object.keys(screens).map(id => ({ id, agent: 'codex', keeper_pid: 1, exit: null, last_activity_at: new Date(now - 2 * HOUR_MS).toISOString() }));
  for (let i = 0; i < 4; i++) await sweepDormancy({
    states, now: now + i * 60_000, policy: resolveDormancyPolicy({}), watch,
    readCpu: () => 1_000_000,
    readScreen: async state => screens[state.id],
    terminate: async state => { ended.push(state.id); }, log: () => {},
  });
  assert.deepEqual(ended, ['idle']);
});

// Codex 0.177.3 and 0.180.0, from the project's own screen tests (its repository, Apache-2.0).
const pages = require('../fixtures/codex-tui/waiting-pages.json');
const drawn = (kind) => Object.entries(pages[kind]).flatMap(([name, versions]) => Object.entries(versions).map(([version, screen]) => [`${name} (${version})`, screen]));
const answered = (screen) => `${screen}\n\n${idle}`;

test('every page Codex asks at the start holds off sleep, however the pane was launched', () => {
  assert.ok(drawn('startup').length >= 17);
  for (const [name, screen] of [...drawn('startup'), ['migration', '  Model update\n\n  enter/esc confirm · ctrl+c quit']]) {
    for (const argv of [undefined, [], ['codex', '-c', 'tui.show_tooltips=false']]) assert.equal(awaitingAnswer(screen, 'codex', argv), true, name);
    assert.equal(awaitingAnswer(`${screen}${'\n'.repeat(40)}`, 'codex'), true, `${name}, in a tall pane`);
    assert.equal(awaitingAnswer(answered(screen), 'codex', ['codex', '-c', 'tui.show_tooltips=false']), false, `${name}, answered`);
  }
});

test('a question page holds off sleep whatever its last line says, and a notice whatever its keys are', () => {
  for (const [name, screen] of [...drawn('question'), ...drawn('writer')]) {
    assert.equal(awaitingAnswer(screen, 'codex'), true, name);
    assert.equal(awaitingAnswer(answered(screen), 'codex'), false, `${name}, answered`);
    assert.equal(awaitingAnswer(screen, 'claude'), false, name);
  }
  assert.equal(awaitingAnswer('  Second\n\n  › 2. Mine\n\n  Answer too long; shorten it before sending', 'codex'), true);
});

test('a question folded away above the message box still waits, and one in the conversation does not', () => {
  const rule = '─'.repeat(40);
  for (const folded of ['  ? 2 questions · 15s\n    ⇧← to answer', '  ? 1 question\n    ⌥↑ to answer', '  ? 1 question']) {
    assert.equal(awaitingAnswer(`• Done.\n\n${folded}\n${idle.split('\n').slice(1).join('\n')}`, 'codex'), true, folded);
    assert.equal(awaitingAnswer(`• Done.\n\n${folded}\n\n${rule}\n› Ask Codex to do anything\n${rule}\n  GPT-6-Sol low · ~/project`, 'codex'), true, folded);
    assert.equal(awaitingAnswer(`${folded}\n\n• Thanks, done.\n\n${idle}`, 'codex'), false, 'something was written since');
    assert.equal(awaitingAnswer(`${folded}\n› an earlier message\n\n• Done.\n\n${idle}`, 'codex'), false, 'above an earlier message');
  }
});

test('a quiet persistent turn stays awake until the working indicator clears', () => {
  const box = '› Ask Codex to do anything\n\n  GPT-6.3-Astra persistent · ~/example\n  ← for agents · ? for shortcuts';
  assert.equal(awaitingAnswer('◦ Working (2h • esc to interrupt)\n\n' + box, 'codex'), true);
  assert.equal(awaitingAnswer('Worked for 3s\n\n' + box, 'codex'), false);
});

test('a quiet local turn remains active across stale tool records until completion or abort', async t => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const {codexTranscriptFresh} = require('../../src/daemon/dormancy.js');
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'harbor-active-turn-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const sessionId='00000000-1111-4222-8333-444444444444';
  const file=path.join(root,'rollout-'+sessionId+'.jsonl');
  const timestamp='2026-01-02T00:00:00Z', now=Date.parse(timestamp)+7200000;
  const row=type=>JSON.stringify({timestamp,type:'event_msg',payload:{type}})+'\n';
  for (const [start,end] of [['task_started','task_complete'],['task_started','turn_aborted'],['turn_started','turn_complete']]) {
    await fs.writeFile(file,row(start)+row('token_count'));
    assert.equal(await codexTranscriptFresh({sessionId,roots:[root],now,freshMs:60000}),true);
    await fs.appendFile(file,row(end)+row('token_count'));
    assert.equal(await codexTranscriptFresh({sessionId,roots:[root],now,freshMs:60000}),false);
  }
});

test('the pane of a second Codex plan is found under its own home, so it can sleep', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-codex-second-home-'));
  try {
    const id = '01a14000-0000-7000-8000-0000000000f1';
    const home = path.join(root, '.codex-second');
    const day = path.join(home, 'sessions', '2026', '10', '15');
    fs.mkdirSync(day, { recursive: true });
    const now = Date.parse('2026-10-15T12:00:00Z');
    const row = (at, type) => JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type } });
    fs.writeFileSync(path.join(day, `rollout-2026-10-15T10-00-00-${id}.jsonl`),
      `${row('2026-10-15T10:00:00Z', 'task_started')}\n${row('2026-10-15T10:01:00Z', 'task_complete')}\n`);
    const state = { agent: 'codex', agent_session: id, created_at: '2026-10-15T09:59:00Z' };
    const options = { codexRoots: [path.join(root, '.codex', 'sessions')], now, freshMs: 30 * 60_000 };
    assert.equal(await providerTranscriptFresh({ ...state, provider_home: home }, options), false, 'quiet for two hours');
    await assert.rejects(providerTranscriptFresh(state, options), /not found/, 'without its home it is never found, so never slept');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
