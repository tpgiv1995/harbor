'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { snapshotProcessTable } = require('../../src/daemon/orphan-sweep.js');
const { createWin32Platform } = require('../../src/main/platform/win32.js');

// Windows prints in an old code page: U+25BC arrives as the control character 0x1F and a curly quote as a straight
// one. Either in ANY command line on the machine made the whole answer unreadable (a brief given to a worker did it,
// 2026-12-26), and with it `recover` and the search for a session's owner.
const SAID = 'claude ▶ and ▼ “quoted” ‘so’ é 漢 😀 marker-6f1c';

test('one odd character in any command line does not cost the whole process list', { skip: process.platform !== 'win32', timeout: 120000 }, async (t) => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', SAID], { windowsHide: true, stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });

  const table = await snapshotProcessTable();
  assert.ok(table, 'the list was read');
  assert.ok(table.get(child.pid)?.command.includes(SAID), table.get(child.pid)?.command);
  assert.equal(table.get(child.pid).ppid, process.pid);

  // The app's own questions, with a daemon that cannot answer them.
  const platform = createWin32Platform({ daemonRequest: async () => { throw new Error('no daemon'); } });
  assert.ok((await platform.processInfo(child.pid)).cmdline.includes(SAID));
  assert.equal(await platform.findSessionOwner('marker-6f1c'), child.pid);
});
