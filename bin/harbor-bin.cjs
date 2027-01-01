'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createHistoryIndex } = require('../app/src/main/providers/history-index.js');
const { SessionClient } = require('../app/src/daemon/client.js');
const { defaultConfigFile } = require('../app/src/shared/tasks-file.cjs');
const { cursorAuthEnv, CURSOR_STORE_ENV } = require('../app/src/shared/cursor-auth.cjs');
const { poolSlotRefusal } = require('../app/src/shared/lane/resume-guard.cjs');
const {
  nativeAgy, resolveGeminiConfigSync, geminiChildEnv, geminiStateDir, geminiAccountRoot, geminiAccountArgs, setGeminiAccount,
} = require('../app/src/main/providers/gemini-config.js');
const { settingsPathFor, prepareGeminiLaunch, lastGeminiModel, lastGeminiPermission, lastGeminiDirs, keepLaunchedPermission, ownToolPermission } = require('../app/src/main/providers/gemini-launch.js');
const { contextDirFromEnv } = require('../app/src/main/providers/gemini-status-tee.cjs');
const { splitGeminiModel } = require('../app/src/main/providers/gemini-model-catalog.js');
const { readCodexResumePermission } = require('../app/src/main/providers/codex-resume-settings.js');
const { hideTrials } = require('../app/src/daemon/codex-input-state.js');
const { DEFAULT_CODEX_PERMISSION, isCodexPermission, codexPermissionArgs } = require('../app/src/shared/codex-permission.cjs');
const { DEFAULT_GEMINI_PERMISSION, GEMINI_PERMISSIONS, isGeminiPermission, geminiPermissionArgs } = require('../app/src/shared/gemini-permission.cjs');
const { lastPermissionMode, resumeModeArgs } = require('../app/src/main/providers/claude-resume-mode.js');
const { recordedModelAndEffort, homeModelVariant, modelEffortArgs } = require('../app/src/main/providers/claude-resume-model.js');
const { modelForPlan } = require('../app/src/main/providers/plan-models.js');
const { normalizePreferences, claudePermissionArgs, codexDefaultPermission, geminiDefaultPermission } = require('../app/src/shared/preferences.cjs');
const { withLock } = require('../app/src/shared/os-lock.cjs');

const BIN_DIR = __dirname;
const ROOT = path.dirname(BIN_DIR);

// THE CLI READS THE CONFIG THE APP WROTE, and until 2026-08-07 it only read one
// the caller had pointed it at by hand. `HARBOR_CONFIG_FILE` is set by nothing:
// not by the app when it shells out to these scripts, and not by a human running
// `hist` in a terminal. So every ordinary invocation ran with `config = {}`,
// which meant the wizard's profiles were silently ignored by exactly the tools
// this project calls its reusable organs, and the session index fell through to
// a guess about which config homes exist.
//
// `defaultConfigFile` is the SAME rule `shared/tasks-file.cjs` already uses to
// find Harbor's userData without Electron, so the CLI and the app cannot resolve
// two different files. The env var stays as the override, which is what a
// harness needs and what the old code mistook for the only path.
function configSnapshot() {
  const file = defaultConfigFile();
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* derived defaults below */ }
  return {};
}

// For a launch: a config file that is there but cannot be read (someone is saving it, or it
// is broken) is not "no settings". Its defaults give full access, so nothing starts on them.
function launchConfig() {
  const file = defaultConfigFile();
  for (let left = 20; ; left -= 1) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
      if (error?.code === 'ENOENT') return {};
      if (left <= 1) throw new Error(`Harbor cannot read its settings (${file}: ${error.message}), and they decide what a session is allowed to do, so nothing was started`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

// The opt-in preferences (app/src/shared/preferences.cjs), read from the same
// config file on every launch: all off unless the user turned one on.
function harborPreferences() {
  return normalizePreferences(launchConfig().preferences);
}

function runtime() {
  const config = configSnapshot();
  const home = os.homedir();
  return {
    config,
    home,
    cacheDir: config.paths?.cacheDir || path.join(home, '.cache', 'harbor'),
    projectsDir: config.paths?.projectsDir || path.join(home, '.claude', 'projects'),
    binDir: config.paths?.binDir || path.join(home, '.local', 'bin'),
  };
}

// THE CLAUDE LAUNCHER SHIPS WITH HARBOR, and until 2026-08-07 it did not.
//
// Every claude launch and every claude resume composed `['claude-go', ...]`, a
// 40-line bash wrapper that lived on the author's PATH and in no repository.
// A stranger who followed the README to the letter got a fully rendered app
// whose first `+ New session` click died on ENOENT, and the only place that was
// written down told their coding agent to "write the equivalent, or change
// bin/harbor-bin.cjs". Shipping an app whose core action requires the user to
// patch it is not an install.
//
// The wrapper did exactly three things and all three are portable Node:
// choose the config home, pre-accept the per-folder trust dialog in THAT home,
// exec `claude --dangerously-skip-permissions` (or auto mode when the user opts
// in, claudePermissionArgs). They are done here now, so the
// per-account flags it invented, one literal flag per account, have nothing left
// to do and are gone: an account is a config home, and a config home is a path.
//
// The binary for a provider comes from the user's own config. The wizard has
// always offered an editable path for codex and cursor and the launcher never
// read it, so a user whose binary is not on PATH under the exact expected name
// filled in a field that did nothing. `HARBOR_<PROVIDER>_BIN` outranks the
// config so a harness never has to rewrite somebody's config file.
const PROVIDER_FALLBACK_BIN = { claude: 'claude', codex: 'codex', cursor: 'cursor-agent', gemini: 'agy' };

function providerBin(provider) {
  const fromEnv = process.env[`HARBOR_${provider.toUpperCase()}_BIN`];
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  const configured = runtime().config.providers?.[provider]?.bin;
  if (typeof configured === 'string' && configured.trim()) return configured.trim();
  return PROVIDER_FALLBACK_BIN[provider] || provider;
}

function claudeBin() {
  return providerBin('claude');
}

// Where the CLI keeps `projects`, which is where folder trust is recorded.
// `CLAUDE_CONFIG_DIR/.claude.json` when that variable is set, `$HOME/.claude.json`
// when it is not. The old wrapper picked this from its own FLAG rather than from
// the environment, which is why it wrote personal-account trust into
// `$HOME/.claude.json` while Harbor had already pointed the child at
// `~/.claude`: measured on the author's own machine, the folder read
// `hasTrustDialogAccepted: true` in the file the session was not reading and
// `false` in the one it was.
function claudeConfigFile(configHome) {
  return configHome
    ? path.join(configHome, '.claude.json')
    : path.join(os.homedir(), '.claude.json');
}

// Claude Code asks "do you trust the files in this folder?" the first time it
// runs in a directory. Harbor launches into a pty whose window may not be on
// screen yet, so that dialog is an invisible blocker on the one action the user
// just asked for. Pre-accepting it is strictly weaker than the
// `--dangerously-skip-permissions` the launch already carries (or keeps one
// Shift+Tab away, in the opt-in auto mode), and the folder is
// one the user picked by hand. `HARBOR_NO_TRUST_PREACCEPT=1` turns it off.
//
// Never destructive: an unparseable config is left alone (a trust prompt is a
// far better outcome than a clobbered 100KB config), an already-trusted folder
// is not rewritten, the write is tmp+rename so a reader can never see a half
// file, and a symlinked config is written THROUGH rather than replaced.
//
// AND IT IS THE ONE THING IN bin/ THAT WRITES INTO A CONFIG HOME, so it refuses
// under the harness marker. Four separate incidents in this repo were a drive
// reaching real user state through a channel nobody isolated ($HOME, the session
// bus, a systemd unit name, a cache dir); a suite that shells `bin/ai` for its
// argv must not be able to edit the developer's own `.claude.json` as a side
// effect. Unit tests reach this file through HARBOR_AI_DRY_RUN, which returns
// before the launch entirely; HARBOR_E2E covers the gate, which does not.
//
// A CROSS-PROCESS LOCK, because read-modify-write on a shared file is a lost
// update waiting to happen and this one is shared by construction: launching
// two sessions on the same account at once, which is the ordinary case here
// (the rail's per-project buttons, a delegate worker fleet, an orchestration
// batch), has both processes read the same `.claude.json`, add a different
// project, and the second rename to win silently discards the first. Reproduced:
// two launches into different folders under one config home left ONE trust
// entry on disk while both calls returned success, so the launch that lost sat
// on the trust dialog inside a pty nobody was watching, which is the exact
// failure this function exists to prevent.
//
// An atomic `mkdir` is the lock, the same mechanism `providers/tasks.js` uses
// for the same reason. It is BEST EFFORT: a stale lock expires, and a lock that
// cannot be taken at all falls through to the write rather than refusing, since
// a missed trust marker is a prompt and a refusal to launch is worse.
const TRUST_LOCK_STALE_MS = 15_000;

function withTrustLock(file, work) {
  const lock = `${file}.harbor-lock`;
  let held = false;
  // The lock lives beside the config, so its directory has to exist before the
  // lock can. On a brand-new config home it does not, `mkdirSync(lock)` fails
  // ENOENT rather than EEXIST, and the loop below would fall straight through to
  // an UNLOCKED write: correct once, and a race the very first time two launches
  // into a fresh account happen together.
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { /* the write reports it */ }
  for (let attempt = 0; attempt < 50 && !held; attempt += 1) {
    try {
      fs.mkdirSync(lock);
      held = true;
    } catch (error) {
      if (error.code !== 'EEXIST') break;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > TRUST_LOCK_STALE_MS) fs.rmSync(lock, { recursive: true, force: true });
      } catch { /* raced away, try again */ }
      // Busy-wait briefly: this is a sub-millisecond critical section and the
      // caller is about to spawn a process, so a short spin beats async plumbing.
      const until = Date.now() + 10;
      while (Date.now() < until) { /* spin */ }
    }
  }
  try {
    return work();
  } finally {
    if (held) { try { fs.rmSync(lock, { recursive: true, force: true }); } catch { /* gone already */ } }
  }
}

// The CLI keys `projects` by the cwd path, and 2.1.229 changed that key to
// FORWARD slashes on Windows (`C:/dev/x`, verified empirically: a fresh accept
// creates the forward-slash entry, and a backslash entry holding
// `hasTrustDialogAccepted: true` is simply never read, which is how every
// folder Pat had already trusted re-prompted after the CLI auto-updated,
// 2026-08-13). Trust is written under BOTH spellings: the forward-slash key is
// the one current CLIs read, the backslash key keeps a not-yet-updated CLI
// working, and an extra never-read entry is inert. The same first-run flow
// also carries the bypass-permissions acceptance, so a pre-seeded entry
// suppresses both dialogs (proven: same scratch home + folder, seeded entry,
// second launch lands on the composer with zero dialogs).
function trustKeysFor(cwd) {
  const keys = [cwd];
  if (process.platform === 'win32') {
    const forward = cwd.replace(/\\/g, '/');
    if (forward !== cwd) keys.push(forward);
  }
  return keys;
}


function preacceptFolderTrust(configHome, cwd) {
  if (process.env.HARBOR_NO_TRUST_PREACCEPT === '1') return false;
  if (process.env.HARBOR_E2E === '1') return false;
  if (!cwd || !path.isAbsolute(cwd)) return false;
  const file = claudeConfigFile(configHome);
  return withTrustLock(file, () => {
    // Read INSIDE the lock. Reading outside it is the lost update.
    let data;
    let mode = 0o600;
    // A config home whose `.claude.json` is a symlink (a dotfiles setup, say)
    // must keep being that symlink: renaming over a link replaces the LINK and
    // leaves the real file behind, diverged and stale. Resolve first, and keep
    // whatever permissions the file already had.
    let target = file;
    try {
      target = fs.realpathSync(file);
      mode = fs.statSync(target).mode & 0o777;
    } catch { /* absent: the defaults above are right */ }
    try {
      data = JSON.parse(fs.readFileSync(target, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') return false;
      data = {};
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    if (!data.projects || typeof data.projects !== 'object' || Array.isArray(data.projects)) data.projects = {};
    let wrote = false;
    for (const key of trustKeysFor(cwd)) {
      if (!data.projects[key] || typeof data.projects[key] !== 'object') data.projects[key] = {};
      if (data.projects[key].hasTrustDialogAccepted === true) continue;
      data.projects[key].hasTrustDialogAccepted = true;
      wrote = true;
    }
    if (!wrote) return false;
    const tmp = `${target}.harbor-${process.pid}`;
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode });
      fs.renameSync(tmp, target);
      return true;
    } catch {
      try { fs.unlinkSync(tmp); } catch { /* nothing to clean up */ }
      return false;
    }
  });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: options.timeout,
    cwd: options.cwd,
    env: options.env || process.env,
    input: options.input,
    stdio: options.stdio,
  });
  // A timeout is returned to the caller as a nonzero result. Every other spawn
  // error still throws because it is a broken invocation, not a deadline.
  if (result.error && result.error.code !== 'ETIMEDOUT') throw result.error;
  return result;
}

function resolveSessionBackend(env = process.env) {
  const value = String(env.HARBOR_SESSION_BACKEND || 'sessiond').trim().toLowerCase();
  if (value === 'herdr') {
    throw new Error('HARBOR_SESSION_BACKEND=herdr is no longer supported because the Herdr backend was retired; use sessiond');
  }
  if (value !== 'sessiond') throw new Error(`HARBOR_SESSION_BACKEND must be sessiond, got ${value}`);
  return 'sessiond';
}

function shellQuote(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_./:=+-]+$/.test(text)) return text;
  return `'${text.replaceAll("'", "'\\''")}'`;
}

function commandString(argv) {
  return argv.map(shellQuote).join(' ');
}

function cleanDaemonEnv() {
  const { home } = runtime();
  const env = {
    HOME: home,
    USER: process.env.USER || process.env.USERNAME || path.basename(home),
    LOGNAME: process.env.LOGNAME || process.env.USER || process.env.USERNAME || path.basename(home),
    LANG: process.env.LANG || 'en_US.UTF-8',
    // The allowlist exists to keep a launching SESSION's ids and API keys out
    // of the children; PATH is not a secret, and a hand-built PATH is a trap.
    // On Windows the five-entry list below carried no nodejs dir and no npm
    // dir, so inside every Harbor-spawned session the statusline command
    // (`node .../statusline-command.js`) could not resolve `node`: no context
    // tee, no usage tee, meters frozen at their boot values, and no session
    // could ever show a context percentage (live-caught 2026-08-12). `git`,
    // `npm` and every other user tool were equally unresolvable in the
    // session's own shell. The user's PATH travels whole on win32; POSIX keeps
    // the proven fixed list.
    PATH: process.platform === 'win32'
      ? (process.env.PATH || [
        path.dirname(process.execPath),
        process.env.SystemRoot,
        path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'),
      ].filter(Boolean).join(path.delimiter))
      : [
        path.join(home, '.local', 'bin'),
        path.join(home, '.npm-global', 'bin'),
        // Apple Silicon Homebrew. Without it, a Mac whose node/git/npm are
        // Homebrew-installed gets panes where `claude` launches (from
        // ~/.local/bin) but the statusline command and `harbor-tasks` — both
        // `#!/usr/bin/env node` — die of `env: node: No such file or
        // directory`. Harmless elsewhere: a PATH entry that does not exist is
        // simply never matched.
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
      ].join(path.delimiter),
  };
  if (process.platform === 'win32') {
    // USERPROFILE included: bin/harbor-sessiond's sibling of this allowlist
    // always carried it, and this one missing it is exactly the missed-sibling
    // shape that file documents.
    for (const key of ['SystemRoot', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE',
      'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'PUBLIC', 'COMPUTERNAME', 'USERDOMAIN',
      'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'windir', 'HOMEDRIVE', 'HOMEPATH']) {
      if (process.env[key]) env[key] = process.env[key];
    }
  } else {
    env.SHELL = process.env.SHELL || '/bin/bash';
    env.XDG_RUNTIME_DIR = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
    for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XAUTHORITY']) {
      if (process.env[key]) env[key] = process.env[key];
    }
  }
  return env;
}

function sessiondChildEnv(sourceEnv = process.env, { agent = null } = {}) {
  const env = cleanDaemonEnv();
  // A cursor pane carries its API key (cursor-agent deletes an API-key sign-in
  // on any run without it, 2026-10-13). Cursor panes only: the allowlist exists
  // to keep keys out of every other child.
  if (agent === 'cursor' && sourceEnv.CURSOR_API_KEY) env.CURSOR_API_KEY = sourceEnv.CURSOR_API_KEY;
  // And its credential store pinned to the file (2026-12-12): the 2026.12.10 default on Windows migrates auth.json into a
  // DPAPI secret store on the first run, after which Harbor can no longer read the key (see shared/cursor-auth.cjs).
  if (agent === 'cursor') Object.assign(env, CURSOR_STORE_ENV);
  // A Gemini pane (agy, 2026-11-23): never self-updates under a pane, and carries the marks of the account ai launched it
  // on (gemini-config.js setGeminiAccount). HARBOR_CONTEXT_DIR tells the status tee
  // where Harbor's context store is, the same relocation switch the Claude tee honours. Gemini panes only: the
  // allowlist exists to keep other variables out of every other child.
  if (agent === 'gemini') {
    Object.assign(env, geminiChildEnv({}, { account: sourceEnv.HARBOR_GEMINI_HOME || null }));
    if (sourceEnv.USERPROFILE) env.USERPROFILE = sourceEnv.USERPROFILE;
    if (sourceEnv.HARBOR_CONTEXT_DIR) env.HARBOR_CONTEXT_DIR = sourceEnv.HARBOR_CONTEXT_DIR;
    if (sourceEnv.HARBOR_ASK_DIR) env.HARBOR_ASK_DIR = sourceEnv.HARBOR_ASK_DIR;
    // Which launch a status record belongs to (gemini-status-tee.cjs).
    if (sourceEnv.HARBOR_GEMINI_LAUNCH_ID) env.HARBOR_GEMINI_LAUNCH_ID = sourceEnv.HARBOR_GEMINI_LAUNCH_ID;
    if (sourceEnv.HARBOR_LAUNCH_MS) env.HARBOR_LAUNCH_MS = sourceEnv.HARBOR_LAUNCH_MS;
    if (sourceEnv.HARBOR_GEMINI_PERMISSION) env.HARBOR_GEMINI_PERMISSION = sourceEnv.HARBOR_GEMINI_PERMISSION;
  }
  if (sourceEnv.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = sourceEnv.CLAUDE_CONFIG_DIR;
  if (sourceEnv.CODEX_HOME) env.CODEX_HOME = sourceEnv.CODEX_HOME;
  // Claude Code 2.1.339 stops a conversation that continues under another account at a dialog ("This session belongs
  // to another account ... Exit / Change login / Copy and continue"; `claude -p` refuses outright from 2.1.341). A
  // resume under another plan is that move on purpose (the Plan menu confirms it), so the resume sets this variable
  // and the allowlist must carry it to the pane: the daemon only ever sees this cleaned env.
  if (agent === 'claude') {
    for (const key of ['HARBOR_LINE_PROCESS', 'HARBOR_LINE_COMPANION', 'HARBOR_LINE_STORE']) {
      if (sourceEnv[key]) env[key] = sourceEnv[key];
    }
  }
  if (agent === 'claude' && sourceEnv.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG !== undefined) {
    env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG = sourceEnv.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG;
  }
  // Claude's prompt suggestions (the command bar offers them on Tab, see
  // src/daemon/screen.js composerSuggestion). The CLI draws them when its
  // server-side flag is on for the account; this variable forces them on. Each
  // suggestion is an extra model request per turn, so Harbor never sets it
  // (2026-10-06): a user who wants them everywhere sets it in Harbor's own
  // environment, and because the daemon only ever sees this cleaned env, that
  // choice has to be carried explicitly.
  if (sourceEnv.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION !== undefined) {
    env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION = sourceEnv.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION;
  }
  return env;
}

// The opt-in "Always show prompt suggestions" preference is the same choice
// made in Harbor's config instead of its environment: a Claude child gets the
// variable when the user turned it on, and a value already in the environment
// (0 to turn them off, say) still wins.
function withPreferredPromptSuggestions(env, preferences) {
  if (normalizePreferences(preferences).promptSuggestions && env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION === undefined) {
    env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION = '1';
  }
  return env;
}

// Git Bash marks every process it starts (MSYSTEM, EXEPATH, its own SHELL), and
// Cursor takes the marks to mean its PowerShell hooks should run in Bash. A pane
// never sees them (sessiondChildEnv lists what passes); `--here` inherits this
// shell's environment, so they are taken out there.
function withoutGitBash(sourceEnv, platform = process.platform) {
  if (platform !== 'win32') return sourceEnv;
  return Object.fromEntries(Object.entries(sourceEnv).filter(([name, value]) => {
    const key = name.toUpperCase();
    return key !== 'MSYSTEM' && key !== 'EXEPATH' && !(key === 'SHELL' && /bash(?:\.exe)?$/i.test(String(value)));
  }));
}

async function spawnSessiond({ argv, cwd, env, agent, agentSession }) {
  const client = new SessionClient(process.env.HARBOR_SESSIOND_SOCKET ? { socketPath: process.env.HARBOR_SESSIOND_SOCKET } : {});
  try {
    return await client.request('spawn', {
      argv,
      cwd,
      env: sessiondChildEnv(env, { agent }),
      cols: 120,
      rows: 60,
      agent,
      // Left out, not null: the daemon gives a session started without an id one
      // of its own, so its transcript can be found.
      ...(agentSession ? { agent_session: agentSession } : {}),
    });
  } finally {
    client.close();
  }
}

// ONE CONVERSATION, ONE PANE (2026-11-15: a second Vox session appeared that
// could not be found anywhere). The 90-second
// transcript guard in claudeSessions is a proxy for "something is writing this
// conversation", and an IDLE live session fails it: Vox (5894c81a) sat in pane
// e08b9799 waiting on its team for six minutes, another session sent it a note
// naming only its session id, the send found no pane of its own and resumed,
// and this command started a second claude on the same transcript in pane
// 19c7be11. Both ran for 45 minutes on one file, each acting on its own
// background-task wakes, and the rail (one row per conversation) gave one of
// them no row at all. The daemon knows the real answer, so it is asked: a
// live pane recorded as holding this session refuses the resume, WITH OR
// WITHOUT --live-ok, because no caller ever wants two writers (adopt-on-send
// kills an outside owner that has no pane, and a plan change waits for the old
// claude to exit, so neither is refused). A record whose process is gone is not a holder, and neither is a
// Codex pane whose title shows another thread (docs/claude/providers.md,
// thread-following). Nor is a pane that hosts a SHELL: its pid is the shell's,
// which outlives a crashed agent, so it proves nothing, and the send path's
// dead-shell check (docs/claude/conversation.md, "A pane is not a session")
// resumes exactly that case on purpose. A list that cannot be read is asked for
// again, and then refuses: it does not prove the session is free.
const SHELL_LAUNCHERS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'cmd', 'powershell', 'pwsh']);

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true; // unknown pid: assume live, refuse rather than guess
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

// `tries: 1` is the early look, for its better message; the one that decides is taken
// under the start lock.
async function liveSessiondHolder(sessionId, { tries = 4 } = {}) {
  if (!sessionId) return null;
  let records = null;
  for (let left = tries; !records; left -= 1) {
    const client = new SessionClient(process.env.HARBOR_SESSIOND_SOCKET ? { socketPath: process.env.HARBOR_SESSIOND_SOCKET } : {});
    try {
      records = (await client.request('list'))?.sessions || [];
    } catch (error) {
      if (left <= 1) throw new Error(`Harbor could not check whether session ${sessionId} is already open (${error.message}), so it was not started again`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    } finally {
      client.close();
    }
  }
  const wanted = String(sessionId).toLowerCase();
  return records.find((record) => {
    if (!record || record.exit) return false;
    if (String(record.agent_session || '').toLowerCase() !== wanted) return false;
    const shown = record.codex_title?.prefix;
    if (shown && !wanted.startsWith(String(shown).toLowerCase())) return false;
    const launcher = path.basename(String(record.argv?.[0] || '').replace(/\\/g, '/')).toLowerCase().replace(/\.exe$/, '');
    if (SHELL_LAUNCHERS.has(launcher)) return false;
    return pidAlive(record.pid);
  }) || null;
}

// One program at a time looks for a session's pane and starts it: the desktop, the phone
// server and a terminal could each see it closed and open it twice (2026-12-25).
async function whileStarting(sessionId, run, gemini = false) {
  if (!sessionId) return run();
  const key = `harbor-session-start:${process.env.HARBOR_SESSIOND_SOCKET || 'default'}:${String(sessionId).toLowerCase()}`;
  try {
    // A pasted --here command holds this lock until its terminal session ends.
    return await withLock(key, run, { waitMs: gemini ? 0 : 60_000 });
  } catch (error) {
    if (!gemini || error.code !== 'LOCK_TIMEOUT') throw error;
    throw new Error('Another Gemini resume is starting or open in a terminal. Close it there, then try again.');
  }
}

function alreadyLiveRefusal(sessionId, holder) {
  const since = holder.created_at ? `, open since ${holder.created_at}` : '';
  return `session ${sessionId} is already running in Harbor (pane ${holder.id}${since}). `
    + 'A second copy would write the same conversation file from two places. '
    + 'Send to that pane instead, or close it before resuming.';
}

// Who owns the systemd unit (live-caught 2026-07-29). The default unit belongs
// to the REAL herdr installation, and `startClean` manages it by STOPPING it
// first, which kills its whole cgroup: the daemon, every pane it forked and
// every claude session in them. app/test/bin/herdr-wedge-recovery.test.js
// isolated the herdr binary, the config dir, the log and the timeouts but not
// the unit NAME, so every run stopped Pat's live daemon and Harbor's watchdog
// recovered behind it; 160 stub dirs in /tmp meant 160 of those, eight of them
// inside twenty-two minutes while he was working. Isolating the parts you
// thought of is not isolation, so the floor lives here rather than in each
// harness: a run that relocated the herdr BINARY or CONFIG DIR is by definition
// not the real installation, and the default unit is not its unit to touch. It
// falls back to the detached spawn, exactly what HERDR_NO_SYSTEMD_UNIT=1
// already does, so the worst case is the pre-2026-07-28 behaviour. Naming a
// unit with HARBOR_HERDR_UNIT is the escape, and it is the harness's business
// which name it picks.
function resolveUnitPolicy(env = process.env) {
  const named = env.HARBOR_HERDR_UNIT;
  const unit = named || 'herdr-daemon';
  if (process.platform !== 'linux') return { unit, mayManage: false, reason: 'not linux' };
  if (env.HERDR_NO_SYSTEMD_UNIT === '1') return { unit, mayManage: false, reason: 'opted out' };
  if (named) return { unit, mayManage: true, reason: 'named explicitly' };
  if (env.HARBOR_HERDR_BIN || env.HARBOR_HERDR_DIR) {
    return { unit, mayManage: false, reason: 'relocated herdr may not manage the default unit' };
  }
  // An overridden HOME is the same relocation wearing a different hat, and it
  // is the one a cold-start drive uses: the herdr dir is derived from
  // os.homedir(), so a throwaway HOME moves the sockets and the session.json
  // while leaving the unit NAME pointing at the real daemon. os.userInfo()
  // reads the passwd entry and ignores $HOME, so the two disagreeing is an
  // exact test for "someone moved HOME under us".
  try {
    if (os.homedir() !== os.userInfo().homedir) {
      return { unit, mayManage: false, reason: 'relocated HOME may not manage the default unit' };
    }
  } catch { /* no passwd entry to compare against: fall through to the default */ }
  return { unit, mayManage: true, reason: 'real installation' };
}

// A BARE PROVIDER NAME ON WINDOWS IS A SHELL NAME, and sessiond has no shell
// (2026-09-25). The keeper hands argv[0] to node-pty, whose CreateProcess runs
// PE binaries only: `codex` from npm is `codex.cmd` (plus an extensionless sh
// script and a .ps1), so every codex pane Harbor tried to open died with
// "Cannot create process, error code: 2" (reproduced against the daemon's own
// node-pty). Claude only ever worked because the wizard saves the full
// claude.exe path. This resolves the name the way a shell would (PATH x
// PATHEXT) and runs what the shim itself runs: a native .exe directly, or
// `node <script>` for an npm cmd-shim, so the arguments cross CreateProcess
// with exact quoting and never pass through cmd.exe, which would reinterpret
// a prompt's & | < > ^ %. Cursor's two-hop launcher is resolved too (see
// cursorHandoffLaunch); a shim of any other shape is left exactly as it was:
// no answer beats a wrong one.
const NPM_SHIM_TARGET_RE = /"%dp0%\\([^"%]+\.(?:exe|[cm]?js))"\s+%\*/i;

// CURSOR'S LAUNCHER IS A TWO-HOP HANDOFF (2026-09-26, the cursor 2026.09.26
// review). cursor-agent.cmd runs `powershell -File cursor-agent.ps1 %*`, and the
// .ps1 runs versions\<newest>\node.exe versions\<newest>\index.js $args. Neither
// hop can start under sessiond (CreateProcess runs PE files only, so a bare
// `cursor-agent` never opened a pane on Windows), and an explicit .cmd path
// sends a prompt through cmd.exe and then PowerShell 5.1's native-argument
// quoting, which splits an argument that holds a double quote. So a launch runs
// the second hop's target directly, from the version folder the .ps1 picks: the
// newest by the DATE in its name (Parse-VersionString), never by mtime. The one
// thing the direct start drops is CURSOR_INVOKED_AS, which only gates a one-time
// "you can also type `agent`" tip; the in-use marker cursor's updater honours
// (versions\<v>\.running) is written by index.js itself.
const CURSOR_HANDOFF_RE = /-File\s+"%SCRIPT_DIR%\\([^"%\\]+\.ps1)"\s+%\*/i;
const CURSOR_VERSION_DIR_RE = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/i;

function cursorRuntime(dir) {
  const node = path.join(dir, 'node.exe');
  const index = path.join(dir, 'index.js');
  return isFile(node) && isFile(index) ? [node, index] : null;
}

function cursorHandoffLaunch(shim, text, rest) {
  const handoff = CURSOR_HANDOFF_RE.exec(text);
  const root = path.dirname(shim);
  if (!handoff || !isFile(path.join(root, handoff[1]))) return null;
  // The .ps1's first branch: a launcher sitting inside a version folder runs
  // the node.exe beside it.
  const beside = cursorRuntime(root);
  if (beside) return [...beside, ...rest];
  let names = [];
  try {
    names = fs.readdirSync(path.join(root, 'versions'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch { return null; }
  const dated = [];
  for (const name of names) {
    const m = CURSOR_VERSION_DIR_RE.exec(name);
    if (m) dated.push({ name, date: Number(`${m[1]}${m[2].padStart(2, '0')}${m[3].padStart(2, '0')}`) });
  }
  // Same date: the later build string, the only order two same-day builds have.
  dated.sort((a, b) => b.date - a.date || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  // A folder still being extracted (cursor self-updates in the background) has
  // no runtime yet; the newest COMPLETE one is a real install, not a guess.
  for (const { name } of dated) {
    const runtime = cursorRuntime(path.join(root, 'versions', name));
    if (runtime) return [...runtime, ...rest];
  }
  return null;
}

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

function findOnPath(name, env, exts, delimiter = ';') {
  for (const dir of String(env.PATH || env.Path || '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${name}${ext}`);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

// An EXPLICIT path is the user's call, with one exception, because it is what
// the setup wizard itself saves: detection resolves over PATHEXT and stores
// `...\npm\codex.cmd`. CreateProcess quietly runs a .cmd through cmd.exe, where
// a prompt argument holding `& echo x` ran as a second command (review-caught
// 2026-09-25). So an explicit npm cmd-shim (or an extensionless path whose .cmd
// sibling is one) gets the same node <script> rewrite as a bare name, and an
// explicit cursor-agent.cmd the same handoff resolution.
function resolveWindowsLaunch(argv, { platform = process.platform, env = process.env } = {}) {
  const [bin, ...rest] = argv;
  if (platform !== 'win32' || !bin || /\.(exe|com)$/i.test(bin)) return argv;
  let found;
  if (/[\\/]/.test(bin)) {
    if (/\.cmd$/i.test(bin)) found = bin;
    else if (!path.extname(bin) && isFile(`${bin}.cmd`)) found = `${bin}.cmd`;
    else return argv;
  } else {
    const exts = String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((ext) => ext.toLowerCase());
    found = findOnPath(bin, env, exts);
    if (!found) return argv;
    if (/\.(exe|com)$/i.test(found)) return [found, ...rest];
  }
  if (!/\.cmd$/i.test(found)) return argv;
  let text = '';
  try { text = fs.readFileSync(found, 'utf8'); } catch { return argv; }
  const match = NPM_SHIM_TARGET_RE.exec(text);
  if (!match) return cursorHandoffLaunch(found, text, rest) || argv;
  const target = path.join(path.dirname(found), match[1]);
  if (!isFile(target)) return argv;
  if (/\.exe$/i.test(target)) return [target, ...rest];
  // The shim prefers a node.exe beside itself, then node on PATH; so does this.
  const node = isFile(path.join(path.dirname(found), 'node.exe'))
    ? path.join(path.dirname(found), 'node.exe')
    : findOnPath('node', env, ['.exe']);
  return node ? [node, target, ...rest] : argv;
}

// CODEX PANE CONTROLS (2026-09-25, the 0.157.0 review). Three codex defaults
// changed under a pane Harbor owns, each pinned here per launch and per resume:
//
// - 0.157.0 turns `daemon_auto_start` on. A plain launch then COPIES the codex
//   package into $CODEX_HOME/packages/app-server-daemon and runs the thread
//   inside a detached shared server that outlives the pane, keeps that copied
//   version after npm moves codex on, and can carry an updater loop. Harbor's
//   model is one pane, one process, one thread, and its rule is that no CLI
//   updates itself, so every pane runs `--no-daemon` (which also refuses to
//   ATTACH to a server something else started).
// - 0.157.0 flips `tui.fullscreen_transcript` to true: the TUI owns the whole
//   alternate screen and the mouse. Harbor's raw-terminal view and screen reads
//   were proven against the inline transcript 0.156.0 drew, so that stays.
// - Its catalog puts an `upgrade` on gpt-5.5 and every gpt-5.6 model, and the
//   TUI opens a model-migration screen at startup (new AND resumed sessions)
//   for any model that has one. That screen drops pasted text and takes Enter
//   as "Try new model", which switches the session AND writes `model = ...`
//   into config.toml: a Harbor send into it loses the message and silently
//   changes the home's default. Each pair the launch home's own
//   models_cache.json lists is acknowledged for this process only (nothing is
//   persisted), which is what "Use existing model" does minus the config write.
//
// `--no-daemon` and the transcript key exist from 0.156.0; an older codex
// rejects an unknown flag outright, so both need a KNOWN version at least that.
// An unreadable version adds neither: a launch that works beats a pinned one
// that cannot start. HARBOR_CODEX_VERSION pins the answer for harnesses.
const CODEX_PANE_CONTROLS_SINCE = [0, 156, 0];
const CODEX_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

function parseSemver(text) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  return match ? match.slice(1, 4).map(Number) : null;
}

function semverAtLeast(version, floor) {
  if (!version) return false;
  for (let i = 0; i < floor.length; i += 1) {
    if (version[i] !== floor[i]) return version[i] > floor[i];
  }
  return true;
}

// The version is READ OFF DISK when the binary is the npm package (the same rule
// cli-updates.js keeps: installed versions come from package.json, not from
// running the CLI), so a launch pays a file read, not a cold node + native start.
// Only a codex that is not the npm package (a standalone install, an explicit
// .exe) is asked `--version`, with a short deadline: a hung probe must not hold a
// pane open for long, and no answer only means no pins.
function codexPackageVersion(bin, env) {
  let script = null;
  if (process.platform === 'win32') {
    const launch = resolveWindowsLaunch([bin], { env });
    script = launch.length === 2 && /\.[cm]?js$/i.test(launch[1]) ? launch[1] : null;
  } else {
    const found = /[\\/]/.test(bin) ? bin : findOnPath(bin, env, [''], ':');
    try { script = found ? fs.realpathSync(found) : null; } catch { script = null; }
  }
  if (!script || path.basename(path.dirname(script)) !== 'bin') return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(path.dirname(script)), 'package.json'), 'utf8'));
    return pkg?.name === '@openai/codex' ? parseSemver(pkg.version) : null;
  } catch {
    return null;
  }
}

function codexCliVersion(bin, env = process.env) {
  if (env.HARBOR_CODEX_VERSION) return parseSemver(env.HARBOR_CODEX_VERSION);
  const onDisk = codexPackageVersion(bin, env);
  if (onDisk) return onDisk;
  const [file, ...args] = resolveWindowsLaunch([bin, '--version'], { env });
  try {
    const result = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 5_000, env });
    return result.status === 0 ? parseSemver(result.stdout) : null;
  } catch {
    return null;
  }
}

// Migrations codex keeps IN CODE for selections that outlived their catalog
// entry (0.158.0 tui/src/app/startup_prompts.rs model_upgrade_for_migration).
// Its screen only opens when the target is listed in its available catalog.
const CODEX_BUILTIN_MIGRATIONS = [
  ['gpt-5.4-mini', 'gpt-6-luna'],
  ['gpt-5.4', 'gpt-6-sol'],
  ['openai.gpt-5.4', 'openai.gpt-6-sol'],
];

function codexMigrationAcks(codexHome, version = null) {
  // From 0.178 the TUI can move a saved model or a restored thread to
  // Astra 6.3 even when the catalog lists no upgrade. It checks these same
  // pairs before both automatic changes (model_welcome/launch.rs).
  const migrations = semverAtLeast(version, [0, 178, 0])
    ? [...CODEX_BUILTIN_MIGRATIONS, ['gpt-6-astra', 'gpt-6.3-astra'], ['gpt-6.2-astra', 'gpt-6.3-astra']]
    : CODEX_BUILTIN_MIGRATIONS;
  let cache = null;
  try { cache = JSON.parse(fs.readFileSync(path.join(codexHome, 'models_cache.json'), 'utf8')); } catch { /* reviewed built-ins below do not need the cache */ }
  const models = Array.isArray(cache?.models) ? cache.models : [];
  // The CLI may reject even a readable cache for age, version or auth identity.
  // Pin its reviewed OpenAI pairs independently of that cache. Codex still
  // checks provider, target visibility and the exact pair before any prompt;
  // these process-only acknowledgments never select a model or write config.
  const reviewed = new Set(semverAtLeast(version, [0, 158, 0])
    ? migrations.filter(([from]) => !from.startsWith('openai.')).map(([from]) => from) : []);
  const found = [];
  for (const model of models) {
    if (!reviewed.has(model?.slug)) found.push([model?.slug, model?.upgrade?.model || model?.upgrade?.id]);
  }
  const listed = new Set(models.filter((m) => m?.visibility === 'list').map((m) => m.slug));
  for (const [from, to] of migrations) {
    if ((reviewed.has(from) || listed.has(to)) && !found.some(([slug]) => slug === from)) found.push([from, to]);
  }
  // On first launch the TUI can fetch the 5.6 retirements after Harbor
  // builds the arguments (seen on 0.177.3 with an empty cache). Prefer a
  // replacement named by the local catalog.
  if (semverAtLeast(version, [0, 177, 3])) {
    for (const [from, to] of [['gpt-5.6-sol', 'gpt-6.2-sol'], ['gpt-5.6-terra', 'gpt-6.1-terra']]) {
      if (!found.some(([slug, target]) => slug === from && target)) found.push([from, to]);
    }
  }
  const pairs = [];
  for (const [from, to] of found) {
    // Slugs land inside a TOML inline table on a command line: anything but a
    // plain slug is skipped rather than quoted.
    if (CODEX_SLUG_RE.test(from || '') && CODEX_SLUG_RE.test(to || '') && from !== to) pairs.push(`'${from}'='${to}'`);
  }
  // The table is `notice`, singular (config_toml.rs `pub notice: Option<Notice>`);
  // `notices.` is silently ignored unless --strict-config names it unknown.
  return pairs.length ? `notice.model_migrations={${pairs.join(',')}}` : null;
}

function codexPaneControls({ version, codexHome }) {
  const controls = [];
  if (semverAtLeast(version, CODEX_PANE_CONTROLS_SINCE)) controls.push('--no-daemon', '-c', 'tui.fullscreen_transcript=false');
  // 0.163 enables Daybreak controls by default. A cyber-policy refusal can
  // open an enable picker that drops pasted text and takes our Enter instead.
  // Preserve the previous pane behavior on both launch and resume, without
  // changing the home's saved preference or the separate exec worker path.
  if (semverAtLeast(version, [0, 175, 0])) controls.push('--disable', 'cli_daybreak');
  else if (semverAtLeast(version, [0, 163, 0])) controls.push('-c', 'features.cli_daybreak=false');
  // A pane must never open on Codex's own "Update available" screen: it drops
  // the pasted message (keys 1/2/3 pick a row, everything else is ignored) and
  // its highlighted row is "Update now", so Harbor's Enter would quit Codex and
  // run an unreviewed `npm install -g @openai/codex@latest`. Updates go through
  // Harbor's chip after review (cli-updates.js). The key gates both the startup
  // check and the screen (tui/src/updates.rs, 0.164.0 and 0.165.0 binaries).
  if (semverAtLeast(version, [0, 164, 0])) controls.push('-c', 'check_for_update_on_startup=false');
  // Resume argv keeps the old id after /new or provider recovery. The keeper
  // records the title prefix; main's linker alone resolves and annotates it.
  if (semverAtLeast(version, [0, 167, 0])) controls.push('-c', 'tui.terminal_title=["thread-id"]');
  // The model trial on a restored thread can take the queue key. The
  // migration acknowledgments alone do not hide that offer.
  if (semverAtLeast(version, [0, 178, 0])) controls.push('-c', hideTrials);
  const acks = codexHome ? codexMigrationAcks(codexHome, version) : null;
  if (acks) controls.push('-c', acks);
  return controls;
}

// ON WINDOWS THE FOLDER SANDBOX IS OFF UNTIL A HOME CHOOSES ONE (`windows.sandbox`
// in its config.toml, 0.177.3), and codex then quietly makes a workspace-write
// session read-only: Auto and Ask could change nothing, and with an extra folder
// codex left at once ("the effective permissions do not allow additional writable
// roots"). Harbor names the kind that needs no administrator, for that process
// only. A home that really chooses one is left alone, read the way codex reads it
// (resolve_windows_sandbox_mode): the setting, then its three older feature names,
// switched on. A comment, an empty table or another profile's setting is no choice.
const TOML_KEY = String.raw`(?:[\w-]+|"[^"]*"|'[^']*')(?:\s*\.\s*(?:[\w-]+|"[^"]*"|'[^']*'))*`;
// The settings of a config.toml as [dotted key, raw value], one inline table deep.
// Values keep their quotes; text inside a multi-line string is not a setting.
function tomlSettings(text) {
  const name = (key) => key.replace(/\s*\.\s*/g, '.').replace(/["']/g, '').trim();
  const found = [];
  let table = '';
  let fence = null;
  for (const raw of text.split(/\r?\n/)) {
    if (fence) { if (raw.includes(fence)) fence = null; continue; }
    const line = raw.replace(/("(?:[^"\\]|\\.)*"|'[^']*')|#.*$/g, (_all, quoted) => quoted || '').trim();
    if (line.startsWith('[')) { table = `${name(line.replace(/^\[+|\]+$/g, ''))}.`; continue; }
    const [, key, value] = new RegExp(`^(${TOML_KEY})\\s*=\\s*(.+)$`).exec(line) || [];
    if (!key) continue;
    const open = /^("""|''')/.exec(value)?.[1];
    if (open && !value.slice(3).includes(open)) fence = open;
    found.push([table + name(key), value]);
    if (value.startsWith('{')) for (const [, inner, held] of value.matchAll(new RegExp(`(${TOML_KEY})\\s*=\\s*("[^"]*"|'[^']*'|[^,}\\s]+)`, 'g'))) found.push([`${table}${name(key)}.${name(inner)}`, held]);
  }
  return found;
}
const CODEX_SANDBOX_FEATURES = ['elevated_windows_sandbox', 'experimental_windows_sandbox', 'enable_experimental_windows_sandbox'].map((key) => `features.${key}`);
const choosesCodexSandbox = ([key, value]) => (key === 'windows.sandbox' && /^["'][^"']/.test(value)) || (CODEX_SANDBOX_FEATURES.includes(key) && value === 'true');
function codexFolderSandboxArgs({ permission, codexHome, platform = process.platform }) {
  if (platform !== 'win32' || !['auto', 'ask', 'write-never'].includes(permission)) return [];
  let config = '';
  try { config = fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') return []; }
  return tomlSettings(config).some(choosesCodexSandbox) ? [] : ['-c', 'windows.sandbox=unelevated'];
}

// The controls go straight after the permission flags, ahead of --model, the
// resume id and any prompt, so the positional arguments stay last. The
// permission flags are one of codexPermissionArgs' shapes: a lone
// --approve-for-me or bypass flag, or `-a X -s Y -c approvals_reviewer=user`.
function codexPermissionEnd(argv) {
  const alone = argv.findIndex((arg) => arg === '--approve-for-me' || arg === '--dangerously-bypass-approvals-and-sandbox');
  if (alone >= 0) return alone + 1;
  const reviewer = argv.indexOf('approvals_reviewer=user');
  return reviewer < 0 ? -1 : reviewer + 1;
}

function withCodexPaneControls(argv, controls) {
  if (!controls.length) return argv;
  const at = codexPermissionEnd(argv);
  if (at < 0) return argv;
  return [...argv.slice(0, at), ...controls, ...argv.slice(at)];
}

// A resume names a model or an effort only when the caller did: codex restores the
// thread's own. `--add-dir` widens the folder sandbox of Auto and Ask, and codex keeps
// those folders: a later resume without the flag can still write there.
function codexArgv({ resumeId = '', model = '', effort = '', permission = DEFAULT_CODEX_PERMISSION, search = false, addDirs = [], prompt = '' }) {
  return [
    providerBin('codex'),
    ...(resumeId ? ['resume'] : []),
    ...codexPermissionArgs(permission),
    ...(model ? ['--model', model] : []),
    ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []),
    ...(search ? ['--search'] : []),
    ...addDirs.flatMap((dir) => ['--add-dir', dir]),
    ...(resumeId ? [resumeId] : []),
    ...(prompt ? [prompt] : []),
  ];
}

// GEMINI (Google's Antigravity CLI, 2026-11-23). The binary and home come from the ONE shared resolver
// (providers/gemini-config.js), the same one the plans dropdown, the new-session registry and the model catalog read.
// The transcript can stay hot after exit or go quiet while open. Only the program can say
// whether its conversation is free. Match the status column, never a word in the title.
async function geminiHolder(id) {
  try { return await liveSessiondHolder(id, { tries: 2 }); }
  catch { throw new Error('Harbor could not check for an open Gemini window. Check that Harbor is running, then try again.'); }
}

function checkGeminiOwner(id, bin, account, env) {
  const [file, ...args] = resolveWindowsLaunch([bin, ...geminiAccountArgs(account), 'conversations', 'list', '--limit', '0'], { env });
  nativeAgy(file);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const list = spawnSync(file, args, {
      env: geminiChildEnv(env, { account }), windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024,
    });
    if (!list.error && list.status === 0 && typeof list.stdout === 'string') return assertGeminiIdle(id, list.stdout);
  }
  throw new Error('Harbor could not check whether Gemini is running elsewhere. Check the Gemini sign-in in Setup, then try again.');
}

function assertGeminiIdle(id, listing) {
  if (listing == null) throw new Error('Harbor could not check the Gemini conversation. Try again.');
  for (const line of String(listing || '').split('\n')) {
    const row = line.trim().split(/\s+/);
    if (row[0]?.toLowerCase() === id.toLowerCase() && row[5] === 'active') throw new Error('Gemini is running elsewhere. Close it there, then try again.');
  }
}

function geminiBin() {
  const found = resolveGeminiConfigSync({ configuredBin: runtime().config.providers?.gemini?.bin });
  if (!found) throw new Error('Gemini\'s CLI (agy) was not found: install it, or point HARBOR_AGY_BIN or ~/.harbor/gemini.json at it');
  return found.bin;
}

const GEMINI_CONVERSATION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// --model takes a FAMILY with --effort beside it, or one full slug alone; never a slug plus a different --effort: agy
// answers that with a soft "conflicts with --effort" notice and silently starts its quota-expensive default (Neon High).
function geminiModelFlags(model, effort) {
  const slug = model ? splitGeminiModel(model) : null;
  if (slug && effort && slug.effort !== effort) {
    throw new Error(`--model ${model} already carries the effort ${slug.effort}, which conflicts with --effort ${effort}: pass the family ${slug.family} with --effort, or the slug alone`);
  }
  if (slug) return ['--model', model];
  return [...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
}

// `-i` is agy's initial-prompt-then-interactive flag. `--prompt` is an alias for `--print` (headless, exits after one
// answer), so it must never be used for a pane.
function geminiArgv({ resumeId = '', model = '', effort = '', permission = '', addDirs = [], prompt = '' }) {
  const mode = permission || DEFAULT_GEMINI_PERMISSION;
  if (resumeId && !GEMINI_CONVERSATION_RE.test(resumeId)) throw new Error(`--resume-id ${resumeId} is not a conversation id`);
  return [
    geminiBin(), ...geminiPermissionArgs(mode),
    '--settings', settingsPathFor(process.cwd(), runtime().cacheDir, false, mode),
    ...addDirs.flatMap((dir) => ['--add-dir', dir]),
    ...(resumeId ? ['--conversation', resumeId] : []),
    ...geminiModelFlags(model, effort),
    ...(prompt ? ['-i', prompt] : []),
  ];
}

// `preferences` are the opt-in config.preferences; omitted, every launch keeps
// Harbor's defaults (bypass for claude and codex).
function parseAi(args, { preferences } = {}) {
  let provider = 'claude';
  let model = '';
  let effort = '';
  let resumeId = '';
  let sessionId = '';
  let here = false;
  let configHome = '';
  let prompt = '';
  let permission = '';
  let search = false;
  const addDirs = [];
  let clearDirs = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--here') here = true;
    else if (arg === '--search') search = true;
    else if (arg === '--clear-dirs') clearDirs = true;
    else if (['--provider', '--model', '--effort', '--resume-id', '--session-id', '--home', '--permission', '--add-dir'].includes(arg)) {
      const next = args[i + 1];
      if (!next) throw new Error(`${arg} requires a value`);
      // A value that is itself a flag means the caller left one out. Accepting
      // it sends a bogus model id to the CLI and turns the following word into
      // the session's opening prompt, both silently.
      if (next.startsWith('-')) throw new Error(`${arg} requires a value, got the flag ${next}`);
      const value = args[++i];
      if (arg === '--provider') provider = value;
      if (arg === '--model') model = value;
      if (arg === '--effort') effort = value;
      if (arg === '--resume-id') resumeId = value;
      if (arg === '--session-id') sessionId = value;
      if (arg === '--home') configHome = value;
      if (arg === '--permission') permission = value;
      if (arg === '--add-dir') addDirs.push(value);
    } else if (arg === '-h' || arg === '--help') return { help: true };
    // A trailing positional is the PROMPT the agent starts with, which is how
    // the Orch view kicks off a run (`/orchestrate-research <goal>`). It used to
    // reach the CLI only through an unshipped wrapper that forwarded "$@".
    else if (!arg.startsWith('-') && !prompt) prompt = arg;
    else throw new Error(`unknown option: ${arg} (see --help)`);
  }
  if (!['claude', 'codex', 'cursor', 'gemini'].includes(provider)) throw new Error(`unknown provider: ${provider}`);
  if (provider === 'claude' && resumeId) throw new Error('--resume-id is codex/cursor/gemini only; claude resumes via claude-sessions');
  if (provider !== 'claude' && sessionId) throw new Error('--session-id is claude only');
  if ((permission || addDirs.length) && !['codex', 'gemini'].includes(provider)) throw new Error('--permission and --add-dir are codex and gemini only');
  if (search && provider !== 'codex') throw new Error('--search is codex only');
  if (clearDirs && (provider !== 'gemini' || !resumeId || addDirs.length)) throw new Error('--clear-dirs requires a Gemini resume without --add-dir');
  const relative = addDirs.find((dir) => !path.isAbsolute(dir));
  if (relative) throw new Error(`--add-dir needs a full path, got ${relative}`);
  if (permission && provider === 'codex' && !isCodexPermission(permission)) throw new Error(`unknown --permission ${permission} (auto, ask, read-only, full)`);
  if (permission && provider === 'gemini' && !isGeminiPermission(permission)) throw new Error(`unknown --permission ${permission} (auto, accept-edits, ask, plan, full)`);
  let argv;
  if (provider === 'claude') argv = [claudeBin(), ...claudePermissionArgs(preferences), ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), ...(sessionId ? ['--session-id', sessionId] : [])];
  // A resume that names no --permission is composed again in ai(), once the
  // rollout has said which mode the session ran in.
  else if (provider === 'codex') argv = codexArgv({ resumeId, model, effort, permission: permission || codexDefaultPermission(preferences), search, addDirs, prompt });
  // --trust (2026-09-26): the interactive TUI opens "Workspace Trust Required"
  // in any folder it has not recorded, --force or not, and its first option is
  // "Trust this workspace", so the Enter that ends Harbor's first send would
  // answer the screen and the message would be lost. It is cursor's own flag
  // (present from 2026.08.11 at least) and records the same trust marker the
  // screen writes: the cursor side of preacceptFolderTrust. Resume needs it too:
  // a chat started headless with -f runs WITHOUT recording trust (cursor treats
  // run-everything as permission, not as a trust decision), so its folder can
  // still be untrusted when Harbor reopens that chat interactively.
  // --disable-auto-update (same day): an interactive cursor schedules a
  // background self-update that extracts the next build into versions\ and
  // makes it the one every later launch runs, unreviewed (2026.09.23 appeared
  // with no install session behind it). Harbor's rule, the one --no-daemon
  // enforces for codex, is that no
  // CLI updates itself under a pane. A hidden flag, present from 2026.08.11.
  else if (provider === 'gemini') argv = geminiArgv({ resumeId, model, effort, permission: permission || (resumeId ? '' : geminiDefaultPermission(preferences)), addDirs, prompt });
  else argv = resumeId
    ? [providerBin('cursor'), '--force', '--trust', '--disable-auto-update', '--resume', resumeId]
    : [providerBin('cursor'), '--force', '--trust', '--disable-auto-update', ...(model ? ['--model', model] : [])];
  if (prompt && !['gemini', 'codex'].includes(provider)) argv.push(prompt);
  return { argv, here, configHome, provider, resumeId, sessionId, prompt, model, effort, permission, search, addDirs, clearDirs };
}

async function ai(args) {
  resolveSessionBackend();
  const preferences = harborPreferences();
  const parsed = parseAi(args, { preferences });
  if (parsed.help) {
    process.stdout.write('ai [--home PROFILE|CONFIG_HOME] [--provider claude|codex|cursor|gemini] [--model MODEL] [--effort LEVEL] [--resume-id ID] [--session-id UUID] [--permission auto|ask|read-only|full (codex), auto|accept-edits|ask|plan|full (gemini)] [--search] [--add-dir DIR | --clear-dirs] [--here] [PROMPT]\n');
    return 0;
  }
  const childEnv = { ...process.env };
  let geminiAccount = null;
  // Through the SAME resolver resume uses: a profile id, a config-home path, or
  // the ~/.claude[-id] convention. This line used to pass the flag value RAW,
  // so `ai --home personal` handed the child CLAUDE_CONFIG_DIR=personal, a
  // RELATIVE path, and claude minted a fresh unauthenticated config home at
  // <cwd>/personal (live-caught 2026-08-12: two of them sitting in the harbor
  // repo root). The GUI never hit this because buildNewArgv passes the
  // profile's absolute configHome; only a bare CLI invocation did.
  if (parsed.configHome) {
    if (parsed.provider === 'cursor') throw new Error('--home is not supported for cursor; cursor-agent exposes no verified home selector');
    const selected = resolveProfileHome(parsed.configHome, parsed.provider);
    if (!selected?.configHome) {
      throw new Error(`--home ${parsed.configHome} names neither a ${parsed.provider} profile nor a config home`);
    }
    if (parsed.provider === 'claude') childEnv.CLAUDE_CONFIG_DIR = selected.configHome;
    // A resume under a named plan moves the conversation on purpose; see sessiondChildEnv.
    if (parsed.provider === 'claude' && parsed.resumeId) childEnv.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG = '1';
    if (parsed.provider === 'codex') childEnv.CODEX_HOME = selected.configHome;
    if (parsed.provider === 'gemini') geminiAccount = geminiAccountRoot(selected.configHome);
  }
  // Another Google account runs on its own folder and sign-in; without --home, or with the user's own folder, agy runs
  // on the sign-in this Windows user has (gemini-config.js).
  if (parsed.provider === 'gemini') {
    // A resume comes back in the permission mode the session was in (gemini-launch.js keeps it).
    parsed.permission ||= (parsed.resumeId && lastGeminiPermission(parsed.resumeId)) || geminiDefaultPermission(preferences);
    // The folders it was given come back too. A mode that has no use for them (plan, full) leaves them written down.
    parsed.keptDirs = parsed.addDirs.length || parsed.clearDirs || !parsed.resumeId ? parsed.addDirs : lastGeminiDirs(parsed.resumeId);
    parsed.addDirs = GEMINI_PERMISSIONS.find(mode => mode.id === parsed.permission)?.writesFolder ? parsed.keptDirs : [];
    parsed.argv = geminiArgv(parsed);
    setGeminiAccount(childEnv, geminiAccount);
    parsed.argv.splice(1, 0, ...geminiAccountArgs(geminiAccount));
  }
  // A cursor pane or resume carries a stored API key: cursor-agent DELETES an
  // API-key sign-in on any run that does not pass the key (2026-10-13).
  if (parsed.provider === 'cursor') Object.assign(childEnv, cursorAuthEnv(childEnv));
  if (parsed.provider === 'claude') withPreferredPromptSuggestions(childEnv, preferences);
  const geminiRoot = parsed.provider === 'gemini' ? (geminiAccount || childEnv.USERPROFILE || os.homedir()) : null;
  // A Gemini resume reopens the conversation on the model it last answered with, as Codex's does (agy's own default
  // is the quota-expensive one). Named flags win; nothing readable means no --model, said by omission.
  if (parsed.provider === 'gemini' && parsed.resumeId && !parsed.model) {
    const recovered = lastGeminiModel(geminiStateDir(geminiRoot), parsed.resumeId, { modelsFile: path.join(runtime().cacheDir, 'gemini-models.json') });
    if (recovered) {
      const at = parsed.argv.indexOf('--conversation');
      // Another effort was picked for it: the same family, beside the --effort that is there.
      parsed.argv.splice(at + 2, 0, '--model', parsed.effort ? splitGeminiModel(recovered)?.family || recovered : recovered);
    }
  }
  // Never in a workspace-pool slot, new or resumed: the slot belongs to a lane (docs/claude/lanes.md).
  const slotRefusal = poolSlotRefusal({
    provider: parsed.provider,
    session: parsed.resumeId || null,
    configHome: parsed.provider === 'claude' ? (childEnv.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'))
      : parsed.provider === 'codex' ? (childEnv.CODEX_HOME || path.join(os.homedir(), '.codex'))
        : geminiRoot,
    cwd: process.cwd(),
  });
  if (slotRefusal) throw new Error(slotRefusal);
  // A dry run asks no daemon. Asked before the rollout is read, so a session
  // that is already open is refused for that reason.
  const dryRun = process.env.HARBOR_AI_DRY_RUN === '1';
  if (parsed.resumeId && !dryRun) {
    const holder = parsed.provider === 'gemini' ? await geminiHolder(parsed.resumeId)
      : await liveSessiondHolder(parsed.resumeId, { tries: 1 }).catch(() => null);
    if (holder) throw new Error(alreadyLiveRefusal(parsed.resumeId, holder));
  }
  // Against the home the child will read (the profile's, else an inherited
  // CODEX_HOME, else ~/.codex: the same order codex-model-catalog.js reads).
  if (parsed.provider === 'codex') {
    const codexHome = childEnv.CODEX_HOME || path.join(os.homedir(), '.codex');
    // A resume comes back in the permission mode the session last ran in; a
    // rollout that cannot be found or read refuses it (codex-resume-settings.js).
    if (parsed.resumeId && !parsed.permission) {
      parsed.permission = await readCodexResumePermission(parsed.resumeId, codexHome) || '';
      if (parsed.permission) parsed.argv = codexArgv(parsed);
    }
    parsed.argv = withCodexPaneControls(parsed.argv, [
      ...codexFolderSandboxArgs({ permission: parsed.permission || codexDefaultPermission(preferences), codexHome }),
      ...codexPaneControls({ version: codexCliVersion(parsed.argv[0], childEnv), codexHome }),
    ]);
  }
  const geminiOwn = parsed.provider === 'gemini' ? ownToolPermission(geminiStateDir(geminiRoot)) : null;
  if (parsed.provider === 'gemini') {
    // The pin is installed under its exact version. For an unversioned install ask the binary itself.
    const bin = parsed.argv[0];
    const folder = path.basename(path.dirname(bin));
    let version = /^\d+\.\d+\.\d+$/.test(folder) ? parseSemver(folder) : null;
    if (!version && !dryRun) {
      const [file, ...args] = resolveWindowsLaunch([bin, '--version'], { env: childEnv });
      const result = spawnSync(nativeAgy(file), args, { env: geminiChildEnv(childEnv, { account: geminiAccount }), windowsHide: true, encoding: 'utf8', timeout: 120000 });
      version = result.status === 0 && parseSemver(result.stdout);
      if (!version) throw new Error('Could not verify the Gemini CLI version before launch');
    }
    if (semverAtLeast(version, [1, 6, 0])) {
      parsed.argv[parsed.argv.indexOf('--settings') + 1] = settingsPathFor(process.cwd(), runtime().cacheDir, true, parsed.permission, geminiOwn);
      parsed.argv.splice(1, 0, '--no-server');
    } else if (parsed.permission !== DEFAULT_GEMINI_PERMISSION) {
      throw new Error('This Gemini CLI is too old to choose permissions with (1.6 or newer is needed)');
    }
  }
  if (dryRun) {
    process.stdout.write(`${commandString(parsed.argv)}\n`);
    return 0;
  }
  function prepareGemini() {
    if (parsed.resumeId && parsed.argv[1] === '--no-server') checkGeminiOwner(parsed.resumeId, parsed.argv[0], geminiAccount, childEnv);
    // After the dry-run exit on purpose: a dry run writes nothing. The tee reads agy's environment, which is the
    // child's, so the context dir travels in it (the same HARBOR_CONTEXT_DIR switch the Claude tee honours).
    const contextDir = contextDirFromEnv(process.env);
    prepareGeminiLaunch({ cwd: process.cwd(), cacheDir: runtime().cacheDir, contextDir, standalone: parsed.argv[1] === '--no-server', permission: parsed.permission, own: geminiOwn });
    Object.assign(childEnv, geminiChildEnv({}, { account: geminiAccount }), { HARBOR_CONTEXT_DIR: contextDir, HARBOR_LAUNCH_MS: String(Date.now()), HARBOR_GEMINI_LAUNCH_ID: randomUUID(), HARBOR_GEMINI_PERMISSION: parsed.permission });
  }
  // A session started without an id gets one here, before the binary is resolved
  // to a path the daemon might not know as claude.
  if (parsed.provider === 'claude' && !parsed.sessionId && !parsed.here) {
    parsed.sessionId = randomUUID();
    parsed.argv.splice(parsed.prompt ? -1 : parsed.argv.length, 0, '--session-id', parsed.sessionId);
  }
  // Against the home the CHILD will read, which is the one just decided above.
  if (parsed.provider === 'claude') preacceptFolderTrust(childEnv.CLAUDE_CONFIG_DIR || null, process.cwd());
  if (parsed.provider === 'claude' && !parsed.here) {
    require('../app/src/main/claude-line/launch.cjs').prepareClaudeLine({
      argv: parsed.argv, child: childEnv, preferences,
    });
  }
  const launchArgv = resolveWindowsLaunch(parsed.argv, { env: childEnv });
  function rememberLaunch() {
    if (parsed.provider === 'gemini' && parsed.resumeId) keepLaunchedPermission(parsed.resumeId, parsed.permission, { addDirs: parsed.keptDirs,
      contextDir: childEnv.HARBOR_CONTEXT_DIR, launchMs: Number(childEnv.HARBOR_LAUNCH_MS), launchId: childEnv.HARBOR_GEMINI_LAUNCH_ID,
    });
  }
  if (parsed.provider === 'gemini') nativeAgy(launchArgv[0]);
  function runHere() {
    const env = parsed.provider === 'cursor' ? withoutGitBash(childEnv) : childEnv;
    const result = spawnSync(launchArgv[0], launchArgv.slice(1), { stdio: 'inherit', env, cwd: process.cwd(), windowsHide: true });
    if (result.status === 0) rememberLaunch();
    return result.status ?? 1;
  }
  const gemini = parsed.provider === 'gemini';
  if (parsed.here && !gemini) return runHere();
  const spawned = await whileStarting(parsed.resumeId, async () => {
    const holder = gemini ? await geminiHolder(parsed.resumeId) : await liveSessiondHolder(parsed.resumeId);
    if (holder) throw new Error(alreadyLiveRefusal(parsed.resumeId, holder));
    if (gemini) prepareGemini();
    if (parsed.here) return runHere();
    const started = await spawnSessiond({
      argv: launchArgv,
      cwd: process.cwd(),
      env: childEnv,
      agent: parsed.provider,
      agentSession: parsed.sessionId || parsed.resumeId || null,
    });
    rememberLaunch();
    return started;
  }, gemini);
  if (parsed.here) return spawned;
  process.stdout.write(`started ${parsed.provider} in sessiond session ${spawned.id}\n`);
  return 0;
}

function historyIndex() {
  const state = runtime();
  return createHistoryIndex({
    home: state.home,
    projectsDir: state.projectsDir,
    cacheDir: state.cacheDir,
    profiles: Array.isArray(state.config.profiles) ? state.config.profiles : undefined,
  });
}

function index(args, options = {}) {
  try {
    const stdout = historyIndex().run(args, { ...process.env, ...(options.env || {}) });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    return { status: 1, stdout: '', stderr: `${error.message}\n` };
  }
}

// The legacy per-account flags lived here until 2026-08-07, and the argument for
// keeping them (checked 2026-08-06, nearly removed) was real at the time: they
// were how the unshipped wrapper chose which config file to write folder trust
// into, so dropping them meant the trust prompt came back. That argument dies
// with the wrapper. Harbor writes the trust marker itself now, against the home
// the child is actually pointed at, so an account is a config home and nothing
// on the command line has to encode WHICH account by name.
//
// That is also what removes the last functional reason a profile id had to be
// one of three specific words, one of which was a person's first name.
// `recorded` is the model and effort the session was last running, so it keeps
// them (claude-resume-model.js).
function resumeArgv(id, prompt = null, preferences = undefined, leftInMode = null, recorded = undefined) {
  const kept = normalizePreferences(preferences).resumeKeepsMode ? resumeModeArgs(leftInMode) : null;
  const argv = [claudeBin(), ...(kept || claudePermissionArgs(preferences)), ...modelEffortArgs(recorded), '--resume', id];
  if (prompt != null) argv.push(String(prompt));
  return argv;
}

// The inverse of the wizard's `homeId`: `personal` is the bare `~/.claude`, and
// any other id is `~/.claude-<id>`. Deriving it means an id the user's config has
// never heard of still resolves to a real directory instead of to nothing.
//
// An id arrives here as a bare word off the command line and is about to become
// a DIRECTORY NAME, so anything that is not a plain token is refused rather than
// joined: `path.join(homedir, '.claude-' + '../..')` escapes the home directory
// entirely. Gate-caught by "opaque profile ids never participate in path
// construction" the first time this function existed.
const SAFE_PROFILE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

function conventionalConfigHome(id) {
  if (!id || !SAFE_PROFILE_ID.test(id)) return null;
  return path.join(os.homedir(), id === 'personal' ? '.claude' : `.claude-${id}`);
}

// The configured default, for the case where a session's own home is unknown.
// This used to be the literal string 'team', which is the author's default
// account and a directory nobody else has: a stranger resuming a session the
// index could not attribute got CLAUDE_CONFIG_DIR pointed at a `~/.claude-team`
// that does not exist.
function defaultProfileId() {
  const profiles = runtime().config.profiles || [];
  const preferred = profiles.find((item) => item?.isDefault) || profiles[0];
  return preferred?.id || 'personal';
}

function resolveProfileHome(value, provider = 'claude') {
  if (value === 'auto') return null;
  const profiles = runtime().config.profiles || [];
  const profile = profiles.find((item) => (
    (item.provider || 'claude') === provider
    && (item.id === value || item.configHome === value)
  ));
  if (profile) return { id: profile.id, configHome: profile.configHome };
  // A filesystem path names the home directly; a bare word is an id.
  if (path.isAbsolute(value) || value.includes('/') || value.includes('\\') || value.startsWith('~')) {
    return { id: 'personal', configHome: value };
  }
  if (provider !== 'claude') return null;
  return { id: value, configHome: conventionalConfigHome(value) };
}

function requireValue(args, indexAt) {
  const value = args[indexAt + 1];
  if (!value || value.startsWith('-')) throw new Error(`${args[indexAt]} requires a value (see --help)`);
  return value;
}

async function claudeSessions(args) {
  resolveSessionBackend();
  const emit = [];
  let resumeId = '';
  let home = 'auto';
  let here = false;
  let liveOk = false;
  let prompt = null;
  let tsv = false;
  let flat = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '-p' || arg === '--project' || arg === '-s' || arg === '--since') {
      emit.push(arg === '-p' ? '--project' : arg === '-s' ? '--since' : arg, requireValue(args, i));
      i += 1; flat = true;
    } else if (arg === '--today') { emit.push('--since', 'today'); flat = true; }
    else if (arg === '--all') emit.push(arg);
    else if (arg === '--flat') flat = true;
    else if (arg === '--tsv') tsv = true;
    else if (arg === '--resume-id') { resumeId = requireValue(args, i); i += 1; }
    else if (arg === '--home') { home = requireValue(args, i); i += 1; }
    else if (arg === '--here') here = true;
    else if (arg === '--live-ok') liveOk = true;
    else if (arg === '--prompt') {
      if (args[i + 1] == null) throw new Error('--prompt requires a value (see --help)');
      prompt = args[i + 1]; i += 1;
    }
    else if (arg === '-h' || arg === '--help') {
      process.stdout.write('claude-sessions [--flat] [-p PROJECT] [-s SINCE] [--today] [--all] [--tsv] [--resume-id ID [--home PROFILE|CONFIG_HOME] [--prompt TEXT] [--here]]\n');
      return 0;
    } else throw new Error(`unknown option: ${arg} (see --help)`);
  }
  if (resumeId) {
    // Before anything is looked up: without its settings Harbor would search the default folders.
    const preferences = harborPreferences();
    const metadata = index(['meta', resumeId]);
    if (metadata.status !== 0) throw new Error(`session ${resumeId} not found in index`);
    const meta = JSON.parse(metadata.stdout);
    const selected = resolveProfileHome(home === 'auto' ? (meta.home || defaultProfileId()) : home);
    home = selected.id;
    const resumeEnv = withPreferredPromptSuggestions({ ...process.env }, preferences);
    if (selected.configHome) resumeEnv.CLAUDE_CONFIG_DIR = selected.configHome;
    // Claude 2.1.339 on asks before a conversation goes on under another account. The plan is chosen in Harbor
    // (the Plan menu), and one moved there wakes later with `auto`, so no resume of ours stops at that question.
    resumeEnv.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG = '1';
    if (!meta.cwd || !fs.existsSync(meta.cwd) || !fs.statSync(meta.cwd).isDirectory()) {
      throw new Error(`project directory is gone or unknown for ${resumeId}`);
    }
    // A workspace-pool slot is a reused checkout its lane's launcher owns (docs/claude/lanes.md).
    const slotRefusal = poolSlotRefusal({ provider: 'claude', configHome: selected.configHome || path.join(os.homedir(), '.claude'), session: resumeId, cwd: meta.cwd });
    if (slotRefusal) throw new Error(slotRefusal);
    preacceptFolderTrust(resumeEnv.CLAUDE_CONFIG_DIR || null, meta.cwd);
    if (!meta.path || !fs.existsSync(meta.path)) throw new Error(`transcript no longer exists (pruned?): ${meta.path || ''}`);
    const holder = await liveSessiondHolder(resumeId, { tries: 1 }).catch(() => null);
    if (holder) throw new Error(alreadyLiveRefusal(resumeId, holder));
    const age =Math.floor(Date.now() / 1000 - fs.statSync(meta.path).mtimeMs / 1000);
    if (!liveOk && age < 90) throw new Error(`session ${resumeId} looks LIVE right now (its transcript was written ${age}s ago). Resuming would attach a second Claude to the same conversation file. Close the original first, or re-run with --live-ok if you are sure.`);
    // The same Windows resolution a launch gets: a bare `claude` is npm's
    // claude.cmd, which sessiond's CreateProcess cannot start. A full path (what
    // the wizard saves) passes through untouched.
    const recorded = recordedModelAndEffort(meta.path);
    recorded.model = await modelForPlan(selected.configHome, homeModelVariant(selected.configHome, recorded.model));
    const leftInMode = preferences.resumeKeepsMode ? await lastPermissionMode(meta.path) : null;
    const command = resumeArgv(resumeId, prompt, preferences, leftInMode, recorded);
    if (!here) require('../app/src/main/claude-line/launch.cjs').prepareClaudeLine({
      argv: command, child: resumeEnv, preferences,
    });
    const argv = resolveWindowsLaunch(command, { env: resumeEnv });
    if (here) {
      const result = spawnSync(argv[0], argv.slice(1), { cwd: meta.cwd, env: resumeEnv, stdio: 'inherit', windowsHide: true });
      return result.status ?? 1;
    }
    const spawned = await whileStarting(resumeId, async () => {
      const opened = await liveSessiondHolder(resumeId);
      if (opened) throw new Error(alreadyLiveRefusal(resumeId, opened));
      return spawnSessiond({
        argv,
        cwd: meta.cwd,
        env: resumeEnv,
        agent: 'claude',
        agentSession: resumeId,
      });
    });
    process.stdout.write(`resumed (${home}) in sessiond session ${spawned.id}\n`);
    return 0;
  }
  const mode = !flat && !tsv ? 'tree' : 'emit';
  const rows = index([mode, ...emit]);
  if (rows.status !== 0) throw new Error(rows.stderr.trim() || 'index failed');
  if (tsv) { process.stdout.write(rows.stdout); return 0; }
  if (!rows.stdout.trim()) throw new Error('no sessions matched');
  // fzf is itself cross-platform. The picker remains a presentation layer;
  // all indexing and resume behavior stays in this command.
  const picked = run('fzf', [
    '--delimiter', '\t', '--with-nth', mode === 'tree' ? '2' : '2,3,4',
    '--height=90%', '--reverse', '--info=inline',
  ], { input: rows.stdout });
  if (picked.status !== 0 || !picked.stdout.trim()) return 0;
  const first = picked.stdout.trim().split('\t')[0];
  if (mode === 'tree' && first.startsWith('N:')) return ai.call(null, []);
  const id = first.startsWith('S:') ? first.slice(2) : first;
  return claudeSessions(['--resume-id', id]);
}

module.exports = {
  ROOT, ai, parseAi, assertGeminiIdle, claudeSessions, claudeBin, providerBin, claudeConfigFile, cleanDaemonEnv, commandString,
  preacceptFolderTrust, runtime, resolveUnitPolicy,
  trustKeysFor, harborPreferences, resumeArgv, withPreferredPromptSuggestions,
  resolveSessionBackend, sessiondChildEnv, withoutGitBash, spawnSessiond,
  resolveWindowsLaunch, codexCliVersion, codexMigrationAcks, codexFolderSandboxArgs, codexPaneControls, withCodexPaneControls,
};
