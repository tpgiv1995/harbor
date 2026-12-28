'use strict';

// Codex plans in the same words as Claude's (fiveHourPct, weeklyPct, their
// resets), for the places that show one plan by its id: the plan picker in the
// rail and the phone's Plans sheet. Until 2026-12-27 a Codex plan answered
// "not a Claude account" there and read "--" beside real numbers.
//
// The numbers come from plan-usage.js `getCodexPlans` (a rollout under three
// minutes old, else the usage endpoint). One read covers every plan and is made
// at most every five minutes, only when somebody asks: no timer of its own.
const { SHOWN_STALE_MS } = require('./usage.js');

const READ_EVERY_MS = 5 * 60 * 1000;

function usageOfPlan(plan) {
  const five = plan.windows?.find((w) => w.kind === 'fiveHour');
  const week = plan.windows?.find((w) => w.kind === 'weekly');
  return {
    provider: 'codex',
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

function createCodexUsage({ profiles = [], getPlans, now = Date.now, onChange = () => {} }) {
  // Nothing is read for somebody who set up no Codex plan.
  if (!profiles.some((profile) => profile.provider === 'codex')) return async () => ({});
  let known = {}; // profile id -> usage
  let at = -Infinity;
  let reading = null;
  const shown = (map) => JSON.stringify(Object.entries(map).map(([id, { updatedAt, ...usage }]) => [id, usage]));
  const read = () => {
    at = now();
    reading = Promise.resolve().then(getPlans).then((plans) => {
      const next = Object.fromEntries((plans || []).filter((plan) => plan?.account).map((plan) => [plan.account, usageOfPlan(plan)]));
      const changed = shown(next) !== shown(known);
      known = next;
      if (changed) onChange();
    }).catch(() => { /* the last good numbers stay, and age */ }).finally(() => { reading = null; });
    return reading;
  };
  // { profile id: usage }. The desktop paints what is known and is told when it
  // changed; `wait` is for a reader nobody tells (the phone opens its sheet once).
  return async function codexUsage({ wait = false } = {}) {
    if (!reading && now() - at >= READ_EVERY_MS) read();
    if (wait && reading) await reading;
    return Object.fromEntries(Object.entries(known).map(([id, usage]) => [id,
      !reading && !usage.unavailable && now() - Date.parse(usage.updatedAt) > SHOWN_STALE_MS ? { ...usage, stale: true } : usage]));
  };
}

module.exports = { createCodexUsage, READ_EVERY_MS };
