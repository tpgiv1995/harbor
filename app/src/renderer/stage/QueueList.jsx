import React, { useEffect, useRef, useState } from 'react';
import model from './queue-model.cjs';
import './queue-list.css';

// What waits to be sent, on top of the message box. It draws queue-model.cjs.
const icon = (path) => (
  <svg className="qd-svg" viewBox="0 0 16 16" aria-hidden="true">{path}</svg>
);
const ICONS = {
  edit: icon(<path d="M10.7 2.8l2.5 2.5-7.8 7.8-3 .5.5-3zM9.3 4.2l2.5 2.5" />),
  up: icon(<path d="M8 13V3.5M4 7.2l4-4 4 4" />),
  remove: icon(<path d="M4 4l8 8M12 4l-8 8" />),
};
const NAMES = { edit: 'Edit', up: 'Move up', remove: 'Remove' };

function EditField({ row, original, problem, busy, onDraft, onSave, onCancel }) {
  const field = useRef(null);
  useEffect(() => {
    const node = field.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, []);
  const save = () => onSave({ original, draft: row.edit.draft, pictures: row.edit.pictures });
  return (
    <div className="qd-edit">
      <textarea
        ref={field}
        className="qd-field"
        aria-label="Edit the waiting message"
        rows={Math.min(8, Math.max(2, row.edit.draft.split('\n').length))}
        value={row.edit.draft}
        onChange={(event) => onDraft(event.target.value)}
        onKeyDown={(event) => {
          const action = model.editKey({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing });
          if (!action) return;
          // Neither key may reach the window's own shortcuts.
          event.preventDefault();
          event.stopPropagation();
          if (action === 'cancel') onCancel();
          else if (!row.edit.locked && !busy) save();
        }}
      />
      {row.edit.locked || problem ? <p className="qd-problem" role="alert">{row.edit.locked || problem}</p> : null}
      <div className="qd-edit-foot">
        {row.edit.locked ? null : <button type="button" className="part-btn main" disabled={busy} onClick={save}>Save</button>}
        <button type="button" className="part-btn" onClick={onCancel}>{row.edit.locked ? 'Close' : 'Cancel'}</button>
        <span className="qd-keys">
          {row.edit.pictures ? `Keeps its ${row.edit.pictures === 1 ? 'picture' : 'pictures'}. ` : ''}
          {row.edit.locked ? '' : 'Enter saves, Escape leaves it.'}
        </span>
      </div>
    </div>
  );
}

export function QueueList({
  items = [], onEdit, onMove, onRemove, onTakeBack, onSendNow, busy = false, problem = null, agentName = 'Claude',
}) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(null); // { id, draft, original }
  const [editProblem, setEditProblem] = useState(null);
  const view = model.queueView({
    items, expanded, editing, agentName, canTakeBack: Boolean(onTakeBack), canSendNow: Boolean(onSendNow),
  });
  if (!view) return problem ? <p className="qd-problem" role="alert">{problem}</p> : null;
  const close = () => { setEditing(null); setEditProblem(null); };
  const open = (id) => {
    const text = String(items.find((item) => item.id === id)?.text || '');
    setEditing({ id, draft: text, original: text });
    setEditProblem(null);
  };
  const save = async (values) => {
    const verdict = model.editVerdict(values);
    if (verdict.action === 'close') { close(); return; }
    if (verdict.action === 'stay') { setEditProblem(verdict.problem); return; }
    let result;
    try { result = await onEdit?.(editing.id, verdict.text); } catch (error) { result = { ok: false, reason: String(error?.message || error) }; }
    if (result && result.ok === false) setEditProblem(result.reason || 'That could not be saved. Try again.');
    else close();
  };
  const act = { edit: open, up: (id) => onMove?.(id, -1), remove: (id) => onRemove?.(id) };

  return (
    <section className="qd" aria-label="Messages waiting to be sent">
      <header className="qd-head">
        <h3 className="qd-title">{view.title}</h3>
        {view.note ? <span className="qd-note">{view.note}</span> : null}
        <span className="qd-head-acts">
          {view.takeBackAll ? <button type="button" className="part-btn qd-btn" disabled={busy} onClick={() => onTakeBack()}>{view.takeBackAll}</button> : null}
          {view.sendNow ? <button type="button" className="part-btn qd-btn" disabled={busy} onClick={() => onSendNow()}>Send now</button> : null}
        </span>
      </header>
      <ul className="qd-rows">
        {view.rows.map((row) => (
          <li className={`qd-row${row.edit ? ' is-editing' : ''}`} key={row.id}>
            {row.edit ? (
              <EditField
                row={row}
                original={editing.original}
                problem={editProblem}
                busy={busy}
                onDraft={(draft) => setEditing((current) => ({ ...current, draft }))}
                onSave={save}
                onCancel={close}
              />
            ) : (
              <>
                <div className="qd-words">
                  <span className="qd-line" title={row.full}>{row.line}</span>
                  {row.tag || row.held || row.from || row.pictureText ? (
                    <span className="qd-meta">
                      {row.tag ? <span className="qd-tag">{row.tag}</span> : null}
                      {row.held ? <span>{row.held}</span> : null}
                      {row.from ? <span className="qd-from" title={row.from}>{row.from}</span> : null}
                      {row.pictureText ? <span>{row.pictureText}</span> : null}
                    </span>
                  ) : null}
                </div>
                <div className="qd-acts">
                  {row.actions.map((name) => (name === 'takeback' ? (
                    <button type="button" key={name} className="part-btn qd-btn" disabled={busy} onClick={() => onTakeBack()}>{view.takeBackLabel}</button>
                  ) : (
                    <button type="button" key={name} className="qd-icon" disabled={busy} title={NAMES[name]} aria-label={`${NAMES[name]}: ${row.line}`} onClick={() => act[name](row.id)}>
                      {ICONS[name]}
                    </button>
                  )))}
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
      {view.fold ? <button type="button" className="part-link qd-fold" aria-expanded={view.fold.open} onClick={() => setExpanded(!view.fold.open)}>{view.fold.label}</button> : null}
      {view.hint ? <p className="qd-hint">{view.hint}</p> : null}
      {problem ? <p className="qd-problem" role="alert">{problem}</p> : null}
    </section>
  );
}
