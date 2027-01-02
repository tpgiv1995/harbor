'use strict';

const { randomBytes } = require('node:crypto');
const token = () => randomBytes(12).toString('hex');
const no = reason => ({ ok: false, reason });
const valid = text => typeof text === 'string' && text.trim().length > 0;
const provisional = id => /^(?:live|pane):([^:]+)$/.exec(id || '')?.[1];
const matches = (a, b) => a && b && a.paneId === b.paneId && a.provider === b.provider &&
  (a.sessionId === b.sessionId || provisional(a.sessionId) === a.paneId);
const modes = new Set(['background', 'watch']);
const expired = 'Screen control ended. Do not repeat an action or start another job.';
const uncertain = 'Stopped during the step. It may have completed. Do not repeat it or claim a result you did not observe.';
const moved = 'That session changed. Open the current chat and try again.';
const notLive = 'Open a live chat first.';
const endings = {
  stop: 'Screen control stopped.',
  keyboard: 'Screen control stopped when you typed.',
  mouse: 'Screen control stopped when you used the mouse.',
  escape: 'Esc stopped screen control.',
  focus: 'Screen control stopped when the front window changed.',
  expired: 'Screen control stopped after five minutes.',
  lost: 'Screen control stopped because the window or session changed.',
  turn: 'Screen control ended with the turn.',
};
const busy = 'Another window is already in use. Stop that task first.';

function message(job, spoken) {
  return '[Harbor screen job ' + job.id + ', ' + job.mode + (spoken ? ', spoken' : '') + '] ' +
    'Use the portal server screen yourself. Search the single word portal if needed. Use invoke with ' +
    '{"server":"screen","tool":"observe","args":{"job":"' + job.id + '"}}. ' +
    'For act put job, frame, action, target (the control label plus its row name for repeated buttons), and ' +
    (job.mode === 'background' ? 'ref from the controls in args.' : 'x and y in args, using pixels from the upper left of the picture.') +
    ' Observe before each action. Call finish with job as soon as done or blocked. Stay in this window. ' +
    'No passwords, sending, purchasing, or deleting. Use only this tool for the screen. Never retry a stopped action.\n' + job.task;
}

// Requests carry no rights. The local window alone can trade a fresh list
// selection for a pass, valid for one live pane, one app, and one job.
function createScreen({ configured, eligible = () => true, target, fromPane, windows, launch, deliver, stateChanged, now = Date.now }) {
  let running = null, choice = null, closed = false, ended = null;
  const requests = new Map();
  const notice = () => stateChanged?.({});
  const active = job => job === running && !closed && now() < job.until;
  const check = () => {
    if (running && !active(running)) end(running, 'expired');
  };
  function current(id) {
    const pane = provisional(id);
    return pane ? fromPane(pane) || id : id;
  }
  function pendingFor(id) {
    if (requests.has(id)) return requests.get(id);
    for (const [key, request] of requests) {
      if (provisional(key) && current(key) === id) {
        requests.delete(key);
        requests.set(id, request);
        return request;
      }
    }
    return null;
  }
  async function bound(job) {
    const row = await target(job.row.sessionId);
    if (!active(job) || !matches(job.row, row)) return false;
    // A new pane acquires a real session id after its first message. Pin
    // that id immediately so a later clear or resume cannot reuse the pass.
    job.row = row;
    return true;
  }
  function end(job, cause, message) {
    if (!job || job !== running) return;
    running = null;
    if (cause && !closed) ended = { sessionId: job.row.sessionId, id: token(), reason: message || endings[cause] || endings.lost };
    clearTimeout(job.timer);
    job.abort.abort();
    job.driver?.close();
    notice();
  }
  function submitted(sessionId, paneId) {
    const row = running?.row;
    if (row && (row.sessionId === sessionId || row.paneId === paneId || row.paneId === provisional(sessionId))) end(running, 'turn');
  }
  function interrupt(paneId) {
    if (running?.row.paneId === paneId) end(running, 'stop');
  }
  function status(paneId, state) {
    const job = running;
    if (!job || job.row.paneId !== paneId) return;
    if (state === 'unknown') return end(job, 'lost');
    if (!job.sending) return;
    if (state === 'working') job.inTurn = true;
    if (job.inTurn && (state === 'idle' || state === 'done')) end(job, 'turn');
  }
  function state(sessionId) {
    check();
    const request = pendingFor(sessionId);
    const pending = request ? request.card : null;
    return { ok: true, configured: configured && !closed, eligible: !closed && !!sessionId && eligible(sessionId), pending,
      ended: ended && current(ended.sessionId) === sessionId ? { id: ended.id, reason: ended.reason } : null,
      running: running && { sessionId: running.row.sessionId, app: running.window.app, title: running.window.title,
        provider: running.row.provider, mode: running.mode, starting: !running.driver, until: running.until } };
  }
  async function begin(opts) {
    const { sessionId, mode, spoken } = opts;
    if (running) return no(busy);
    const list = choice;
    if (!list || list.id !== opts.choice || sessionId !== current(list.row.sessionId) ||
        now() >= list.until || !modes.has(mode)) return no('Choose a window again.');
    choice = null;
    const window = list.windows.find(w => w.id === opts.window);
    if (!window) return no('Choose an open window.');
    if (spoken && (!window.preferred || window.remote || mode !== 'watch')) return no('Choose a window and press Start.');
    if (window.remote && mode !== 'watch') return no('Choose Watch for a remote app.');
    const pending = pendingFor(sessionId);
    if ((pending || opts.request) && (!pending || pending.card.id !== opts.request ||
        !matches(pending.row, list.row) || (pending.card.mode && pending.card.mode !== mode))) return no('Review the request first.');
    const task = pending ? pending.card.task : opts.task;
    if (!valid(task)) return no('Describe the task.');
    const job = {
      id: token(), mode, window, task, row: list.row, until: now() + 300000,
      abort: new AbortController(), frame: null, working: false,
    };
    running = job;
    ended = null;
    job.timer = setTimeout(() => end(job, 'expired'), 300000);
    job.timer.unref?.();
    notice();
    const cancel = reason => { end(job); return no(reason); };
    try {
      if (!await bound(job)) return cancel(moved);
      if (job.row.working) return cancel('Wait for this turn to finish, then start the task.');
      const driver = await launch({ window, mode, provider: job.row.provider, signal: job.abort.signal, stopped: cause => end(job, cause || 'lost') });
      if (!active(job)) { driver.close(); return cancel(expired); }
      job.driver = driver;
      if (!await bound(job)) return cancel(moved);
      if (job.row.working) return cancel('Wait for this turn to finish, then start the task.');
      notice();
      job.sending = true;
      const sent = await deliver(job.row, message(job, !pending && spoken));
      if (sent !== true && (!sent?.ok || sent.paneId !== job.row.paneId)) return cancel('Check the chat. Screen control stopped.');
      if (pending && requests.get(sessionId) === pending) { requests.delete(sessionId); notice(); }
      return { ok: true };
    } catch (error) { return cancel(error.userMessage || 'Could not start. Check that the app is still open and ready.'); }
  }
  async function owner(opts = {}) {
    check();
    const { action } = opts;
    const sessionId = current(opts.sessionId);
    if (action === 'get') return state(sessionId);
    if (action === 'dismiss') {
      if (ended && current(ended.sessionId) === sessionId && ended.id === opts.id) { ended = null; notice(); }
      return { ok: true };
    }
    if (action === 'stop') { end(running, 'stop'); choice = null; return { ok: true }; }
    if (!configured || closed) return no('Set up screen control on this computer first.');
    if (action === 'decline') {
      if (running?.row.sessionId === sessionId) return no(busy);
      if (!opts.request || pendingFor(sessionId)?.card.id !== opts.request) return no('This request changed.');
      requests.delete(sessionId);
      choice = null;
      notice();
      return { ok: true };
    }
    if (action === 'cancel') {
      if (choice?.id === opts.choice) choice = null;
      return { ok: true };
    }
    if (action === 'start') return begin({ ...opts, sessionId });
    if (action !== 'choose' || !valid(sessionId)) return no(notLive);
    if (running) return no(busy);
    choice = null;
    try {
      const row = await target(sessionId);
      if (!row) return no(notLive);
      const entries = await windows();
      if (closed || running) return no(busy);
      choice = { id: token(), windows: entries, row, until: now() + 120000 };
      return { ok: true, id: choice.id, windows: entries.map(({ id, title, app, remote, preferred }) => ({ id, title, app, remote: !!remote, preferred: !!preferred })) };
    } catch { return no('Could not list windows. Check the screen setup.'); }
  }

  async function agent(pane, tool, args = {}) {
    check();
    if (!configured || closed || !pane || !args || typeof args !== 'object') return no(expired);
    if (tool === 'request') {
      const { task, app, mode } = args;
      if (!valid(task) || !valid(app) || (mode !== undefined && !modes.has(mode))) return no('Describe the app and task.');
      const sessionId = fromPane(pane);
      const row = sessionId && await target(sessionId);
      if (closed || !row || row.paneId !== pane) return no(notLive);
      if (running) return no(busy);
      if (pendingFor(sessionId)) return no('A request is already waiting in this chat.');
      requests.set(sessionId, { row, card: { id: token(), task, app, mode } });
      notice();
      return { ok: true, status: 'Waiting in Harbor. End your turn now. Permission comes as a new message.' };
    }
    const job = running;
    if (!job || !job.driver || job.row.paneId !== pane || job.id !== args.job) return no(expired);
    if (tool === 'finish') { end(job); return { ok: true }; }
    if (tool !== 'act' && tool !== 'observe') return no('Unknown operation.');
    if (job.working) return no('Wait for the previous step to finish.');
    if (tool === 'act' && (!job.frame || job.frame !== args.frame || !valid(args.target))) return no('Observe again and name the target.');
    job.inTurn = true;
    job.working = true;
    job.frame = null;
    try {
      if (!await bound(job)) {
        end(job, 'lost');
        return no(expired);
      }
      const result = tool === 'act' ? await job.driver.act(args) : await job.driver.observe();
      if (!active(job)) return no(tool === 'act' ? uncertain : expired);
      if (result.ok === false) { end(job); return result; }
      if (tool === 'act') return { ...result, ok: true };
      if (valid(result.title) && result.title !== job.window.title) {
        job.window.title = result.title;
        notice();
      }
      job.frame = token();
      return { ...result, ok: true, frame: job.frame };
    } catch (error) {
      if (tool === 'act' && error.refresh && active(job)) return no(error.userMessage);
      end(job, 'lost', error.userMessage);
      return no(error.userMessage || (tool === 'act' ? uncertain : expired));
    } finally { job.working = false; }
  }
  function drop(pane) {
    for (const [id, request] of requests) {
      if (request.row.paneId === pane) { requests.delete(id); notice(); }
    }
    if (choice?.row.paneId === pane) choice = null;
    if (running?.row.paneId === pane) end(running);
  }
  function close() {
    closed = true;
    choice = null;
    requests.clear();
    end(running);
  }
  return { owner, agent, drop, close, interrupt, status, submitted };
}
module.exports = { createScreen, message };
