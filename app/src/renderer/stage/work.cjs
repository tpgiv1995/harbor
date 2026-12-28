'use strict';
const { runPulse, spell } = require('./turn-run.cjs');
const { isReply, runLine } = require('./step-rows.cjs');
const { formatTokens } = require('./turn-meta.cjs');

const picture = /\.(?:png|jpe?g|gif|svg|webp)$/i;
const deliverable = /\.(?:html?|pdf|docx?|xlsx?|pptx?|rtf|odt|markdown|md)$/i;
const starts = (b) => b.kind === 'user' && !b.steer && !(b.queued && b.queueState === 'waiting');
const fileKey = (file) => /^[a-z]:/i.test(file) ? file.replaceAll('\\', '/').toLowerCase() : file;

function split(blocks) {
  const turns = new Map();
  let key = 0;
  for (const b of blocks) {
    if (b.kind === 'user' && !starts(b)) continue;
    if (starts(b)) key = b.turnNo ?? b.key;
    const id = b.turnNo ?? key;
    if (!turns.has(id)) turns.set(id, []);
    turns.get(id).push(b);
  }
  return Array.from(turns.values());
}

function plan(rows) {
  let tasks = [];
  const work = new Map();
  const doing = () => tasks.filter((t) => t.status === 'in_progress');
  for (const b of rows) {
    if (b.kind === 'tasks') tasks = b.tasks;
    if (b.kind !== 'action') continue;
    if (b.plan || b.task) {
      if (b.status !== 'ok') continue;
      if (b.plan) tasks = b.plan;
      else if (b.task.id != null) {
        const id = String(b.task.id);
        const index = tasks.findIndex((t) => t.id === id);
        const existing = tasks[index];
        const fields = Object.entries(b.task).filter(([, value]) => value != null);
        const task = { ...existing, ...Object.fromEntries(fields), id };
        tasks = tasks.slice();
        if (existing) tasks.splice(index, 1);
        if (task.subject && task.status !== 'deleted') tasks.splice(existing ? index : tasks.length, 0, task);
      }
      continue;
    }
    if (!tasks.length) continue;
    const active = b.taskId || b.turnNo != null ? [] : doing();
    const id = b.taskId ?? (active.length === 1 ? active[0].id : null);
    if (id == null) continue;
    if (!work.has(id)) work.set(id, []);
    work.get(id).push(b);
  }
  const points = tasks.map((task) => ({ ...task, steps: work.get(task.id) || [] }));
  const current = tasks.findIndex((t) => t.status === 'in_progress');
  const done = tasks.filter((t) => t.status === 'completed').length;
  const label = current >= 0 ? (current + 1) + ' of ' + tasks.length : done + ' of ' + tasks.length + ' done';
  const task = tasks[current];
  return { points, label: tasks.length ? label : '', title: task?.activeForm || task?.subject || '' };
}

function currentWork(blocks) {
  const last = blocks.findLastIndex(starts);
  const tail = last < 0 ? blocks : blocks.slice(last);
  const numbered = blocks.at(-1)?.turnNo;
  const rows = numbered ? tail.filter((b) => b.turnNo === numbered) : tail;
  const step = rows.findLast((b) => b.kind === 'action' && b.status === 'run');
  const line = step && (step.saying || runLine([step]));
  return { ...plan(rows), line, since: step?.ts || rows[0]?.deliveredTs || rows[0]?.ts };
}

// The renderer replaces the array on every append and replace. Keep the costly
// gap calculation only for that array's lifetime, shared by the header and island.
const timings = new WeakMap();
function timing(blocks) {
  if (!blocks?.length) return { points: [] };
  if (timings.has(blocks)) return timings.get(blocks);
  const pulse = runPulse(blocks, 0);
  const work = currentWork(blocks);
  if (pulse && pulse.quietAt) {
    work.last = pulse.lastMs;
    work.due = pulse.quietAt;
  }
  timings.set(blocks, work);
  return work;
}

function report(blocks, running) {
  const after = new Map(), made = new Map(), lists = new Map();
  const turns = split(blocks);
  for (const rows of turns) {
    const live = running && rows === turns.at(-1);
    const reply = rows.findLast(isReply);
    const prompt = rows.find(starts);
    const files = new Set(), commits = new Set(), sources = new Map(), pictures = new Set();
    const steps = [], tests = [], saved = new Map(), revisions = [];
    let partial = false, edits, replyLinks;
    for (const row of rows) {
      if (row.kind === 'tasks') lists.set(row.key, { live, ...plan(rows) });
      if (row.kind === 'edits') edits = row;
      if (row.kind === 'run') partial = true;
      if (row.kind !== 'action' || row.status === 'run' || row.refused) continue;
      steps.push(row);
      if (row.tests !== undefined) {
        tests.length = 0;
        if (row.tests && (row.status === 'ok' || row.tests.failed)) tests.push(row);
      }
      if (row.status !== 'ok') continue;
      for (const link of row.pages || []) sources.set(link.url, link);
      if (row.hits && reply) {
        if (!replyLinks) {
          replyLinks = new Set();
          for (const match of reply.text.matchAll(/https?:\/\/[^\s<>()\]]+/g)) {
            try { replyLinks.add(new URL(match[0].replace(/[.,;]+$/, '')).href); } catch { /* incomplete */ }
          }
        }
        for (const link of row.hits) if (replyLinks.has(link.url)) sources.set(link.url, link);
      }
      if (row.commits?.length) {
        revisions.push(row);
        for (const hash of row.commits) commits.add(hash);
      }
      for (const change of row.changes || []) {
        const key = fileKey(change.path);
        files.add(key);
        if (!change.created || !(picture.test(key) || deliverable.test(key))) continue;
        if (picture.test(key)) pictures.add(key);
        if (saved.has(key)) continue;
        saved.set(key, change.path);
        if (!made.has(row.key)) made.set(row.key, []);
        made.get(row.key).push(change.path);
      }
    }
    if (live || !reply || !steps.length) continue;
    const since = prompt?.deliveredTs || prompt?.ts;
    const duration = prompt?.turnMeta?.durationMs ?? (Date.parse(reply.ts) - Date.parse(since));
    const complete = !partial && !!prompt;
    const { passed = 0, failed = 0 } = tests[0]?.tests || {};
    const result = { since, steps, tests, revisions, saved: [...saved.values()], sources: [...sources.values()],
      time: duration >= 1000 ? spell(duration) : '', tokens: formatTokens(prompt?.turnMeta?.outputTokens) || '', files: edits?.files?.length ?? (complete ? files.size : 0),
      passed: complete ? passed : 0, failed: complete ? failed : 0, commits: complete ? commits.size : 0,
      pictures: complete ? pictures.size : 0 };
    if ((result.time && (steps.length > 1 || duration >= 30000)) || result.files || result.passed || result.failed || result.commits || result.pictures || result.sources.length)
      after.set(reply.key, result);
  }
  return { made, after, lists };
}

module.exports = { report, timing, currentWork };
