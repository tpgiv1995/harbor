'use strict';

// A CODEX WINDOW'S MENUS ARE CODEX'S. It was offered Claude's commands (/effort,
// /fast, /output-style, /init "Generate a CLAUDE.md") and the default Claude
// home's skills, plugins and MCP servers. It lists Codex's own commands, its
// home's skills as `$name`, and the MCP server names in its config.toml.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAccountsProvider } = require('../../src/main/providers/accounts.js');
const { createCapabilitiesProvider } = require('../../src/main/providers/capabilities.js');
const { CODEX_BUILTIN_COMMANDS } = require('../../src/main/providers/codex-commands.js');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-caps-codex-'));
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const skill = (dir, folder, front) => put(path.join(dir, folder, 'SKILL.md'), `---\n${front}\n---\nbody\n`);

const claudeHome = path.join(ROOT, '.claude');
const codexHome = path.join(ROOT, '.codex-second');
const userHome = path.join(ROOT, 'user');
const cwd = path.join(ROOT, 'project');
// A Claude home that must not show in a Codex window.
put(path.join(claudeHome, '.claude.json'), JSON.stringify({ mcpServers: { 'claude-only-mcp': {} } }));
put(path.join(claudeHome, 'commands', 'claude-only.md'), '---\ndescription: Claude command.\n---\n');
skill(path.join(claudeHome, 'skills'), 'claude-skill', 'name: claude-skill\ndescription: Claude skill.');
// The Codex home: a skill, one named differently from its folder, one Codex would
// refuse (no description), a bundled one, and one that is a link to elsewhere.
const own = path.join(codexHome, 'skills');
skill(own, 'sketch', 'name: sketch\ndescription: Draw a sketch.');
skill(own, 'folder-name', 'name: renamed\ndescription: >\n  Folded block\n  description.');
skill(own, 'no-description', 'name: no-description');
skill(path.join(own, '.system'), 'bundled', 'name: bundled\ndescription: Ships with Codex.');
skill(path.join(ROOT, 'elsewhere'), 'linked', 'name: linked\ndescription: Lives elsewhere.');
fs.symlinkSync(path.join(ROOT, 'elsewhere', 'linked'), path.join(own, 'linked'), 'junction');
skill(path.join(userHome, '.agents', 'skills'), 'roaming', 'name: roaming\ndescription: From the user folder.');
skill(path.join(cwd, '.agents', 'skills'), 'repo-skill', 'name: repo-skill\ndescription: From the project.');
skill(path.join(cwd, '.agents', 'skills'), 'odd', 'name: odd; and more\ndescription: A name no composer would write.');
fs.symlinkSync(path.join(ROOT, 'elsewhere', 'linked'), path.join(cwd, '.agents', 'skills', 'pointed'), 'junction');
put(path.join(codexHome, 'config.toml'), [
  'model = "gpt-6-sol"', '[mcp_servers.docs]', 'command = "npx"', 'env = { TOKEN = "synthetic-value" }',
  '[mcp_servers."quoted.name"] # a comment', 'url = "http://127.0.0.1:1"', '[mcp_servers.docs.env]', 'X = "y"',
].join('\n'));

const profiles = [
  { id: 'max', provider: 'claude', configHome: claudeHome, isDefault: true },
  { id: 'first', provider: 'codex', configHome: path.join(ROOT, '.codex-first') },
  { id: 'second', provider: 'codex', configHome: codexHome },
];
const menusFor = (sessionMeta) => createCapabilitiesProvider({
  accounts: createAccountsProvider({ history: { sessionMeta }, profiles }), homedir: () => userHome,
});
const unknown = async () => { throw new Error('not indexed'); };

test('a new Codex window lists Codex commands, $skills and its own MCP names, never Claude\'s', async () => {
  // No record yet: what the window says about itself is all there is.
  const caps = await menusFor(unknown).get('pane:42', { provider: 'codex', profileId: 'second', cwd });
  assert.deepEqual([caps.provider, caps.account, caps.home, caps.cwd], ['codex', 'second', codexHome, cwd]);
  const names = caps.commands.map((command) => command.name);
  assert.deepEqual(names.filter((name) => name.startsWith('/')), CODEX_BUILTIN_COMMANDS.map(([name]) => name));
  assert.equal(caps.commands.find((command) => command.name === '/init').description, 'create an AGENTS.md file with instructions for Codex');
  assert.deepEqual(names.filter((name) => name.startsWith('$')), ['$bundled', '$linked', '$renamed', '$repo-skill', '$roaming', '$sketch']);
  assert.equal(caps.commands.find((command) => command.name === '$renamed').description, 'Folded block description.');
  assert.deepEqual(caps.mcpServers, ['docs', 'quoted.name']);
  assert.doesNotMatch(JSON.stringify(caps), /synthetic-value|claude-only|claude-skill/);
  assert.deepEqual([caps.models.families, caps.effort.levels, caps.plugins], [[], [], []]);
});

test('commands that end the chat, sign the plan out or take the pane away are not offered', () => {
  const names = CODEX_BUILTIN_COMMANDS.map(([name]) => name);
  assert.equal(new Set(names).size, names.length);
  for (const left of ['/delete', '/logout', '/exit', '/quit', '/app', '/daemon', '/rc', '/tui', '/title', '/feedback', '/apps', '/debug-config']) {
    assert.ok(!names.includes(left), left);
  }
  for (const claudeOnly of ['/effort', '/fast', '/output-style']) assert.ok(!names.includes(claudeOnly), claudeOnly);
});

test('an indexed Codex session needs no hint, and a hint never outranks its record', async () => {
  const menus = menusFor(async () => ({ provider: 'codex', cwd, configHome: codexHome }));
  for (const hints of [undefined, { provider: 'claude', profileId: 'first', cwd: ROOT }]) {
    const caps = await menus.get('019a0000-0000-7000-8000-000000000000', hints);
    assert.deepEqual([caps.provider, caps.account, caps.cwd], ['codex', 'second', cwd]);
    assert.ok(caps.commands.some((command) => command.name === '$repo-skill'));
  }
});

test('a Cursor window gets no Claude commands, and a Claude window keeps its own', async () => {
  const cursor = await menusFor(unknown).get('pane:9', { provider: 'cursor', cwd });
  assert.deepEqual([cursor.provider, cursor.commands, cursor.models.families], ['cursor', [], []]);
  const claude = await menusFor(unknown).get('pane:8', { provider: 'claude' });
  const names = claude.commands.map((command) => command.name);
  for (const name of ['/effort', '/claude-only', '/claude-skill']) assert.ok(names.includes(name), name);
  assert.ok(!names.some((name) => name.startsWith('$')));
});
