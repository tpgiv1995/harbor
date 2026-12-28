'use strict';

const { firstThought } = require('./step-rows.cjs');

// The line harbor-msg adds for the agent that answers; a person has no use for it.
const REPLY_LINE = /\n*\(To reply: node [^\n]*harbor-msg send [^\n]*\)\s*$/;

const ADDRESS = /^(?:\([^)]*\)\s*)?to\s+[\w-]+(?:\s+\([^)]*\))?(?:,[^.!?]*)?[.:]?$/i;

// { lead, body, more }: one plain line, the whole message, and whether the line leaves
// anything out.
function parts(text, from = '') {
  const body = String(text || '').replace(REPLY_LINE, '').trim();
  const plain = body.replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '');
  const said = firstThought(body, 180);
  // The name stands beside the line, so a message that opens with it does not say it twice.
  const named = (line) => (from && line.startsWith(from) ? line.slice(from.length).replace(/^[\s,:]+/, '') || line : line);
  let lead = named(said);
  // "ceo to lead, three lines." only says who writes to whom: the next line is the first with news.
  if (ADDRESS.test(lead)) {
    const at = plain.indexOf(said);
    const rest = at < 0 ? '' : plain.slice(at + said.length).trim();
    if (rest) lead = named(firstThought(rest, 180));
  }
  return { lead, body, more: said !== plain };
}

module.exports = { parts };
