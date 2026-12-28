'use strict';

// A MESSAGE TAKEN BACK OUT OF CLAUDE'S QUEUE (measured 2026-12-25 on CLI
// 2.1.321 and 2.1.358). Up on an empty prompt box hands every message a person
// typed back into the box and writes one `popAll` queue record for each (a
// newer selection mode writes `popOne`). Other sessions' inbox messages and
// background results stay queued. Without this the window showed a taken-back
// message as waiting for ever.

const flat = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
// What Up can take: typed by a person or typed into the pane, never a
// background result or an inbox message.
const editable = (item) => item.from !== 'task' && !item.key.startsWith('<cross-session-message');

// True when the record was one of these (the caller then has nothing more to do).
function noteQueuePop(parser, record, changed = []) {
  if (record?.type !== 'queue-operation' || (record.operation !== 'popAll' && record.operation !== 'popOne')) return false;
  const key = flat(record.content);
  let index = parser.queuePending.findIndex((item) => editable(item) && item.key === key);
  if (index < 0) index = parser.queuePending.findIndex(editable);
  if (index < 0) return true;
  const [entry] = parser.queuePending.splice(index, 1);
  parser.recentDequeues = parser.recentDequeues.filter((item) => item.entry !== entry);
  if (entry.block) {
    entry.block.queueState = 'taken-back';
    if (parser.blocks.includes(entry.block) && !changed.includes(entry.block.key)) changed.push(entry.block.key);
    for (const [name, block] of parser.queuedByText) if (block === entry.block) parser.queuedByText.delete(name);
  }
  parser.noteQueue();
  return true;
}

module.exports = { noteQueuePop };
