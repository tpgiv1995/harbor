'use strict';

// The text half of a release (scripts/release.js): which version comes next, what the change
// list says about it, and the words on the download page. No git and no network, so it is tested.

const HEAD = '## Unreleased';

// The part of the change list under one "## " heading, without the heading.
function section(changelog, heading) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line === heading || line.startsWith(`${heading} (`));
  if (start < 0) return null;
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
}

const bullets = (text) => (text || '').split('\n').filter((line) => line.startsWith('- ')).length;

// How many changes people can see have not been in an installer yet.
const waiting = (changelog) => bullets(section(changelog, HEAD));

// The next number. A major version is a decision, never a default, so it has to be named.
function nextVersion(current, asked) {
  const now = current.split('.').map(Number);
  if (now.length !== 3 || now.some((n) => !Number.isInteger(n))) throw new Error(`cannot read the version ${current}`);
  if (!asked) return `${now[0]}.${now[1]}.${now[2] + 1}`;
  const next = String(asked).split('.').map(Number);
  if (next.length !== 3 || next.some((n) => !Number.isInteger(n) || n < 0)) throw new Error(`${asked} is not a version such as 0.3.0`);
  const step = next.map((n, index) => n - now[index]).find((n) => n !== 0) || 0;
  if (step <= 0) throw new Error(`${asked} does not come after ${current}`);
  return next.join('.');
}

// "Unreleased" becomes the version, and a new empty "Unreleased" stands above it.
function giveVersion(changelog, version, date) {
  if (!waiting(changelog)) throw new Error('nothing stands under Unreleased');
  if (section(changelog, `## ${version}`) !== null) throw new Error(`${version} already has its own heading`);
  const eol = changelog.includes('\r\n') ? '\r\n' : '\n';
  return changelog.replace(/^## Unreleased(?=\r?$)/m, () => `${HEAD}${eol}${eol}## ${version} (${date})`);
}

// What the download page says is new: the Highlights when the version has them, else all of it.
function whatsNew(changelog, version) {
  const text = section(changelog, `## ${version}`);
  if (text === null) throw new Error(`the change list has no heading for ${version}`);
  const marked = text.split(/^### /m).find((part) => part.startsWith('Highlights'));
  return (marked ? marked.slice('Highlights'.length) : text).trim();
}

const files = (version) => ({
  windows: `Harbor-Setup-${version}-x64.exe`,
  macArm: `Harbor-${version}-arm64.dmg`,
  macIntel: `Harbor-${version}-x64.dmg`,
  appImage: `Harbor-${version}-linux-x86_64.AppImage`,
  deb: `Harbor-${version}-linux-amd64.deb`,
});

function downloadPage(changelog, version, repo) {
  const f = files(version);
  return `## Download

| Platform | File |
|---|---|
| Windows (x64) | \`${f.windows}\` |
| macOS, Apple Silicon | \`${f.macArm}\` |
| macOS, Intel | \`${f.macIntel}\` |
| Linux (x86_64) | \`${f.appImage}\` or \`${f.deb}\` |

You need at least one installed, signed-in agent CLI (Claude Code, Codex, Cursor or Google's Antigravity CLI for Gemini); the README lists the requirements. To update, install the new version over the old one.

**What was checked:** the Windows installer was unpacked and launched in an isolated profile before release: it opened, started its own session daemon and rendered its views. The macOS and Linux files were built by CI and have not been launched on real hardware. Reports are welcome.

**These installers are not code-signed**, so the OS warns first:

- **Windows**: SmartScreen shows "Windows protected your PC". Choose "More info", then "Run anyway".
- **macOS**: right-click the app and choose Open, or run \`xattr -dr com.apple.quarantine /Applications/Harbor.app\`.
- **Linux**: \`chmod +x\` the AppImage before running it.

## What's new

${whatsNew(changelog, version)}

The full list is in [CHANGELOG.md](https://github.com/${repo}/blob/v${version}/CHANGELOG.md).
`;
}

// Asks again when GitHub gave no answer at all; an answer, a refusal too, is taken as it is.
const NO_ANSWER_RE = /timeout|timed out|connection (?:was |attempt )?(?:reset|refused|failed|aborted)|no such host|unexpected EOF|error connecting to|HTTP 5\d\d/i;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function answered(ask, { tries = 6, ms = 10_000, sleep = pause, again = () => {} } = {}) {
  for (let n = 1; ; n += 1) {
    const got = ask();
    if (got.status === 0 || n >= tries || !NO_ANSWER_RE.test(got.stderr || '')) return got;
    again();
    sleep(ms);
  }
}

module.exports = { answered, downloadPage, files, giveVersion, nextVersion, section, waiting, whatsNew };
