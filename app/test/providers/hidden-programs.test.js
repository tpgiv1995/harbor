'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');
const { createHiddenPrograms, gather, readTabs, scriptOf } = require('../../src/main/providers/hidden-programs.js');
const { resolveOwnBrowsers } = require('../../src/main/isolation.js');
const { lastUse, rows, since, size, summary } = require('../../src/renderer/needs/hidden-programs.cjs');

const MB = 1024 ** 2;
const PIPE = ' --headless --remote-debugging-pipe --user-data-dir=C:\\Temp\\p1';

// A process table the way the native reader gives it: [pid, parent, name, command, { env, folder, mb, cpu, born }].
function world(...list) {
  const facts = new Map();
  const table = new Map();
  for (const [pid, ppid, name, command = '', { env = {}, folder = null, mb = 10, cpu = 0, born = pid } = {}] of list) {
    facts.set(pid, { command, env, folder });
    table.set(pid, { pid, ppid, name, created: BigInt(born), cpuUsec: cpu, workingSet: mb * 2 * MB, privateSet: mb * MB });
  }
  return {
    table,
    commandLine: (pid) => facts.get(pid).command,
    origin: (pid, names) => ({ folder: facts.get(pid).folder, env: Object.fromEntries(Object.entries(facts.get(pid).env).filter(([name]) => names.includes(name))) }),
  };
}

test('a hidden browser is found with its helpers, its script and the session whose id it inherited', () => {
  const env = { CLAUDE_CODE_SESSION_ID: 'claude-session-1', ANTHROPIC_API_KEY: 'never' };
  const { items } = gather(world(
    // Git Bash leaves a gap: the shell's own parent (900) is gone.
    [1000, 900, 'bash.exe', 'bash -c one'],
    [1001, 1000, 'node.exe', '"C:\\Program Files\\nodejs\\node.exe" ../qa/press.mjs C:/x/page.html 1/20', { folder: 'C:\\dev\\site\\qa\\' }],
    [1002, 1001, 'chrome-headless-shell.exe', `C:\\pw\\chrome-headless-shell.exe${PIPE}`, { env, mb: 50 }],
    [1003, 1002, 'chrome-headless-shell.exe', 'x --type=renderer', { mb: 300 }],
    [1004, 1002, 'chrome-headless-shell.exe', 'x --type=gpu-process', { mb: 150 }],
  ));
  assert.equal(items.length, 1);
  const [{ id, kind, hidden, memoryMB, sessions, script, folder, name, cpuPct }] = items;
  assert.deepEqual({ id, kind, hidden, memoryMB, sessions, script, folder, name, cpuPct },
    { id: '1002:1002', kind: 'browser', hidden: true, memoryMB: 500, sessions: ['claude-session-1'], script: 'press.mjs', folder: 'C:\\dev\\site\\qa', name: 'Chromium', cpuPct: null });
  assert.ok(!JSON.stringify(items).includes('never'));
});

test("a person's own browser is not listed; one that listens for programs is, and it is not called hidden", () => {
  const { items } = gather(world(
    [10, 1, 'chrome.exe', '"C:\\Chrome\\chrome.exe" --source-shortcut-location=taskbar', { mb: 4000 }],
    [20, 1, 'chrome.exe', '"C:\\Chrome\\chrome.exe" --remote-debugging-port=9222 --user-data-dir=C:\\shared'],
    [30, 1, 'electron.exe', 'electron.exe --remote-debugging-port=9300'],
  ));
  assert.deepEqual(items.map(({ id, hidden, port }) => [id, hidden, port]), [['20:20', false, 9222]]);
});

test('with both ids set, the nearest agent is the owner', () => {
  const env = { CLAUDE_CODE_SESSION_ID: 'claude-aaaa', CODEX_THREAD_ID: 'codex-bbbb' };
  const chain = (agent) => gather(world(
    [1, 0, agent === 'claude.exe' ? 'codex.exe' : 'claude.exe'], [2, 1, agent], [3, 2, 'node.exe', 'node walk.mjs'],
    [4, 3, 'chrome.exe', `chrome.exe${PIPE}`, { env }],
  )).items[0].sessions;
  assert.deepEqual(chain('codex.exe'), ['codex-bbbb', 'claude-aaaa']);
  assert.deepEqual(chain('claude.exe'), ['claude-aaaa', 'codex-bbbb']);
  const cut = gather(world([3, 2, 'node.exe', 'node walk.mjs'], [4, 3, 'chrome.exe', `chrome.exe${PIPE}`, { env }]));
  assert.deepEqual(cut.items[0].sessions, ['codex-bbbb', 'claude-aaaa']);
});

test('Python behind its Node driver, a tool, and a pane without an id are all named', () => {
  const driver = '"C:\\py\\Lib\\site-packages\\playwright\\driver\\node.exe" C:\\py\\Lib\\site-packages\\playwright\\driver\\package\\cli.js run-driver';
  const { items } = gather(world(
    [5, 1, 'electron.exe', 'electron.exe C:\\h\\keeper.js C:\\state\\sessiond\\sessions\\3914cf8a-a411-4f68-92ca-4a6489ab649b'],
    [6, 5, 'python3.12.exe', 'python -m pytest tests\\test_forms.py', { folder: 'C:\\dev\\forms' }],
    [7, 6, 'node.exe', driver], [8, 7, 'chrome-headless-shell.exe', `c.exe${PIPE}`],
    [16, 1, 'node.exe', 'node C:\\w\\node_modules\\@scope\\tool\\cli.js'], [18, 16, 'firefox.exe', 'firefox.exe -headless -juggler-pipe'], [19, 18, 'firefox.exe', 'firefox.exe -headless -juggler-pipe -x'],
  ));
  const [forms, tool] = [items.find((item) => item.id === '8:8'), items.find((item) => item.id === '18:18')];
  assert.deepEqual([forms.script, forms.folder, forms.pane], ['test_forms.py', 'C:\\dev\\forms', '3914cf8a-a411-4f68-92ca-4a6489ab649b']);
  assert.deepEqual([tool.script, tool.name, tool.memoryMB], ['@scope/tool', 'Firefox', 20]);
  assert.equal(items.length, 2);
  assert.deepEqual(scriptOf('node --require=C:/x/windows.cjs "C:\\my work\\walk.mjs" --tag=a'), { file: 'walk.mjs' });
  assert.equal(scriptOf('bash -c "node walk.mjs page.html"'), null);
});

test('a browser out of sight says when its last command came, one that agents share does not', () => {
  const from = 11644473600000 * 10000; // 1970 in Windows' own count
  const asked = [];
  const { items } = gather({ ...world(
    [70, 1, 'chrome.exe', `chrome.exe${PIPE}`, { born: from + 5_000 * 10000 }], [71, 1, 'chrome.exe', 'chrome.exe --remote-debugging-port=9222', { born: from }],
    [72, 1, 'firefox.exe', 'firefox.exe -headless -juggler-pipe', { born: from }],
  ), now: 100_000, waited: (pid, names) => { asked.push([pid, names[0]]); return pid === 70 ? 30_000 : null; } });
  assert.deepEqual(Object.fromEntries(items.map((item) => [item.id.split(':')[0], item.usedAt])), { 70: 70_000, 71: null, 72: null });
  assert.deepEqual(asked.map(([pid]) => pid), [70, 72]);
});

test('a test copy of Harbor sees only the browsers its harness started', () => {
  const made = (own) => gather({ ...world(
    [80, 1, 'chrome.exe', `chrome.exe${PIPE}`, { env: { HARBOR_E2E_USER_DATA: path.resolve('/tmp/mine') } }], [81, 1, 'chrome.exe', `chrome.exe${PIPE}`, { env: { HARBOR_E2E_USER_DATA: path.resolve('/tmp/other') } }],
    [82, 1, 'chrome.exe', `chrome.exe${PIPE}`, { env: { CLAUDE_CODE_SESSION_ID: 'claude-dddd' } }], [83, 1, 'vmmem', ''],
  ), own }).items.map((item) => item.id.split(':')[0]).sort();
  assert.deepEqual(made(path.resolve('/tmp/mine')), ['80']);
  assert.deepEqual(made(null), ['80', '81', '82', '83']);
  const real = { userDataPath: '/home/a/harbor', defaultUserDataPath: '/home/a/harbor' };
  assert.equal(resolveOwnBrowsers(real), null);
  assert.equal(resolveOwnBrowsers({ ...real, userDataPath: '/tmp/mine' }), path.resolve('/tmp/mine'));
});

test('a process number used again is not taken for a child or a parent', () => {
  const { items } = gather(world(
    [40, 1, 'node.exe', 'node old.mjs', { born: 900 }], // younger than the browser that names it
    [41, 40, 'chrome.exe', `chrome.exe${PIPE}`, { born: 500, mb: 10 }],
    [42, 41, 'notepad.exe', 'notepad', { born: 100, mb: 9000 }], // older than its "parent"
  ));
  assert.equal(items[0].memoryMB, 10);
  assert.equal(items[0].script, null);
});

test('the processor share is the work between two looks, over all threads', () => {
  const at = (cpu, extra = []) => world([50, 1, 'chrome.exe', `chrome.exe${PIPE}`, { cpu }], ...extra);
  const first = gather({ ...at(1_000_000), now: 10_000, threads: 4 });
  const second = gather({ ...at(3_000_000, [[51, 50, 'chrome.exe', 'x --type=renderer', { cpu: 1_000_000 }]]), now: 13_000, threads: 4, before: first.used });
  assert.equal(second.items[0].cpuPct, 25); // 3 s of work in 3 s, on one of four threads
  assert.equal(gather({ ...at(9_000_000), now: 99_000, threads: 4, before: first.used }).items[0].cpuPct, null);
});

test('the Linux machine is named, with the session whose command still runs in it', () => {
  const { items } = gather(world(
    [60, 1, 'vmmemWSL', '', { mb: 4500 }],
    [61, 1, 'wsl.exe', 'wsl -d emu start.sh', { env: { CLAUDE_CODE_SESSION_ID: 'claude-cccc' } }],
    [62, 1, 'wsl.exe', 'wsl', {}],
  ));
  assert.deepEqual(items.map(({ kind, memoryMB, sessions }) => [kind, memoryMB, sessions]), [['linux', 9000, ['claude-cccc']]]);
});

test('open pages are read as titles and sites, never as whole addresses', async () => {
  const server = http.createServer((request, response) => response.end(JSON.stringify([
    { type: 'page', title: 'Report', url: 'https://example.com/r?token=abc' },
    { type: 'page', title: '', url: 'file:///C:/x/plan.html' },
    { type: 'page', title: 'New tab', url: 'chrome://newtab/' }, { type: 'service_worker', title: 'w', url: 'https://example.com/w.js' },
  ])));
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  try {
    assert.deepEqual(await readTabs(server.address().port), { count: 2, tabs: [{ title: 'Report', site: 'example.com' }, { title: 'a file', site: 'a file' }] });
  } finally { server.close(); }
  assert.equal(await readTabs(server.address()?.port || 1, 300), null);
});

const browser = (id, extra = {}) => ({ id, kind: 'browser', hidden: true, name: 'Chromium', memoryMB: 700, cpuPct: 2, startedAt: 1000, usedAt: null, sessions: [], pane: null, script: null, folder: null, port: null, ...extra });
const SESSIONS = new Map([['s1', { id: 's1', title: 'Redesign', project: 'site', paneId: 'pane-1' }], ['s2', { id: 's2', title: 'Forms', project: 'forms' }], ['s3', { id: 's3', title: 'Notes', project: 'notes' }]]);

test('without the sums the card still groups the browsers by session and keeps each row in its place', () => {
  const items = [
    browser('a', { sessions: ['s1'], script: 'walk.mjs' }), browser('b', { sessions: ['helper', 's1'], script: 'walk.mjs' }), browser('c', { pane: 'pane-1', script: 'cards.mjs' }),
    browser('d', { sessions: ['s2'], memoryMB: 5000 }), browser('e', { sessions: ['gone'] }), browser('f', { folder: 'C:\\dev\\lab', memoryMB: 701 }),
    browser('g', { hidden: false, name: 'Chrome', open: { count: 2, tabs: [{ title: 'One', site: 'x' }, { title: 'Two', site: 'y' }] } }),
  ];
  const { loud, quiet, others } = rows({ items }, SESSIONS);
  assert.deepEqual(loud.map((row) => row.title), ['Forms', 'Redesign', 'A run outside your list', 'lab', 'Chrome your agents share']);
  assert.deepEqual([loud[1].memoryMB, loud[1].closes, loud[1].lines.map((line) => line.name)], [2100, ['a', 'b', 'c'], ['walk.mjs', 'walk.mjs', 'cards.mjs']]);
  assert.deepEqual([loud[4].note[0], loud[4].closes, loud[4].lines, loud[4].pages.length], ['2 pages open', [], [], 2]);
  assert.deepEqual([quiet, others], [[], []]);
  const { hidden, idle } = summary(items);
  assert.deepEqual([hidden.count, hidden.memoryMB, idle.count], [6, 8501, 0]);
  assert.equal(rows({ items }, SESSIONS, { known: ['session:s1', 'session:s2'] }).loud[0].title, 'Redesign');
  assert.deepEqual([size(48), size(999), size(1100), size(9216)], ['48 MB', '999 MB', '1.1 GB', '9.0 GB']);
  const noon = new Date(2027, 0, 1, 12, 5).getTime();
  assert.deepEqual([since(noon, noon + 1000), since(noon, noon + 86_400_000)], ['12:05 PM', 'Jan 1']);
});

test('who uses the most stands first, quiet sessions are one line, and all rows add up to the memory in use', () => {
  const program = (name, cpuPct, memoryMB, count = 1) => ({ name, cpuPct, memoryMB, count });
  const use = { ramUsedMB: 30_000, ramTotalMB: 65_536, cpuPct: 60, rest: { cpuPct: 9, memoryMB: 9000, programs: [program('Harbor', 3, 1400, 8), program('Dropbox', 0, 700), program('ls', 0.2, 5)] }, sessions: [
    { sessions: [], pane: 'pane-1', folder: 'site', cpuPct: 30, memoryMB: 4000, programs: [program('gold.py', 25, 3000, 8), program('Claude', 1, 400), program('bash', 0.1, 9)] },
    { sessions: ['s1'], pane: null, folder: null, cpuPct: 14, memoryMB: 2000, programs: [program('gold.py', 14, 1900, 4)] }, // its chain of parents was cut
    { sessions: ['helper', 's2'], pane: null, folder: 'lead-7', cpuPct: 0.3, memoryMB: 900, programs: [program('Claude', 0.3, 200)] },
    { sessions: ['s3'], pane: null, folder: null, cpuPct: 0.2, memoryMB: 120, programs: [program('Claude', 0.2, 120)] },
    { sessions: ['x-1'], pane: null, folder: 'C:\\Windows\\System32', cpuPct: 0, memoryMB: 2100, programs: [program('Codex', 0, 2100)] },
  ] };
  const items = [browser('a', { sessions: ['helper', 's2'], script: 'walk.mjs', memoryMB: 700 }), browser('g', { hidden: false, name: 'Chrome', memoryMB: 1000, cpuPct: 1 })];
  const { loud, quiet, others } = rows({ items, use }, SESSIONS);
  assert.deepEqual(loud.map((row) => [row.title, Math.round(row.cpuPct), row.memoryMB]),
    [['Redesign', 44, 6000], ['A Codex run outside your list', 0, 2100], ['Chrome your agents share', 1, 1000], ['Forms', 0, 900]]);
  assert.deepEqual(loud[0].lines.map(({ name, kind, cpuPct, memoryMB }) => [name, kind, cpuPct, memoryMB]), [['gold.py', '12 running', 39, 4900]]);
  assert.deepEqual([loud[1].lines.map((line) => line.name), loud[3].lines.map((line) => line.name), loud[3].closes], [['Codex'], ['walk.mjs'], ['a']]);
  assert.deepEqual(quiet.map((row) => row.title), ['Notes']);
  assert.deepEqual(others.map((row) => [row.key, row.memoryMB, row.lines.map((line) => line.name)]), [['rest', 9000, ['Harbor', 'Dropbox']], ['held', 30_000 - 9000 - 10_120, []]]);
  assert.equal([...loud, ...quiet, ...others].reduce((sum, row) => sum + row.memoryMB, 0), use.ramUsedMB);
});

test('of the browsers of a session the one unused for the longest time stands first, and only ten minutes count as idle', () => {
  const now = new Date(2027, 0, 1, 12, 0).getTime();
  const item = (id, minutes, extra = {}) => browser(id, { sessions: ['s1'], script: id, startedAt: now - 7_200_000, usedAt: minutes === null ? null : now - minutes * 60_000, ...extra });
  const items = [item('a', 0.2, { memoryMB: 9000 }), item('b', 3), item('c', 95), item('d', 12), item('e', null, { memoryMB: 99 }), item('f', 50, { hidden: false, memoryMB: 98 })];
  const lines = (more) => rows({ items }, SESSIONS, { now, ...more }).loud[0].lines;
  assert.deepEqual(lines().map(({ name, use, idle }) => [name, use, idle]), [['c', 'Last used 1 h ago', true], ['d', 'Last used 12 min ago', true], ['a', 'In use', false],
    ['b', 'Last used 3 min ago', false], ['e', 'Open since 10:00 AM', false], ['f', 'Last used 50 min ago', false]]);
  assert.deepEqual([lines()[5].kind, lines()[5].closes], ['browser with a window', []]);
  assert.deepEqual(summary(items, now).idle.ids, ['c', 'd']);
  assert.equal(lastUse({ usedAt: now - 3 * 86_400_000 }, now), 'Last used 3 days ago');
  items[2].usedAt = now; // used again while the card is open: it keeps its place
  assert.equal(lines({ known: ['session:s1', 'c', 'd'] })[0].name, 'c');
});

test('elsewhere than on Windows nothing is looked for and nothing is closed', async () => {
  const programs = createHiddenPrograms({ platform: 'darwin', kill: () => assert.fail('closed something') });
  assert.deepEqual(await programs.look(), { supported: false, items: [] });
  assert.equal((await programs.stop(['1:1'])).ok, false);
});

// The real table of this computer: a stand-in named like a browser would need a copy of node, so this looks for
// whatever is there, and proves that the thread answers, finds itself and refuses what it did not just see.
test('on Windows the thread reads the real table and closes nothing it cannot see', { skip: process.platform !== 'win32' }, async () => {
  const closed = [];
  const programs = createHiddenPrograms({ kill: (pid) => closed.push(pid) });
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', path.join('x', 'y.js')], { windowsHide: true, stdio: 'ignore' });
  try {
    const answer = await programs.look();
    assert.equal(answer.failed, undefined);
    assert.ok(Array.isArray(answer.items));
    // The sums hold this very process, and no more than the computer has.
    assert.ok(answer.use.sessions.length + answer.use.rest.programs.length > 0);
    assert.ok(answer.use.cpuPct >= 0 && answer.use.cpuPct <= 101 && answer.use.ramUsedMB < answer.use.ramTotalMB);
    assert.deepEqual(await programs.stop([`${child.pid}:1`, `${process.pid}:1`, '4:0']), { ok: true, closed: 0 });
    assert.deepEqual(closed, []);
  } finally { child.kill(); await programs.close(); }
});
