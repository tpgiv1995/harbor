'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const { countMute, keeperVerdict } = require('../../src/daemon/keeper-verdict.js');
const { listenAddress } = require('../../src/daemon/paths.js');
const { realTmpDir } = require('../support/real-tmpdir.js');

test('only an address with nothing at it says a keeper is dead', async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'hbr-verdict-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const refused = await new Promise((resolve) => net.connect(listenAddress(path.join(dir, 'gone.sock'))).once('error', resolve));
  assert.equal(keeperVerdict(refused), 'dead', `${refused.code} ${refused.syscall}`);
  assert.equal(keeperVerdict(Object.assign(new Error('late'), { code: 'KEEPER_MUTE' })), 'mute');
});

test('a record nobody could read, or a connection that broke, says nothing', () => {
  let missing;
  try { fs.readFileSync(path.join(__dirname, 'no-such-record.json')); } catch (error) { missing = error; }
  let torn;
  try { JSON.parse('\0\0\0'); } catch (error) { torn = error; }
  const held = (code) => Object.assign(new Error(code), { code, syscall: 'open' });
  for (const error of [missing, torn, held('EBUSY'), held('EPERM'), held('EACCES'), Object.assign(new Error('reset'), { code: 'ECONNRESET', syscall: 'read' }),
    Object.assign(new Error('all instances are busy'), { code: 'EBUSY', syscall: 'connect' }), new Error('process requires id'), undefined]) {
    assert.equal(keeperVerdict(error), 'unknown', String(error?.code || error?.message));
  }
});

test('only silences in a row count towards ending a session', () => {
  const suspects = new Map();
  const seen = (...verdicts) => verdicts.map((verdict) => countMute(suspects, 's', verdict));
  assert.deepEqual(seen('mute', 'unknown', 'mute', 'ok', 'mute', 'dead'), [1, 0, 1, 0, 1, 0]);
  assert.deepEqual(seen('mute', 'mute'), [1, 2]);
});
