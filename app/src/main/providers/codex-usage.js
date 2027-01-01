'use strict';

// Codex and Gemini plans in the same words as Claude's (fiveHourPct, weeklyPct, their
// resets), for the places that show one plan by its id: the plan picker in the
// rail and the phone's Plans sheet. Until 2026-12-27 a Codex plan answered
// "not a Claude account" there and read "--" beside real numbers.
//
// The numbers come from plan-usage.js `getCodexPlans` (a rollout under three
// minutes old, else the usage endpoint). One read covers every plan and is made
// at most every five minutes. Gemini's status lines are looked at once a minute, which
// starts nothing (plan-usage.js, GEMINI_QUIET_MS), and a menu refresh updates the rail at once.
const { SHOWN_STALE_MS } = require('./usage.js');

const READ_EVERY_MS = 5 * 60 * 1000;

function usageOfPlan(plan) {
  const five = plan.windows?.find((w) => w.kind === 'fiveHour');
  const week = plan.windows?.find((w) => w.kind === 'weekly');
  return {
    provider: plan.provider || 'codex',
    ...(plan.provider === 'gemini' ? { cost: plan.cost, planType: plan.planType, pool: plan.pool, signedOut: plan.signedOut } : {}),
    ...(plan.pools ? { sessions: plan.sessions, pools: Object.fromEntries(Object.entries(plan.pools).map(([pool, sample]) =>
      [pool, usageOfPlan({ ...sample, provider: 'gemini', pool, email: plan.email, planType: plan.planType })])) } : {}),
    email: plan.email || null,
    updatedAt: plan.updatedAt || null,
    fiveHourPct: five?.usedPct ?? null,
    fiveHourResetsAt: five?.resetsAt ?? null,
    fiveHourRolled: Boolean(five?.rolled),
    weeklyPct: week?.usedPct ?? null,
    weeklyResetsAt: week?.resetsAt ?? null,
    weeklyRolled: Boolean(week?.rolled),
    ...(plan.unavailable || !(five || week) ? { unavailable: true, reason: plan.reason || 'No usage for this plan yet' } : {}),
    ...(plan.reason ? { staleReason: plan.reason } : {}),
  };
}

function createCodexUsage({ profiles = [], getPlans, getGeminiPlans, now = Date.now, onChange = () => {} }) {
  const read = (provider, fetch, interval) => profiles.some(p => p.provider === provider) && fetch
    ? meterReader(fetch, interval, now, onChange) : async () => ({});
  const codex = read('codex', getPlans, READ_EVERY_MS);
  const gemini = read('gemini', getGeminiPlans, 60_000);
  const usage = async (options) => Object.assign({}, ...await Promise.all([codex(options), gemini(options)]));
  usage.updateGemini = plans => gemini.accept?.(plans);
  return usage;
}

function meterReader(getPlans, interval, now, onChange) {
  let known = {}; // profile id -> usage
  let at = -Infinity;
  let reading = null;
  const shown = (map) => JSON.stringify(Object.entries(map).map(([id, { updatedAt, ...usage }]) => [id, usage]));
  const accept = plans => {
    const next = Object.fromEntries((plans || []).filter(plan => plan?.account).map(plan => [plan.account, usageOfPlan(plan)]));
    const changed = shown(next) !== shown(known);
    known = next;
    at = now();
    if (changed) onChange();
  };
  const read = () => {
    at = now();
    reading = Promise.resolve().then(getPlans).then(accept).catch(() => { /* the last good numbers stay, and age */ }).finally(() => { reading = null; });
    return reading;
  };
  // { profile id: usage }. The desktop paints what is known and is told when it
  // changed; `wait` is for a reader nobody tells (the phone opens its sheet once).
  async function meterUsage({ wait = false } = {}) {
    if (!reading && now() - at >= interval) read();
    if (wait && reading) await reading;
    return Object.fromEntries(Object.entries(known).map(([id, usage]) => [id,
      !reading && !usage.unavailable && now() - Date.parse(usage.updatedAt) > SHOWN_STALE_MS ? { ...usage, stale: true } : usage]));
  }
  meterUsage.accept = accept;
  return meterUsage;
}

module.exports = { createCodexUsage, READ_EVERY_MS };
