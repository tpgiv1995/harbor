'use strict';

// Google's Antigravity CLI (agy) as a transcript provider. The fixture
// (test/fixtures/gemini-transcript-full.jsonl) has the shape of a REAL
// transcript_full.jsonl (every step kind measured 2026-11-23 over a corpus of
// 523 steps: USER_INPUT, PLANNER_RESPONSE with tool_calls or content, GENERIC
// results, SYSTEM_MESSAGE) with invented words and paths.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const stepRows = require('../../src/renderer/stage/step-rows.cjs');

const {
  createTranscriptProvider,
  TranscriptParser,
  transcriptPathFor,
  findProviderTranscript,
  geminiToolUse,
  geminiModelParts,
  actionForToolUse,
} = require('../../src/main/providers/transcript.js');

const FIXTURE = path.join(__dirname, '../fixtures/gemini-transcript-full.jsonl');
const ID = '4f6a8d10-2b3c-4d5e-8f70-123456789abc';

function parse(lines) {
  const parser = new TranscriptParser('gemini');
  // agy numbers its steps in order, and an answer is the step after its call.
  lines.forEach((line, index) => parser.applyLine(typeof line === 'string' ? JSON.parse(line) : { step_index: index, ...line }));
  return parser;
}
const fixtureLines = () => fs.readFileSync(FIXTURE, 'utf8').trim().split('\n');
const step = (type, extra) => ({ source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : 'MODEL', type, status: 'DONE', created_at: '2026-11-24T02:00:00Z', ...extra });

test('a real-shaped Gemini transcript maps to prompt, action rows, results and the answer', () => {
  const p = parse(fixtureLines());
  assert.deepEqual(p.blocks.map((block) => block.kind), ['user', 'progress', 'action', 'action', 'action', 'assistant']);
  // The typed words only: the <USER_REQUEST> frame, the local-time block and the
  // model-change notice are agy's bookkeeping, not the person's.
  assert.equal(p.blocks[0].text, 'Read notes.txt and run the tests, then tell me what failed.');
  assert.equal(p.blocks[0].ts, '2026-11-24T02:00:00Z');
  // The same verbs the other providers use.
  assert.deepEqual(p.blocks.slice(2, 5).map((block) => block.verb), ['Read', 'Ran', 'Wrote']);
  assert.equal(p.blocks[2].chip, 'notes.txt', 'a Path wrapped in extra quotes still names the file');
  assert.equal(p.blocks[3].chip, 'npm test');
  assert.equal(p.blocks[3].said, 'Failed to run the test suite');
  assert.equal(p.blocks[4].pill.text, 'not run');
  assert.equal(p.blocks[5].text, 'One test failed: the suite reported 1 failing. I could not write the report.');
  assert.equal(p.pendingTools.size, 0);
});

test('results settle the calls in the order they were made: ok, a non-zero exit, an ERROR step', () => {
  const p = parse(fixtureLines());
  const [read, ran, wrote] = p.blocks.slice(2, 5);
  assert.equal(read.status, 'ok');
  assert.equal(ran.status, 'err', '"Command exited with code 1" is a failed row');
  assert.equal(wrote.status, 'err', 'a GENERIC step with status ERROR is a failed row');
});

test('two calls in one step wait for two results, and the window stays in tool-pending between them', () => {
  const lines = fixtureLines();
  const p = parse(lines.slice(0, 2));
  assert.equal(p.header.lastSignal, 'tool-pending');
  assert.equal(p.pendingTools.size, 2);
  p.applyLine(JSON.parse(lines[2]));
  assert.equal(p.pendingTools.size, 1);
  assert.equal(p.header.lastSignal, 'tool-pending', 'one result still owed');
  assert.equal(p.blocks[2].status, 'ok');
  assert.equal(p.blocks[3].status, 'run');
  p.applyLine(JSON.parse(lines[3]));
  assert.equal(p.header.lastSignal, 'user-turn', 'every result is in: the model owes a reply');
  assert.equal(p.workingState(Date.now()).working, true);
  assert.equal(p.workingState(Date.now() - 600_000, Date.now(), null).working, false, 'a stale file is not working');
});

test('the answer ends the turn; a prompt starts one', () => {
  const lines = fixtureLines();
  assert.equal(parse(lines.slice(0, 1)).header.lastSignal, 'user-turn');
  assert.equal(parse(lines).header.lastSignal, 'idle');
});

test('header: the model slug splits into a family name and an effort; context is a token count only', () => {
  const p = parse(fixtureLines());
  assert.deepEqual(p.header.model, { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon', tone: 'other' });
  assert.equal(p.header.effort, 'high');
  assert.equal(p.header.lastEventTs, '2026-11-24T02:00:16Z');
  // Prompt size of the newest call: input plus cache read. No window is recorded
  // in the steps, so no percentage is invented (C21).
  assert.equal(p.header.contextTokens, 2300 + 9100);
  assert.equal(p.header.contextPct, null);
  assert.deepEqual(geminiModelParts('claude-opus-5-5-low'), { id: 'claude-opus-5-5-low', family: 'claude-opus-5-5', effort: 'low' });
  assert.equal(geminiModelParts('gemini-pro-orchestrator').effort, null);
  assert.equal(geminiModelParts(''), null);
});

test('model names derive from the slug: versions read as versions, acronyms stay acronyms', () => {
  const name = (slug) => parse([step('PLANNER_RESPONSE', { model: slug, content: 'x' })]).header.model.name;
  assert.equal(name('gemini-3.8-flash-medium'), 'Gemini 3.8 Flash');
  assert.equal(name('claude-sonnet-5-5-high'), 'Claude Sonnet 5.5');
  assert.equal(name('gpt-oss-120b-medium'), 'GPT OSS 120b');
  assert.equal(name('gemini-pro-orchestrator-neon'), 'Gemini Pro Orchestrator Neon');
});

test('thinking is progress and never part of the answer', () => {
  const p = parse(fixtureLines());
  const text = JSON.parse(fixtureLines()[1]).thinking;
  assert.equal(p.blocks[1].text, text);
  assert.ok(!p.blocks.some((row) => row.kind === 'assistant' && row.text.includes(text)));
});

test('a SYSTEM_MESSAGE that says the work was stopped by a restart fails the calls still pending', () => {
  const lines = fixtureLines();
  const p = parse(lines.slice(0, 2));
  p.applyLine(step('SYSTEM_MESSAGE', { source: 'SYSTEM', content: '<SYSTEM_MESSAGE>\n[Notice] All your subagents and background tasks have been stopped due to server restart.\n</SYSTEM_MESSAGE>' }));
  assert.equal(p.pendingTools.size, 0);
  assert.deepEqual(p.blocks.slice(2, 4).map((block) => block.status), ['err', 'err']);
  assert.equal(p.blocks.at(-1).text, 'Interrupted');
  // Any other system message changes nothing.
  const q = parse(lines.slice(0, 2));
  q.applyLine(step('SYSTEM_MESSAGE', { source: 'SYSTEM', content: 'something else' }));
  assert.equal(q.pendingTools.size, 2);
});

test('a result with no call waiting leaves the turn state alone', () => {
  const p = parse([step('USER_INPUT', { content: '<USER_REQUEST>\nhi\n</USER_REQUEST>' }), step('PLANNER_RESPONSE', { model: 'gemini-4-neon-high', content: 'hello' })]);
  assert.equal(p.header.lastSignal, 'idle');
  p.applyLine(step('GENERIC', { content: 'a late background result' }));
  assert.equal(p.header.lastSignal, 'idle');
  assert.deepEqual(p.blocks.map((block) => block.kind), ['user', 'assistant']);
});

test('a prompt with no words in it (metadata only) draws nothing; a peer message names its sender', () => {
  const p = parse([step('USER_INPUT', { content: '<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>' })]);
  assert.equal(p.blocks.length, 0);
});

test('tool names map to the verbs every provider draws', () => {
  const verb = (name, args) => actionForToolUse(geminiToolUse({ name, args }));
  assert.equal(verb('view_file', { AbsolutePath: '/w/a.js', StartLine: 20 }).verb, 'Read');
  assert.equal(verb('view_file', { AbsolutePath: '/w/a.js', StartLine: 20 }).cv, 'from :20');
  assert.equal(verb('write_to_file', { TargetFile: '/w/b.js', CodeContent: 'x\ny' }).pill.text, '2 lines');
  assert.equal(verb('write_file', { Path: '/w/b.js', Content: 'x' }).pill.text, '1 line');
  assert.equal(verb('write_file', { Path: '/w/b.js', Content: 'x\n'.repeat(1200) + 'x' }).pill.text, '1,201 lines');
  const edit = verb('replace_file_content', { TargetFile: '/w/c.js', TargetContent: 'a', ReplacementContent: 'b\nc' });
  assert.equal(edit.verb, 'Edited');
  assert.equal(edit.pill.text, '+2 −1');
  const multi = verb('multi_replace_file_content', { TargetFile: '/w/c.js', ReplacementChunks: [{ TargetContent: 'a', ReplacementContent: 'b' }, { TargetContent: 'c', ReplacementContent: 'd' }] });
  assert.equal(multi.verb, 'Edited');
  assert.equal(verb('list_dir', { DirectoryPath: '/w/src' }).verb, 'Listed');
  assert.equal(verb('list_dir', { DirectoryPath: '/w/src' }).chip, 'src');
  assert.equal(verb('find_by_name', { Pattern: '*.md' }).verb, 'Globbed');
  assert.equal(verb('grep_search', { Query: 'TODO', SearchPath: '/w/src' }).verb, 'Searched');
  assert.equal(verb('search_web', { query: 'node sqlite' }).verb, 'Searched web');
  assert.equal(verb('read_url_content', { Url: 'https://example.com/a' }).verb, 'Fetched');
  assert.equal(verb('manage_task', { Action: 'kill', TaskId: 't1' }).verb, 'Stopped');
  assert.equal(verb('manage_task', { Action: 'status', TaskId: 't1' }).verb, 'Checked output');
  assert.equal(verb('invoke_subagent', { Prompt: 'p', Role: 'reviewer', TypeName: 'x' }).verb, 'Delegated');
  assert.equal(verb('invoke_subagent', { Prompt: 'p', Role: 'reviewer', TypeName: 'x' }).chip, 'reviewer');
  assert.equal(verb('send_message', { Recipient: 'lead', Message: 'm' }).verb, 'Messaged');
  assert.equal(verb('manage_subagents', { Action: 'list' }).verb, 'Listed agents');
  assert.equal(verb('schedule', { CronExpression: '0 * * * *', Prompt: 'p' }).verb, 'Scheduled');
  assert.equal(verb('ask_permission', { Action: 'read_file', Target: '/x', Reason: 'need the log' }).verb, 'Asked');
  // An unknown tool keeps its own name and still draws a row.
  assert.equal(verb('brand_new_tool', { Path: 'x' }).verb, 'Brand New Tool');
});

test('an edit shows its lines under the names agy sends now, alone and as a list', () => {
  const draw = (name, args) => actionForToolUse(geminiToolUse({ name, args }));
  const one = draw('edit_file', { Path: '/w/c.js', Target: 'a', Replacement: 'b\nc' });
  assert.equal(one.verb, 'Edited');
  assert.equal(one.chip, 'c.js');
  assert.equal(one.pill.text, '+2 −1');
  assert.deepEqual(one.diff.map((line) => [line.t, line.s]), [['del', 'a'], ['add', 'b'], ['add', 'c']]);
  const list = draw('edit_file', { Path: '/w/c.js', Edits: [{ Target: 'a', Replacement: 'b' }, { Target: 'c', Replacement: 'd\ne' }] });
  assert.equal(list.pill.text, '+3 −2');
  assert.equal(draw('edit_file', { Path: '/w/c.js', Edits: [{ Target: 'a', Replacement: '' }, { Target: 'b', Replacement: 'c' }] }).pill.text, '+1 −2');
  assert.equal(draw('edit_file', { Path: '/w/c.js', Edits: [], Target: 'a', Replacement: 'b' }).pill.text, '+1 −1');
  // The line end that closes the last line begins no other, in the count and in the preview.
  const cut = draw('edit_file', { Path: '/w/c.js', Target: 'one\r\ntwo\r\n', Replacement: '' });
  assert.equal(cut.pill.text, '+0 −2');
  assert.deepEqual(cut.diff, [{ t: 'del', s: 'one' }, { t: 'del', s: 'two' }]);
  assert.equal(draw('edit_file', { Path: '/w/c.js', Edits: [{ Target: 'a\n', Replacement: 'b\n' }, { Target: 'c\n', Replacement: 'd\n' }] }).pill.text, '+2 −2');
  const blank = draw('edit_file', { Path: '/w/c.js', Edits: [{ Target: 'a\r\n', Replacement: 'b\n' }, { Target: '\r\n', Replacement: '\n' }] });
  assert.equal(blank.pill.text, '+2 −2', 'an empty line is a line');
  assert.equal(blank.diff.length, 4);
  assert.equal(draw('write_file', { Path: '/w/c.js', Content: 'abc\r\n' }).pill.text, '1 line');
  assert.equal(stepRows.runLine([{ kind: 'action', status: 'ok', ...draw('generate_image', { ImageName: 'boat' }) }]), 'Made a picture');
  // Conversations from before the rename keep their lines.
  assert.equal(draw('edit_file', { Path: '/w/c.js', OldString: 'a', NewString: 'b' }).pill.text, '+1 −1');
  // Text taken out counts as nothing added.
  assert.equal(draw('edit_file', { Path: '/w/c.js', Target: 'a\nb', Replacement: '' }).pill.text, '+0 −2');
});

test('questions, plans, server tools and pictures draw as what they are', () => {
  const draw = (name, args) => actionForToolUse(geminiToolUse({ name, args }));
  const asked = draw('ask_question', { questions: [{ question: 'Which colour?', options: ['Teal', 'Red'], is_multi_select: false }] });
  assert.equal(asked.verb, 'Asked');
  assert.match(asked.chip, /Which colour\?/);
  assert.equal(draw('exit_plan_mode', { plan: '# Plan' }).verb, 'Proposed plan');
  assert.equal(draw('enter_plan_mode', { reason: 'big change' }).verb, 'Entered plan mode');
  const lazy = draw('call_mcp_tool', { ServerName: 'portal', ToolName: 'find_tools', Arguments: { query: 'x' } });
  assert.equal(lazy.verb, 'Find Tools');
  assert.equal(lazy.cv, 'portal');
  assert.equal(draw('generate_image', { Prompt: 'a red boat', ImageName: 'boat' }).chip, 'boat');
});

test('a compaction is a note, and its summary is never a message', () => {
  const p = parse([
    step('USER_INPUT', { content: '<USER_REQUEST>\ngo\n</USER_REQUEST>' }),
    step('CHECKPOINT', { content: '# Resuming from a compaction\n\nsecret summary words' }),
    step('PLANNER_RESPONSE', { content: 'Going on.' }),
  ]);
  assert.deepEqual(p.blocks.map((block) => block.kind), ['user', 'note', 'assistant']);
  assert.match(p.blocks[1].text, /compacted/);
  assert.equal(JSON.stringify(p.blocks).includes('secret summary words'), false);
});

test('a command that went to the background is settled but does not read as finished', () => {
  const p = parse([
    step('PLANNER_RESPONSE', { tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test', toolSummary: 'Run the test suite' } }] }),
    step('GENERIC', { status: 'RUNNING', content: 'Created At: 2026-11-24T02:00:00Z\nTool is running as a background task with task id: 4f6a/task-9\nTask Description: npm test' }),
  ]);
  const row = p.blocks[0];
  assert.equal(row.pill.text, 'in the background');
  assert.equal(row.status, 'ok');
  assert.equal(p.pendingTools.size, 0, 'the model goes on, so the call waits for nothing');
  assert.notEqual(row.said, 'Ran the test suite');
});

// Shapes of agy 1.6.4's own messages; ids and words are invented.
const HELPER = '1acd2941-7fda-4104-8524-6b50705354c3';
const told = (sender, content, extra) => step('SYSTEM_MESSAGE', { source: 'SYSTEM', content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-24T02:05:00Z sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${content}\n</SYSTEM_MESSAGE>`, ...extra });

test('a background command\'s row takes its end when agy reports it', () => {
  const run = (command) => ({ name: 'run_command', args: { CommandLine: command } });
  const behind = (number) => step('GENERIC', { step_index: number, status: 'RUNNING', content: `Tool is running as a background task with task id: ${ID}/task-${number}` });
  const start = [step('USER_INPUT', { content: 'go' }), step('PLANNER_RESPONSE', { tool_calls: [run('npm test'), run('npm run slow'), run('npm run lint')] }), behind(2), behind(3), behind(4),
    step('PLANNER_RESPONSE', { content: 'They run.' })];
  const rows = (p) => p.blocks.filter((block) => block.kind === 'action').map((row) => [row.chip, row.status, row.pill?.text ?? null]);
  const open = parse(start);
  assert.deepEqual(rows(open), [['npm test', 'ok', 'in the background'], ['npm run slow', 'ok', 'in the background'], ['npm run lint', 'ok', 'in the background']]);
  const p = parse([...start,
    told(`${ID}/task-3`, 'Background command is still running after 60s: npm run slow', { step_index: 6 }),
    told(`${ID}/task-4`, `Task id "${ID}/task-4" finished with result:\nCommand exited with code 1.\n\n2 problems`, { step_index: 7, created_at: '2026-11-24T02:05:00Z' }),
    told(`${ID}/task-2`, `Task id "${ID}/task-2" finished with result:\nCommand exited with code 0.\n\nall passed`, { step_index: 8 }),
    told(`${ID}/task-3`, `Task id "${ID}/task-3" was canceled with result:\nTool execution was canceled`, { step_index: 9 })]);
  const [passed, stopped, failed] = p.blocks.filter((block) => block.kind === 'action');
  assert.notEqual(passed.pill?.text, 'in the background');
  assert.deepEqual([passed.status, stopped.status, failed.status], ['ok', 'err', 'err']);
  assert.equal(stopped.pill.text, 'stopped');
  assert.equal(failed.endTs, '2026-11-24T02:05:00Z');
  assert.equal(p.header.lastSignal, 'user-turn', 'the model reads it next');
  assert.equal(p.blocks.filter((block) => block.kind === 'user').length, 1, 'a command\'s report is no message');
});

test('what a helper agent says is a message with its name; its own record opens with its order', () => {
  const p = parse([step('USER_INPUT', { content: 'go' }),
    step('PLANNER_RESPONSE', { tool_calls: [{ name: 'invoke_subagent', args: { Role: 'Harbor painter', TypeName: 'self', Prompt: 'Paint' } }] }),
    step('GENERIC', { content: `Created the following subagent:\n{\n  "conversationId": "${HELPER}",\n  "workspaceUris": []\n}` }),
    step('PLANNER_RESPONSE', { content: 'It paints.' }),
    told(HELPER, 'The boat is blue.\n\nIt took two coats.'),
    told('9acd2941-7fda-4104-8524-6b50705354c3', 'Who are you?')]);
  const [, , , named, stranger] = p.blocks;
  assert.deepEqual([named.kind, named.peer, named.peerFrom, named.text], ['user', true, 'Harbor painter', 'The boat is blue.\n\nIt took two coats.']);
  assert.equal(stranger.peerFrom, 'Another agent');
  assert.equal(p.header.lastSignal, 'user-turn');
  const child = parse([told(ID, 'You paint the boat.'), step('PLANNER_RESPONSE', { content: 'Done.' })]);
  assert.deepEqual([child.blocks[0].peerFrom, child.blocks[0].text], ['The agent that started it', 'You paint the boat.']);
});

test('answers go to their own calls, whatever order they stand in', () => {
  const read = (name) => ({ name: 'read_file', args: { Path: `/w/${name}` } });
  const p = parse([
    step('PLANNER_RESPONSE', { step_index: 1, tool_calls: [read('a'), read('b')] }),
    step('GENERIC', { step_index: 3, status: 'ERROR', error: 'file does not exist' }),
    step('GENERIC', { step_index: 2, content: 'ok' }),
    step('GENERIC', { step_index: 5, status: 'INVALID', content: 'Error invalid tool call' }),
    step('PLANNER_RESPONSE', { step_index: 4, tool_calls: [read('c')] }),
  ]);
  assert.deepEqual(p.blocks.map((row) => row.status), ['ok', 'err', 'err']);
  assert.equal(p.pendingTools.size, 0);
});

test('a question answered on the card is no failure; a call another hook refused is', () => {
  const refused = (name, args, error) => parse([
    step('PLANNER_RESPONSE', { tool_calls: [{ name, args }] }),
    step('GENERIC', { status: 'ERROR', error, content: `Encountered error in step execution: ${error}` }),
  ]).blocks[0].status;
  const question = { questions: [{ question: 'Red or teal?', options: ['red', 'teal'], is_multi_select: false }] };
  assert.equal(refused('ask_question', question, 'tool call denied by pre-tool hook: The person already answered this in Harbor, so the question was not shown again here.'), 'ok');
  assert.equal(refused('ask_question', question, 'tool call denied by pre-tool hook: The person replied in Harbor instead of picking an answer.'), 'ok');
  assert.equal(refused('ask_question', question, 'tool call denied by pre-tool hook: no questions here'), 'err');
  assert.equal(refused('run_command', { CommandLine: 'x' }, 'tool call denied by pre-tool hook: The person already answered this in Harbor'), 'err');
});

test('a call agy could not read is a failed row', () => {
  const p = parse([
    step('PLANNER_RESPONSE', { tool_calls: [{ name: 'read_file', args: { Path: '/w/a', output: 1 } }] }),
    step('GENERIC', { status: 'INVALID', content: 'Error invalid tool call: invalid arguments' }),
  ]);
  assert.equal(p.blocks[0].status, 'err');
});

test('provider paths: a Gemini conversation is derived from its id alone, and never from Claude\'s project dir', () => {
  const home = path.join(path.sep, 'home', 'test');
  assert.equal(
    transcriptPathFor({ provider: 'gemini', sessionId: ID, cwd: '/w', home }),
    path.join(home, '.gemini', 'antigravity-cli', 'brain', ID, '.system_generated', 'logs', 'transcript_full.jsonl'),
  );
  // An id that is not a uuid is no conversation (and cannot climb out of the store).
  assert.equal(transcriptPathFor({ provider: 'gemini', sessionId: '../../x', cwd: '/w', home }), null);
  // Two-sided: a provider the function does not know used to get CLAUDE's path.
  assert.equal(transcriptPathFor({ provider: 'someother', sessionId: 'abc', cwd: '/w', home }), null);
  assert.equal(transcriptPathFor({ provider: 'claude', sessionId: 'abc', cwd: '/w', home }), path.join(home, '.claude', 'projects', '-w', 'abc.jsonl'));
});

test('findProviderTranscript finds a Gemini conversation in the profile\'s store, and answers null (not a Claude file) when it is not there', async (t) => {
  const home = await fsp.mkdtemp(path.join(realTmpDir(), 'harbor-gemini-find-'));
  t.after(() => fsp.rm(home, { recursive: true, force: true }));
  // A Claude transcript with the same id sits where the old fallthrough would have looked.
  const claudeFile = path.join(home, '.claude', 'projects', '-w', `${ID}.jsonl`);
  await fsp.mkdir(path.dirname(claudeFile), { recursive: true });
  await fsp.writeFile(claudeFile, '{}\n');
  assert.equal(await findProviderTranscript({ provider: 'gemini', sessionId: ID, cwd: '/w', home }), null);
  const file = transcriptPathFor({ provider: 'gemini', sessionId: ID, home });
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, '');
  assert.equal(await findProviderTranscript({ provider: 'gemini', sessionId: ID, cwd: '/w', home }), file);
  assert.equal(await findProviderTranscript({ provider: 'gemini', sessionId: 'not-a-uuid', home }), null);
});

test('a provider the parser does not know renders nothing: it is no longer read as Claude', () => {
  const claudeShaped = { type: 'user', timestamp: '2026-11-24T02:00:00Z', message: { role: 'user', content: 'hello there' } };
  const asClaude = new TranscriptParser('claude');
  asClaude.applyLine(claudeShaped);
  assert.equal(asClaude.blocks.length, 1, 'the record is a real Claude record');
  const stranger = new TranscriptParser('some-new-provider');
  stranger.applyLine(claudeShaped);
  assert.equal(stranger.blocks.length, 0);
});

test('open window: header comes from the records, context from agy\'s own status tee', async (t) => {
  const dir = await fsp.mkdtemp(path.join(realTmpDir(), 'harbor-gemini-open-'));
  const home = path.join(dir, 'home');
  const file = transcriptPathFor({ provider: 'gemini', sessionId: ID, home });
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.copyFile(FIXTURE, file);
  const ctx = path.join(dir, 'ctx');
  await fsp.mkdir(ctx);
  // The tee script writes the status-line payload agy hands it, plus an owner pid.
  await fsp.writeFile(path.join(ctx, `gemini-${ID}.json`), JSON.stringify({
    conversation_id: ID, agent_state: 'idle', cwd: '/w',
    model: { display_name: 'Gemini 4 Neon (High)', effort: 'high' },
    context_window: { used_percentage: 7.4, context_window_size: 1048576 },
    ownerPid: process.pid, writtenAt: new Date().toISOString(),
  }));
  // A CLAUDE-named tee for the same id must not be read as the Gemini one.
  await fsp.writeFile(path.join(ctx, `${ID}.json`), JSON.stringify({ used_percentage: 55 }));
  const provider = createTranscriptProvider({
    getSessionMeta: async () => ({ path: file, provider: 'gemini' }),
    contextCacheDir: ctx,
    home,
  });
  t.after(async () => { provider.closeAll(); await fsp.rm(dir, { recursive: true, force: true }); });
  const updates = [];
  provider.emitter.on('update', (update) => updates.push(update));
  const opened = await provider.open(ID, { provider: 'gemini' });
  assert.ok(opened?.ok !== false, JSON.stringify(opened));
  const header = updates.at(-1)?.header;
  assert.ok(header, 'an update was emitted');
  assert.equal(header.contextPct, 7, 'agy\'s own used_percentage, from context_window');
  assert.equal(header.model.name, 'Gemini 4 Neon');
  assert.equal(header.effort, 'high');
  // The owner check matches a command line against "claude": an agy pid must never
  // reach it (it would read as a dead owner), so liveness is not decided by it.
  assert.notEqual(header.processAlive, false);
  // No learned-window file is written for a Gemini id (that store is Claude's).
  assert.equal(fs.existsSync(path.join(ctx, `${ID}.learned.json`)), false);
});

test('open window: with no tee there is a token count and no percentage', async (t) => {
  const dir = await fsp.mkdtemp(path.join(realTmpDir(), 'harbor-gemini-notee-'));
  const home = path.join(dir, 'home');
  const file = transcriptPathFor({ provider: 'gemini', sessionId: ID, home });
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.copyFile(FIXTURE, file);
  const ctx = path.join(dir, 'ctx');
  await fsp.mkdir(ctx);
  await fsp.writeFile(path.join(ctx, `${ID}.json`), JSON.stringify({ used_percentage: 55 }));
  const provider = createTranscriptProvider({ getSessionMeta: async () => ({ path: file, provider: 'gemini' }), contextCacheDir: ctx, home });
  t.after(async () => { provider.closeAll(); await fsp.rm(dir, { recursive: true, force: true }); });
  const updates = [];
  provider.emitter.on('update', (update) => updates.push(update));
  await provider.open(ID, { provider: 'gemini' });
  const header = updates.at(-1).header;
  assert.equal(header.contextPct, null, 'Claude\'s tee for the same id is not Gemini\'s');
  assert.equal(header.contextTokens, 11400);
});

// 2026-11-26: a session started on the Gemini orchestrator Neon option showed Hydrogen. An orchestrator
// runs its steps on more than one model (one had: 45 Neon, 31 Hydrogen, 11 Neon, 21 Hydrogen, all xhigh), and the chip named
// the newest step's. The model agy's status line names for the session outranks every step; without it the steps decide.
test('an orchestrator session keeps its own name on the chip while its steps move between models', () => {
  const parser = new TranscriptParser('gemini');
  parser.applyGeminiLine(step('PLANNER_RESPONSE', { model: 'gemini-4-neon-xhigh', content: 'planning' }));
  parser.applyGeminiLine(step('PLANNER_RESPONSE', { model: 'gemini-4-hydrogen-xhigh', content: 'building' }));
  assert.equal(parser.header.model.name, 'Gemini 4 Hydrogen', 'the old reading: the newest step');
  parser.setGeminiChosenModel({ id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', name: 'Orchestrator (Neon)', effort: null });
  assert.deepEqual(parser.header.model, { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', tone: 'other' });
  assert.equal(parser.header.effort, null, 'an orchestrator has no effort of its own');
  parser.applyGeminiLine(step('PLANNER_RESPONSE', { model: 'gemini-4-hydrogen-xhigh', content: 'more building' }));
  assert.equal(parser.header.model.name, 'Orchestrator (Neon)', 'later steps do not take the chip back');
  parser.setGeminiChosenModel(null);
  assert.equal(parser.header.model.name, 'Gemini 4 Hydrogen', 'no status-line model: the steps decide again');
  assert.equal(parser.header.effort, 'xhigh');
});

test('open window: an orchestrator session reads as the orchestrator, from agy\'s own status tee', async (t) => {
  const dir = await fsp.mkdtemp(path.join(realTmpDir(), 'harbor-gemini-orch-'));
  const home = path.join(dir, 'home');
  const file = transcriptPathFor({ provider: 'gemini', sessionId: ID, home });
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const now = new Date();
  const lines = ['gemini-4-neon-xhigh', 'gemini-4-hydrogen-xhigh', 'gemini-4-neon-xhigh', 'gemini-4-hydrogen-xhigh']
    .map((model, i) => JSON.stringify(step('PLANNER_RESPONSE', { step_index: i, model, content: `step ${i}`, created_at: new Date(now.getTime() - (4 - i) * 1000).toISOString() })));
  await fsp.writeFile(file, `${lines.join('\n')}\n`);
  const ctx = path.join(dir, 'ctx');
  await fsp.mkdir(ctx);
  await fsp.writeFile(path.join(ctx, `gemini-${ID}.json`), JSON.stringify({
    conversation_id: ID, agent_state: 'working', model: { id: 'Orchestrator (Neon)', display_name: 'Orchestrator (Neon)', effort: null },
    context_window: { used_percentage: 28.1, context_window_size: 1048576 }, writtenAt: now.toISOString(), writtenAtMs: now.getTime(),
  }));
  const geminiModelsFile = path.join(dir, 'gemini-models.json');
  await fsp.writeFile(geminiModelsFile, JSON.stringify({ rows: [{ id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' }] }));
  const provider = createTranscriptProvider({ getSessionMeta: async () => ({ path: file, provider: 'gemini' }), contextCacheDir: ctx, home, geminiModelsFile });
  t.after(async () => { provider.closeAll(); await fsp.rm(dir, { recursive: true, force: true }); });
  const updates = [];
  provider.emitter.on('update', (update) => updates.push(update));
  await provider.open(ID, { provider: 'gemini' });
  const header = updates.at(-1).header;
  assert.deepEqual(header.model, { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', tone: 'other' });
  assert.equal(header.effort, null);
  assert.equal(header.contextPct, 28);
});

test('a picture alone keeps its user turn and its local artifact, with text kept separately', () => {
  const row = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/gemini-164/picture.json'), 'utf8'));
  row.media[0].uri = path.join(realTmpDir(), '.user_uploaded', 'square.png');
  const p = parse([row]);
  assert.equal(p.header.lastSignal, 'user-turn');
  assert.equal(p.blocks[0].kind, 'user');
  assert.equal(p.blocks[0].images[0].name, 'square.png');
  const mixed = parse([{ ...row, content: '<USER_REQUEST>Describe this</USER_REQUEST>' }]);
  assert.equal(mixed.blocks[0].text, 'Describe this');
  assert.equal(mixed.blocks[0].images.length, 1);
  const other = parse([{ ...row, media: [{ mime_type: 'audio/wav', uri: 'sample.wav' }] }]);
  assert.equal(other.blocks[0].text, '(attached media)');
  assert.equal(parse([{ ...row, media: [] }]).blocks.length, 0);
});

test('a quiet Gemini command stays working only while the current pane says so', async t => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-quiet-'));
  const file = path.join(dir, 'transcript_full.jsonl');
  fs.writeFileSync(file, fixtureLines().slice(0, 2).join('\n') + '\n');
  const old = Date.now() - 3_600_000;
  fs.utimesSync(file, new Date(old), new Date(old));
  let status = { working: true, atMs: old + 5 };
  const provider = createTranscriptProvider({ contextCacheDir: dir, geminiModelsFile: path.join(dir, 'models'),
    getSessionMeta: async () => ({ path: file, provider: 'gemini' }), geminiPaneStatus: () => status,
    watchFactory: () => ({ on() {}, close() {} }) });
  t.after(async () => { provider.closeAll(); await fsp.rm(dir, { recursive: true, force: true }); });
  const headers = [];
  provider.emitter.on('update', event => headers.push(event.header));
  await provider.open(ID);
  assert.equal(headers.at(-1).working, true);
  for (const state of [{ idle: true, atMs: Date.now() }, { working: true, atMs: old + 10 }, null]) {
    status = state;
    await provider.refresh(ID);
    assert.equal(headers.at(-1).working, Boolean(state?.working));
  }
});
