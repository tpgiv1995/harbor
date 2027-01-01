'use strict';

// What one shell command started, read with each launcher's own grammar.
// Everything here is synthetic.

const test = require('node:test');
const assert = require('node:assert/strict');
const { dispatchFor, linkDispatches, buildDelegationGroups } = require('../../src/main/providers/delegations.js');
const { codexCommandText } = require('../../src/main/providers/codex-command.js');

const OLD = '00000000-0000-4000-8000-000000000001';
const NEW = '00000000-0000-4000-8000-000000000002';
const parent = (command, extra = {}) => ({ id: 'parent', isLive: true, cwd: '/work/project', title: 'Parent', background: { tasks: [
  { id: 'task', command, startedMs: 1000, lastSignalMs: 1000, status: 'running', description: 'Dispatch', kind: 'command', ...extra }] } });
const root = (id, startedMs) => ({ id, provider: 'codex', cwd: '/work/project', title: id, lineage: { kind: 'exec', startedMs }, signal: { working: true, lastSignalMs: startedMs } });
const read = (command) => dispatchFor(parent(command).background.tasks[0], '/work/project');

test('the launcher\'s --resume names the session, and an unrelated new worker is not it', () => {
  const command = `node C:/tools/astra-run/astra-run.mjs --home work --cd /work/project --resume ${OLD} "A late note"`;
  const d = read(command);
  assert.deepEqual([d.resumeId, d.prompt, d.cwd], [OLD, 'A late note', '/work/project']);
  const links = linkDispatches([parent(command)], [root(NEW, 2000)]);
  assert.equal(links.dispatches[0].childId, OLD);
  assert.deepEqual(links.delegatedBy, { [OLD]: 'parent' });
});

test('a resume whose session cannot be read is never matched by time and folder', () => {
  for (const command of [
    'astra-run --cd /work/project --resume "$SESSION" "More"',
    'codex exec resume --last "More"',
    'codex exec resume my-thread "More"',
  ]) assert.deepEqual(linkDispatches([parent(command)], [root(NEW, 2000)]).delegatedBy, {}, command);
  assert.equal(read('codex exec resume --last "More"').prompt, 'More');
  assert.equal(read('codex exec resume my-thread "More"').prompt, 'More');
});

test('options may sit between resume or fork and the session id', () => {
  const resume = read(`codex exec resume --model gpt-6.3-astra ${OLD} "next"`);
  assert.deepEqual([resume.resumeId, resume.model, resume.prompt], [OLD, 'gpt-6.3-astra', 'next']);
  const fork = read(`codex exec fork -c k=v --json ${OLD} "again"`);
  assert.deepEqual([fork.forkOf, fork.resumeId, fork.prompt], [OLD, null, 'again']);
});

test('the value of a newer codex option is not the prompt', () => {
  for (const flag of ['--verbosity low', '--effort high', '--reasoning-summary none', '--service-tier fast', '--cyber-access-program x',
    '--remote ws://x', '--remote-auth-token-env TOKEN', '--env e1']) {
    assert.equal(read(`codex exec "hello" ${flag}`).prompt, 'hello', flag);
  }
});

test('the launcher\'s own grammar: its option values, lane flags and redirects are not the prompt', () => {
  const d = read('astra-run --lane l1 --lane-repo r --claude-kit --past-round-3 "one more" --max-resets 2 -o out.txt "Build it" 2>&1');
  assert.deepEqual([d.prompt, d.resumeId, d.model], ['Build it', null, 'gpt-6.3-astra']);
});

test('every command in a line is its own dispatch', () => {
  const command = `codex exec resume ${OLD} "one"; codex exec resume ${NEW} "two" && claude -p "three"`;
  const { dispatches, delegatedBy } = linkDispatches([parent(command)], []);
  assert.deepEqual(dispatches.map((d) => [d.provider, d.prompt]), [['codex', 'one'], ['codex', 'two'], ['claude', 'three']]);
  assert.deepEqual(delegatedBy, { [OLD]: 'parent', [NEW]: 'parent' });
  assert.equal(new Set(dispatches.map((d) => d.id)).size, 3);
  assert.equal(dispatches[0].id, 'task', 'the first keeps the task id the rail marks as delegated');
  const [group] = buildDelegationGroups([parent(command)], [], 5000).groups;
  assert.equal(group.agents.length, 3);
  assert.deepEqual(group.tasks, [], 'the command is not listed again beside its agents');
});

test('a second command in the line leaves the first one\'s settings alone', () => {
  const { dispatches } = linkDispatches([parent('ASTRA_MODEL=gpt-x astra-run --cd /a "one"; astra-run "two"')], []);
  assert.deepEqual(dispatches.map((d) => [d.model, d.cwd]), [['gpt-x', '/a'], ['gpt-6.3-astra', '/work/project']]);
  const json = linkDispatches([parent('codex exec --json "one"; codex exec --json "two"', { threadId: OLD })], []).dispatches;
  assert.deepEqual(json.map((d) => d.threadId), [OLD, null], 'one captured thread id names one dispatch');
});

test('only a shell\'s -c or -Command is a script', () => {
  const argv = ['codex', 'exec', '-c', 'model_reasoning_effort=high', 'Review it'];
  assert.equal(codexCommandText(argv), "codex exec -c model_reasoning_effort=high 'Review it'");
  assert.equal(read(codexCommandText(argv)).prompt, 'Review it');
  assert.equal(codexCommandText(['C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-NoProfile', '-Command', 'codex exec x']), 'codex exec x');
  assert.equal(codexCommandText(['/bin/zsh', '-lc', 'npm test']), 'npm test');
  assert.equal(codexCommandText(['/usr/bin/env', 'bash', '-c', 'npm test']), 'npm test');
  assert.equal(codexCommandText(['cmd.exe', '/c', 'dir']), 'cmd.exe /c dir');
});

test('agy print runs link by recorded conversation only, with no ambiguous, interactive, or native matches', () => {
  const cmd = 'agy.exe --model gemini-4-hydrogen --effort low --print "make list" --output-format stream-json';
  const row = { id: NEW, provider: 'gemini', headless: true, cwd: '/work/project' };
  assert.equal(read(cmd)?.prompt, 'make list');
  assert.equal(read('agy -i "make list"'), null);
  assert.equal(read('echo agy -p "make list"'), null);
  const link = (p, child = row) => linkDispatches([p], [child]).delegatedBy;
  assert.deepEqual(link(parent(cmd)), {});
  const exact = parent(cmd, { conversationId: NEW });
  assert.deepEqual(link(exact), { [NEW]: 'parent' });
  assert.deepEqual(link(parent('agy -p next --conversation=' + NEW, { status: 'completed' })), { [NEW]: 'parent' });
  assert.deepEqual(link(parent('agy --conversation ' + OLD + ' --prompt=next --output-format json', { conversationId: NEW })), {});
  assert.deepEqual(link(exact, { ...row, nativeParent: 'other' }), {});
  assert.deepEqual(link(exact, root(NEW, 2000)), {});
  assert.deepEqual(link(parent(cmd + '; ' + cmd, { conversationId: NEW })), {});
  assert.deepEqual(linkDispatches([exact, { ...exact, id: 'other' }], [row]).delegatedBy, {});
});

test('Gemini must have the Codex thread id before it can claim a neighbouring exec', () => {
  const launch = extra => ({ ...parent('codex exec --json go', extra), provider: 'gemini' });
  const at = extra => linkDispatches([launch(extra)], [root(NEW, 1010)]).delegatedBy;
  assert.deepEqual(at({}), {});
  assert.deepEqual(at({ threadId: NEW }), { [NEW]: 'parent' });
});
