'use strict';

const { groupJobs } = require('../stage/background-jobs.cjs');
const { runPulse } = require('../stage/turn-run.cjs');
const tabs = ['Artifacts', 'Changes', 'Files', 'Activity', 'Ask'];
const widthOf = (n, stage = Infinity) => Math.min(stage, Number.isFinite(n) ? Math.max(320, Math.round(n)) : 420);
function preferences(value) {
  return { open: value?.open === true, width: widthOf(value?.width), pageWidth: widthOf(value?.pageWidth), tab: tabs.includes(value?.tab) ? value.tab : tabs[0] };
}
function newest(byId, update) {
  const { sessionId, at } = update;
  if (!sessionId || byId[sessionId]?.at === at) return byId;
  const next = { ...byId };
  if (at) next[sessionId] = update;
  else delete next[sessionId];
  return next;
}
// Replace the whole snapshot in one pass, preserving changes and removals
// received after the read started. A newer read supersedes an older one.
function watchBadges(api, setItems) {
  let live = true, reading = null;
  async function refresh() {
    const changed = new Set();
    reading = changed;
    try {
      const { updates } = await api.read({ action: 'updates' });
      if (!live || !updates || reading !== changed) return;
      setItems((old) => {
        const next = Object.create(null);
        for (const row of updates) if (row.at && row.sessionId) next[row.sessionId] = row;
        for (const id of changed) {
          if (Object.hasOwn(old, id)) next[id] = old[id];
          else delete next[id];
        }
        return next;
      });
    } catch { /* keep the last known badges */ }
    finally { if (reading === changed) reading = null; }
  }
  const stop = api.onChange((update) => {
    if (update.refresh) return refresh();
    reading?.add(update.sessionId);
    setItems((old) => newest(old, update));
  });
  refresh();
  return () => { live = false; stop(); };
}
const unread = (items, seen, id) => (items[id]?.at || 0) > (seen[id] || 0);
function matchingFiles(files, query) {
  const needle = query.trim().toLowerCase();
  return files.filter((file) => file.name.toLowerCase().includes(needle));
}
function reviewScope(blocks, scope, specific) {
  if (scope === 'Whole session') return null;
  if (scope === 'This turn') return specific;
  return lastPrompt(blocks);
}
function activity(session, blocks, working, now) {
  const tasks = blocks.findLast((row) => row.kind === 'tasks')?.tasks || [];
  const jobs = groupJobs([{ ...session, working }], { now }).groups[0]?.jobs || [];
  const helpers = blocks.filter((row) => row.sub?.running);
  const pulse = working ? runPulse(blocks, now) : null;
  return { tasks, jobs, helpers, summary: pulse?.kinds.map((k) => k.label).join(', ') || '',
    plan: tasks.filter((task) => task.status === 'completed').length + ' of ' + tasks.length + ' complete' };
}
function lastPrompt(blocks) {
  const row = blocks.findLast((b) => b.kind === 'user' && !['waiting', 'taken-back'].includes(b.queueState));
  return row?.deliveredTs || row?.ts || null;
}
function size(bytes) {
  if (bytes < 1024) return bytes + ' B';
  return bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
}
const message = {
  empty: 'No artifacts for this session yet.', missing: 'Select a window to see its files.',
  binary: 'This is a binary file.', cut: 'Showing only the first 1 MB.',
  noPlan: 'No plan, background work or helpers to show.', noFiles: 'No files here.',
  error: 'Could not read this item.', loading: 'Reading…',
};
const glyphs = {
  html: 'M3 4h18v16H3z M3 9h18 M6 6.5h.2 M9 6.5h.2 M6 12h12 M6 16h7',
  text: 'M5 2h9l5 5v15H5z M14 2v6h5 M8 12h8 M8 16h6',
  image: 'M3 4h18v16H3z M3 16l5-5 4 4 4-5 5 6 M16 7h.1',
  video: 'M3 4h18v16H3z M3 8h18 M3 16h18 M7 4v4m5-4v4m5-4v4 M7 16v4m5-4v4m5-4v4',
  pdf: 'M5 2h10l4 4v16H5z M7 17c3-2 5-6 5-10-2 4 2 10 5 8-2-2-7 0-10 2z',
  diff: 'M5 2h9l5 5v15H5z M8 10h7 M11.5 6.5v7 M8 17h7',
};
function icon(kind) { return glyphs[kind === 'url' ? 'html' : kind] || glyphs.text; }
function fileTitle(title, path) {
  return title === path || title === path?.split(/[\\/]/).at(-1);
}
function when(at, now = Date.now()) {
  const date = new Date(at);
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 60) return minutes < 1 ? 'now' : minutes + 'm';
  return date.toLocaleString('en-US', date.toDateString() === new Date(now).toDateString()
    ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' });
}
function linePage(line) {
  return Number.isInteger(line) && line > 0 ? Math.floor((line - 1) / 200) : 0;
}
function page(items, number = 0) {
  const index = Math.max(0, Math.min(number, Math.ceil(items.length / 200) - 1));
  const start = index * 200;
  const rows = items.slice(start, start + 200);
  return { index, rows, start, more: items.length - start - rows.length };
}
function layout({ width, viewport, panel, count, cols, selectedRight }) {
  const overlay = (count > 4 && viewport < 1800) || width - panel - 8 < cols * 300 + (cols - 1) * 8;
  return { overlay, shift: overlay ? Math.max(0, selectedRight + panel + 8 - width) : 0 };
}
function arrangement({ width, panel, cols, minimum = 0, ...rest }) {
  const base = layout({ width, panel, cols, ...rest });
  const free = width - panel - 8;
  const tile = Math.max(minimum, (width - (cols - 1) * 8) / cols);
  const cover = free < 320;
  const single = !cover && base.overlay && free < tile;
  return { ...base, free, cover, single, shift: cover || single ? 0 : base.shift };
}
function ownsShortcut(view, terminal, event) {
  if (view !== 'agents' || terminal || event.altKey || event.metaKey || event.shiftKey || event.isComposing) return false;
  return event.ctrlKey ? ['j', ';', 'f'].includes(event.key.toLowerCase()) : event.key === 'F6';
}
// The browser ellipsizes only the first span. Selection and copy get the full name.
function splitName(value) {
  const chars = Array.from(value || '');
  const at = Math.max(0, chars.length - Math.min(16, Math.floor(chars.length / 2)));
  return [chars.slice(0, at).join(''), chars.slice(at).join('')];
}
function moveNotes(notes, from, to) {
  if (from === to) return;
  for (const [key, rows] of notes) {
    const [id, scope] = JSON.parse(key);
    if (from !== id) continue;
    const next = JSON.stringify([to, scope]);
    notes.set(next, [...(notes.get(next) || []), ...rows]);
    notes.delete(key);
  }
}

module.exports = { watchBadges, moveNotes, arrangement, linePage, splitName, icon, fileTitle, when, page, layout, ownsShortcut, matchingFiles, reviewScope, widthOf, preferences, tabs, newest, unread, activity, lastPrompt, size, message };
