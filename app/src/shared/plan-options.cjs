'use strict';
const { subSessionReadOnly } = require('./sub-sessions.cjs');
const { runStateCue } = require('./session-run-state.cjs');

// A model only some plans may start (main/providers/plan-models.js says which).
const isPlanOnlyModel = (id) => /^claude-mythos-\d{1,2}(-\d{1,2})?$/.test(String(id || ''));

// What a plan's badge means, under a plan picker. The limit is the program's own: the organization's systems, nobody else's.
const accessNote = (plan) => (plan?.access
  ? `${plan.access}. Models with this mark block security work less, for this organization's own systems only.` : '');

function providerPlans(options, provider) {
  return (options?.profilesByProvider?.[provider] || options?.profiles || [])
    .filter(profile => (profile.provider || 'claude') === provider);
}
function selectedPlan(options, provider, id) {
  const plans = providerPlans(options, provider);
  return plans.find(p => p.id === id || p.configHome === id)
    || plans.find(p => p.isDefault) || plans[0] || null;
}
// Whether the New session form offers a Plan choice for this provider's plans. Cursor never does (its
// rows have no home). A Gemini 'plan' is only a Windows-profile root a profile MAY name (the sign-in
// is the Windows user's own, so every root is signed in): one plan is no choice, so the section
// shows only when there are two to pick between. Claude and Codex show from one plan up.
function showPlanChoice(provider, plans) {
  const count = (plans || []).length;
  if (provider === 'cursor') return false;
  if (provider === 'gemini') return count > 1;
  return count > 0;
}
// A plan's own name from the configured plan list (the `profiles` of
// new-session:options): "Claude C", "EB Smart", "Ren 2", never the folder id
// title-cased into "Claudec", "Ebsmart", "Ren2" (the phone's plan chip and Plans
// sheet did that until 2026-11-19). An id the list does not name, or a list not
// loaded yet, reads as its id in title case.
function planName(profiles, id) {
  const key = String(id || '').trim();
  if (!key) return '';
  const plan = (Array.isArray(profiles) ? profiles : [])
    .find(p => p && (p.id === key || (p.configHome && p.configHome === key)));
  if (plan?.label) return plan.label;
  return key.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}
function planMoveReason(session, header) {
  if (session?.provider !== 'claude') return 'Changing plans for an existing conversation is available for Claude only. Other providers keep history in separate homes.';
  if (subSessionReadOnly(session)) return 'Machine-made sessions are read-only here.';
  if (!session.isLive || !session.paneId || /^(pane|live):/.test(session.id || '')) return 'Open a running conversation before changing its plan.';
  const cue = runStateCue(session, null, header);
  // Moving ends the program and all it still runs, a server that counts as no work included.
  if (cue?.kind !== 'ready' || header?.working !== false || session.background?.outstanding?.length) return 'Wait until this session is idle before changing its plan.';
  return '';
}
module.exports = { isPlanOnlyModel, accessNote, providerPlans, selectedPlan, showPlanChoice, planName, planMoveReason };
