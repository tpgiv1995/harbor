'use strict';
const { freshWorking } = require('./claude-turn-state.cjs');

function processAliveFromEvidence(evidence = {}, now = Date.now()) {
  if (evidence.processAlive != null) return evidence.processAlive;
  if (evidence.beaconMs != null) return now - Math.max(evidence.beaconMs, evidence.lastWriteMs || 0) < 10 * 60 * 1000;
  return null;
}
function sessionLiveOwned(session, pane, header, now = Date.now()) {
  if (session?.isLive || pane) return true;
  const evidence = { ...session?.ownerEvidence, ...header };
  const alive = processAliveFromEvidence(evidence, now);
  if (alive != null) return alive;
  return Boolean(evidence.lastWriteMs && now - evidence.lastWriteMs < 3 * 60 * 1000);
}
// WHAT COUNTS AS WORK ONCE THE TURN IS OVER (2026-12-29): what the session will be woken by. A blue light for a
// session that is done is as wrong as a green one for a session that waits for its helpers, so three things do not
// count: a command that never ends by itself (a server, a log being followed, the session's own watcher, whose jobs
// stand beside it), a job whose end nobody will hear of any more, and a last answer that did not come.
// "Started in an earlier turn" is not the test: a rebuild was still awaited 37 minutes and six turns later.
const NEVER_ENDS = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview|watch)\b/i,
  /\b(?:vite|astro|next|nuxt|ng|webpack)\s+(?:dev|serve|start|preview)\b/i,
  /\bvite(?:\.js)?["']?\s*(?:$|[>|]|--(?!version|help))/i,
  /\b(?:nodemon|http-server|live-server|uvicorn|gunicorn)\b|\bnpx\s+serve\b|\bflask\s+run\b|\brails\s+s(?:erver)?\b|\bphp\s+-S\b|\bhttp\.server\b/i,
  /\bdocker[ -]compose\s+up\b(?!.*\s(?:-d|--detach|--wait)\b)/i,
  /\btail\s+(?:\S+\s+)*?(?:-\w*[fF]\w*|--follow\S*)(?=\s|$)[^|]*$/,
  /\bGet-Content\b[^|]*\s-Wait\b[^|]*$/i,
  /\s--watch\b(?!=false)/,
  /\bwatch\.mjs["']?\s+wait\b/,
];
const HOUR = 60 * 60 * 1000;
const HEARD_OF = { command: 9 * HOUR, mcp: HOUR }; // for a command, the sleep rule's own limit (daemon/dormancy.js)
const LAST_ANSWER_MS = 10 * 60 * 1000;
// The last thing a command line does is what keeps it running.
function neverEnds(task) {
  if (task?.kind !== 'command') return false;
  const last = String(task.command || '').split(/&&|\|\||;|\n/).map((part) => part.trim()).filter(Boolean).pop() || '';
  return !/^timeout\s/.test(last) && NEVER_ENDS.some((rule) => rule.test(last));
}
function awaitedTasks(background, now = Date.now()) {
  return (background?.outstanding || []).filter((task) => !task.standing && !(now - task.startedMs > HEARD_OF[task.kind]));
}
function awaitsWork(background, now = Date.now()) {
  if (!background) return false;
  return awaitedTasks(background, now).length > 0
    || Boolean(background.awaitingFinal && !(now - background.lastSignalMs > LAST_ANSWER_MS));
}
function backgroundBusy(session, header, pane, now = Date.now()) {
  return awaitsWork(session?.background, now) && sessionLiveOwned(session, pane, header, now);
}
// A Claude session that runs in a window of its own, outside Harbor, says what it
// is doing itself: { status, waitingFor }. It can only be answered where it runs.
function outsideCue({ status, waitingFor }) {
  const where = 'in a window outside Harbor';
  if (status === 'blocked') return { kind: 'blocked', label: 'needs your answer', ariaLabel: `blocked: needs your answer ${where}`, tooltip: `Waiting ${waitingFor ? `(${waitingFor}) ` : ''}${where}`, where };
  if (status === 'working') return { kind: 'running', label: 'Working', ariaLabel: `running ${where}`, where };
  return { kind: 'ready', label: 'ready', ariaLabel: `ready ${where}`, where };
}

function runStateCue(session = {}, pane, header, now = Date.now()) {
  session ||= {};
  if (session.outside && !pane && !session.isLive && !header?.blocked) return outsideCue(session.outside);
  const alive = sessionLiveOwned(session, pane, header, now);
  // A delayed transcript update can describe the previous turn. A live
  // direct connection carries the CLI's current state for this same process.
  const directIdle = session.claudeLine && session.agentStatus === 'idle';
  if (header?.blocked || alive && (session.agentStatus === 'blocked' || session.waits)) return { kind: 'blocked', label: 'needs your answer', ariaLabel: 'blocked: needs your answer' };
  // A Codex turn is open until Codex writes its end (delegations-worker.js). Whoever has the window's own header reads
  // that end at once, and the list up to a minute later, so where there is a header it is believed.
  const codexTurn = !header && session.background?.turnOpen;
  if (alive && !directIdle && (header?.working || session.agentStatus === 'working' || codexTurn || freshWorking(session.background, now))) {
    const verb = header?.workingText || header?.text || 'Working';
    return { kind: 'running', label: verb, ariaLabel: `running: ${verb}` };
  }
  if (alive && backgroundBusy(session, header, pane, now)) {
    const tasks = awaitedTasks(session.background, now);
    const agents = tasks.filter((t) => t.delegated || t.kind === 'agent').length;
    const label = agents ? `waiting on ${agents} agent${agents === 1 ? '' : 's'}`
      : tasks.length && tasks.every((t) => t.kind === 'monitor') ? 'watching'
        : tasks.length ? `${tasks.length} task${tasks.length === 1 ? '' : 's'} running` : 'finishing background work';
    const tooltip = tasks.map((t) => `${t.description} (${t.delegated ? 'agent' : t.kind}, ${now - t.startedMs < 60000 ? '<1m' : `${Math.floor((now - t.startedMs) / 60000)}m`})`).join('\n');
    return { kind: 'background', label, ariaLabel: `background: ${label}`, tooltip };
  }
  return alive ? { kind: 'ready', label: 'ready', ariaLabel: 'ready' } : null;
}
module.exports = { processAliveFromEvidence, sessionLiveOwned, neverEnds, awaitsWork, backgroundBusy, runStateCue };
