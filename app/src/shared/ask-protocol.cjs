'use strict';

// THE HOOK LANE FOR QUESTIONS (2026-09-05).
//
// Claude Code's AskUserQuestion is answered by "the permission component": the
// CLI's own sdk-tools.d.ts documents `answers` and `annotations` on the tool's
// INPUT, and a PreToolUse hook that allows the call with `updatedInput`
// carrying them makes the tool return those answers without ever drawing its
// TUI dialog (measured against the real CLI 2.1.260 in an isolated pty,
// scripts/probe-ask-hook-win.js: no dialog, tool_result verbatim, 9 seconds).
//
// So Harbor no longer needs to read a question off a pty screen or type arrow
// keys into it. The hook (bin/harbor-ask-hook) hands Harbor the question as
// JSON, every option, description and preview intact, and waits; Harbor's
// inbox (main/providers/ask-inbox.js) shows a real form; the user's answer
// travels back through the same hook. The old screen-scraping card is the
// FLOOR for sessions that started without the hook.
//
// Transport is a directory of small JSON files, because the hook is a plain
// Node script with nothing to import and Harbor may not even be running:
//
//   <dir>/harbor.alive             Harbor's heartbeat (pid, at), refreshed every
//                                  HEARTBEAT_MS. Stale or absent = no Harbor,
//                                  and the hook steps aside so the CLI draws
//                                  its dialog exactly as it always did.
//   <dir>/<id>.request.json        the hook's question (tool_input + session)
//   <dir>/<id>.claim.json          Harbor's "this session is mine, hold on"
//   <dir>/<id>.answer.json         the user's answer, or a decline
//
// A session Harbor does not own (a terminal claude outside Harbor) is never
// claimed; the hook waits CLAIM_WAIT_MS and steps aside, so those sessions see
// the dialog with a sub-second delay and nothing else changes for them.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { permissionPrompt } = require('./permission.cjs');
const { supportedSchema, safeExternalUrl } = require('./elicitation.cjs');
const LANES = ['ask', 'permission', 'elicitation'];

const HEARTBEAT_MS = 5000;
const HEARTBEAT_STALE_MS = 30_000;
const CLAIM_WAIT_MS = 3000;
const ANSWER_POLL_MS = 250;
const REQUEST_MAX_AGE_MS = 13 * 60 * 60 * 1000;
// The hook's own ceiling in settings: 12 hours. A question can wait all day.
const HOOK_TIMEOUT_S = 43_200;

function defaultAskDir(env = process.env) {
  return env.HARBOR_ASK_DIR || path.join(os.homedir(), '.harbor', 'asks');
}

function safeId(toolUseId) {
  const id = String(toolUseId || '').replace(/[^A-Za-z0-9_-]/g, '_');
  return id || `ask-${Date.now()}`;
}

const filesFor = (dir, id, kind = 'ask') => ({
  request: path.join(dir, kind === 'ask' ? `${id}.request.json` : `${id}.${kind}.pending.json`),
  claim: path.join(dir, `${id}.claim.json`),
  answer: path.join(dir, `${id}.answer.json`),
  // Harbor's explicit "not mine" (a session it is not showing): the hook
  // steps aside the moment it lands instead of waiting out CLAIM_WAIT_MS, so
  // a terminal claude or an orchestration worker loses about a poll, not
  // three seconds, while Harbor is running.
  pass: path.join(dir, `${id}.pass.json`),
});
const heartbeatPath = (dir) => path.join(dir, 'harbor.alive');

// ONE ANSWER TO ONE QUESTION, across the desktop, the phone server and the hook. The answer file is the lock: whoever
// creates it first has the question, and everybody else's creation fails. It therefore stays when the question is over,
// and the desktop clears it away a minute later (ask-inbox.js). `retire` is how a question ends without an answer: it
// takes the lock too, so nobody can answer it any more. False: an answer was there first.
function retire(files) {
  let first = true;
  try { fs.writeFileSync(files.answer, JSON.stringify({ over: true, at: Date.now() }), { flag: 'wx' }); } catch (error) { first = error.code !== 'EEXIST'; }
  for (const file of [files.request, files.claim, files.pass]) { try { fs.unlinkSync(file); } catch { /* absent */ } }
  return first;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// Atomic where the OS allows it, never BLOCKING: the inbox calls this on
// Electron's main thread, and a retry loop that spins on a rename refused by
// a scanner would stall every IPC and terminal frame in the app (review
// finding, 2026-09-05). These files are a few hundred bytes and every reader
// tolerates a torn read (readJson returns null and the next poll re-reads),
// so a refused rename falls back to a direct write instead of waiting.
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const json = JSON.stringify(value);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, json);
  try {
    fs.renameSync(tmp, file);
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
    fs.writeFileSync(file, json);
  }
}

// The same write without holding the caller's thread (2026-12-06). On Pat's C:
// a create, rename or delete can wait 5 to 18 s while NTFS flushes a full
// journal (Ntfs!NtfsCheckpointForLogFileFull; its "recently deallocated" pass
// holds the folder of a file that is replaced over and over), and the inbox
// heartbeat ran this on Electron's main thread every 5 s: four of five caught
// Harbor freezes were exactly that wait (C:\dev\Computer Troubleshooting\
// harbor-lag-2026-12-06). Same fallback as writeJsonAtomic; resolves once the
// file is in place, rejects only when even the direct write fails.
async function writeJsonAtomicAsync(file, value) {
  const fsp = fs.promises;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const json = JSON.stringify(value);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, json);
  try {
    await fsp.rename(tmp, file);
  } catch {
    try { await fsp.unlink(tmp); } catch { /* best effort */ }
    await fsp.writeFile(file, json);
  }
}

function heartbeatFresh(dir, nowMs = Date.now(), staleMs = HEARTBEAT_STALE_MS, kind = 'ask') {
  try {
    const stat = fs.statSync(heartbeatPath(dir));
    return nowMs - stat.mtimeMs < staleMs && (kind === 'ask' || Boolean(readJson(heartbeatPath(dir))?.lanes?.includes(kind)));
  } catch {
    return false;
  }
}

// Answer -> the exact PreToolUse decision the CLI expects.
// answer: { answers: {question: string}, annotations?: {question: {notes}} }
//      or { decline: string } (Claude gets the text as the reason).
function hookOutputFor(toolInput, answer, kind = 'ask') {
  if (kind === 'permission') return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: answer.decision } };
  if (kind === 'elicitation') return { hookSpecificOutput: { hookEventName: 'Elicitation', action: answer.action, ...(answer.action === 'accept' && answer.content ? { content: answer.content } : {}) } };
  if (answer && typeof answer.decline === 'string') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: answer.decline,
      },
    };
  }
  const answers = answer && answer.answers && typeof answer.answers === 'object' ? answer.answers : {};
  const annotations = answer && answer.annotations && typeof answer.annotations === 'object' ? answer.annotations : undefined;
  const updatedInput = { ...(toolInput || {}), answers };
  if (annotations && Object.keys(annotations).length) updatedInput.annotations = annotations;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      permissionDecisionReason: 'answered in Harbor',
      updatedInput,
    },
  };
}

function promptForInput(input) {
  if (input.hook_event_name === 'PermissionRequest') {
    const prompt = permissionPrompt(input);
    return prompt ? { kind: 'permission', prompt } : null;
  }
  if (input.hook_event_name === 'Elicitation') {
    // Measured stdin uses snake_case, not the MCP wire's requestedSchema.
    const mode = input.mode || 'form';
    if (mode === 'form' && !supportedSchema(input.requested_schema)) return null;
    if (mode === 'url' && !safeExternalUrl(input.url)) return null;
    if (!['form', 'url'].includes(mode)) return null;
    return {
      kind: 'elicitation',
      prompt: {
        mode,
        serverName: input.mcp_server_name,
        message: input.message || '',
        schema: input.requested_schema,
        url: input.url,
      },
    };
  }
  return input.tool_name === 'AskUserQuestion' && Array.isArray(input.tool_input?.questions) ? { kind: 'ask' } : null;
}
function requestId(input, kind) {
  // The legacy sanitizer cannot produce a dotted id. New lanes therefore
  // cannot collide even when the CLI omits a tool id, as 2.1.288 does.
  return kind === 'ask'
    ? safeId(input.tool_use_id || `${input.session_id}-${Date.now()}`)
    : `${kind}.${randomUUID()}`;
}

// GEMINI'S QUESTIONS (2026-12-31). agy runs its PreToolUse hooks with a payload of its own, and has no field that takes an
// answer. Measured on 1.6.4: a hook that refuses `ask_question` with the answer as its reason is read as the answer, no
// dialog is drawn and the turn goes on. So its payload is put in the shape above at the door and the answer is written
// out as that refusal; the inbox, the card and the phone are the same ones. Null: not a Gemini question, or one the card
// could not show whole or answer apart (an option it cannot read, two questions or two options of the same words): agy
// then asks itself. Answers travel by the words of the question and the option, so those must tell them apart.
const toldApart = (words) => new Set(words).size === words.length && !words.some((word) => word in {});
function fromGemini(input) {
  const call = input?.toolCall;
  if (input?.hookEventName !== 'PreToolUse' || call?.name !== 'ask_question') return null;
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const questions = (Array.isArray(call.args?.questions) ? call.args.questions : []).map((q) => ({
    question: text(q?.question),
    header: '',
    multiSelect: q?.is_multi_select === true,
    options: (Array.isArray(q?.options) ? q.options : q?.options == null ? [] : [null])
      .map((option) => ({ label: text(typeof option === 'string' ? option : option?.label), description: text(option?.description) })),
  }));
  const readable = questions.length > 0 && toldApart(questions.map((q) => q.question)) && questions.every((q) => {
    const labels = q.options.map((option) => option.label);
    return q.question && labels.every(Boolean) && toldApart(labels);
  });
  if (!readable || !input.conversationId) return null;
  return {
    provider: 'gemini',
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    // A child agent's question belongs to the window the person has open.
    session_id: input.rootConversationId || input.conversationId,
    // One name for each run of the hook: agy's call ids can be missing, and a second try of one call is another question.
    tool_use_id: `${input.conversationId}-${randomUUID()}`,
    transcript_path: input.transcriptPath || null,
    cwd: input.cwd || null,
    tool_input: { questions },
  };
}

// agy records the refusal as a failed call. These openings are how a transcript tells an answer from a real refusal.
const GEMINI_ANSWERED = 'The person already answered this in Harbor';
const GEMINI_REPLIED = 'The person replied in Harbor';
const isGeminiReply = (error) => [GEMINI_ANSWERED, GEMINI_REPLIED].some((words) => String(error || '').includes(`denied by pre-tool hook: ${words}`));

function geminiOutputFor(toolInput, answer) {
  if (typeof answer?.decline === 'string') return { decision: 'deny', reason: `${GEMINI_REPLIED} instead of picking an answer.\n\n${answer.decline}` };
  const lines = (toolInput?.questions || []).map(({ question }) => {
    const said = answer?.answers?.[question];
    const note = answer?.annotations?.[question]?.notes;
    return [question, said ? `  Answer: ${said}` : '  Skipped: use your own judgement.', ...(note ? [`  Note: ${note}`] : [])].join('\n');
  });
  return {
    decision: 'deny',
    reason: `${GEMINI_ANSWERED}, so the question was not shown again here.\n\n${lines.join('\n\n')}\n\nGo on with these answers, and do not ask these questions again.`,
  };
}

module.exports = {
  retire,
  LANES,
  fromGemini,
  geminiOutputFor,
  isGeminiReply,
  promptForInput,
  requestId,
  HEARTBEAT_MS,
  HEARTBEAT_STALE_MS,
  CLAIM_WAIT_MS,
  ANSWER_POLL_MS,
  REQUEST_MAX_AGE_MS,
  HOOK_TIMEOUT_S,
  defaultAskDir,
  safeId,
  filesFor,
  heartbeatPath,
  readJson,
  writeJsonAtomic,
  writeJsonAtomicAsync,
  heartbeatFresh,
  hookOutputFor,
};
