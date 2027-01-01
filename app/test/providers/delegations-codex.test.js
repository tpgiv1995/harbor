'use strict';
// Codex parity for the Orch delegation groups: Codex as a PARENT (its shell
// dispatches and its own subagents), honest turn ends (failed / stopped), the
// Codex dispatch grammar, and compressed children.
// Every record below is SYNTHETIC, shaped after the 0.160.0 rollout layout;
// no real rollout is copied.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const reader = require('../../src/main/providers/rollout-reader.js');
const { codexCommandText } = require('../../src/main/providers/codex-command.js');
const { createScanner, scanRows, startedThreadId } = require('../../src/main/providers/delegations-worker.js');
const { dispatchFor, linkDispatches, agentState, buildDelegationGroups } = require('../../src/main/providers/delegations.js');

const T0 = Date.UTC(2026, 9, 15, 12, 0, 0);
const iso = (ms) => new Date(ms).toISOString();
const PARENT = '20000000-0000-4000-8000-000000000001';
const CHILD = '20000000-0000-4000-8000-000000000002';
const SUB = '20000000-0000-4000-8000-000000000003';
const GUARD = '20000000-0000-4000-8000-000000000004';
const DONE = '30000000-0000-4000-8000-000000000002';
const FAILED = '30000000-0000-4000-8000-000000000003';
const CUT = '30000000-0000-4000-8000-000000000004';
const PLAIN = '30000000-0000-4000-8000-000000000005';
const noZstd = typeof zlib.zstdCompressSync !== 'function' && 'runtime has no zstd';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'harbor-codex-deleg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const jsonl = (records) => records.map((r) => JSON.stringify(r)).join('\n') + '\n';
function write(file, records, mtimeMs) {
  fs.writeFileSync(file, jsonl(records));
  if (mtimeMs) fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs));
  return file;
}
function writeZst(file, records) {
  fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(jsonl(records))));
  fs.utimesSync(file, new Date(T0 + 60_000), new Date(T0 + 60_000));
  return file;
}
const ev = (ms, payload) => ({ timestamp: iso(ms), type: 'event_msg', payload });
function commandItem(ms, script, extra = {}) {
  return ev(ms, { type: 'item_completed', item: { type: 'CommandExecution', id: `item-${ms}`, command: ['/bin/zsh', '-lc', script],
    cwd: '/work/project', duration: { secs: 4, nanos: 500000000 }, exit_code: 0, aggregated_output: '', process_id: '4242',
    source: 'unified_exec_startup', status: 'completed', ...extra } });
}

test('a codex turn that ends in task_complete.error is failed, and turn_aborted is stopped', async (t) => {
  const file = path.join(tmp(t), 'rollout.jsonl'); const scan = createScanner();
  write(file, [
    ev(T0, { type: 'task_started' }),
    ev(T0 + 1000, { type: 'task_complete', last_agent_message: 'All four checks pass.', turn_id: 't1' }),
  ]);
  let signal = (await scan(file, 'codex')).signal;
  assert.equal(signal.outcome, 'done');
  fs.appendFileSync(file, [ev(T0 + 2000, { type: 'task_started' }),
    ev(T0 + 3000, { type: 'task_complete', last_agent_message: null, error: { message: 'stream disconnected', codex_error_info: {} } })]
    .map((r) => JSON.stringify(r)).join('\n') + '\n');
  signal = (await scan(file, 'codex')).signal;
  assert.equal(signal.outcome, 'failed', 'a failed turn is never "done"');
  fs.appendFileSync(file, [ev(T0 + 4000, { type: 'task_started' }), ev(T0 + 5000, { type: 'turn_aborted', reason: 'interrupted' })]
    .map((r) => JSON.stringify(r)).join('\n') + '\n');
  signal = (await scan(file, 'codex')).signal;
  assert.equal(signal.outcome, 'stopped'); assert.equal(signal.working, false);
});

test('the command can exit 0 around a failed child turn; the child outcome wins', () => {
  const task = { status: 'completed', startedMs: T0 };
  assert.equal(agentState(task, { signal: { endedMs: T0 + 10, working: false, outcome: 'failed' } }), 'failed');
  assert.equal(agentState(task, { signal: { endedMs: T0 + 10, working: false, outcome: 'stopped' } }), 'stopped');
  assert.equal(agentState(task, { signal: { endedMs: T0 + 10, working: false, outcome: 'done' } }), 'done');
  assert.equal(agentState({ status: 'failed', startedMs: T0 }, { signal: { endedMs: T0 + 10, outcome: 'done' } }), 'failed');
  assert.equal(agentState({ startedMs: T0 }, { signal: { endedMs: T0 + 10, working: false, outcome: 'failed' } }), 'failed');
});

test('codex shell dispatches are captured from CommandExecution items, with the --json thread id', async (t) => {
  const file = path.join(tmp(t), 'parent.jsonl'); const scan = createScanner();
  write(file, [
    commandItem(T0 + 5000, 'ls -la'),
    commandItem(T0 + 9000, `codex exec --json -s workspace-write "Review the parser" > out.jsonl`, {
      aggregated_output: `{"type":"thread.started","thread_id":"${CHILD}"}\n{"type":"turn.started"}\n` }),
    commandItem(T0 + 12000, 'claude -p "Summarise"', { exit_code: 1, status: 'failed' }),
  ]);
  const { commands } = (await scan(file, 'codex')).signal;
  assert.equal(commands.length, 2, 'only commands that can launch an agent are inventory');
  assert.equal(commands[0].threadId, CHILD);
  assert.equal(commands[0].startedMs, T0 + 9000 - 4500, 'start = completion minus duration');
  assert.equal(commands[0].endedMs, T0 + 9000); assert.equal(commands[0].status, 'completed');
  assert.equal(commands[1].status, 'failed'); assert.equal(commands[1].exitCode, 1);
  assert.equal(codexCommandText(['/usr/bin/env', 'codex', 'exec', 'two words']), "/usr/bin/env codex exec 'two words'");
  assert.equal(startedThreadId('{"type":"turn.started"}'), null);
});

test('Codex 0.160 value flags never become the prompt; -i is multi-valued like clap', () => {
  const task = (command) => ({ id: 'c', command, startedMs: T0 });
  const flags = 'codex exec -p work --profile=x -m gpt-x --add-dir /extra --output-schema s.json --color never --thread-source user'
    + ' --local-provider ollama --enable fast --disable slow -a never -c k=v -s read-only -C /work/project "Review it"';
  const d = dispatchFor(task(flags), '/elsewhere');
  assert.equal(d.provider, 'codex'); assert.equal(d.prompt, 'Review it'); assert.equal(d.model, 'gpt-x'); assert.equal(d.cwd, '/work/project');
  // Measured with codex 0.160.0: `exec -i a.png "hello"` reads "hello" as a second image and asks stdin for a prompt.
  assert.equal(dispatchFor(task('codex exec -i a.png "Review it"'), '/w').prompt, '');
  assert.equal(dispatchFor(task('codex exec "Review it" -i a.png b.png'), '/w').prompt, 'Review it');
  // Claude's and Cursor's -p is --print and takes no value.
  assert.equal(dispatchFor(task('claude -p "Review it"'), '/w').prompt, 'Review it');
  assert.equal(dispatchFor(task('cursor-agent -p "Review it"'), '/w').prompt, 'Review it');
  // zsh -lc wrappers unwrap like bash -c.
  assert.equal(dispatchFor(task(`zsh -lc 'codex exec "Inner"'`), '/w').prompt, 'Inner');
  const fork = dispatchFor(task(`codex exec fork ${PARENT} "Try again"`), '/w');
  assert.equal(fork.forkOf, PARENT); assert.equal(fork.prompt, 'Try again'); assert.equal(fork.resumeId, null);
  const out = dispatchFor(task('codex exec --ephemeral --worktree -o last.txt "Go"'), '/w');
  assert.deepEqual([out.ephemeral, out.worktree, out.prompt], [true, true, 'Go']);
});

function codexParent(command, extra = {}) {
  return { id: 'claude-parent', isLive: true, cwd: '/work/project', title: 'Parent', background: { tasks: [
    { id: 'task', command, cwd: '/work/project', startedMs: T0, endedMs: T0 + 20000, lastSignalMs: T0 + 20000, status: 'completed', description: 'Dispatch', kind: 'command', ...extra }] } };
}
const execRoot = (id, startedMs, lineage = {}) => ({ id, provider: 'codex', cwd: '/work/project', title: id, lineage: { kind: 'exec', startedMs, parentThreadId: null, forkedFromId: null, ...lineage }, signal: {} });

test('ephemeral and worktree children stay unlinked instead of guessed; fork links to its exact source', () => {
  const roots = [execRoot(CHILD, T0 + 2000)];
  const ephemeral = linkDispatches([codexParent('codex exec --ephemeral "Go"')], roots).dispatches[0];
  assert.equal(ephemeral.childId, undefined);
  const worktree = linkDispatches([codexParent('codex exec --worktree "Go"')], roots).dispatches[0];
  assert.equal(worktree.childId, undefined, 'a same-cwd root is not proof for a managed worktree child');
  const forkCmd = `codex exec fork ${PARENT} "Again"`;
  assert.equal(linkDispatches([codexParent(forkCmd)], [execRoot(CHILD, T0 + 2000, { forkedFromId: 'someone-else' })]).dispatches[0].childId, undefined);
  assert.equal(linkDispatches([codexParent(forkCmd)], [execRoot(CHILD, T0 + 2000, { forkedFromId: PARENT })]).dispatches[0].childId, CHILD);
});

test('a codex parent gets a group: its shell dispatches and its subagents, never its guardians', async (t) => {
  const dir = tmp(t);
  const now = T0 + 60_000;
  const parentFile = write(path.join(dir, 'parent.jsonl'), [
    { timestamp: iso(T0), type: 'session_meta', payload: { id: PARENT, cwd: '/work/project', source: 'cli' } },
    ev(T0 + 100, { type: 'task_started' }),
    commandItem(T0 + 9000, 'codex exec --json "Review the parser"', { aggregated_output: `{"type":"thread.started","thread_id":"${CHILD}"}\n` }),
    ev(T0 + 30000, { type: 'task_complete', last_agent_message: 'Dispatched.' }),
  ], now - 1000);
  const childFile = write(path.join(dir, 'child.jsonl'), [
    ev(T0 + 5000, { type: 'task_started' }),
    ev(T0 + 8000, { type: 'task_complete', last_agent_message: null, error: { message: 'usage limit reached' } }),
  ], now - 2000);
  const subFile = write(path.join(dir, 'sub.jsonl'), [
    ev(T0 + 6000, { type: 'task_started' }), ev(T0 + 7000, { type: 'task_complete', last_agent_message: 'Found two bugs.' }),
  ], now - 3000);
  const guardFile = write(path.join(dir, 'guard.jsonl'), [ev(T0 + 6500, { type: 'task_complete' })], now - 3000);
  const raw = fs.readFileSync(parentFile, 'utf8').replace(/"\/work\/project"/g, JSON.stringify(dir));
  fs.writeFileSync(parentFile, raw); fs.utimesSync(parentFile, new Date(now - 1000), new Date(now - 1000));
  const rows = [
    { id: PARENT, provider: 'codex', path: parentFile, cwd: dir, title: 'Codex orchestrator', project: 'project', lastWriteMs: now - 1000, lineage: { kind: 'cli', parentThreadId: null, startedMs: T0 } },
    { id: CHILD, provider: 'codex', path: childFile, cwd: dir, title: 'Review the parser', lastWriteMs: now - 2000, lineage: { kind: 'exec', parentThreadId: null, startedMs: T0 + 5000 } },
    { id: SUB, provider: 'codex', path: subFile, cwd: dir, title: 'Ohm (/root/check)', firstPrompt: 'Check the parser', lastWriteMs: now - 3000, lineage: { kind: 'subagent', parentThreadId: PARENT, startedMs: T0 + 6000 } },
    { id: GUARD, provider: 'codex', path: guardFile, cwd: dir, title: 'approval review', lastWriteMs: now - 3000, lineage: { kind: 'guardian', parentThreadId: PARENT, startedMs: T0 + 6500 } },
  ];
  const result = await scanRows(rows, [PARENT], now, { homes: [], contextCacheDir: dir });
  const group = result.built.groups.find((g) => g.parentId === PARENT);
  assert.ok(group, 'a codex session with dispatches and subagents is a parent');
  assert.equal(result.built.groups.length, 1, 'children are never parents of their own group');
  assert.equal(result.built.delegatedBy[CHILD], PARENT, 'the --json thread id is an exact link');
  const dispatched = group.agents.find((a) => a.id === CHILD);
  assert.equal(dispatched.state, 'failed');
  assert.equal(dispatched.prompt, 'Review the parser');
  const sub = group.agents.find((a) => a.id === SUB);
  assert.equal(sub.state, 'done'); assert.equal(sub.sessionId, SUB);
  assert.equal(group.agents.length, 2);
});

test('a codex exec root dispatched by a claude parent is not also drawn as a codex parent', async (t) => {
  const dir = tmp(t); const now = T0 + 60_000;
  const parentFile = write(path.join(dir, 'claude.jsonl'), [
    { type: 'assistant', timestamp: iso(T0), cwd: dir, message: { content: [{ type: 'tool_use', id: 'd', name: 'Bash', input: { command: `codex exec resume ${CHILD} "Round 2"` } }] } },
    { type: 'user', timestamp: iso(T0 + 1), message: { content: [{ type: 'tool_result', tool_use_id: 'd', content: 'Command running in background with ID: d1.' }] } },
  ], now - 1000);
  const childFile = write(path.join(dir, 'child.jsonl'), [
    ev(T0 + 2000, { type: 'task_started' }), commandItem(T0 + 3000, 'claude -p "nested"'),
  ], now - 500);
  const rows = [
    { id: 'claude-parent', path: parentFile, lastActive: iso(now - 1000), cwd: dir },
    { id: CHILD, provider: 'codex', path: childFile, cwd: dir, lastWriteMs: now - 500, lineage: { kind: 'exec', parentThreadId: null, startedMs: T0 + 2000 } },
  ];
  const result = await scanRows(rows, ['claude-parent'], now, { homes: [], contextCacheDir: dir });
  assert.deepEqual(result.built.groups.map((g) => g.parentId), ['claude-parent']);
});

test('only real dispatches enter the capped command inventory; lookalikes cannot evict them', async (t) => {
  const file = path.join(tmp(t), 'parent.jsonl'); const scan = createScanner();
  const lookalikes = ['sed -n 1,80p src/codex-screen.js', 'cat ~/.claude/settings.json', 'rg claude src', 'codex --help',
    'claude --version', 'ls ~/.codex/sessions', 'git log --grep codex'];
  const records = [ev(T0, { type: 'task_started' }), commandItem(T0 + 1000, 'codex exec --json "BATCH TITLE: A"')];
  for (let i = 0; i < 70; i++) records.push(commandItem(T0 + 2000 + i * 10, lookalikes[i % lookalikes.length]));
  records.push(commandItem(T0 + 5000, 'cd /w/lane1 && claude -p "BATCH TITLE: B"'));
  write(file, records);
  const { commands } = (await scan(file, 'codex')).signal;
  assert.deepEqual(commands.map((c) => c.command), ['codex exec --json "BATCH TITLE: A"', 'cd /w/lane1 && claude -p "BATCH TITLE: B"'],
    'the first dispatch survives seventy lookalike commands');
});

const childRecords = (id, end) => [
  { timestamp: iso(T0), type: 'session_meta', payload: { id, source: { subagent: { thread_spawn: { parent_thread_id: PARENT } } } } },
  { timestamp: iso(T0 + 10), type: 'turn_context', payload: { model: 'gpt-5.6-sol' } },
  ev(T0 + 100, { type: 'task_started' }),
  ...end,
];
const row = (id, file, extra = {}) => ({
  id, path: file, provider: 'codex', title: id.slice(-1), lastActive: iso(T0), lastWriteMs: T0 + 60_000,
  lineage: { kind: 'subagent', parentThreadId: PARENT, startedMs: T0 }, delegatedBy: PARENT, ...extra,
});

test('a compressed child that ended reports done or failed, and a cut one reads ended', { skip: noZstd }, async (t) => {
  const dir = tmp(t);
  const doneFile = writeZst(path.join(dir, `rollout-${DONE}.jsonl.zst`), childRecords(DONE, [
    ev(T0 + 2000, { type: 'task_complete', last_agent_message: 'Audit finished: 3 issues.' }),
  ]));
  const failedFile = writeZst(path.join(dir, `rollout-${FAILED}.jsonl.zst`), childRecords(FAILED, [
    ev(T0 + 2000, { type: 'task_complete', last_agent_message: null, error: { message: 'stream disconnected' } }),
  ]));
  // Closed inside a turn (the process died, codex compressed it later).
  const cutFile = writeZst(path.join(dir, `rollout-${CUT}.jsonl.zst`), childRecords(CUT, [
    ev(T0 + 2000, { type: 'item_completed', item: { type: 'AgentMessage', phase: 'commentary', content: [{ type: 'text', text: 'Working.' }] } }),
  ]));
  // A PLAIN child mid-turn is still a live candidate: running.
  const plainFile = path.join(dir, `rollout-${PLAIN}.jsonl`);
  fs.writeFileSync(plainFile, jsonl(childRecords(PLAIN, [])));
  fs.utimesSync(plainFile, new Date(T0 + 60_000), new Date(T0 + 60_000));
  const parentFile = path.join(dir, `rollout-${PARENT}.jsonl`);
  fs.writeFileSync(parentFile, jsonl([ev(T0, { type: 'task_started' }), ev(T0 + 60_000, { type: 'task_complete', last_agent_message: 'ok' })]));
  fs.utimesSync(parentFile, new Date(T0 + 60_000), new Date(T0 + 60_000));

  const rows = [
    { id: PARENT, path: parentFile, provider: 'codex', title: 'Parent', lastActive: iso(T0), lastWriteMs: T0 + 60_000, lineage: null, delegatedBy: null },
    row(DONE, doneFile, { compressed: true }), row(FAILED, failedFile, { compressed: true }),
    row(CUT, cutFile, { compressed: true }), row(PLAIN, plainFile),
  ];
  const now = T0 + 120_000;
  const out = await scanRows(rows, [PARENT], now, {});
  const group = out.built.groups.find((g) => g.parentId === PARENT);
  assert.ok(group, 'the parent draws a group');
  const agent = (id) => group.agents.find((a) => a.sessionId === id);
  assert.equal(agent(DONE).state, 'done');
  assert.equal(agent(DONE).model, 'gpt-5.6-sol');
  assert.equal(agent(FAILED).state, 'failed');
  assert.equal(agent(CUT).state, 'ended', 'a closed rollout cannot still be running');
  assert.equal(agent(PLAIN).state, 'running', 'a plain mid-turn child is still running');
});

test('a compressed child is decompressed once while its size and mtime hold', { skip: noZstd }, async (t) => {
  const dir = tmp(t);
  const file = writeZst(path.join(dir, `rollout-${DONE}.jsonl.zst`), childRecords(DONE, [
    ev(T0 + 2000, { type: 'task_complete', last_agent_message: 'Done.' }),
  ]));
  let opens = 0;
  const original = reader.rolloutStream;
  reader.rolloutStream = (...args) => { opens += 1; return original(...args); };
  t.after(() => { reader.rolloutStream = original; });
  // The worker requires the helper at load; reload it so the spy is the one it holds.
  delete require.cache[require.resolve('../../src/main/providers/delegations-worker.js')];
  const { createScanner: freshScanner } = require('../../src/main/providers/delegations-worker.js');
  const scan = freshScanner();
  const first = await scan(file, 'codex');
  const second = await scan(file, 'codex');
  assert.equal(opens, 1, 'the second scan is a cache hit');
  assert.equal(second, first);
  assert.equal(first.signal.outcome, 'done');
  // A changed file is read again.
  writeZst(file, childRecords(DONE, [ev(T0 + 3000, { type: 'turn_aborted' })]));
  fs.utimesSync(file, new Date(T0 + 90_000), new Date(T0 + 90_000));
  assert.equal((await scan(file, 'codex', { mark: 'the row moved' })).signal.outcome, 'stopped');
  assert.equal(opens, 2);
  assert.equal(typeof createScanner, 'function');
});

test('a fold cache of an older format answers the launch as it is and is read again on the next pass', async (t) => {
  const dir = tmp(t); const cacheFile = path.join(dir, 'fold.json');
  const file = write(path.join(dir, 'child.jsonl'), [ev(T0, { type: 'task_started' }), ev(T0 + 1000, { type: 'task_complete', error: { message: 'quota' } })]);
  const first = createScanner(); await first(file, 'codex'); await first.save(cacheFile);
  // What the previous release's fold left: a codex signal with no failed outcome.
  const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  saved.format = 'da8a47743f347015';
  saved.files[file].signal = { lastSignalMs: T0 + 1000, working: false, outcome: 'done', endedMs: T0 + 1000 };
  fs.writeFileSync(cacheFile, JSON.stringify(saved));
  const second = createScanner(); second.load(cacheFile);
  assert.equal((await second(file, 'codex')).signal.outcome, 'done', 'the launch waits for no reread');
  await second.save(cacheFile);
  const third = createScanner(); third.load(cacheFile);
  assert.equal((await third(file, 'codex')).signal.outcome, 'done', 'nor does one after a quick exit');
  assert.equal((await second(file, 'codex')).signal.outcome, 'failed', 'the old codex fold is not trusted for longer');
  await second.save(cacheFile);
  const fourth = createScanner(); fourth.load(cacheFile);
  assert.equal((await fourth(file, 'codex')).signal.outcome, 'failed');
});

test('an archived log the previous release could not read is read again after the upgrade', async (t) => {
  const dir = tmp(t); const cacheFile = path.join(dir, 'fold.json');
  const file = path.join(dir, 'child.jsonl.zst');
  writeZst(file, [ev(T0, { type: 'task_started' }), ev(T0 + 1000, { type: 'task_complete' })]);
  const first = createScanner(); await first(file, 'codex'); await first.save(cacheFile);
  // It folded the compressed bytes as text and found nothing.
  const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  saved.format = 'da8a47743f347015';
  saved.files[file].signal = {};
  fs.writeFileSync(cacheFile, JSON.stringify(saved));
  const second = createScanner(); second.load(cacheFile);
  await second(file, 'codex'); await second.save(cacheFile);
  assert.equal((await second(file, 'codex')).signal.outcome, 'done');
});

test('a dispatch typed into PowerShell is a dispatch', async (t) => {
  const file = path.join(tmp(t), 'parent.jsonl');
  const shell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  write(file, [
    commandItem(T0 + 9000, '', { command: [shell, '-Command', "node C:/tools/astra-run/astra-run.mjs --home ocean --cd C:/dev/app 'Review the parser'"] }),
    commandItem(T0 + 9500, '', { command: [shell, '-NoProfile', '-Command', '& "C:\\Program Files\\nodejs\\codex.cmd" exec --json "Second"'] }),
    commandItem(T0 + 9900, '', { command: [shell, '-Command', 'Get-Content C:\\w\\codex-exec.js'] }),
  ]);
  const { commands } = (await createScanner()(file, 'codex')).signal;
  assert.deepEqual(commands.map((task) => { const { provider, prompt, cwd } = dispatchFor(task, '/w'); return [provider, prompt, cwd]; }),
    [['codex', 'Review the parser', 'C:/dev/app'], ['codex', 'Second', '/work/project']]);
});

test('a command that only mentions an agent starts none', () => {
  const none = [
    'codex exec --help | Select-String json', 'codex login --help', 'codex login; Select-String exec x.txt', 'codex resume exec', 'claude mcp list | Select-String -p',
    "$js = @'\nconst a = 'x';\ncodex exec \"Go\"\n'@; Set-Content a.mjs $js",
    "cat > a.sh <<'EOF'\nit's here\ncodex exec \"Go\"\nEOF\necho done", 'cat > a.sh <<EOF\nclaude -p "Go"\nEOF',
  ];
  for (const command of none) assert.equal(dispatchFor({ command }, '/w'), null, command);
  const some = [
    ["cat > brief.md <<'EOF'\nit's long\nEOF\ncodex exec \"Go\"", 'Go'], ['codex -m gpt-x -c a=b exec "Go"', 'Go'], ["codex exec @'\nIt's 'quoted'\nmore\n'@", "It's 'quoted'"],
    ['Set-Location C:\\w\ncodex exec --json `\r\n  "Go"', 'Go'], ['codex exec \\\n  --json "Go"', 'Go'],
    ["codex exec - <<'EOF'\nit's the brief\nEOF", ''],
  ];
  for (const [command, prompt] of some) assert.equal(dispatchFor({ command }, '/w')?.prompt, prompt, command);
});

test('a warm scan parses each command and indexes each root once across ownership passes', async t => {
  const dir = tmp(t);
  const rows = [PARENT, CHILD].map((id, i) => row(id,
    write(path.join(dir, id + '.jsonl'), [
      commandItem(T0 + 5000, 'codex exec resume ' + (i ? SUB : CHILD)),
    ]), { cwd: '/work/project', lineage: { kind: 'exec', startedMs: T0 }, delegatedBy: null }));
  const run = () => scanRows(rows, [], T0 + 10000, { homes: [] });
  const cold = await run();
  assert.deepEqual(cold.built.delegatedBy, { [CHILD]: PARENT });
  let parses = 0, roots = 0;
  // The resident commands and root paths are coerced to strings by the grammar and index.
  for (const p of cold.providers) {
    const task = p.signal.commands[0];
    const text = task.command;
    task.command = { toString() { parses++; return text; } };
  }
  for (const r of rows) r.cwd = { toString() { roots++; return '/work/project'; } };
  const warm = await run();
  assert.deepEqual(warm.built.delegatedBy, cold.built.delegatedBy);
  assert.deepEqual([parses, roots], [2, 2]);
});

test('an exact claim in one ownership pass cannot survive a conflict in the next', () => {
  const { createDispatchPass } = require('../../src/main/providers/delegations.js');
  const providers = [{ id: CHILD, provider: 'codex' }];
  const parent = id => ({ id, background: { tasks: [{ id, command: 'codex exec resume ' + CHILD }] } });
  const first = parent(PARENT);
  const pass = createDispatchPass(providers);
  const alone = linkDispatches([first], providers, pass);
  const both = [first, parent(SUB)];
  assert.deepEqual(linkDispatches(both, providers, pass), linkDispatches(both, providers));
  assert.equal(alone.dispatches[0].child.id, CHILD);
});

test('a Codex shell links a Gemini print child from stream output and rejects two identities', async t => {
  const dir = tmp(t);
  const run = 'agy --output-format stream-json -p "go"';
  const init = id => JSON.stringify({ event: 'init', conversation_id: id, init: {} });
  const rows = [CHILD, SUB].map(id => ({ provider: 'gemini', id, headless: true, lastWriteMs: T0,
    path: write(path.join(dir, id), [{ type: 'USER_INPUT', created_at: iso(T0) }], T0) }));
  const check = async output => {
    const parent = { id: PARENT, provider: 'codex', lastWriteMs: T0,
      path: write(path.join(dir, String(output.length)), [commandItem(T0, run, { aggregated_output: output })], T0) };
    return (await scanRows([parent, ...rows], [], T0 + 1000, { homes: [] })).built.delegatedBy;
  };
  assert.deepEqual(await check(init(CHILD)), { [CHILD]: PARENT });
  assert.deepEqual(await check(init(CHILD) + '\n' + init(SUB)), {});
});

test('a failed print resume cannot own a chat, even when classified as headless later', async t => {
  const dir = tmp(t);
  const row = { provider: 'gemini', id: CHILD, lastWriteMs: T0, path: write(path.join(dir, CHILD), [ev(T0, {})], T0) };
  const parent = { provider: 'codex', id: PARENT, lastWriteMs: T0, path: write(path.join(dir, PARENT), [
    commandItem(T0, 'agy -p next --conversation=' + CHILD, { exit_code: 1, status: 'failed' }),
  ], T0) };
  for (const headless of [false, true, undefined]) {
    assert.deepEqual((await scanRows([parent, { ...row, headless }], [], T0, { homes: [] })).built.delegatedBy, {});
  }
});

test('the worker receives headless evidence after grace, and never claims an interactive chat', async t => {
  const dir = tmp(t), now = Date.now();
  const child = { provider: 'gemini', id: CHILD, lastWriteMs: now, path: write(path.join(dir, CHILD), [{ type: 'USER_INPUT' }], now) };
  const parent = { provider: 'codex', id: PARENT, lastWriteMs: now, path: write(path.join(dir, PARENT), [
    commandItem(now, 'agy -p next --conversation=' + CHILD),
  ], now) };
  const index = require('../../src/main/providers/delegations.js').createDelegationIndex({ homes: [] });
  t.after(() => index.close());
  const link = async extra => (await index.scan([parent, { ...child, ...extra }])).built.delegatedBy;
  assert.deepEqual(await link({ headless: false }), {});
  assert.deepEqual(await link({ headless: true }), { [CHILD]: PARENT });
  assert.deepEqual(await link({ headless: true, railPromoted: true }), {});
});

test('upgrade shows saved Claude and Codex evidence before rereading either or a new Gemini log', async t => {
  const dir = tmp(t), cache = path.join(dir, 'background-fold-2.json');
  const command = 'agy -p go --conversation=' + CHILD;
  const claude = write(path.join(dir, 'claude'), [
    { type: 'assistant', timestamp: iso(T0), message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command } }] } },
    { type: 'user', timestamp: iso(T0), message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } },
  ]);
  const codex = write(path.join(dir, 'codex'), [commandItem(T0, command)]);
  const gemini = write(path.join(dir, 'gemini'), [{ type: 'USER_INPUT', created_at: iso(T0) }]);
  const first = createScanner();
  await first(claude);
  await first(codex, 'codex');
  await first.save(cache);
  const old = JSON.parse(fs.readFileSync(cache));
  old.files[claude].state.tasks = {};
  old.files[codex].signal.commands = [{ id: 'existing' }];
  const open = t.mock.method(fs.promises, 'open');
  for (const format of ['f5ba303d907a2dc3', '70808e354fa0b9a1', 'fe2e588300d2283c', 'af5c13ddab938827']) {
    fs.writeFileSync(cache, JSON.stringify({ ...old, format }));
    const scanner = createScanner();
    assert.equal(scanner.load(cache), true, format);
    open.mock.resetCalls();
    assert.deepEqual((await scanner(claude)).state.tasks, {});
    assert.equal((await scanner(codex, 'codex')).signal.commands[0].id, 'existing');
    await scanner(gemini, 'gemini');
    assert.equal(open.mock.callCount(), 0);
    assert.equal(scanner.nextMs(), 5000);
    await scanner.save(cache);
    const restart = createScanner();
    assert.equal(restart.load(cache), true);
    assert.equal((await restart(codex, 'codex')).signal.commands[0].id, 'existing');
    assert.equal(restart.nextMs(), 5000);
    assert.equal((await scanner(codex, 'codex')).signal.commands[0].command, command);
    assert.equal((await scanner(claude)).state.tasks['cmd:a'].command, command);
    assert.equal((await scanner(gemini, 'gemini')).signal.working, true);
  }
});

test('the worker imports fold 2 without a cold first pass and keeps it for rollback', async t => {
  const dir = tmp(t), now = Date.now();
  const old = path.join(dir, 'background-fold-2.json'), cacheFile = path.join(dir, 'background-fold-3.json');
  const file = write(path.join(dir, PARENT), [commandItem(now, 'agy -p next --conversation=' + CHILD)], now);
  const first = createScanner();
  await first(file, 'codex');
  await first.save(old);
  const saved = JSON.parse(fs.readFileSync(old));
  saved.format = 'f5ba303d907a2dc3';
  saved.files[file].signal.commands = [];
  fs.writeFileSync(old, JSON.stringify(saved));
  const rows = [{ id: PARENT, provider: 'codex', path: file, lastWriteMs: now },
    { id: CHILD, provider: 'gemini', headless: true, lastWriteMs: now,
      path: write(path.join(dir, CHILD), [{ type: 'USER_INPUT', created_at: iso(now) }], now) }];
  const index = require('../../src/main/providers/delegations.js').createDelegationIndex({ homes: [] }, { cacheFile });
  try {
    const initial = await index.scan(rows);
    assert.deepEqual(initial.built.delegatedBy, {});
    assert.equal(initial.provisional, true);
    assert.equal(initial.nextMs, 5000);
    const refreshed = await index.scan(rows);
    assert.deepEqual(refreshed.built.delegatedBy, { [CHILD]: PARENT });
    assert.equal(refreshed.provisional, false);
  } finally { await index.close(); }
  assert.deepEqual(JSON.parse(fs.readFileSync(old)), saved);
  assert.ok(fs.existsSync(cacheFile));
});

test('new Gemini logs share the old fold time budget and stay due until read', async t => {
  const dir = tmp(t), cache = path.join(dir, 'background-fold-2.json');
  const old = write(path.join(dir, PARENT), [ev(T0, { type: 'task_started' })]);
  const fresh = write(path.join(dir, CHILD), [{ type: 'USER_INPUT', created_at: iso(T0) }]);
  const first = createScanner();
  await first(old, 'codex');
  await first.save(cache);
  const snapshot = JSON.parse(fs.readFileSync(cache));
  fs.writeFileSync(cache, JSON.stringify({ ...snapshot, format: 'f5ba303d907a2dc3' }));
  const scanner = createScanner();
  scanner.load(cache);
  let elapsed = 0;
  t.mock.method(performance, 'now', () => (elapsed += 2100));
  await scanner(old, 'codex');
  await scanner(fresh, 'gemini');
  scanner.endPass();
  assert.equal((await scanner(old, 'codex')).signal.working, true);
  assert.equal((await scanner(fresh, 'gemini')).signal.working, undefined);
  assert.equal(scanner.provisional(), true);
  assert.equal(scanner.nextMs(), 5000);
  scanner.endPass();
  assert.equal((await scanner(fresh, 'gemini')).signal.working, true);
  assert.equal(scanner.provisional(), false);
});

test('an open Codex window is in a turn until Codex writes its end, however long it is silent', async (t) => {
  const { runStateCue } = require('../../src/shared/session-run-state.cjs');
  const dir = tmp(t); const now = T0 + 5 * 60 * 60 * 1000;
  const row = (id, records) => ({ id, provider: 'codex', path: write(path.join(dir, `${id}.jsonl`), records, T0), cwd: '/work/project', lastWriteMs: T0 });
  const rows = [
    // Silent for almost five hours in one command.
    row(DONE, [ev(T0, { type: 'task_started' }), ev(T0 + 60_000, { type: 'token_count' })]),
    row(FAILED, [ev(T0, { type: 'task_started' }), ev(T0 + 60_000, { type: 'task_complete' })]),
    // Left open by a program that was killed; the window it is resumed in began later.
    row(CUT, [ev(T0, { type: 'task_started' })]),
    // At work, and in no window here.
    row(PLAIN, [ev(T0, { type: 'task_started' })]),
  ];
  const since = { [DONE]: T0 - 1000, [FAILED]: T0 - 1000, [CUT]: T0 + 1000 };
  const result = await scanRows(rows, [DONE, FAILED, CUT], now, { homes: [], contextCacheDir: dir }, since);
  const said = new Map(result.parents.map((parent) => [parent.id, parent.background]));
  assert.equal(said.get(DONE).turnOpen, true);
  assert.equal(said.get(FAILED).turnOpen, false);
  assert.equal(said.get(FAILED).lastTurnEndMs, T0 + 60_000);
  assert.equal(said.get(CUT).turnOpen, false);
  assert.ok(!said.has(PLAIN));
  const cue = (id, header) => runStateCue({ id, provider: 'codex', isLive: true, background: said.get(id) }, null, header, now)?.kind;
  assert.equal(cue(DONE), 'running', 'the list, and the phone, say that it works');
  assert.equal(cue(FAILED), 'ready');
  assert.equal(cue(CUT), 'ready');
  // Its own window reads the end at once, up to a minute before the list does.
  assert.equal(cue(DONE, { working: false }), 'ready');
});

test('an open Codex window with helpers keeps them and says its turn', async (t) => {
  const dir = tmp(t); const now = T0 + 60 * 60 * 1000;
  const rows = [
    { id: PARENT, provider: 'codex', path: write(path.join(dir, 'parent.jsonl'), [ev(T0, { type: 'task_started' })], T0), cwd: '/work/project', lastWriteMs: T0 },
    { id: SUB, provider: 'codex', path: write(path.join(dir, 'sub.jsonl'), [ev(T0 + 1000, { type: 'task_started' })], T0), cwd: '/work/project', lastWriteMs: T0,
      lineage: { kind: 'subagent', parentThreadId: PARENT } },
  ];
  const result = await scanRows(rows, [PARENT], now, { homes: [], contextCacheDir: dir }, { [PARENT]: T0 - 1000 });
  const mine = result.parents.filter((parent) => parent.id === PARENT);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].background.turnOpen, true);
  assert.equal(result.built.groups.find((group) => group.parentId === PARENT)?.agents.length ?? 1, 1);
});
