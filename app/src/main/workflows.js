'use strict';
const { workflowSupport, offeredWorkflow } = require('../shared/workflow-support.cjs');
const { legacyConfig } = require('./config/migrate.js');

// Small, editable launcher catalog. `current` values are inherited from the
// selected session; literal values make a workflow's execution context fixed.
// Vera and log-backfill intentionally stop at launch + command delivery. Their
// pipeline internals, rate limits, and browser/email export are out of scope.
function inherit(value, currentValue) {
  return value === 'current' ? currentValue : value;
}

function cleanModel(model) {
  return model ? String(model).replace(/\[1m\]/g, '') : model;
}

function workflowPresets(config = {}) {
  return Object.fromEntries((config.workflows || []).map((workflow) => [workflow.id, {
    ...workflow,
    account: workflow.profile,
  }]));
}

const WORKFLOW_PRESETS = Object.freeze(workflowPresets(legacyConfig()));

function resolveWorkflowLaunch(id, current = {}, config = legacyConfig()) {
  const preset = workflowPresets(config)[id];
  if (!preset) throw new Error(`unknown workflow: ${id}`);
  const provider = inherit(preset.provider, current.provider) || 'claude';
  if (!workflowSupport(preset).providers.includes(provider) || (id === 'handoff' && current.provider && current.provider !== 'claude')) {
    throw new Error('This workflow requires Claude.');
  }
  return {
    account: inherit(preset.account, current.account),
    cwd: inherit(preset.cwd, current.cwd),
    provider,
    model: cleanModel(inherit(preset.model, current.model)),
    effort: inherit(preset.effort, current.effort) || 'default',
    command: preset.command,
  };
}

// A saved preset may launch in another folder or on another plan. Read that
// destination's commands before creating a pane, even if the menu listed it.
async function checkWorkflow(launch, capabilities) {
  const support = workflowSupport(launch);
  if (launch.provider === 'claude' || !support.slash) return;
  const caps = await capabilities(null, { provider: launch.provider, profileId: launch.account, cwd: launch.cwd });
  if (caps?.provider !== launch.provider || (launch.account && caps.account !== launch.account)
      || !offeredWorkflow(support, launch.provider, caps)) {
    throw new Error(support.slash + ' is unavailable on this plan in the selected folder.');
  }
}

function waitForWorkflow(send, provider, paneId) {
  return provider === 'claude' ? send.waitForClaudeReady(paneId) : send.waitForProviderReady(paneId);
}

module.exports = {
  checkWorkflow, waitForWorkflow,
  WORKFLOW_PRESETS,
  workflowPresets,
  resolveWorkflowLaunch,
};
