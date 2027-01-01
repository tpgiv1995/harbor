'use strict';

// WHAT ONE STEP WAS ASKED AND WHAT CAME BACK, READ WHEN SOMEONE OPENS IT.
//
// A conversation row carries a sentence, a clipped command and a state. The full
// command and its output stay in the session's own file and are read from there
// on a click, so a window holds no output it never shows (half of all outputs
// pass 1,600 characters and the largest pass 90,000). Nothing here is cached.
//
// The file is read from its end: the step someone opens is near the end of a
// file that can be 50 MB. A compressed Codex chat can only be read forward.

const fs = require('node:fs');
const path = require('node:path');
const { answerIndex, geminiFile, geminiMessage, geminiResult, wantsReview } = require('./gemini-turns.js');
const { rolloutStream } = require('./rollout-reader.js');

const CHUNK_BYTES = 1024 * 1024;
const NEWLINE = 10;
const MAX_TEXT = 200_000;
const MAX_ASKED = 60_000;
// A plan is approved as a whole, so it is shown as a whole.
const MAX_PLAN = 240_000;

const clipText = (value, max) => {
  const text = String(value ?? '');
  return text.length > max ? { text: text.slice(0, max), cut: text.length - max } : { text, cut: 0 };
};

// Calls onLine(record) for each line that names `id`, newest first, until it
// returns true. Lines that do not hold the id are never decoded or parsed.
async function scanBackward(file, id, onLine) {
  const needle = Buffer.from(id);
  const handle = await fs.promises.open(file, 'r');
  try {
    let end = (await handle.stat()).size;
    let parts = []; // the rest of a line whose start is in an earlier chunk, in file order
    while (end > 0) {
      const start = Math.max(0, end - CHUNK_BYTES);
      const chunk = Buffer.allocUnsafe(end - start);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, start);
      const fresh = chunk.subarray(0, bytesRead);
      const cut = start > 0 ? fresh.indexOf(NEWLINE) : -1;
      if (start > 0 && cut < 0) { parts.unshift(fresh); end = start; continue; }
      const region = Buffer.concat([fresh.subarray(cut + 1), ...parts]);
      parts = [fresh.subarray(0, cut + 1)];
      let from = region.length;
      while (from > 0) {
        const hit = region.lastIndexOf(needle, from - 1);
        if (hit < 0) break;
        const lineStart = region.lastIndexOf(NEWLINE, hit) + 1;
        const lineEnd = region.indexOf(NEWLINE, hit);
        const line = region.toString('utf8', lineStart, lineEnd < 0 ? region.length : lineEnd);
        try { if (onLine(JSON.parse(line)) === true) return; } catch { /* a line still being written */ }
        from = lineStart;
      }
      end = start;
    }
  } finally {
    await handle.close();
  }
}

async function scanForward(file, id, onLine) {
  let rest = '';
  const take = (line) => { if (line.includes(id)) { try { onLine(JSON.parse(line)); } catch { /* not a whole record */ } } };
  for await (const chunk of rolloutStream(file, { encoding: 'utf8' })) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    lines.forEach(take);
  }
  if (rest) take(rest);
}

const partsText = (content) => (typeof content === 'string'
  ? content
  : (Array.isArray(content) ? content : []).map((part) => (typeof part?.text === 'string' ? part.text : '')).filter(Boolean).join('\n'));

// What was asked, in the form a person would read: the command, the page, the
// question. Anything else is its input, one field to a line.
function askedFor(name, input) {
  if (typeof input === 'string') return { label: 'Input', text: input };
  const from = input && typeof input === 'object' ? input : {};
  const command = from.command ?? from.cmd;
  if (typeof command === 'string') return { label: 'Command', text: command };
  if (Array.isArray(command)) return { label: 'Command', text: command.join(' ') };
  if (name === 'ExitPlanMode' && typeof from.plan === 'string') return { label: 'Plan', text: from.plan };
  if (typeof from.url === 'string') return { label: 'Page', text: [from.url, from.prompt].filter(Boolean).join('\n\n'), url: from.url };
  if (typeof from.prompt === 'string') return { label: 'Task', text: from.prompt };
  if (typeof from.query === 'string' && Object.keys(from).length === 1) return { label: 'Search', text: from.query };
  const file = from.file_path || from.notebook_path || from.path;
  const writes = ['old_string', 'content', 'contents', 'edits'].some((key) => from[key] !== undefined);
  if (typeof file === 'string' && writes) return { label: 'File', text: file };
  const lines = Object.entries(from).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
  return lines.length ? { label: 'Input', text: lines.join('\n') } : null;
}

// `PreToolUse:Bash hook error: [the hook's own command line]: the reason`
const HOOK_REFUSAL = /^PreToolUse:\S+ hook (?:error|blocked[^:\n]*):\s*(?:\[[^\n]*?\]:\s*)?/;
const NOT_RUN = [
  /^PreToolUse:\S+ hook (?:error|blocked)/,
  /^Claude Code did not run this/,
  /^The user doesn't want to (?:proceed|take this action)/,
  /^Permission to use \S+ .*denied/,
  /^Blocked: /,
];

const plainResult = (text) => String(text ?? '').replace(/^\s*<tool_use_error>([\s\S]*?)<\/tool_use_error>\s*$/, '$1');

// How a Claude step that reported an error ended: it never ran (a hook, a rule
// or a person refused it), it exited with a code, or it failed some other way.
// "error" said all three the same, and most were the first.
function failureOf(text) {
  const said = plainResult(text).trimStart();
  if (NOT_RUN.some((re) => re.test(said))) return { refused: true, exit: null };
  const exit = /^Exit code (-?\d+)/.exec(said);
  return { refused: false, exit: exit ? Number(exit[1]) : null };
}

// The totals a test run prints at its end: node, vitest, jest, pytest.
// A later incomplete summary invalidates the older total. Never pair counts
// from different runs, even when two runners printed to the same command.
const runsTests = (command) => /(?:^|[\s;&|/\\])(?:node(?:\.exe)?\s+[^;&|\n]*--test\b|(?:npm|yarn|pnpm|bun)(?:\.cmd)?\s+(?:run\s+)?tests?\b|(?:pytest|vitest|jest|mocha|cargo test|go test|dotnet test)\b)/i.test(command);
function testTotals(command, output) {
  if (!runsTests(command)) return null;
  const lines = String(output || '').slice(-4000).replace(/\x1b\[[\d;]*m/g, '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (/^(?:(?:#|ℹ) cancelled [1-9]|TAP version |(?:not )?ok \d+\b)/.test(line)) return null;
    const node = /^(#|ℹ) fail (\d+)$/.exec(line);
    if (node) {
      const pass = /^(#|ℹ) pass (\d+)$/.exec(lines[i - 1]?.trim());
      return pass && pass[1] === node[1] ? { passed: Number(pass[2]), failed: Number(node[2]) } : null;
    }
    if (/^(#|ℹ) (?:tests|pass|fail) \d+/.test(line)) return null;
    const js = /^Tests:?\s+(\d+ .+)$/.exec(line);
    const py = /^=*\s*(\d+ .+?) in [\d.]+s(?:\s+.*)?$/.exec(line);
    if (!js && !py) continue;
    const counts = (js || py)[1];
    const total = /(?:,\s*(\d+) total|\s*\((\d+)\))$/.exec(counts);
    const parts = counts.slice(0, total?.index ?? counts.length).split(/\s*[,|]\s*/);
    const seen = new Map();
    for (const part of parts) {
      const pair = /^(\d+) (passed|failed|skipped|todo|xfailed|xpassed|deselected|warnings?)$/.exec(part);
      if (!pair || seen.has(pair[2])) return null;
      seen.set(pair[2], Number(pair[1]));
    }
    if (total && Number(total[1] || total[2]) !== [...seen.values()].reduce((a, b) => a + b, 0)) return null;
    if (!seen.has('failed') && !seen.has('passed')) return null;
    return { passed: seen.get('passed') || 0, failed: seen.get('failed') || 0 };
  }
  return null;
}

function claudeRecord(record, id, found) {
  for (const part of Array.isArray(record?.message?.content) ? record.message.content : []) {
    if (part?.type === 'tool_result' && part.tool_use_id === id && !found.answer) {
      const text = plainResult(partsText(part.content));
      const failure = part.is_error ? failureOf(text) : { refused: false, exit: null };
      found.answer = {
        text: failure.refused ? text.trimStart().replace(HOOK_REFUSAL, '') : text.replace(/^Exit code -?\d+\n/, ''),
        failed: Boolean(part.is_error),
        ...failure,
        pictures: (Array.isArray(part.content) ? part.content : []).filter((item) => item?.type === 'image').length,
      };
    } else if (part?.type === 'tool_use' && part.id === id) {
      found.asked = askedFor(part.name, part.input);
      return true;
    }
  }
  return false;
}

function codexRecord(record, id, found) {
  const payload = record?.payload || {};
  const item = payload.item;
  // A command Codex reported on its own row: asked and answered in one record.
  if (item?.type === 'CommandExecution' && item.id === id) {
    const command = Array.isArray(item.command) ? item.command : [String(item.command ?? '')];
    const shell = command.length === 3 && /^-(?:l?c|Command)$/i.test(command[1]);
    const exit = Number.isInteger(item.exit_code) ? item.exit_code : null;
    found.asked = { label: 'Command', text: shell ? command[2] : command.join(' ') };
    found.answer = { text: String(item.aggregated_output ?? ''), failed: exit === null ? item.status === 'failed' : exit !== 0, refused: false, exit, pictures: 0 };
    return true;
  }
  if (payload.call_id !== id) return false;
  if (/^(?:function|custom_tool)_call_output$/.test(payload.type)) {
    if (!found.answer) {
      const text = partsText(payload.output);
      const code = /^(?:Exit code:|Process exited with code) (-?\d+)/m.exec(text.slice(0, 2000).split(/^Output:/m)[0]);
      const exit = code ? Number(code[1]) : null;
      found.answer = { text, failed: /^Script failed\b/.test(text) || Boolean(exit), refused: false, exit, pictures: 0 };
    }
    return false;
  }
  if (!/^(?:function|custom_tool)_call$/.test(payload.type)) return false;
  let input = payload.arguments ?? payload.input ?? '';
  try { input = JSON.parse(input); } catch { /* a script or a patch: text as it stands */ }
  found.asked = askedFor(payload.name, input);
  return true;
}

// A generated id isn't in the log. Read exactly its two records, even when a
// result landed before its planner. Never take a filename from either record.
async function atRecord(handle, start, end) {
  const size = end - start;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || size < 2 || size > 16 * CHUNK_BYTES) return null;
  const bytes = Buffer.allocUnsafe(size);
  if ((await handle.read(bytes, 0, size, start)).bytesRead !== size || bytes[size - 1] !== NEWLINE) return null;
  return JSON.parse(bytes.toString());
}

async function fullGeminiOutput(file, index, text) {
  // agy 1.6.7, Windows: even transcript_full keeps only the two ends.
  if (!text.startsWith("The tool's output was truncated") || !text.includes('/steps/' + index + '/output.txt')) return text;
  const preview = /output truncated:\r?\n([\s\S]*?)\r?\n<truncated \d+ of (\d+) bytes from the middle of the output>\r?\n([\s\S]*)/.exec(text);
  if (!preview) return text;
  let handle;
  try {
    handle = await fs.promises.open(path.resolve(path.dirname(file), '../steps', String(index), 'output.txt'), 'r');
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== Number(preview[2])) return text;
    const bytes = Buffer.allocUnsafe(Math.min(stat.size, MAX_TEXT * 4));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const full = bytes.toString('utf8', 0, bytesRead);
    if (!full.startsWith(preview[1])) return text;
    const tail = Buffer.allocUnsafe(Math.min(stat.size, Buffer.byteLength(preview[3]) + 16));
    const last = await handle.read(tail, 0, tail.length, stat.size - tail.length);
    if (!tail.toString('utf8', 0, last.bytesRead).trimEnd().endsWith(preview[3].trimEnd())) return text;
    return full;
  } catch { return text; }
  finally { await handle?.close(); }
}

function geminiAsked({ name, args = {} }) {
  if (name === 'run_command') return askedFor(name, { command: args.CommandLine ?? args.command });
  if (name === 'ask_question' && Array.isArray(args.questions)) {
    const text = args.questions.map(q => [q.question || q.title, ...(Array.isArray(q.options) ? q.options : [])
      .map(option => typeof option === 'string' ? option : [option.label, option.description].filter(Boolean).join(' - '))].join('\n')).join('\n\n');
    return { label: args.questions.length === 1 ? 'Question' : 'Questions', text };
  }
  return { label: 'Input', text: JSON.stringify(args, null, 2) };
}

// A plan as it reads now: agy changes its file when it takes a remark. The file lies in the conversation's own folder
// (brain/<id>/, three above its record); any other is not opened, and the step's own words stand for it.
async function geminiPlan(file, args) {
  const text = typeof args.Content === 'string' ? args.Content : '';
  const folder = path.resolve(path.dirname(file), '..', '..');
  const plan = geminiFile(args);
  const inside = plan ? path.relative(folder, path.resolve(plan)) : '';
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return text;
  try {
    if ((await fs.promises.stat(plan)).size > MAX_PLAN * 16) return '';
    return (await fs.promises.readFile(plan, 'utf8')).replace(/^\uFEFF/, '') || text;
  } catch { return text; }
}

async function geminiDetail(file, id, found, omitted) {
  const match = /^gemini-(\d+)-(\d+):(\d+):(\d+)(?::(\d+):(\d+))?$/.exec(id);
  if (!match) return;
  const [step, index, start, end, resultStart, resultEnd] = match.slice(1).map(Number);
  if (omitted.some(([a, z]) => (start >= a && start < z) || (resultStart >= a && resultStart < z))) return;
  const handle = await fs.promises.open(file, 'r');
  try {
    const planner = await atRecord(handle, start, end);
    const call = planner?.tool_calls?.[index];
    if (planner?.type !== 'PLANNER_RESPONSE' || planner.step_index !== step || !call) return;
    found.asked = wantsReview(call.args) ? { label: 'Plan', text: await geminiPlan(file, call.args) } : geminiAsked(call);
    if (!Number.isFinite(resultStart)) return;
    const row = await atRecord(handle, resultStart, resultEnd);
    const expected = answerIndex(planner, index);
    const message = geminiMessage(row);
    const result = row?.type === 'GENERIC' && row.step_index === expected ? geminiResult(row, call.name)
      : message?.task === expected ? message.outcome : null;
    if (!result) return;
    const { failed, refused, exit, answered } = result;
    const text = await fullGeminiOutput(file, expected, result.text);
    found.answer = { text, failed, refused, exit, pictures: 0, ...(answered ? { label: 'Reply' } : {}) };
  } finally { await handle.close(); }
}

const READERS = { claude: claudeRecord, codex: codexRecord };

async function readStepDetail({ file, provider = 'claude', stepId, omitted = [] }) {
  const read = Object.hasOwn(READERS, provider) ? READERS[provider] : null;
  if (!read && provider !== 'gemini') return { ok: false, reason: 'not kept' };
  if (!file || typeof stepId !== 'string' || !/^[\w.:-]{6,200}$/.test(stepId)) return { ok: false, reason: 'not found' };
  const found = { asked: null, answer: null };
  try {
    const scan = file.endsWith('.zst') ? scanForward : scanBackward;
    if (provider === 'gemini') await geminiDetail(file, stepId, found, omitted);
    else await scan(file, stepId, (record) => read(record, stepId, found));
  } catch (error) {
    return { ok: false, reason: error?.code === 'ENOENT' ? 'gone' : 'not read' };
  }
  if (!found.asked && !found.answer) return { ok: false, reason: 'not found' };
  return {
    ok: true,
    asked: found.asked ? { ...found.asked, ...clipText(found.asked.text, found.asked.label === 'Plan' ? MAX_PLAN : MAX_ASKED) } : null,
    answer: found.answer ? { ...found.answer, ...clipText(found.answer.text.replace(/\s+$/, ''), MAX_TEXT) } : null,
  };
}

module.exports = { readStepDetail, failureOf, testTotals, runsTests, partsText, CHUNK_BYTES };
