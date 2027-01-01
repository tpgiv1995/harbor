'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const model = require('../../src/renderer/setup/wizard-model.cjs');
const { validateConfig } = require('../../src/main/config/schema.js');
const { deriveDefaults } = require('../../src/main/config/defaults.js');

// A synthetic machine. Detection is injected everywhere, so the model can be
// walked end to end without touching the real one.
function detectedLinux(overrides = {}) {
  return {
    os: 'linux',
    osLabel: 'Linux',
    homedir: '/home/tester',
    shell: '/bin/bash',
    symlinkStyle: 'symlink',
    providers: {
      claude: { found: true, path: '/home/tester/.local/bin/claude' },
      codex: { found: false, path: null, home: null },
      cursor: { found: false, path: null, home: null },
    },
    claudeHomes: [
      { id: 'personal', path: '/home/tester/.claude', exists: true, authed: true, email: 'a@example.com' },
    ],
    orchestration: { launcher: '', found: false },
    ...overrides,
  };
}

// The runtime deriveDefaults needs, kept hermetic: no real HOME, no real PATH,
// no real provider paths. A test that reads the real machine is a test that passes or
// fails by whose machine it runs on.
function runtime() {
  return {
    env: { PATH: '', SHELL: '/bin/bash' },
    homedir: '/home/tester',
    platform: 'linux',
    findBinary: (name) => name,
  };
}

test('initialState seeds one profile per detected home and nothing else', () => {
  const state = model.initialState(detectedLinux());
  assert.equal(state.claude.profiles.length, 1);
  assert.equal(state.claude.profiles[0].configHome, '/home/tester/.claude');
  assert.equal(state.claude.profiles[0].email, 'a@example.com');
  assert.equal(state.claude.profiles[0].isDefault, true);
  // Nothing is enabled that was not found: an install with no codex must not
  // open on a toggle promising one.
  assert.equal(state.codex.enabled, false);
  assert.equal(state.cursor.enabled, false);
  // Sharing config rewrites files inside config homes, so it is off unless asked.
  assert.equal(state.symlinks.enabled, false);
});

test('a machine where detection found nothing still produces a usable state', () => {
  const state = model.initialState({});
  assert.equal(state.claude.profiles.length, 0);
  assert.equal(state.platform.os, null);
  // And it advances, because the included session daemon requires no setup, so
  // a machine with nothing detected is an
  // ordinary first run rather than a blocked one. The floor that does exist is
  // one account overall, and it is enforced on the providers step where the
  // total is actually known.
  assert.equal(model.canAdvance('platform', state), true);
  assert.equal(model.canAdvance('providers', state), false, 'zero accounts anywhere is still refused');
});

test('seeded identity is P/T/S by index and derived past the seeds', () => {
  let state = model.initialState({});
  for (const home of ['/h/.claude', '/h/.claude-team', '/h/.claude-plan3', '/h/.claude-fourth']) {
    state = model.addProfile(state, { path: home, label: 'Fourth plan' });
  }
  assert.deepEqual(state.claude.profiles.map((profile) => profile.letter), ['P', 'T', 'S', 'F']);
  // The fourth is not a seed reused; it derives from its own label.
  assert.notEqual(state.claude.profiles[3].color, state.claude.profiles[0].color);
});

// -- step 1 ------------------------------------------------------------------

test('platform: the included session daemon needs no configuration', () => {
  const state = model.initialState(detectedLinux());
  assert.equal(model.canAdvance('platform', state), true);
  assert.deepEqual(model.stepValidation('platform', state).errors, []);
});

// -- step 2 ------------------------------------------------------------------

test('claude: zero plans is valid, but a half-filled plan is not', () => {
  const empty = model.initialState({});
  assert.equal(model.canAdvance('claude', empty), true, 'zero Claude plans is a supported path');

  const added = model.addProfile(empty, {});
  assert.equal(model.canAdvance('claude', added), false, 'a plan with no config home cannot advance');
  assert.match(model.stepValidation('claude', added).errors[0].message, /config home/i);
});

test('claude: duplicate homes, duplicate ids and bad identity each block Next', () => {
  let state = model.initialState({});
  state = model.addProfile(state, { path: '/h/.claude' });
  state = model.addProfile(state, { path: '/h/.claude-team' });
  assert.equal(model.canAdvance('claude', state), true);

  const sameHome = model.updateProfile(state, 1, { configHome: '/h/.claude' });
  assert.equal(model.canAdvance('claude', sameHome), false);
  assert.match(model.stepValidation('claude', sameHome).errors[0].message, /cannot share one config home/);

  const sameId = model.updateProfile(state, 1, { id: state.claude.profiles[0].id });
  assert.equal(model.canAdvance('claude', sameId), false);

  const badLetter = model.updateProfile(state, 0, { letter: 'PT' });
  assert.equal(model.canAdvance('claude', badLetter), false);

  const badColor = model.updateProfile(state, 0, { color: 'blue' });
  assert.equal(model.canAdvance('claude', badColor), false);

  const badId = model.updateProfile(state, 0, { id: 'Not Valid' });
  assert.equal(model.canAdvance('claude', badId), false);
});

test('claude: exactly one default, enforced by the transition not by hope', () => {
  let state = model.initialState({});
  state = model.addProfile(state, { path: '/h/.claude' });
  state = model.addProfile(state, { path: '/h/.claude-team' });
  state = model.updateProfile(state, 1, { isDefault: true });
  assert.deepEqual(state.claude.profiles.map((profile) => profile.isDefault), [false, true]);

  // Removing the default promotes another rather than leaving none.
  const removed = model.removeProfile(state, 1);
  assert.equal(removed.claude.profiles.filter((profile) => profile.isDefault).length, 1);
});

// -- step 3 ------------------------------------------------------------------

test('providers: the zero-account floor is the one thing setup will not allow', () => {
  const state = model.initialState({});
  assert.equal(model.accountCount(state), 0);
  assert.equal(model.canAdvance('providers', state), false);
  assert.match(model.stepValidation('providers', state).errors[0].message, /at least one account/);

  const withCodex = { ...state, codex: { ...state.codex, enabled: true, bin: 'codex', accounts: [model.seedCodexAccount({}, 0)] } };
  // Still blocked: the enabled account has no home yet.
  assert.equal(model.canAdvance('providers', withCodex), false);
  const homed = {
    ...withCodex,
    codex: { ...withCodex.codex, accounts: [{ ...withCodex.codex.accounts[0], configHome: '/h/.codex' }] },
  };
  assert.equal(model.canAdvance('providers', homed), true);
});

test('providers: two codex accounts cannot share one home', () => {
  const base = model.initialState({});
  const state = {
    ...base,
    codex: {
      enabled: true,
      bin: 'codex',
      accounts: [
        { ...model.seedCodexAccount({}, 0), configHome: '/h/.codex' },
        { ...model.seedCodexAccount({}, 1), configHome: '/h/.codex' },
      ],
    },
  };
  assert.equal(model.canAdvance('providers', state), false);
  assert.match(model.stepValidation('providers', state).errors[0].message, /cannot share one home/);
});

// No cap on Codex accounts (2026-10-15): the step stopped at two for no reason
// anything downstream needed, and an install can run one per ChatGPT plan.
test('providers: a third and fourth codex account are valid, with ids that never collide', () => {
  const detected = { homedir: '/h', providers: { codex: { found: true, home: '/h/.codex', email: 'one@example.com' } } };
  const first = model.seedCodexAccount(detected, 0);
  assert.equal(first.id, 'codex');
  assert.equal(first.configHome, '/h/.codex');
  assert.equal(first.email, 'one@example.com');
  // A later account starts on no home (pre-filling the detected one opened it
  // already invalid) and never inherits the detected home's email.
  const second = model.seedCodexAccount(detected, 1, [first]);
  assert.deepEqual({ id: second.id, configHome: second.configHome, email: second.email }, { id: 'codex-2', configHome: '', email: null });
  // Remove the middle one, then add: the new id must not collide with codex-3.
  const third = model.seedCodexAccount(detected, 2, [first, second]);
  const fourth = model.seedCodexAccount(detected, 2, [first, third]);
  assert.equal(third.id, 'codex-3');
  assert.equal(fourth.id, 'codex-4');
  const base = model.initialState({});
  const accounts = [first, second, third, fourth].map((account, index) => ({ ...account, configHome: `/h/.codex-${index}` }));
  const state = { ...base, codex: { enabled: true, bin: 'codex', accounts } };
  assert.equal(model.canAdvance('providers', state), true);
  const profiles = model.configFromWizard(state).profiles.filter((profile) => profile.provider === 'codex');
  assert.deepEqual(profiles.map((profile) => profile.id), ['codex', 'codex-2', 'codex-3', 'codex-4']);
  assert.equal(profiles[0].email, 'one@example.com');
});

// -- step 5 ------------------------------------------------------------------

test('symlinks: off is valid; on demands a source and a distinct target', () => {
  const state = model.initialState(detectedLinux());
  assert.equal(model.canAdvance('symlinks', state), true, 'off is a complete answer');

  const on = { ...state, symlinks: { ...state.symlinks, enabled: true, primary: '/h/.claude', targets: [] } };
  assert.equal(model.canAdvance('symlinks', on), false);

  const selfLink = { ...on, symlinks: { ...on.symlinks, targets: ['/h/.claude'] } };
  assert.equal(model.canAdvance('symlinks', selfLink), false);

  const good = { ...on, symlinks: { ...on.symlinks, targets: ['/h/.claude-team'] } };
  assert.equal(model.canAdvance('symlinks', good), true);
});

test('the sharing selection follows the homes, so it cannot link into a removed one', () => {
  // Caught by the driven wizard: targets are SEEDED from the homes that existed
  // when it opened, and step 2 can then remove or re-point one. Left alone, the
  // apply step would write links into a folder no longer in the config.
  let state = model.initialState({});
  state = model.addProfile(state, { path: '/h/.claude' });
  state = model.addProfile(state, { path: '/h/.claude-team' });
  state = {
    ...state,
    symlinks: { enabled: true, primary: '/h/.claude', targets: ['/h/.claude-team'], entries: [] },
  };
  assert.equal(model.canAdvance('symlinks', state), true);

  const removed = model.reconcileSymlinks(model.removeProfile(state, 1));
  assert.deepEqual(removed.symlinks.targets, [], 'the removed home is no longer a target');
  assert.equal(model.canAdvance('symlinks', removed), false, 'and sharing now honestly has nowhere to go');

  // Re-pointing the PRIMARY home is the same hazard from the other side.
  const repointed = model.reconcileSymlinks(model.updateProfile(state, 0, { configHome: '/h/.claude-moved' }));
  assert.equal(repointed.symlinks.primary, '/h/.claude-moved');
  assert.ok(!repointed.symlinks.targets.includes('/h/.claude'));
});

test('a detected provider binary pre-fills its conventional home, not an empty field', () => {
  // A machine with codex installed but never run has no ~/.codex yet. Opening
  // step 3 already blocked on a required empty field is friction with nothing
  // to learn from it; detection still reports the folder honestly as missing.
  const state = model.initialState({
    homedir: '/home/tester',
    providers: {
      claude: { found: false },
      codex: { found: true, path: '/usr/bin/codex', home: null },
      cursor: { found: true, path: '/usr/bin/cursor-agent', home: null },
    },
  });
  assert.equal(state.codex.enabled, true);
  assert.equal(state.codex.accounts[0].configHome, '/home/tester/.codex');
  assert.equal(state.cursor.configHome, '/home/tester/.cursor');
  assert.equal(model.canAdvance('providers', state), true, 'step 3 opens usable, not blocked');
});

test('symlinkPlan never offers a credential file, whatever the state says', () => {
  const state = model.initialState(detectedLinux());
  const plan = model.symlinkPlan({
    ...state,
    symlinks: {
      enabled: true,
      primary: '/h/.claude',
      targets: ['/h/.claude-team'],
      entries: ['CLAUDE.md', '.credentials.json', '.claude.json'],
    },
  });
  const names = plan.entries.map((entry) => entry.name);
  assert.ok(names.includes('CLAUDE.md'));
  assert.ok(!names.includes('.credentials.json'));
  assert.ok(!names.includes('.claude.json'));
});

// -- step 6 ------------------------------------------------------------------

test('orchestration defaults off on a fresh machine, and honours a re-run', () => {
  // The config SCHEMA defaults orchestration.enabled to true, so reading it
  // straight would open a fresh install with the Orch view on and no launcher
  // behind it. Caught by the driven wizard once Finish started merging onto the
  // config on disk.
  const schemaDefaults = deriveDefaults({}, runtime());
  assert.equal(schemaDefaults.orchestration.enabled, true, 'the schema really does default it on');

  const fresh = model.initialState(detectedLinux(), schemaDefaults);
  assert.equal(fresh.orchestration.enabled, false, 'no launcher on disk, so off');

  const withLauncher = model.initialState(
    detectedLinux({ orchestration: { launcher: '/h/bin/claude-go', found: true } }),
    schemaDefaults,
  );
  assert.equal(withLauncher.orchestration.enabled, true, 'a launcher that exists turns it on');

  // A completed install is the user's own decision and is honoured either way.
  const chosenOff = model.initialState(
    detectedLinux({ orchestration: { launcher: '/h/bin/claude-go', found: true } }),
    { ...schemaDefaults, setup: { completed: true }, orchestration: { ...schemaDefaults.orchestration, enabled: false } },
  );
  assert.equal(chosenOff.orchestration.enabled, false, 're-run honours a deliberate off');
});

test('orchestration: off is valid; on needs a launcher and real slash commands', () => {
  const state = model.initialState(detectedLinux());
  assert.equal(model.canAdvance('orchestration', state), true);

  const on = { ...state, orchestration: { ...state.orchestration, enabled: true, launcher: '' } };
  assert.equal(model.canAdvance('orchestration', on), false);

  const noSlash = {
    ...state,
    orchestration: { enabled: true, launcher: '/h/bin/claude-go', researchCommand: 'research', executionCommand: '/x' },
  };
  assert.equal(model.canAdvance('orchestration', noSlash), false);
  assert.match(model.stepValidation('orchestration', noSlash).errors[0].message, /starts with \//);
});

// -- step 7 ------------------------------------------------------------------

test('defaults: a provider that is not enabled cannot be the default', () => {
  const state = model.initialState(detectedLinux());
  const bad = { ...state, defaults: { ...state.defaults, provider: 'codex' } };
  assert.equal(model.canAdvance('defaults', bad), false);
  assert.match(model.stepValidation('defaults', bad).errors[0].message, /actually enabled/);
});

test('defaults follow the accounts: removing the last Claude plan re-points them', () => {
  // Without this the user had to walk to step 7 to discover it was broken.
  let state = model.initialState(detectedLinux());
  state = { ...state, codex: { ...state.codex, enabled: true, bin: 'codex', accounts: [{ ...model.seedCodexAccount({}, 0), configHome: '/h/.codex' }] } };
  assert.equal(state.defaults.provider, 'claude');
  const gone = model.removeProfile(state, 0);
  assert.equal(gone.defaults.provider, 'codex');
  assert.equal(model.canAdvance('defaults', gone), true);
});

test('cursor takes no effort level, so the step does not invent one', () => {
  const state = model.initialState({});
  const cursorOnly = model.reconcileDefaults({
    ...state,
    cursor: { enabled: true, bin: 'cursor-agent', configHome: '/h/.cursor' },
  });
  assert.equal(cursorOnly.defaults.provider, 'cursor');
  assert.equal(model.canAdvance('defaults', cursorOnly), true);
});

// -- finish ------------------------------------------------------------------

test('canFinish requires EVERY step, not just the last one', () => {
  let state = model.initialState(detectedLinux());
  assert.equal(model.canFinish(state), true);
  // Break an EARLIER step from the last screen: Finish must go away. Step 1 is
  // no longer a candidate for this, because nothing on it is required any more,
  // so the break has to be a value
  // that genuinely cannot be missing: a plan pointing at no config home.
  state = model.updateProfile(state, 0, { configHome: '' });
  assert.equal(model.canFinish(state), false);
  assert.deepEqual(model.blockingSteps(state), ['claude']);
});

test('MINIMUM PATH: one Claude account and nothing else writes a valid config', () => {
  const state = model.initialState(detectedLinux());
  assert.equal(model.canFinish(state), true);

  const config = model.configFromWizard(state, {});
  const derived = deriveDefaults(config, runtime());
  assert.doesNotThrow(() => validateConfig(derived));

  assert.equal(derived.setup.completed, true);
  assert.equal(derived.profiles.length, 1);
  assert.equal(derived.profiles[0].provider, 'claude');
  assert.equal(derived.profiles[0].isDefault, true);
  assert.equal(derived.providers.codex.enabled, false);
  assert.equal(derived.providers.cursor.enabled, false);
  assert.equal(derived.orchestration.enabled, false);
  assert.deepEqual(derived.workflows, [], 'no quick commands were picked, so none are written');
  assert.equal(derived.newSessionDefaults.provider, 'claude');
});

test('ZERO-CLAUDE PATH: a codex-only install writes a valid config too', () => {
  // The schema requires a non-empty profiles list where every profile names a
  // provider, so a codex account IS a profile. That is the existing shape, not
  // a fork of it.
  let state = model.initialState({});
  state = {
    ...state,
    platform: { ...state.platform, os: 'linux' },
    codex: {
      enabled: true,
      bin: '/h/.npm-global/bin/codex',
      accounts: [{ ...model.seedCodexAccount({}, 0), configHome: '/home/tester/.codex' }],
    },
  };
  state = model.reconcileDefaults(state);
  assert.equal(model.canFinish(state), true, model.blockingSteps(state).join(','));

  const derived = deriveDefaults(model.configFromWizard(state, {}), runtime());
  assert.doesNotThrow(() => validateConfig(derived));
  assert.equal(derived.profiles.length, 1);
  assert.equal(derived.profiles[0].provider, 'codex');
  assert.equal(derived.profiles[0].isDefault, true);
  assert.equal(derived.providers.claude.enabled, false);
  assert.equal(derived.newSessionDefaults.provider, 'codex');
});

test('FULL PATH: three plans, codex, cursor, orchestration and quick commands', () => {
  let state = model.initialState({});
  state = { ...state, platform: { ...state.platform, os: 'linux' } };
  for (const home of ['/home/tester/.claude', '/home/tester/.claude-team', '/home/tester/.claude-plan3']) {
    state = model.addProfile(state, { path: home });
  }
  state = model.updateProfile(state, 1, { isDefault: true });
  state = {
    ...state,
    codex: { enabled: true, bin: 'codex', accounts: [{ ...model.seedCodexAccount({}, 0), configHome: '/home/tester/.codex' }] },
    cursor: { enabled: true, bin: 'cursor-agent', configHome: '/home/tester/.cursor' },
    catalog: { loaded: true, workflows: [{ id: 'acclimate', label: '/acclimate', command: '/acclimate', cwd: 'current' }] },
    symlinks: { enabled: true, primary: '/home/tester/.claude', targets: ['/home/tester/.claude-team', '/home/tester/.claude-plan3'], entries: [] },
    orchestration: { enabled: true, launcher: '/home/tester/.local/bin/claude-go', researchCommand: '/orchestrate-research', executionCommand: '/orchestrate-execution' },
  };
  assert.equal(model.canFinish(state), true, model.blockingSteps(state).join(','));

  const derived = deriveDefaults(model.configFromWizard(state, {}), runtime());
  assert.doesNotThrow(() => validateConfig(derived));
  assert.equal(derived.profiles.length, 5, '3 claude + 1 codex + 1 cursor');
  assert.deepEqual(
    derived.profiles.map((profile) => profile.provider),
    ['claude', 'claude', 'claude', 'codex', 'cursor'],
  );
  assert.equal(derived.profiles.filter((profile) => profile.isDefault).length, 1);
  assert.equal(derived.profiles[1].isDefault, true, 'the team plan was chosen');
  assert.equal(derived.orchestration.enabled, true);
  assert.equal(derived.workflows.length, 1);
  assert.equal(derived.workflows[0].command, '/acclimate');
});

test('re-running the wizard EDITS the existing config rather than resetting it', () => {
  // Fields the wizard does not cover must survive a second run, or re-opening
  // it from the app menu to change one thing would quietly wipe the rest.
  const base = deriveDefaults({}, runtime());
  const state = model.initialState(detectedLinux(), base);
  const next = model.configFromWizard(state, base);
  assert.equal(next.paths.cacheDir, base.paths.cacheDir);
  assert.equal(next.paths.delegateStateDir, base.paths.delegateStateDir);
  assert.equal(next.platform.shell, base.platform.shell);
});

test('a re-run does not wipe the quick commands the user already saved', () => {
  // Finish REPLACES config.workflows with whatever step 4 holds, so starting
  // that list empty meant re-opening the wizard to change a launcher silently
  // erased every quick command.
  const base = deriveDefaults({
    setup: { completed: true, completedAt: null, appVersion: null },
    workflows: [
      { id: 'acclimate', label: '/acclimate', command: '/acclimate', cwd: 'current', profile: 'current', provider: 'current', model: 'current', effort: 'current' },
    ],
  }, runtime());

  const state = model.initialState(detectedLinux(), base);
  assert.equal(state.catalog.workflows.length, 1, 'step 4 opens holding what is saved');

  // But a FIRST run starts empty even though the schema ships a default entry:
  // handing a brand-new install a quick command somebody else chose is not a
  // default, it is a leftover.
  const firstRun = model.initialState(detectedLinux(), { ...base, setup: { completed: false } });
  assert.deepEqual(firstRun.catalog.workflows, []);
  const next = model.configFromWizard(state, base);
  assert.equal(next.workflows.length, 1);
  assert.equal(next.workflows[0].command, '/acclimate');

  // Removing one on purpose still removes it: seeding is not the same as
  // making the list unwritable.
  const cleared = { ...state, catalog: { ...state.catalog, workflows: [] } };
  assert.deepEqual(model.configFromWizard(cleared, base).workflows, []);
});

test('no field anywhere in a produced config is credential-shaped', () => {
  // A structural check, not a spot check: walk the whole object.
  const state = model.initialState(detectedLinux());
  const config = deriveDefaults(model.configFromWizard(state, {}), runtime());
  const forbidden = /(api[-_]?key|secret|token|password|passwd|credential|bearer|oauth)/i;
  const walk = (value, at) => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      assert.ok(!forbidden.test(key), `config carries a credential-shaped key at ${at}.${key}`);
      if (typeof child === 'string') {
        assert.ok(!/^sk-|^sk_ant/.test(child), `config carries a key-shaped value at ${at}.${key}`);
      }
      walk(child, `${at}.${key}`);
    }
  };
  walk(config, 'config');
});

test('the ESM view is the same object, never a second copy of the rules', () => {
  // The three real twin pairs in src/shared/ must be edited together, and that
  // is a standing drift hazard. This one cannot drift because there is nothing
  // to drift: wizard-model.js re-exports the .cjs.
  const source = require('node:fs').readFileSync(
    path.join(__dirname, '../../src/renderer/setup/wizard-model.js'),
    'utf8',
  );
  assert.match(source, /import model from '\.\/wizard-model\.cjs'/);
  assert.ok(!/function\s+\w+\s*\(/.test(source), 'the ESM view must contain no logic of its own');
});

// REOPENING THE WIZARD MUST NOT UNDO WHAT THE USER ALREADY CHOSE, which it did
// until 2026-08-07. Only two of the seven steps read the saved config; the rest
// reseeded from fresh detection, and because Finish REPLACES `profiles`,
// `platform` and `newSessionDefaults` wholesale rather than merging, opening the
// wizard to change one thing silently reverted a renamed profile, a re-coloured
// badge and the new-session model and effort, then
// wrote the reversion to disk on the next Finish. "Reopen it to change one
// thing" is the only reason the app menu has that entry.
//
// The split that makes this correct: IDENTITY is the user's (id, label, letter,
// colour, which one is default, which paths), LIVENESS is the machine's (is the
// binary there, is that home signed in, which account email). Asserting both
// halves matters, because seeding everything from the config would freeze a
// stale email in place and look just as "preserved".
function savedConfig(overrides = {}) {
  return {
    setup: { completed: true, completedAt: '2026-08-01T00:00:00.000Z', appVersion: '1.0.0' },
    platform: { os: 'linux', shell: '/bin/zsh' },
    profiles: [
      { id: 'work', label: 'Work laptop', letter: 'W', color: '#123456', provider: 'claude', configHome: '/home/tester/.claude', email: 'stale@example.com', isDefault: true },
    ],
    providers: { claude: { enabled: true, bin: '/opt/claude' }, codex: { enabled: false, bin: 'codex' }, cursor: { enabled: false, bin: 'cursor-agent' } },
    newSessionDefaults: { provider: 'claude', model: 'sonnet', effort: 'medium' },
    workflows: [],
    orchestration: { enabled: false, launcher: '', researchCommand: '/orchestrate-research', executionCommand: '/orchestrate-execution' },
    ...overrides,
  };
}

test('a re-run opens on the saved profile identity, not on freshly detected seeds', () => {
  const state = model.initialState(detectedLinux(), savedConfig());
  const profile = state.claude.profiles[0];

  assert.equal(profile.id, 'work', 'a renamed profile id survives');
  assert.equal(profile.label, 'Work laptop');
  assert.equal(profile.letter, 'W');
  assert.equal(profile.color, '#123456');
  assert.equal(profile.isDefault, true);

  // ...while the account email is re-read from the machine, because that is a
  // fact rather than a decision. Detection says a@example.com; the stale saved
  // value must lose.
  assert.equal(profile.email, 'a@example.com');
  assert.equal(profile.authed, true);
});

// The optional badge text colour (2026-11-03, a black plan with a white letter)
// has no field in the wizard, so it must ride through a re-run untouched and be
// written back at Finish; dropping it would turn a black chip into an invisible
// black letter. A profile without one must not gain the key.
test('a re-run carries a saved badge text colour through to the written config', () => {
  const saved = savedConfig();
  saved.profiles = [
    { ...saved.profiles[0], color: '#000000', textColor: '#FFFFFF' },
    { id: 'plain', label: 'Plain', letter: 'P', color: '#6FA8D8', provider: 'claude', configHome: '/home/tester/.claude-plain', email: null, isDefault: false },
  ];
  const state = model.initialState(detectedLinux(), saved);
  assert.equal(state.claude.profiles[0].textColor, '#FFFFFF');
  const written = model.configFromWizard(state).profiles;
  assert.equal(written.find((p) => p.id === 'work').textColor, '#FFFFFF');
  assert.equal('textColor' in written.find((p) => p.id === 'plain'), false);
});

test('a re-run keeps saved platform settings and new-session defaults', () => {
  const state = model.initialState(detectedLinux(), savedConfig());
  assert.equal(state.platform.shell, '/bin/zsh');
  assert.equal(state.claude.bin, '/opt/claude');
  assert.deepEqual(state.defaults, { provider: 'claude', model: 'sonnet', effort: 'medium' });
});

test('a re-run offers a config home created since last time, without disturbing the saved ones', () => {
  const detected = detectedLinux({
    claudeHomes: [
      { id: 'personal', path: '/home/tester/.claude', exists: true, authed: true, email: 'a@example.com' },
      { id: 'lab', path: '/home/tester/.claude-lab', exists: true, authed: true, email: 'b@example.com' },
    ],
  });
  const state = model.initialState(detected, savedConfig());
  assert.deepEqual(state.claude.profiles.map((p) => p.id), ['work', 'lab']);
  assert.equal(state.claude.profiles[0].isDefault, true, 'the new row must not steal the default');
  assert.equal(state.claude.profiles[1].isDefault, false);
  assert.equal(state.claude.profiles[1].email, 'b@example.com');
});

test('a first run is unaffected: nothing is seeded from a config that has not been completed', () => {
  // Two-sided. If the merge above ran on a first launch it would hand a brand
  // new user the schema's own placeholder values as though they were choices.
  const first = model.initialState(detectedLinux(), savedConfig({ setup: { completed: false, completedAt: null, appVersion: null } }));
  assert.equal(first.claude.profiles[0].id, 'personal', 'detection seeds a first run');
  assert.equal(first.platform.shell, '/bin/bash');
  assert.deepEqual(first.defaults, { provider: 'claude', model: 'opus', effort: 'xhigh' });
});

test('a saved profile whose folder has since been deleted is shown as missing, not as signed in', () => {
  const detected = detectedLinux({ claudeHomes: [] });
  const state = model.initialState(detected, savedConfig());
  const profile = state.claude.profiles[0];
  assert.equal(profile.exists, false);
  assert.equal(profile.authed, false);
  assert.match(profile.reason || '', /does not exist/);
});

test('setup accepts discovered Codex Ultra and rejects it for a model without it', () => {
  const state=model.initialState(detectedLinux());
  state.codex.enabled=true;
  state.defaults={provider:'codex',model:'astra',effort:'ultra'};
  state.modelRegistry={codex:{effortsByModel:{astra:['low','medium','high','xhigh','max','ultra'],older:['low','medium','high','xhigh']}}};
  assert.equal(model.stepValidation('defaults',state).ok,true);
  state.defaults.model='older';
  assert.equal(model.stepValidation('defaults',state).ok,false);
});

// -- Gemini (Google's Antigravity CLI, `agy`), 2026-11-23 ------------------------------------------------

const GEMINI_BIN = '/opt/agy/agy';
function withGemini(state, patch = {}) {
  const { home, ...rest } = patch;
  const accounts = [{ ...state.gemini.accounts[0], configHome: home ?? state.gemini.userProfile }];
  return { ...state, gemini: { ...state.gemini, enabled: true, bin: GEMINI_BIN, accounts, ...rest } };
}

test('the providers step is named for all three optional CLIs', () => {
  assert.equal(model.STEPS.find((step) => step.id === 'providers').title, 'Codex, Cursor and Gemini');
});

test('Gemini opens on only when agy was found, with the found path and the user profile', () => {
  const absent = model.initialState(detectedLinux());
  assert.equal(absent.gemini.enabled, false);
  assert.equal(absent.gemini.bin, '');
  assert.equal(absent.gemini.accounts[0].configHome, '/home/tester');
  assert.equal(absent.gemini.userProfile, '/home/tester');

  const found = model.initialState(detectedLinux({
    providers: { ...detectedLinux().providers, gemini: { found: true, path: GEMINI_BIN, home: '/home/tester' } },
  }));
  assert.equal(found.gemini.enabled, true);
  assert.equal(found.gemini.bin, GEMINI_BIN);
  // A detection payload from before Gemini existed (no gemini key) is the absent case, not a crash.
  assert.equal(model.initialState({ providers: { claude: { found: true } } }).gemini.enabled, false);
});

test('a Gemini-only install is a valid account, and its default provider is Gemini at agy’s own defaults', () => {
  const state = model.initialState(detectedLinux({
    providers: { claude: { found: false }, codex: { found: false }, cursor: { found: false }, gemini: { found: true, path: GEMINI_BIN } },
    claudeHomes: [],
  }));
  assert.equal(state.defaults.provider, 'gemini');
  assert.equal(state.defaults.model, 'default');
  assert.equal(state.defaults.effort, 'high');
  assert.equal(model.accountCount(state), 1);
  assert.deepEqual(model.enabledProviders(state), ['gemini']);
  assert.equal(model.canFinish(state), true, model.blockingSteps(state).join(','));
});

test('the old provider fallback chain is unchanged when Gemini is absent', () => {
  // Nothing detected at all still falls back to cursor, as it always did.
  assert.equal(model.initialState({}).defaults.provider, 'cursor');
  const codexOnly = model.initialState(detectedLinux({
    providers: { claude: { found: false }, codex: { found: true, path: '/c', home: '/h' }, cursor: { found: false }, gemini: { found: true, path: GEMINI_BIN } },
    claudeHomes: [],
  }));
  assert.equal(codexOnly.defaults.provider, 'codex', 'codex still outranks Gemini');
  assert.equal(codexOnly.defaults.effort, 'medium');
});

test('an enabled Gemini needs a binary, and a named home must be an absolute folder', () => {
  const base = model.initialState(detectedLinux());
  assert.equal(model.canAdvance('providers', withGemini(base)), true);
  const noBin = model.stepValidation('providers', withGemini(base, { bin: '  ' }));
  assert.deepEqual(noBin.errors.map((e) => e.field), ['gemini.bin']);
  assert.match(noBin.errors[0].message, /agy binary path, or turn Gemini off/);
  const relative = model.stepValidation('providers', withGemini(base, { home: 'agy-root' }));
  assert.deepEqual(relative.errors.map((e) => e.field), ['gemini.accounts.0.configHome']);
  assert.equal(model.canAdvance('providers', withGemini(base, { home: '/srv/agy-root' })), true);
  assert.equal(model.canAdvance('providers', withGemini(base, { home: 'D:\\agy-root' })), true);
  // No profile folder known and no home named: nothing to write for configHome.
  const lost = model.stepValidation('providers', withGemini({ ...base, gemini: { ...base.gemini, userProfile: '' } }));
  assert.deepEqual(lost.errors.map((e) => e.field), ['gemini.accounts.0.configHome']);
  // Off, none of it matters.
  assert.equal(model.canAdvance('providers', { ...base, gemini: { ...base.gemini, enabled: false, bin: '', home: 'relative' } }), true);
});

test('Gemini counts toward the one-account floor and can be the default provider', () => {
  let state = model.initialState({ homedir: '/home/tester' });
  assert.equal(model.accountCount(state), 0);
  assert.equal(model.canAdvance('providers', state), false);
  state = withGemini(state);
  assert.equal(model.accountCount(state), 1);
  assert.equal(model.canAdvance('providers', state), true);
  state = model.reconcileDefaults(state);
  assert.equal(state.defaults.provider, 'gemini');
  assert.equal(model.canAdvance('defaults', state), true);
  assert.equal(model.stepValidation('defaults', state).errors.length, 0);
  // Efforts are checked for Gemini (unlike Cursor): one it does not have is refused.
  const bad = { ...state, defaults: { ...state.defaults, effort: 'ultra' } };
  assert.deepEqual(model.stepValidation('defaults', bad).errors.map((e) => e.field), ['defaults.effort']);
  // With the registry loaded, a family's own levels decide.
  const registry = { gemini: { effortsByModel: { 'gemini-4-hydrogen': ['low', 'medium'] }, efforts: ['low', 'medium', 'high'] } };
  const hydrogen = { ...state, modelRegistry: registry, defaults: { provider: 'gemini', model: 'gemini-4-hydrogen', effort: 'high' } };
  assert.deepEqual(model.stepValidation('defaults', hydrogen).errors.map((e) => e.field), ['defaults.effort']);
});

test('defaultsFor starts Gemini from the registry, else agy’s own default, and leaves the others as they were', () => {
  assert.deepEqual(model.defaultsFor('gemini'), { model: 'default', effort: 'high' });
  assert.deepEqual(
    model.defaultsFor('gemini', { gemini: { defaultModel: 'gemini-4-neon', defaultEffort: 'medium', models: [{ value: 'x' }] } }),
    { model: 'gemini-4-neon', effort: 'medium' },
  );
  assert.deepEqual(model.defaultsFor('claude'), { model: 'opus', effort: 'xhigh' });
  assert.deepEqual(model.defaultsFor('codex'), { model: 'default', effort: 'medium' });
  assert.deepEqual(model.defaultsFor('cursor'), { model: 'default', effort: 'default' });
});

test('Finish writes the Gemini provider and a Gemini profile that holds no credential', () => {
  const state = withGemini(model.initialState(detectedLinux()));
  const config = model.configFromWizard(state, {});
  assert.deepEqual(config.providers.gemini, { enabled: true, bin: GEMINI_BIN });
  const profile = config.profiles.find((p) => p.provider === 'gemini');
  assert.ok(profile, 'a Gemini profile is written');
  assert.deepEqual(
    Object.keys(profile).sort(),
    ['color', 'configHome', 'email', 'id', 'isDefault', 'label', 'letter', 'provider'],
  );
  assert.equal(profile.id, 'gemini');
  assert.equal(profile.label, 'Gemini');
  assert.equal(profile.email, null);
  assert.equal(profile.isDefault, false);
  // The initial home is the profile agy already uses.
  assert.equal(profile.configHome, '/home/tester');
  assert.ok(!/token|secret|password|api[-_]?key|credential/i.test(JSON.stringify(config.providers.gemini) + JSON.stringify(profile)));
  const derived = deriveDefaults(config, runtime());
  assert.doesNotThrow(() => validateConfig(derived));
  assert.equal(derived.providers.gemini.enabled, true);
  assert.equal(derived.providers.gemini.bin, GEMINI_BIN);
});

test('running the wizard again keeps every Gemini account, and edits the one on the user’s own folder', () => {
  const second = { id: 'gemini-second', label: 'Gemini Second', letter: 'S', color: '#22AA99', provider: 'gemini', configHome: '/home/tester/.gemini-second', email: 'second@example.com', isDefault: false };
  const own = { id: 'gemini', label: 'Gemini', letter: 'G', color: '#8ab4f8', provider: 'gemini', configHome: '/home/tester', email: null, isDefault: false };
  const saved = { setup: { completed: true }, profiles: [second, own], providers: { gemini: { enabled: true, bin: GEMINI_BIN } } };
  const state = model.initialState(detectedLinux(), saved);
  assert.equal(state.gemini.accounts[1].configHome, '/home/tester');
  const geminis = model.configFromWizard(state, saved).profiles.filter((p) => p.provider === 'gemini');
  assert.deepEqual(geminis.map((p) => [p.id, p.configHome]), [['gemini-second', '/home/tester/.gemini-second'], ['gemini', '/home/tester']]);
  assert.deepEqual(geminis[0], second);
});

test('a named Gemini home becomes the profile’s configHome', () => {
  const config = model.configFromWizard(withGemini(model.initialState(detectedLinux()), { home: '/srv/agy-root ' }), {});
  assert.equal(config.profiles.find((p) => p.provider === 'gemini').configHome, '/srv/agy-root');
});

test('Gemini off writes no Gemini profile and a disabled provider with no invented path', () => {
  const config = model.configFromWizard(model.initialState(detectedLinux()), {});
  assert.equal(config.profiles.some((p) => p.provider === 'gemini'), false);
  assert.deepEqual(config.providers.gemini, { enabled: false, bin: null });
});

test('a Gemini-only Finish is a valid config on its own', () => {
  let state = model.initialState({});
  state = { ...state, platform: { ...state.platform, os: 'linux' }, gemini: { ...state.gemini, userProfile: '/home/tester' } };
  state = model.reconcileDefaults(withGemini(state));
  assert.equal(model.canFinish(state), true, model.blockingSteps(state).join(','));
  const derived = deriveDefaults(model.configFromWizard(state, {}), runtime());
  assert.doesNotThrow(() => validateConfig(derived));
  assert.deepEqual(derived.profiles.map((p) => p.provider), ['gemini']);
  assert.equal(derived.profiles[0].isDefault, true, 'the floor makes the only profile the default');
  assert.equal(derived.newSessionDefaults.provider, 'gemini');
  assert.equal(derived.newSessionDefaults.effort, 'high');
});

test('a re-run opens on what was saved: Gemini’s answer, binary and home survive', () => {
  const first = withGemini(model.initialState(detectedLinux()), { home: '/srv/agy-root' });
  const saved = { ...model.configFromWizard(first, {}), setup: { completed: true } };
  const reopened = model.initialState(detectedLinux(), saved);
  assert.equal(reopened.gemini.enabled, true);
  assert.equal(reopened.gemini.bin, GEMINI_BIN);
  assert.equal(reopened.gemini.accounts[0].configHome, '/srv/agy-root');

  // Preserve the entered path, including case on a POSIX file system.
  const plain = { ...model.configFromWizard(withGemini(model.initialState(detectedLinux())), {}), setup: { completed: true } };
  assert.equal(model.initialState(detectedLinux(), plain).gemini.accounts[0].configHome, '/home/tester');
  const shouty = { ...plain, profiles: plain.profiles.map((p) => (p.provider === 'gemini' ? { ...p, configHome: '/HOME/tester/' } : p)) };
  assert.equal(model.initialState(detectedLinux(), shouty).gemini.accounts[0].configHome, '/HOME/tester/');

  // Turned off on purpose while the binary is still installed: stays off.
  const off = { ...saved, providers: { ...saved.providers, gemini: { enabled: false, bin: GEMINI_BIN } } };
  const found = detectedLinux({ providers: { ...detectedLinux().providers, gemini: { found: true, path: GEMINI_BIN } } });
  assert.equal(model.initialState(found, off).gemini.enabled, false);
});

// Opt-in preferences: a first run opens with every one off, a re-run on what
// was saved, and Finish writes them normalized.
test('preferences start off, survive a re-run, and are written normalized', () => {
  const first = model.initialState(detectedLinux(), null);
  assert.deepEqual(first.preferences, {
    claudeAutoMode: false, codexAutoMode: false, geminiAutoMode: false, claudeTerminalInput: false, resumeKeepsMode: false, turnCards: false, promptSuggestions: false, notifications: false, hideContents: 'off', contentProtection: false, theme: 'default', firstCommand: '', usageDebugLog: false,
  });
  // Before setup completes the config holds defaults, not anybody's decision.
  assert.equal(model.initialState(detectedLinux(), { preferences: { claudeAutoMode: true } }).preferences.claudeAutoMode, false);
  const saved = { setup: { completed: true }, preferences: { claudeAutoMode: true, theme: 'reading' } };
  const rerun = model.initialState(detectedLinux(), saved);
  assert.equal(rerun.preferences.claudeAutoMode, true);
  assert.equal(rerun.preferences.theme, 'reading');
  const written = model.configFromWizard({ ...rerun, preferences: { ...rerun.preferences, usageDebugLog: 'yes', theme: 'neon' } }, {});
  assert.deepEqual(written.preferences, {
    claudeAutoMode: true, codexAutoMode: false, geminiAutoMode: false, claudeTerminalInput: false, resumeKeepsMode: false, turnCards: false, promptSuggestions: false, notifications: false, hideContents: 'off', contentProtection: false, theme: 'default', firstCommand: '', usageDebugLog: false,
  });
});

// Every Codex account seeded as the same green 'C', so
// with the two-account cap gone the rail's profile badges could not tell
// them apart. Saved accounts keep what they were saved with.
test('providers: each seeded codex account gets its own badge colour and letter', () => {
  const detected = { homedir: '/h', providers: { codex: { found: true, home: '/h/.codex' } } };
  const accounts = [];
  for (let i = 0; i < 4; i += 1) accounts.push(model.seedCodexAccount(detected, accounts.length, accounts));
  assert.deepEqual(accounts.map((a) => a.letter), ['C', '2', '3', '4']);
  assert.equal(accounts[0].color, '#7bd3a0', 'the first account keeps the green it always had');
  assert.equal(new Set(accounts.map((a) => a.color)).size, 4, 'four accounts, four colours');
  // Remove the second, add one: it must not reuse a surviving account's badge.
  const survivors = [accounts[0], accounts[2], accounts[3]];
  const added = model.seedCodexAccount(detected, survivors.length, survivors);
  assert.ok(!survivors.some((a) => a.color === added.color), 'a fresh colour');
  assert.ok(!survivors.some((a) => a.letter === added.letter), 'a fresh letter');
  // A saved config keeps its own colours, even the old same-green pair.
  const saved = model.initialState({}, {
    setup: { completed: true },
    providers: { codex: { enabled: true } },
    profiles: [
      { id: 'codex', label: 'Codex', letter: 'C', color: '#7bd3a0', provider: 'codex', configHome: '/h/.codex' },
      { id: 'codex-2', label: 'Codex 2', letter: 'C', color: '#7bd3a0', provider: 'codex', configHome: '/h/.codex-2' },
    ],
  });
  assert.deepEqual(saved.codex.accounts.map((a) => [a.letter, a.color]), [['C', '#7bd3a0'], ['C', '#7bd3a0']]);
});

// One folder has many spellings on Windows: letter case, either slash, a
// trailing one. Two plans on two spellings are two names for one store.
test('one Windows folder in two spellings is one home, for Claude plans, Codex accounts and sharing', () => {
  let state = model.initialState({});
  state = model.addProfile(state, { path: 'C:\\fixture\\demo' });
  state = model.addProfile(state, { path: 'c:/FIXTURE\\demo\\' });
  assert.equal(model.canAdvance('claude', state), false);
  assert.match(model.stepValidation('claude', state).errors[0].message, /cannot share one config home/);

  const codex = {
    ...model.initialState({}),
    codex: { enabled: true, bin: 'codex', accounts: [
      { ...model.seedCodexAccount({}, 0), configHome: 'C:\\fixture\\.codex' },
      { ...model.seedCodexAccount({}, 1), configHome: 'c:\\fixture\\\\.CODEX\\.\\' },
    ] },
  };
  assert.match(model.stepValidation('providers', codex).errors[0].message, /cannot share one home/);

  const shared = { ...state, symlinks: { enabled: true, primary: 'C:\\fixture\\demo', targets: ['c:\\fixture\\DEMO\\'], entries: [] } };
  assert.equal(model.stepValidation('symlinks', shared).ok, false, 'a home cannot be linked to itself under another spelling');

  // Elsewhere case is part of the name.
  let posix = model.initialState({});
  posix = model.addProfile(posix, { path: '/h/.claude' });
  posix = model.addProfile(posix, { path: '/h/.Claude' });
  assert.equal(model.canAdvance('claude', posix), true);
  assert.equal(model.canAdvance('claude', model.updateProfile(posix, 1, { configHome: '/h//.claude/' })), false);
});

test('a re-run matches a saved home to the detected one in either spelling, with no second row', () => {
  const state = model.initialState({ claudeHomes: [{ id: 'personal', path: 'C:\\Users\\demo\\.claude', exists: true, email: 'a@example.com' }] }, {
    setup: { completed: true },
    profiles: [{ id: 'personal', label: 'Personal', letter: 'P', color: '#6fa8d8', provider: 'claude', configHome: 'c:/users/demo/.claude/', isDefault: true }],
  });
  assert.equal(state.claude.profiles.length, 1);
  assert.equal(state.claude.profiles[0].exists, true);
  assert.equal(state.claude.profiles[0].email, 'a@example.com');
  assert.equal(state.claude.profiles[0].configHome, 'c:/users/demo/.claude/', 'the saved spelling stands');
});

test('providers: the badge letter stays distinct past the tenth codex account', () => {
  const accounts = [];
  for (let i = 0; i < 16; i += 1) accounts.push(model.seedCodexAccount({}, accounts.length, accounts));
  assert.equal(new Set(accounts.map((a) => a.letter)).size, 16);
  assert.ok(accounts.every((a) => a.letter.length === 1));
});

test('Gemini preserves a custom primary and separate POSIX homes, and rejects a duplicate', () => {
  const first = { provider: 'gemini', id: 'sky', configHome: '/home/tester', label: 'Sky', color: '#102030', textColor: '#ffffff', letter: 'S', email: null, isDefault: true };
  const second = { ...first, id: 'night', configHome: '/home/Tester', label: 'Night', isDefault: false };
  const saved = { setup: { completed: true }, profiles: [first, second], providers: { gemini: { enabled: true, bin: GEMINI_BIN } } };
  const state = model.initialState(detectedLinux(), saved);
  assert.deepEqual(model.configFromWizard(state, saved).profiles.filter(p => p.provider === 'gemini'), saved.profiles);
  assert.equal(model.canAdvance('providers', state), true);
  state.gemini.accounts[1].configHome = '/home/other/../tester/.';
  assert.equal(model.canAdvance('providers', state), false);
  const next = model.seedGeminiAccount(state);
  assert.ok(!saved.profiles.some(p => p.id === next.id));
});

test('Setup adds a separate Google home, edits its identity, selects its default, and signs in there', async t => {
  const { component, named, nodes, text } = require('../support/jsx-component.js');
  const view = component(path.resolve(__dirname, '../../src/renderer/setup/steps/ProvidersStep.jsx'), 'ProvidersStep');
  const original = global.window;
  const calls = [];
  global.window = { harbor: { setup: { login: async payload => { calls.push(payload); return { launched: true }; } } } };
  t.after(() => { view.unmount(); global.window = original; });
  let state = withGemini(model.initialState(detectedLinux()));
  const patch = change => { state = change(state); };
  const card = () => {
    const child = named(view.render({ state, patch, errors: [] }), 'GeminiCard')[0];
    return child.type(child.props);
  };
  nodes(card()).find(n => n.type === 'button' && text(n) === 'Add another Gemini account').props.onClick();
  const second = state.gemini.accounts[1];
  assert.notEqual(second.configHome, state.gemini.accounts[0].configHome);
  const row = () => nodes(card()).filter(n => n.props?.className === 'setup-subcard')[1];
  named(row(), 'TextInput')[0].props.onChange('Night');
  nodes(row()).find(n => n.props?.type === 'color').props.onChange({ target: { value: '#123456' } });
  nodes(row()).find(n => n.props?.type === 'radio').props.onChange();
  await named(row(), 'GeminiAccount')[0].props.onSignIn();
  assert.deepEqual(calls, [{ provider: 'gemini', configHome: second.configHome, bin: GEMINI_BIN }]);
  const saved = model.configFromWizard(state);
  const preferred = saved.profiles.find(p => p.provider === 'gemini' && p.isDefault);
  assert.deepEqual([preferred.id, preferred.label, preferred.color], [second.id, 'Night', '#123456']);
  nodes(row()).find(n => n.type === 'button' && text(n) === 'Remove').props.onClick();
  assert.equal(state.gemini.accounts.length, 1);
});
