'use strict';

const VERSION = 1;

const SCHEMA = Object.freeze({
  version: VERSION,
  setup: { completed: false, completedAt: null, appVersion: null },
  platform: { os: null, shell: null },
  profiles: [{
    id: 'personal',
    label: 'Personal',
    letter: 'P',
    color: '#437FFE',
    provider: 'claude',
    configHome: null,
    email: null,
    isDefault: false,
  }],
  providers: {
    claude: { enabled: true, bin: 'claude' },
    codex: { enabled: true, bin: 'codex' },
    cursor: { enabled: true, bin: 'cursor-agent' },
    // Gemini (Google's Antigravity CLI) ships UNDECIDED (null), never a persisted false: deriveDefaults makes it true when
    // the CLI resolves on this machine (providers/gemini-config.js) and leaves it null when it does not, so installing
    // agy later turns it on at the next load. Only a user's own boolean is ever kept. The resolved path is copied into
    // `bin` (the setup wizard validates every enabled provider's bin), and gemini.json outranks it, so a re-pin there
    // still moves every reader.
    gemini: { enabled: null, bin: null },
  },
  // projectIconsDir stays null by default and is resolved against the Electron
  // userData directory at use, which keeps it correct on all three platforms
  // instead of hardcoding one OS's config path here.
  // tasksFile follows projectIconsDir: null by default, resolved against the
  // Electron userData directory at use, so it lands in the right place on every
  // platform instead of hardcoding one OS's config path here.
  // notesFile follows tasksFile: null by default, resolved against the Electron
  // userData directory at use.
  // boardsDir is null by default and resolves to <userData>/boards at use.
  paths: {
    projectsDir: null,
    cacheDir: null,
    delegateStateDir: null,
    binDir: null,
    projectIconsDir: null,
    tasksFile: null,
    notesFile: null,
    boardsDir: null,
  },
  // WORKFLOWS SHIP EMPTY, and this used to ship one: `/acclimate`, a slash
  // command from the author's own config home. `migrate.js` already states the
  // rule ("there is no such thing as a default one that is right for two
  // different people") and `legacyConfig()` already honoured it, but the SCHEMA
  // default sat underneath both, so every path that falls back to bare defaults
  // handed out that command. The wizard masks it on a normal first run; a config
  // file that fails to parse does not, and that path reaches a user who already
  // had workflows of their own.
  workflows: [],
  orchestration: {
    enabled: true,
    launcher: null,
    researchCommand: '/orchestrate-research',
    executionCommand: '/orchestrate-execution',
    stateDir: null,
  },
  newSessionDefaults: { provider: 'claude', model: 'opus', effort: 'xhigh' },
  // Whether another program on this machine may open Claude sessions here
  // (`enabled`), and also type into ones that are open (`allowTyping`). See
  // main/control-intent.js and docs/CONFIGURATION.md.
  control: { enabled: false, allowTyping: false },
  // Opt-in preferences, every one OFF by default (shared/preferences.cjs owns
  // what each means; the setup wizard's Preferences card sets them).
  preferences: {
    claudeAutoMode: false,
    claudeTerminalInput: false,
    codexAutoMode: false,
    geminiAutoMode: false,
    resumeKeepsMode: false,
    turnCards: false,
    promptSuggestions: false,
    notifications: false,
    hideContents: 'off',
    contentProtection: false,
    theme: 'default',
    firstCommand: '',
    usageDebugLog: false,
  },
});

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mergeConfig(base, supplied) {
  if (!isObject(supplied)) return structuredClone(base);
  const result = {};
  for (const key of new Set([...Object.keys(base), ...Object.keys(supplied)])) {
    const fallback = base[key];
    const value = supplied[key];
    if (value === undefined) result[key] = structuredClone(fallback);
    else if (isObject(fallback) && isObject(value)) result[key] = mergeConfig(fallback, value);
    else result[key] = structuredClone(value);
  }
  return result;
}

function validateConfig(config) {
  if (!isObject(config)) throw new TypeError('config root must be an object');
  if (config.version !== VERSION) throw new TypeError(`unsupported config version: ${config.version}`);
  if (!Array.isArray(config.profiles) || config.profiles.length === 0) {
    throw new TypeError('config profiles must be a non-empty ordered list');
  }
  const ids = new Set();
  for (const profile of config.profiles) {
    if (!isObject(profile) || typeof profile.id !== 'string' || !profile.id) {
      throw new TypeError('every profile requires a non-empty string id');
    }
    if (ids.has(profile.id)) throw new TypeError(`duplicate profile id: ${profile.id}`);
    ids.add(profile.id);
    for (const field of ['label', 'letter', 'color', 'provider', 'configHome']) {
      if (typeof profile[field] !== 'string' || !profile[field]) {
        throw new TypeError(`profile ${profile.id} requires ${field}`);
      }
    }
    // profile.textColor is optional and deliberately NOT validated here: it only
    // decorates a badge, and profileStyle (renderer/profiles.cjs) ignores any
    // value that is not #rrggbb, so a hand-edit typo costs the look, never the
    // whole config.
    if (profile.email !== null && typeof profile.email !== 'string') {
      throw new TypeError(`profile ${profile.id} email must be a string or null`);
    }
    if (typeof profile.isDefault !== 'boolean') {
      throw new TypeError(`profile ${profile.id} isDefault must be boolean`);
    }
  }
  if (!Array.isArray(config.workflows)) throw new TypeError('config workflows must be an ordered list');
  for (const workflow of config.workflows) {
    if (!isObject(workflow) || typeof workflow.id !== 'string' || !workflow.id) {
      throw new TypeError('every workflow requires a non-empty string id');
    }
  }
  return config;
}

module.exports = { VERSION, SCHEMA, mergeConfig, validateConfig };
