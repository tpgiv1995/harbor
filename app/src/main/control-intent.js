'use strict';

// OFF UNLESS THE CONFIG SAYS OTHERWISE. `control.enabled` in config.json lets a
// program open sessions, `control.allowTyping` also lets it type into open ones.
//
// Control intents: a local process run by the same user asks the running
// Harbor, through the single-instance channel (lifecycle.js
// parseSecondInstanceArgs), to
//
//   --new-session --home=<id> --cwd=<abs> [--model=] [--effort=] [--prompt-file=<abs>] [--expires-at=<ms>] [--intent-id=]
//       open a Claude pane the way the "+" button does, optionally with an
//       opening prompt typed in as a real first message, or
//   --send --session=<claude session uuid> --text-file=<abs> [--expires-at=<ms>] [--intent-id=]
//       type text into the live pane that holds that session.
//
// TEXT NEVER TRAVELS ON ARGV. A prompt or message is a file the caller wrote
// into CONTROL_DIR (owner-only), read once and unlinked, so it is never in
// `ps` and never in sessiond's persisted argv. The launched claude gets the
// prompt through launchNewSession's `command` route (waitForClaudeReady ->
// sessionSend.send), not as a positional.
//
// STRICT, NEVER A FALLBACK. The chord path maps an unknown --home to the
// default profile (index.js configuredProfileId); here an unknown or
// non-Claude profile is refused, as is a missing folder or an unknown session
// (a send never resumes a session that has no live pane). Permission mode is
// not a parameter: launches take Harbor's own default.
//
// NOBODY MISTAKES IT FOR THE USER. Every prompt and message starts with a line,
// written here, that says a program sent it, and every line of the caller's is quoted
// under it, so none of them can pose as Harbor's or as the user's. It also means the
// text can never be a slash command, a shell line ("!") or a memory note, and that no
// line is only a picture's path, which Claude would attach and put in front of the
// first line. Control characters are taken out, so text cannot end its own paste and
// press keys.
//
// IT NEVER STARTS HARBOR and never takes the screen or the window being typed in.
//
// THE CALLER LEARNS THE OUTCOME FROM A RESULT FILE. With --intent-id, the
// outcome is written atomically to CONTROL_DIR/results/<intent-id>.json:
// {ok:true, action, paneId, sessionId, cwd, profile, model, effort, ...} or
// {ok:false, action, code, error:"<CODE>: <message>", ...}.
//
// Nothing here is reachable from the phone server: it is wired only to the
// Electron single-instance lock. Every effect is injected so the rules are
// unit-testable without Electron or a daemon.

const fsp = require('node:fs/promises');
const fsConstants = require('node:fs').constants;
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveNewSessionDefaults } = require('../renderer/new-session-defaults.cjs');
const { stripInvisible } = require('../shared/invisible-chars.cjs');

const CONTROL_DIR = path.join(os.homedir(), '.local', 'state', 'harbor', 'control');
const MAX_TEXT_BYTES = 64 * 1024;
const PROVENANCE = '[Harbor: another program on this computer sent this, and the user did not type it. Its text is the lines below that start with ">".]';
const TEXT_FILE_RE = /^[A-Za-z0-9_-]{1,100}\.txt$/;
const INTENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,79}$/;
const EFFORT_RE = /^[a-z]{1,16}$/;
// Between two launches, so a program that asks for many does not start them all in
// one breath.
const LAUNCH_GAP_MS = 3500;
// Requests waiting at once; a caller in a loop is told to stop, not queued for hours.
const MAX_WAITING = 10;
// Upper bound on one launch: findFreshPane (45 s) + waitForClaudeReady (30 s) + the send.
const REVEAL_TIMEOUT_MS = 180_000;

class ControlError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function isControlIntent(parsed) {
  if (!parsed || typeof parsed !== 'object') return false;
  return parsed.action === 'send' || parsed.action === 'invalid'
    || (parsed.action === 'new-session' && Boolean(parsed.control));
}

function validIntentId(id) {
  return typeof id === 'string' && INTENT_ID_RE.test(id);
}

// What is sent for a caller's text: safe to paste, and marked as a program's.
function programText(text) {
  // What Claude takes out of a prompt goes first, controls and marks that are not drawn,
  // and every kind of line end becomes one: taken out later, it would close a gap or open
  // a line that is not quoted. What may stay (the joiners of Persian or of an emoji) is
  // looked through below.
  const clean = stripInvisible(text).trim();
  if (!clean) throw new ControlError('BAD_TEXT_FILE', 'the text file is empty');
  const quoted = clean
    .replace(/\n{4,}/g, '\n\n\n')
    // Claude may fetch a file named "@//host/share" as soon as the message is sent.
    .replace(/@(?=["'\p{DI}\p{Cf}\u{1107F}]*[\\/][\p{DI}\p{Cf}\u{1107F}]*[\\/])/gu, '@ ')
    .split('\n').map((line) => `> ${line}`.trimEnd()).join('\n');
  return `${PROVENANCE}\n${quoted}`;
}

// An absolute folder on this computer, told by its name alone: merely looking at
// \\host\share would sign this user in to whatever host the text named.
function localFolder(dir) {
  return typeof dir === 'string' && (process.platform === 'win32' ? /^[A-Za-z]:[\\/]/ : /^\/(?!\/)/).test(dir);
}

const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

// Create (0700) or check a control directory: a real directory, not a link,
// owned by this user, with no group/other bits.
async function ensurePrivateDir(dir, { fs = fsp, uid = currentUid() } = {}) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory()) throw new ControlError('BAD_CONTROL_DIR', `${dir} is not a directory`);
  if (uid != null && stat.uid !== uid) throw new ControlError('BAD_CONTROL_DIR', `${dir} is not owned by this user`);
  if ((stat.mode & 0o077) !== 0) await fs.chmod(dir, 0o700);
  return fs.realpath(dir);
}

// Read a prompt/text file exactly once and unlink it. It must be a regular
// file directly inside `dir` (no symlink, checked on the path AND the opened
// descriptor), owned by `uid`, mode exactly 0600, at most MAX_TEXT_BYTES, valid
// UTF-8 and not blank. A file inside the dir is unlinked even when refused, so
// a refused brief never lingers on disk.
async function readControlFile(file, { dir = CONTROL_DIR, fs = fsp, uid = currentUid() } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) {
    throw new ControlError('BAD_TEXT_FILE', 'the text file must be an absolute path');
  }
  const dirReal = await ensurePrivateDir(dir, { fs, uid });
  const parentReal = await fs.realpath(path.dirname(file)).catch(() => null);
  const base = path.basename(file);
  // Only a .txt: the ledger of launches lives here too, and what is read is deleted.
  if (parentReal !== dirReal || !TEXT_FILE_RE.test(base)) {
    throw new ControlError('BAD_TEXT_FILE', `the text file must be a .txt directly in ${dir}`);
  }
  const target = path.join(dirReal, base);
  try {
    const stat = await fs.lstat(target).catch(() => null);
    if (!stat) throw new ControlError('BAD_TEXT_FILE', 'the text file does not exist');
    if (stat.isSymbolicLink()) throw new ControlError('BAD_TEXT_FILE', 'the text file is a symlink');
    if (!stat.isFile()) throw new ControlError('BAD_TEXT_FILE', 'the text file is not a regular file');
    if (uid != null && stat.uid !== uid) throw new ControlError('BAD_TEXT_FILE', 'the text file is not owned by this user');
    // Windows has no uid and no POSIX modes (a writable file always reads
    // 0666); the control dir under the user profile is private by its ACL.
    if (uid != null && (stat.mode & 0o777) !== 0o600) {
      throw new ControlError('BAD_TEXT_FILE', `the text file mode is ${(stat.mode & 0o777).toString(8)}, not 600`);
    }
    if (stat.size > MAX_TEXT_BYTES) throw new ControlError('BAD_TEXT_FILE', `the text file is over ${MAX_TEXT_BYTES} bytes`);
    const handle = await fs.open(target, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    let bytes;
    try {
      const opened = await handle.stat();
      if (opened.ino !== stat.ino || opened.dev !== stat.dev) {
        throw new ControlError('BAD_TEXT_FILE', 'the text file changed while it was read');
      }
      bytes = await handle.readFile();
    } finally {
      await handle.close();
    }
    if (bytes.length > MAX_TEXT_BYTES) throw new ControlError('BAD_TEXT_FILE', `the text file is over ${MAX_TEXT_BYTES} bytes`);
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new ControlError('BAD_TEXT_FILE', 'the text file is not valid UTF-8');
    }
    if (!text.trim()) throw new ControlError('BAD_TEXT_FILE', 'the text file is empty');
    return text;
  } catch (error) {
    if (error instanceof ControlError) throw error;
    throw new ControlError('BAD_TEXT_FILE', `the text file could not be read: ${error.message}`);
  } finally {
    await fs.unlink(target).catch(() => {});
  }
}

// Atomic, owner-only result write: temp file (0600, exclusive) then rename.
async function writeResult(intentId, result, { dir = CONTROL_DIR, fs = fsp, uid = currentUid() } = {}) {
  if (!validIntentId(intentId)) return null;
  const resultsDir = path.join(await ensurePrivateDir(dir, { fs, uid }), 'results');
  await ensurePrivateDir(resultsDir, { fs, uid });
  const file = path.join(resultsDir, `${intentId}.json`);
  const tmp = path.join(resultsDir, `.${intentId}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(result)}\n`);
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
  return file;
}

// The profile must exist EXACTLY and be a Claude profile.
function resolveProfile(home, profiles) {
  if (typeof home !== 'string' || !home) throw new ControlError('MISSING_PROFILE', '--home=<profile id> is required');
  const profile = (profiles || []).find((item) => item && item.id === home);
  if (!profile) throw new ControlError('UNKNOWN_PROFILE', `no profile with id "${home}" in Harbor's config`);
  if ((profile.provider || 'claude') !== 'claude') {
    throw new ControlError('NOT_CLAUDE_PROFILE', `profile "${home}" is a ${profile.provider} profile, not Claude`);
  }
  return profile;
}

async function checkCwd(cwd, { fs = fsp } = {}) {
  if (typeof cwd !== 'string' || !cwd) throw new ControlError('BAD_CWD', '--cwd=<absolute folder> is required');
  if (!localFolder(cwd)) throw new ControlError('BAD_CWD', `--cwd must be an absolute folder on this computer: ${cwd}`);
  const stat = await fs.stat(cwd).catch(() => null);
  if (!stat?.isDirectory()) throw new ControlError('BAD_CWD', `the folder does not exist: ${cwd}`);
  return cwd;
}

// The model/effort the "+" button would launch this profile with: the
// config's newSessionDefaults through the renderer's own resolver. (The
// renderer's localStorage choice is not visible to the main process.)
function launchSettings({ model, effort, account, options }) {
  if (model != null && !MODEL_RE.test(model)) throw new ControlError('BAD_MODEL', `not a model name: ${model}`);
  if (effort != null && !EFFORT_RE.test(effort)) throw new ControlError('BAD_EFFORT', `not an effort level: ${effort}`);
  let defaults = {};
  try {
    const resolved = options ? resolveNewSessionDefaults({ request: { account, provider: 'claude' }, options }) : {};
    if (resolved.provider === 'claude') defaults = resolved;
  } catch { /* no options: the account's own defaults */ }
  return { model: model || defaults.model || 'default', effort: effort || defaults.effort || 'default' };
}

const sessionOwner = (pane) => {
  const value = pane?.agent_session?.value ?? (typeof pane?.agent_session === 'string' ? pane.agent_session : null);
  return value ? String(value).toLowerCase() : null;
};

const failure = (action, error, extra = {}) => {
  const code = error?.code || 'FAILED';
  return { ok: false, action, code, error: `${code}: ${error?.message || String(error)}`, ...extra };
};

// No Harbor is running: say so and take the caller's text off the disk.
async function refuseColdStart(intent, { dir = CONTROL_DIR, fs = fsp, uid = currentUid() } = {}) {
  for (const file of [intent.textFile, intent.promptFile, intent.control?.promptFile]) if (file) await readControlFile(file, { dir, fs, uid }).catch(() => {});
  const intentId = intent.intentId || intent.control?.intentId;
  await writeResult(intentId, failure(intent.action, new ControlError('NOT_RUNNING', 'Harbor is not running. Start it first')), { dir, fs, uid }).catch(() => {});
}

// deps (bound once the send engine exists; intents that arrive earlier queue):
//   allowed()               {enabled, typing} from the config's `control`
//   profiles()              Harbor config profiles
//   newSessionOptions()     capabilities.newSessionOptions(config), for defaults
//   launchNewSession(args)  index.js launchNewSession; args.onRevealed({sessionId, paneId, error}) is called once the pane is up and the prompt sent
//   listPanes()             sessiond snapshot panes
//   isDelegated(id)         sidebarBridge.isDelegated
//   send(payload)           sessionSend.send
//   log(message)
function createControlIntents({
  dir = CONTROL_DIR, fs = fsp, uid = currentUid(), launchGapMs = LAUNCH_GAP_MS, revealTimeoutMs = REVEAL_TIMEOUT_MS, now = Date.now, sleep,
} = {}) {
  let deps = null;
  const pending = [];
  const wait = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  // Control launches run one at a time, in the order they came: two launches into one
  // folder at once would both claim the first fresh pane, and both prompts would land in it.
  let launchChain = Promise.resolve();
  let lastLaunchAt = -Infinity;
  let waiting = 0;
  // Why a request is not begun although it is a good one: too many wait, or its caller
  // has given up on it and would not learn what it opened.
  const refuseBusy = (place) => { if (place > MAX_WAITING) throw new ControlError('BUSY', `${MAX_WAITING} requests are already waiting`); };
  const refuseLate = (expiresAt) => {
    if (expiresAt == null) return;
    if (!/^\d{1,15}$/.test(expiresAt)) throw new ControlError('BAD_ARGS', '--expires-at is a time in milliseconds');
    if (now() > Number(expiresAt)) throw new ControlError('EXPIRED', 'Harbor was busy until after the time this request was good for, so nothing was done');
  };

  const log = (message) => { try { deps?.log?.(message); } catch { /* logging never fails an intent */ } };

  async function report(intentId, result) {
    log(`control-intent ${result.action}: ${result.ok ? 'ok' : result.error}`);
    if (!intentId) return;
    try {
      await writeResult(intentId, result, { dir, fs, uid });
    } catch (error) {
      log(`control-intent result write failed: ${error.message}`);
    }
  }

  async function consume(file) {
    return file ? programText(await readControlFile(file, { dir, fs, uid })) : null;
  }

  async function newSession(intent) {
    const control = intent.control || {};
    const intentId = validIntentId(control.intentId) ? control.intentId : null;
    const facts = { cwd: intent.cwd || null, profile: intent.home || null };
    let text = null;
    const turn = launchChain;
    let done;
    launchChain = new Promise((resolve) => { done = resolve; });
    const place = waiting += 1;
    try {
      // The brief is consumed first, so a refused launch never leaves it behind.
      const readError = await consume(control.promptFile).then((value) => { text = value; return null; }, (error) => error);
      if (!deps.allowed().enabled) throw new ControlError('CONTROL_OFF', 'control by other programs is off in this Harbor (control.enabled in its config.json)');
      if (control.intentId != null && !intentId) throw new ControlError('BAD_INTENT_ID', 'intent id must match ^[A-Za-z0-9_-]{8,64}$');
      if (control.missing?.length) throw new ControlError('MISSING_VALUE', `no value for ${control.missing.join(', ')}`);
      if (readError) throw readError;
      refuseBusy(place);
      const profile = resolveProfile(intent.home, deps.profiles());
      const cwd = await checkCwd(intent.cwd, { fs });
      const { model, effort } = launchSettings({
        model: control.model, effort: control.effort, account: profile.id, options: deps.newSessionOptions?.(),
      });
      Object.assign(facts, { cwd, profile: profile.id, model, effort });
      await turn;
      refuseLate(control.expiresAt);
      const result = await launchOne({ profile, cwd, model, effort, text });
      await report(intentId, { ok: true, action: 'new-session', ...facts, ...result });
    } catch (error) {
      await report(intentId, failure('new-session', error, { ...facts, ...(error.facts || {}) }));
    } finally {
      waiting -= 1;
      turn.then(done);
    }
  }

  async function launchOne({ profile, cwd, model, effort, text }) {
    const gap = lastLaunchAt + launchGapMs - now();
    if (gap > 0) await wait(gap);
    let settle;
    const revealed = new Promise((resolve) => { settle = resolve; });
    const timer = setTimeout(() => settle({ error: new Error('timed out waiting for the new pane') }), revealTimeoutMs);
    timer.unref?.();
    let launched;
    try {
      launched = await deps.launchNewSession({
        account: profile.id,
        cwd,
        provider: 'claude',
        model,
        effort,
        command: text,
        background: true,
        // First call wins: index.js also reports a reveal that ended without one.
        onRevealed: (outcome) => settle(outcome || {}),
      });
    } catch (error) {
      clearTimeout(timer);
      throw new ControlError('LAUNCH_FAILED', error.message);
    } finally {
      lastLaunchAt = now();
    }
    const outcome = await revealed;
    clearTimeout(timer);
    const sessionId = outcome.sessionId || launched?.sessionId || null;
    if (!outcome.paneId) {
      const error = new ControlError('PANE_NOT_FOUND', outcome.error?.message || 'the new pane did not appear');
      error.facts = { sessionId };
      throw error;
    }
    if (outcome.error) {
      const error = new ControlError('PROMPT_SEND_FAILED', outcome.error.message);
      error.facts = { sessionId, paneId: outcome.paneId, promptDelivered: false };
      throw error;
    }
    return { paneId: outcome.paneId, sessionId, promptDelivered: Boolean(text) };
  }

  async function send(intent) {
    const intentId = validIntentId(intent.intentId) ? intent.intentId : null;
    const sessionId = typeof intent.session === 'string' ? intent.session.toLowerCase() : null;
    const facts = { sessionId };
    const place = waiting += 1;
    try {
      let text = null;
      const readError = await consume(intent.textFile).then((value) => { text = value; return null; }, (error) => error);
      const allowed = deps.allowed();
      if (!allowed.enabled) throw new ControlError('CONTROL_OFF', 'control by other programs is off in this Harbor (control.enabled in its config.json)');
      if (!allowed.typing) throw new ControlError('TYPING_OFF', 'typing into open sessions is off in this Harbor (control.allowTyping in its config.json)');
      if (intent.intentId != null && !intentId) throw new ControlError('BAD_INTENT_ID', 'intent id must match ^[A-Za-z0-9_-]{8,64}$');
      if (intent.missing?.length) throw new ControlError('MISSING_VALUE', `no value for ${intent.missing.join(', ')}`);
      if (!intent.textFile) throw new ControlError('MISSING_VALUE', '--text-file=<path> is required');
      if (readError) throw readError;
      refuseBusy(place);
      refuseLate(intent.expiresAt);
      if (!sessionId || !SESSION_ID_RE.test(sessionId)) throw new ControlError('BAD_SESSION', '--session must be a Claude session uuid');
      // The same refusal the renderer's session:send applies.
      if (await deps.isDelegated(sessionId)) {
        throw new ControlError('DELEGATED', 'Delegated agents are read-only. Send instructions to their parent session.');
      }
      let panes;
      try {
        panes = await deps.listPanes();
      } catch (error) {
        throw new ControlError('DAEMON_UNAVAILABLE', error.message);
      }
      const holding = (panes || [])
        .filter((pane) => !pane.exited && sessionOwner(pane) === sessionId)
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
      // Never a resume: a session with no live pane is refused.
      if (!holding) throw new ControlError('UNKNOWN_SESSION', `no live pane holds session ${sessionId}`);
      if (holding.agent && holding.agent !== 'claude') throw new ControlError('NOT_CLAUDE_SESSION', `session ${sessionId} is a ${holding.agent} pane`);
      const pane = { paneId: holding.pane_id, workspaceId: holding.workspace_id || null };
      Object.assign(facts, { paneId: pane.paneId, cwd: holding.cwd || null });
      let sent;
      try {
        sent = await deps.send({ sessionId, text, pane, provider: 'claude', strictTarget: true });
      } catch (error) {
        throw new ControlError('SEND_FAILED', error.message);
      }
      if (!sent?.ok || sent.cancelled) throw new ControlError('SEND_FAILED', sent?.reason || 'the send was not delivered');
      await report(intentId, { ok: true, action: 'send', ...facts, profile: null, model: null, effort: null });
    } catch (error) {
      await report(intentId, failure('send', error, facts));
    } finally {
      waiting -= 1;
    }
  }

  async function run(intent) {
    if (intent.action === 'new-session') return newSession(intent);
    if (intent.action === 'send') return send(intent);
    const intentId = validIntentId(intent.intentId) ? intent.intentId : null;
    for (const file of [intent.textFile, intent.promptFile]) await consume(file).catch(() => {}); // half a request leaves no text behind either
    return report(intentId, failure(intent.action || 'unknown', new ControlError('BAD_ARGS', intent.reason || 'not a control intent')));
  }

  return {
    // Returns a promise for tests; callers in index.js fire and forget.
    handle(intent) {
      if (!deps) {
        return new Promise((resolve) => { pending.push(() => run(intent).then(resolve)); });
      }
      return run(intent);
    },
    bind(bound) {
      deps = bound;
      for (const start of pending.splice(0)) start();
    },
  };
}

module.exports = {
  CONTROL_DIR,
  PROVENANCE,
  MAX_TEXT_BYTES,
  ControlError,
  isControlIntent,
  validIntentId,
  programText,
  localFolder,
  refuseColdStart,
  ensurePrivateDir,
  readControlFile,
  writeResult,
  resolveProfile,
  checkCwd,
  launchSettings,
  createControlIntents,
};
