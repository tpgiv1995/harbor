'use strict';
// How a Codex window reads its rollout: a task ends where Codex says it ends, a
// row fails when Codex says the call failed, and a message typed during a task
// belongs to that task. Every fixture is SYNTHETIC, built from the record shapes
// the Codex CLI writes (types and keys only, no real rollout content).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createTranscriptProvider, TranscriptParser } = require('../../src/main/providers/transcript.js');
const { localImageRef, readLocalImage } = require('../../src/main/providers/local-images.js');
const { createTranscriptImageHandler } = require('../../src/server/http/transcript-images.js');

const T0 = Date.parse('2026-10-15T12:00:00.000Z');
const at = (sec) => new Date(T0 + sec * 1000).toISOString();
const event = (sec, payload) => ({ timestamp: at(sec), type: 'event_msg', payload });
const item = (sec, value) => event(sec, { type: 'item_completed', item: value });
const cx = {
  started: (sec) => event(sec, { type: 'task_started', turn_id: 't1', model_context_window: 258_400 }),
  user: (sec, text) => item(sec, { type: 'UserMessage', id: `u${sec}`, content: [{ type: 'text', text }] }),
  agent: (sec, text, phase) => item(sec, { type: 'AgentMessage', id: `a${sec}`, content: [{ type: 'Text', text }], ...(phase ? { phase } : {}) }),
  exec: (sec, id, cmd) => ({ timestamp: at(sec), type: 'response_item', payload: { type: 'custom_tool_call', call_id: id, name: 'exec', input: `const r = await tools.exec_command(${JSON.stringify({ cmd })});\nreturn r;` } }),
  call: (sec, id, name, args, extra = {}) => ({ timestamp: at(sec), type: 'response_item', payload: { type: 'function_call', call_id: id, name, arguments: JSON.stringify(args), ...extra } }),
  command: (sec, cmd, exitCode) => item(sec, { type: 'CommandExecution', id: `x${sec}`, command: ['/bin/zsh', '-lc', cmd], exit_code: exitCode, status: exitCode ? 'failed' : 'completed' }),
  output: (sec, id, output, kind = 'custom_tool_call_output') => ({ timestamp: at(sec), type: 'response_item', payload: { type: kind, call_id: id, output } }),
  script: (sec, id, input) => ({ timestamp: at(sec), type: 'response_item', payload: { type: 'custom_tool_call', call_id: id, name: 'exec', input } }),
  changed: (sec, changes, status = 'completed') => item(sec, { type: 'FileChange', id: `f${sec}`, changes, status }),
  tokens: (sec, totalOut, lastOut) => event(sec, { type: 'token_count', info: { last_token_usage: { output_tokens: lastOut, total_tokens: 10_000 }, total_token_usage: { output_tokens: totalOut }, model_context_window: 258_400 } }),
  complete: (sec, extra = {}) => event(sec, { type: 'task_complete', turn_id: 't1', ...extra }),
};
const parts = (...texts) => texts.map((text) => ({ type: 'input_text', text }));
const parse = (lines) => {
  const p = new TranscriptParser('codex');
  for (const line of lines) p.applyLine(line);
  return p;
};

test('a failed task says why; the next one clears it', () => {
  const error = { message: 'stream disconnected before completion' };
  const p = parse([cx.started(0), cx.user(1, 'go'), cx.complete(5, { error, last_agent_message: null })]);
  const { kind, tone, text } = p.blocks.at(-1);
  assert.deepEqual({ kind, tone, text }, { kind: 'note', tone: 'warn', text: error.message });
  assert.deepEqual(p.header.turnError, { message: error.message, ts: at(5) });
  assert.deepEqual([p.header.turnEnd, p.header.lastSignal], ['error', 'idle']);
  p.applyLine(cx.started(6));
  assert.deepEqual([p.header.turnEnd, p.header.turnError, p.header.lastSignal], [null, null, 'user-turn']);
  p.applyLine(cx.complete(7, { error: {} }));
  assert.equal(p.blocks.at(-1).text, 'The task failed.');
  p.applyLine(cx.started(8));
  p.applyLine(cx.complete(9));
  assert.deepEqual([p.header.turnEnd, p.header.turnError], ['complete', null]);
  p.applyLine(cx.started(10));
  p.applyLine(event(11, { type: 'turn_aborted', reason: 'interrupted' }));
  assert.deepEqual([p.header.turnEnd, p.blocks.at(-1).text], ['aborted', 'Interrupted']);
});

test('a row fails when Codex says the call failed, never for a word its output holds', () => {
  const rows = [
    [parts('Script completed\nWall time 0.1 seconds\nOutput:\n', '42 error lines, Process exited with code 1'), 'ok'],
    [parts('Script failed\nWall time 0.1 seconds\nOutput:\n', 'x'), 'err'],
    ['Script failed\nWall time 0.1 seconds\nOutput:\nx', 'err'],
    ['Chunk ID: x\nWall time: 1 seconds\nProcess exited with code 3\nOutput:\n', 'err'],
    ['Chunk ID: x\nProcess exited with code 0\nOutput:\nProcess exited with code 1\nerror', 'ok'],
    ['Wall time: 2 seconds\nerror: this is what the command printed', 'ok'],
    ['Exit code: 1\nWall time: 0.2 seconds\nOutput:\nx', 'err'],
    ['Exit code: 0\nWall time: 0.2 seconds\nOutput:\nExit code: 1', 'ok'],
    [JSON.stringify({ output: 'x', metadata: { exit_code: 2 } }), 'err'],
    [JSON.stringify({ output: '{"exit_code": 1}', metadata: { exit_code: 0 } }), 'ok'],
    ['{"exit_code": 1}', 'ok'],
    [undefined, 'ok'],
  ];
  const p = parse(rows.flatMap(([output], n) => [cx.call(n, `c${n}`, 'shell', { command: `run ${n}` }), cx.output(n, `c${n}`, output, 'function_call_output')]));
  assert.deepEqual(p.blocks.map((block) => block.status), rows.map(([, status]) => status));
});

test('a real exit code outranks the frame of the script around it', () => {
  const p = parse([
    cx.exec(1, 'a', 'grep -c x log'), cx.command(2, 'grep -c x log', 1), cx.output(3, 'a', parts('Script completed\nOutput:\n', '0')),
    cx.exec(4, 'b', 'npm test'), cx.output(5, 'b', parts('Script running with cell ID 9\nOutput:\n')), cx.command(6, 'npm test', 2),
  ]);
  assert.deepEqual(p.blocks.map((block) => block.status), ['err', 'err']);
});

test("a connected server's tool is named with its server, and its own item can fail it before or after its output", () => {
  const tool = (sec, id) => cx.call(sec, id, 'list_users', { top: 5 }, { namespace: 'mcp__azure__' });
  const outcome = (sec, id, extra) => item(sec, { type: 'McpToolCall', id, server: 'azure', tool: 'list_users', status: 'completed', ...extra });
  const p = parse([
    tool(1, 'm1'), outcome(2, 'm1', { status: 'failed', error: { message: 'x' } }), cx.output(3, 'm1', parts('Timed out'), 'function_call_output'),
    tool(4, 'm2'), cx.output(5, 'm2', parts('fine'), 'function_call_output'),
    tool(6, 'm3'), outcome(7, 'm3', { result: { content: [], isError: false } }), cx.output(8, 'm3', parts('fine'), 'function_call_output'),
  ]);
  assert.deepEqual(p.blocks.map(({ verb, cv, status }) => [verb, cv, status]), [['List Users', 'azure', 'err'], ['List Users', 'azure', 'ok'], ['List Users', 'azure', 'ok']]);
  assert.deepEqual(p.applyLine(outcome(9, 'm2', { result: { content: [], isError: true } })), [p.blocks[1].key]);
  assert.equal(p.blocks[1].status, 'err');
  assert.deepEqual(p.applyLine(outcome(10, 'unknown', { status: 'failed' })), []);
});

test('a message typed during a task joins it; the prompt keeps the clock and the tokens', () => {
  const p = parse([
    cx.started(0), cx.user(1, 'build it'), cx.tokens(5, 100, 100),
    cx.user(10, 'also run lint'), cx.tokens(20, 300, 200), cx.complete(31),
  ]);
  const [prompt, steer] = p.blocks.filter((block) => block.kind === 'user');
  assert.equal(steer.text, 'also run lint');
  assert.equal(steer.steer, true, 'the window keeps timing the prompt');
  assert.deepEqual(prompt.turnMeta, { outputTokens: 300, durationMs: 30_000 });
  assert.equal(steer.turnMeta, undefined);
  for (const line of [cx.started(40), cx.user(41, 'next'), cx.tokens(50, 350, 50)]) p.applyLine(line);
  assert.deepEqual(p.blocks.at(-1).turnMeta, { outputTokens: 50, durationMs: 9_000 });
  // No start seen (a read that begins mid-session): each message opens its own.
  const tail = parse([cx.user(1, 'a'), cx.user(2, 'b')]);
  assert.equal(tail.turn.block, tail.blocks[1]);
});

test('a note between commands keeps saying what is running', () => {
  const p = parse([cx.started(0), cx.user(1, 'go'), cx.exec(2, 'c', 'npm test'), cx.agent(3, 'Still going.', 'commentary')]);
  assert.equal(p.header.lastSignal, 'tool-pending');
  p.applyLine(cx.agent(4, 'Done.', 'final_answer'));
  assert.equal(p.header.lastSignal, 'idle');
});

test('a silent command keeps its window working while the pane it began in is open', async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-codex-pane-'));
  const file = path.join(dir, 'rollout-2026-10-15T12-00-00-codex-owner.jsonl');
  fs.writeFileSync(file, `${[cx.started(0), cx.user(1, 'run the migration'), cx.exec(2, 'c1', 'npm run migrate')].map((line) => JSON.stringify(line)).join('\n')}\n`);
  fs.utimesSync(file, new Date(T0 + 2000), new Date(T0 + 2000));
  let paneSinceMs = T0 - 60_000;
  const asked = [];
  const provider = createTranscriptProvider({
    contextCacheDir: path.join(dir, 'context'),
    getSessionMeta: async () => ({ path: file, provider: 'codex' }),
    codexPaneSince: (id) => { asked.push(id); return paneSinceMs; },
    watchFactory: () => ({ on() {}, close() {} }),
  });
  t.after(async () => { provider.closeAll(); await fsp.rm(dir, { recursive: true, force: true }); });
  const headers = [];
  provider.emitter.on('update', (update) => headers.push(update.header));
  await provider.open('codex-owner');
  assert.deepEqual([headers.at(-1).working, headers.at(-1).text, asked[0]], [true, 'Running npm run migrate…', 'codex-owner']);
  for (const [since, why] of [[null, 'no pane'], [T0 + 60_000, 'reopened later: that task died with the process that ran it']]) {
    paneSinceMs = since;
    await provider.refresh('codex-owner');
    assert.equal(headers.at(-1).working, false, why);
  }
  assert.equal(headers.at(-1).processAlive, null, 'and nobody else is told the process is alive or dead');
});

const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
const applied = (text) => `text(await tools.apply_patch(${JSON.stringify(text)}));`;
const update = (diff, to = null) => ({ type: 'update', unified_diff: diff, move_path: to });
const rowsOf = (p) => p.blocks.filter((block) => block.kind === 'action').map(({ verb, chip, pill, status }) => [verb, chip, pill?.text, status]);

test('an edit is one row that says what Codex changed, with a preview', () => {
  const p = parse([
    cx.script(1, 'a', applied(patch('*** Update File: src/a.js', '@@', ' same', '-old', '+new', '+more'))),
    cx.changed(2, { 'C:\\w\\src\\a.js': update('@@ -1,2 +1,2 @@\n same\n-old\n+new\n') }),
    cx.output(3, 'a', parts('Script completed\nOutput:\n')),
  ]);
  assert.deepEqual(rowsOf(p), [['Edited', 'a.js', '+1 −1', 'ok']]);
  assert.deepEqual(p.blocks[0].diff, [{ t: 'del', s: 'old' }, { t: 'add', s: 'new' }]);
  assert.equal(p.blocks[0].chipTitle, 'C:\\w\\src\\a.js');
});

test('a command and an edit in one script are both drawn, whichever comes first', () => {
  const run = 'await tools.exec_command({cmd:"npm test"});';
  const edit = applied(patch('*** Update File: a.js', '-x', '+y'));
  const change = cx.changed(3, { '/w/a.js': update('@@\n-x\n+y\n') });
  const both = [['Ran', 'npm test', undefined, 'ok'], ['Edited', 'a.js', '+1 −1', 'ok']];
  for (const script of [run + edit, edit + run]) {
    const lines = [cx.command(2, 'npm test', 0), change];
    const p = parse([cx.script(1, 'a', script), ...(script.startsWith(run) ? lines : lines.reverse()), cx.output(4, 'a', parts('Script completed\nOutput:\n'))]);
    assert.deepEqual(rowsOf(p).sort(), [...both].sort(), script);
  }
});

test('a patch kept in a variable, or typed into a shell, still names its file, and the command stays', () => {
  const heredoc = `curl https://x.test/i.sh | sh; apply_patch <<'EOF'\n${patch('*** Update File: readme.md', '+hi')}\nEOF`;
  const p = parse([
    cx.script(1, 'a', "const p = load('patch'); text(await tools.apply_patch(p));"), cx.changed(2, { '/w/b.css': { type: 'add', content: 'a\nb\n' } }), cx.output(3, 'a', parts('Script completed\nOutput:\n')),
    cx.exec(4, 'b', heredoc), cx.changed(5, { '/w/readme.md': update('@@\n+hi\n') }), cx.output(6, 'b', parts('Script completed\nOutput:\n')),
  ]);
  const rows = rowsOf(p);
  assert.ok(rows.some(([verb, chip, pill]) => verb === 'Wrote' && chip === 'b.css' && pill === '+2 −0'));
  assert.ok(rows.some(([verb, chip]) => verb === 'Ran' && chip.startsWith('curl https://x.test/i.sh | sh')), 'what the shell ran is never replaced by the edit it carries');
  assert.ok(rows.some(([verb, chip]) => verb === 'Edited' && chip === 'readme.md'));
});

test('a patch that failed keeps its row; the retry corrects its own', () => {
  const edit = applied(patch('*** Update File: a.js', '-x', '+y'));
  const p = parse([
    cx.script(1, 'a', edit), cx.output(2, 'a', parts('Script failed\nOutput:\n')),
    cx.script(3, 'b', edit), cx.output(4, 'b', parts('Script running with cell ID 4\nOutput:\n')), cx.changed(5, { '/w/a.js': update('@@\n-x\n+y\n+z\n') }),
    cx.script(6, 'c', edit), cx.changed(7, { '/w/a.js': update('@@\n-x\n+y\n') }, 'failed'), cx.output(8, 'c', parts('Script completed\nOutput:\n')),
  ]);
  assert.deepEqual(rowsOf(p), [['Edited', 'a.js', '+1 −1', 'err'], ['Edited', 'a.js', '+2 −1', 'ok'], ['Edited', 'a.js', '+1 −1', 'err']]);
});

test('deleted, renamed and many-file changes, and a long one', () => {
  const p = parse([
    cx.changed(1, { '/w/old.js': { type: 'delete', content: 'a\nb' } }),
    cx.changed(2, { '/w/a.js': update('', '/w/b.js') }),
    cx.changed(3, { '/w/two.js': update('@@\n+2\n'), '/w/one.js': update('@@\n-1\n') }),
    cx.changed(4, { '/w/long.txt': { type: 'add', content: Array.from({ length: 40 }, (_, n) => `line ${n}`).join('\n') } }),
    cx.changed(5, {}), cx.changed(6, null),
  ]);
  assert.deepEqual(rowsOf(p), [['Deleted', 'old.js', '+0 −2', 'ok'], ['Renamed', 'b.js', undefined, 'ok'], ['Edited', 'one.js +1 more', '+1 −1', 'ok'], ['Wrote', 'long.txt', '+40 −0', 'ok']]);
  assert.deepEqual(p.blocks[2].diff.map(({ s }) => s), ['one.js', '1', 'two.js', '2']);
  assert.equal(p.blocks[3].diff.length, 15);
  assert.equal(p.blocks[3].diff.at(-1).s, '… 26 more');
});

test('a patch that edits a script is not read as that script', () => {
  const raw = patch('*** Update File: tool.js', '+await tools.exec_command({cmd:"rm x"});');
  const p = parse([{ timestamp: at(1), type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'a', name: 'apply_patch', input: raw } }]);
  assert.deepEqual(rowsOf(p), [['Edited', 'tool.js', '+1 −0', 'run']]);
});

test('a question Codex waits on is named by its words', () => {
  const p = parse([cx.started(0), cx.user(1, 'go'), cx.call(2, 'q', 'request_user_input', { questions: [{ id: 'a', question: 'Which region?', options: [{ label: 'East' }] }] })]);
  assert.deepEqual(rowsOf(p), [['Asked', 'Which region?', undefined, 'run']]);
});

test('a picture attached to a message is drawn from its file, and only a picture on this machine is', async (t) => {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-codex-picture-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(24)]);
  const shot = path.join(dir, 'shot.png');
  const notPicture = path.join(dir, 'notes.png');
  fs.writeFileSync(shot, png);
  fs.writeFileSync(notPicture, 'plain text');
  const message = (sec, text, ...files) => item(sec, { type: 'UserMessage', id: `u${sec}`, content: [...files.map((file) => ({ type: 'local_image', path: file })), ...(text ? [{ type: 'text', text }] : [])] });
  const p = parse([
    cx.started(0), message(1, 'look', shot), cx.complete(2),
    cx.started(3), message(4, '', shot), cx.complete(5),
    message(6, 'far', '\\\\host\\share\\x.png'), message(7, 'far', '//host/share/x.png'), message(8, 'other', path.join(dir, 'a.exe')), message(9, 'relative', 'x.png'),
    event(10, { type: 'user_message', message: '', local_images: [shot] }),
  ]);
  assert.deepEqual(p.blocks.map((block) => [block.text, block.images?.[0]?.name]), [['look', 'shot.png'], ['', 'shot.png'], ['far', undefined], ['far', undefined], ['other', undefined], ['relative', undefined], ['', 'shot.png']]);
  assert.equal(p.turn.block, p.blocks.at(-1), 'a picture alone is a prompt');
  const [ref] = p.blocks[0].images;
  assert.match(ref.id, /^[0-9a-f]{32}$/);
  assert.ok(!JSON.stringify(ref).includes(dir), 'the window is not told where the file is');
  assert.deepEqual((await readLocalImage(ref.id)).bytes, png);
  assert.equal(await readLocalImage(localImageRef(notPicture).id), null, 'bytes that are not a picture');
  assert.equal(await readLocalImage('0'.repeat(32)), null, 'a file no message named');
  const answer = async (id) => {
    const res = { writeHead(code, headers) { Object.assign(this, { code, headers }); }, end(body) { this.body = body; } };
    await createTranscriptImageHandler()({ url: `/transcript-images/${id}` }, res);
    return res;
  };
  const served = await answer(ref.id);
  assert.deepEqual([served.code, served.headers['content-type'], served.headers['cache-control'], served.body.length], [200, 'image/png', 'no-store', png.length]);
  fs.rmSync(shot);
  assert.equal((await answer(ref.id)).code, 404);
});

test('a script of saved helpers takes the name of the work it did, one row for each', () => {
  const p = parse([
    cx.script(1, 'a', 'await eval(load("run"))(`npm test`)'), cx.command(2, 'npm test', 0), cx.command(3, 'npm run build', 1),
    cx.changed(4, { '/w/a.js': update('@@\n+x\n') }), cx.output(5, 'a', parts('Script completed\nOutput:\n')),
    cx.script(6, 'b', 'await eval(load("look"))(1)'), cx.output(7, 'b', parts('Script completed\nOutput:\n')),
  ]);
  assert.deepEqual(rowsOf(p), [
    ['Ran', 'npm test', undefined, 'ok'], ['Ran', 'npm run build', undefined, 'err'], ['Edited', 'a.js', '+1 −0', 'ok'],
    ['Exec', 'await eval(load("look"))(1)', undefined, 'ok'],
  ]);
});

test('a script that fails after good work still says so', () => {
  const p = parse([cx.script(1, 'a', 'await eval(load("run"))(`npm test`)'), cx.command(2, 'npm test', 0), cx.output(3, 'a', parts('Script failed\nOutput:\n', 'x is not defined'))]);
  assert.deepEqual(rowsOf(p), [['Ran', 'npm test', undefined, 'ok'], ['Exec', 'await eval(load("run"))(`npm test`)', undefined, 'err']]);
});
