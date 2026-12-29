'use strict';

// "A new version of Harbor is out" (2026-12-29). The updates notice in the title
// bar knew the versions of Claude, Codex and Cursor and said nothing about Harbor
// itself: somebody who had installed 0.4.0 heard of 0.4.2 only by looking.
//
// It asks GitHub for the public releases when the other update checks run (90 s
// after the start, then every six hours; no timer of its own), and says so in the
// same notice. It never downloads and never installs: the button opens the
// download page, which names the file for each system and what the system will
// warn of, because the installers are not signed.
//
// Two kinds of copy. An installed one has the version it was built with. One that
// runs from its source folder is as new as the folder: its version is read from
// package.json at every answer, so an update that was fetched and only waits for
// a restart is not offered a second time.
//
// Off with HARBOR_NO_UPDATE_CHECK=1 like the others, and in test mode it answers
// only from a prepared file.

const path = require('node:path');
const { compareVersions, isNewer } = require('./cli-updates.js');

const VERSION = /^v?(\d+\.\d+\.\d+)$/;
const KEEP = 12; // versions whose changes are kept; whoever is further behind reads the page

// github.com/<owner>/<name> of package.json, and only that shape: it becomes part of two addresses.
function repoOf(manifest) {
  const url = typeof manifest?.repository === 'string' ? manifest.repository : manifest?.repository?.url;
  return (/github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(url || '')) || [])[1] || null;
}

// The lines under "What's new", one per change, as plain words. The page also holds
// the download table and the warnings, which belong to the page.
function changesIn(body) {
  const text = String(body || '').replace(/\r\n/g, '\n');
  const at = text.search(/^## What's new[^\n]*$/m);
  if (at < 0) return [];
  const rest = text.slice(at).replace(/^[^\n]*\n?/, '');
  const end = rest.search(/^## /m);
  const lines = [];
  for (const line of (end < 0 ? rest : rest.slice(0, end)).split('\n')) {
    if (/^[-*] /.test(line)) lines.push(line.slice(2).trim());
    else if (/^\s+\S/.test(line) && lines.length) lines[lines.length - 1] += ` ${line.trim()}`;
  }
  return lines.map((line) => line.replace(/\*\*|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'));
}

// Finished releases only, newest first. The order GitHub lists them in is by date.
function releasesIn(list) {
  return (Array.isArray(list) ? list : [])
    .filter((item) => item && !item.draft && !item.prerelease && VERSION.test(item.tag_name || ''))
    .map((item) => ({ version: VERSION.exec(item.tag_name)[1], tag: item.tag_name, publishedAt: item.published_at || null, lines: changesIn(item.body) }))
    .sort((a, b) => compareVersions(b.version, a.version));
}

function createHarborRelease(options = {}) {
  const fsp = require('node:fs/promises');
  const { appDir, packaged = false, running = null, log = () => {} } = options;
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl === undefined ? globalThis.fetch : options.fetchImpl;
  const readFile = options.readFile || fsp.readFile;
  const now = options.now || (() => new Date());
  const stateFile = options.stateFile || path.join(env.HARBOR_CLI_UPDATES_FILE ? path.dirname(env.HARBOR_CLI_UPDATES_FILE)
    : path.join(require('node:os').homedir(), '.harbor'), 'harbor-release.json');
  const fixture = env.HARBOR_CLI_UPDATES_FIXTURE || null;
  const off = env.HARBOR_NO_UPDATE_CHECK === '1' || (env.HARBOR_E2E === '1' && !fixture);

  let known = null; // { checkedAt, releases, skipped, error }
  let checking = null;

  const manifest = async () => { try { return JSON.parse(await readFile(path.join(appDir, 'package.json'), 'utf8')); } catch { return {}; } };

  async function load() {
    if (known) return known;
    let saved = {};
    try { saved = JSON.parse(await readFile(stateFile, 'utf8')) || {}; } catch { /* none yet, or not readable: asked again soon */ }
    known ||= {
      checkedAt: saved.checkedAt || null,
      releases: Array.isArray(saved.releases) ? saved.releases.filter((item) => VERSION.test(item?.version || '') && Array.isArray(item.lines)) : [],
      skipped: Array.isArray(saved.skipped) ? saved.skipped.filter((item) => typeof item === 'string') : [],
      error: null,
    };
    return known;
  }

  async function save() {
    const { error, ...rest } = known;
    try {
      await fsp.mkdir(path.dirname(stateFile), { recursive: true });
      await fsp.writeFile(stateFile, `${JSON.stringify(rest, null, 2)}\n`);
    } catch (failed) { log(`harbor-release: could not save: ${failed.message}`); }
  }

  // What the notice shows. null: nothing is known, so nothing is said.
  async function state() {
    const [seen, pkg] = await Promise.all([load(), manifest()]);
    const repo = repoOf(pkg);
    const installed = (packaged ? running : pkg.version) || running;
    const newest = seen.releases[0];
    if (!repo || !installed || (!newest && !seen.error)) return null;
    return {
      installed,
      latest: newest?.version || null,
      publishedAt: newest?.publishedAt || null,
      url: `https://github.com/${repo}/releases${newest ? `/tag/v${newest.version}` : ''}`,
      fromSource: !packaged,
      skipped: Boolean(newest && seen.skipped.includes(newest.version)),
      sections: seen.releases.filter((item) => isNewer(item.version, installed)).map(({ version, lines }) => ({ version, lines })),
      checkedAt: seen.checkedAt,
      error: seen.error,
    };
  }

  async function ask() {
    await load();
    if (off) return state();
    try {
      let list;
      if (fixture) {
        list = JSON.parse(await readFile(fixture, 'utf8')).harborReleases;
        if (!list) return state();
      } else {
        const repo = repoOf(await manifest());
        if (!repo) return state();
        const answer = await fetchImpl(`https://api.github.com/repos/${repo}/releases?per_page=${KEEP + 8}`, {
          headers: { accept: 'application/vnd.github+json', 'user-agent': 'harbor' }, signal: AbortSignal.timeout(20_000),
        });
        if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
        list = await answer.json();
      }
      const releases = releasesIn(list).slice(0, KEEP);
      // An empty answer is a page taken down or a changed shape, never "nothing is newer".
      if (!releases.length) throw new Error('GitHub listed no version');
      Object.assign(known, { releases, checkedAt: now().toISOString(), error: null });
      await save();
    } catch (error) {
      // No network is ordinary. What was known stays, and the row says it could not ask.
      known.error = `could not ask for the newest version: ${error.name === 'TimeoutError' ? 'no answer in 20 seconds' : error.message}`;
      log(`harbor-release: ${known.error}`);
    }
    return state();
  }

  return {
    state,
    check: () => (checking ||= ask().finally(() => { checking = null; })),
    dismiss: async (version) => {
      await load();
      if (!VERSION.test(version || '')) return { ok: false, reason: 'no version to skip' };
      if (!known.skipped.includes(version)) known.skipped.push(version);
      await save();
      return { ok: true };
    },
  };
}

module.exports = { createHarborRelease, releasesIn, changesIn, repoOf };
