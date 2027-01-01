'use strict';

// A plan Gemini wrote waits for a go-ahead: the document with RequestFeedback, as agy 1.6.7 recorded it (2026-12-31).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TranscriptParser } = require('../../src/main/providers/transcript.js');
const { readStepDetail } = require('../../src/main/providers/step-detail.js');
const { waitingPlan, approvePlan, APPROVED, planSteps, notesMessage } = require('../../src/renderer/stage/plan-review.cjs');

const ID = '9ba4eb5f-899a-4a27-a364-535b8ff82440';
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-plan-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const brain = path.join(root, 'brain', ID);
const record = path.join(brain, '.system_generated', 'logs', 'transcript_full.jsonl');
const plan = path.join(brain, 'implementation_plan.md');
fs.mkdirSync(path.dirname(record), { recursive: true });
const FIRST = '# Notes file\n\n1. Create notes.txt\n   with the word hi\n2. Read it back\n';
const review = { RequestFeedback: true, Summary: 'Two steps', UserFacing: true };
const user = (at, text) => ({ step_index: at, source: 'USER', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-31T23:39:30Z', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
const planner = (at, more) => ({ step_index: at, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-31T23:39:37Z', model: 'gemini-4-hydrogen-low', ...more });
const answer = (at, content = 'Created At: 2026-12-31T17:39:40-06:00\nCompleted At: 2026-12-31T17:39:40-06:00\nCreated file') => ({ step_index: at, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-31T23:39:40Z', content });
const write = (args) => ({ name: 'write_file', args });

function read(rows) {
  const parser = new TranscriptParser({ provider: 'gemini' });
  const text = rows.map((row) => `${JSON.stringify(row)}\n`).join('');
  fs.writeFileSync(record, text);
  let at = 0;
  for (const row of rows) {
    const end = at + Buffer.byteLength(`${JSON.stringify(row)}\n`);
    parser.applyGeminiLine(row, { at, end });
    at = end;
  }
  return parser;
}
const planned = [user(0, 'Plan a notes file'), planner(1, { tool_calls: [write({ ArtifactMetadata: review, Content: FIRST, Path: plan })] }), answer(2), planner(3, { content: 'Please review it.' })];
const waits = (rows) => { const parser = read(rows); return waitingPlan(parser.blocks, { ...parser.header, working: parser.header.lastSignal !== 'idle' }); };

test('a plan waits until somebody writes, and no other document does', () => {
  assert.match(waits(planned), /^gemini-1-0:\d+:\d+/);
  assert.equal(waits(planned.slice(0, 3)), null, 'the turn still runs');
  assert.equal(waits([...planned, user(4, 'go on')]), null);
  for (const args of [{ Content: 'x', Path: 'C:\\work\\a.md' }, { ArtifactMetadata: { ...review, RequestFeedback: false }, Content: 'done', Path: plan }]) {
    assert.equal(waits([planned[0], planner(1, { tool_calls: [write(args)] }), answer(2), planner(3, { content: 'Done.' })]), null);
  }
  assert.equal(waitingPlan([{ kind: 'action', forReview: true, stepId: 'a', status: 'err' }], {}), null);
  assert.equal(waitingPlan(null, null), null);
});

test('the card reads the plan as it is now, and only from the conversation\'s own folder', async () => {
  const stepId = waits(planned);
  const asked = async () => (await readStepDetail({ file: record, provider: 'gemini', stepId })).asked;
  fs.rmSync(plan, { force: true });
  assert.deepEqual([(await asked()).label, (await asked()).text], ['Plan', FIRST]);
  fs.writeFileSync(plan, FIRST.replace('hi', 'hello'));
  assert.match((await asked()).text, /the word hello/);
  const outside = path.join(root, 'outside.md');
  fs.writeFileSync(outside, 'not the plan');
  const other = waits([planned[0], planner(1, { tool_calls: [write({ ArtifactMetadata: review, Content: FIRST, Path: outside })] }), answer(2), planner(3, { content: 'Look.' })]);
  assert.equal((await readStepDetail({ file: record, provider: 'gemini', stepId: other })).asked.text, FIRST);
});

test('a plan changed after a remark is the one that waits', async () => {
  fs.writeFileSync(plan, FIRST.replace('hi', 'hello'));
  const edit = { name: 'edit_file', args: { ArtifactMetadata: review, Edits: [{ Target: 'hi', Replacement: 'hello' }], Path: plan } };
  const stepId = waits([...planned, user(4, 'Use hello'), planner(5, { tool_calls: [edit] }), answer(6), planner(7, { content: 'Changed.' })]);
  assert.match(stepId, /^gemini-5-0:/);
  assert.match((await readStepDetail({ file: record, provider: 'gemini', stepId })).asked.text, /hello/);
});

test('approving sends one sentence, and accepting edits changes the mode first', async () => {
  const sent = [];
  const send = async (text) => { sent.push(text); return { ok: true }; };
  const modes = ['Ask', 'Accept edits'];
  assert.deepEqual(await approvePlan({ accept: true, cycle: async () => ({ ok: true, mode: modes.shift() }), send }), { ok: true });
  assert.deepEqual([sent, modes], [[APPROVED], []]);
  assert.equal((await approvePlan({ send, cycle: async () => { throw new Error('not pressed'); } })).ok, true);
  const full = await approvePlan({ accept: true, send, cycle: async () => ({ ok: false, reason: 'Full access is set when a session starts. Close this one and reopen it in another mode' }) });
  assert.deepEqual([full.ok, sent.length], [true, 3]);
  const stuck = await approvePlan({ accept: true, send, cycle: async () => ({ ok: false, reason: 'Gemini is asking something' }) });
  assert.deepEqual(stuck, { ok: false, reason: 'Gemini is asking something' });
  assert.equal((await approvePlan({ accept: true, send, cycle: async () => ({ ok: true, mode: 'Auto' }) })).ok, false);
  assert.equal(sent.length, 3, 'nothing is approved in a mode nobody chose');
});

test('a remark names its step', () => {
  const steps = planSteps(FIRST);
  assert.deepEqual([steps.title, steps.steps.map((step) => step.title)], ['Notes file', ['Create notes.txt', 'Read it back']]);
  assert.match(notesMessage(steps, { 1: 'Use hello' }), /^Change the plan before you start:\n\nStep 1 \(Create notes\.txt\): Use hello/);
});

test('a go-ahead is given only to the plan that was read, before the mode and before the words', async () => {
  const sent = [];
  const send = async (text) => { sent.push(text); return { ok: true }; };
  const answers = [null, 'The plan changed'];
  const late = await approvePlan({ accept: true, send, cycle: async () => ({ ok: true, mode: 'Accept edits' }), changed: async () => answers.shift() });
  assert.deepEqual([late, sent], [{ ok: false, reason: 'The plan changed' }, []]);
  let pressed = 0;
  await approvePlan({ accept: true, send, cycle: async () => { pressed += 1; return { ok: true, mode: 'Accept edits' }; }, changed: async () => 'answered elsewhere' });
  assert.deepEqual([pressed, sent], [0, []]);
});

test('a window is told whether its plan still waits, read that moment, and gets all of it', async (t) => {
  const { createTranscriptProvider } = require('../../src/main/providers/transcript.js');
  const long = `${FIRST}${'A long explanation. '.repeat(5000)}THE END`;
  fs.writeFileSync(plan, long);
  const stepId = waits(planned);
  const transcripts = createTranscriptProvider({ getSessionMeta: async () => ({ path: record, provider: 'gemini' }), contextCacheDir: path.join(root, 'context'), home: root });
  t.after(() => transcripts.closeAll?.());
  await transcripts.open(ID, { provider: 'gemini' });
  const first = await transcripts.plan({ sessionId: ID, stepId });
  assert.deepEqual([first.waits, first.asked.text.endsWith('THE END'), first.asked.cut], [true, true, 0]);
  fs.appendFileSync(record, `${JSON.stringify(user(4, 'Use hello'))}\n`);
  assert.equal((await transcripts.plan({ sessionId: ID, stepId })).waits, false);
});

test('the plan\'s card shares no class name with the phone\'s plan usage sheet', () => {
  const css = (file) => new Set((fs.readFileSync(path.join(__dirname, '../..', file), 'utf8').match(/\.[a-z][\w-]+/g) || []));
  const sheet = css('web/src/plan/plan.css');
  const own = [...css('src/renderer/stage/plan-card.css')].filter((name) => name.startsWith('.plan-') && name !== '.plan-card');
  assert.ok(own.includes('.plan-review'));
  assert.deepEqual(own.filter((name) => sheet.has(name)), []);
});

test('a plan is found inside the line finished steps fold into', async (t) => {
  // With a thought before the call, the step is drawn as part of one "run" line when the turn ends (2026-12-31, on the phone).
  const { createTranscriptProvider } = require('../../src/main/providers/transcript.js');
  const rows = [planned[0], { ...planned[1], thinking: '**Writing the plan** It belongs in a document.' }, ...planned.slice(2)];
  const own = waits(rows);
  const transcripts = createTranscriptProvider({ getSessionMeta: async () => ({ path: record, provider: 'gemini' }), contextCacheDir: path.join(root, 'context'), home: root });
  t.after(() => transcripts.closeAll?.());
  const seen = new Promise((done) => { transcripts.emitter.on('update', done); });
  await transcripts.open(ID, { provider: 'gemini', window: { blocks: 60 } });
  const { replace, header } = await seen;
  assert.equal(replace.some((row) => row.forReview), false, 'the step itself is not sent');
  assert.equal(waitingPlan(replace, { ...header, working: false }), own);
  assert.equal(waitingPlan([...replace, { kind: 'user', text: 'go on' }], { ...header, working: false }), null);
  assert.equal((await transcripts.plan({ sessionId: ID, stepId: own })).waits, true);
});

test('a plan asked for while the window reads new lines takes none of them twice', async (t) => {
  const { createTranscriptProvider } = require('../../src/main/providers/transcript.js');
  const stepId = waits(planned);
  const transcripts = createTranscriptProvider({ getSessionMeta: async () => ({ path: record, provider: 'gemini' }), contextCacheDir: path.join(root, 'context'), home: root });
  t.after(() => transcripts.closeAll?.());
  await transcripts.open(ID, { provider: 'gemini' });
  fs.appendFileSync(record, [user(4, 'Shorter please'), planner(5, { tool_calls: [write({ ArtifactMetadata: review, Content: FIRST, Path: plan })] }), answer(6), planner(7, { content: 'Please review it again.' })].map((row) => `${JSON.stringify(row)}\n`).join(''));
  const size = fs.statSync(record).size;
  await Promise.all([1, 2, 3].map(() => transcripts.plan({ sessionId: ID, stepId })));
  const again = `gemini-5-0:`;
  const now = waits([...planned, user(4, 'Shorter please'), planner(5, { tool_calls: [write({ ArtifactMetadata: review, Content: FIRST, Path: plan })] }), answer(6), planner(7, { content: 'Please review it again.' })]);
  assert.ok(now.startsWith(again));
  assert.equal(fs.statSync(record).size, size);
  assert.equal((await transcripts.plan({ sessionId: ID, stepId: now })).waits, true, 'its place in the record is still right');
});

test('of two go-aheads for one plan, from the desktop and the phone, one is sent', async () => {
  const { planWaits } = require('../../src/main/providers/gemini-plan-open.js');
  const stepId = waits(planned);
  const sent = [];
  await approvePlan({ stepId, send: async (text, more) => { sent.push([text, more]); return { ok: true }; } });
  assert.deepEqual(sent, [[APPROVED, { planStep: stepId }]], 'the message says which plan it is for');
  assert.equal(await planWaits(record, stepId), true);
  fs.appendFileSync(record, `${JSON.stringify(user(4, APPROVED))}\n`);
  assert.equal(await planWaits(record, stepId), false);
  assert.equal(await planWaits(record, 'gemini-1'), false, 'a step nobody can find');
  fs.writeFileSync(record, '');
  assert.equal(await planWaits(record, stepId), false, 'a record that is gone');
});
