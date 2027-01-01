'use strict';

// A plan the agent wants a go-ahead for, cut into the steps a person can remark
// on, and the remarks put back together as one message. Pure text in, pure text
// out: PlanReview.jsx draws it (after Hairline UI's Plan comments, MIT; idea only).
//
// A plan is free text. Its steps are its numbered items at the outermost level;
// without at least two of those, its second-level headings; without those either,
// the whole plan is one step, which can still be remarked on.

const NUMBERED = /^(\s{0,3})(\d{1,2})[.)]\s+(.*)$/;
const HEADING = /^(#{1,4})\s+(.*)$/;
const plain = (text) => String(text || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^#+\s+/, '').trim();

function linesOf(markdown) {
  let fenced = false;
  return String(markdown || '').replace(/\r\n?/g, '\n').split('\n').map((text) => {
    const fence = /^\s*(```|~~~)/.test(text);
    if (fence) fenced = !fenced;
    return { text, code: fenced || fence };
  });
}

function cutAt(lines, starts, headOf) {
  return starts.map((at, i) => ({
    n: i + 1,
    title: headOf(lines[at].text),
    detail: lines.slice(at + 1, starts[i + 1] ?? lines.length).map((line) => line.text.replace(/^ {1,4}/, '')).join('\n').trim(),
  }));
}

// { title, before, steps: [{ n, title, detail }] }
function planSteps(markdown) {
  const lines = linesOf(markdown);
  const open = lines.map((line, i) => ({ ...line, i })).filter((line) => !line.code);
  const first = open.find((line) => line.text.trim());
  const heading = first && HEADING.exec(first.text);
  const title = heading && heading[1].length <= 2 ? plain(heading[2]) : null;
  const from = title ? first.i + 1 : 0;

  // Numbers that count up from 1 in one list: "2024." in a sentence is not a step,
  // and a second numbered list later in the plan does not restart the count.
  const numbered = [];
  for (const line of open) {
    const match = line.i >= from && NUMBERED.exec(line.text);
    if (match && Number(match[2]) === numbered.length + 1) numbered.push(line.i);
  }
  const headings = open.filter((line) => line.i >= from && HEADING.test(line.text)).map((line) => line.i);
  let starts = numbered;
  let headOf = (text) => NUMBERED.exec(text)[3];
  if (starts.length < 2) { starts = headings; headOf = (text) => HEADING.exec(text)[2]; }
  if (starts.length < 2) {
    const whole = lines.slice(from).map((line) => line.text).join('\n').trim();
    return { title, before: '', steps: whole ? [{ n: 1, title: '', detail: whole }] : [] };
  }
  const steps = cutAt(lines, starts, headOf);
  // What follows the last numbered item under its own heading is not part of it.
  const last = steps[steps.length - 1];
  const tail = starts === numbered ? lines.slice(starts[starts.length - 1] + 1).findIndex((line) => !line.code && HEADING.test(line.text)) : -1;
  let after = '';
  if (tail >= 0) {
    const rest = lines.slice(starts[starts.length - 1] + 1);
    last.detail = rest.slice(0, tail).map((line) => line.text.replace(/^ {1,4}/, '')).join('\n').trim();
    after = rest.slice(tail).map((line) => line.text).join('\n').trim();
  }
  return { title, before: lines.slice(from, starts[0]).map((line) => line.text).join('\n').trim(), steps, ...(after ? { after } : {}) };
}

const short = (text, max = 70) => {
  const words = plain(text);
  if (words.length <= max) return words;
  const cut = words.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).trimEnd()}...`;
};

const written = (notes) => Object.entries(notes || {}).filter(([, text]) => String(text || '').trim());
const noteCount = (notes) => written(notes).length;

// The message that goes back. Each remark names its step by number and by its own
// words, because the agent may renumber the plan before it reads this.
function notesMessage(plan, notes) {
  const all = written(notes).map(([key, text]) => ({ n: Number(key), text: text.trim() })).sort((a, b) => (a.n || Infinity) - (b.n || Infinity));
  if (!all.length) return '';
  const many = plan.steps.length > 1;
  const said = all.map(({ n, text }) => {
    const step = many && plan.steps.find((one) => one.n === n);
    return step ? `Step ${n} (${short(step.title)}): ${text}` : text;
  });
  if (!many) return said.join('\n');
  return `Change the plan before you start:\n\n${said.join('\n')}\n\nKeep the other steps as they are.`;
}

// Both recorded exit dialogs lack an input for notes. No key is sent.
function exitReview(menu, provider) {
  if (provider !== 'claude' || menu?.underDraft || !menu) return false;
  const lines = Array.isArray(menu.screen) ? menu.screen.join(' ') : menu.screen;
  const text = String(menu.question || lines || '').replace(/\s+/g, ' ');
  return /Exit plan mode\? Claude wants to exit plan mode/i.test(text);
}
function pendingPlan(blocks) {
  return blocks.findLast((row) => row.verb === 'Proposed plan' && row.status === 'run')?.toolId || null;
}
// Gemini ends its turn with the plan and waits for a message (wantsReview, gemini-turns.js). It waits until somebody writes.
function waitingPlan(blocks, header) {
  if (!header || header.working || ['error', 'aborted'].includes(header.turnEnd)) return null;
  const stepOf = (row) => row.planStep || (row.forReview && row.status !== 'err' ? row.stepId : null);
  const at = (blocks || []).findLastIndex(stepOf);
  return at < 0 || blocks.slice(at + 1).some((row) => row.kind === 'user') ? null : stepOf(blocks[at]);
}

const APPROVED = 'I approve this plan. Carry it out.';
const ACCEPTS = 'Accept edits';
// The go-ahead. In plan mode agy asks before every file it writes, so the second way goes to "Accept edits" first. Full
// access asks nothing whatever its mode says, and there is no mode to change. `changed` looks at the plan once more, before the
// mode and before the words: a go-ahead names no plan, so it is given only while the one that was read still waits.
async function approvePlan({ accept = false, cycle, send, stepId = null, changed = async () => null }) {
  const before = await changed();
  if (before) return { ok: false, reason: before };
  for (let press = 0; accept && press < 4; press += 1) {
    const now = await cycle();
    if (now?.mode === ACCEPTS || /Full access is set/.test(now?.reason || '')) break;
    if (!now?.ok || press === 3) return { ok: false, reason: now?.reason || 'Gemini did not go to Accept edits, so the plan is not approved yet' };
  }
  const after = accept ? await changed() : null;
  return after ? { ok: false, reason: after } : send(APPROVED, { planStep: stepId });
}

const terminalHint = 'Read only. Open the >_ terminal to answer this plan.';
module.exports = { APPROVED, approvePlan, waitingPlan, exitReview, pendingPlan, terminalHint, planSteps, notesMessage, noteCount };
