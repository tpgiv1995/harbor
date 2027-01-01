'use strict';

// Gemini in the updates list (2026-12-31): what version there is, and a new one put beside the old one on a click. No
// network, no agy, and no PowerShell here: each stands in, and says what the real one was measured to say.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createCliUpdateChecker, tagLine, pendingUpdates, configTargets } = require('../../src/main/providers/cli-updates.js');
const { parseGeminiReleases, platformName, TRIED_ON } = require('../../src/main/providers/gemini-release.js');

const DOWNLOADS = 'https://storage.googleapis.com/antigravity-public/antigravity-cli';
const sha = (text) => crypto.createHash('sha512').update(text).digest('hex');
const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });

function rig(t, { platform = 'win32', arch = 'x64', installed = '1.6.4', layout = 'versions', latest = '1.6.7', env = {}, signature = 'Valid|CN=Google LLC, O=Google LLC, C=US' } = {}) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'user');
  const exe = platform === 'win32' ? 'agy.exe' : 'agy';
  const root = layout === 'versions' ? path.join(dir, 'antigravity') : path.join(home, '.harbor', 'antigravity');
  // A program is a file that holds its version, so the stand-in below can "run" it.
  const program = (folder, version) => { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, exe), `agy ${version}`); return path.join(folder, exe); };
  const bin = installed ? program(layout === 'versions' ? path.join(root, installed) : path.join(dir, 'google', 'bin'), installed) : path.join(dir, 'gone', exe);
  const file = path.join(home, '.harbor', 'gemini.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ bin, home: 'kept' }));
  const at = { latest, body: `agy ${latest}`, sha512: null, chunks: null, releases: ['1.6.7', '1.6.6', '1.6.4', '1.6.3'] };
  const ran = [];
  const asked = [];
  const execFile = async (command, args, options) => {
    ran.push([path.basename(command), args, options]);
    if (command === 'powershell.exe') return { stdout: `${signature}\r\n` };
    if (command === 'tar') { fs.writeFileSync(path.join(args[3], 'antigravity'), fs.readFileSync(args[1], 'utf8')); return { stdout: '' }; }
    if (args[0] === '--version') return { stdout: `${fs.readFileSync(command, 'utf8').split(' ')[1]}\n` };
    throw new Error(`not expected: ${command}`);
  };
  const fetchImpl = async (url, init) => {
    asked.push(url);
    if (/\/manifests\//.test(url)) return json({ version: at.latest, url: `${DOWNLOADS}/${at.latest}-1/cli${platform === 'win32' ? '.exe' : '.tar.gz'}`, sha512: at.sha512 || sha(at.body) });
    if (/\/releases\?/.test(url)) return json(at.releases.map((version) => ({ tag_name: version, body: `- Fixed a thing in ${version}\n- Changed key hints to lowercase in ${version}` })));
    if (url.startsWith(DOWNLOADS)) return { ok: true, status: 200, headers: new Headers({ 'content-length': String(at.body.length) }), body: at.chunks ? at.chunks(init.signal) : (async function* () { yield Buffer.from(at.body); }()) };
    throw new Error(`HTTP 404 ${url}`);
  };
  const checker = (more) => createCliUpdateChecker({ env: { APPDATA: path.join(dir, 'no'), LOCALAPPDATA: path.join(dir, 'no'), ...env }, homedir: () => home, platform, arch, execFile, fetchImpl,
    resolveBin: async () => null, stateFile: path.join(dir, 'state.json'), log: () => {}, ...more });
  const chosen = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  return { dir, home, root, exe, bin, file, at, ran, asked, checker, chosen, program };
}

test('a check says what is installed by the program\'s own word, what is new, and what changes', async (t) => {
  const r = rig(t);
  const state = await r.checker().check();
  const gemini = state.providers.gemini;
  assert.deepEqual([gemini.installed, gemini.latest, gemini.error], ['1.6.4', '1.6.7', null]);
  assert.deepEqual(gemini.notes.sections.map((section) => section.version), ['1.6.7', '1.6.6']);
  assert.ok(gemini.flags.includes('message-box'));
  assert.equal(gemini.install.manual, false);
  assert.match(gemini.install.hint, /Open Gemini windows keep the version they started with/);
  assert.ok(pendingUpdates(state).some((provider) => provider.id === 'gemini'));
  assert.equal(r.ran.filter(([, args]) => args[0] === '--version').length, 1, 'asked once for one file');
  assert.equal(r.ran[0][2].windowsHide, true);
  assert.equal(r.ran[0][2].env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
});

test('a click puts the new version beside the old one, checked, and every later launch starts it', async (t) => {
  const r = rig(t);
  const updates = r.checker();
  await updates.check();
  const seen = [];
  updates.subscribe((state) => { if (state.providers.gemini.progress) seen.push(state.providers.gemini.progress); });
  const result = await updates.install('gemini', '1.6.7');
  assert.equal(result.ok, true, result.error);
  assert.equal(result.installed, '1.6.7');
  assert.deepEqual(r.chosen(), { bin: path.join(r.root, '1.6.7', r.exe), home: 'kept', previous: { bin: r.bin, version: '1.6.4' } }, 'what else the file holds stays');
  assert.equal(fs.readFileSync(r.bin, 'utf8'), 'agy 1.6.4', 'the version under the open windows is not touched');
  assert.deepEqual(fs.readdirSync(r.root).sort(), ['1.6.4', '1.6.7'], 'nothing half made is left');
  const state = await updates.state();
  assert.equal(state.providers.gemini.install.back, '1.6.4');
  assert.equal(state.providers.gemini.progress, undefined);
  assert.deepEqual(seen, [{ received: 9, total: 9 }]);
  assert.ok(!fs.readFileSync(updates.stateFile, 'utf8').includes('"progress"'));
  const check = r.ran.find(([command]) => command === 'powershell.exe');
  assert.ok(!check[1].join(' ').includes(r.dir), 'a path is never part of the command');
  assert.equal(check[2].windowsHide, true);

  // Back again: from the disk, without asking Google for anything.
  r.asked.length = 0;
  const back = await updates.install('gemini', '1.6.4');
  assert.equal(back.ok, true, back.error);
  assert.equal(r.chosen().bin, path.join(r.root, '1.6.4', r.exe));
  assert.deepEqual(r.asked, []);
});

for (const [name, change, words] of [
  ['another file than the checksum names', (r) => { r.at.sha512 = sha('something else'); }, /not the file Google's checksum names/],
  ['a program that says another version', (r) => { r.at.body = 'agy 1.6.6'; }, /says it is 1\.6\.6, not 1\.6\.7/],
  ['a signature that is not Google\'s', null, /does not call its signature valid/, { signature: 'Valid|CN=Somebody Else, C=US' }],
  ['a file Windows calls unsigned', null, /does not call its signature valid/, { signature: 'NotSigned|' }],
]) {
  test(`${name} is thrown away, and the old version stays`, async (t) => {
    const signature = name.includes('Google\'s') ? 'Valid|CN=Somebody Else, C=US' : name.includes('unsigned') ? 'NotSigned|' : undefined;
    const r = rig(t, signature ? { signature } : {});
    const updates = r.checker();
    await updates.check();
    change?.(r);
    const result = await updates.install('gemini', '1.6.7');
    assert.equal(result.ok, false);
    assert.match(result.error, words);
    assert.equal(r.chosen().bin, r.bin);
    assert.deepEqual(fs.readdirSync(r.root), ['1.6.4']);
    assert.equal((await updates.state()).providers.gemini.installed, '1.6.4');
  });
}

test('a version Google has replaced since is refused, and so is an address that is not Google\'s', async (t) => {
  const r = rig(t);
  const updates = r.checker();
  await updates.check();
  r.at.latest = '1.6.8';
  const moved = await updates.install('gemini', '1.6.7');
  assert.match(moved.error, /Google offers 1\.6\.8 now, not 1\.6\.7/);
  const elsewhere = r.checker({ geminiRelease: { getJson: async () => ({ version: '1.6.9', url: 'https://example.com/agy.exe', sha512: sha('x') }) } });
  assert.match((await elsewhere.check()).providers.gemini.error, /did not read as expected/);
  assert.equal(r.chosen().bin, r.bin);
});

test('a download that stands still is given up, and says how far it came', async (t) => {
  const r = rig(t);
  r.at.chunks = (signal) => (async function* () { yield Buffer.from('agy'); await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))); }());
  const updates = r.checker({ geminiRelease: { silenceMs: 60 } });
  await updates.check();
  const result = await updates.install('gemini', '1.6.7');
  assert.match(result.error, /the download stopped after 0 MB/);
  assert.deepEqual(fs.readdirSync(r.root), ['1.6.4']);
});

test('Google\'s own copy is left alone; Harbor\'s versions lie in its own folder, and only the last two stay', async (t) => {
  const r = rig(t, { layout: 'google' });
  for (const old of ['1.5.0', '1.6.1']) r.program(path.join(r.root, old), old);
  const updates = r.checker();
  await updates.check();
  assert.equal((await updates.install('gemini', '1.6.7')).ok, true);
  assert.equal(fs.readFileSync(r.bin, 'utf8'), 'agy 1.6.4');
  assert.equal(r.chosen().bin, path.join(r.home, '.harbor', 'antigravity', '1.6.7', r.exe));
  assert.deepEqual(fs.readdirSync(r.root), ['1.6.7'], 'the copy before it is Google\'s own');
});

test('on macOS and Linux the package is unpacked and made runnable', async (t) => {
  const r = rig(t, { platform: 'linux', arch: 'arm64' });
  const updates = r.checker();
  await updates.check();
  assert.ok(r.asked.some((url) => url.endsWith('/manifests/linux_arm64.json')));
  const result = await updates.install('gemini', '1.6.7');
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(fs.readdirSync(path.join(r.root, '1.6.7')), ['agy']);
  assert.ok(!r.ran.some(([command]) => command === 'powershell.exe'));
  assert.deepEqual(['win32 x64', 'win32 arm64', 'darwin arm64', 'darwin x64', 'freebsd x64'].map((pair) => platformName(...pair.split(' '))), ['windows_amd64', 'windows_arm64', 'darwin_arm64', 'darwin_amd64', null]);
});

test('a copy named by HARBOR_AGY_BIN is not Harbor\'s to change, and none installed is no update', async (t) => {
  const pinned = rig(t);
  const env = { HARBOR_AGY_BIN: pinned.bin };
  const state = await pinned.checker({ env }).check();
  assert.equal(state.providers.gemini.install.manual, true);
  assert.match(state.providers.gemini.install.hint, /HARBOR_AGY_BIN/);
  const refused = await pinned.checker({ env }).install('gemini', '1.6.7');
  assert.deepEqual([refused.ok, refused.manual], [false, true]);
  const none = await rig(t, { installed: null }).checker().check();
  assert.equal(none.providers.gemini.installed, null);
  assert.ok(!pendingUpdates(none).some((provider) => provider.id === 'gemini'));
});

test('a version newer than any Harbor was tried on says so', async (t) => {
  const r = rig(t, { latest: '9.0.0' });
  r.at.releases = ['9.0.0'];
  const { providers } = await r.checker().check();
  assert.match(providers.gemini.install.untried, new RegExp(`up to ${TRIED_ON.replace(/\./g, '\\.')}.*9\\.0\\.0`));
  assert.equal((await rig(t).checker().check()).providers.gemini.install.untried, undefined);
});

test('a gemini.json that does not read is left as it is', async (t) => {
  const r = rig(t);
  const updates = r.checker();
  await updates.check();
  fs.writeFileSync(r.file, '{"bin":');
  assert.equal((await updates.install('gemini', '1.6.7')).ok, false);
  assert.equal(fs.readFileSync(r.file, 'utf8'), '{"bin":');
});

test('the lines of 1.6.7 that broke the cards are marked, and the desktop app\'s are not', () => {
  const flags = (line) => tagLine('gemini', line).flags.map((flag) => flag.id);
  assert.ok(flags('Changed displayed keyboard shortcuts, hint-bar action labels, submit badges, and status-line hints to lowercase with tight `+` chords').includes('message-box'));
  assert.ok(flags('Fixed pressing `Ctrl+K` while the `/artifact` detail view, `/diff`, the subagent detail view, or an expanded tool-approval prompt is open').includes('permission-card'));
  assert.ok(flags('Fixed `--agent` making `--remote-agent --continue` fail').includes('resume'));
  assert.deepEqual(flags('Fixed the Antigravity App tray icon on Windows'), []);
  assert.deepEqual(parseGeminiReleases([{ tag_name: 'v1.6.2', body: '- a\ntext\n* b' }, { tag_name: '1.6.10', body: '' }, { tag_name: 'nightly' }, { tag_name: '2.0.0', prerelease: true }]),
    [{ version: '1.6.10', lines: [] }, { version: '1.6.2', lines: ['a', 'b'] }]);
});

test('the config a new version could rewrite is kept, for every account', async () => {
  const home = path.resolve('/u');
  const files = await configTargets('gemini', home, {}, async () => [], [path.join(home, 'second')]);
  assert.ok(files.includes(path.join(home, '.harbor', 'gemini.json')));
  for (const root of [home, path.join(home, 'second')]) assert.ok(files.includes(path.join(root, '.gemini', 'antigravity-cli', 'settings.json')) && files.includes(path.join(root, '.gemini', 'config', 'hooks.json')));
  assert.ok(!files.some((file) => /oauth|token/i.test(file)));
});

test('the first upgrade offers the Google copy after restart and switches back offline', async t => {
  const r = rig(t, { layout: 'google', latest: '9.0.0' });
  const updates = r.checker();
  await updates.check();
  assert.equal((await updates.install('gemini', '9.0.0')).ok, true);
  const restarted = r.checker();
  assert.equal((await restarted.check()).providers.gemini.install.back, '1.6.4');
  r.asked.length = 0;
  const back = await restarted.install('gemini', '1.6.4');
  assert.equal(back.ok, true, back.error);
  assert.equal(r.chosen().bin, r.bin);
  assert.deepEqual(r.asked, []);
});

test('the previous executable must still report the version offered', async t => {
  const r = rig(t, { layout: 'google' });
  const updates = r.checker();
  await updates.check();
  await updates.install('gemini', '1.6.7');
  fs.writeFileSync(r.bin, 'agy 10.0.0');
  const result = await updates.install('gemini', '1.6.4');
  assert.equal(result.ok, false);
  assert.match(result.error, /10\.0\.0/);
  assert.equal(r.chosen().bin, path.join(r.root, '1.6.7', r.exe));
});

test('an environment pin never promises a switch back', async t => {
  const r = rig(t, { latest: '9.0.0' });
  const updates = r.checker({ env: { HARBOR_AGY_BIN: r.bin } });
  const { install } = (await updates.check()).providers.gemini;
  assert.doesNotMatch(install.untried || '', /go back/);
});
