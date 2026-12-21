'use strict';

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
function sessionModelOptions({ provider, providerOptions, caps, model, showVersions, liveSwitch = false }) {
  const rows = [...(providerOptions?.models || [])];
  const versions = caps?.models?.versions || providerOptions?.modelVersions || [];
  if (provider === 'claude' && showVersions) {
    for (const item of versions) {
      if (liveSwitch && item.switchable === false) continue;
      if (!rows.some(row => row.value === item.id)) rows.push({ value: item.id, label: item.label, hint: item.id });
    }
  }
  if (model && !rows.some(row => row.value === model)) {
    const known = [...(caps?.models?.cached || []), ...versions].find(item => item.id === model);
    rows.unshift({ value: model, label: known?.label || model, hint: 'current' });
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

module.exports = { optionsForPlan, effortLabel, sessionModelOptions, sessionEffortOptions };
