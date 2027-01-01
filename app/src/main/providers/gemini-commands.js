'use strict';

// WHAT A GEMINI WINDOW'S MENUS OFFER: Antigravity's own commands, the skills its `/` menu lists, and the names of its tool
// servers. The phone gets the same list.
//
// The built-in rows come from the menu of agy 1.6.4 and 1.6.7 on a paid plan (53 rows, the same in both, read off the screen
// on 2026-12-31). It is a list of what is ALLOWED, so a command a later version adds is not offered before somebody has
// looked at it. Anything left out can still be typed.
//
// LEFT OUT ON PURPOSE:
//   /resume                            the session list starts the destination with its own mode and folders
//   /logout, /upgrade, /credits         sign the account out, or open a page that sells
//   /model, /effort                     become the account's default for every new session; the window's model button changes
//                                       them for this session and puts the default back (gemini-switch.js)
//   /config, /permissions, /statusline  change what Harbor starts the session with; without its status line a session stops
//                                       telling Harbor its model, its usage and what still runs
//   /theme, /title, /thinking           the account's look, for every session
//   /keybindings                        opens an editor that no key Harbor sends closes
//   /exit, /detach, /remote-control     take the conversation out of the pane Harbor drives, or let others in
//   /plugin, /projects                  install things, or move the session to another project
//   /voice, /record, /feedback          need a microphone in agy; send words to Google
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readDir, isFolder, readFrontmatter } = require('./skill-files.js');

const GEMINI_BUILTIN_COMMANDS = [
  ['/plan', 'plan first: explore, ask, and draft a plan before any change'],
  ['/goal', 'run until the goal is completely finished'],
  ['/grill-me', 'be interviewed one question at a time to agree on a plan'],
  ['/compact', 'summarize the conversation to free its context; words after it are the next message'],
  ['/btw', 'ask a side question without interrupting the current task'],
  ['/clear', 'start a new conversation in this window'],
  ['/fork', 'branch the conversation at this point'],
  ['/rewind', 'go back to an earlier message; takes back the file changes Gemini made since, too'],
  ['/rename', 'rename this conversation'],
  ['/diff', 'view uncommitted changes and the changes of each turn'],
  ['/copy', 'copy the last answer; /copy 2 the one before'],
  ['/artifact', 'view and review plans and other artifacts'],
  ['/agents', 'see its helper agents and the custom ones'],
  ['/tasks', 'view background tasks'],
  ['/swarm', 'several agents in parallel on one task (uses a lot of quota)'],
  ['/teamwork', 'a team of agents for large projects (paid plans)'],
  ['/boost', 'several agents reasoning on one hard problem (paid plans)'],
  ['/run-workflow', 'write and run a script that directs many agents'],
  ['/browser', 'hand a web task to a browser agent'],
  ['/schedule', 'run an instruction later, once or on a schedule'],
  ['/context', 'show what fills the context window'],
  ['/usage', 'view how much of the model quota is used'],
  ['/skills', 'list the skills; /skills reload reads them again'],
  ['/mcp', 'manage tool servers'],
  ['/hooks', 'see the hooks that run on tool calls'],
  ['/learn', 'turn corrections from this session into a rule or a skill'],
  ['/add-dir', 'add a folder to the workspace'],
  ['/open', 'open a file, or see the ones opened and edited'],
  ['/agy-customizations', 'have it create or fix rules, skills, plugins, hooks and servers'],
  ['/antigravity-guide', 'ask how Antigravity itself works'],
  ['/changelog', 'show what changed in each version'],
  ['/help', 'show its commands and keys'],
];

// A skill never replaces one of agy's own commands, listed above or not.
const TAKEN = new Set([...GEMINI_BUILTIN_COMMANDS.map(([name]) => name), ...`/logout /upgrade /credits /model /effort /config /settings
  /permissions /statusline /theme /title /thinking /keybindings /exit /quit /detach /remote-control /plugin /plugins /projects /voice
  /record /feedback /resume /new /branch /undo /switch /conversation /quota /credentials /creds`.split(/\s+/)]);
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,63}$/;
const MAX_PARENTS = 40;

// The session's folder and its parents up to the repository's own (agy's rule); without a repository, only the folder.
async function projectFolders(cwd) {
  const folders = [];
  for (let dir = path.resolve(cwd); folders.length < MAX_PARENTS; dir = path.dirname(dir)) {
    folders.push(dir);
    for (const marker of ['.git', '.jj']) {
      if (await fsp.stat(path.join(dir, marker)).then(() => true, () => false)) return folders;
    }
    if (path.dirname(dir) === dir) break;
  }
  return folders.slice(0, 1);
}

async function readJson(file) {
  try { return JSON.parse((await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/, '')); } catch { return null; }
}

// Disabled installs belong in the list, but supply neither skills nor servers.
async function installedPlugins(geminiDir) {
  const dir = path.join(geminiDir, 'config', 'plugins');
  const known = (await readJson(path.join(geminiDir, 'config', 'config.json')))?.plugins || {};
  const out = [];
  for (const entry of await readDir(dir)) {
    if (!entry.name.startsWith('.') && await isFolder(dir, entry, { followLinks: true })) {
      out.push({ name: entry.name, marketplace: 'Gemini', enabled: known[entry.name]?.enabled !== false });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// The folders agy reads, in the order in which a name counts (its skills page; the menu itself was read with one skill in
// each). A project's own links are not followed: whoever wrote the repository chose where they point.
async function skillFolders({ geminiDir, cwd, homedir, plugins }) {
  const project = cwd ? await projectFolders(cwd) : [];
  return [
    ...project.flatMap((dir) => ['.agents', '.agent'].map((name) => ({ dir: path.join(dir, name, 'skills'), source: 'project', followLinks: false }))),
    ...[path.join(geminiDir, 'config', 'skills'), path.join(homedir(), '.agents', 'skills'), path.join(geminiDir, 'antigravity-cli', 'skills'), path.join(geminiDir, 'skills')]
      .map((dir) => ({ dir, source: 'skill', followLinks: true })),
    ...plugins.map((dir) => ({ dir: path.join(dir, 'skills'), source: 'plugin', followLinks: true })),
  ];
}

async function geminiSkills(options) {
  const found = new Map();
  for (const { dir, source, followLinks } of await skillFolders(options)) {
    const rows = await Promise.all((await readDir(dir)).filter((entry) => !entry.name.startsWith('.')).map(async (entry) => {
      if (!await isFolder(dir, entry, { followLinks })) return null;
      // agy 1.6.7 lists only direct SKILL.md files in /skills and /, even with SemVer and stable subfolders.
      const front = await readFrontmatter(path.join(dir, entry.name, 'SKILL.md'));
      const name = front?.name || entry.name;
      return front && !front.hidden && SKILL_NAME_RE.test(name) ? { name: `/${name}`, source, description: front.description } : null;
    }));
    for (const row of rows) if (row && !TAKEN.has(row.name.toLowerCase()) && !found.has(row.name)) found.set(row.name, row);
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Names only: no command, address, variable or header leaves this function. A server switched off is not one it has.
async function geminiMcpServers({ geminiDir, cwd, plugins }) {
  const names = new Set();
  for (const file of [path.join(geminiDir, 'config', 'mcp_config.json'), ...(cwd ? [path.join(cwd, '.agents', 'mcp_config.json')] : []),
    ...plugins.map((dir) => path.join(dir, 'mcp_config.json'))]) {
    const servers = (await readJson(file))?.mcpServers;
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) continue;
    for (const [name, server] of Object.entries(servers)) if (server?.disabled !== true) names.add(name);
  }
  return [...names].sort();
}

// The folders of the plugins that are switched on.
const pluginDirs = (geminiDir, plugins) => plugins.filter((plugin) => plugin.enabled).map((plugin) => path.join(geminiDir, 'config', 'plugins', plugin.name));

// `accountRoot` is the folder of the Google account: the user's own, or the one its profile names (gemini-config.js).
async function geminiMenu({ accountRoot = null, cwd = null, homedir = os.homedir } = {}) {
  const geminiDir = path.join(accountRoot || homedir(), '.gemini');
  const plugins = await installedPlugins(geminiDir);
  const options = { geminiDir, cwd, homedir, plugins: pluginDirs(geminiDir, plugins) };
  const [skills, mcpServers] = await Promise.all([geminiSkills(options), geminiMcpServers(options)]);
  return { plugins, commands: [...GEMINI_BUILTIN_COMMANDS.map(([name, description]) => ({ name, source: 'built-in', description })), ...skills], mcpServers };
}

// What the Connections panel reads for one account and folder (gemini-mcp.js).
async function geminiServerContext({ accountRoot = null, cwd = null, homedir = os.homedir } = {}) {
  const geminiDir = path.join(accountRoot || homedir(), '.gemini');
  return { account: accountRoot, geminiDir, cwd, plugins: pluginDirs(geminiDir, await installedPlugins(geminiDir)) };
}

module.exports = { GEMINI_BUILTIN_COMMANDS, geminiMenu, geminiServerContext };
