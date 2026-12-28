import { CloseMark } from '../../../src/renderer/Marks.jsx';
import React from 'react';
import resetFormat from '../../../src/renderer/sidebar/usage-reset.cjs';
import { planName } from '../../../src/shared/plan-options.cjs';
import { useUsage } from './use-usage.js';
import './plan.css';

const { resetBadge, resetTooltip, usageText, ageText, loginNotice } = resetFormat;
// Each card is named from the configured plan list (`profiles`, the list the
// New session sheet offers), so it reads "Claude C" and "Ren 2" as the desktop
// does. A fixed two-name table here (Personal, Team) title-cased every other id
// into "Claudec" and "Ren2" until 2026-11-19; an id the list does not name, or
// a list not loaded yet, still renders under its own id.
// A stale reading (usage.js, 2026-11-23) is a floor: "20%+", dimmed, with how
// old it is in place of nothing, the same rule the desktop rail follows.
function Meter({ label, value, resetsAt, rolled, kind, data }) {
  const stale = !!data.stale && typeof value === 'number' && Number.isFinite(value);
  const tip = resetTooltip({ window: kind, pct: value, resetsAt, rolled, stale, updatedAt: data.updatedAt, staleReason: data.staleReason, nextReadAt: data.nextReadAt });
  return <div className={`plan-meter${stale ? ' stale' : ''}`} title={tip}>
    <span>{label}</span><strong>{usageText(value, { stale, empty: '—' })}</strong><time>{resetBadge(resetsAt, { window: kind }) || (rolled ? 'reset' : 'reset unavailable')}</time>
  </div>;
}

export function PlanSheet({ open, onClose, client, session, profiles }) {
  const { usage, emails, error } = useUsage(client, open);
  if (!open) return null;
  const current = session?.home || session?.account || session?.detectedHome || null;
  // ONLY accounts this machine actually reports. Seeding a fixed trio here drew
  // a "Team" and a "Third" card with empty meters and "Email unavailable" for
  // every user who has one config home, which is most of them: phantom accounts
  // that read as broken meters rather than as absent accounts.
  const ids = [...new Set([...Object.keys(usage), ...Object.keys(emails)])];
  return <div className="mobile-sheet-backdrop" onClick={(event) => event.target === event.currentTarget && onClose()}>
    <section className="mobile-sheet plan-sheet" role="dialog" aria-modal="true" aria-labelledby="plan-title">
      <header className="mobile-sheet-head"><div><span>Accounts</span><h2 id="plan-title">Plans</h2></div><button type="button" onClick={onClose} aria-label="Close"><CloseMark size={14} /></button></header>
      <div className="mobile-sheet-scroll">
        {error ? <p className="sheet-error" role="alert">{error}</p> : null}
        <div className="plan-list">{ids.map((id) => { const data = usage[id] || {}; const active = current === id; const notice = loginNotice(data.login); return <article className={`plan-card${active ? ' active' : ''}${notice ? ` login-${notice.state}` : ''}`} key={id}>
          <header><div><strong>{planName(profiles, id)}</strong>{active ? <span>This session</span> : null}</div><small>{data.email || emails[id] || 'Email unavailable'}</small></header>
          {/* A plan's login end (usage-reset.cjs loginNotice, 2026-12-19): an
              ended plan's old numbers mean nothing, so only the notice shows. */}
          {notice ? <p className={`plan-login ${notice.state}`}>{notice.text}</p> : null}
          {notice?.state === 'ended' ? null : <>
          {/* A Codex plan can have the weekly window only. */}
          {data.provider === 'codex' && data.fiveHourPct == null ? null : <Meter label="5 hour" value={data.fiveHourPct} resetsAt={data.fiveHourResetsAt} rolled={data.fiveHourRolled} kind="fiveHour" data={data} />}
          <Meter label="Weekly" value={data.weeklyPct} resetsAt={data.weeklyResetsAt} rolled={data.weeklyRolled} kind="weekly" data={data} />
          {data.stale ? <p className="plan-stale">Last read {ageText(data.updatedAt)}; it may be higher now.</p> : null}
          </>}
        </article>; })}</div>
        <p className="plan-footnote">Choose a plan when starting a session. A live session stays attached to the account that owns it.</p>
      </div>
    </section>
  </div>;
}
