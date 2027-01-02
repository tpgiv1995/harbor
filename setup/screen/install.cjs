'use strict';

// Run from a source checkout on Windows. Registration starts no screen tool.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { DESKDIVE, APPDESK } = require('../../app/src/main/screen/host.cjs');
const { sharedDataDir } = require('../../app/src/shared/tasks-file.cjs');

const archiveHash = '87f4403df4c82e10c890abe1c32ebd64fa3e3fb4b57b97002eb52a923bbed8b1';
const args = process.argv.slice(2);
function opt(key, fallback) {
  if (!args.includes(key)) return fallback;
  const item = args[args.indexOf(key) + 1];
  if (!item || item.startsWith('--')) throw new Error('Missing value for ' + key);
  return path.resolve(item);
}
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const verify = (file, hash) => {
  if (!file || digest(file) !== hash) throw new Error('Check the installation file and its version.');
};
function save(file, contents) {
  const next = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  fs.writeFileSync(next, contents, { flag: 'wx', mode: 0o600 });
  fs.renameSync(next, file);
}
function register(registry, entry) {
  const previous = fs.readFileSync(registry);
  const config = JSON.parse(previous.toString('utf8').replace(/^\uFEFF/, ''));
  if (!config.servers || Array.isArray(config.servers)) throw new Error('Expected a portal registry with a servers object.');
  const prior = config.servers.screen;
  if (prior && prior.args?.[0] !== entry.args[0]) throw new Error('The portal already has a different screen server.');
  if (JSON.stringify(prior) === JSON.stringify(entry)) return;
  config.servers.screen = entry;
  if (!previous.equals(fs.readFileSync(registry))) throw new Error('Registry changed during setup.');
  fs.copyFileSync(registry, registry + '.' + Date.now() + '.bak', fs.constants.COPYFILE_EXCL);
  save(registry, JSON.stringify(config, null, 2) + '\n');
}
function install() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requires Windows x64.');
  const home = sharedDataDir();
  const dest = opt('--destination', path.join(home, 'screen'));
  const registry = opt('--registry', path.join(os.homedir(), '.mcp-portal', 'registry.json'));
  const client = path.join(dest, 'screen-mcp.cjs');
  fs.mkdirSync(dest, { recursive: true });
  if (!fs.existsSync(registry)) throw new Error('Set up the shared portal first.');
  let settings;
  if (!args.includes('--portal-only')) {
    const archive = opt('--archive'), appdesk = opt('--appdesk');
    verify(archive, archiveHash);
    verify(appdesk, APPDESK);
    const target = path.join(dest, 'deskdive-0.5.2');
    const deskdive = path.join(target, 'deskdive.exe');
    const system = process.env.SystemRoot;
    const options = { cwd: dest, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 };
    if (!fs.existsSync(target)) {
      execFileSync(path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:ARCHIVE -DestinationPath $env:DEST'],
        { ...options, windowsHide: true, env: { ...process.env, ARCHIVE: archive, DEST: target } });
    }
    verify(deskdive, DESKDIVE);
    const fx = path.join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
    const guard = path.join(dest, 'WindowGuard.exe');
    const references = ['System.Windows.Forms', 'System.Drawing', 'System.Web.Extensions',
      path.join(fx, 'System.Runtime'), path.join(fx, 'System.Runtime.WindowsRuntime'),
      ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map(r => path.join(fx, 'WPF', r))];
    const metadata = ['Foundation', 'Media', 'Graphics', 'Globalization', 'Storage']
      .map(name => '/r:' + path.join(system, 'System32', 'WinMetadata', 'Windows.' + name + '.winmd'));
    execFileSync(path.join(fx, 'csc.exe'), ['/nologo', '/optimize+', '/target:winexe', '/platform:x64',
      ...references.map(r => '/r:' + r + '.dll'), ...metadata, '/out:' + guard,
      path.join(__dirname, 'WindowGuard.cs'), path.join(__dirname, 'RemoteLabel.cs')], { ...options, windowsHide: true });
    fs.mkdirSync(home, { recursive: true });
    const file = path.join(home, 'screen.json');
    const policy = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    const exclude = [...new Set([...(policy.exclude || []), ...args.filter(a => a.startsWith('--exclude=')).map(a => a.slice(10))])];
    const remote = [...new Set([...(policy.remote || []), ...args.filter(a => a.startsWith('--remote=')).map(a => a.slice(9))])];
    settings = { file, body: { ...policy, exclude, remote, appdesk, deskdive, guard, guardHash: digest(guard) } };
  }
  save(client, fs.readFileSync(path.join(__dirname, '../../app/src/shared/screen-mcp.cjs')));
  register(registry, { type: 'stdio', command: process.execPath, args: [client] });
  if (settings) save(settings.file, JSON.stringify(settings.body, null, 2) + '\n');
  console.log(settings ? 'Installed screen control. Restart Harbor and open a new session.' : 'Registered the portal client only.');
}
try { install(); } catch (e) { console.error(e.message); process.exitCode = 1; }
