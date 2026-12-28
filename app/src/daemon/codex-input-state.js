'use strict';

// These are the CLI's key legends, anchored to the current footer. Older
// prompts and answered notices can both remain visible above the composer.
const provider = /(?:^|\s)n\s+start\s+fresh\s*·\s*(?:\S+\s+command\s+center\s*·\s*)?esc\s+other\s+chats\s*$/u;
// The key beside Esc is the person's own to choose, here and in the recovery notice.
const writer = /(?:^|\s)r\s+retry\s+f\s+fork\s+(?:(?:\S+\/)?esc\s+command\s+center\s+)?(?:esc\/)?(?:ctrl\+c|⌃c)\/q\s+exit(?:\s+\S+\s+transcript)?\s*$/u;
const recovery = /(?:^|\s)(?:u\s+unarchive|r\s+retry)\s+(?:\S+\/)?esc\s+command\s+center\s+(?:ctrl\+c|⌃c)\/q\s+exit(?:\s+\S+\s+transcript)?\s*$/u;
const leader = /(?:^|\n)\s*(?:ctrl\+x|⌃x)\s+Esc cancel\s*\n[^\n]*·[^\n]*\s*$/iu;
// A very narrow pane cuts both words off: "ente…" over "⌃]…".
const question = /(?:^|\n)(?:\s*\S+\s+submit\s+\S+\s+skip(?:\s+(?:\S+\s+main prompt|option \d+\/\d+|\S+\s+(?:(?:prev|next) question|queued messages)))*|[ \t]*\S{2,8}…[ \t]*\n[ \t]*(?:⌃|ct)\S{0,6}…)\s*$/iu;
// At the minimum height the question view can show only its selected row, and for a few
// seconds a reason the answer was not taken stands where its keys were.
const clippedChoice = /(?:^|\n)[ \t]+(?:›[ \t]+\d+\.[ \t]+[^\n]+|Scroll to read the entire option|Answer too long; shorten it before sending)\s*$/u;
// A question folded away: a count, and the key that opens it, directly above the last
// message box. It has no time limit unless it shows one, so it can outlive the turn.
const foldedQuestion = /(?:^|\n) {2}\? \d+ questions?(?: · [^\n]*)?[ \t]*\n(?: {4}\S[^\n]* to answer[ \t]*\n)?(?:[ \t─━]*\n)*[›»](?![\s\S]*\n[›»])/u;
// The launch arguments stay with a pane across CLI updates. Use the pin
// introduced for 0.178 so existing panes keep their original reader.
const hideTrials = 'tui.show_tooltips=false';
const hasTrialPin = argv => Array.isArray(argv) && argv.some((arg, i) => arg === hideTrials && argv[i - 1] === '-c');
const folder = /(?:^|\n)[ \t]*(?:› )?1\. (?:Trust and continue|Open restricted|Open existing task)\s+(?:› )?2\. (?:Back to Agent Command Center|Keep current directory|Quit)\s+enter continue(?: and create sandbox)?\s*·\s*esc (?:back|cancel|quit)(?:\s*·\s*(?:ctrl\+c|⌃c) quit)?\s*$/iu;
// A catalog refresh can introduce a migration unknown at launch. Both
// Enter and Esc accept the highlighted choice, so leave it to the user.
const migration = /(?:^|\n)[ \t]*enter\/esc (?:confirm|continue)\s*·\s*(?:ctrl\+c|⌃c) quit\s*$/iu;
// Codex's question before it reopens an archived chat (0.177 on). Its own words
// are the anchor, so it is read in any Codex pane, whatever that pane was
// launched with.
const archived = /(?:^|\n)[ \t]*This conversation is archived\s+[0-9a-f-]{36}\s+(?:› )?1\. Unarchive and \w+\s+(?:› )?2\. Cancel\s+enter continue\s*·\s*esc cancel\s*$/iu;
const startupChoice = screen => folder.test(screen) || migration.test(screen);
// The footer of a dialog that stands where the message box would be, or null. It is
// the last thing on screen (up to three lines on a narrow pane), where a message box
// always draws its status line or key hints, so a reply that quotes one is not it.
const FOOTERS = [
  ['confirm', /^Press \S+ to confirm or \S+ to (?:cancel|go back)(?: or \S+ to open thread)?$/i],
  ['question', /^(?:option \d+\/\d+ \| )?(?:\S+ to add notes \| |\S+ or \S+ to clear notes \| )?\S+(?: \S+)? to submit (?:answer|all)(?: \| .+)?$/i],
  ['form', /^(?:\S+ ){1,2}to submit(?: \| (?:\S+ ){1,2}to \w+)* \| (?:\S+ ){1,2}to cancel$/i],
  ['start', /^(?:Press )?enter (?:to )?continue\b.*$/i],
  // Any other page Codex puts up, one the person opened included: a list of keys that
  // names Enter and a way out. The Agent Command Center is a place, not a question.
  ['picker', /^(?!\? help\b)(?=(?:.* [·|] )?(?:⌃\S+ )?(?:\w+\/)?enter(?:\/\w+)? \w)(?=(?:.* [·|] )?(?:\w+\/)?esc(?:\/\w+)? \w).+$/i],
  ['picker', /^(?:Press \S+ to .+ or (?:esc|q) to .+|(?:Press )?esc (?:to )?(?:close|back|cancel(?: this request)?|go back))$/i],
];
function lastFooter(screen) {
  const lines = String(screen || '').split('\n').map(line => line.trimEnd());
  while (lines.length && !lines.at(-1)) lines.pop();
  for (let size = 1; size <= 3 && lines[lines.length - size]; size += 1) {
    // A narrow pane breaks the line between two keys or inside a sentence.
    const last = lines.slice(-size).map(line => line.trim());
    const texts = [last.join(' | ').replace(/\|\s*\|/g, '|'), last.join(' ')];
    const kind = FOOTERS.find(([, re]) => texts.some(text => re.test(text)))?.[0];
    if (kind) return { kind, lines, at: lines.length - size };
  }
  return null;
}
// What stands under the message box, or the whole text when no box is drawn: a
// dialog quoted in the conversation above the box is not one that waits.
function belowBox(text) {
  const lines = String(text || '').split('\n');
  const box = lines.findLastIndex(line => /^[›»](?!\s*\d+\.\s)/u.test(line));
  return box < 0 ? text : lines.slice(box + 1).join('\n');
}
module.exports = { foldedQuestion, lastFooter, belowBox, provider, writer, recovery, leader, question, clippedChoice, hideTrials, hasTrialPin, startupChoice, archived };
