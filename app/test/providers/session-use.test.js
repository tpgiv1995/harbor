'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { labelOf, sessionUse } = require('../../src/main/providers/session-use.js');

const MB = 1024 ** 2;
const PANE = '2c1ec817-a001-483d-b813-423ef8a2405b';
const keeper = (pane) => `electron.exe C:\\h\\src\\daemon\\keeper.js C:\\state\\sessiond\\sessions\\${pane}`;

// [pid, parent, name, command, { id, folder, mb, cpu, born }]; `id` is the session id a program inherited.
function look(list, more = {}) {
  const facts = new Map(list.map(([pid, , , command = '', o = {}]) => [pid, { command, ...o }]));
  const table = new Map(list.map(([pid, ppid, name, , { mb = 10, cpu = 0, born = pid } = {}]) => [pid, { pid, ppid, name, created: BigInt(born), cpuUsec: cpu, privateSet: mb * MB }]));
  return sessionUse({ table, commandLine: (pid) => facts.get(pid).command, idsOf: (row) => [facts.get(row.pid).id].flat().filter(Boolean), folderOf: (row) => facts.get(row.pid).folder, ...more });
}
const find = (use, id) => use.sessions.find((s) => s.sessions[0] === id || s.pane === id);

test('everything under a keeper belongs to its pane, and scripts of one name are added up', () => {
  const use = look([
    [10, 1, 'electron.exe', keeper(PANE)], [11, 10, 'claude.exe', 'claude.exe --resume x', { mb: 400, folder: 'C:\\dev\\shop' }], [12, 11, 'bash.exe', 'bash', { id: 'claude-aaaa' }],
    [13, 12, 'python.exe', 'python -I gold.py --key=secret', { id: 'claude-aaaa', mb: 900, cpu: 6_000_000 }], [14, 12, 'python.exe', '"C:\\x\\.venv\\python.exe" C:\\x\\gold.py 7', { id: 'claude-aaaa', mb: 1 }], [15, 14, 'python3.12.exe', 'python C:\\x\\gold.py 7', { id: 'claude-aaaa', mb: 599, cpu: 2_000_000 }],
    [20, 1, 'chrome.exe', '', { mb: 2000, cpu: 1_000_000 }], [4, 0, 'System', '', { mb: 0 }],
  ], { before: new Map(), span: 2000, threads: 4 });
  assert.deepEqual(use.sessions.map((s) => [s.sessions, s.pane, s.memoryMB, s.cpuPct, s.folder]), [[[], PANE, 1920, 100, 'shop']]);
  assert.deepEqual(use.sessions[0].programs[0], { name: 'gold.py', count: 2, cpuPct: 100, memoryMB: 1500 });
  assert.deepEqual([use.rest.memoryMB, use.rest.programs[0].name, use.cpuPct], [2000, 'Chrome', 112.5]);
  assert.ok(!JSON.stringify(use).includes('secret'));
});

test('an agent right under a keeper never goes by what it inherited', () => {
  const use = look([[10, 1, 'electron.exe', keeper(PANE), { id: 'who-restarted-harbor' }], [11, 10, 'codex.exe', 'codex', { id: 'who-restarted-harbor', mb: 500 }], [12, 11, 'node.exe', 'node shim.mjs', { id: 'who-restarted-harbor' }]]);
  assert.deepEqual(use.sessions.map((s) => [s.sessions, s.pane, s.memoryMB]), [[[], PANE, 520]]);
});

test('a helper is itself, named with whoever started it, also when the chain is cut and after its commands end', () => {
  const known = { selves: new Map(), starters: new Map() };
  const helper = [50, 999, 'claude.exe', 'claude -p', { id: 'boss-1111', mb: 300, folder: 'C:\\dev\\.orch\\lead-7' }];
  const use = look([helper, [51, 50, 'conhost.exe', '', { id: 'boss-1111' }], [52, 50, 'bash.exe', 'bash', { id: 'helper-2222' }], [53, 777, 'python.exe', 'python -m pytest -q tests', { id: 'helper-2222', mb: 100 }]], { known });
  assert.deepEqual(use.sessions.map((s) => [s.sessions, s.memoryMB, s.folder]), [[['helper-2222', 'boss-1111'], 420, 'lead-7']]);
  assert.ok(use.sessions[0].programs.some((p) => p.name === 'pytest'));
  assert.deepEqual(look([helper], { known }).sessions.map((s) => s.sessions), [['helper-2222', 'boss-1111']]);
  // A Codex helper has no id of its own at all until it runs something.
  assert.deepEqual(look([[60, 999, 'codex.exe', 'codex exec', { mb: 50 }], [61, 60, 'powershell.exe', '', { id: 'codex-3333' }]]).sessions.map((s) => [s.sessions, s.memoryMB]), [[['codex-3333'], 60]]);
});

test('a test copy of Harbor adds up only what its harness started', () => {
  const list = [[10, 1, 'electron.exe', keeper(PANE)], [11, 10, 'claude.exe', 'claude', { mb: 400 }], [12, 11, 'node.exe', 'node drive.js', { id: 'real-1111', mb: 50 }], [13, 12, 'node.exe', 'node walk.cjs', { id: 'made-up-3', mb: 60 }]];
  const use = look(list, { only: (row) => row.pid === 13 });
  assert.deepEqual([use.sessions.map((s) => [s.sessions, s.pane, s.memoryMB]), use.rest.memoryMB], [[[['made-up-3'], null, 60]], 460]);
});

test('browsers count for their session without a second line; those of nobody are left to their own row', () => {
  const list = [[70, 1, 'node.exe', 'node walk.mjs', { id: 'claude-aaaa' }], [71, 70, 'chrome.exe', '', { id: 'claude-aaaa', mb: 500 }], [80, 1, 'chrome.exe', '', { mb: 900 }]];
  const use = look(list, { listed: new Set([71, 80]), apart: new Set([80]) });
  assert.deepEqual([find(use, 'claude-aaaa').memoryMB, find(use, 'claude-aaaa').programs.map((p) => p.name), use.rest.memoryMB], [510, ['walk.mjs'], 0]);
});

test('a name is one somebody can recognize, and never an argument', () => {
  const names = [['node.exe', 'node src\\server\\index.js'], ['node.exe', 'node C:\\x\\node_modules\\@a\\b\\cli.js --token=abc'], ['python.exe', 'python -c "print(1)"'], ['node.exe', 'node -e 1'],
    ['MsMpEng.exe', ''], ['grep.exe', 'grep secret'], ['python.exe', '"C:\\Program Files\\py\\python.exe" -m pytest -k secret']].map(([name, command]) => labelOf(name, command));
  assert.deepEqual(names, ['server/index.js', '@a/b', 'Python', 'Node', 'Microsoft Defender', 'grep', 'pytest']);
});
