'use strict';

// WHERE GEMINI'S CLI IS, decided in ONE place (2026-11-23, the Gemini provider work).
//
// Google's Antigravity CLI (`agy`) is Harbor's fourth session provider. Everything that has to find it (the plans
// dropdown's usage row, the new-session registry, `bin/ai`'s launch, the model catalog) asks this module, so no two of
// them can disagree about which binary or which home they mean.
//
// Binary: `HARBOR_AGY_BIN` (or the launcher's generic `HARBOR_GEMINI_BIN`), else `~/.harbor/gemini.json` `{ "bin": ... }` (a
// machine's own pinned install, which outranks the config so a re-pin there moves every reader and a path the config
// copied earlier never goes stale), else the config's own `providers.gemini.bin` when it names a real path, else the
// installer's own default (`%LOCALAPPDATA%\agy\bin\agy.exe` on Windows, `~/.local/bin/agy` elsewhere). No file there:
// no Gemini anywhere (no row, no registry entry, no launcher).
//
// Home: agy keeps its state under `<USERPROFILE>\.gemini\antigravity-cli` and its sign-in in ONE Windows Credential Manager
// entry that every USERPROFILE shares. `HARBOR_AGY_HOME` or gemini.json's `home` is only ever a USERPROFILE override for
// the reads of that first account, never a default for a pane.
//
// SEVERAL GOOGLE ACCOUNTS (2026-12-31, measured on agy 1.5.14 and 1.6.4). A Gemini profile whose folder is not the user's
// own is an account of its own. Two switches make it one, and both are needed:
//   --gemini_dir=<root>\.gemini   moves the state AND the sign-in file (a flag agy accepts but does not list), so
//                                 USERPROFILE stays the user's and the session's git, ssh and npm keep their settings;
//   SSH_CONNECTION                makes agy keep its sign-in in `<gemini_dir>\antigravity-cli`, in a file whose name
//                                 starts with antigravity-oauth-token (1.6.4's own sign-in adds -unified).
//                                 Without it agy takes the Credential Manager entry, so the second account would run,
//                                 and be charged, as the first, with nothing on the screen to say so.
// HARBOR_GEMINI_HOME carries the root to what runs inside the pane (the status tee, the keeper).
//
// Nothing here names a machine path: the pinned install lives in the user's own gemini.json.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Harbor never lets agy replace itself under a pane: the version is pinned by hand (docs/claude/providers.md, the
// Gemini bullet). The variable is agy's own documented switch.
const AGY_NO_UPDATE_ENV = Object.freeze({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });

function defaultBinFor({ env, home, platform }) {
  return platform === 'win32' && env.LOCALAPPDATA
    ? path.join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')
    : path.join(home, '.local', 'bin', 'agy');
}

// The pure rule: given what gemini.json said (or null), which binary and which home.
function geminiConfigFrom({
  env = process.env, home = os.homedir(), platform = process.platform, saved = null, configuredBin = null,
} = {}) {
  const pick = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const fromEnv = pick(env.HARBOR_AGY_BIN) || pick(env.HARBOR_GEMINI_BIN);
  // A bare name ('agy') is the schema's placeholder, not a choice: only a path counts.
  const fromConfig = pick(configuredBin) && path.isAbsolute(pick(configuredBin)) ? pick(configuredBin) : null;
  const fromFile = typeof saved?.bin === 'string' && saved.bin.trim() ? saved.bin.trim() : null;
  const bin = fromEnv || fromFile || fromConfig || defaultBinFor({ env, home, platform });
  const homeEnv = typeof env.HARBOR_AGY_HOME === 'string' && env.HARBOR_AGY_HOME.trim() ? env.HARBOR_AGY_HOME.trim() : null;
  const homeFile = typeof saved?.home === 'string' && saved.home.trim() ? saved.home.trim() : null;
  return { bin, agyHome: homeEnv || homeFile || null };
}

function savedFile(home) {
  return path.join(home, '.harbor', 'gemini.json');
}

function parseSaved(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// Synchronous reader (bin/ai and the config defaults cannot await). Returns null when the CLI is not installed.
function resolveGeminiConfigSync({
  env = process.env, home = os.homedir(), platform = process.platform, fsImpl = fs, configuredBin = null,
} = {}) {
  let saved = null;
  try { saved = parseSaved(fsImpl.readFileSync(savedFile(home), 'utf8')); } catch { /* no file */ }
  const config = geminiConfigFrom({ env, home, platform, saved, configuredBin });
  try {
    fsImpl.statSync(config.bin);
  } catch {
    return null;
  }
  return config;
}

// Async twin for the plans dropdown (its `io` is fs.promises and is injected by tests).
async function resolveGeminiConfig({
  env = process.env, home = os.homedir(), platform = process.platform, io = fs.promises, configuredBin = null,
} = {}) {
  let saved = null;
  try { saved = parseSaved(await io.readFile(savedFile(home), 'utf8')); } catch { /* no file */ }
  const config = geminiConfigFrom({ env, home, platform, saved, configuredBin });
  try {
    await io.stat(config.bin);
  } catch {
    return null;
  }
  return config;
}

// agy's state folder for a USERPROFILE root (the user's own profile when `root` is empty).
function geminiStateDir(root, home = os.homedir()) {
  return path.join(root || home, '.gemini', 'antigravity-cli');
}

// One folder, one key: letters differ in size on Windows only.
function folderKey(folder, platform = process.platform) {
  const full = path.resolve(String(folder || '').trim());
  return platform === 'win32' ? full.toLowerCase() : full;
}

// The root of a Gemini profile that is an account of its own, or null for the user's own folder (the shared sign-in).
function geminiAccountRoot(root, { home = os.homedir() } = {}) {
  if (typeof root !== 'string' || !root.trim()) return null;
  return folderKey(root) === folderKey(home) ? null : root.trim();
}

const geminiDirOf = (account) => path.join(account, '.gemini');

function geminiAccountArgs(account) {
  return account ? [`--gemini_dir=${geminiDirOf(account)}`] : [];
}

const OWN_SIGN_IN = '127.0.0.1 50000 127.0.0.1 22';
// Marks `env` for one account. For the first one it takes off the marks of another it was started inside of (an agent of
// the second account that starts a session), and leaves a real SSH session's variable alone.
function setGeminiAccount(env, account = null) {
  if (env.HARBOR_GEMINI_HOME && env.SSH_CONNECTION === OWN_SIGN_IN) delete env.SSH_CONNECTION;
  delete env.HARBOR_GEMINI_HOME;
  if (account) Object.assign(env, { HARBOR_GEMINI_HOME: account, SSH_CONNECTION: OWN_SIGN_IN });
  return env;
}

// The environment an agy child needs on top of Harbor's allowlisted one: no self-update, and a relocated USERPROFILE
// only when `root` names one. HOME is deliberately untouched (agy ignores it).
function geminiChildEnv(base = {}, { root = null, account = null } = {}) {
  const env = setGeminiAccount({ ...base, ...AGY_NO_UPDATE_ENV }, account);
  if (root) env.USERPROFILE = root;
  return env;
}

module.exports = {
  AGY_NO_UPDATE_ENV,
  geminiConfigFrom,
  resolveGeminiConfigSync,
  resolveGeminiConfig,
  geminiStateDir,
  geminiChildEnv,
  folderKey,
  geminiAccountRoot,
  geminiAccountArgs,
  geminiDirOf,
  setGeminiAccount,
};
