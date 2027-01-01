// A SIDE QUESTION THAT STAYS OUT OF THE CONVERSATION (2026-12-25; Gemini's own panel: gemini-side.js). Claude Code's
// `/btw <question>` answers from the whole conversation, runs while a turn is
// going, and writes nothing to the transcript. Harbor types it, reads the panel
// it opens, and closes it. Measured on CLI 2.1.321, on a 260k token session:
//   /btw                                  read 261,025 cached, wrote 54
//   claude -p --resume --fork-session
//     with --tools ""                     read 0, wrote 247,164 (the whole chat again)
//     with every tool left on             read 261,025, wrote 710, but it can run
//                                         tools and hits the cache only when its
//                                         launch matches the live session's exactly
// so it is /btw.
//
// Four things the real program does that this file is shaped around:
//   - A `/btw` line that arrives as a PASTE collapses to "[Pasted text #N]" and
//     goes into the conversation as an ordinary message. So the line is typed in
//     one write, never pasted, and Enter is pressed only when the prompt box
//     shows exactly that line.
//   - The answer is not streamed and is recorded nowhere on disk. The panel says
//     "Answering…" and then shows the whole answer; "c to copy" appears in its
//     key line only then.
//   - A cancelled question is dropped from the panel's list, and a panel reopened
//     shows the previous answer. An answer is taken only under its own question.
//   - From 2.1.335 or so a wide window opens a chat in its right half instead
//     (side-chat.js): the answer is then read from the transcript, where that
//     chat keeps it whole. A window under about 110 columns keeps this panel.
//   - While the panel is up its letters act (c copies, f forks, x clears the
//     list), so nothing else may type into the pane until it is closed. The
//     session-send method that lends the prompt holds the pane for that long.

const { composerBox } = require('./session-send.js');
const { sideChat, keptAnswers, KEYS } = require('./side-chat.js');
const { readGeminiSide, askGemini } = require('./gemini-side.js');
const { dropAllInvisible } = require('../shared/invisible-chars.cjs');

// One typed write. The CLI keeps only the last 1,024 characters of a longer one,
// and a line past about 700 characters may be drawn as a paste.
const MAX_QUESTION_CHARS = 600;
const PASTE_DOWN = '\x1b[B';
const ESC = '\x1b';

const TIMES = {
  boxMs: 5000, // the box showing the typed line
  openMs: 8000, // the panel opening after Enter
  spareEnterMs: 2500, // a swallowed Enter (the box still holds the line)
  answerMs: 150_000,
  pollMs: 200,
  stepMs: 600, // one scroll step's redraw
  stepPollMs: 40,
  closeMs: 3000,
  keptMs: 4000, // a chat that stopped writing puts its answer into the transcript at once
};

const squash = (value) => String(value || '').replace(/\s+/g, '');
const oneSpaced = (value) => String(value || '').replace(/\s+/g, ' ').trim();

// The question as the program will hold it: one line, nothing invisible.
function cleanQuestion(text) {
  // eslint-disable-next-line no-control-regex
  return oneSpaced(dropAllInvisible(String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ')));
}

// ── Reading the panel ──
// Fullscreen:                          Default renderer: the same, two columns
//   ▔▔▔▔▔▔▔▔                           further left and without the top rule.
//     /btw an earlier question
//     /btw this question
//
//       the answer, or "✶ Answering…"
//
//     ↑/↓ to scroll · c to copy · f to fork · Esc to close
// A narrow pane wraps the key line and cuts a long question with "…".
function readPanel(screen) {
  const lines = String(screen || '').split('\n').map((line) => line.replace(/\s+$/u, ''));
  while (lines.length && !lines.at(-1)) lines.pop();
  let footerStart = lines.length;
  while (footerStart > 0 && lines[footerStart - 1]) footerStart -= 1;
  if (footerStart === lines.length) return null;
  const footer = oneSpaced(lines.slice(footerStart).join(' '));
  if (!/(?:^|· )Esc to close$/i.test(footer)) return null; // lower case since 2.1.346
  const indent = /^ */.exec(lines[footerStart])[0].length;
  const asked = new RegExp(`^ {${indent}}/btw(?: |$)`);
  let at = -1;
  for (let i = footerStart - 1; i >= 0; i -= 1) if (asked.test(lines[i])) { at = i; break; }
  // A blank row under the question and above the key line, always.
  if (at < 0 || lines[at + 1] !== '' || footerStart - 1 < at + 2) return null;
  // Every row between the two blanks is kept, blank ones too: a scrolled window
  // is stitched to the last one row by row.
  const body = lines.slice(at + 2, footerStart - 1);
  // 2.1.358 marks a longer answer with an arrow at the window's right edge, in the first or last row in view.
  // An arrow anywhere else is the answer's own.
  const edge = Math.max(...lines.map((line) => line.length)) - 2;
  for (const i of new Set([0, body.length - 1])) if (body[i]?.length >= edge) body[i] = body[i].replace(/\s{2,}[↑↓]$/u, '');
  const said = body.filter(Boolean);
  const asking = said.length === 1 && /^\s*\S\s+Answering…$/u.test(said[0]);
  return {
    question: lines[at].trim().replace(/^\/btw\s*/, ''),
    body,
    indent: indent + 2,
    state: !asking && /\bto copy\b/.test(footer) ? 'answered' : 'asking',
  };
}

function isOurQuestion(panel, question) {
  if (!panel) return false;
  const shown = oneSpaced(panel.question);
  const wanted = oneSpaced(question);
  if (!shown.endsWith('…')) return shown === wanted;
  const start = shown.slice(0, -1).trimEnd();
  return start.length > 0 && wanted.startsWith(start);
}

// The rows a scrolled window adds under the one before it, or null when the two
// do not overlap (something else redrew, so what lies between is unknown). The
// program moves three rows a press and fewer at the end.
function newRows(before, after) {
  const shifts = [3, 2, 1];
  for (let k = 4; k < before.length; k += 1) shifts.push(k);
  for (const shift of shifts) {
    const overlap = Math.min(before.length - shift, after.length);
    if (overlap < 1) continue;
    let same = true;
    for (let i = 0; i < overlap && same; i += 1) same = before[shift + i] === after[i];
    if (same) return after.slice(overlap);
  }
  return null;
}

// ── From drawn rows back to markdown ──
const STARTS_BLOCK_RE = /^\s*(?:[-*•]\s|\d{1,3}[.)]\s|#{1,6}\s|[|>┌])/;

function tableMarkdown(rows) {
  const groups = [];
  let group = null;
  for (const row of rows) {
    const line = row.trim();
    if (!line.startsWith('│')) { group = null; continue; }
    const cells = line.replace(/^│|│$/g, '').split('│').map((cell) => cell.trim());
    if (!group) { group = cells; groups.push(group); continue; }
    // A cell too long for its column goes on in the next row.
    cells.forEach((cell, i) => { group[i] = [group[i], cell].filter(Boolean).join(' '); });
  }
  const out = groups.map((cells) => `| ${cells.map((cell) => cell.replace(/\|/g, '\\|')).join(' | ')} |`);
  if (out.length) out.splice(1, 0, `| ${groups[0].map(() => '---').join(' | ')} |`);
  return out;
}

// The panel draws rendered text: heading marks and code fences are gone for good.
// What can be put back is put back: tables, and lines the pane wrapped.
function answerMarkdown(rows, { indent = 0, cols = 0 } = {}) {
  const lead = ' '.repeat(indent);
  const lines = rows.map((row) => (row.startsWith(lead) ? row.slice(indent) : row.trimStart()));
  // The pane's text ends two columns short of its edge; a longer row proves more room.
  const room = Math.max(cols - 2 - indent, 0, ...lines.map((line) => line.length));
  const out = [];
  let lastRow = ''; // the drawn row the last output line ends with
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*┌/.test(line)) {
      let end = i;
      while (end < lines.length - 1 && !/^\s*└/.test(lines[end])) end += 1;
      out.push(...tableMarkdown(lines.slice(i, end + 1)));
      i = end;
      lastRow = '';
      continue;
    }
    const word = line.trim().split(' ')[0];
    // A row ending like a line of code is left alone: two full-width code lines
    // look exactly like one wrapped line.
    if (lastRow && line.trim() && !STARTS_BLOCK_RE.test(line) && !/[;{}]$/.test(lastRow) && lastRow.length + 1 + word.length > room) {
      // A word longer than the row is cut where the row ends, with no space.
      const cut = lastRow.length >= room && lastRow.split(' ').at(-1).length + word.length > room;
      out[out.length - 1] += `${cut ? '' : ' '}${line.trim()}`;
    } else {
      out.push(line);
    }
    lastRow = line;
  }
  return out.join('\n').replace(/^\n+|\n+$/g, '');
}

// The program's own words in the answer's place when it could not answer.
const FAILED_ANSWER_RE = /^\((?:API error|The model|No response|Request)\b[\s\S]*\)$/;

// ── Asking ──
const refuse = (reason) => ({ ok: false, answer: '', partial: false, reason });
const CANCELLED = 'Cancelled';

function createSideQuestion({
  sessionSend,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  clock = () => Date.now(),
  wallClock = () => Date.now(),
  times = {},
}) {
  const t = { ...TIMES, ...times };
  const running = new Map(); // sessionId -> { cancelled }

  // Waits for `test` to give something truthy from the screen, or null at the deadline.
  const waitFor = async (io, ms, every, test) => {
    const end = clock() + ms;
    for (;;) {
      const found = test(await io.screen());
      if (found) return found;
      if (clock() >= end) return null;
      await sleep(every);
    }
  };

  const ours = (question) => (screen) => {
    const panel = readPanel(screen);
    return isOurQuestion(panel, question) ? panel : null;
  };

  // Escape only while this panel is on screen: on any other screen it would
  // stop a turn or turn down a question.
  const close = async (io, question) => {
    const chat = sideChat(await io.screen());
    if (chat) {
      if (!chat.keyboard) { await io.type(KEYS.chord); await io.type(KEYS.other); }
      if (!chat.keyboard && !await waitFor(io, t.closeMs, t.stepPollMs, (screen) => sideChat(screen)?.keyboard)) return false;
      await io.type(KEYS.chord);
      await io.type(KEYS.close);
      return Boolean(await waitFor(io, t.closeMs, t.stepPollMs, (screen) => !sideChat(screen)));
    }
    if (!ours(question)(await io.screen())) return true;
    await io.type(ESC);
    return Boolean(await waitFor(io, t.closeMs, t.stepPollMs, (screen) => !readPanel(screen)));
  };

  const boxHolds = (line) => (screen) => {
    const box = composerBox(screen);
    return Boolean(box && !box.shell && !box.hiddenAbove && !box.hiddenBelow && box.inside === squash(line));
  };

  // Every row of the answer, the ones out of view included.
  const readWhole = async (io, question, first) => {
    let window = first.body;
    const rows = [...window];
    let still = 0;
    for (let press = 0; press < 2000; press += 1) {
      if (!ours(question)(await io.screen())) return { rows, partial: true };
      await io.type(PASTE_DOWN);
      const moved = await waitFor(io, t.stepMs, t.stepPollMs, (screen) => {
        const panel = ours(question)(screen);
        return panel && panel.body.join('\n') !== window.join('\n') ? panel : null;
      });
      if (!moved) {
        if (!ours(question)(await io.screen())) return { rows, partial: true };
        // A slow redraw looks like the end once, so the end is asked twice.
        still += 1;
        if (still === 2) return { rows, partial: false };
        continue;
      }
      still = 0;
      const added = newRows(window, moved.body);
      if (!added) return { rows, partial: true };
      rows.push(...added);
      window = moved.body;
    }
    return { rows, partial: true };
  };

  // The chat in the right half: the transcript gives the whole answer, the
  // chat's own rows are only for one that never got there.
  const readChat = async (io, question, state, kept) => {
    const askedAt = clock();
    let quiet = 0;
    const leave = async (reason, still) => refuse(await close(io, question) ? reason : `${reason}. ${still}`);
    const open = 'The side chat is still open in the >_ terminal. Press Ctrl+X, then X there';
    for (;;) {
      if (state.cancelled) return leave(CANCELLED, open);
      const answer = await kept(question);
      if (answer) {
        const closed = await close(io, question);
        if (FAILED_ANSWER_RE.test(answer)) return refuse(`Claude could not answer: ${oneSpaced(answer.slice(1, -1))}. Ask again in a moment`);
        return { ok: true, answer, partial: false, reason: closed ? '' : open };
      }
      const chat = sideChat(await io.screen());
      if (!chat) return refuse('The side chat was closed in the terminal before the answer arrived. Ask again');
      quiet = chat.answering === false ? quiet + 1 : 0; // unknown while the keyboard is in the conversation
      if (quiet * t.pollMs >= t.keptMs) {
        const said = chat.rows.map((row) => row.trimEnd()).filter((row) => /^●/.test(row.trim())).at(-1);
        return leave(said ? `Claude stopped without a whole answer: ${oneSpaced(said).replace(/^● ?/, '').slice(0, 200)}` : 'Claude stopped without an answer. Ask again in a moment', open);
      }
      if (clock() - askedAt >= t.answerMs) return leave('No answer came in time, so Harbor closed the side chat. Ask again', open);
      await sleep(t.pollMs);
    }
  };

  const run = async (io, question, state) => {
    if (state.cancelled) return refuse(CANCELLED);
    if (io.provider === 'gemini') return askGemini(io, question, state, { t, clock, sleep, waitFor, answerMarkdown, cancelled: CANCELLED });
    const line = `/btw ${question}`;
    // The space after closes any completion list, so Enter submits.
    await io.type(`${line} `);
    if (!await waitFor(io, t.boxMs, t.stepPollMs, boxHolds(line))) {
      return refuse('Harbor typed the question, but the prompt box does not show it as written, so it did not press Enter. Look in the >_ terminal and clear the box');
    }
    const kept = await keptAnswers(io.transcript || (() => null), wallClock());
    await io.type('\r');
    const sentAt = clock();
    let spare = false;
    let opened = null;
    while (!opened) {
      const screen = await io.screen();
      if (sideChat(screen)) return readChat(io, question, state, kept);
      opened = ours(question)(screen);
      if (opened) break;
      if (!spare && clock() - sentAt >= t.spareEnterMs && boxHolds(line)(screen)) {
        spare = true;
        await io.type('\r');
      }
      if (clock() - sentAt >= t.openMs) {
        return refuse(boxHolds(line)(screen)
          ? 'The side view did not open, and the question is still in the terminal\'s prompt box. Open >_ and clear it'
          : 'Harbor could not confirm that the side view opened, so it typed nothing more. Check the >_ terminal before asking again');
      }
      await sleep(t.pollMs);
    }

    const askedAt = clock();
    let before = null;
    let gone = 0;
    let answered = null;
    while (!answered) {
      if (state.cancelled) {
        const closed = await close(io, question);
        return refuse(closed ? CANCELLED : 'Cancelled, but the side view is still open in the >_ terminal. Press Esc there');
      }
      const panel = ours(question)(await io.screen());
      gone = panel ? 0 : gone + 1;
      if (gone > 5) return refuse('The side view was closed in the terminal before the answer arrived. Ask again');
      // The same finished frame twice, so half a redraw is never read.
      const frame = panel?.state === 'answered' ? panel.body.join('\n') : null;
      if (frame !== null && frame === before) { answered = panel; break; }
      before = frame;
      if (clock() - askedAt >= t.answerMs) {
        await close(io, question);
        return refuse('No answer came in time, so Harbor closed the side view. Ask again');
      }
      await sleep(t.pollMs);
    }

    const read = await readWhole(io, question, answered);
    const closed = await close(io, question);
    const answer = answerMarkdown(read.rows, { indent: answered.indent, cols: io.cols });
    if (FAILED_ANSWER_RE.test(answer)) {
      return refuse(`Claude could not answer: ${oneSpaced(answer.slice(1, -1))}. Ask again in a moment`);
    }
    const notes = [];
    if (read.partial) notes.push('Only part of this answer could be read. Type /btw in the >_ terminal to see all of it');
    if (!closed) notes.push('The side view is still open in the >_ terminal. Press Esc there');
    return { ok: true, answer, partial: read.partial, reason: notes.join('. ') };
  };

  const ask = async ({ sessionId, paneId, text } = {}) => {
    const question = cleanQuestion(text);
    if (!question) return refuse('Type a question first');
    if ([...question].length > MAX_QUESTION_CHARS) {
      return refuse(`A side question holds ${MAX_QUESTION_CHARS} characters. Shorten it, or send it as a message`);
    }
    if (!sessionId || !paneId) return refuse('This session has no running window to ask');
    if (running.has(sessionId)) return refuse('A side question is already waiting for its answer');
    const state = { cancelled: false };
    running.set(sessionId, state);
    try {
      return await sessionSend.holdPrompt(
        { sessionId, paneId },
        (io) => run(io, question, state),
        { owns: (screen) => Boolean(readPanel(screen) || sideChat(screen) || readGeminiSide(screen)) },
      );
    } catch (error) {
      return refuse(`The question could not be asked: ${error.message}`);
    } finally {
      running.delete(sessionId);
    }
  };

  const cancel = ({ sessionId } = {}) => {
    const state = running.get(sessionId);
    if (state) state.cancelled = true;
    return { ok: Boolean(state), answer: '', partial: false, reason: state ? '' : 'No side question is waiting' };
  };

  return { ask, cancel };
}

module.exports = {
  createSideQuestion, readPanel, isOurQuestion, newRows, answerMarkdown, cleanQuestion, MAX_QUESTION_CHARS,
};
