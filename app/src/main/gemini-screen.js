'use strict';

// AGY'S OWN PERMISSION REQUESTS, READ OFF THE SCREEN AND ANSWERED WITH ITS OWN KEYS
// (Gemini's Antigravity CLI). Everything here was measured on agy 1.6.4, 2026-12-31; the
// captures are test/fixtures/gemini-permission/, and the design, with what can go wrong
// at each step, is docs/orchestration/2026-12-31-gemini-upgrade/DESIGN.md, part 5.
//
// A REQUEST OF THE CONVERSATION replaces the message box:
//
//     Command | Create file | Pending edit | MCP | File access
//     ──────────────────────────── (full width)
//     what it wants, in lines
//     Run this command? | Allow creation of this file? | Accept this file edit? | ...
//     > 1. Yes, run command
//       2. ...
//       ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command
//
//   A digit answers at once. Tab on a "No" row turns it into "No, and tell Antigravity
//   CLI what to do differently" with a line to type on, and Enter sends it: agy goes on
//   with those words; Tab again closes the line. The plain "No" stops the turn on a
//   command. Esc is not used: an edit ignores it.
//
// A REQUEST OF A CHILD AGENT is a notice OVER the message box, which stays usable:
//
//     ┃ self: painter needs approval for Bash
//     ┃ ─────────
//     ┃ node -v
//     ┃ ctrl+k approve · alt+j manage
//
//   Ctrl+K approves the one shown. Saying no needs that agent's own page (Alt+J), which
//   ends "1. Yes, approve / 2. No, deny". agy drops the request after 60 seconds.
//
// AN ANSWER NAMES THE REQUEST IT WAS GIVEN TO, WHOLE (`gemini.sign`), and a different
// one on the screen gets nothing typed. One click is one key: Harbor never presses twice.

const RULE_RE = /^\s*─{20,}\s*$/u;
// At the edge, so that words typed for Gemini ("1. first do this") are never one of its rows.
const ROW_RE = /^(?:(>)| ) (\d+)\.\s+(\S.*?)\s*$/;
const FOOTER_RE = /^\s*(?:↑\/↓ Navigate(?: · (?!.*tab Complete).*)?|enter Submit)\s*$/u;
const QUESTION_RE = /^(?:Run this|Allow |Accept this|Do you want|Proceed).*\?$/;
const NOTE_ROW_RE = /^No, and tell .+ what to do differently$/;
const CHANGE_LINE_RE = /^\s*(\d+)  ([+\- ])  ?(.*)$/;
const CUT_RE = /^\s*… ([\d,]+) more lines?\b.*$/u;
const CHILD_HEAD_RE = /^\s*┃\s+(.+?) needs approval for (\S.*?)\s*$/u;
const CHILD_KEYS_RE = /^\s*┃\s+ctrl\+k approve\b/iu;
const CHILD_LINE_RE = /^\s*┃ ?/u;
const PAGE_AGENT_RE = /^\s*Trajectory — (.+?) \(\d+ steps?\)\s*$/u;
const PAGE_FOOTER_RE = /\besc (?:back|cancel)\b/;

const blank = (line) => !String(line || '').trim();
const squash = (text) => String(text || '').replace(/\s+/g, '');
const words = (lines) => lines.map((line) => line.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');

const TOOLS = [
  [/^Run this command\?$/, 'Run command', 'Bash'],
  [/^Allow creation of this file\?$/, 'Create file', 'Write'],
  [/^Accept this file edit\?$/, 'Edit file', 'Edit'],
  [/^Allow calling this tool\?$/, 'Connected tool', null],
  [/^Allow access to this file\?$/, 'File access', null],
];

function menuOf({ question, options, permission, footer = '', notesKey = null, gemini }) {
  const sign = JSON.stringify([gemini.kind, gemini.agent || null, permission.toolTitle, question, permission.blocks, options.map((option) => [option.index, option.label])]);
  const at = options.findIndex((option) => option.selected);
  return {
    provider: 'gemini', question, options, tabs: null, footer,
    keys: { switchQuestions: false, notes: false, amend: Boolean(notesKey), explain: false, toggle: false },
    notesKey, multiSelect: false, clipped: false, confirmSelected: false, submitReview: false, reviewAnswers: [],
    acceptsText: false, selectedIndex: at < 0 ? null : at,
    permission: { ...permission, canCancel: options.some((option) => /^No\b/.test(option.label)) },
    gemini: { ...gemini, sign },
  };
}
const optionOf = (index, label, selected) => ({ index, label, description: '', recommended: false, selected, isText: false });

// The last line that is a request's own: agy's status row, and the rows of its task panel, stand under it.
function footerAt(lines) {
  for (let i = lines.length - 1, looked = 0; i >= 0 && looked < 14; i -= 1) {
    if (blank(lines[i])) continue;
    if (FOOTER_RE.test(lines[i])) return i;
    looked += 1;
  }
  return -1;
}

function parseOwn(lines) {
  const foot = footerAt(lines);
  // With the message box under it, it is a request somebody quoted.
  if (foot < 0 || lines.slice(foot + 1).some((line) => /^>(?:\s|$)/.test(line))) return null;
  // The rows, from the footer up to 1. A long one wraps to the next line without a number.
  const rows = [];
  let wrap = [];
  let note = null;
  let i = foot - 1;
  for (; i >= 0; i -= 1) {
    if (blank(lines[i])) { if (rows.length) return null; continue; }
    const row = ROW_RE.exec(lines[i]);
    if (row) {
      rows.unshift({ index: Number(row[2]), selected: Boolean(row[1]), label: words([row[3], ...wrap]) });
      wrap = [];
      if (rows[0].index === 1) break;
      continue;
    }
    // The line a "No, do this instead" is typed on, under its row.
    if (!rows.length && note === null && /^\s{3,}>/.test(lines[i])) { note = words([lines[i].replace(/^\s*>/, ''), ...wrap]); wrap = []; continue; }
    wrap.unshift(lines[i]);
  }
  if (!rows.length || rows.some((row, at) => row.index !== at + 1) || rows.filter((row) => row.selected).length !== 1) return null;
  let at = i - 1;
  while (at >= 0 && blank(lines[at])) at -= 1;
  const question = (lines[at] || '').trim();
  if (!QUESTION_RE.test(question)) return null;
  let rule = at - 1;
  while (rule >= 0 && !RULE_RE.test(lines[rule])) rule -= 1;
  // Its top is off the screen: what it asks for cannot be shown whole, so it is not a card.
  if (rule < 1 || blank(lines[rule - 1])) return null;
  const body = lines.slice(rule + 1, at).map((line) => line.trimEnd())
    .filter((line) => !/^\s*shift\+tab to auto-approve/i.test(line) && !/^\s*Requesting permission for:$/.test(line));
  const [, toolTitle, toolName] = TOOLS.find(([re]) => re.test(question)) || [null, lines[rule - 1].trim(), null];
  const blocks = [];
  const cut = body.find((line) => CUT_RE.test(line));
  const reasons = body.filter((line) => /^\s*Reason: /.test(line));
  const text = body.filter((line) => line !== cut && !reasons.includes(line));
  while (text.length && blank(text[0])) text.shift();
  while (text.length && blank(text.at(-1))) text.pop();
  if (!text.length) return null;
  if (toolName === 'Write' || toolName === 'Edit') {
    // The file with its counts, then the change, in the form the card colours (PermissionDiff.jsx).
    blocks.push({ type: 'path', text: text[0].trim() });
    if (text.length > 1) blocks.push({ type: 'diff', text: text.slice(1).map((line) => line.replace(CHANGE_LINE_RE, '$1 $2$3')).join('\n') });
  } else blocks.push({ type: 'code', text: outdent(text).join('\n') });
  for (const reason of reasons) blocks.push({ type: 'text', text: reason.trim() });
  if (cut) blocks.push({ type: 'text', text: `${CUT_RE.exec(cut)[1]} more lines are not shown here. To read them all, open the >_ terminal and press f.` });
  const noted = rows.find((row) => NOTE_ROW_RE.test(row.label));
  return menuOf({
    question,
    options: rows.map((row) => optionOf(row.index, row.label, row.selected)),
    footer: lines[foot].trim(),
    // Tab on the first "No" opens the line for "do this instead".
    notesKey: noted || rows.some((row) => /^No\b/.test(row.label)) ? '\t' : null,
    permission: { toolTitle, ...(toolName ? { toolName } : {}), blocks, question },
    gemini: { kind: 'own', note: noted ? note ?? '' : null },
  });
}

// Every line loses the spaces all of them start with; a wrapped command's own later lines start at the edge.
function outdent(lines) {
  const depth = /^ */.exec(lines[0])[0].length;
  return lines.map((line) => (/^ */.exec(line)[0].length >= depth ? line.slice(depth) : line.trimStart()));
}

function parseChild(lines) {
  let keys = lines.length - 1;
  while (keys >= 0 && !CHILD_KEYS_RE.test(lines[keys])) keys -= 1;
  if (keys < 0) return null;
  let head = keys - 1;
  while (head >= 0 && CHILD_LINE_RE.test(lines[head]) && !CHILD_HEAD_RE.test(lines[head])) head -= 1;
  const said = CHILD_HEAD_RE.exec(lines[head] || '');
  // Only the notice that stands right over the message box: the same words higher up are part of the conversation.
  const next = lines.slice(keys + 1).find((line) => !blank(line));
  if (!said || !RULE_RE.test(next || '')) return null;
  const body = lines.slice(head + 1, keys).map((line) => line.replace(CHILD_LINE_RE, '').trimEnd()).filter((line) => !blank(line) && !RULE_RE.test(line));
  if (!body.length) return null;
  const agent = said[1].replace(/^self: /, '');
  const question = `The ${agent} agent asks. Allow it?`;
  return menuOf({
    question,
    options: [optionOf(1, 'Yes, allow it', false), optionOf(2, 'No, deny it', false)],
    permission: {
      toolTitle: said[2],
      toolName: said[2],
      blocks: [{ type: 'code', text: outdent(body).join('\n') }, { type: 'text', text: 'Gemini drops this request a minute after it asks.' }],
      question,
    },
    gemini: { kind: 'child', agent, tool: said[2], target: body.join('\n') },
  });
}

// The request on a Gemini pane's screen, or null.
function parseGeminiMenu(screen) {
  const lines = String(screen || '').split('\n').map((line) => line.replace(/\r$/, ''));
  while (lines.length && blank(lines.at(-1))) lines.pop();
  return parseOwn(lines) || parseChild(lines);
}

// A child agent's own page, when it shows a request: whose it is, and what it asks for. The page cuts a long command at
// the edge of the window, so there it holds only the start of it.
function parseChildPage(screen) {
  const lines = String(screen || '').split('\n');
  const top = lines.findLastIndex((line) => /^\s*⚠ Approval Required\s*$/.test(line));
  const yes = lines.findIndex((line, i) => i > top && /^\s*>?\s*1\. Yes, approve\s*$/.test(line));
  if (top < 0 || yes < 0 || !/^\s*>?\s*2\. No, deny\s*$/.test(lines[yes + 1] || '')) return null;
  const agent = lines.slice(yes).map((line) => PAGE_AGENT_RE.exec(line)).find(Boolean);
  const tool = /^\s*>?\s*(\S.*?)\s*$/.exec(lines[top + 1] || '');
  return { agent: agent ? agent[1].replace(/^self: /, '') : null, tool: tool?.[1] || null, target: squash(lines.slice(top + 2, yes).join('')).replace(/(?:…|\.\.\.)$/u, '') };
}
const samePage = (page, { agent, tool, target }) => page.agent === agent && page.tool === tool && Boolean(page.target) && squash(target).startsWith(page.target);
const onChildPage = (screen) => PAGE_FOOTER_RE.test(String(screen || '').trimEnd().split('\n').slice(-3).join('\n'));

const KEYS = Object.freeze({ approveChild: '\x0b', manage: '\x1bj', back: '\x1b', tab: '\t', enter: '\r', down: '\x1b[B', up: '\x1b[A' });
const REDRAW_MS = 2400;
const STEP_MS = 120;
const MAX_WORDS = 900;

const refused = (reason) => ({ ok: false, reason });
const CHANGED = refused('Gemini is asking something else now, so nothing was answered. Look at it again');
const NOT_TAKEN = 'Gemini still shows the request, so it may not have taken the answer. Look at it before you answer again';
const GONE = refused('Gemini is no longer asking this, so nothing was answered');

// One answer. `read` is the visible screen, `type` sends keys, `paste` turns a text into the keys of a paste.
async function answerGeminiMenu(action, { read, type, paste = (text) => text, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const until = async (test, ms = REDRAW_MS) => {
    for (let waited = 0; ; waited += STEP_MS) {
      const screen = await read();
      const found = String(screen || '').trim() ? test(screen) : null;
      if (found) return found;
      if (waited >= ms) return null;
      await sleep(STEP_MS);
    }
  };
  const menu = parseGeminiMenu(await read());
  if (!menu) return GONE;
  if (!['select', 'cancel', 'notes'].includes(action.type) || action.expect !== menu.gemini.sign) return CHANGED;
  // Answered means this request is off the screen.
  const answered = () => until((screen) => parseGeminiMenu(screen)?.gemini.sign !== menu.gemini.sign);
  const no = menu.options.find((option) => /^No\b/.test(option.label));
  const index = action.type === 'cancel' ? no?.index : Number(action.index);
  const option = menu.options.find((item) => item.index === index);
  if (!option) return refused(`option ${action.index} is not one of Gemini's choices`);

  if (menu.gemini.kind === 'child') {
    if (action.type === 'notes') return refused('A child agent takes only yes or no');
    if (index === 1) {
      await type(KEYS.approveChild);
      return await answered() ? { ok: true, action: action.type, index } : refused(NOT_TAKEN);
    }
    await type(KEYS.manage);
    const page = await until(parseChildPage);
    const same = Boolean(page) && samePage(page, menu.gemini);
    if (same) await type('2');
    const denied = same && await until((screen) => !parseChildPage(screen));
    // Back to the conversation in every case: a page left open would take the next message for keys.
    for (let step = 0; step < 3 && onChildPage(await read()); step += 1) { await type(KEYS.back); await until((screen) => !onChildPage(screen), 900); }
    if (!page) return refused('Gemini did not open that agent\'s page, so nothing was answered');
    if (!same) return refused('Gemini opened another agent\'s request, so nothing was answered. Answer this one in the >_ terminal');
    return denied ? { ok: true, action: action.type, index } : refused(NOT_TAKEN);
  }

  // agy types them on one line, and draws a paste of more than 1,000 characters as a placeholder nobody can check.
  const text = action.type === 'notes' ? String(action.text || '').replace(/\s+/g, ' ').trim() : '';
  if (action.type === 'notes' && !text) return refused('There is nothing to tell Gemini');
  if (text.length > MAX_WORDS) return refused(`That is ${text.length.toLocaleString('en-US')} characters, and Gemini takes ${MAX_WORDS} here. Shorten it, or decline and send it as a message`);
  const same = (now) => now?.gemini.kind === 'own' && now.question === menu.question && JSON.stringify(now.permission.blocks) === JSON.stringify(menu.permission.blocks);
  // Tab opens the line for words and closes it again. Open, it takes a digit for a word.
  const closed = (screen) => { const now = parseGeminiMenu(screen); return same(now) && now.gemini.note === null; };
  const closeNote = async () => { if (closed(await read())) return true; await type(KEYS.tab); return until(closed); };
  if (menu.gemini.note !== null && !await closeNote()) return refused('Words are being typed there in the >_ terminal. Finish them there');
  if (!text) {
    await type(String(index));
    return await until((screen) => !same(parseGeminiMenu(screen))) ? { ok: true, action: action.type, index } : refused(NOT_TAKEN);
  }

  // "No, and do this instead": the No row, Tab, the words, Enter; each step only after the screen shows the last one.
  if (!/^No\b/.test(option.label) || !menu.notesKey) return refused('Only a "No" takes words for Gemini');
  for (let step = 0; step <= menu.options.length; step += 1) {
    const now = parseGeminiMenu(await read());
    if (!same(now)) return CHANGED;
    const here = now.options.find((item) => item.selected).index;
    if (here === index) break;
    if (step === menu.options.length) return refused('Harbor could not reach that row, so nothing was answered');
    await type(here < index ? KEYS.down : KEYS.up);
    await until((screen) => parseGeminiMenu(screen)?.options.find((item) => item.selected)?.index !== here, 900);
  }
  await type(KEYS.tab);
  const open = await until((screen) => { const now = parseGeminiMenu(screen); return same(now) && now.gemini.note === '' && now.options.find((item) => item.selected).index === index; });
  if (!open) { await closeNote(); return refused('Gemini did not open an empty line for your words, so nothing was sent. Answer it in the >_ terminal'); }
  await type(paste(text));
  const shown = await until((screen) => { const now = parseGeminiMenu(screen); return same(now) && squash(now.gemini.note) === squash(text); }, REDRAW_MS + text.length);
  if (!shown) { await closeNote(); return refused('Gemini does not show your words in full, so Harbor did not send them'); }
  await type(KEYS.enter);
  return await until((screen) => !same(parseGeminiMenu(screen)))
    ? { ok: true, action: 'notes', index } : refused('Gemini still shows the request, so it may not have taken your words. Check the >_ terminal');
}

module.exports = { parseGeminiMenu, parseChildPage, answerGeminiMenu, KEYS };
