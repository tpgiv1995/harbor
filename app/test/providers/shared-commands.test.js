'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createCapabilitiesProvider } = require('../../src/main/providers/capabilities.js');
const { offeredWorkflow } = require('../../src/shared/workflow-support.cjs');
const first = require('../../src/renderer/stage/first-command.cjs');

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(realTmpDir(), 'harbor-command-'));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  const file = path.join(dir, 'shared-commands.json');
  const accounts = { resolveSession: async () => ({ home: dir }) };
  const caps = createCapabilitiesProvider({ accounts, configFile: path.join(dir, 'config.json'), homedir: () => dir });
  return { dir, read: provider => caps.get('window', { provider }), put: data => fs.writeFile(file, JSON.stringify(data)) };
}

test('shared prompts belong to the composer only, including in a window without history', async t => {
  const { dir, read, put } = await fixture(t);
  await fs.mkdir(path.join(dir, 'commands'));
  await fs.writeFile(path.join(dir, 'commands', 'brief.md'), 'body never sent to the menu');
  await put({ version: 1, commands: [
    { name: 'brief', description: 'Read the notes', path: 'private', text: 'command body' },
    { name: 'Brief' }, { name: '../other' }, { name: 'bad arg' }, { name: 'one\nline' },
    { name: '/other' }, {}, null, 1, { name: 'missing', description: 42 },
  ] });
  for (const provider of ['codex', 'gemini', 'cursor']) {
    const menu = await read(provider);
    assert.deepEqual(menu.sharedCommands, [
      { name: '/brief', description: 'Read the notes', source: 'shared' },
      { name: '/missing', description: '', source: 'shared' },
    ]);
    assert.equal(first.available('brief', menu.commands), '');
    assert.equal(offeredWorkflow({ providers: [provider], slash: '/brief' }, provider, menu), false);
    assert.equal(menu.commands.some(c => c.name === '/brief'), false);
  }
  const claude = await read('claude');
  assert.deepEqual(claude.sharedCommands, [{ name: '/brief', description: 'Read the notes', source: 'user' }]);
  assert.equal(claude.commands.filter(c => c.name === '/brief').length, 1);
});

test('no opt-in, invalid file, newer format, and an unrecognized provider leave the native menu alone', async t => {
  const { dir, read, put } = await fixture(t);
  const before = await read('codex');
  assert.equal(before.sharedCommands, undefined);
  await fs.writeFile(path.join(dir, 'shared-commands.json'), '{');
  assert.deepEqual(await read('codex'), before);
  for (const entry of [null, { version: 1 }, { version: 2, commands: [{ name: 'brief' }] }, { version: 1, commands: ['invalid'] }]) {
    await put(entry);
    assert.deepEqual(await read('codex'), before);
  }
  await put({ version: 1, commands: [{ name: 'brief' }] });
  assert.equal((await read('other')).sharedCommands, undefined);
  assert.equal((await read('codex')).sharedCommands[0].name, '/brief');
  await put({ version: 1, commands: [] });
  assert.deepEqual(await read('codex'), before);
});
