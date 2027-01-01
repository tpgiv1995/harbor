'use strict';

// A Gemini window's menu (2026-12-31): agy's own commands, the skills its `/` menu lists, and its tool servers. What agy
// lists was read off its real menu with one skill of each kind in place. Every path is a scratch folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCapabilitiesProvider } = require('../../src/main/providers/capabilities.js');
const { createAccountsProvider } = require('../../src/main/providers/accounts.js');

const PERSONAL = { id: 'personal', label: 'Personal', letter: 'P', provider: 'claude', configHome: '/h', isDefault: true };
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'gemini-menu-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function account(t) {
  const root = tmp(t);
  const gemini = path.join(root, 'account', '.gemini');
  const repo = path.join(root, 'repo');
  const cwd = path.join(repo, 'packages', 'app');
  const skill = (dir, front) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\n${front}\n---\nDo it.\n`);
  };
  const own = (name) => path.join(gemini, 'config', 'skills', name);
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  skill(own('folder-name'), 'name: own-name\ndescription: named in its file');
  skill(own('no-name'), 'description: goes by its folder');
  skill(own('kept-back'), 'name: kept-back\ndescription: x\ndisable-slash-command: true');
  skill(own('plan'), 'name: plan\ndescription: never replaces the real one');
  skill(own('logout'), 'name: logout\ndescription: nor one that is left out');
  skill(path.join(root, 'user', '.agents', 'skills', 'shared'), 'name: shared\ndescription: for every tool');
  skill(path.join(cwd, '.agents', 'skills', 'here'), 'name: here\ndescription: in the folder');
  skill(path.join(repo, '.agents', 'skills', 'top'), 'name: top\ndescription: at the top of the repository');
  skill(path.join(root, '.agents', 'skills', 'outside'), 'name: outside\ndescription: above the repository');
  skill(path.join(cwd, '.claude', 'skills', 'claudes'), 'name: claudes\ndescription: not one agy reads');
  skill(path.join(gemini, 'config', 'plugins', 'on', 'skills', 'from-plugin'), 'name: from-plugin\ndescription: x');
  skill(path.join(gemini, 'config', 'plugins', 'off', 'skills', 'from-off'), 'name: from-off\ndescription: x');
  fs.writeFileSync(path.join(gemini, 'config', 'config.json'), JSON.stringify({ plugins: { off: { enabled: false } } }));
  fs.writeFileSync(path.join(gemini, 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: {
    portal: { command: 'node', args: ['secret-argument'], env: { TOKEN: 'secret-token' } }, resting: { serverUrl: 'https://x', disabled: true },
  } }));
  fs.writeFileSync(path.join(cwd, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers: { local: { command: 'x' } } }));
  return { cwd, home: path.join(root, 'account'), homedir: () => path.join(root, 'user') };
}

test('the menu is agy\'s own commands, the skills its menu lists, and its tool servers', async (t) => {
  const m = account(t);
  const accounts = { resolveSession: async (id) => ({ provider: 'gemini', account: 'gem', home: m.home, meta: { id, cwd: m.cwd, provider: 'gemini' } }) };
  const menu = await createCapabilitiesProvider({ accounts, homedir: m.homedir }).get('g');
  assert.deepEqual([menu.provider, menu.account, menu.cwd], ['gemini', 'gem', m.cwd]);
  const names = menu.commands.map((row) => row.name);
  for (const name of ['/plan', '/goal', '/compact', '/btw', '/clear', '/help']) assert.ok(names.includes(name), name);
  for (const name of ['/resume', '/model', '/effort', '/logout', '/upgrade', '/config', '/permissions', '/statusline', '/keybindings', '/exit', '/output-style']) {
    assert.ok(!names.includes(name), `${name} is not offered`);
  }
  assert.deepEqual(menu.commands.filter((row) => row.source !== 'built-in').map((row) => `${row.name} ${row.source}`),
    ['/from-plugin plugin', '/here project', '/no-name skill', '/own-name skill', '/shared skill', '/top project']);
  assert.equal(names.length, new Set(names).size);
  assert.match(menu.commands.find((row) => row.name === '/plan').description, /before any change/);
  assert.deepEqual(menu.mcpServers, ['local', 'portal']);
  assert.ok(!JSON.stringify(menu).includes('secret'), 'names only');
  assert.deepEqual(menu.plugins.map(({name, enabled}) => [name, enabled]), [['off', false], ['on', true]]);
  assert.deepEqual([menu.effort.levels, menu.fastMode.available], [[], false]);
  assert.equal(typeof menu.dynamicWorkflow.keyword, 'string', 'the field shape consumers read is intact');
});

test('without a folder or a set-up account it is agy\'s commands alone; Claude\'s and Cursor\'s menus stay their own', async (t) => {
  const root = tmp(t);
  const accounts = { resolveSession: async (id) => ({ provider: id, account: null, home: root, meta: { id } }) };
  const caps = createCapabilitiesProvider({ accounts, homedir: () => root });
  const gemini = await caps.get('gemini');
  assert.ok(gemini.commands.length > 20 && gemini.commands.every((row) => row.source === 'built-in'));
  assert.deepEqual(gemini.mcpServers, []);
  assert.deepEqual((await caps.get('cursor')).commands, []);
  assert.ok((await caps.get('claude')).commands.some((row) => row.name === '/output-style'));
});

test('a Gemini window is looked up in its own Google account', async () => {
  const root = path.resolve('/u');
  const second = path.join(root, 'second');
  const profiles = [PERSONAL, { id: 'g1', provider: 'gemini', configHome: root, isDefault: true }, { id: 'g2', provider: 'gemini', configHome: second }];
  const meta = { known: { id: 'known', provider: 'gemini', profileId: 'g2', configHome: second } };
  const accounts = createAccountsProvider({ history: { sessionMeta: async (id) => meta[id] || null }, profiles, homedir: () => root });
  const at = async (id, profileId) => { const found = await accounts.resolveSession(id, { provider: 'gemini', profileId }); return [found.provider, found.account, found.home]; };
  assert.deepEqual(await at('known', 'g1'), ['gemini', 'g2', second], 'its record outranks the window');
  assert.deepEqual(await at('new', 'g2'), ['gemini', 'g2', second], 'a new window says which account it has');
  assert.deepEqual(await at('new', 'personal'), ['gemini', 'g1', root], 'never another provider\'s');
  const none = createAccountsProvider({ history: { sessionMeta: async () => null }, profiles: [PERSONAL], homedir: () => root });
  assert.equal((await none.resolveSession('x', { provider: 'gemini' })).home, root);
});

test('agy 1.6.7 sees a non-colocated .jj parent, but skips nested versions in /skills', async t => {
  const m = account(t);
  const repo = path.resolve(m.cwd, '../..');
  fs.renameSync(path.join(repo, '.git'), path.join(repo, '.jj'));
  fs.mkdirSync(path.join(repo, '.jj', 'repo'));
  const version = path.join(m.cwd, '.agents/skills/here/1.0.0');
  fs.mkdirSync(version);
  fs.renameSync(path.join(version, '../SKILL.md'), path.join(version, 'SKILL.md'));
  const { geminiMenu } = require('../../src/main/providers/gemini-commands.js');
  const { commands } = await geminiMenu({ ...m, accountRoot: m.home });
  assert.deepEqual(commands.filter(c => c.source === 'project').map(c => c.name), ['/top']);
});
