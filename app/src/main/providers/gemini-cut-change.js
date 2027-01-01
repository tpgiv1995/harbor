'use strict';

// THE WHOLE OF A CHANGE AGY CUT SHORT. Its request for a file draws the first lines and "… 57 more lines (f full diff)". The
// call stands in the conversation's record before agy asks (measured on 1.6.7, 2026-12-31), with every line of it, so the card
// shows them on the desktop and the phone. The card then names both, the request on the screen and the change it showed
// (gemini.sign), and its answer counts for that change only. Where it is not certain which call the request is, the card
// stays as agy drew it, with its word about the missing lines.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { geminiFile, geminiEdits } = require('./gemini-turns.js');

const TAIL_BYTES = 4 * 1024 * 1024;
const MAX_TEXT = 60_000;
const key = (file) => String(file || '').replace(/^"+|"+$/g, '').replace(/\\/g, '/').toLowerCase();
const letters = (text) => String(text).replace(/\s+/g, '');
const linesOf = (text) => String(text ?? '').replace(/\r/g, '').replace(/\n$/, '').split('\n');

async function tailOf(record) {
  const handle = await fs.open(record, 'r');
  try {
    const { size } = await handle.stat();
    const bytes = Buffer.alloc(Math.min(size, TAIL_BYTES));
    await handle.read(bytes, 0, bytes.length, size - bytes.length);
    return bytes.toString('utf8');
  } finally { await handle.close(); }
}

// The file calls of the newest step that nobody has answered yet. A call's result stands at its own number: the step's, plus
// its place among the calls.
async function openWrites(record) {
  const done = new Set();
  for (const line of (await tailOf(record)).split('\n').reverse()) {
    let step;
    try { step = JSON.parse(line); } catch { continue; }
    if (step.type === 'USER_INPUT') return [];
    if (step.type !== 'PLANNER_RESPONSE') { if (['DONE', 'ERROR'].includes(step.status)) done.add(step.step_index); continue; }
    return (step.tool_calls || []).flatMap((call, i) => (
      ['write_file', 'edit_file'].includes(call?.name) && geminiFile(call.args || {}) && !done.has(step.step_index + 1 + i) ? [{ call, at: `${step.step_index}.${i}` }] : []));
  }
  return [];
}

// What the request shows, as signed lines: "31 +row 31". A long one wraps to a row without a number.
function drawnLines(menu) {
  const rows = [];
  for (const line of menu.permission.blocks.filter((block) => block.type === 'diff').flatMap((block) => block.text.split('\n'))) {
    const row = /^\s*\d+ ([+\- ])(.*)$/.exec(line);
    if (row) rows.push({ sign: row[1], text: row[2] }); else if (rows.length) rows.at(-1).text += line;
  }
  return rows;
}
const inOrder = (some, all) => { let at = 0; return some.every((text, i) => { at = all.findIndex((line, j) => j >= at && (line === text || (i === some.length - 1 && line.startsWith(text)))) + 1; return at > 0; }); };

// Whether the lines on the screen are this call's: the start of a new file with as many lines as agy counts, or lines an edit
// takes out and puts in.
function fits(call, menu) {
  const drawn = drawnLines(menu);
  const of = (sign) => drawn.filter((row) => row.sign === sign).map((row) => letters(row.text));
  if (!drawn.length || (menu.permission.toolName === 'Write' && call.name !== 'write_file')) return false;
  if (call.name === 'write_file') {
    const lines = linesOf(call.args.Content);
    const counted = Number(/\+([\d,]+)/.exec(menu.permission.blocks.find((block) => block.type === 'path').text.slice(key(geminiFile(call.args)).length))?.[1]?.replace(/,/g, ''));
    return !of('-').length && !of(' ').length && Math.abs(lines.length - counted) <= 1 && inOrder(of('+'), lines.slice(0, drawn.length).map(letters));
  }
  const edits = geminiEdits(call.args);
  return inOrder(of('-'), edits.flatMap((edit) => linesOf(edit.old_string)).map(letters)) && inOrder(of('+'), edits.flatMap((edit) => linesOf(edit.new_string)).map(letters));
}

const signed = (sign, text) => linesOf(text).map((line) => `${sign}${line}`);

async function wholeChange(menu, record) {
  if (!menu?.gemini?.cut || !record) return menu;
  const named = key(menu.permission.blocks.find((block) => block.type === 'path')?.text);
  const found = named ? (await openWrites(record).catch(() => [])).filter(({ call }) => {
    const file = key(geminiFile(call.args));
    return (named === file || named.startsWith(`${file} `)) && fits(call, menu);
  }) : [];
  if (found.length !== 1) return menu;
  const [{ call, at }] = found;
  const lines = call.name === 'write_file' ? signed('+', call.args.Content)
    : geminiEdits(call.args).flatMap((edit, i) => [...(i ? [''] : []), ...(edit.old_string ? signed('-', edit.old_string) : []), ...(edit.new_string ? signed('+', edit.new_string) : [])]);
  const text = lines.join('\n');
  const left = text.length - MAX_TEXT;
  const blocks = menu.permission.blocks.filter((block) => block.type !== 'diff' && !block.cut).concat({ type: 'diff', text: text.slice(0, MAX_TEXT) });
  if (left > 0) blocks.push({ type: 'text', text: `${left.toLocaleString('en-US')} more characters are not shown here. To read them all, open this session's >_ terminal on the computer and press f.` });
  const change = crypto.createHash('sha256').update(`${at}\n${text}`).digest('hex').slice(0, 16);
  return { ...menu, permission: { ...menu.permission, blocks }, gemini: { ...menu.gemini, sign: `${menu.gemini.sign}#${change}` } };
}

// One answer a window while its request stands there: the card asks again every 700 ms, and the record is read again only when
// it grew or another request is on the screen. A request the record does not explain is remembered too.
function createCutChanges({ stat = fs.stat, whole = wholeChange } = {}) {
  const seen = new Map(); // pane id -> { key, menu }
  return {
    forget: (paneId) => seen.delete(paneId),
    size: () => seen.size,
    async show(paneId, menu, record) {
      const now = record && await stat(record).catch(() => null);
      if (!now) return menu;
      const at = JSON.stringify([menu.gemini.sign, record, now.size, now.mtimeMs]);
      const known = seen.get(paneId);
      if (known?.at === at) return known.menu ? { ...menu, permission: known.menu.permission, gemini: known.menu.gemini } : menu;
      const found = await whole(menu, record);
      seen.set(paneId, { at, menu: found === menu ? null : found });
      return found;
    },
  };
}

module.exports = { wholeChange, createCutChanges };
