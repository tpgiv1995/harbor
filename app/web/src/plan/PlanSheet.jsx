import { AccessMark, CloseMark } from '../../../src/renderer/Marks.jsx';
import React from 'react';
import { sessionUsage } from '../../../src/renderer/folder-summary.cjs';
import resetFormat from '../../../src/renderer/sidebar/usage-reset.cjs';
import { planName } from '../../../src/shared/plan-options.cjs';
import { PlanLetter } from '../capability/PlanChoices.jsx';
import { useUsage } from './use-usage.js';
import './plan.css';

const { resetBadge, resetTooltip, usageText, ageText, loginNotice } = resetFormat;
// One row a plan, in the order of the configured plan list (`profiles`, the list the New session sheet offers), so a
// dozen plans fit two screens and read down a column. Its name comes from that list: "Claude C" and "Ren 2", as the
// desktop has it. An id the list does not name, or a list not loaded yet, still renders under its own id.
// A stale reading (usage.js, 2026-11-23) is a floor: "20%+", dimmed, with how old it is, the rule the desktop follows.
function Meter({ label, value, resetsAt, rolled, kind, data }) {
  const known = typeof value === 'number' && Number.isFinite(value);
  const stale = !!data.stale && known;
  const tip = resetTooltip({ window: kind, pct: value, resetsAt, rolled, stale, updatedAt: data.updatedAt, staleReason: data.staleReason, nextReadAt: data.nextReadAt });
  const reset = resetBadge(resetsAt, { window: kind }) || (rolled ? 'reset' : '');
  return <div className={`plan-meter${stale ? ' stale' : ''}${known && value >= 90 ? ' full' : ''}`} title={tip} aria-label={`${label}: ${known ? `${usageText(value, { stale })} used` : 'not known'}${reset ? `, resets ${reset}` : ''}`}>
    <strong>{usageText(value, { stale, empty: '—' })}</strong>
    <i aria-hidden="true"><b style={{ width: `${known ? Math.max(0, Math.min(100, value)) : 0}%` }} /></i>
    <time>{reset || ' '}</time>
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
  const rank = (id) => { const at = (profiles || []).findIndex((plan) => plan.id === id); return at < 0 ? 999 : at; };
  const ids = [...new Set([...Object.keys(usage), ...Object.keys(emails)])].sort((a, b) => rank(a) - rank(b));
  return <div className="mobile-sheet-backdrop" onClick={(event) => event.target === event.currentTarget && onClose()}>
    <section className="mobile-sheet plan-sheet" role="dialog" aria-modal="true" aria-labelledby="plan-title">
      <header className="mobile-sheet-head"><div><h2 id="plan-title">Plans</h2></div><button type="button" onClick={onClose} aria-label="Close"><CloseMark size={14} /></button></header>
      <div className="mobile-sheet-scroll">
        {error ? <p className="sheet-error" role="alert">{error}</p> : null}
        {ids.length ? <div className="plan-columns" aria-hidden="true"><span>5 hours</span><span>Week</span></div> : null}
        <div className="plan-list">{ids.map((id) => { const active = current === id; const data = sessionUsage(usage[id], active ? session?.id : null) || {}; const notice = data.signedOut ? { state: 'ended', text: data.reason } : loginNotice(data.login); return <article className={`plan-card${active ? ' active' : ''}`} key={id}>
          <PlanLetter plan={profiles?.find((plan) => plan.id === id)} name={planName(profiles, id)} />
          <header><strong>{planName(profiles, id)}<AccessMark plan={profiles?.find((plan) => plan.id === id)} /></strong><small>{active ? 'This session' : data.email || emails[id]}</small>{data.pool === '3p' && <small>Partner models</small>}</header>
          {/* A plan's login end (usage-reset.cjs loginNotice, 2026-12-19): an
              ended plan's old numbers mean nothing, so only the notice shows. */}
          {notice?.state === 'ended' ? null : <>
          {/* A Codex plan can have the weekly window only. */}
          {['codex', 'gemini'].includes(data.provider) && data.fiveHourPct == null ? <span /> : <Meter label="5 hours" value={data.fiveHourPct} resetsAt={data.fiveHourResetsAt} rolled={data.fiveHourRolled} kind="fiveHour" data={data} />}
          <Meter label="Week" value={data.weeklyPct} resetsAt={data.weeklyResetsAt} rolled={data.weeklyRolled} kind="weekly" data={data} />
          </>}
          {notice ? <p className={`plan-login ${notice.state}`}>{notice.text}</p> : null}
          {data.stale && notice?.state !== 'ended' ? <p className="plan-stale">Last read {ageText(data.updatedAt)}; it may be higher now.</p> : null}
        </article>; })}</div>
        <p className="plan-footnote">Choose a plan when starting a session. A live session stays attached to the account that owns it.</p>
      </div>
    </section>
  </div>;
}
