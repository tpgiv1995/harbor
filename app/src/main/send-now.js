'use strict';

// Claude Code's "send now" chord: Ctrl+X then Ctrl+S (keybinding chat:sendNow).
// A message typed while a turn is running sits in Claude's own queue until the
// next step, and the CLI draws `ctrl+x ctrl+s to send now` under it
// (test/fixtures/composer-enter/queued-*.txt). The chord hands it over at once,
// and a command that is running carries on in the background (measured on
// 2.1.321: a message queued behind a 45 s command was answered in 5 s). It is a
// key chord, not text, so it goes in as two writes with a gap, the way a person
// presses it.
const CHORD_GAP_MS = 120;
// Both keys the CLI binds by default, and the words it draws where the row is
// clickable. A person who bound something else gets no button press from Harbor:
// the row then names a chord Harbor does not know. 2.1.326 reworded the row to
// `⎿  Queued · ctrl+x ctrl+s to send now` (test/fixtures/cli-2.1.358/queued-*.txt).
const SEND_NOW_HINT = /^\s*(?:⎿\s*)?(?:Queued · )?(?:ctrl\+x ctrl\+s|ctrl\+enter|click) to send now\s*$/i;
// The hint is drawn right under the queued message, which starts with the prompt
// mark and can wrap. Where that sits depends on the CLI's screen: just above the
// prompt box in 2.1.280, up under the conversation with blank rows between in
// 2.1.321's full screen. So the queued message above it is what proves the row,
// not its distance from the box; a reply that quotes the words has none.
const QUEUED_ROW = /^\s*❯\s*\S/;
const QUEUED_ROWS_MAX = 12;

// `box` is session-send's composerBox of the VISIBLE screen.
function showsSendNowHint(box) {
  if (!box) return false;
  for (let i = box.top - 1; i >= 0; i -= 1) {
    if (!SEND_NOW_HINT.test(box.lines[i])) continue;
    for (let j = i - 1; j >= Math.max(0, i - QUEUED_ROWS_MAX) && box.lines[j].trim(); j -= 1) {
      if (QUEUED_ROW.test(box.lines[j])) return true;
    }
  }
  return false;
}

// `typeKey` writes one key and throws when it was refused, so the second key is
// never written after a refused first one: a bare Ctrl+S is a different binding.
async function sendNowChord(typeKey, sleep) {
  await typeKey('\x18');
  await sleep(CHORD_GAP_MS);
  await typeKey('\x13');
}

module.exports = { sendNowChord, showsSendNowHint, CHORD_GAP_MS };
