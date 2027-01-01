'use strict';

// GOOGLE'S ANTIGRAVITY CLI (`agy`) IN THE UPDATES LIST: which version there is, what it changes, and putting it in when
// somebody clicks Install (2026-12-31). cli-updates.js owns the list, the snapshot, and the history.
//
// WHY HARBOR DOES NOT RUN `agy update`: it replaces the one program under every open window, a user measured it cutting a
// 330 MB download off after ten minutes, and there is no way back. Harbor keeps every version in a folder of its own and
// writes which one it starts into ~/.harbor/gemini.json, the file every launch reads:
//
//     <root>\1.6.4\agy.exe    <root>\1.6.7\agy.exe        gemini.json { "bin": "<root>\\1.6.7\\agy.exe" }
//
// An open window goes on with the program it started. Going back is the same step with the older folder. `root` is the
// folder the running copy's version folder lies in; a copy that lies anywhere else (Google's own installer has one place)
// is left alone, and Harbor's versions go to ~/.harbor/antigravity.
//
// WHAT IS CHECKED BEFORE ANYTHING IS SWITCHED: the address is Google's own download store, the file has the SHA-512 of
// Google's manifest, Windows calls its signature valid and Google LLC's, and it says the version that was asked for. The
// manifest names the newest version alone, so a click for another one is refused, never quietly given something else.
const crypto = require('node:crypto');
const path = require('node:path');
const { nativeAgy, resolveGeminiConfig, geminiConfigFrom, savedFile, parseSaved, AGY_NO_UPDATE_ENV } = require('./gemini-config.js');

const MANIFESTS = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/';
const DOWNLOADS = 'https://storage.googleapis.com/antigravity-public/';
const RELEASES = 'https://api.github.com/repos/google-antigravity/antigravity-cli/releases';
// The newest version Harbor's permission cards, message box, and status line were tried on, for real. Raise it with the
// screens of that version in test/fixtures (docs/claude/providers.md).
const TRIED_ON = '1.6.7';
const VERSION_RE = /^\d+(?:\.\d+){1,3}$/;
// A download that brings nothing for this long has stopped. There is no limit on the whole: a slow line is not a failure.
const SILENCE_MS = 60_000;

const byNumber = (a, b) => {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};

function platformName(platform = process.platform, arch = process.arch) {
  const os = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[platform];
  const chip = { x64: 'amd64', arm64: 'arm64' }[arch];
  return os && chip ? `${os}_${chip}` : null;
}

// GitHub's releases, tagged with the bare version. Newest first.
function parseGeminiReleases(releases) {
  return (Array.isArray(releases) ? releases : []).filter((release) => release && !release.prerelease && !release.draft && VERSION_RE.test(String(release.tag_name || '').replace(/^v/, '')))
    .map((release) => ({
      version: String(release.tag_name).replace(/^v/, ''),
      lines: String(release.body || '').split(/\r?\n/).map((line) => /^\s*[-*]\s+(.*\S)\s*$/.exec(line)?.[1]).filter(Boolean),
    })).sort((a, b) => byNumber(b.version, a.version));
}

function createGeminiRelease({ env, home, platform = process.platform, arch = process.arch, fs, fsp, execFile, fetchImpl, getJson, configuredBin = () => null, log = () => {}, silenceMs = SILENCE_MS }) {
  const exe = platform === 'win32' ? 'agy.exe' : 'agy';
  const file = savedFile(home);
  const saved = async () => { try { return parseSaved(await fsp.readFile(file, 'utf8')); } catch { return null; } };
  const isFile = async (target) => fsp.stat(target).then((stat) => (stat.isFile() ? stat : null), () => null);

  // The program's own word, asked once for each file as it is: its folder's name can be wrong (agy can replace itself).
  const said = new Map();
  async function versionOf(bin, refresh = false) {
    const stat = await isFile(bin);
    if (!stat) return null;
    const key = `${bin}|${stat.size}|${stat.mtimeMs}`;
    if (refresh || !said.has(key)) {
      const { stdout } = await execFile(nativeAgy(bin, platform), ['--version'], { windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024, env: { ...env, ...AGY_NO_UPDATE_ENV } });
      const version = String(stdout || '').trim().split(/\s+/).at(-1);
      if (!VERSION_RE.test(version)) throw new Error('agy did not say its version');
      said.set(key, version);
    }
    return said.get(key);
  }

  // The copy a launch starts, who chose it, and the folder its versions lie in.
  async function where() {
    const options = { env, home, platform, io: fsp, configuredBin: configuredBin('gemini') };
    const resolved = await resolveGeminiConfig(options);
    const { bin } = resolved || geminiConfigFrom({ ...options, saved: await saved() });
    const folder = path.dirname(bin);
    const versioned = VERSION_RE.test(path.basename(folder)) && path.basename(bin).toLowerCase() === exe;
    return { bin, pinned: Boolean(String(env.HARBOR_AGY_BIN || env.HARBOR_GEMINI_BIN || '').trim()), present: Boolean(resolved),
      root: versioned ? path.dirname(folder) : path.join(home, '.harbor', 'antigravity') };
  }

  // The newest version below the running one that still lies beside it.
  async function older(root, version) {
    const names = (await fsp.readdir(root).catch(() => [])).filter((name) => VERSION_RE.test(name) && version && byNumber(name, version) < 0).sort(byNumber);
    for (const name of names.reverse()) if (await isFile(path.join(root, name, exe))) return name;
    return null;
  }

  // Google's installer keeps one executable outside the numbered folders.
  async function previousCopy(at, version) {
    const pin = await saved();
    const prior = pin?.previous;
    if (pin?.bin !== at.bin || !version || typeof prior?.version !== 'string' || !VERSION_RE.test(prior.version) ||
        byNumber(prior.version, version) >= 0 || typeof prior.bin !== 'string' || !path.isAbsolute(prior.bin)) return null;
    return prior;
  }

  async function detect() {
    const at = await where();
    if (!at.present) return { method: 'antigravity', ...at, version: null, back: null };
    const version = await versionOf(at.bin);
    const prior = !at.pinned && await previousCopy(at, version);
    const back = prior && await isFile(prior.bin) ? prior.version : null;
    return { method: 'antigravity', ...at, version, back: at.pinned ? null : back || await older(at.root, version) };
  }

  async function manifest() {
    const name = platformName(platform, arch);
    if (!name) throw new Error(`Google publishes no Antigravity CLI for ${platform} ${arch}`);
    const body = await getJson(`${MANIFESTS}${name}.json`);
    if (!VERSION_RE.test(body?.version || '') || !/^[0-9a-f]{128}$/i.test(body.sha512 || '') || !String(body.url || '').startsWith(DOWNLOADS)) throw new Error('Google\'s version file did not read as expected');
    return body;
  }

  async function notes(installed) {
    const sections = [];
    for (let page = 1; page <= 5; page += 1) {
      const releases = await getJson(`${RELEASES}?per_page=30&page=${page}`, { Accept: 'application/vnd.github+json' });
      sections.push(...parseGeminiReleases(releases));
      if (releases.length < 30 || sections.some((section) => byNumber(section.version, installed) <= 0)) break;
    }
    return sections;
  }

  async function download({ url, sha512 }, target, onProgress) {
    const stop = new AbortController();
    let timer = null;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), silenceMs); };
    alive();
    const hash = crypto.createHash('sha512');
    let received = 0;
    try {
      const response = await fetchImpl(url, { signal: stop.signal });
      if (!response.ok || !response.body) throw new Error(`Google answered HTTP ${response.status}`);
      const total = Number(response.headers?.get?.('content-length')) || null;
      const handle = await fsp.open(target, 'w');
      try {
        for await (const chunk of response.body) {
          alive();
          hash.update(chunk);
          await handle.write(chunk);
          received += chunk.length;
          onProgress({ received, total });
        }
      } finally { await handle.close(); }
    } catch (error) {
      if (stop.signal.aborted) throw new Error(`the download stopped after ${Math.round(received / 1e6)} MB`);
      throw error;
    } finally { clearTimeout(timer); }
    if (hash.digest('hex') !== sha512.toLowerCase()) throw new Error('the download is not the file Google\'s checksum names, so it was thrown away');
  }

  // Windows' own judgement of the signature. The path goes in the environment, never into the command.
  async function signedByGoogle(target) {
    if (platform !== 'win32') return;
    const { stdout } = await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$s = Get-AuthenticodeSignature -LiteralPath $env:HARBOR_CHECK_FILE; "$($s.Status)|$($s.SignerCertificate.Subject)"'],
    { windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024, env: { ...env, HARBOR_CHECK_FILE: target } });
    if (!/^Valid\|CN=Google LLC,/.test(String(stdout || '').trim())) throw new Error('Windows does not call its signature valid and Google\'s, so it was thrown away');
  }

  // One version in its own folder: made beside it under another name and moved there when everything about it is right.
  async function place(root, release, onProgress) {
    const folder = path.join(root, release.version);
    const making = path.join(root, `.${release.version}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
    await fsp.mkdir(making, { recursive: true });
    try {
      const packed = /\.tar\.gz$/i.test(new URL(release.url).pathname);
      const fetched = path.join(making, packed ? 'agy.tar.gz' : exe);
      await download(release, fetched, onProgress);
      const program = path.join(making, exe);
      if (packed) {
        await execFile('tar', ['-xzf', fetched, '-C', making], { windowsHide: true, timeout: 5 * 60_000 });
        await fsp.rename(path.join(making, 'antigravity'), program);
        await fsp.rm(fetched, { force: true });
        await fsp.chmod(program, 0o755);
      }
      await signedByGoogle(program);
      const version = await versionOf(program);
      if (version !== release.version) throw new Error(`the program says it is ${version}, not ${release.version}`);
      await fsp.rename(making, folder);
    } catch (error) {
      await fsp.rm(making, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    return path.join(folder, exe);
  }

  // gemini.json keeps whatever else it holds.
  async function start(bin, previous) {
    let text = null;
    try { text = await fsp.readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (text !== null && !parseSaved(text)) throw new Error(`${file} does not read as JSON, so it was left as it is`);
    const next = `${file}.${process.pid}.tmp`;
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(next, `${JSON.stringify({ ...parseSaved(text), bin, previous }, null, 2)}\n`);
    await fsp.rename(next, file);
  }

  // Only in Harbor's own folder, where nothing else counts on a version: all but the running one and the one before it.
  async function tidy(root, keep) {
    if (path.resolve(root) !== path.resolve(home, '.harbor', 'antigravity')) return;
    for (const name of await fsp.readdir(root).catch(() => [])) {
      // Windows does not let go of a program that a window still runs; the next install finds it free.
      if (VERSION_RE.test(name) && !keep.includes(name)) await fsp.rm(path.join(root, name), { recursive: true, force: true }).catch((error) => log(`gemini: ${name} stays for now: ${error.message}`));
    }
  }

  async function install(target, { onProgress = () => {} } = {}) {
    const at = await where();
    if (at.pinned) throw new Error('HARBOR_AGY_BIN names the copy to start, and Harbor does not change that');
    const from = at.present ? await versionOf(at.bin) : null;
    const prior = await previousCopy(at, from);
    const returning = prior?.version === target;
    const ready = returning ? prior.bin : path.join(at.root, target, exe);
    let bin = ready;
    if (returning || await isFile(ready)) {
      if (returning) await signedByGoogle(ready);
      const version = await versionOf(ready, returning);
      if (!version) throw new Error('The previous Gemini copy is missing. Check for updates again.');
      if (version !== target) throw new Error(`the copy in ${path.dirname(ready)} says it is ${version}, not ${target}`);
    } else {
      const release = await manifest();
      if (release.version !== target) throw new Error(`Google offers ${release.version} now, not ${target}. Check again, then install`);
      bin = await place(at.root, release, onProgress);
    }
    await start(bin, from ? { bin: at.bin, version: from } : undefined);
    await tidy(at.root, [target, from]);
    return { from, bin };
  }

  return { detect, latest: async () => (await manifest()).version, notes, install };
}

module.exports = { createGeminiRelease, parseGeminiReleases, platformName, TRIED_ON };
