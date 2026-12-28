'use strict';

// NOTES ON CHANGED LINES: every rule and every word of the review panel.
// ChangeReview.jsx only draws what this says. No clock is read here: a time is
// only ever formatted from the stamp it is given.
//
// A note: { path, line, side: 'new'|'old', text, quote } and, to find the line
// again, { at, nth, near }. The note about everything is { general: true, text }.

const QUOTE_MAX = 120;
const MAX_MARK_TOKENS = 400;

const said = (note) => String(note?.text || '').trim();
const written = (notes) => (notes || []).filter((note) => said(note));
const noteCount = (notes) => written(notes).length;
const generalText = (notes) => (notes || []).find((note) => note.general)?.text || '';

function noteKey(note) {
  if (note.general) return '*';
  const spot = note.line === null || note.line === undefined ? `"${note.quote}"#${note.nth || 0}` : note.line;
  return [note.path, note.at || '', note.side, spot].join('|');
}

// The note for `target` with this text; no text, no note.
function setNote(notes, target, text) {
  const key = noteKey(target);
  const rest = [...(notes || [])];
  const at = rest.findIndex((note) => noteKey(note) === key);
  const note = { ...(at >= 0 ? rest[at] : target), text };
  if (!String(text)) { if (at >= 0) rest.splice(at, 1); return rest; }
  if (at >= 0) rest[at] = note;
  else rest.push(note);
  return rest;
}

const setGeneral = (notes, text) => setNote(notes, { general: true }, text);

// ---- places ----

const normal = (file) => String(file || '').replaceAll('\\', '/');

function relativePath(file, root) {
  const full = normal(file);
  const base = normal(root).replace(/\/+$/, '');
  if (base && full.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return full.slice(base.length + 1);
  return full;
}

function folderOf(file, root) {
  const rel = relativePath(file, root);
  const cut = rel.lastIndexOf('/');
  if (cut < 0) return '';
  const folder = rel.slice(0, cut);
  const parts = folder.split('/');
  // A full path says little at its start; its last two folders say where it is.
  return /^(?:[a-z]:|\/)/i.test(folder) && parts.length > 2 ? parts.slice(-2).join('/') : folder;
}

function clock(at) {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return '';
  return when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// Every line of a file with what a note on it would need to know.
function placesOf(file) {
  const seen = new Map();
  const places = [];
  for (const [h, hunk] of (file.hunks || []).entries()) {
    hunk.lines.forEach((line, i) => {
      const side = line.t === 'del' ? 'old' : 'new';
      const number = side === 'old' ? line.old : line.new;
      const counted = `${side}|${line.s}`;
      const nth = seen.get(counted) || 0;
      seen.set(counted, nth + 1);
      const target = {
        path: file.path, line: number ?? null, side, quote: line.s, at: hunk.at || null, nth,
        near: [hunk.lines[i - 1]?.s ?? null, hunk.lines[i + 1]?.s ?? null],
      };
      places.push({ h, i, line, hunk, target, key: noteKey(target) });
    });
  }
  return places;
}

// Notes survive a refresh while their line's text is still there. One whose line
// is gone is kept and marked. The same array comes back when nothing moved.
function keep(notes, changes) {
  if (!changes?.files) return notes;
  const byPath = new Map(changes.files.map((file) => [file.path, placesOf(file)]));
  const taken = new Set();
  let moved = false;
  const out = (notes || []).map((note) => {
    if (note.general) return note;
    const places = byPath.get(note.path) || [];
    const trivial = String(note.quote || '').trim().length < 4;
    let best = null;
    let bestScore = -Infinity;
    for (const place of places) {
      const t = place.target;
      if (t.side !== note.side || t.quote !== note.quote || taken.has(place.key)) continue;
      const near = (note.near || []).filter((s, i) => s !== null && s === t.near[i]).length;
      const same = note.line !== null && t.line === note.line;
      // A bare brace or a blank line is everywhere: it needs more than its text.
      if (trivial && !near && !same) continue;
      const far = note.line === null || t.line === null ? Math.abs((note.nth || 0) - t.nth) : Math.abs(note.line - t.line);
      const score = near * 1e7 + (same ? 1e6 : 0) + (t.at === (note.at || null) ? 1e5 : 0) - far;
      if (score > bestScore) { best = place; bestScore = score; }
    }
    if (!best) {
      if (note.gone) return note;
      moved = true;
      return { ...note, gone: true };
    }
    taken.add(best.key);
    const next = { ...note, line: best.target.line, at: best.target.at, nth: best.target.nth, near: best.target.near };
    delete next.gone;
    if (note.gone || next.line !== note.line || next.at !== (note.at || null)) { moved = true; return next; }
    return note;
  });
  return moved ? out : notes;
}

// ---- the message ----

function quoted(quote) {
  const text = String(quote || '').trim();
  if (!text) return '(an empty line)';
  const cut = text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX)}…` : text;
  return cut.includes('`') ? `\`\` ${cut} \`\`` : `\`${cut}\``;
}

function whereOf(note, root) {
  const file = relativePath(note.path, root);
  const spot = note.line === null || note.line === undefined ? file : `${file}:${note.line}`;
  const about = [];
  if (note.gone) about.push('that line has changed since');
  else {
    if (note.side === 'old') about.push('a removed line');
    if (note.at && note.line !== null) about.push(`line number as of ${clock(note.at)}`);
  }
  return about.length ? `${spot} (${about.join(', ')})` : spot;
}

// Files in the order they are listed, lines in the order they are shown.
function inOrder(notes, changes) {
  const order = new Map();
  (changes?.files || []).forEach((file, f) => {
    order.set(file.path, { f, rows: new Map(placesOf(file).map((place, row) => [place.key, row])) });
  });
  const rank = (note) => {
    const known = order.get(note.path);
    return [known ? known.f : order.size, known?.rows.get(noteKey(note)) ?? Number.MAX_SAFE_INTEGER, note.line ?? 0];
  };
  return written(notes).filter((note) => !note.general).sort((a, b) => {
    const [af, ar, al] = rank(a);
    const [bf, br, bl] = rank(b);
    return af - bf || String(a.path).localeCompare(String(b.path)) || ar - br || al - bl;
  });
}

function notesMessage(notes, { changes = null } = {}) {
  if (!noteCount(notes)) return '';
  const blocks = ['Notes on your changes:'];
  const general = generalText(notes).trim();
  if (general) blocks.push(general);
  for (const note of inOrder(notes, changes)) blocks.push(`${whereOf(note, changes?.root)}\n${quoted(note.quote)}\n${said(note)}`);
  return blocks.join('\n\n');
}

// ---- the list of files ----

const STATUS_WORD = { new: 'New', deleted: 'Deleted', edited: '' };

function fileList(changes, notes) {
  const counts = new Map();
  for (const note of written(notes)) if (!note.general) counts.set(note.path, (counts.get(note.path) || 0) + 1);
  const rows = (changes?.files || []).map((file) => ({
    path: file.path,
    name: file.name,
    folder: folderOf(file.path, changes.root),
    added: file.added,
    removed: file.removed,
    status: STATUS_WORD[file.status] || '',
    ...(nonText(file) ? { binary: true } : {}),
    notes: counts.get(file.path) || 0,
  }));
  const listed = new Set(rows.map((row) => row.path));
  // A file that dropped off the list still shows while it holds a note.
  for (const [path, count] of counts) {
    if (listed.has(path)) continue;
    rows.push({ path, name: normal(path).split('/').pop(), folder: folderOf(path, changes?.root), added: 0, removed: 0, status: 'Not listed now', notes: count });
  }
  return rows;
}

const totals = (changes) => (changes?.files || []).reduce((sum, file) => ({ files: sum.files + 1, added: sum.added + file.added, removed: sum.removed + file.removed }), { files: 0, added: 0, removed: 0 });
const filesWord = (count) => `${count} ${count === 1 ? 'file' : 'files'}`;

// ---- changed words inside a changed pair of lines ----

const tokens = (s) => String(s).match(/[A-Za-z0-9_]+|\s+|[^A-Za-z0-9_\s]/g) || [];

function ranges(list, common) {
  const out = [];
  let at = 0;
  list.forEach((token, i) => {
    const end = at + token.length;
    if (!common.has(i)) {
      if (out.length && out[out.length - 1][1] === at) out[out.length - 1][1] = end;
      else out.push([at, end]);
    }
    at = end;
  });
  return out;
}

// { del: [[from, to]], add: [...] }, or null when the two lines share too little
// for a word to mean anything.
function wordMarks(before, after) {
  const a = tokens(before);
  const b = tokens(after);
  if (!a.length || !b.length || a.length > MAX_MARK_TOKENS || b.length > MAX_MARK_TOKENS) return null;
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const inA = new Set();
  const inB = new Set();
  let shared = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { inA.add(i); inB.add(j); if (a[i].trim()) shared += a[i].length; i += 1; j += 1; }
    else if (table[i + 1][j] >= table[i][j + 1]) i += 1;
    else j += 1;
  }
  const solid = (s) => String(s).replace(/\s/g, '').length;
  if (shared < 0.4 * Math.max(solid(before), solid(after))) return null;
  return { del: ranges(a, inA), add: ranges(b, inB) };
}

function pieces(text, marks) {
  if (!marks?.length) return [{ s: text, mark: false }];
  const out = [];
  let at = 0;
  for (const [from, to] of marks) {
    if (from > at) out.push({ s: text.slice(at, from), mark: false });
    out.push({ s: text.slice(from, to), mark: true });
    at = to;
  }
  if (at < text.length) out.push({ s: text.slice(at), mark: false });
  return out;
}

// The n-th removed line of a changed block pairs with the n-th added one.
function marksFor(lines) {
  const out = new Map();
  for (let i = 0; i < lines.length;) {
    if (lines[i].t !== 'del') { i += 1; continue; }
    let j = i;
    while (j < lines.length && lines[j].t === 'del') j += 1;
    let k = j;
    while (k < lines.length && lines[k].t === 'add') k += 1;
    for (let n = 0; n < Math.min(j - i, k - j); n += 1) {
      const marks = wordMarks(lines[i + n].s, lines[j + n].s);
      if (marks) { out.set(i + n, marks.del); out.set(j + n, marks.add); }
    }
    i = k;
  }
  return out;
}

// ---- one file, as rows ----

// The notes that sit under a line of this file, by the line's key.
const notesByLine = (notes, path) => new Map((notes || []).filter((note) => !note.general && note.path === path && !note.gone).map((note) => [noteKey(note), note]));

const WORDS = {
  title: 'Changes',
  close: 'Close',
  files: 'Changed files',
  openFile: 'Open file',
  general: 'A note about all of it (optional)',
  note: 'What should change here?',
  done: 'Done',
  remove: 'Remove',
  gone: 'That line has changed',
  truncated: 'Only part of the changes to this file is shown.',
  noLines: 'No changed lines to show for this file.',
  hint: 'Press a line, or C, to add a note.',
  hasNotes: 'Has notes',
  renamed: 'Renamed from',
};

const addNoteLabel = (row) => {
  const number = row.t === 'del' ? row.old : row.new;
  return number === null ? 'Add a note on this line' : `Add a note on line ${number}`;
};

// Sent notes leave; one typed or changed while the send was running stays.
const afterSend = (now, sent) => {
  const gone = new Set(written(sent).map((note) => `${noteKey(note)}|${note.text}`));
  return (now || []).filter((note) => !gone.has(`${noteKey(note)}|${note.text}`));
};

function fileRows(file, notes) {
  if (!file) return [];
  const byKey = notesByLine(notes, file.path);
  const places = placesOf(file);
  const parts = new Set(file.hunks.map((hunk) => hunk.part).filter(Boolean)).size;
  const rows = [];
  let at = 0;
  let lastPart = null;
  file.hunks.forEach((hunk, h) => {
    if (hunk.part && hunk.part !== lastPart) {
      rows.push({ kind: 'part', id: `p${h}`, label: `${parts > 1 ? `Edit ${hunk.part} of ${parts}` : 'One edit'}, ${clock(hunk.at)}` });
    } else if (h > 0) rows.push({ kind: 'gap', id: `g${h}` });
    lastPart = hunk.part;
    const marks = marksFor(hunk.lines);
    hunk.lines.forEach((line, i) => {
      const place = places[at];
      at += 1;
      rows.push({
        kind: 'line', id: `l${h}.${i}`, key: place.key, target: place.target,
        t: line.t, old: line.old, new: line.new, pieces: pieces(line.s, marks.get(i)), note: byKey.get(place.key) || null,
      });
    });
  });
  return rows;
}

const goneNotes = (notes, path) => (notes || []).filter((note) => !note.general && note.gone && note.path === path);

// ---- moving about ----

// The next line's key. From nowhere: the first changed line.
function move(rows, current, delta) {
  const lines = rows.filter((row) => row.kind === 'line');
  if (!lines.length) return null;
  const at = lines.findIndex((row) => row.key === current);
  if (at < 0) return (lines.find((row) => row.t !== 'ctx') || lines[0]).key;
  return lines[Math.max(0, Math.min(lines.length - 1, at + delta))].key;
}

function moveFile(list, current, delta) {
  if (!list.length) return null;
  const at = list.findIndex((row) => row.path === current);
  return list[at < 0 ? 0 : Math.max(0, Math.min(list.length - 1, at + delta))].path;
}

const chosenPath = (list, wanted) => (list.some((row) => row.path === wanted) ? wanted : list[0]?.path || null);

// What a key press means. `editing`: a text field has the typing.
function keyAction({ key, ctrlKey = false, metaKey = false, altKey = false } = {}, { editing = false } = {}) {
  if (editing) {
    if (key === 'Escape') return 'closeNote';
    return key === 'Enter' && (ctrlKey || metaKey) ? 'closeNote' : null;
  }
  if (ctrlKey || metaKey || altKey) return null;
  return {
    ArrowDown: 'lineDown', ArrowUp: 'lineUp', j: 'fileNext', J: 'fileNext', k: 'filePrev', K: 'filePrev', c: 'note', C: 'note', Escape: 'close',
  }[key] || null;
}

// ---- words ----

const sendLabel = (count, sending) => (sending ? 'Sending' : !count ? 'Send notes' : count === 1 ? 'Send 1 note' : `Send ${count} notes`);
const clearLabel = (armed, count) => (armed ? `Clear ${count === 1 ? 'the note' : `all ${count}`}?` : 'Clear');

const FAILURES = {
  gone: 'The record of this chat is no longer on disk, so its changes cannot be listed.',
  'not open': 'This chat is not open any more. Open it, then press Review again.',
};

// The one sentence shown in place of the changes, or null when there are some.
function stateSentence({ loading, error, changes, notes } = {}) {
  if (loading && !changes?.files?.length) return 'Reading what this session changed.';
  if (error) return FAILURES[error] || 'Could not read the changes. Close this and press Review again.';
  if (!changes || fileList(changes, notes).length) return null;
  return changes.missing?.length ? 'No file changes can be listed.' : 'This session has not changed any files.';
}

const sendFailure = (reason) => {
  const why = String(reason || '').trim().replace(/\.+$/, '');
  return why ? `Not sent: ${why}. Your notes are kept.` : 'Not sent. Your notes are kept, so you can try again.';
};

function nonText(file) {
  return file?.binary || /not a text file|binary/i.test(file?.note || '') ||
    (!file?.added && !file?.removed && /\.(?:pdf|zip|woff2?|ttf|exe|dll|mp[34]|webm|mov|xlsx?|docx?|pptx?)$/i.test(file?.path || ''));
}
function changeLabel(file) {
  if (!/\.(png|jpe?g|gif|bmp|webp|ico|avif|svg)$/i.test(file?.path || '')) return nonText(file) ? 'Not text' : null;
  return file.status === 'New' || file.status === 'new' ? 'New picture' : 'Picture';
}
function diffPage(rows, number, target) {
  const at = target ? rows.findIndex((row) => row.key === target) : -1;
  const index = at >= 0 ? Math.floor(at / 200) : Math.min(number, Math.max(0, Math.ceil(rows.length / 200) - 1));
  return { index, rows: rows.slice(index * 200, (index + 1) * 200), more: Math.max(0, rows.length - (index + 1) * 200) };
}

module.exports = { changeLabel, diffPage,
  noteCount, noteKey, setNote, setGeneral, generalText, keep, notesMessage, relativePath, folderOf, clock,
  fileList, totals, filesWord, fileRows, goneNotes, wordMarks, pieces, move, moveFile, chosenPath, keyAction,
  sendLabel, clearLabel, stateSentence, sendFailure, quoted, notesByLine, addNoteLabel, afterSend, WORDS, QUOTE_MAX,
};
