'use strict';

// A preset can pin a program, or follow the selected session. The handoff reader
// and its companion pickup command understand only Claude's transcript.
function workflowSupport(preset) {
  const slash = String(preset.command || '').trim().match(/^\/\S+/)?.[0];
  const claudeOnly = preset.id === 'handoff' || /^\/(?:handoff|pickup)$/i.test(slash);
  const target = preset.provider || 'claude';
  return { providers: (target === 'current' ? ['claude', 'codex', 'gemini', 'cursor'] : [target])
    .filter(program => !claudeOnly || program === 'claude'), slash };
}

function offeredWorkflow(preset, provider, caps) {
  if (!(preset.providers || ['claude']).includes(provider)) return false;
  return provider === 'claude' || !preset.slash || caps?.commands?.some(row => row.name === preset.slash);
}

module.exports = { workflowSupport, offeredWorkflow };
