'use strict';

// Claude labels the sender of a mod submission even for the user's own
// words. Only the dedicated input mod with the engine's asUser stamp counts.
const fromHarbor = origin => origin?.kind === 'plugin' && origin.name === 'harbor-input' && origin.asUser === true;

// Use provider records, never displayed role alone. Tool replies are user
// records too. For old logs without promptSource, the parser removes system
// reminders, local stdout, compaction and task notifications.
function candidate(provider, row) {
  if (!row || row.isMeta || row.isSidechain || row.isCompactSummary) return false;
  if (provider === 'codex') return row.type === 'event_msg' && (row.payload?.type === 'user_message'
    || (row.payload?.type === 'item_completed' && row.payload?.item?.type === 'UserMessage'));
  if (provider === 'cursor') return row.role === 'user';
  if (provider === 'gemini') return row.type === 'USER_INPUT';
  if (provider !== 'claude') return false;
  if (!fromHarbor(row.origin)) {
    if (row.promptSource && row.promptSource !== 'typed') return false;
    if (row.origin?.kind && row.origin.kind !== 'human') return false;
  }
  if (row.type === 'queue-operation') return true;
  if (row.type === 'attachment') return row.attachment?.type === 'queued_command'
    && (!row.attachment.origin || row.attachment.origin.kind === 'human' || fromHarbor(row.attachment.origin));
  if (row.type !== 'user') return false;
  const content = row.message?.content;
  return typeof content === 'string' || (Array.isArray(content)
    && content.some(p => p?.type === 'image' || p?.type === 'text') && !content.some(p => p?.type === 'tool_result'));
}

// The words of another session's message in the record Claude writes when it reads it: one that opened a turn, or one
// that came in between two steps.
function peerReading(row) {
  const attached = row?.type === 'attachment' && row.attachment?.type === 'queued_command';
  const origin = attached ? row.attachment.origin : row?.type === 'user' && row.isMeta ? row.origin : null;
  if (origin?.kind !== 'peer' || row.isSidechain) return null;
  const words = attached ? row.attachment.prompt : row.message?.content;
  const text = typeof words === 'string' ? words : Array.isArray(words) ? words.filter((part) => part?.type === 'text').map((part) => part.text || '').join('\n') : '';
  return /<cross-session-message[\s>][\s\S]*<\/cross-session-message>/.exec(text)?.[0] || null;
}

function personal(block) {
  return block.kind === 'user' && !block.peer && !(block.command && block.text === 'Interrupted')
    && !/^(?:\[from: |<cross-session-message\b|<task-notification\b|<system-reminder\b|\[SYSTEM NOTIFICATION|<environment_context>|# AGENTS\.md instructions for )/i.test(block.text?.trim());
}

// The parser reconciles queued pictures and dequeued prompts in place.
// Remember the source of a picture separately when it arrived later.
function indexer(parser, release) {
  const rows = [], byBlock = new Map();
  function accept(obj, start, end) {
    if (!candidate(parser.provider, obj)) return;
    const seq = parser.seq;
    const changed = parser.applyAt(obj, start, end, true);
    for (const key of changed) {
      const prior = byBlock.get(key);
      if (!prior) continue;
      const block = parser.blocks.find(b => b.key === key);
      if (block && obj.type === 'user' && fromHarbor(obj.origin)) {
        Object.assign(prior, { start, end, excerpt: block.text.slice(0, 240) });
      }
      if (block?.images?.length) {
        prior.picture = { start, end };
        block.images.forEach(release);
      }
    }
    const added = parser.seq - seq;
    if (!added) return;
    for (const block of parser.blocks.slice(-added)) {
      block.images?.forEach(release);
      if (!personal(block)) continue;
      const row = { start, end, ts: block.ts, excerpt: block.text.slice(0, 240), picture: null };
      rows.push(row);
      byBlock.set(block.key, row);
    }
  }
  return { rows, accept };
}
module.exports = { candidate, personal, peerReading, indexer, fromHarbor };
