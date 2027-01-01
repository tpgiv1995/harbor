'use strict';

// A MESSAGE SAYS WHEN IT WAS WRITTEN ON A PHONE (2026-12-30), so an agent knows whether the person can look at a
// file, a page or a window right now. The mark is the end of the message itself: Claude runs no prompt hook for a
// message it takes in the middle of its work, and the other CLIs have no such hook, so nothing beside the words
// arrives every time. Harbor writes it where the phone sends and takes it off wherever it shows a person's words.
// No mark means a computer.
// Remove only the separator Harbor added. Whitespace before it is the draft.
const MARK_RE = /(?:^|\n\n| )\[sent from (?:phone|tablet)\]\s*$/;

// An iPad calls itself a Mac; a Mac has no touch screen.
function deviceOf({ userAgent = '', maxTouchPoints = 0 } = {}) {
  if (/iPhone|iPod|Android.*Mobile/i.test(userAgent)) return 'phone';
  if (/iPad|Android/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1)) return 'tablet';
  return '';
}

function markSentFrom(text, device) {
  const words = String(text ?? '');
  // What follows a command is its argument.
  if (!device || /^\s*[/!#]/.test(words)) return words;
  const mark = `[sent from ${device}]`;
  if (!words) return mark;
  // On a line of its own under several lines, so it never joins a list or closes a code block.
  return `${words}${words.includes('\n') ? '\n\n' : ' '}${mark}`;
}

const dropSentFrom = (text) => String(text ?? '').replace(MARK_RE, '');

module.exports = { deviceOf, dropSentFrom, markSentFrom };
