'use strict';

// When a usage window resets, in the two forms the rail needs: the compact
// inline badge and the full hover tooltip.
//
// Pat asked for the weekly reset TIME (2026-07-27): the meters showed a bare
// date ("7/31"), so a weekly window that reset at 8pm looked like it reset at
// some unknown moment on the 31st, and planning a long run around it meant
// guessing. The reset instant was never missing from the data: usage.js has
// carried `weeklyResetsAt` as full epoch seconds all along (the statusline tee
// and the OAuth endpoint both supply date AND time), and only the renderer
// threw the time away. So this is a formatting fix, not a plumbing one.
//
// Label and tooltip are built HERE, together, for the same reason the slash
// colouring and its badge share one classifier: two formatters drift, and a
// badge that disagrees with its own tooltip is worse than either alone.

const MS = 1000;

// "8pm", "3:30pm" — minutes only when they carry information, lowercase
// meridiem, no space. The rail clips its own content (it is deliberately
// overflow-proof), so every character has to earn its place.
function clockText(date) {
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const meridiem = hours < 12 ? 'am' : 'pm';
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  const mm = minutes ? `:${String(minutes).padStart(2, '0')}` : '';
  return `${hour12}${mm}${meridiem}`;
}

function dateText(date) {
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

// How far out the reset is, in the coarsest unit that is still honest. Used in
// the tooltip only: "in 4d 2h" answers "can I start a long run?" faster than a
// wall-clock time the reader has to subtract from.
function relativeText(resetsAtMs, nowMs) {
  const deltaMs = resetsAtMs - nowMs;
  if (deltaMs <= 0) return 'now';
  const minutes = Math.floor(deltaMs / (60 * MS));
  if (minutes < 60) return `in ${Math.max(1, minutes)}m`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) return restMinutes ? `in ${hours}h ${restMinutes}m` : `in ${hours}h`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `in ${days}d ${restHours}h` : `in ${days}d`;
}

// The inline badge. A 5-hour window always resets today or tomorrow, so its
// time alone is unambiguous; a weekly window is days out, so it needs the date
// AND the time, which is the whole point of this module.
function resetBadge(resetsAt, { window = 'weekly', nowMs = Date.now() } = {}) {
  if (!resetsAt) return '';
  const date = new Date(resetsAt * MS);
  if (Number.isNaN(date.getTime())) return '';
  const clock = clockText(date);
  if (window === 'fiveHour') {
    // Past midnight the 5-hour reset is on a different DAY, and a bare "1am"
    // reads as thirteen hours ago instead of an hour from now.
    const sameDay = new Date(nowMs).toDateString() === date.toDateString();
    return sameDay ? clock : `${dateText(date)} ${clock}`;
  }
  return `${dateText(date)} ${clock}`;
}

const WINDOW_LABEL = { fiveHour: '5-hour window', weekly: 'weekly window' };

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// How long ago a reading was taken, coarsest honest unit: "40m ago", "13h ago".
function ageText(updatedAt, nowMs = Date.now()) {
  const time = typeof updatedAt === 'number' ? updatedAt : Date.parse(updatedAt);
  if (!Number.isFinite(time)) return 'at an unknown time';
  const minutes = Math.max(0, Math.floor((nowMs - time) / (60 * MS)));
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

// The percentage as every plan surface prints it. A STALE reading (usage.js
// `stale`, 2026-11-23) is a floor, because usage within a window only goes up,
// so it carries a "+": "20%+" reads as "at least 20%". This is the Claude C
// case, where the rail said 20% for two days while the plan sat at 99%. At or
// past 100% the plus says nothing more and is left off.
function usageText(pct, { stale = false, empty = '--' } = {}) {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return empty;
  const shown = Math.round(pct);
  return stale && shown < 100 ? `${shown}%+` : `${shown}%`;
}

// The hover text: the same instant spelled out, plus how far away it is. Never
// invents a percentage; when the percent is unknown the tooltip says so rather
// than implying zero. A stale reading says it is a floor, how old it is, why no
// newer one exists, and when Harbor may read again.
function resetTooltip({
  window = 'weekly',
  pct = null,
  resetsAt = null,
  rolled = false,
  stale = false,
  updatedAt = null,
  staleReason = null,
  nextReadAt = null,
  nowMs = Date.now(),
} = {}) {
  const parts = [WINDOW_LABEL[window] || WINDOW_LABEL.weekly];
  const known = typeof pct === 'number' && Number.isFinite(pct);
  parts.push(!known
    ? 'usage not reported yet'
    : stale ? `at least ${Math.round(pct)}% used` : `${Math.round(pct)}% used`);
  if (resetsAt) {
    const date = new Date(resetsAt * MS);
    if (!Number.isNaN(date.getTime())) {
      const when = `${WEEKDAYS[date.getDay()]} ${MONTHS[date.getMonth()]} ${date.getDate()} at ${clockText(date)}`;
      parts.push(`resets ${when} (${relativeText(date.getTime(), nowMs)})`);
    }
  }
  if (rolled) parts.push('window already reset; nothing used since');
  if (stale && known) {
    parts.push(`last read ${ageText(updatedAt, nowMs)}, so it may be higher now`);
    if (staleReason) parts.push(staleReason);
    const next = nextReadAt ? new Date(nextReadAt) : null;
    if (next && !Number.isNaN(next.getTime()) && next.getTime() > nowMs) {
      parts.push(`next read after ${resetBadge(next.getTime() / MS, { window: 'fiveHour', nowMs })}`);
    }
  }
  return parts.join(' · ');
}

// A PLAN'S LOGIN HAS ITS OWN END DATE, AND EVERY PLAN SURFACE SAYS IT FROM HERE
// (2026-12-19, Pat: "my plans are expiring like within 24 hours"). Claude ends
// every CLI login a fixed time after sign-in, about four weeks (the sign-in
// answer's `refresh_token_expires_in`, which the CLI saves as
// `refreshTokenExpiresAt`), and using the plan does not move it: the refresh
// token changes on every renewal while the end date never does. Pat's newer
// plans were all signed in between Nov 15 and Nov 24, so from Dec 13 one or two
// of them ended every day, each found only when a session answered "Login
// reached its time limit · Please run /login". The CLI warns three days ahead
// ("Your login expires in N days"), but only in its own terminal status area,
// which Harbor's conversation windows never show, and the rail drew an ended
// plan exactly like one whose last usage read had failed ("0%+"). `login` is
// usage.js's `{ endsAt, ended, workingUntil }`; the window matches the CLI's.
const LOGIN_WARN_MS = 3 * 24 * 60 * 60 * MS;

function whenText(ms) {
  const date = new Date(ms);
  return `${WEEKDAYS[date.getDay()]} ${MONTHS[date.getMonth()]} ${date.getDate()} at ${clockText(date)}`;
}

// null when there is nothing to say; otherwise the state ('ended' or
// 'ending'), the short form a rail row has room for, and the full sentence.
function loginNotice(login, nowMs = Date.now()) {
  if (!login || typeof login !== 'object') return null;
  const endsAt = typeof login.endsAt === 'number' && Number.isFinite(login.endsAt) ? login.endsAt : null;
  if (login.ended || (endsAt !== null && endsAt <= nowMs)) {
    const at = endsAt !== null && endsAt <= nowMs ? ` on ${whenText(endsAt)}` : '';
    const workingUntil = typeof login.workingUntil === 'number' && login.workingUntil > nowMs ? login.workingUntil : null;
    return {
      state: 'ended',
      short: 'Signed out · run /login',
      text: [
        `Signed out: this plan's login ended${at}. Claude ends every login about four weeks after sign-in, however much the plan is used.`,
        workingUntil ? `Sessions on it keep working until about ${resetBadge(workingUntil / MS, { window: 'fiveHour', nowMs })}, then stop.` : null,
        'Start a session on this plan and run /login.',
      ].filter(Boolean).join(' '),
    };
  }
  if (endsAt === null || endsAt - nowMs > LOGIN_WARN_MS) return null;
  return {
    state: 'ending',
    short: `Login ends ${resetBadge(endsAt / MS, { window: 'fiveHour', nowMs })} · /login`,
    text: `Login ends ${whenText(endsAt)} (${relativeText(endsAt, nowMs)}). Claude ends every login about four weeks after sign-in, however much the plan is used. Run /login in a session on this plan before then to start a new four weeks.`,
  };
}

module.exports = { resetBadge, resetTooltip, usageText, ageText, clockText, relativeText, loginNotice, LOGIN_WARN_MS };
