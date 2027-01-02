'use strict';

// What the Computer card says about the browsers agents run (HiddenPrograms.jsx draws it, main/providers/
// hidden-programs.js finds them): a heading for each session and a line for each of its browsers, in the words of
// somebody who never started one. What nobody has used for the longest time stands first: that is what can go.

const IDLE_MS = 10 * 60_000; // no command for this long: an agent at work sends several a minute

const size = (mb) => (mb < 1000 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`);
const many = (n, one, more) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;
const busy = (pct) => pct >= 1 && `${Math.round(pct)}% CPU`;

function since(ms, now = Date.now()) {
  const at = new Date(ms);
  return at.toDateString() === new Date(now).toDateString()
    ? at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function lastUse(item, now = Date.now()) {
  if (!Number.isFinite(item.usedAt)) return `Open since ${since(item.startedAt, now)}`;
  const minutes = Math.floor((now - item.usedAt) / 60_000);
  if (minutes < 1) return 'In use';
  if (minutes < 60) return `Last used ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `Last used ${hours < 48 ? `${hours} h` : many(Math.floor(hours / 24), 'day', 'days')} ago`;
}

const closable = (item) => item.kind === 'browser' && item.hidden;
const isIdle = (item, now) => closable(item) && Number.isFinite(item.usedAt) && now - item.usedAt >= IDLE_MS;

function groups(items, sessions, { known = [], now = Date.now() } = {}) {
  const byPane = new Map();
  for (const session of sessions.values()) if (session.paneId) byPane.set(session.paneId, session);
  const rows = new Map();
  for (const item of items) {
    // The nearest agent first; a helper Harbor does not list falls back to the session that started it.
    const session = item.sessions.map((id) => sessions.get(id)).find(Boolean) || byPane.get(item.pane) || null;
    const owner = session?.id || item.sessions[0];
    const key = item.kind === 'linux' ? 'linux' : owner ? 'session:' + owner : item.hidden ? 'folder:' + item.folder : item.id;
    if (!rows.has(key)) rows.set(key, { key, session, items: [] });
    rows.get(key).items.push(item);
  }
  // A row keeps its place while the card is open, so nothing moves from under the pointer.
  const place = (key) => { const at = known.indexOf(key); return at < 0 ? known.length : at; };
  const unused = (item) => (isIdle(item, now) ? now - item.usedAt : 0);
  for (const row of rows.values()) {
    row.memoryMB = row.items.reduce((sum, item) => sum + item.memoryMB, 0);
    row.unused = Math.max(...row.items.map(unused));
    row.items.sort((a, b) => place(a.id) - place(b.id) || unused(b) - unused(a) || b.memoryMB - a.memoryMB);
  }
  return [...rows.values()]
    .sort((a, b) => place(a.key) - place(b.key) || b.unused - a.unused || b.memoryMB - a.memoryMB)
    .map((row) => describe(row, now));
}

function describe({ key, session, items, memoryMB }, now) {
  const first = items[0];
  const linux = first.kind === 'linux';
  const shared = !linux && !session && !first.hidden && !first.sessions.length;
  const folder = first.folder?.split(/[\\/]/).pop();
  const row = {
    key, session, memoryMB, linux, note: [], lines: [], closes: [], pages: [],
    title: linux ? first.name : session ? session.title || session.project
      : shared ? `${first.name} your agents share` : folder || items.map((item) => item.script).find(Boolean) || 'Unknown',
    project: linux ? 'computer' : session?.project || folder || 'home',
  };
  if (linux || shared) {
    const pages = first.open?.count || 0;
    return { ...row, pages: first.open?.tabs || [], note: [
      linux ? session ? `Used by ${session.title || session.project}` : 'Android test phones and Linux tools run in here'
        : first.open && (pages ? `${many(pages, 'page', 'pages')} open` : 'No pages open'),
      `since ${since(first.startedAt, now)}`, busy(first.cpuPct),
    ].filter(Boolean) };
  }
  return { ...row,
    note: !session && first.sessions.length ? ['Its session is not in your list'] : [],
    closes: items.filter(closable).map((item) => item.id),
    lines: items.map((item) => ({
      id: item.id,
      name: item.script || item.name,
      kind: item.kind === 'emulator' ? item.name : item.hidden ? null : 'has a window',
      use: [lastUse(item, now), busy(item.cpuPct)].filter(Boolean).join(' · '),
      idle: isIdle(item, now),
      memoryMB: item.memoryMB,
      pages: item.open?.tabs || [],
      closes: closable(item) ? [item.id] : [],
    })) };
}

function summary(items, now = Date.now()) {
  const add = (list) => ({ count: list.length, memoryMB: list.reduce((sum, item) => sum + item.memoryMB, 0), ids: list.map((item) => item.id) });
  return { hidden: add(items.filter(closable)), idle: add(items.filter((item) => isIdle(item, now))) };
}

module.exports = { IDLE_MS, groups, lastUse, since, size, summary, many };
