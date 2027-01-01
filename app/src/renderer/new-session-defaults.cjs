'use strict';
const { sessionEffortOptions } = require('./session-model-options.cjs');
const { isPlanOnlyModel } = require('../shared/plan-options.cjs');

// Pat's default since 2026-12-21: Opus 5.6 at effort xhigh (was Opus 5.5 at high from 2026-09-28).
const FALLBACK = { provider: 'claude', model: 'claude-opus-5-6', effort: 'xhigh' };

// 2026-09-19: a fresh renderer uses setup's defaults. Reading an older saved
// choice never migrates or rewrites it; only an explicit save may replace it.
function resolveNewSessionDefaults({ request = {}, stored, options = {} } = {}) {
  const providers = options.providers || {};
  const enabled = (id) => Boolean(providers[id]) && providers[id].enabled !== false;
  const configured = options.defaults || {};
  const saved = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const accountProvider = Object.keys(providers).find(id =>
    (providers[id].profiles || options.profilesByProvider?.[id] || []).some(profile => profile.id === request.account));
  const provider = [request.provider, accountProvider, saved.provider, configured.provider, FALLBACK.provider,
    ...Object.keys(providers)].find(enabled);
  if (!provider) return { provider: null, unavailable: 'Enable a provider in Setup before starting a session.' };

  const registry = providers[provider];
  const result = {
    provider,
    model: registry.defaultModel || 'default',
    effort: registry.defaultEffort || registry.efforts?.[0] || 'default',
  };
  // Never carry another provider's model, effort or account into a fallback.
  const fallback = Object.keys(configured).length ? {} : FALLBACK;
  for (const layer of [fallback, configured, saved, request]) {
    if (layer.provider && layer.provider !== provider) continue;
    for (const key of ['model', 'effort', 'account']) {
      if (layer[key] != null && layer[key] !== '') result[key] = layer[key];
    }
  }
  const profiles = registry.profiles || options.profilesByProvider?.[provider] || [];
  if (request.exactPlan && ['gemini', 'codex'].includes(request.provider)
    && (provider !== request.provider || !request.account || !profiles.some(p => p.id === request.account))) {
    return { provider: null, unavailable: 'This plan is no longer available. Choose another plan.' };
  }
  if (!profiles.some((profile) => profile.id === result.account)) {
    result.account = registry.defaultProfile || profiles[0]?.id || null;
  }
  const catalog = registry.catalogsByProfile?.[result.account];
  if (provider === 'gemini' && catalog) {
    if (!catalog.models.some(row => row.value === result.model)) result.model = 'default';
    result.effort = sessionEffortOptions({ providerOptions: catalog, model: result.model, effort: result.effort }).effort;
  }
  // A saved Mythos stays with the plans that have it.
  if (isPlanOnlyModel(result.model) && !registry.catalogsByProfile?.[result.account]?.modelVersions?.some((v) => v.id === result.model)) {
    result.model = [configured.model, FALLBACK.model].find((model) => model && !isPlanOnlyModel(model));
  }
  return result;
}

function siblingSessionRequest(session) {
  return { account: session.home, provider: session.provider || 'claude',
    folder: session.cwd, sessionId: session.id, immediate: true };
}

module.exports = { resolveNewSessionDefaults, siblingSessionRequest };
