'use strict';

// GEMINI'S SIDE QUESTION (2026-12-31, measured on agy 1.6.7, idle and in the middle of a turn). `/btw <question>` answers
// from the conversation, stops nothing, and leaves no word in its record. The panel stands between the conversation and the
// message box:
//
//    ┃ /btw What is 2 plus 2? One digit.
//    ┃
//    ┃ ⣷  Working... (enter/esc to cancel)
//
//    ┃   4
//    ┃ tab to expand · ←/→ to navigate · enter/esc to dismiss
//
//    ┃   12 lamp
//    ┃ ... (truncated) — tab to expand · enter/esc to dismiss          a long answer, folded
//
//    ┃ ↑/↓ to scroll (31-59 of 70) — tab to collapse · enter/esc to dismiss      and opened
//
// The counter names the rows in view, so an answer of any length is put together from them exactly. Escape is pressed only
// while the panel is up: on any other screen it would stop the turn.

const KEYS = { tab: '\t', page: '\x1b[6~', down: '\x1b[B', escape: '\x1b' };
const FOOT_RE = /(?:enter|esc)(?:\/(?:enter|esc))? to (dismiss|cancel)\)?$/i;
const COUNT_RE = /\((\d+)-(\d+) of (\d+)\)/;
const squash = (value) => String(value || '').replace(/\s+/g, '');

function readGeminiSide(screen) {
  const rows = String(screen || '').split('\n').map((row) => /^\s?┃ ?(.*?)\s*$/.exec(row)?.[1] ?? null);
  const end = rows.findLastIndex((row) => row !== null && FOOT_RE.test(row));
  if (end < 0) return null;
  let start = end;
  while (start > 0 && rows[start - 1] !== null) start -= 1;
  // The banner above the first message wears the same bar; the question is the last one in it.
  const asked = rows.slice(start, end).findLastIndex((row) => /^\/btw(?: |$)/.test(row));
  if (asked < 0) return null;
  const block = rows.slice(start + asked, end + 1);
  const gap = block.indexOf('');
  if (gap < 0) return null;
  const foot = block.at(-1);
  const count = COUNT_RE.exec(foot);
  return {
    question: block.slice(0, gap).join(' ').replace(/^\/btw\s*/, ''),
    body: block.slice(gap + 1, -1),
    state: /to cancel\)?$/i.test(foot) ? 'asking' : 'answered',
    folded: /\(truncated\)/.test(foot),
    ...(count ? { from: Number(count[1]), to: Number(count[2]), of: Number(count[3]) } : {}),
  };
}

const refuse = (reason) => ({ ok: false, answer: '', partial: false, reason });

// tools: what side-question.js already has for Claude's panel (its clock, times, waits, and the way back to markdown).
async function askGemini(io, question, state, { t, clock, sleep, waitFor, answerMarkdown, cancelled }) {
  const line = `/btw ${question}`;
  const ours = (screen) => {
    const panel = readGeminiSide(screen);
    return panel && squash(panel.question) === squash(question) ? panel : null;
  };
  const close = async () => {
    if (!ours(await io.screen())) return true;
    await io.type(KEYS.escape, (screen) => Boolean(ours(screen)));
    return Boolean(await waitFor(io, t.closeMs, t.stepPollMs, (screen) => !readGeminiSide(screen)));
  };
  const open = 'The side answer is still open in the >_ terminal. Press Esc there';

  await io.type(line);
  if (!await waitFor(io, t.boxMs, t.stepPollMs, (screen) => io.holds(screen, line))) {
    return refuse('Harbor typed the question, but the prompt box does not show it as written, so it did not press Enter. Look in the >_ terminal and clear the box');
  }
  await io.type('\r');
  if (!await waitFor(io, t.openMs, t.stepPollMs, ours)) {
    // Still in the box, whole: it is Harbor's own, and comes out again. Left there, the next message would be refused behind it.
    if (io.holds(await io.screen(), line)) {
      await io.type('\x7f'.repeat(line.length));
      const out = await waitFor(io, t.boxMs, t.stepPollMs, (screen) => io.holds(screen, ''));
      return refuse(out ? 'Gemini did not take the question, so nothing was asked. Ask again' : 'The side answer did not open, and the question is still in the terminal\'s prompt box. Open >_ and clear it');
    }
    return refuse(readGeminiSide(await io.screen())
      ? 'Another side answer is open in the >_ terminal. Press Esc there, then ask again'
      : 'Harbor could not confirm that the side answer opened, so it typed nothing more. Check the >_ terminal before asking again');
  }

  const askedAt = clock();
  let panel = null;
  let gone = 0;
  while (panel?.state !== 'answered') {
    if (state.cancelled) return refuse(await close() ? cancelled : `Cancelled, but ${open[0].toLowerCase()}${open.slice(1)}`);
    if (clock() - askedAt >= t.answerMs) { await close(); return refuse('No answer came in time, so Harbor closed the side answer. Ask again'); }
    await sleep(t.pollMs);
    panel = ours(await io.screen());
    gone = panel ? 0 : gone + 1;
    if (gone > 5) return refuse('The side answer was closed in the terminal before it arrived. Ask again');
  }

  let partial = false;
  if (panel.folded) {
    await io.type(KEYS.tab);
    const whole = await waitFor(io, t.closeMs, t.stepPollMs, (screen) => { const now = ours(screen); return now && !now.folded ? now : null; });
    partial = !whole;
    panel = whole || panel;
  }
  const rows = [...panel.body];
  // A page moves by the rows in view; the counter says which they are, so none is taken twice and none is missed.
  while (panel.of && panel.to < panel.of && !partial) {
    const { to } = panel;
    await io.type(KEYS.page);
    const next = await waitFor(io, t.stepMs * 3, t.stepPollMs, (screen) => { const now = ours(screen); return now?.to > to ? now : null; });
    if (!next || next.from > to + 1) { partial = true; break; }
    rows.push(...next.body.slice(to + 1 - next.from));
    panel = next;
  }
  const closed = await close();
  return {
    ok: true,
    answer: answerMarkdown(rows, { indent: 2, cols: io.cols - 3 }),
    partial,
    reason: [partial && 'Only part of this answer could be read. Type /btw in the >_ terminal to see all of it', !closed && open].filter(Boolean).join('. '),
  };
}

module.exports = { readGeminiSide, askGemini };
