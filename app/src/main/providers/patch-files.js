'use strict';

// A unified diff (what `git diff` prints) as the files the review draws: the same
// shape session-changes.js gives for a session's own edits. Pure.

const path = require('node:path');
const { parseUnifiedDiff, LIMITS } = require('./session-changes.js');

const MAX_LINE_CHARS = 2000;

// git writes a name with other letters in quotes, as octal bytes.
function unquote(name) {
  const text = String(name).replace(/\t.*$/, '');
  if (!/^".*"$/.test(text)) return text;
  const inner = text.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] !== '\\') { bytes.push(...Buffer.from(inner[i])); continue; }
    const octal = /^[0-7]{3}/.exec(inner.slice(i + 1));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
    } else {
      i += 1;
      bytes.push(...Buffer.from({ n: '\n', t: '\t' }[inner[i]] || inner[i] || ''));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

const side = (line) => {
  const name = unquote(line.slice(4));
  return name === '/dev/null' ? null : name.replace(/^[abciow]\//, '');
};

function hunkRows(hunk) {
  let { oldStart: old, newStart: fresh } = hunk;
  return hunk.lines.map((line) => {
    const t = line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : 'ctx';
    const text = line.slice(1).replace(/\r$/, '');
    const row = {
      t,
      old: t === 'add' ? null : old,
      new: t === 'del' ? null : fresh,
      s: text.length > MAX_LINE_CHARS ? `${text.slice(0, MAX_LINE_CHARS)}…` : text,
    };
    if (t !== 'add') old += 1;
    if (t !== 'del') fresh += 1;
    return row;
  });
}

// One file's part of the patch. Header lines end at the first hunk: a removed line
// that reads "-- x" is content, not a file name.
function oneFile(lines, root) {
  const first = lines.findIndex((line) => line.startsWith('@@ '));
  const head = first < 0 ? lines : lines.slice(0, first);
  const find = (start) => head.find((line) => line.startsWith(start));
  const from = find('--- ') ? side(find('--- ')) : null;
  const to = find('+++ ') ? side(find('+++ ')) : null;
  const renamedFrom = find('rename from ') ? unquote(find('rename from ').slice(12)) : null;
  const renamedTo = find('rename to ') ? unquote(find('rename to ').slice(10)) : null;
  const both = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(head[0] || '');
  const name = to || renamedTo || from || (both ? both[2] : null);
  if (!name) return null;
  const full = (file) => (root ? path.resolve(root, file) : file);
  const hunks = first < 0 ? [] : parseUnifiedDiff(lines.slice(first).join('\n'))
    .map((hunk) => ({ header: '', lines: hunkRows(hunk), at: null, part: null }));
  let room = LIMITS.maxFileLines;
  let truncated = false;
  const shown = [];
  for (const hunk of hunks) {
    if (room <= 0) { truncated = true; break; }
    if (hunk.lines.length > room) { truncated = true; hunk.lines = hunk.lines.slice(0, room); }
    room -= hunk.lines.length;
    shown.push(hunk);
  }
  const count = (t) => shown.reduce((sum, hunk) => sum + hunk.lines.filter((line) => line.t === t).length, 0);
  const made = find('new file mode') || (from === null && to);
  const gone = find('deleted file mode') || (to === null && from);
  return {
    path: full(name),
    name: name.split(/[\\/]/).pop(),
    from: renamedFrom ? full(renamedFrom) : null,
    status: made ? 'new' : gone ? 'deleted' : 'edited',
    added: count('add'),
    removed: count('del'),
    hunks: shown,
    truncated,
    note: head.some((line) => /^(?:Binary files |GIT binary patch)/.test(line)) ? 'This is not a text file, so its lines cannot be shown.' : null,
  };
}

function patchFiles(text, { root = null } = {}) {
  const parts = [];
  let oldLeft = 0; // lines of the open hunk still to come: inside it nothing is a header
  let newLeft = 0;
  let open = false; // a file whose first hunk has not come yet
  for (const line of String(text ?? '').split('\n')) {
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (oldLeft > 0 || newLeft > 0) {
      if (line[0] !== '+' && line[0] !== '\\') oldLeft -= 1;
      if (line[0] !== '-' && line[0] !== '\\') newLeft -= 1;
    } else if (hunk) {
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[2] ?? 1);
      open = false;
    } else if (line.startsWith('diff --git ') || (line.startsWith('--- ') && !open)) {
      parts.push([]);
      open = true;
    }
    parts.at(-1)?.push(line);
  }
  const files = parts.map((lines) => oneFile(lines, root)).filter(Boolean);
  const kept = files.slice(0, LIMITS.maxFiles);
  const cut = files.length > kept.length;
  return { ok: true, root, files: kept, missing: cut ? [`Only the first ${kept.length} files are shown.`] : [], tooBig: cut };
}

module.exports = { patchFiles };
