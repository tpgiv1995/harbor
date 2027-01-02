import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import harborMark from '../../assets/mark.svg';
import { AppMenu } from './AppMenu.jsx';
import { MachineGauges, useMemory } from './MachineGauges.jsx';
import { armedConfirmClick, DISARM_MS } from './armed-confirm.cjs';
import { ago, formatWindow, formatResets } from './plan-usage-format.cjs';
import { sessionUsage } from './folder-summary.cjs';
import { knownPlans, readPlans } from './plan-reads.js';
import { LEAN_MODES, leanMode, leanVerdict, projectRows, seatsFromPlans, cursorFromPlans } from '../shared/provider-lean.cjs';
import { providerIdentity } from './providers.js';
import sharingRules from '../shared/sharing.cjs';
import { SearchButton } from './jump/Jump.jsx';
import { PlanActions } from './needs/IslandCards.jsx';
import { NeedsTray } from './needs/NeedsTray.jsx';
import { CloseMark, LayoutButtons, PaneIcon } from './Marks.jsx';

// "Heavy lifting": how much Claude sessions may hand to GPT seats. Saved by main
// (providers/provider-lean.js) and read by sessions before they launch Astra or
// a codex/cursor worker. Each click saves at once; there is no Apply.
// Below it, one row per project override (Pat, 2026-11-23): where that
// project's test-backed builds go right now, and a switch that turns the
// override off and on (saved at once, like the setting).
function LeanControl({ data }) {
  const [lean, setLean] = useState(null);
  const [projects, setProjects] = useState([]);
  const [saving, setSaving] = useState(false);
  const [savingProject, setSavingProject] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    window.harbor.usage.getLean()
      .then((value) => {
        if (!live) return;
        setLean(value?.mode || null);
        setProjects(Array.isArray(value?.projects) ? value.projects : []);
      })
      .catch(() => { if (live) setError('Could not read this setting.'); });
    return () => { live = false; };
  }, []);
  const switchProject = async (id, enabled) => {
    if (savingProject) return;
    const previous = projects;
    setProjects(projects.map((p) => (p.id === id ? { ...p, enabled } : p)));
    setSavingProject(id);
    setError('');
    try {
      const saved = await window.harbor.usage.setLeanProject(id, enabled);
      if (Array.isArray(saved?.projects)) setProjects(saved.projects);
    } catch {
      setProjects(previous);
      setError('Could not save this project route. Try again.');
    } finally {
      setSavingProject(null);
    }
  };
  const choose = async (id) => {
    if (saving || id === lean) return;
    const previous = lean;
    setLean(id);
    setSaving(true);
    setError('');
    try {
      const saved = await window.harbor.usage.setLean(id);
      setLean(saved?.mode || id);
    } catch {
      setLean(previous);
      setError('Could not save this setting. Try again.');
    } finally {
      setSaving(false);
    }
  };
  const step = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const index = Math.max(0, LEAN_MODES.findIndex((m) => m.id === lean));
    const next = LEAN_MODES[(index + (event.key === 'ArrowRight' ? 1 : LEAN_MODES.length - 1)) % LEAN_MODES.length];
    choose(next.id);
    event.currentTarget.querySelector(`[data-lean="${next.id}"]`)?.focus();
  };
  const mode = lean ? leanMode(lean) : null;
  // Every lean but Claude only routes some work by plan usage (image work to a
  // GPT seat and mechanical work to Cursor even under Lean Claude).
  const needsUsage = lean !== 'claude-only';
  const rows = mode && (!needsUsage || data)
    ? leanVerdict(lean, seatsFromPlans(data?.plans), cursorFromPlans(data?.plans)).rows
    : null;
  const overrides = rows ? projectRows(lean, seatsFromPlans(data?.plans), cursorFromPlans(data?.plans), projects) : [];
  return <div className="plan-lean">
    <div className="plan-lean-head">Heavy lifting</div>
    <div className="plan-lean-seg" role="radiogroup" aria-label="Heavy lifting" onKeyDown={step}>
      {LEAN_MODES.map((m) => <button key={m.id} type="button" role="radio" data-lean={m.id}
        aria-checked={lean === m.id} className={lean === m.id ? 'on' : undefined}
        tabIndex={lean === m.id ? 0 : -1}
        title={m.detail} disabled={!lean} onClick={() => choose(m.id)}>{m.label}</button>)}
    </div>
    {error ? <p className="plan-lean-error" role="alert">{error}</p> : null}
    {mode ? <p className="plan-lean-detail">{mode.detail}</p> : null}
    {mode && !rows ? <p className="plan-lean-reading">Reading plan usage...</p> : null}
    {rows ? <div className="plan-lean-now" aria-label="Where work goes right now">
      <div className="plan-lean-now-head">Right now</div>
      {rows.map((row) => <div className="plan-lean-route" key={row.label}>
        <span className="plan-lean-route-label">{row.label}</span>
        <span className="plan-lean-route-target">{row.target}</span>
        <span className="plan-lean-route-note" title={row.note || undefined}>{row.note || ''}</span>
      </div>)}
      {overrides.length ? <div className="plan-lean-projects" role="group" aria-label="Project routes">
      <div className="plan-lean-now-head">Project routes</div>
      {overrides.map((row) => <div className="plan-lean-route" key={row.id}>
        <span className="plan-lean-route-label" title={`Test-backed builds in ${row.folders.join(', ')}`}>{row.label} builds</span>
        <span className="plan-lean-route-target">{row.target}</span>
        <span className="plan-lean-route-note" title={row.note || undefined}>{row.note || ''}</span>
        <button type="button" role="switch" aria-checked={row.enabled}
          aria-label={`Send ${row.label} test-backed builds to Cursor`}
          className={row.enabled ? 'plan-lean-switch on' : 'plan-lean-switch'}
          disabled={Boolean(savingProject)} onClick={() => switchProject(row.id, !row.enabled)}>{row.enabled ? 'On' : 'Off'}</button>
      </div>)}
      </div> : null}
    </div> : null}
  </div>;
}

// It opens with the last answer's numbers (plan-reads.js) and a failed read leaves them standing; each row says how old it is.
function Plans({ selected, header, profiles, onNewSession, close }) {
  const [picked, pick] = useState(null);
  const [data, setData] = useState(knownPlans);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const refresh = async () => {
    // Reopening while a request is pending must not start a second read.
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      // Opening this menu or pressing Refresh is a refresh the user asked for.
      setData(await readPlans({ manual: true }));
    } catch {
      setError('Could not refresh plan usage. Try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  useEffect(() => { refresh(); }, []);
  const nowMs = Date.now();
  return <div className="island-plans">
        <div className="plan-usage-scroll" aria-label="Plan details, scroll for more" aria-busy={busy}>
          {error ? <p className="plan-usage-message" role="alert">{error}</p> : null}
          {!data ? <p className="plan-usage-message">{busy ? 'Reading plan usage...' : 'Usage unavailable'}</p> : null}
          {data && !data.plans.length ? <p className="plan-usage-message">No plans found.</p> : null}
          {/* One boxed group per provider, headed by its logo, so a plan name
              that exists on two providers (an account with both a Claude and
              a Codex plan) reads as two different things (Pat, 2026-10-13). */}
          {/* The order was asked for (2026-12-27): Claude, Codex, Gemini, Cursor. */}
          {['claude', 'codex', 'gemini', 'cursor'].map((provider) => {
            const plans = data?.plans.filter((p) => p.provider === provider).map(plan => sessionUsage(plan, plan.account === selected?.home || plan.sessions?.[selected?.id] ? selected?.id : null)) || [];
            const identity = providerIdentity(provider);
            return plans.length ? <section key={provider} className="plan-usage-group" aria-label={`${provider} plans`}>
              <h3 className="plan-usage-provider">
                <img src={identity.logo} alt="" aria-hidden="true" />
                <span>{identity.label}</span>
                <span className="plan-usage-count">{plans.length} {plans.length === 1 ? 'plan' : 'plans'}</span>
              </h3>
              {plans.map((plan) => {
                const freshness = [];
                if (plan.unavailable) freshness.push('Unavailable');
                else if (plan.stale) freshness.push('Stale');
                if (plan.updatedAt) freshness.push(`as of ${ago(plan.updatedAt, nowMs)}`);
                else if (!plan.unavailable) freshness.push('time unknown');
                const account = [plan.email, plan.planType, plan.pool === '3p' && 'Partner models', profiles.find((p) => p.id === plan.id)?.access].filter(Boolean).join(' · ');
                let resetsTitle = plan.resetsReason || 'Available reset credits reported by the provider';
                if (!plan.resetsReason && plan.resets?.nextExpiresAt) {
                  resetsTitle = new Date(plan.resets.nextExpiresAt * 1000).toLocaleString();
                }
                const active = picked === plan.id;
                return <div className="plan-usage-row" key={plan.id}>
                  <button className="island-plan-hit" type="button" aria-label={identity.label + ' ' + plan.label}
                    aria-expanded={active} onClick={() => pick(active ? null : plan.id)} />
                  <div className="plan-usage-identity">
                    <strong title={plan.label}>{plan.label}</strong>
                    <span className={`plan-usage-age${plan.stale || plan.unavailable ? ' is-stale' : ''}`} title={plan.reason || plan.updatedAt || 'No sample yet'}>
                      {freshness.join(' · ')}
                    </span>
                  </div>
                  {account ? <div className="plan-usage-account" title={account}>{account}</div> : null}
                  {/* The reason, not a bare "Usage unavailable": an expired Cursor
                      sign-in sat behind a tooltip for two days (2026-10-13). */}
                  {plan.unavailable ? <div className={`plan-usage-unavailable${plan.signedOut ? ' is-warning' : ''}`}>{plan.signedOut ? plan.reason : `Usage unavailable${plan.reason ? `: ${plan.reason}` : ''}`}</div> : null}
                  {!plan.unavailable && plan.signInNotice ? <div className="plan-usage-unavailable is-warning">{plan.signInNotice}</div> : null}
                  {plan.windows.map((w, i) => {
                    const f = formatWindow(w, nowMs);
                    return <div className="plan-usage-window" key={`${w.kind}-${i}`} title={f.tooltip}>
                      <span className="plan-usage-bar" aria-hidden="true">
                        <span style={{ width: `${f.width}%`, background: f.color }} />
                      </span>
                      <span className="plan-usage-percent">{f.label}</span>
                      <span className="plan-usage-reset">{f.reset}</span>
                    </div>;
                  })}
                  {provider === 'codex' ? <div className="plan-usage-resets" title={resetsTitle}>
                    {formatResets(plan.resets)}
                  </div> : null}
                  {active && <PlanActions key={selected?.id} {...{ plan, selected, header, profiles, onNewSession, close }} />}
                </div>;
              })}
            </section> : null;
          })}
        </div>
        <div className="plan-usage-footer"><span>{data?.generatedAt ? `refreshed ${ago(data.generatedAt, nowMs)}` : 'Not refreshed'}</span>
          <button type="button" className="upd-btn" disabled={busy} onClick={refresh}>{busy ? 'Reading...' : 'Refresh'}</button>
        </div>
        <LeanControl data={data} />
  </div>;
}

function WorkerList({ workers, onOpenWorker, close }) {
  const [confirmClose, setConfirmClose] = useState(null);
  const [outcomes, setOutcomes] = useState({});

  const runClose = async (worker, force) => {
    setOutcomes((current) => ({ ...current, [worker.id]: { busy: true, error: null } }));
    let result;
    try {
      result = await window.harbor.workers.close({
        paneId: worker.paneId,
        sessionId: worker.id,
        force,
      });
    } catch (error) {
      result = { ok: false, reason: String(error?.message || error) };
    }
    if (!result?.ok) {
      setOutcomes((current) => ({
        ...current,
        [worker.id]: { busy: false, error: result?.reason || 'Worker close failed' },
      }));
    }
  };

  const closeWorker = async (worker, event) => {
    event.stopPropagation();
    const prior = confirmClose?.id === worker.id ? confirmClose : null;
    const { armed, fire } = armedConfirmClick(prior, Date.now(), { id: worker.id });
    if (!fire) {
      setConfirmClose(armed);
      setTimeout(() => setConfirmClose((cur) => (cur === armed ? null : cur)), DISARM_MS);
      return;
    }
    setConfirmClose(null);
    await runClose(worker, false);
  };

  if (!workers.length) return null;
  return <>
    <div className="needs-updates">Workers</div>
    {workers.map((worker) => {
      const outcome = outcomes[worker.id];
      return (
        <div key={worker.id} className={`workers-menu-item${outcome?.error ? ' error' : ''}`}>
          <div className="workers-menu-row">
            <button
              type="button"
              className="workers-menu-open"
              title={worker.childTitle || worker.title}
              onClick={() => { close(); onOpenWorker(worker); }}
            >
              {worker.childTitle || worker.title}
            </button>
            <button
              type="button"
              className={`workers-menu-close${confirmClose?.id === worker.id ? ' confirm' : ''}`}
              title={confirmClose?.id === worker.id ? 'Click again to close this worker' : 'Close this worker (kills its session)'}
              aria-label={`Close ${worker.childTitle || worker.title}`}
              disabled={outcome?.busy}
              onClick={(e) => closeWorker(worker, e)}
            >
              {outcome?.busy ? '…' : (confirmClose?.id === worker.id ? 'close?' : <CloseMark size={10} />)}
            </button>
          </div>
          {outcome?.error ? (
            <div className="workers-menu-error" role="alert">
              <span>{outcome.error}</span>
              <button type="button" disabled={outcome.busy} onClick={() => runClose(worker, true)}>
                Force close
              </button>
            </div>
          ) : null}
        </div>
      );
    })}
  </>;
}

// Provider CLI updates (2026-09-03). The chip is the whole notice: it appears
// only when a provider CLI has a newer version the user has not skipped, and
// nothing here installs anything until a click says so. The menu shows WHAT the
// update changes (the release-note lines for exactly the versions being
// crossed) and WHAT IT MAY BREAK IN HARBOR (lines matching a Harbor contract
// are highlighted with the reason and the proof command), because an
// update that silently undoes something we built, and costs a day to find, is
// the failure this exists to prevent.
function relAgo(iso) {
  if (!iso) return 'never';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return 'never';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  if (mins < 1440) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
}

function isNewerVersion(latest, installed) {
  if (!latest || !installed) return false;
  const parse = (value) => {
    const text = String(value).trim();
    const dash = text.indexOf('-');
    const core = (dash < 0 ? text : text.slice(0, dash)).split('.').map((p) => parseInt(p, 10) || 0);
    return { core, suffix: dash < 0 ? '' : text.slice(dash + 1) };
  };
  const a = parse(latest);
  const b = parse(installed);
  for (let i = 0; i < Math.max(a.core.length, b.core.length); i += 1) {
    const d = (a.core[i] ?? 0) - (b.core[i] ?? 0);
    if (d) return d > 0;
  }
  return Boolean(!a.suffix && b.suffix);
}

const CLI_IDS = ['claude', 'codex', 'cursor', 'gemini'];
function pendingList(state) {
  const providers = state?.providers || {};
  return CLI_IDS
    .map((id) => providers[id])
    .filter((p) => p && isNewerVersion(p.latest, p.installed) && !(p.dismissed || []).includes(p.latest));
}

// Harbor's own newer version, unless it was skipped (main/providers/harbor-release.js).
function newHarbor(state) {
  const harbor = state?.harbor;
  return harbor && !harbor.skipped && isNewerVersion(harbor.latest, harbor.installed) ? harbor : null;
}

// Providers with a recent successful install still worth reviewing. Config drift
// usually shows on the CLI's FIRST RUN after an update, hours later, so the chip
// must stay reachable for a few days after an install, otherwise the compare and
// restore controls vanish the instant the install succeeds (2026-09-03).
const REVIEW_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
function reviewList(state, now = Date.now()) {
  const providers = state?.providers || {};
  return CLI_IDS
    .map((id) => providers[id])
    .filter((p) => {
      const last = p?.history?.[0];
      return Boolean(last && last.ok && last.at && (now - Date.parse(last.at)) < REVIEW_WINDOW_MS);
    });
}

function ProviderRow({ provider, onChanged }) {
  const [notes, setNotes] = useState(null);
  const [openNotes, setOpenNotes] = useState(false);
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState(null);
  const [diff, setDiff] = useState(null);
  const [confirmRestore, setConfirmRestore] = useState(null);
  const [confirmBack, setConfirmBack] = useState(null);
  const [error, setError] = useState('');

  // Three states, not two. A SKIPPED update must never render as "up to date":
  // the newer version still exists and the user chose not to take it, and
  // saying otherwise is the kind of quiet lie that costs a day later.
  const hasNewer = isNewerVersion(provider.latest, provider.installed);
  const skipped = hasNewer && (provider.dismissed || []).includes(provider.latest);
  const pending = hasNewer && !skipped;

  // The target moved (a Check now found a newer version): drop the notes cached
  // for the old target so "What's new" cannot show one version's notes beside an
  // Install button for another (2026-09-03).
  const latestRef = useRef(provider.latest);
  latestRef.current = provider.latest;
  useEffect(() => {
    setNotes(null);
    setOpenNotes(false);
  }, [provider.latest]);

  const loadNotes = async () => {
    if (openNotes) { setOpenNotes(false); return; }
    setOpenNotes(true);
    if (notes) return;
    setBusy('notes');
    const target = provider.latest;
    try {
      const fetched = await window.harbor.cliUpdates.notes({ provider: provider.id });
      // Only commit if the target has not moved out from under this request; a
      // stale response would otherwise re-cache notes for a version no longer
      // being installed (2026-09-03 round-2 fix).
      if (latestRef.current === target) setNotes(fetched);
    } catch (e) {
      setError(String(e?.message || e));
    }
    setBusy('');
  };

  // The version before this one, still in its own folder (gemini-release.js): the same step, without a download.
  const goBack = () => {
    const { armed, fire } = armedConfirmClick(confirmBack, Date.now(), { id: provider.id });
    setConfirmBack(fire ? null : armed);
    if (fire) runInstall(provider.install.back);
    else setTimeout(() => setConfirmBack((cur) => (cur === armed ? null : cur)), DISARM_MS);
  };
  const { received, total } = provider.progress || {};
  const downloaded = !received ? '' : total ? ` ${Math.floor((received / total) * 100)}%` : ` ${Math.round(received / 1e6).toLocaleString('en-US')} MB`;

  const runInstall = async (version = provider.latest) => {
    setBusy(version === provider.latest ? 'install' : 'back');
    setError('');
    try {
      const r = await window.harbor.cliUpdates.install({ provider: provider.id, version });
      setResult(r);
      if (!r?.ok) setError(r?.error || r?.reason || 'install failed');
    } catch (e) {
      setError(String(e?.message || e));
    }
    setBusy('');
    onChanged?.();
  };

  const runSkip = async () => {
    setBusy('skip');
    try {
      await window.harbor.cliUpdates.dismiss({ provider: provider.id, version: provider.latest });
    } catch (e) {
      setError(String(e?.message || e));
    }
    setBusy('');
    onChanged?.();
  };

  const runDiff = async () => {
    setBusy('diff');
    setError('');
    try {
      const r = await window.harbor.cliUpdates.configDiff({ provider: provider.id });
      setDiff(r);
      if (!r?.ok) setError(r.reason || 'no snapshot to compare');
    } catch (e) {
      setError(String(e?.message || e));
    }
    setBusy('');
  };

  const runRestore = async () => {
    const prior = confirmRestore;
    const { armed, fire } = armedConfirmClick(prior, Date.now(), { id: provider.id });
    if (!fire) {
      setConfirmRestore(armed);
      setTimeout(() => setConfirmRestore((cur) => (cur === armed ? null : cur)), DISARM_MS);
      return;
    }
    setConfirmRestore(null);
    setBusy('restore');
    try {
      const r = await window.harbor.cliUpdates.restoreConfig({ provider: provider.id, snapshotId: diff?.snapshotId });
      setDiff({ ...diff, restored: r });
      if (!r?.ok) setError(r?.reason || 'restore failed');
    } catch (e) {
      setError(String(e?.message || e));
    }
    setBusy('');
  };

  const verify = notes?.verify || [];

  return (
    <div className={`upd-row${pending ? ' pending' : ''}`}>
      <div className="upd-row-head">
        <span className="upd-name">{provider.label || provider.id}</span>
        <span className="upd-versions">
          <span className="upd-from">{provider.installed || (provider.install?.method === 'unknown' ? 'version unknown' : 'not installed')}</span>
          {/* The arrow only earns its place when the two versions differ; an
              up-to-date CLI pointing at itself is noise. */}
          {hasNewer ? (
            <>
              <span className="upd-arrow" aria-hidden="true">{'→'}</span>
              <span className={`upd-to${pending ? ' new' : ''}`}>{provider.latest}</span>
            </>
          ) : null}
        </span>
      </div>
      {provider.error ? <div className="upd-note-error">{provider.error}</div> : null}
      {/* How this CLI is installed decides the upgrader (cli-updates.js
          describeInstall): brew for a Homebrew copy, and for a copy Harbor
          will not upgrade (native installer, unrecognised) the way to do it. */}
      {provider.install?.hint ? <div className="upd-uptodate">{provider.install.hint}</div> : null}
      {hasNewer && provider.install?.untried ? <div className="upd-flagsummary">{provider.install.untried}</div> : null}
      {!hasNewer && !provider.error && (provider.installed || !provider.install?.hint) ? (
        <div className="upd-uptodate">
          {!provider.latest ? 'latest version unknown; use the CLI’s own update command'
            : provider.installed ? 'up to date' : `newest version: ${provider.latest}`}
        </div>
      ) : null}
      {skipped ? (
        <div className="upd-uptodate">
          {`${provider.latest} is available, skipped. The chip stays quiet; you can still install it here.`}
        </div>
      ) : null}
      {hasNewer ? (
        <>
          <div className="upd-actions">
            {provider.install?.manual ? null : (
              <button type="button" className="upd-btn primary" disabled={Boolean(busy)} onClick={() => runInstall()}>
                {busy === 'install' ? `Installing…${downloaded}` : 'Install'}
              </button>
            )}
            {skipped ? null : (
              <button type="button" className="upd-btn" disabled={Boolean(busy)} onClick={runSkip}>
                {busy === 'skip' ? '…' : 'Skip this version'}
              </button>
            )}
            <button
              type="button"
              className={`upd-btn upd-notes-toggle${openNotes ? ' on' : ''}`}
              aria-expanded={openNotes}
              onClick={loadNotes}
            >
              {openNotes ? 'Hide what’s new' : 'What’s new'}
            </button>
          </div>
          {provider.flags?.length ? (
            <div className="upd-flagsummary">
              {`may affect Harbor: ${provider.flags.join(', ')}`}
            </div>
          ) : null}
        </>
      ) : null}
      {openNotes ? (
        <div className="upd-notes">
          {busy === 'notes' ? <div className="upd-empty">Loading release notes…</div> : null}
          {notes?.unavailable ? <div className="upd-note-error">{notes.unavailable}</div> : null}
          {(notes?.sections || []).map((section) => (
            <div className="upd-section" key={section.version}>
              <div className="upd-section-title">{section.version}</div>
              {section.lines.map((line, i) => (
                // eslint-disable-next-line react/no-array-index-key
                <div className={`upd-line${line.flags.length ? ' flagged' : ''}`} key={`${section.version}-${i}`}>
                  <div className="upd-line-text">{line.text}</div>
                  {line.flags.map((flag) => (
                    <div className="upd-why" key={flag.id}>
                      <span className="upd-why-tag">{flag.id}</span>
                      <span className="upd-why-text">{`may affect Harbor: ${flag.why}`}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ))}
          {notes && !notes.sections?.length && !notes.unavailable ? (
            <div className="upd-empty">No release notes for the versions being crossed.</div>
          ) : null}
        </div>
      ) : null}
      {result ? (
        <div className={`upd-result${result.ok ? ' ok' : ' bad'}`}>
          <div>{result.ok ? `Installed ${result.installed}` : `Install failed: ${result.error || 'unknown'}`}</div>
          {result.command ? <div className="upd-cmd">{result.command}</div> : null}
          {result.output ? <pre className="upd-output">{result.output}</pre> : null}
          {verify.length ? (
            <div className="upd-verify">
              <div className="upd-verify-title">Verify what this touched</div>
              {verify.map((flag) => (
                <div className="upd-verify-row" key={flag.id}>
                  <span className="upd-why-tag">{flag.id}</span>
                  <code>{flag.verify}</code>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {provider.history?.length || result || provider.install?.back ? (
        <div className="upd-actions">
          {provider.install?.back ? (
            <button type="button" className={`upd-btn${confirmBack ? ' confirm' : ''}`} disabled={Boolean(busy)} onClick={goBack}>
              {busy === 'back' ? 'Going back…' : confirmBack ? `Start ${provider.install.back}? Click again` : `Go back to ${provider.install.back}`}
            </button>
          ) : null}
          <button type="button" className="upd-btn" disabled={Boolean(busy)} onClick={runDiff}>
            {busy === 'diff' ? '…' : 'Compare config since update'}
          </button>
          {diff?.ok ? (
            <button
              type="button"
              className={`upd-btn danger${confirmRestore ? ' confirm' : ''}`}
              disabled={Boolean(busy)}
              onClick={runRestore}
            >
              {confirmRestore ? 'Restore? click again' : 'Restore snapshot'}
            </button>
          ) : null}
        </div>
      ) : null}
      {diff?.ok ? (
        <div className="upd-diff">
          <div className="upd-diff-head">
            {`snapshot ${diff.snapshotId} · ${diff.changedCount} file${diff.changedCount === 1 ? '' : 's'} changed since`}
          </div>
          {diff.files.map((file) => (
            <div className="upd-diff-file" key={file.source}>
              <div className="upd-diff-path">{file.source}</div>
              {file.missing ? <div className="upd-diff-line removed">file is gone</div> : null}
              {file.diff?.kind === 'text' ? (
                <div className="upd-diff-line">
                  {file.diff.changed ? `changed (${file.diff.lineDelta >= 0 ? '+' : ''}${file.diff.lineDelta} lines)` : 'unchanged'}
                </div>
              ) : null}
              {file.diff?.kind === 'json' ? (
                <>
                  {file.diff.added.map((entry) => (
                    <div className="upd-diff-line added" key={`a-${entry.key}`}>{`+ ${entry.key}: ${entry.value}`}</div>
                  ))}
                  {file.diff.removed.map((entry) => (
                    <div className="upd-diff-line removed" key={`r-${entry.key}`}>{`- ${entry.key}: ${entry.value}`}</div>
                  ))}
                  {file.diff.changed.map((entry) => (
                    <div className="upd-diff-line changed" key={`c-${entry.key}`}>{`~ ${entry.key}: ${entry.from} → ${entry.to}`}</div>
                  ))}
                  {!file.diff.added.length && !file.diff.removed.length && !file.diff.changed.length ? (
                    <div className="upd-diff-line">unchanged</div>
                  ) : null}
                </>
              ) : null}
            </div>
          ))}
          {diff.restored ? (
            <div className={`upd-result${diff.restored.ok ? ' ok' : ' bad'}`}>
              {diff.restored.ok ? `Restored ${diff.restored.restored.length} file(s)` : 'Restore failed'}
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? <div className="upd-note-error" role="alert">{error}</div> : null}
    </div>
  );
}

// Harbor itself, first in the list. It has no Install: the download page names the
// file for each system and what the system will warn of.
function HarborRow({ harbor, onChanged }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const newer = isNewerVersion(harbor.latest, harbor.installed);
  const skip = async () => {
    setError('');
    try {
      const answer = await window.harbor.cliUpdates.dismiss({ provider: 'harbor', version: harbor.latest });
      if (!answer?.ok) setError(answer?.reason || 'could not skip this version');
    } catch (failed) { setError(String(failed?.message || failed)); }
    onChanged?.();
  };
  return (
    <div className={`upd-row upd-harbor${newer && !harbor.skipped ? ' pending' : ''}`}>
      <div className="upd-row-head">
        <span className="upd-name">Harbor</span>
        <span className="upd-versions">
          <span className="upd-from">{harbor.installed}</span>
          {newer ? <><span className="upd-arrow" aria-hidden="true">{'→'}</span><span className={`upd-to${harbor.skipped ? '' : ' new'}`}>{harbor.latest}</span></> : null}
        </span>
      </div>
      {harbor.error ? <div className="upd-note-error">{harbor.error}</div> : null}
      {!newer && harbor.latest && !harbor.error ? <div className="upd-uptodate">up to date</div> : null}
      {newer ? (
        <>
          <div className="upd-uptodate">
            {harbor.skipped ? `${harbor.latest} is available, skipped.`
              : harbor.fromSource ? 'This copy runs from its source folder: get the new code with git pull, then run npm ci and npm run build in app, and restart Harbor.'
                : 'Install it over this one. Your sessions, notes and settings stay.'}
          </div>
          <div className="upd-actions">
            <a className="upd-btn primary" href={harbor.url} target="_blank" rel="noopener noreferrer">{harbor.fromSource ? 'Open release page' : 'Open download page'}</a>
            {harbor.skipped ? null : <button type="button" className="upd-btn" onClick={skip}>Skip this version</button>}
            {harbor.sections?.length ? (
              <button type="button" className={`upd-btn upd-notes-toggle${open ? ' on' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? 'Hide what’s new' : 'What’s new'}
              </button>
            ) : null}
          </div>
        </>
      ) : null}
      {newer && open ? (
        <div className="upd-notes">
          {harbor.sections.map((section) => (
            <div className="upd-section" key={section.version}>
              <div className="upd-section-title">{section.version}</div>
              {section.lines.length ? section.lines.map((line) => <div className="upd-line" key={line}><div className="upd-line-text">{line}</div></div>)
                : <div className="upd-empty">The release page has the list.</div>}
            </div>
          ))}
        </div>
      ) : null}
      {error ? <div className="upd-note-error" role="alert">{error}</div> : null}
    </div>
  );
}

function UpdatesChip({ report }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const [state, setState] = useState(null);
  const [checking, setChecking] = useState(false);
  const chipRef = useRef(null);

  const refresh = async () => {
    try {
      setState(await window.harbor?.cliUpdates?.getState?.());
    } catch { /* the chip simply stays hidden */ }
  };

  useEffect(() => {
    refresh();
    const off = window.harbor?.cliUpdates?.onChanged?.((next) => setState(next));
    return () => { if (off) off(); };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const pending = pendingList(state);
  const reviewable = reviewList(state);
  // The chip shows for a pending update OR for a recent install still worth a
  // config review, so the compare and restore controls do not disappear the
  // instant an install succeeds (2026-09-03).
  const harbor = newHarbor(state);
  const count = pending.length + (harbor ? 1 : 0);
  const visible = count > 0 || reviewable.length > 0;
  useEffect(() => { if (!visible) setOpen(false); }, [visible]);

  const toggle = () => {
    if (!open && chipRef.current) {
      const rect = chipRef.current.getBoundingClientRect();
      setPos({
        top: rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 452)),
      });
    }
    setOpen((o) => !o);
  };

  const checkNow = async () => {
    setChecking(true);
    try {
      setState(await window.harbor.cliUpdates.check());
    } catch { /* the last-checked stamp simply does not move */ }
    setChecking(false);
  };

  useEffect(() => {
    report({ count, reviewOnly: visible && !count, checking, checked: state?.checkedAt,
      open: () => chipRef.current?.click(), check: checkNow });
  }, [state, checking, report]);
  if (!visible) return null;
  const rows = CLI_IDS
    .map((id) => state?.providers?.[id])
    .filter(Boolean);
  // Amber and a count while an update is pending; a quiet "review" once nothing
  // is pending but a recent install can still be checked for config drift.
  const reviewOnly = count === 0;
  const onlyHarbor = harbor && count === 1;
  const chipTitle = reviewOnly
    ? 'A CLI was updated recently: review what it changed or restore its config here'
    : onlyHarbor ? `Harbor ${harbor.latest} is available. See what is new and where to get it.`
      : `${harbor ? 'Harbor and a provider CLI have' : 'A provider CLI has'} an update available (nothing installs until you click Install)`;

  return (
    <>
      <button
        ref={chipRef}
        type="button"
        className={`updates-chip${open ? ' open' : ''}${reviewOnly ? ' review' : ''}`}
        onClick={toggle}
        title={chipTitle}
        aria-haspopup="true"
        aria-expanded={open}
      >
        <span className="updates-dot" aria-hidden="true" />
        {reviewOnly ? 'review' : onlyHarbor ? `Harbor ${harbor.latest} is out` : `${count} ${count === 1 ? 'update' : 'updates'}`}
      </button>
      {open ? createPortal(
        <>
          <button type="button" tabIndex={-1} className="menu-backdrop" aria-label="Close updates" onClick={() => setOpen(false)} />
          <div className="updates-menu" style={pos ? { top: pos.top, left: pos.left } : undefined} aria-label="Updates">
            <div className="updates-menu-head">
              <span className="updates-menu-title">Updates</span>
              <span className="updates-checked">{`checked ${relAgo(state?.checkedAt)}`}</span>
              <button type="button" className="upd-btn" disabled={checking} onClick={checkNow}>
                {checking ? 'Checking…' : 'Check now'}
              </button>
            </div>
            <div className="updates-note">
              Nothing installs on its own. Read what changes first.
            </div>
            {state?.harbor ? <HarborRow harbor={state.harbor} onChanged={refresh} /> : null}
            {rows.map((provider) => (
              <ProviderRow key={provider.id} provider={provider} onChanged={refresh} />
            ))}
          </div>
        </>,
        document.body,
      ) : null}
    </>
  );
}

// Slate title bar: brand left, live status right, window controls far right.
// Still the frameless window's drag region.
// One obvious button to open/close the session rail; state mirrors the
// Sidebar's persisted hidden flag via window events (Ctrl+Shift+B does the same).
function RailToggle() {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const onState = (event) => setHidden(Boolean(event.detail?.hidden));
    window.addEventListener('harbor-rail-state', onState);
    return () => window.removeEventListener('harbor-rail-state', onState);
  }, []);
  return (
    <button
      type="button"
      className={`rail-toggle-btn${hidden ? ' closed' : ''}`}
      title={hidden ? 'Show the session rail (Ctrl+Shift+B)' : 'Hide the session rail (Ctrl+Shift+B)'}
      aria-label={hidden ? 'Show the session rail' : 'Hide the session rail'}
      aria-pressed={!hidden}
      onClick={() => window.dispatchEvent(new CustomEvent('harbor-rail-toggle'))}
    >
      <PaneIcon left={hidden} />
    </button>
  );
}

export function TitleBar({ jumpOpen, onToggleJump, sharing, shareError, onOpenHelp, onOpenPreferences, onNewSession, needs: activity = null, workers, onOpenWorker, profiles, stageLayout, onCommand }) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    let gotEvent = false;
    const off = window.harbor.win?.onMaximizeChange?.((m) => { gotEvent = true; setMaximized(Boolean(m)); });
    window.harbor.win?.isMaximized?.()
      .then((m) => { if (active && !gotEvent) setMaximized(Boolean(m)); })
      .catch(() => {});
    return () => { active = false; if (off) off(); };
  }, []);

  const sample = useMemory();
  const [updates, report] = useState({});
  const search = <SearchButton open={jumpOpen} onToggle={onToggleJump} />;
  const plans = close => <Plans selected={activity?.sessions.get(activity.selectedId)}
    header={activity?.transcripts.get(activity.selectedId)?.header} {...{ profiles, close, onNewSession }} />;
  const needs = activity && { ...activity, search, sample, updates, sharing, stageLayout,
    onNewSession, onOpenHelp, onOpenPreferences, plans,
    workerList: (close) => <WorkerList workers={workers} onOpenWorker={onOpenWorker} close={close} /> };
  const minimize = () => window.harbor.win?.minimize?.();
  const toggleMaximize = () => window.harbor.win?.toggleMaximize?.();
  const close = () => window.harbor.win?.close?.();

  const onDoubleClick = (event) => {
    if (event.target.closest('.titlebar-controls') || event.target.closest('.app-menu')
      || event.target.closest('.island-body')
      || event.target.closest('.titlebar-layouts')
      || event.target.closest('.updates-chip')
      || event.target.closest('.machine')) return;
    toggleMaximize();
  };

  return (
    <div className="titlebar" onDoubleClick={onDoubleClick}>
      <div className="titlebar-side">
      <div className="titlebar-left">
        <AppMenu onOpenHelp={onOpenHelp} onOpenPreferences={onOpenPreferences} onNewSession={onNewSession} profiles={profiles} />
        <RailToggle />
      </div>
      <div className="titlebar-brand">
        <img className="titlebar-mark" src={harborMark} alt="" aria-hidden="true" />
        <span className="titlebar-wordmark">Harbor</span>
      </div>
      {needs ? <LayoutButtons className="titlebar-layouts" value={stageLayout} choose={(id) => onCommand('layout-' + id)} /> : null}
      </div>
      <div className="titlebar-spacer" aria-hidden="true" />
      {sharing?.hideContents && sharing.hideContents !== 'off' && <button type="button" className="share-mark" onClick={onOpenPreferences}>{sharingRules.banner(sharing.hideContents)}</button>}
      {shareError && <span className="share-mark">Sharing preference could not be saved</span>}
      {sharing?.contentProtection && <button type="button" className="share-mark" title="Left out of screen shares" onClick={onOpenPreferences}>Protected</button>}
      {needs ? <NeedsTray {...needs} /> : null}
      {/* Top right, beside the window buttons (Pat, 2026-12-27). The machine's gauges are
          last: always there, so they never move when the updates notice comes and goes. */}
      <div className="titlebar-side titlebar-end">
      <div className="titlebar-status">
        <UpdatesChip report={report} />
        <MachineGauges sample={sample} />
      </div>
      <div className="titlebar-controls" role="group" aria-label="Window controls">
        {!needs && search}
        <button type="button" className="titlebar-btn" aria-label="Minimize" title="Minimize" onClick={minimize}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect x="1" y="4.6" width="8" height="0.9" fill="currentColor" />
          </svg>
        </button>
        <button
          type="button"
          className="titlebar-btn"
          aria-label={maximized ? 'Restore' : 'Maximize'}
          title={maximized ? 'Restore' : 'Maximize'}
          onClick={toggleMaximize}
        >
          {maximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <rect x="1.4" y="2.6" width="5" height="5" fill="none" stroke="currentColor" strokeWidth="0.9" />
              <path d="M3.4 2.6 V1.4 H8.6 V6.6 H7.4" fill="none" stroke="currentColor" strokeWidth="0.9" />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <rect x="1.4" y="1.4" width="7.2" height="7.2" fill="none" stroke="currentColor" strokeWidth="0.9" />
            </svg>
          )}
        </button>
        <button type="button" className="titlebar-btn titlebar-btn-close" aria-label="Close" title="Close" onClick={close}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.6 1.6 L8.4 8.4 M8.4 1.6 L1.6 8.4" stroke="currentColor" strokeWidth="1.1" />
          </svg>
        </button>
      </div>
      </div>
    </div>
  );
}
