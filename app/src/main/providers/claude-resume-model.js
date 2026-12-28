'use strict';

// A RESUME KEEPS THE MODEL AND EFFORT THE SESSION WAS LAST RUNNING (2026-11-22).
// A bare `claude --resume <id>` falls to the home's defaults, so a session set to
// a higher effort came back at a lower one after every close, crash or sleep. A
// new session already launches with --model and --effort; a resume passes the
// session's OWN last ones, read from the end of its transcript. A value that
// cannot be read is never guessed: no flag, and the home's default stands. The
// same for a session left alone for MAX_AGE_MS: the model it ran may be retired,
// and a resume that names a retired model cannot answer at all.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RECORDED_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const RECORDED_MODEL = /^claude-[a-z0-9][a-z0-9.-]*(\[1m\])?$/;
const TRANSCRIPT_TAIL_BYTES = 8 * 1024 * 1024;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

// The model and effort a session was last running, from its own transcript:
// the `model` and `effort` stamped on the LAST main-chain assistant record
// (a subagent's sidechain reply and a "<synthetic>" notice are not the
// session's), overridden by a later /effort or /model confirmation. The same
// facts the Harbor chip reads (providers/transcript.js). Only the tail is read.
function recordedModelAndEffort(transcriptPath) {
  const found = { model: null, effort: null };
  let fd = null;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const { size, mtimeMs } = fs.fstatSync(fd);
    if (Date.now() - mtimeMs > MAX_AGE_MS) return found;
    const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // the first line of a tail read is cut mid-record
    for (const line of lines) {
      let record;
      if (line.includes('"type":"assistant"')) {
        try { record = JSON.parse(line); } catch { continue; }
        if (record.type !== 'assistant' || record.isSidechain) continue;
        const model = record.message?.model;
        if (typeof model === 'string' && RECORDED_MODEL.test(model)) {
          found.model = model;
          // The effort belongs to the record that set the model: a record with none clears the old one.
          found.effort = typeof record.effort === 'string' && RECORDED_EFFORTS.has(record.effort.toLowerCase()) ? record.effort.toLowerCase() : null;
        }
      } else if (line.includes('local-command-stdout') && line.includes('Set ')) {
        try { record = JSON.parse(line); } catch { continue; }
        const content = record.type === 'user' && !record.isSidechain ? record.message?.content : null;
        // A real confirmation is the whole message; a prompt that merely contains the text is not one.
        if (typeof content !== 'string' || !content.startsWith('<local-command-stdout>')) continue;
        const effort = content.match(/Set effort level to\s+(low|medium|high|xhigh|max)\b/i);
        if (effort) found.effort = effort[1].toLowerCase();
        // The name is bold in older builds and in backticks since 2.1.321.
        const named = content.replace(/\u001b\[[0-9;]*m/g, '').match(/Set model to\s+(.+?)(?:\s+and saved\b|<\/local-command-stdout>|$)/i);
        const namedText = named ? named[1].replace(/`/g, '').trim() : '';
        const before = found.model;
        const slug = namedText.toLowerCase().replace(/\s*\(.*\)\s*$/, '').replace(/[\s.]+/g, '-');
        // A model ID is taken as written ([1m] kept: the user chose it); a display name is slugged.
        if (RECORDED_MODEL.test(namedText)) found.model = namedText;
        else if (/^(fable|mythos|opus|sonnet|haiku)-\d+(-\d+)?$/.test(slug)) found.model = `claude-${slug}`;
        // The effort was the old model's; the new one's is whatever is said after.
        if (found.model !== before && !effort) found.effort = null;
      }
    }
  } catch { /* unreadable transcript: no flags, the plan's default */ } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* closing a read handle */ }
  }
  return found;
}

// A transcript records the bare model id (claude-opus-5-5), never the 1M-context
// variant, so a session that ran on `claude-opus-5-5[1m]` would resume on the
// smaller window. When the HOME'S OWN settings (settings.json `model`, or
// env.ANTHROPIC_MODEL) name the [1m] variant of exactly the recorded model, that
// is the id to pass; otherwise the bare id stands. Unreadable settings: bare id.
function homeModelVariant(configHome, model) {
  if (!model || model.endsWith('[1m]')) return model;
  try {
    const home = configHome || path.join(os.homedir(), '.claude');
    const settings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
    const named = [settings.model, settings.env?.ANTHROPIC_MODEL];
    if (named.includes(`${model}[1m]`)) return `${model}[1m]`;
  } catch { /* no readable settings: the bare id */ }
  return model;
}

// The launch flags for a resume: `recorded` is recordedModelAndEffort's answer.
function modelEffortArgs({ model = null, effort = null } = {}) {
  return [
    ...(model && RECORDED_MODEL.test(model) ? ['--model', model] : []),
    ...(effort && RECORDED_EFFORTS.has(effort) ? ['--effort', effort] : []),
  ];
}

module.exports = { recordedModelAndEffort, homeModelVariant, modelEffortArgs };
