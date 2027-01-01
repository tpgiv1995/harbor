import { CloseMark } from '../../../src/renderer/Marks.jsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useCapabilities } from './use-capabilities.js';
import { geminiFamily, geminiSwitchCommand, sessionEffortOptions, optionsForPlan, effortLabel } from '../../../src/renderer/session-model-options.cjs';
import { currentModel } from '../../../src/renderer/session-config-mode.cjs';
import { MODE_LABEL } from '../../../src/shared/permission-modes.cjs';
import './capability.css';
import { ReopenSession } from '../newsession/AccessFields.jsx';
import { providerPlans, planMoveReason } from '../../../src/shared/plan-options.cjs';
import { PlanChoices } from './PlanChoices.jsx';
import { providerLabel } from '../provider-labels.cjs';

const EFFORT_LABELS = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' };

export function CapabilitySheet({ open, onClose, client, session, header, onApplied }) {
  const { capabilities: caps, options, permissionMode, setPermissionMode, error } = useCapabilities(open ? client : null, session);
  const [applying, setApplying] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmPlan, setConfirmPlan] = useState(null);
  const [movedHome, setMovedHome] = useState(null);
  const activeSession = useRef(null);
  activeSession.current = `${session?.id}:${session?.paneId}`;
  const provider = session?.provider || 'claude';
  // Model and effort are chosen when a Cursor session starts: a button here could
  // only fail.
  const fixedAtStart = provider === 'cursor';
  // Full access stands over every mode Gemini cycles through.
  const cycles = Boolean(session?.paneId) && (provider === 'claude' || (provider === 'gemini' && permissionMode !== 'Full access'));
  const plans = providerPlans(options, provider);
  const currentHome = movedHome || session?.home || session?.profileId || session?.configHome;
  const currentPlan = plans.find(p => p.id === currentHome || p.configHome === currentHome);
  const moveReason = planMoveReason(session, header) || (!currentPlan ? 'The current plan has not been identified.' : '');
  useEffect(() => { setConfirmPlan(null); setMovedHome(null); setNotice(''); setApplying(''); }, [session?.id, session?.paneId]);
  useEffect(() => { if (!open || moveReason) setConfirmPlan(null); }, [open, moveReason]);
  const providerOptions = optionsForPlan(options, provider, currentPlan?.id);
  const running = currentModel(header, session?.model, null);
  // Aliases and pinned versions are DIFFERENT things and were being poured
  // into one flat list, so the sheet showed "Fable 5" and "Opus 5" twice with
  // nothing to say why: it read as a rendering bug. They are two groups now,
  // aliases first, because the alias is what this repo wants chosen (it tracks
  // the current flagship, so a new Opus needs no Harbor change) and a pinned id
  // is the deliberate exception.
  const normalize = (row) => ({
    value: row.value || row.alias || row.id,
    label: row.label || row.value || row.alias || row.id,
    hint: row.id && row.id !== row.label ? row.id : row.hint,
  });
  const modelGroups = useMemo(() => {
    if (provider !== 'claude') {
      return [{ key: 'models', title: null, rows: (providerOptions?.models || []).map(normalize).filter((r) => r.value && (!['codex', 'gemini'].includes(provider) || r.value !== 'default')) }];
    }
    const families = (caps?.models?.families || []).map(normalize).filter((r) => r.value);
    // This sheet switches the RUNNING session (/model), so a version the
    // installed CLI only launches (switchable: false) is left out.
    const versions = (caps?.models?.versions || []).filter((r) => r.switchable !== false).map(normalize).filter((r) => r.value);
    return [
      { key: 'families', title: 'Latest', note: 'Tracks the current release', rows: families },
      { key: 'versions', title: 'Pinned versions', note: 'Stays on exactly this build', rows: versions },
    ].filter((group) => group.rows.length);
  }, [caps, provider, providerOptions]);
  const models = useMemo(() => modelGroups.flatMap((group) => group.rows), [modelGroups]);
  const efforts = provider === 'claude' ? (caps?.effort?.levels || providerOptions?.efforts || [])
    : sessionEffortOptions({ providerOptions, model: geminiFamily(header?.model?.id || session?.model) || 'default' }).levels;

  if (!open) return null;
  const movePlan = async () => {
    if (!confirmPlan || moveReason || applying) return;
    const target = confirmPlan;
    const identity = activeSession.current;
    setConfirmPlan(null);
    setApplying('plan');
    setNotice('Changing plan. Waiting for Claude to exit cleanly and resume this conversation.');
    try {
      const result = await client.call('resume-session', {
        id: session.id, detectedHome: target.id,
        movePlan: { confirmed: true, fromHome: currentPlan.id, paneId: session.paneId },
      });
      if (result?.ok === false) throw new Error(result.reason || 'Plan change failed');
      if (activeSession.current !== identity) return;
      setMovedHome(target.id);
      setNotice(`This conversation is now on ${target.label || target.id}.`);
      onApplied?.({ home: target.id });
    } catch (cause) { if (activeSession.current === identity) setNotice(String(cause?.message || cause)); }
    finally { if (activeSession.current === identity) setApplying(''); }
  };
  const sendSetting = async (kind, value) => {
    setApplying(`${kind}:${value}`);
    setNotice('');
    const result = await client.call('session:send', {
      sessionId: session.id,
      text: provider === 'gemini' ? geminiSwitchCommand({ providerOptions, [kind]: value, current: header?.effort || session?.effort }) : `/${kind} ${value}`,
      pane: session.paneId ? { paneId: session.paneId, workspaceId: session.workspaceId } : null,
      detectedHome: session.home,
      provider,
    }).catch((cause) => ({ ok: false, reason: String(cause?.message || cause) }));
    if (result?.ok && kind === 'model' && provider === 'codex') {
      onApplied?.({ model: value, label: models.find(row => row.value === value)?.label,
        effort: providerOptions?.defaultEffortsByModel?.[value] || null });
    } else if (result?.ok) onApplied?.({ [kind]: value });
    setNotice(result?.ok ? `${kind === 'model' ? 'Model' : 'Effort'} change sent to this session.` : (result?.reason || 'Change failed'));
    setApplying('');
  };
  const cyclePermission = async () => {
    if (!session?.paneId) return;
    setApplying('permission');
    const result = await client.call('capabilities:cycle-permission-mode', {
      paneId: session.paneId, workspaceId: session.workspaceId, sessionId: session.id,
    }).catch((cause) => ({ ok: false, reason: String(cause?.message || cause) }));
    if (result?.ok) setPermissionMode(result.mode ?? null);
    else setNotice(result?.reason || 'Permission mode change failed');
    setApplying('');
  };

  return <div className="mobile-sheet-backdrop" onClick={(event) => event.target === event.currentTarget && onClose()}>
    <section className="mobile-sheet capability-sheet" role="dialog" aria-modal="true" aria-labelledby="capability-title">
      <header className="mobile-sheet-head"><div><span>Session</span><h2 id="capability-title">Capabilities</h2></div><button type="button" onClick={onClose} aria-label="Close"><CloseMark size={14} /></button></header>
      <div className="mobile-sheet-scroll">
        <div className="cap-current"><span>{providerLabel(provider, provider)}</span><strong>{header?.model?.name || header?.model?.label || header?.model?.id || session?.modelLabel || session?.model || 'Model not reported'}</strong><small>{effortLabel(header?.effort || session?.effort) || 'Effort not reported'}</small></div>
        {error ? <p className="sheet-error" role="alert">{error}</p> : null}
        <section className="cap-plan"><h3>Plan</h3>
          <p className="cap-plan-current">Current: {currentPlan?.label || currentHome || 'Not reported'}</p>
          {provider === 'claude' ? <PlanChoices plans={plans} value={currentPlan?.id}
            disabled={Boolean(moveReason || applying)} onChange={id => { if (id !== currentPlan?.id) setConfirmPlan(plans.find(p => p.id === id)); }} /> : null}
          {moveReason ? <p className="cap-note">{moveReason}</p> : null}
          {confirmPlan ? <div className="cap-plan-confirm" role="alertdialog" aria-label="Change plan">
            <p>Continue this session on {confirmPlan.label || confirmPlan.id}? Claude restarts in this window; the conversation carries over.</p>
            <button type="button" onClick={movePlan}>Continue</button>
            <button type="button" onClick={() => setConfirmPlan(null)}>Cancel</button>
          </div> : null}
        </section>
        {!session?.paneId && ['gemini', 'codex'].includes(provider)
          ? <ReopenSession key={session.id} {...{ client, session, header, options, providerOptions, caps, onClose }} />
          : <>
        {fixedAtStart ? (
          <section><h3>Model and effort</h3>
            <p className="cap-note">Harbor cannot change these in a running {providerLabel(provider, provider)} session. Start a new {providerLabel(provider, provider)} session to choose others.</p>
          </section>
        ) : modelGroups.map((group) => (
          <section key={group.key}>
            <h3>{group.title ? `Model · ${group.title}` : 'Model'}</h3>
            {group.note ? <p className="cap-note">{group.note}</p> : null}
            <div className="cap-choice-list">
              {group.rows.map((model) => (
                <button type="button" key={`${group.key}:${model.value}`} aria-pressed={model.value === running} className={model.value === running ? 'on' : undefined} onClick={() => sendSetting('model', model.value)} disabled={Boolean(applying)}>
                  <span>{model.label}</span>
                  {model.hint ? <small>{model.hint}</small> : null}
                </button>
              ))}
            </div>
          </section>
        ))}
        {fixedAtStart ? null : <section><h3>Effort</h3><div className="cap-efforts" role="radiogroup" aria-label="Effort">{efforts.filter((value) => value !== 'default').map((value) => {
          // The session's current effort is marked, so a change is a choice
          // between visible states rather than a guess (2026-10-21 review).
          const on = value === (header?.effort || session?.effort);
          return <button type="button" key={value} role="radio" aria-checked={on} className={on ? 'on' : undefined} onClick={() => sendSetting('effort', value)} disabled={Boolean(applying)}>{EFFORT_LABELS[value] || effortLabel(value)}</button>;
        })}</div>{caps?.effort?.note ? <p className="cap-note">{caps.effort.note}</p> : null}</section>}
        <section><h3>Permission mode</h3><button type="button" className="cap-permission" onClick={cyclePermission} disabled={!cycles || Boolean(applying)}><span>{provider === 'cursor' ? 'Not shown here' : permissionMode === undefined ? 'Reading…' : permissionMode === null ? (session?.paneId ? 'Unreadable' : 'Not controlled') : (MODE_LABEL[permissionMode] || permissionMode)}</span><small>{provider === 'cursor' ? 'Set in its terminal on the PC' : cycles ? 'Tap to cycle' : 'Set when it starts'}</small></button></section>
        </>}
        <section><h3>Plugins</h3><div className="cap-plugin-list">{caps?.plugins?.length ? caps.plugins.map((plugin) => <div key={`${plugin.name}:${plugin.marketplace}`}><span>{plugin.name}</span><small>{plugin.enabled ? 'on' : 'off'}</small></div>) : <p className="cap-note">No plugins reported</p>}</div></section>
        <section><h3>Slash commands</h3><div className="cap-command-list">{(caps?.commands || []).map((command) => <div key={`${command.source}:${command.name}`}><code>{command.name}</code><small>{command.source}</small></div>)}</div></section>
      </div>
      {notice ? <div className="sheet-notice" role="status">{notice}</div> : null}
    </section>
  </div>;
}
