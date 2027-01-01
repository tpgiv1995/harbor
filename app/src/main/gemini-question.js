'use strict';

// WHAT GEMINI ASKS ON ITS OWN SCREEN, WHERE NO HOOK HANDS THE QUESTION TO HARBOR (measured on agy 1.6.7, 2026-12-31), and
// its pages that Harbor has no form for.
//
//     Question
//     ──────────────────────────── (full width)
//
//     Question 1/2: Pick fruits
//
//     > 1. [ ] Apple
//       2. [x] Pear
//       3. Write-in...
//
//       ↑/↓ navigate · → next · space toggle · enter submit all · esc skip
//
//   A digit picks: a question with one answer is answered by it (and the next one is drawn), one with several is ticked. Enter
//   sends the ticked ones. The Write-in's digit opens a line ("Your answer:", "enter submit · esc back"), and Enter there sends
//   the words, beside whatever is ticked. Esc on the page skips every question; on the open line it closes the line.
//
// AN ANSWER NAMES THE PAGE IT WAS GIVEN TO (`gemini.sign`), and another page gets nothing typed.
const { holds, oneLine } = require('./gemini-screen.js');

const RULE_RE = /^\s*─{20,}\s*$/u;
const ROW_RE = /^(?:(>)| ) (\d+)\.\s+(?:\[( |x)\]\s+)?(\S.*?)\s*$/;
const FOOT_RE = /^\s*(?:↑\/↓ navigate\b.*\besc skip|enter submit · esc back)\s*$/iu;
const TITLE_RE = /^Question (\d+)\/(\d+): (.*)$/;
const WRITE_RE = /^Write-in\b/i;
const MAX_WORDS = 900;

const blank = (line) => !String(line || '').trim();
// Rows as one text. agy breaks a row behind a hyphen too, and there nothing stood between the two.
const words = (lines) => lines.map((line) => line.trim()).filter(Boolean).reduce((text, line) => `${text}${!text || /[^\s-]-$/.test(text) ? '' : ' '}${line}`, '').replace(/\s+/g, ' ');
const linesOf = (screen) => String(screen || '').split('\n').map((line) => line.replace(/\r$/, '').trimEnd());

// The question on a Gemini pane's screen, in the shape of Claude's (menu-parse.js), or null.
function parseGeminiQuestion(screen) {
  const lines = linesOf(screen);
  while (lines.length && blank(lines.at(-1))) lines.pop();
  let foot = lines.length - 1;
  for (let looked = 0; foot >= 0 && looked < 14 && !FOOT_RE.test(lines[foot]); foot -= 1) if (!blank(lines[foot])) looked += 1;
  // With the message box under it, it is a question somebody quoted.
  if (foot < 0 || !FOOT_RE.test(lines[foot]) || lines.slice(foot + 1).some((line) => /^>(?:\s|$)/.test(line))) return null;
  const writing = /esc back/i.test(lines[foot]);
  const rows = [];
  let wrap = [];
  let typed = '';
  let typedRows = [];
  let i = foot - 1;
  for (; i >= 0; i -= 1) {
    if (RULE_RE.test(lines[i])) return null;
    const row = ROW_RE.exec(lines[i]);
    if (row) {
      const text = words([row[4], ...(WRITE_RE.test(row[4]) ? [] : wrap)]);
      rows.unshift({ index: Number(row[2]), selected: Boolean(row[1]), checked: row[3] === undefined ? undefined : row[3] === 'x', label: text, isText: WRITE_RE.test(row[4]) });
      if (rows[0].isText) { typedRows = [String(wrap[0] || '').replace(/^\s*Your answer:\s*/, ''), ...wrap.slice(1)]; typed = words(typedRows); }
      wrap = [];
      if (rows[0].index === 1) break;
    } else if (!blank(lines[i])) wrap.unshift(lines[i]);
  }
  if (!rows.length || rows.some((row, at) => row.index !== at + 1) || rows.filter((row) => row.selected).length !== 1) return null;
  let top = i - 1;
  while (top >= 0 && !RULE_RE.test(lines[top])) top -= 1;
  if (top < 1 || lines[top - 1].trim() !== 'Question') return null;
  const title = TITLE_RE.exec(words(lines.slice(top + 1, i)));
  if (!title) return null;
  const [at, of] = [Number(title[1]), Number(title[2])];
  const multiSelect = rows.some((row) => row.checked !== undefined);
  const options = rows.map(({ label, ...row }) => {
    const recommended = /^\(Recommended\)\s+/i.test(label);
    return { ...row, label: recommended ? label.replace(/^\(Recommended\)\s+/i, '') : label, description: '', recommended };
  });
  return {
    provider: 'gemini', question: title[3], options, tabs: null, footer: lines[foot].trim(),
    ...(of > 1 ? { header: `Question ${at} of ${of}` } : {}),
    keys: { switchQuestions: false, notes: false, explain: false, toggle: multiSelect },
    notesKey: null, multiSelect, clipped: false, confirmSelected: false, submitReview: false, reviewAnswers: [],
    acceptsText: options.some((option) => option.isText), selectedIndex: options.findIndex((option) => option.selected),
    gemini: { kind: 'question', at, of, writing, typed, ...(typed ? { typedRows } : {}), sign: JSON.stringify(['question', at, of, title[3], rows.map((row) => row.label)]) },
  };
}

const refused = (reason) => ({ ok: false, reason });
const CHANGED = refused('Gemini is asking something else now, so nothing was answered. Look at it again');
const NOT_TAKEN = refused('Gemini still shows the question, so it may not have taken the answer. Look at it before you answer again');
const KEYS = Object.freeze({ enter: '\r', esc: '\x1b', down: '\x1b[B', up: '\x1b[A', space: ' ' });

const LOST = Symbol('another page');
// `read` is the visible screen and `type` sends keys: its second argument says of a screen whether the key may go out on it, and
// the caller asks that again on the last frame before the key. So every key goes out on a frame that still shows this question: somebody at the terminal may have answered it, and the page after it can be a command that a digit would approve.
async function answerGeminiQuestion(action, { read, type, sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) }) {
  const open = parseGeminiQuestion(await read());
  if (!open || action.expect !== open.gemini.sign) return CHANGED;
  // This question as it stands now, null for a frame that shows nothing, and no way on when another page stands there.
  const look = async () => {
    const screen = await read();
    if (!String(screen || '').trim()) return null;
    const now = parseGeminiQuestion(screen);
    if (now?.gemini.sign !== open.gemini.sign) throw LOST;
    return now;
  };
  const until = async (test, ms = 2400) => {
    for (let waited = 0; ; waited += 120) {
      const now = await look();
      if (now && test(now)) return now;
      if (waited >= ms) return null;
      await sleep(120);
    }
  };
  const on = (test) => (screen) => { const now = parseGeminiQuestion(screen); return now?.gemini.sign === open.gemini.sign && Boolean(test(now)); };
  const press = async (keys, test) => { if (!await until(test, 600)) return false; await type(keys, on(test)); return true; };
  const gone = async (result) => {
    try { await until(() => false); return NOT_TAKEN; } catch (why) { if (why !== LOST) throw why; return { ok: true, action: action.type, ...result }; }
  };
  const choosing = (now) => !now.gemini.writing;
  // Ten or more have no digit of their own: the pointer is walked there, and read after every step.
  const go = async (index, key, test = choosing) => {
    if (index <= 9) return press(String(index), (now) => choosing(now) && test(now));
    for (let step = 0; step < open.options.length + 2; step += 1) {
      const now = await until(choosing, 600);
      if (!now) return false;
      const at = now.selectedIndex + 1;
      if (at === index) return press(key, (shown) => choosing(shown) && test(shown) && shown.selectedIndex + 1 === index);
      await type(at < index ? KEYS.down : KEYS.up, on((shown) => choosing(shown) && shown.selectedIndex + 1 === at));
      await until((shown) => shown.selectedIndex + 1 !== at, 600);
    }
    return false;
  };
  const tick = async (index, want) => {
    const now = await until(choosing, 600);
    if (!now) return false;
    if (now.options[index - 1].checked === want) return true;
    // The key turns a tick around, so it goes out only on one that is not as wanted yet.
    return await go(index, KEYS.space, (shown) => shown.options[index - 1].checked !== want) && Boolean(await until((shown) => shown.options[index - 1].checked === want));
  };
  const ticked = (now) => now.options.filter((item) => item.checked).map((item) => item.index);
  const sameTicks = (now, wanted) => !wanted || JSON.stringify(ticked(now)) === JSON.stringify([...wanted].sort((a, b) => a - b));
  // `wanted`: the ticked choices that go out with the words.
  const write = async (text, wanted = null) => {
    const own = open.options.find((option) => option.isText);
    const said = oneLine(text);
    if (!own || !said) return refused(own ? 'There is nothing to tell Gemini' : 'Gemini takes no words of your own here');
    if (said.length > MAX_WORDS) return refused(`That is ${said.length.toLocaleString('en-US')} characters, and Gemini takes ${MAX_WORDS} here. Shorten it, or skip the question and send it as a message`);
    if (!await go(own.index, KEYS.enter) || !await until((now) => now.gemini.writing && !now.gemini.typed)) return refused('Gemini did not open an empty line for your own answer');
    await type(said, on((now) => now.gemini.writing && !now.gemini.typed && sameTicks(now, wanted)));
    const whole = (now) => now.gemini.writing && sameTicks(now, wanted) && Boolean(now.gemini.typed) && holds(now.gemini.typedRows, said);
    if (!await until(whole) || !await press(KEYS.enter, whole)) return refused('Gemini did not take the whole answer. Look at the >_ terminal: the words are on its line there');
    return gone();
  };
  // Enter sends the ticked ones, and nothing at all when none is. On the Write-in row it would open the line.
  const submit = async (shown) => {
    const now = await until(choosing, 600);
    if (!now) return NOT_TAKEN;
    if (!sameTicks(now, shown)) return refused('Other choices are ticked in the >_ terminal now, so nothing was sent. Look at them again');
    if (!ticked(now).length) return refused('Pick at least one, or skip the question');
    const sending = JSON.stringify(ticked(now));
    const onChoice = (at) => choosing(at) && JSON.stringify(ticked(at)) === sending && !at.options[at.selectedIndex].isText;
    if (!onChoice(now)) await press(KEYS.up, choosing);
    return await press(KEYS.enter, onChoice) ? gone() : NOT_TAKEN;
  };

  try {
    if (open.gemini.writing) {
      if (open.gemini.typed) return refused('Words are being typed there in the >_ terminal. Finish them there');
      if (!await press(KEYS.esc, (now) => now.gemini.writing && !now.gemini.typed) || !await until(choosing)) return NOT_TAKEN;
    }
    if (action.type === 'cancel') return await press(KEYS.esc, choosing) ? await gone() : NOT_TAKEN;
    if (action.type === 'text') {
      // The ticks go out with the words, so the card says which ones it showed.
      if (open.multiSelect && !Array.isArray(action.indexes)) return refused('Harbor could not tell which choices you saw ticked, so nothing was sent. Load this page again, then answer');
      return await write(action.text, open.multiSelect ? action.indexes : null);
    }
    // `indexes` are the choices the card showed as ticked, `want` what a tick was to become.
    if (action.type === 'submit') return await submit(Array.isArray(action.indexes) ? action.indexes : null);
    // One question at a time: the desktop hands its answer over as a sheet of one.
    const answer = action.type === 'sheet' ? action.answers?.[0] : action;
    if (action.type === 'sheet' && (action.answers?.length !== 1 || !answer)) return CHANGED;
    if (answer.kind === 'text') return await write(answer.text);
    const option = open.options.find((item) => item.index === Number(answer.index));
    if (action.type === 'toggle') {
      if (!open.multiSelect || !option || option.isText) return refused(`option ${action.index} is not one of Gemini's choices`);
      return await tick(option.index, typeof action.want === 'boolean' ? action.want : !option.checked) ? { ok: true, action: 'toggle', index: option.index } : NOT_TAKEN;
    }
    if (answer.kind === 'multi') {
      for (const item of open.options) if (!item.isText && !await tick(item.index, answer.indexes.includes(item.index))) return NOT_TAKEN;
      return String(answer.text || '').trim() ? await write(answer.text, answer.indexes) : await submit(answer.indexes);
    }
    if (!option || option.isText || open.multiSelect) return refused(`option ${answer.index} is not one of Gemini's choices`);
    return await go(option.index, KEYS.enter) ? await gone({ index: option.index }) : NOT_TAKEN;
  } catch (why) {
    if (why === LOST) return CHANGED;
    throw why;
  }
}

// A PAGE HARBOR HAS NO FORM FOR, as it stands, with keys. Gemini's stops say what they are.
const STOPS = [
  [/^Quota limit reached$/, 'Gemini reached its usage limit'],
  [/^Out of AI credits$/, 'Gemini is out of AI credits'],
  [/^Upgrade to keep going$/, 'Gemini needs another plan to go on'],
  [/^⚠ Settings Error$/u, 'Gemini found a mistake in its settings'],
];
const PAGE_LINES = 25;
function rawGeminiScreen(screen, shown = PAGE_LINES) {
  const lines = linesOf(screen);
  while (lines.length && blank(lines.at(-1))) lines.pop();
  const page = lines.slice(-Math.max(shown, PAGE_LINES));
  const stop = STOPS.find(([re]) => page.some((line) => re.test(line.trim())))?.[1] || null;
  // What counts by itself (a time until a limit is over) and the line under the keys are no other page.
  const keys = page.findLastIndex((line) => /\besc \w|\benter \w|↑\/↓/iu.test(line));
  const sign = JSON.stringify(['screen', page.slice(0, keys < 0 ? undefined : keys + 1).filter((line) => !blank(line)).map((line) => line.trim().replace(/\b\d+[dhms]\b/g, '#'))]);
  return { fallback: true, provider: 'gemini', screen: lines.slice(-shown), gemini: { raw: true, stop, sign } };
}

// One key, or words, for that page and for no other: it goes out on the very frame that was compared. `asked` says whether a
// frame holds a question or a request of Gemini's, which has a card of its own.
async function keyToGeminiScreen(action, bytes, { shown, asked, read, type, sleep }) {
  const before = await read();
  if (!String(before || '').trim() || asked(before) || action.expect !== rawGeminiScreen(before, shown).gemini.sign) {
    return refused('Gemini shows something else now, so nothing was pressed. Look at it again');
  }
  await type(bytes, (screen) => !asked(screen) && rawGeminiScreen(screen, shown).gemini.sign === action.expect);
  const moves = ['up', 'down', 'left', 'right', 'space'].includes(action.key);
  let changed = false;
  for (let waited = 0; waited < (moves ? 360 : 1500) && !changed; waited += 60) {
    await sleep(60);
    changed = await read() !== before;
  }
  // An arrow at the end of a list changes nothing, and is no fault.
  if (!changed && !moves) return refused('The key went out, and the page looks the same. Look at the >_ terminal');
  return { ok: true, action: action.type, ...(action.key ? { key: action.key } : {}) };
}

module.exports = { parseGeminiQuestion, answerGeminiQuestion, rawGeminiScreen, keyToGeminiScreen };
