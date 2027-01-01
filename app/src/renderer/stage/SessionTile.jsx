import { WorkTime } from './Work.jsx';
import work from './work.cjs';
import React, { forwardRef, memo, useEffect, useMemo, useState } from 'react';
import { HeaderIcon } from '../Marks.jsx';
import './window.css';
import { useCallback } from '../use-callback.js';
import sharingRules from '../../shared/sharing.cjs';
import { Conversation } from './Conversation.jsx';
import { XtermPane } from '../terminal/XtermPane.jsx';
import { projectColor } from './project-colors.js';
import { ProjectIcon } from './ProjectIcon.jsx';
import { providerIdentity, providerModel, ProfileBadge, useProfiles, resolveProfile } from '../providers.js';
import modelNames from '../../shared/model-name.cjs';
import { AskCard } from './AskCard.jsx';
import queueModel from './queue-model.cjs';
import turnMetaHelpers from './turn-meta.cjs';
import { AskForm } from './AskForm.jsx';
import { PromptForm } from './PromptForm.jsx';
import { useTerminalDialogs } from './use-dialog-state.js';
import { cacheFreshness, describeCacheFreshness } from './cache-freshness.cjs';
import { WorkflowStrip } from './WorkflowStrip.jsx';
import { terminalView, terminalFallbackNote, windowClickArms, headerKeepsKeys } from './terminal-view.cjs';
import { planInChip } from './provider-rules.cjs';
import { CopySessionId } from './CopySessionId.jsx';
import { MuteBell } from './MuteBell.jsx';
import RenameField, { PencilIcon } from '../RenameField.jsx';
import { runStateCue } from '../../shared/session-run-state.cjs';
import { QUIET_MS, quietSince, railStatus } from '../sidebar/rail-status.cjs';
import { pulse } from '../pulse.js';
import { createPortal } from 'react-dom';
import { PlanCard } from './PlanCard.jsx';
import planReview from './plan-review.cjs';

const EFFORT_LABEL = { low: 'low', medium: 'med', high: 'high', xhigh: 'xhigh', max: 'max', ultra: 'ultra', persistent: 'persistent' };

// Which providers carry the plan badge inside the model chip lives in provider-rules.cjs (claude,
// codex since 2026-10-31, gemini since 2026-11-23); any other provider that has a home keeps the
// trailing pill.

// Compact token count for the gauge's honest no-percent state ("151k").
function formatContextTokens(tokens) {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  return `${Math.max(1, Math.round(tokens / 1000))}k`;
}

function ContextGauge({ pct, tokens, provider = 'claude' }) {
  if (typeof pct === 'number') {
    const warn = pct >= 90;
    const color = warn ? 'var(--err)' : 'var(--ac)';
    return (
      <span
        className={`gauge${warn ? ' warn' : ''}`}
        style={{ background: `conic-gradient(${color} ${pct}%, rgba(255, 255, 255,.12) 0)` }}
        title={`${pct}% of context used`}
      >
        <span>{pct}</span>
      </span>
    );
  }
  // No percent is known yet (the CLI has not reported its window for this
  // session): show the real token count rather than a guessed fraction.
  if (typeof tokens === 'number' && tokens > 0) {
    return (
      <span
        className="gauge gauge-tokens"
        title={`${tokens.toLocaleString()} tokens in context; window size not yet reported by ${providerIdentity(provider).label}`}
      >
        <span>{formatContextTokens(tokens)}</span>
      </span>
    );
  }
  return null;
}

// Prompt-cache warmth beside the context gauge, from the transcript's own
// usage facts (never guessed; no facts, no chip). Re-derived on a timer
// because warmth expires with no transcript event to repaint on.
function CacheChip({ touchedMs, ttlMs }) {
  const [, bump] = React.useReducer((x) => x + 1, 0);
  React.useEffect(() => {
    if (!touchedMs || !ttlMs) return undefined;
    const timer = setInterval(bump, 30_000);
    return () => clearInterval(timer);
  }, [touchedMs, ttlMs]);
  const info = describeCacheFreshness(cacheFreshness({ touchedMs, ttlMs }));
  if (!info) return null;
  return (
    <span className={`cache-chip cache-${info.state}`} title={info.title}>
      {info.label}
    </span>
  );
}

function headerForOwnedPane(session, pane, header) {
  if (!pane || !session.agentStatus) return header;
  // Agent detection can lag on a busy daemon, so it must never
  // OVERRIDE the transcript's own fresh working signal (live-caught: a session
  // mid-turn showed "ready"). Either source saying "working" wins; a pane
  // blocked on a dialog/question beats both, because typing at it eats input.
  const blocked = session.agentStatus === 'blocked';
  // A live mod publishes the current turn directly, including an idle /clear.
  const working = !blocked && (session.agentStatus === 'working' || (!session.claudeLine && Boolean(header?.working)));
  return {
    ...header,
    blocked,
    working,
    workingText: working
      ? (header?.workingText || header?.text || 'Working…')
      : null,
  };
}

function ModelChip({ model, effort, provider = 'claude', home, profiles, onClick }) {
  const identity = providerIdentity(provider);
  return (
    <button type="button" className={`model model-chip tone-${model?.tone || 'other'}`} data-provider={provider} title="Configure this session" onClick={(event) => { event.stopPropagation(); onClick(); }}>
      <img className="logomk" src={identity.logo} alt="" aria-hidden="true" />
      {/* Its own box so a narrow window shortens the model name and keeps the
          effort tag and plan badge whole (styles.css, the 300px tier). */}
      <span className="model-name">{modelNames.besideLogo(model?.name, provider) || identity.label}</span>
      {effort ? <span className="eff">{EFFORT_LABEL[effort] || effort}</span> : null}
      {planInChip(provider) && home ? (
        <ProfileBadge profileId={home} profiles={profiles} className="model-acct" />
      ) : null}
    </button>
  );
}

function OrchestrationPill({ summary, onClick }) {
  if (!summary?.visible) return null;
  const label = summary.state === 'abandoned'
    ? `Orch abandoned ${summary.done}/${summary.total}`
    : summary.state === 'completed'
      ? `Orch complete ${summary.done}/${summary.total}`
      : `Orch ${summary.done}/${summary.total} ${summary.stateWord || 'no signal'}${summary.signal ? `, ${summary.signal}` : ''}`;
  return (
    <button
      type="button"
      className={`orch-pill ${summary.currentState === 'quiet' ? 'quiet' : ''}`}
      // The pill clips at its max width ("Orch 2/7 quiet, ..."), so the
      // tooltip carries the whole line.
      title={`${label}. Open orchestration status`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => { event.stopPropagation(); onClick(); }}
    >
      {label}
    </button>
  );
}

// One Slate session window: designed conversation by default, the real
// terminal behind the TTY toggle (permission prompts and menus live in the
// pty, not the transcript; a session waiting on one must never be a dead end).
// The question card itself is stage/AskCard.jsx (the answer sheet, 2026-09-03).
const { parseTokenCount, liveMeterLabel, queueChip } = turnMetaHelpers;

// LIVE WORK METER (2026-10-05). While a Claude window is mid-turn the header
// shows "38s · ↓ 2.4k" beside the run state, like the CLI's own working line.
// Main reads that line off the pane (main/work-meter.js), but the CLI HIDES it
// while prose streams, so the chip does not mirror it frame by frame: elapsed
// ticks locally from the task's prompt, and tokens are the larger of the last
// count the CLI showed and the transcript's running total for the task
// (turn-meta.cjs liveMeterLabel). Polled only while the window is working.
//
// A Codex window (2026-10-31) gets the same chip with nothing to read off the
// pane: Codex records the task's output tokens in its rollout (turnMeta), and
// the elapsed time ticks locally from the prompt, so the loop only skips the
// pane poll. It needs no pane at all, since the transcript carries both halves.
function useWorkMeter(session, pane, working, prompt) {
  const paneId = pane?.paneId || null;
  const provider = session.provider || 'claude';
  const polls = Boolean(paneId && provider === 'claude');
  const active = Boolean(working && (polls || provider === 'codex' || provider === 'gemini'));
  const promptKey = prompt?.key || null;
  const [cli, setCli] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setCli(null);
    if (!active) return undefined;
    let alive = true;
    let timer = null;
    const tick = async () => {
      const next = polls ? await window.harbor?.session?.workMeter?.({ pane, sessionId: session.id }).catch(() => null) : null;
      if (!alive) return;
      // Keep the last count through the stretches the CLI hides its line.
      if (next) setCli((prev) => ({ elapsed: next.elapsed || prev?.elapsed || null, tokens: parseTokenCount(next.tokens) ?? prev?.tokens ?? null, verb: next.verb, thinking: next.thinking }));
      setNow(Date.now());
      timer = setTimeout(tick, 1000);
    };
    tick();
    return () => { alive = false; if (timer) clearTimeout(timer); };
    // pane is read through paneId; a fresh pane object for the same id is the same pane.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, paneId, session.id, promptKey]);
  if (!active) return null;
  const startMs = prompt?.ts ? Date.parse(prompt.ts) : NaN;
  const label = liveMeterLabel({
    startMs: Number.isFinite(startMs) ? startMs : null,
    now,
    cliTokens: cli?.tokens ?? null,
    turnTokens: prompt?.turnMeta?.outputTokens ?? null,
    cliElapsed: cli?.elapsed || null,
  });
  return label ? { label, now, title: cli?.verb ? `${cli.verb}${cli.thinking ? ' · thinking' : ''}` : 'Working' } : null;
}

export const SessionTile = memo(forwardRef(function SessionTile({
  hideContents, sinceSeen, looking, onQuote,
  session,
  data,
  pendingAsk,
  pane,
  selected,
  attention,
  index,
  slot,
  readOnly,
  tty,
  focused,
  focusHidden,
  lead,
  dragging,
  dragStyle,
  placeholder,
  onHeaderPointerDown,
  onSelect,
  onReview, onFile,
  panelOpen, panelNew, onTogglePanel,
  onClose,
  onToggleTty,
  onToggleFocus,
  onNewSibling,
  onOpenConfig,
  queueSummary,
  onOpenOrch,
  onOpenDelegations,
  held,
  later,
  onOpenWaiting,
  externallyControlled,
  xterm,
}, ref) {
  const { profiles } = useProfiles();
  const [taskTip, setTaskTip] = useState(null);
  const status = session.agentStatus;
  const owned = Boolean(pane);
  const header = useMemo(() => headerForOwnedPane({ agentStatus: status, claudeLine: session.claudeLine }, owned, data?.header || null),
    [status, session.claudeLine, owned, data?.header]);
  const waits = data?.header?.queue?.items;
  const blocks = useMemo(() => queueModel.withWaiting(data?.blocks || [], waits), [data?.blocks, waits]);
  const color = projectColor(session.project);
  const terminalDialogs = useTerminalDialogs();
  const awaitingAnswer = pendingAsk && !pendingAsk.answered || terminalDialogs.has(session.id);
  const openPlan = session.provider === 'gemini' && !readOnly && !awaitingAnswer ? planReview.waitingPlan(blocks, header) : null;
  const planTail = openPlan ? <PlanCard key={openPlan} sessionId={session.id} stepId={openPlan}
    load={(stepId) => window.harbor.transcript.plan({ sessionId: session.id, stepId })}
    send={(text, more) => window.harbor.session.send({ ...more, sessionId: session.id, text, images: [], pane, detectedHome: session.home, provider: session.provider })}
    cycle={pane?.paneId ? () => window.harbor.capabilities.cyclePermissionMode({ paneId: pane.paneId, workspaceId: pane.workspaceId, sessionId: session.id }) : null} /> : null;
  const runState = runStateCue(session, pane, awaitingAnswer ? { ...header, blocked: true } : header);
  // Green turns to the grey ring an hour after the last word, when nothing else redraws the window.
  const sinceMs = quietSince(session);
  const light = railStatus({ runState, attention, dormant: session.dormant, sinceMs });
  const [, turnGrey] = useState(0);
  const greyAt = light.kind === 'ready' && !light.unseen && sinceMs ? sinceMs + QUIET_MS : null;
  useEffect(() => {
    if (!greyAt) return undefined;
    const timer = setTimeout(() => turnGrey((n) => n + 1), Math.max(0, greyAt - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [greyAt]);
  const lastPrompt = useMemo(() => { for (let i = blocks.length - 1; i >= 0; i -= 1) if (blocks[i].kind === 'user' && !blocks[i].queued && !blocks[i].steer) return blocks[i]; return null; }, [blocks]);
  // The live clock and token count belong to the task in flight (the header's
  // `turn`, which also starts on a turn another session's message or a
  // background result opened), not to the last prompt Pat typed: in a
  // dispatcher driven by other sessions that prompt was 28 minutes back while
  // the step was 10 seconds old (2026-11-06). The prompt is the fallback when
  // the transcript has not shown where the task began.
  const turnStartTs = header?.turn?.startTs || null;
  const turnTokens = header?.turn?.outputTokens ?? null;
  const meterPrompt = useMemo(
    () => (turnStartTs ? { key: `turn:${turnStartTs}`, ts: turnStartTs, turnMeta: { outputTokens: turnTokens } } : lastPrompt),
    [turnStartTs, turnTokens, lastPrompt],
  );
  const workMeter = useWorkMeter(session, pane, Boolean(header?.working) && !awaitingAnswer, meterPrompt);
  const timing = header?.working && !awaitingAnswer ? work.timing(blocks) : {};
  const quiet = timing.due <= Date.now() ? 'quiet ' + Math.floor((Date.now() - timing.last) / 60000).toLocaleString() + ' min' : '';
  const [meterTime, meterTokens] = (workMeter?.label || '').split(' · ');
  const showTip = (event) => setTaskTip(event.currentTarget.getBoundingClientRect());
  const hideTip = () => setTaskTip(null);
  const tipHandlers = runState?.tooltip ? { onMouseEnter: showTip, onMouseLeave: hideTip, onFocus: showTip, onBlur: hideTip } : {};
  const queueInfo = queueChip(header?.queue, { provider: session.provider, held, later });
  const title = session.isChildTask && session.childTitle ? session.childTitle : session.title;
  const projectLabel = !session.project || session.project === '~' ? 'home' : session.project;
  const leafAt = projectLabel.lastIndexOf('/');
  const showKeycap = index < 9;
  // The id button copies the session's real UUID so it can be handed to another
  // session (`claude --resume <id>`, or just "look at session <id>"). A
  // provisional pane (`pane:`) or an unresolved live row (`live:`) carries only
  // a synthetic id no other session can act on, so the button stays hidden until
  // a real transcript id lands.
  const sessionIdStr = String(session.id);
  const canCopyId = !sessionIdStr.startsWith('pane:') && !sessionIdStr.startsWith('live:');
  // Rename in place (RenameField, main/session-names.js): the same rule as the
  // rail row, a lasting id and not a read-only worker window.
  const [renaming, setRenaming] = useState(false);
  const canRename = canCopyId && !readOnly && !session.isChildTask && !session.isWindowsEra;
  // The + button says WHICH plan it will launch on, resolved the same way the
  // launch itself resolves it: a session with no home of its own (a codex or
  // cursor window, a provisional pane) falls back to the default profile, so
  // the tooltip and the outcome cannot disagree.
  const newSiblingProvider = session.provider || 'claude';
  const newSiblingProfile = resolveProfile(profiles.filter(p => (p.provider || 'claude') === newSiblingProvider), session.home);
  const newSiblingTitle = newSiblingProfile
    ? `New ${providerIdentity(newSiblingProvider).label} session (${newSiblingProfile.label}) in ${projectLabel}`
    : `New ${providerIdentity(newSiblingProvider).label} session in ${projectLabel}`;
  const noTranscript = !data || data.missing;
  // A codex/cursor window is a DESIGNED window, same as claude's: the raw
  // terminal is what the >_ toggle is for. The one exception is a pane Harbor
  // cannot name at all (a live: row whose session id no evidence resolved).
  // The rule lives in terminal-view.cjs because the stage's visible-pane
  // registration must reach the SAME verdict, or this tile draws a terminal
  // nothing feeds (the 2026-08-08 empty black box).
  const { fallback: terminalFallback, showTerminal } = terminalView({ session, data, pane, tty });
  const sharing = sharingRules.hidden(hideContents, selected);
  const summary = sharing ? sharingRules.facts({
    number: index + 1, working: header?.working, waiting: awaitingAnswer,
    letter: profiles.find((p) => p.id === session.home)?.letter, lastActiveMs: session.lastActiveMs,
    model: header?.model?.name || session.modelLabel || session.model,
  }) : null;
  const review = useCallback((since) => onReview?.(since), []);
  const showFile = useCallback((path) => onFile?.(path), []);
  const quoteReply = useCallback((words) => onQuote?.(words), []);
  const displayModel = header?.model || providerModel(session.model, session.modelLabel);

  return (
    <div
      ref={ref}
      className={`win2 ${selected ? 'sel' : 'rest'}${header?.working ? ' working' : ''}${runState?.kind === 'blocked' ? ' needs-you' : ''}${dragging ? ' dragging' : ''}${placeholder ? ' drag-placeholder' : ''}${focused ? ' focused' : ''}${focusHidden ? ' focus-hidden' : ''}${lead ? ' lead' : ''}`}
      style={{ '--pj': color, ...dragStyle }}
      data-session-id={session.id}
      data-slot={slot}
      onClick={dragging ? undefined : (event) => {
        // Clicking a window ARMS its composer (2026-07-25: no second
        // click into the text box), except when the click was aimed at
        // something interactive inside the window (an ask-panel input, the
        // raw terminal, any button) or just finished selecting conversation
        // text, where stealing focus would break the thing being done. A
        // window showing its raw terminal arms the TERMINAL (terminal-view.cjs).
        const selection = window.getSelection();
        const arms = windowClickArms({
          showTerminal,
          interactive: Boolean(event.target.closest('button, [role=button], input, textarea, select, a, [contenteditable], .terminal-pane')),
          selecting: Boolean(selection && !selection.isCollapsed),
        });
        // The command bar ALSO arms itself whenever the selected session
        // changes (its armedForRef effect), so selecting a window that was not
        // selected took focus anyway: a path highlighted in another session's
        // window was wiped before Ctrl+C could copy it (2026-11-04: Ctrl+C
        // here, then Ctrl+V in another session's box pasted nothing). A click
        // that must not arm the composer says so BEFORE the
        // selection changes. Proof: scripts/drive-composer-paste-win.js.
        if (arms !== 'composer') window.dispatchEvent(new CustomEvent('harbor-composer-hold', { detail: { sessionId: session.id } }));
        onSelect();
        if (arms === 'terminal') event.currentTarget.querySelector('.terminal-pane textarea')?.focus();
        else if (arms === 'composer') window.dispatchEvent(new CustomEvent('harbor-focus-composer'));
      }}
      onPointerDown={onHeaderPointerDown}
      role="group"
      data-concealed={sharing || undefined}
      aria-label={summary || `${session.project} · ${title}`}
    >
      {summary && <div className="share-facts">{summary}{workMeter?.label ? ' · ' + workMeter.label : ''}</div>}
      <div
        className="wh drag-handle"
        hidden={Boolean(sharing)}
        // With the raw terminal showing, a header button must not take the
        // keyboard from it (terminal-view.cjs headerKeepsKeys).
        onMouseDown={(event) => {
          if (headerKeepsKeys({ showTerminal, onButton: Boolean(event.target.closest('button')) })) event.preventDefault();
        }}
      >
        {/* Where the window belongs, then the model, context and cache at the far right (window.css says what gives in a narrow one). */}
        <div className="wh-top">
          <div className="wh-key">
          {showKeycap ? (
            <span className="kc" title={`Ctrl+${index + 1} selects this window`}><HeaderIcon name="up" size={9} />{index + 1}</span>
          ) : null}
          <ProjectIcon label={session.project} iconClass="pj-icon" dotClass="pjdot" />
          <div className="pj" title={projectLabel}>{leafAt > 0 ? <span>{projectLabel.slice(0, leafAt)}</span> : null}<b>{projectLabel.slice(Math.max(leafAt, 0))}</b></div>
          </div>
          <div className="wh-facts">
          <ModelChip
            model={displayModel}
            effort={header?.effort || session.effort}
            provider={session.provider}
            home={session.home}
            profiles={profiles}
            onClick={readOnly ? () => {} : onOpenConfig}
          />
          <ContextGauge pct={header?.contextPct} tokens={header?.contextTokens} provider={session.provider || 'claude'} />
          <CacheChip touchedMs={header?.cacheTouchedMs} ttlMs={header?.cacheTtlMs} />
          {/* Account shown once: the ModelChip already carries a `.model-acct`
              badge for a claude or codex session, so the standalone `.apill`
              shows ONLY for a provider whose chip carries none. */}
          {session.home && !planInChip(session.provider) ? (
            <ProfileBadge profileId={session.home} profiles={profiles} className="apill" />
          ) : null}
          </div>
        </div>
        {/* The session: its state as a dot (ready has no word of its own), its whole name, what it is doing, and the
            buttons, which a small window shows under the pointer. Selection is shown by the window's edge. */}
        <div className="wh-meta">
          <span
            className={`runstate runstate-${light.kind}`}
            role="status"
            title={runState?.tooltip ? undefined : quiet || light.label}
            aria-label={quiet || (light.kind === 'blocked' || light.kind === 'running' ? runState?.ariaLabel : null) || light.label}
            tabIndex={runState?.tooltip ? 0 : undefined}
            {...tipHandlers}
          >
            <span ref={light.kind === 'running' ? pulse : undefined} className="runstate-dot" aria-hidden="true" />
          </span>
          {taskTip && runState?.tooltip ? createPortal(<div role="tooltip" className="background-task-tip" style={{ left: Math.min(taskTip.left, window.innerWidth - 370), top: taskTip.bottom + 6 }}>{runState.tooltip}</div>, document.body) : null}
          {renaming ? (
            <div className="ti ti-editing">
              <RenameField
                className="ti-input"
                initial={title}
                onSave={(next) => window.harbor.session.rename({ sessionId: session.id, title: next })}
                onDone={() => setRenaming(false)}
              />
            </div>
          ) : (
            <div className="ti-row">
              <div className="ti" title={title}>{title}</div>
              {canRename ? (
                <span className="ti-pen">
                  <button
                    type="button"
                    className="ti-rn"
                    title="Rename this session"
                    aria-label="Rename session"
                    onClick={(event) => { event.stopPropagation(); setRenaming(true); }}
                  >
                    <PencilIcon />
                  </button>
                </span>
              ) : null}
            </div>
          )}
          <div className="wh-state">
          {workMeter && !quiet ? (
            <span className="work-meter" title={workMeter.title}>{meterTime}{meterTokens ? <span className="work-tokens">{` · ${meterTokens}`}</span> : null}</span>
          ) : null}
          {queueInfo ? (
            readOnly ? <span className="queue-chip" role="status" title={queueInfo.title} aria-label={queueInfo.title}>{queueInfo.label}</span>
              : <button type="button" className="queue-chip" title={queueInfo.title} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onOpenWaiting(event.currentTarget.getBoundingClientRect()); }}>{queueInfo.label}</button>
          ) : null}
          {session.delegationSummary?.total ? <button className="orch-pill delegation-pill" type="button" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onOpenDelegations(); }}>agents {session.delegationSummary.running} running / {session.delegationSummary.total}</button> : null}
          <OrchestrationPill summary={queueSummary} onClick={onOpenOrch} />
          {readOnly ? <span className="ro-flag" title={session.isWindowsEra ? 'Conversation from a previous system' : 'Orchestration worker: read-only'}>read-only</span> : null}
          {runState && (runState.kind !== 'ready' || quiet) ? <span className={`runstate-verb runstate-${runState.kind}`} title={runState.tooltip ? undefined : quiet || runState.label} {...tipHandlers}>{quiet || runState.label}</span> : null}
          </div>
          <div className="wh-ctl">
            {/* Sibling session in the SAME project on the SAME plan
                (2026-08-02); first in the group so it is never mistaken for
                the close button at the other end. */}
            <button
              type="button"
              className="ico tile-new"
              title={newSiblingTitle}
              aria-label={newSiblingTitle}
              onClick={(e) => { e.stopPropagation(); onNewSibling?.(); }}
            >
              <HeaderIcon name="plus" />
            </button>
            {/* Copy the session's unique id to the clipboard, to hand to another
                session for referencing. The same control sits on every team
                chart card (stage/CopySessionId.jsx). */}
            {canCopyId ? <CopySessionId sessionId={session.id} /> : null}
            {canCopyId && pane && !readOnly && ['claude', 'codex', 'gemini'].includes(session.provider || 'claude') ? <MuteBell sessionId={session.id} /> : null}
            {pane && !readOnly ? (
              <button
                type="button"
                className={`ico tty${tty ? ' on' : ''}`}
                title={tty ? 'Back to the conversation view' : 'Raw terminal (permission prompts live here)'}
                aria-label="Raw terminal"
                aria-pressed={Boolean(tty)}
                onClick={(e) => { e.stopPropagation(); onToggleTty(); }}
              >
                <HeaderIcon name="terminal" />
              </button>
            ) : null}
            {/* The side panel for THIS session: its artifacts, changes, files and activity (moved here from the title bar, 2026-12-27). */}
            <button
              type="button"
              className={`ico sp-toggle${panelOpen ? ' on' : ''}`}
              title={panelOpen ? 'Close the side panel (Ctrl+J)' : 'Artifacts, changes, files and activity of this session (Ctrl+J)'}
              aria-label="Session tools"
              aria-pressed={Boolean(panelOpen)}
              onClick={(e) => { e.stopPropagation(); onTogglePanel?.(); }}
            >
              <HeaderIcon name="panel" />
              {panelNew && !panelOpen ? <i aria-label="New artifact" /> : null}
            </button>
            <button
              type="button"
              className={`ico tile-focus${focused ? ' on' : ''}`}
              title={focused ? 'Back to the grid (Alt+Enter)' : 'This window takes the full stage (Alt+Enter)'}
              aria-label={focused ? 'Collapse window back to the grid' : 'Focus this window'}
              onClick={(e) => { e.stopPropagation(); onToggleFocus(); }}
            >
              <HeaderIcon name={focused ? 'back' : 'full'} />
            </button>
            <button
              type="button"
              className="ico tile-close"
              title="Remove from the grid (the session keeps running)"
              aria-label="Close window"
              onClick={(e) => { e.stopPropagation(); onClose(); }}
            >
              <HeaderIcon name="close" />
            </button>
          </div>
        </div>
      </div>
      {!readOnly ? <WorkflowStrip sessionId={session.id} /> : null}
      {showTerminal ? (
        <div className="tile-tty">
          {terminalFallback ? (
            <div className="terminal-provider-note">
              {terminalFallbackNote(providerIdentity(session.provider).label)}
            </div>
          ) : null}
          <XtermPane
            paneId={pane.paneId}
            style={{}}
            focused={selected}
            highlighted={false}
            externallyControlled={externallyControlled || readOnly}
            onFocusPane={xterm.onFocusPane}
            onBlurPane={xterm.onBlurPane}
            onResizePane={xterm.onResizePane}
            onSendInput={readOnly ? () => {} : xterm.onSendInput}
            onFrame={xterm.onFrame}
            onBackfill={xterm.onBackfill}
            onReset={xterm.onReset}
          />
        </div>
      ) : (
        <WorkTime.Provider value={workMeter?.now}>
        <Conversation
          ready={Boolean(data)}
          sinceSeen={sinceSeen} looking={looking} onQuote={onQuote ? quoteReply : null}
          onReview={onReview ? review : null} onFile={onFile ? showFile : null}
          provider={session.provider}
          sessionId={session.id}
          blocks={blocks}
          header={header}
          tail={planTail}
          // A question on screen before the first message (Gemini's one-time setup, a folder-trust
          // question) is answered in the card below; "type below" would send into a refusal (2026-11-24).
          empty={awaitingAnswer && !(data && !data.missing)
            ? 'Answer the card below first. This session starts after that.'
            : data && !data.missing
            ? 'No conversation in this session yet.'
            : String(session.id).startsWith('pane:')
              ? 'Fresh session. Type below to start it.'
              : String(session.id).startsWith('live:') || data?.missing
                ? 'No transcript yet. If this session is live, the >_ toggle shows its terminal.'
                : 'Loading transcript…'}
          // Nothing to read yet and a live pane behind it: the terminal is one
          // click away, never a hunt for the header toggle.
          emptyAction={pane && !readOnly && noTranscript && !awaitingAnswer ? (
            <button
              type="button"
              className="conv-empty-act"
              onClick={(event) => { event.stopPropagation(); onToggleTty(); }}
            >
              {'Open the raw terminal (>_)'}
            </button>
          ) : null}
        />
        </WorkTime.Provider>
      )}
      {/* A question that arrived through the hook (JSON, every option and
          preview intact) is a FORM and takes precedence; the screen-scraping
          card stays as the floor for a session started without the hook. */}
      {/* Rendered in the raw-terminal view too: with the hook holding the
          question, the pty shows a spinner and nothing else, so the form is
          the only place the question exists. */}
      {pendingAsk && !readOnly && pendingAsk.kind && pendingAsk.kind !== 'ask' ? (
        <PromptForm key={pendingAsk.id} ask={pendingAsk} onAnswer={(id, payload) => window.harbor.asks.answer({id,...payload})} />
      ) : pendingAsk && !readOnly ? (
        <AskForm
          key={pendingAsk.id}
          ask={pendingAsk}
          selected={selected}
          onChat={() => { onSelect(); window.dispatchEvent(new Event('harbor-focus-composer')); }}
          onAnswer={(id, payload) => window.harbor.asks.answer({ id, ...payload })}
          onDecline={(id, reason) => window.harbor.asks.decline({ id, reason })}
        />
      ) : pane && !readOnly && ['claude', 'gemini', 'codex'].includes(session.provider) ? (
        // Codex too (2026-12-25): its approvals and questions (main/codex-screen.js), and any
        // other dialog it stops on as the raw screen with its keys.
        // Gemini too (2026-11-24): its first-run pages are the setup card, and its own permission
        // and folder-trust questions the answer panel (test/main/gemini-window-card.test.js).
        // Mounted behind the raw terminal too, watching only, so a window left
        // on >_ still turns the taskbar amber when a prompt appears.
        // blockedHint is the evidence OTHER than this card's own verdict: fed
        // back its own "waiting", a screen it could not parse would keep the
        // unrecognized-prompt panel, and the amber, up after the answer.
        <AskCard
          blocks={blocks} onTerminal={onToggleTty}
          pane={pane}
          sessionId={session.id}
          selected={selected}
          watchOnly={showTerminal}
          blockedHint={Boolean(header?.blocked)}
          provider={session.provider || 'claude'}
          providerName={providerIdentity(session.provider || 'claude').label}
        />
      ) : null}
    </div>
  );
}));
