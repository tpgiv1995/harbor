import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AccessMark, CloseMark } from './Marks.jsx';
import { createPortal } from 'react-dom';
import { providerIdentity, useProfiles, profileStyle, ProfileBadge } from './providers.js';
import { geminiSwitchCommand, sessionModelOptions, sessionEffortOptions, optionsForPlan, effortLabel } from './session-model-options.cjs';
import { accessNote, isPlanOnlyModel, showPlanChoice } from '../shared/plan-options.cjs';
import { watchProviderOptions, SESSION_PROVIDER_KEYS } from './provider-options.cjs';
import first from './stage/first-command.cjs';
import folderSummary from './folder-summary.cjs';
import { folderLabel as labelFolder } from './folder-label.cjs';
import {
  permissionChoices, currentEffort, currentModel, isReconfigure, pendingSwitch,
} from './session-config-mode.cjs';
import { CODEX_PERMISSIONS, DEFAULT_CODEX_PERMISSION } from '../shared/codex-permission.cjs';
import { GEMINI_PERMISSIONS, DEFAULT_GEMINI_PERMISSION } from '../shared/gemini-permission.cjs';

// The programs whose permission mode is chosen here; Claude changes its own while it runs.
const PERMISSION_MODES = {
  codex: { modes: CODEX_PERMISSIONS, first: DEFAULT_CODEX_PERMISSION },
  gemini: { modes: GEMINI_PERMISSIONS, first: DEFAULT_GEMINI_PERMISSION },
};

const DEFAULT_KEY = 'harbor-new-session-default';
// Retain the existing format on explicit saves; never reseed on read.
const DEFAULT_VERSION = 3;
import { permModeStatus } from '../shared/perm-mode.cjs';

// The model list is Harbor's OWN dropdown, portaled to document.body, not a
// native <select>: this modal sits on a backdrop-filter layer, which traps
// fixed-position descendants (the recurring Slate bug, now three times over),
// and the native option popup simply never appeared, so every model but the
// current one was unreachable (live-caught 2026-07-25).
function ModelSelect({ options, value, onChange, disabled }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const buttonRef = useRef(null);
  const current = options.find((item) => item.value === value);

  const place = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const dropDown = below >= 200 || below >= above;
    setPos({
      left: rect.left,
      width: rect.width,
      ...(dropDown
        ? { top: rect.bottom + 6, maxHeight: Math.max(140, below) }
        : { bottom: window.innerHeight - rect.top + 6, maxHeight: Math.max(140, above) }),
    });
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); } };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`model-select${open ? ' open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Model"
        disabled={disabled}
        onClick={() => { if (!open) place(); setOpen((value_) => !value_); }}
      >
        <span className="model-select-val">{current?.label || value || 'select a model'}</span>
        <span className="model-select-caret" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 4.5 6 7.5 9 4.5" /></svg></span>
      </button>
      {open && pos ? createPortal(
        <>
          <button
            type="button"
            className="menu-backdrop"
            aria-label="Close model list"
            onClick={() => setOpen(false)}
          />
          <div
            className="model-select-list"
            role="listbox"
            aria-label="Models"
            style={{
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
              ...(pos.top != null ? { top: pos.top } : { bottom: pos.bottom }),
            }}
          >
            {options.map((item) => (
              <button
                key={item.value}
                type="button"
                role="option"
                aria-selected={item.value === value}
                className={`model-select-row${item.value === value ? ' on' : ''}`}
                onClick={() => { onChange(item.value); setOpen(false); }}
              >
                <span className="model-select-row-label">{item.label}</span>
                {item.hint ? <span className="model-select-row-hint">{item.hint}</span> : null}
              </button>
            ))}
          </div>
        </>,
        document.body,
      ) : null}
    </>
  );
}

// One choice out of a few, side by side. Left and Right move it. `value` null lights
// nothing: the session has a setting this form does not know.
function ChoiceRow({ label, options, value, onChange }) {
  const index = options.findIndex((item) => item.value === value);
  const at = Math.max(0, index);
  return (
    <div className="cap-seg" role="radiogroup" aria-label={label} onKeyDown={(event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      onChange(options[Math.min(options.length - 1, Math.max(0, at + step))].value);
    }}>
      {options.map((item, i) => (
        <button type="button" key={item.value} role="radio" aria-checked={i === index} tabIndex={i === at ? 0 : -1} className={i === index ? 'on' : ''} onClick={() => onChange(item.value)}>{item.label}</button>
      ))}
    </div>
  );
}

export function NewSessionConfig({ request, onClose, onStart, onReconfigure, firstCommand }) {
  const { profiles, defaultProfileId, defaults } = useProfiles();
  const runningProvider = request.session?.provider || request.provider || 'claude';
  const [options, setOptions] = useState(null);
  const [caps, setCaps] = useState(null);
  const [provider, setProvider] = useState(runningProvider);
  const previousProvider = useRef(runningProvider);
  const [account, setAccount] = useState(request.account || defaultProfileId);
  const [model, setModel] = useState(
    request.model || currentModel(request.header, request.session?.model, runningProvider === 'claude' ? 'opus' : 'default'),
  );
  const [effort, setEffort] = useState(
    request.effort || currentEffort(request.header, request.session?.effort) || 'high',
  );
  // True once the person picked a level here; until then the control only shows one.
  const [effortPicked, setEffortPicked] = useState(false);
  const pickEffort = (value) => { setEffort(value); setEffortPicked(true); };
  const [permMode, setPermMode] = useState(undefined);
  // Launch choices Codex and Gemini have. No mode is named until one is picked, and a
  // pick belongs to its program: a launch then gets the default and a reopened session
  // keeps the mode it last ran in.
  const [pickedPermission, setPickedPermission] = useState({});
  const [codexSearch, setCodexSearch] = useState(false);
  const [editedDirs, setEditedDirs] = useState(null);
  const [showVersions, setShowVersions] = useState(false);
  const [cmdSearch, setCmdSearch] = useState('');
  const [starting, setStarting] = useState(false);
  const [makeDefault, setMakeDefault] = useState(false);
  // A launch the main process refused (a folder that no longer exists, a
  // foreign-era cwd, bin/ai failing) used to reject invisibly: submit's
  // try/finally had no catch, so the popover just sat there looking ignored.
  const [launchError, setLaunchError] = useState(null);

  useEffect(() => {
    return watchProviderOptions({ api: window.harbor, sessionId: request.session?.id,
      onOptions: setOptions, onCapabilities: setCaps,
      onError: (error) => setLaunchError(`Could not load providers: ${error.message || error}`) });
  }, [request.session?.id]);

  useEffect(() => {
    if (request.pane?.paneId) {
      window.harbor.capabilities.permissionMode({ paneId: request.pane.paneId, sessionId: request.session?.id })
        .then((res) => setPermMode(res?.mode ?? null)).catch(() => setPermMode(null));
    } else setPermMode(null);
  }, [request.session?.id, request.pane?.paneId]);

  useEffect(() => {
    if (request.account || !defaultProfileId) return;
    setAccount(defaultProfileId);
  }, [defaultProfileId, request.account]);

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    const next = options?.providers?.[provider];
    if (!next || provider === previousProvider.current) return;
    previousProvider.current = provider;
    setModel(next.defaultModel);
    setEffort(next.defaultEffort || next.efforts[0] || 'default');
  }, [provider, options]);

  useEffect(() => {
    const next = options?.providers?.[provider];
    if (!next) return;
    if ((next.profiles || []).some((profile) => profile.id === account)) return;
    setAccount(next.defaultProfile || null);
  }, [provider, options, account]);

  const providerOptions = optionsForPlan(options, provider, account);
  const providerProfiles = options?.profilesByProvider?.[provider]
    || profiles.filter((profile) => (profile.provider || 'claude') === provider);
  const plan = providerProfiles.find((profile) => profile.id === account);
  const { levels: effortLevels, effort: selectedEffort } = sessionEffortOptions({ providerOptions, model, effort });
  const shownEffort = effortLevels.includes(selectedEffort) ? selectedEffort : effortLevels[0];
  // Reconfiguring THIS session (switch its model/effort) vs launching a new
  // one. True for ANY existing same-provider Claude session, including one
  // running in an outside terminal or a dead one; the switch routes through
  // adopt/resume in the parent. Gating this on a live drivable pane was the bug
  // that turned "change this session's model" into "launch a new session"
  // (live-caught 2026-07-20).
  // A FRESH session counts too; the whole rule (and both incidents behind it)
  // lives in session-config-mode.cjs.
  const reconfiguring = isReconfigure({
    provider,
    runningProvider,
    sessionId: request.session?.id,
    paneId: request.pane?.paneId,
    drivable: request.drivable !== false,
  });
  // A mode is set when codex or agy starts, so it is offered for a launch and for a
  // closed session; an open one changes it with its own /permissions.
  const known = PERMISSION_MODES[provider] || null;
  const { offered: modesOffered, modes } = permissionChoices(options, provider, known?.modes);
  const permission = pickedPermission[provider] || null;
  const reopening = Boolean(known) && reconfiguring && !request.pane?.paneId;
  const saved = reopening && provider === 'gemini' && caps?.sessionId === request.session.id ? caps.reopen : null;
  const addDirs = editedDirs ?? saved?.addDirs ?? [];
  const mode = permission || saved?.permission || (reconfiguring || !known ? null : options?.providers?.[provider]?.defaultPermission || known.first);
  const modeInfo = (known && modes.find((item) => item.id === mode)) || null;
  // A launch falls back to the provider's own default when this plan does not list the
  // model. A session that exists keeps showing the one it runs.
  useEffect(() => {
    if (reconfiguring || (request.session && request.pane) || !['codex', 'gemini'].includes(provider) || !providerOptions || providerOptions.models.some(row => row.value === model)) return;
    setModel('default');
  }, [reconfiguring, request.session, request.pane, provider, providerOptions, model]);
  // Another plan was picked, and it does not have Mythos.
  useEffect(() => {
    if (reconfiguring || !providerOptions || !isPlanOnlyModel(model) || providerOptions.modelVersions?.some((v) => v.id === model)) return;
    setModel([options?.defaults?.model, 'opus'].find((value) => value && !isPlanOnlyModel(value)));
  }, [reconfiguring, providerOptions, model, options]);
  // Family aliases always; the pinned dated ids only when asked for. The alias
  // is what a launch should carry (it resolves to the current flagship), so it
  // leads the list. Reconfiguring types /model into the session, so a version
  // the installed CLI only launches (switchable: false) is left out there.
  const modelOptions = useMemo(() => sessionModelOptions({
    providerOptions, provider, showVersions, caps, model, liveSwitch: reconfiguring,
  }), [providerOptions, provider, showVersions, caps, model, reconfiguring]);
  // Harbor is DRIVING this session only when there is a live pane it may type
  // into: a read-only worker, an externally-controlled pane, or an external
  // live session all carry a pane while `drivable` is false. Every surface in
  // this popover that talks about the permission mode — the status word, the
  // button's disable, and its tooltip — must key on THIS predicate, not on
  // pane presence: keying the copy on the pane alone showed "unreadable" plus
  // an enabled-sounding tooltip over a dead button for exactly those classes.
  const driving = request.drivable !== false && Boolean(request.pane?.paneId);
  // Cycling the permission mode still needs a live pane Harbor already controls.
  const canCyclePermission = reconfiguring && driving;
  const folder = request.folder || request.session?.cwd || null;
  const [offer, offerCommand] = useState(null);
  const [catchUp, toggleFirst] = useState(() => first.enabled(folder));
  const lookupKey = JSON.stringify([firstCommand, folder, provider, account]);
  const command = !reconfiguring && offer?.key === lookupKey ? offer.command : '';
  useEffect(() => {
    if (reconfiguring || !firstCommand || !folder) return;
    let current = true;
    first.lookup(window.harbor, firstCommand, folder, provider, account).then(value => {
      if (current) offerCommand({ key: lookupKey, command: value });
    });
    return () => { current = false; };
  }, [lookupKey, reconfiguring]);
  const [facts, setFacts] = useState(null);
  const [plans, setPlans] = useState(null);
  useEffect(() => {
    if (reconfiguring) return undefined;
    let live = true;
    window.harbor.usage.getPlans().then((value) => { if (live) setPlans(value?.plans || []); })
      .catch(() => { if (live) setPlans([]); });
    return () => { live = false; };
  }, [reconfiguring]);
  useEffect(() => {
    if (reconfiguring || !folder) return undefined;
    let live = true;
    window.harbor.session.folderFacts(folder).then((value) => { if (live) setFacts(value); })
      .catch(() => { if (live) setFacts({ dir: folder }); });
    return () => { live = false; };
  }, [folder, reconfiguring]);
  const summary = reconfiguring ? '' : folderSummary.summary(facts?.dir === folder ? facts : null, plans, provider,
    providerProfiles.find((profile) => profile.id === account), Date.now());
  const folderLabel = request.session?.project || labelFolder(folder) || 'session folder';
  const actionLabel = reconfiguring ? 'Apply' : `Start ${providerIdentity(provider).label} session`;
  const commands = caps?.commands || [];
  const filteredCommands = useMemo(() => {
    const q = cmdSearch.trim().toLowerCase();
    return q ? commands.filter((c) => c.name.toLowerCase().includes(q)
      || String(c.description || '').toLowerCase().includes(q)) : commands;
  }, [commands, cmdSearch]);

  const saveDefault = () => {
    // The version stamp marks this as a deliberate save, so the one-time
    // re-seed in index.jsx leaves it alone from here on.
    localStorage.setItem(DEFAULT_KEY, JSON.stringify({
      account, provider, model, effort: selectedEffort, v: DEFAULT_VERSION,
    }));
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!providerOptions || starting) return;
    setStarting(true);
    setLaunchError(null);
    try {
      if (makeDefault) saveDefault();
      if (reopening && !modesOffered) throw Error('Harbor was updated. Restart it, then change these settings.');
      if (reconfiguring) {
        // Switch only what the user actually changed. The parent adopts an
        // outside session (or resumes a dead one) as part of the switch, once.
        const next = pendingSwitch({
          provider,
          header: request.header,
          launchedModel: request.session?.model,
          launchedEffort: request.session?.effort,
          model,
          effort: selectedEffort,
          effortPicked,
        });
        if (provider === 'gemini' && !reopening) next.command = geminiSwitchCommand({ providerOptions, ...next, current: currentEffort(request.header, request.session?.effort) });
        if (reopening && permission) next.permission = permission;
        if (reopening && provider === 'gemini' && modeInfo?.writesFolder && editedDirs) next.addDirs = editedDirs;
        // Chosen for a closed session: another client can open it meanwhile.
        if (reopening) next.closedSessionId = request.session.id;
        if ((next.model || next.effort || next.permission || next.addDirs) && await onReconfigure(next) === false) throw Error('The session did not accept the change.');
      } else {
        await onStart({
          ...(catchUp && !reconfiguring && firstCommand ? {
            firstCommand: offer?.key === lookupKey ? command
              : await first.lookup(window.harbor, firstCommand, folder, provider, account),
          } : {}),
          account, provider, model, effort: selectedEffort, folder, sessionId: request.session?.id,
          ...(known && modesOffered ? {
            ...(permission ? { permission } : {}),
            ...(provider === 'codex' ? { search: codexSearch } : {}),
            addDirs: modeInfo?.writesFolder ? addDirs : [],
          } : {}),
        });
      }
      onClose();
    } catch (error) {
      // Electron wraps IPC throws as "Error invoking remote method 'x': Error: <msg>";
      // keep only the message a human can act on.
      const raw = String(error?.message || error);
      setLaunchError(raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
    } finally {
      setStarting(false);
    }
  };

  const cycleMode = async () => {
    if (!request.pane?.paneId || !canCyclePermission) return;
    const res = await window.harbor.capabilities.cyclePermissionMode({
      paneId: request.pane.paneId,
      workspaceId: request.pane.workspaceId,
      sessionId: request.session?.id,
    });
    if (res?.ok) setPermMode(res.mode ?? null);
    else setLaunchError(res?.reason || 'The mode did not change.');
  };

  const addFolder = async () => {
    try {
      const dir = await window.harbor.session.pickFolder();
      if (dir && dir !== folder) setEditedDirs([...new Set([...addDirs, dir])]);
    } catch (error) {
      setLaunchError(`Could not add a folder: ${error?.message || error}`);
    }
  };

  const insert = (value) => {
    request.insertDraft?.(value);
    onClose();
  };

  return createPortal(
    <div className="new-session-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form className="new-session-popover config-modal" onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="new-session-title">
        <div className="new-session-heading">
          <div><h2 id="new-session-title">Session configuration</h2></div>
          <button type="button" className="new-session-close" onClick={onClose} aria-label="Close"><CloseMark /></button>
        </div>
        <fieldset className="new-session-field"><legend>Provider</legend><div className="new-session-providers">
          {SESSION_PROVIDER_KEYS.map((key) => { const ident = providerIdentity(key); return <button type="button" key={key} className={provider === key ? 'active' : ''} style={{ '--provider-color': ident.color }} onClick={() => { if (key !== provider) setEditedDirs(null); setProvider(key); }}><img src={ident.logo} alt="" />{ident.label}</button>; })}
        </div></fieldset>

        <div className="config-modal-scroll">
          {!reconfiguring && showPlanChoice(provider, providerProfiles) ? <section className="cap-sec">
            <div className="cap-sec-h">Plan</div>
            <div className="config-account" role="group" aria-label="Plan">
              {providerProfiles.map((profile) => (
                <button
                  type="button"
                  key={profile.id}
                  className={account === profile.id ? 'active' : ''}
                  aria-pressed={account === profile.id}
                  onClick={() => setAccount(profile.id)}
                >
                  <ProfileBadge profileId={profile.id} profiles={providerProfiles} className="sr-b" />
                  <span>{profile.label}</span>
                  <AccessMark plan={profile} />
                </button>
              ))}
            </div>
            {accessNote(plan) ? <div className="cap-note">{accessNote(plan)}</div> : null}
          </section> : null}

          <section className="cap-sec">
            <div className="cap-sec-h">Model</div>
            <ModelSelect options={reconfiguring && known ? modelOptions.filter(row => row.value !== 'default') : modelOptions} value={model} onChange={setModel} disabled={!providerOptions} />
            {provider === 'claude' && (caps?.models?.versions?.length || providerOptions?.modelVersions?.length) ? <button type="button" className="cap-more" onClick={() => setShowVersions((value) => !value)}>{showVersions ? 'Hide pinned versions ▴' : 'Show pinned versions ▾'}</button> : null}
          </section>

          {effortLevels.length ? <section className="cap-sec">
            <div className="cap-sec-h">Effort</div>
            <ChoiceRow label="Effort" options={effortLevels.map((value) => ({ value, label: effortLabel(value) }))} value={shownEffort} onChange={pickEffort} />
            {provider === 'claude' && caps?.effort?.note ? <div className="cap-note">{caps.effort.note}</div> : null}
          </section> : null}

          {known && !modesOffered && (!reconfiguring || reopening) ? <section className="cap-sec">
            <div className="cap-sec-h">Permissions</div>
            <div className="cap-note">Harbor was updated. Restart it to choose permissions and folders. Until then {providerIdentity(provider).label} opens the way it did before.</div>
          </section> : null}
          {known && modesOffered && (!reconfiguring || reopening) ? <section className="cap-sec">
            <div className="cap-sec-h">Permissions</div>
            <ChoiceRow label="Permissions" options={modes.map((item) => ({ value: item.id, label: item.label }))} value={mode} onChange={(id) => setPickedPermission((all) => ({ ...all, [provider]: id }))} />
            <div className="cap-note">{modeInfo?.hint || 'Keeps the mode it last ran in unless you pick one.'}</div>
            {reopening && provider === 'codex' ? <div className="cap-note">Folders it was given when it started stay open to it, except in Read-only.</div> : null}
          </section> : null}

          {known && modesOffered && (!reconfiguring || (reopening && provider === 'gemini')) && (provider === 'codex' || modeInfo?.writesFolder) ? <section className="cap-sec">
            <div className="cap-sec-h">Also allow</div>
            {provider === 'codex' ? <label className="config-default"><input type="checkbox" checked={codexSearch} onChange={(event) => setCodexSearch(event.target.checked)} /> Live web search</label> : null}
            {modeInfo?.writesFolder ? <>
              {addDirs.map((dir) => (
                <div key={dir} className="config-dir">
                  <span title={dir}>{dir}</span>
                  <button type="button" aria-label={`Remove ${dir}`} onClick={() => setEditedDirs(addDirs.filter((item) => item !== dir))}><CloseMark /></button>
                </div>
              ))}
              <button type="button" className="cap-more" onClick={addFolder}>Add a folder it can change…</button>
            </> : null}
          </section> : null}

          {/* EVERYTHING BELOW DESCRIBES A RUNNING SESSION, so none of it belongs
              on the launch form. Permission mode is read off a pane and changed
              by typing into it; fast mode, plugins and slash commands all come
              from that session's capability read; the workflow button inserts a
              keyword into that session's composer. With no session yet, they
              rendered as "current unreadable" above a disabled button, a status
              about nothing, and "0/0" slash commands over an empty search box:
              four controls that cannot act, on the one form whose entire job is
              a decision. Launch keeps provider, account, model and effort, which
              are the four things a launch actually sets. */}
          {provider === 'gemini' && reconfiguring && request.pane?.paneId ? (
            <section className="cap-sec"><div className="cap-sec-h">Permission mode</div><div className="cap-status"><span className="cap-status-lbl">current</span><span className="cap-status-val">{permModeStatus(permMode, driving)}</span></div>
              {permMode === 'Full access' ? <div className="config-note">Full access is set when a session starts. Close this one to reopen it in another mode.</div>
                : <button type="button" className="cap-action" onClick={cycleMode} disabled={!canCyclePermission}>Cycle mode (Shift Tab)</button>}</section>
          ) : null}
          {provider === 'claude' && reconfiguring ? <>
            {/* The null-mode split ("unreadable" vs "not controlled") lives in
                shared/perm-mode.cjs — see there for the 2026-08-16 story. What
                this popover adds is the PREDICATE: `driving`, not pane
                presence, because a read-only worker or an externally
                controlled session has a pane Harbor still may not type into,
                and both the status word and the tooltip must agree with the
                button's disable about that. */}
            <section className="cap-sec"><div className="cap-sec-h">Permission mode</div><div className="cap-status"><span className="cap-status-lbl">current</span><span className="cap-status-val">{permModeStatus(permMode, driving)}</span></div><button type="button" className="cap-action" onClick={cycleMode} disabled={!canCyclePermission} title={driving ? 'Cycle this session’s permission mode' : 'Harbor is not driving this session: launch it from the rail, or send a message to adopt it'}>Cycle mode (Shift Tab)</button></section>
            <section className="cap-sec"><div className="cap-sec-h">Fast mode</div><div className="cap-row disabled"><span className="cap-row-lbl">Unavailable</span><span className="cap-row-reason">{caps?.fastMode?.reason || 'Fast mode: unavailable on subscription auth'}</span></div></section>
            <section className="cap-sec"><div className="cap-sec-h">Workflow</div><button type="button" className="cap-action" onClick={() => insert(`${caps?.dynamicWorkflow?.keyword || 'ultracode'} `)}>Insert “{caps?.dynamicWorkflow?.keyword || 'ultracode'}” keyword</button></section>
            <section className="cap-sec"><div className="cap-sec-h">Plugins &amp; connectors</div>{caps?.plugins?.length ? <div className="cap-plugins">{caps.plugins.map((plugin) => <div key={`${plugin.name}@${plugin.marketplace}`} className={`cap-plugin${plugin.enabled ? '' : ' off'}`}><span className="cap-plugin-dot" /><span className="cap-plugin-name">{plugin.name}</span><span className="cap-plugin-state">{plugin.enabled ? 'on' : 'off'}</span></div>)}</div> : <div className="cap-note">no plugins installed</div>}{caps?.mcpServers?.length ? <div className="cap-mcp"><span className="cap-mcp-lbl">MCP</span><span className="cap-mcp-names">{caps.mcpServers.join(', ')}</span></div> : null}</section>
            <section className="cap-sec"><div className="cap-sec-h">Slash commands <span className="cap-sec-count">{filteredCommands.length}/{commands.length}</span></div><input className="cap-search" aria-label="Search slash commands" placeholder="Search commands, skills…" value={cmdSearch} onChange={(event) => setCmdSearch(event.target.value)} /><div className="cap-cmds">{filteredCommands.map((command) => <button key={`${command.source}:${command.name}`} type="button" className="cap-cmd" onClick={() => insert(`${command.name} `)}><span className="cap-cmd-name">{command.name}</span><span className="cap-cmd-src">{command.source}</span></button>)}</div></section>
          </> : null}
        </div>

        {command && <label className="config-default"><input type="checkbox" name="catchUp" checked={catchUp}
          onChange={event => {
            const checked = event.target.checked;
            toggleFirst(checked);
            try { localStorage.setItem(first.folderKey(folder), checked ? '1' : '0'); } catch { /* this launch only */ }
          }} /> Catch up first ({command})</label>}
        <label className="config-default"><input type="checkbox" checked={makeDefault} onChange={(event) => setMakeDefault(event.target.checked)} /> Set as default for new sessions</label>
        {/* A running cursor session cannot be re-modelled from here (its
            model switch is an interactive picker inside its own TUI), so this
            button starts a NEW session. Say that outright: the same button
            silently launching a second session was a footgun. */}
        {summary && <div className="config-folder config-summary" title={summary}>{summary}</div>}
        <div className="config-folder" title={folder || undefined}>{reconfiguring
          ? request.outsideGemini ? 'Close Gemini in its other terminal before applying changes.'
            : reopening ? 'This session is closed. Apply reopens it with your changes.' : 'Changes apply to this session'
          : request.session?.id && provider === runningProvider && provider === 'cursor'
            ? `${providerIdentity(provider).label} switches model inside its own TUI; this starts a NEW session in ${folderLabel}`
            : `Start in ${folderLabel}`}</div>
        {launchError ? <div className="config-launch-error" role="alert">{launchError}</div> : null}
        {!providerOptions && !launchError ? <div className="config-launch-error" role="status">
          {request.unavailable || (options ? 'This provider is disabled. Choose an enabled provider or enable one in Setup.' : 'Loading providers...')}
        </div> : null}
        <button className="new-session-start" type="submit" disabled={!providerOptions || starting}>{starting ? 'Working…' : actionLabel}</button>
      </form>
    </div>, document.body,
  );
}
