'use strict';

// EVERYTHING THE AGENTS LEFT RUNNING, across every session: test runs, watchers,
// helpers, wakeups. Pure functions over the rail rows' `background` (the fold in
// main/providers/background-tasks.js); no clock of its own, `now` is passed in.
// BackgroundJobs.jsx draws it. Every rule and every word is here.

const turnRuns = require('./turn-run.cjs');

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const OLD_MS = 6 * HOUR;
const QUIET_MS = 2 * HOUR;
const FILTER_ABOVE = 12;

// word, name when it has no description, icon, filter family
const KINDS = {
  command: ['Command', 'A command', 'command', 'commands'],
  monitor: ['Watcher', 'A watcher', 'watch', 'watchers'],
  agent: ['Helper', 'A helper', 'helper', 'helpers'],
  workflow: ['Workflow', 'A workflow', 'flow', 'helpers'],
  wakeup: ['Wakeup', 'A wakeup', 'clock', 'watchers'],
  mcp: ['Tool call', 'A tool call', 'tool', 'commands'],
};
const OTHER = ['Job', 'A job', 'job', null];
const SAME_AS = { bash: 'command', powershell: 'command', task: 'agent' };

const FILTERS = [['all', 'All'], ['forgotten', 'Forgotten'], ['commands', 'Commands'], ['helpers', 'Helpers'], ['watchers', 'Watchers']];

// The fold writes the tool's own name when a launch carried no description, and
// a /loop wakeup's prompt can be a placeholder: neither says what the job is.
const BARE = /^(Bash|PowerShell|Agent|Task|Workflow|Monitor|ScheduleWakeup)$|^mcp__|^<<.*>>$/;

function describedAs(task) {
  const text = String(task.description || '').replace(/\s+/g, ' ').trim();
  return BARE.test(text) ? '' : text;
}

function nameless(task, kind) {
  const server = kind === 'mcp' ? String(task.description || '').match(/^mcp__(.+?)__/)?.[1] : null;
  return server ? `A call to ${server}` : (KINDS[kind] || OTHER)[1];
}

// "14 min", "2 h 05 min", "3 days": minutes are as fine as this needs.
function lasted(ms) {
  if (ms < MIN) return 'under 1 min';
  if (ms >= 2 * DAY) return `${Math.floor(ms / DAY)} days`;
  return turnRuns.spell(Math.floor(ms / MIN) * MIN);
}

function clock(ms, now) {
  const day = new Date(ms).toDateString() === new Date(now).toDateString() ? undefined : 'short';
  return new Date(ms).toLocaleString('en-US', { weekday: day, hour: 'numeric', minute: '2-digit' }).replace(/\s+/g, ' ').replace(',', '');
}

// Why a job looks forgotten, or '' when it does not. A session whose own record
// carries no time is never called quiet.
function forgottenWhy(session, ageMs, now) {
  if (!session.isLive) return 'Its session has ended';
  if (session.working || ageMs === null || ageMs <= OLD_MS) return '';
  const { lastSignalMs = 0, lastTurnEndMs = 0, lastInTurnMs = 0 } = session.background;
  const last = Math.max(lastSignalMs || 0, lastTurnEndMs || 0, lastInTurnMs || 0);
  return last && now - last >= QUIET_MS ? `Its session has done nothing for ${lasted(now - last)}` : '';
}

function readJob(task, session, now) {
  const kind = SAME_AS[task.kind] || task.kind;
  const helper = kind === 'agent' || Boolean(task.delegated);
  const [word, , icon, family] = helper ? KINDS.agent : KINDS[kind] || OTHER;
  const since = task.startedMs > 0 ? task.startedMs : null;
  const ageMs = since === null ? null : Math.max(0, now - since);
  const why = forgottenWhy(session, ageMs, now);
  let state = helper ? 'helper' : 'running';
  let note = why;
  if (why) state = 'forgotten';
  else if (kind === 'wakeup') {
    if (task.dueMs > 0) { state = 'due'; note = `${task.dueMs > now ? 'Wakes at' : 'Was due at'} ${clock(task.dueMs, now)}`; }
    else note = 'Wake time not known';
  }
  const described = describedAs(task);
  return {
    id: task.id, kind, icon, family, word, described,
    name: described || nameless(task, kind),
    since, ageMs, sinceText: ageMs === null ? '' : lasted(ageMs),
    note, state,
  };
}

// What is put in the session's box, for the agent to act on.
function askText(job) {
  const named = job.described ? `: "${job.described}"` : '';
  if (job.kind === 'wakeup') return `Please cancel this scheduled wakeup${named}.`;
  const word = job.word.toLowerCase();
  if (job.times > 1) return `Please stop these ${job.times} background ${word}s${named} (ids ${job.ids.join(', ')}).`;
  return `Please stop this background ${word}${named} (id ${job.id}${job.sinceText ? `, running ${job.sinceText}` : ''}).`;
}

const oldestFirst = (a, b) => (a.since ?? Infinity) - (b.since ?? Infinity) || String(a.id).localeCompare(String(b.id));

// Two jobs that say the same thing, are the same kind and stand the same way are
// one row. A nameless job is not known to be the same as another.
function fold(jobs) {
  const rows = [];
  const seen = new Map();
  for (const job of [...jobs].sort(oldestFirst)) {
    const key = job.described ? JSON.stringify([job.icon, job.state, job.note, job.described]) : null;
    const first = key && seen.get(key);
    if (first) { first.ids.push(job.id); first.times += 1; continue; }
    const row = { ...job, ids: [job.id], times: 1 };
    if (key) seen.set(key, row);
    rows.push(row);
  }
  return rows;
}

// sessions: [{ id, project, title, isLive, working, canAsk?, background }]
function groupJobs(sessions, { now }) {
  const groups = [];
  let count = 0;
  let forgotten = 0;
  let longest = 0;
  for (const session of sessions || []) {
    const tasks = (session?.background?.outstanding || []).filter((task) => task.blocking !== false);
    if (!tasks.length) continue;
    const jobs = tasks.map((task) => readJob(task, session, now));
    count += jobs.length;
    const lost = jobs.filter((job) => job.state === 'forgotten').length;
    forgotten += lost;
    longest = Math.max(longest, ...jobs.map((job) => job.ageMs || 0));
    groups.push({
      id: session.id,
      project: session.project || '',
      title: session.title || 'Untitled session',
      state: !session.isLive ? 'ended' : session.working ? 'working' : 'idle',
      canAsk: Boolean(session.isLive) && session.canAsk !== false,
      lost,
      newest: Math.max(0, ...jobs.map((job) => job.since || 0)),
      jobs: fold(jobs),
    });
  }
  groups.sort((a, b) => Number(b.lost > 0) - Number(a.lost > 0) || b.newest - a.newest || String(a.id).localeCompare(String(b.id)));
  return {
    count,
    forgotten,
    groups: groups.map(({ lost, newest, jobs, ...group }) => ({
      ...group,
      jobs: jobs.map(({ described, word, ...job }) => ({
        ...job,
        share: job.ageMs === null ? null : longest ? job.ageMs / longest : 0,
        meta: `${word}, ${job.sinceText || 'start time not known'}${job.times > 1 ? `, ${job.times} of these` : ''}`,
        ask: askText({ ...job, described, word }),
      })),
    })),
  };
}

function trayHeadline(model) {
  const count = model?.count || 0;
  if (!count) return { main: 'Nothing is running in the background.', aside: '' };
  const lost = model.forgotten;
  return { main: `${count} running in the background`, aside: lost ? `${lost} ${lost === 1 ? 'looks' : 'look'} forgotten` : '' };
}

const matches = (job, key) => (key === 'forgotten' ? job.state === 'forgotten' : job.family === key);

function filtersFor(model) {
  if (!model || model.count <= FILTER_ABOVE) return [];
  const jobs = model.groups.flatMap((group) => group.jobs);
  return FILTERS.filter(([key]) => key === 'all' || jobs.some((job) => matches(job, key))).map(([key, label]) => ({ key, label }));
}

// A choice that no longer matches anything (the last such job finished) shows all.
function filterGroups(model, key) {
  const groups = model?.groups || [];
  if (key === 'all') return groups;
  const kept = groups.map((group) => ({ ...group, jobs: group.jobs.filter((job) => matches(job, key)) })).filter((group) => group.jobs.length);
  return kept.length ? kept : groups;
}

module.exports = { groupJobs, trayHeadline, filtersFor, filterGroups };
