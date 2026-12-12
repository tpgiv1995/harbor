'use strict';

// These are the CLI's key legends, anchored to the current footer. Older
// prompts and answered notices can both remain visible above the composer.
const provider = /(?:^|\s)n\s+start\s+fresh\s*·\s*(?:\S+\s+command\s+center\s*·\s*)?esc\s+other\s+chats\s*$/u;
const writer = /(?:^|\s)r\s+retry\s+f\s+fork\s+(?:(?:←\/)?esc\s+command\s+center\s+)?(?:esc\/)?(?:ctrl\+c|⌃c)\/q\s+exit(?:\s+\S+\s+transcript)?\s*$/u;
const recovery = /(?:^|\s)(?:u\s+unarchive|r\s+retry)\s+(?:←\/)?esc\s+command\s+center\s+(?:ctrl\+c|⌃c)\/q\s+exit(?:\s+\S+\s+transcript)?\s*$/u;
const leader = /(?:^|\n)\s*(?:ctrl\+x|⌃x)\s+Esc cancel\s*\n[^\n]*·[^\n]*\s*$/iu;
const question = /(?:^|\n)\s*\S+\s+submit\s+\S+\s+skip(?:\s+(?:\S+\s+main prompt|option \d+\/\d+|\S+\s+(?:prev|next) question))*\s*$/iu;
// At the minimum height the question view can show only its selected row.
const clippedChoice = /(?:^|\n)[ \t]+›[ \t]+\d+\.[ \t]+[^\n]+\s*$/u;
module.exports = { provider, writer, recovery, leader, question, clippedChoice };
