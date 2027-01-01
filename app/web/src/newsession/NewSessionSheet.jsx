import React, {
  useCallback, useEffect, useMemo, useState,
} from 'react';
import { CloseMark } from '../../../src/renderer/Marks.jsx';
import { CONNECTION } from '../rpc/client.js';
import { sessionEffortOptions, optionsForPlan, effortLabel } from '../../../src/renderer/session-model-options.cjs';
import './newsession.css';
import { AccessFields, launchChoices } from './AccessFields.jsx';
import { accessNote, providerPlans, selectedPlan, showPlanChoice } from '../../../src/shared/plan-options.cjs';
import { folderLabel, groupFolderCandidates } from '../../../src/shared/project-root.cjs';
import { isOrchestrationCwd } from '../../../src/shared/sidebar-model.js';
import { PlanChoices } from '../capability/PlanChoices.jsx';
import { presetChoices, withPresetFolder } from './preset.cjs';
import { providerLabel } from '../provider-labels.cjs';


function Chevron({ open }) {
  return (
    <svg className="newsession-chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d={open ? 'M4.5 6 8 10l3.5-4' : 'M6 4.5 10 8l-4 3.5'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// The group holding `folder` as a sub-folder, so the sheet can open on it.
function groupKeyHolding(folders, folder) {
  return groupFolderCandidates(folders, { isOrchestration: isOrchestrationCwd })
    .find((group) => group.children.some((child) => child.folder === folder))?.key || null;
}

// WAIT ON THE PUSH, NEVER ON A REFETCH LOOP.
//
// This used to call `sidebar:get-state` every 400ms for twelve seconds. That
// sidebar model is ~680KB on Pat's machine (891 sessions across 77 projects),
// and an RPC RESPONSE is never coalesced the way a push is, so pressing Start
// on a phone could mean up to thirty uncoalesced ~680KB round trips: the exact
// shape that overflowed the connection queue on 2026-08-07 and again on
// 2026-08-08, still alive in this one path. The server already emits
// `sidebar:update` whenever a session appears, carrying the same model, so the
// answer arrives for free.
//
// `pick` answers an id, null when it can never tell, or undefined to wait on.
// Only reached for codex, cursor and gemini. A claude session's id is MINTED by Harbor
// before the CLI is launched (`claude --session-id <uuid>`) and `new-session`
// returns it, so for claude there is nothing to wait for and nothing to guess.
function waitForRow(client, pick, { timeoutMs = 12000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let unsubscribe = null;
    let timer = null;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe?.();
      resolve(value);
    };
    const take = (model) => {
      if (!model) return;
      const found = pick((model.projects || []).flatMap((project) => project.sessions || []));
      if (found !== undefined) finish(found);
    };
    timer = setTimeout(() => finish(null), timeoutMs);
    unsubscribe = client.onChannel('sidebar:update', (payload) => take(payload?.model));
    // One read for the case where the session was already listed before the
    // subscription existed. One, not thirty.
    client.call('sidebar:get-state').then((state) => take(state?.model)).catch(() => {});
  });
}

// The launch says which pane it opened, and that pane's row is the chat.
async function openedInPane(client, paneId) {
  const found = await waitForRow(client, (sessions) => sessions.find((session) => session.paneId === paneId)?.id);
  // Not listed yet: its pane name, which the shell follows to the real id.
  return found || `live:${paneId}`;
}

// A server that names no pane leaves folder and time. The next message goes to
// whatever this answers, so it answers only when one chat can be the new one:
// running, this program, this folder, and not listed before Start was pressed.
function onlyNewSession(client, { folder, provider, sinceMs, known }) {
  const listed = [...(known?.values() || [])];
  const ids = new Set(listed.map((session) => session.id));
  const panes = new Set(listed.map((session) => session.paneId).filter(Boolean));
  return waitForRow(client, (sessions) => {
    const matches = sessions.filter((session) => session.cwd === folder && session.isLive
      && (session.provider || 'claude') === provider && !ids.has(session.id) && !panes.has(session.paneId)
      && (session.lastActiveMs || 0) >= sinceMs - 2000);
    if (matches.length > 1) return null;
    return matches[0]?.id;
  });
}

export function NewSessionSheet({
  open,
  onClose,
  onCreated,
  client,
  // Opened from a chat's header button (2026-10-31): that chat's folder,
  // provider and plan (shell/session-actions.cjs). Null from the session browser's
  // plus, where the sheet starts from its own defaults exactly as it always did.
  preset = null,
  // The sessions the shell listed, so an older chat is never taken for the new one.
  known = null,
}) {
  const [options, setOptions] = useState(null);
  const [folders, setFolders] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [folder, setFolder] = useState('');
  const [folderQuery, setFolderQuery] = useState('');
  const [expanded, setExpanded] = useState(() => new Set());
  const [account, setAccount] = useState('');
  const [provider, setProvider] = useState('claude');
  const [model, setModel] = useState('opus');
  const [effort, setEffort] = useState('xhigh');
  const [choices, change] = useState({});
  const [starting, setStarting] = useState(false);
  const [submitError, setSubmitError] = useState(null);
  // With a preset the folder is already chosen, so its picker starts folded to one
  // card (the chosen folder and a Change button) instead of a long list.
  const [pickerOpen, setPickerOpen] = useState(true);
  // True once THIS open's folder list has come back. The folder, the list and the
  // picker belong to one open of the sheet: a second open (from another chat)
  // used to show the first one's folder with Start enabled until the load
  // returned, and a first open flashed "No candidate folders" before the list
  // arrived (2026-10-31 review).
  const [loaded, setLoaded] = useState(false);

  const connected = client?.getState() === CONNECTION.connected;
  const providerKeys = useMemo(
    () => Object.keys(options?.providers || {}),
    [options],
  );
  const providerOptions = optionsForPlan(options, provider, account);
  const modelOptions = providerOptions?.models || [];
  // Pinned Claude versions, below the family rows. A new session is a launch
  // (--model), so a version the installed CLI runs but its alias does not name
  // yet (Opus 5.6 on CLI 2.1.321) can only be started from here.
  const versionOptions = provider === 'claude'
    ? (providerOptions?.modelVersions || []).filter((v) => v?.id && !modelOptions.some((row) => row.value === v.id))
    : [];
  const { levels: effortLevels, effort: selectedEffort } = sessionEffortOptions({ providerOptions, model, effort });
  const profileOptions = providerPlans(options, provider);
  const plan = selectedPlan(options, provider, account);
  const folderGroups = useMemo(
    () => groupFolderCandidates(folders, { query: folderQuery, isOrchestration: isOrchestrationCwd }),
    [folders, folderQuery],
  );
  const presetFolder = Boolean(preset?.folder);
  const chooseFolder = (value) => {
    setFolder(value);
    if (presetFolder) setPickerOpen(false);
  };
  const toggleGroup = (key) => setExpanded((previous) => {
    const next = new Set(previous);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  // Closing, or opening on another chat's preset, throws the previous open's
  // folder state away: the sheet never shows one open's folder in the next.
  const clearFolderState = useCallback(() => {
    setLoaded(false);
    setFolders([]);
    setFolder('');
    setFolderQuery('');
    setExpanded(new Set());
    setPickerOpen(true);
  }, []);

  useEffect(() => {
    if (!open) clearFolderState();
  }, [open, clearFolderState]);

  useEffect(() => {
    if (!open) return undefined;
    clearFolderState();
    change({});
    setPickerOpen(!preset?.folder);
    // The provider and plan are this chat's too, from the options a previous open
    // left: the last chat's plan must not sit highlighted while the list loads.
    if (options) {
      const early = presetChoices(options, preset);
      setProvider(early.provider);
      setAccount(early.account);
    }
    if (!client || !connected) return undefined;
    let cancelled = false;
    setLoadError(null);
    setSubmitError(null);
    Promise.all([
      client.call('new-session:options'),
      client.call('new-session:folder', preset?.sessionId ? { sessionId: preset.sessionId } : undefined),
    ])
      .then(([nextOptions, nextFolders]) => {
        if (cancelled) return;
        setOptions(nextOptions);
        // The chat's own folder is offered even when the server's list left it
        // out (a worktree, a new folder), and it is the one chosen.
        const candidates = withPresetFolder(Array.isArray(nextFolders) ? nextFolders : [], preset?.folder);
        setFolders(candidates);
        const defaults = nextOptions?.defaults || {};
        const defaultModel = defaults.model || 'opus';
        const defaultEffort = defaults.effort || 'xhigh';
        // Provider and plan follow the chat; the model and effort keep the sheet's
        // defaults, and the effect below corrects them for another provider.
        const chosen = presetChoices(nextOptions, preset);
        setProvider(chosen.provider);
        setModel(defaultModel);
        setEffort(defaultEffort);
        setAccount(chosen.account);
        setFolder(candidates[0] || '');
        setFolderQuery('');
        setPickerOpen(!preset?.folder);
        const holding = candidates[0] ? groupKeyHolding(candidates, candidates[0]) : null;
        setExpanded(new Set(holding ? [holding] : []));
        setLoaded(true);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(String(error.message || error));
      });
    return () => { cancelled = true; };
  }, [open, client, connected, preset]);

  useEffect(() => {
    if (!open || !client || !connected) return undefined;
    let active = true;
    const off = client.onChannel('provider-models:changed', () => {
      client.call('new-session:options').then((value) => { if (active) setOptions(value); }).catch(() => {});
    });
    return () => { active = false; off(); };
  }, [open, client, connected]);

  useEffect(() => {
    if (!open || !providerOptions) return;
    const pinned = provider === 'claude' && providerOptions.modelVersions?.some((v) => v?.id === model);
    if (!pinned && !providerOptions.models?.some((row) => row.value === model)) {
      setModel(providerOptions.defaultModel || providerOptions.models?.[0]?.value || 'default');
    }
    if (selectedEffort !== effort) setEffort(selectedEffort);
  }, [open, provider, providerOptions, model, effort]);

  const onBackdrop = useCallback((event) => {
    if (event.target === event.currentTarget && !starting) onClose();
  }, [onClose, starting]);

  const submit = async (event) => {
    event.preventDefault();
    if (!client || !connected || !loaded || !folder || !providerOptions || starting) return;
    setStarting(true);
    setSubmitError(null);
    const sinceMs = Date.now();
    try {
      const launched = await client.call('new-session', {
        ...launchChoices(options, provider, choices),
        account: plan?.id || '',
        folder,
        provider,
        model,
        effort: selectedEffort,
        // The server also accepts this chat's own folder, whatever its list holds.
        ...(preset?.sessionId ? { sessionId: preset.sessionId } : {}),
      });
      // HARBOR MINTS A CLAUDE SESSION'S ID, so the launch already answered the
      // question this used to spend twelve seconds guessing at. Guessing was
      // also WRONG: it matched on folder plus recency, so starting a second
      // session in a folder that already had a live one could hand back the
      // existing session and open that instead.
      const sessionId = launched?.sessionId
        || (launched?.paneId
          ? await openedInPane(client, launched.paneId)
          : await onlyNewSession(client, { folder, provider, sinceMs, known }));
      onCreated?.({ sessionId, folder, provider, model, effort: selectedEffort });
      onClose();
    } catch (error) {
      setSubmitError(String(error.message || error));
    } finally {
      setStarting(false);
    }
  };

  // The folder field is drawn once, at the bottom as always, or (from a chat) at the
  // top, folded to the chosen folder, since the folder is the one thing already decided.
  const folderField = (
    <fieldset className="newsession-field">
      <legend>Project folder</legend>
      {presetFolder ? (
        <div className="newsession-chosen">
          <span className="newsession-chosen-text">
            <span className="newsession-folder-label">{folderLabel(folder || preset.folder)}</span>
            <span className="newsession-folder-path">{folder || preset.folder}</span>
          </span>
          <button
            type="button"
            className="newsession-chosen-change"
            aria-expanded={pickerOpen}
            onClick={() => setPickerOpen((value) => !value)}
          >
            {pickerOpen ? 'Done' : 'Change'}
          </button>
        </div>
      ) : null}
      {!pickerOpen ? null : folders.length ? (
        <>
          <div className="newsession-search">
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <circle cx="7" cy="7" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="m10.2 10.2 3 3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              placeholder="Search projects"
              value={folderQuery}
              onChange={(event) => setFolderQuery(event.target.value)}
              aria-label="Search project folders"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            {folderQuery ? (
              <button type="button" className="newsession-search-clear" onClick={() => setFolderQuery('')} aria-label="Clear search">
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
              </button>
            ) : null}
          </div>
          <div className="newsession-folder-list" role="group" aria-label="Project folders">
            {folderGroups.length ? folderGroups.map((group) => {
              const open = group.open || expanded.has(group.key);
              const count = group.open ? group.children.length : group.total;
              const holdsSelection = !open && group.children.some((child) => child.folder === folder);
              return (
                <div key={group.key} className="newsession-group">
                  <div className="newsession-group-row">
                    {group.folder ? (
                      <button
                        type="button"
                        aria-pressed={group.folder === folder}
                        className={`newsession-folder${group.folder === folder ? ' on' : ''}`}
                        onClick={() => chooseFolder(group.folder)}
                      >
                        <span className="newsession-folder-label">{group.label}</span>
                        <span className="newsession-folder-path">{group.folder}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-expanded={open}
                        className={`newsession-folder newsession-folder-heading${holdsSelection ? ' holds' : ''}`}
                        onClick={() => toggleGroup(group.key)}
                      >
                        <span className="newsession-folder-label">{group.label}</span>
                        <span className="newsession-folder-path">{count} {count === 1 ? 'folder' : 'folders'}</span>
                        <Chevron open={open} />
                      </button>
                    )}
                    {group.folder && group.children.length ? (
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={`${open ? 'Hide' : 'Show'} ${count} ${count === 1 ? 'subfolder' : 'subfolders'} of ${group.label}`}
                        className={`newsession-group-toggle${holdsSelection ? ' holds' : ''}`}
                        onClick={() => toggleGroup(group.key)}
                      >
                        <span>{count}</span>
                        <Chevron open={open} />
                      </button>
                    ) : null}
                  </div>
                  {open && group.children.length ? (
                    <div className="newsession-subfolders">
                      {group.children.map((child) => (
                        <button
                          key={child.folder}
                          type="button"
                          aria-pressed={child.folder === folder}
                          className={`newsession-folder sub${child.folder === folder ? ' on' : ''}`}
                          onClick={() => chooseFolder(child.folder)}
                        >
                          <span className="newsession-folder-label">{child.label}</span>
                          <span className="newsession-folder-path">{child.folder}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            }) : (
              <p className="newsession-empty">No project folders match.</p>
            )}
          </div>
        </>
      ) : loaded ? (
        <p className="newsession-empty">No candidate folders from the server.</p>
      ) : loadError ? null : (
        <p className="newsession-empty" role="status">Loading folders…</p>
      )}
    </fieldset>
  );

  if (!open) return null;

  return (
    <div
      className="newsession-sheet"
      role="dialog"
      aria-modal="true"
      aria-label="New session"
      onMouseDown={onBackdrop}
    >
      <form className="newsession-panel" onSubmit={submit}>
        <header className="newsession-head">
          <h2 className="newsession-title">New session</h2>
          <button
            type="button"
            className="newsession-close"
            onClick={onClose}
            disabled={starting}
            aria-label="Close"
          >
            <CloseMark size={14} />
          </button>
        </header>

        {loadError ? <div className="newsession-error" role="alert">{loadError}</div> : null}
        {submitError ? <div className="newsession-error" role="alert">{submitError}</div> : null}

        <div className="newsession-body">
          {presetFolder ? folderField : null}
          <fieldset className="newsession-field">
            <legend>Provider</legend>
            <div className="newsession-providers">
              {providerKeys.map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`newsession-provider${provider === key ? ' on' : ''}`}
                  onClick={() => { if (key !== provider) change({}); setProvider(key); setAccount(selectedPlan(options, key)?.id || ''); }}
                >
                  <span className="newsession-provider-mark" data-provider={key} aria-hidden="true" />
                  {providerLabel(key, key)}
                </button>
              ))}
            </div>
          </fieldset>

          {showPlanChoice(provider, profileOptions) ? <fieldset className="newsession-field"><legend>Plan</legend><PlanChoices plans={profileOptions} value={plan?.id} onChange={setAccount} disabled={starting} />{accessNote(plan) ? <p className="plan-note">{accessNote(plan)}</p> : null}</fieldset> : null}

          <fieldset className="newsession-field">
            <legend>Model</legend>
            <select
              className="newsession-select"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              aria-label="Model"
            >
              {modelOptions.map((row) => (
                <option key={row.value} value={row.value}>{row.label || row.value}{row.hint ? ` (${row.hint})` : ''}</option>
              ))}
              {versionOptions.length ? (
                <optgroup label="Pinned versions">
                  {versionOptions.map((v) => <option key={v.id} value={v.id}>{v.label || v.id}</option>)}
                </optgroup>
              ) : null}
            </select>
          </fieldset>

          {effortLevels.length ? (
            <fieldset className="newsession-field">
              <legend>Effort</legend>
              <div className="newsession-efforts">
                {effortLevels.map((level) => (
                  <button
                    key={level}
                    type="button"
                    className={`newsession-effort${selectedEffort === level ? ' on' : ''}`}
                    onClick={() => setEffort(level)}
                  >
                    {effortLabel(level)}
                  </button>
                ))}
              </div>
            </fieldset>
          ) : null}
          <AccessFields {...{ options, provider, choices, change, folders, folder }} />
          {presetFolder ? null : folderField}

        </div>

        <footer className="newsession-foot">
          <p className="newsession-summary">{providerLabel(provider, provider)}{plan && showPlanChoice(provider, profileOptions) ? ` · ${plan.label || plan.id}` : ''} · {modelOptions.find(row => row.value === model)?.label || versionOptions.find(v => v.id === model)?.label || model}{folder ? ` · ${folderLabel(folder)}` : ''}</p>
          <button
            type="submit"
            className="btn-primary newsession-start"
            disabled={!loaded || !folder || !providerOptions || starting || !connected}
          >
            {starting ? 'Starting…' : 'Start session'}
          </button>
        </footer>
      </form>
    </div>
  );
}
