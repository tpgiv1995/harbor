'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { describe, result, page } = require('../../src/main/providers/turn-results.cjs');

test('a command must name the operation and return its evidence', () => {
  const row = { verb: 'Ran', chipTitle: 'npm test' };
  result(row, '# pass 12\n# fail 0\n[topic aabbccd] Example');
  assert.equal(row.tests.passed, 12);
  assert.equal(row.commits, undefined);
  const commit = { verb: 'Ran', chipTitle: 'git commit' };
  result(commit, 'nothing to commit');
  assert.equal(commit.commits, undefined);
  result(commit, '[topic aabbccd] Example');
  assert.deepEqual(commit.commits, ['aabbccd']);
});
test('a failed fetch, a local link and a file read are not outputs', () => {
  const row = describe({ verb: 'Fetched', status: 'ok' }, { url: 'https://example.org' });
  result(row, '', { code: 404 });
  assert.equal(row.pages, undefined);
  assert.equal(page('file:///path'), null);
  assert.equal(describe({ verb: 'Read' }, { path: 'a.png' }).changes, undefined);
});

const { TranscriptParser } = require('../../src/main/providers/transcript.js');
const { report, currentWork } = require('../../src/renderer/stage/work.cjs');
test('the default task rows carry the confirmed id, work and only successful writes', () => {
  const parser = new TranscriptParser('claude');
  const emit = (type, part) => parser.applyLine({ type, message: { role: type, content: [part] } });
  const use = (name, input, id, content, is_error = false) => {
    emit('assistant', { type: 'tool_use', id, name, input });
    emit('user', { type: 'tool_result', tool_use_id: id, content, is_error });
  };
  emit('user', { type: 'text', text: 'Make the page' });
  use('TaskCreate', { subject: 'Write the page' }, 'create01', 'Task #8 created successfully');
  use('TaskUpdate', { taskId: '8', status: 'in_progress' }, 'update01', 'Updated');
  use('Write', { file_path: 'report.html' }, 'write001', 'Written');
  use('Write', { file_path: 'bad.html' }, 'write002', 'Failed', true);
  const work = currentWork(parser.blocks);
  assert.equal(work.title, 'Write the page');
  assert.equal(work.points[0].steps.length, 2);
  assert.deepEqual([...report(parser.blocks, true).made.values()], [['report.html']]);
});
test('a completed page, a plan and command output stay in the same Codex turn across steering', () => {
  const parser = new TranscriptParser('codex');
  const send = (type, payload) => parser.applyLine({ timestamp: '2026-01-01T00:00:00Z', type, payload });
  const event = (type, extra) => send('event_msg', { type, ...extra });
  const call = (name, args, output) => {
    send('response_item', { type: 'function_call', name, arguments: JSON.stringify(args), call_id: name });
    send('response_item', { type: 'function_call_output', call_id: name, output });
  };
  event('task_started');
  event('user_message', { message: 'Check the chart' });
  call('update_plan', { plan: [{ step: 'Run checks', status: 'in_progress' }] }, 'Done');
  send('response_item', { type: 'web_search_call', status: 'completed', action: { type: 'open_page', url: 'https://example.org/' } });
  event('user_message', { message: 'Include the title' });
  call('exec_command', { cmd: 'npm test' }, '# pass 200\n# fail 0');
  assert.equal(currentWork(parser.blocks).title, 'Run checks');
  event('agent_message', { message: 'Ready.' });
  const last = [...report(parser.blocks, false).after.values()].at(-1);
  assert.equal(last.passed, 200);
  assert.equal(last.sources.length, 1);
});

test('an unclear rerun erases an earlier pass and a failed rerun opens only its own command', () => {
  const parser = new TranscriptParser('claude');
  const add = (role, part) => parser.applyLine({ type: role, message: { role, content: [part] } });
  const run = (id, content, is_error) => {
    add('assistant', { type: 'tool_use', name: 'Bash', id, input: { command: 'node --test' } });
    add('user', { type: 'tool_result', tool_use_id: id, content, is_error });
  };
  add('user', { type: 'text', text: 'Test the change' });
  run('one', '# pass 9\n# fail 0', false);
  run('two', 'Exit code 1\n# pass 6\n# fail 3', true);
  add('assistant', { type: 'text', text: 'First check.' });
  const result = () => [...report(parser.blocks, false).after.values()].at(-1);
  assert.equal(result().failed, 3);
  assert.deepEqual(result().tests.map((r) => r.toolId), ['two']);
  run('three', 'Exit code 1\n# pass 4', true);
  add('assistant', { type: 'text', text: 'Last check.' });
  assert.ok(!result()?.passed && !result()?.failed);
});
