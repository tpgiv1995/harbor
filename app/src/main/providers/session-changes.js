'use strict';

// WHAT THIS SESSION CHANGED, FILE BY FILE, TAKEN FROM ITS OWN TRANSCRIPT.
//
// Never `git diff`: several sessions work in one folder, and git would show one
// session's lines under another's name.
//
// The transcript is read newest first, in pieces, never whole, and only until
// the limits below are reached. Only lines that can matter are decoded.
//
// SEVERAL EDITS OF ONE FILE are undone one by one, newest first, starting from
// the file as it is on disk now. When every changed block is found where the
// record puts it, the result is the session's combined change, numbered as the
// file is today, and it can hold nothing another session wrote: only this
// session's patches are undone. When any block is not found, the edits are
// shown one after another, each with its time and the numbers it had then.
// (Comparing each edit's "file before" with the last one's result is not
// possible: Claude Code leaves `originalFile` null on most Edit results.)
//
// The disk only checks and numbers. It never says what changed.

const fs = require('node:fs');
const path = require('node:path');
const { answerIndex, geminiFile, geminiEdits, geminiWrite, geminiResult } = require('./gemini-turns.js');
const { openRolloutTail } = require('./rollout-reader.js');
const { isApiRequestRecordBytes } = require('./claude-request-records.js');

const LIMITS = {
  chunkBytes: 1024 * 1024,
  maxBytes: 2 * 1024 * 1024 * 1024, // read at most this much of a transcript
  packedBytes: 64 * 1024 * 1024, // and this much of a compressed Codex chat
  maxLineBytes: 32 * 1024 * 1024, // one record; a longer one is passed over
  maxFiles: 400,
  maxLines: 20_000,
  maxFileLines: 5_000,
  maxDiskFile: 4 * 1024 * 1024,
  maxDiskTotal: 64 * 1024 * 1024,
};
const CONTEXT = 3;
const MAX_LINE_CHARS = 2000;
const NEWLINE = 10;

const SAY = {
  commands: 'Files changed by commands are not listed.',
  helpers: 'Changes made by helper agents are not listed.',
  notebooks: 'Notebook edits are not listed.',
  rewound: 'Edits from a rewound part of this chat are left out.',
  unseen: 'Some edits were recorded without their result and are not listed.',
  cursor: 'Cursor chats do not record their edits, so none can be listed.',
  unknown: 'Harbor cannot read the edits in this kind of chat.',
  moved: 'This file has changed since these edits. Each one is shown as it was made, with the line numbers of that moment.',
  gone: 'This file is no longer there. Each edit is shown as it was made.',
  unnumbered: 'The record does not give line numbers for these edits.',
  later: 'This file was changed again later. Line numbers are from the end of that turn.',
  unchecked: 'This file is too large to check. Each edit is shown as it was made.',
  append: 'These lines were appended to the file.',
  overwritten: 'This file was written over, and the record does not show what changed.',
};

const tick = () => new Promise((resolve) => setImmediate(resolve));

// ---- the transcript, newest line first ----

async function* linesFromEnd(file, limits, state) {
  const packed = file.endsWith('.zst');
  const handle = await openRolloutTail(file, limits.packedBytes);
  try {
    const { size } = await handle.stat();
    const floor = Math.max(0, size - (packed ? limits.packedBytes : limits.maxBytes));
    let carry = []; // the end of a line whose start has not been read yet
    let carried = 0;
    let dropping = false;
    for (let end = size; end > floor;) {
      const start = Math.max(floor, end - limits.chunkBytes);
      const buffer = Buffer.allocUnsafe(end - start);
      let filled = 0;
      while (filled < buffer.length) {
        const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, start + filled);
        if (!bytesRead) throw Object.assign(new Error('the transcript became shorter while it was read'), { code: 'SHORTER' });
        filled += bytesRead;
      }
      let stop = buffer.length;
      for (;;) {
        const at = stop > 0 ? buffer.lastIndexOf(NEWLINE, stop - 1) : -1;
        if (at < 0) break;
        const piece = buffer.subarray(at + 1, stop);
        if (!dropping) {
          const line = carry.length ? Buffer.concat([piece, ...carry]) : piece;
          if (line.length) yield line;
        }
        carry = []; carried = 0; dropping = false;
        stop = at;
      }
      if (stop > 0 && !dropping) {
        carry.unshift(buffer.subarray(0, stop));
        carried += stop;
        if (carried > limits.maxLineBytes) { carry = []; carried = 0; dropping = true; }
      }
      end = start;
      await tick();
    }
    if (floor > 0) state.cutShort = floor;
    else if (carry.length && !dropping) yield Buffer.concat(carry);
  } finally {
    await handle.close();
  }
}

// ---- what is collected ----

const splitContent = (text) => {
  const lines = String(text ?? '').replace(/^﻿/, '').split('\n').map((line) => line.replace(/\r$/, ''));
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
};
const clean = (line) => String(line).replace(/\r$/, '').replace(/^([ +-])﻿/, '$1');

const created = (content) => ({ kind: 'create', hunks: [{ oldStart: 0, newStart: 1, lines: splitContent(content).map((s) => `+${s}`) }] });
const deleted = (content) => ({ kind: 'delete', hunks: [{ oldStart: 1, newStart: 0, lines: splitContent(content).map((s) => `-${s}`) }] });
const writtenWhole = (content) => ({ kind: 'whole', hunks: [{ oldStart: null, newStart: 1, lines: splitContent(content).map((s) => `+${s}`) }] });
const loose = (before, after) => ({ kind: 'loose', hunks: [{ oldStart: null, newStart: null, lines: lineDiff(splitContent(before), splitContent(after)) }] });
const patched = (hunks) => ({ kind: 'patch', hunks: hunks.map((h) => ({ oldStart: h.oldStart, newStart: h.newStart, lines: (h.lines || []).filter((l) => typeof l === 'string' && l[0] !== '\\').map(clean) })) });

// A plain line diff, for the edits that record only the old text and the new.
function lineDiff(before, after) {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  const out = before.slice(0, head).map((s) => ` ${s}`);
  if (a.length * b.length > 1_000_000) {
    out.push(...a.map((s) => `-${s}`), ...b.map((s) => `+${s}`));
  } else {
    const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { out.push(` ${a[i]}`); i += 1; j += 1; }
      else if (i < a.length && (j >= b.length || table[i + 1][j] >= table[i][j + 1])) { out.push(`-${a[i]}`); i += 1; }
      else { out.push(`+${b[j]}`); j += 1; }
    }
  }
  return out.concat(before.slice(before.length - tail).map((s) => ` ${s}`));
}

function parseUnifiedDiff(text) {
  const hunks = [];
  const lines = String(text ?? '').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  for (const line of lines) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) hunks.push({ oldStart: Number(header[1]), newStart: Number(header[2]), lines: [] });
    else if (hunks.length && line[0] !== '\\') hunks[hunks.length - 1].lines.push(line === '' ? ' ' : line);
  }
  return hunks;
}

// One file, however a record spelled it.
function pathKey(file) {
  const key = String(file).replaceAll('\\', '/');
  return /^(?:[a-z]:|\/\/)/i.test(key) ? key.toLowerCase() : key;
}

function createStore(limits) {
  const files = new Map(); // key -> { path, from, edits: newest first }
  const aliases = new Map(); // old key -> the key a later rename gave it
  const store = { files, seq: 0, lines: 0, full: null };
  store.add = (filePath, edit, at, { from = null } = {}) => {
    if (store.full) return;
    let key = pathKey(filePath);
    key = aliases.get(key) || key;
    let entry = files.get(key);
    if (!entry) {
      if (files.size >= limits.maxFiles) { store.full = 'files'; return; }
      entry = { path: String(filePath), from: null, edits: [] };
      files.set(key, entry);
    }
    if (from && pathKey(from) !== key) { entry.from = from; aliases.set(pathKey(from), key); }
    let count = 0;
    let truncated = false;
    for (const hunk of edit.hunks) {
      const room = limits.maxFileLines - count;
      if (hunk.lines.length > room) { hunk.lines = hunk.lines.slice(0, Math.max(0, room)); truncated = true; }
      count += hunk.lines.length;
    }
    if (store.lines + count > limits.maxLines && store.seq > 0) { store.full = 'lines'; if (!entry.edits.length) files.delete(key); return; }
    store.lines += count;
    store.seq += 1;
    entry.edits.push({ ...edit, at: at || null, seq: store.seq, truncated });
  };
  return store;
}

// ---- which commands write files ----

const COMMAND_START = String.raw`(?:^|[;&|({\n]|\$\()\s*(?:sudo\s+)?`;
const WRITERS = [
  new RegExp(`${COMMAND_START}(?:rm|mv|cp|tee|patch|truncate|del|ren|move|copy|unzip)\\s`, 'i'),
  new RegExp(`${COMMAND_START}sed(?=\\s)[^|;\\n]*?(?:\\s-[a-zA-Z]*i\\b|--in-place)`),
  new RegExp(`${COMMAND_START}git(?:\\s+-C\\s+\\S+)?\\s+(?:apply|am|checkout|restore|reset|revert|merge|rebase|pull|stash|cherry-pick|rm|mv|clean|switch)\\b`),
  new RegExp(`${COMMAND_START}(?:npm|pnpm|yarn)\\s+(?:i|ci|install|add|remove|uninstall|update|version)\\b`),
  /\b(?:Set-Content|Add-Content|Out-File|Clear-Content|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item)\b/i,
  /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|write_text|write_bytes)\s*\(/,
  /\bopen\([^)\n]*,\s*['"][wax]b?\+?['"]/,
  // a redirect into a file; not 2>&1, not /dev/null, not an arrow
  /(?<![=\-<>&|])(?:\d|&)?>>?(?![&>=(])\s*(?!\/dev\/null|\$null|nul\b)["']?[\w.~$/\\%{-]/i,
];
const writesFiles = (command) => {
  const text = String(command ?? '').slice(0, 20_000);
  return Boolean(text) && WRITERS.some((re) => re.test(text));
};

// ---- one reader for each kind of chat ----

const has = (line, mark) => line.includes(mark);
const parse = (line) => { try { return JSON.parse(line.toString('utf8')); } catch { return null; } };
const timeOf = (ts) => { const ms = Date.parse(ts); return Number.isFinite(ms) ? ms : null; };

function claudeReader(state) {
  const { store } = state;
  // Asked for here: transcript.js requires this file for its own `changes` call.
  const { userTextFor } = require('./transcript.js');
  const done = new Set(); // calls whose result carried the applied patch
  const results = new Map(); // call id -> whether it worked
  let waitFor = null; // the record a later prompt was attached to
  let aside = null; // what was read on the way there

  const noteResult = (id, ok) => {
    results.set(id, ok);
    if (results.size > 4000) results.delete(results.keys().next().value);
  };

  const userRecord = (o, target) => {
    const content = o.message?.content;
    const parts = Array.isArray(content) ? content : [];
    const answers = parts.filter((part) => part?.type === 'tool_result');
    if (answers.length) {
      const r = o.toolUseResult;
      for (const part of answers) {
        noteResult(part.tool_use_id, !part.is_error);
        if (part.is_error || answers.length !== 1 || !r || typeof r !== 'object' || !Array.isArray(r.structuredPatch) || typeof r.filePath !== 'string') continue;
        done.add(part.tool_use_id);
        if (r.type === 'create') target.add(r.filePath, created(r.content), o.timestamp);
        else if (r.structuredPatch.length) target.add(r.filePath, patched(r.structuredPatch), o.timestamp);
        else if (r.type === 'update' && r.originalFile !== r.content) target.add(r.filePath, { kind: 'unknown', hunks: [] }, o.timestamp);
      }
      return;
    }
    if (o.isMeta || o.isCompactSummary || o.origin?.kind === 'task-notification') return;
    const text = typeof content === 'string' ? content : parts.filter((part) => part?.type === 'text').map((part) => part.text).join('\n');
    const interrupted = text.startsWith('[Request interrupted');
    if (!waitFor && !interrupted && (userTextFor(text) || parts.some((part) => part?.type === 'image'))) state.prompt(timeOf(o.timestamp));
    // A prompt attached further back than the line before it is a rewind: all
    // that was written in between is no longer part of the chat.
    if (o.parentUuid && !waitFor) { waitFor = o.parentUuid; aside = createStore(state.limits); }
  };

  const assistantRecord = (o, target) => {
    for (const part of Array.isArray(o.message?.content) ? o.message.content : []) {
      if (part?.type !== 'tool_use') continue;
      const input = part.input && typeof part.input === 'object' ? part.input : {};
      const worked = results.get(part.id) === true;
      if (part.name === 'Bash' || part.name === 'PowerShell') { if (results.get(part.id) !== false && writesFiles(input.command)) state.commands = true; }
      else if (part.name === 'Agent' || part.name === 'Task') state.helpers = true;
      else if (part.name === 'NotebookEdit') { if (worked) state.notebooks = true; }
      else if (worked && !done.has(part.id) && typeof input.file_path === 'string') {
        // No patch in the result: the call says what was asked, and it worked.
        if (part.name === 'Write') target.add(input.file_path, writtenWhole(input.content), o.timestamp);
        else if (part.name === 'Edit') target.add(input.file_path, loose(input.old_string, input.new_string), o.timestamp);
        else if (part.name === 'MultiEdit') for (const edit of [...(input.edits || [])].reverse()) target.add(input.file_path, loose(edit?.old_string, edit?.new_string), o.timestamp);
      }
    }
  };

  return {
    line(line) {
      if (isApiRequestRecordBytes(line)) return;
      if (waitFor && has(line, `"uuid":"${waitFor}"`)) {
        const found = parse(line);
        if (found) {
          if (found.type !== 'user' && found.type !== 'assistant' && found.parentUuid) { waitFor = found.parentUuid; return; }
          if (aside.seq) state.rewound = true;
          waitFor = null;
          aside = null;
        }
      }
      const edit = has(line, '"structuredPatch"');
      const answer = has(line, '"tool_use_id"');
      const prompt = !answer && has(line, '"type":"user"');
      const call = !answer && has(line, '"type":"tool_use"');
      if (!edit && !answer && !prompt && !call) return;
      // A long result of a read or a command: only whether it worked matters.
      if (answer && !edit && !prompt && line.length > 4096) {
        const text = line.toString('latin1');
        const id = /"tool_use_id":"([\w-]+)"/.exec(text)?.[1];
        if (id) noteResult(id, !text.includes('"is_error":true'));
        return;
      }
      const o = parse(line);
      if (!o) return;
      if (o.isSidechain) { if (edit) state.helpers = true; return; }
      if (!state.root && typeof o.cwd === 'string') state.root = o.cwd;
      if (state.older(timeOf(o.timestamp))) return;
      const target = waitFor ? aside : store;
      if (o.type === 'user') userRecord(o, target);
      else if (o.type === 'assistant') assistantRecord(o, target);
    },
    // The whole file was read and the record a prompt pointed at is not in it:
    // nothing can be called abandoned, so what was set aside counts after all.
    end(whole) {
      if (!aside) return;
      if (!whole) { if (aside.seq) state.rewound = true; return; }
      const entries = [...aside.files.values()].flatMap((f) => f.edits.map((edit) => ({ f, edit }))).sort((a, b) => a.edit.seq - b.edit.seq);
      for (const { f, edit } of entries) store.add(f.path, edit, edit.at, { from: f.from });
    },
  };
}

const CODEX_SHELLS = new Set(['exec_command', 'shell', 'shell_command', 'local_shell']);

function codexReader(state) {
  const { store } = state;
  let skipTurns = 0; // turns a later rollback took back
  let changes = 0;
  let patchCalls = 0;
  const seen = new Set(); // one change can be reported by two records
  // The prompt that opened the task being read: its own time, which is the time
  // on its bubble. `task_started` is stamped a moment before it.
  let asked = null;
  const flush = () => { if (asked) state.prompt(asked.ms, asked.seq); asked = null; };

  const change = (file, c, at) => {
    const type = c?.type || 'update';
    const moved = c?.move_path || null;
    const body = String(c?.unified_diff ?? c?.content ?? '');
    const signature = `${state.turns}\0${file}\0${type}\0${body}`;
    if (seen.has(signature)) return;
    if (seen.size > 2000) seen.clear();
    seen.add(signature);
    let edit;
    if (type === 'add') edit = created(body);
    else if (type === 'delete') edit = deleted(body);
    else {
      const hunks = parseUnifiedDiff(body);
      if (hunks.length) edit = patched(hunks);
      else if (moved && !body) edit = { kind: 'patch', hunks: [] };
      else edit = { kind: 'loose', hunks: [{ oldStart: null, newStart: null, lines: body.split('\n').filter((l) => /^[ +-]/.test(l)) }] };
    }
    store.add(moved || file, edit, at, moved ? { from: file } : {});
  };

  return {
    line(line) {
      const event = has(line, '"FileChange"') || has(line, 'patch_apply_end') || has(line, '"task_started"') || has(line, 'thread_rolled_back');
      const call = has(line, '_call"') || has(line, 'CommandExecution');
      const typed = has(line, '"user_message"') || has(line, '"UserMessage"');
      const context = !state.root && (has(line, '"turn_context"') || has(line, '"session_meta"'));
      if (!event && !call && !context && !typed) return;
      const o = parse(line);
      if (!o) return;
      const p = o.payload || {};
      if (!state.root && typeof p.cwd === 'string') state.root = p.cwd;
      if (state.older(timeOf(o.timestamp))) return;
      if (o.type === 'event_msg' && p.type === 'thread_rolled_back') { skipTurns += Number(p.num_turns) || 0; return; }
      if (o.type === 'event_msg' && p.type === 'task_started') {
        if (skipTurns) skipTurns -= 1;
        else flush();
        asked = null;
        return;
      }
      const item = p.type === 'item_completed' ? p.item || {} : null;
      if (p.type === 'user_message' || item?.type === 'UserMessage') {
        if (!skipTurns) asked = { ms: timeOf(o.timestamp), seq: store.seq };
        return;
      }
      if (item?.type === 'FileChange' || p.type === 'patch_apply_end') {
        changes += 1;
        const failed = item ? item.status !== 'completed' : p.success === false;
        if (failed) return;
        if (skipTurns) { state.rewound = true; return; }
        for (const [file, c] of Object.entries((item || p).changes || {})) change(file, c, o.timestamp);
      } else if (item?.type === 'CommandExecution') {
        if (writesFiles(Array.isArray(item.command) ? item.command[item.command.length - 1] : item.command)) state.commands = true;
      } else if (o.type === 'response_item' && /^(?:function|custom_tool)_call$/.test(p.type)) {
        if (p.name === 'apply_patch') patchCalls += 1;
        else if (p.name === 'spawn_agent') state.helpers = true;
        else if (CODEX_SHELLS.has(p.name)) {
          let input = p.arguments ?? p.input;
          try { input = JSON.parse(input); } catch { /* a command as text */ }
          const command = input?.cmd ?? input?.command ?? input;
          if (writesFiles(Array.isArray(command) ? command[command.length - 1] : command)) state.commands = true;
        }
      }
    },
    end() { flush(); if (patchCalls && !changes) state.unseen = true; },
  };
}

const GEMINI_EDITS = new Set(['edit_file', 'replace_file_content', 'multi_replace_file_content', 'write_file', 'write_to_file']);

// An edit result says "... starting at line 68 (+20/-0 lines)." The number is
// used only when the old and new text give those same counts.
function geminiEdit(args, result) {
  const chunks = geminiEdits(args);
  const said = /Made 1 replacement\b[^\n]*starting at line (\d+) \(\+(\d+)\/-(\d+) lines\)/.exec(result);
  if (chunks.length === 1 && said) {
    const lines = lineDiff(splitContent(chunks[0].old_string), splitContent(chunks[0].new_string));
    const added = lines.filter((l) => l[0] === '+').length;
    const removed = lines.filter((l) => l[0] === '-').length;
    if (added === Number(said[2]) && removed === Number(said[3])) return [patched([{ oldStart: Number(said[1]), newStart: Number(said[1]), lines }])];
  }
  return chunks.map((chunk) => loose(chunk.old_string, chunk.new_string)).reverse();
}

function geminiReader(state) {
  const { store } = state;
  // Consume matched pairs as we read. Only an out-of-order or unanswered
  // call holds up earlier changes, and only as far as the prompt.
  const results = new Map();
  const pending = [];
  let boundary = Infinity;
  function flush(final = false) {
    let used = 0;
    for (const { name, args, at, index } of pending) {
      const result = results.get(index);
      if (!result && !final) break;
      used++;
      if (!result) { state.unseen = true; continue; }
      results.delete(index);
      if (result.failed) continue;
      const file = geminiFile(args);
      if (!file) continue;
      if (name.startsWith('write')) {
        const content = args.Content ?? args.CodeContent ?? '';
        const kind = geminiWrite(args, result.text);
        if (kind === 'create') store.add(file, created(content), at);
        else if (kind === 'append') store.add(file, { ...loose('', content), kind }, at);
        else store.add(file, { ...writtenWhole(content), kind: 'overwrite' }, at);
      } else for (const edit of geminiEdit(args, result.text)) store.add(file, edit, at);
    }
    if (used) pending.splice(0, used);
    if (final) results.clear();
  }
  return {
    line(line) {
      const o = parse(line);
      if (!o || state.older(timeOf(o.created_at))) return;
      // Windows agy 1.6.7 leaves the log intact on rewind. Its next prompt reuses the old step number.
      if (Number.isInteger(o.step_index) && o.step_index >= boundary) { state.rewound = true; return; }
      if (o.type === 'USER_INPUT') {
        flush(true);
        state.prompt(timeOf(o.created_at));
        if (Number.isInteger(o.step_index)) boundary = o.step_index;
      } else if (o.type === 'GENERIC' && Number.isInteger(o.step_index)) {
        if (!results.has(o.step_index)) results.set(o.step_index, {
          failed: o.status !== 'DONE' || geminiResult(o).failed,
          // Copy the small receipt so a substring cannot keep a whole read_file result alive.
          text: Buffer.from(String(o.content || '').slice(0, 1000)).toString(),
        });
        if (pending[0]?.index === o.step_index) flush();
      } else if (o.type === 'PLANNER_RESPONSE' && Array.isArray(o.tool_calls)) {
        for (let i = o.tool_calls.length - 1; i >= 0; i--) {
          const { name, args = {} } = o.tool_calls[i] || {};
          if (name === 'run_command' && writesFiles(args?.CommandLine ?? args?.command)) state.commands = true;
          if (name === 'invoke_subagent') state.helpers = true;
          if (GEMINI_EDITS.has(name) && args) pending.push({ name, args, at: o.created_at, index: answerIndex(o, i) });
        }
        flush();
      }
    },
    end() { flush(true); },
  };
}

const READERS = { claude: claudeReader, codex: codexReader, gemini: geminiReader };

// ---- putting one file together ----

// `ops` is the change so far: 'ctx' is in both, 'add' only in the newer file,
// 'del' only in the older one. Undoing an edit needs the file as that edit left
// it (everything but 'add'). False when the edit's lines are not there.
function undo(ops, edit) {
  const at = [];
  for (let i = 0; i < ops.length; i += 1) if (ops[i].t !== 'add') at.push(i);
  if (edit.kind === 'create') {
    const lines = edit.hunks[0].lines;
    if (lines.length !== at.length || at.some((op, i) => ops[op].s !== lines[i].slice(1))) return false;
    for (let i = at.length - 1; i >= 0; i -= 1) {
      if (ops[at[i]].t === 'del') ops.splice(at[i], 1);
      else ops[at[i]].t = 'add';
    }
    return true;
  }
  if (edit.kind === 'delete') {
    if (at.length) return false;
    for (const line of edit.hunks[0].lines) ops.push({ t: 'del', s: line.slice(1) });
    return true;
  }
  const placed = [];
  for (const hunk of edit.hunks) {
    const now = hunk.lines.filter((line) => line[0] !== '-').map((line) => line.slice(1));
    const fits = (pos) => pos >= 0 && pos + now.length <= at.length && now.every((s, i) => ops[at[pos + i]].s === s);
    let pos = Math.max(0, hunk.newStart - 1);
    if (!now.length) { if (pos > at.length) return false; }
    else if (!fits(pos)) {
      // Something above it moved the block. It is taken only if it is in the
      // file exactly once and long enough to be no accident.
      if (now.length < 3 || !now.some((s) => s.trim().length > 3)) return false;
      let found = -1;
      for (let i = 0; i + now.length <= at.length; i += 1) {
        if (!fits(i)) continue;
        if (found >= 0) return false;
        found = i;
      }
      if (found < 0) return false;
      pos = found;
    }
    placed.push({ hunk, pos, length: now.length });
  }
  placed.sort((a, b) => b.pos - a.pos);
  if (placed.some((p, i) => i && p.pos + p.length > placed[i - 1].pos)) return false;
  // Bottom up, so a change never moves the places still to be changed.
  for (const { hunk, pos } of placed) {
    let cursor = pos < at.length ? at[pos] : ops.length;
    for (const line of hunk.lines) {
      const sign = line[0];
      if (sign === '-') { ops.splice(cursor, 0, { t: 'del', s: line.slice(1) }); cursor += 1; continue; }
      while (cursor < ops.length && ops[cursor].t === 'add') cursor += 1;
      if (sign === '+') {
        if (ops[cursor].t === 'del') { ops.splice(cursor, 1); continue; }
        ops[cursor].t = 'add';
      }
      cursor += 1;
    }
  }
  return true;
}

// Removed lines before added ones, and a line taken out and put back is unchanged.
function tidy(ops) {
  const out = [];
  let dels = [];
  let adds = [];
  const flush = () => {
    let head = 0;
    while (head < dels.length && head < adds.length && dels[head].s === adds[head].s) head += 1;
    let tail = 0;
    while (tail < dels.length - head && tail < adds.length - head && dels[dels.length - 1 - tail].s === adds[adds.length - 1 - tail].s) tail += 1;
    const same = (list) => list.map((op) => ({ t: 'ctx', s: op.s }));
    out.push(...same(dels.slice(0, head)), ...dels.slice(head, dels.length - tail), ...adds.slice(head, adds.length - tail), ...same(dels.slice(dels.length - tail)));
    dels = []; adds = [];
  };
  for (const op of ops) {
    if (op.t === 'del') dels.push(op);
    else if (op.t === 'add') adds.push(op);
    else { flush(); out.push(op); }
  }
  flush();
  return out;
}

const shownText = (s) => (s.length > MAX_LINE_CHARS ? `${s.slice(0, MAX_LINE_CHARS)}…` : s);

function header(lines) {
  const olds = lines.filter((l) => l.old !== null);
  const news = lines.filter((l) => l.new !== null);
  if (!olds.length && !news.length) return '';
  return `@@ -${olds[0]?.old ?? 0},${olds.length} +${news[0]?.new ?? 0},${news.length} @@`;
}

// The whole file's ops as hunks, with CONTEXT unchanged lines around a change.
function hunksOf(ops) {
  let old = 0;
  let fresh = 0;
  const lines = ops.map((op) => ({ t: op.t, old: op.t === 'add' ? null : (old += 1), new: op.t === 'del' ? null : (fresh += 1), s: shownText(op.s) }));
  const hunks = [];
  let from = -1;
  let to = -1;
  const push = () => {
    if (from < 0) return;
    const part = lines.slice(from, to + 1);
    hunks.push({ header: header(part), lines: part, at: null, part: null });
  };
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].t === 'ctx') continue;
    const start = Math.max(0, i - CONTEXT);
    if (from >= 0 && start > to + 1) { push(); from = start; }
    else if (from < 0) from = start;
    to = Math.min(lines.length - 1, i + CONTEXT);
  }
  push();
  return hunks;
}

// One edit as it was recorded, with the numbers it had then.
function recordedHunks(edit, part, at) {
  return edit.hunks.filter((hunk) => hunk.lines.length).map((hunk) => {
    let old = hunk.oldStart;
    let fresh = hunk.newStart;
    const lines = hunk.lines.map((line) => {
      const t = line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : 'ctx';
      const row = { t, old: t === 'add' || old === null ? null : old, new: t === 'del' || fresh === null ? null : fresh, s: shownText(line.slice(1)) };
      if (t !== 'add' && old !== null) old += 1;
      if (t !== 'del' && fresh !== null) fresh += 1;
      return row;
    });
    return { header: header(lines), lines, at, part };
  });
}

const isLocal = (file) => path.isAbsolute(file) && !/^[\\/]{2}/.test(file);

async function diskLines(file, budget, limits) {
  if (!isLocal(file)) return { state: 'unchecked' };
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile() || stat.size > limits.maxDiskFile || budget.bytes + stat.size > limits.maxDiskTotal) return { state: 'unchecked' };
    budget.bytes += stat.size;
    return { state: 'read', lines: splitContent(await fs.promises.readFile(file, 'utf8')) };
  } catch (error) {
    return { state: error?.code === 'ENOENT' ? 'gone' : 'unchecked' };
  }
}

async function combine(entry, budget, limits) {
  const { edits } = entry;
  if (!edits.every((e) => !e.truncated && ['patch', 'create', 'delete'].includes(e.kind))) {
    return { why: edits.some((e) => e.kind === 'unknown') ? 'overwritten' : edits.some((e) => e.kind === 'loose' || e.kind === 'whole') ? 'unnumbered' : null };
  }
  const disk = await diskLines(entry.path, budget, limits);
  if (disk.state === 'unchecked') return { why: 'unchecked' };
  if (disk.state === 'gone' && edits[0].kind !== 'delete') return { why: 'gone' };
  let ops = (disk.lines || []).map((s) => ({ t: 'ctx', s }));
  const later = edits.filter((e) => e.later);
  const own = edits.filter((e) => !e.later);
  let steps = 0;
  const unwind = async (list) => {
    for (const edit of list) {
      if (!undo(ops, edit)) return false;
      if ((steps += 1) % 20 === 0) await tick();
    }
    return true;
  };
  if (!await unwind(later)) return { why: 'moved' };
  // One turn only: what later turns did is taken off and forgotten first.
  if (later.length) ops = ops.filter((op) => op.t !== 'add').map((op) => ({ t: 'ctx', s: op.s }));
  if (!await unwind(own)) return { why: 'moved' };
  return { hunks: hunksOf(tidy(ops)), why: later.length ? 'later' : null };
}

async function buildFile(entry, budget, limits) {
  const own = entry.edits.filter((e) => !e.later);
  if (!own.length) return null;
  const newest = own[0];
  const oldest = own[own.length - 1];
  const status = newest.kind === 'delete' ? 'deleted' : oldest.kind === 'create' ? 'new' : 'edited';
  const combined = await combine(entry, budget, limits);
  let { hunks } = combined;
  if (!hunks) {
    const inOrder = [...own].reverse();
    hunks = inOrder.flatMap((edit, i) => recordedHunks(edit, i + 1, edit.at));
  } else if (combined.why === 'later') {
    hunks = hunks.map((h) => ({ ...h, at: newest.at }));
  }
  let added = 0;
  let removed = 0;
  let count = 0;
  let truncated = own.some((e) => e.truncated);
  const shown = [];
  for (const hunk of hunks) {
    const room = limits.maxFileLines - count;
    if (room <= 0) { truncated = true; break; }
    const lines = hunk.lines.length > room ? hunk.lines.slice(0, room) : hunk.lines;
    if (lines !== hunk.lines) truncated = true;
    count += lines.length;
    for (const line of lines) { if (line.t === 'add') added += 1; else if (line.t === 'del') removed += 1; }
    shown.push({ ...hunk, lines });
  }
  // Nothing left of it (made and removed again, or changed back) is no change.
  if (!shown.length && combined.hunks && !entry.from && !truncated) return null;
  return {
    path: entry.path,
    name: entry.path.split(/[\\/]/).filter(Boolean).pop() || entry.path,
    from: entry.from,
    status,
    added,
    removed,
    hunks: shown,
    truncated,
    note: own.some(edit => edit.kind === 'overwrite') ? SAY.overwritten
      : own.every(edit => edit.kind === 'append') ? SAY.append : combined.why ? SAY[combined.why] : null,
    first: oldest.seq,
  };
}

// ---- the whole answer ----

const failed = (reason) => ({ ok: false, reason, root: null, files: [], missing: [], tooBig: false });

// `sinceKey` is the time stamp of the prompt that began one turn (the `ts` its
// conversation block carries); only that turn's changes are returned.
async function sessionChanges({ file, provider = 'claude', root = null, sinceKey = null, limits: override } = {}) {
  if (provider === 'cursor') return { ok: true, root: null, files: [], missing: [SAY.cursor], tooBig: false };
  if (!Object.hasOwn(READERS, provider)) return { ok: true, root: null, files: [], missing: [SAY.unknown], tooBig: false };
  if (!file) return failed('gone');
  const limits = { ...LIMITS, ...override };
  const since = sinceKey === null || sinceKey === undefined ? null : timeOf(sinceKey);
  if (sinceKey && since === null) return failed('not read');

  const store = createStore(limits);
  const marks = []; // the prompts seen, newest first, with how much came after each
  const state = {
    limits, store, root, reachedStart: false, turns: 0,
    commands: false, helpers: false, notebooks: false, rewound: false, unseen: false, cutShort: 0,
    prompt(ms, seq = store.seq) { state.turns += 1; marks.push({ ms, seq }); },
    older(ms) {
      if (since === null || ms === null || ms >= since) return false;
      state.reachedStart = true;
      return true;
    },
  };
  const reader = READERS[provider](state);
  try {
    for await (const line of linesFromEnd(file, limits, state)) {
      reader.line(line);
      if (state.reachedStart || store.full) break;
    }
    reader.end(!state.reachedStart && !store.full && !state.cutShort);
  } catch (error) {
    return failed(error?.code === 'ENOENT' ? 'gone' : 'not read');
  }

  // The turn that began at `sinceKey` ends where the next prompt begins.
  if (since !== null) {
    const after = marks.filter((mark) => mark.ms !== null && mark.ms >= since);
    const next = after.length > 1 ? after[after.length - 2] : null;
    if (next) for (const entry of store.files.values()) for (const edit of entry.edits) edit.later = edit.seq <= next.seq;
  }

  const budget = { bytes: 0 };
  const files = [];
  for (const entry of store.files.values()) {
    const built = await buildFile(entry, budget, limits);
    if (built) files.push(built);
    await tick();
  }
  // In the order the session first touched them.
  files.sort((a, b) => b.first - a.first);
  for (const built of files) delete built.first;

  const missing = [];
  if (state.commands) missing.push(SAY.commands);
  if (state.helpers) missing.push(SAY.helpers);
  if (state.notebooks) missing.push(SAY.notebooks);
  if (state.rewound) missing.push(SAY.rewound);
  if (state.unseen) missing.push(SAY.unseen);
  if (store.full === 'files') missing.push(`Older changes are left out: the list stops at ${limits.maxFiles.toLocaleString('en-US')} files.`);
  if (store.full === 'lines') missing.push(`Older changes are left out: the list stops at ${limits.maxLines.toLocaleString('en-US')} lines.`);
  if (state.cutShort && !state.reachedStart) missing.push('Older changes are left out: only the newest part of this chat was read.');
  const tooBig = Boolean(store.full) || Boolean(state.cutShort && !state.reachedStart);
  return { ok: true, root: state.root, files, missing, tooBig };
}

module.exports = { sessionChanges, writesFiles, parseUnifiedDiff, lineDiff, LIMITS };
