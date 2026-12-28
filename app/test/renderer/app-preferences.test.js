'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { appPreferences, applyPreferences, rememberedTheme, rememberTheme } = require('../../src/renderer/app-preferences.cjs');
const { resumeCommandForProfile } = require('../../src/renderer/profiles.cjs');

test('the theme is a root attribute set only for a non-default theme', () => {
  const root = { dataset: {} };
  applyPreferences({ theme: 'reading' }, root);
  assert.equal(root.dataset.harborTheme, 'reading');
  assert.equal(appPreferences().theme, 'reading');
  applyPreferences({ theme: 'unknown' }, root);
  assert.equal(root.dataset.harborTheme, undefined);
  applyPreferences(undefined, root);
  assert.equal(appPreferences().claudeAutoMode, false);
});

test('the copy-paste resume command carries the same Claude permission flags a launch does', () => {
  const profiles = [{ id: 'personal', isDefault: true, configHome: '/h/.claude' }];
  assert.equal(resumeCommandForProfile(profiles[0], profiles, 'abc'), 'claude --dangerously-skip-permissions --resume abc');
  assert.equal(
    resumeCommandForProfile(profiles[0], profiles, 'abc', { claudeAutoMode: true }),
    'claude --permission-mode auto --allow-dangerously-skip-permissions --resume abc',
  );
  // The mode a session was left in, as main read it from the transcript.
  assert.equal(
    resumeCommandForProfile(profiles[0], profiles, 'abc', { resumeKeepsMode: true }, ['--permission-mode', 'plan', '--allow-dangerously-skip-permissions']),
    'claude --permission-mode plan --allow-dangerously-skip-permissions --resume abc',
  );
  assert.equal(resumeCommandForProfile(profiles[0], profiles, 'abc', { resumeKeepsMode: true }, null), 'claude --dangerously-skip-permissions --resume abc', 'left in bypass, or no mode recorded');
});

test('a browser storage that throws when it is looked at costs the remembered theme, never the start', () => {
  const blocked = () => { throw new Error('SecurityError'); };
  assert.equal(rememberedTheme(blocked), null);
  assert.doesNotThrow(() => rememberTheme('reading', blocked));
  const kept = new Map();
  const store = () => ({ getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) });
  rememberTheme('reading', store);
  assert.equal(rememberedTheme(store), 'reading');
});

test('F8 cycles two hiding modes, only the selected work is shown on the first press', () => {
  const sharing = require('../../src/shared/sharing.cjs');
  const root = { dataset: {} };
  let mode = 'off';
  for (const [expected, selected, other] of [['others', false, true], ['all', true, true], ['off', false, false]]) {
    mode = sharing.nextMode(mode);
    assert.equal(mode, expected);
    applyPreferences({ hideContents: mode }, root);
    assert.equal(root.dataset.hide || 'off', mode);
    assert.equal(sharing.hidden(mode, true), selected);
    assert.equal(sharing.hidden(mode, false), other);
    assert.equal(Boolean(sharing.banner(mode)), mode !== 'off');
  }
  const text = sharing.facts({ title: 'Private', project: 'Private', prompt: 'Private', number: 2, waiting: true, letter: 'T' });
  assert.equal(text, 'Window 2 · Needs you · T');
  const calls = [];
  const targets = ['main', 'board'].map((name) => ({ isDestroyed: () => false, setContentProtection: (value) => calls.push([name, value]) }));
  targets.push({ isDestroyed: () => true });
  for (const on of [true, false]) sharing.protect(targets, on);
  assert.deepEqual(calls, [['main', true], ['board', true], ['main', false], ['board', false]]);
});

test('startup and saved changes cannot reveal a window during rapid F8 presses or a failed save', async () => {
  const { preferenceWriter } = require('../../src/renderer/app-preferences.cjs');
  applyPreferences({ hideContents: 'all' });
  const modes = [];
  const writer = preferenceWriter(async (preferences) => {
    modes.push(preferences.hideContents);
    if (preferences.hideContents === 'off') throw Error('failed');
    writer.receive(preferences);
    return { ok: true, preferences };
  });
  writer.receive({ hideContents: 'off' }, true);
  const first = writer.update({ hideContents: 'others' });
  assert.equal(appPreferences().hideContents, 'others');
  const second = writer.update({ hideContents: 'all' });
  assert.equal(appPreferences().hideContents, 'all');
  await first;
  assert.equal(appPreferences().hideContents, 'all');
  await second;
  const third = writer.update({ hideContents: 'off' });
  assert.equal(writer.requested().hideContents, 'off');
  assert.equal(appPreferences().hideContents, 'all');
  assert.equal((await third).ok, false);
  writer.receive({ hideContents: 'off' }, true);
  assert.equal(appPreferences().hideContents, 'all');
  assert.deepEqual(modes, ['others','all','off']);
  writer.receive({ hideContents: 'off' });
  assert.equal(appPreferences().hideContents, 'off');
});

test('a first start shows the app, later starts use the last known hide mode even if the config read fails', () => {
  const { rememberedMode, rememberMode } = require('../../src/renderer/app-preferences.cjs');
  const saved = new Map();
  const store = () => ({ getItem: (k) => saved.get(k), setItem: (k, v) => saved.set(k, v) });
  assert.equal(rememberedMode(store), 'off');
  for (const mode of ['others', 'all', 'off']) {
    rememberMode(mode, store);
    assert.equal(rememberedMode(store), mode);
  }
  assert.equal(rememberedMode(() => { throw Error('missing'); }), 'off');
});

test('a second window can finish saving before the first gets its reply', async () => {
  const { preferenceWriter } = require('../../src/renderer/app-preferences.cjs');
  const writer = preferenceWriter(async (preferences) => {
    writer.receive(preferences);
    writer.receive({ ...preferences, hideContents: 'all' });
    return { ok: true, preferences };
  });
  await writer.update({ hideContents: 'off' });
  assert.equal(appPreferences().hideContents, 'all');
});
