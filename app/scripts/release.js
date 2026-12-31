'use strict';

// PUBLISH AN UPDATE TOGETHER WITH ITS INSTALLERS, IN ONE COMMAND.
//
//   node app/scripts/release.js --check                 what would happen, changes nothing
//   node app/scripts/release.js [--version 0.3.0]       do it (default: one small step up)
//     --coauthor "Name <id+login@users.noreply.github.com>"   passed on to the publisher
//
// Why it exists (2026-12-27): publishing and releasing were two procedures, so 220 changes were
// public while the download page still offered the installer of a month before. An update is out
// when somebody can install it. The publisher (sanitize-for-publish.js, local only) therefore
// refuses to push while the change list holds entries under "Unreleased", and names this script.
//
// It runs in the maintainer's mainline checkout and needs the publisher, 7-Zip and the push token.
// Every step first looks at whether it is done already, so after a failure the same command goes
// on where it stopped. The order: version and change list, private push, publish (with the full
// tests on the public snapshot), tag, GitHub's build of all five files and its own test run, start test
// of the Windows installer, download page. Nothing is offered for download before all of it passed.
//
// A new MAJOR version is never the default. It has to be named, and it is the owner's decision.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const notes = require('./lib/release-notes.cjs');

const APP = path.resolve(__dirname, '..');
const ROOT = path.resolve(APP, '..');
const MAINLINE = 'board-agent-write';
const PUBLIC = 'public';
const OURS = ['CHANGELOG.md', 'app/package.json', 'app/package-lock.json'];
const SEVEN = 'C:\\Program Files\\7-Zip\\7z.exe';
const args = process.argv.slice(2);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const check = args.includes('--check');

const say = (text) => console.log(`${new Date().toTimeString().slice(0, 8)}  ${text}`);
const stop = (text) => { console.error(`\nSTOPPED: ${text}`); process.exit(1); };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function run(command, list, options = {}) {
  const result = spawnSync(command, list, { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0 && !options.may) stop(`${path.basename(command)} ${list.slice(0, 4).join(' ')} ended with ${result.status}\n${(result.stderr || result.stdout || '').slice(-1500)}`);
  return options.may ? result : (result.stdout || '').trim();
}
const git = (...list) => run('git', list);
const ghEnv = () => ({ ...process.env, GH_TOKEN: fs.readFileSync(path.join(os.homedir(), '.config', 'secrets', 'github.pat'), 'utf8').trim() });
// One request in the half hour that GitHub does not answer must not end the release (2026-12-31).
function gh(list, options = {}) {
  const got = notes.answered(() => run('gh', list, { env: ghEnv(), ...options, may: true }), { again: () => say('GitHub did not answer; asking again') });
  if (options.may) return got;
  if (got.status !== 0) stop(`gh ${list.slice(0, 4).join(' ')} ended with ${got.status}\n${(got.stderr || got.stdout || '').slice(-1500)}`);
  return (got.stdout || '').trim();
}
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const at = (ref, file) => { const got = run('git', ['show', `${ref}:${file}`], { may: true }); return got.status === 0 ? got.stdout : ''; };
const versionAt = (ref) => { try { return JSON.parse(at(ref, 'app/package.json')).version; } catch { return null; } };

const repo = (git('remote', 'get-url', PUBLIC).match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/) || [])[1];
if (!repo) stop(`the remote "${PUBLIC}" is not a GitHub address`);

function releaseOf(tag) {
  const got = gh(['release', 'view', tag, '-R', repo, '--json', 'isDraft,assets,url'], { may: true });
  return got.status === 0 ? JSON.parse(got.stdout) : null;
}

// Sets the number in package.json and in the two places of the lockfile, and touches nothing else.
function writeVersion(from, to) {
  const swap = (file, times) => {
    let text = read(file); const mark = `"version": "${from}"`;
    for (let n = 0; n < times; n += 1) {
      if (!text.slice(0, 600).includes(mark)) stop(`${file} does not carry ${mark} where it should`);
      text = text.replace(mark, () => `"version": "${to}"`);
    }
    fs.writeFileSync(path.join(ROOT, file), text);
  };
  swap('app/package.json', 1); swap('app/package-lock.json', 2);
}

function startTest(version, tag) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-release-'));
  try {
    const { windows } = notes.files(version);
    // A download that stands still never ends by itself (0.3.2 stood at 0 bytes for ten minutes).
    for (let tries = 1; ; tries += 1) {
      try { gh(['release', 'download', tag, '-R', repo, '-p', windows, '-D', folder, '--clobber'], { timeout: 5 * 60_000 }); break; }
      catch (error) { if (error.code !== 'ETIMEDOUT' || tries === 3) throw error; say('the download of the installer stood still; once more'); }
    }
    run(SEVEN, ['x', path.join(folder, windows), `-o${path.join(folder, 'nsis')}`, '-y', '-bso0', '-bsp0']);
    run(SEVEN, ['x', path.join(folder, 'nsis', '$PLUGINSDIR', 'app-64.7z'), `-o${path.join(folder, 'app')}`, '-y', '-bso0', '-bsp0']);
    const packed = JSON.parse(fs.readFileSync(path.join(folder, 'app', 'resources', 'app', 'package.json'), 'utf8')).version;
    if (packed !== version) stop(`the installer holds version ${packed}, not ${version}`);
    const test = run(process.execPath, [path.join(__dirname, 'drive-release-win.js'), path.join(folder, 'app')], { may: true, timeout: 5 * 60_000 });
    say(`start test: ${(test.stdout || test.stderr || '').trim().split(/\r?\n/).filter(Boolean).join(' | ')}`);
    if (test.status !== 0) stop('the installer did not pass its start test. The release stays a draft that nobody can see; fix the cause and release the next number.');
  } finally {
    // The app's helpers let go of the folder a moment after they end.
    try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (error) { say(`left behind: ${folder} (${error.code})`); }
  }
}

async function main() {
  if (git('symbolic-ref', '--short', '-q', 'HEAD') !== MAINLINE) stop(`run this in the checkout of ${MAINLINE}`);
  for (const needed of [SEVEN, path.join(__dirname, 'sanitize-for-publish.js'), path.join(os.homedir(), '.config', 'secrets', 'github.pat')]) {
    if (!fs.existsSync(needed)) stop(`${needed} is missing`);
  }
  if (git('diff', 'HEAD', '--name-only', '--', ...OURS)) stop(`one of ${OURS.join(', ')} has changes nobody committed`);
  git('fetch', '-q', 'origin', MAINLINE); git('fetch', '-q', PUBLIC, 'main');

  const current = versionAt('HEAD');
  const waiting = notes.waiting(read('CHANGELOG.md'));
  const open = notes.section(read('CHANGELOG.md'), `## ${current}`) !== null && (releaseOf(`v${current}`)?.isDraft ?? true);
  // A number that is written down but not released yet is finished first.
  const version = open ? current : notes.nextVersion(current, value('--version'));
  const tag = `v${version}`;
  if (open && value('--version') && value('--version') !== version) stop(`${version} is not finished yet; run this without --version first`);
  if (!open && !waiting) { say(`${current} is released and nothing stands under Unreleased. Nothing to do.`); return; }
  say(`${open ? 'going on with' : `${current} ->`} ${version}, ${open ? 'already written down' : `${waiting} change(s) under Unreleased`}, to ${repo}`);
  if (check) return;

  if (!open) {
    const date = new Date().toLocaleDateString('sv-SE');
    fs.writeFileSync(path.join(ROOT, 'CHANGELOG.md'), notes.giveVersion(read('CHANGELOG.md'), version, date));
    writeVersion(current, version);
    const message = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-release-')), 'message.txt');
    fs.writeFileSync(message, `Harbor ${version}\n\nThe version number and its heading in the change list. Made by\napp/scripts/release.js, which publishes it and builds the installers.\n`);
    git('commit', '-q', '--only', '-F', message, '--', ...OURS);
    fs.rmSync(path.dirname(message), { recursive: true, force: true });
    say(`committed ${git('rev-parse', '--short', 'HEAD')}`);
  }
  git('push', '-q', 'origin', MAINLINE);

  if (versionAt(`${PUBLIC}/main`) !== version) {
    say('publishing: installs, builds and tests the public snapshot first (6 to 10 minutes)');
    const passed = value('--coauthor') ? ['--coauthor', value('--coauthor')] : [];
    const log = path.join(os.tmpdir(), `harbor-publish-${version}.log`);
    const out = fs.openSync(log, 'w');
    const done = spawnSync(process.execPath, [path.join(__dirname, 'sanitize-for-publish.js'), git('rev-parse', 'HEAD'), '--gate', '--push', ...passed], { cwd: APP, stdio: ['ignore', out, out], windowsHide: true });
    fs.closeSync(out);
    if (done.status !== 0) stop(`the publisher refused or its tests failed: ${log}\n${fs.readFileSync(log, 'utf8').slice(-1500)}`);
    git('fetch', '-q', PUBLIC, 'main');
    if (versionAt(`${PUBLIC}/main`) !== version) stop(`public main does not carry ${version} after the publish`);
  }
  const commit = git('rev-parse', `${PUBLIC}/main`);
  say(`public main is ${commit.slice(0, 7)}, version ${version}`);

  if (!run('git', ['ls-remote', PUBLIC, `refs/tags/${tag}`]).includes(tag)) {
    if (run('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { may: true }).status !== 0) git('tag', '-a', tag, commit, '-m', `Harbor ${version}`);
    git('push', '-q', PUBLIC, tag);
    say(`tagged ${tag}`);
  }

  // GitHub builds the five files into a draft that only the owner sees.
  const wanted = Object.values(notes.files(version));
  const until = Date.now() + 40 * 60_000;
  for (let release = releaseOf(tag); ; release = releaseOf(tag)) {
    const have = (release?.assets || []).filter((asset) => asset.state === 'uploaded' && asset.size > 50e6).map((asset) => asset.name);
    if (wanted.every((name) => have.includes(name))) { say(`GitHub built all ${wanted.length} files`); break; }
    const [build] = JSON.parse(gh(['run', 'list', '-R', repo, '--workflow', 'build.yml', '--branch', tag, '--limit', '1', '--json', 'status,conclusion,url']));
    if (build?.status === 'completed' && build.conclusion !== 'success') stop(`GitHub's build ended with ${build.conclusion}: ${build.url}`);
    if (Date.now() > until) stop(`after 40 minutes these files are still missing: ${wanted.filter((name) => !have.includes(name)).join(', ')}`);
    await wait(20_000);
  }

  if (releaseOf(tag).isDraft) {
    // The same tests on GitHub's own machine; they started with the publish, before the build.
    for (;;) {
      const [tests] = JSON.parse(gh(['run', 'list', '-R', repo, '--workflow', 'ci.yml', '--commit', commit, '--limit', '1', '--json', 'status,conclusion,url,databaseId']));
      if (tests?.status === 'completed') {
        if (tests.conclusion !== 'success') stop(`the tests on GitHub ended with ${tests.conclusion}: ${tests.url}\nThe release stays a draft. If the test only slipped: gh run rerun ${tests.databaseId} --failed, then this command again.`);
        say('the tests on GitHub passed'); break;
      }
      if (Date.now() > until) stop('the tests on GitHub are not finished after 40 minutes');
      await wait(20_000);
    }
    startTest(version, tag);
    const page = path.join(os.tmpdir(), `harbor-page-${version}.md`);
    fs.writeFileSync(page, notes.downloadPage(at(tag, 'CHANGELOG.md'), version, repo));
    gh(['release', 'edit', tag, '-R', repo, '--title', `Harbor ${version}`, '--notes-file', page, '--draft=false', '--latest']);
    fs.rmSync(page, { force: true });
  }

  // Looked at the way a visitor does: no sign-in.
  // GitHub answers with the version before for some seconds after a release is opened.
  const offered = async () => (await (await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { 'User-Agent': 'harbor-release' } })).json()).tag_name;
  const patience = Date.now() + 120_000;
  let latest = await offered();
  while (latest !== tag && Date.now() < patience) { await wait(10_000); latest = await offered(); }
  if (latest !== tag) stop(`the download page still offers ${latest}`);
  for (const name of wanted) {
    const answer = await fetch(`https://github.com/${repo}/releases/download/${tag}/${name}`, { method: 'HEAD' });
    if (!answer.ok) stop(`${name} cannot be downloaded (${answer.status})`);
  }
  say(`RELEASED ${version}: https://github.com/${repo}/releases/tag/${tag}`);
}

main().catch((error) => stop(error.stack || error.message));
