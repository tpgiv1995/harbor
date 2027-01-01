'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { TranscriptParser, createTranscriptProvider, readTranscriptTailSignal, getPrefixSeed, clearPrefixSeedCache, prefixScanStats } = require('../../src/main/providers/transcript.js');
const { sessionChanges } = require('../../src/main/providers/session-changes.js');
const { readStepDetail } = require('../../src/main/providers/step-detail.js');
const { localImageRef, readLocalImage } = require('../../src/main/providers/local-images.js');
const { geminiOutputFor } = require('../../src/shared/ask-protocol.cjs');

const id = 'dba74291-bcdd-49be-a444-a3108c3a4000';
const child = 'dba74291-bcdd-49be-a444-a3108c3a4001';
const at = n => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
const step = (n, type, fields) => ({ step_index: n, type, status: 'DONE', created_at: at(n), ...fields });
const prompt = (n, content) => step(n, 'USER_INPUT', { content });
const plan = (n, ...tool_calls) => step(n, 'PLANNER_RESPONSE', { tool_calls, output_tokens: 10 });
const result = (n, content, extra) => step(n, 'GENERIC', { content, ...extra });
const run = { name: 'run_command', args: { CommandLine: 'npm test' } };
const write = (Path, extra) => ({ name: 'write_file', args: { Path, Content: 'new', ...extra } });
const message = (n, sender, body) => step(n, 'SYSTEM_MESSAGE', { content: '[Message] timestamp=now sender=' + sender + ' priority=HIGH content=' + body });
const rows = p => p.blocks.filter(b => b.kind === 'action');

function parse(events) {
  const p = new TranscriptParser('gemini');
  let offset = 0;
  for (const event of events) {
    const start = offset;
    offset += Buffer.byteLength(JSON.stringify(event)) + 1;
    p.applyAt(event, start, offset);
  }
  return p;
}

function log(t, events = []) {
  const root = fs.mkdtempSync(path.join(realTmpDir(), 'record-'));
  const file = path.join(root, id, '.system_generated', 'logs', 'transcript_full.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const append = (...items) => fs.appendFileSync(file, items.map(item => JSON.stringify(item) + '\n').join(''));
  append(...events);
  const provider = createTranscriptProvider({ getSessionMeta: async () => ({ path: file, provider: 'gemini', cwd: root }),
    contextCacheDir: root, home: root, turnCards: () => true });
  const updates = [];
  provider.emitter.on('update', update => updates.push(update));
  t.after(() => { provider.closeAll(); fs.rmSync(root, { recursive: true, force: true }); });
  return { file, append, provider, root, updates, review: () => sessionChanges({ file, provider: 'gemini', root }) };
}

test('prompt clock counts a repeated planner once, includes compaction, and restarts on the next prompt', () => {
  const p = parse([prompt(0, 'go'), plan(1), plan(1), step(2, 'CHECKPOINT', { output_tokens: 7 }), plan(3), prompt(4, 'next'), plan(5)]);
  assert.deepEqual(p.blocks[0].turnMeta, { durationMs: 3000, outputTokens: 27 });
  assert.deepEqual(p.header.turn, { startTs: at(4), outputTokens: 10 });
});

test('a final error or cancellation ends the turn once and retires open rows', async t => {
  const events = [prompt(0, 'go'), plan(1, run), step(3, 'PLANNER_RESPONSE', { status: 'ERROR', error: 'Budget exhausted' })];
  const { file } = log(t, events);
  const tail = await readTranscriptTailSignal(file, 'gemini');
  assert.equal(tail.turnEnd, 'error');
  assert.equal(tail.turnError.message, 'Budget exhausted');
  const p = parse(events);
  assert.equal(rows(p)[0].status, 'err');
  assert.equal(p.blocks.filter(b => b.text === 'Budget exhausted').length, 1);
  assert.equal(parse([prompt(0, 'go'), step(1, 'PLANNER_RESPONSE', { status: 'CANCELED' })]).header.turnEnd, 'aborted');
});

test('a failed step that agy tries again leaves the turn running, and its half answer stays', () => {
  const p = parse([prompt(0, 'go'), step(1, 'PLANNER_RESPONSE', { status: 'ERROR', error: 'Server busy', content: 'Half an answer' })]);
  assert.deepEqual([p.header.turnEnd, p.header.turnError.message], ['error', 'Server busy']);
  assert.ok(p.blocks.some(b => b.kind === 'assistant' && b.text === 'Half an answer'));
  p.applyLine(plan(2, run));
  assert.deepEqual([p.header.turnEnd, p.header.turnError, p.header.lastSignal], [null, null, 'tool-pending']);
});

test('a refusal, a test summary, and a command exit are different results', () => {
  const p = parse([plan(1, run, run, run), result(2, '', { status: 'ERROR', error: 'tool call denied by pre-tool hook: blocked' }),
    result(3, 'Command exited with code 0.\n# pass 1200\n# fail 0'), result(4, 'Command exited with code -1.')]);
  assert.deepEqual(rows(p).map(b => b.pill?.text), ['not run', '1,200 passed', 'exit -1']);
  assert.equal(rows(p)[0].refused, true);
  assert.equal(rows(p)[2].status, 'err');
});

test('a background failure without an exit code still fails, and an unknown ending never passes', () => {
  for (const ending of ['failed', 'timed out', 'has ended']) {
    const p = parse([plan(1, run), result(2, '', { status: 'RUNNING' }),
      message(3, id + '/task-2', 'Task id "job" ' + ending)]);
    assert.equal(rows(p)[0].status, ending === 'has ended' ? 'unknown' : 'err');
  }
});

test('several roles stay paired with their child messages and stopping differs from listing', () => {
  const p = parse([plan(1, { name: 'invoke_subagent', args: { Subagents: [{ Role: 'build' }, { Role: 'test' }] } }),
    result(2, JSON.stringify([{ conversationId: id }, { conversationId: child }])), message(3, child, 'ready'),
    plan(4, ...['list', 'kill', 'kill_all'].map(Action => ({ name: 'manage_subagents', args: { Action, ConversationIds: [child] } })))]);
  assert.match(rows(p)[0].chip, /build.*test/);
  assert.equal(p.blocks.find(b => b.peer).peerFrom, 'test');
  assert.deepEqual(rows(p).slice(1).map(b => b.verb), ['Listed agents', 'Stopped', 'Stopped']);
});

test('Review pairs results by number, including early ones, preserves quotes, and resolves missing results on append', async t => {
  const { root, review, append } = log(t);
  const file = path.join(root, 'one');
  const edit = { name: 'edit_file', args: { Path: file, Edits: [{ Target: '"a"', Replacement: '"b"' }, { Target: 'c', Replacement: 'd' }] } };
  append(prompt(0, 'go'), result(2, 'done'), plan(1, edit, write(path.join(root, 'two')), write(path.join(root, 'three'))),
    result(3, '', { status: 'ERROR' }));
  const first = await review();
  assert.deepEqual(first.files.map(f => f.name), ['one']);
  assert.deepEqual(first.files[0].hunks.flatMap(h => h.lines.map(l => l.s)), ['"a"', '"b"', 'c', 'd']);
  assert.match(first.missing.join(' '), /without their result/);
  append(result(4, 'Created file.'));
  assert.deepEqual((await review()).files.map(f => f.name), ['one', 'three']);
  assert.deepEqual((await review()).missing, []);
});

test('only confirmed writes reach the files card and only a creation is a deliverable', async t => {
  const { root, append, provider, updates } = log(t);
  const calls = [{ Append: true }, { Overwrite: true }, {}, {}].map((extra, i) => write(path.join(root, i + '.pdf'), extra));
  const events = [prompt(0, 'go'), plan(1, ...calls), result(2, 'Appended.'), result(3, 'Wrote file.'), result(4, 'Created file.'), result(5, '', { status: 'ERROR' })];
  append(...events);
  await provider.open(id);
  const review = await provider.changes({ sessionId: id });
  assert.equal(review.root, root);
  assert.match(review.files[0].note, /append/i);
  assert.match(review.files[1].note, /written over/i);
  assert.equal(review.files[2].status, 'new');
  assert.deepEqual(rows(parse(events)).slice(0, 3).map(b => b.changes[0].created), [false, false, true]);
  assert.equal(updates.at(-1).replace.find(b => b.kind === 'edits').files.length, 3);
});

test('a repeated prompt index replaces the abandoned branch in both views', async t => {
  const { root, append, review } = log(t);
  const events = [prompt(0, 'keep'), plan(1), prompt(2, 'old'), plan(3, write(path.join(root, 'old'))), result(4, 'Created file.'),
    prompt(2, 'new'), plan(3, write(path.join(root, 'new'))), result(4, 'Created file.')];
  append(...events);
  assert.deepEqual((await review()).files.map(f => f.name), ['new']);
  assert.deepEqual(parse(events).blocks.filter(b => b.kind === 'user').map(b => b.text), ['keep', 'new']);
});

test('step detail opens the right call and refusal at byte offsets after a large prefix', async t => {
  const events = [prompt(0, 'é'.repeat(1000000)), plan(1, run, { name: 'run_command', args: { CommandLine: 'second' } }),
    result(3, '', { status: 'ERROR', error: 'tool call denied by pre-tool hook: no' }), result(2, 'first')];
  const { file } = log(t, events);
  const stepId = rows(parse(events))[1].stepId;
  const detail = await readStepDetail({ file, provider: 'gemini', stepId });
  assert.equal(detail.asked?.text, 'second');
  assert.equal(detail.answer.text, 'no');
  assert.equal(detail.answer.refused, true);
  fs.truncateSync(file);
  assert.equal((await readStepDetail({ file, provider: 'gemini', stepId })).ok, false);
});

test('question details show every answer, note, skip, or free reply without the hook envelope', async t => {
  const args = { questions: [{ question: 'Where?' }, { question: 'When?' }] };
  for (const answer of [{ answers: { 'Where?': 'Here' }, annotations: { 'Where?': { notes: 'inside' } } }, { decline: 'Later' }]) {
    const error = 'tool call denied by pre-tool hook: ' + geminiOutputFor(args, answer).reason;
    const events = [plan(1, { name: 'ask_question', args }), result(2, '', { status: 'ERROR', error })];
    const { file } = log(t, events);
    const detail = await readStepDetail({ file, provider: 'gemini', stepId: rows(parse(events))[0].stepId });
    assert.match(detail.asked?.text || '', /Where\?[\s\S]*When\?/);
    assert.match(detail.answer.text, answer.decline ? /^Later$/ : /Here[\s\S]*inside[\s\S]*Skipped/);
    assert.doesNotMatch(detail.answer.text, /hook|Harbor|Go on/);
    assert.equal(detail.answer.failed, false);
  }
});

test('only output images attach to the generation step and to its parent result', t => {
  const { root } = log(t);
  const out = path.join(root, 'generated.png');
  const p = parse([plan(1, { name: 'generate_image', args: { ImagePaths: [path.join(root, 'input.png')] } },
    { name: 'invoke_subagent', args: { Role: 'image-generator' } }), result(2, 'Generated image is saved at ' + out),
    result(3, JSON.stringify({ conversationId: child })), message(4, child, 'Generated image is saved at ' + out)]);
  assert.deepEqual(rows(p).map(row => row.images?.map(i => i.name)), [['generated.png'], ['generated.png']]);
});

test('a local image survives repeated prefix opens and registry eviction without another scan', async t => {
  const { file, root, append } = log(t);
  const uri = path.join(root, 'a.gif');
  fs.writeFileSync(uri, 'GIF89a');
  append(step(0, 'USER_INPUT', { media: [{ uri }] }), plan(1));
  const size = fs.statSync(file).size;
  clearPrefixSeedCache();
  for (let i = 0; i < 3; i++) {
    if (i === 2) for (let j = 0; j < 2010; j++) localImageRef(path.join(root, j + '.gif'));
    const { parser } = await getPrefixSeed(file, size, 'gemini', null);
    assert.ok(await readLocalImage(parser.blocks[0].images[0].id));
  }
  assert.equal(prefixScanStats.scans, 1);
  assert.equal(prefixScanStats.hits, 2);
});

test('a checkpoint discards the previous request until new usage for the current model arrives', async t => {
  const events = [prompt(0, 'go'), step(1, 'PLANNER_RESPONSE', { model: 'gemini-4-hydrogen-low', input_tokens: 50000 }), step(2, 'CHECKPOINT')];
  const { provider, root, updates } = log(t, events);
  fs.writeFileSync(path.join(root, 'gemini-' + id + '.json'), JSON.stringify({ provider: 'gemini', version: '1.6.7',
    model: { id: 'gemini-4-hydrogen-low' }, writtenAtMs: Date.parse(at(3)), context_window: { used_percentage: 10, context_window_size: 1048576, current_usage: { input_tokens: 50000 } } }));
  await provider.open(id);
  assert.equal(updates.at(-1).header.contextPct, null);
  assert.equal(updates.at(-1).header.contextTokens, null);
});

test('a clipped result reads the numbered output beside the log, only when it matches the preview', async t => {
  const full = 'Command exited with code 0.\n\nCommand output:\n' + 'x'.repeat(10000) + 'middle' + 'y'.repeat(5000);
  const preview = "The tool's output was truncated due to being too long. You can find the full output in a file at file:///ignored/steps/2/output.txt.\n\nHere is a preview with the middle of the output truncated:\n"
    + full.slice(0, 100) + '\n<truncated 15000 of ' + full.length + ' bytes from the middle of the output>\n' + full.slice(-100);
  const events = [plan(1, run), result(2, preview)];
  const { file } = log(t, events);
  const dir = path.resolve(path.dirname(file), '../steps/2');
  fs.mkdirSync(dir, { recursive: true });
  const stepId = rows(parse(events))[0].stepId;
  const read = () => readStepDetail({ file, provider: 'gemini', stepId });
  fs.writeFileSync(path.join(dir, 'output.txt'), full);
  assert.equal((await read()).answer.text.includes('middle'), true);
  assert.equal((await read()).answer.text, full);
  fs.writeFileSync(path.join(dir, 'output.txt'), 'other');
  assert.equal((await read()).answer.text, preview);
});

test('a late Stop ends a silent turn, once, only for the matching conversation and launch', async t => {
  const { root, file, updates, provider } = log(t, [prompt(0, 'go'), plan(1, run)]);
  const { recordGeminiStop } = require('../../src/main/providers/gemini-turns.js');
  const launchMs = Date.parse(at(0));
  fs.writeFileSync(path.join(root, 'gemini-' + id + '.json'), JSON.stringify({ conversation_id: id, launchMs }));
  const stop = { conversationId: id, hookEventName: 'Stop', terminationReason: 'ERROR', error: 'Server busy', fullyIdle: true };
  recordGeminiStop(stop, root, launchMs - 1);
  await provider.open(id);
  assert.equal(updates.at(-1).header.lastSignal, 'tool-pending');
  recordGeminiStop(stop, root, launchMs);
  await provider.refresh(id);
  assert.equal(updates.at(-1).header.turnEnd, 'error');
  assert.equal(updates.at(-1).append.filter(row => row.text === 'Server busy').length, 1);
  assert.equal((await readTranscriptTailSignal(file, 'gemini', root)).turnError.message, 'Server busy');
  const count = updates.length;
  await provider.refresh(id);
  assert.equal(updates.length, count);
});

test('only the matching new request restores the divider after switching models', async t => {
  const { provider, root, updates, append } = log(t, [prompt(0, 'go'), step(1, 'PLANNER_RESPONSE', { model: 'gemini-4-neon-high', input_tokens: 90000 })]);
  const writeTee = (model, input, when) => fs.writeFileSync(path.join(root, 'gemini-' + id + '.json'), JSON.stringify({
    provider: 'gemini', version: '1.6.7', model: { id: model }, writtenAtMs: Date.parse(at(when)),
    context_window: { used_percentage: 20, context_window_size: 1048576, current_usage: { input_tokens: input } },
  }));
  const header = () => updates.at(-1).header;
  writeTee('gemini-4-neon-high', 90000, 1);
  await provider.open(id);
  assert.equal(header().contextPct, 20);
  append(step(2, 'PLANNER_RESPONSE', { model: 'gemini-4-hydrogen-low', input_tokens: 41000 }));
  await provider.refresh(id);
  assert.equal(header().contextPct, null);
  assert.equal(header().contextTokens, 41000);
  writeTee('gemini-4-hydrogen-low', 41000, 3);
  await provider.refresh(id);
  assert.equal(header().contextPct, 20);
});

test('a falling status total warns before the first replacement prompt and clears on that prompt', async t => {
  const { provider, root, updates, append } = log(t, [prompt(0, 'go'), plan(1), prompt(2, 'old'), plan(3, write('file')), result(4, 'Created file.')]);
  const tee = n => fs.writeFileSync(path.join(root, 'gemini-' + id + '.json'), JSON.stringify({ version: '1.6.7', provider: 'gemini',
    writtenAtMs: Date.parse(at(5)), context_window: { total_output_tokens: n } }));
  tee(20);
  await provider.open(id);
  tee(10);
  await provider.refresh(id);
  assert.match((await provider.changes({ sessionId: id })).missing.join(' '), /rewound/i);
  append(prompt(2, 'new'));
  await provider.refresh(id);
  assert.equal((await provider.changes({ sessionId: id })).files.length, 0);
  assert.deepEqual(updates.at(-1).replace.filter(b => b.kind === 'user').map(b => b.text), ['go', 'new']);
});

test('Escape during a command writes a canceled result without a Stop hook on agy 1.6.7', async t => {
  const events = [prompt(0, 'go'), plan(1, run, run), result(2, 'Step was canceled', { status: 'CANCELED' })];
  const { file } = log(t, events);
  const tail = await readTranscriptTailSignal(file, 'gemini');
  assert.deepEqual([tail.lastSignal, tail.turnEnd, tail.resultText], ['idle', 'aborted', null]);
  const p = parse(events);
  assert.deepEqual(rows(p).map(row => row.status), ['err', 'err']);
  assert.equal(p.blocks.at(-1).text, 'Interrupted');
});

test('a real open reads an old local image once across three visits and still opens a numbered step', async t => {
  const { file, provider, updates, root, append } = log(t);
  const uri = path.join(root, 'cover.gif');
  fs.writeFileSync(uri, 'GIF89a');
  append(step(0, 'USER_INPUT', { media: [{ uri }] }), plan(1, run), result(2, 'Command exited with code 0.'),
    step(3, 'PLANNER_RESPONSE', { content: 'done' }));
  for (let i = 4; i < 80; i++) append(step(i, 'SYSTEM_MESSAGE', { content: 'x'.repeat(20000) }));
  clearPrefixSeedCache();
  for (let i = 0; i < 3; i++) {
    await provider.open(id);
    const blocks = updates.at(-1).replace;
    assert.ok(await readLocalImage(blocks[0].images[0].id));
    const row = blocks.find(row => row.kind === 'action');
    assert.equal((await provider.step({ sessionId: id, stepId: row.stepId })).answer.exit, 0);
    provider.close(id);
  }
  assert.equal(prefixScanStats.scans, 1);
  assert.equal(prefixScanStats.hits, 2);
  assert.ok(prefixScanStats.bytesStreamed < fs.statSync(file).size);
});

test('a confirmed explicit list can make a checklist, prose and failed calls cannot', async t => {
  const { append, provider, updates } = log(t);
  const todo = content => ({ name: 'TodoWrite', args: { todos: [{ content, status: 'completed' }] } });
  append(prompt(0, 'go'), step(1, 'PLANNER_RESPONSE', { content: '- [x] example' }),
    plan(2, todo('finished')), result(3, 'ok'), plan(4, todo('failed')), result(5, '', { status: 'ERROR' }));
  await provider.open(id);
  const cards = updates.at(-1).replace.filter(b => b.kind === 'tasks');
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].tasks.map(task => task.subject), ['finished']);
});

test('an open Review refreshes when the unanswered write settles, without following unrelated steps', async t => {
  const { append, provider, updates, root } = log(t);
  append(prompt(0, 'go'), plan(1, write(path.join(root, 'first')), run));
  await provider.open(id);
  const revision = () => updates.at(-1).header.reviewRevision;
  const before = revision();
  assert.match((await provider.changes({ sessionId: id })).missing.join(' '), /without their result/);
  append(result(3, 'Command exited with code 0.'));
  await provider.refresh(id);
  assert.equal(revision(), before);
  append(result(2, 'Created file.'));
  await provider.refresh(id);
  assert.notEqual(revision(), before);
  assert.deepEqual((await provider.changes({ sessionId: id })).files.map(file => file.name), ['first']);
});

test('a late successful result cannot turn a confirmed refusal into a created file', () => {
  const [row] = rows(parse([plan(0, write('one')), result(1, 'tool call denied by pre-tool hook: blocked', { status: 'ERROR' }),
    result(1, 'Created file.')]));
  assert.equal(row.refused, true);
  assert.equal(row.changes?.some(change => change.created) || false, false);
});

test('a generator attaches a recorded output URI but never a failed output or a source picture', t => {
  const { root } = log(t);
  const image = { uri: path.join(root, 'generated.png') };
  const call = { name: 'generate_image', args: { ImagePaths: [path.join(root, 'input.png')] } };
  const p = parse([plan(0, call, call), result(1, '', { media: [image] }), result(2, '', { media: [image], status: 'ERROR' })]);
  assert.deepEqual(rows(p).map(row => row.images?.[0].name), ['generated.png', undefined]);
});

test('a step from a rewound turn cannot be reopened against the replacement with the same number', async t => {
  const { append, provider, updates } = log(t, [prompt(0, 'a'), plan(1, run), result(2, 'old')]);
  await provider.open(id);
  const stepId = updates.at(-1).replace.find(b => b.kind === 'action').stepId;
  append(prompt(0, 'b'), plan(1, run), result(2, 'new'));
  await provider.refresh(id);
  assert.equal((await provider.step({ sessionId: id, stepId })).ok, false);
  const fresh = updates.at(-1).replace.find(b => b.kind === 'action').stepId;
  assert.equal((await provider.step({ sessionId: id, stepId: fresh })).answer.text, 'new');
});

test('the status line of a child cannot report failure for its parent', async t => {
  const { root, file } = log(t, [prompt(0, 'go'), plan(1, run)]);
  const { recordGeminiStop } = require('../../src/main/providers/gemini-turns.js');
  const launchMs = Date.parse(at(0));
  fs.writeFileSync(path.join(root, 'gemini-' + id + '.json'), JSON.stringify({ conversation_id: id, launchMs }));
  const childFile = file.replace(id, child);
  fs.mkdirSync(path.dirname(childFile), { recursive: true });
  fs.copyFileSync(file, childFile);
  recordGeminiStop({ conversationId: child, rootConversationId: id, terminationReason: 'ERROR', error: 'Stopped' }, root, launchMs);
  assert.equal((await readTranscriptTailSignal(file, 'gemini', root)).turnEnd, null);
  assert.equal((await readTranscriptTailSignal(childFile, 'gemini', root)).turnEnd, 'error');
});
