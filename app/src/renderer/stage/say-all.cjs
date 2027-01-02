'use strict';

// ONE MESSAGE TO SEVERAL OPEN SESSIONS ("Losing wifi" and "I'm back" in the message box's Commands list): who is listed,
// who is ticked, what the button says and what happens to each session. SayAll.jsx draws it. Nothing here types: a
// send is the command bar's own send to one session, handed in and called in turn, and it never wakes a session.

const { subSessionReadOnly } = require('../../shared/sub-sessions.cjs');
const { isOrchestrationCwd } = require('../../shared/sidebar-model.cjs');
const { runStateCue, backgroundBusy } = require('../../shared/session-run-state.cjs');

const KINDS = {
  wifi: {
    title: 'Losing wifi',
    text: "I'm about to lose wifi. Get to a safe stopping point in the next couple of minutes: save and commit your work, "
      + "write down exactly where you are and what comes next, and don't start anything that needs the network. Let "
      + 'anything nearly done finish, and see to the agents and jobs you started so as little as possible dies. Jobs '
      + "running on other machines can keep going. Reply in one line when you're ready.",
  },
  back: {
    title: "I'm back",
    text: "I'm back online. Check what is still running and what died while I was away (a dropped connection or a "
      + "computer restart), restart what died and is still needed, and pick up where you left off. Don't start "
      + "anything extra. Tell me in a line or two what you're on, and only ask if you're blocked.",
  },
};

// A "Losing wifi" this soon after another, with no "I'm back" between, is the same trip: its sessions are added.
const SAME_TRIP_MS = 60 * 60 * 1000;
// How long a send is waited for before the next session's starts beside it.
const PATIENCE_MS = 8000;

const count = (n, word) => `${Number(n).toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const sendLabel = (n) => `Send to ${count(n, 'session')}`;

// --- who is listed -----------------------------------------------------------

const isWorker = (session) => subSessionReadOnly(session) || Boolean(!session.railPromoted
  && (session.isChildTask || isOrchestrationCwd({ cwd: session.cwd, label: session.project })));

const titleOf = (session) => (session.isChildTask && session.childTitle ? session.childTitle : session.title)
  || session.firstPrompt || session.project || 'Untitled session';

const provisional = (id) => /^(pane|live):/.test(id);
const capital = (words) => words.charAt(0).toUpperCase() + words.slice(1);

// The light and the words beside a row: the same four lights as the rail (sidebar/rail-status.cjs).
function stateOf({ blocked, working, jobs, cue, light }) {
  if (blocked) return { light: 'blocked', label: 'Needs you' };
  if (working) return { light: 'running', label: 'Working' };
  if (jobs) return { light: 'running', label: cue?.kind === 'background' ? capital(cue.label) : 'Background work' };
  if (light?.kind === 'blocked') return { light: 'blocked', label: 'Needs you' };
  if (light?.kind === 'running') return { light: 'running', label: 'Working' };
  if (light?.kind === 'asleep') return { light: 'asleep', label: 'Idle' };
  return { light: 'ready', label: light?.unseen ? 'Finished' : 'Ready' };
}

// sessions: Map id -> rail row. The rest answers for one session: paneOf, headerOf, lightOf (railStatus), blocked
// (it waits for an answer), elsewhere (another client holds its terminal), outside (it runs outside Harbor).
// `open` is every session with a live window of its own, workers left out; `closed` is what stands on the stage, or
// was told the last time, and has none.
function roster({ sessions, tiles = [], told = null, kind, paneOf, headerOf = () => null, lightOf = () => null,
  blocked = () => false, elsewhere = () => false, outside = () => false, now = Date.now() }) {
  const slot = new Map(tiles.map((tile, i) => [tile.sessionId, Number.isInteger(tile.slot) ? tile.slot : i]));
  const panes = new Map();
  for (const session of sessions.values()) {
    // The window first: nearly every row of a long history has none, and this runs on each push while the panel is open.
    if (!session?.id || session.isWindowsEra) continue;
    const pane = paneOf(session);
    if (!pane?.paneId || isWorker(session)) continue;
    // Two rows can name one window for a moment (a new session getting its id, a /clear): the list's own row wins
    // over a remembered link, and a real id over a provisional one.
    const rank = (provisional(session.id) ? 0 : 2) + (session.paneId === pane.paneId ? 1 : 0);
    const held = panes.get(pane.paneId);
    if (held && held.rank >= rank) continue;
    panes.set(pane.paneId, { rank, session, pane });
  }
  const open = [...panes.values()].map(({ session, pane }) => {
    const header = headerOf(session);
    const cue = runStateCue(session, null, header, now);
    const waits = blocked(session);
    const working = Boolean(header?.working) || cue?.kind === 'running';
    const jobs = backgroundBusy(session, header, pane, now);
    return {
      key: pane.paneId, id: session.id, paneId: pane.paneId, project: session.project, title: titleOf(session),
      working, jobs, state: stateOf({ blocked: waits, working, jobs, cue, light: lightOf(session) }),
      skip: waits ? 'A question is open in its window' : elsewhere(pane) ? 'Another client controls its terminal' : null,
      slot: slot.get(session.id) ?? Infinity, activeMs: session.lastActiveMs || 0,
    };
  }).sort((a, b) => (a.slot === b.slot ? b.activeMs - a.activeMs || a.id.localeCompare(b.id) : a.slot - b.slot));

  const openIds = new Set(open.map((row) => row.id));
  const openPanes = new Set(open.map((row) => row.paneId));
  const trip = kind === 'back' ? told?.sessions || [] : [];
  const toldPane = new Map(trip.map((one) => [one.id, one.paneId]));
  const closed = [];
  for (const id of new Set([...tiles.map((tile) => tile.sessionId), ...trip.map((one) => one.id)])) {
    const session = sessions.get(id);
    if (!session || openIds.has(id) || openPanes.has(toldPane.get(id)) || session.isWindowsEra || isWorker(session)) continue;
    // A window that already shows the session under its newer id.
    if (paneOf(session)?.paneId) continue;
    closed.push({
      id, project: session.project, title: titleOf(session),
      why: outside(session) ? 'Running outside Harbor' : session.dormant ? 'Sleeping' : 'Closed',
    });
  }
  return { open, closed };
}

// --- who is ticked -----------------------------------------------------------

const wasTold = (told, row) => told.sessions.some((one) => one.id === row.id || (one.paneId && one.paneId === row.paneId));

// Keys of the rows that start ticked. "I'm back" goes to who was told about the wifi; with no such record, and for
// "Losing wifi", to who is working or has jobs in the background.
function defaultTicks(kind, open, told) {
  const pick = kind === 'back' && told?.sessions?.length ? (row) => wasTold(told, row) : (row) => row.working || row.jobs;
  return open.filter(pick).map((row) => row.key);
}

function addTold(record, row, now = Date.now()) {
  const same = record && !record.answered && now - record.at < SAME_TRIP_MS;
  const before = same ? record.sessions.filter((one) => one.id !== row.id && one.paneId !== row.paneId) : [];
  return { at: now, answered: false, sessions: [...before, { id: row.id, paneId: row.paneId }] };
}
const answerTold = (record) => (record ? { ...record, answered: true } : record);

// --- what is remembered ------------------------------------------------------

const TOLD_KEY = 'harbor-say-all.told';
const textKey = (kind) => `harbor-say-all.${kind}`;

function loadText(kind, store) {
  try { return store.getItem(textKey(kind)) || KINDS[kind].text; } catch { return KINDS[kind].text; }
}
// Only words that differ are kept, so the usual ones can still get better and an emptied box comes back filled.
function saveText(kind, text, store) {
  try {
    if (!text.trim() || text === KINDS[kind].text) store.removeItem(textKey(kind));
    else store.setItem(textKey(kind), text);
  } catch { /* storage full or blocked: this edit is for this panel only */ }
}
function loadTold(store) {
  try {
    const record = JSON.parse(store.getItem(TOLD_KEY));
    return Array.isArray(record?.sessions) && record.sessions.length ? record : null;
  } catch { return null; }
}
function saveTold(record, store) {
  try { store.setItem(TOLD_KEY, JSON.stringify(record)); } catch { /* "I'm back" falls back to who is working */ }
}

// --- what happens to each ----------------------------------------------------

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// The send's own reason is written for its window, with the terminal in view. In a list one plain line is enough.
const inShort = (reason) => (/already has text or an attachment/.test(reason) ? 'Something is already typed in its box. Send or clear it there first' : reason);

// One session after another, in the list's order. `skip` is asked at the moment of its turn; a refusal is reported
// with its reason and the next one goes on; nothing is sent twice. A send that takes longer than `patienceMs`
// (a busy pane, a window still starting) keeps going while the next one starts.
async function sendInTurn(keys, { skip, send, report, stopped = () => false, patienceMs = PATIENCE_MS, pause = wait }) {
  const under = [];
  for (const key of keys) {
    if (stopped()) { report(key, { state: 'skipped', reason: 'Stopped before it was sent' }); continue; }
    const why = skip(key);
    if (why) { report(key, { state: 'skipped', reason: why }); continue; }
    report(key, { state: 'sending' });
    const one = Promise.resolve()
      .then(() => send(key))
      .then((result) => (result?.ok && !result.cancelled ? { state: 'sent' } : {
        state: 'skipped',
        reason: result?.cancelled ? 'Removed from its waiting messages before it was typed' : inShort(result?.reason || 'The send failed'),
      }), (error) => ({ state: 'skipped', reason: inShort(String(error?.message || error)) }))
      .then((outcome) => report(key, outcome));
    under.push(one);
    await Promise.race([one, pause(patienceMs)]);
  }
  await Promise.all(under);
}

module.exports = {
  KINDS, PATIENCE_MS, SAME_TRIP_MS, count, sendLabel, isWorker, stateOf, roster, defaultTicks, addTold, answerTold,
  loadText, saveText, loadTold, saveTold, sendInTurn,
};
