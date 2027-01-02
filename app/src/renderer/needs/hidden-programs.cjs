'use strict';

// What the Computer card says about the browsers agents run (HiddenPrograms.jsx draws it, main/providers/
// hidden-programs.js finds them): one row for each session, in the words of somebody who never started one.

const size = (mb) => (mb < 1000 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`);
const many = (n, one, more) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;

function groups(items, sessions, known = []) {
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
  const order = (row) => { const at = known.indexOf(row.key); return at < 0 ? known.length : at; };
  const memory = (row) => row.items.reduce((sum, item) => sum + item.memoryMB, 0);
  // A row keeps its place while the card is open, so nothing moves from under the pointer.
  return [...rows.values()].map((row) => ({ ...row, memoryMB: memory(row) }))
    .sort((a, b) => order(a) - order(b) || b.memoryMB - a.memoryMB)
    .map((row) => describe(row));
}

function describe({ key, session, items, memoryMB }) {
  const first = items[0];
  const linux = first.kind === 'linux';
  const folder = first.folder?.split(/[\\/]/).pop();
  const hidden = items.filter((item) => item.kind === 'browser' && item.hidden);
  const shown = items.filter((item) => item.kind === 'browser' && !item.hidden);
  const phones = items.filter((item) => item.kind === 'emulator');
  const busy = items.reduce((sum, item) => sum + (item.cpuPct || 0), 0);
  const scripts = [...new Set(items.map((item) => item.script).filter(Boolean))];
  const pages = items.reduce((sum, item) => sum + (item.open?.count || 0), 0);
  return {
    key, session, memoryMB, linux,
    title: linux ? first.name : session ? session.title || session.project
      : first.hidden || first.sessions.length ? folder || scripts[0] || 'Unknown' : `${first.name} your agents share`,
    project: linux ? 'computer' : session?.project || folder || 'home',
    what: [
      hidden.length && many(hidden.length, 'hidden browser', 'hidden browsers'),
      shown.length && session && many(shown.length, 'browser with a window', 'browsers with a window'),
      phones.length && many(phones.length, 'Android emulator', 'Android emulators'),
      items.some((item) => item.open) && (pages ? many(pages, 'page open', 'pages open') : 'no pages open'),
      linux && (session ? `used by ${session.title || session.project}` : 'Android test phones and Linux tools run in here'),
      scripts.length > 0 && scripts.slice(0, 2).join(', ') + (scripts.length > 2 ? ` and ${scripts.length - 2} more` : ''),
      !session && first.sessions.length > 0 && !linux && 'its session is not in your list',
    ].filter(Boolean),
    busy: Math.round(busy),
    since: Math.min(...items.map((item) => item.startedAt)),
    pages: items.flatMap((item) => item.open?.tabs || []),
    closes: hidden.map((item) => item.id),
  };
}

function since(ms, now = Date.now()) {
  const at = new Date(ms);
  return at.toDateString() === new Date(now).toDateString()
    ? at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function summary(items) {
  const hidden = items.filter((item) => item.kind === 'browser' && item.hidden);
  return { count: hidden.length, memoryMB: hidden.reduce((sum, item) => sum + item.memoryMB, 0) };
}

module.exports = { groups, since, size, summary, many };
