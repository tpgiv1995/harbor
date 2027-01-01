'use strict';
const { isPlanOnlyModel } = require('../shared/plan-options.cjs');

function optionsForPlan(options, provider, account) {
  const base = options?.providers?.[provider];
  return base?.catalogsByProfile?.[account] || base;
}

// Desktop menus, the team chart and the phone's new-session sheet show every level in lower case (chips
// upper-case it in CSS), so Persistent reads like its neighbours; the phone capability sheet has its own
// capitalized map.
function effortLabel(value) {
  return value;
}

// liveSwitch: the pick is typed as /model into a running session. A version
// marked switchable: false is one the installed CLI launches but refuses there
// (Opus 5.6 on CLI 2.1.321, "Not supported in this version of Claude Code").
// A family row that launches a full id the CLI refuses in a running session
// carries liveValue/liveLabel: the alias, and the model the alias starts. The
// session's own capabilities know better when its home points the alias
// elsewhere (capabilities.js, aliasTargetsFrom), so their family label wins.
function sessionModelOptions({ provider, providerOptions, caps, model, showVersions, liveSwitch = false }) {
  const aliasLabel = (row) => caps?.models?.families?.find((f) => f.alias === row.liveValue)?.label || row.liveLabel;
  // A launch is offered what the CHOSEN plan has, a running session what its own plan has.
  const own = (liveSwitch && caps?.models?.families) || null;
  const rows = (providerOptions?.models || [])
    .filter((row) => !own || !isPlanOnlyModel(row.value))
    .map((row) => (liveSwitch && row.liveValue ? { value: row.liveValue, label: aliasLabel(row) } : row))
    .map((row) => {
      if (!own) return row;
      const { hint: _chosenPlan, ...rest } = row;
      const hint = own.find((family) => family.label === row.label)?.hint;
      return hint ? { ...rest, hint } : rest;
    });
  for (const { alias, label, hint } of own || []) if (isPlanOnlyModel(alias)) rows.push({ value: alias, label, ...(hint ? { hint } : {}) });
  const versions = (liveSwitch && caps?.models?.versions) || providerOptions?.modelVersions || caps?.models?.versions || [];
  if (provider === 'claude' && showVersions) {
    for (const item of versions) {
      if (liveSwitch && item.switchable === false) continue;
      if (!rows.some(row => row.value === item.id)) rows.push({ value: item.id, label: item.label, hint: item.id });
    }
  }
  if (model && !rows.some(row => row.value === model)) {
    // A saved bare alias whose favourite now launches a full id ('opus' while the
    // Opus row is claude-opus-5-6) keeps its own row, named for what it starts.
    const alias = (providerOptions?.models || []).find(row => row.liveValue === model);
    const known = [...(caps?.models?.cached || []), ...versions].find(item => item.id === model);
    rows.unshift({ value: model, label: (alias && aliasLabel(alias)) || known?.label || model, hint: 'current' });
  }
  return rows;
}

// 2026-09-20: display and submission use the same constrained effort. Keeping
// an old Ultra in state after selecting GPT-5.5 must not send an invalid launch.
function sessionEffortOptions({ providerOptions, model, effort }) {
  const unknownCodexModel = providerOptions?.defaultEffortsByModel && model !== 'default' && !providerOptions.effortsByModel?.[model];
  const levels = (unknownCodexModel ? [] : providerOptions?.effortsByModel?.[model] || providerOptions?.efforts || [])
    .filter((value) => value !== 'default');
  const preferred = providerOptions?.defaultEffortsByModel?.[model] || providerOptions?.defaultEffort;
  const fallback = levels.includes(preferred) ? preferred : levels[0];
  if (effort === 'default' && providerOptions?.efforts?.includes('default')) return { levels, effort };
  return { levels, effort: levels.includes(effort) ? effort : (fallback || 'default') };
}

// A Gemini window names its model with the effort at its end (gemini-4-neon-high); the menus list families.
const geminiFamily = (id) => (/^gemini-/.test(id || '') ? id.replace(/-(?:none|low|medium|high|xhigh|max)$/, '') : id);

// Gemini's one command for both: the model's id with the effort at its end. `current` is the effort the session has: it
// goes along when the model is changed alone and the new one has it. A model without levels takes none.
function geminiSwitchCommand({ providerOptions, model, effort, current }) {
  if (!model) return effort ? `/effort ${effort}` : null;
  const levels = (providerOptions?.effortsByModel?.[model] || []).filter((value) => value !== 'default');
  const level = [effort, current].find((value) => levels.includes(value));
  return `/model ${model}${level ? `-${level}` : ''}`;
}

module.exports = { geminiFamily, geminiSwitchCommand, optionsForPlan, effortLabel, sessionModelOptions, sessionEffortOptions };
