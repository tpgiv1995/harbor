'use strict';

// THE QUESTION FORM'S MODEL (2026-09-05). Pure, so the whole thing has tests.
//
// A question card built from the hook's JSON is a FORM, not a remote control:
// every question of the batch is on one sheet, each with its options, a
// free-text "other" row and an optional note. Nothing here talks to
// a pty. The only exit is one payload of `answers` + `annotations`, exactly
// the shape the CLI's own AskUserQuestion input documents, or a decline
// carrying a reply.
//
// Rules that came from the 2026-09-04 report (the card refused a note, then
// refused Submit, then refused to go back):
// - typing a note NEVER changes whether a question counts as answered, and a
//   note is kept whatever else happens to that question;
// - Submit sends partial or empty answers and names how many are skipped.
//   Enter stays conservative and moves to the first unanswered question;
// - free text is an answer in its own right ("other"), for single and multi.

function entryFor(state, q) {
  return state.byIndex[q] || { picks: [], text: '', note: '', noteOpen: false, skipped: false };
}

function initialForm(questions = []) {
  const byIndex = {};
  questions.forEach((_, i) => { byIndex[i] = { picks: [], text: '', note: '', noteOpen: false, skipped: false }; });
  return { byIndex, focus: 0 };
}

function withEntry(state, q, patch) {
  return { ...state, byIndex: { ...state.byIndex, [q]: { ...entryFor(state, q), ...patch } } };
}

function reduce(state, questions, action) {
  const q = Number.isInteger(action?.q) ? action.q : state.focus;
  const question = questions[q];
  switch (action?.type) {
    case 'focus':
      return q === state.focus ? state : { ...state, focus: q };
    case 'pick': {
      if (!question || !question.options[action.option]) return state;
      const entry = entryFor(state, q);
      const picks = question.multiSelect
        ? (entry.picks.includes(action.option) ? entry.picks.filter((p) => p !== action.option) : [...entry.picks, action.option].sort((a, b) => a - b))
        : [action.option];
      // Single-select: a pick and typed text are one choice, exactly as the
      // CLI's own "Type something" row is one of the options. Picking clears
      // the text so the screen never shows an option lit while the text would
      // have been sent (review finding, 2026-09-05).
      return withEntry({ ...state, focus: q }, q, question.multiSelect ? { picks, skipped: false } : { picks, text: '', skipped: false });
    }
    case 'text': {
      const text = String(action.value ?? '');
      const entry = entryFor(state, q);
      const clearsPick = question && !question.multiSelect && text.trim().length > 0 && entry.picks.length > 0;
      return withEntry({ ...state, focus: q }, q, clearsPick ? { text, picks: [], skipped: false } : { text, skipped: false });
    }
    case 'note':
      return withEntry(state, q, { note: String(action.value ?? ''), noteOpen: true });
    case 'noteOpen':
      return withEntry(state, q, { noteOpen: Boolean(action.open) });
    case 'append': {
      if (!question || !['text','note'].includes(action.field)) return state;
      const entry = entryFor(state, q);
      // Single-line inputs strip newlines visually and on the next edit.
      const separator = action.field === 'text' ? ' ' : '\n';
      const value = `${entry[action.field]}${entry[action.field] ? separator : ''}${action.value}`;
      return reduce(state, questions, { type: action.field, q, value });
    }
    case 'skip':
      return withEntry({ ...state, focus: q }, q, { skipped: true, picks: [], text: '' });
    case 'unskip':
      return withEntry(state, q, { skipped: false });
    default:
      return state;
  }
}

function settled(entry) {
  return entry.skipped || entry.picks.length > 0 || entry.text.trim().length > 0;
}

function status(questions, state) {
  const missing = [];
  let answered = 0;
  let skipped = 0;
  questions.forEach((_, i) => {
    const entry = entryFor(state, i);
    if (entry.skipped) skipped += 1;
    else if (settled(entry)) answered += 1;
    else missing.push(i);
  });
  return { complete: missing.length === 0, missing, answered, skipped, total: questions.length };
}

// `quoted` (Gemini, which gets the answer as a sentence): several picks from options that hold commas themselves are put
// in quotes, or "North, South, East" could be two different answers.
function answerText(question, entry, quoted = false) {
  const labels = entry.picks.map((p) => question.options[p]?.label).filter(Boolean);
  const text = entry.text.trim();
  if (question.multiSelect) {
    const picks = [...labels, ...(text ? [text] : [])];
    return (quoted && [...picks, ...question.options.map((option) => option.label)].some((pick) => pick.includes(',')) ? picks.map((pick) => JSON.stringify(pick)) : picks).join(', ');
  }
  return text || labels[0] || '';
}

// The payload the inbox writes and the hook turns into the tool's input.
// A note travels whether or not its question was answered: a skipped
// question with a note still tells Claude something (review finding,
// 2026-09-05: the first shape dropped that note on the floor while the button
// kept saying "Note added").
function toPayload(questions, state, { quoted = false } = {}) {
  const answers = {};
  const annotations = {};
  questions.forEach((question, i) => {
    const entry = entryFor(state, i);
    const note = entry.note.trim();
    if (note) {
      const selected = question.options[entry.picks[0]];
      annotations[question.question] = { notes: note, ...(selected?.preview && !entry.skipped ? { preview: selected.preview } : {}) };
    }
    if (entry.skipped || !settled(entry)) return;
    answers[question.question] = answerText(question, entry, quoted);
  });
  return { answers, annotations };
}

// Every note the user typed, as one readable text: the seed for "Reply
// instead" and the reply itself when nothing was answered but notes exist.
function notesText(questions, state) {
  const parts = [];
  questions.forEach((question, i) => {
    const note = entryFor(state, i).note.trim();
    if (note) parts.push(`${question.header || `Question ${i + 1}`}: ${note}`);
  });
  return parts.join('\n');
}

// Which option's preview to show for a question: the hovered/highlighted one
// if the caller has one, else the selected one, else the first with a preview.
function previewFor(question, entry, highlighted = null) {
  const candidates = [highlighted, entry.picks[0], question.options.findIndex((o) => o.preview)].filter((i) => Number.isInteger(i) && i >= 0);
  for (const i of candidates) {
    const preview = question.options[i]?.preview;
    if (preview) return { option: i, preview };
  }
  return null;
}

// Keyboard: digits pick within the focused question; Enter submits a complete
// sheet (never from inside a text field, where Enter is the field's own);
// Escape leaves a field. Tab is never taken so the form cannot trap focus.
function keyAction(event, questions, state, { inTextField = false } = {}) {
  if (!event || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (inTextField) return event.key === 'Escape' ? { type: 'blur' } : null;
  if (/^[1-9]$/.test(event.key)) {
    const option = Number(event.key) - 1;
    return questions[state.focus]?.options[option] ? { type: 'pick', q: state.focus, option } : null;
  }
  if (event.key === 'Enter') return status(questions, state).complete ? { type: 'submit' } : { type: 'goto-missing' };
  return null;
}

// One question, one choice, a few short answers: the window's foot can hold it as buttons, and one press
// answers it whole. Anything else opens as the full form.
function quickQuestion(questions = []) {
  const [question] = questions;
  const options = question?.options || [];
  return questions.length === 1 && !question.multiSelect && options.length > 0 && options.length <= 4
    && options.every((option) => String(option.label || '').length <= 48 && !option.preview) ? question : null;
}

module.exports = { quickQuestion, initialForm, reduce, status, toPayload, notesText, answerText, previewFor, keyAction, entryFor };
