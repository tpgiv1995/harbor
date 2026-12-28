import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { FileName } from '../panel/FileName.jsx';
import model from './review-model.cjs';
import './review.css';

// WHAT THIS SESSION CHANGED, AND NOTES ON ITS LINES, in the session panel.
// Every rule and word is review-model.cjs's; this file draws.

const {
  WORDS, addNoteLabel, afterSend, chosenPath, clearLabel, fileList, fileRows, filesWord, generalText, goneNotes, keep, keyAction,
  move, moveFile, noteCount, noteKey, notesByLine, notesMessage, quoted, relativePath, sendFailure, sendLabel, setGeneral,
  setNote, stateSentence, totals,
} = model;

const ICONS = {
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
};
const Icon = ({ name }) => <svg className="rv-svg" viewBox="0 0 16 16" aria-hidden="true">{ICONS[name]}</svg>;

const Counts = ({ added, removed }) => (
  <span className="rv-counts">
    <span className="rv-plus">+{added}</span>
    <span className="rv-minus">−{removed}</span>
  </span>
);

function NoteField({ text, editing, onText, onDone, onEdit }) {
  const field = useRef(null);
  useEffect(() => {
    if (!editing) return;
    const node = field.current;
    node?.focus({ preventScroll: true });
    node?.setSelectionRange(node.value.length, node.value.length);
    node?.scrollIntoView({ block: 'nearest' });
  }, [editing]);
  if (!editing) return <button type="button" className="rv-note rv-said" onClick={onEdit}>{text}</button>;
  return (
    <div className="rv-note">
      <textarea ref={field} value={text} rows={Math.max(2, text.split('\n').length)} placeholder={WORDS.note} aria-label={WORDS.note} onChange={(event) => onText(event.target.value)} />
      <div className="rv-note-acts">
        <button type="button" className="part-link" onClick={onDone}>{WORDS.done}</button>
        {text ? <button type="button" className="part-link rv-quiet-link" onClick={() => { onText(''); onDone(); }}>{WORDS.remove}</button> : null}
      </div>
    </div>
  );
}

// One line and its note. Redrawn only when its own note or state changes, so
// typing in one note does not redraw thousands of lines.
const Line = memo(function Line({ row, text, editing, current, acts }) {
  const open = () => { if (window.getSelection()?.isCollapsed !== false) acts.current.open(row); };
  return (
    <>
      <div className={`rv-line is-${row.t}${current ? ' is-current' : ''}`} data-key={row.key} onClick={open}>
        <button type="button" className="rv-add" tabIndex={-1} aria-label={addNoteLabel(row)} title={addNoteLabel(row)} onClick={(event) => { event.stopPropagation(); acts.current.open(row); }}>
          <Icon name="plus" />
        </button>
        <span className="rv-num">{row.old}</span>
        <span className="rv-num">{row.new}</span>
        <span className="rv-sign">{row.t === 'add' ? '+' : row.t === 'del' ? '−' : ''}</span>
        <span className="rv-text">{row.pieces.map((piece, i) => (piece.mark ? <mark key={i}>{piece.s}</mark> : <React.Fragment key={i}>{piece.s}</React.Fragment>))}</span>
      </div>
      {editing || text ? (
        <NoteField text={text || ''} editing={editing} onText={(value) => acts.current.write(row.target, value)} onDone={() => acts.current.done()} onEdit={() => acts.current.open(row)} />
      ) : null}
    </>
  );
});

export function ChangeReview({ changes, loading = false, error = null, notes = [], onNotes, onSend, onClose, onOpenFile }) {
  const [wanted, setWanted] = useState(null);
  const [current, setCurrent] = useState(null);
  const [editing, setEditing] = useState(null);
  const [armed, setArmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState('');
  const root = useRef(null);
  const code = useRef(null);
  const files = useRef(null);
  const latest = useRef(notes);
  latest.current = notes;

  const list = useMemo(() => fileList(changes, notes), [changes, notes]);
  const path = chosenPath(list, wanted);
  const file = changes?.files?.find((entry) => entry.path === path) || null;
  const rows = useMemo(() => fileRows(file, []), [file]);
  const [pageNumber, setPage] = useState(0);
  const page = model.diffPage(rows, pageNumber, current);
  const flip = (index) => { setCurrent(null); setEditing(null); setPage(index); };
  useEffect(() => {
    if (current) code.current?.querySelector('[data-key="' + CSS.escape(current) + '"]')?.scrollIntoView({ block: 'nearest' });
    else code.current?.scrollTo(0, 0);
  }, [page.index, current]);
  const under = useMemo(() => notesByLine(notes, path), [notes, path]);
  const lost = goneNotes(notes, path);
  const count = noteCount(notes);
  const sum = totals(changes);
  const sentence = stateSentence({ loading, error, changes, notes });

  // A fresh read of the changes: each note finds its line again.
  useEffect(() => {
    const kept = keep(latest.current, changes);
    if (kept !== latest.current) onNotes(kept);
  }, [changes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    code.current?.scrollTo(0, 0);
    files.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [path]);
  useEffect(() => { if (!count) setArmed(false); }, [count]);

  const acts = useRef({});
  acts.current = {
    open: (row) => { setCurrent(row.key); setEditing(row.key); },
    write: (target, text) => onNotes(setNote(latest.current, target, text)),
    done: () => { setEditing(null); root.current?.focus({ preventScroll: true }); },
  };

  const choose = (next) => { setWanted(next); setPage(0); setCurrent(null); setEditing(null); };
  const step = (delta) => {
    const next = move(rows, current, delta);
    setCurrent(next);
    code.current?.querySelector(`[data-key="${CSS.escape(next || '')}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (event) => {
    const typing = /^(?:TEXTAREA|INPUT)$/.test(event.target.tagName);
    const action = keyAction(event, { editing: typing });
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'closeNote') acts.current.done();
    else if (action === 'close') onClose();
    else if (action === 'lineDown') step(1);
    else if (action === 'lineUp') step(-1);
    else if (action === 'fileNext') choose(moveFile(list, path, 1));
    else if (action === 'filePrev') choose(moveFile(list, path, -1));
    else if (action === 'note') {
      const key = current || move(rows, null, 1);
      const row = rows.find((entry) => entry.key === key);
      if (row) acts.current.open(row);
    }
  };

  const send = async () => {
    const sent = latest.current;
    setSending(true);
    setFailure('');
    try {
      const result = await onSend(notesMessage(sent, { changes }));
      if (result === false || result?.ok === false) setFailure(sendFailure(result?.reason));
      else { setEditing(null); onNotes(afterSend(latest.current, sent)); }
    } catch (problem) {
      setFailure(sendFailure(problem?.message));
    } finally {
      setSending(false);
    }
  };

  const clear = () => {
    if (!armed) { setArmed(true); return; }
    setArmed(false);
    setEditing(null);
    onNotes([]);
  };

  const missing = changes?.missing?.length ? (
    <div className="rv-missing">{changes.missing.map((text) => <p key={text}>{text}</p>)}</div>
  ) : null;

  return (
    <section className="rv" ref={root} tabIndex={-1} onKeyDown={onKeyDown} aria-label={WORDS.title}>
      {sum.files ? <div className="rv-sum">{filesWord(sum.files)} {(sum.added || sum.removed) ? <Counts added={sum.added} removed={sum.removed} /> : null}</div> : null}

      {sentence ? (
        <div className="rv-state" role={error ? 'alert' : 'status'}>
          <p>{sentence}</p>
          {loading || error ? null : missing}
        </div>
      ) : (
        <div className="rv-body">
          <div className="rv-side">
          <nav className="rv-list" ref={files} aria-label={WORDS.files}>
            {list.map((entry) => (
              <button type="button" key={entry.path} className="rv-item" aria-current={entry.path === path ? 'true' : undefined} title={entry.path} onClick={() => choose(entry.path)}>
                <span className="rv-name">
                  {entry.notes ? <i className="rv-dot" role="img" aria-label={WORDS.hasNotes} /> : null}
                  <b><FileName value={entry.name} /></b>
                </span>
                {model.changeLabel(entry) || <Counts added={entry.added} removed={entry.removed} />}
                <span className="rv-folder"><FileName value={[entry.status, entry.folder].filter(Boolean).join('  ')} /></span>
              </button>
            ))}
          </nav>
          {missing}
          </div>

          <div className="rv-main">
            <div className="rv-file">
              <span className="rv-path"><FileName value={relativePath(path, changes?.root)} /></span>
              {file && file.status !== 'deleted' && onOpenFile ? <button type="button" className="part-link" onClick={() => onOpenFile(file.path, rows.find((row) => row.key === current)?.new)}>{WORDS.openFile}</button> : null}
            </div>
            {file?.from ? <p className="rv-why">{WORDS.renamed} {relativePath(file.from, changes.root)}</p> : null}
            {file?.note ? <p className="rv-why">{file.note}</p> : null}
            {file?.truncated ? <p className="rv-why">{WORDS.truncated}</p> : null}
            {rows.length > 200 && <div className="sp-pages">
              {page.index > 0 && <button type="button" onClick={() => flip(page.index - 1)}>Previous</button>}
              {page.more > 0 && <button type="button" onClick={() => flip(page.index + 1)}>{page.more} more</button>}
            </div>}
            <div className="rv-code" ref={code}>
              {lost.map((note) => (
                <div className="rv-lost" key={noteKey(note)}>
                  <span className="rv-lost-head">{WORDS.gone}</span>
                  <code>{quoted(note.quote).replace(/^`+ ?| ?`+$/g, '')}</code>
                  <NoteField
                    text={note.text}
                    editing={editing === noteKey(note)}
                    onText={(value) => acts.current.write(note, value)}
                    onDone={() => acts.current.done()}
                    onEdit={() => setEditing(noteKey(note))}
                  />
                </div>
              ))}
              {page.rows.map((row) => {
                if (row.kind === 'part') return <h3 className="rv-part" key={row.id}>{row.label}</h3>;
                if (row.kind === 'gap') return <div className="rv-gap" key={row.id} />;
                return <Line key={row.id} row={row} acts={acts} current={current === row.key} editing={editing === row.key} text={under.get(row.key)?.text || ''} />;
              })}
              {file && !rows.length ? <p className="rv-why">{WORDS.noLines}</p> : null}
            </div>
          </div>
        </div>
      )}

      {sentence ? null : (
        <footer className="rv-foot">
          {failure ? <p className="rv-failed" role="alert">{failure}</p> : null}
          {count ? (
            <input className="rv-general" value={generalText(notes)} placeholder={WORDS.general} aria-label={WORDS.general} onChange={(event) => onNotes(setGeneral(latest.current, event.target.value))} />
          ) : <span className="rv-hint">{WORDS.hint}</span>}
          {count ? <button type="button" className="part-btn" onClick={clear} onBlur={() => setArmed(false)}>{clearLabel(armed, count)}</button> : null}
          <button type="button" className="part-btn main" disabled={!count || sending} onClick={send}>{sendLabel(count, sending)}</button>
        </footer>
      )}
    </section>
  );
}
