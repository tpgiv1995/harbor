'use strict';

// CODEX'S OWN DIALOGS, READ OFF THE SCREEN. Harbor's dialog reader knows Claude's
// shapes, and on a Codex dialog it is wrong rather than silent: Codex's approval
// ends "esc to cancel" with `›` on its first row, which that reader took for a menu
// clipped to rows 2 and 3. So a Codex pane is read here and nowhere else.
//
// The shapes were captured on Codex 0.160.0 and are the ones Codex 0.177.3 and
// 0.180.0 still draw (their own render snapshots, read 2026-12-25):
//
//   * An APPROVAL replaces the message box: "Would you like to run the following
//     command?" (or edits, permissions, network access, terminal input), detail
//     lines, `› 1. Yes, proceed (y)` rows at column 0, and "Press enter to confirm
//     or esc to cancel". Esc is its last row, "No, and tell Codex what to do
//     differently", and it interrupts the turn.
//   * A QUESTION (request_user_input): "Question 1/2 (2 unanswered)", the question,
//     two-column rows `  › 1. Red      Choose red.`, usually a "None of the above"
//     row, and "tab to add notes | enter to submit answer | esc to interrupt".
//     Enter answers and moves on; on the last one the footer says "submit all".
//     Tab opens a note line, `  › text`, which is how an answer of one's own is
//     given. A question without rows is that line alone.
//   * "Submit with unanswered questions?", two rows, after the last Enter.
//
// A numbered list in a reply is never one of these: each needs its own footer as the
// last thing on screen, where a message box draws its status line.
//
// A REQUEST THE CARD CANNOT SHOW IN FULL IS NOT READ. On a short pane Codex cuts a long
// approval to "[… 34 lines]", rows and all still there, and a click on Yes would allow a
// command nobody saw. It gets the raw screen, where only declining is offered. An edit is
// the same: Codex draws the change ABOVE its question, and an edit whose change is not on
// the screen (scrolled off, or another agent's) is one nobody saw.
//
// AN ANSWER NAMES THE REQUEST IT WAS GIVEN TO, WHOLE. `request` is everything the request
// says: the command or the change, who asks, the question, every row. `sign` adds the note
// already typed for it. A card sends `sign` back and Harbor answers nothing else.

const { lastFooter } = require('../daemon/codex-input-state.js');

const ROW_RE = /^(\s*)([›»])?\s*(\d+)\.\s+(.+?)\s*$/u;
const APPROVAL_RE = /^\s*(Would you like to .+\?|Do you want to approve .+\?|.+ needs your approval\.)\s*$/i;
const QUESTION_RE = /^\s*Question (\d+)\/(\d+)\b/i;
const CONFIRM_RE = /^\s*Submit with unanswered questions\?\s*$/i;
// The key Codex prints after a row it can also be picked with: "Yes, proceed (y)".
const HOTKEY_RE = /\s+\((?:[a-z]|esc)\)$/i;
const NONE_OF_ABOVE_RE = /^None of the above$/i;
const EMPTY_NOTE_RE = /^(?:Add notes|Type your answer \(optional\))$/i;

// What Codex leaves in the place of the lines it cut.
const CUT_RE = /\[… \d+ lines?\]/;

const blank = (line) => !String(line || '').trim();
const squash = (text) => text.replace(/\s+/g, ' ').trim();

// The numbered rows that end above `end`, from 1 up, each with the lines it wraps to.
function rowsAbove(lines, end) {
  let i = end - 1;
  while (i >= 0 && blank(lines[i])) i -= 1;
  const rows = [];
  let wrap = [];
  for (; i >= 0 && !blank(lines[i]); i -= 1) {
    const row = ROW_RE.exec(lines[i]);
    if (row) {
      rows.unshift({ index: Number(row[3]), text: row[4], selected: Boolean(row[2]), wrap });
      wrap = [];
      if (rows[0].index === 1) break;
    } else if (/^\s{3,}\S/.test(lines[i])) wrap.unshift(lines[i].trim());
    else break;
  }
  if (!rows.length || wrap.length || rows.some((row, at) => row.index !== at + 1)) return null;
  return { rows, first: i };
}

function headerAbove(lines, end, re, limit) {
  for (let i = end - 1; i >= 0 && i >= end - limit; i -= 1) if (re.test(lines[i])) return i;
  return -1;
}

// The change an edit asks about: the "• Added notes.md (+1 -0)" cell that ends where the
// question begins. Null when it is not there, or names none of the files asked about.
const CHANGE_RE = /^• (?:Added|Edited|Deleted|Renamed|Moved|Updated)\b.*\(\+\d+ -\d+\)\s*$/;
function changeAbove(lines, at, body) {
  let i = at - 1;
  while (i >= 0 && (blank(lines[i]) || /^\s/.test(lines[i]))) i -= 1;
  if (i < 0 || !CHANGE_RE.test(lines[i])) return null;
  const change = lines.slice(i, at).map((line) => line.trimEnd()).join('\n').trimEnd();
  const asked = body.join('\n').split(/^Destination:/m).slice(1).map((part) => part.replace(/\s+/g, ''));
  const drawn = change.replace(/\s+/g, '');
  const named = asked.every((file) => file === 'unavailable' || drawn.includes(file.split(/[\\/]/).at(-1)));
  return named && !body.some((line) => /^Thread:/.test(line)) ? change : null;
}

// The shape menu-parse.js gives a Claude dialog, so the same card shows it.
function menuOf({ question, options, codex, ...rest }) {
  const request = JSON.stringify([codex.kind, codex.at || null, codex.asked || question, rest.permission?.blocks || null, options.map((option) => [option.index, option.label, option.description])]);
  return {
    provider: 'codex', question, options, tabs: null,
    keys: { switchQuestions: false, notes: false, amend: false, explain: false, toggle: false },
    notesKey: null, multiSelect: false, clipped: false, confirmSelected: false, submitReview: false, reviewAnswers: [],
    acceptsText: options.some((option) => option.isText),
    selectedIndex: options.some((option) => option.selected) ? options.findIndex((option) => option.selected) : null,
    ...rest,
    codex: { ...codex, request, sign: codex.note ? `${request} ${codex.note}` : request },
  };
}
const optionOf = (row, rest) => ({ index: row.index, label: '', description: '', recommended: false, selected: row.selected, isText: false, ...rest });

function parseApproval(lines, footerAt) {
  const run = rowsAbove(lines, footerAt);
  const at = run ? headerAbove(lines, run.first, APPROVAL_RE, 80) : -1;
  if (at < 0) return null;
  const question = lines[at].trim();
  const blocks = [];
  let text = [];
  const flush = () => { if (text.length) blocks.push({ type: 'text', text: text.join('\n') }); text = []; };
  const body = lines.slice(at + 1, run.first).map((line) => line.replace(/^ {2}/, '').trimEnd());
  // The command is the last part, and it can hold blank lines of its own.
  const command = body.findIndex((line) => /^\$ /.test(line));
  if (body.some((line) => CUT_RE.test(line)) || (command < 0 && /run the following command/i.test(question))) return null;
  for (const line of command < 0 ? body : body.slice(0, command)) { if (blank(line)) flush(); else text.push(line); }
  flush();
  if (command >= 0) blocks.push({ type: 'code', text: body.slice(command).join('\n').trimEnd().slice(2) });
  const runs = /run the following command/i.test(question);
  const edits = /make the following edits/i.test(question);
  if (edits) {
    const change = changeAbove(lines, at, body);
    if (!change) return null;
    blocks.push({ type: 'code', text: change });
  }
  return menuOf({
    question,
    options: run.rows.map((row) => optionOf(row, { label: squash([row.text, ...row.wrap].join(' ')).replace(HOTKEY_RE, '') })),
    footer: lines[footerAt].trim(),
    permission: {
      toolTitle: runs ? 'Run command' : edits ? 'Edit files' : /network access/i.test(question) ? 'Network access' : 'Permission',
      ...(runs ? { toolName: 'Bash' } : edits ? { toolName: 'Edit' } : {}),
      blocks, question, canCancel: true,
    },
    codex: { kind: 'approval' },
  });
}

function parseQuestion(lines, footerAt) {
  const at = headerAbove(lines, footerAt, QUESTION_RE, 80);
  if (at < 0) return null;
  const [, index, count] = QUESTION_RE.exec(lines[at]);
  // The note line is the last `› ` line that is not a numbered row, with the lines it
  // wraps to. While it is open the rows end above it.
  let note = null;
  let end = footerAt;
  for (let i = footerAt - 1, wrap = []; i > at && !ROW_RE.test(lines[i]); i -= 1) {
    const open = /^\s*[›»]\s?(.*)$/u.exec(lines[i]);
    if (open) { note = squash([open[1], ...wrap].join(' ')); end = i; break; }
    if (!blank(lines[i])) wrap.unshift(lines[i].trim());
  }
  if (note != null && EMPTY_NOTE_RE.test(note)) note = '';
  const run = rowsAbove(lines, end);
  const asked = lines.slice(at + 1, run ? run.first : end).filter((line) => !blank(line)).map((line) => line.trim()).join(' ');
  const freeform = !run && note != null;
  if (!asked || (!run && !freeform) || (run && run.first <= at)) return null;
  const options = (run?.rows || []).map((row) => {
    const [, label, description = ''] = /^(.*?\S)(?:\s{2,}(\S.*))?$/.exec(row.text);
    return optionOf(row, { label, description: squash([description, ...row.wrap].join(' ')) });
  });
  // An answer of one's own is a note on "None of the above", which can also be picked bare.
  const none = options.find((option) => NONE_OF_ABOVE_RE.test(option.label));
  if (none) none.description = '';
  if (none || freeform) options.push({ index: none?.index || 1, label: 'Type your own answer', description: '', recommended: false, selected: freeform, isText: true });
  return menuOf({
    question: `${Number(count) > 1 ? `${index} of ${count}: ` : ''}${asked}${note ? ` (a note is typed for it: "${note}")` : ''}`,
    options,
    footer: squash(lines.slice(footerAt).join(' ')),
    codex: { kind: 'question', at: `${index}/${count}`, asked, note, freeform },
  });
}

function parseConfirm(lines, footerAt) {
  const run = rowsAbove(lines, footerAt);
  const at = run ? headerAbove(lines, run.first, CONFIRM_RE, 6) : -1;
  if (at < 0) return null;
  return menuOf({
    question: lines.slice(at, run.first).filter((line) => !blank(line)).map((line) => line.trim()).join(' '),
    options: run.rows.map((row) => { const [, label, description = ''] = /^(.*?\S)(?:\s{2,}(\S.*))?$/.exec(row.text); return optionOf(row, { label, description }); }),
    footer: lines[footerAt].trim(),
    codex: { kind: 'confirm' },
  });
}

// The dialog on a Codex pane's screen, or null. One that is up but cannot be read
// (codexInput.lastFooter names its footer) gets the raw-screen panel instead.
function parseCodexMenu(screen) {
  const footer = lastFooter(screen);
  if (!footer) return null;
  const { lines, at } = footer;
  return footer.kind === 'question' ? parseQuestion(lines, at) : footer.kind === 'confirm' ? parseApproval(lines, at) || parseConfirm(lines, at) : null;
}

// Any other dialog, as the raw screen with its keys, from its own first line when that is
// known (a form says who asks there) and without its empty rows. `sign` ties a key press to
// the page it was pressed on, all of it, less the clock Codex counts down; a time the
// request itself names is part of the request. `cut` offers only Esc. It is
// decided on the WHOLE screen, never on the last lines the panel shows: a long command is
// said again in the row "don't ask again for commands that start with ...", and those
// lines push the mark out of view. An approval that got here is one that could not be read
// in full, mark or no mark, so it is told by its last row, the one Esc picks.
const PAGE_LINES = 60;
const PAGE_SHOWN = 34;
const PAGE_TOP_RE = /^\s*(?:Field \d+\/\d+|Question \d+\/\d+|Would you like to |Do you want to approve )/;
const CLOCK_RE = /(auto-resolves in|Working \()\s*(?:\d+\s?[hms]\s?)+/g;
function rawCodexScreen(screen, shown = Infinity) {
  const all = screen.trimEnd().split('\n');
  const page = all.slice(-PAGE_LINES).map((line) => line.trimEnd()).filter((line, i, from) => line || from[i - 1]);
  const top = page.findLastIndex((line) => PAGE_TOP_RE.test(line));
  const lines = page.slice(Math.max(0, top < 0 ? page.length - shown : Math.max(Math.min(top, page.length - shown), page.length - PAGE_SHOWN)));
  const footer = lastFooter(screen);
  const above = footer?.kind === 'confirm' ? footer.lines.slice(Math.max(0, footer.at - 8), footer.at).filter((line) => !blank(line)).slice(-4) : [];
  const cut = all.some((line) => CUT_RE.test(line)) || /\(esc\)\s*$|No, and tell Codex/.test(squash(above.join(' ')));
  const sign = JSON.stringify(['screen', page.map((line) => line.replace(CLOCK_RE, '$1'))]);
  // On a form Esc only closes it; saying no has a key of its own.
  const decline = /\bf6 to decline\b/i.test(footer ? footer.lines.slice(footer.at).join(' ') : '') ? 'f6' : null;
  return { fallback: true, provider: 'codex', screen: lines, codex: { kind: 'screen', cut, sign, decline } };
}

module.exports = { parseCodexMenu, rawCodexScreen, isNoneOfAbove: (label) => NONE_OF_ABOVE_RE.test(label || '') };
