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
// --gemini puts the same hook in a Gemini account (its folder; your own without one): src/main/providers/gemini-hook-install.js.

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
  try {
    const file = require('../src/main/providers/gemini-hook-install.js').installGeminiHook(root, { remove });
    console.log(file ? `${remove ? 'removed' : 'installed'} Harbor's question hook in ${file}` : `no hooks in ${root}`);
  } catch (error) { stop(error.message); }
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
