'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { legacyConfig } = require('../config/migrate.js');
const { scriptExecArgs } = require('../script-exec.js');
const { isCodexPermission } = require('../../shared/codex-permission.cjs');
const { isGeminiPermission } = require('../../shared/gemini-permission.cjs');

const CLAUDE_SESSIONS = path.resolve(__dirname, '../../../../bin/claude-sessions');
const AI_BIN = path.resolve(__dirname, '../../../../bin/ai');

function resolveProviderProfile(profiles, id, provider = 'claude') {
  const matching = profiles.filter((profile) => (profile.provider || 'claude') === provider);
  return matching.find((profile) => profile.id === id)
    || matching.find((profile) => profile.isDefault)
    || matching[0]
    || null;
}

// WHAT THE bin/ SCRIPTS ACTUALLY PARSE TODAY, which is not what an earlier
// version of this file assumed. Live-caught 2026-07-28 when new sessions and
// resumes both stopped working: the profile id, not its configHome, is what
// `bin/claude-sessions --home` takes, and emitting a path there broke every
// resume. `resolveProfileHome` in bin/harbor-bin.cjs now accepts either, but the
// id remains the wire form because it is also what the index records per
// session, and one representation is better than two that can disagree.
//
// A RESUME THAT DOES NOT KNOW THE PLAN NAMES NONE (2026-11-15). This used to
// run through a resolveProfile whose fallback was the DEFAULT profile, so a
// caller that simply did not say (the phone's composer never sends the plan)
// got an explicit `--home personal`, which outranks claude-sessions' own
// `--home auto` lookup of the session's recorded home. Vox slept on another
// plan, was woken from the phone at 16:56Z, and ran on the personal plan for
// five hours while the badge said S. Only a claude profile named by id or by
// configHome travels now; anything else emits no flag, and claude-sessions
// resumes the session on the home the index recorded for it (the default only
// when the index has none either).
function resolveResumeHome(detectedHome, profiles = legacyConfig().profiles) {
  if (!detectedHome) return null;
  const profile = profiles.find((item) => (
    (item.provider || 'claude') === 'claude'
    && (item.id === detectedHome || item.configHome === detectedHome)
  ));
  return profile?.id || null;
}

// This used to hold an allowlist of four literal names, because bin/claude-sessions
// once rejected any --home outside it and an unknown id aborted the whole resume.
// That stopped being true when `resolveProfileHome` learned to take a profile id,
// a configHome path, or a bare id it derives a home from, so the allowlist had
// quietly become a filter that dropped `--home` for exactly the people it was
// meant to protect: anyone whose profile is not called one of three specific
// things resumed on the DEFAULT account instead, silently.
//
// What the allowlist was ALSO doing, by accident, is the reason this is a shape
// test and not a longer list: bin/ derives a directory name from a bare id, so an
// id is untrusted input on the wire. Only a plain token may travel. Anything else
// (a path fragment, a traversal, whitespace) emits no flag at all, exactly as
// before, and the resume falls back to the session's own detected home.
const SAFE_PROFILE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

function buildResumeArgv({ id, detectedHome, profiles = legacyConfig().profiles, liveOk = false, resumePrompt = null }) {
  const home = resolveResumeHome(detectedHome, profiles);
  const argv = ['--resume-id', String(id)];
  if (home && SAFE_PROFILE_ID.test(home)) argv.push('--home', home);
  if (liveOk) argv.push('--live-ok');
  if (resumePrompt != null) argv.push('--prompt', String(resumePrompt));
  return argv;
}

// The launch choices codex and gemini have, as bin/ai takes them. A mode is named only
// when one was picked: without it a launch gets the default (which Preferences can
// change) and a resume the mode the session last ran in.
function choiceArgs(provider, { permission = null, search = false, addDirs = [] } = {}) {
  if (!['codex', 'gemini'].includes(provider)) return [];
  if (permission && !(provider === 'codex' ? isCodexPermission : isGeminiPermission)(permission)) throw new Error(`unknown ${provider === 'codex' ? 'Codex' : 'Gemini'} permission mode: ${permission}`);
  return [
    ...(permission ? ['--permission', permission] : []),
    ...(search === true && provider === 'codex' ? ['--search'] : []),
    ...(Array.isArray(addDirs) ? addDirs : []).filter((dir) => typeof dir === 'string' && path.isAbsolute(dir)).flatMap((dir) => ['--add-dir', dir]),
  ];
}

// Codex/cursor/gemini resume rides bin/ai;
// claude resume stays on bin/claude-sessions (live-guard, config homes).
// `overrides` is what the config popover changed on a closed codex or gemini session.
function buildProviderResumeArgv({ provider, id, detectedHome = null, profiles = legacyConfig().profiles, overrides = null }) {
  const argv = ['--provider', String(provider), '--resume-id', String(id)];
  // A Gemini home is the folder of one Google account (gemini-config.js). No home, no flag: the session resumes on the
  // sign-in this user has, which is where a default Gemini pane ran.
  if ((provider === 'codex' || provider === 'gemini') && detectedHome) {
    const profile = profiles.find((item) => (
      item.provider === provider
      && (item.id === detectedHome || item.configHome === detectedHome)
    ));
    const home = profile?.configHome || (path.isAbsolute(detectedHome) ? detectedHome : null);
    if (home) argv.push('--home', home);
  }
  if ((provider === 'codex' || provider === 'gemini') && overrides) {
    if (overrides.model) argv.push('--model', String(overrides.model));
    if (overrides.effort) argv.push('--effort', String(overrides.effort));
    const addDirs = provider === 'gemini' ? overrides.addDirs : undefined;
    argv.push(...choiceArgs(provider, { permission: overrides.permission, addDirs }));
    if (Array.isArray(addDirs) && !addDirs.length) argv.push('--clear-dirs');
  }
  return argv;
}

// AN ACCOUNT IS A CONFIG HOME, and that is now the only way it travels.
//
// `--home <configHome>` is set on the child as CLAUDE_CONFIG_DIR and works for
// ANY profile id, which is what matters for somebody with their own account
// names. Alongside it there used to be a per-account FLAG, one literal flag per
// account, which looked redundant and was not, because the unshipped launcher chose which
// config file to write folder trust into from that flag rather than from the
// environment. Harbor writes the trust marker itself now (bin/harbor-bin.cjs
// `preacceptFolderTrust`), against the home the child is actually pointed at, so
// the flags express nothing the path does not and are gone. A profile id no
// longer has to be one of three specific words.
function buildNewArgv({ account, profiles = legacyConfig().profiles, provider = 'claude', model = null, effort = 'default', sessionId = null, prompt = null, permission = null, search = false, addDirs = [] }) {
  const profile = resolveProviderProfile(profiles, account, provider);
  const argv = [];
  // Cursor's home locates history; its CLI has no verified home selector.
  if (provider !== 'cursor' && profile?.configHome) argv.push('--home', profile.configHome);
  if (provider && provider !== 'claude') argv.push('--provider', provider);
  // 'default' means the provider's own default: no flag, exactly like a bare
  // launch (claude keeps the account's configured model; cursor-agent has no
  // model named "default" to pass).
  if (model && model !== 'default') argv.push('--model', model);
  // Effort is applied AT LAUNCH for every provider: bin/ai forwards it to the
  // claude CLI's own --effort flag and to codex's model_reasoning_effort. It
  // used to be typed in as "/effort <level>" once the composer settled, which
  // is what made a new session pause 5-10s and then eat whatever Pat had
  // started typing (2026-07-27).
  if (effort && effort !== 'default') argv.push('--effort', effort);
  if (provider === 'claude' && sessionId) argv.push('--session-id', sessionId);
  argv.push(...choiceArgs(provider, { permission, search, addDirs }));
  if (prompt != null && String(prompt)) argv.push(String(prompt));
  return argv;
}

function createLaunchActions(options = {}) {
  const execFile = options.execFile;
  if (typeof execFile !== 'function') {
    throw new TypeError('createLaunchActions requires an injectable execFile function');
  }

  const resumesInFlight = new Map();
  const profiles = options.profiles || legacyConfig().profiles;
  const rememberProviderIdentity = options.rememberProviderIdentity || null;

  // bin/claude-sessions refuses to resume a session whose transcript was
  // written in the last 90 seconds, reasoning that a hot transcript means a
  // live writer. For a human at the fzf picker that is a fair proxy. Inside
  // Harbor it is the WRONG SIGNAL, and it fails hardest in the exact case that
  // matters most, because a claude WRITES ITS TRANSCRIPT ON THE WAY OUT (an
  // away_summary and a last-prompt marker): a fleet of sessions killed
  // together, which is what a daemon recovery or an oomd kill of the
  // daemon's cgroup does, all look LIVE for 90 seconds precisely BECAUSE they
  // just died. The guard reads the death rattle as a heartbeat and every Enter
  // refuses. Live-caught 2026-08-03: the daemon restarted at 20:14:13.665Z,
  // Harbor's send found its pane gone 78ms later, and two sessions then
  // refused four times over four minutes with typed messages stranded in their
  // composers, an error that kept coming back.
  //
  // Harbor can answer the real question instead of the proxy one: the
  // statusline tee names the owning pid, /proc says whether it still lives,
  // and a scan says whether anything else holds the id. That is the SAME
  // ladder adopt-on-send must satisfy before it may kill (actions/takeover.js
  // createSessionOwnerProbe), so there is one liveness decision here, not two
  // that can disagree. When it PROVES no live writer, the mtime heuristic is
  // simply wrong and must not outrank the proof; when it proves nothing, the
  // guard stands exactly as it did before. Unwired (tests, harnesses) it
  // proves nothing, so argv is byte-identical to the old behaviour.
  // Ambiguity is NEVER an authorization, and it must never be worse than the
  // old behaviour either: the probe throws on everything it cannot settle (no
  // tee, an unreadable start time, another live process holding the id), and
  // every one of those means "do not claim to know", not "abort the resume".
  // Owned here rather than at each wiring site, so a fourth composition root
  // cannot forget it and turn an unproven session into a failed send.
  const probeUnowned = options.isSessionUnowned || (async () => false);
  const isSessionUnowned = async (id) => {
    try { return Boolean(await probeUnowned(id)); }
    catch { return false; }
  };

  // The pane a launch started, as bin/ai and bin/claude-sessions report it, or
  // null for one that started none (or an older script). Two launches in one
  // project look alike from outside; this is what tells them apart.
  const startedPane = (stdout) => /\bin sessiond session (\S+)\s*$/.exec(String(stdout || ''))?.[1] ?? null;

  async function resumeSession({ id, detectedHome, liveOk = false, resumePrompt = null }) {
    if (!id) throw new TypeError('resumeSession requires id');
    // Single-flight per session id: a double click must never spawn two
    // claude-go --resume processes for one transcript (two-writer corruption).
    // The whole body lives inside the promise registered below, ownership
    // probe included: awaiting anything BEFORE the map is populated reopens
    // the very race this guard exists to close.
    if (resumesInFlight.has(id)) return resumesInFlight.get(id);
    const run = (async () => {
      // liveOk from the caller means ownership is already settled (adopt-on-send
      // has just verified and killed the owner). Otherwise prove it here.
      const proven = liveOk || await isSessionUnowned(id);
      if (options.isReadOnly?.(id)) throw new Error('Delegated agents are read-only.');
      const argv = buildResumeArgv({ id, detectedHome, profiles, liveOk: proven, resumePrompt });
      const paneId = await new Promise((resolve, reject) => {
        const resume = scriptExecArgs(CLAUDE_SESSIONS, argv);
        execFile(...resume.execArgs, (error, stdout, stderr) => {
          if (error) {
            const detail = String(stderr || '').trim().split('\n').pop() || error.message;
            const err = new Error(detail);
            err.cause = error;
            reject(err);
          } else resolve(startedPane(stdout));
        });
      });
      return { argv, command: CLAUDE_SESSIONS, paneId };
    })().finally(() => {
      // Hold the guard briefly past completion; the pane needs a moment to
      // register before a re-click could pass guard_live again.
      setTimeout(() => resumesInFlight.delete(id), 5000).unref?.();
    });
    resumesInFlight.set(id, run);
    return run;
  }

  // Same single-flight map as claude resumes: one id, one resume process.
  async function resumeProviderSession({ provider, cwd, id, profileId = null, configHome = null, overrides = null }) {
    if (!provider || provider === 'claude') throw new TypeError('resumeProviderSession is codex/cursor/gemini only');
    if (!cwd) throw new TypeError(`resuming a ${provider} session requires its working folder`);
    if (!id) throw new TypeError('resumeProviderSession requires id');
    if (options.isReadOnly?.(id)) throw new Error('Delegated agents are read-only.');
    // A deleted project dir makes execFile throw a misleading binary ENOENT
    // (live-caught 2026-07-24: a cursor session whose repo was since removed).
    if (!require('node:fs').existsSync(cwd)) {
      throw new Error(`cannot resume this ${provider} session: its working folder ${cwd} no longer exists`);
    }
    if (resumesInFlight.has(id)) {
      // The one already under way does not carry these choices.
      if (overrides) throw new Error('That session is already being reopened. Try again once it is open.');
      return resumesInFlight.get(id);
    }
    const detectedHome = configHome || profileId;
    const argv = buildProviderResumeArgv({ provider, id, detectedHome, profiles, overrides });
    const env = { ...process.env };
    // The whole answer is what a second caller joins, not only the pane's name.
    const run = new Promise((resolve, reject) => {
      const launch = scriptExecArgs(AI_BIN, argv, { cwd, env });
      execFile(launch.command, launch.args, launch.options, (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || '').trim().split('\n').pop() || error.message;
          const err = new Error(detail);
          err.cause = error;
          reject(err);
        } else resolve(startedPane(stdout));
      });
    }).then(async (paneId) => {
      if (rememberProviderIdentity) await rememberProviderIdentity({ id, provider, cwd, profileId, configHome });
      return { argv, command: AI_BIN, cwd, paneId };
    }).finally(() => {
      setTimeout(() => resumesInFlight.delete(id), 5000).unref?.();
    });
    resumesInFlight.set(id, run);
    return run;
  }

  // Keyed by the whole request (2026-11-09 review): one shared slot answered ANY
  // launch made within 3 s of another with the first one's result, so a Codex
  // start followed quickly by a Fable start in another folder never launched the
  // second. Only a repeat of the same request is a double click.
  const newSessionInFlight = new Map();

  async function newSession({ account, cwd, provider, model, effort, prompt, permission = null, search = false, addDirs = [], separate = false }) {
    if (!cwd) throw new TypeError('newSession requires cwd');
    const resolvedProvider = provider || 'claude';
    // `separate`: another program asked (control-intent.js). Its opening text would
    // otherwise go into a session the person started in the same three seconds.
    const requestKey = separate ? randomUUID() : JSON.stringify([account ?? null, cwd, resolvedProvider, model ?? null, effort ?? null, prompt ?? null, permission ?? null, search === true, addDirs ?? []]);
    // Double-clicked "+" must not spawn two sessions.
    if (newSessionInFlight.has(requestKey)) return newSessionInFlight.get(requestKey);
    const sessionId = resolvedProvider === 'claude' ? randomUUID() : null;
    const argv = buildNewArgv({ account, profiles, provider: resolvedProvider, model, effort, sessionId, prompt, permission, search, addDirs });
    const env = { ...process.env };
    const inFlight = new Promise((resolve, reject) => {
      const launch = scriptExecArgs(AI_BIN, argv, { cwd, env });
      execFile(launch.command, launch.args, launch.options, (error, stdout) => {
        setTimeout(() => { if (newSessionInFlight.get(requestKey) === inFlight) newSessionInFlight.delete(requestKey); }, 3000).unref?.();
        if (error) reject(error);
        else resolve({ argv, command: AI_BIN, cwd, sessionId, paneId: startedPane(stdout) });
      });
    });
    newSessionInFlight.set(requestKey, inFlight);
    return inFlight;
  }

  return {
    CLAUDE_SESSIONS,
    AI_BIN,
    buildResumeArgv,
    resolveResumeHome,
    resumeSession,
    resumeProviderSession,
    newSession,
  };
}

module.exports = {
  CLAUDE_SESSIONS,
  AI_BIN,
  buildResumeArgv,
  buildProviderResumeArgv,
  buildNewArgv,
  resolveProviderProfile,
  resolveResumeHome,
  createLaunchActions,
};
