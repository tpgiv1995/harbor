'use strict';

// What a Gemini pane needs on disk before `agy` starts (2026-11-23).
//
//   <cacheDir>/gemini/statusline.cmd         the status line command agy runs (a `.cmd` wrapper around the tee script)
//   <cacheDir>/gemini/settings-<hash>.json   one file per working folder and permission mode, handed to agy as `--settings <file>`:
//                                            { statusLine: { type: 'command', command: <wrapper> },
//                                              trustedWorkspaces: [<cwd>], showFeedbackSurvey: false }
//
// `--settings` is session-only (agy: "never saved"), so none of this touches the profile's own settings.json, and the
// trust entry skips the per-folder trust dialog for THIS session only (a dialog that would take the first Harbor send).
//
// On Windows start a space-bearing path with cmd's CALL: agy hands a bare quoted command to cmd /c,
// which strips its outer quotes. POSIX shells get single-quoted arguments directly.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { folderKey: workspaceKey } = require('./gemini-config.js');
const { readGeminiRows, geminiChosenModel } = require('./gemini-model-catalog.js');
const { CONVERSATION_ID_RE, launchBinding, contextDirFromEnv } = require('./gemini-status-tee.cjs');
const { DEFAULT_GEMINI_PERMISSION, isGeminiPermission, geminiPermissionSettings, geminiPermissionOfArgv } = require('../../shared/gemini-permission.cjs');

const TEE_SCRIPT = path.join(__dirname, 'gemini-status-tee.cjs');
const TEE_MAX_AGE_MS = 14 * 24 * 3600 * 1000;

function folderKey(cwd, platform = process.platform) {
  return crypto.createHash('sha1').update(workspaceKey(cwd, platform)).digest('hex').slice(0, 12);
}

function geminiDir(cacheDir) {
  return path.join(cacheDir, 'gemini');
}

// The mode is in the name, and so is an account's own "strict": two launches in one folder, one in Ask and one with full
// access, must never share a file.
function settingsPathFor(cwd, cacheDir, standalone = false, permission = DEFAULT_GEMINI_PERMISSION, own = null, platform = process.platform) {
  const mode = permission === DEFAULT_GEMINI_PERMISSION ? '' : `-${permission}${own === 'strict' ? '-strict' : ''}`;
  return path.join(geminiDir(cacheDir), `settings-${folderKey(cwd, platform)}${standalone ? '-standalone' : ''}${mode}.json`);
}

function wrapperPathFor(cacheDir) {
  return path.join(geminiDir(cacheDir), 'statusline.cmd');
}

// cmd.exe reads the command line itself, so the path it is handed must hold nothing it would split or interpret.
const CMD_SAFE = /^[^\s"&|<>^%!()]+$/;

function wrapperText({ execPath, script, electron }) {
  return [
    '@echo off',
    // Under Harbor the interpreter is Electron's own exe, which only behaves as node with this variable.
    ...(electron ? ['set "ELECTRON_RUN_AS_NODE=1"'] : []),
    `"${execPath}" "${script}"`,
    '',
  ].join('\r\n');
}

function writeIfDifferent(file, text, fsImpl) {
  try {
    if (fsImpl.readFileSync(file, 'utf8') === text) return false;
  } catch { /* absent: write it */ }
  fsImpl.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  fsImpl.writeFileSync(temp, text);
  fsImpl.renameSync(temp, file);
  return true;
}

// The account's own rule for when to ask (toolPermission in its settings.json), or null.
function ownToolPermission(stateDir, fsImpl = fs) {
  try { return JSON.parse(fsImpl.readFileSync(path.join(stateDir, 'settings.json'), 'utf8')).toolPermission || null; } catch { return null; }
}

function permissionIn(file, fsImpl) {
  try {
    const record = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
    const { permission } = record.resumeMode || record;
    return isGeminiPermission(permission) ? permission : null;
  } catch { return null; }
}

// The tee knows about Shift+Tab. Until this launch reports, its explicit choice wins over any
// earlier tee, even if a late write from the older pane arrived after the new one started.
const launchedFile = (contextDir, id) => path.join(contextDir, `gemini-mode-${id}.json`);
function keepLaunchedPermission(conversationId, permission, { addDirs = [], contextDir = contextDirFromEnv(), fsImpl = fs, launchMs = Date.now(), launchId = null } = {}) {
  if (!isGeminiPermission(permission)) return;
  const file = launchedFile(contextDir, conversationId);
  try {
    const old = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
    if (old.launchMs > launchMs) return;
  } catch { /* first launch or replacing an unreadable record */ }
  writeIfDifferent(file, JSON.stringify({ permission, addDirs, launchMs, launchId }), fsImpl);
}
// agy 1.6.7 forgets --add-dir on --conversation. The existing per-conversation launch record is also
// where we keep the exact folders approved at launch. Never infer a grant from history or prompt text.
function keepPermissionOfPane(conversationId, argv = [], options) {
  const dir = options?.contextDir || contextDirFromEnv();
  const binding = launchBinding(dir, options?.launchId, null, options?.fsImpl);
  if (binding?.firstId && binding.firstId !== conversationId) {
    // Opened in a pane that was started for another one. What it has from a launch of its own stays; one born here has nothing
    // yet, and was given this pane's mode and folders.
    const read = (file) => { try { return JSON.parse((options?.fsImpl || fs).readFileSync(file, 'utf8')); } catch { return null; } };
    const own = read(launchedFile(dir, conversationId));
    const tee = read(path.join(dir, `gemini-${conversationId}.json`));
    if ((own && own.launchId !== options.launchId) || (tee && (tee.resumeMode || tee.launchId !== options.launchId))) return;
  }
  const addDirs = argv.filter((dir, i) => argv[i - 1] === '--add-dir' && path.isAbsolute(dir));
  keepLaunchedPermission(conversationId, geminiPermissionOfArgv(argv), { ...options, addDirs });
}

function lastGeminiDirs(id, { contextDir = contextDirFromEnv(process.env), fsImpl = fs } = {}) {
  if (!CONVERSATION_ID_RE.test(id)) return [];
  try {
    const { addDirs } = JSON.parse(fsImpl.readFileSync(launchedFile(contextDir, id), 'utf8'));
    return (addDirs || []).filter(dir => typeof dir === 'string' && path.isAbsolute(dir));
  } catch { return []; }
}

function lastGeminiPermission(conversationId, { contextDir = contextDirFromEnv(), fsImpl = fs } = {}) {
  const read = file => {
    try { return JSON.parse(fsImpl.readFileSync(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  try {
    const launch = read(launchedFile(contextDir, conversationId));
    const record = read(path.join(contextDir, `gemini-${conversationId}.json`));
    const tee = record?.resumeMode || record;
    if (launch && !isGeminiPermission(launch.permission)) return 'ask';
    if (launch && ((launch.launchMs || 0) > (tee?.launchMs || 0)
      || (launch.launchId && launch.launchMs === tee?.launchMs && launch.launchId !== tee.launchId))) return launch.permission;
    return isGeminiPermission(tee?.permission) ? tee.permission : launch?.permission ?? null;
  } catch { return 'ask'; }
}

// Old per-conversation tee files: one small file per conversation never goes away on its own, so a launch sweeps the
// ones nobody has written for two weeks (plus orphaned temp files). Bounded work: one readdir. The record of a session
// that asks stays: without it a resume would come back with full access.
function pruneTeeFiles(contextDir, { fsImpl = fs, now = Date.now(), maxAgeMs = TEE_MAX_AGE_MS } = {}) {
  let removed = 0;
  let names = [];
  try { names = fsImpl.readdirSync(contextDir); } catch { return 0; }
  for (const name of names) {
    if (!/^gemini-(?:launch-|plan-)?[0-9a-f-]{36}\.json(\.tmp-\d+)?$/i.test(name)) continue;
    const file = path.join(contextDir, name);
    try {
      if (now - fsImpl.statSync(file).mtimeMs <= maxAgeMs) continue;
      if (name.endsWith('.json') && ![null, DEFAULT_GEMINI_PERMISSION].includes(permissionIn(file, fsImpl))) continue;
      fsImpl.rmSync(file, { force: true });
      removed += 1;
    } catch { /* gone already */ }
  }
  return removed;
}

const shellQuote = value => "'" + value.replace(/'/g, "'\\''") + "'";

function prepareGeminiLaunch({
  cwd, cacheDir, standalone = false, permission = DEFAULT_GEMINI_PERMISSION, own = null, contextDir = null, execPath = process.execPath, script = TEE_SCRIPT,
  electron = Boolean(process.versions.electron), platform = process.platform, fsImpl = fs, now = Date.now,
}) {
  const wrapper = wrapperPathFor(cacheDir);
  // showFeedbackSurvey: agy's "How's the CLI experience so far?" survey replaces the prompt box after a turn and holds
  // it until a key answers it, so every Harbor send to that window failed with "no prompt box" (2026-11-25).
  const settings = { trustedWorkspaces: [cwd], showFeedbackSurvey: false, ...geminiPermissionSettings(permission, own) };
  // 1.5 rejects unknown keys. Concurrent launches of different builds must never share this file.
  if (standalone) Object.assign(settings, { sharedServer: 'off', agentViewOnStart: false });
  let command;
  if (platform === 'win32') {
    try { writeIfDifferent(wrapper, wrapperText({ execPath, script, electron }), fsImpl); }
    catch (error) { throw new Error(`Gemini live status is unavailable. Could not install ${wrapper}: ${error.message}`); }
    command = CMD_SAFE.test(wrapper) ? wrapper : `call "${wrapper}"`;
  } else {
    command = `${electron ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}${shellQuote(execPath)} ${shellQuote(script)}`;
  }
  settings.statusLine = { type: 'command', command };
  const file = settingsPathFor(cwd, cacheDir, standalone, permission, own, platform);
  try { writeIfDifferent(file, `${JSON.stringify(settings, null, 2)}\n`, fsImpl); }
  catch (error) { throw new Error(`Gemini live status is unavailable. Could not write ${file}: ${error.message}`); }
  if (contextDir) pruneTeeFiles(contextDir, { fsImpl, now: now() });
  return { settingsFile: file, wrapper: platform === 'win32' ? wrapper : null, statusLine: true };
}

// The model a conversation was given, so a resume reopens it on that model. A resume with no --model starts agy's own
// default (Neon High, the quota-expensive one), the way a Codex resume without its recovered model would. First choice is
// the model agy's status line named for this conversation (Harbor's tee, mapped from its label to agy's id through the
// cached `agy models` list): an orchestrator's steps run on other models, and the newest step's slug reopened
// "Orchestrator (Neon)" as plain Hydrogen (2026-11-26; geminiChosenModel). Otherwise the slug on its newest
// PLANNER_RESPONSE. Null when nothing can be read: the launch then names no model, honestly.
const GEMINI_MODEL_RE = /^gemini-[\w.-]+$/;
function teeChosenModelId(contextDir, modelsFile, conversationId, lastStepMs, fsImpl) {
  try {
    const tee = JSON.parse(fsImpl.readFileSync(path.join(contextDir, `gemini-${conversationId}.json`), 'utf8'));
    if (tee?.conversation_id && tee.conversation_id !== String(conversationId)) return null;
    const chosen = geminiChosenModel(tee, readGeminiRows(modelsFile, tee.home), { lastStepMs });
    return chosen?.id && GEMINI_MODEL_RE.test(chosen.id) ? chosen.id : null;
  } catch {
    return null;
  }
}
function lastGeminiModel(stateDir, conversationId, {
  fsImpl = fs, maxBytes = 2 * 1024 * 1024,
  contextDir = contextDirFromEnv(process.env), modelsFile = path.join(os.homedir(), '.cache', 'harbor', 'gemini-models.json'),
} = {}) {
  const file = path.join(stateDir, 'brain', String(conversationId), '.system_generated', 'logs', 'transcript_full.jsonl');
  let handle = null;
  try {
    handle = fsImpl.openSync(file, 'r');
    const size = fsImpl.fstatSync(handle).size;
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    fsImpl.readSync(handle, buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // the cut head line
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (!lines[i].includes('"PLANNER_RESPONSE"')) continue;
      try {
        const record = JSON.parse(lines[i]);
        if (record.type === 'PLANNER_RESPONSE' && GEMINI_MODEL_RE.test(record.model || '')) {
          const stepMs = Date.parse(record.created_at || '');
          return teeChosenModelId(contextDir, modelsFile, conversationId, Number.isFinite(stepMs) ? stepMs : null, fsImpl) || record.model;
        }
      } catch { /* a torn or unparsable line is skipped */ }
    }
    return teeChosenModelId(contextDir, modelsFile, conversationId, null, fsImpl);
  } catch {
    return teeChosenModelId(contextDir, modelsFile, conversationId, null, fsImpl);
  } finally {
    if (handle !== null) { try { fsImpl.closeSync(handle); } catch { /* ignore */ } }
  }
}

module.exports = {
  lastGeminiModel, lastGeminiPermission, keepLaunchedPermission, keepPermissionOfPane, ownToolPermission, lastGeminiDirs,
  TEE_SCRIPT, TEE_MAX_AGE_MS, CMD_SAFE, folderKey, geminiDir, settingsPathFor, wrapperPathFor, wrapperText,
  pruneTeeFiles, prepareGeminiLaunch,
};
