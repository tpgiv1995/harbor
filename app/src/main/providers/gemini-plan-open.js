'use strict';

const fsp = require('node:fs').promises;
const path = require('node:path');
const { recentMessages } = require('./gemini-queue.js');

// The go-ahead Harbor gave last in a conversation, by its plan. agy's own record hears of it a moment later, and the desktop and
// the phone can show the same plan. Written and read under the pane's lock, by every Harbor process. It counts for as long as
// Harbor waits to hear that the message is in (confirmDelivery); after that agy's files decide, so one that got lost can be given again.
const MARK_MS = 20_000;
const markFile = (dir, conversationId) => path.join(dir, `gemini-plan-${conversationId}.json`);
async function markApproved(dir, conversationId, stepId) {
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(markFile(dir, conversationId), JSON.stringify({ stepId, at: Date.now() }));
}
async function approvedStep(dir, conversationId) {
  try {
    const mark = JSON.parse(await fsp.readFile(markFile(dir, conversationId), 'utf8'));
    return Date.now() - mark.at < MARK_MS ? mark.stepId : null;
  } catch { return null; }
}

// Whether a plan still waits for its go-ahead, by the files as they are at this moment. Its step id ends in byte offsets
// (transcript.js): where its call stands, and where that ends. Anything a person wrote after that answered it, and agy's prompt
// history hears of a message before the record does (`history`: { file, conversationId }).
async function planWaits(file, stepId, { contextDir = null, history = null } = {}) {
  const at = /^gemini-\d+-\d+:(\d+):(\d+)/.exec(String(stepId || ''));
  if (!file || !at) return false;
  if (contextDir && history && await approvedStep(contextDir, history.conversationId) === stepId) return false;
  const [start, end] = [Number(at[1]), Number(at[2])];
  const handle = await fsp.open(file, 'r');
  let plannedAt;
  try {
    const { size } = await handle.stat();
    if (size < end) return false;
    const read = async (from, to) => (await handle.read(Buffer.alloc(to - from), 0, to - from, from)).buffer.toString('utf8');
    const answered = (await read(end, size)).split('\n').some((line) => {
      if (!line.includes('USER_INPUT')) return false;
      try { return JSON.parse(line).type === 'USER_INPUT'; } catch { return false; }
    });
    if (answered) return false;
    try { plannedAt = Date.parse(JSON.parse(await read(start, end)).created_at); } catch { plannedAt = NaN; }
  } finally { await handle.close(); }
  if (!history?.file || !Number.isFinite(plannedAt)) return true;
  // The record names whole seconds.
  return !(await recentMessages(history)).some((message) => message.ts >= plannedAt + 1000);
}

module.exports = { planWaits, markApproved };
