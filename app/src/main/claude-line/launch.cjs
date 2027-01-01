'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { lineRoot, directory } = require('./paths.cjs');

const FILES = ['.claude-plugin/plugin.json', 'hooks/hooks.json', 'hooks/register.mjs'];

// 2.1.336 introduced the held child APIs. A launcher we cannot identify
// gets the normal terminal, including on machines with their own wrapper.
function supported(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) return false;
  return +m[1] > 2 || (+m[1] === 2 && (+m[2] > 1 || (+m[2] === 1 && +m[3] >= 336)));
}

function versionOf(bin) {
  if (!path.isAbsolute(bin)) return null;
  const real = fs.realpathSync.native(bin);
  // Claude's native install links to a version-named executable.
  const name = path.basename(real).replace(/\.exe$/i, '');
  if (/^\d+\.\d+\.\d+$/.test(name) && path.basename(path.dirname(real)) === 'versions') return name;
  for (const folder of [path.dirname(real), path.dirname(path.dirname(real))]) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
      if (pkg.name === '@anthropic-ai/claude-code') return pkg.version;
    } catch { /* try the parent */ }
  }
  return null;
}

// The CLI writes type declarations where the mod lives and hot-reloads
// edits. Publish an immutable copy in the session store, never in the app,
// the checkout, or a Claude home. Concurrent launches may prepare the same copy.
function modDirectory(env) {
  const data = FILES.map(file => fs.readFileSync(path.join(__dirname, 'mod', file)));
  const hash = createHash('sha256');
  for (const bytes of data) hash.update(bytes);
  const base = lineRoot(env);
  const target = path.join(base, 'input-' + hash.digest('hex').slice(0, 20));
  fs.mkdirSync(directory(env), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(target)) {
    const tmp = fs.mkdtempSync(path.join(base, 'prepare-'));
    try {
      FILES.forEach((file, i) => {
        fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(tmp, file), data[i], { mode: 0o600 });
      });
      fs.renameSync(tmp, target);
    } catch (error) {
      fs.rmSync(tmp, { recursive: true, force: true });
      if (!fs.existsSync(target)) throw error;
    }
  }
  if (FILES.some((file, i) => !fs.readFileSync(path.join(target, file)).equals(data[i]))) return null;
  return target;
}

function prepareClaudeLine({ argv, child, env = process.env, preferences = {}, version }) {
  if (preferences.claudeTerminalInput) return;
  try {
    if (!supported(version ?? versionOf(argv[0]))) return;
    const mod = modDirectory(env);
    if (!mod) return;
    child.HARBOR_LINE_PROCESS = process.execPath;
    child.HARBOR_LINE_COMPANION = path.join(__dirname, 'companion.cjs');
    child.HARBOR_LINE_STORE = require('../../daemon/paths.js').resolvePaths(env).root;
    // Before another option: --plugin-dir takes multiple arguments and
    // must never swallow a first message.
    argv.splice(1, 0, '--plugin-dir', mod);
  } catch { /* unavailable or read-only installation: leave the launch alone */ }
}

module.exports = { prepareClaudeLine, supported, versionOf };
