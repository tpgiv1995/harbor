'use strict';

// What one plan has that the others do not, read from the files Claude Code keeps in that plan's own folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const { realTmpDir } = require('../support/real-tmpdir.js');
const planModels = require('../../src/main/providers/plan-models.js');
const { newSessionOptions, createCapabilitiesProvider } = require('../../src/main/providers/capabilities.js');
const { sessionModelOptions, optionsForPlan } = require('../../src/renderer/session-model-options.cjs');
const { resolveNewSessionDefaults } = require('../../src/renderer/new-session-defaults.cjs');
const { currentModel, pendingSwitch } = require('../../src/renderer/session-config-mode.cjs');
const { TranscriptParser } = require('../../src/main/providers/transcript.js');

const ORG = '11111111-2222-4333-8444-555555555555';
const BADGE = 'CVP: Defense Access';
const DEPS = { env: {}, homedir: () => '/harbor-test-no-home' };

async function home(root, name, { models, badges, org = ORG, at } = {}) {
  const dir = path.join(root, name, 'cache', 'model-catalog');
  await fs.mkdir(dir, { recursive: true });
  const write = async (file, rows) => {
    await fs.writeFile(path.join(dir, file), JSON.stringify({ version: 2, catalog: { surface: 'cc', config: { id: 'cc', models: rows } } }));
    if (at) await fs.utimes(path.join(dir, file), at, at);
  };
  if (models) await write(`${org}-abc123-cc.json`, models.map((id) => (typeof id === 'string' ? { id } : id)));
  if (badges) await write(`${org}-abc123-cc.badges.json`, badges.map((id) => ({ id, section: 'main', program_badge: { message: BADGE, variant: 'neutral' } })));
  return path.join(root, name);
}

async function world(t) {
  const root = await fs.mkdtemp(path.join(realTmpDir(), 'harbor-plan-models-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const verified = await home(root, 'verified', {
    models: ['claude-opus-5-6', 'claude-fable-5-2', 'claude-mythos-5-1', 'claude-mythos-5-2'],
    badges: ['claude-opus-5-6', 'claude-opus-5-5', 'claude-mythos-5-2', 'claude-mythos-5-1'],
  });
  const plain = await home(root, 'plain', { models: ['claude-opus-5-6', 'claude-fable-5-2'] });
  const profiles = [
    { id: 'plain', label: 'Plain', letter: 'P', provider: 'claude', configHome: plain, isDefault: true },
    { id: 'studio', label: 'Studio', letter: 'S', provider: 'claude', configHome: verified },
  ];
  await planModels.refresh(profiles);
  t.after(() => planModels.refresh([]));
  return { root, verified, plain, profiles, options: newSessionOptions({ profiles }, DEPS) };
}

test('a plan\'s own list names its verified-only models, newest first, and its badge', async (t) => {
  const { verified, plain, root } = await world(t);
  const read = await planModels.read(verified);
  assert.deepEqual(read.mythos, ['claude-mythos-5-2', 'claude-mythos-5-1']);
  assert.equal(read.access, BADGE);
  assert.equal(read.badges['claude-opus-5-6'], BADGE);
  assert.equal(read.badges['claude-fable-5-2'], undefined, 'Fable is not in the program');
  const without = await planModels.read(plain);
  assert.deepEqual([without.known, without.mythos, without.access], [true, [], null]);
  const none = await planModels.read(path.join(root, 'absent'));
  assert.deepEqual([none.known, none.mythos, none.access], [false, [], null]);
});

test('a disabled row, a strange id and an unreadable file offer nothing', async (t) => {
  const { root } = await world(t);
  const odd = await home(root, 'odd', { models: ['claude-opus-5-6', { id: 'claude-mythos-5-2', disabled: true }, 'claude-mythos-preview', 'claude-mythos-5-2; rm'] });
  assert.deepEqual((await planModels.read(odd)).mythos, []);
  await fs.writeFile(path.join(odd, 'cache', 'model-catalog', `${ORG}-abc123-cc.json`), '{ half');
  assert.equal((await planModels.read(odd)).known, false);
});

test('a folder that changed account follows the newest list, never the badge of the old one', async (t) => {
  const { root } = await world(t);
  await home(root, 'moved', { models: ['claude-mythos-5-2'], badges: ['claude-mythos-5-2'], at: new Date(Date.now() - 86400e3) });
  const moved = await home(root, 'moved', { models: ['claude-opus-5-6'], org: '99999999-2222-4333-8444-555555555555' });
  const read = await planModels.read(moved);
  assert.deepEqual([read.mythos, read.access], [[], null]);
});

test('the new-session menu offers Mythos on the plan that has it, with the badge, and nowhere else', async (t) => {
  const { options } = await world(t);
  const rows = (account, showVersions) => sessionModelOptions({
    provider: 'claude', providerOptions: optionsForPlan(options, 'claude', account), model: 'default', showVersions,
  });
  const mythos = (list) => list.filter((row) => /mythos/.test(row.value)).map((row) => `${row.value}|${row.label}|${row.hint}`);
  assert.deepEqual(mythos(rows('studio')), [`claude-mythos-5-2|Mythos 5.2|${BADGE}`]);
  assert.deepEqual(mythos(rows('studio', true)).map((row) => row.split('|')[0]), ['claude-mythos-5-2', 'claude-mythos-5-1']);
  assert.deepEqual(mythos(rows('plain', true)), []);
  const hint = (label) => rows('studio').find((row) => row.label.startsWith(label)).hint;
  assert.equal(hint('Opus'), BADGE);
  assert.equal(hint('Fable'), undefined);
  assert.deepEqual(options.profiles.map((plan) => plan.access), [undefined, BADGE]);
});

test('a running session is offered what ITS plan has, whatever plan the form points at', async (t) => {
  const { options, verified, plain } = await world(t);
  const caps = createCapabilitiesProvider({ accounts: { resolveSession: async (id) => ({ account: id, home: id === 'studio' ? verified : plain, meta: {} }) } });
  const offered = async (session, account) => sessionModelOptions({
    provider: 'claude', providerOptions: optionsForPlan(options, 'claude', account), caps: await caps.get(session), model: 'opus', showVersions: true, liveSwitch: true,
  }).filter((row) => /mythos/.test(row.value)).map((row) => row.value);
  assert.deepEqual(await offered('studio', 'plain'), ['claude-mythos-5-2', 'claude-mythos-5-1']);
  assert.deepEqual(await offered('plain', 'studio'), []);
  // The marks are the session's plan's too, so Mythos is not taken for the only covered model.
  const marked = async (session, account) => sessionModelOptions({
    provider: 'claude', providerOptions: optionsForPlan(options, 'claude', account), caps: await caps.get(session), model: 'opus', liveSwitch: true,
  }).filter((row) => row.hint === BADGE).map((row) => row.label.split(' ')[0]);
  assert.deepEqual(await marked('studio', 'plain'), ['Opus', 'Mythos']);
  assert.deepEqual(await marked('plain', 'studio'), []);
});

test('a saved Mythos default does not travel to a plan without it', async (t) => {
  const { options } = await world(t);
  const stored = { provider: 'claude', account: 'studio', model: 'claude-mythos-5-2', effort: 'high' };
  assert.equal(resolveNewSessionDefaults({ stored, options }).model, 'claude-mythos-5-2');
  const other = resolveNewSessionDefaults({ request: { account: 'plain', provider: 'claude' }, stored, options });
  assert.equal(other.account, 'plain');
  assert.ok(other.model);
  assert.doesNotMatch(other.model, /mythos/);
});

test('a resume on a plan without Mythos falls to that plan\'s default; an unknown list changes nothing', async (t) => {
  const { verified, plain, root } = await world(t);
  assert.equal(await planModels.modelForPlan(verified, 'claude-mythos-5-2'), 'claude-mythos-5-2');
  assert.equal(await planModels.modelForPlan(plain, 'claude-mythos-5-2'), null);
  assert.equal(await planModels.modelForPlan(plain, 'claude-opus-4-8'), 'claude-opus-4-8');
  assert.equal(await planModels.modelForPlan(path.join(root, 'absent'), 'claude-mythos-5-2'), 'claude-mythos-5-2');
});

test('a session on Mythos reads as Mythos in the settings window, not as Fable', () => {
  const header = { model: { id: 'claude-mythos-5-2', name: 'Mythos 5.2', tone: 'fable' } };
  assert.equal(currentModel(header), 'claude-mythos-5-2');
  assert.equal(pendingSwitch({ provider: 'claude', header, model: 'claude-mythos-5-2', effort: null }).model, null);
  assert.equal(pendingSwitch({ provider: 'claude', header, model: 'fable', effort: null }).model, 'fable');
});

const refusal = (more) => ({
  type: 'system', subtype: 'model_refusal_no_fallback', content: '', level: 'warning', timestamp: '2026-12-29T08:13:01.127Z',
  originalModel: 'claude-opus-5-6', apiRefusalCategory: 'cyber', apiRefusalExplanation: 'Cyber safeguards flagged this message.', ...more,
});
const notes = (...records) => {
  const parser = new TranscriptParser();
  for (const record of records) parser.applyLine(record);
  return parser.blocks.filter((block) => block.kind === 'note').map((block) => block.text);
};

test('a message stopped by the cyber safeguards names the plan with access', async (t) => {
  await world(t);
  const [hint] = notes(refusal());
  assert.match(hint, /Studio/);
  assert.match(hint, /CVP: Defense Access/);
  assert.match(hint, /own organization/);
  const switched = notes(refusal({
    subtype: 'model_refusal_fallback', content: 'Opus 5.6\'s safeguards flagged this message. Switched to Opus 4.8.',
    apiRefusalCyberVerification: { type: 'inactive' },
  }));
  assert.equal(switched.length, 2, 'Claude\'s own words stay, the plan follows them');
  assert.match(switched[0], /Switched to Opus 4\.8/);
});

test('no plan is named where it would not help', async (t) => {
  await world(t);
  assert.deepEqual(notes(refusal({ apiRefusalCategory: 'reasoning_extraction' })), []);
  assert.deepEqual(notes(refusal({ apiRefusalExplanation: 'Claude\'s cryptanalysis classifiers flagged this message.' })), []);
  assert.deepEqual(notes(refusal({ apiRefusalCyberVerification: { type: 'active', tier: 'defense' } })), [], 'this plan has it already');
  await planModels.refresh([]);
  assert.deepEqual(notes(refusal()), [], 'nobody here has it');
});
