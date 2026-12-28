'use strict';

// CUSTOM SESSION NAMES (2026-11-15): rename a session in Harbor through a
// pencil icon that takes a custom title.
//
// A name is Harbor's own record, kept beside config.json, and never written
// into the session: Claude Code's `/rename` would have to be TYPED into a live
// session, which wakes a sleeping one and bills its plan for a turn, and Codex
// and Cursor have no such command at all. A name here costs nothing, works for
// every provider and every state (live, asleep, ended), and outranks every
// automatic title (the Haiku titler, the CLI's own summary, the first prompt).
// An empty name removes the record, and the automatic title comes back.
//
// Both composition roots that build a rail (the app and the phone server)
// read the same file and watch it, so a rename made in one shows in the other.
// A bridge given no file has no names at all: a test or harness never reaches
// the real one by default.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { withLock } = require('../shared/os-lock.cjs');
const { plain, readForChange, replace } = require('../shared/small-doc.cjs');

const NAME_MAX = 120;
const FILE_VERSION = 1;

function cleanSessionName(value) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, NAME_MAX).trim();
}

// `{ v, names: { <sessionId>: { title, at } } }`. Anything unreadable is no
// names (never an exception into the rail), and an entry without a usable
// title is dropped rather than shown blank.
function parseSessionNames(text) {
  let data;
  try { data = JSON.parse(text); } catch { return {}; }
  const raw = data && typeof data === 'object' && data.names && typeof data.names === 'object' ? data.names : {};
  const names = {};
  for (const [id, entry] of Object.entries(raw)) {
    const title = cleanSessionName(typeof entry === 'string' ? entry : entry?.title);
    if (id && title) names[id] = { title, at: typeof entry?.at === 'string' ? entry.at : null };
  }
  return names;
}

const namesDoc = (doc) => plain(doc) && plain(doc.names);

// What the rail shows: null when the file is there and cannot be read or is damaged, so
// the names on the screen stay as they are instead of vanishing until the next change.
function readSessionNames(file, fsImpl = fs) {
  if (!file) return {};
  try {
    const text = fsImpl.readFileSync(file, 'utf8');
    return namesDoc(JSON.parse(text)) ? parseSessionNames(text) : null;
  } catch (error) { return error?.code === 'ENOENT' ? {} : null; }
}

// Read, change one entry, write, under one lock: the file on disk is the truth, not what
// this process remembers. A file that cannot be read stops the rename; a damaged one is set
// aside first, because written over it would cost every other name (shared/small-doc.cjs).
async function setSessionName(file, sessionId, title, { now = () => new Date() } = {}) {
  if (!file) throw new Error('session names are not available in this Harbor');
  const id = String(sessionId || '');
  if (!id || id.startsWith('pane:') || id.startsWith('live:')) {
    throw new Error('this session has no lasting id yet, so it cannot be renamed until its first message lands');
  }
  return withLock(`harbor-session-names:${path.resolve(file).toLowerCase()}`, async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const doc = await readForChange(file, namesDoc);
    const names = doc ? parseSessionNames(JSON.stringify(doc)) : {};
    const clean = cleanSessionName(title);
    if (clean) names[id] = { title: clean, at: now().toISOString() };
    else delete names[id];
    await replace(file, `${JSON.stringify({ v: FILE_VERSION, names }, null, 2)}\n`);
    return { names, title: clean || null };
  }, { waitMs: 10_000 });
}

// The rail's rows with each named session's title swapped in; a row whose name is gone gets
// its automatic title back. It takes rows named before, so a rename changes titles and
// nothing else: made again from the bare list, they lost what the bridge had put on them
// (whose helper a session is, a pin), and a helper could be written to until the next
// refresh. Only a row that changes is copied. Orchestration child tasks keep their
// `BATCH TITLE:` title: the rail detects them by that prefix, and they are read-only.
function applySessionNames(rows, names) {
  let changed = false;
  const out = rows.map((row) => {
    const named = row && 'autoTitle' in row;
    const auto = named ? row.autoTitle : row?.title ?? null;
    const title = names?.[row?.id]?.title;
    if (!title || String(auto || '').trimStart().startsWith('BATCH TITLE:')) {
      if (!named) return row;
      changed = true;
      const { autoTitle, ...bare } = row;
      return { ...bare, title: autoTitle };
    }
    if (named && row.title === title) return row;
    changed = true;
    return { ...row, title, autoTitle: auto };
  });
  return changed ? out : rows;
}

module.exports = {
  NAME_MAX,
  cleanSessionName,
  parseSessionNames,
  readSessionNames,
  setSessionName,
  applySessionNames,
};
