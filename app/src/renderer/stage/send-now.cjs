'use strict';

// How many messages the command bar offers to "Send now": the ones a person or
// another session wrote that wait in CLAUDE's or GEMINI's own queue (`header.queue`:
// the transcript parser's mirror of the queue-operation records, or
// main/providers/gemini-queue.js), not Harbor's send
// queue and not background results. Offered only mid-turn on a pane Harbor
// drives: at idle Claude empties its queue itself, so a count there is a lagging
// tail, and a read-only or externally controlled pane takes no keys. Hidden
// while Harbor's own send is still typing or holds a queued item, because the
// chord landing mid-type would mix a half draft into the composer.
function sendNowCount({ header, provider, drivable, pending, queuedItem } = {}) {
  if (!drivable || !header?.working) return 0;
  if (!['claude', 'gemini'].includes(provider || 'claude')) return 0;
  if (pending || queuedItem) return 0;
  const from = header.queue?.from || {};
  return (Number(from.you) || 0) + (Number(from.peer) || 0);
}

module.exports = { sendNowCount };
