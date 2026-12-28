'use strict';

// CLI update checker. Everything is injected: no network, no npm, no real home.
// The suite proves the four things the feature exists for:
//   1. it can tell that a newer version exists, for all three CLI shapes;
//   2. it slices the release notes to exactly the versions being crossed;
//   3. it flags the lines that touch a Harbor contract, the Revert rule first;
//   4. it snapshots config before an install and can diff and restore it after.

const test = require('node:test');
const assert = require('node:assert');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { realTmpDir } = require('../support/real-tmpdir.js');

const {
  createCliUpdateChecker,
  compareVersions,
  isNewer,
  parseClaudeChangelog,
  parseCodexReleases,
  sectionsBetween,
  tagLine,
  diffJson,
  diffText,
  pendingUpdates,
  configTargets,
} = require('../../src/main/providers/cli-updates.js');

// Three sections of the real CHANGELOG.md shape (## <version>, "- " bullets,
// newest first), trimmed to the lines this suite reasons about.
const CLAUDE_CHANGELOG = `# Changelog

## 2.1.260

- Added a diff panel that opens beside the conversation in fullscreen mode
- Fixed flags, joined emoji and accented letters splitting across wrapped lines
- Reverted the 2.1.258 change to how \`--session-id\` is validated

## 2.1.259

- Fixed \`/model\` picker not showing Fable 5.1 for organizations that can use it
- Changed nothing anybody will notice

## 2.1.258

- Added the statusline field nobody should see in this slice
`;

const CODEX_RELEASES = [
  { tag_name: 'rust-v0.154.0-alpha.3', prerelease: true, draft: false, body: '- alpha noise' },
  {
    tag_name: 'rust-v0.153.2',
    prerelease: false,
    draft: false,
    body: '## Bug Fixes\n\n- Corrected the Fast tier description (#42632)\n\n## Changelog\n\nFull Changelog: https://github.com/openai/codex/compare/rust-v0.153.1...rust-v0.153.2\n\n- #42632 Fix tier description @anp-oai\n',
  },
  {
    tag_name: 'rust-v0.153.1',
    prerelease: false,
    draft: false,
    body: '- Changed the rollout item_completed payload shape\n',
  },
  { tag_name: 'rust-v0.153.0', prerelease: false, draft: true, body: '- draft, never shown' },
  { tag_name: 'rust-v0.152.1', prerelease: false, draft: false, body: '- the installed version, excluded\n' },
];

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok, status, json: async () => body, text: async () => JSON.stringify(body),
  };
}

function textResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => JSON.parse(body), text: async () => body };
}

// One fake network for the whole checker: npm registry, the claude changelog,
// the codex releases API and the cursor download endpoint.
function fakeFetch(overrides = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (overrides[String(url)]) return overrides[String(url)];
    if (String(url).endsWith('@anthropic-ai/claude-code/latest')) return jsonResponse({ version: '2.1.260' });
    if (String(url).endsWith('@openai/codex/latest')) return jsonResponse({ version: '0.153.2' });
    if (String(url).includes('CHANGELOG.md')) return textResponse(CLAUDE_CHANGELOG);
    if (String(url).includes('api.github.com')) return jsonResponse(CODEX_RELEASES);
    if (String(url).includes('GetCliDownloadUrl')) {
      return jsonResponse({ version: '2026.09.02-c22c1a3', url: 'https://downloads.example/x/' });
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  impl.calls = calls;
  return impl;
}

async function makeHome() {
  const root = await fsp.mkdtemp(path.join(realTmpDir(), 'harbor-cli-updates-'));
  const home = path.join(root, 'home');
  const prefix = path.join(root, 'npm');
  await fsp.mkdir(path.join(prefix, 'node_modules', '@anthropic-ai', 'claude-code'), { recursive: true });
  await fsp.writeFile(
    path.join(prefix, 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'),
    JSON.stringify({ name: '@anthropic-ai/claude-code', version: '2.1.258' }),
  );
  await fsp.mkdir(path.join(prefix, 'node_modules', '@openai', 'codex'), { recursive: true });
  await fsp.writeFile(
    path.join(prefix, 'node_modules', '@openai', 'codex', 'package.json'),
    JSON.stringify({ name: '@openai/codex', version: '0.152.1' }),
  );
  const cursorDir = path.join(root, 'local', 'cursor-agent', 'versions');
  await fsp.mkdir(path.join(cursorDir, '2026.08.31-4057e58'), { recursive: true });
  await fsp.mkdir(path.join(cursorDir, '2026.08.11-e8db854'), { recursive: true });
  // Config files the snapshot has to find, and one it must not invent.
  await fsp.mkdir(path.join(home, '.claude'), { recursive: true });
  await fsp.mkdir(path.join(home, '.codex'), { recursive: true });
  await fsp.writeFile(
    path.join(home, '.claude.json'),
    JSON.stringify({ autoUpdates: false, installMethod: 'global', oauthAccount: { emailAddress: 'x@y.z' } }, null, 2),
  );
  await fsp.writeFile(
    path.join(home, '.claude', 'settings.json'),
    JSON.stringify({ model: 'opus', hooks: { PreToolUse: [] } }, null, 2),
  );
  await fsp.writeFile(path.join(home, '.codex', 'config.toml'), 'model = "gpt-6"\napproval_policy = "never"\n');
  return { root, home, prefix, local: path.join(root, 'local') };
}

function checkerFor(fixture, extra = {}) {
  const readFile = extra.readFile || fsp.readFile;
  const execFile = extra.execFile || (async () => { throw new Error('updater must not run in this test'); });
  return createCliUpdateChecker({
    fetchImpl: fakeFetch(),
    homedir: () => fixture.home,
    env: { HARBOR_NPM_PREFIX: fixture.prefix, LOCALAPPDATA: fixture.local },
    // The fixtures use the win32 npm layout (<prefix>/node_modules); the POSIX
    // layout (<prefix>/lib/node_modules) has its own tests below.
    platform: 'win32',
    now: () => new Date('2026-09-03T12:00:00.000Z'),
    stateFile: path.join(fixture.root, 'state', 'cli-updates.json'),
    execFile: async () => { throw new Error('execFile must not run in this test'); },
    ...extra,
    readFile: async (file, ...args) => {
      const content = await readFile(file, ...args);
      if (String(file).startsWith(fixture.prefix) && String(file).endsWith('package.json')) {
        const manifest = JSON.parse(content);
        const id = String(file).includes('claude-code') ? 'claude' : 'codex';
        return JSON.stringify({ ...manifest, bin: { [id]: id === 'claude' ? 'bin/claude.exe' : 'bin/codex.js' } });
      }
      return content;
    },
    execFile: async (file, args, options) => {
      if (args.at(-1) !== '--version') return execFile(file, args, options);
      const id = [file, ...args].some(a => String(a).includes('claude-code')) ? 'claude' : 'codex';
      const pkg = id === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex';
      const manifest = JSON.parse(await readFile(path.join(fixture.prefix, 'node_modules', pkg, 'package.json'), 'utf8'));
      return { stdout: id === 'claude' ? `${manifest.version} (Claude Code)` : `codex-cli ${manifest.version}` };
    },
  });
}

test('codex notes identify presets, image protocols, setup, restored settings and queued input', () => {
  const cases = [
    ['Save prompts in numbered /presets slots with a keyboard menu.', 'composer'],
    ['Save prompts in numbered /presets slots with a keyboard menu.', 'visibility'],
    ['Inline image previews use Kitty or Sixel graphics.', 'visibility'],
    ['The Bedrock setup wizard is now enabled by default.', 'startup-screen'],
    ['Resuming sessions finds compressed histories and restores saved thread settings.', 'rollout'],
    ['Resuming sessions finds compressed histories and restores saved thread settings.', 'config-toml'],
    ['Configuration overrides are preserved when -c or --config occurs at multiple subcommand levels.', 'config-toml'],
    ['Queued prompts wait for pending permission selections to resolve.', 'composer'],
    ['Failed compaction no longer leaves partial summaries in conversation history.', 'rollout'],
  ];
  assert.deepEqual(cases.filter(([line, id]) => !tagLine('codex', line).flags.some(flag => flag.id === id)), []);
  for (const line of ['Updated the JavaScript runtime.', 'Reduced package download size.', 'Changed a web image search ranking.']) {
    assert.ok(!tagLine('codex', line).flags.some(flag => ['composer', 'visibility', 'startup-screen', 'rollout', 'config-toml'].includes(flag.id)), line);
  }
});

// The same flags against the 0.164.0 notes word for word (the spec above uses
// paraphrases, and a paraphrase proves nothing about the real wording: X3 is
// caught by "Kitty"/"Sixel", not by "inline image previews").
test('codex 0.164.0 notes, verbatim, carry the flags the review relied on', () => {
  const cases = [
    ['Save reusable prompts and slash commands in ten numbered `/presets` slots, with a keyboard menu for quick access. (#54380, #54381)', ['visibility', 'composer']],
    ['Set model, reasoning effort, speed, and permission profiles directly with inline `/model` and `/permissions` arguments. (#54378, #54383)', ['sandbox', 'config-toml', 'models']],
    ['Preview viewed and generated images in the fullscreen transcript on terminals supporting Kitty or Sixel graphics. (#54216)', ['visibility']],
    ['The Amazon Bedrock setup wizard is now enabled by default, with API key entry grouped alongside other AWS sign-in methods when credentials are detected. (#56033, #56023)', ['startup-screen']],
    ['Failed compaction no longer leaves partial summaries in conversation history, and background compaction failures fall back without panicking. (#53932, #55581)', ['rollout']],
    ['Resuming sessions now finds compressed histories and restores saved thread settings instead of replacing them with global defaults. (#54008, #55923)', ['rollout', 'resume', 'config-toml']],
    ['CLI configuration overrides are preserved when `-c` or `--config` appears at multiple subcommand levels. (#56022)', ['config-toml']],
    ['Queued prompts now wait for pending permission selections to resolve before continuing. (#55682)', ['sandbox', 'composer']],
    ['Reduced disk usage by pruning unused installations, cleaning abandoned marketplace checkouts, and bounding daemon logs. (#53827, #55149, #55689, #55690, #55856)', ['daemon']],
  ];
  for (const [line, want] of cases) {
    const got = tagLine('codex', line).flags.map((flag) => flag.id);
    for (const id of want) assert.ok(got.includes(id), `${id}: ${line}`);
  }
  for (const line of [
    'Mask credentials during supported remote Bash commands and Zsh snapshot sessions, including credentials from custom providers. (#54309, #54432, #56049)',
    'Updated the embedded JavaScript runtime with safety checks for optimized `Array.sort` operations. (#54519)',
  ]) assert.deepEqual(tagLine('codex', line).flags.filter((flag) => flag.id !== 'reverted').map((flag) => flag.id), [], line);
});

test('codex 0.165.0 notes retain model, input, reviewer and memory usage contacts', () => {
  const cases = [
    ['Added GPT-6.1 Terra to the model catalogs. (#57337)', ['models']],
    ['Added a repository filter to the session picker and directory grouping to the agent command center, making it easier to navigate sessions across linked worktrees. (#56308)', ['visibility']],
    ['Enabled reasoning effort changes during a conversation by default for supported models. (#56163)', ['models']],
    ['Enabled memory v2 by default for fresh profiles and added support for importing external-agent memories into it. (#56211, #56414)', ['memory', 'config-toml']],
    ['Fixed fresh TUI sessions to honor the server’s default approval reviewer when no explicit override is provided. (#56090)', ['sandbox', 'visibility']],
    ['Prevented queued agent messages from restarting work after an interrupt or a switch to Plan mode. (#56330)', ['composer']],
    ['Stopped retrying when a provider reports that a model was not found, preserving its error message. (#56445)', ['models']],
  ];
  const missing = cases.flatMap(([line, wanted]) => {
    const got = tagLine('codex', line).flags.map(flag => flag.id);
    return wanted.filter(id => !got.includes(id)).map(id => ({ line, id }));
  });
  assert.deepEqual(missing, []);
  for (const line of ['Reduced memory allocation in the renderer.', 'Updated model benchmark fixtures.']) {
    assert.ok(!tagLine('codex', line).flags.some(flag => ['memory', 'models'].includes(flag.id)), line);
  }
});

test('codex 0.166.0 verbatim notes retain input, runtime and usage contacts', () => {
  const cases = [
    ['Added keyboard-driven transcript selection with word, line, and page motions, integrated search, and configurable shortcuts. (#57221, #57222, #57223, #57224)', ['visibility', 'composer']],
    ['Rendered Markdown consistently in async questions, choices, answers, and transcript replies. (#57259, #57292)', ['visibility']],
    ['Added GPT-6.1 Terra to the bundled, Vertex AI, and Amazon Bedrock model catalogs. (#57293)', ['models']],
    ['Added clearer safety-block explanations and selectable safer follow-up prompts in the TUI. (#57363, #57365)', ['visibility', 'composer']],
    ['Preserved acknowledged approval and permission settings when resuming or forking threads. (#57227)', ['sandbox', 'resume']],
    ['Preserved local image attachments when restoring killed composer text. (#57502)', ['composer']],
    ['Preserved reasoning-token accounting across resume and fork to avoid premature compaction. (#57839)', ['rollout', 'resume']],
    ['Shipped the standalone executor in canonical CLI and app-server release packages. (#57837)', ['runtime', 'daemon']],
    ['Standardized development and release builds on Node.js 24.22.1 and Rust 1.95.0. (#57168, #57373)', ['runtime']],
  ];
  const missing = cases.flatMap(([line, wanted]) => {
    const got = tagLine('codex', line).flags.map(flag => flag.id);
    return wanted.filter(id => !got.includes(id)).map(id => ({ line, id }));
  });
  assert.deepEqual(missing, []);
  for (const line of ['Updated selection benchmark fixtures.', 'Improved executor documentation examples.']) {
    assert.ok(!tagLine('codex', line).flags.some(flag => ['runtime', 'composer', 'visibility'].includes(flag.id)), line);
  }
});

test('codex notes flag input routing, Daybreak, persistent hints and shell notices', () => {
  const cases = [
    ['Daybreak is enabled by default for eligible accounts.', 'daybreak'],
    ['Send a follow-up while Codex is responding to steer it immediately.', 'composer'],
    ['Interrupting a turn also stops active Code Mode cells.', 'composer'],
    ['Configure a leader key in /keymap. Shortcut hints stay open until you choose or cancel.', 'visibility'],
    ['On Windows, Ctrl+V and Shift+Insert paste text as well as images.', 'composer'],
    ['Configurations using the retired shell flags receive a migration notice.', 'startup-screen'],
    ['Resuming a saved thread restores its permissions and network approvals.', 'resume'],
  ];
  const missing = cases.filter(([line, id]) => !tagLine('codex', line).flags.some(flag => flag.id === id));
  assert.deepEqual(missing, [], 'each input and startup contact must carry its own reason');
  assert.ok(!tagLine('codex', 'Reduced release package size by stripping symbols.').flags.some(flag => ['composer', 'daybreak', 'startup-screen', 'visibility'].includes(flag.id)));
});

test('first state reconciles stale disk truth before any reply or push, without network', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  const checker = checkerFor(fixture, { fetchImpl: () => assert.fail('reconcile used network') });
  await fsp.mkdir(path.dirname(checker.stateFile), { recursive: true });
  await fsp.writeFile(checker.stateFile, JSON.stringify({ providers: {
    claude: { installed: '2.1.250', latest: '2.1.258', notes: { sections: [] }, flags: ['config'] },
    codex: { installed: '0.151.0', latest: '0.153.2' },
  } }));
  const pushes = [];
  const changes = [];
  checker.subscribe((state) => pushes.push(JSON.parse(JSON.stringify(state))));
  checker.onInstalledChanged((change) => changes.push(change));
  const states = await Promise.all([checker.state(), checker.state()]);
  for (const state of [...states, ...pushes]) {
    assert.equal(state.providers.claude.installed, '2.1.258');
    assert.equal(state.providers.claude.notes, null);
    assert.deepEqual(state.providers.claude.flags, []);
    assert.deepEqual(pendingUpdates(state).map((p) => p.id), ['codex']);
  }
  assert.equal(states[0].providers.claude.history[0].source, 'external');
  assert.equal(states[0].providers.claude.history.length, 1);
  assert.equal(changes.filter((c) => c.provider === 'claude').length, 1);
  assert.equal(JSON.parse(await fsp.readFile(checker.stateFile)).providers.claude.installed, '2.1.258');
});

test('install reads click-time disk truth and verified target never runs the updater or snapshots', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  const checker = checkerFor(fixture);
  await checker.check();
  await fsp.writeFile(path.join(fixture.prefix, 'node_modules/@anthropic-ai/claude-code/package.json'), JSON.stringify({ version: '2.1.260' }));
  const result = await checker.install('claude', '2.1.260');
  assert.equal(result.ok, true);
  assert.equal(result.alreadyInstalled, true);
  assert.deepEqual(await checker.listSnapshots('claude'), []);
  const state = await checker.state();
  assert.equal(state.providers.claude.history[0].source, 'external');
  assert.equal(state.providers.claude.history[0].from, '2.1.258');
  assert.equal(state.providers.claude.installed, '2.1.260');
});

test('local reconcile throttles repeated reads but discovers an external install after the throttle', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  let clock = Date.parse('2026-09-20T12:00:00Z');
  const checker = checkerFor(fixture, { now: () => new Date(clock) });
  await checker.state();
  await fsp.writeFile(path.join(fixture.prefix, 'node_modules/@anthropic-ai/claude-code/package.json'), JSON.stringify({ version: '2.1.278' }));
  assert.equal((await checker.state()).providers.claude.installed, '2.1.258');
  clock += 31000;
  assert.equal((await checker.state()).providers.claude.installed, '2.1.278');
});

for (const provider of ['claude', 'codex', 'cursor']) {
  for (const outcome of ['upgrade', 'uninstall']) {
    test(`${provider}: a missing install read is provisional until a later reconcile (${outcome})`, async (t) => {
      const fixture = await makeHome();
      t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
      const oldVersion = provider === 'cursor' ? '2026.09.18-aaaaaaa' : '1.0.0';
      const newVersion = provider === 'cursor' ? '2026.09.20-bbbbbbb' : '2.0.0';
      let diskVersion = oldVersion;
      const pkg = provider === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex';
      const packageFile = path.join(fixture.prefix, 'node_modules', pkg, 'package.json');
      const checker = checkerFor(fixture, {
        fetchImpl: () => assert.fail('local reconcile used the network'),
        readFile: async (file, ...args) => provider !== 'cursor' && file === packageFile
          ? JSON.stringify({ version: diskVersion }) : fsp.readFile(file, ...args),
        readdir: async (dir) => provider === 'cursor' && dir.endsWith('versions')
          ? (diskVersion ? [diskVersion] : []) : fsp.readdir(dir),
      });
      await checker.state();
      const pushed = [];
      const changed = [];
      checker.subscribe((state) => pushed.push(state.providers[provider].installed));
      checker.onInstalledChanged((change) => { if (change.provider === provider) changed.push(change); });
      diskVersion = null;
      assert.equal((await checker.reconcile({ force: true })).providers[provider].installed, oldVersion);
      assert.deepEqual(changed, [], 'one null never fires discovery');
      assert.equal(pushed.includes(null), false);
      diskVersion = outcome === 'upgrade' ? newVersion : null;
      const state = await checker.reconcile({ force: true });
      assert.equal(state.providers[provider].installed, diskVersion);
      assert.equal(changed.length, 1);
      assert.equal(changed[0].from, oldVersion);
      if (outcome === 'upgrade') {
        assert.equal(pushed.includes(null), false);
        assert.deepEqual(state.providers[provider].history.map(({ from, to, source }) => ({ from, to, source })),
          [{ from: oldVersion, to: newVersion, source: 'external' }]);
      } else {
        assert.equal(pushed.at(-1), null, 'two nulls still report a real uninstall');
      }
    });
  }
}

test('a successful same-version read clears the provisional missing mark', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  const packageFile = path.join(fixture.prefix, 'node_modules/@anthropic-ai/claude-code/package.json');
  let diskVersion = '2.1.258';
  const checker = checkerFor(fixture, { readFile: async (file, ...args) => file === packageFile
    ? JSON.stringify({ version: diskVersion }) : fsp.readFile(file, ...args) });
  await checker.state();
  for (const version of [null, '2.1.258', null]) {
    diskVersion = version;
    assert.equal((await checker.reconcile({ force: true })).providers.claude.installed, '2.1.258');
  }
  assert.equal((await checker.reconcile({ force: true })).providers.claude.installed, null);
});

test('a null click-time read keeps the history baseline but never returns already installed', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  const packageFile = path.join(fixture.prefix, 'node_modules/@anthropic-ai/claude-code/package.json');
  let diskVersion = '2.1.258';
  let spawned = 0;
  const checker = checkerFor(fixture, {
    readFile: async (file, ...args) => file === packageFile
      ? JSON.stringify({ version: diskVersion }) : fsp.readFile(file, ...args),
    execFile: async () => { spawned += 1; diskVersion = '2.1.258'; return { stdout: 'installed' }; },
  });
  await checker.state();
  const pushed = [];
  checker.subscribe((state) => pushed.push(state.providers.claude.installed));
  diskVersion = null;
  const result = await checker.install('claude', '2.1.258');
  assert.equal(result.ok, true);
  assert.equal(result.alreadyInstalled, undefined);
  assert.equal(spawned, 1);
  assert.equal(pushed.includes(null), false);
  const state = await checker.state();
  assert.equal(state.providers.claude.history[0].from, '2.1.258');
  assert.equal(state.providers.claude.history[0].source, 'harbor');
});

test('a slow local reconcile cannot overwrite an install or fabricate external history', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  let releaseExec;
  let execStarted;
  const started = new Promise((resolve) => { execStarted = resolve; });
  let gateCursor = false;
  let releaseCursor;
  let cursorStarted;
  const cursorBlocked = new Promise((resolve) => { cursorStarted = resolve; });
  const checker = checkerFor(fixture, {
    execFile: async () => {
      execStarted();
      await new Promise((resolve) => { releaseExec = resolve; });
      await fsp.writeFile(path.join(fixture.prefix, 'node_modules/@anthropic-ai/claude-code/package.json'), JSON.stringify({ version: '2.1.260' }));
      return { stdout: 'installed' };
    },
    readdir: async (dir) => {
      if (gateCursor && dir.endsWith('versions')) {
        cursorStarted();
        await new Promise((resolve) => { releaseCursor = resolve; });
      }
      return fsp.readdir(dir);
    },
  });
  await checker.state();
  const installing = checker.install('claude', '2.1.260');
  await started;
  gateCursor = true;
  const reconcile = checker.reconcile({ force: true });
  await cursorBlocked;
  releaseExec();
  assert.equal((await installing).installed, '2.1.260');
  releaseCursor();
  await reconcile;
  const state = await checker.state();
  assert.equal(state.providers.claude.installed, '2.1.260');
  assert.deepEqual(state.providers.claude.history.map((entry) => entry.source), ['harbor']);
});

test('reconcile never attributes an in-flight Harbor install to an external installer', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  let releaseExec;
  let wrote;
  const written = new Promise((resolve) => { wrote = resolve; });
  const checker = checkerFor(fixture, { execFile: async () => {
    await fsp.writeFile(path.join(fixture.prefix, 'node_modules/@anthropic-ai/claude-code/package.json'), JSON.stringify({ version: '2.1.260' }));
    wrote();
    await new Promise((resolve) => { releaseExec = resolve; });
    return { stdout: 'installed' };
  } });
  await checker.state();
  const installing = checker.install('claude', '2.1.260');
  await written;
  await checker.reconcile({ force: true });
  releaseExec();
  await installing;
  assert.deepEqual((await checker.state()).providers.claude.history.map((entry) => entry.source), ['harbor']);
});

test('partial external installs trim release notes and impact flags to versions still pending', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  const checker = checkerFor(fixture);
  await checker.check();
  await fsp.writeFile(path.join(fixture.prefix, 'node_modules/@anthropic-ai/claude-code/package.json'), JSON.stringify({ version: '2.1.259' }));
  await checker.reconcile({ force: true });
  assert.deepEqual((await checker.releaseNotes('claude')).sections.map((section) => section.version), ['2.1.260']);
  assert.equal(pendingUpdates(await checker.state()).some((p) => p.id === 'claude'), true);
});

test('version compare handles npm semver, prereleases and cursor date builds', () => {
  assert.equal(compareVersions('2.1.260', '2.1.258') > 0, true);
  assert.equal(compareVersions('2.1.9', '2.1.10') < 0, true, 'segments compare numerically, not as text');
  assert.equal(compareVersions('0.153.2', '0.153.2'), 0);
  assert.equal(compareVersions('0.154.0', '0.154.0-alpha.3') > 0, true, 'a release outranks its prerelease');
  assert.equal(compareVersions('2026.09.02-c22c1a3', '2026.08.31-4057e58') > 0, true);
  // Two builds of the same day are not an upgrade; nagging on a rebuilt hash
  // would make the chip permanent.
  assert.equal(compareVersions('2026.08.31-aaaaaaa', '2026.08.31-4057e58'), 0);
  assert.equal(isNewer('2.1.260', '2.1.258'), true);
  assert.equal(isNewer('2.1.258', '2.1.260'), false);
  assert.equal(isNewer(null, '2.1.258'), false, 'an unknown latest is never an update');
});

test('claude changelog parses into version sections and slices between installed and latest', () => {
  const sections = parseClaudeChangelog(CLAUDE_CHANGELOG);
  assert.deepEqual(sections.map((s) => s.version), ['2.1.260', '2.1.259', '2.1.258']);
  assert.equal(sections[1].lines.length, 2);
  const crossed = sectionsBetween(sections, '2.1.258', '2.1.260');
  assert.deepEqual(crossed.map((s) => s.version), ['2.1.260', '2.1.259']);
  assert.equal(
    crossed.some((s) => s.version === '2.1.258'), false,
    'the installed version is exclusive: those changes are already here',
  );
});

test('codex releases skip prereleases and drafts, map rust-v tags, and drop the commit roll-up', () => {
  const sections = parseCodexReleases(CODEX_RELEASES);
  assert.deepEqual(sections.map((s) => s.version), ['0.153.2', '0.153.1', '0.152.1']);
  assert.equal(sections.some((s) => s.version.includes('alpha')), false);
  assert.deepEqual(sections[0].lines, ['Corrected the Fast tier description (#42632)']);
  const crossed = sectionsBetween(sections, '0.152.1', '0.153.2');
  assert.deepEqual(crossed.map((s) => s.version), ['0.153.2', '0.153.1']);
});

test('impact flags tag the Harbor contracts a note line touches, Revert included', () => {
  const reverted = tagLine('claude', 'Reverted the 2.1.258 change to how --session-id is validated');
  assert.deepEqual(reverted.flags.map((f) => f.id).sort(), ['reverted', 'transcript']);
  assert.match(reverted.flags.find((f) => f.id === 'reverted').why, /UNDOES an earlier change/);

  const dialog = tagLine('claude', 'Fixed the AskUserQuestion permission prompt not repainting');
  assert.equal(dialog.flags.some((f) => f.id === 'ask-dialog'), true);
  assert.equal(
    dialog.flags.find((f) => f.id === 'ask-dialog').verify,
    'node scripts/drive-ask-sheet-win.js',
  );

  const codex = tagLine('codex', 'Changed the rollout item_completed payload shape');
  assert.equal(codex.flags.some((f) => f.id === 'rollout'), true);

  const cursor = tagLine('cursor', 'Removed --force in favour of --yolo');
  assert.equal(cursor.flags.some((f) => f.id === 'resume'), true);

  const boring = tagLine('claude', 'Improved the colour of a spinner');
  assert.deepEqual(boring.flags, [], 'an unrelated line carries no scare text');
});

// 2026-10-31 (Claude 2.1.316, Codex 0.166.0): Pat named two costs of past
// updates the chip had no word for, plan usage burned and a disk that filled.
// 2.1.316 turned idle compaction on for five of six plans and added a subagent
// effort switch, and neither line said "usage". Every line is verbatim.
test('lines that change plan usage or disk and memory footprint carry a provider-wide flag', () => {
  const ids = (provider, line) => tagLine(provider, line).flags.map((f) => f.id);
  const usage = [
    ['claude', 'Changed idle compaction to also run for subscribers with telemetry turned off, and on Bedrock, Vertex, Foundry and LLM gateways once the one-hour prompt cache is on'],
    ['claude', 'Added `CLAUDE_CODE_SUBAGENT_EFFORT` to set the effort level subagents run at when nothing else names one, instead of inheriting the session\'s'],
    ['claude', 'Fixed sub-agents that inherited a parent sub-agent\'s model moving to the main model when a background job or message woke them'],
    ['claude', 'Fixed "Continue automatically at usage limit" continuing more than three times without a prompt from you when a task restarted itself between waits (a /goal check-in, a background or scheduled task)'],
    ['claude', 'Fixed a resumed claude.ai cloud session making a model call nobody asked for when the previous worker stopped just after receiving a new chat\'s files'],
    ['claude', 'Added `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` to apply `CLAUDE_CODE_SUBAGENT_MODEL` (or the main model) to every subagent, ignoring per-spawn and agent-definition model overrides'],
    ['claude', 'Changed `CLAUDE_CODE_SUBAGENT_MODEL` to set the default subagent model rather than override everything: an agent definition\'s `model:` and an explicit per-spawn model now take precedence over it'],
    ['codex', 'Preserved reasoning-token accounting across resume and fork to avoid premature compaction. (#57839)'],
    ['codex', 'Fixed fresh TUI sessions to honor the server’s default approval reviewer when no explicit override is provided. (#56090)'],
  ];
  const footprint = [
    ['claude', 'Fixed `~/.claude/skills/.trash` and `~/.claude/plugins/.trash` growing without limit: each now holds about 1024 entries, whatever `cleanupPeriodDays` says'],
    ['claude', 'Fixed the skill file watcher checking every removed skill kept in `~/.claude/skills/.trash`, which added file system load that grew with each removal'],
    ['claude', 'Improved memory use in long headless and SDK turns that run many subagents: the parent session no longer keeps each subagent\'s tool results until the turn ends'],
    ['claude', 'Fixed shell commands being left running on macOS and Linux when Claude Code exits by itself, for example when credentials are refused or a cloud session is archived'],
    ['claude', 'Fixed Grep and Glob never returning when the search process is killed at the timeout but does not exit, seen on Windows'],
    ['claude', 'Removed the one-hour time limit on background commands started by subagents; they now run until they exit or are stopped, matching the main session'],
    ['codex', 'Shipped the standalone executor in canonical CLI and app-server release packages. (#57837)'],
    ['codex', 'Reduced disk usage by pruning unused installations, cleaning abandoned marketplace checkouts, and bounding daemon logs. (#53827, #55149, #55689, #55690, #55856)'],
  ];
  const missing = [
    ...usage.filter(([p, line]) => !ids(p, line).includes('usage')),
    ...footprint.filter(([p, line]) => !ids(p, line).includes('footprint')),
  ];
  assert.deepEqual(missing, []);
  for (const line of [
    'Fixed blank lines at the top of a code block disappearing when the code block opens a quote',
    'Fixed markdown tables jumping between grid and stacked layouts on half-typed rows while streaming, and long tables falling back to raw pipes',
    'Improved SSL certificate errors to name the likely causes, among them a server that leaves out an intermediate certificate, and the fix for each',
    'Fixed extra sign-in renewals when several sessions share an Anthropic profile login and the credentials lock is busy',
    'Fixed a Claude apps gateway Vertex upstream hanging for minutes when a Google token endpoint accepts the connection and never answers',
    'Fixed the welcome header in fullscreen mode showing the session\'s model while viewing a subagent or teammate that runs on a different model',
    'Fixed sandbox protections not applying to a worktree entered by `claude -p --resume` or `--continue`',
    'Fixed background sessions that fail to start being reported as a deleted daemon binary when the binary is still on disk',
    '[VSCode] Changed `ultrathink` to run its turn at `xhigh` effort and show in a rainbow in the chat box, as in the terminal',
    '[Cloud sessions] Fixed cloud sessions reporting uncommitted changes every turn after Claude moved a branch to a commit it had pushed from another worktree',
  ]) {
    assert.ok(!ids('claude', line).some((id) => id === 'usage' || id === 'footprint'), line);
  }
  const usageFlag = tagLine('claude', usage[0][1]).flags.find((f) => f.id === 'usage');
  assert.match(usageFlag.why, /plan usage/i);
});

// The 2026-09-25 review found the lines that mattered most in codex 0.157.0 and
// claude 2.1.281 carrying NO flag. Each is pinned verbatim from its changelog.
test('the release lines that changed a Harbor pane carry a flag', () => {
  const ids = (provider, line) => tagLine(provider, line).flags.map((f) => f.id);
  assert.ok(ids('codex', 'Enabled automatic background-server startup for eligible interactive sessions, with recovery choices when server settings are incompatible. (#47179, #47318)').includes('daemon'));
  assert.ok(ids('codex', 'Enabled automatic background-server startup for eligible interactive sessions, with recovery choices when server settings are incompatible. (#47179, #47318)').includes('startup-screen'));
  assert.ok(ids('codex', 'Enabled fullscreen transcripts by default and added Shift-click to extend text selections. (#47178, #47414)').includes('visibility'));
  const migration = ids('codex', 'Added GPT-6 Sol and Luna, including Amazon Bedrock support and migration prompts for older models. (#47332, #47347)');
  assert.ok(migration.includes('startup-screen') && migration.includes('models'), migration.join(','));
  assert.ok(ids('claude', 'Changed the dangerous `rm` prompt in `--dangerously-skip-permissions` and auto mode to wait 2 minutes for an answer, then deny the command with a rewrite hint so unattended sessions keep going').includes('bypass-mode'));
  assert.ok(ids('claude', 'Changed queued messages to show in the conversation above the spinner instead of under it').includes('composer'));
  assert.ok(ids('claude', 'Fixed pasted multi-line text being submitted line by line after the terminal\'s bracketed paste mode was reset mid-session').includes('composer'));
  assert.ok(ids('claude', 'Windows: Fixed a race in which Claude Code sessions updating at the same moment could delete each other\'s `claude.exe` backup, which could leave no `claude.exe` behind').includes('auto-update'));
  assert.deepEqual(ids('codex', 'Added retries for transient file-upload failures and increased the upload timeout to five minutes. (#47122, #47393)'), []);
});

// 2026-10-09 evening (codex 0.162.1): the visibility flag's reason is the pty
// screen model, so its Verify runs the screen suites, not the transcript parser.
test('the codex visibility flag verifies with the screen suites', () => {
  const flag = tagLine('codex', 'Fixed a TUI crash when asynchronous questions contain multiple lines, preserving line breaks and complete hyperlink destinations. (#51866)').flags.find((f) => f.id === 'visibility');
  assert.equal(flag.verify, 'npm test -- screen');
});

// The 2026-10-07 review (claude 2.1.291 to 2.1.293) found three more: a new
// model, the paste-classification fixes every Harbor send rides on, and the
// usage-limit wording model-switch.js reads, all with no flag.
test('a new model, paste classification and usage-limit lines carry a flag', () => {
  const ids = (provider, line) => tagLine(provider, line).flags.map((f) => f.id);
  assert.ok(ids('claude', 'Added Claude Haiku 5.5 (`claude-haiku-5-5`), now the default Haiku model on the Anthropic API').includes('model'));
  assert.ok(ids('claude', 'Added Claude Sonnet 5.5, the new default Sonnet').includes('model'));
  assert.ok(ids('claude', 'Fixed pasted text that begins and ends with the same words sometimes being sent to Claude as if it had been typed').includes('composer'));
  assert.ok(ids('claude', 'Fixed some pasted text reaching Claude as typed text when several pastes overlapped in one prompt').includes('composer'));
  assert.ok(ids('claude', 'Changed usage limit messages to write claude.ai settings links with https:// so terminals and apps can make them clickable').includes('usage-limit'));
  assert.ok(ids('claude', 'Fixed the usage limit alert repeating once per background agent when agents failed on a limit that had already stopped the main conversation').includes('usage-limit'));
  assert.equal(tagLine('claude', 'Changed usage limit messages to write claude.ai settings links with https://').flags.find((f) => f.id === 'usage-limit').verify, 'npm test -- model-switch');
  assert.deepEqual(ids('claude', 'Fixed `/add-dir` path box letting Shift+Enter or a paste add a line break'), []);
});

// The 2026-10-09 review (claude 2.1.293 to 2.1.295) found ten contract lines
// with no flag again, among them the one that needed a fix (the /loop wakeup
// notice the background fold did not match) and a new terminal protocol the
// pty screen model receives. Each line is pinned verbatim from the changelog.
test('background-task, terminal-protocol, titler and resume lines carry a flag', () => {
  const ids = (line) => tagLine('claude', line).flags.map((f) => f.id);
  const background = [
    'Fixed a background session\'s `/loop` stopping without notice when its next wakeup came due while the session\'s process was down; the session now says so and Claude is told',
    'Fixed Esc not stopping a self-paced `/loop` that was moved to the background with `←`; cancelling a pending wakeup now shows a notice',
    'Changed Ctrl+C at the idle prompt of an attached background session to leave a pending `/loop` wakeup alone, so pressing it twice detaches and the loop keeps running; press Esc to stop it',
    'Fixed Claude being told on resume that an unfinished background workflow may have been stopped by `TaskStop`, which can never be the cause',
    'Fixed Claude not being told when you stop a long-running MCP tool call from the tasks panel or a connected client',
    'Fixed the notification for an MCP tool call that moved to the background showing a shortened task id',
    'Fixed Claude not being told it can resume background subagents with SendMessage after a session was killed and resumed a second time',
    'Fixed a stopped scheduled task coming back on resume after a rewind, and a scheduled task being lost on resume after Esc or a rewind following a compaction',
  ];
  for (const line of background) assert.ok(ids(line).includes('background-tasks'), line);
  assert.equal(tagLine('claude', background[0]).flags.find((f) => f.id === 'background-tasks').verify, 'npm test -- delegations');
  assert.ok(ids('Added Program Status Protocol (OSC 7501) support: terminals that implement it can show whether Claude Code is working, waiting on you, or done').includes('screen'));
  assert.ok(ids('Changed tab stops to count from where a text starts instead of from the screen\'s left edge: an answer indented by 2 has its first stop 8 cells in, where it was 6').includes('screen'));
  assert.ok(ids('Fixed text with tabs or bidirectional control characters losing its end at the edge of the screen or drawing over nearby rows').includes('screen'));
  assert.ok(ids('Added a "Backgrounding cancelled" message when you stop the turn while `←` is waiting for the current tool to finish').includes('composer'));
  assert.ok(ids('Fixed Claude stopping at the end of the current tool when text typed in the prompt cancelled backgrounding with `←`; Claude now keeps working in the foreground').includes('composer'));
  assert.ok(ids('Fixed `--tools` and `--restricted` not applying to built-in tools that register after launch, and deprecated tool names reaching tools outside the caller\'s tool set').includes('titler'));
  assert.ok(ids('Fixed the prompt sent after a `/rewind` being lost, and the removed turns coming back, when the session was moved to the background or resumed after being killed').includes('transcript'));
  // Narrow on purpose: background sessions of `claude agents`, a VS Code
  // background agent's activity, and a background service are not Harbor's
  // background-task fold.
  assert.equal(ids('Fixed commands and hooks in background sessions inheriting `FORCE_COLOR=3`, which put color escape codes into the output Claude reads').includes('background-tasks'), false);
  assert.equal(ids('[VSCode] Fixed "Fork conversation from here" and Rewind\'s conversation restore failing with "Message not found in session" after a background agent\'s activity or one of the panel\'s own status lines').includes('background-tasks'), false);
  assert.equal(ids('Fixed `claude agents` starting a new background service as it exited when both were stopped with a session open (for example at a reboot), which could delay shutdown and restart an interrupted session').includes('background-tasks'), false);
  assert.equal(ids('Fixed raw terminal hyperlink bytes in a reply or a teammate\'s message being drawn as a clickable link with a hidden address').includes('screen'), false);
  assert.deepEqual(ids('Fixed `/add-dir` path box letting Shift+Enter or a paste add a line break'), []);
});

// The 2026-10-09 evening review (claude 2.1.295 to 2.1.296) found four more:
// a new prompt in the permission mode every Harbor launch uses, spelled "bypass
// permissions mode", and three lines about a prompt sent around the `←` move to
// the background, the view session-send refuses to type into. Verbatim.
test('bypass permissions mode and left-arrow background lines carry a flag', () => {
  const ids = (line) => tagLine('claude', line).flags.map((f) => f.id);
  assert.ok(ids('Windows: Fixed `rm -rf /c/Users/<name>` in Git Bash not asking in bypass permissions mode').includes('bypass-mode'));
  const leftArrow = [
    'Fixed a prompt sent just after `←` being run twice, once unseen in the foreground, when the background service was slow to answer',
    'Fixed a prompt sent while SessionStart hooks were still running vanishing when `←` moved the session to the background; it is still not sent, but `↑` now brings it back',
    'Changed `←`: a turn or `!` command started while the session moves to the background is now stopped instead of finishing out of sight',
  ];
  for (const line of leftArrow) assert.ok(ids(line).includes('composer'), line);
  // The /model effort slider's arrows are not the background move.
  assert.equal(ids('Fixed `/model` effort ←/→ wrapping past the highest or lowest level, which could accidentally save Low as a model\'s default effort').includes('composer'), false);
  // A permission line that is not about the bypass mode stays off that flag.
  assert.equal(ids('Windows: Fixed PowerShell commands longer than about 1 KB always asking for permission, so allow rules and read-only detection now apply up to 32 KB').includes('bypass-mode'), false);
  assert.deepEqual(ids('Fixed `/add-dir` path box letting Shift+Enter or a paste add a line break'), []);
});

// The 2026-10-15 review (claude 2.1.296 to 2.1.301, all three installed by the
// CLI's own updater, so the chip never showed them) found four lines with no
// flag: idle compaction, which summarizes an idle 200K+ conversation with no
// one asking; a model switch that now summarizes first; a note about plan mode
// under bypass permissions; and fewer rm permission prompts. Verbatim.
test('idle compaction, model switch, bypass permissions and rm prompt lines carry a flag', () => {
  const ids = (line) => tagLine('claude', line).flags.map((f) => f.id);
  const compaction = [
    'Added idle compaction in the terminal: a 200K+ token conversation left idle for about 54 minutes is compacted before its one-hour prompt cache expires, so your next message doesn\'t reprocess it all',
    'Fullscreen mode: Fixed `/compact` and auto-compact briefly freezing the UI while the visible transcript is rebuilt',
  ];
  for (const line of compaction) assert.ok(ids(line).includes('compaction'), line);
  assert.equal(tagLine('claude', compaction[0]).flags.find((f) => f.id === 'compaction').verify, 'npm test -- transcript');
  assert.ok(ids('Improved switching to a model with a smaller context window: a conversation too long for the new model is now summarized by the previous model first').includes('model'));
  assert.ok(ids('Added a one-time note when plan mode won\'t ask before most edits or commands because bypass permissions is available').includes('bypass-mode'));
  assert.ok(ids('Fixed rm prompts on shell `-c` scripts that don\'t run `rm`. An rm built at run time in a script Claude Code can\'t read no longer prompts unless `CLAUDE_CODE_STRICT_INLINE_SHELL_RM_PROMPT=1`').includes('ask-dialog'));
  // Narrow on purpose: a compact view or layout is not a compaction, and a
  // model's own context window size is not a switch.
  assert.equal(ids('Improved the compact layout of the agents list on narrow terminals').includes('compaction'), false);
  assert.equal(ids('Fixed `claude mcp list` showing a compact table for servers with long names').includes('compaction'), false);
  assert.equal(ids('Fixed a model\'s context window being shown as 200K in `/context`').includes('model'), false);
  assert.deepEqual(ids('Fixed `/add-dir` path box letting Shift+Enter or a paste add a line break'), []);
});

// The 2026-10-18 review (claude 2.1.302 and 2.1.303) found three lines with no
// flag: the agents view (where session-send refuses to type), the footer hint
// that opens it, and URLs that now stay one hyperlink across wrapped rows,
// which the headless screen has to parse. Verbatim.
test('agents view, its footer hint and wrapped hyperlink lines carry a flag', () => {
  const ids = (line) => tagLine('claude', line).flags.map((f) => f.id);
  const agentsView = [
    'Changed the `← for agents` footer hint to hide 10 seconds after a session opens; the count of agents waiting on you still shows',
    'Fixed rows in the agents view staying blank after moving down a long list or folding a section',
    'Fixed the agents view taking a typed word such as "up", "down" or "escape" for that key when input arrived in a burst, which could move the peek mid-reply or clear a draft',
    // The changelog also says it in the singular, and names the view's input.
    'Fixed sessions dispatched from an agent view opened with `←` always starting in the original session\'s permission mode',
    'Fixed typed or pasted text occasionally coming out scrambled in the `claude agents` dispatch input during key repeat or very fast input',
  ];
  for (const line of agentsView) assert.ok(ids(line).includes('agents-view'), line);
  assert.equal(tagLine('claude', agentsView[0]).flags.find((f) => f.id === 'agents-view').verify, 'npm test -- session-send');
  const links = [
    'Fixed URLs written in backticks being clickable only on their first row when they wrap; the whole URL is now one link in terminals that support hyperlinks',
    'Fixed a link address shown as text being hidden by a colour or conceal style a reply left on, including where it wraps in a table or a question preview',
  ];
  for (const link of links) assert.ok(ids(link).includes('screen'), link);
  assert.equal(ids('[Claude Tag] Fixed links in Claude\'s Slack replies breaking where a row of a table wraps').includes('screen'), false);
  // A hyperlink line with no row or wrap in it stays off: the 2.1.295 "raw
  // terminal hyperlink bytes" case is pinned in the background-task spec above.
  // Narrow on purpose: a VSCode footer pill or a subagent is not the agents view.
  assert.equal(ids('[VSCode] Fixed the footer\'s model pill and Remote Control pill waiting for the new tab\'s Claude process to start').includes('agents-view'), false);
  assert.equal(ids('Changed fork subagents (`subagent_type: "fork"`) to be on by default in the desktop app').includes('agents-view'), false);
});

// The 2026-10-24 review (claude 2.1.304 to 2.1.310) found lines with no flag
// that change when a permission card or a dialog appears, what the startup
// screen draws, and what the retention sweep deletes from ~/.claude. Every
// line here is verbatim from the changelog, negatives included.
test('permission-check, dialog, startup-warning and cleanup lines carry a flag', () => {
  const ids = (line) => tagLine('claude', line).flags.map((f) => f.id);
  const dialogs = [
    'Windows: Fixed PowerShell permission checks auto-approving some `Set-Location` or `cd` commands that target the current directory and carry extra arguments; these now prompt for approval',
    'Fixed Bash permission checks not prompting for some compound commands that change directory before running git when the `cd` is wrapped or prefixed, as they do for a plain `cd`',
    'Fixed the Bash permission check trusting a variable set by a command whose redirect can fail to open',
    'Changed `sed -i` to get the standard Bash prompt and run as written, not a simulated file-edit preview; like other Bash edits, it is no longer restored by `/rewind`',
    'Improved auto mode\'s prompt before the first read outside the working directories: it now says when blocking those reads makes shell commands ask for permission',
    'Fixed `rm -r` of a mounted drive or a folder at its top level (`/Volumes`, `/media`, WSL\'s `/mnt/c`) not getting the safety prompt that `rm -rf /Applications` gets',
    'Fixed the Consumer Terms notice being skipped for a day or longer after a server error',
    'Changed the `/artifacts` delete confirmation to show numbered choices: 1 or Enter keeps the artifact, 2 deletes it, and y, n and Esc still work',
  ];
  for (const line of dialogs) assert.ok(ids(line).includes('ask-dialog'), line);
  assert.ok(ids('Fixed startup warnings printing as raw text above the logo: they now go to the debug log, and permission rules that restrict nothing show as warning rows under the banner').includes('screen'));
  for (const line of [
    'Fixed background cleanup deleting some recent files, such as pasted images, when `cleanupPeriodDays` is set to a very large value',
    'Improved session file size in auto mode: the safety classifier\'s context is no longer stored with every request',
  ]) assert.ok(ids(line).includes('transcript'), line);
  // A rule-syntax line draws no prompt, and a bracketed product line is not
  // this terminal.
  assert.equal(ids('Fixed Bash permission rules with a mid-pattern `:*` being skipped in settings files while `--allowedTools` honored them; they now work from every source, with a startup warning on how they match').includes('ask-dialog'), false);
  assert.equal(ids('[Cloud sessions] Changed turning on Cloud sessions or Remote Control in admin settings to ask for confirmation and list the custom roles that have that permission').includes('ask-dialog'), false);
  assert.equal(ids('[VSCode] Improved startup time in workspaces without a Python environment by starting Claude while the Python extension loads').includes('screen'), false);
});

// The 2026-11-09 review (claude 2.1.317 to 2.1.321): the new model and the lines
// no flag named. Every line is verbatim from the changelog, negatives included.
test('claude 2.1.317 to 2.1.321 lines that touch Harbor carry a flag', () => {
  const ids = (line) => tagLine('claude', line).flags.map((f) => f.id);
  for (const [line, flag] of [
    ['Added Claude Fable 5.2 (`claude-fable-5-2`), now the default Fable model — 1M context, $8/$40 per Mtok with $0.20/Mtok cache reads', 'model'],
    ['Changed saved Fable 5.1 model picks to move to `fable`: on Pro and Max plans at once, on Team and Enterprise plans once your organization allows it; use `/model claude-fable-5-1` to switch back', 'model'],
    ['Improved the `/model` picker: "More models" is now an unnumbered row below every other, and older models open under it without renumbering the rest', 'model'],
    ['Changed the account email check to refuse only a shell command that holds your email and names a User-Agent, without asking, so other commands and scheduled runs no longer stop at its prompt', 'tool-refusal'],
    ['Windows: Changed how Claude Code finds programs it starts itself, such as git, to skip relative and UNC PATH entries and links onto a network share, and to pick up PATH changes from settings', 'windows-launch'],
    ['Windows: Improved startup time with a standard Git for Windows install by no longer checking which git.exe to run on every launch', 'windows-launch'],
    ['Windows: Fixed every tool call being refused on some volumes where the native path lookup fails; the working-directory check now compares the folder\'s identity instead', 'windows-launch'],
    ['Fixed deny rules and protected-file prompts not applying to the file that a `cp` or `mv` into a directory writes', 'ask-dialog'],
    ['Fixed Bash reads such as `grep -r foo "$PWD/src"` asking for permission when the same command with the path typed out runs without asking', 'ask-dialog'],
    ['Changed `cp` and `mv` spelled by a path, such as `/bin/cp`, to get the same path checks as `cp` and `mv`', 'ask-dialog'],
    ['Removed the Read tool\'s "file unchanged since your last Read" stub: reading an unchanged file again returns its content', 'usage'],
    ['Windows: Fixed the session scratchpad and other temporary paths growing with your project\'s path length in sessions not started by Claude Desktop, which made repositories cloned into them hit the 260-character path limit', 'temp-paths'],
    ['Fixed a config file left at the legacy name hiding your setup with no warning: Claude Code now says on stderr when a home holds two config files, and which is in use', 'claude-json'],
    ['Fixed slash commands typed after a leading space, tab or newline being sent to Claude as plain text instead of running', 'composer'],
    ['Fixed permission prompts being answered by keys typed just after sending a message, or before a slow prompt appeared', 'composer'],
    ['Changed background command notifications and TaskStop results to show Claude only the start and end of a command over 1,000 characters, which saves context', 'background-tasks'],
    ['Changed self-paced `/loop` to end when a turn finishes without rescheduling, instead of scheduling a fallback wakeup; set `CLAUDE_CODE_LOOP_KEEPALIVE=1` to keep the old behavior', 'background-tasks'],
  ]) assert.ok(ids(line).includes(flag), `${flag}: ${line}`);
  assert.equal(ids('Windows: Fixed `FileChanged` hooks stopping for paths set through `watchPaths` after the first shell command, when the session\'s working directory had a lowercase drive letter').includes('windows-launch'), false);
  assert.equal(ids('Fixed Claude-drafted feedback, surveys and `/feedback` continuing to appear after the server refused feedback for your organization').includes('tool-refusal'), false);
  // Near misses for the patterns widened after the first review (verbatim, from 2.1.309 to 2.1.321).
  assert.equal(ids('Fixed sandboxed commands and auto-accepted edits being able to modify the MCP config file passed with `--mcp-config`').includes('claude-json'), false);
  assert.equal(ids('[VSCode] Fixed missed one-time saved scheduled tasks being deleted without asking when the extension opened without a chat').includes('ask-dialog'), false);
  assert.equal(ids('Fixed the Bash edit diff listing a whole file as changed when a CRLF file under git\'s line-ending conversion was re-saved unchanged or had one line edited').includes('usage'), false);
  assert.equal(ids('Fixed Write results and rejected edits showing a file outside the working directory as `../../…`; they now show `~/…` or the full path').includes('windows-launch'), false);
});

// The 2026-10-28 review (claude 2.1.311 and 2.1.312): the cache-warning line
// was the one that broke Harbor (the /model dialog Harbor answers stopped
// matching) and it raised only `model`, whose check is the catalog scan; the
// pasted-image-path line, which changes how a phone image reaches Claude,
// raised nothing. Verbatim from the changelog, negatives included.
test('the /model cache-warning and pasted-image lines carry a flag', () => {
  const ids = (line) => tagLine('claude', line).flags.map((f) => f.id);
  for (const line of [
    'Fixed the `/model` and `/effort` cache warning saying the re-read waits for your next message; a change made while Claude is working can trigger it sooner',
    'Fixed `/model` and `/effort` showing a prompt-cache warning after rewinding a conversation back to empty',
  ]) assert.ok(ids(line).includes('ask-dialog'), line);
  for (const line of [
    'Fixed pasting text that mentions an image file, such as `! open /tmp/shot.png` or `/review look at /tmp/shot.png`, attaching the image and dropping its path from the prompt',
    'Fixed Read deny rules not applying to image paths pasted or dragged into the prompt, or to file names listed for an @-mentioned folder',
  ]) assert.ok(ids(line).includes('composer'), line);
  // A VSCode paste is not this terminal; a re-read that is not a dialog is not one.
  assert.equal(ids('[VSCode] Fixed pasting a screenshot on WSL2/WSLg inserting raw image bytes into the chat input; the image is now attached when the clipboard provides it, otherwise the paste is ignored').includes('composer'), false);
  assert.equal(ids('Fixed LSP diagnostics from before an edit appearing after it, causing the model to re-read files it just edited').includes('ask-dialog'), false);
});

test('check reads installed versions off disk and latest off the network, per provider', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture);
  const state = await checker.check();

  assert.equal(state.providers.claude.installed, '2.1.258');
  assert.equal(state.providers.claude.latest, '2.1.260');
  assert.equal(state.providers.codex.installed, '0.152.1');
  assert.equal(state.providers.codex.latest, '0.153.2');
  assert.equal(state.providers.cursor.installed, '2026.08.31-4057e58');
  assert.equal(state.providers.cursor.latest, '2026.09.02-c22c1a3');
  assert.equal(state.checkedAt, '2026-09-03T12:00:00.000Z');

  // The notes are sliced to the crossed versions and the flags summarise them.
  assert.deepEqual(
    state.providers.claude.notes.sections.map((s) => s.version), ['2.1.260', '2.1.259'],
  );
  assert.equal(state.providers.claude.flags.includes('reverted'), true);
  assert.equal(state.providers.claude.flags.includes('model'), true);
  // Cursor has no machine-readable notes and says so instead of pretending.
  assert.match(state.providers.cursor.notes.unavailable, /no machine-readable release notes/);

  assert.deepEqual(pendingUpdates(state).map((p) => p.id), ['claude', 'codex', 'cursor']);

  // State survives a restart through ~/.harbor/cli-updates.json.
  const reopened = checkerFor(fixture);
  assert.equal((await reopened.state()).providers.claude.latest, '2.1.260');
});

test('a rate-limited notes fetch hides nothing: the update still stands', async () => {
  const fixture = await makeHome();
  const limited = fakeFetch({});
  const wrapped = async (url, init) => {
    if (String(url).includes('api.github.com')) {
      return { ok: false, status: 403, json: async () => ({}), text: async () => '' };
    }
    return limited(url, init);
  };
  const checker = checkerFor(fixture, { fetchImpl: wrapped });
  const state = await checker.check();
  assert.equal(state.providers.codex.latest, '0.153.2');
  assert.equal(state.providers.codex.error, null);
  assert.match(state.providers.codex.notes.unavailable, /rate limited/);
});

test('an unreachable registry leaves that provider honest and the others intact', async () => {
  const fixture = await makeHome();
  const base = fakeFetch({});
  const wrapped = async (url, init) => {
    if (String(url).includes('@openai/codex')) throw new Error('getaddrinfo ENOTFOUND');
    return base(url, init);
  };
  const state = await checkerFor(fixture, { fetchImpl: wrapped }).check();
  assert.equal(state.providers.codex.latest, null);
  assert.match(state.providers.codex.error, /latest version unknown/);
  assert.equal(state.providers.claude.latest, '2.1.260', 'one provider failing never sinks the rest');
});

test('dismiss removes a version from the pending list and persists', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture);
  await checker.check();
  const result = await checker.dismiss('claude', '2.1.260');
  assert.deepEqual(result, { ok: true, dismissed: ['2.1.260'] });
  assert.deepEqual(pendingUpdates(await checker.state()).map((p) => p.id), ['codex', 'cursor']);
  assert.deepEqual(await checker.dismiss('nope', '1.0.0'), { ok: false, reason: 'unknown provider: nope' });

  const reopened = checkerFor(fixture);
  assert.deepEqual((await reopened.state()).providers.claude.dismissed, ['2.1.260']);
});

test('releaseNotes returns the crossed lines tagged, with a de-duplicated verify list', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture);
  await checker.check();
  const notes = await checker.releaseNotes('claude');
  assert.equal(notes.ok, true);
  assert.equal(notes.installed, '2.1.258');
  assert.equal(notes.latest, '2.1.260');
  const flagged = notes.sections.flatMap((s) => s.lines).filter((line) => line.flags.length);
  assert.ok(flagged.length >= 2);
  assert.equal(flagged.some((line) => line.flags.some((f) => f.id === 'reverted')), true);
  assert.equal(new Set(notes.verify.map((f) => f.id)).size, notes.verify.length, 'verify list is deduplicated');
});

test('install records a successful history entry and re-reads the installed version', async () => {
  const fixture = await makeHome();
  const calls = [];
  const checker = checkerFor(fixture, {
    execFile: async (file, args) => {
      calls.push({ file, args });
      // The install is what moves the version on disk; simulate that.
      await fsp.writeFile(
        path.join(fixture.prefix, 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'),
        JSON.stringify({ version: '2.1.260' }),
      );
      return { stdout: 'added 1 package\n', stderr: '' };
    },
  });
  await checker.check();
  const result = await checker.install('claude', '2.1.260');
  assert.equal(result.ok, true);
  assert.equal(result.installed, '2.1.260');
  assert.match(result.output, /added 1 package/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.join(' ').includes('@anthropic-ai/claude-code@2.1.260'), true);

  const state = await checker.state();
  assert.equal(state.providers.claude.history.length, 1);
  assert.deepEqual(
    { from: state.providers.claude.history[0].from, to: state.providers.claude.history[0].to, ok: state.providers.claude.history[0].ok },
    { from: '2.1.258', to: '2.1.260', ok: true },
  );
  assert.ok(state.providers.claude.history[0].snapshot, 'the pre-install config snapshot id is recorded');
});

// 2026-10-31: npm parks a replaced package it cannot delete as @scope/.<name>-<8 chars>, always under the
// same derived name, so a parked copy still in use made the next install fail EBUSY. Before and after an
// install, free parked copies are deleted, and one in use is renamed whole (never emptied) out of npm's way.
test('an npm install frees npm\'s parking name first, deletes parked copies nothing uses, and only renames one in use', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  const scope = path.join(fixture.prefix, 'node_modules', '@anthropic-ai');
  const other = path.join(fixture.prefix, 'node_modules', '@openai');
  for (const dir of [path.join(scope, '.claude-code-AbCd1234'), path.join(scope, '.claude-code-Held5678'), path.join(scope, '.claude-code-notes'), path.join(scope, 'claude-code-ZzZz1234'), path.join(other, '.codex-QwEr5678')]) {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'file.txt'), 'x');
  }
  let atInstall = null;
  const checker = checkerFor(fixture, {
    execFile: async () => {
      atInstall = (await fsp.readdir(scope)).sort();
      await fsp.writeFile(path.join(scope, 'claude-code', 'package.json'), JSON.stringify({ version: '2.1.260' }));
      return { stdout: 'added 1 package\n', stderr: '' };
    },
    // The held copy keeps "running" wherever it is renamed to.
    parkedInUse: async (dir) => (await fsp.readFile(path.join(dir, 'file.txt'), 'utf8').catch(() => '')) === 'held',
  });
  await fsp.writeFile(path.join(scope, '.claude-code-Held5678', 'file.txt'), 'held');
  await checker.check();
  const result = await checker.install('claude', '2.1.260');
  assert.equal(result.ok, true);
  assert.ok(!atInstall.includes('.claude-code-Held5678') && !atInstall.includes('.claude-code-AbCd1234'), `npm's names were free before it ran: ${atInstall}`);
  const left = (await fsp.readdir(scope)).sort();
  const renamed = left.filter((n) => /^\.claude-code-[A-Za-z0-9]{8}$/.test(n));
  assert.equal(renamed.length, 1, left.join(','));
  assert.equal(await fsp.readFile(path.join(scope, renamed[0], 'file.txt'), 'utf8'), 'held', 'the copy in use is renamed whole, never emptied');
  assert.ok(left.includes('.claude-code-notes') && left.includes('claude-code-ZzZz1234'), 'other names are not parked copies');
  assert.ok((await fsp.readdir(other)).includes('.codex-QwEr5678'), 'another package\'s parked copy is not this install\'s to remove');
  const entry = (await checker.state()).providers.claude.history[0];
  assert.deepEqual(entry.parked, { removed: ['.claude-code-AbCd1234'], kept: renamed });
});

test('a same-day cursor rebuild installs as success but history names the build on disk', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  // A stored API key travels with the update run (cursor-agent deletes an
  // API-key sign-in on any run without it).
  const authFile = path.join(fixture.home, 'AppData', 'Roaming', 'Cursor', 'auth.json');
  await fsp.mkdir(path.dirname(authFile), { recursive: true });
  await fsp.writeFile(authFile, JSON.stringify({ accessToken: 'a', refreshToken: 'r', apiKey: 'synthetic-key' }));
  let updateEnv = null;
  const checker = checkerFor(fixture, {
    execFile: async (file, args, options) => {
      updateEnv = options.env;
      // cursor-agent update ignores the reviewed build and takes the newest one.
      await fsp.mkdir(path.join(fixture.root, 'local', 'cursor-agent', 'versions', '2026.09.02-aaaaaaa'), { recursive: true });
      return { stdout: 'Latest version available: 2026.09.02-aaaaaaa\nDone\n', stderr: '' };
    },
  });
  await checker.check();
  const result = await checker.install('cursor', '2026.09.02-c22c1a3');
  assert.equal(result.ok, true, 'two builds of one day are one version, not a failed install');
  assert.equal(result.installed, '2026.09.02-aaaaaaa');
  const entry = (await checker.state()).providers.cursor.history[0];
  assert.equal(entry.to, '2026.09.02-aaaaaaa', 'history records what is on disk');
  assert.equal(entry.requested, '2026.09.02-c22c1a3', 'and keeps the reviewed build that was asked for');
  assert.equal(updateEnv?.CURSOR_API_KEY, 'synthetic-key');
});

test('a failed install records the failure and never claims the new version', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture, {
    execFile: async () => {
      const error = new Error('EACCES: permission denied');
      error.stdout = '';
      error.stderr = 'npm ERR! code EACCES\n';
      throw error;
    },
  });
  await checker.check();
  const result = await checker.install('claude', '2.1.260');
  assert.equal(result.ok, false);
  assert.match(result.error, /EACCES/);
  assert.equal(result.installed, '2.1.258', 'the version on disk is the honest answer');
  const state = await checker.state();
  assert.equal(state.providers.claude.history[0].ok, false);
  assert.match(state.providers.claude.history[0].error, /EACCES/);
});

test('npm exiting cleanly without moving the version on disk is a FAILED install', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture, {
    execFile: async () => ({ stdout: 'up to date\n', stderr: '' }),
  });
  await checker.check();
  const result = await checker.install('claude', '2.1.260');
  assert.equal(result.ok, false);
  assert.match(result.error, /2\.1\.258 is installed, not 2\.1\.260/);
});

test('install refuses to run when the config snapshot fails, and never spawns the updater', async () => {
  // No rollback point, no install: this is exactly the safety Pat asked for.
  const fixture = await makeHome();
  let installRan = false;
  const checker = checkerFor(fixture, {
    mkdir: async () => { throw new Error('snapshot dir denied'); },
    execFile: async () => { installRan = true; return { stdout: '', stderr: '' }; },
  });
  await checker.check();
  const result = await checker.install('claude', '2.1.260');
  assert.equal(result.ok, false);
  assert.match(result.reason, /snapshot failed/);
  assert.equal(installRan, false, 'the updater must never spawn without a rollback point');
});

test('an offline latest-check keeps an update it already knew about', async () => {
  const fixture = await makeHome();
  await checkerFor(fixture).check();
  // A later check that cannot reach the network must not erase the known update
  // and make the chip vanish; it marks it stale instead (2026-09-03).
  const offline = checkerFor(fixture, { fetchImpl: () => { throw new Error('offline'); } });
  const state = await offline.check();
  assert.equal(state.providers.claude.latest, '2.1.260', 'the known update survived the offline check');
  assert.equal(state.providers.claude.latestStale, true);
});

test('install refuses a version string that has no business on a command line', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture);
  const result = await checker.install('claude', '2.1.260 && calc.exe');
  assert.equal(result.ok, false);
  assert.match(result.reason, /refusing an unsafe version string/);
});

test('snapshot then diff sees a changed key, a removed key, and an untouched toml', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture);
  const snapshot = await checker.snapshotConfig('claude', { from: '2.1.258', to: '2.1.260' });
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.files.some((file) => file.endsWith('.claude.json')), true);
  assert.equal(
    snapshot.files.some((file) => file.includes('.claude-team')), false,
    'a config home that does not exist is never invented',
  );

  // What an update's first run does: flip a setting, drop a key, add one.
  await fsp.writeFile(
    path.join(fixture.home, '.claude.json'),
    JSON.stringify({ autoUpdates: true, oauthAccount: { emailAddress: 'x@y.z' }, newKey: 'hello' }, null, 2),
  );

  const diff = await checker.configDiff('claude');
  assert.equal(diff.ok, true);
  assert.equal(diff.changedCount, 1);
  const claudeJson = diff.files.find((file) => file.source.endsWith('.claude.json'));
  assert.deepEqual(claudeJson.diff.changed, [{ key: 'autoUpdates', from: 'false', to: 'true' }]);
  assert.deepEqual(claudeJson.diff.removed, [{ key: 'installMethod', value: 'global' }]);
  assert.deepEqual(claudeJson.diff.added, [{ key: 'newKey', value: 'hello' }]);

  const settings = diff.files.find((file) => file.source.endsWith(path.join('.claude', 'settings.json')));
  assert.deepEqual(settings.diff, { kind: 'json', added: [], removed: [], changed: [] });
});

test('a codex toml diff reports changed and unchanged as line counts', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture);
  await checker.snapshotConfig('codex', { from: '0.152.1', to: '0.153.2' });
  let diff = await checker.configDiff('codex');
  assert.deepEqual(
    diff.files.find((f) => f.source.endsWith('config.toml')).diff,
    { kind: 'text', changed: false, lineDelta: 0 },
  );
  await fsp.writeFile(
    path.join(fixture.home, '.codex', 'config.toml'),
    'model = "gpt-6"\napproval_policy = "on-request"\nsandbox_mode = "read-only"\n',
  );
  diff = await checker.configDiff('codex');
  assert.deepEqual(
    diff.files.find((f) => f.source.endsWith('config.toml')).diff,
    { kind: 'text', changed: true, lineDelta: 1 },
  );
  assert.equal(diff.changedCount, 1);
});

test('restoreConfig writes the snapshot back, and only when it is asked to', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture);
  await checker.snapshotConfig('codex', { from: '0.152.1', to: '0.153.2' });
  await fsp.writeFile(path.join(fixture.home, '.codex', 'config.toml'), 'model = "wrecked"\n');
  // A diff on its own changes nothing.
  await checker.configDiff('codex');
  assert.equal(await fsp.readFile(path.join(fixture.home, '.codex', 'config.toml'), 'utf8'), 'model = "wrecked"\n');

  const restored = await checker.restoreConfig('codex');
  assert.equal(restored.ok, true);
  assert.equal(restored.restored.length, 1);
  assert.equal(
    await fsp.readFile(path.join(fixture.home, '.codex', 'config.toml'), 'utf8'),
    'model = "gpt-6"\napproval_policy = "never"\n',
  );
});

test('a diff with no snapshot says so instead of throwing', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture);
  assert.deepEqual(
    await checker.configDiff('cursor'),
    { ok: false, reason: 'no config snapshot has been taken for this CLI yet' },
  );
});

test('config diffs redact credential-shaped keys but not every key named *Key', () => {
  const before = JSON.stringify({
    apiKey: 'sk-old-value', oauthToken: 'a', plain: 1, sortKey: 'name',
  });
  const after = JSON.stringify({
    apiKey: 'sk-new-value', oauthToken: 'b', plain: 2, sortKey: 'date',
  });
  const diff = diffJson(before, after);
  assert.deepEqual(diff.changed, [
    { key: 'apiKey', from: '(redacted)', to: '(redacted)' },
    { key: 'oauthToken', from: '(redacted)', to: '(redacted)' },
    { key: 'plain', from: '1', to: '2' },
    { key: 'sortKey', from: 'name', to: 'date' },
  ]);
  assert.deepEqual(diffText('a\nb\n', 'a\nb\n'), { kind: 'text', changed: false, lineDelta: 0 });
});

test('the fixture path loads a prepared state instead of the network', async () => {
  const fixture = await makeHome();
  const fixtureFile = path.join(fixture.root, 'fixture.json');
  await fsp.writeFile(fixtureFile, JSON.stringify({
    providers: { claude: { installed: '1.0.0', latest: '2.0.0', label: 'Claude Code' } },
  }));
  const checker = createCliUpdateChecker({
    fetchImpl: () => { throw new Error('the fixture path must not touch the network'); },
    homedir: () => fixture.home,
    env: {},
    now: () => new Date('2026-09-03T12:00:00.000Z'),
    stateFile: path.join(fixture.root, 'state', 'cli-updates.json'),
    fixtureFile,
  });
  const state = await checker.check();
  assert.equal(state.providers.claude.latest, '2.0.0');
  assert.deepEqual(pendingUpdates(state).map((p) => p.id), ['claude']);
});

test('config targets are DISCOVERED on disk, never hardcoded, and name nothing else', async () => {
  const root = await fsp.mkdtemp(path.join(realTmpDir(), 'harbor-cfgtargets-'));
  const home = path.join(root, 'home');
  for (const dir of ['.claude', '.claude-team', '.codex', '.codex-work', '.cursor']) {
    await fsp.mkdir(path.join(home, dir), { recursive: true });
  }
  await fsp.writeFile(path.join(home, '.claude.json'), '{}');
  const env = { LOCALAPPDATA: path.join(root, 'local') };

  const claude = await configTargets('claude', home, env, fsp.readdir);
  assert.equal(claude.some((file) => file.endsWith('.claude.json')), true);
  // Every `.claude*` home on disk is found; no profile name is written in source.
  assert.equal(claude.some((file) => file.includes(path.join('.claude-team', 'settings.json'))), true);
  assert.equal(claude.some((file) => file.includes('projects')), false, 'transcripts are not settings');

  const codex = await configTargets('codex', home, env, fsp.readdir);
  assert.equal(codex.length, 2, 'both .codex and .codex-work were discovered');
  assert.equal(codex.every((file) => file.endsWith('config.toml')), true);

  const cursor = await configTargets('cursor', home, env, fsp.readdir);
  assert.equal(cursor.some((file) => file.includes('cursor-agent')), true);

  assert.equal((await configTargets('nope', home, env, fsp.readdir)).length, 0);
});

test('a config diff redacts credentials NESTED inside an innocuous-named object', () => {
  // The 2026-09-03 fix: only the top-level key used to be checked, so an
  // oauthAccount or env object whose own name was not credential-shaped had its
  // nested token JSON-dumped into the UI payload.
  const before = JSON.stringify({ oauthAccount: { accessToken: 'old-secret', emailAddress: 'a@b.c' } });
  const after = JSON.stringify({ oauthAccount: { accessToken: 'NEW-SECRET', emailAddress: 'a@b.c' } });
  assert.deepEqual(diffJson(before, after).changed, [{ key: 'oauthAccount', from: '(redacted)', to: '(redacted)' }]);
  // A token buried under an ordinary object key never reaches the diff either.
  const envBefore = JSON.stringify({ mcp: { server: { env: { OPENAI_API_KEY: 'sk-old' } } } });
  const envAfter = JSON.stringify({ mcp: { server: { env: { OPENAI_API_KEY: 'sk-NEW' } } } });
  const changed = diffJson(envBefore, envAfter).changed.find((c) => c.key === 'mcp');
  assert.equal(/sk-old|sk-NEW/.test(JSON.stringify(changed || {})), false, 'no nested secret leaks into the diff');
  // Round-2: auth / bearer names inside arrays of objects are redacted too, and
  // sortKey (an ordinary *Key) is still shown.
  const authBefore = JSON.stringify({ items: [{ auth: { bearer: 'old' } }], sortKey: 'name' });
  const authAfter = JSON.stringify({ items: [{ auth: { bearer: 'new' } }], sortKey: 'date' });
  const authDiff = diffJson(authBefore, authAfter);
  assert.equal(/old|new/.test(JSON.stringify(authDiff.changed.find((c) => c.key === 'items') || {})), false, 'no bearer token leaks');
  assert.deepEqual(authDiff.changed.find((c) => c.key === 'sortKey'), { key: 'sortKey', from: 'name', to: 'date' });
});

test('an unreadable (not absent) config aborts the install so there is a rollback point', async () => {
  const fixture = await makeHome();
  let installRan = false;
  const realRead = fsp.readFile;
  const checker = checkerFor(fixture, {
    readFile: async (p, enc) => {
      if (String(p).endsWith('.claude.json') || String(p).endsWith(path.join('.claude', 'settings.json'))) {
        const err = new Error('permission denied'); err.code = 'EACCES'; throw err;
      }
      return realRead(p, enc);
    },
    execFile: async () => { installRan = true; return { stdout: '', stderr: '' }; },
  });
  await checker.check();
  const result = await checker.install('claude', '2.1.260');
  assert.equal(result.ok, false);
  assert.equal(installRan, false, 'a config that exists but cannot be read must not pass as "no config yet"');
});

test('an updater that exits 0 but leaves an unreadable on-disk version is a failure', async () => {
  const fixture = await makeHome();
  const realRead = fsp.readFile;
  let installed = false;
  const checker = checkerFor(fixture, {
    execFile: async () => { installed = true; return { stdout: 'ok', stderr: '' }; },
    readFile: async (p, enc) => {
      if (installed && String(p).includes(path.join('@anthropic-ai', 'claude-code')) && String(p).endsWith('package.json')) {
        const err = new Error('gone'); err.code = 'ENOENT'; throw err;
      }
      return realRead(p, enc);
    },
  });
  await checker.check();
  const result = await checker.install('claude', '2.1.260');
  assert.equal(result.ok, false);
  assert.match(result.error, /could not be read/);
});

test('a 200 response with no version is a failed check that keeps the known update', async () => {
  const fixture = await makeHome();
  await checkerFor(fixture).check();
  const base = fakeFetch();
  const badFetch = (url, init) => {
    if (String(url).endsWith('@anthropic-ai/claude-code/latest')) {
      return Promise.resolve({ ok: true, json: async () => ({}), text: async () => '' });
    }
    return base(url, init);
  };
  const state = await checkerFor(fixture, { fetchImpl: badFetch }).check();
  assert.equal(state.providers.claude.latest, '2.1.260', 'the known update survived a malformed 200');
  assert.equal(state.providers.claude.latestStale, true);
});

test('subscribers see every state change so the chip repaints without polling', async () => {
  const fixture = await makeHome();
  const checker = checkerFor(fixture);
  const seen = [];
  const off = checker.subscribe((state) => seen.push(state.checkedAt));
  await checker.check();
  await checker.dismiss('claude', '2.1.260');
  off();
  await checker.dismiss('codex', '0.153.2');
  assert.equal(seen.length, 3, 'initial local reconcile, check and dismiss push; unsubscribing stops pushes');
});

test('codex 0.167.0 verbatim notes cover the reviewed contracts', () => {
  const cases = [
    ["Open the agent command center with `codex agents --no-daemon`. The command center and session picker now mark unread results (#58238, #58239, #58263, #58264).",["visibility","daemon"]],
    ["Switch between connected backends from the terminal session picker and keep your drafts when switching (#58280, #58457).",["visibility","composer"]],
    ["Preview local image attachments while composing on supported terminals, and open viewed local images from clickable transcript paths (#58261, #58446).",["visibility","composer"]],
    ["Find API key and cloud provider options under “Sign in another way.” Enable `gcp_setup_wizard` to set up Google Cloud Vertex AI with Application Default Credentials or a credential file (#57857, #58427).",["startup-screen"]],
    ["Opt into macOS or Windows system proxy settings from `/experimental` (#58157).",["config-toml"]],
    ["Expand patch details directly in the transcript while an approval prompt is open (#58281).",["sandbox"]],
    ["Saved chats stay visible after you switch model providers. If a chat can’t resume, you can read its transcript and prepare an editable prompt to continue in a new chat (#58202).",["resume","startup-screen"]],
    ["`Ctrl+L` clears the terminal display while keeping earlier messages available through `Ctrl+T` (#58266).",["visibility"]],
    ["Deleting text that exposes a leading `!` keeps an ordinary draft in chat mode (#58412).",["composer"]],
    ["Network approval prompts close when their requests end. Concurrent requests to the same endpoint prompt one at a time (#58350, #58351).",["sandbox"]],
    ["Long realtime V3 conversations save completed speech to chat history as the transcript grows (#58221).",["rollout"]],
    ["Automatic context compaction now accounts for retained output from failed responses and responses with missing token usage data (#58404).",["rollout"]],
    ["The app-server README covers managed network constraints under `[permissions.network]` and `prompt-user` command rules that require fresh human approval (#58045, #58182).",["sandbox"]],
    ["DotSlash manifests now reference the Cargo packages shipped with the release (#58717, #58757).",["runtime"]],
  ];
  const missing = cases.flatMap(([line, wanted]) => {
    const got = tagLine('codex', line).flags.map(flag => flag.id);
    return wanted.filter(id => !got.includes(id)).map(id => ({ line, id }));
  });
  assert.deepEqual(missing, []);
  for (const line of ['Updated image benchmark fixtures.', 'Documented keyboard names in contributor examples.', 'Updated provider documentation links.', 'Changed Cargo documentation examples.']) {
    assert.deepEqual(tagLine('codex', line).flags, [], line);
  }
});

test('Codex 0.168 through 0.177 release notes identify the Harbor contracts to verify', () => {
  for (const [expected, line] of [
    ["models", "Browse model providers under Sessions → Model providers and choose the default for new chats. (#59541, #59722)"],
    ["models", "Hide unsupported Persistent reasoning options on Bedrock and Vertex AI, and Fast mode on Vertex AI. (#67276)"],
    ["visibility", "Enable `features.tui_workspace` to view a side conversation beside the main chat. Drag the divider to resize the panes or press `leader z` to zoom the focused pane. (#58992, #59527, #59595)"],
    ["visibility", "The opt-in terminal workspace supports multiple side-chat tabs. Switch between them with the keyboard or mouse, and reopen saved local side chats after restarting Codex. (#59784, #60152, #60181)"],
    ["visibility", "Added custom MCP status line selection and authoring through `/statusline` when `tui_extensions_statusline` is enabled. (#61979, #61988, #62037)"],
    ["visibility", "Follow thread links from search results and transcripts to open saved conversations and nested agents in the terminal. (#62332)"],
    ["visibility", "Use `PageUp` and `PageDown` to read and submit answer choices that are taller than the terminal’s answer area. (#62209)"],
    ["visibility", "Custom status lines can align items left, center, or right, or spread them across the terminal width. (#62569, #62637)"],
    ["visibility", "Review `/diff` beside your chat and open file citations with the entire cited line range highlighted. Supported terminals also preview local Markdown images directly in replies. (#64258, #64211, #64254)"],
    ["visibility", "Configure Unicode keyboard shortcuts and explore modifier combinations and action labels in the shortcut guide. (#65112, #65176)"],
    ["visibility", "Search archived chats from the Agents overview, browse their history, and press `R` to restore them. (#65659, #66184, #66360)"],
    ["visibility", "Compatible terminals can reopen saved local Codex conversations when restoring a pane. (#66383)"],
    ["visibility", "Switch between conversations, side chats, and Command Center tasks while preserving live output and editor state. (#66555, #66565, #66586, #66599)"],
    ["visibility", "Use numeric counts such as `3w` and `2dd` in Vim mode, alongside new `P`, `X`, and `S` bindings. (#66562, #66588)"],
    ["composer", "**Yes, clear context and implement** now hands the full approved plan to the fresh session and keeps the current session open if the handoff fails. (#60763)"],
    ["composer", "Press `Tab` to complete arguments for supported slash commands. For example, `/mcp lo` completes to `/mcp login`. (#62343)"],
    ["composer", "Restore Ctrl+C and Ctrl+D on non-ASCII keyboard layouts in supported terminals. (#65162)"],
    ["composer", "Switching between threads no longer drops parts of streaming replies or sends pending input to the wrong conversation. (#65646, #66239, #66510)"],
    ["composer", "Preserve plugin mentions when recalling, editing, and resubmitting prompts. (#66559)"],
    ["runtime", "Attach recordings when using an audio-capable model. Codex skips confirmed rejected recordings on later turns and uses clip duration to keep more short recordings in context. (#59234, #59268)"],
    ["runtime", "Enable `features.image_generation_animation` to generate or edit animated GIFs with optional frame count and timing controls. (#59073)"],
    ["runtime", "Idle local MCP servers on Windows leave filesystem I/O available to the rest of Codex. (#59726)"],
    ["runtime", "Codex warns when `features.multi_agent` is explicitly configured and points to `agents.enabled` for disabling subagent tools. (#59479)"],
    ["runtime", "The terminal no longer stays busy waiting for MCP servers that a shared app server did not report. (#60280, #60622)"],
    ["runtime", "Plugin marketplace upgrades can reuse Git objects already on disk, reducing repeat downloads. (#60528)"],
    ["runtime", "Added experimental support for using identically named MCP servers across environments. (#60905)"],
    ["runtime", "Fixed MCP OAuth credential races during cancellation, login, and logout. (#60849, #60981)"],
    ["runtime", "Fixed enterprise MCP sign-in for identity providers that issue ID tokens without refresh tokens. (#62129)"],
    ["runtime", "Optional stdio MCP servers with cached tool lists now start on their first tool call by default. (#62366)"],
    ["runtime", "Code Mode now uses gRPC for all host connections. The `code_mode_host_grpc` setting is deprecated. (#62476)"],
    ["runtime", "Codex shares MCP connections by default and supports older local servers that require `initialize` as their first request. (#62552)"],
    ["runtime", "Supported synchronous command and MCP tool hooks can set `onFailure` to `block`. A failed `PreToolUse` check then prevents the tool from running. (#62831)"],
    ["runtime", "Smaller npm packages reduce the download size when installing or updating Codex. (#62643)"],
    ["runtime", "Remote plugin installs and updates verify the digest and signature of signed archives before extracting files. (#63487, #63489)"],
    ["runtime", "The CLI now ships with ripgrep 16.0.0 for file searches. (#63811)"],
    ["runtime", "Legacy MCP servers can connect again when they reject discovery requests over HTTP or stdio. (#65734, #65753, #65754, #65755)"],
    ["runtime", "Windows plugin installations now handle deeply nested repository paths. (#65786)"],
    ["runtime", "Improved startup performance by loading configured plugins concurrently and skipping redundant skill discovery. (#66256, #66483)"],
    ["runtime", "Allow five minutes for loading project instructions, preventing premature timeouts on slow environments. (#66604)"],
    ["rollout", "Choose Auto, Concise, Detailed, or None for reasoning summaries in new chats under **Sessions** in `/config`. OpenAI models default to Auto in the terminal. (#62904, #62905)"],
    ["sandbox", "Preserve directories supplied with `--add-dir` when starting local conversations and respect workspace changes made by other clients. (#65084, #65087)"],
    ["provider-limits", "Codex reports provider errors as soon as they arrive in a response stream and identifies which API spend limit was reached. (#62329, #62356)"],
    ["provider-limits", "View rate limits reported by custom model providers in `/status`. (#65091)"],
  ]) assert.ok(tagLine('codex', line).flags.some(f => f.id === expected), line);
  for (const line of ['Explain how to select WebSocket transport for SSH tunnels', 'Use numeric counts in the benchmark', 'Release notes for external package authors']) {
    assert.deepEqual(tagLine('codex', line).flags, []);
  }
});

test('Codex notes continue past a full page of prereleases', async t => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, {recursive:true,force:true}));
  const other = fakeFetch();
  const fetchImpl = (url, init) => {
    if (!String(url).includes('api.github.com')) return other(url, init);
    const params = new URL(url).searchParams;
    const releases = params.get('page') === '2' ? CODEX_RELEASES :
      Array.from({length:Number(params.get('per_page'))}, () => CODEX_RELEASES[0]);
    return jsonResponse(releases);
  };
  const state = await checkerFor(fixture, {fetchImpl}).check();
  assert.deepEqual(state.providers.codex.notes.sections.map(s => s.version), ['0.153.2','0.153.1']);
});

test('Codex notes recover published tags missing from the paginated list and skip unpublished tags', async t => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  const root = 'https://api.github.com/repos/openai/codex/releases';
  const retrieved = { tag_name: 'rust-v0.153.0', body: '- Recovered stable release.' };
  const fetchImpl = fakeFetch({
    [root + '?per_page=40']: jsonResponse([CODEX_RELEASES[1], CODEX_RELEASES[4]]),
    [root + '/tags/rust-v0.153.0']: jsonResponse(retrieved),
    [root + '/tags/rust-v0.153.1']: jsonResponse({}, { ok: false, status: 404 }),
  });
  const { providers } = await checkerFor(fixture, { fetchImpl }).check();
  const { sections } = providers.codex.notes;
  assert.deepEqual(sections.map(s => s.version), ['0.153.2', '0.153.0']);
  assert.deepEqual(sections[1].lines, ['Recovered stable release.']);
});

test('Codex notes retain listed releases and retry incomplete tag lookups', async t => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  const root = 'https://api.github.com/repos/openai/codex/releases';
  const fetchImpl = fakeFetch({
    [root + '/tags/rust-v0.153.0']: jsonResponse({}, { ok: false, status: 429 }),
  });
  const { providers } = await checkerFor(fixture, { fetchImpl }).check();
  assert.equal(providers.codex.notes.paginated, false);
  assert.deepEqual(providers.codex.notes.sections.map(s => s.version), ['0.153.2', '0.153.1']);
});

// The 0.178.0 and 0.179.0 lines that matched no flag, word for word.
test('codex notes flag Cloud chats, the footer, spending, sidebars and select mode', () => {
  const cases = [
    ['Windows users can now open Cloud chats through the experimental `/agents` integration. In Cloud chats, type `$` to choose uploaded skills, built-in ChatGPT skills, or skills from installed plugins. (#66826, #66867, #66941, #67294)', ['visibility']],
    ['Choose a custom MCP footer from `/statusline` in local chats without enabling an experimental setting or restarting Codex. (#66774)', ['visibility']],
    ['`/status` shows monthly spending for supported providers and gateways. Codex warns you at 70% and 85% of your spending limit. (#66752, #66772, #66783)', ['provider-limits']],
    ['Press `Ctrl+X` then `o` to hide both sidebars and focus on the conversation without losing your draft. (#68006)', ['visibility']],
    ['Use Vim-style motions to copy transcript text and press `Enter` to open links in select mode. (#67780, #67667)', ['visibility', 'composer']],
  ];
  const missing = cases.flatMap(([line, wanted]) => {
    const got = tagLine('codex', line).flags.map((flag) => flag.id);
    return wanted.filter((id) => !got.includes(id)).map((id) => ({ line, id }));
  });
  assert.deepEqual(missing, []);
  const why = tagLine('codex', 'Require separate approval when retrying a sandboxed command without sandbox restrictions. (#67933)').flags.find((flag) => flag.id === 'sandbox').why;
  assert.match(why, /permission mode/);
  assert.doesNotMatch(why, /^Harbor resumes codex with --dangerously-bypass-approvals-and-sandbox/);
});

test('a snapshot and its restore cover the homes Harbor is configured with, wherever they are', async (t) => {
  const fixture = await makeHome();
  t.after(() => fsp.rm(fixture.root, { recursive: true, force: true }));
  const write = async (dir, text) => {
    await fsp.mkdir(path.join(fixture.root, dir), { recursive: true });
    await fsp.writeFile(path.join(fixture.root, dir, 'config.toml'), text);
    return path.join(fixture.root, dir);
  };
  const named = await write('elsewhere/codex-work', 'model = "one"\n');
  const fromEnv = await write('elsewhere/codex-env', 'model = "two"\n');
  const checker = checkerFor(fixture, {
    env: { HARBOR_NPM_PREFIX: fixture.prefix, LOCALAPPDATA: fixture.local, CODEX_HOME: fromEnv },
    // The default home named again is one file, copied once.
    configuredHomes: (id) => (id === 'codex' ? [named, path.join(fixture.home, '.codex')] : []),
  });
  const snapshot = await checker.snapshotConfig('codex', { from: '0.152.1', to: '0.160.0' });
  assert.deepEqual([...snapshot.files].sort(), [
    path.join(fixture.home, '.codex', 'config.toml'), path.join(named, 'config.toml'), path.join(fromEnv, 'config.toml'),
  ].sort());
  await fsp.writeFile(path.join(named, 'config.toml'), 'model = "changed"\n');
  const restored = await checker.restoreConfig('codex', snapshot.id);
  assert.equal(restored.ok, true, JSON.stringify(restored.failed));
  assert.equal(await fsp.readFile(path.join(named, 'config.toml'), 'utf8'), 'model = "one"\n');

  // A manifest naming any other file outside the profile is still refused.
  const manifestFile = path.join(snapshot.dir, 'manifest.json');
  const manifest = JSON.parse(await fsp.readFile(manifestFile, 'utf8'));
  manifest.files[0] = { ...manifest.files[0], source: path.join(fixture.root, 'elsewhere', 'other.txt') };
  await fsp.writeFile(manifestFile, JSON.stringify(manifest));
  const refused = await checker.restoreConfig('codex', snapshot.id);
  assert.match(refused.failed[0].reason, /out-of-bounds/);
  await assert.rejects(fsp.readFile(path.join(fixture.root, 'elsewhere', 'other.txt'), 'utf8'), { code: 'ENOENT' });
});

// The checker keeps the config homes it is told of; the app has to tell it the plans' own.
test('the app names every plan\'s config home to the update checker', () => {
  const main = require('node:fs').readFileSync(path.join(__dirname, '../../src/main/index.js'), 'utf8');
  const named = /createCliUpdateChecker\(\{[\s\S]*?configuredHomes: (\(id\) => .*),\n/.exec(main);
  assert.ok(named, 'configuredHomes is passed');
  const homesOf = new Function('harborConfig', `return ${named[1]};`);
  const profiles = [{ provider: 'codex', configHome: 'D:\\codex-b' }, { provider: 'claude', configHome: 'D:\\claude-b' }];
  assert.deepEqual(homesOf({ profiles })('codex'), ['D:\\codex-b']);
  assert.deepEqual(homesOf(null)('codex'), [], 'before the settings are read');
});
