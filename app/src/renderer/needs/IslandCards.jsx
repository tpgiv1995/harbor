import React, { useEffect, useState } from 'react';
import { planMoveReason } from '../../shared/plan-options.cjs';
import { recentProjects } from '../../shared/recent-projects.cjs';
import { THEMES } from '../../shared/preferences.cjs';
import { formatGB } from '../MachineGauges.jsx';
import { sizes, gridDimensions } from '../stage/grid-nav.cjs';
import { ProjectIcon } from '../stage/ProjectIcon.jsx';
import { LayoutButtons } from '../Marks.jsx';
import { HiddenPrograms } from './HiddenPrograms.jsx';

export function PlanActions({ plan, selected, header, profiles, onNewSession, close }) {
  const [confirm, setConfirm] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { provider } = plan;
  const account = provider === 'claude' ? plan.id : plan.account;
  const source = profiles.find(p => p.id === selected?.home || (p.configHome && p.configHome === selected?.home));
  const canMove = provider === 'claude' && source && source.id !== account &&
    ['ready', 'idle'].includes(selected?.agentStatus) && !planMoveReason(selected, header);
  const move = async () => {
    if (!confirm || confirm.paneId !== selected.paneId || confirm.fromHome !== source.id) {
      setConfirm({ paneId: selected.paneId, fromHome: source.id });
      return;
    }
    setBusy(true);
    try {
      await window.harbor.session.resume({ id: selected.id, detectedHome: account, movePlan: { ...confirm, confirmed: true } });
      close();
    } catch (e) {
      setError(e.message);
      setConfirm(null);
      setBusy(false);
    }
  };
  return <div className="island-actions">
    {['codex', 'gemini'].includes(provider) && !account ? <span>Add this plan in Setup to start a session here.</span> :
      <button disabled={busy} onClick={() => { close(); onNewSession({ provider, account, immediate: true, exactPlan: true }); }}>New session here</button>}
    {canMove && <button disabled={busy} onClick={move}>{busy ? 'Moving…' : confirm ? 'Confirm move to ' + plan.label : 'Move this session here'}</button>}
    {confirm && canMove && !busy && <span>Stops and reopens {selected.title || selected.project} on this plan.</span>}
    {error && <span role="alert">{error}</span>}
  </div>;
}

function New({ starts, onNewSession, close }) {
  const [history, set] = useState([]);
  useEffect(() => {
    let active = true;
    window.harbor.session.recentProjects().then(rows => { if (active) set(rows || []); }).catch(() => {});
    return () => { active = false; };
  }, []);
  return <>
    {recentProjects([...starts, ...history]).map(({ cwd }) => {
      const name = cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd;
      return <button key={cwd} className="island-command" title={cwd} onClick={() => {
        close(); onNewSession({ folder: cwd, immediate: true });
      }}>
        <span className="needs-icon"><ProjectIcon label={name} /></span><strong>{name}</strong><span>{cwd}</span>
      </button>;
    })}
    <button className="island-command" onClick={() => { close(); onNewSession(); }}>Choose…</button>
  </>;
}

function Windows({ gridSize, chooseGrid, stageLayout, command, selectedId, justClosed, ids, close }) {
  const tiles = stageLayout === 'tiles';
  return <>
    <div className="island-grids">
      {sizes.map(size => <button key={size} aria-label={'Grid of ' + size}
        aria-pressed={tiles && size === gridSize} onClick={() => chooseGrid(size)}>
        <span style={{ gridTemplateColumns: 'repeat(' + gridDimensions(size).cols + ', 1fr)' }} aria-hidden="true">
          {Array.from({ length: size }, (_, i) => <i key={i} />)}
        </span>{size}
      </button>)}
    </div>
    <div className="island-actions">
      <button aria-pressed={tiles && !gridSize} onClick={() => chooseGrid(null)}>Fit open windows</button>
      <LayoutButtons className="island-layouts" value={stageLayout} choose={(id) => command('layout-' + id)} />
    </div>
    {[
      ['open-waiting', 'Open all that need you', !ids.size],
      ['close-finished', 'Close finished'],
      ['keep-one', 'Keep only this one', !selectedId],
      ['reopen', 'Bring back the last closed', !justClosed],
    ].map(([id, label, disabled]) => <button key={id} className="island-command" disabled={disabled} data-command={id}
      onClick={() => { close(); command(id); }}>{label}</button>)}
  </>;
}

function Screen({ sharing, saveSharing, cycleSharing, onOpenPreferences, onOpenHelp, close }) {
  return <>
    <div className="island-actions">
      {THEMES.map(theme => <button key={theme} data-look={theme} aria-pressed={sharing.theme === theme}
        onClick={() => saveSharing({ theme })}><i />{theme === 'default' ? 'Slate' : 'Reading'}</button>)}
    </div>
    <div className="island-actions">Text size
      {[['out', 'Smaller'], ['reset', 'Normal'], ['in', 'Larger']].map(([id, text]) =>
        <button key={id} onClick={() => window.harbor.win.menuAction('zoom-' + id)}>{text}</button>)}
    </div>
    <button className="island-command" onClick={cycleSharing}>Hide contents<span>F8</span></button>
    <button className="island-command" aria-pressed={Boolean(sharing.contentProtection)}
      onClick={() => saveSharing({ contentProtection: !sharing.contentProtection })}>
      Leave Harbor out of screen shares<span>{sharing.contentProtection ? 'On' : 'Off'}</span>
    </button>
    <button className="island-command" onClick={() => { close(); onOpenPreferences(); }}>Preferences</button>
    <button className="island-command" onClick={() => { close(); onOpenHelp(); }}>Quick guide<span>F1</span></button>
  </>;
}

function Computer({ sample, updates, problem, close, sessions, onOpen }) {
  const [service, set] = useState(null);
  const [attempt, retry] = useState(0);
  const disconnected = Boolean(problem);
  useEffect(() => {
    if (disconnected) return;
    let live = true;
    window.harbor.daemon.details().then(result => { if (live) set(result); })
      .catch(() => { if (live) set({ failed: true }); });
    return () => { live = false; };
  }, [disconnected, attempt, sample?.at]);
  const space = sample?.space;
  const review = updates.count || updates.reviewOnly;
  return <>
    <div className="island-fact">Memory in use<strong>{sample?.physTotalMB ? formatGB(sample.physUsedMB) + ' of ' + formatGB(sample.physTotalMB) : 'Unavailable'}</strong></div>
    {sample && <div className="island-fact">Committed<strong>{formatGB(sample.commitUsedMB)} of {formatGB(sample.commitLimitMB)}</strong></div>}
    {sample?.commitPct >= 75 && <p>Save your work and close unused programs to free memory.</p>}
    <HiddenPrograms {...{ sessions, onOpen, close }} />
    <div className="island-fact">{space?.drive || 'Profile drive'}<strong>{space ? Math.floor(space.freeGB) + ' GB free' : 'Space unavailable'}</strong></div>
    {space?.freeGB < 60 && <p>Move large files to another drive or empty the Recycle Bin.</p>}
    <button className="island-command" disabled={updates.checking} onClick={() => {
      if (review) { close(); updates.open(); } else updates.check();
    }}>Updates<span>{updates.count ? updates.count + ' available' : updates.reviewOnly ? 'Review' :
      updates.checking ? 'Checking…' : 'Check now'}</span></button>
    {!review && updates.checked && <p>Last checked {new Date(updates.checked).toLocaleString()}</p>}
    {problem || (service?.failed ? <button className="island-command" onClick={() => retry(n => n + 1)}>Service unavailable<span>Try again</span></button> :
      <div className="island-fact">Session service<strong>{service ? service.sessions + (service.sessions === 1 ? ' session' : ' sessions') : 'Checking…'}</strong></div>)}
    {!disconnected && service?.since && <p>Running since {new Date(service.since).toLocaleString()}</p>}
  </>;
}

// What each card draws, by its name in island.cjs `cards` (its icon: IslandBody `paths`).
// Now is the caller's, Plans is shared with the title bar's own button.
export const parts = { New, Windows, Screen, Computer };
export function IslandCard({ card, tools, close, problem, children }) {
  if (card === 'Plans') return tools.plans(close);
  const Part = parts[card];
  return Part ? <Part {...tools} close={close} problem={problem} /> : children;
}

export function GeminiProjectNotice({ dir }) {
  const [message, setMessage] = useState(null);
  useEffect(() => {
    let live = true;
    const key = path => 'harbor-gemini-rules:' + (/^[a-z]:/i.test(path)
      ? path.toLowerCase().replace(/\\/g, '/') : path).replace(/\/+$/, '');
    if (localStorage.getItem(key(dir))) return undefined;
    window.harbor.session.folderFacts(dir, { geminiRules: true }).then(notice => {
      if (!live || !notice?.message || localStorage.getItem(key(notice.project))) return;
      setMessage(notice.message);
      localStorage.setItem(key(notice.project), '1');
      localStorage.setItem(key(dir), '1');
    }).catch(() => {});
    return () => { live = false; };
  }, [dir]);
  return message && <button type="button" className="drop-toast" style={{ width: 'max-content', maxWidth: '96vw' }} title="Dismiss" onClick={() => setMessage(null)}>{message}</button>;
}
