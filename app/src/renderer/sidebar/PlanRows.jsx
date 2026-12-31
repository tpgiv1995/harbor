import React from 'react';
import { providerIdentity } from '../providers.js';
import { formatWindow } from '../plan-usage-format.cjs';
import { resetBadge, resetTooltip, usageText } from './usage-reset.cjs';
import * as dateRoll from '../../shared/date-roll.js';

const { formatRelative } = dateRoll;

// Blue until a window is nearly used up, then rose.
export const planLevel = (pct) => (typeof pct === 'number' && pct >= 90 ? ' max' : '');

// `short` marks the 5-hour group: it is the one that gives up its inline reset
// badge first when the rail is dragged narrow, because a 5-hour window resets
// again within the day while the weekly one is the planning number.
// `stale` (usage.js, 2026-11-23): the reading is old enough to be only a
// floor, so the number carries a "+" and the meter dims; the tooltip says how
// old and why. Before this, a two-day-old 20% drew exactly like a live one.
// `text` replaces the percentage, and such a bar takes both columns.
export function MeterBar({ pct, reset, title, short = false, stale = false, text }) {
  const has = typeof pct === 'number' && Number.isFinite(pct);
  const fill = has ? Math.max(0, Math.min(100, pct)) : 0;
  const level = planLevel(pct);
  return (
    <span className={`rm-g${short ? ' rm-g-5h' : ''}${text ? ' rm-g-wide' : ''}${level}${has && stale ? ' stale' : ''}`} title={title}>
      <b>{text || usageText(pct, { stale })}</b>
      {reset ? <em>{reset}</em> : null}
      <i aria-hidden="true"><s style={{ width: `${fill}%` }} /></i>
    </span>
  );
}

// Gemini and Cursor have few plans, told apart by name, so their mark stands where the others have a letter. Gemini has the
// same two windows as Claude. Cursor has a month with two pools and no 5 hours: both pools are named and the bar is the fuller
// one, because one number for both once read as room while one of them was spent (formatWindow).
// Older than this, a reading is what an earlier opening read: a floor, as in the rows above (usage.js SHOWN_STALE_MS).
const OLD_MS = 15 * 60_000;
export function OtherPlanRow({ plan }) {
  const old = !(Date.now() - Date.parse(plan.updatedAt) < OLD_MS);
  const identity = providerIdentity(plan.provider);
  const at = (kind) => plan.windows.find((window) => window.kind === kind);
  const meter = (window, kind, short) => (
    <MeterBar short={short} stale={old} pct={window?.usedPct} reset={resetBadge(window?.resetsAt, { window: kind })}
      title={resetTooltip({ window: kind, pct: window?.usedPct, resetsAt: window?.resetsAt, rolled: window?.rolled, stale: old, updatedAt: plan.updatedAt })} />
  );
  const month = at('monthly');
  const pools = month && formatWindow(month);
  const title = [
    `${identity.label}${plan.email ? `: ${plan.email}` : ''}`,
    plan.updatedAt ? `${old ? 'last read' : 'updated'} ${formatRelative(new Date(plan.updatedAt))}` : null,
    plan.reason, plan.signInNotice,
  ].filter(Boolean).join(' · ');
  return (
    <div className="rm-row" data-plan={plan.id} title={title}>
      <img className="rm-b" src={identity.logo} alt="" />
      <span className="rm-name">{plan.label}</span>
      {plan.unavailable ? <span className="rm-login" title={plan.reason || undefined}>{plan.signedOut ? 'Signed out' : 'No reading'}</span>
        : month ? <MeterBar stale={old} pct={pools.width} text={pools.label} title={pools.tooltip} reset={resetBadge(month.resetsAt, { window: 'monthly' })} />
          : <>{meter(at('fiveHour'), 'fiveHour', true)}{meter(at('weekly'), 'weekly')}</>}
    </div>
  );
}
