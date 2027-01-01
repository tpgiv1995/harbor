'use strict';

// Gemini's own permission requests (agy 1.6.4), as real screens: what the card shows, and which keys an answer types.
// The stand-in agy below does what the real one was measured to do with each key (DESIGN.md, part 5).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseGeminiMenu, parseChildPage, answerGeminiMenu, KEYS, SCREEN_CHANGED } = require('../../src/main/gemini-screen.js');

const shot = (name) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'gemini-permission', `agy-1.6.4-${name}-120.txt`), 'utf8');
const card = (name) => parseGeminiMenu(shot(name));
const blocks = (menu) => menu.permission.blocks.map((block) => [block.type, block.text]);

test('a command: the whole command and every choice, the long ones unwrapped', () => {
  const menu = card('run-command');
  assert.equal(menu.provider, 'gemini');
  assert.equal(menu.permission.toolName, 'Bash');
  assert.deepEqual(blocks(menu), [['code', 'node -v']]);
  assert.deepEqual(menu.options.map((option) => option.label), [
    'Yes, run command',
    "Yes, and always allow in this conversation for commands that start with 'node -v'",
    "Yes, and always allow for commands that start with 'node -v' (Persist to settings.json)",
    'No, cancel',
  ]);
  assert.equal(menu.selectedIndex, 0);
  const long = card('run-command-long');
  assert.match(blocks(long)[0][1], /^node -e 'console\.log\("row 1"\)[\s\S]*console\.log\("row 40"\);'$/);
  assert.equal(long.options.length, 4);
});

test('a file: its path and counts, the change with its signs, and why it asks', () => {
  assert.deepEqual(blocks(card('edit-file')), [['path', 'C:\\work\\demo\\a.txt  +1 -1'], ['diff', '1 -five\n1 +FIVE']]);
  assert.deepEqual(blocks(card('create-file-outside')), [['path', 'C:\\work\\other\\outside.txt  +1'], ['diff', '1 +new'], ['text', 'Reason: outside workspace']]);
  assert.equal(card('edit-file').permission.toolName, 'Edit');
  assert.equal(card('create-file').permission.toolName, 'Write');
});

test('a change agy cut says how much is missing and where it is', () => {
  assert.match(blocks(card('create-file-cut')).at(-1)[1], /^57 more lines are not shown here\. To read them all, open this session's >_ terminal on the computer/);
});

test('a request whose top scrolled off is no card from that screen alone', () => {
  assert.equal(card('edit-file-taller-than-window'), null);
  const whole = parseGeminiMenu(`Pending edit\n${'─'.repeat(120)}\nC:\\work\\demo\\long.txt  +40 -40\n${shot('edit-file-taller-than-window')}`);
  assert.equal(whole.permission.blocks[0].text, 'C:\\work\\demo\\long.txt  +40 -40');
});

test('a connected tool and a file outside the folder', () => {
  assert.deepEqual(blocks(card('connected-tool')), [['code', 'toy/paint_boat']]);
  assert.equal(card('connected-tool').options.length, 6);
  assert.deepEqual(blocks(card('file-access')), [['code', 'Read: C:\\Windows\\win.ini'], ['text', 'Reason: outside workspace']]);
});

test('a child agent: who asks, for what, and that it does not wait for long', () => {
  const menu = card('child-command-long');
  assert.equal(menu.question, 'The painter agent asks. Allow it?');
  assert.match(blocks(menu)[0][1], /^node -e "console\.log\(1\)[\s\S]*console\.log\(22\)"$/);
  assert.match(blocks(menu)[1][1], /a minute/);
  assert.deepEqual(menu.options.map((option) => option.label), ['Yes, allow it', 'No, deny it']);
  assert.equal(card('child-two').gemini.agent, 'carver');
});

test('a screen that asks nothing is no card: after the answer, on the agent\'s page, or quoted over a message box', () => {
  for (const name of ['answered', 'child-page', 'child-page-denied']) assert.equal(card(name), null, name);
  const quoted = `${shot('run-command').replace(/\? for shortcuts\s*$/, '')}\n${'─'.repeat(120)}\n> \n${'─'.repeat(120)}\n? for shortcuts`;
  assert.equal(parseGeminiMenu(quoted), null);
  const higher = shot('child-command').replace(/(alt\+j manage)/, '$1\n  and that was it');
  assert.equal(parseGeminiMenu(higher), null);
  assert.equal(parseGeminiMenu(''), null);
});

test('an agent\'s page names the agent, the tool, and the start of what it asks', () => {
  assert.deepEqual(parseChildPage(shot('child-page')), { agent: 'painter', tool: 'Bash', asked: ['node -v'] });
  assert.deepEqual(parseChildPage(shot('child-page-create')), { agent: 'painter', tool: 'Create', asked: ['Write: C:\\work\\demo\\v.txt'] });
  assert.equal(parseChildPage(shot('child-page-denied')), null);
});

// agy, as far as keys go. `at` names the screen it shows; `on` is what a key turns it into.
function agy(at, on = {}) {
  const typed = [];
  let screen = shot(at);
  return {
    typed,
    show: (text) => { screen = text; },
    deps: {
      read: async () => screen,
      type: async (keys, still) => {
        on.before?.(keys, (next) => { screen = next; });
        if (still && !still(screen)) throw Object.assign(new Error('something else now'), { code: SCREEN_CHANGED });
        typed.push(keys);
        const next = on[keys];
        if (typeof next === 'function') screen = next(screen); else if (next) screen = shot(next);
      },
      paste: (text) => `<${text}>`,
      sleep: async () => {},
    },
  };
}
const ask = (at, action, on) => {
  const run = agy(at, on);
  return answerGeminiMenu({ expect: card(at).gemini.sign, ...action }, run.deps).then((result) => ({ result, typed: run.typed }));
};

test('a choice is one key, and done when the request is gone', async () => {
  assert.deepEqual(await ask('run-command', { type: 'select', index: 1 }, { 1: 'answered' }), { result: { ok: true, action: 'select', index: 1 }, typed: ['1'] });
  const swallowed = await ask('run-command', { type: 'select', index: 1 });
  assert.equal(swallowed.result.ok, false);
  assert.deepEqual(swallowed.typed, ['1'], 'never pressed again');
});

test('Decline is the request\'s own first No, since Esc does not close an edit', async () => {
  assert.deepEqual((await ask('edit-file', { type: 'cancel' }, { 2: 'answered' })).typed, ['2']);
  assert.deepEqual((await ask('connected-tool', { type: 'cancel' }, { 4: 'answered' })).typed, ['4']);
});

test('an answer to another request, or from a card that names none, types nothing', async () => {
  for (const expect of [card('create-file').gemini.sign, undefined]) {
    const { result, typed } = await ask('run-command', { type: 'select', index: 1, expect });
    assert.equal(result.ok, false);
    assert.deepEqual(typed, []);
  }
  const gone = agy('answered');
  assert.equal((await answerGeminiMenu({ type: 'select', index: 1, expect: 'x' }, gone.deps)).ok, false);
  assert.deepEqual(gone.typed, []);
});

const pointTo = (screen, index) => screen.replace(/^> (\d\.)/m, '  $1').replace(new RegExp(`^  (${index}\\.)`, 'm'), '> $1');
const openNote = (screen) => screen.replace(/^> 4\. No, cancel$/m, '> 4. No, and tell Antigravity CLI what to do differently\n    >  ').replace(/↑\/↓ Navigate.*/, 'enter Submit');

test('"no, do this instead": the No row, Tab, the words, Enter, each after the screen shows the last', async () => {
  let row = 1;
  const { result, typed } = await ask('run-command', { type: 'notes', index: 4, text: 'say hello\ninstead' }, {
    [KEYS.down]: (screen) => { row += 1; return pointTo(screen, row); },
    [KEYS.tab]: openNote,
    '<say hello instead>': (screen) => screen.replace(/^ {4}> +$/m, '    > say hello instead'),
    [KEYS.enter]: 'answered',
  });
  assert.deepEqual(result, { ok: true, action: 'notes', index: 4 });
  assert.deepEqual(typed, [KEYS.down, KEYS.down, KEYS.down, KEYS.tab, '<say hello instead>', KEYS.enter]);
});

test('words Gemini does not show are never sent', async () => {
  let row = 1;
  const { result, typed } = await ask('run-command', { type: 'notes', index: 4, text: 'say hello' }, {
    [KEYS.down]: (screen) => { row += 1; return pointTo(screen, row); }, [KEYS.tab]: openNote,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(typed.slice(-3), [KEYS.tab, '<say hello>', KEYS.tab], 'and the line is closed again, so the card can go on');
  assert.deepEqual((await ask('run-command', { type: 'notes', index: 1, text: 'x' })).typed, [], 'a Yes takes no words');
  assert.deepEqual((await ask('run-command', { type: 'notes', index: 4, text: 'x'.repeat(901) })).typed, [], 'agy draws longer ones as a placeholder');
});

test('a line for words left open is closed first: a digit typed on it would be a word', async () => {
  const close = (screen) => screen.replace(/^> 2\..*\n.*$/m, '> 2. No, deny creation').replace(/enter Submit/, '↑/↓ Navigate · tab Amend · f full diff');
  const { result, typed } = await ask('note-open', { type: 'select', index: 1 }, { [KEYS.tab]: close, 1: 'answered' });
  assert.deepEqual(result, { ok: true, action: 'select', index: 1 });
  assert.deepEqual(typed, [KEYS.tab, '1']);
  assert.deepEqual((await ask('note-open', { type: 'select', index: 1 })).typed, [KEYS.tab], 'it did not close, so nothing is answered');
});

test('words somebody types there are theirs: no answer is given without them', async () => {
  for (const action of [{ type: 'select', index: 1 }, { type: 'cancel' }, { type: 'notes', index: 2, text: 'x' }]) {
    const { result, typed } = await ask('note-typed', action, { [KEYS.tab]: 'answered', 1: 'answered', 2: 'answered' });
    assert.match(result.reason, /Words are being typed there/);
    assert.deepEqual(typed, []);
  }
});

test('a page that shows another command, or only the start of this one, is never a Yes', async () => {
  const notice = (text) => shot('child-command').replace('┃ node -v', `┃ ${text}`);
  const asked = async (request, page, index) => {
    const run = agy('child-command', { [KEYS.approveChild]: () => page, [KEYS.manage]: () => page, 1: 'child-page-denied', 2: 'child-page-denied', [KEYS.back]: 'answered' });
    run.show(request);
    const result = await answerGeminiMenu({ type: 'select', index, expect: parseGeminiMenu(request).gemini.sign }, run.deps);
    return [result.ok, run.typed];
  };
  assert.deepEqual(await asked(notice('node -v --help'), shot('child-page'), 1), [false, [KEYS.approveChild, KEYS.back]]);
  assert.deepEqual(await asked(notice('node - v'), shot('child-page'), 1), [false, [KEYS.approveChild, KEYS.back]], 'a space is part of a command');
  const quoted = (at, gap) => shot(at).replaceAll('node -v', `node -e "a${gap}b"`);
  assert.deepEqual(await asked(quoted('child-command', ' '), quoted('child-page', '  '), 1), [false, [KEYS.approveChild, KEYS.back]], 'and so are two');
  assert.deepEqual(await asked(quoted('child-command', '  '), quoted('child-page', '  '), 1), [true, [KEYS.approveChild, '1', KEYS.back]]);
  assert.deepEqual(await asked(notice('node -v'), shot('child-page').replaceAll('node -v', 'node -v...'), 1), [false, [KEYS.approveChild, KEYS.back]], 'three dots can be a part too');
  const lines = (at, second) => shot(at).replace(/^([^\w\n]*)node -v$/m, (_row, edge) => `${edge}echo "a\n${edge}${second}"`);
  assert.deepEqual(await asked(lines('child-command', 'b'), lines('child-page', ' b'), 1), [false, [KEYS.approveChild, KEYS.back]], 'the spaces a later row begins with');
  assert.deepEqual(await asked(lines('child-command', ' b'), lines('child-page', ' b'), 1), [true, [KEYS.approveChild, '1', KEYS.back]]);
  assert.deepEqual(await asked(shot('child-command-long'), shot('child-page-long'), 1), [false, [KEYS.approveChild, KEYS.back]]);
  assert.deepEqual(await asked(shot('child-command-long'), shot('child-page-long'), 2), [true, [KEYS.manage, '2', KEYS.back]]);
});

test('one Escape closes an agent\'s page, however late it is drawn: a second one would stop the turn', async () => {
  for (const late of [4, 200]) {
    let reads = 0;
    let screen = shot('child-command');
    let next = null;
    const typed = [];
    const read = async () => { if (next !== null) { reads += 1; if (reads > late) { screen = next; next = null; } } return screen; };
    const type = async (keys) => { typed.push(keys); if (keys === KEYS.manage) screen = shot('child-page'); else if (keys === '2') screen = shot('child-page-denied'); else next = shot('answered'); };
    const result = await answerGeminiMenu({ type: 'cancel', expect: card('child-command').gemini.sign }, { read, type, sleep: async () => {} });
    assert.deepEqual(typed, [KEYS.manage, '2', KEYS.back], String(late));
    if (late === 200) assert.match(result.reason, /page is still open/); else assert.equal(result.ok, true);
  }
});

test('a line for words that did not open is not opened by closing it', async () => {
  let row = 1;
  const { typed } = await ask('run-command', { type: 'notes', index: 4, text: 'x' }, { [KEYS.down]: (screen) => { row += 1; return pointTo(screen, row); } });
  assert.deepEqual(typed.slice(3), [KEYS.tab]);
});

test('words that look like one of its rows are words', () => {
  const menu = parseGeminiMenu(shot('note-typed').replace('> use the name b.txt', '> 1. use the name b.txt'));
  assert.equal(menu.gemini.note, '1. use the name b.txt');
  assert.equal(menu.options.length, 2);
});

test('only a click on the card is an answer', async () => {
  for (const type of ['key', 'raw', 'text', 'toggle', 'submit']) assert.deepEqual((await ask('run-command', { type, index: 1, text: '1', key: 'enter' })).typed, [], type);
});

test('a child agent: Ctrl+K says yes', async () => {
  assert.deepEqual((await ask('child-command', { type: 'select', index: 1 }, { [KEYS.approveChild]: 'answered' })), { result: { ok: true, action: 'select', index: 1 }, typed: [KEYS.approveChild] });
});

test('a child agent: No goes through its page and comes back', async () => {
  for (const [request, page] of [['child-command', 'child-page'], ['child-command-long', 'child-page-long'], ['child-create', 'child-page-create']]) {
    const { result, typed } = await ask(request, { type: 'cancel' }, { [KEYS.manage]: page, 2: 'child-page-denied', [KEYS.back]: 'answered' });
    assert.deepEqual(result, { ok: true, action: 'cancel', index: 2 }, request);
    assert.deepEqual(typed, [KEYS.manage, '2', KEYS.back], request);
  }
});

test('the page of another agent, or of another request, is left without an answer', async () => {
  for (const [request, page] of [['child-two', 'child-page'], ['child-create', 'child-page'], ['child-command', 'child-page-long']]) {
    const { result, typed } = await ask(request, { type: 'select', index: 2 }, { [KEYS.manage]: page, [KEYS.back]: 'answered' });
    assert.equal(result.ok, false);
    assert.deepEqual(typed, [KEYS.manage, KEYS.back], `${request} on ${page}`);
  }
});

test('a key is for the page as it stood right before it', async () => {
  const late = async (at, action, before, on = {}) => {
    const run = agy(at, { ...on, before });
    const result = await answerGeminiMenu({ expect: card(at).gemini.sign, ...action }, run.deps).catch((error) => error);
    return [result.ok === true, run.typed];
  };
  assert.deepEqual(await late('run-command', { type: 'select', index: 1 }, (_keys, set) => set(shot('create-file'))), [false, []], 'another request');
  assert.deepEqual(await late('child-command', { type: 'select', index: 2 }, (keys, set) => { if (keys === '2') set(shot('child-page-long')); }, { [KEYS.manage]: 'child-page', [KEYS.back]: 'answered' }),
    [false, [KEYS.manage, KEYS.back]], 'the page of another command');
  assert.deepEqual(await late('child-command', { type: 'select', index: 2 }, (keys, set) => { if (keys === KEYS.back) set(shot('answered')); }, { [KEYS.manage]: 'child-page', 2: 'child-page-denied' }),
    [true, [KEYS.manage, '2']], 'an Escape on the conversation would stop the turn');
});

test('a line for words that somebody fills at that moment keeps them, and nothing is answered', async () => {
  const empty = shot('note-typed').replace('> use the name b.txt', '>  ');
  assert.equal(parseGeminiMenu(empty).gemini.note, '');
  const run = agy('note-typed', { before: (_keys, set) => set(shot('note-typed')) });
  run.show(empty);
  const result = await answerGeminiMenu({ type: 'select', index: 1, expect: parseGeminiMenu(empty).gemini.sign }, run.deps).catch((error) => error);
  assert.notEqual(result.ok, true);
  assert.deepEqual(run.typed, []);
});

test('a choice agy broke behind a hyphen reads as it was', () => {
  const broken = shot('run-command').replace(/^( {2}2\. ).*(?:\n {2,}(?!\d\.)\S.*)*/m, "$1Yes, and always allow for commands that start with 'type C:\\work\\slot-\n1\\a - b -\nc...'");
  assert.equal(parseGeminiMenu(broken).options[1].label, "Yes, and always allow for commands that start with 'type C:\\work\\slot-1\\a - b - c...'");
});

test('words that took the place of Harbor\'s own stay on the line', async () => {
  let row = 1;
  const { result, typed } = await ask('run-command', { type: 'notes', index: 4, text: 'wait' }, {
    [KEYS.down]: (screen) => { row += 1; return pointTo(screen, row); },
    [KEYS.tab]: openNote,
    '<wait>': (screen) => screen.replace(/^ {4}> +$/m, '    > wait for finance'),
  });
  assert.match(result.reason, /does not show your words in full/);
  assert.deepEqual(typed.slice(3), [KEYS.tab, '<wait>'], 'no Tab that closes it');
});

test('a shorter text in the place of Harbor\'s own words stays too, and one written whole is closed again', async () => {
  const typing = async (text, shows) => {
    let row = 1;
    return ask('run-command', { type: 'notes', index: 4, text }, {
      [KEYS.down]: (screen) => { row += 1; return pointTo(screen, row); }, [KEYS.tab]: openNote,
      [`<${text}>`]: (screen) => screen.replace(/^ {4}> +$/m, `    > ${shows}`),
    });
  };
  for (const [text, shows] of [['wait for finance', 'wait'], ['now please', 'no']]) {
    const { result, typed } = await typing(text, shows);
    assert.match(result.reason, /does not show your words in full/);
    assert.deepEqual(typed.slice(3), [KEYS.tab, `<${text}>`], `${shows} is left alone`);
  }
});

test('an empty row inside a command is part of it: on the card, and for the answer', () => {
  const two = (gap) => shot('child-command').replace(/^([^\w\n]*)node -v$/m, (_row, edge) => `${edge}echo "a${gap.split('').map(() => `\n${edge.trimEnd()}`).join('')}\n${edge}b"`);
  const [one, other] = [parseGeminiMenu(two('')), parseGeminiMenu(two('-'))];
  assert.equal(one.permission.blocks[0].text, 'echo "a\nb"');
  assert.equal(other.permission.blocks[0].text, 'echo "a\n\nb"');
  assert.notEqual(one.gemini.sign, other.gemini.sign);
});

test('inside a row every space counts, and where agy ends a row nobody can tell', () => {
  const { holds } = require('../../src/main/gemini-screen.js');
  assert.equal(holds(['now here'], 'now here'), true);
  assert.equal(holds(['nowhere'], 'now here'), false);
  assert.equal(holds(['now  here'], 'now here'), false);
  assert.equal(holds(['go now', '      here'], 'go now here'), true);
  assert.equal(holds(['a re-', 'run'], 'a re-run'), true);
  const japanese = 'お支払いの手続きが完了するまでこの画面を閉じないでください';
  assert.equal(holds(['Use this text:', japanese.slice(0, 20), japanese.slice(20)], `Use this text: ${japanese}`), true, 'letters two columns wide');
  assert.equal(holds([], ''), true);
});

test('a space more or less is another text: it is neither sent nor closed', async () => {
  const run = async (shows, late) => {
    let row = 1;
    let reads = 0;
    const on = { [KEYS.down]: (screen) => { row += 1; return pointTo(screen, row); }, [KEYS.tab]: openNote, [KEYS.enter]: 'answered',
      '<now here>': (screen) => screen.replace(/^ {4}> +$/m, `    > ${shows}`) };
    const window = agy('run-command', on);
    const read = window.deps.read;
    // What takes its place once Harbor has given up waiting for its own words.
    if (late) window.deps.read = async () => { const screen = await read(); if (/^ {4}> now$/m.test(screen) && (reads += 1) > 20) window.show(screen.replace(/^ {4}> now$/m, `    > ${late}`)); return read(); };
    return { result: await answerGeminiMenu({ type: 'notes', index: 4, text: 'now here', expect: card('run-command').gemini.sign }, window.deps), typed: window.typed };
  };
  for (const [shows, late] of [['nowhere'], ['now', 'nowhere']]) {
    const { result, typed } = await run(shows, late);
    assert.equal(result.ok, false);
    assert.equal(typed.at(-1), '<now here>', 'no Enter, and no Tab that closes it');
  }
  assert.equal((await run('now here')).result.ok, true);
  assert.equal((await run('now\n      here')).result.ok, true, 'where agy wraps it, the space is gone');
});

test('the spaces of a note are part of it, and its line breaks are not', async () => {
  let row = 1;
  const words = 'Replace "  " with " ".';
  const { result, typed } = await ask('run-command', { type: 'notes', index: 4, text: 'Replace "  " with\n" ".' }, {
    [KEYS.down]: (screen) => { row += 1; return pointTo(screen, row); }, [KEYS.tab]: openNote, [KEYS.enter]: 'answered',
    [`<${words}>`]: (screen) => screen.replace(/^ {4}> +$/m, `    > ${words}`),
  });
  assert.equal(result.ok, true);
  assert.equal(typed.at(-2), `<${words}>`);
});
