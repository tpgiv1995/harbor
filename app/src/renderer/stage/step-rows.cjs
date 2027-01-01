'use strict';

// The words and folds of a conversation's step rows, for the desktop (StepRows.jsx draws them). Pure functions over parsed blocks.
//
// A step says what happened in its own words and tense, because a colour alone
// does not: "Running", "Ran", "Failed to run", "Did not run" (the shape of
// shadcn/ui's Trace rows, 2026-12-25).

// verb on the block: [while it runs, once it is done, its plain form]
const WORDS = {
  Stopped: ['Stopping', 'Stopped', 'stop'],
  Ran: ['Running', 'Ran', 'run'],
  Read: ['Reading', 'Read', 'read'],
  Edited: ['Editing', 'Edited', 'edit'],
  Wrote: ['Writing', 'Wrote', 'write'],
  Deleted: ['Deleting', 'Deleted', 'delete'],
  Renamed: ['Renaming', 'Renamed', 'rename'],
  Viewed: ['Viewing', 'Viewed', 'view'],
  Listed: ['Listing', 'Listed', 'list'],
  Searched: ['Searching', 'Searched', 'search'],
  Globbed: ['Looking for', 'Looked for', 'look for'],
  'Searched web': ['Searching the web', 'Searched the web', 'search the web'],
  Fetched: ['Fetching', 'Fetched', 'fetch'],
  Delegated: ['Delegating', 'Delegated', 'delegate'],
};

function stepLead(block) {
  if (block.status === 'unknown') return 'Command';
  if (block.said) return block.status === 'run' ? block.saying || block.said : block.said;
  const words = WORDS[block.verb];
  if (!words) return block.verb;
  if (block.status === 'run') return words[0];
  if (block.status === 'err') return `${block.refused ? 'Did not' : 'Failed to'} ${words[2]}`;
  return words[1];
}

// done, running, failed, or never run: the four marks.
function stepState(block) {
  if (block.status === 'run') return 'run';
  if (block.status === 'err') return block.refused ? 'skip' : 'err';
  return 'ok';
}

// The stores that keep each step's own output (main/providers/step-detail.js).
const keepsSteps = (provider) => ['claude', 'codex', 'gemini'].includes(provider || 'claude');

const stepIdOf = (block) => block.stepId || block.toolId || null;

const wordCount = (text) => String(text).trim().split(/\s+/).filter(Boolean).length;
const some = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Only a file operation can supply a filename. A tool lookup, message
// recipient or command would otherwise end up on the line as a filename.
const actions = {
  Stopped: ['stopped a task', 'stopped', 'tasks'],
  Messaged: ['sent a message', 'sent', 'messages'],
  Viewed: ['looked at a picture', 'looked at', 'pictures'],
  'Made picture': ['made a picture', 'made', 'pictures'],
  Listed: ['listed files', 'listed', 'folders'],
  'Loaded tools': ['looked up tools', 'ran', 'tool searches'],
  'Updated todos': ['updated the task list'], 'Checked todos': ['checked the task list'],
  'Checked output': ['checked output'], Waited: ['waited'], Typed: ['typed text'],
  'Listed agents': ['listed agents'], 'Stopped loop': ['stopped a loop'],
  'Scheduled wakeup': ['scheduled a wakeup'], Scheduled: ['scheduled a task'],
  Unscheduled: ['removed a schedule'], 'Listed schedules': ['listed schedules'],
  'Sent file': ['sent a file', 'sent', 'files'], 'Entered worktree': ['entered a worktree'],
  'Left worktree': ['left a worktree'], 'Reported findings': ['reported findings'],
  'Drafted feedback': ['drafted feedback'], 'Checked the time': ['checked the time'],
  Skill: ['used a skill', 'used', 'skills'], Asked: ['asked a question', 'asked', 'questions'],
  'Proposed plan': ['proposed a plan'], 'Entered plan mode': ['started planning'],
};
const files = new Set(['Edited', 'Wrote', 'Deleted', 'Renamed', 'NotebookEdit', 'Read']);
const category = (row) => !row.toolName && (Object.hasOwn(WORDS, row.verb) || Object.hasOwn(actions, row.verb) || files.has(row.verb)) ? row.verb : 'other';
const toolName = (row) => category(row) === 'other' ? row.toolName || row.verb : row.verb === 'Loaded tools' ? row.chip : null;
function toolTip(rows, lost = {}) {
  const names = new Set(lost.names || []);
  for (const step of stepsOf(rows)) {
    const name = toolName(step);
    if (name) names.add(name);
  }
  return [...names].join(', ');
}

function summarizeSteps(blocks, lost = {}) {
  const counts = { ...lost };
  for (const block of blocks) {
    const key = category(block);
    counts[key] = (counts[key] || 0) + 1;
  }
  const count = (...verbs) => verbs.reduce((n, verb) => n + (counts[verb] || 0), 0);
  const ran = count('Ran');
  const edited = count('Edited', 'Wrote', 'Deleted', 'Renamed', 'NotebookEdit');
  const read = count('Read');
  const searched = count('Searched', 'Globbed', 'Searched web');
  const fetched = count('Fetched');
  const delegated = count('Delegated');
  const parts = [
    ran && 'ran ' + some(ran, 'command', 'commands'),
    edited && 'edited ' + some(edited, 'file', 'files'),
    read && 'read ' + some(read, 'file', 'files'),
    searched && 'ran ' + some(searched, 'search', 'searches'),
    fetched && 'fetched ' + some(fetched, 'page', 'pages'),
    delegated && 'delegated ' + some(delegated, 'task', 'tasks'),
  ].filter(Boolean);
  for (const [verb, [single, lead, noun]] of Object.entries(actions)) {
    const n = counts[verb];
    if (n) parts.push(n === 1 ? single : lead ? lead + ' ' + n + ' ' + noun : single + ' ' + n + ' times');
  }
  if (counts.other) parts.push('used ' + some(counts.other, 'other tool', 'other tools'));
  if (!parts.length) return '0 actions';
  let summary = parts.join(', ');
  const chips = [...new Set(blocks.filter((b) => files.has(category(b))).map((b) => b.chip).filter(Boolean))];
  if (!lost.total && chips.length && chips.length <= 2 && blocks.length === ran + edited + read) {
    const named = summary + ', ' + chips.join(', ');
    if (wordCount(named) <= 10) summary = named;
  }
  return summary[0].toUpperCase() + summary.slice(1);
}

// What a folded run would otherwise hide: how many steps failed, how many never ran.
function stepTally(blocks) {
  let failed = 0;
  let skipped = 0;
  for (const block of blocks) {
    const state = stepState(block);
    if (state === 'err') failed += 1;
    else if (state === 'skip') skipped += 1;
  }
  return { failed, skipped };
}

// THINKING BELONGS TO THE STEPS AROUND IT (2026-12-25). With thinking summaries on,
// a session writes one between nearly every two steps; drawn as paragraphs they cut a
// run of twelve steps into twelve lines and buried the replies. A run is the steps
// and the thinking between two messages, folded into one line that opens to both.
const isThought = (block) => block.kind === 'progress';
const isMessage = (block) => (block.kind === 'user' || block.kind === 'assistant') && !block.pictureOf;
function newestRows(blocks, count) {
  let left = count;
  let from = blocks.length;
  while (from > 0 && left > 0) { from -= 1; if (isMessage(blocks[from])) left -= 1; }
  return from === 0 ? blocks : blocks.slice(from);
}
const isWork = (block) => block.kind === 'action' || isThought(block) || Boolean(block.pictureOf);
const isReply = (block) => block.kind === 'assistant' && !block.pictureOf && Boolean(block.text);
const lastReply = (blocks) => blocks.findLast(isReply);
function rememberStep(lost, block) {
  const verb = category(block);
  const name = toolName(block);
  if (name) {
    lost.names ||= [];
    if (lost.names.length < 16 && !lost.names.includes(name)) lost.names.push(name);
  }
  lost[verb] = (lost[verb] || 0) + 1;
  lost.total = (lost.total || 0) + 1;
  if (stepState(block) === 'err') lost.failed = (lost.failed || 0) + 1;
  if (stepState(block) === 'skip') lost.skipped = (lost.skipped || 0) + 1;
}

// One wire row for an archived run or a phone fold. No hidden text, tool
// arguments or per-thought array crosses the connection.
function foldedRun(run, rows) {
  const steps = rows.filter((row) => row.kind === 'action');
  const count = steps.length + (run.lost.total || 0);
  const tally = stepTally(steps);
  const summary = run.lost.total ? summarizeSteps(steps, run.lost)
    : steps.length ? runLine(steps) : run.latest || 'Picture';
  const tools = toolTip(steps, run.lost);
  // A plan that waits for a go-ahead is found through the fold too (plan-review.cjs).
  const plan = steps.findLast((row) => row.forReview && row.stepId && row.status !== 'err');
  return { kind: 'run', key: 'b' + run.first, summary, ...(plan ? { planStep: plan.stepId } : {}), ...(tools ? { tools } : {}), count, turnNo: run.turnNo,
    failed: tally.failed + (run.lost.failed || 0), skipped: tally.skipped + (run.lost.skipped || 0),
    running: steps.some((row) => row.status === 'run') };
}
const stepsOf = (blocks) => blocks.filter((block) => block.kind === 'action');
function liveThought(items) {
  const last = items.at(-1);
  if (last?.type !== 'action-group') return '';
  if (last.fold) return last.fold.activity || '';
  if (!last.blocks.some((row) => row.kind === 'action')) return '';
  return firstThought(last.blocks.findLast(isThought)?.text || '');
}
// groupSteps slices new arrays even when all their members are unchanged.
function sameGroup(a, b) {
  return a.groupKey === b.groupKey && a.expanded === b.expanded && a.opened === b.opened &&
    a.onToggle === b.onToggle && a.load === b.load && a.onImageLoad === b.onImageLoad &&
    a.blocks.length === b.blocks.length && a.blocks.every((block, i) => block === b.blocks[i]);
}
const runStatus = (detail) => detail === false ? 'Could not read these steps. Close and reopen to try again.' : 'Reading…';

// `joins` are rows a run never crosses into (earlier.cjs: where a page was read in).
function groupSteps(blocks, joins = null) {
  const items = [];
  for (let i = 0; i < blocks.length;) {
    if (blocks[i].kind === 'run') {
      const fold = blocks[i++];
      items.push({ type: 'action-group', groupKey: fold.anchor || fold.key, blocks: [fold], fold });
      continue;
    }
    if (blocks[i].kind !== 'action' && !isThought(blocks[i])) { items.push({ type: 'block', block: blocks[i] }); i += 1; continue; }
    const start = i;
    do i += 1; while (i < blocks.length && (blocks[i].kind === 'action' || isThought(blocks[i])) && !joins?.has(blocks[i].key));
    const run = blocks.slice(start, i);
    const steps = stepsOf(run);
    if (run.length === 1 && steps.length) items.push({ type: 'block', block: run[0] });
    // The first step remains the anchor when older progress leaves memory.
    else items.push({ type: 'action-group', groupKey: (steps[0] || run[0]).key, blocks: run });
  }
  return items;
}

// Markdown down to one plain sentence, for a line that has room for one.
function firstThought(text, max = 140) {
  const plain = String(text || '').replace(/\*\*|__|`/g, '').replace(/^#+\s*/gm, '').split('\n').map((line) => line.trim()).find(Boolean) || '';
  const sentence = /^.{12,}?[.!?](?=\s|$)/.exec(plain)?.[0] || plain;
  return sentence.length <= max ? sentence : `${sentence.slice(0, max).replace(/\s+\S*$/, '')}…`;
}

// The one line of a folded run: what was done, or what was thought when nothing was.
function runLine(blocks) {
  const steps = stepsOf(blocks);
  if (!steps.length) return firstThought(blocks[blocks.length - 1].text);
  if (steps.length > 1) return summarizeSteps(steps);
  const [only] = steps;
  if (only.said) return stepLead(only);
  if (category(only) === 'other' || Object.hasOwn(actions, only.verb)) return summarizeSteps(steps);
  const object = only.verb === 'Ran' ? null : only.chip;
  return [stepLead(only), object || objectFor(only.verb)].filter(Boolean).join(' ');
}

// What the run was about, in the agent's own words: the first thing it thought there.
// Null when nothing was thought, or when the line is that thought already.
function runWhy(blocks) {
  const thought = stepsOf(blocks).length ? blocks.find(isThought) : null;
  return thought ? firstThought(thought.text) : null;
}

function runCount(blocks) {
  const steps = stepsOf(blocks).length;
  const thoughts = blocks.length - steps;
  return [steps && some(steps, 'step', 'steps'), thoughts && some(thoughts, 'thought', 'thoughts')].filter(Boolean).join(', ');
}

// A step still running at the end of a working conversation is what the last line of
// the window says (RunPulse.jsx), so its own row waits until it is done.
const runningTail = (blocks) => {
  const last = blocks[blocks.length - 1];
  return last?.kind === 'action' && last.status === 'run' && !last.sub?.running && blocks[blocks.length - 2]?.status !== 'run' ? last : null;
};

const SHOWN_LINES = 14;
const SHOWN_CHARS = 2400;

// A long text shows its first lines, or its last ones when the step failed (an
// error is at the end), and says how many there are. Never a box that scrolls
// inside the conversation: it would catch the wheel.
function foldText(text, fromEnd = false) {
  const lines = String(text).split('\n');
  if (lines.length <= SHOWN_LINES + 2 && text.length <= SHOWN_CHARS) return { shown: text, lines: lines.length, folded: false };
  let shown = (fromEnd ? lines.slice(-SHOWN_LINES) : lines.slice(0, SHOWN_LINES)).join('\n');
  if (shown.length > SHOWN_CHARS) shown = fromEnd ? shown.slice(-SHOWN_CHARS) : shown.slice(0, SHOWN_CHARS);
  return { shown, lines: lines.length, folded: true };
}

const WHY_NOT = {
  'not found': 'This step is no longer in the session’s file.',
  gone: 'The session’s file is gone.',
  'not open': 'Reopen this window to see this step.',
};
const whyNot = (reason) => WHY_NOT[reason] || 'This step could not be read. Close it and open it again.';

function objectFor(verb) {
  return ({ Ran: 'a command', Read: 'a file', Edited: 'a file', Wrote: 'a file', Deleted: 'a file', Renamed: 'a file',
    Viewed: 'a picture', Listed: 'files', Globbed: 'files', Fetched: 'a page', Delegated: 'a task' })[verb] || '';
}
// Keep the shared wire shape for phone readers. Join pictures by tool id
// even when other calls ran between the request and its result.
function withPictures(blocks) {
  if (!blocks.some((row) => row.pictureOf)) return blocks;
  const calls = new Map();
  const rows = [];
  for (const row of blocks) {
    if (row.kind === 'action' && row.toolId) calls.set(row.toolId, rows.length);
    if (!row.pictureOf || row.text) { rows.push(row); continue; }
    const at = calls.get(row.pictureOf);
    if (at === undefined) rows.push({ ...row, kind: 'action', verb: 'Viewed', chip: 'picture', status: 'ok' });
    else rows[at] = { ...rows[at], images: [...(rows[at].images || []), ...row.images] };
  }
  return rows;
}
module.exports = { toolTip, toolName, newestRows, sameGroup, liveThought, runStatus, isMessage, isReply, lastReply, isWork, rememberStep, foldedRun, withPictures, objectFor, keepsSteps, stepLead, stepState, stepIdOf, summarizeSteps, stepTally, groupSteps, isThought, stepsOf, firstThought, runLine, runWhy, runCount, runningTail, foldText, whyNot, SHOWN_LINES, SHOWN_CHARS };
