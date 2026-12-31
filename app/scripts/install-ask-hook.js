#!/usr/bin/env node
'use strict';

// Install bin/harbor-ask-hook for AskUserQuestion, permissions and elicitation
// in the MASTER Claude settings (~/.claude/settings.json). sync-plans.mjs
// reconciles hooks into the other config homes, so this is edited once.
//
// Idempotent: replace our entries while preserving neighboring hooks; run with
// --remove to take them out. The 12 hour timeout is deliberate: a question can
// wait all day, and the CLI treats a timed-out hook as no decision, which is
// the same step-aside the hook itself performs when Harbor is absent.
//
// Usage: node scripts/install-ask-hook.js [--remove] [--settings <file>]
//        node scripts/install-ask-hook.js --gemini [<account folder>] [--remove]
// Anything else on the line stops it: a mistyped word must never change another account, or Claude's settings.
//
// --gemini puts the same hook in a Gemini account (its folder; your own without one): ONE entry named "harbor" in
// <folder>/.gemini/config/hooks.json. Every other entry stays, and a file that cannot be read as JSON is not written.
// agy runs hooks through cmd /c, where a quoted path with a space fails, so the entry names a .cmd in ~/.harbor.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HOOK_TIMEOUT_S } = require('../src/shared/ask-protocol.cjs');

const stop = (why) => { console.error(`${why} Nothing was changed.`); process.exit(1); };
const usage = (why) => stop(`${why}\nUsage: install-ask-hook.js [--remove] [--settings <file>]\n       install-ask-hook.js --gemini [<account folder>] [--remove]\n`);
let parsed;
try {
  parsed = require('node:util').parseArgs({ allowPositionals: true, options: { gemini: { type: 'boolean' }, remove: { type: 'boolean' }, settings: { type: 'string' } } });
} catch (error) { usage(error.message); }
const { values: { gemini = false, remove = false, settings: named }, positionals } = parsed;
if (positionals.length > (gemini ? 1 : 0) || positionals.includes('')) usage(`Not understood: ${positionals.join(' ') || 'an empty folder'}`);
if (named === '') usage('--settings needs a file.');
if (gemini && named !== undefined) usage('--settings is for Claude, --gemini takes the account folder.');
const settingsFile = named || path.join(os.homedir(), '.claude', 'settings.json');
const nodeExe = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : 'node';
const hookScript = path.resolve(__dirname, '..', '..', 'bin', 'harbor-ask-hook');
const command = `"${nodeExe}" "${hookScript}"`;

if (gemini) {
  installGemini(positionals.length ? path.resolve(positionals[0]) : os.homedir());
  process.exit(0);
}

function installGemini(root) {
  const { wrapperText, CMD_SAFE } = require('../src/main/providers/gemini-launch.js');
  if (!fs.existsSync(path.join(root, '.gemini'))) stop(`${root} is not the folder of a Gemini account (it has no .gemini).`);
  let file = path.join(root, '.gemini', 'config', 'hooks.json');
  // A file kept elsewhere and linked here is written where it is.
  try { file = fs.realpathSync(file); } catch { /* none yet */ }
  if (remove && !fs.existsSync(file)) { console.log(`no hooks in ${file}`); return; }
  let hooks = {};
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    try { hooks = text.trim() ? JSON.parse(text) : {}; } catch { hooks = null; }
    if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) {
      stop(`${file} is not a hooks file this can read.`);
    }
  }
  // Ours is one PreToolUse hook that names our script. An entry with anything more in it is somebody's own work.
  const [entry, ...others] = hooks.harbor?.PreToolUse || [];
  const isOurs = entry?.matcher === '^ask_question$' && !others.length && Object.keys(hooks.harbor).length === 1 && entry.hooks?.length === 1
    && /(?:[\\/]gemini-ask-hook\.cmd|[\\/]bin[\\/]harbor-ask-hook"?)$/.test(String(entry.hooks[0].command || ''));
  if (hooks.harbor && !isOurs) stop(`${file} has an entry named "harbor" with hooks that are not Harbor's. Give them another name first.`);
  if (remove) delete hooks.harbor;
  else {
    let run = command;
    if (process.platform === 'win32' && !fs.existsSync(nodeExe)) stop(`Node is not at ${nodeExe}.`);
    if (process.platform === 'win32') {
      run = path.join(process.env.HARBOR_HOOK_DIR || path.join(os.homedir(), '.harbor'), 'gemini-ask-hook.cmd');
      if (!CMD_SAFE.test(run)) stop(`agy cannot start a hook from a path like ${run}.`);
      if (fs.existsSync(run) && !/[\\/]bin[\\/]harbor-ask-hook"/.test(fs.readFileSync(run, 'utf8'))) stop(`${run} is not Harbor's.`);
      fs.mkdirSync(path.dirname(run), { recursive: true });
      fs.writeFileSync(`${run}.tmp-${process.pid}`, wrapperText({ execPath: nodeExe, script: hookScript }));
      fs.renameSync(`${run}.tmp-${process.pid}`, run);
    }
    hooks.harbor = { PreToolUse: [{ matcher: '^ask_question$', hooks: [{ type: 'command', command: run, timeout: HOOK_TIMEOUT_S }] }] };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temp, `${JSON.stringify(hooks, null, 2)}\n`, fs.existsSync(file) ? { mode: fs.statSync(file).mode } : undefined);
  fs.renameSync(temp, file);
  console.log(`${remove ? 'removed' : 'installed'} Harbor's question hook in ${file}`);
}

const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
settings.hooks = settings.hooks || {};
// One dispatcher keeps timeout, transport, and step-aside behavior identical.
// Preserve unrelated hooks even when they share an entry with ours.
for (const event of ['PreToolUse', 'PermissionRequest', 'Elicitation']) {
  const entries = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
  const retained = entries.map(entry => ({
    ...entry,
    hooks: (entry.hooks || []).filter(hook => !/harbor-ask-hook/.test(String(hook.command || ''))),
  })).filter(entry => entry.hooks.length);
  if (!remove) {
    retained.push({
      ...(event === 'PreToolUse' ? { matcher: 'AskUserQuestion' } : {}),
      hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_S }],
    });
  }
  settings.hooks[event] = retained;
}
fs.writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
console.log(`${remove ? 'removed' : 'installed'} Harbor question, permission, and elicitation hooks in ${settingsFile}`);
