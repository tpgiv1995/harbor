'use strict';

// What the Computer card says about who uses this computer (HiddenPrograms.jsx draws it; main/providers/session-use.js
// adds it up and hidden-programs.js finds the browsers): one row for each session with its share of the processor and its
// memory, under it the scripts that use the most and every browser without a window, in the words of somebody who
// never started one. Who uses the most stands first.

const IDLE_MS = 10 * 60_000; // no command for this long: an agent at work sends several a minute

const size = (mb) => (mb < 1000 ? `${Math.round(mb)} MB` : `${(mb / 1024).toFixed(1)} GB`);
const many = (n, one, more) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;
const cpu = (pct) => (Number.isFinite(pct) ? `${Math.round(pct)}%` : '');
const QUIET = { cpuPct: 1, memoryMB: 300 }; // a session under both, without a browser, is one of "the quiet ones"
const LINE = { cpuPct: 2, memoryMB: 300 }; // and a script under both is not named
const AGENTS = ['Claude', 'Codex', 'Gemini']; // the session itself: no news unless it has grown past a gigabyte
const folderOf = (item) => { const name = item.folder?.split(/[\\/]/).filter(Boolean).pop(); return /^(windows|system32|[a-z]:)$/i.test(name || '') ? null : name; };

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

const resolve = (item, sessions, byPane) => (item.sessions || []).map((id) => sessions.get(id)).find(Boolean) || byPane.get(item.pane) || null;
const biggest = (program, totalMB) => Math.max(program.cpuPct || 0, (program.memoryMB / (totalMB || 65536)) * 100);

// The rows of the card: `loud` sessions, `quiet` ones, and what belongs to no session.
function rows(answer, sessions, { known = [], now = Date.now() } = {}) {
  const byPane = new Map();
  for (const session of sessions.values()) if (session.paneId) byPane.set(session.paneId, session);
  const made = new Map();
  const row = (item, key, facts) => {
    if (!made.has(key)) made.set(key, { key, session: null, title: '', project: 'home', note: [], cpuPct: null, memoryMB: 0, lines: [], closes: [], pages: [], programs: new Map(), items: [], ...facts });
    return made.get(key);
  };
  // The nearest agent Harbor lists owns it; a helper it does not list falls back to the session that started it.
  const owned = (item) => {
    const session = resolve(item, sessions, byPane);
    const id = session?.id || item.sessions?.[0] || (item.pane && 'pane:' + item.pane);
    const folder = folderOf(item);
    const agent = AGENTS.find((name) => item.programs?.some((program) => program.name === name));
    return id ? row(item, 'session:' + id, { session, title: session ? session.title || session.project : folder || (agent ? `A ${agent} run outside your list` : 'A run outside your list'), project: session?.project || folder || 'home' }) : null;
  };
  const add = (to, item) => { to.memoryMB += item.memoryMB; if (Number.isFinite(item.cpuPct)) to.cpuPct = (to.cpuPct || 0) + item.cpuPct; };
  const use = answer?.use;
  for (const one of use?.sessions || []) {
    const to = owned(one);
    if (!to) continue;
    add(to, one);
    for (const program of one.programs) {
      const was = to.programs.get(program.name) || { name: program.name, count: 0, cpuPct: 0, memoryMB: 0 };
      to.programs.set(program.name, { name: program.name, count: was.count + program.count, cpuPct: was.cpuPct + (program.cpuPct || 0), memoryMB: was.memoryMB + program.memoryMB });
    }
  }
  for (const item of answer?.items || []) {
    const linux = item.kind === 'linux';
    let to = linux ? null : owned(item);
    if (!to) {
      const folder = folderOf(item);
      const user = linux && resolve(item, sessions, byPane);
      const pages = item.open?.count || 0;
      if (linux) to = row(item, 'linux', { linux, title: item.name, project: 'computer', note: [user ? `Used by ${user.title || user.project}` : 'Android test phones and Linux tools', `since ${since(item.startedAt, now)}`] });
      else if (item.hidden) to = row(item, 'folder:' + item.folder, { title: folder || item.script || 'Unknown', project: folder || 'home' });
      else to = row(item, item.id, { title: `${item.name} your agents share`, pages: item.open?.tabs || [], note: [item.open && (pages ? `${many(pages, 'page', 'pages')} open` : 'No pages open'), `since ${since(item.startedAt, now)}`].filter(Boolean), shared: true });
      add(to, item);
    } else if (!use) add(to, item);
    if (!to.linux && !to.shared) to.items.push(item);
  }
  // A row keeps its place while the card is open, so nothing moves from under the pointer.
  const place = (key) => { const at = known.indexOf(key); return at < 0 ? known.length : at; };
  const unused = (item) => (isIdle(item, now) ? now - item.usedAt : 0);
  const all = [...made.values()].map(({ programs, items, ...one }) => {
    items.sort((a, b) => place(a.id) - place(b.id) || unused(b) - unused(a) || b.memoryMB - a.memoryMB);
    const scripts = one.linux || one.shared ? [] : named(programs.values(), use?.ramTotalMB);
    return { ...one,
      quiet: !items.length && !one.linux && !one.shared && !(one.cpuPct >= QUIET.cpuPct) && one.memoryMB < QUIET.memoryMB,
      closes: items.filter(closable).map((item) => item.id),
      lines: [...scripts, ...items.map((item) => ({
        id: item.id, browser: true,
        name: item.script || item.name,
        kind: item.kind === 'emulator' ? item.name : item.hidden ? 'hidden browser' : 'browser with a window',
        use: lastUse(item, now), idle: isIdle(item, now), cpuPct: item.cpuPct, memoryMB: item.memoryMB,
        pages: item.open?.tabs || [], closes: closable(item) ? [item.id] : [],
      }))] };
  }).sort((a, b) => place(a.key) - place(b.key) || biggest(b, use?.ramTotalMB) - biggest(a, use?.ramTotalMB));
  return { loud: all.filter((one) => !one.quiet), quiet: all.filter((one) => one.quiet), others: others(use, all) };
}

const named = (programs, totalMB, most = 4) => [...programs].filter((p) => p.cpuPct >= LINE.cpuPct || p.memoryMB >= (AGENTS.includes(p.name) ? 1024 : LINE.memoryMB))
  .sort((a, b) => biggest(b, totalMB) - biggest(a, totalMB)).slice(0, most)
  .map((p) => ({ id: 'program:' + p.name, name: p.name, kind: p.count > 1 ? `${p.count.toLocaleString('en-US')} running` : null, use: '', idle: false, cpuPct: p.cpuPct, memoryMB: p.memoryMB, pages: [], closes: [] }));

// What no session uses, so that the rows add up to the figures above them.
function others(use, all) {
  if (!use) return [];
  const held = use.ramUsedMB - use.rest.memoryMB - all.reduce((sum, one) => sum + one.memoryMB, 0);
  const row = (key, title, facts) => ({ key, title, project: 'computer', session: null, linux: true, note: [], lines: [], closes: [], pages: [], cpuPct: null, ...facts });
  return [
    row('rest', 'Harbor, Windows, and your other programs', { cpuPct: use.rest.cpuPct, memoryMB: use.rest.memoryMB, lines: named(use.rest.programs, use.ramTotalMB) }),
    held > 0 && row('held', 'Kept by Windows, or shared between programs', { memoryMB: held,
      says: 'What Windows holds for itself and what several programs use together. Some of it comes back only with a restart.' }),
  ].filter(Boolean);
}

function summary(items, now = Date.now()) {
  const add = (list) => ({ count: list.length, memoryMB: list.reduce((sum, item) => sum + item.memoryMB, 0), ids: list.map((item) => item.id) });
  return { hidden: add(items.filter(closable)), idle: add(items.filter((item) => isIdle(item, now))) };
}

module.exports = { IDLE_MS, rows, lastUse, since, size, cpu, summary, many };
