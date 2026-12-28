'use strict';

const { firstThought } = require('../stage/step-rows.cjs');

// THE "NEEDS YOU" TRAY'S ROWS. Which sessions are listed is needsYouIds' decision
// (stage/unseen-completions.cjs); this says what each row shows and whether one
// press can answer it. Pure: the sessions, the questions and the time are arguments.

const { initialForm, reduce, toPayload } = require('../stage/ask-form.cjs');

// A question is answered from its row only when one press carries the whole answer
// and every choice can be read there.
const OPTIONS_MAX = 4;
const LABEL_MAX = 48;

function answerable(ask) {
  if (!ask || (ask.kind && ask.kind !== 'ask')) return null;
  const questions = ask.questions || [];
  if (questions.length !== 1) return null;
  const [question] = questions;
  const options = question.options || [];
  if (question.multiSelect || !options.length || options.length > OPTIONS_MAX) return null;
  if (options.some((option) => !option.label || option.label.length > LABEL_MAX || option.preview)) return null;
  return options.map((option, i) => ({ index: option.index ?? i, label: option.label, detail: option.description || '' }));
}

// The same payload the form in the window sends for that one choice.
function answerPayload(ask, index) {
  const { questions } = ask;
  return toPayload(questions, reduce(initialForm(questions), questions, { type: 'pick', q: 0, option: index }));
}

function askWords(ask) {
  if (!ask) return '';
  if (ask.kind && ask.kind !== 'ask') {
    const what = ask.prompt?.displayTool || ask.prompt?.toolName;
    return ask.prompt?.message || (what ? `Asks to use ${what}` : 'Asks for your permission');
  }
  const [first] = ask.questions || [];
  if (!first?.question) return '';
  const more = ask.questions.length - 1;
  return more > 0 ? `${first.question} And ${more} more ${more === 1 ? 'question' : 'questions'}.` : first.question;
}

function since(ms, now) {
  if (!ms) return '';
  const minutes = Math.max(0, Math.floor((now - ms) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

// Longest wait first. A session with no question in the hook lane (a prompt drawn
// in its terminal, or one that waits outside Harbor) says so and only opens.
function trayRows({ ids, sessions, asks, now }) {
  const rows = [];
  for (const id of ids || []) {
    const session = sessions?.get(id);
    if (!session) continue;
    const ask = asks?.get(id) || null;
    const atMs = ask?.at || session.lastActiveMs || 0;
    rows.push({
      id,
      project: !session.project || session.project === '~' ? 'home' : session.project,
      title: session.title || session.firstPrompt || 'Untitled session',
      line: (ask?.kind === 'permission' && !ask.prompt?.message ? 'Permission needed' : askWords(ask)) || 'Waiting for your answer. Open it to see the question.',
      options: answerable(ask),
      ask,
      atMs,
      when: since(atMs, now),
    });
  }
  return rows.sort((a, b) => a.atMs - b.atMs);
}

// One update per session. Opening a new artifact also visits the finished window.
// A finish counts only for a session with a window here: the list holds every session this machine
// ever ran, and those nobody opened stay "finished" for good (1,110 of them on 2026-12-26).
// said(id): the last reply in that window; its first sentence is the news.
function updatesFor({ sessions, attention, open, said = () => '', items, seen, rows, now, windowsOnly = false }) {
  const updates = [];
  const done = (id) => open.has(id) && attention.get(id) === 'finished';
  const { unread } = require('../panel/panel-model.cjs');
  for (const id of windowsOnly ? open : new Set([...attention.keys(), ...Object.keys(items)])) {
    const session = sessions.get(id);
    if (!session) continue;
    const panel = unread(items, seen, id);
    if (!panel && !done(id)) continue;
    const at = panel && !(windowsOnly && done(id)) ? items[id].at : Math.max(session.lastActiveMs || 0, session.background?.lastTurnEndMs || 0);
    updates.push({ id, at, panel, title: session.title || session.firstPrompt || 'Untitled session',
      line: panel && (!windowsOnly || !done(id)) ? items[id].title : firstThought(said(id), 160) || 'Finished', when: since(at, now), project: session.project });
  }
  updates.sort((a, b) => b.at - a.at);
  const finished = updates.filter((item) => done(item.id)).length;
  const n = rows.length;
  const label = n ? n + (n === 1 ? ' needs you' : ' need you') : finished ? finished + ' finished'
    : updates.length ? updates.length + (updates.length === 1 ? ' update' : ' updates') : '';
  return { label, first: (rows[0] || updates[0])?.title, all: updates, shown: updates.slice(0, 8),
    more: updates.length > 8 ? 'and ' + (updates.length - 8) + ' more' : '' };
}

module.exports = { updatesFor, answerable, answerPayload, askWords, since, trayRows };
