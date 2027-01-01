'use strict';

// Every rule and word of the side question panel. SideQuestion.jsx only draws
// what panelView returns. Threads live in memory, never on disk.

const MAX_KEPT = 20;
// The same ceiling main/side-question.js types (a test keeps them equal).
const MAX_QUESTION_CHARS = 600;

const WORDS = {
  title: 'Side question',
  note: 'Stays out of the conversation. The work goes on.',
  empty: 'Ask what happened, or which file something was in.',
  placeholder: 'Ask about this session',
  unsupported: 'Side questions work in Claude and Gemini sessions',
  asking: 'Asking',
  cancelled: 'Cancelled',
  cancel: 'Cancel',
  ask: 'Ask',
  again: 'Ask again',
  quote: 'Put in the message box',
  close: 'Close (Esc)',
  noAnswer: 'No answer came back. Check the >_ terminal',
  tooLong: `A side question holds ${MAX_QUESTION_CHARS} characters`,
};

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

// Claude and Gemini have been measured; a session whose program is not known yet is
// left to main, which checks the running program before it types.
function supportFor(provider) {
  return !provider || provider === 'claude' || provider === 'gemini' ? { supported: true, reason: '' } : { supported: false, reason: WORDS.unsupported };
}

const threadFor = (threads, sessionId) => (threads && threads[sessionId]) || [];

function askStarted(threads, sessionId, text, id) {
  const entry = { id, sessionId, question: oneLine(text), state: 'asking', answer: '', partial: false, reason: '' };
  return { ...threads, [sessionId]: [...threadFor(threads, sessionId), entry].slice(-MAX_KEPT) };
}

function moveThread(threads, from, to) {
  if (from === to || !threads[from]) return threads;
  const next = { ...threads, [to]: [...threadFor(threads, to), ...threads[from]].slice(-MAX_KEPT) };
  delete next[from];
  return next;
}

// `result` is what the IPC answered; nothing at all counts as a failure.
function askEnded(threads, sessionId, id, result) {
  const settle = (entry) => {
    if (entry.id !== id) return entry;
    if (result?.ok) return { ...entry, state: 'done', answer: String(result.answer ?? ''), partial: Boolean(result.partial), reason: String(result.reason || '') };
    const reason = String(result?.reason || '') || WORDS.noAnswer;
    return { ...entry, state: reason === WORDS.cancelled ? 'cancelled' : 'failed', reason };
  };
  // The launch id may have changed while the answer was in flight.
  const owner = threadFor(threads, sessionId).some((entry) => entry.id === id) ? sessionId :
    Object.keys(threads).find((key) => threads[key].some((entry) => entry.id === id && entry.sessionId === sessionId));
  return owner ? { ...threads, [owner]: threads[owner].map(settle) } : threads;
}

// What the field may do with what is typed in it.
function canAsk(draft, { busy = false, supported = true } = {}) {
  const text = oneLine(draft);
  if ([...text].length > MAX_QUESTION_CHARS) return { ok: false, text, hint: WORDS.tooLong };
  return { ok: Boolean(text) && !busy && supported, text, hint: '' };
}

function entryView(entry, { busy, supported }) {
  const view = {
    id: entry.id, question: entry.question, answer: '', status: '', tone: '', asking: false, quote: false, again: false,
  };
  if (entry.state === 'asking') return { ...view, status: WORDS.asking, tone: 'work', asking: true };
  if (entry.state === 'cancelled') return { ...view, status: WORDS.cancelled, tone: 'quiet', again: supported && !busy };
  if (entry.state === 'failed') return { ...view, status: entry.reason, tone: 'err', again: supported && !busy };
  return {
    ...view,
    answer: entry.answer,
    status: entry.reason,
    tone: entry.reason ? 'warn' : '',
    quote: Boolean(entry.answer),
  };
}

function panelView({
  thread = [], busy = false, supported = true, reason = '',
} = {}) {
  const entries = thread.slice(-MAX_KEPT).map((entry) => entryView(entry, { busy, supported }));
  return {
    words: WORDS,
    entries,
    empty: supported && !entries.length ? WORDS.empty : '',
    // Said once, where the field would be.
    blocked: supported ? '' : reason || WORDS.unsupported,
    field: supported ? { placeholder: WORDS.placeholder, busy } : null,
    notice: supported ? reason : '',
  };
}

module.exports = {
  MAX_KEPT, MAX_QUESTION_CHARS, WORDS, supportFor, threadFor, moveThread, askStarted, askEnded, canAsk, panelView,
};
