'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { zstdCompressSync } = require('node:zlib');
const { readStepDetail, failureOf, testTotals, CHUNK_BYTES } = require('../../src/main/providers/step-detail.js');
const { TranscriptParser } = require('../../src/main/providers/transcript.js');

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'harbor-step-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const write = (dir, name, records) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
  return file;
};
const use = (id, name, input) => ({ type: 'assistant', message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, content, isError = false) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });

test('a step gives back its whole command and its whole output', async (t) => {
  const command = `node build.js ${'--flag '.repeat(60)}`.trim();
  const file = write(folder(t), 's.jsonl', [
    use('toolu_first1', 'Bash', { command: 'echo other' }), result('toolu_first1', 'other'),
    use('toolu_second', 'Bash', { command, description: 'Build the page' }), result('toolu_second', 'line one\nline two\n'),
  ]);
  const step = await readStepDetail({ file, stepId: 'toolu_second' });
  assert.equal(step.asked.label, 'Command');
  assert.equal(step.asked.text, command);
  assert.equal(step.answer.text, 'line one\nline two');
  assert.equal(step.answer.failed, false);
});

test('a step far back in a large file is found, and a record longer than one read is whole', async (t) => {
  const big = 'x'.repeat(CHUNK_BYTES * 2 + 77);
  const filler = Array.from({ length: 40 }, (_, i) => result(`toolu_fill${i}`, 'é'.repeat(40_000)));
  const file = write(folder(t), 's.jsonl', [
    use('toolu_oldest', 'Write', { file_path: 'C:\\a\\b.txt', content: big }), result('toolu_oldest', 'File written'),
    use('toolu_longer', 'Bash', { command: 'cat big' }), result('toolu_longer', big), ...filler,
  ]);
  const step = await readStepDetail({ file, stepId: 'toolu_oldest' });
  assert.deepEqual([step.asked.label, step.asked.text], ['File', 'C:\\a\\b.txt']);
  assert.equal(step.answer.text, 'File written');
  const longer = await readStepDetail({ file, stepId: 'toolu_longer' });
  assert.equal(longer.asked.text, 'cat big');
  assert.equal(longer.answer.text.length + longer.answer.cut, big.length);
  assert.ok(longer.answer.cut > 0);
});

test('a running step shows what was asked and no answer yet', async (t) => {
  const file = write(folder(t), 's.jsonl', [use('toolu_running', 'Bash', { command: 'npm test' })]);
  fs.appendFileSync(file, '{"type":"user","message":{"content":[{"tool_use_id":"toolu_running"');
  const step = await readStepDetail({ file, stepId: 'toolu_running' });
  assert.equal(step.asked.text, 'npm test');
  assert.equal(step.answer, null);
});

test('a step that never ran says why, without the hook command line', async (t) => {
  const file = write(folder(t), 's.jsonl', [
    use('toolu_refused', 'Bash', { command: 'copy x' }),
    result('toolu_refused', 'PreToolUse:Bash hook error: [NODE_OPTIONS= "C:\\node.exe" "C:\\hooks\\guard.mjs"]: Guard denied command. Name the folder.\n', true),
  ]);
  const { answer } = await readStepDetail({ file, stepId: 'toolu_refused' });
  assert.equal(answer.refused, true);
  assert.equal(answer.text, 'Guard denied command. Name the folder.');
});

test('failures are told apart', () => {
  assert.deepEqual(failureOf('Exit code 2\nboom'), { refused: false, exit: 2 });
  assert.deepEqual(failureOf('<tool_use_error>File has not been read yet.</tool_use_error>'), { refused: false, exit: null });
  assert.equal(failureOf("The user doesn't want to proceed with this tool use.").refused, true);
  assert.equal(failureOf('Claude Code did not run this command').refused, true);
});

test('test totals come from a test command and its last summary, and from nothing else', () => {
  assert.deepEqual(testTotals('npm test', 'ℹ tests 5\nℹ pass 4\nℹ fail 1\n'), { passed: 4, failed: 1 });
  assert.deepEqual(testTotals('python -m pytest -q', '....\n2 failed, 61 passed, 1 skipped in 3.20s\n'), { passed: 61, failed: 2 });
  assert.deepEqual(testTotals('npx vitest run', ' Tests  63 passed (63)\n'), { passed: 63, failed: 0 });
  assert.deepEqual(testTotals('npx jest', 'Tests:       2 failed, 1 skipped, 63 passed, 66 total\n'), { passed: 63, failed: 2 });
  assert.equal(testTotals('cat notes.txt', 'ℹ pass 4\nℹ fail 1\n'), null);
  assert.equal(testTotals('npm test', 'no summary here'), null);
});

test('a Codex command opens from its own record, plain and compressed', async (t) => {
  const dir = folder(t);
  const file = write(dir, 'rollout.jsonl', [
    { type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'call_abcdef', name: 'exec', input: 'await tools.exec_command({cmd:"git status"})' } },
    { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', id: 'exec_123456', command: ['pwsh', '-Command', 'git status'], status: 'completed', exit_code: 1, aggregated_output: 'fatal: not a repository\n' } } },
    { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call_abcdef', output: [{ type: 'input_text', text: 'Script completed' }] } },
  ]);
  const packed = path.join(dir, 'packed.jsonl.zst');
  fs.writeFileSync(packed, zstdCompressSync(fs.readFileSync(file)));
  for (const each of [file, packed]) {
    const own = await readStepDetail({ file: each, provider: 'codex', stepId: 'exec_123456' });
    assert.deepEqual([own.asked.text, own.answer.text, own.answer.exit, own.answer.failed], ['git status', 'fatal: not a repository', 1, true]);
    const cell = await readStepDetail({ file: each, provider: 'codex', stepId: 'call_abcdef' });
    assert.match(cell.asked.text, /git status/);
    assert.equal(cell.answer.text, 'Script completed');
  }
});

test('a missing step, a missing file and a provider that keeps no output answer plainly', async (t) => {
  const file = write(folder(t), 's.jsonl', [use('toolu_here01', 'Bash', { command: 'ls' })]);
  assert.equal((await readStepDetail({ file, stepId: 'toolu_nothere' })).reason, 'not found');
  assert.equal((await readStepDetail({ file: `${file}.gone`, stepId: 'toolu_here01' })).reason, 'gone');
  assert.equal((await readStepDetail({ file, provider: 'gemini', stepId: 'toolu_here01' })).reason, 'not kept');
  assert.equal((await readStepDetail({ file, provider: 'constructor', stepId: 'toolu_here01' })).reason, 'not kept');
  assert.equal((await readStepDetail({ file, stepId: { a: 1 } })).ok, false);
});

const row = (records) => {
  const parser = new TranscriptParser('claude');
  for (const record of records) parser.applyLine(record);
  return parser.blocks.find((block) => block.kind === 'action');
};

test('the row says what happened: it failed, it never ran, or how the tests went', () => {
  const failed = row([use('toolu_a00001', 'Bash', { command: 'npm run build', description: 'Build the page' }), result('toolu_a00001', 'Exit code 2\nno', true)]);
  assert.deepEqual([failed.status, failed.said, failed.pill], ['err', 'Failed to build the page', { text: 'exit 2', tone: 'err' }]);
  const refused = row([use('toolu_a00002', 'Bash', { command: 'x', description: 'Remove the old copy' }), result('toolu_a00002', 'PreToolUse:Bash hook error: [x]: no', true)]);
  assert.deepEqual([refused.status, refused.refused, refused.said, refused.pill], ['err', true, 'Did not remove the old copy', { text: 'not run', tone: 'quiet' }]);
  const tests = row([use('toolu_a00003', 'Bash', { command: 'npm test', description: 'Run the tests' }), result('toolu_a00003', 'ℹ pass 63\nℹ fail 0')]);
  assert.deepEqual([tests.status, tests.said, tests.pill], ['ok', 'Ran the tests', { text: '63 passed', tone: 'ok' }]);
  const broken = row([use('toolu_a00004', 'Bash', { command: 'npm test' }), result('toolu_a00004', 'Exit code 1\nℹ pass 60\nℹ fail 3', true)]);
  assert.deepEqual(broken.pill, { text: '3 failed', tone: 'err' });
  const odd = row([use('toolu_a00005', 'Bash', { command: 'x', description: 'Final pass over the logs' }), result('toolu_a00005', 'Exit code 1', true)]);
  assert.equal(odd.said, 'Failed: Final pass over the logs');
});

test('summaries cannot borrow a count from another run, or claim a partial pass', () => {
  const totals = text => testTotals('npm test', text);
  assert.equal(totals('# pass 123'), null);
  assert.equal(totals('# pass 1\n# fail 2\n# pass 5'), null);
  assert.deepEqual(totals('# pass 1\n# fail 2\nTests: 4 failed, 4 total'), { passed: 0, failed: 4 });
  assert.deepEqual(totals('Tests  13 passed | 2 failed (15)'), { passed: 13, failed: 2 });
  assert.deepEqual(totals('1 failed in 1.4s'), { passed: 0, failed: 1 });
  assert.equal(totals('Tests: 2 passed, 6 total'), null);
  assert.equal(totals('3 passed, 1 error in 2.2s'), null);
});

test('only completed test commands can supply passing evidence', () => {
  const output = '# pass 12\n# fail 0';
  assert.equal(testTotals('cat test.log', output), null);
  assert.equal(testTotals('node --test', output + '\n# cancelled 3'), null);
  assert.deepEqual(testTotals('npm.cmd run test', output), { passed: 12, failed: 0 });
  assert.equal(testTotals('node --test', output + '\nTAP version 13\nok 1 - Setup'), null);
});
