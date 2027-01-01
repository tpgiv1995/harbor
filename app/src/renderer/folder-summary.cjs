'use strict';

const finite = Number.isFinite;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function codexLabel(home) {
  const name = String(home || '.codex').split(/[\\/]/).filter(Boolean).pop() || '.codex';
  const derived = name === '.codex' ? 'Default' : name.replace(/^\.codex-/, '');
  if (/^[a-z]{1,2}$/i.test(derived)) return derived.toUpperCase();
  return cap(derived);
}

// The row of `getPlans().plans` that belongs to one of the form's plans.
function planRowFor(plans, provider, profile) {
  const rows = (plans || []).filter((row) => row?.provider === provider);
  if (provider === 'claude') return rows.find((row) => row.id === profile?.id) || null;
  if (provider === 'gemini') return rows.find((row) => row.account && row.account === profile?.id) || null;
  if (provider === 'codex') return rows.find((row) => row.id === profile?.id || row.label === codexLabel(profile?.configHome)) || null;
  return rows[0] || null;
}

function loginEnd(row) {
  const at = row?.signInExpiresAt;
  if (!finite(at)) return null;
  return at < 1e12 ? at * 1000 : at; // Cursor gives seconds, Claude milliseconds
}


function summary(facts, plans, provider, profile, now) {
  const row = planRowFor(plans, provider, profile);
  const windows = (row?.windows || []).filter((w) => finite(w.usedPct) && (!finite(w.resetsAt) || w.resetsAt * 1000 > now));
  const end = loginEnd(row);
  const out = row?.signedOut || (end !== null && end <= now);
  const left = Math.max(0, Math.floor(100 - Math.max(...windows.map((w) => w.usedPct))));
  const room = out ? 'Signed out' : !windows.length || row.unavailable ? 'Usage unavailable'
    : (row.stale ? 'Last read · ' : '') + left + '% left';
  const place = !facts ? '' : facts.exists === false ? 'Folder missing' : facts.repo === false ? 'No Git repository'
    : facts.detached ? 'Detached HEAD' : facts.branch || 'Branch unknown';
  const count = !facts?.repo ? '' : !finite(facts.changed) ? 'Changes unknown'
    : facts.changed === 0 ? 'No changes' : facts.changed + (facts.changedMore ? '+' : '') + ' uncommitted';
  return [place, count, room].filter(Boolean).join(' · ');
}
// Two windows on the same plan can spend different allowances.
function sessionUsage(plan, id) {
  if (plan?.provider !== 'gemini' || plan.signedOut) return plan;
  if (!id) return { ...plan, cost: null };
  const session = plan.sessions?.[id];
  const sample = session?.pool && plan.pools?.[session.pool];
  if (!sample) return {
    ...plan, pool: session?.pool || null, cost: session?.cost ?? null, unavailable: true, updatedAt: null, windows: [],
    fiveHourPct: null, weeklyPct: null, fiveHourResetsAt: null, weeklyResetsAt: null, fiveHourRolled: false, weeklyRolled: false,
  };
  return { ...plan, unavailable: false, reason: null, ...sample, ...session };
}
module.exports = { summary, planRowFor, sessionUsage };
