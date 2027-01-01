import React, { useEffect, useState } from 'react';
import { permissionChoices } from '../../../src/renderer/session-config-mode.cjs';
import { effortLabel, geminiFamily, sessionEffortOptions } from '../../../src/renderer/session-model-options.cjs';
import { CloseMark } from '../../../src/renderer/Marks.jsx';

function access(options, provider, choices, saved) {
  const { offered, modes } = permissionChoices(options, provider);
  const mode = choices.permission || (saved ? saved.permission : options?.providers?.[provider]?.defaultPermission);
  return { offered: options?.launchChoices && offered && modes.length > 0, modes, info: modes.find(item => item.id === mode) };
}

// Never send a hidden field. An omitted list keeps the last grant. An empty one removes it.
export function launchChoices(options, provider, choices, saved = null) {
  const { offered, info } = access(options, provider, choices, saved);
  if (!offered) return {};
  return {
    ...(choices.permission && info ? { permission: info.id } : {}),
    ...(info?.writesFolder && choices.addDirs && (!saved || provider === 'gemini') ? { addDirs: choices.addDirs } : {}),
    ...(!saved && provider === 'codex' && choices.search ? { search: true } : {}),
  };
}

export function AccessFields({ options, provider, choices, change, folders, folder, saved = null }) {
  const { offered, modes, info } = access(options, provider, choices, saved);
  if (!['codex', 'gemini'].includes(provider)) return null;
  if (!offered) return <p className="cap-note">Restart the Harbor phone server to choose permissions and folders.</p>;
  const dirs = choices.addDirs ?? saved?.addDirs ?? [];
  const update = patch => change({ ...choices, ...patch });
  return <fieldset className="newsession-field">
    <legend>Permissions</legend>
    <select className="newsession-select" aria-label="Permissions" value={info?.id || ''} onChange={event => update({ permission: event.target.value })}>
      {saved && !saved.permission && <option value="">Keep current mode</option>}
      {modes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select>
    <p className="cap-note">{info?.hint || 'Keeps the mode it last ran in unless you pick one.'}</p>
    {provider === 'codex' && (saved
      ? <p className="cap-note">Folders it was given when it started stay open to it, except in Read-only.</p>
      : <label><input type="checkbox" checked={Boolean(choices.search)} onChange={event => update({ search: event.target.checked })} /> Live web search</label>)}
    {info?.writesFolder && (!saved || provider === 'gemini') && <>
      {dirs.map(dir => <button type="button" key={dir} className="newsession-dir" aria-label={'Remove ' + dir}
        onClick={() => update({ addDirs: dirs.filter(item => item !== dir) })}><span>{dir}</span><CloseMark /></button>)}
      <select className="newsession-select" aria-label="Add a folder it can change" value=""
        onChange={event => update({ addDirs: [...dirs, event.target.value] })}>
        <option disabled value="">Add a folder it can change…</option>
        {folders.filter(dir => dir !== folder && !dirs.includes(dir)).map(dir => <option key={dir}>{dir}</option>)}
      </select>
    </>}
  </fieldset>;
}

export function ReopenSession({ client, session, header, options, providerOptions, caps, onClose }) {
  const { id, provider } = session;
  const [folders, setFolders] = useState([]);
  const [choices, change] = useState({});
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    if (provider === 'gemini') client.call('new-session:folder', { sessionId: id })
      .then(rows => { if (active) setFolders(Array.isArray(rows) ? rows : []); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [client, id, provider]);
  const saved = (caps?.sessionId === id && caps.reopen) || {};
  const current = geminiFamily(header?.model?.id || session.model);
  const { levels } = sessionEffortOptions({ providerOptions, model: model || current || 'default' });
  const reopen = async () => {
    setBusy(true);
    setError('');
    try {
      const overrides = { ...launchChoices(options, provider, choices, saved), ...(model && { model }), ...(effort && { effort }) };
      const result = await client.call('resume-session', { id, overrides });
      if (result?.ok === false) throw new Error(result.reason);
      onClose();
    } catch (cause) { setError(cause.message); setBusy(false); }
  };
  return <section className="newsession-field">
    <h3>Reopen session</h3>
    <label>Model<select className="newsession-select" value={model} onChange={event => { setModel(event.target.value); setEffort(''); }}>
      <option value="">Keep current model</option>
      {providerOptions?.models?.filter(row => row.value !== 'default').map(row => <option key={row.value} value={row.value}>{row.label || row.value}</option>)}
    </select></label>
    {levels.length > 0 && <label>Effort<select className="newsession-select" value={effort} onChange={event => setEffort(event.target.value)}>
      <option value="">{model ? 'Model default' : 'Keep current effort'}</option>
      {levels.map(level => <option key={level} value={level}>{effortLabel(level)}</option>)}
    </select></label>}
    <AccessFields {...{ options, provider, choices, change, folders, saved }} folder={session.cwd} />
    {error && <p role="alert" className="sheet-error">{error}</p>}
    <button type="button" className="btn-primary newsession-start" disabled={busy || !access(options, provider, choices, saved).offered} onClick={reopen}>
      {busy ? 'Reopening…' : 'Reopen session'}
    </button>
  </section>;
}
