'use strict';

// WHAT A FOLDER IS, BEFORE A SESSION STARTS IN IT: does it exist, is it a git
// repository, which branch, how many files are not committed, how far ahead of
// its remote. Read once when the New session form asks; nothing here is timed,
// cached or polled. No network (never a fetch), no shell, no window.
//
// The folder is somebody else's ground, so two things are deliberate. Git is
// told the folder with `-C` and is never STARTED in it: Windows looks for a
// program in the starting folder before PATH, so a `git.exe` lying there would
// run. And `core.fsmonitor` is off, because a repository's own config can name a
// program there for `git status` to run.

const fs = require('node:fs');
const { spawn } = require('node:child_process');

const TIMEOUT_MS = 4000;
const MAX_BYTES = 8 * 1024 * 1024;
// Inherited from a hook or a wrapper, these would answer about another repository.
const REDIRECTS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE'];
const LATE = Symbol('late');

function gitEnv(base) {
  // LC_ALL=C: "not a git repository" is matched by its words.
  const env = { ...base, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  for (const name of REDIRECTS) delete env[name];
  return env;
}

// Answers on its own deadline, never on the child's: `git` on Windows can be a
// launcher whose real process keeps the pipes open after the launcher is killed.
function runGit(args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: '', error });
      return;
    }
    const chunks = [];
    let size = 0;
    let stderr = '';
    let done = false;
    let timer = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(chunks).toString('utf8'), stderr, ...result });
    };
    const stop = () => { child.kill(); child.stdout.destroy(); child.stderr.destroy(); };
    timer = setTimeout(() => { stop(); finish({ code: null, timedOut: true }); }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      if (done) return;
      chunks.push(chunk);
      size += chunk.length;
      if (size >= MAX_BYTES) { stop(); finish({ code: 0, truncated: true }); }
    });
    child.stderr.on('data', (chunk) => { if (stderr.length < 4096) stderr += chunk; });
    child.on('error', (error) => finish({ code: null, error }));
    child.on('close', (code) => finish({ code }));
  });
}

function parseStatus(text, truncated) {
  const lines = String(text).split('\n');
  if (truncated) lines.pop(); // the last line was cut through
  let changed = 0;
  let upstream = null;
  let ahead = null;
  for (const line of lines) {
    if (/^[12u?] /.test(line)) changed += 1;
    else if (line.startsWith('# branch.upstream ')) upstream = line.slice('# branch.upstream '.length).trim();
    else if (line.startsWith('# branch.ab ')) {
      const found = /\+(\d+)/.exec(line);
      if (found) ahead = Number(found[1]);
    }
  }
  return { changed, upstream, ahead };
}

// `exists`, `repo`, `changed` and `ahead` are null when they could not be read:
// never zero, never false. `problem` is 'unreadable', 'no-git', 'refused' (git
// does not trust the folder's owner) or 'git-failed'.
async function folderFacts(dir, { run = runGit, timeoutMs = TIMEOUT_MS, stat = fs.promises.stat, env = process.env } = {}) {
  const facts = {
    dir: dir || null, exists: null, notFolder: false, repo: null, branch: null, detached: false,
    changed: null, changedMore: false, upstream: null, ahead: null, timedOut: false, problem: null,
  };
  if (!dir) return facts;

  // One deadline over everything, so a dead network drive or a huge tree costs
  // the form at most this long and keeps what was already learned.
  const deadline = Date.now() + timeoutMs;
  const within = async (start) => {
    const left = deadline - Date.now();
    if (left <= 0) return LATE;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, left, LATE); });
    try {
      return await Promise.race([start(left), late]);
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const info = await within(() => stat(dir));
    if (info === LATE) return { ...facts, timedOut: true };
    if (!info.isDirectory()) return { ...facts, exists: false, notFolder: true };
    facts.exists = true;
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { ...facts, exists: false };
    return { ...facts, problem: 'unreadable' };
  }

  const childEnv = gitEnv(env);
  const git = (...args) => within((left) => Promise.resolve(run(['-C', dir, '-c', 'core.fsmonitor=false', ...args], { env: childEnv, timeoutMs: left }))
    .catch((error) => ({ code: null, stdout: '', stderr: '', error })));
  const gave = (result) => result === LATE || result?.timedOut;
  const failure = (result) => {
    if (result.error?.code === 'ENOENT') return 'no-git';
    return /dubious ownership|safe\.directory/i.test(result.stderr || '') ? 'refused' : 'git-failed';
  };

  // The branch first: it is instant, so a slow status still leaves it known.
  const head = await git('symbolic-ref', '--short', '-q', 'HEAD');
  if (gave(head)) return { ...facts, timedOut: true };
  if (head.code === 0) {
    facts.repo = true;
    facts.branch = head.stdout.trim() || null;
  } else if (head.code === 1) {
    facts.repo = true;
    facts.detached = true;
  } else if (/not a git repository/i.test(head.stderr || '')) {
    return { ...facts, repo: false };
  } else {
    return { ...facts, problem: failure(head) };
  }

  const status = await git('status', '--porcelain=v2', '--branch', '--untracked-files=all');
  if (gave(status)) return { ...facts, timedOut: true };
  if (status.code !== 0) return { ...facts, problem: failure(status) };
  return { ...facts, ...parseStatus(status.stdout, status.truncated), changedMore: Boolean(status.truncated) };
}

module.exports = { folderFacts, parseStatus, TIMEOUT_MS };
