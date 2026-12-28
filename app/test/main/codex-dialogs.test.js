'use strict';
// Codex's dialogs, read and answered. The captures are Codex 0.160.0's; the drawings
// below are Codex 0.180.0's (its own render snapshots, with invented wording). The
// fake pane does what Codex does with a key, so an answer is judged by what Codex
// would have taken, not by which keys went out.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { parseCodexMenu, rawCodexScreen } = require('../../src/main/codex-screen.js');
const { createSessionSend, createLinkRegistry, codexPromptBox } = require('../../src/main/session-send.js');
const { awaitingAnswer } = require('../../src/daemon/dormancy.js');
const { lastFooter, belowBox } = require('../../src/daemon/codex-input-state.js');

const capture = (name) => fs.readFileSync(path.join(__dirname, '../fixtures/codex-tui', `${name}-0.160.0.txt`), 'utf8');
const box = (name) => fs.readFileSync(path.join(__dirname, '../fixtures/codex-box', name), 'utf8');
const labels = (menu) => menu.options.map((option) => option.label);
const ECHO = '› Do the next step\n\n• Working on it.\n\n';

test('an approval shows its whole request, and its rows without their keys', () => {
  const command = parseCodexMenu(capture('approval-command'));
  assert.deepEqual([command.permission.toolName, command.selectedIndex, command.permission.blocks.at(-1)], ['Bash', 0, { type: 'code', text: 'echo hello > probe.txt' }]);
  assert.match(command.permission.blocks[1].text, /^Reason: Allow creating probe\.txt/);
  assert.deepEqual(labels(command), ['Yes, proceed', "Yes, and don't ask again for commands that start with `echo hello > probe.txt`", 'No, and tell Codex what to do differently']);
  const edits = parseCodexMenu(capture('approval-edits'));
  assert.equal(edits.permission.toolName, 'Edit');
  assert.match(edits.permission.blocks[0].text, /notes\.md$/);
  // A command of several lines, a blank one among them: all of it is shown.
  const many = parseCodexMenu(`${ECHO}  Would you like to run the following command?\n\n  Thread: Robie [explorer]\n\n  $ python - <<'PY'\n  print(1)\n\n  print(2)\n  PY\n\n\n› 1. Yes, proceed (y)\n  2. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel or o to open thread\n`);
  assert.equal(many.permission.blocks.at(-1).text, "python - <<'PY'\nprint(1)\n\nprint(2)\nPY");
  const network = parseCodexMenu(`${ECHO}  Do you want to approve network access to "example.com"?\n\n  Reason: network request blocked\n\n\n› 1. Yes, just this once (y)\n  2. Yes, and allow this host for this conversation (a)\n  3. Yes, and allow this host in the future (p)\n  4. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel\n`);
  assert.deepEqual([network.permission.toolTitle, network.options.length], ['Network access', 4]);
});

test('a question shows its rows, its place in the set, and the note as the answer of your own', () => {
  const first = parseCodexMenu(capture('question-batch-q1'));
  assert.equal(first.question, '1 of 2: Which color?');
  assert.deepEqual(first.options.map((option) => [option.label, option.description, option.selected, option.isText]), [
    ['Red', 'Choose red.', true, false], ['Blue', 'Choose blue.', false, false], ['None of the above', '', false, false], ['Type your own answer', '', false, true]]);
  assert.equal(parseCodexMenu(capture('question-batch-q2-last')).question, '2 of 2: Which fruit?');
  assert.equal(parseCodexMenu(capture('question-auto-resolve')).codex.kind, 'question');
  assert.deepEqual(['question-batch-q1', 'question-notes-empty', 'question-notes-typed'].map((name) => parseCodexMenu(capture(name)).codex.note), [null, '', 'a note']);
  // Narrow: the footer takes two lines, and so does a row.
  const narrow = parseCodexMenu(`${ECHO}  Question 1/1 (1 unanswered)\n  Choose an option.\n\n    1. Option 1  First choice, which goes on\n                 to a second line.\n  › 2. Option 2  Second choice.\n\n  tab to add notes | enter to submit answer\n  ←/→ to navigate questions | esc to interrupt\n`);
  assert.deepEqual([narrow.question, narrow.options[0].description, narrow.selectedIndex], ['Choose an option.', 'First choice, which goes on to a second line.', 1]);
  const freeform = parseCodexMenu(`${ECHO}  Question 1/1 (1 unanswered)\n  Share details.\n\n  › Type your answer (optional)\n\n\n\n  enter to submit answer | esc to interrupt\n`);
  assert.deepEqual([freeform.question, freeform.options.length, freeform.options[0].isText, freeform.codex.note], ['Share details.', 1, true, '']);
  const confirm = parseCodexMenu('\n  Submit with unanswered questions?\n  2 unanswered questions\n\n  › 1. Proceed  Submit with 2 unanswered questions\n    2. Go back  Return to the first unanswered question\n\n\n\n\n  Press enter to confirm or esc to go back\n');
  assert.deepEqual([confirm.codex.kind, labels(confirm)], ['confirm', ['Proceed', 'Go back']]);
});

test('a message box, a working turn and a reply that quotes a dialog are none', () => {
  const quoted = `${capture('approval-command').trimEnd()}\n\n• That is what it asked.\n\n› Ask Codex to do anything\n\n  GPT-6.3-Astra high · C:\\work\\demo\n`;
  for (const screen of [capture('idle-composer'), capture('working-typed'), capture('working-steer-and-queued'), quoted, '',
    box('codex-0.166.0-ultra-draft-120.txt'), box('codex-0.167.0-provider-mismatch-120.txt')]) {
    assert.equal(lastFooter(screen), null);
    assert.equal(parseCodexMenu(screen), null);
  }
  // Up but not readable: still a dialog, so the window shows the raw screen.
  const clipped = `${ECHO}    2. Run tests   Pick one.\n  › 4. Refactor    Tighten it.\n\n  option 4/5 | tab to add notes | enter to submit answer | esc to interrupt\n`;
  for (const screen of [clipped, capture('update-picker'), `${ECHO}  Field 1/1\n  Allow this request?\n  › 1. Allow   Run the tool\n    2. Cancel  Cancel it\n\n\n  enter to submit | esc to cancel\n`]) {
    assert.ok(lastFooter(screen));
    assert.equal(parseCodexMenu(screen), null);
  }
});

// Codex 0.180.0's own drawings, on short and narrow panes and for forms.
test('a request Codex cut short is never offered for a Yes, and every footer it draws is seen', () => {
  const cut = (hint, header = '  Would you like to run the following command?\n\n  Reason: a long reason\n') => `${ECHO}${header}  [… 34 lines]${hint}\n› 1. Yes, proceed (y)\n  2. No, and tell Codex what to do differently (esc)\n  Press enter to confirm or esc to cancel\n`;
  for (const screen of [cut(' ⌃g view all'), cut(''), cut('', ''), `${ECHO}  Would you like to run the following command?\n\n  Reason: no command is drawn\n\n› 1. Yes, proceed (y)\n  2. No (esc)\n\n  Press enter to confirm or esc to cancel\n`]) {
    assert.equal(lastFooter(screen).kind, 'confirm');
    assert.equal(parseCodexMenu(screen), null);
  }
  for (const [footer, kind] of [
    ['  Press enter to confirm or esc to\n  cancel', 'confirm'], ['  Press enter to confirm or q to cancel', 'confirm'],
    ['  enter to submit | f6 to decline | esc to cancel', 'form'], ['  ⌃x enter to submit | f6 to decline | esc to cancel', 'form'],
    ['  enter select · esc back', 'picker'], ['  Press enter to confirm or esc to continue working', 'picker'], ['  tab / ↑ ↓ move · enter select · esc close', 'picker'],
    ['  enter confirm · esc skip', 'picker'], ['  Press esc to cancel this request', 'picker'], ['  enter continue · esc\n  cancel', 'start'],
  ]) assert.equal(lastFooter(`${ECHO}  Something\n\n${footer}\n`)?.kind, kind, footer);
  for (const line of ['  ? help · esc back · ↑/↓ move · enter open · n new', '  GPT-6.3-Astra high · C:\\work', '  Press enter when you are ready.', '  tab to queue message · esc to interrupt']) {
    assert.equal(lastFooter(`${ECHO}${line}\n`), null, line);
  }
});

test('an approval quoted above the message box does not keep a pane awake; one that is up does', () => {
  const quoted = `› What did it ask?\n\n• It said:\n\n${capture('approval-command').trimEnd().split('\n').slice(-12).join('\n')}\n\n› Ask Codex to do anything\n\n  GPT-6.3-Astra high · C:\\work\\demo\n`;
  assert.match(quoted, /esc to cancel/);
  assert.equal(awaitingAnswer(quoted, 'codex'), false);
  assert.equal(awaitingAnswer(capture('approval-command'), 'codex'), true);
  assert.equal(belowBox('no box here'), 'no box here');
});

test('a pane waiting on a Codex dialog is not put to sleep, and its box is not there', () => {
  for (const name of ['approval-command', 'approval-edits', 'question-batch-q1', 'question-notes-typed']) {
    assert.equal(awaitingAnswer(capture(name), 'codex'), true, name);
    assert.equal(codexPromptBox(capture(name)), null, name);
  }
  assert.equal(codexPromptBox(capture('update-picker')), null);
  assert.equal(awaitingAnswer(capture('idle-composer'), 'codex'), false);
  assert.ok(codexPromptBox(capture('idle-composer')));
});

// A Codex pane: `dialogs` are shown one after the other, then its message box.
function setup(t, dialogs, { agent = 'codex', loseText = false } = {}) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-codex-dialogs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const world = { dialogs: dialogs.map((dialog) => ({ at: 0, note: null, ...dialog })), took: [], keys: [], reads: 0, onRead: null, box: '', screen: null };
  const listing = { calls: 0, fail: 0 };
  let meta = { provider: agent, cwd: 'C:/work/demo' };
  const draw = () => {
    const now = world.dialogs[0];
    if (now?.opening > 0 && (now.opening -= 1) <= 0) { now.opening = 0; now.note = ''; }
    if (!now) return `${ECHO}› ${world.box || 'Ask Codex to do anything'}\n\n  GPT-6.3-Astra high · C:\\work\\demo\n`;
    const rows = now.rows.map((row, i) => (now.command ? `${i === now.at ? '›' : ' '} ${i + 1}. ${row}` : `  ${i === now.at ? '›' : ' '} ${i + 1}. ${row}`)).join('\n');
    if (now.command) return `${ECHO}  Would you like to run the following command?\n\n  $ ${now.command}\n\n\n${rows}\n\n  Press enter to confirm or esc to cancel\n`;
    const note = now.note == null ? '' : `\n  › ${now.note || 'Add notes'}\n`;
    return `${ECHO}  Question ${now.place || '1/1'} (1 unanswered)\n  ${now.question}\n\n${rows}\n${note}\n  ${now.note == null ? 'tab to add notes | enter to submit answer | esc to interrupt' : 'tab or esc to clear notes | enter to submit answer'}\n`;
  };
  const press = (key) => {
    world.keys.push(key);
    const now = world.dialogs[0];
    if (!now) { if (key === '\r') { world.took.push(['message', world.box]); world.box = ''; } else world.box += key.replace(/\x1b\[20[01]~/g, ''); return; }
    if (now.deaf) return;
    if (/^\x1b(\[|O)A$/.test(key)) now.at = (now.at + now.rows.length - 1) % now.rows.length;
    else if (/^\x1b(\[|O)B$/.test(key)) now.at = (now.at + 1) % now.rows.length;
    else if (key === '\t') now.note = now.note == null ? '' : null;
    else if (key === '\x1b') { world.took.push(['esc']); world.dialogs.shift(); }
    // Enter on "None of the above" opens the note line; it answers only from there.
    else if (key === '\r' && now.note == null && /^None of the above/.test(now.rows[now.at])) { if (now.noteDelay) now.opening = now.noteDelay; else now.note = ''; }
    else if (key === '\r') { world.took.push([now.rows[now.at].split('  ')[0], now.note || null]); world.dialogs.shift(); }
    else if (now.note != null && !loseText) now.note += key.replace(/\x1b\[20[01]~/g, '');
  };
  const send = createSessionSend({
    snapshot: async () => {
      listing.calls += 1;
      if (listing.fail > 0) { listing.fail -= 1; throw new Error('the session service did not answer'); }
      return { panes: [{ pane_id: 'p', workspace_id: 'w', agent, agent_session: { kind: 'id', value: 's' } }], workspaces: [{ workspace_id: 'w', label: 'demo' }] };
    },
    readPane: async () => { world.reads += 1; world.onRead?.(world); const drawn = draw(); return world.screen ? world.screen(drawn) : drawn; },
    terminalBridge: {
      getState: () => ({ controlledPaneId: 'p' }), requestFocusPane: async () => ({ ok: true }),
      sendInput: (_pane, text) => { press(text); return { ok: true }; }, ensureDialogSize: async () => ({ ok: true }),
    },
    launchActions: { resumeSession: async () => {} }, getSessionMeta: async () => { if (!meta) throw new Error('not in index yet'); return meta; },
    links: createLinkRegistry(), projectLabelForCwd: () => 'demo', sleep: async () => {}, setXClipboardImage: async () => {},
    captureDir: path.join(dir, 'captured'), sendLogFile: path.join(dir, 'send-log.jsonl'),
  });
  const pane = { paneId: 'p', workspaceId: 'w' };
  const card = async () => { const menu = await send.getMenu({ pane, sessionId: 's', provider: agent }); return { menu, answer: (action) => send.answerMenu({ pane, action: { expect: menu.codex?.sign, ...action } }) }; };
  return { world, send, pane, card, listing, unindex: () => { meta = null; } };
}
const YES_NO = ['Yes, proceed (y)', "Yes, and don't ask again for these files (a)", 'No, and tell Codex what to do differently (esc)'];
const FRUIT = { question: 'Which fruit?', rows: ['Apple  Choose apple.', 'Pear  Choose pear.', 'None of the above  Optionally, add details in notes (tab)'] };

test('the card answers an approval and a question with the row that was clicked', async (t) => {
  const { world, card } = setup(t, [{ command: 'npm test', rows: YES_NO }, { ...FRUIT, place: '1/2' }, { ...FRUIT, place: '2/2' }]);
  const approval = await card();
  assert.equal(approval.menu.permission.blocks[0].text, 'npm test');
  assert.deepEqual(await approval.answer({ type: 'select', index: 1 }), { ok: true, action: 'select', index: 1 });
  assert.equal((await (await card()).answer({ type: 'select', index: 2 })).ok, true);
  // The same question again, as the second of the set, is still a different one.
  assert.equal((await (await card()).answer({ type: 'select', index: 1 })).ok, true);
  assert.deepEqual(world.took, [['Yes, proceed (y)', null], ['Pear', null], ['Apple', null]]);
  assert.equal((await card().catch(() => ({ menu: null }))).menu, null, 'back at its message box, nothing is asked');
});

test('a click is only ever given to the request it was made on', async (t) => {
  const { world, card } = setup(t, [{ command: 'npm test', rows: YES_NO }, { command: 'git push --force', rows: YES_NO }]);
  const { answer } = await card();
  world.dialogs.shift(); // answered in the terminal; the next one is up
  for (const action of [{ type: 'select', index: 1 }, { type: 'cancel' }]) assert.match((await answer(action)).reason, /different request now/);
  assert.match((await answer({ type: 'select', index: 1, expect: undefined })).reason, /Harbor was updated/);
  assert.deepEqual([world.took, world.keys], [[], []]);
  // And when it changes on the way to the row.
  const next = await card();
  world.onRead = (now) => { if (now.keys.length === 1) { now.dialogs[0].command = 'rm -r build'; now.onRead = null; } };
  assert.match((await next.answer({ type: 'select', index: 3 })).reason, /different request now/);
  assert.deepEqual(world.took, []);
});

test('an answer of your own goes in as a note, and is only sent once Codex shows it', async (t) => {
  const { world, card } = setup(t, [{ ...FRUIT }]);
  assert.equal((await (await card()).answer({ type: 'text', index: 3, text: 'a mango, please' })).ok, true);
  assert.deepEqual(world.took, [['None of the above', 'a mango, please']]);
  const bare = setup(t, [{ ...FRUIT }]);
  const { answer } = await bare.card();
  assert.match((await answer({ type: 'text', index: 1, text: 'a mango' })).reason, /does not take typed text/);
  assert.equal((await answer({ type: 'select', index: 3 })).ok, true);
  assert.deepEqual(bare.world.took, [['None of the above', null]]);
  const lost = setup(t, [{ ...FRUIT }], { loseText: true });
  assert.match((await (await lost.card()).answer({ type: 'text', index: 3, text: 'a mango' })).reason, /Enter was not pressed/);
  assert.deepEqual(lost.world.took, []);
  const held = setup(t, [{ ...FRUIT, note: 'typed by someone' }]);
  assert.match((await (await held.card()).answer({ type: 'text', index: 3, text: 'mine' })).reason, /already holds a note/);
  assert.deepEqual(held.world.took, []);
});

test('a dialog Harbor cannot read is shown as it is, and a send says to answer first', async (t) => {
  const { world, card, send, pane } = setup(t, [{ command: 'npm test', rows: YES_NO }]);
  await assert.rejects(send.send({ sessionId: 's', text: 'hello', pane, provider: 'codex' }), (error) => error.code === 'CODEX_NO_PROMPT' && /asking something in its window/.test(error.message));
  assert.deepEqual(world.keys, []);
  world.dialogs[0].rows = ['Yes, proceed (y)']; world.dialogs[0].command = ''; world.dialogs[0].question = 'x';
  world.dialogs[0].rows = []; // a frame with its rows gone
  const { menu } = await card();
  assert.deepEqual([menu.fallback, menu.options], [true, undefined]);
});

test('a bare key goes only to the screen it was pressed on, and never to a request cut short', async (t) => {
  const { world, card } = setup(t, [{ command: '', question: 'x', rows: [] }, { command: 'npm test', rows: YES_NO }]);
  const { menu, answer } = await card();
  assert.equal(menu.codex.cut, false);
  assert.equal((await answer({ type: 'key', key: 'space' })).ok, true);
  world.keys.length = 0;
  const stale = await card();
  world.dialogs.shift(); // answered in the terminal; an approval is up
  for (const action of [{ type: 'key', key: 'enter' }, { type: 'raw', text: '1' }]) assert.match((await stale.answer(action)).reason, /different request now/);
  // A card drawn before Harbor was updated names no screen, and is told so.
  assert.match((await stale.answer({ type: 'key', key: 'enter', expect: undefined })).reason, /Harbor was updated since this window was drawn/);
  assert.deepEqual([world.keys, world.took], [[], []]);
  world.dialogs[0].command = 'x\n  [… 34 lines] ⌃g view all';
  const short = await card();
  assert.deepEqual([short.menu.fallback, short.menu.codex.cut], [true, true]);
  assert.match((await short.answer({ type: 'key', key: 'enter' })).reason, /cut this request short/);
  assert.match((await short.answer({ type: 'raw', text: 'y' })).reason, /cut this request short/);
  assert.deepEqual(world.keys, []);
  assert.equal((await short.answer({ type: 'key', key: 'esc' })).ok, true);
  assert.deepEqual(world.took, [['esc']]);
});

test('two questions that differ only in the small print of a row are two questions', async (t) => {
  const rows = (one, two) => [`Primary  ${one}`, `Secondary  ${two}`];
  const { world, card } = setup(t, [{ question: 'Which environment?', rows: rows('Staging, east.', 'Staging, west.') }, { question: 'Which environment?', rows: rows('Production, east.', 'Production, west.') }]);
  const { answer } = await card();
  world.dialogs.shift();
  assert.match((await answer({ type: 'select', index: 1 })).reason, /different request now/);
  assert.deepEqual(world.keys, []);
});

test('a pointer moved in the terminal while an answer is typed sends nothing', async (t) => {
  const { world, card } = setup(t, [{ ...FRUIT }]);
  const { answer } = await card();
  world.onRead = (now) => { if (now.dialogs[0]?.note === 'mine') { now.dialogs[0].at = 0; now.onRead = null; } };
  assert.match((await answer({ type: 'text', index: 3, text: 'mine' })).reason, /question changed while the answer was typed/);
  assert.deepEqual(world.took, []);
});

test('Shift+Tab is never pressed on a Codex pane in the name of permissions', async (t) => {
  const { world, send } = setup(t, []);
  await assert.rejects(send.cyclePermissionMode('p', 'w'), /keeps the permissions it started with/);
  assert.deepEqual([world.keys, await send.readPermissionMode('p')], [[], { mode: null }]);
});

test('a request cut short is told as one however far its mark is from the last lines', () => {
  const foot = '\n\n  Press enter to confirm or esc to cancel';
  const long = Array.from({ length: 24 }, (_, n) => `     --option-${n} value-${n}`).join('\n');
  const rows = `› 1. Yes, proceed (y)\n  2. Yes, and don't ask again for commands that start with \`tool\n${long}\` (p)\n  3. No, and tell Codex what to do differently (esc)`;
  const cut = `${ECHO}  Would you like to run the following command?\n\n  $ tool --option-0 value-0\n  [… 34 lines] ctrl + a view all\n\n${rows}${foot}`;
  assert.equal(parseCodexMenu(cut), null);
  const raw = rawCodexScreen(cut, 14);
  assert.deepEqual([raw.screen.length, raw.codex.cut], [34, true]);
  // An approval whose top has left the screen altogether has no mark to find.
  assert.equal(rawCodexScreen(`     --option-22 value-22\` (p)\n  3. No, and tell Codex what to do\n     differently (esc)${foot}`, 14).codex.cut, true);
  // A list of one's own keeps its keys.
  assert.equal(rawCodexScreen(`  Select Model\n\n› 1. GPT-6.3 Astra (current)\n  2. GPT-6 Sol${foot}`, 14).codex.cut, false);
  assert.equal(rawCodexScreen('  Do you trust the contents of this directory?\n\n› 1. Yes, continue\n  2. No, quit\n\n  Press enter to continue', 14).codex.cut, false);
});

// ---- an answer belongs to everything the request says (2026-12-25) ----
const EDIT = (change, { bullet = '• Added notes.md (+1 -0)', to = '/work/demo/notes.md', extra = '' } = {}) => `${ECHO}${bullet}\n${change}\n\n\n  Would you like to make the following edits?\n\n${extra}  Description: Apply proposed file edits\n  Destination: ${to}\n\n\n› 1. Yes, proceed (y)\n  2. Yes, and don't ask again for these files (a)\n  3. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel\n`;
const FORM = (server) => `${ECHO}  Field 1/1 (1 required unanswered)\n  Server: ${server}\n\n  Allow this request?\n\n  Confirm\n  Approve the pending action.\n  › 1. True\n    2. False\n\n\n\n\n\n\n\n  enter to submit | f6 to decline | esc to cancel\n`;

test('an edit is shown with its change, and answered only while that change is the one on screen', async (t) => {
  const menu = parseCodexMenu(EDIT('    1 +alpha'));
  assert.deepEqual(menu.permission.blocks.at(-1), { type: 'code', text: '• Added notes.md (+1 -0)\n    1 +alpha' });
  assert.notEqual(menu.codex.sign, parseCodexMenu(EDIT('    1 +beta2')).codex.sign);
  // No change on screen, another agent's request, or a file the change does not name: unread.
  for (const screen of [
    EDIT('', { bullet: '• I will write the file.' }),
    EDIT('    1 +alpha', { extra: '  Thread: Robie [explorer]\n\n' }),
    EDIT('    1 +alpha', { to: '/work/demo/other.md' }),
  ]) {
    assert.equal(parseCodexMenu(screen), null);
    assert.equal(rawCodexScreen(screen, 14).codex.cut, true);
  }
  assert.ok(parseCodexMenu(EDIT('    1 +alpha', { to: 'unavailable' })), 'the change itself is shown');
  assert.ok(parseCodexMenu(capture('approval-edits')).permission.blocks.at(-1).text.includes('+hello world'));

  const { world, send, pane } = setup(t, []);
  let screen = EDIT('    1 +alpha');
  world.screen = () => screen;
  const card = await send.getMenu({ pane, sessionId: 's', provider: 'codex' });
  screen = EDIT('    1 +beta2');
  assert.match((await send.answerMenu({ pane, action: { type: 'select', index: 1, expect: card.codex.sign } })).reason, /different request now/);
  assert.deepEqual(world.keys, []);
});

test('a page shown as it is names who asks, and a key is only for that page', () => {
  const [one, two] = ['server-1', 'server-2'].map((server) => rawCodexScreen(FORM(server), 14));
  assert.ok(one.screen.some((line) => line.includes('server-1')), 'the panel shows who asks');
  assert.deepEqual([one.codex.decline, rawCodexScreen('  Update?\n\n  Press enter to continue', 14).codex.decline], ['f6', null], 'and offers the way to say no that the page names');
  assert.notEqual(one.codex.sign, two.codex.sign);
  const wait = (seconds) => rawCodexScreen(`${ECHO}  Wait ${seconds} seconds, then retry?\n\n  Press enter to continue`, 14).codex.sign;
  assert.notEqual(wait(10), wait(90), 'a time the request names is part of it');
  const clock = (left) => rawCodexScreen(`${ECHO}  Question 1/3 (3 unanswered) · auto-resolves in ${left}\n  › 4. Refactor\n\n  option 4/5 | tab to add notes | enter to submit answer | esc to interrupt`, 14).codex.sign;
  assert.equal(clock('1m 00s'), clock('58s'), 'the clock Codex counts down is not');
});

test('a note already typed for a question is shown, and an answer is only given with that note', async (t) => {
  const { world, card } = setup(t, [{ ...FRUIT, note: 'only ripe ones' }]);
  const { menu, answer } = await card();
  assert.match(menu.question, /only ripe ones/);
  world.dialogs[0].note = 'any will do';
  assert.match((await answer({ type: 'select', index: 1 })).reason, /different request now/);
  assert.deepEqual([world.took, world.keys], [[], []]);
  world.dialogs[0].note = 'only ripe ones';
  assert.equal((await answer({ type: 'select', index: 1 })).ok, true);
  assert.deepEqual(world.took, [['Apple', 'only ripe ones']]);
});

test('"None of the above" is answered only once its note line has opened and Enter was taken there', async (t) => {
  // The line opens some reads after the Enter that asked for it.
  const late = setup(t, [{ ...FRUIT, noteDelay: 4 }]);
  assert.equal((await (await late.card()).answer({ type: 'select', index: 3 })).ok, true);
  assert.deepEqual(late.world.took, [['None of the above', null]]);
  const never = setup(t, [{ ...FRUIT, noteDelay: Infinity }]);
  assert.match((await (await never.card()).answer({ type: 'select', index: 3 })).reason, /did not register/);
  assert.deepEqual(never.world.took, []);
});

test('an empty frame, or a page that never changes, is not an answer that landed', async (t) => {
  const { world, card } = setup(t, [{ command: 'npm test', rows: YES_NO, deaf: true }]);
  const { answer } = await card();
  let reads = 0;
  world.screen = (drawn) => (world.keys.includes('\r') && (reads += 1) <= 2 ? '\n\n' : drawn);
  assert.match((await answer({ type: 'select', index: 1 })).reason, /did not register/);
  const raw = setup(t, [{ command: '', question: 'x', rows: [], deaf: true }]);
  const panel = await raw.card();
  for (const action of [{ type: 'raw', text: 'words' }, { type: 'key', key: 'enter' }]) assert.match((await panel.answer(action)).reason, /did not change/);
  assert.equal((await panel.answer({ type: 'key', key: 'up' })).ok, true, 'an arrow at the end of a list changes nothing');
});

test('until Harbor knows what runs in a pane, nothing is read or typed the Claude way', async (t) => {
  const { world, send, pane, listing } = setup(t, [{ command: 'npm test', rows: YES_NO }]);
  listing.fail = 1;
  assert.equal(await send.getMenu({ pane, sessionId: 's' }), null, 'no card this time');
  const menu = await send.getMenu({ pane, sessionId: 's' });
  assert.equal(menu.codex.kind, 'approval', 'and the next look asks again');

  const other = setup(t, [{ command: 'npm test', rows: YES_NO }]);
  other.listing.fail = Infinity;
  for (const action of [{ type: 'key', key: 'enter', expect: 'old' }, { type: 'select', index: 1 }, { type: 'raw', text: 'y' }]) {
    assert.match((await other.send.answerMenu({ pane, action })).reason, /could not check what runs/);
  }
  await assert.rejects(other.send.cyclePermissionMode('p', 'w'), /could not check what runs/);
  other.unindex();
  await assert.rejects(other.send.send({ sessionId: 'live:p', text: 'hello', pane }), { code: 'PANE_PROGRAM_UNKNOWN' });
  assert.deepEqual(other.world.keys, []);

  // One failed list, then the truth: the first words go in the Codex way.
  const first = setup(t, []);
  first.unindex();
  first.listing.fail = 1;
  await first.send.send({ sessionId: 'live:p', text: 'hello', pane });
  assert.deepEqual(first.world.keys, ['\x1b[200~hello\x1b[201~', '\r']);
});

test('the permissions label is of the session the pane runs now', async (t) => {
  const { send, listing } = setup(t, []);
  await send.readPermissionMode('p');
  const before = listing.calls;
  await send.readPermissionMode('p');
  assert.ok(listing.calls > before, 'a pane keeps its program, not its session');
});
