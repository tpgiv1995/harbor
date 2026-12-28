'use strict';

// CLAUDE'S SIDE CHAT (2026-12-27, measured on Claude Code 2.1.358). In a window
// of about 110 columns or more `/btw` no longer opens a panel under the
// conversation: it opens a chat of its own in the right half, with its own
// message box, and that box HAS THE KEYBOARD. The conversation's own box is
// still drawn, full width and empty, so a reader that looks only at it types
// into the side chat.
//
//   … conversation          │ ❯ the question                          ✕
//                           │ ● the answer
//                           │─────────────────────
//                           │ ❯ Ask a side question ⏎
//                           │─────────────────────
//                           │   esc to go back · ctrl+x x to close       <- it has the keyboard
//                           │   ctrl+x tab to type here · /btw to hide   <- the conversation has it
//   ──────────────────────────────────────────────
//   ❯ the conversation's own box
//
// While an answer is being written the first form reads "esc to stop". Ctrl+X
// Tab hands the keyboard over and stops nothing; Ctrl+X X closes the chat, and
// works only while the chat has the keyboard. The chat is a built-in add-on,
// and it keeps its questions and answers in the session's transcript, whole and
// as markdown, once an answer is complete:
//   {"type":"system","subtype":"informational","content":"","pluginRow":{
//     "plugin":"cc-plugin-btw","name":"state:kept",
//     "data":{"key":"chat","id":"btw-1","value":[{"question":…,"calls":[],"answer":…}]}}}
// Closing it writes the same record without a value.

const fs = require('node:fs/promises');
const { isPromptEdgeLine } = require('../shared/divider.cjs');

const KEYS = Object.freeze({ chord: '\x18', other: '\t', close: 'x' });
const HINT_RE = /│ {1,8}(?:esc to (go back|stop)|ctrl\+x tab to type here)\b/i;
const CHAT_RULE_RE = /│(─{20,})\s*$/;

// How many columns of the terminal a character takes (as daemon/screen.js draws them).
const NONE_RE = /[\p{M}\u200b-\u200f\u2060\ufe00-\ufe0f]/u;
const TWO_RE = /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;
const cells = (char) => (char < '\u0300' ? 1 : NONE_RE.test(char) ? 0 : TWO_RE.test(char) ? 2 : 1);

// The place of the line between the halves in one row, or -1. The nearest one
// within two columns: a character this table does not know can shift it a little.
function divider(line, column) {
  let at = 0;
  let index = 0;
  let best = -1;
  let off = 3;
  for (const char of line) {
    if (char === '│' && Math.abs(at - column) < off) { best = index; off = Math.abs(at - column); }
    if (at > column + 2) break;
    at += cells(char);
    index += char.length;
  }
  return best;
}

// Where the chat is on a VISIBLE Claude screen, or null. The words alone prove
// nothing (a reply can quote them), so the whole layout has to be there: its box
// between two rules of one length, a line between the halves from the very first
// row down, and the conversation's own box under both, exactly as wide as the two.
function chatPlace(lines) {
  for (let hint = lines.length - 1; hint > 2; hint -= 1) {
    const words = HINT_RE.exec(lines[hint]);
    const width = words && CHAT_RULE_RE.exec(lines[hint - 1])?.[1].length;
    if (!width) continue;
    const under = lines.findIndex((line, i) => i > hint && isPromptEdgeLine(line) && line.trimEnd().length > width + 30);
    if (under < 0) continue;
    const column = lines[under].trimEnd().length - width - 1;
    const rule = (line) => { const cut = divider(line, column); return cut >= 0 && line.slice(cut + 1).trimEnd() === '─'.repeat(width); };
    if (!rule(lines[hint - 1]) || divider(lines[hint], column) !== words.index) continue;
    let box = hint - 2;
    while (box >= 0 && !rule(lines[box])) box -= 1;
    if (box < 0) continue;
    if (divider(lines[0], column) < 0 || lines.slice(0, hint).filter((line) => divider(line, column) >= 0).length < hint * 0.95) continue;
    return { box, under, column, focus: words[1]?.toLowerCase() || null };
  }
  return null;
}

// { keyboard, answering, rows } or null. `rows` is the chat's own text, and
// `answering` is null while the keyboard is elsewhere: its key line does not say.
function sideChat(screen) {
  const lines = String(screen || '').split('\n');
  const at = chatPlace(lines);
  if (!at) return null;
  const rows = lines.slice(0, at.box).map((line) => {
    const cut = divider(line, at.column);
    return (cut < 0 ? '' : line.slice(cut + 1)).replace(/^ /, '').trimEnd();
  });
  return { keyboard: Boolean(at.focus), answering: at.focus ? at.focus === 'stop' : null, rows };
}

// The same screen with the chat's half taken out, for the readers of the conversation's rows.
function withoutSideChat(screen) {
  const lines = String(screen || '').split('\n');
  const at = chatPlace(lines);
  if (!at) return screen;
  return lines.map((line, i) => {
    const cut = i < at.under ? divider(line, at.column) : -1;
    return cut < 0 ? line : line.slice(0, cut).trimEnd();
  }).join('\n');
}

const oneSpaced = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const UNFINISHED_MAX = 64 * 1024 * 1024;

// The answers the chat keeps, read as the transcript grows. `find` names the
// file (a session's first message creates it, and it can be replaced), `since`
// is when the question went in: an older answer to the same words is not this one.
async function keptAnswers(find, since) {
  const place = async () => {
    const file = await Promise.resolve(find()).catch(() => null);
    if (!file) return null;
    try { const { ino, size } = await fs.stat(file, { bigint: true }); return { file, ino, size: Number(size) }; } catch { return null; }
  };
  const started = await place();
  let now = started;
  let position = started?.size || 0;
  let appended = true; // false once what is read may have been there before the question
  let unfinished = Buffer.alloc(0);
  const seen = [];
  // The last bytes read. A file rewritten in place has the same identity and may be longer.
  let last = Buffer.alloc(0);
  const bytesBefore = async (file) => {
    const handle = await fs.open(file, 'r');
    try {
      const bytes = Buffer.alloc(Math.min(256, position));
      await handle.read(bytes, 0, bytes.length, position - bytes.length);
      return bytes;
    } finally { await handle.close(); }
  };
  const remember = async (file) => { try { last = await bytesBefore(file); } catch { last = Buffer.alloc(0); } };
  const stillThere = async (file) => { try { return !last.length || last.equals(await bytesBefore(file)); } catch { return true; } };
  if (started) await remember(started.file);
  const take = (line) => {
    if (!line.includes('"cc-plugin-btw"')) return;
    try {
      const record = JSON.parse(line);
      const row = record.pluginRow;
      if (row?.plugin !== 'cc-plugin-btw' || !Array.isArray(row.data?.value)) return;
      const at = Date.parse(record.timestamp);
      if (Number.isFinite(at) ? at >= since : appended) seen.push(...row.data.value);
    } catch { /* not a record */ }
  };
  return async (question) => {
    const next = await place();
    if (next) {
      if (!now || next.file !== now.file || next.ino !== now.ino || next.size < position || !(await stillThere(next.file))) {
        appended = !started;
        position = 0;
        unfinished = Buffer.alloc(0);
        last = Buffer.alloc(0);
      }
      now = next;
      let handle = null;
      try {
        handle = await fs.open(next.file, 'r');
        while (position < next.size) {
          const chunk = Buffer.alloc(Math.min(4 * 1024 * 1024, next.size - position));
          const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
          if (!bytesRead) break;
          position += bytesRead;
          const bytes = Buffer.concat([unfinished, chunk.subarray(0, bytesRead)]);
          const end = bytes.lastIndexOf(10); // whole lines only: a character can straddle two reads
          unfinished = end < 0 ? bytes : Buffer.from(bytes.subarray(end + 1));
          if (unfinished.length > UNFINISHED_MAX) unfinished = Buffer.alloc(0);
          if (end >= 0) bytes.toString('utf8', 0, end).split('\n').forEach(take);
        }
        await remember(next.file);
      } catch { /* read again at the next look */ } finally { await handle?.close().catch(() => {}); }
    }
    const wanted = oneSpaced(question);
    const mine = seen.filter((entry) => oneSpaced(entry?.question) === wanted).at(-1);
    return typeof mine?.answer === 'string' && mine.answer.trim() ? mine.answer.trim() : null;
  };
}

module.exports = { sideChat, withoutSideChat, keptAnswers, KEYS };
