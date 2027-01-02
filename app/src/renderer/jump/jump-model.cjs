'use strict';

// Ctrl+K's local session, file, and command rows. Jump.jsx adds
// conversation results. The caller passes `now` and rows stay unchanged.

const GROUP_LIMIT = 8;
const RECENT_SHOWN = 6;
const COMMANDS_SHOWN = 5;
const RECENT_KEPT = 12;

const WORDS = {
  toggle: 'Search everything (Ctrl+K)',
  dialog: 'Jump to',
  placeholder: 'Search sessions, messages, files, and commands',
  footer: 'Enter opens. Ctrl+Enter opens beside. Use > for commands, / for files, task followed by a title to add a task.',
  nothing: 'Nothing matches',
  nothingElse: 'No session, message, or command matches',
  nothingYet: 'Search sessions, messages, files, and commands',
};
const FILES_ARE = 'Files are the pages, pictures, PDFs, and videos agents made in the last 14 days.';
const SEARCHED = {
  all: `This box searches session titles, projects, messages, file names, paths, and commands. ${FILES_ARE}`,
  files: `Only file names, projects, and paths were searched. ${FILES_ARE}`,
  commands: 'Only commands were searched. Delete the > to search everything.',
};
const STATE_WORDS = { needs: 'Needs you', working: 'Working', done: 'Done', idle: 'Idle' };
const PROVIDER_WORDS = { codex: 'Codex', cursor: 'Cursor', gemini: 'Gemini' };
const GROUP_LABELS = { session: 'Sessions', file: 'Files', command: 'Commands', needs: 'Needs you', recent: 'Recently opened' };

// ---- text ----

const PLAIN = /^[\x00-\x7f]*$/;
const MARKS = /\p{M}+/gu;
const LETTER = /[\p{L}\p{N}]/u;

// Case, accents and the direction of a slash never matter.
function fold(value) {
  const text = String(value ?? '');
  const low = PLAIN.test(text) ? text.toLowerCase() : text.normalize('NFD').replace(MARKS, '').toLowerCase().replaceAll('ς', 'σ');
  return low.includes('\\') ? low.replaceAll('\\', '/') : low;
}

// Ranges found in the folded text, as ranges in the text as written.
function writtenRanges(text, ranges) {
  if (PLAIN.test(text)) return ranges;
  const from = [];
  const to = [];
  let at = 0;
  for (const letter of text) {
    const folded = fold(letter);
    for (let i = 0; i < folded.length; i += 1) { from.push(at); to.push(at + letter.length); }
    at += letter.length;
    // A combining accent belongs to the letter before it.
    if (!folded.length && to.length) to[to.length - 1] = at;
  }
  return ranges.map(([a, b]) => [from[a], to[b - 1]]);
}

function startsWord(text, at) {
  if (at === 0) return true;
  const code = text.charCodeAt(at - 1);
  if (code < 128) return !((code >= 97 && code <= 122) || (code >= 48 && code <= 57));
  return !LETTER.test(text[at - 1]);
}

// -1 when absent; else twice the position, plus one when it starts a word. A
// later occurrence that starts a word wins over an earlier one inside a word.
function find(text, term) {
  const first = text.indexOf(term);
  for (let at = first; at >= 0; at = text.indexOf(term, at + 1)) {
    if (startsWord(text, at)) return at * 2 + 1;
  }
  return first < 0 ? -1 : first * 2;
}

// Letters skipped: the first letter starts a word, the rest follow in order and
// not spread too thin. Answers the positions of the tightest such run.
function skipped(text, term) {
  let best = null;
  for (let start = text.indexOf(term[0]); start >= 0; start = text.indexOf(term[0], start + 1)) {
    if (!startsWord(text, start)) continue;
    const at = [start];
    for (let i = 1; i < term.length; i += 1) {
      const next = text.indexOf(term[i], at[i - 1] + 1);
      if (next < 0) break;
      at.push(next);
    }
    if (at.length < term.length) break;
    const span = at[at.length - 1] - start + 1;
    if (span <= term.length * 5 && (!best || span < best.span)) best = { at, span };
  }
  return best;
}

// One bit per letter present, so most rows are refused without being walked.
function letterMask(text) {
  let mask = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 97 && code <= 122) mask |= 1 << (code - 97);
    else if (code >= 48 && code <= 57) mask |= 1 << 26;
  }
  return mask;
}

// ---- the index ----

// The three texts of a row, most telling first.
const TEXTS = {
  session: (row) => [row.title, row.railLabels ? [row.project, row.railLabels].join('\n') : row.project, row.firstPrompt],
  file: (row) => [row.name, row.project, row.path],
  command: (row) => [row.label, row.words, ''],
};
const ID = { session: (row) => row.id, file: (row) => row.path, command: (row) => row.id };
// What a word is worth, by which text held it: [starts a word, inside a word].
const WORTH = [[8, 6], [4, 3], [2, 1]];

function indexKind(kind, rows, previous) {
  const list = Array.isArray(rows) ? rows : [];
  if (previous && previous.rows === list) return previous;
  const entries = [];
  const byId = new Map();
  for (const row of list) {
    const id = row ? ID[kind](row) : null;
    if (!id) continue;
    const raw = TEXTS[kind](row);
    const old = previous?.byId.get(id);
    const same = old && old.raw[0] === raw[0] && old.raw[1] === raw[1] && old.raw[2] === raw[2];
    const entry = {
      row,
      id,
      raw,
      fields: same ? old.fields : [fold(raw[0]), fold(raw[1]), fold(raw[2])],
      mask: same ? old.mask : undefined,
      archived: kind === 'session' && row.isArchived ? 1 : 0,
      live: kind === 'session' && row.isLive ? 1 : 0,
      ms: Number(kind === 'session' ? row.lastActiveMs : row.ms) || 0,
      order: entries.length,
    };
    entries.push(entry);
    byId.set(id, entry);
  }
  return { rows: list, entries, byId };
}

// The lowercase text of every row, made once. Hand the last index back in and
// only rows whose words changed are read again.
function indexJump({ sessions, files, commands } = {}, previous = null) {
  return {
    session: indexKind('session', sessions, previous?.session),
    file: indexKind('file', files, previous?.file),
    command: indexKind('command', commands, previous?.command),
  };
}

// ---- the query ----

// ">" is commands only; "/" or something that reads as a path is files only.
function parseQuery(query) {
  const typed = String(query ?? '').trim();
  let scope = 'all';
  let rest = typed;
  if (typed.startsWith('>')) {
    scope = 'commands';
    rest = typed.slice(1);
  } else if (typed.startsWith('/') || typed.startsWith('\\')) {
    scope = 'files';
    rest = typed.slice(1);
  } else if (/^[a-z]:([\\/]|$)/i.test(typed) || /^(\.{1,2}|~)[\\/]/.test(typed) || (!/\s/.test(typed) && /[\\/]/.test(typed))) {
    scope = 'files';
    // "./" and "~/" say where the person stands, not what the path holds.
    rest = typed.replace(/^((\.{1,2}|~)[\\/])+/, '');
  }
  return { scope, terms: fold(rest).split(/\s+/).filter(Boolean) };
}

// ---- ranking ----

// Every word somewhere, or null minus the number of words found before the one
// that was not. 0 is a fine score when there are no words. `nowhere` is a word
// already known to be in no row's text, so it is not looked for again.
function scoreEntry(entry, terms, loose, nowhere) {
  let score = 0;
  for (let t = 0; t < terms.length; t += 1) {
    const term = terms[t];
    let worth = 0;
    for (let f = 0; term !== nowhere && f < 3 && !worth; f += 1) {
      const found = find(entry.fields[f], term);
      if (found >= 0) worth = WORTH[f][found % 2 ? 0 : 1];
    }
    if (!worth && loose && term.length > 1) {
      entry.mask ??= letterMask(entry.fields[0]);
      const need = letterMask(term);
      if ((entry.mask & need) === need) {
        const hit = skipped(entry.fields[0], term);
        if (hit) worth = term.length / hit.span;
      }
    }
    if (!worth) return -1 - t;
    score += worth;
  }
  return score;
}

// Archived last, then the better match, then live before asleep, then newer.
const order = (a, b) => (a.entry.archived - b.entry.archived) || (b.score - a.score)
  || (b.entry.live - a.entry.live) || (b.entry.ms - a.entry.ms) || (a.entry.order - b.entry.order);

// Only the few that are shown are kept in order: 30,000 rows are never sorted,
// and a row that will not be shown costs no object.
const scratch = { entry: null, score: 0 };
function keepBest(top, entry, score, limit) {
  scratch.entry = entry;
  scratch.score = score;
  if (top.length === limit && order(scratch, top[limit - 1]) >= 0) return;
  const hit = { entry, score };
  let at = top.length;
  while (at > 0 && order(hit, top[at - 1]) < 0) at -= 1;
  top.splice(at, 0, hit);
  if (top.length > limit) top.pop();
}

// `loose` allows skipped letters.
function search(entries, terms, { loose = false, nowhere = null } = {}) {
  const top = [];
  let total = 0;
  let seen = false;
  // The longest word refuses the most rows, so it is asked first.
  const asked = [...terms].sort((a, b) => b.length - a.length);
  for (const entry of entries) {
    const score = scoreEntry(entry, asked, loose, nowhere);
    // -1 alone means not even the first word was there.
    if (score !== -1) seen = true;
    if (score < 0) continue;
    total += 1;
    keepBest(top, entry, score, GROUP_LIMIT);
  }
  return { top, total, nowhere: seen ? null : asked[0] };
}

// ---- rows ----

function ago(ms, now) {
  if (!ms || !Number.isFinite(now)) return '';
  const minutes = Math.max(0, Math.floor((now - ms) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.floor(days / 7)}w`;
  if (days < 365) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}

// The matched letters of the title, merged, in order.
function titleMarks(entry, title, terms) {
  const folded = entry.fields[0];
  const found = [];
  for (const term of terms) {
    const exact = find(folded, term);
    if (exact >= 0) {
      const at = Math.floor(exact / 2);
      found.push([at, at + term.length]);
    } else if (term.length > 1 && !entry.fields[1].includes(term) && !entry.fields[2].includes(term)) {
      for (const at of skipped(folded, term)?.at || []) found.push([at, at + 1]);
    }
  }
  found.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [from, to] of found) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return writtenRanges(title, merged);
}

// A word that only the third text holds: the row has to show why it is here.
const onlyInThird = (entry, terms) => terms.find((term) => !entry.fields[0].includes(term)
  && !entry.fields[1].includes(term) && entry.fields[2].includes(term));

// The folder from the part that matched, so the match is not what gets cut off.
function folderFrom(path, term) {
  const parts = String(path).split(/[\\/]/).filter(Boolean);
  const name = parts.pop();
  const first = fold(term).split('/').filter(Boolean)[0] || '';
  const at = parts.findIndex((part) => fold(part).includes(first));
  if (at < 0) return parts.length ? `…/${parts[parts.length - 1]}` : name || '';
  return `${at > 0 ? '…/' : ''}${parts.slice(at).join('/')}`;
}

function sessionRow(entry, terms, now) {
  const { row } = entry;
  const title = row.title || 'Untitled session';
  const detail = [
    row.project || 'No project',
    PROVIDER_WORDS[row.provider],
    row.isArchived ? 'archived' : null,
    onlyInThird(entry, terms) ? 'in your first message' : null,
  ].filter(Boolean).join(', ');
  return {
    title,
    detail,
    when: ago(entry.ms, now),
    state: STATE_WORDS[row.state] ? row.state : 'idle',
    keys: null,
    marks: row.title ? titleMarks(entry, title, terms) : [],
  };
}

function fileRow(entry, terms, now) {
  const { row } = entry;
  const title = row.name || String(row.path).split(/[\\/]/).pop();
  const deep = onlyInThird(entry, terms);
  const detail = deep ? folderFrom(row.path, deep) : [row.project, row.sessionTitle].filter(Boolean).join(', ') || 'No project';
  return { title, detail, when: ago(entry.ms, now), state: null, keys: null, marks: row.name ? titleMarks(entry, title, terms) : [] };
}

function commandRow(entry, terms) {
  const { row } = entry;
  const title = row.label || row.id;
  return { title, detail: row.group === GROUP_LABELS.command ? '' : row.group || '', when: '', state: null, keys: row.keys || null, marks: row.label ? titleMarks(entry, title, terms) : [] };
}

const ROWS = { session: sessionRow, file: fileRow, command: commandRow };

const result = (kind, entry, terms, now) => ({ kind, id: entry.id, key: `${kind}:${entry.id}`, ...ROWS[kind](entry, terms, now) });

function group(key, items, total = items.length) {
  const more = total - items.length;
  return { key, label: GROUP_LABELS[key], items, more, note: more ? `${items.length} of ${total.toLocaleString('en-US')}` : '' };
}

// The empty box: who needs you, what you opened last, a few commands.
function emptyBox(index, recent, now) {
  const rows = (kind, entries) => entries.map((entry) => result(kind, entry, [], now));
  const needs = [];
  let waiting = 0;
  for (const entry of index.session.entries) {
    if (entry.row.state !== 'needs') continue;
    waiting += 1;
    keepBest(needs, entry, 0, GROUP_LIMIT);
  }
  const shown = new Set(needs.map((hit) => hit.entry.id));
  const last = [];
  for (const id of recent || []) {
    const entry = index.session.byId.get(id);
    if (!entry || shown.has(id)) continue;
    shown.add(id);
    last.push(entry);
    if (last.length === RECENT_SHOWN) break;
  }
  return [
    group('needs', rows('session', needs.map((hit) => hit.entry)), waiting),
    group('recent', rows('session', last)),
    group('command', rows('command', index.command.entries.slice(0, COMMANDS_SHOWN))),
  ].filter((g) => g.items.length);
}

const KINDS = { all: ['session', 'file', 'command'], files: ['file'], commands: ['command'] };

// { scope, groups: [{ key, label, items, more, note }], flat }. The first of
// `flat` is the one chosen. Pass `index` (indexJump) to reuse the lowercase text.
function jumpResults(query, { sessions, files, commands, recent = [], now, index } = {}) {
  const from = index || indexJump({ sessions, files, commands });
  const jobs = /^jobs:(?:\s|$)/i.test(query.trim());
  const { scope, terms } = parseQuery(query);
  if (jobs) {
    const words = terms.slice(1);
    const found = search(from.session.entries.filter((entry) => entry.row.hasJobs), words);
    const flat = found.top.map((hit) => result('session', hit.entry, words, now));
    return { scope, flat, groups: flat.length ? [{ ...group('session', flat, found.total), label: 'Background jobs' }] : [] };
  }
  let groups;
  if (scope === 'all' && !terms.length) {
    groups = emptyBox(from, recent, now);
  } else {
    let found = KINDS[scope].map((kind) => ({ kind, ...search(from[kind].entries, terms) }));
    // Skipped letters only when nothing at all holds the words as typed.
    if (terms.length && !found.some((f) => f.total)) {
      found = found.map(({ kind, nowhere }) => ({ kind, ...search(from[kind].entries, terms, { loose: true, nowhere }) }));
    }
    const best = (f) => f.top[0];
    groups = found.filter((f) => f.total)
      // The group with the best match first; a tie keeps sessions, files, commands.
      .sort((a, b) => (best(a).entry.archived - best(b).entry.archived) || (best(b).score - best(a).score))
      .map((f) => group(f.kind, f.top.map((hit) => result(f.kind, hit.entry, terms, now)), f.total));
  }
  return { scope, groups, flat: groups.flatMap((g) => g.items) };
}

// ---- words and controls ----

// A list still on its way, or one that failed, is said rather than shown as
// "no such file". `files` is null while it is being read.
function filesNote({ files, filesError, query }) {
  const typed = parseQuery(query);
  if (typed.scope === 'commands' || (typed.scope === 'all' && !typed.terms.length)) return '';
  if (filesError) return 'The file list could not be read, so files are missing here. Close this box and open it again.';
  return files === null ? 'Still reading the file list.' : '';
}

// What the panel says when there is no row. With the files missing it claims
// nothing about them: filesNote says why, and this speaks only for the rest.
function emptyWords({ query, scope, files, filesError }) {
  const typed = parseQuery(query);
  if (typed.scope === 'all' && !typed.terms.length) return { title: WORDS.nothingYet, body: SEARCHED.all };
  if (filesNote({ files, filesError, query })) return scope === 'files' ? null : { title: WORDS.nothingElse, body: '' };
  return { title: WORDS.nothing, body: SEARCHED[scope] };
}

const stateWord = (state) => STATE_WORDS[state] || STATE_WORDS.idle;

// The icon a row draws, and what it is called.
const iconName = (item) => (item.kind === 'session' ? (STATE_WORDS[item.state] ? item.state : 'idle') : item.kind);
const iconWord = (item) => (item.kind === 'session' ? stateWord(item.state) : { file: 'File', command: 'Command' }[item.kind]);

// The title as runs of plain and matched text.
function titleParts(title, marks) {
  const parts = [];
  let at = 0;
  for (const [from, to] of marks || []) {
    if (from > at) parts.push({ text: title.slice(at, from), hit: false });
    parts.push({ text: title.slice(from, to), hit: true });
    at = to;
  }
  if (at < title.length) parts.push({ text: title.slice(at), hit: false });
  return parts;
}

// What a key does in the box; null is left to the text field.
function keyAction({ key, ctrlKey, metaKey, altKey, shiftKey, isComposing } = {}) {
  if (isComposing) return null;
  const chord = ctrlKey || metaKey || altKey || shiftKey;
  if (key === 'ArrowDown' && !chord) return { type: 'move', delta: 1 };
  if (key === 'ArrowUp' && !chord) return { type: 'move', delta: -1 };
  if (key === 'Enter' && !altKey) return { type: 'open', beside: Boolean(ctrlKey || metaKey) };
  if (key === 'Escape') return { type: 'close' };
  // Tab would walk out of the box into the dimmed app.
  if (key === 'Tab') return { type: 'stay' };
  return null;
}

// The wanted row while it is still listed, else the first.
const keepChoice = (flat, wanted) => (flat.some((item) => item.key === wanted) ? wanted : flat[0]?.key ?? null);

function moveChoice(flat, current, delta) {
  if (!flat.length) return null;
  const at = Math.max(0, flat.findIndex((item) => item.key === current));
  return flat[(at + delta + flat.length) % flat.length].key;
}

// Rows scrolling under a still pointer must not take the choice.
const pointerMoved = (last, next) => Boolean(last) && (last.x !== next.x || last.y !== next.y);

// Only a session opens beside the others.
const openOptions = (item, beside) => ({ beside: Boolean(beside) && item.kind === 'session' });

// The newest-first list of opened session ids that the app keeps for `recent`.
const addRecent = (recent, id) => (id ? [id, ...(recent || []).filter((other) => other !== id)].slice(0, RECENT_KEPT) : recent || []);

// Keep task creation explicit. Searches with no matches never write anything.
function withTask(query, view, index) {
  // A path may also be in an opening message. Keep exact rail matches
  // available below the file results, even for a path or a leading slash.
  if (index && query.trim().length > 1 && view.scope !== 'all') {
    const literal = fold(query.trim());
    const hits = index.session.entries.filter((entry) => entry.fields.some((field) => field.includes(literal)));
    if (hits.length) {
      const extra = group('session', hits.slice(0, GROUP_LIMIT).map((entry) => result('session', entry, [literal], Date.now())), hits.length);
      view = { ...view, groups: [...view.groups, extra], flat: [...view.flat, ...extra.items] };
    }
  }
  const text = /^(?:>\s*)?(?:new\s+)?task\s+(.+)$/i.exec(query.trim())?.[1]?.trim();
  if (!text) return view;
  const item = { kind: 'command', key: 'task:add', id: 'task:add', text, title: 'Add task to My Day', detail: text };
  const groups = [{ key: 'task', label: 'New task', items: [item] }, ...view.groups];
  return { ...view, groups, flat: [item, ...view.flat] };
}

function railLabels(projects, dates) {
  const result = new Map();
  for (const group of [...projects, ...dates]) {
    for (const session of group.sessions) {
      if (group.label !== session.project) result.set(session.id, [result.get(session.id), group.label].filter(Boolean).join(' '));
    }
  }
  return result;
}

function commandsFor({ selected, orchEnabled, profiles = [], canReopen = false, screenAvailable = false }) {
  const rows = [
    ['hide', 'Hide contents', 'privacy screen sharing', 'F8'],
    ['protect', 'Leave Harbor out of screen shares', 'privacy protection screenshots'],
    ['new', 'New session', 'start open agent'],
    ['prefs', 'Preferences', 'settings'],
    ['plans', 'Plan usage', 'accounts limits resets heavy lifting routes'],
    ['search', 'Search the session list', 'rail filter project date'],
    ['help', 'Quick guide', 'help keys shortcuts', 'F1'],
    ['rail', 'Show or hide the session list', 'rail sidebar', 'Ctrl+Shift+B'],
    ['close-finished', 'Close the windows that are finished', 'bulk done clean up grid'],
    ['open-waiting', 'Open everything that needs you', 'bulk questions waiting blocked'],
    ['layout-tiles', 'Windows in a grid', 'layout tiles view'],
    ['layout-focus', 'One large window, the rest beside it', 'layout focus view'],
    ['layout-columns', 'Windows in columns', 'layout view side by side'],
    ['layout-board', 'Windows by state', 'layout board view needs you working finished'],
    ['agents', 'Agents', 'conversations stage'],
    ['artifacts', 'Files', 'artifacts output pictures'],
    ['tasks', 'Tasks', 'to do list'],
    ['notes', 'Notes', 'drafts'],
    ['board', 'Board', 'whiteboard canvas'],
  ];
  if (canReopen) rows.push(['reopen', 'Open the windows just closed', 'bulk undo restore']);
  if (orchEnabled) rows.push(['orch', 'Orchestration', 'workers queue runs']);
  if (selected && screenAvailable) rows.push(
    ['screen', 'Use screen', 'use a window with your agent computer control voice microphone task background watch', 'F9 to speak'],
  );
  if (selected) rows.push(
    ['keep-one', 'Close all but this one', 'bulk other windows'],
    ['panel', 'Session tools', 'side panel files activity artifacts', 'Ctrl+J'],
    ['comment', 'Comment on a page or picture', 'point at it feedback annotate screenshot', 'Ctrl+Shift+P'],
    ['side', 'Ask a side question', 'btw aside', 'Ctrl+;'],
    ['changes', 'Review changes', 'diff files lines notes edits'],
    ['focus', 'Expand or restore this window', 'focus full screen', 'Alt+Enter'],
    ['terminal', 'Show or hide the terminal', 'raw tty console'],
    ['close', 'Close this window', 'remove from stage'],
  );
  return [
    ...rows.map(([id, label, words, keys]) => ({ id, label, words, keys, group: 'Commands' })),
    ...['Claude auto mode', 'Resume in the same mode', 'Codex auto mode', 'Task checklist and edited files',
      'Prompt suggestions', 'Notifications', 'Theme and reading mode', 'Usage debug log'].map((label, i) =>
      ({ id: 'pref-' + i, label, words: 'preferences settings', group: 'Settings' })),
    ...profiles.map((profile) => ({ id: 'plan-' + profile.id, label: profile.label || profile.id, words: 'plan usage ' + profile.id, group: 'Plans' })),
  ];
}

module.exports = {
  commandsFor, withTask, railLabels,
  WORDS,
  GROUP_LIMIT,
  addRecent,
  ago,
  emptyWords,
  filesNote,
  fold,
  iconName,
  iconWord,
  indexJump,
  jumpResults,
  keepChoice,
  keyAction,
  moveChoice,
  openOptions,
  parseQuery,
  pointerMoved,
  stateWord,
  titleParts,
};
