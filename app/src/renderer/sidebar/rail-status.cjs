'use strict';

// THE FOUR STATUS LIGHTS (2026-12-29), the same in the list, a window's header, the title bar, the search and on
// the phone. In the order to act on them:
//   blocked  gold: it asks a question or wants a permission
//   running  blue: it works, or waits for its own helpers, jobs and watchers (session-run-state.cjs says which count)
//   ready    green: it finished and waits for the next message
//   asleep   a grey ring: closed, put to sleep, or seen and quiet for over an hour
// Before this a session that had sat for hours was green because its program still ran, "finished" was violet and
// background work a second, paler blue. What the light does not say, the words on it do. `unseen` marks a row that
// finished since it was last looked at, in every state: its name stands out like unread mail.

const QUIET_MS = 60 * 60 * 1000;
// When the session last did something, by its own record.
const quietSince = (session) => Math.max(session?.lastActiveMs || 0, session?.background?.lastTurnEndMs || 0) || null;

function railStatus({ runState = null, attention = null, dormant = false, sinceMs = null, now = Date.now() } = {}) {
  const where = runState?.where ? ` ${runState.where}` : '';
  const unseen = attention === 'finished';
  const light = (kind, label, detail = null) => ({ kind, label, detail, unseen });
  if (runState?.kind === 'blocked' || attention === 'blocked') return light('blocked', `Waiting on your answer${where}`);
  if (runState?.kind === 'running') {
    const verb = where ? '' : String(runState.label || '').trim();
    return light('running', verb && verb.toLowerCase() !== 'working' ? `Working: ${verb}` : `Working${where}`);
  }
  if (runState?.kind === 'background') return light('running', `Working in the background: ${runState.label}`, runState.tooltip || null);
  const news = 'Finished since you last looked';
  if (runState?.kind === 'ready') {
    if (unseen) return light('ready', `${news}${where}`);
    if (sinceMs && now - sinceMs >= QUIET_MS) return light('asleep', `Quiet for over an hour${where}`);
    return light('ready', `Ready${where}`);
  }
  const off = dormant ? 'Asleep: Harbor ended it after it sat idle. Open it to resume.' : 'Not running';
  return light('asleep', off, unseen ? news : null);
}

module.exports = { QUIET_MS, quietSince, railStatus };
