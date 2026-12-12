'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sessionModelOptions, sessionEffortOptions } = require('../src/renderer/session-model-options.cjs');
const { newSessionOptions } = require('../src/main/providers/capabilities.js');

test('fresh launch labels the renderer default while keeping other pinned versions collapsed', () => {
  const providerOptions = newSessionOptions({ profiles: [], providers: {} }, { env: {}, homedir: () => '/harbor-test-no-home' }).providers.claude;
  const rows = sessionModelOptions({ provider: 'claude', providerOptions, model: 'claude-opus-4-8', showVersions: false });
  assert.equal(rows.find(row => row.value === 'claude-opus-4-8').label, 'Opus 4.8');
  assert.equal(rows.filter(row => row.value === 'claude-opus-4-8').length, 1);
  assert.equal(rows.some(row => row.value === 'claude-opus-4-7'), false);
});

test('model switch constrains both displayed and submitted effort to that model', () => {
  const providerOptions = { efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultEffort: 'medium', effortsByModel: { older: ['low', 'medium', 'high', 'xhigh'] } };
  assert.equal(sessionEffortOptions({ providerOptions, model: 'astra', effort: 'ultra' }).effort, 'ultra');
  const older = sessionEffortOptions({ providerOptions, model: 'older', effort: 'ultra' });
  assert.deepEqual(older.levels, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(older.effort, 'medium');
  assert.equal(sessionEffortOptions({ providerOptions, model: 'older', effort: 'high' }).effort, 'high');
});

test('Claude account-default effort remains default at submission', () => {
  const providerOptions = { efforts: ['default', 'low', 'medium', 'high', 'xhigh', 'max'] };
  assert.equal(sessionEffortOptions({ providerOptions, model: 'opus', effort: 'default' }).effort, 'default');
});

test('session reconfiguration uses its discovered pinned and cached labels', () => {
  const caps = { models: { versions: [{ id: 'pinned-model', label: 'Pinned model' }], cached: [{ id: 'private-model', label: 'Private model' }] } };
  for (const [model, label] of [['pinned-model', 'Pinned model'], ['private-model', 'Private model']]) {
    assert.equal(sessionModelOptions({ provider: 'claude', caps, model })[0].label, label);
  }
});

test('unknown models remain selectable and expanded versions never duplicate the current model', () => {
  assert.equal(sessionModelOptions({ provider: 'codex', model: 'future-id' })[0].value, 'future-id');
  const rows = sessionModelOptions({ provider:'claude', model:'pinned', showVersions:true,
    providerOptions:{models:[{value:'pinned', label:'Known'}], modelVersions:[{id:'pinned', label:'Pinned'}, {id:'other', label:'Other'}]} });
  assert.deepEqual(rows.map(row => row.value), ['pinned', 'other']);
});

test('a Codex plan only offers its own catalog and default effort for each model', async t => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'harbor-plan-models-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const profiles = [];
  for (const [id, slug, efforts] of [['one', 'gpt-6.3-astra', ['low','medium','high','xhigh','max','ultra','persistent']], ['two', 'older', ['low','high']]]) {
    const configHome = path.join(root, id);
    await fs.mkdir(configHome);
    await fs.writeFile(path.join(configHome, 'models_cache.json'), JSON.stringify({ models: [{slug, visibility:'list', supported_reasoning_levels:efforts, default_reasoning_level:efforts[1]}] }));
    profiles.push({id, provider:'codex', configHome});
  }
  const options = newSessionOptions({profiles, providers:{gemini:{enabled:false}}});
  const { optionsForPlan } = require('../src/renderer/session-model-options.cjs');
  const first = optionsForPlan(options, 'codex', 'one');
  const second = optionsForPlan(options, 'codex', 'two');
  assert.equal(first.effortsByModel['gpt-6.3-astra'].length, 7);
  assert.deepEqual(second.models.map(m => m.value), ['default','older']);
  assert.equal(sessionEffortOptions({providerOptions:second, model:'older', effort:'persistent'}).effort, 'high');
});
