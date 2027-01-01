import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import model from './jump-model.cjs';
import sharing from '../../shared/sharing.cjs';
import hits from './message-hits.cjs';
import { MessageHit, useMessageSearch, messageStatus } from './MessageSearch.jsx';
import './jump.css';

const readMessages = (query, before) => window.harbor.sidebar.messages(query, before);

const {
  WORDS, emptyWords, filesNote, iconName, iconWord, indexJump, jumpResults,
  keepChoice, keyAction, moveChoice, openOptions, pointerMoved, titleParts,
} = model;

export function SearchButton({ open, onToggle }) {
  return <button type="button" className="titlebar-btn search-toggle" title={WORDS.toggle}
    aria-label={WORDS.toggle} aria-expanded={open} aria-haspopup="dialog"
    onMouseDown={(event) => event.preventDefault()} onClick={onToggle}>
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="6.6" cy="6.6" r="4.9" /><path d="m10.3 10.3 4.1 4.1" strokeLinecap="round" />
    </svg>
    <span>Search</span>
  </button>;
}

// Local rows appear immediately. Conversation matches join them as
// the shared index answers, without taking the keyboard selection.
const ICONS = {
  needs: <><circle cx="8" cy="8" r="6.2" /><path d="M6.2 6.3a1.8 1.8 0 1 1 2.5 1.65c-.45.2-.7.55-.7 1.05v.2M8 11.4v.1" /></>,
  working: <><circle className="jp-track" cx="8" cy="8" r="5.8" /><path d="M8 2.2A5.8 5.8 0 1 1 2.2 8" /></>,
  done: <><circle cx="8" cy="8" r="6.2" /><path d="m5.3 8.2 1.9 1.9 3.6-3.9" /></>,
  idle: <circle cx="8" cy="8" r="3" />,
  file: <path d="M4 2.2h5L12.5 5.7v8.1H4ZM9 2.4v3.4h3.3" />,
  command: <path d="M3 4.5 6.5 8 3 11.5M8.5 11.5H13" />,
  search: <><circle cx="7" cy="7" r="4.4" /><path d="m10.3 10.3 3.2 3.2" /></>,
};

const Icon = ({ name }) => <svg className="jp-svg" viewBox="0 0 16 16" aria-hidden="true">{ICONS[name]}</svg>;

// Where the person was typing, to put them back there.
function rememberFocus() {
  const element = document.activeElement;
  const selection = window.getSelection();
  const range = element?.isContentEditable && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  return { element, range };
}

function giveFocusBack({ element, range } = {}) {
  if (!element?.isConnected || element === document.body) return;
  element.focus({ preventScroll: true });
  if (!range?.startContainer.isConnected) return;
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function Row({ item, id, chosen, onOpen }) {
  if (item.kind === 'message') return (
    <div id={id} role="option" aria-selected={chosen} aria-disabled={item.pending || undefined}
      className="jp-row jp-message" data-key={item.pending ? undefined : item.key} onClick={item.pending ? undefined : () => onOpen(item)}>
      <MessageHit hit={item.hit} query={item.query} />
    </div>
  );
  const icon = iconName(item);
  return (
    <div
      id={id}
      role="option"
      aria-selected={chosen}
      className="jp-row"
      data-key={item.key}
      title={[item.title, item.detail].filter(Boolean).join('\n')}
      onClick={(event) => onOpen(item, event.ctrlKey || event.metaKey)}
    >
      <span className={`jp-icon is-${icon}`} role="img" aria-label={iconWord(item)}><Icon name={icon} /></span>
      <span className="jp-text">
        <span className="jp-title">
          {titleParts(item.title, item.marks).map((part, i) => (part.hit ? <b key={i}>{part.text}</b> : <span key={i}>{part.text}</span>))}
        </span>
        {item.detail && <span className="jp-detail">{item.detail}</span>}
        <span className="jp-right">{item.keys || item.when}</span>
      </span>
    </div>
  );
}

// The box itself, without the dimmed app behind it (the bench draws it alone).
export function JumpPanel({ concealed, sessions, files, commands, recent, filesError, initialQuery = '', onOpen, onClose }) {
  const id = useId();
  const [query, setQuery] = useState(initialQuery);
  const [messages, setMessages] = useState(false);
  const only = !concealed && messages;
  const [pick, setPick] = useState({ query: null, key: null });
  const held = useRef(null);
  const input = useRef(null);
  const list = useRef(null);
  const before = useRef(null);
  const opening = useRef(null);
  const enter = useRef(null);
  const [failed, fail] = useState(false);
  const pointer = useRef(null);
  const byKeys = useRef(false);

  const index = useMemo(() => {
    const sources = concealed ? { sessions: [], files: [], commands: sharing.actions } : { sessions, files, commands };
    held.current = indexJump(sources, held.current);
    return held.current;
  }, [sessions, files, commands, concealed]);
  const local = useMemo(() => {
    if (only) return { scope: 'all', groups: [], flat: [] };
    const results = jumpResults(query, { index, recent, now: Date.now() });
    return concealed ? results : model.withTask(query, results, index);
  }, [query, index, recent, concealed, only]);
  const term = concealed ? '' : hits.request(query, local.scope, only);
  const page = useMessageSearch(term, readMessages, sessions);
  const view = useMemo(() => hits.merge(local, page.rows, page.query || term, only, page.pending),
    [local, term, page.rows, page.query, page.pending, only]);
  const toggle = () => {
    opening.current = null;
    fail(false);
    enter.current = null;
    setMessages(!only);
    input.current.focus({ preventScroll: true });
  };
  // The first row is chosen, and stays chosen while lists arrive under it.
  const chosen = keepChoice(view.flat, pick.query === query ? pick.key : null);
  if (pick.query !== query || pick.key !== chosen) setPick({ query, key: chosen });
  const chosenAt = view.flat.findIndex((item) => item.key === chosen);

  useLayoutEffect(() => {
    before.current ||= rememberFocus();
    // Blur first: the composer takes focus back from whatever takes it from it
    // unless it saw the shortcut, and the app's Ctrl+K handler stops the event.
    before.current.element?.blur?.();
    input.current.focus({ preventScroll: true });
    const box = input.current.closest('.jp-panel');
    return () => {
      // Not when something opened from here has already taken the focus.
      if (box.contains(document.activeElement) || document.activeElement === document.body) giveFocusBack(before.current);
    };
  }, []);

  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [query, only]);
  useLayoutEffect(() => {
    if (!byKeys.current || !list.current) return;
    byKeys.current = false;
    if (chosenAt === 0) list.current.scrollTop = 0;
    else list.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [chosen, chosenAt]);

  const open = async (item, beside) => {
    const ticket = {};
    opening.current = ticket;
    if (item.kind === 'message') {
      const session = await window.harbor.orchestration.getSession(item.id).catch(() => null);
      if (!input.current || ticket !== opening.current || input.current.value !== query) return;
      if (!session) { fail(true); return; }
      item = { ...item, session };
    }
    onOpen?.(item, openOptions(item, beside));
    onClose?.();
  };

  // An Enter before the first matching response is for this query
  // alone. Old previews cannot be opened, even with a double click.
  useLayoutEffect(() => {
    if (!enter.current || page.pending || page.merging || page.preparing) return;
    const termAtPress = enter.current;
    enter.current = null;
    const first = view.flat.find(row => row.kind === 'message');
    if (first && termAtPress === term) open(first, false);
  }, [term, page.pending, page.merging, page.preparing, view]);

  const onKeyDown = (event) => {
    const action = keyAction(event.nativeEvent);
    if (!action) return;
    if (action.type === 'open' && event.target.tagName === 'BUTTON') return;
    event.preventDefault();
    event.stopPropagation();
    if (action.type === 'stay' && event.key === 'Tab') {
      const buttons = [...event.currentTarget.querySelectorAll('input, button:not(:disabled)')];
      buttons[(buttons.indexOf(event.target) + buttons.length + (event.shiftKey ? -1 : 1)) % buttons.length]?.focus();
    } else if (action.type === 'move') {
      enter.current = null;
      byKeys.current = true;
      setPick({ query, key: moveChoice(view.flat, chosen, action.delta) });
    } else if (action.type === 'open') {
      if (event.repeat) return;
      if (chosenAt >= 0) open(view.flat[chosenAt], action.beside);
      else if ((page.pending || page.merging || page.preparing) && term) enter.current = term;
    } else if (action.type === 'close') onClose?.();
  };

  const onMouseMove = (event) => {
    const next = { x: event.screenX, y: event.screenY };
    const moved = pointerMoved(pointer.current, next);
    pointer.current = next;
    const key = moved ? event.target.closest('[data-key]')?.dataset.key : null;
    if (key && key !== chosen) setPick({ query, key });
  };

  const status = messageStatus(page);
  const prompt = concealed ? 'Search sharing controls' : only ? 'Search all messages' : WORDS.placeholder;
  const empty = view.flat.length || status || page.next ? null : concealed
    ? { title: 'No matching controls', body: 'Use F8 to show all windows before searching conversations and files.' }
    : only ? { title: term ? 'No matching messages' : 'Search all conversations', body: hits.hint(term) }
      : emptyWords({ query, scope: view.scope, files, filesError });
  const note = only || concealed ? '' : filesNote({ files, filesError, query });
  let row = 0;

  return (
    <div
      className="jp-panel"
      role="dialog"
      aria-modal="true"
      aria-label={WORDS.dialog}
      data-copy="skip"
      onKeyDown={onKeyDown}
      // A click anywhere in the box leaves the cursor in the field.
      onMouseDown={(event) => { if (event.target !== input.current) event.preventDefault(); }}
    >
      <div className="jp-field">
        <Icon name="search" />
        <input
          ref={input}
          className="jp-input"
          type="text"
          role="combobox"
          aria-label={prompt}
          aria-expanded="true"
          aria-controls={`${id}list`}
          aria-autocomplete="list"
          aria-activedescendant={chosenAt >= 0 ? `${id}${chosenAt}` : undefined}
          placeholder={prompt}
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(event) => { opening.current = null; enter.current = null; fail(false); setQuery(event.target.value); }}
        />
        {!concealed && <button type="button" className="jp-filter" aria-pressed={only} onClick={toggle}>
          Messages{only && <svg viewBox="0 0 16 16" className="jp-svg" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>}
        </button>}
      </div>
      <div className="jp-list" id={`${id}list`} role="listbox" aria-label={WORDS.dialog} ref={list} onMouseMove={onMouseMove}>
        {view.groups.map((group) => (
          <div className="jp-group" role="group" aria-labelledby={`${id}${group.key}`} key={group.key}>
            <div className="jp-head" id={`${id}${group.key}`}>
              <span>{group.label}</span>
              {!only && !page.pending && group.key === 'messages' && (page.rows.length > group.items.length || page.next)
                ? <button type="button" className="jp-more" onClick={toggle}>All messages ({page.rows.length.toLocaleString()}{page.next ? '+' : ''})</button> : null}
              {group.note ? <span className="jp-count">{group.note}</span> : null}
            </div>
            {group.items.map((item) => {
              const at = row;
              if (!item.pending) row += 1;
              return <Row key={item.key} id={item.pending ? undefined : `${id}${at}`} item={item} chosen={item.key === chosen} onOpen={open} />;
            })}
          </div>
        ))}
        {page.next && (only || !page.rows.length) && !page.failed &&
          <button type="button" className="jp-more jp-next" disabled={page.loading} onClick={page.more}>More messages</button>}
      </div>
      {failed && <p className="jp-note" role="alert">That conversation could not be opened. Search again for the latest results.</p>}
      {status && <p className="jp-note" role="status">{status} {!page.loading &&
        <button type="button" className="jp-more" onClick={page.retry}>{page.failed ? 'Try again' : 'Refresh'}</button>}</p>}
      {empty ? (
        <div className="jp-empty" role="status">
          <p className="jp-empty-title">{empty.title}</p>
          {empty.body ? <p className="jp-empty-body">{empty.body}</p> : null}
        </div>
      ) : null}
      {note ? <p className="jp-note" role="status">{note}</p> : null}
      <p className="jp-foot">{concealed ? 'Only sharing controls are available while contents are hidden.'
        : !view.flat.length ? 'Esc closes search.'
          : only || (view.groups.length === 1 && view.groups[0].key === 'messages') ? 'Enter opens the conversation at the matching message.' : WORDS.footer}</p>
    </div>
  );
}

// Over the whole app. The caller mounts it to open it and unmounts it on close.
export function Jump(props) {
  return createPortal(
    <div className={props.concealed ? 'jp-layer share-search' : 'jp-layer'} onMouseDown={(event) => { if (event.target === event.currentTarget) { event.preventDefault(); props.onClose?.(); } }}>
      <JumpPanel {...props} />
    </div>,
    document.body,
  );
}
