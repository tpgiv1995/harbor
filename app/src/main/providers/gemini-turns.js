'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isGeminiReply } = require('../../shared/ask-protocol.cjs');
const { CONVERSATION_ID_RE, contextDirFromEnv, teePathFor } = require('./gemini-status-tee.cjs');

// WHAT ONE STEP OF A GEMINI RECORD SAYS ABOUT WHO IS AT WORK (transcript_full.jsonl), for the readers that follow many
// sessions at once: the background agents (delegations-worker.js) and the team chart (team-fold.js). The window's own reader
// is transcript.js.
//
// A turn begins with the person's words, or with a message agy hands the model: a helper agent begins that way and wakes that
// way, and so does a session whose helper reports back. It ends with a model step that calls no tool. In 34 of our own helpers'
// records (2026-12-31) 32 end so; the other two were stopped in the middle, which their record does not say (stopped() below).
const NOTICE_RE = /\[Notice\] All your subagents and background tasks have been stopped/;
const MESSAGE_RE = /\[Message\] timestamp=\S+ sender=(\S+) priority=\S+ content=([\s\S]*?)\s*(?:<\/SYSTEM_MESSAGE>\s*)?$/;
const TASK_SENDER_RE = /^([0-9a-f-]{36})\/task-(\d+)$/i;
const AGENT_SENDER_RE = /^[0-9a-f-]{36}$/i;
const TASK_ENDED_RE = /^Task id "[^"]+" (?:finished|completed|was|has|failed|exited|timed)/i;
const HELPER_ID_RE = /"conversationId":\s*"([0-9a-f-]{36})"/gi;

// 1.6.7 reports completed after a declined command, leaving the helper file at ALIVE.
const userDenied = step => step?.type === 'GENERIC' && step.status === 'ERROR'
  && /\buser denied permission\b/i.test(step.error?.message || step.error || '');
const canceledStep = step => /^CANCELL?ED$/.test(step.status) || userDenied(step);

// 'working', 'idle', 'failed', 'stopped', or null for a step that says nothing about it.
function geminiTurn(step) {
  if (userDenied(step)) return 'stopped';
  if (step?.type === 'GENERIC' && canceledStep(step)) return 'failed';
  if (step?.type === 'USER_INPUT' || step?.type === 'GENERIC') return 'working';
  if (step?.type === 'SYSTEM_MESSAGE') return NOTICE_RE.test(String(step.content || '')) ? null : 'working';
  if (step?.type !== 'PLANNER_RESPONSE') return null;
  if (step.error || canceledStep(step) || /^(ERROR|INVALID)$/.test(step.status)) return 'failed';
  return Array.isArray(step.tool_calls) && step.tool_calls.length ? 'working' : 'idle';
}

// A message agy handed the model: from one of its own background commands ({ task: step number }) or from another agent
// ({ agent: conversation id }). Null for everything else agy tells it, which is no one's message.
function geminiMessage(step) {
  if (step?.type !== 'SYSTEM_MESSAGE') return null;
  const [, sender, body] = MESSAGE_RE.exec(String(step.content || '')) || [];
  if (!sender) return null;
  const task = TASK_SENDER_RE.exec(sender);
  if (task) {
    const ended = TASK_ENDED_RE.test(body);
    return { task: Number(task[2]), ended, text: body, outcome: ended ? geminiResult({ content: body }, 'run_command', true) : null };
  }
  return AGENT_SENDER_RE.test(sender) ? { agent: sender.toLowerCase(), text: body } : null;
}

// The conversations a result says were begun, in order.
const helpersStarted = (content) => [...String(content || '').matchAll(HELPER_ID_RE)].map((match) => match[1].toLowerCase());

// agy numbers a batch of answers by position in the request, even when they land out of order.
const answerIndex = (step, index) => Number.isInteger(step.step_index) ? step.step_index + 1 + index : null;
const rolesOf = args => (Array.isArray(args.Subagents) ? args.Subagents : [args])
  .map(agent => String(agent?.Role || agent?.TypeName || 'subagent'));

// A document agy wrote for the person to answer before it goes on: its plan, mostly. The turn ends with it.
const wantsReview = (args) => args?.ArtifactMetadata?.RequestFeedback === true && args.ArtifactMetadata.UserFacing === true;

function geminiFile(args) {
  const file = args.Path ?? args.AbsolutePath ?? args.TargetFile ?? args.FilePath ?? args.file_path ?? args.path;
  return typeof file === 'string' ? file.replace(/^"+|"+$/g, '') : null;
}

// Quotes around a path are agy's. Quotes in the source are the file's.
function geminiEdits(args) {
  const list = [args.Edits, args.ReplacementChunks].find(edits => Array.isArray(edits) && edits.length) || [args];
  const one = (edit, ...keys) => keys.map(key => edit?.[key]).find(value => typeof value === 'string') ?? '';
  return list.map(edit => ({
    old_string: one(edit, 'Target', 'TargetContent', 'OldString', 'old_string'),
    new_string: one(edit, 'Replacement', 'ReplacementContent', 'NewString', 'new_string'),
  }));
}

function geminiWrite(args, content) {
  if (args.Append === true) return 'append';
  return /^Created file\b/m.test(content) ? 'create' : 'whole';
}

function geminiResult(step, name, background = false) {
  const content = String(step.content || '');
  const error = String(step.error?.message || step.error || '');
  const payload = content.replace(/^(?:(?:Created|Completed) At:[^\n]*\n)*/i, '');
  const reason = error || payload.replace(/^Encountered error in step execution:\s*/i, '');
  const answered = name === 'ask_question' && isGeminiReply(reason);
  const refused = !answered && /^(?:tool call denied by pre-tool hook:|(?:tool call |execution |request )?(?:denied|rejected) by (?:the )?user\b|user (?:denied|rejected)\b|permission denied$)/i.test(reason);
  const headline = background ? content.split('\n', 1)[0].replace(/^Task id "[^"]+" /, '') : '';
  const canceled = canceledStep(step) || /\bcancell?ed\b/i.test(headline);
  const code = name === 'run_command' && /^Command exited with code (-?\d+)\b/m.exec(content.split(/^Command output:/m, 1)[0]);
  const exit = code ? Number(code[1]) : null;
  const failed = !answered && Boolean(refused || canceled || error || /^(ERROR|INVALID|FAILED)$/.test(step.status)
    || /^(?:Encountered error in step execution|Error invalid)/.test(payload)
    || /\b(?:failed|timed out|error)\b/i.test(headline) || exit);
  const unknown = background && !failed && exit === null && !/^(?:finished|completed|has completed)\b/i.test(headline);
  let text = reason;
  if (answered) text = reason.replace(/^[^\n]*\r?\n\r?\n?/, '').replace(/\r?\n\r?\nGo on with these answers, and do not ask these questions again\.\s*$/, '');
  else if (refused) text = reason.replace(/^tool call denied by pre-tool hook:\s*/i, '');
  else if (background) text = content.replace(/^Task id "[^"]*" [^\n]*:\n/, '');
  return { text, failed, refused, exit, canceled, unknown, answered };
}

// The question hook receives Stop on its own stdin. Keep one small receipt
// per conversation, including children, without waiting for Harbor to answer.
// A new launch must never inherit a failure from the one it replaces.
const stopFile = (dir, id) => path.join(dir, 'gemini-stop-' + id + '.json');

function recordGeminiStop(input, dir = contextDirFromEnv(), launchMs = Number(process.env.HARBOR_LAUNCH_MS)) {
  const { conversationId: id, rootConversationId, terminationReason, fullyIdle, error } = input;
  if (!CONVERSATION_ID_RE.test(id) || !Number.isFinite(launchMs) || launchMs <= 0 || !terminationReason) return;
  const root = CONVERSATION_ID_RE.test(rootConversationId) ? rootConversationId : id;
  const record = { id, root, launchMs, at: Date.now(), terminationReason, fullyIdle: fullyIdle === true,
    error: String(error?.message || error || '').slice(0, 1000) };
  const file = stopFile(dir, id);
  const temp = file + '.tmp-' + process.pid;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(record));
    fs.renameSync(temp, file);
  } catch {
    try { fs.rmSync(temp, { force: true }); } catch { /* a hook must let agy exit */ }
  }
}

async function readGeminiStop(file, dir = contextDirFromEnv(), tee = null) {
  const id = path.basename(path.resolve(path.dirname(file), '../..'));
  if (!CONVERSATION_ID_RE.test(id)) return null;
  try {
    const stop = JSON.parse(await fs.promises.readFile(stopFile(dir, id), 'utf8'));
    if (stop.id !== id || !CONVERSATION_ID_RE.test(stop.root) || !stop.launchMs) return null;
    const owner = tee?.conversation_id === stop.root ? tee
      : JSON.parse(await fs.promises.readFile(teePathFor(dir, stop.root), 'utf8'));
    return owner.conversation_id === stop.root && owner.launchMs === stop.launchMs ? stop : null;
  } catch { return null; }
}

module.exports = { wantsReview, canceledStep, recordGeminiStop, readGeminiStop, stopFile, answerIndex, rolesOf, geminiFile, geminiEdits, geminiWrite, geminiResult, geminiTurn, geminiMessage, helpersStarted, isStopNotice: (step) => step?.type === 'SYSTEM_MESSAGE' && NOTICE_RE.test(String(step.content || '')) };
