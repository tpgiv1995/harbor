'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { folderKey } = require('./gemini-config.js');
const { jwtClaims } = require('./plan-usage.js');

function profilesToHomes(profiles = []) {
  return Object.fromEntries(profiles.map((profile) => [profile.id, profile.configHome]));
}

// A Codex home's signed-in account. Codex keeps no email in config.toml, but
// its `auth.json` carries the ChatGPT login's OpenID `id_token`, whose claims
// name the account (the same read plan-usage.js already does for the title-bar
// menu). Only the `email` claim leaves this function: the token is decoded in
// memory and never logged, returned or forwarded. An API-key login has no
// id_token and honestly answers null.
async function readCodexAccountEmail(home, readFile = fs.readFile) {
  if (!home) return null;
  try {
    const auth = JSON.parse(await readFile(path.join(home, 'auth.json'), 'utf8'));
    const email = jwtClaims(auth?.tokens?.id_token).email;
    return typeof email === 'string' && email ? email : null;
  } catch {
    return null;
  }
}

// A brand-new session has no transcript yet, so the indexer cannot find it and
// sessionMeta throws. Without a home the command bar's slash menu fell back to
// built-ins only (2026-10-05). Fall back to the profile the launch flow passed
// as `--home`, then, for a session the index has never seen, to the default
// profile. An indexed session the index could not attribute stays null.
//
// A PLAN ANSWERS FOR ITS OWN PROVIDER ONLY. A Codex window used to resolve to the
// default Claude plan, so its menus were Claude's; an indexed Codex session names
// its plan as `profileId`/`configHome`, never `home`, so it resolved to nothing.
// The provider is the session's own record, else what the window asking says
// (`hints`: a new Codex window has no record yet).
function createAccountsProvider({
  history, homes, profiles = [], launchedHome = null, defaultAccount = null, env = process.env, homedir = os.homedir,
} = {}) {
  if (!history || typeof history.sessionMeta !== 'function') {
    throw new TypeError('history provider with sessionMeta(id) is required');
  }
  const resolvedHomes = homes || profilesToHomes(profiles);
  const known = (account) => (account && Object.hasOwn(resolvedHomes, account) ? account : null);
  // Bare `homes` (no profile list) carry no provider and are Claude's.
  const providerOf = new Map(profiles.map((profile) => [profile.id, profile.provider || 'claude']));
  const knownFor = (provider, account) => (known(account) && (providerOf.get(account) || 'claude') === provider ? account : null);
  // The default plan can be another provider's: Claude's answer is then its own
  // default, or its only plan, never that one's home.
  const claudes = profiles.filter((profile) => profile && (profile.provider || 'claude') === 'claude');
  const fallbackDefault = knownFor('claude', defaultAccount ?? (claudes.find((profile) => profile.isDefault) || (claudes.length === 1 ? claudes[0] : null))?.id);
  const launched = (id, provider = 'claude') => {
    try { return knownFor(provider, launchedHome ? launchedHome(id) : null); } catch { return null; }
  };
  // bin/ai's order: the plan's home, else an inherited CODEX_HOME, else ~/.codex.
  const resolveCodex = (id, meta, hint) => {
    const codex = profiles.filter((profile) => profile?.provider === 'codex');
    const account = knownFor('codex', meta?.profileId)
      || codex.find((profile) => meta?.configHome && profile.configHome === meta.configHome)?.id
      || (meta?.configHome ? null : knownFor('codex', hint) || launched(id, 'codex') || (codex.find((profile) => profile.isDefault) || codex[0])?.id)
      || null;
    const home = meta?.configHome || (account && resolvedHomes[account]) || env.CODEX_HOME || path.join(homedir(), '.codex');
    return { provider: 'codex', account, home, meta: meta || { id, home: null } };
  };
  // A Gemini home is the folder of one Google account (gemini-config.js); without a plan it is the user's own.
  const resolveGemini = (id, meta, hint) => {
    const gemini = profiles.filter((profile) => profile?.provider === 'gemini');
    // A profile can be removed or pointed at another store after a chat was indexed.
    let account = knownFor('gemini', meta?.profileId);
    if (meta?.configHome) {
      const key = folderKey(meta.configHome);
      account = gemini.find(p => p.configHome && folderKey(p.configHome) === key)?.id || null;
    } else if (!meta) {
      account = knownFor('gemini', hint) || launched(id, 'gemini') || (gemini.find(p => p.isDefault) || gemini[0])?.id || null;
    }
    const home = meta?.configHome || (account && resolvedHomes[account]) || homedir();
    return { provider: 'gemini', account, home, meta: meta || { id, home: null } };
  };
  return {
    // Where a session of unknown plan would run; its menus name models from here.
    defaultHome: fallbackDefault ? resolvedHomes[fallbackDefault] : null,
    async resolveSession(id, hints = {}) {
      let meta = null;
      let indexed = Boolean(id);
      if (indexed) {
        try { meta = await history.sessionMeta(id); } catch { indexed = false; }
      }
      const provider = meta?.provider || hints?.provider || 'claude';
      if (provider === 'codex') return resolveCodex(id, meta, hints?.profileId);
      if (provider === 'gemini') return resolveGemini(id, meta, hints?.profileId);
      if (provider !== 'claude') return { provider, account: null, home: null, meta: meta || { id, home: null } };
      const account = indexed
        ? knownFor('claude', meta?.home) || launched(id)
        : knownFor('claude', hints?.profileId) || launched(id) || fallbackDefault;
      return { provider, account, home: account ? resolvedHomes[account] : null, meta: indexed ? meta : { id, home: null } };
    },
  };
}

async function readAccountEmails(options = {}) {
  const homes = options.homes || profilesToHomes(options.profiles);
  const providerOf = new Map((options.profiles || []).map((profile) => [profile.id, profile.provider || 'claude']));
  const readFile = options.readFile || fs.readFile;
  const result = {};
  for (const [account, home] of Object.entries(homes)) {
    const provider = providerOf.get(account) || 'claude';
    if (provider === 'codex') {
      result[account] = await readCodexAccountEmail(home, readFile);
      continue;
    }
    if (provider !== 'claude') {
      result[account] = null;
      continue;
    }
    try {
      const raw = await readFile(path.join(home, '.claude.json'), 'utf8');
      result[account] = JSON.parse(raw)?.oauthAccount?.emailAddress || null;
    } catch {
      result[account] = null;
    }
  }
  return result;
}

module.exports = { createAccountsProvider, profilesToHomes, readAccountEmails, readCodexAccountEmail };
