'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createCommandUses, typedIn } = require('../../src/main/providers/command-uses.js');
const { createCapabilitiesProvider } = require('../../src/main/providers/capabilities.js');

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 2);
const claude = (display, daysAgo = 1) => `${JSON.stringify({ display, timestamp: NOW - daysAgo * DAY, sessionId: 's' })}\n`;
const codex = (text, daysAgo = 1) => `${JSON.stringify({ session_id: 's', ts: Math.round((NOW - daysAgo * DAY) / 1000), text })}\n`;

function folder(t, name) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), `harbor-${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a command counts wherever it stands in a prompt, once a prompt, and a path does not', () => {
  assert.deepEqual([...typedIn('[Image #1] /acclimate - then do a light /researchbp. /acclimate')], ['acclimate', 'researchbp']);
  assert.deepEqual([...typedIn('Use `$Astra`, (/dm)')], ['astra', 'dm']);
  assert.deepEqual([...typedIn('C:/dev/acclimate and https://x.y/acclimate 5/dm')], []);
});

test('both histories are counted, only what was added is read again, and a new file is read whole', async (t) => {
  const dir = folder(t, 'uses');
  const homes = ['a', 'b', 'gone'].map((name) => path.join(dir, name));
  for (const home of homes.slice(0, 2)) fs.mkdirSync(home);
  const [a, b] = homes.map((home) => path.join(home, 'history.jsonl'));
  fs.writeFileSync(a, claude('/brief me') + claude('/brief', 200) + 'not json /brief\n' + claude('no command'));
  fs.writeFileSync(b, codex('$brief now') + codex('Use /other'));
  let now = NOW;
  const uses = createCommandUses({ homes: () => [...homes, homes[0]], now: () => now, floorMs: 1000 });
  assert.deepEqual([(await uses.counts())('/brief'), (await uses.counts())('$other'), (await uses.counts())('none')],
    [{ recent: 2, all: 3 }, { recent: 1, all: 1 }, { recent: 0, all: 0 }]);
  const line = claude('/brief again');
  fs.appendFileSync(a, line.slice(0, 20)); // still being written
  now += 1000;
  assert.equal((await uses.counts())('brief').all, 3);
  fs.appendFileSync(a, line.slice(20));
  assert.equal((await uses.counts())('brief').all, 3, 'not read again inside the second');
  now += 1000;
  assert.equal((await uses.counts())('brief').all, 4);
  fs.writeFileSync(a, claude('/other'));
  now += 1000;
  assert.deepEqual([(await uses.counts())('brief').all, (await uses.counts())('other').all], [1, 2]);
});

test('a prompt longer than one read is counted', async (t) => {
  const dir = folder(t, 'uses-long');
  fs.writeFileSync(path.join(dir, 'history.jsonl'), claude(`/brief ${'x'.repeat(2_500_000)}`) + claude('/brief'));
  const uses = createCommandUses({ homes: () => [dir], now: () => NOW });
  assert.equal((await uses.counts())('brief').all, 2);
});

test('the list stands in the order of use, with the often typed skills of the session in it', async (t) => {
  const dir = folder(t, 'uses-menu');
  const home = path.join(dir, '.claude');
  const skill = (name, description) => { fs.mkdirSync(path.join(home, 'skills', name), { recursive: true }); fs.writeFileSync(path.join(home, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n`); };
  fs.mkdirSync(path.join(home, 'commands'), { recursive: true });
  for (const name of ['alpha', 'beta', 'gamma', 'delta']) fs.writeFileSync(path.join(home, 'commands', `${name}.md`), 'x');
  skill('research', `Look it up. ${'And more. '.repeat(40)}`);
  skill('seldom', 'Hardly ever');
  fs.writeFileSync(path.join(home, 'history.jsonl'), claude('/gamma').repeat(5) + claude('/research').repeat(4) + claude('/seldom').repeat(2)
    + claude('/beta', 300) + claude('/compact').repeat(9));
  fs.writeFileSync(path.join(dir, 'shared-commands.json'), JSON.stringify({ version: 1, commands: ['alpha', 'beta', 'delta', 'gamma'].map((name) => ({ name, description: name })) }));
  const make = (extra) => createCapabilitiesProvider({ accounts: { resolveSession: async () => ({ home }) }, configFile: path.join(dir, 'config.json'), homedir: () => dir, ...extra });
  const uses = createCommandUses({ homes: () => [home], now: () => NOW });
  const menu = await make({ commandUses: uses }).get('window', { provider: 'claude' });
  assert.deepEqual(menu.sharedCommands.map((row) => row.name), ['/gamma', '/research', '/beta', '/alpha', '/delta']);
  assert.equal(menu.sharedCommands[1].description, 'Look it up.');
  assert.equal(menu.commandsByUse, true);
  const plain = await make({}).get('window', { provider: 'claude' });
  assert.deepEqual([plain.sharedCommands.map((row) => row.name), plain.commandsByUse], [['/alpha', '/beta', '/delta', '/gamma'], undefined]);
  const cursor = await make({ commandUses: uses }).get('window', { provider: 'cursor' });
  assert.deepEqual(cursor.sharedCommands.map((row) => row.name), ['/gamma', '/beta', '/alpha', '/delta'], 'only what that session can use');
});
