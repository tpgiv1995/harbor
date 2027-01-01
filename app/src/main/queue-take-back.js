'use strict';

// TAKE BACK: MAKE CLAUDE HAND ITS WAITING MESSAGES BACK (2026-12-25).
//
// Measured on CLI 2.1.321 and 2.1.358 in a hidden pty:
// - one Up on an empty prompt box moves EVERY message a person typed out of the
//   queue into the box, joined by newlines, and writes a `popAll` record with
//   each one's exact words;
// - a draft already in the box ends up under them;
// - another session's inbox message and background results stay queued;
// - a picture comes back only as its "[Image #N]" chip. Harbor sent that file, so it
//   still knows it (sentPictures) and puts it back beside the words (2026-12-26);
// - with nothing to take, Up recalls history ("History 1/1" on the top edge);
// - backspaces empty the box (about 1.5 ms a character) and send nothing.
//
// The one rule: the box is cleared only after the words are in hand from the
// transcript. Anything uncertain leaves them in Claude's box and says so, which
// is one copy, never two and never none. A lost message is worse than a button
// that refuses.

const fs = require('node:fs/promises');
const { TranscriptParser } = require('./providers/transcript.js');
const { noteQueuePop } = require('./providers/queue-pop.js');
const { dropSentFrom } = require('../shared/sent-from.cjs');

const UP = '\x1b[A';
const DOWN = '\x1b[B';
const BACKSPACE = '\x7f';
// A queued message waits seconds to minutes, so it is near the end of the file.
const TAIL_BYTES = 16 * 1024 * 1024;
const MAX_CHARS = 20_000;
const APPEAR_MS = 6000;
const STEP_MS = 150;

const WANTED_RE = /"queue-operation"|"queued_command"|"promptSource":\s*"typed"|"name":\s*"harbor-input"/;
// The row under a queued message (send-now.js holds the same words). Unlike the
// hint in the box, which stops showing after a few uses, this one stays.
const SEND_NOW_ROW_RE = /^\s*(?:⎿\s*)?(?:Queued · )?(?:ctrl\+x ctrl\+s|ctrl\+enter|click) to send now\s*$/i;
const EDIT_HINT_RE = /^Press up to edit queued messages(?:, Enter to send them (?:immediately|now))?$/;
const SELECT_HINT_RE = /^Press up to select a queued message/;
const HISTORY_RE = /\bHistory \d+\/\d+/;
const CHIP_RE = /\[Image #\d+\]/;
const CHIPS_RE = /\[Image #\d+\]\s*/g;
const chipsIn = (text) => (String(text).match(CHIPS_RE) || []).length;
const TYPED_FROM_RE = /^\[from: ([^\]]+)\]/;
const PASTE_HOLDER_RE = /\[Pasted text #\d+(?: \+\d+ lines)?\]/g;

// Whole lines from `from` on (or the last TAIL_BYTES). `end` is where the next
// read starts: after the last whole line.
async function readQueueRecords(file, from = null) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const start = from ?? Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.alloc(Math.max(0, size - start));
    if (buffer.length) await handle.read(buffer, 0, buffer.length, start);
    const last = buffer.lastIndexOf(10);
    if (last < 0) return { records: [], end: start };
    const lines = buffer.subarray(0, last).toString('utf8').split('\n');
    if (from == null && start > 0) lines.shift();
    const records = [];
    for (const line of lines) {
      if (!WANTED_RE.test(line)) continue;
      try { records.push(JSON.parse(line)); } catch { /* a torn line says nothing */ }
    }
    return { records, end: start + last + 1 };
  } finally {
    await handle.close();
  }
}

// What still waits in Claude's queue, by the same rules the window counts with.
function waitingQueue(records) {
  const parser = new TranscriptParser('claude');
  for (const record of records) {
    if (!noteQueuePop(parser, record)) parser.applyLine(record);
  }
  return parser.queuePending.filter((item) => item.from !== 'task').map((item) => {
    const inbox = item.key.startsWith('<cross-session-message');
    return {
      key: item.key,
      mine: !inbox, // what Up would hand back
      from: inbox ? item.block?.peerFrom || null : TYPED_FROM_RE.exec(item.key)?.[1]?.trim() || null,
      picture: !inbox && CHIP_RE.test(item.key),
      // Queued without its words (providers/sent-words.js): what Harbor typed.
      unsaid: item.textless ? item.block?.text || '' : null,
    };
  });
}

const boxText = (box) => box.raw.trim();
const boxEmpty = (box) => Boolean(box) && !box.shell && (!boxText(box) || EDIT_HINT_RE.test(boxText(box).replace(/\s+/g, ' ')));
const hasSendNowRow = (box) => box.lines.slice(0, box.top).some((line) => SEND_NOW_ROW_RE.test(line));
const letters = (value) => String(value || '').normalize('NFC').replace(/[^\p{L}\p{N}]/gu, '');
// Is what the box shows what the records say was handed back? The box must END
// as they do: the cursor is at the end, so anything typed meanwhile shows there.
// Its start may be out of view (2.1.321 draws a tall box as its last rows with
// no mark saying so), and a long paste can be drawn as a placeholder.
function boxShows(box, texts) {
  const all = letters(texts.join('\n'));
  const parts = box.raw.split(PASTE_HOLDER_RE);
  if (box.hiddenBelow || parts.length > 1) return parts.every((part) => all.includes(letters(part)));
  return all.endsWith(letters(box.raw));
}
// The paste pair Claude keeps around a long paste, as the window reads it.
const unwrapPaste = (text) => String(text ?? '').replace(/<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content(?: id="\1")?>\n?/g, '$2');
const names = (list) => (list.length === 1
  ? `The message from ${list[0].from || 'another session'} stays in Claude's queue`
  : `${list.length} messages from other sessions stay in Claude's queue`);

// file: the session's transcript. look(): { blocked, box } off the VISIBLE
// screen (box is session-send's composerBox). press(keys): acked input.
// The caller holds the pane's locks.
// pictures(words, count): the files Harbor sent with those words, or null.
async function takeBackFromClaude({ file, look, press, sleep, pictures = () => null }) {
  const refuse = (reason) => ({ ok: false, texts: [], images: [], reason });
  const filesOf = (text) => (CHIP_RE.test(text) ? pictures(text, chipsIn(text)) : []);
  if (!file) return refuse('Harbor cannot find this session\'s record, so nothing was pressed');
  let before;
  try { before = await readQueueRecords(file); } catch { return refuse('Harbor cannot read this session\'s record, so nothing was pressed'); }
  const waiting = waitingQueue(before.records);
  const mine = waiting.filter((item) => item.mine);
  const others = waiting.filter((item) => !item.mine);
  if (!mine.length) {
    return refuse(others.length
      ? 'Only messages from other sessions wait in Claude\'s queue. They stay where they are'
      : 'Claude has no message of yours waiting, so there is nothing to take back');
  }
  const tagged = mine.find((item) => item.from);
  if (tagged) return refuse(`A message from ${tagged.from} waits in Claude's queue too, and Claude can only hand all of them back at once. Nothing was taken back`);
  if (mine.some((item) => item.picture && !filesOf(item.key))) return refuse('Harbor does not have the file of a waiting picture: it was added on the phone, in the terminal or before Harbor last started. Nothing was taken back');
  if (mine.reduce((n, item) => n + item.key.length, 0) > MAX_CHARS) return refuse('The waiting messages are too long to take back safely. Nothing was pressed. Edit them in the >_ terminal');

  const first = await look();
  if (first.blocked) return refuse('Claude is asking something on its screen. Answer it first, then take the message back');
  if (!first.box) return refuse('Harbor cannot see Claude\'s prompt box, so nothing was pressed. Check the >_ terminal');
  const shown = boxText(first.box).replace(/\s+/g, ' ');
  if (SELECT_HINT_RE.test(shown)) return refuse('This version of Claude hands back one message at a time. Take it back in the >_ terminal');
  if (!boxEmpty(first.box)) return refuse('There is unsent text in Claude\'s own prompt box (see the >_ terminal). Send or clear it first. Nothing was taken back');
  if (!EDIT_HINT_RE.test(shown) && !hasSendNowRow(first.box)) return refuse('Claude\'s screen shows no message waiting, so nothing was pressed. It may have just read it');

  // Claude can hand such a message back without its words too. They are used only
  // if the box then shows exactly them (boxShows), like any others.
  const unsaid = mine.filter((item) => item.unsaid !== null).map((item) => item.unsaid);
  const handedBack = (records) => {
    let n = 0;
    return records.map((r) => (typeof r.content === 'string' ? r.content : unsaid[n++] ?? ''));
  };
  const uncertain = 'Harbor pressed Up but cannot confirm what came back, so it cleared nothing. Look at the >_ terminal before you send anything';
  let popped = [];
  let read = 0; // messages of mine Claude took while this ran
  let box = null;
  try {
    await press(UP);
    for (let waited = 0; waited < APPEAR_MS; waited += STEP_MS) {
      await sleep(STEP_MS);
      const { records } = await readQueueRecords(file, before.end);
      popped = handedBack(records.filter((r) => r.type === 'queue-operation' && (r.operation === 'popAll' || r.operation === 'popOne')));
      read = records.filter((r) => r.type === 'queue-operation' && (r.operation === 'remove' || r.operation === 'dequeue')
        && (!r.content || mine.some((item) => item.key === String(r.content).replace(/\s+/g, ' ').trim()))).length;
      box = (await look()).box;
      if (!box) continue;
      if (popped.length && !boxEmpty(box) && popped.length + read >= mine.length && boxShows(box, popped)) break;
      if (!popped.length && HISTORY_RE.test(box.lines[box.top])) break;
    }
    if (!popped.length) {
      if (box && HISTORY_RE.test(box.lines[box.top])) {
        await press(DOWN);
        await sleep(STEP_MS * 3);
        return refuse(boxEmpty((await look()).box)
          ? 'Claude had just read the message, so there was nothing to take back'
          : 'Claude had just read the message. Its prompt box now shows an older one: clear it in the >_ terminal');
      }
      return refuse(boxEmpty(box) ? 'Claude did not hand anything back. It may have just read the message' : uncertain);
    }
  } catch {
    // The pane can disappear after the transcript confirmed the pop.
    // Return the recorded words without sending any more keys.
    if (!popped.length) return refuse(uncertain);
    box = null;
  }
  // A box that holds something else too (a picture, or somebody typing in the
  // terminal) is left exactly as it is: it holds the one copy.
  if (box && !boxEmpty(box) && (popped.some((text) => !filesOf(text)) || !boxShows(box, popped))) {
    return refuse('Claude\'s own prompt box now holds your waiting messages, but Harbor cannot read it for certain, so it left them there. Open the >_ terminal and press Enter to send them again');
  }
  const texts = popped.map((text) => `${box?.shell ? '!' : ''}${dropSentFrom(unwrapPaste(text).replace(CHIPS_RE, ''))}`);
  const images = popped.flatMap((text) => filesOf(text) || []);
  // They left the queue, so the words come back even when the box cannot be
  // seen (a question opened over it): a copy too many beats none, and Harbor
  // never types behind text that is already in Claude's box.
  if (!box) return { ok: false, texts, images, reason: 'Your words are in the message box here. Claude\'s own box cannot be seen and may still hold them: check the >_ terminal before you send' };

  // The words are in hand. Now empty Claude's box, so nothing can go twice.
  let after = box;
  try {
    for (let round = 0; round < 2 && !boxEmpty(after); round += 1) {
      const length = [...popped.join('\n')].length + 24;
      await press(BACKSPACE.repeat(length));
      // The program works through a long run of keys at its own pace.
      for (let waited = 0; waited < Math.max(APPEAR_MS, length * 4); waited += STEP_MS) {
        await sleep(STEP_MS);
        after = (await look()).box;
        if (boxEmpty(after)) break;
      }
    }
  } catch { after = null; }
  if (!boxEmpty(after)) {
    return { ok: false, texts, images, reason: 'Your words are in the message box here, but Claude\'s own box still holds part of them. Clear it in the >_ terminal before you send' };
  }
  const notes = [];
  if (read) notes.push(`Claude had already read ${read === 1 ? 'one of them' : `${read} of them`}`);
  const left = mine.length - popped.length - read;
  if (left > 0) notes.push(`${left === 1 ? 'One message still waits' : `${left} messages still wait`} in Claude's queue`);
  if (others.length) notes.push(names(others));
  return { ok: true, texts, images, reason: notes.length ? notes.join('. ') : null };
}

// The pictures sent to each session, by the words they went with. In memory: a message waits
// seconds to minutes. The same words with other pictures is no answer.
function createSentPictures({ exists = require('node:fs').existsSync, keep = 20 } = {}) {
  const sent = new Map();
  const wordsOf = (text) => letters(unwrapPaste(text).replace(CHIPS_RE, ''));
  return {
    note(sessionId, text, paths) {
      sent.set(sessionId, [...(sent.get(sessionId) || []), { words: wordsOf(text), paths: [...paths] }].slice(-keep));
    },
    find(sessionId, text, count) {
      const found = (sent.get(sessionId) || []).filter((one) => one.words === wordsOf(text) && one.paths.length === count);
      const same = found.length && found.every((one) => one.paths.join('\n') === found[0].paths.join('\n'));
      return same && found[0].paths.every((file) => exists(file)) ? found[0].paths : null;
    },
  };
}

module.exports = { createSentPictures, takeBackFromClaude, readQueueRecords, waitingQueue, boxShows };
