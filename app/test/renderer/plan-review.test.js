'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { planSteps, notesMessage, noteCount } = require('../../src/renderer/stage/plan-review.cjs');

const PLAN = `# Send only what changed

The rail asks for everything twice a second.

1. **Compare** the new list with the last one
   Keep the last one in \`rail-bridge.js\`.
2. Send only the rows that differ
   - added
   - removed
3. Measure with twelve windows

## Not in this plan
The phone.
`;

test('numbered items are the steps, with their own detail, and what surrounds them stays out', () => {
  const plan = planSteps(PLAN);
  assert.equal(plan.title, 'Send only what changed');
  assert.equal(plan.before, 'The rail asks for everything twice a second.');
  assert.deepEqual(plan.steps.map((s) => [s.n, s.title]), [[1, '**Compare** the new list with the last one'], [2, 'Send only the rows that differ'], [3, 'Measure with twelve windows']]);
  assert.equal(plan.steps[0].detail, 'Keep the last one in `rail-bridge.js`.');
  assert.equal(plan.steps[1].detail, '- added\n- removed');
  assert.equal(plan.steps[2].detail, '');
  assert.equal(plan.after, '## Not in this plan\nThe phone.');
});

test('without numbers the headings are the steps; without those the whole plan is one', () => {
  assert.deepEqual(planSteps('# Title\n\n## First\ndo a\n\n## Second\ndo b').steps.map((s) => [s.n, s.title, s.detail]), [[1, 'First', 'do a'], [2, 'Second', 'do b']]);
  const one = planSteps('Just change the colour.\nThen look at it.');
  assert.deepEqual(one.steps, [{ n: 1, title: '', detail: 'Just change the colour.\nThen look at it.' }]);
  assert.deepEqual(planSteps('').steps, []);
  assert.deepEqual(planSteps(null).steps, []);
});

test('a year, a nested list and a numbered line inside code are not steps', () => {
  const plan = planSteps('1. Read the 2024 file\n2024. is not a step\n      1. nested\n```\n2. in code\n```\n2. Write the answer');
  assert.deepEqual(plan.steps.map((s) => s.title), ['Read the 2024 file', 'Write the answer']);
  assert.match(plan.steps[0].detail, /2\. in code/);
});

test('a plan drawn by the terminal, with windows line ends, reads the same', () => {
  assert.equal(planSteps(' 1. One\r\n 2. Two\r\n').steps.length, 2);
});

test('the message names each step by number and words, in order, and says to keep the rest', () => {
  const plan = planSteps(PLAN);
  const notes = { 3: 'Use sixteen', 1: '  Compare by id  ', 2: '   ' };
  assert.equal(noteCount(notes), 2);
  assert.equal(notesMessage(plan, notes), 'Change the plan before you start:\n\nStep 1 (Compare the new list with the last one): Compare by id\nStep 3 (Measure with twelve windows): Use sixteen\n\nKeep the other steps as they are.');
  assert.equal(notesMessage(plan, {}), '');
});

test('a remark on a plan of one step is sent as it was typed, and a long step is named in short', () => {
  assert.equal(notesMessage(planSteps('Change the colour.'), { 1: 'Blue' }), 'Blue');
  const long = `1. ${'a long step about the same thing '.repeat(6)}\n2. two`;
  assert.match(notesMessage(planSteps(long), { 1: 'no' }), /^Change[^]*Step 1 \([a-z ]{40,70}\.\.\.\): no$/m);
});

test('both recorded CLI exit screens offer no route to attach notes', () => {
  const { exitReview, pendingPlan } = require('../../src/renderer/stage/plan-review.cjs');
  const { parseMenu } = require('../../src/main/menu-parse.js');
  for (const version of ['321', '346']) {
    const text = require('node:fs').readFileSync(require('node:path').join(__dirname, '../fixtures/cli-2.1.346/exit-plan-2.1.' + version + '.txt'), 'utf8');
    const menu = parseMenu(text) || { screen: text.split('\n') };
    assert(exitReview(menu, 'claude'));
    assert(!menu.acceptsText && !menu.notesKey);
    assert(!exitReview(menu, 'codex'));
  }
  assert(!exitReview({ question: 'Exit plan mode?' }, 'claude'));
  assert.equal(pendingPlan([{ verb: 'Proposed plan', status: 'run', toolId: 'p' }]), 'p');
});
