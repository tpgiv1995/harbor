'use strict';

// HARBOR'S HOOK IN A GEMINI ACCOUNT: one entry named "harbor" in <folder>/.gemini/config/hooks.json, which hands each question
// to bin/harbor-ask-hook and says when a turn ended without a reply. Every other entry stays, and a file that cannot be read as
// JSON is not written. agy runs hooks through cmd /c, where a quoted path with a space fails, so on Windows the entry names a
// .cmd in ~/.harbor. Used by scripts/install-ask-hook.js --gemini and by Setup. Without the hook a question is read from agy's
// screen (main/gemini-question.js).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HOOK_TIMEOUT_S } = require('../../shared/ask-protocol.cjs');
const { wrapperText, CMD_SAFE } = require('./gemini-launch.js');

const SCRIPT = path.join(__dirname, '..', '..', '..', '..', 'bin', 'harbor-ask-hook');
const WINDOWS_NODE = 'C:\\Program Files\\nodejs\\node.exe';
const STOP_TIMEOUT_S = 2;
const refuse = (reason) => { throw Object.assign(new Error(reason), { code: 'HOOK_NOT_INSTALLED' }); };

const hooksFile = (root) => {
  const file = path.join(root, '.gemini', 'config', 'hooks.json');
  // A file kept elsewhere and linked here is written where it is.
  try { return fs.realpathSync(file); } catch { return file; }
};

function readHooks(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  let hooks = null;
  try { hooks = text.trim() ? JSON.parse(text) : {}; } catch { /* below */ }
  return hooks && typeof hooks === 'object' && !Array.isArray(hooks) ? hooks : refuse(`${file} is not a hooks file this can read.`);
}

// Ours, in either form: the question alone (before 2026-12-31), or with the Stop entry of the same command.
function ours(entry) {
  const [ask, ...more] = entry?.PreToolUse || [];
  const command = ask?.hooks?.[0]?.command;
  const stops = entry?.Stop;
  const keys = Object.keys(entry || {}).length;
  return ask?.matcher === '^ask_question$' && !more.length && ask.hooks.length === 1
    && (keys === 1 || (keys === 2 && stops?.length === 1 && stops[0]?.command === command && stops[0].type === 'command' && stops[0].timeout === STOP_TIMEOUT_S))
    && /(?:[\\/]gemini-ask-hook\.cmd|[\\/]bin[\\/]harbor-ask-hook["']?)$/.test(String(command || ''));
}

// 'installed', 'old' (ours, without the Stop entry, or naming a file that is gone), 'missing', or 'other' (an entry of that
// name that is not ours, or a file nobody can read).
function geminiHookState(root) {
  let hooks;
  try { hooks = readHooks(hooksFile(root)); } catch { return 'other'; }
  if (!hooks.harbor) return 'missing';
  if (!ours(hooks.harbor)) return 'other';
  const { command } = hooks.harbor.PreToolUse[0].hooks[0];
  return hooks.harbor.Stop && (!/\.cmd$/i.test(command) || fs.existsSync(command)) ? 'installed' : 'old';
}

function writeWhole(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temp, text, mode === undefined ? undefined : { mode });
  fs.renameSync(temp, file);
}

// Returns the file it wrote, or null when there was nothing to take out. Throws with the reason, before anything changed.
function installGeminiHook(root, { remove = false, platform = process.platform, electron = Boolean(process.versions.electron), script = SCRIPT,
  hookDir = process.env.HARBOR_HOOK_DIR || path.join(os.homedir(), '.harbor') } = {}) {
  if (!fs.existsSync(path.join(root, '.gemini'))) refuse(`${root} is not the folder of a Gemini account (it has no .gemini).`);
  const file = hooksFile(root);
  if (remove && !fs.existsSync(file)) return null;
  const hooks = readHooks(file);
  if (hooks.harbor && !ours(hooks.harbor)) refuse(`${file} has an entry named "harbor" with hooks that are not Harbor's. Give them another name first.`);
  if (remove) delete hooks.harbor;
  else {
    let command = electron ? `ELECTRON_RUN_AS_NODE=1 "${process.execPath}" "${script}"` : `"node" "${script}"`;
    if (platform === 'win32') {
      // Node of its own first: Harbor's own program changes its place with an update.
      const own = fs.existsSync(WINDOWS_NODE);
      if (!own && !electron) refuse(`Node is not at ${WINDOWS_NODE}.`);
      command = path.join(hookDir, 'gemini-ask-hook.cmd');
      if (!CMD_SAFE.test(command)) refuse(`agy cannot start a hook from a path like ${command}.`);
      if (fs.existsSync(command) && !/[\\/]bin[\\/]harbor-ask-hook"/.test(fs.readFileSync(command, 'utf8'))) refuse(`${command} is not Harbor's.`);
      writeWhole(command, wrapperText({ execPath: own ? WINDOWS_NODE : process.execPath, script, electron: !own }));
    }
    hooks.harbor = {
      Stop: [{ type: 'command', command, timeout: STOP_TIMEOUT_S }],
      PreToolUse: [{ matcher: '^ask_question$', hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_S }] }],
    };
  }
  writeWhole(file, `${JSON.stringify(hooks, null, 2)}\n`, fs.existsSync(file) ? fs.statSync(file).mode : undefined);
  return file;
}

module.exports = { installGeminiHook, geminiHookState };
