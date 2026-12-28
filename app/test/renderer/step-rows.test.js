'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stepLead, stepState, summarizeSteps, stepTally, groupSteps, foldText, keepsSteps, SHOWN_LINES } = require('../../src/renderer/stage/step-rows.cjs');

const step = (verb, status, extra = {}) => ({ kind: 'action', key: `${verb}${status}`, verb, status, ...extra });

test('a step reads in the tense of what happened to it', () => {
  assert.equal(stepLead(step('Ran', 'run')), 'Running');
  assert.equal(stepLead(step('Ran', 'ok')), 'Ran');
  assert.equal(stepLead(step('Ran', 'err')), 'Failed to run');
  assert.equal(stepLead(step('Edited', 'err', { refused: true })), 'Did not edit');
  assert.equal(stepLead(step('Globbed', 'ok')), 'Looked for');
  assert.equal(stepLead(step('Ran', 'run', { said: 'Built it', saying: 'Building it' })), 'Building it');
  assert.equal(stepLead(step('Survey tool list_surveys', 'err')), 'Survey tool list_surveys');
  assert.deepEqual(['run', 'ok', 'err', 'inherited'].map((status) => stepState(step('Ran', status))), ['run', 'ok', 'err', 'ok']);
  assert.equal(stepState(step('Ran', 'err', { refused: true })), 'skip');
});

test('a folded run counts what failed and what never ran apart', () => {
  const run = [step('Ran', 'ok'), step('Ran', 'err'), step('Ran', 'err', { refused: true }), step('Read', 'ok', { chip: 'a.js' })];
  assert.deepEqual(stepTally(run), { failed: 1, skipped: 1 });
  assert.equal(summarizeSteps(run), 'Ran 3 commands, read 1 file, a.js');
  assert.equal(summarizeSteps([step('Read', 'ok'), step('Edited', 'ok')]), 'Edited 1 file, read 1 file');
});

test('steps between messages form one run, and a lone step stays itself', () => {
  const say = { kind: 'assistant', key: 'a' };
  const items = groupSteps([step('Ran', 'ok'), say, step('Read', 'ok'), step('Ran', 'ok'), say]);
  assert.deepEqual(items.map((item) => item.type), ['block', 'block', 'action-group', 'block']);
  assert.equal(items[2].groupKey, 'Readok');
});

test('a long output shows its start, or its end when the step failed', () => {
  const text = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');
  const start = foldText(text);
  assert.deepEqual([start.folded, start.lines, start.shown.split('\n').length, start.shown.startsWith('line 1\n')], [true, 200, SHOWN_LINES, true]);
  assert.ok(foldText(text, true).shown.endsWith('line 200'));
  assert.deepEqual(foldText('one\ntwo'), { shown: 'one\ntwo', lines: 2, folded: false });
  assert.ok(foldText('x'.repeat(9000)).shown.length < 3000);
});

test('rows open only where the store keeps each step', () => {
  assert.deepEqual([undefined, 'claude', 'codex', 'gemini', 'cursor'].map(keepsSteps), [true, true, true, false, false]);
});

test('a folded command or file step has an object, tool pictures follow their own call', () => {
  const { runLine, withPictures } = require('../../src/renderer/stage/step-rows.cjs');
  const first = step('Ran', 'ok', { toolId: 'one', chip: 'example' });
  assert.equal(runLine([first]), 'Ran a command');
  assert.equal(runLine([step('Edited', 'ok')]), 'Edited a file');
  const picture = { kind: 'assistant', pictureOf: 'one', images: [{ id: 'pic' }] };
  const rows = withPictures([first, step('Read', 'ok'), picture]);
  assert.equal(rows[0].images[0].id, 'pic');
  assert.equal(rows.length, 2);
  assert.equal(withPictures([picture])[0].kind, 'action');
});

test('only a changed fold invalidates memoized rows', () => {
  const { sameGroup } = require('../../src/renderer/stage/step-rows.cjs');
  const row = { kind: 'progress', text: 'Reading' };
  const first = { groupKey: 'a', blocks: [row], expanded: false };
  assert(sameGroup(first, { ...first, blocks: [row] }));
  assert(!sameGroup(first, { ...first, blocks: [row, { kind: 'progress', text: 'Checking' }] }));
  assert(!sameGroup(first, { ...first, expanded: true }));
});

test('summaries distinguish tool lookup from actual actions and put unfamiliar names in the tooltip', () => {
  const { runLine, toolTip, rememberStep, foldedRun } = require('../../src/renderer/stage/step-rows.cjs');
  const { actionForToolUse } = require('../../src/main/providers/transcript.js');
  const action = (name, input = {}) => ({ kind: 'action', status: 'ok', ...actionForToolUse({ name, input }) });
  const commands = Array.from({ length: 4 }, () => action('Bash', { command: 'check' }));
  const lookup = action('ToolSearch', { query: 'select:TaskStop,SendMessage' });
  const stopped = action('TaskStop');
  const sent = action('SendMessage');
  const viewed = action('view_image', { path: 'sample.png' });
  const unknown = action('extra_tool', { path: 'hidden' });
  assert.equal(runLine([...commands, lookup]), 'Ran 4 commands, looked up tools');
  assert.equal(runLine([...commands, stopped, sent]), 'Ran 4 commands, stopped a task, sent a message');
  assert.equal(runLine([action('Edit', { file_path: 'sample.css' }), viewed]), 'Edited 1 file, looked at a picture');
  assert.equal(runLine([unknown]), 'Used 1 other tool');
  assert.equal(toolTip([unknown]), 'extra_tool');
  const lost = {};
  for (const row of [stopped, sent, viewed, unknown]) rememberStep(lost, row);
  const fold = foldedRun({ first: 1, lost }, []);
  assert.equal(fold.summary, 'Stopped a task, sent a message, looked at a picture, used 1 other tool');
  assert.equal(fold.tools, 'extra_tool');
});
