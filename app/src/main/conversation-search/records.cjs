'use strict';

const { isApiRequestRecordBytes } = require('../providers/claude-request-records.js');
const { rolloutStream } = require('../providers/rollout-reader.js');
const { candidate, peerReading } = require('../providers/own-messages.cjs');
const { wholeMessageBlocks } = require('../providers/transcript.js');

// Choose the provider's conversational records first. In particular a
// Codex response_item is prompt-building material, often a duplicate of
// the event stream with instructions and tool results interspersed.
function speech(provider, obj, wordless = false) {
  if (wordless && provider === 'claude' && peerReading(obj)) return wholeMessageBlocks(provider, obj).filter(b => b.text?.trim());
  if (!obj || obj.isMeta || obj.isSidechain || obj.isCompactSummary) return [];
  const parts = content => Array.isArray(content)
    ? content.filter(p => p?.type === 'text' && typeof p.text === 'string' && p.text) : [];
  if (provider === 'claude') {
    if (obj.type === 'assistant' || obj.type === 'user') {
      if (obj.message?.model === '<synthetic>') return [];
      let content = obj.message?.content;
      const queued = obj.promptSource === 'queued' && obj.origin?.kind === 'human';
      // Check provenance before reducing a record to text. A result
      // with a caption is still tool output, even in the user role.
      if (obj.type === 'user' && ((!candidate(provider, obj) && !queued && obj.promptSource !== 'sdk')
        || (Array.isArray(content) && content.some(part => part?.type === 'tool_result')))) return [];
      if (typeof content !== 'string') {
        content = parts(content);
        if (!content.length) return [];
      } else if (obj.type === 'assistant') content = [{ type: 'text', text: content }];
      obj = { ...obj, message: { role: obj.type, content } };
    } else if (obj.type === 'attachment' && candidate(provider, obj)) {
      const prompt = obj.attachment.prompt;
      if (Array.isArray(prompt) && prompt.some(part => part?.type === 'tool_result')) return [];
      if (Array.isArray(prompt)) obj = { ...obj, attachment: { ...obj.attachment, prompt: parts(prompt) } };
    } else if (obj.type === 'queue-operation' && obj.operation === 'enqueue') {
      // For a native session reply this is the only visible record, unless
      // it waited without its words (`wordless`, above). A human enqueue has
      // a later user or queued_command record instead.
      if (typeof obj.content !== 'string' || !/^\s*<cross-session-message[\s>]/.test(obj.content)) return [];
    } else return [];
  } else if (provider === 'codex') {
    const p = obj.payload;
    if (obj.type !== 'event_msg' || !p) return [];
    if (p.type === 'item_completed') {
      if (!['UserMessage', 'AgentMessage'].includes(p.item?.type)) return [];
    } else if (!['user_message', 'agent_message'].includes(p.type)) return [];
  } else if (provider === 'gemini') {
    if (!['USER_INPUT', 'PLANNER_RESPONSE'].includes(obj.type)) return [];
    obj = { ...obj, media: null, tool_calls: null, thinking: null };
  } else if (provider === 'cursor') {
    if (!['user', 'assistant'].includes(obj.role)) return [];
    const content = parts(obj.message?.content);
    if (!content.length) return [];
    obj = { ...obj, message: { content } };
  } else return [];
  return wholeMessageBlocks(provider, obj).filter(b => b.text?.trim()
    && !(provider === 'claude' && b.kind === 'user' && /^\s*<(?:bash|local-command)-(?:stdout|stderr)>/.test(b.text)));
}

function ignore(provider, bytes, from, to) {
  if (provider === 'claude' && isApiRequestRecordBytes(bytes, from, to)) return true;
  const head = bytes.toString('latin1', from, Math.min(to, from + 256));
  if (provider === 'codex') {
    const type = /^\s*\{(?:\s*"timestamp"\s*:\s*"[^"\\]*"\s*,)?\s*"type"\s*:\s*"([^"]+)"/.exec(head)?.[1];
    if (type && type !== 'event_msg') return true;
    const inner = /"payload"\s*:\s*\{\s*"type"\s*:\s*"([^"]+)"/.exec(head)?.[1];
    return Boolean(type && inner && !['user_message', 'agent_message', 'item_completed'].includes(inner));
  }
  if (provider === 'claude') {
    const kind = /^\{"type":"([^"]+)"/.exec(head)?.[1];
    return Boolean(kind && !['user', 'assistant', 'attachment', 'queue-operation'].includes(kind));
  }
  return false;
}

function appendRecord(rows, provider, line, start, end, log = {}) {
  let obj;
  try { obj = JSON.parse(line.toString('utf8')); } catch { return; }
  // A log's messages between sessions wait with their words or without, by
  // how its session was started. Until the log shows which, a reading counts.
  if (provider === 'claude' && obj?.type === 'queue-operation' && obj.operation === 'enqueue') {
    if (typeof obj.content !== 'string') log.wordless = true;
    else if (/^\s*<cross-session-message[\s>]/.test(obj.content)) log.wordless = false;
  }
  const step = provider === 'gemini' && obj?.type === 'USER_INPUT' && Number.isInteger(obj.step_index) ? obj.step_index : null;
  if (step !== null) rows.push({ rewind: step });
  let part = 0;
  for (const block of speech(provider, obj, log.wordless !== false)) {
    const at = Date.parse(block.ts);
    const worker = provider === 'claude' && obj.promptSource === 'sdk' && block.kind === 'user';
    rows.push({ start, end, part: part++, text: block.text, sender: block.peerFrom || null, speaker: block.peer ? 'peer' : worker ? 'worker' : block.kind,
      at: Number.isFinite(at) ? at : null, step });
  }
}

// Offsets are in decoded bytes (the same units as TranscriptParser).
// Hold a split line until the newline, never the whole log. An unfinished
// tail will be read with the rest of that record on the next file change.
async function* records(file, provider, start, size, pace) {
  const options = { start, highWaterMark: 512 * 1024 };
  if (!file.endsWith('.zst')) options.end = size - 1;
  let at = start, pos = start, parts = [], skip = false;
  const log = {};
  for await (const chunk of rolloutStream(file, options)) {
    let from = 0;
    const rows = [];
    while (from < chunk.length) {
      const lf = chunk.indexOf(10, from), end = lf < 0 ? chunk.length : lf;
      if (!parts.length && !skip) skip = ignore(provider, chunk, from, end);
      if (!skip) {
        const piece = chunk.subarray(from, end);
        if (lf < 0 || parts.length) parts.push(piece);
        if (lf >= 0) {
          const line = parts.length ? Buffer.concat(parts) : piece;
          if (!parts.length || !ignore(provider, line, 0, line.length)) appendRecord(rows, provider, line, pos, at + lf + 1, log);
        }
      }
      if (lf < 0) break;
      pos = at + lf + 1;
      parts = [];
      skip = false;
      from = lf + 1;
    }
    at += chunk.length;
    yield { rows, offset: pos, bytes: chunk.length };
    if (pace) await pace(chunk.length);
  }
}

module.exports = { records, speech };
