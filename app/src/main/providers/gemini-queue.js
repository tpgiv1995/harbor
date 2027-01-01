'use strict';

// WHAT WAITS IN GEMINI'S OWN QUEUE (2026-12-31, measured on agy 1.6.7). A message sent while a turn runs waits as a row
// over the message box and is in no record until the turn takes it. Two files say it at once:
//   - the status line's payload counts them (`pending_input_count`, left out at none);
//   - <gemini_dir>\antigravity-cli\history.jsonl holds each one's exact words from the moment Enter took it. A command agy
//     runs itself carries `type: "slash_command"`; a skill does not, and it does wait.
// So the newest `count` messages of the conversation are the ones that wait.
//
// Up on an empty box takes ALL of them back into it, one line under the other, and empties the queue; backspaces clear it.
// alt+m hands all of them to the running turn. agy names that key beside the last one, and a person who bound another gets
// no key press from Harbor.
const fsp = require('node:fs/promises');

const TAIL_BYTES = 512 * 1024;
const MAX_CHARS = 20_000;
const KEYS = { up: '\x1b[A', backspace: '\x7f', now: '\x1bm' };
// The rows of waiting messages, one each, whatever key their hint names.
const waitingRows = (screen) => String(screen || '').split('\n').filter((row) => /^\s{0,2}▸ \S/.test(row)).length;
const NOW_ROW_RE = /^\s*▸ .*\(alt\+m to send immediately\)\s*$/m;

async function readHistory(file, conversationId) {
  const handle = await fsp.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8').split('\n').flatMap((line) => {
      if (!line.includes(conversationId)) return [];
      try {
        const entry = JSON.parse(line);
        // agy marks where a paste began with a NUL; it is no part of the words.
        return entry.conversationId === conversationId && typeof entry.display === 'string' && (entry.type !== 'slash_command' || /^\/plan\s+\S/.test(entry.display))
          ? [{ text: entry.display.replaceAll('\u0000', ''), ts: Number(entry.timestamp) || null }] : [];
      } catch { return []; /* the cut first line, or one being written */ }
    });
  } finally { await handle.close(); }
}

// The messages that wait, oldest first, or none.
async function waitingMessages({ count, file, conversationId }) {
  if (!(count > 0)) return [];
  try { return (await readHistory(file, conversationId)).slice(-count); } catch { return []; }
}

// The newest messages of a conversation, oldest first. The count of the status line can be a moment behind what the box holds.
const RECENT = 30;
async function recentMessages({ file, conversationId }) {
  try { return (await readHistory(file, conversationId)).slice(-RECENT); } catch { return []; }
}

const letters = (text) => String(text || '').replace(/\s+/g, '');
const wordsOf = (messages) => messages.map((message) => message.text);
// Which of the newest messages the box holds, whole: as many as the status line counts, or another number that fits to the
// letter. A long paste stands there as "[Pasted text #1 1336 chars]": its size is evidence for the counted ones only.
function heldOf(now, { match, recent, count }) {
  const sizes = [...new Set([count, ...recent.map((_message, i) => i + 1)])].filter((size) => size > 0 && size <= recent.length);
  for (const size of sizes) {
    const texts = wordsOf(recent.slice(-size));
    if (match(now.screen, texts.join('\n')).state === 'exact') return texts;
  }
  const counted = count > 0 && count <= recent.length ? wordsOf(recent.slice(-count)) : null;
  if (!counted) return null;
  const all = counted.join('\n');
  // agy counts up to 1% more characters than were sent. Anything further off is another paste.
  const size = [...all].length;
  if (now.paste && match(now.screen, all).state === 'placeholder'
    && (now.paste.chars == null ? now.paste.lines === all.split('\n').length : now.paste.chars >= size - 2 && now.paste.chars <= size * 1.015 + 4)) return counted;
  // A box taller than the window can be drawn from its last rows only.
  const drawn = letters(now.draft);
  return now.state === 'other' && String(now.raw || '').split('\n').length >= TALL_ROWS && letters(all).endsWith(drawn) ? counted : null;
}
const TALL_ROWS = 12;
// Whether these rows of a box stand in `text` from `at` on: letter for letter, except where a row ends.
function standsIn(raw, text, at = 0) {
  for (const row of String(raw || '').split('\n').map((line) => line.trim()).filter(Boolean)) {
    while (/\s/.test(text[at] || '')) at += 1;
    if (!text.startsWith(row, at)) return false;
    at += row.length;
  }
  return true;
}
// The box as it stood when the words came back, and nothing else: another text can be one of the newest messages too.
// Compared as it is drawn: a space can be all the difference, or a picture over it.
const sameBox = (seen) => (now) => now.state === seen.state && now.drawn === seen.drawn && now.attached === seen.attached;
const refuse = (reason) => ({ ok: false, texts: [], images: [], reason });
const STILL_THERE = 'The words are also still in Gemini\'s own box. Clear it in the >_ terminal before you send again';

// look(): { state, draft, raw, screen } off the visible screen, and match(screen, text): session-send's geminiBoxMatch.
// waiting(): { count, recent }. The caller holds the pane's locks. The words are in hand before the box is touched, and it is
// cleared only while it shows exactly them, or what is left of them: one copy, never two and never none.
async function takeBackFromGemini({ look, match, waiting, press, sleep, senderOf }) {
  const first = await look();
  const held = await waiting();
  // The count can be a moment behind the rows on the screen, and one of those can be from another session.
  held.count = held.count && Math.max(held.count, waitingRows(first.screen));
  const messages = wordsOf(held.recent.slice(-held.count || held.recent.length));
  if (!held.count || !messages.length) return refuse('Gemini has no message waiting, so there is nothing to take back');
  const other = messages.map(senderOf).find(Boolean);
  if (other) return refuse(`A message from ${other} waits in Gemini's queue too, and Gemini can only hand all of them back at once. Nothing was taken back`);
  if (messages.join('\n').length > MAX_CHARS) return refuse('The waiting messages are too long to take back safely. Nothing was pressed. Edit them in the >_ terminal');
  if (first.state === 'noprompt') return refuse('Gemini\'s prompt box is not on screen, or a request waits for an answer. Nothing was pressed');
  if (first.state !== 'empty') return refuse('There is unsent text in Gemini\'s own prompt box (see the >_ terminal). Send or clear it first. Nothing was taken back');
  if (!NOW_ROW_RE.test(first.screen)) return refuse('Gemini\'s screen shows no message waiting, so nothing was pressed. It may have just read it');

  await press(KEYS.up);
  // The first time the box shows them they are in hand, and that box is the one. Should it have been half drawn, nothing is lost:
  // the next look finds another one, and it is not touched.
  let texts = null;
  let whole = null;
  for (let waited = 0; waited < 4000 && !texts; waited += 100) {
    await sleep(100);
    const now = await look();
    if (now.state !== 'empty' && now.state !== 'noprompt') texts = heldOf(now, { match, ...held });
    whole = texts && sameBox(now);
  }
  if (!texts) return refuse('Gemini did not show the messages in its box as they were sent. Look in the >_ terminal: they are in the box there, or still waiting');
  const all = texts.join('\n');
  const peer = texts.map(senderOf).find(Boolean);
  if (peer) {
    await press('\r', whole); // they wait again, in one piece
    return refuse(`A message from ${peer} waited in Gemini's queue too, and Gemini can only hand all of them back at once. All of it was sent again and waits as one message`);
  }
  // From here on the words are in hand: whatever happens to the box, they go back to the person.
  try {
    let left = all.length + 2 * texts.length;
    let now = await look();
    // Only what Harbor saw come back is deleted: somebody may be typing there by now.
    // Backspace takes from the end, so what is left is a beginning of it. A box taller than the window shows its last rows only.
    const rest = (box) => {
      if (box.state === 'noprompt' || box.state === 'empty') return false;
      if (box.attached) return false;
      if (standsIn(box.drawn, all)) return true;
      const rows = String(box.drawn || '').split('\n');
      const first = rows.find((row) => row.trim())?.trim();
      for (let at = rows.length >= TALL_ROWS ? all.indexOf(first) : -1; at >= 0; at = all.indexOf(first, at + 1)) if (standsIn(box.drawn, all, at)) return true;
      return false;
    };
    let mine = whole;
    while (left > 0 && now.state !== 'empty' && mine(now)) {
      const before = letters(now.draft);
      const some = Math.min(left, 400);
      await press(KEYS.backspace.repeat(some), mine);
      if (!now.paste) mine = rest;
      left -= some;
      for (let waited = 0; waited < 1500 && now.state !== 'empty'; waited += 100) { await sleep(100); now = await look(); if (letters(now.draft) !== before && waited >= 200) break; }
      // Nothing went, or something else stands there: not ours to delete.
      if (now.state !== 'empty' && !now.paste && letters(now.draft) === before) break;
    }
    return { ok: true, texts, images: [], reason: now.state === 'empty' ? '' : STILL_THERE };
  } catch (error) { return { ok: true, texts, images: [], reason: `${STILL_THERE} (${error.message})` }; }
}

async function sendGeminiNow({ look, press, sleep }) {
  const before = await look();
  if (before.state === 'noprompt') return { ok: false, reason: 'Gemini\'s prompt box is not on screen, or a request waits for an answer. Nothing was pressed' };
  if (!NOW_ROW_RE.test(before.screen)) return { ok: false, reason: 'Harbor sees no queued message on Gemini\'s screen, so there was nothing to send now' };
  if (before.state !== 'empty') return { ok: false, reason: 'There is unsent text in Gemini\'s own prompt box (see the >_ terminal). Nothing was pressed' };
  await press(KEYS.now);
  for (let waited = 0; waited < 4000; waited += 250) {
    await sleep(250);
    const now = await look();
    if (now.state !== 'noprompt' && !NOW_ROW_RE.test(now.screen)) return { ok: true };
  }
  return { ok: false, reason: 'Gemini still shows the message as waiting. The Stop button ends its current step, and it reads the queue right after' };
}

// After Stop: what waited stands in the box, one line under the other, and goes in from there. The box was empty before the
// Escape, so what stands in it now came out of the queue; it is sent when it is the newest messages, whole. `null` means that
// nothing waited after all, a reason that something did and was not sent.
async function submitStopped({ look, match, waiting, press, sleep }, count) {
  const unsent = 'What waited stands unsent in Gemini\'s own box. Open the >_ terminal and press Enter there, or clear it';
  const { recent } = await waiting();
  let seen = null;
  let others = 0;
  for (let waited = 0; waited < 4000; waited += 100) {
    const now = await look();
    if (now.state !== 'empty' && now.state !== 'noprompt') {
      seen = now;
      const whole = sameBox(now);
      // What came out of the queue is the first thing that stands there. Another text after it is somebody's own.
      if (!heldOf(now, { match, recent, count })) { others += 1; if (now.paste && others > 2) return unsent; } else {
        await press('\r', whole);
        for (let after = 0; after < 3000; after += 100) { await sleep(100); if ((await look()).state === 'empty') return null; }
        return unsent;
      }
    } else if (now.state === 'empty' && !count && waited >= 1000) return null;
    await sleep(100);
  }
  return seen ? unsent : count ? 'Gemini did not show what waited after the stop. Look in the >_ terminal before you send it again' : null;
}

module.exports = { waitingRows, submitStopped, recentMessages, waitingMessages, takeBackFromGemini, sendGeminiNow };
