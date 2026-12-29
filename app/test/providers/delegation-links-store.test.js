'use strict';
// The saved child -> parent links outlive the 48 h evidence window, so a link lost
// from the file is lost for good. A read that fails says nothing about what the file holds.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { mergeDelegationLinks } = require('../../src/main/providers/delegations.js');

const CHILD = '20000000-0000-4000-8000-000000000001';
const PARENT = '20000000-0000-4000-8000-000000000002';
function fixture(t, content) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-links-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'links.json');
  if (content !== undefined) fs.writeFileSync(file, content);
  return { dir, file };
}
const saved = (links) => JSON.stringify({ version: 1, links });
const linksIn = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).links;
function failReads(t, file, code = 'EBUSY') {
  const readFile = fsp.readFile;
  const mock = t.mock.method(fsp, 'readFile', (target, ...args) => (target === file
    ? Promise.reject(Object.assign(new Error('held by another program'), { code })) : readFile(target, ...args)));
  return () => mock.mock.restore();
}

test('a link file that cannot be read is refused, not started over', async (t) => {
  const { file } = fixture(t, saved({ [CHILD]: PARENT }));
  const restore = failReads(t, file);
  await assert.rejects(mergeDelegationLinks(file, { second: 'parent-2' }), { code: 'EBUSY' });
  restore();
  assert.deepEqual(linksIn(file), { [CHILD]: PARENT });
  assert.equal(fs.existsSync(`${file}.lock`), false);
  assert.deepEqual(await mergeDelegationLinks(file, { second: 'parent-2' }), { [CHILD]: PARENT, second: 'parent-2' });
});

test('a link file that is not JSON is set aside whole before a new one is started', async (t) => {
  const { dir, file } = fixture(t, '{"version":1,"links":{"a"');
  assert.deepEqual(await mergeDelegationLinks(file, { second: 'parent-2' }), { second: 'parent-2' });
  const aside = fs.readdirSync(dir).find((name) => name.startsWith('links.json.corrupt-'));
  assert.equal(fs.readFileSync(path.join(dir, aside), 'utf8'), '{"version":1,"links":{"a"');
});

test('a link save waits for a program that is reading the file', async (t) => {
  const { file } = fixture(t, saved({ [CHILD]: PARENT }));
  const rename = fsp.rename; let refused = 0;
  t.mock.method(fsp, 'rename', (from, to) => (to === file && (refused += 1) <= 2
    ? Promise.reject(Object.assign(new Error('open elsewhere'), { code: 'EPERM' })) : rename(from, to)));
  await mergeDelegationLinks(file, { second: 'parent-2' });
  assert.deepEqual(linksIn(file), { [CHILD]: PARENT, second: 'parent-2' });
});

test('the rail still lists when the links cannot be read, and reads them again on the next pass', async (t) => {
  const { createSidebarBridge } = require('../../src/main/sidebar-bridge.js');
  const { file } = fixture(t, saved({ [CHILD]: PARENT }));
  const history = new EventEmitter();
  history.listSessions = async () => [{ id: CHILD, title: 'child', project: '/p', cwd: '/p', lastActive: '2026-12-25 06:00', provider: 'codex' }];
  history.sessionHomes = async () => ({});
  const bridge = createSidebarBridge({ history, providerHistory: null, providerSessionLinker: null, delegationLinksFile: file,
    delegationIndex: { scan: async () => ({ parents: [], providers: [] }), close() {} } });
  t.after(() => bridge.close());
  const errors = [];
  bridge.emitter.on('error', (error) => errors.push(error.code));
  const restore = failReads(t, file);
  await bridge.refreshHistory();
  assert.deepEqual(errors, ['EBUSY'], 'the failed read is reported');
  restore();
  await bridge.refreshHistory();
  assert.equal(bridge.isDelegated(CHILD), true, 'the link came back without a restart');
  assert.deepEqual(linksIn(file), { [CHILD]: PARENT });
});

test('a link save that fails neither stops the rail nor is forgotten', async (t) => {
  const { createSidebarBridge } = require('../../src/main/sidebar-bridge.js');
  const { file } = fixture(t, saved({}));
  const parentRow = { id: PARENT, title: 'parent', project: '/p', cwd: '/p', lastActive: '2026-12-25 06:00', provider: 'claude' };
  const childRow = { ...parentRow, id: CHILD, title: 'child', provider: 'codex' };
  const history = new EventEmitter();
  history.listSessions = async () => [{ ...parentRow }, { ...childRow }]; history.sessionHomes = async () => ({});
  const evidence = { parents: [], providers: [], built: { groups: [], dispatches: [], delegatedBy: { [CHILD]: PARENT } } };
  const bridge = createSidebarBridge({ history, providerHistory: null, providerSessionLinker: null, delegationLinksFile: file,
    delegationIndex: { scan: async () => evidence, close() {} } });
  t.after(() => bridge.close());
  const errors = [];
  bridge.emitter.on('error', (error) => errors.push(error.code));
  await bridge.refreshDelegations(); // the first read succeeds
  fs.writeFileSync(file, saved({}));
  evidence.built = { ...evidence.built, delegatedBy: { [CHILD]: PARENT, other: PARENT } };
  const restore = failReads(t, file);
  await bridge.refreshHistory();
  restore();
  assert.deepEqual([...new Set(errors)], ['EBUSY']);
  await bridge.refreshHistory();
  assert.equal(linksIn(file).other, PARENT, 'the next pass saved it');
});
