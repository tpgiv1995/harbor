'use strict';

// Capabilities provider: the read-only enumeration engine behind the command
// bar's capability menu. Given a session id it resolves the session's config
// HOME via the accounts provider, then reads EVERYTHING
// fresh off disk at call time: the model option cache, plugins, mcp server
// names, and the live slash-command / skill surface. Nothing here is cached and
// nothing is hardcoded that can go stale EXCEPT the clearly-labeled
// version-pinned built-in command list. No secrets ever leave this module: MCP
// servers and env-carrying config are reported by NAME only, never value.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { aliasTargetsFrom, createModelCatalog, labelForId, pickerIdsFrom } = require('./model-catalog.js');
const planModels = require('./plan-models.js');
const { legacyConfig } = require('../config/migrate.js');
const { compareVersions } = require('./cli-updates.js');
const { codexHomes, readCodexCache } = require('./codex-model-catalog.js');
const { cursorModelOptions } = require('./cursor-model-catalog.js');
const { CODEX_PERMISSIONS } = require('../../shared/codex-permission.cjs');
const { GEMINI_PERMISSIONS } = require('../../shared/gemini-permission.cjs');
const { codexDefaultPermission, geminiDefaultPermission } = require('../../shared/preferences.cjs');
const { readDir, isFolder, readFrontmatter } = require('./skill-files.js');
const { codexMenu } = require('./codex-commands.js');
const { base, createCommandUses } = require('./command-uses.js');
const { workflowSupport } = require('../../shared/workflow-support.cjs');
const { geminiMenu } = require('./gemini-commands.js');
const { geminiModelOptions, readGeminiCatalog } = require('./gemini-model-catalog.js');
const { resolveGeminiConfigSync } = require('./gemini-config.js');

// The ONE list allowed to go stale: Claude Code's built-in slash commands,
// written against v2.1.214 and re-checked against the v2.1.284 binary on
// 2026-09-28. /rate-limit-options is now visible to subscribers. The previous
// pass dropped three rows the CLI no longer offers: /agents
// (registered as "(removed)" and hidden from the menu since 2.1.281), and
// /review and /vim. The latter has a hidden compatibility registration in
// 2.1.284; vim is a /config setting now. Labeled 'built-in' in the menu so its
// provenance is obvious.
const BUILTIN_COMMANDS = [
  ['/model', 'Switch this session’s model'],
  ['/effort', 'Set reasoning effort (low..max)'],
  ['/permissions', 'View or change permission mode'],
  ['/clear', 'Clear the conversation'],
  ['/compact', 'Compact the conversation to reclaim context'],
  ['/config', 'Open settings'],
  ['/fast', 'Toggle fast mode (direct-API auth only)'],
  ['/output-style', 'Change the output style'],
  ['/mcp', 'Manage MCP servers'],
  ['/init', 'Generate a CLAUDE.md for this project'],
  ['/resume', 'Resume a past session'],
  ['/status', 'Show account and session status'],
  ['/rate-limit-options', 'Manage usage-limit options (subscription accounts)'],
  ['/login', 'Sign in'],
  ['/logout', 'Sign out'],
  ['/help', 'Show help'],
];

// The SEED model list: the floor the menus can never fall below. The live
// list comes from the model catalog, which scans the INSTALLED Claude CLI
// binary (the consumer that actually accepts these ids) and merges what it
// finds over this seed, so a new model release lands in the menus on the next
// refresh without a code change (built after Opus 5 shipped 2026-07-24 and
// Harbor's hand-pinned list missed it).
//
// `beyondAlias: true` marks an id the installed CLI runs by full name before
// its binary knows it (2026-12-21, Opus 5.6 and Sonnet 5.6 on CLI 2.1.321: the
// CLI's served model catalog and server pricing carry them, so `--model
// claude-opus-5-6` ran with 1M context and xhigh/max effort), while the family
// alias still starts the older model (`opus` launched claude-opus-5-5). Such an
// id is offered under the versions list but never labels the family row until
// a scan finds it in the binary, which is when the alias moves too.
const MODEL_VERSION_SEED = [
  { id: 'claude-opus-5-6', label: 'Opus 5.6', family: 'opus', beyondAlias: true },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', family: 'opus' },
  { id: 'claude-opus-5', label: 'Opus 5', family: 'opus' },
  { id: 'claude-opus-4-8', label: 'Opus 4.8', family: 'opus' },
  { id: 'claude-opus-4-7', label: 'Opus 4.7', family: 'opus' },
  { id: 'claude-opus-4-6', label: 'Opus 4.6', family: 'opus' },
  { id: 'claude-opus-4-5', label: 'Opus 4.5', family: 'opus' },
  { id: 'claude-opus-4-1', label: 'Opus 4.1', family: 'opus' },
  { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', family: 'sonnet', beyondAlias: true },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', family: 'sonnet' },
  { id: 'claude-sonnet-5', label: 'Sonnet 5', family: 'sonnet' },
  { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', family: 'sonnet' },
  { id: 'claude-sonnet-4-5', label: 'Sonnet 4.5', family: 'sonnet' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', family: 'haiku' },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5', family: 'haiku' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', family: 'fable' },
  { id: 'claude-fable-5-1', label: 'Fable 5.1', family: 'fable' },
  { id: 'claude-fable-5', label: 'Fable 5', family: 'fable' },
];

// Codex's model catalog. Codex writes `$CODEX_HOME/models_cache.json` (each entry
// carries `slug`, `display_name`, and a `visibility` flag) and refreshes it on
// use, so the offerable codex model list is DISCOVERED from the launch home
// rather than hand-pinned, the same posture as the Claude model catalog
// above. A hand-pinned list goes stale the moment codex ships a new family and
// then 400s: `gpt-5.6` was pinned here and is rejected as "not supported when
// using Codex with a ChatGPT account" on the 0.151 line. Only `visibility: "list"`
// entries are user-facing (`gpt-reserve` / `codex-auto-review` are hidden
// internals). The DEFAULT row is always codex's own default; named slugs come
// from the cache, falling back to the current frontier slug when that cache
// is absent so a first launch still has a valid option. The fallback must be a
// model with NO migration target in the bundled catalog (2026-09-30): with no
// cache, bin/harbor-bin.cjs has no pair to acknowledge, so a slug carrying an
// `upgrade` (gpt-5.6-sol has pointed at gpt-6-sol since 0.157.0) opens codex's
// migration screen, which eats the first message. gpt-6-sol is listed with no
// upgrade from 0.157.0 through 0.159.2; gpt-6.1-sol only exists from 0.159.1.
const CODEX_MODEL_FALLBACK = [{ value: 'gpt-6-sol', label: 'GPT-6-Sol' }];

// Codex reasoning levels are DISCOVERED from the same models_cache.json, so a
// codex release that adds a level surfaces without a code change: the 0.151 line
// added `max` and `ultra` above the old low/medium/high/xhigh set, which this
// menu was pinned to and had gone stale against. Since 2026-09-20 each model
// carries its own levels; the highest-priority listed model supplies Default.
// Read supported_reasoning_levels (the cache stores them as
// `{ effort, description }` objects, but tolerate a bare string). The hardcoded
// floor stands when no codex home or cache is present, the same seed/floor
// posture as the model list.
const CODEX_EFFORT_FLOOR = ['low', 'medium', 'high', 'xhigh'];

function installedCatalogVersion(bin, {env = process.env, homedir = require('node:os').homedir} = {}) {
  if (env.HARBOR_CODEX_VERSION) return env.HARBOR_CODEX_VERSION;
  if (env.HARBOR_CODEX_BIN || (bin && bin !== 'codex')) return null;
  try {
    const file = env.HARBOR_CLI_UPDATES_FILE || path.join(homedir(), '.harbor', 'cli-updates.json');
    return JSON.parse(fs.readFileSync(file, 'utf8')).providers?.codex?.installed;
  } catch { return null; }
}
function codexOptions(home, version) {
  const cache = readCodexCache(home);
  // The desktop app and npm CLI share this file. A future client's model can
  // reach the picker even when the service will refuse it to the current CLI.
  const ahead = version && cache?.client_version && compareVersions(cache.client_version, version) > 0;
  const listed = (Array.isArray(cache?.models) ? cache.models : [])
    .filter((m) => !ahead && m && typeof m.slug === 'string' && m.visibility === 'list');
  const effortsByModel = {};
  const defaultEffortsByModel = {};
  if (!Array.isArray(cache?.models)) {
    for (const model of CODEX_MODEL_FALLBACK) effortsByModel[model.value] = [...CODEX_EFFORT_FLOOR];
  }
  for (const model of listed) {
    const levels = (Array.isArray(model.supported_reasoning_levels) ? model.supported_reasoning_levels : [])
      .map((level) => typeof level === 'string' ? level : level?.effort)
      .filter((level) => typeof level === 'string' && level);
    defaultEffortsByModel[model.slug] = model.default_reasoning_level;
    effortsByModel[model.slug] = Array.isArray(model.supported_reasoning_levels)
      ? [...new Set(levels.length ? levels : [model.default_reasoning_level].filter(Boolean))]
      : [...CODEX_EFFORT_FLOOR];
  }
  // The CLI honors the top-level model in the selected home before catalog priority.
  let savedModel;
  try {
    const top = fs.readFileSync(path.join(home, 'config.toml'), 'utf8').split(/^\s*\[/m)[0];
    savedModel = /^\s*model\s*=\s*["']([\w.-]+)["']/m.exec(top)?.[1];
  } catch { /* A new home can have a catalog without a config. */ }
  const primary = savedModel ? listed.find(model => model.slug === savedModel) : [...listed].sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity))[0];
  const efforts = effortsByModel[primary?.slug] || (savedModel || ahead ? [] : [...CODEX_EFFORT_FLOOR]);
  return {
    // An explicit provider can invalidate its catalog to an empty models array.
    // Preserve that absence instead of offering a bundled OpenAI model there.
    models: [{ value: 'default', label: 'Codex default' }, ...(Array.isArray(cache?.models)
      ? listed.map((m) => ({ value: m.slug, label: m.display_name || m.slug })) : CODEX_MODEL_FALLBACK)],
    defaultModel: 'default',
    defaultEffort: primary?.default_reasoning_level || 'medium',
    defaultEffortsByModel,
    efforts, effortsByModel: { ...effortsByModel, default: efforts },
  };
}

let activeModelCatalog;

function configureModelCatalog(config = legacyConfig()) {
  activeModelCatalog = createModelCatalog({
    seedIds: MODEL_VERSION_SEED.map((m) => m.id),
    beyondAliasIds: MODEL_VERSION_SEED.filter((m) => m.beyondAlias).map((m) => m.id),
    cacheFile: process.env.HARBOR_MODEL_CACHE_FILE
      || path.join(config.paths.cacheDir, 'claude-models.json'),
  });
  return activeModelCatalog;
}

configureModelCatalog();
const modelCatalog = {
  families: (...args) => activeModelCatalog.families(...args),
  versions: (...args) => activeModelCatalog.versions(...args),
  refresh: (...args) => activeModelCatalog.refresh(...args),
};

// Family aliases the CLI accepts as the argument to /model, labeled with each
// family's current flagship. Live views: always read through the catalog.
const MODEL_FAMILIES = modelCatalog.families();
const MODEL_VERSIONS = modelCatalog.versions();

const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_NOTE = 'Higher effort levels are restricted by your organization';
const FAST_MODE_UNAVAILABLE = 'Fast mode: unavailable on subscription auth';

// What a plan has beyond the others (plan-models.js): its verified-only models, and the badge its models carry.
const planRows = (plan) => plan.mythos.map((id) => ({ id, label: labelForId(id), family: 'mythos', switchable: true }));
// A row can be an alias, so the model it starts is found by the name it shows.
const badged = (rows, versions, plan) => rows.map((row) => {
  const hint = plan.badges[versions.find((version) => version.label === row.label)?.id];
  return hint ? { ...row, hint } : row;
});
function claudeForPlan(claude, plan) {
  const own = planRows(plan);
  const modelVersions = [...claude.modelVersions, ...own];
  return {
    ...claude,
    models: badged([...claude.models, ...own.slice(0, 1).map(({ id, label }) => ({ value: id, label }))], modelVersions, plan),
    modelVersions,
  };
}

function newSessionOptions(rawConfig, deps = {}) {
  // Forensics for the profile-order incident (2026-08-13): the fallback below
  // silently substitutes DISCOVERY-ordered profiles (alphabetical, palette
  // colours) for the user's saved config whenever a caller passes nothing,
  // which is exactly the wrong rendering Pat keeps seeing. If it ever fires
  // inside the app, this names the caller. (Was a default parameter, which
  // could fire without leaving any trace at all.)
  const config = rawConfig || legacyConfig();
  // Not from the Node test runner: specs call this with no config on purpose,
  // and their 286 lines were the only "discovery default fired" entries the
  // real log held (2026-11-09).
  if (!rawConfig && !process.env.NODE_TEST_CONTEXT) {
    try {
      const os = require('node:os');
      const fsSync = require('node:fs');
      const dir = path.join(os.homedir(), '.cache', 'harbor');
      fsSync.mkdirSync(dir, { recursive: true });
      fsSync.appendFileSync(path.join(dir, 'config-load.log'), `${JSON.stringify({
        at: new Date().toISOString(),
        pid: process.pid,
        branch: 'newSessionOptions-DISCOVERY-DEFAULT',
        stack: new Error('discovery default fired').stack,
      })}\n`);
    } catch { /* never break the caller */ }
  }
  const configured = config.providers || {};
  const homes = codexHomes(config.profiles, deps);
  const version = installedCatalogVersion(configured.codex?.bin, deps);
  const catalogs = new Map(homes.map(home => [home, codexOptions(home, version)]));
  const catalogsByProfile = Object.fromEntries((config.profiles || [])
    .filter(profile => profile.provider === 'codex' && catalogs.has(profile.configHome))
    .map(profile => [profile.id, catalogs.get(profile.configHome)]));
  // The family rows (the favourites at the top of the model list) launch the
  // NEWEST model the installed CLI runs. Normally that is the bare alias; when
  // the newest is a beyondAlias id the alias does not start yet (Opus 5.6 and
  // Sonnet 5.6 on CLI 2.1.321, 2026-12-21: Sonnet 5.6 is preferred over Sonnet
  // 5.5), the row carries the full id, plus the alias as liveValue for
  // a switch inside a running session, where the CLI refuses the full id.
  const claudeVersions = modelCatalog.versions();
  const registry = {
      claude: {
        defaultModel: 'default',
        modelVersions: claudeVersions,
        models: [
          { value: 'default', label: 'Account default' },
          ...modelCatalog.families().map(({ alias, label, family }) => {
            const newest = claudeVersions.find((v) => v.family === family);
            return newest && newest.switchable === false
              ? { value: newest.id, label: newest.label, liveValue: alias, liveLabel: label }
              : { value: alias, label };
          }),
        ],
        efforts: ['default', ...EFFORT_LEVELS],
      },
      // Codex model list is DISCOVERED from a configured codex home's
      // models_cache.json (see codexModelOptions); the DEFAULT row is always
      // codex's own default, correct on every install, with the cache's
      // visibility:"list" slugs offered below it. It used to be hand-pinned and
      // carried `gpt-5.6`, which 400s as "not supported ... ChatGPT account".
      codex: {
        defaultModel: 'default',
        ...catalogs.get(homes[0]),
        catalogsByProfile,
        // Launch-time permission modes; which one is lit follows Preferences.
        permissions: CODEX_PERMISSIONS,
        defaultPermission: codexDefaultPermission(config.preferences),
      },
      cursor: {
        defaultModel: 'default',
        models: cursorModelOptions(config.paths?.cacheDir && path.join(config.paths.cacheDir, 'cursor-models.json')),
        efforts: [],
      },
    };
  registry.claude.catalogsByProfile = Object.fromEntries((config.profiles || [])
    .filter((profile) => (profile.provider || 'claude') === 'claude')
    .map((profile) => [profile.id, planModels.of(profile.configHome)])
    .filter(([, plan]) => plan.mythos.length || plan.access)
    .map(([id, plan]) => [id, claudeForPlan(registry.claude, plan)]));
  // GEMINI IS OFFERED ONLY WHERE ITS CLI IS (2026-11-23): the other three have a bare name a PATH lookup can still
  // fail on, but a Gemini row for a machine with no agy would be a launch button that dies. The ONE resolver
  // (gemini-config.js) decides, the same one bin/ai launches with and the plans dropdown reads; a user who turned the
  // provider off in config stays off. Models are agy's own families (gemini-model-catalog.js), Default first.
  const gemini = configured.gemini?.enabled === false ? null : (deps.resolveGemini || resolveGeminiConfigSync)({
    env: deps.env, home: deps.homedir ? deps.homedir() : undefined, platform: deps.platform, configuredBin: configured.gemini?.bin,
  });
  if (gemini) {
    const file = config.paths?.cacheDir && path.join(config.paths.cacheDir, 'gemini-models.json');
    const catalog = file ? readGeminiCatalog(file) : {};
    const options = geminiModelOptions(file, null, catalog);
    options.catalogsByProfile = Object.fromEntries((config.profiles || []).filter(p => p.provider === 'gemini')
      .map(p => [p.id, geminiModelOptions(file, p.configHome, catalog)]));
    registry.gemini = { defaultModel: 'default', ...options, permissions: GEMINI_PERMISSIONS, defaultPermission: geminiDefaultPermission(config.preferences) };
  }
  for (const [id, provider] of Object.entries(registry)) {
    if (configured[id]?.enabled === false) delete registry[id];
    else if (id === 'gemini') provider.bin = gemini.bin;
    else provider.bin = configured[id]?.bin || (id === 'cursor' ? 'cursor-agent' : id);
  }
  // textColor is optional (a dark plan colour fills the badge and the letter
  // takes this colour; profileStyle in renderer/profiles.cjs), so it is passed
  // only when set and an ordinary profile's shape is unchanged.
  const profiles = (config.profiles || []).map(({
    id, label, letter, color, textColor, provider, configHome, isDefault,
  }) => ({
    id, label, letter, color, ...(textColor ? { textColor } : {}),
    provider: provider || 'claude', configHome: configHome || null, isDefault,
    ...(planModels.of(configHome).access ? { access: planModels.of(configHome).access } : {}),
  }));
  const profilesByProvider = {};
  const defaultProfiles = {};
  for (const provider of Object.keys(registry)) {
    profilesByProvider[provider] = profiles.filter((profile) => profile.provider === provider);
    const preferred = profilesByProvider[provider].find((profile) => profile.isDefault)
      || profilesByProvider[provider][0]
      || null;
    defaultProfiles[provider] = preferred?.id || null;
    registry[provider].profiles = profilesByProvider[provider];
    registry[provider].defaultProfile = defaultProfiles[provider];
  }
  return {
    accounts: profiles.map(({ id }) => id),
    profiles,
    profilesByProvider,
    defaultProfiles,
    providers: registry,
    defaults: config.newSessionDefaults || { provider: 'claude', model: 'opus', effort: 'xhigh' },
    // The user's OWN quick commands. The command bar's Workflows section used to
    // be four hardcoded buttons naming the author's own slash commands, and
    // since workflows now ship EMPTY (a workflow is a command that exists in
    // somebody's config home, so there is no default that is right for two
    // people) every one of them threw "unknown workflow" for anybody else.
    workflows: (config.workflows || [])
      .filter((workflow) => workflow && workflow.id)
      .map(preset => ({ id: preset.id, label: preset.label || preset.command || preset.id, ...workflowSupport(preset) })),
  };
}

async function readJson(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function markdownCommands(dir, { source, namespace = null } = {}) {
  const entries = await readDir(dir);
  const out = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
    const base = ent.name.slice(0, -3);
    const description = (await readFrontmatter(path.join(dir, ent.name)))?.description || null;
    out.push({
      name: namespace ? `/${namespace}:${base}` : `/${base}`,
      source,
      description,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Skills live one dir deep, each with a SKILL.md; the dir name is the invocable
// name. Plugin skills namespace as plugin:skill to match the CLI surface.
async function skillCommands(skillsDir, { namespace = null } = {}) {
  const entries = await readDir(skillsDir);
  const out = [];
  for (const ent of entries) {
    if (!await isFolder(skillsDir, ent, { followLinks: true })) continue;
    const front = await readFrontmatter(path.join(skillsDir, ent.name, 'SKILL.md'));
    if (!front) continue; // a folder with no SKILL.md is not a skill
    out.push({
      name: namespace ? `/${namespace}:${ent.name}` : `/${ent.name}`,
      source: 'skill',
      description: front.description,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// The active install record for a plugin key. installed_plugins records an
// array per key; prefer the one that actually points somewhere on disk.
function activeInstall(records) {
  if (!Array.isArray(records) || !records.length) return null;
  return records.find((r) => r && r.installPath) || records[0];
}

async function enumeratePlugins(home, settings) {
  const installed = await readJson(path.join(home, 'plugins', 'installed_plugins.json'));
  const enabledMap = (settings && settings.enabledPlugins) || {};
  const plugins = [];
  const map = (installed && installed.plugins) || {};
  for (const key of Object.keys(map).sort()) {
    const [name, marketplace = null] = key.split('@');
    const rec = activeInstall(map[key]);
    plugins.push({
      name,
      marketplace,
      version: rec?.version || null,
      installPath: rec?.installPath || null,
      enabled: enabledMap[key] === true,
    });
  }
  return plugins;
}

// A local command list is an opt-in shared by both clients. Only the names and
// descriptions travel. A shared prompt is never a CLI capability: first commands,
// workflows, and older clients must not mistake one for a native slash command.
//
// The list stands in the order of use (command-uses.js), and a skill or command of this session's own that is typed
// often stands in it too: the ones typed most were not in the shared list at all.
const OFTEN = 3; // times in the last 90 days
const brief = (text) => {
  const first = String(text || '').split(/(?<=[.!?])\s/)[0];
  return first.length <= 110 ? first : first.slice(0, 110).replace(/[\s,;:.-]+\S*$/, '') + '…';
};
async function withSharedCommands(menu, configFile, uses) {
  if (!configFile || !['claude', 'codex', 'gemini', 'cursor'].includes(menu.provider || 'claude')) return menu;
  const file = path.join(path.dirname(configFile), 'shared-commands.json');
  const doc = await readJson(file);
  if (doc?.version !== 1 || !Array.isArray(doc.commands)) return menu;
  const claude = !menu.provider || menu.provider === 'claude';
  const own = new Set(menu.commands.filter(c => c.source === 'user').map(c => c.name));
  const seen = new Set();
  const sharedCommands = [];
  for (const row of doc.commands) {
    if (typeof row?.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(row.name)) continue;
    const name = '/' + row.name;
    if (seen.has(name.toLowerCase()) || (claude && !own.has(name))) continue;
    seen.add(name.toLowerCase());
    sharedCommands.push({ name, source: claude ? 'user' : 'shared',
      description: typeof row.description === 'string' ? row.description : '' });
  }
  if (!sharedCommands.length) return menu;
  const used = await uses?.counts().catch(() => null);
  if (!used) return { ...menu, sharedCommands };
  for (const row of menu.commands) {
    const key = '/' + base(row.name);
    if (row.source === 'built-in' || seen.has(key) || used(row.name).recent < OFTEN) continue;
    seen.add(key);
    sharedCommands.push({ name: row.name, source: row.source, description: brief(row.description) });
  }
  const count = new Map(sharedCommands.map((row) => [row, used(row.name)]));
  sharedCommands.sort((a, b) => count.get(b).recent - count.get(a).recent || count.get(b).all - count.get(a).all);
  return { ...menu, sharedCommands, commandsByUse: count.get(sharedCommands[0]).all > 0 };
}

function createCapabilitiesProvider(deps = {}) {
  const accounts = deps.accounts;
  if (!accounts || typeof accounts.resolveSession !== 'function') {
    throw new TypeError('capabilities provider requires an accounts provider with resolveSession(id)');
  }
  const uses = deps.commandUses || (deps.profiles ? createCommandUses({ homes: () => [
    ...['.claude', '.codex'].map((name) => path.join((deps.homedir || os.homedir)(), name)),
    ...deps.profiles().filter((p) => ['claude', 'codex'].includes(p.provider || 'claude')).map((p) => p.configHome),
  ] }) : null);

  // Static scaffolding present regardless of whether a home resolves; the
  // live/per-home lists are layered on when a home is known.
  const staticShell = () => ({
    models: {
      cached: [],
      families: modelCatalog.families(),
      versions: modelCatalog.versions(),
    },
    effort: { levels: [...EFFORT_LEVELS], note: EFFORT_NOTE },
    fastMode: { available: false, reason: FAST_MODE_UNAVAILABLE },
    dynamicWorkflow: {
      keyword: 'ultracode',
      note: 'Inserts the ultracode keyword; the next prompt opts into multi-agent workflow orchestration.',
    },
    plugins: [],
    mcpServers: [],
    commands: BUILTIN_COMMANDS.map(([name, description]) => ({ name, source: 'built-in', description })),
  });

  // Another provider's session never gets Claude's menu: same field shape, so no
  // consumer breaks, and nothing in it that its own CLI does not have.
  //
  // A Codex window's rows come from codex-commands.js, a Gemini window's from gemini-commands.js (2026-12-31). Models and
  // efforts of both are in the new-session registry. `provider` says which it is, and the surfaces that only mean
  // something for Claude gate on it.
  const otherShell = (provider, { sessionId, account = null, home = null, cwd = null }) => ({
    sessionId,
    provider,
    account,
    home,
    cwd,
    models: { cached: [], families: [], versions: [] },
    effort: { levels: [], note: null },
    fastMode: { available: false, reason: `Fast mode is not offered for ${provider === 'gemini' ? 'Gemini' : provider === 'codex' ? 'Codex' : 'Cursor'} sessions` },
    dynamicWorkflow: { keyword: '', note: '' },
    plugins: [],
    mcpServers: [],
    commands: [],
  });

  // `hints` is what the window asking knows ({ provider, profileId, cwd }): a new
  // Codex window has no record of its own yet. The record outranks them.
  const get = async (sessionId, hints = {}) => {
    let resolved = null;
    try {
      resolved = await accounts.resolveSession(sessionId, hints || {});
    } catch {
      resolved = null;
    }
    const provider = resolved?.meta?.provider || resolved?.provider || hints?.provider || 'claude';
    const account = resolved?.account || null;
    const home = resolved?.home || null;
    const cwd = resolved?.meta?.cwd || (!sessionId && typeof hints?.cwd === 'string' && path.isAbsolute(hints.cwd) ? hints.cwd : null);
    if (provider !== 'claude') {
      const folder = cwd || (typeof hints?.cwd === 'string' && path.isAbsolute(hints.cwd) ? hints.cwd : null);
      const shell = otherShell(provider, { sessionId, account, home, cwd: folder });
      if (provider === 'codex') return { ...shell, ...await codexMenu({ codexHome: home, cwd: folder, homedir: deps.homedir }) };
      if (provider === 'gemini') {
        const { lastGeminiPermission, lastGeminiDirs } = require('./gemini-launch.js');
        const { CONVERSATION_ID_RE } = require('./gemini-status-tee.cjs');
        const reopen = CONVERSATION_ID_RE.test(sessionId)
          ? { permission: lastGeminiPermission(sessionId, deps), addDirs: lastGeminiDirs(sessionId, deps) } : null;
        return { ...shell, reopen, ...await geminiMenu({ accountRoot: home, cwd: folder, homedir: deps.homedir }) };
      }
      return shell;
    }

    const result = {
      sessionId,
      account,
      home,
      cwd,
      ...staticShell(),
    };
    // A session the index could not place keeps the shell below, but its model
    // rows still follow the default plan's settings, never the bare CLI table.
    const settingsHome = home || accounts.defaultHome;
    const settings = settingsHome ? await readJson(path.join(settingsHome, 'settings.json')) : null;

    // The family rows are typed as `/model <alias>` into this session, so they
    // name what THIS home's aliases start.
    result.models.families = modelCatalog.families(aliasTargetsFrom(settings?.env));
    // The pinned rows are typed as `/model <id>`: the ones this home teaches its
    // CLI are offered too (2026-12-22: Sonnet 5.6 missing from the picker).
    result.models.versions = modelCatalog.versions(pickerIdsFrom(settings));
    if (!home) return result;

    const plan = await planModels.read(home);
    const own = planRows(plan);
    result.models.versions.push(...own);
    result.models.families = badged([...result.models.families, ...own.slice(0, 1).map(({ id, label, family }) => ({ alias: id, label, family }))],
      result.models.versions, plan);

    const claudeJson = await readJson(path.join(home, '.claude.json'));

    // (1) Live model option cache (currently carries Fable). Value -> id,
    // keeping label/description for the row.
    const cache = Array.isArray(claudeJson?.additionalModelOptionsCache)
      ? claudeJson.additionalModelOptionsCache
      : [];
    // `disabled` rides along: the server can push placeholder rows an older CLI
    // must not switch to (2026-12-21 on 2.1.321: "cc-update-required-1",
    // "Opus 5.6 (disabled)", "Update to 2.1.354+ to use Opus 5.6"); a click
    // would type `/model cc-update-required-1` into the session.
    result.models.cached = cache
      .filter((o) => o && typeof o.value === 'string')
      .map((o) => ({ id: o.value, label: o.label || o.value, description: o.description || null, disabled: o.disabled === true }));

    // (4) Fast mode: subscription (OAuth) auth cannot use /fast; an API-authed
    // home can. Honest disabled row rather than a dead toggle.
    const subscriptionAuth = Boolean(claudeJson?.oauthAccount?.emailAddress);
    result.fastMode = subscriptionAuth
      ? { available: false, reason: FAST_MODE_UNAVAILABLE }
      : { available: true, reason: null };

    // (6) Plugins (all installed, enabled flag from settings) + MCP server
    // names (config-declared plus plugin-provided). Names only.
    const plugins = await enumeratePlugins(home, settings);
    result.plugins = plugins.map((p) => ({
      name: p.name,
      marketplace: p.marketplace,
      version: p.version,
      enabled: p.enabled,
    }));

    const mcpNames = new Set(Object.keys((claudeJson && claudeJson.mcpServers) || {}));
    for (const p of plugins) {
      if (!p.enabled || !p.installPath) continue;
      const pluginMcp = await readJson(path.join(p.installPath, '.mcp.json'));
      const servers = pluginMcp?.mcpServers || pluginMcp;
      if (servers && typeof servers === 'object') {
        for (const name of Object.keys(servers)) mcpNames.add(name);
      }
    }
    result.mcpServers = [...mcpNames].sort();

    // (7) Live slash-command surface, read fresh: built-ins, home commands,
    // project commands, enabled-plugin commands (namespaced), and skills.
    const commands = [...result.commands];
    commands.push(...await markdownCommands(path.join(home, 'commands'), { source: 'user' }));
    if (cwd) {
      commands.push(...await markdownCommands(path.join(cwd, '.claude', 'commands'), { source: 'project' }));
    }
    for (const p of plugins) {
      if (!p.enabled || !p.installPath) continue;
      commands.push(...await markdownCommands(path.join(p.installPath, 'commands'), {
        source: 'plugin',
        namespace: p.name,
      }));
    }
    commands.push(...await skillCommands(path.join(home, 'skills')));
    for (const p of plugins) {
      if (!p.enabled || !p.installPath) continue;
      commands.push(...await skillCommands(path.join(p.installPath, 'skills'), { namespace: p.name }));
    }
    // De-dupe by name, first occurrence wins (built-ins/user take precedence).
    const seen = new Set();
    result.commands = commands.filter((c) => {
      if (seen.has(c.name)) return false;
      seen.add(c.name);
      return true;
    });

    return result;
  };

  return { get: async (sessionId, hints) => withSharedCommands(await get(sessionId, hints), deps.configFile, uses) };
}

module.exports = {
  configureModelCatalog,
  createCapabilitiesProvider,
  BUILTIN_COMMANDS,
  MODEL_FAMILIES,
  MODEL_VERSIONS,
  MODEL_VERSION_SEED,
  EFFORT_LEVELS,
  newSessionOptions,
  modelCatalog,
};
