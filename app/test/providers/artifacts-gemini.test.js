'use strict';

// A Gemini session's files in the Files view and the side panel. The records are invented, in the shapes agy 1.6.4 and
// 1.6.7 write (one real chat with an edit, a new file and a drawn image was read for them, 2026-12-31).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { until: eventually } = require('../support/until.js');
const { createArtifactsProvider } = require('../../src/main/providers/artifacts.js');
const { stepFiles } = require('../../src/main/providers/gemini-files.js');

const CHAT = '65b59eed-6f72-48e4-8cbb-ed1fc4518228';
const HELPER = '1acd2941-7fda-4104-8524-6b50705354c3';

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-artifacts-gemini-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const work = path.join(tmp, 'work');
  const brain = path.join(tmp, '.gemini', 'antigravity-cli', 'brain');
  fs.mkdirSync(work, { recursive: true });
  const at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const calls = (step, ...tool_calls) => ({ step_index: step, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: at, tool_calls });
  const result = (step, status = 'DONE', content = 'Created file.') => ({ step_index: step, source: 'MODEL', type: 'GENERIC', status, created_at: at, content });
  const write = (name) => ({ name: 'write_file', args: { Path: name, Content: '<p>hi</p>' } });
  const edit = (name) => ({ name: 'edit_file', args: { Path: name, Target: 'hi', Replacement: 'hello' } });
  const run = (line) => ({ name: 'run_command', args: { CommandLine: line } });
  const start = { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: at, content: '<USER_REQUEST>x</USER_REQUEST>' };
  const file = (id) => path.join(brain, id, '.system_generated', 'logs', 'transcript_full.jsonl');
  const text = (steps) => steps.map((step) => `${JSON.stringify(step)}\n`).join('');
  const save = (id, steps) => { fs.mkdirSync(path.dirname(file(id)), { recursive: true }); fs.writeFileSync(file(id), text(steps)); };
  const more = (id, steps) => fs.appendFileSync(file(id), text(steps));
  const made = (...names) => names.map((name) => { const full = path.resolve(work, name); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, 'x'); return full; });
  const log = (id, owner = CHAT, cwd = work) => { const stat = fs.statSync(file(id)); return { file: file(id), sessionId: owner, cwd, size: stat.size, mtimeMs: stat.mtimeMs }; };
  let now = Date.now();
  const provider = (options) => createArtifactsProvider({ roots: [path.join(tmp, 'no-claude')], cacheFile: path.join(tmp, 'cache.json'), now: () => now, ...options });
  const names = async (files) => {
    for (let pass = 0; pass < 2; pass += 1) {
      now += 61_000;
      await eventually(async () => (await files.list()).scannedAt === now, 'a collection');
    }
    return (await files.list()).artifacts.map((item) => item.name).sort();
  };
  return { tmp, work, brain, start, calls, result, write, edit, run, file, save, more, made, log, provider, names };
}

test('a result is its call\'s by its number, and only DONE is written', (t) => {
  const f = fixture(t);
  const read = (...steps) => { const open = []; return [steps.flatMap((step) => stepFiles(step, open)), open.length]; };
  assert.deepEqual(read(f.calls(1, f.run('ls'), f.write('a.html'), f.edit('b.html')), f.result(3), f.result(2), f.result(4)), [['a.html', 'b.html'], 0], 'the command in between takes a number too');
  assert.deepEqual(read(f.calls(1, f.write('a.html')), f.result(2, 'RUNNING'), f.result(2, 'ERROR', 'no')), [[], 0]);
  assert.deepEqual(read(f.result(2, 'INVALID', 'bad arguments'), f.calls(1, f.write('a.html')), f.result(3)), [[], 1], 'a refusal ahead of its call is no other call\'s answer');
  assert.deepEqual(read(f.calls(1, f.write('old.html')), f.calls(1, f.write('new.html')), f.result(2)), [['new.html'], 0], 'after a rewind the numbers come again');
  const drawn = f.calls(1, { name: 'generate_image', args: { ImageName: 'red', Prompt: 'x' } });
  assert.deepEqual(read(drawn, f.result(2, 'DONE', 'Completed At: x\nGenerated image is saved at C:\\w\\my pictures\\red_1.jpg.')), [['C:\\w\\my pictures\\red_1.jpg'], 0]);
  assert.deepEqual(read(drawn, f.result(2, 'DONE', 'No image was made.')), [[], 0]);
});

test('Files and the panel list what the session wrote, its helpers\' files with it', async (t) => {
  const f = fixture(t);
  const picture = path.join(f.brain, CHAT, 'red_circle_1.jpg');
  const [page, , , sub] = f.made('page.html', 'refused.html', 'only-named.html', 'sub/chart.svg', 'notes.txt');
  f.save(CHAT, [f.start, f.calls(1, f.write(page), f.write(path.join(f.work, 'refused.html')), f.edit(path.join(f.work, 'notes.txt')), f.run('open only-named.html')),
    f.result(2), f.result(3, 'ERROR', 'The user refused.'), f.result(4), f.result(5, 'DONE', `${path.join(f.work, 'only-named.html')}`)]);
  f.save(HELPER, [f.start, f.calls(1, f.write(path.join('sub', 'chart.svg')), { name: 'generate_image', args: {} }), f.result(2), f.result(3, 'DONE', `Generated image is saved at ${picture}.`)]);
  fs.writeFileSync(picture, 'x');
  const files = f.provider({ geminiLogs: () => [f.log(CHAT), f.log(HELPER)] });
  assert.deepEqual(await f.names(files), ['chart.svg', 'page.html', 'red_circle_1.jpg']);
  const { artifacts } = await files.list({ sessionId: CHAT });
  assert.deepEqual(artifacts.map((item) => item.path).sort(), [page, picture, sub].sort());
  assert.ok(artifacts.every((item) => item.sessionId === CHAT && item.cwd === f.work));
  assert.equal(files.isServable(picture), true);
});

test('agy\'s own notes and scratch are no deliverables', async (t) => {
  const f = fixture(t);
  const own = ['scratch/try.html', '.system_generated/steps/2/x.html'].map((name) => path.join(f.brain, CHAT, name));
  for (const file of own) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x'); }
  f.save(CHAT, [f.start, f.calls(1, ...own.map(f.write)), f.result(2), f.result(3)]);
  assert.deepEqual(await f.names(f.provider({ geminiLogs: () => [f.log(CHAT)] })), []);
});

test('a longer record is read on from where it ended, one written anew is read whole', async (t) => {
  const f = fixture(t);
  f.made('one.html', 'two.html', 'three.html');
  const save = (name) => path.join(f.work, name);
  f.save(CHAT, [f.start, f.calls(1, f.write(save('one.html'))), f.result(2), f.calls(3, f.write(save('two.html')))]);
  const files = f.provider({ geminiLogs: () => [f.log(CHAT)] });
  assert.deepEqual(await f.names(files), ['one.html'], 'the second one waits for its answer');
  f.more(CHAT, [f.result(4)]);
  assert.deepEqual(await f.names(files), ['one.html', 'two.html'], 'the answer came in a later reading');
  // Rewound and written anew: longer than before, and other bytes where the last reading ended.
  f.save(CHAT, [{ ...f.start, content: 'y'.repeat(2000) }, f.calls(1, f.write(save('three.html'))), f.result(2)]);
  assert.deepEqual(await f.names(files), ['three.html']);
});

test('the folder and the session a helper works for can be known later than its record', async (t) => {
  const f = fixture(t);
  f.made('late.html');
  f.save(HELPER, [f.start, f.calls(1, f.write(path.join(f.work, 'late.html'))), f.result(2)]);
  let owner = HELPER;
  let cwd = null;
  const files = f.provider({ geminiLogs: () => [f.log(HELPER, owner, cwd)] });
  assert.deepEqual(await f.names(files), ['late.html']);
  owner = CHAT; cwd = f.work;
  await f.names(files);
  const [item] = (await files.list()).artifacts;
  assert.deepEqual([item.sessionId, item.cwd], [CHAT, f.work]);
});

test('a machine whose list has not come keeps what is known, and a store that is gone leaves', async (t) => {
  const f = fixture(t);
  f.made('kept.html');
  f.save(CHAT, [f.start, f.calls(1, f.write(path.join(f.work, 'kept.html'))), f.result(2)]);
  assert.deepEqual(await f.names(f.provider({ geminiLogs: () => [f.log(CHAT)] })), ['kept.html']);
  assert.deepEqual(await f.names(f.provider({ geminiLogs: () => null })), ['kept.html']);
  assert.deepEqual(await f.names(f.provider({ geminiLogs: () => [] })), []);
});

for (const panel of [false, true]) test('relative writes follow a late or corrected folder in ' + (panel ? 'panel' : 'Files'), async t => {
  const f = fixture(t);
  f.made('late.html');
  f.save(HELPER, [f.start, f.calls(1, f.write('late.html')), f.result(2)]);
  let cwd = null;
  const files = f.provider({ geminiLogs: () => [f.log(HELPER, CHAT, cwd)] });
  const names = async () => panel ? (await files.list({ sessionId: CHAT })).artifacts.map(a => a.name) : f.names(files);
  assert.deepEqual(await names(), []);
  cwd = f.work;
  assert.deepEqual(await names(), ['late.html']);
  cwd = f.tmp;
  assert.deepEqual(await names(), []);
});

for (const mode of ['same size', 'rewrite and grow', 'repeat prompt']) test('rewind by ' + mode + ' keeps earlier writes only', async t => {
  const f = fixture(t);
  f.made('keep.html', 'east.html', 'west.html');
  const keep = [f.start, f.calls(1, f.write('keep.html')), f.result(2)];
  const turn = name => [{ ...f.start, step_index: 3 }, f.calls(4, f.write(name)), f.result(5)];
  f.save(CHAT, [...keep, ...turn('east.html')]);
  const files = f.provider({ geminiLogs: () => [f.log(CHAT)] });
  assert.deepEqual(await f.names(files), ['east.html', 'keep.html']);
  if (mode === 'repeat prompt') f.more(CHAT, turn('west.html'));
  else {
    f.save(CHAT, [...keep, ...turn('west.html')]);
    if (mode === 'rewrite and grow') f.more(CHAT, [f.calls(6)]);
    fs.utimesSync(f.file(CHAT), new Date(), new Date(Date.now() + 1000));
  }
  assert.deepEqual(await f.names(files), ['keep.html', 'west.html']);
});

test('early receipts survive a collection but never cross prompts, and only confirmed outputs count', async t => {
  const f = fixture(t);
  f.made('early.html', 'no.html', 'failed.html');
  f.save(CHAT, [f.start, f.result(2)]);
  const files = f.provider({ geminiLogs: () => [f.log(CHAT)] });
  assert.deepEqual(await f.names(files), []);
  f.more(CHAT, [f.calls(1, f.write('early.html')), f.result(5), { ...f.start, step_index: 3 },
    f.calls(4, f.write('no.html'), f.write('failed.html')), { ...f.result(6), error: 'failed' }]);
  assert.deepEqual(await f.names(files), ['early.html']);
});

test('a successful generator names its media outputs only', async t => {
  const f = fixture(t);
  const [input, output] = f.made('input.png', 'output.png');
  const draw = { name: 'generate_image', args: { ImagePaths: [input] } };
  f.save(CHAT, [f.start, f.calls(1, draw, draw), { ...f.result(2), media: [{ uri: output }] },
    { ...f.result(3, 'ERROR'), media: [{ uri: input }] }]);
  assert.deepEqual(await f.names(f.provider({ geminiLogs: () => [f.log(CHAT)] })), ['output.png']);
});

test('a long result is joined once and a pass stops even inside a line', async t => {
  const f = fixture(t);
  f.made('end.html');
  f.save(CHAT, [f.start, f.result(1, 'DONE', 'x'.repeat(2 ** 20)), f.calls(2, f.write('end.html')), f.result(3)]);
  const files = f.provider({ geminiLogs: () => [f.log(CHAT)], codexPassBytes: 256 * 1024 });
  const concat = Buffer.concat;
  let copied = 0;
  t.mock.method(Buffer, 'concat', (chunks, ...args) => {
    copied += chunks.reduce((n, b) => n + b.length, 0);
    return concat(chunks, ...args);
  });
  const first = await f.names(files);
  const second = await f.names(files);
  assert.deepEqual(await f.names(files), ['end.html']);
  assert.ok(copied < 2 ** 21, String(copied));
  assert.deepEqual([first, second], [[], []]);
});

test('the session panel also resumes a budget split within a tool result', async t => {
  const f = fixture(t);
  f.made('panel.html');
  f.save(CHAT, [f.start, f.result(1, 'DONE', 'x'.repeat(65536)), f.calls(2, f.write('panel.html')), f.result(3)]);
  const files = f.provider({ geminiLogs: () => [f.log(CHAT)], codexPassBytes: 32768 });
  const names = async () => (await files.list({ sessionId: CHAT })).artifacts.map(a => a.name);
  assert.deepEqual(await names(), []);
  assert.deepEqual(await names(), []);
  assert.deepEqual(await names(), ['panel.html']);
});

test('a record rewritten in its middle is read anew, however much of its end stayed', async (t) => {
  const f = fixture(t);
  f.made('old.html', 'new.html');
  const tail = Array.from({ length: 40 }, (_, i) => f.calls(10 + i * 2, f.run('x'.repeat(400))));
  const steps = (name) => [f.start, f.calls(1, f.write(name)), f.result(2), ...tail];
  f.save(CHAT, steps('old.html'));
  const files = f.provider({ geminiLogs: () => [f.log(CHAT)] });
  assert.deepEqual(await f.names(files), ['old.html']);
  f.save(CHAT, [...steps('new.html'), f.calls(200, f.run('one more'))]);
  assert.deepEqual(await f.names(files), ['new.html']);
});

test('a picture a rewind took back is not found again beside the files that stayed', async (t) => {
  const f = fixture(t);
  f.made('page.html', 'kept.png', 'abandoned.png');
  const picture = (name) => ({ name: 'write_file', args: { Path: name, Content: 'x' } });
  f.save(CHAT, [f.start, f.calls(1, f.write('page.html')), f.result(2), { ...f.start, step_index: 3 }, f.calls(4, picture('abandoned.png')), f.result(5), { ...f.start, step_index: 3 }, f.calls(4, f.edit('page.html')), f.result(5)]);
  const files = f.provider({ geminiLogs: () => [f.log(CHAT)] });
  const panel = (await files.list({ sessionId: CHAT })).artifacts.map((item) => item.name).sort();
  assert.deepEqual(panel, ['kept.png', 'page.html']);
});

test('a log that cannot be read takes no share from the others', async (t) => {
  const f = fixture(t);
  f.made('page.html');
  f.save(CHAT, [f.start, f.calls(1, f.write('page.html')), f.result(2)]);
  const good = f.log(CHAT);
  const broken = { file: path.join(f.tmp, 'gone.jsonl'), sessionId: HELPER, cwd: f.work, size: 500, mtimeMs: good.mtimeMs + 1000 };
  const files = f.provider({ geminiLogs: () => [broken, good], codexPassBytes: 1000 });
  assert.deepEqual(await f.names(files), ['page.html']);
});

test('a picture the session took back is not found again beside its helper\'s file', async (t) => {
  const f = fixture(t);
  f.made('new.png', 'old.png', 'other.html');
  f.save(CHAT, [f.start, f.calls(1, f.write('old.png')), f.result(2), { ...f.start, step_index: 0 }, f.calls(1, f.write('new.png')), f.result(2)]);
  f.save(HELPER, [f.start, f.calls(1, f.write('other.html')), f.result(2)]);
  const files = f.provider({ geminiLogs: () => [f.log(CHAT), f.log(HELPER, CHAT)] });
  assert.deepEqual((await files.list({ sessionId: CHAT })).artifacts.map((item) => item.name).sort(), ['new.png', 'other.html']);
});
