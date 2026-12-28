'use strict';

// WHAT A CODEX WINDOW'S MENUS OFFER. They used to be Claude's: /effort, /fast and
// /output-style in a Codex composer, with the Claude home's skills and MCP
// servers, none of which Codex understands.

const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readDir, isFolder, readFrontmatter } = require('./skill-files.js');

// Codex's own commands, in the order and with the words its `/` popup uses: the
// rows of codex-rs/tui/src/slash_command.rs that 0.177.3 and 0.180.0 both have.
// Re-read that file at every Codex review. Some depend on a feature being on;
// Codex answers one that is off with its own note.
//
// LEFT OUT ON PURPOSE, and still there for anyone who types them: /delete and
// /logout (a chat gone for good, or a plan signed out of every session on it),
// /exit, /app, /daemon, /rc and /tui (each takes the chat out of the pane Harbor
// is driving, or changes how the next one starts), /title (Harbor reads the
// thread's id there), /feedback (sends logs to the maintainers), and what the
// popup hides itself.
const CODEX_BUILTIN_COMMANDS = [
  ['/model', 'choose what model and reasoning effort to use'],
  ['/presets', 'run or save reusable prompts and slash commands'],
  ['/ide', 'include current selection, open files, and other context from your IDE'],
  ['/permissions', 'choose what Codex is allowed to do'],
  ['/keymap', 'remap TUI shortcuts'],
  ['/vim', 'toggle Vim mode for the composer'],
  ['/setup-default-sandbox', 'set up elevated agent sandbox'],
  ['/experimental', 'toggle experimental features'],
  ['/approve', 'approve one retry of a recent auto-review denial'],
  ['/memories', 'configure memory use and generation'],
  ['/skills', 'use skills to improve how Codex performs specific tasks'],
  ['/import', 'import setup, this project, and recent chats from Claude Code'],
  ['/hooks', 'view and manage lifecycle hooks'],
  ['/review', 'review my current changes and find issues'],
  ['/rename', 'rename the current thread'],
  ['/new', 'start a new chat during a conversation'],
  ['/archive', 'archive this session'],
  ['/resume', 'resume a saved chat'],
  ['/fork', 'fork the current chat'],
  ['/worktree', 'start or continue a conversation in a new worktree'],
  ['/init', 'create an AGENTS.md file with instructions for Codex'],
  ['/compact', 'summarize conversation to prevent hitting the context limit'],
  ['/config', 'configure Codex preferences'],
  ['/recap', 'summarize the current conversation now'],
  ['/plan', 'switch to Plan mode'],
  ['/goal', 'set or view the goal for a long-running task'],
  ['/agents', 'open the agent command center'],
  ['/side', 'start a side conversation'],
  ['/copy', 'copy the last response or part of it'],
  ['/export', 'export the conversation as markdown'],
  ['/raw', 'toggle raw scrollback mode for copy-friendly terminal selection'],
  ['/diff', 'show git diff (including untracked files)'],
  ['/mention', 'mention a file'],
  ['/status', 'show current session configuration and token usage'],
  ['/warnings', 'view retained warnings and diagnostic details'],
  ['/cd', 'change the current working directory'],
  ['/pwd', 'show the current working directory'],
  ['/usage', 'view account usage'],
  ['/statusline', 'configure which items appear in the status line'],
  ['/theme', 'choose a syntax highlighting theme'],
  ['/pets', 'choose or hide the terminal pet'],
  ['/mcp', 'list MCP tools'],
  ['/plugins', 'browse plugins'],
  ['/ps', 'list background terminals'],
  ['/stop', 'stop all background terminals'],
  ['/clear', 'clear the terminal and start a new chat'],
  ['/subagents', "switch between this session's subagents"],
];

// A skill goes into the draft the way Codex's composer writes it, `$name`. The
// name is the file's own, so a project's skill is offered only under a plain one.
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,63}$/;

// The folders codex reads (codex-rs/ext/skills/src/host_roots.rs), one level deep
// and only the session's own folder of the project ones: a skill this misses can
// still be typed. Codex refuses a SKILL.md without a description, so it is not
// offered here either.
function skillRoots({ codexHome, cwd, homedir = os.homedir }) {
  return [
    ...(codexHome ? [path.join(codexHome, 'skills'), path.join(codexHome, 'skills', '.system')] : []),
    path.join(homedir(), '.agents', 'skills'),
  ].map((dir) => ({ dir, followLinks: true }))
    .concat((cwd ? ['.agents', '.codex'] : []).map((name) => ({ dir: path.join(cwd, name, 'skills'), followLinks: false })));
}

async function codexSkills(options) {
  const found = new Map();
  for (const { dir, followLinks } of skillRoots(options)) {
    const entries = (await readDir(dir)).filter((entry) => !entry.name.startsWith('.'));
    const rows = await Promise.all(entries.map(async (entry) => {
      if (!await isFolder(dir, entry, { followLinks })) return null;
      const front = await readFrontmatter(path.join(dir, entry.name, 'SKILL.md'));
      const name = front?.name || entry.name;
      return front?.description && SKILL_NAME_RE.test(name) ? { name: `$${name}`, source: 'skill', description: front.description } : null;
    }));
    for (const row of rows) if (row && !found.has(row.name)) found.set(row.name, row);
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// The NAMES of a home's MCP servers, from the `[mcp_servers.<name>]` tables of its
// config.toml: no command, address, variable or header leaves this function.
async function codexMcpServers(codexHome) {
  let raw = '';
  try { raw = await fsp.readFile(path.join(codexHome, 'config.toml'), 'utf8'); } catch { return []; }
  const names = new Set();
  for (const match of raw.matchAll(/^\s*\[mcp_servers\.(?:"([^"\]]+)"|([A-Za-z0-9_-]+))\]\s*(?:#.*)?$/gm)) names.add(match[1] || match[2]);
  return [...names].sort();
}

async function codexMenu(options) {
  return {
    commands: [
      ...CODEX_BUILTIN_COMMANDS.map(([name, description]) => ({ name, source: 'built-in', description })),
      ...await codexSkills(options),
    ],
    mcpServers: options.codexHome ? await codexMcpServers(options.codexHome) : [],
  };
}

module.exports = { CODEX_BUILTIN_COMMANDS, codexMenu };
