'use strict';

// PER-TURN CARDS, OPT-IN (the `turnCards` preference): the task checklist and
// "Edited N files". A TranscriptParser whose `turnCards` is one of these draws
// two more block kinds; without it task calls keep their own action rows.
//   { kind: 'tasks', tasks, turnNo }  one per turn that used a task tool, in
//                                     place of a row per call
//   { kind: 'edits', files, turnNo }  one per turn that changed files; the
//                                     conversation draws it where the turn ends
// Each block gets its turn's number (`turnNo`), because a turn a background
// result opened has no prompt bubble to mark its start.

const fsp = require('node:fs/promises');
const path = require('node:path');

const clip = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const countLines = (value) => (value ? String(value).split('\n').length : 0);

// Diff previews are kept for the expandable rows, but only so many: they are
// the only large thing a row carries, and a prompt block is kept for a long
// time. Six previews per file and a line budget per turn.
const ROW_HUNK_CAP = 6;
const TURN_DIFF_LINE_BUDGET = 400;

function baseName(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
}

// One file, however the call spelled it: Windows paths differ by slash and case.
function pathKey(p) {
  const key = String(p).replaceAll('\\', '/');
  return /^(?:[a-z]:|\/\/)/i.test(key) ? key.toLowerCase() : key;
}

function createEditRows({ diffBudget = Infinity } = {}) {
  return { rows: [], byPath: new Map(), budget: diffBudget };
}

function newRow(filePath) {
  return { path: filePath, name: baseName(filePath), added: 0, removed: null, edits: 0, diffs: [] };
}

// One resolved file-changing call: { key, files, diff } where `diff` is the
// row's own preview, used for a one-file call that carries no per-file diff.
function addEdits(state, entry) {
  const files = Array.isArray(entry?.files) ? entry.files : null;
  if (!files) return;
  for (const file of files) {
    if (!file?.path) continue;
    const key = pathKey(file.path);
    let row = state.byPath.get(key);
    if (!row) {
      row = newRow(file.path);
      state.byPath.set(key, row);
      state.rows.push(row);
    }
    row.edits += 1;
    if (Number.isFinite(file.added)) row.added += file.added;
    if (Number.isFinite(file.removed)) row.removed = (row.removed || 0) + file.removed;
    const diff = file.diff || (files.length === 1 ? entry.diff : null);
    if (Array.isArray(diff) && diff.length && row.diffs.length < ROW_HUNK_CAP && diff.length <= state.budget) {
      row.diffs.push({ key: `${entry.key}:${row.diffs.length}`, lines: diff });
      state.budget -= diff.length;
    }
  }
}

// A snapshot that later additions never mutate (the parser publishes these on
// the prompt block; the renderer memoizes on their identity).
function snapshotEditRows(state) {
  return state.rows.map((row) => ({ ...row, diffs: row.diffs.slice() }));
}

// What one file-changing call says it did, before its result is known:
// [{ path, added, removed, diff? }], or null for a call that changes no file.
// `removed` is null when the call cannot say (NotebookEdit). A result that
// carries the applied patch corrects the counts (transcript.js patchCounts).
function editedFiles(name, input) {
  const file = input?.file_path || input?.notebook_path || input?.path || null;
  if (!file) return null;
  const entry = (added, removed) => [{ path: String(file), added, removed }];
  if (name === 'Edit') return entry(countLines(input.new_string), countLines(input.old_string));
  if (name === 'Write') return entry(countLines(input.content), 0);
  if (name === 'NotebookEdit') return entry(input.edit_mode === 'delete' ? 0 : countLines(input.new_source), null);
  if (name === 'MultiEdit') {
    const edits = Array.isArray(input.edits) ? input.edits : [];
    return entry(edits.reduce((n, e) => n + countLines(e?.new_string), 0), edits.reduce((n, e) => n + countLines(e?.old_string), 0));
  }
  return null;
}

const TASK_LIST_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TodoWrite']);
const TASK_STATUSES = new Set(['pending', 'in_progress', 'completed']);
const MAX_TASKS = 100;
const MAX_TASK_CALLS = 200;
const MAX_EDIT_CALLS = 200;

function taskStatus(value) {
  const status = String(value || '').toLowerCase();
  return TASK_STATUSES.has(status) ? status : 'pending';
}

function taskText(value, max = 200) {
  return typeof value === 'string' && value.trim() ? clip(value.trim(), max) : null;
}

function toolResultText(part) {
  const content = part?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n');
  return '';
}

// TaskCreate's id is assigned in its RESULT: the record's toolUseResult
// ({"task":{"id":"1",...}}) when that record carries this one result, else the
// result text ("Task #1 created successfully: ...").
function createdTaskId(part, record, onlyResult) {
  const fromRecord = onlyResult ? record?.toolUseResult?.task?.id : null;
  if (fromRecord != null && String(fromRecord)) return String(fromRecord);
  return /Task #([\w-]+) created/.exec(toolResultText(part))?.[1] || null;
}

// Claude Code's own task store: one JSON file per task in
// <config home>/tasks/<session id>/. It is the CURRENT list, subagents' updates
// included, and it is what names a task created before a large transcript's tail:
// the usual update is { taskId, status } and nothing else. Every home is asked,
// because homes can share one projects folder; the newest folder wins.
async function readTaskDirSeed(homes, sessionId) {
  if (!/^[\w-]+$/.test(String(sessionId || ''))) return null;
  let dir = null;
  let newest = -1;
  for (const home of homes || []) {
    const candidate = path.join(home, 'tasks', sessionId);
    try {
      const { mtimeMs } = await fsp.stat(candidate);
      if (mtimeMs > newest) { newest = mtimeMs; dir = candidate; }
    } catch { /* not this home */ }
  }
  if (!dir) return null;
  let names;
  try { names = await fsp.readdir(dir); } catch { return null; }
  const tasks = [];
  for (const name of names) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    let task;
    try { task = JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8')); } catch { continue; }
    if (!task || typeof task !== 'object' || task.id == null || !String(task.id)) continue;
    // Claude Code's own TaskList hides internal tasks; so does the card.
    if (task.metadata?._internal || !TASK_STATUSES.has(task.status)) continue;
    const subject = taskText(task.subject) || taskText(task.description);
    if (!subject) continue;
    tasks.push({ id: String(task.id), subject, activeForm: taskText(task.activeForm), status: task.status });
  }
  if (!tasks.length) return null;
  const numeric = (id) => (/^\d+$/.test(id) ? Number(id) : Infinity);
  tasks.sort((a, b) => numeric(a.id) - numeric(b.id) || a.id.localeCompare(b.id));
  const taskSeq = tasks.reduce((n, t) => (/^\d+$/.test(t.id) ? Math.max(n, Number(t.id)) : n), 0);
  return { tasks: tasks.slice(0, MAX_TASKS), taskSeq };
}

class TurnCards {
  // `edits` false draws the checklist only (the phone has no edits card).
  constructor(parser, { edits = true, whole = true } = {}) {
    this.parser = parser;
    this.drawEdits = edits;
    this.turnNo = 0;
    // Edits before the first turn starts belong to a turn that began before a
    // large transcript's tail: a count of them would be too low, so none is drawn.
    this.whole = whole;
    // The session's task checklist: [{ id, subject, activeForm, status }].
    // taskSeq is the highest numeric id seen, the base for a provisional id while
    // a TaskCreate's result is still out. taskCalls holds every task call still
    // waiting for its result: { kind: 'create', task } | { kind: 'update', input }
    // | { kind: 'list' } | { kind: 'todos', items } | { kind: 'get' }, each with the
    // `part` it came from. A create takes its real id from the result; an update or
    // a TodoWrite is applied only when its result says it worked; a TaskList result
    // resyncs the whole list. tasksBlock is the current turn's card.
    this.tasks = [];
    this.taskSeq = 0;
    this.taskCalls = new Map();
    this.tasksBlock = null;
    this.tasksTurn = null;
    this.pendingEdits = new Map(); // tool_use id -> { turnNo, files }
    // turn number -> { state, block }: the newest turn's, and any earlier one's that
    // still waits for a result, because two calls of one turn can finish either
    // side of the next prompt.
    this.editTurns = new Map();
  }

  startTurn(block) {
    this.turnNo += 1;
    // A queued message that opens a turn was drawn when it was sent, in the turn before.
    if (block) block.turnNo = this.turnNo;
  }

  // One task tool call, applied to the checklist. Returns true when the call
  // is a checklist call (so it draws no action row of its own).
  applyTaskTool(name, input, toolId, ts, changed) {
    if (!TASK_LIST_TOOLS.has(name)) return false;
    input = input && typeof input === 'object' ? input : {};
    const remember = (call) => this.rememberTaskCall(toolId, { ...call, part: { name, input } });
    if (name === 'TaskCreate') {
      const task = {
        id: String(this.taskSeq + 1),
        subject: taskText(input.subject) || taskText(input.description) || 'Task',
        activeForm: taskText(input.activeForm),
        status: 'pending',
      };
      this.taskSeq += 1;
      if (this.tasks.length < MAX_TASKS) this.tasks.push(task);
      if (toolId) remember({ kind: 'create', task });
    } else if (name === 'TaskUpdate') {
      const id = input.taskId != null ? String(input.taskId) : null;
      const known = Boolean(id) && this.tasks.some((t) => t.id === id);
      // Last resort for a task this parse never saw (no seed reached it): the
      // plain action row it drew before the checklist existed, rather than
      // nothing at all. A delete of an unknown task has nothing to show.
      if (!known && !taskText(input.subject) && input.status !== 'deleted') return false;
      if (toolId) remember({ kind: 'update', input: { ...input } });
      else this.applyTaskUpdate(input);
    } else if (name === 'TaskList') {
      if (toolId) remember({ kind: 'list' });
    } else if (name === 'TodoWrite') {
      const todos = Array.isArray(input.todos) ? input.todos : [];
      const items = todos.map((t) => ({ subject: taskText(t?.content), activeForm: taskText(t?.activeForm), status: t?.status }));
      if (toolId) remember({ kind: 'todos', items });
      else this.replaceTasks(items);
    } else if (toolId) {
      remember({ kind: 'get' }); // TaskGet changes nothing
    }
    // Everything but a create waits for its result; the call still shows the card.
    this.syncTasksBlock(ts, changed);
    return true;
  }

  rememberTaskCall(toolId, call) {
    this.taskCalls.set(toolId, call);
    if (this.taskCalls.size > MAX_TASK_CALLS) this.taskCalls.delete(this.taskCalls.keys().next().value);
  }

  applyTaskUpdate(input) {
    const id = input.taskId != null ? String(input.taskId) : null;
    const at = id ? this.tasks.findIndex((t) => t.id === id) : -1;
    if (input.status === 'deleted') {
      if (at !== -1) this.tasks.splice(at, 1);
    } else if (at !== -1) {
      // Mutated in place: taskCalls holds these same objects, and the card
      // only ever receives copies (syncTasksBlock).
      const task = this.tasks[at];
      if (input.status) task.status = taskStatus(input.status);
      if (taskText(input.subject)) task.subject = taskText(input.subject);
      if (taskText(input.activeForm)) task.activeForm = taskText(input.activeForm);
    } else if (id && taskText(input.subject) && this.tasks.length < MAX_TASKS) {
      // A task known only by what the update names.
      this.tasks.push({ id, subject: taskText(input.subject), activeForm: taskText(input.activeForm), status: taskStatus(input.status) });
      if (/^\d+$/.test(id)) this.taskSeq = Math.max(this.taskSeq, Number(id));
    }
  }

  // TodoWrite sends the FULL list every call.
  replaceTasks(items) {
    this.tasks = items
      .filter((t) => t.subject)
      .slice(0, MAX_TASKS)
      .map((t, i) => ({ id: String(i + 1), subject: t.subject, activeForm: t.activeForm || null, status: taskStatus(t.status) }));
    this.taskSeq = this.tasks.length;
  }

  // A TaskList result is Claude Code's own full list ({ tasks: [{ id,
  // subject, status, owner, blockedBy }] }): the card takes it as it is, which
  // also picks up what a subagent changed. activeForm is not in it and is kept
  // from what this parse knew; a create still waiting for its result stays.
  resyncTasks(list) {
    const before = new Map(this.tasks.map((t) => [t.id, t]));
    const pending = new Set();
    for (const call of this.taskCalls.values()) if (call.kind === 'create') pending.add(call.task);
    const next = [];
    for (const item of list) {
      if (item?.id == null || !String(item.id) || !TASK_STATUSES.has(item.status)) continue;
      const id = String(item.id);
      const prev = before.get(id);
      const task = prev && !pending.has(prev) ? prev : { id, subject: null, activeForm: null, status: 'pending' };
      task.subject = taskText(item.subject) || task.subject || 'Task';
      task.status = item.status;
      next.push(task);
      if (/^\d+$/.test(id)) this.taskSeq = Math.max(this.taskSeq, Number(id));
    }
    for (const task of this.tasks) if (pending.has(task) && !next.includes(task)) next.push(task);
    this.tasks = next.slice(0, MAX_TASKS);
  }

  // A task call's result. A create takes its real id, or is dropped when it
  // failed; a provisional id another unconfirmed task holds is swapped, so two
  // ids never collide, and a real id the list already holds (a seeded task the
  // tail creates again) is that same task, not a second one. An update is
  // applied only now, and only if it worked; a list resyncs.
  resolveTaskCall(part, record, onlyResult, ts, changed) {
    const call = this.taskCalls.get(part.tool_use_id);
    if (!call) return false;
    this.taskCalls.delete(part.tool_use_id);
    const toolResult = onlyResult && record?.toolUseResult && typeof record.toolUseResult === 'object' ? record.toolUseResult : null;
    const failed = Boolean(part.is_error) || toolResult?.success === false;
    if (call.kind === 'create') {
      const task = call.task;
      const at = this.tasks.indexOf(task);
      if (failed) {
        if (at !== -1) this.tasks.splice(at, 1);
      } else {
        const realId = createdTaskId(part, record, onlyResult);
        if (realId && at !== -1 && task.id !== realId) {
          const clash = this.tasks.find((t) => t !== task && t.id === realId);
          if (clash && !this.isProvisionalTask(clash)) {
            this.tasks.splice(at, 1);
            if (!clash.activeForm && task.activeForm) clash.activeForm = task.activeForm;
            this.dropFromEarlierCards(realId, changed);
          } else {
            if (clash) clash.id = task.id;
            task.id = realId;
          }
        }
        if (realId && /^\d+$/.test(realId)) this.taskSeq = Math.max(this.taskSeq, Number(realId));
      }
    } else if (call.kind === 'update') {
      // A refused update answers "Task #N not found" with no error flag.
      if (!failed && !/^Task #\S+ not found/.test(toolResultText(part))) this.applyTaskUpdate(call.input);
    } else if (call.kind === 'list') {
      if (!failed && Array.isArray(toolResult?.tasks)) this.resyncTasks(toolResult.tasks);
    } else if (call.kind === 'todos') {
      if (!failed) this.replaceTasks(call.items);
    }
    this.syncTasksBlock(ts, changed);
    // What the checklist cannot show, because the call failed or there is nothing on
    // it, keeps the row it would have had.
    const refused = failed || /^Task #\S+ not found/.test(toolResultText(part));
    if (refused || !this.tasks.length) this.parser.pushToolRow({ ...call.part, id: null }, ts, refused ? 'err' : 'ok');
    return true;
  }

  isProvisionalTask(task) {
    for (const call of this.taskCalls.values()) if (call.kind === 'create' && call.task === task) return true;
    return false;
  }

  // A seeded (on-disk) list is the CURRENT one, so a card this parse drew
  // before the tail created one of its tasks showed that task too early.
  dropFromEarlierCards(id, changed) {
    for (const block of this.parser.blocks) {
      if (block.kind !== 'tasks' || block === this.tasksBlock || !block.tasks.some((t) => t.id === id)) continue;
      block.tasks = block.tasks.filter((t) => t.id !== id);
      changed.push(block.key);
    }
  }

  // This turn's checklist card: made at the turn's first task call, then kept
  // at the latest FULL list in place (a `changed` key). An earlier turn's card
  // keeps its last snapshot, and a new turn's card starts with whatever carried
  // over. A card the window trimmed away is drawn again as a new block.
  syncTasksBlock(ts, changed) {
    const tasks = this.tasks.map((t) => ({ id: t.id, subject: t.subject, activeForm: t.activeForm || null, status: t.status }));
    const block = this.tasksBlock;
    if (block && this.tasksTurn === this.turnNo && this.parser.blocks.includes(block)) {
      block.tasks = tasks;
      changed.push(block.key);
      return;
    }
    if (!tasks.length) return;
    this.tasksBlock = this.parser.push({ kind: 'tasks', tasks, ts });
    this.tasksTurn = this.turnNo;
  }

  seedTasks(seed) {
    if (!seed || !Array.isArray(seed.tasks)) return;
    this.tasks = seed.tasks.slice(0, MAX_TASKS).map((t) => ({
      id: String(t.id), subject: t.subject, activeForm: t.activeForm || null, status: taskStatus(t.status),
    }));
    this.taskSeq = Math.max(this.taskSeq, Number(seed.taskSeq) || 0);
  }

  noteToolUse(name, input, toolId) {
    if (!this.drawEdits || !toolId || (!this.turnNo && !this.whole)) return;
    const files = editedFiles(name, input && typeof input === 'object' ? input : {});
    if (!files) return;
    this.pendingEdits.set(toolId, { turnNo: this.turnNo, files });
    if (this.pendingEdits.size > MAX_EDIT_CALLS) this.pendingEdits.delete(this.pendingEdits.keys().next().value);
  }

  retireEditTurns() {
    const waiting = new Set([...this.pendingEdits.values()].map((call) => call.turnNo));
    for (const turnNo of this.editTurns.keys()) if (turnNo !== this.turnNo && !waiting.has(turnNo)) this.editTurns.delete(turnNo);
  }

  // A tool result. `patch` is what the applied patch says ({ added, removed,
  // preview }), or null when the record does not say; `diff` the row's preview.
  noteToolResult(toolId, { failed = false, patch = null, diff = null } = {}, ts, changed) {
    const call = this.pendingEdits.get(toolId);
    if (!call) return;
    this.pendingEdits.delete(toolId);
    if (failed) return;
    const files = patch ? [{ ...call.files[0], added: patch.added, removed: patch.removed }] : call.files;
    let current = this.editTurns.get(call.turnNo);
    if (!current) {
      current = { state: createEditRows({ diffBudget: TURN_DIFF_LINE_BUDGET }), block: null };
      this.editTurns.set(call.turnNo, current);
    }
    addEdits(current.state, { key: toolId, files, diff });
    const rows = snapshotEditRows(current.state);
    if (current.block && this.parser.blocks.includes(current.block)) {
      current.block.files = rows;
      changed.push(current.block.key);
    } else {
      current.block = this.parser.push({ kind: 'edits', files: rows, ts, turnNo: call.turnNo });
    }
    this.retireEditTurns();
  }
}

module.exports = { createdTaskId, TurnCards, readTaskDirSeed, editedFiles, ROW_HUNK_CAP, TURN_DIFF_LINE_BUDGET };
