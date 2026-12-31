'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const proto = require('../../src/shared/ask-protocol.cjs');

test('hookOutputFor: answers and notes become the tool input; a decline becomes a deny with the reason', () => {
  const input = { questions: [{ question: 'Q?', header: 'H', multiSelect: false, options: [{ label: 'A', description: '' }] }] };
  const allow = proto.hookOutputFor(input, { answers: { 'Q?': 'A' }, annotations: { 'Q?': { notes: 'n' } } });
  assert.equal(allow.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(allow.hookSpecificOutput.permissionDecision, 'allow');
  assert.deepEqual(allow.hookSpecificOutput.updatedInput, { questions: input.questions, answers: { 'Q?': 'A' }, annotations: { 'Q?': { notes: 'n' } } });
  const noNotes = proto.hookOutputFor(input, { answers: { 'Q?': 'A' }, annotations: {} });
  assert.equal('annotations' in noNotes.hookSpecificOutput.updatedInput, false, 'empty annotations are not sent');
  const deny = proto.hookOutputFor(input, { decline: 'later' });
  assert.equal(deny.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(deny.hookSpecificOutput.permissionDecisionReason, 'later');
  assert.equal('updatedInput' in deny.hookSpecificOutput, false);
});

test('heartbeatFresh reads the file clock, and safeId never yields a path-unsafe name', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hb-ask-proto-'));
  assert.equal(proto.heartbeatFresh(dir), false, 'absent = not alive');
  proto.writeJsonAtomic(proto.heartbeatPath(dir), { pid: 1, at: Date.now() });
  assert.equal(proto.heartbeatFresh(dir), true);
  const old = new Date(Date.now() - proto.HEARTBEAT_STALE_MS - 1000);
  fs.utimesSync(proto.heartbeatPath(dir), old, old);
  assert.equal(proto.heartbeatFresh(dir), false, 'stale = not alive');
  assert.equal(proto.safeId('toolu_01AB/../x'), 'toolu_01AB____x');
  assert.match(proto.safeId(''), /^ask-\d+$/);
});

test('defaultAskDir honours HARBOR_ASK_DIR and otherwise lives under ~/.harbor', () => {
  assert.equal(proto.defaultAskDir({ HARBOR_ASK_DIR: 'C:\\x\\asks' }), 'C:\\x\\asks');
  assert.equal(proto.defaultAskDir({}), path.join(os.homedir(), '.harbor', 'asks'));
});

test('writeJsonAtomicAsync writes the same file as the sync writer and leaves no temporary file', async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hb-ask-proto-async-'));
  const file = path.join(dir, 'nested', 'harbor.alive');
  await proto.writeJsonAtomicAsync(file, { pid: 7, at: 1, lanes: proto.LANES });
  assert.deepEqual(proto.readJson(file), { pid: 7, at: 1, lanes: proto.LANES }, 'parent folder created, JSON in place');
  await proto.writeJsonAtomicAsync(file, { pid: 7, at: 2 });
  assert.equal(proto.readJson(file).at, 2, 'an existing file is replaced');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['harbor.alive'], 'no temporary file left behind');
  fs.rmSync(dir, { recursive: true, force: true });
});

const GEMINI = {
  hookEventName: 'PreToolUse', conversationId: 'child-1', rootConversationId: 'root-1', cwd: '/w', transcriptPath: '/t.jsonl', stepIdx: 3,
  toolCall: { id: 'call_7', name: 'ask_question', args: { questions: [
    { question: 'Which colour?', options: ['Teal', 'Red'], is_multi_select: false },
    { question: 'Which files?', options: [{ label: 'a.js', description: 'the first' }, { label: 'b.js' }], is_multi_select: true },
  ] } },
};

test('a Gemini question becomes the request the inbox already knows, under the window the person has open', () => {
  const input = proto.fromGemini(GEMINI);
  assert.equal(input.provider, 'gemini');
  assert.equal(input.session_id, 'root-1', "a child agent's question belongs to its parent's window");
  assert.match(input.tool_use_id, /^[\w-]+-[0-9a-f-]{36}$/);
  assert.notEqual(proto.fromGemini(GEMINI).tool_use_id, input.tool_use_id, 'a second try of one call is another question');
  assert.deepEqual(input.tool_input.questions[0], { question: 'Which colour?', header: '', multiSelect: false, options: [{ label: 'Teal', description: '' }, { label: 'Red', description: '' }] });
  assert.equal(input.tool_input.questions[1].multiSelect, true);
  assert.equal(input.tool_input.questions[1].options[0].description, 'the first');
  assert.deepEqual(proto.promptForInput(input), { kind: 'ask' });
});

test('any other Gemini call, and any Claude input, is not translated', () => {
  assert.equal(proto.fromGemini({ ...GEMINI, toolCall: { id: 'x', name: 'run_command', args: {} } }), null);
  assert.equal(proto.fromGemini({ ...GEMINI, toolCall: { id: 'x', name: 'ask_question', args: { questions: [] } } }), null);
  assert.equal(proto.fromGemini({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [] } }), null);
  assert.equal(proto.fromGemini(null), null);
  // What the card could not show whole, or could not answer apart, agy asks itself.
  const asks = (...questions) => proto.fromGemini({ ...GEMINI, toolCall: { id: 'x', name: 'ask_question', args: { questions } } });
  const good = { question: 'Which one?', options: ['A', 'B'] };
  assert.equal(asks(good, { question: 'Which one?', options: ['C', 'D'] }), null, 'answers are kept by the words of the question');
  assert.equal(asks({ question: 'Which?', options: [{ id: 'a', text: 'Alpha' }] }), null, 'an option it cannot read');
  assert.equal(asks({ question: 'Which?', options: 'A, B' }), null);
  assert.equal(asks(good, { question: '', options: ['C'] }), null, 'one unreadable question of two');
  assert.equal(asks({ question: 'Which?', options: [{ label: 'One', description: 'a' }, { label: 'One', description: 'b' }] }), null, 'two options of the same words');
  for (const question of ['__proto__', 'constructor']) assert.equal(asks({ question, options: ['Teal'] }), null);
  assert.equal(asks({ question: 'What is its name?' }).tool_input.questions[0].options.length, 0, 'no options is a question to answer in words');
});

test('the answer goes back to Gemini as a refusal whose reason is the answer', () => {
  const input = proto.fromGemini(GEMINI);
  const out = proto.geminiOutputFor(input.tool_input, { answers: { 'Which colour?': 'Teal' }, annotations: { 'Which colour?': { notes: 'dark' } } });
  assert.deepEqual(Object.keys(out).sort(), ['decision', 'reason']);
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /already answered/);
  assert.match(out.reason, /Which colour\?\n {2}Answer: Teal\n {2}Note: dark/);
  assert.match(out.reason, /Which files\?\n {2}Skipped/);
  assert.match(out.reason, /do not ask .* again/i);
  assert.deepEqual(proto.geminiOutputFor(input.tool_input, { decline: 'Let us talk first' }), { decision: 'deny', reason: 'The person replied in Harbor instead of picking an answer.\n\nLet us talk first' });
  const logged = (reason) => `tool call denied by pre-tool hook: ${reason}`;
  assert.equal(proto.isGeminiReply(logged(out.reason)), true);
  assert.equal(proto.isGeminiReply(logged(proto.geminiOutputFor(input.tool_input, { decline: 'x' }).reason)), true);
  assert.equal(proto.isGeminiReply(logged('GATE SAYS NO')), false);
});

test('the answer file is the lock: one of an answer and an end comes first, and the other learns it', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hb-lock-'));
  const files = proto.filesFor(dir, 'q');
  for (const file of [files.request, files.claim, files.pass]) fs.writeFileSync(file, '{}');
  assert.equal(proto.retire(files), true);
  assert.deepEqual(fs.readdirSync(dir), ['q.answer.json']);
  assert.throws(() => fs.writeFileSync(files.answer, '{}', { flag: 'wx' }), /EEXIST/);
  fs.writeFileSync(files.answer, '{"answers":{}}');
  assert.equal(proto.retire(files), false, 'an answer was there first');
  assert.deepEqual(proto.readJson(files.answer), { answers: {} });
  fs.rmSync(dir, { recursive: true, force: true });
});
