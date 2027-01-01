import React, {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
} from 'react';
import { loadSettings } from '../rpc/client.js';
import { useOptionalRpc } from '../rpc/rpc-context.jsx';
import { SessionRow } from '../rail/SessionRow.jsx';
import { ProjectIcon } from '../rail/ProjectIcon.jsx';
import { useSidebar } from '../rail/useSidebar.js';
import { useProjectIcons } from '../rail/useProjectIcons.js';
import {
  BROWSER_FILTER_OPTIONS,
  buildBrowserRows,
  filterMatches,
  loadBrowserPrefs,
  mergeRailModels,
  loadCollapsedProjects,
  saveBrowserPrefs,
  saveCollapsedProjects,
  splitBrowserRows,
} from './rows.js';
import hits from '../../../src/renderer/jump/message-hits.cjs';
import { MessageHit, messageStatus, useMessageSearch } from '../../../src/renderer/jump/MessageSearch.jsx';
import { revealMessage } from '../../../src/renderer/stage/use-found-message.js';
import './browser.css';

function MessageList({ query, fetchSlice, client, onPick, onClose, catalog }) {
  const read = useCallback((term, before) => fetchSlice({ scope: 'messages', query: term, before }), [fetchSlice]);
  const page = useMessageSearch(query, read, catalog);
  const [failed, fail] = useState(false);
  const request = useRef(null);
  const list = useRef(null);
  const status = messageStatus(page);
  useLayoutEffect(() => {
    fail(false);
    list.current.scrollTop = 0;
    return () => { request.current = null; };
  }, [query]);
  const choose = async hit => {
    const ticket = {};
    request.current = ticket;
    const session = await client.call('orchestration:get-session', { id: hit.sessionId }).catch(() => null);
    if (request.current !== ticket) return;
    if (!session) { fail(true); return; }
    onPick(session);
    revealMessage(hit, query);
    onClose();
  };
  return <div ref={list} className="session-browser-list browser-messages" aria-busy={page.loading || undefined}>
    {failed && <p className="browser-note" role="alert">That conversation could not be opened. Search again for the latest results.</p>}
    {status && <p role="status" className="browser-note">{status}
      {!page.loading && <button type="button" className="browser-refresh" onClick={page.retry}>{page.failed ? 'Try again' : 'Refresh'}</button>}</p>}
    {!query ? <div className="message-prompt"><strong>Search all conversations</strong>
      <p>Find what you or an agent wrote. Use quotes to match an exact phrase.</p></div>
      : !page.rows.length && !status && !page.next ? <p className="browser-note" role="status">No matching messages. {hits.hint(query)}</p> : null}
    {page.rows.map(hit =>
      <button key={hit.id} type="button" className="browser-message" disabled={page.pending} onClick={() => choose(hit)}>
        <MessageHit hit={hit} query={page.query || query} />
      </button>)}
    {!page.failed && page.next ? <button type="button" className="browser-more" onClick={page.more} disabled={page.loading}>More messages</button> : null}
  </div>;
}

function Chevron({ collapsed }) {
  return (
    <svg className="project-chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d={collapsed ? 'M6 4.5 10 8l-4 3.5' : 'M4.5 6 8 10l3.5-4'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SessionBrowser({
  open,
  model: modelProp,
  rows: _rows,
  activeSessionId,
  onPick,
  onClose,
  onNewSession,
  fetchSlice: fetchSliceProp,
  profiles = null,
  messagesFirst = false,
}) {
  // AppShell already owns a loaded sidebar model. This component used to open
  // a SECOND useSidebar subscription and fall back to the pre-built `rows`
  // prop whenever that second one was empty, which it is on the live app: the
  // prop is built by AppShell with no filter, grouping or collapse state, so
  // every control here computed its answer and then threw it away. Measured
  // against the live server: 31 rows before and after switching 48h -> All,
  // and 31 before and after collapsing a project. Prefer the model handed
  // down; keep the local subscription only as a fallback.
  const client = useOptionalRpc();
  const { model: ownModel, fetchSlice: ownFetchSlice } = useSidebar(modelProp && fetchSliceProp ? null : client);
  const liveModel = modelProp?.projects?.length ? modelProp : ownModel;
  const fetchSlice = fetchSliceProp || ownFetchSlice;
  const { serverUrl } = loadSettings();
  const { iconUrl } = useProjectIcons(client, serverUrl);

  const [query, setQuery] = useState('');
  const [messages, setMessages] = useState(messagesFirst);
  const search = useRef(null);
  const [prefs, setPrefs] = useState(loadBrowserPrefs);

  // The pushed list is the phone projection (live + 48 h, 2026-10-11). A wider
  // window or a search asks the server for that slice once; the push's rows
  // still win for anything both carry, because they hold the live status.
  const wantsWide = prefs.filter?.kind === 'all' || (prefs.filter?.kind === 'rolling' && Number(prefs.filter.days) > 2);
  const needle = query.trim();
  const searching = needle.length >= 2;
  const [slice, setSlice] = useState(null);
  useEffect(() => {
    if (messages || !open || !fetchSlice || (!wantsWide && !searching)) { setSlice(null); return undefined; }
    const request = searching
      ? { query: needle, days: 'all', limit: 300 }
      : { days: prefs.filter.kind === 'all' ? 'all' : Number(prefs.filter.days), limit: 1000 };
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchSlice(request).then((state) => {
        if (!cancelled && state?.model) setSlice({ model: state.model, truncated: Boolean(state.phone?.truncated), shown: state.phone?.shownRows || 0 });
      }).catch(() => {});
    }, searching ? 250 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open, messages, fetchSlice, wantsWide, searching, needle, prefs.filter]);
  const model = useMemo(() => (slice ? mergeRailModels(slice.model, liveModel) : liveModel), [slice, liveModel]);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [collapsedProjects, setCollapsedProjects] = useState(loadCollapsedProjects);
  const [expandedOlder, setExpandedOlder] = useState(() => new Set());

  useEffect(() => {
    if (!open) setControlsOpen(false);
  }, [open]);

  const updatePrefs = useCallback((partial) => {
    setPrefs((previous) => {
      const next = { ...previous, ...partial };
      saveBrowserPrefs(next);
      return next;
    });
  }, []);

  const toggleCollapse = useCallback((label) => {
    setCollapsedProjects((previous) => {
      const next = new Set(previous);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      saveCollapsedProjects(next);
      return next;
    });
  }, []);

  const displayRows = useMemo(
    () => {
      // Only fall back to the unfiltered prop when there is genuinely no model
      // at all, never when the user has actually chosen a filter or collapsed
      // something: falling back there is what made the controls inert.
      if (messages) return [];
      const source = (model?.projects?.length ? model : null);
      if (!source) return _rows?.length ? _rows : [];
      return buildBrowserRows(source, {
        iconUrl,
        filter: prefs.filter,
        grouping: prefs.grouping,
        query,
        collapsedProjects,
        expandedOlder,
      });
    },
    [messages, model, _rows, iconUrl, prefs, query, collapsedProjects, expandedOlder],
  );

  const { pinned, list } = useMemo(
    () => splitBrowserRows(displayRows),
    [displayRows],
  );

  const hasSessions = displayRows.some((row) => row.kind === 'session');
  const showProject = prefs.grouping === 'date';
  const activeFilterLabel = BROWSER_FILTER_OPTIONS.find(
    (option) => filterMatches(option.filter, prefs.filter),
  )?.label || '48h';

  if (!open) return null;

  return (
    <div className="session-browser" role="dialog" aria-modal="true" aria-label="Sessions">
      <div className="session-browser-top">
        <header className="session-browser-head">
          <button type="button" className="session-browser-close" onClick={onClose} aria-label="Back">
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="browser-scope" role="group" aria-label="Search in">
            <button type="button" aria-pressed={!messages} onClick={() => setMessages(false)}>Sessions</button>
            <button type="button" aria-pressed={messages} onClick={() => { setMessages(true); search.current?.focus(); }}>Messages</button>
          </div>
          {onNewSession ? (
            <button type="button" className="session-browser-add" onClick={onNewSession} aria-label="New session">
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M8 3.4v9.2M3.4 8h9.2" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
              </svg>
            </button>
          ) : null}
        </header>

        <div className="session-browser-toolbar">
          <div className="session-browser-search">
            <svg className="sb-search-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <circle cx="7" cy="7" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="m10.2 10.2 3 3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input
              autoComplete="off"
              type="search"
              ref={search}
              autoFocus={messagesFirst}
              placeholder={messages ? 'Search all messages' : 'Search sessions'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label={messages ? 'Search messages' : 'Search sessions'}
            />
            {messages && query && <button type="button" className="browser-clear" aria-label="Clear search"
              onMouseDown={event => event.preventDefault()} onClick={() => { setQuery(''); search.current?.focus(); }}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>}
          </div>
          {!messages && <button
            type="button"
            className={`browser-filter-toggle${controlsOpen ? ' open' : ''}`}
            aria-expanded={controlsOpen}
            aria-controls="browser-filter-panel"
            onClick={() => setControlsOpen((value) => !value)}
          >
            <span className="browser-filter-label">{activeFilterLabel}</span>
            <span className="browser-filter-sep">·</span>
            <span className="browser-filter-group">{prefs.grouping === 'date' ? 'Date' : 'Project'}</span>
          </button>}
        </div>

        {!messages && controlsOpen ? (
          <div id="browser-filter-panel" className="browser-filter-panel" role="region" aria-label="Filter and group sessions">
            <div className="browser-filter-chips" role="group" aria-label="Time window">
              {BROWSER_FILTER_OPTIONS.map((option) => (
                <button
                  key={option.label}
                  type="button"
                  className={`browser-filter-chip${filterMatches(option.filter, prefs.filter) ? ' active' : ''}`}
                  data-filter={option.label.toLowerCase()}
                  aria-pressed={filterMatches(option.filter, prefs.filter)}
                  onClick={() => updatePrefs({ filter: option.filter })}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <div className="browser-grouping-toggle" role="group" aria-label="Group sessions by">
              {['project', 'date'].map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={prefs.grouping === mode ? 'active' : ''}
                  data-grouping={mode}
                  aria-pressed={prefs.grouping === mode}
                  onClick={() => updatePrefs({ grouping: mode })}
                >
                  {mode === 'project' ? 'Project' : 'Date'}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <div className="session-browser-body">
        {messages ? <MessageList query={needle} catalog={liveModel} client={client} fetchSlice={fetchSlice} onPick={onPick} onClose={onClose} /> : <>
        {pinned.length > 0 ? (
          <div className="session-browser-pinned" aria-label="Needs your answer">
            {pinned.map((row) => {
              if (row.kind === 'answer-section') {
                return (
                  <div key={row.key} className="answer-section-header">
                    <span className="answer-section-label">Needs your answer</span>
                    <span className="answer-section-count">{row.count}</span>
                  </div>
                );
              }
              return (
                <SessionRow
                  key={row.key}
                  row={row}
                  selected={row.session.id === activeSessionId}
                  iconUrl={row.iconUrl}
                  showProject={showProject}
                  profiles={profiles}
                  onSelect={(session) => {
                    onPick(session);
                    onClose();
                  }}
                />
              );
            })}
          </div>
        ) : null}

        <div className="session-browser-list">
          {!hasSessions ? (
            <div className="empty-state">
              <p>{(wantsWide || searching) && !slice ? 'Loading…' : 'No sessions match.'}</p>
            </div>
          ) : null}
          {slice?.truncated ? (
            <p className="browser-note">Showing the {slice.shown.toLocaleString('en-US')} most recent{searching ? ' matches' : ''}. Search to reach older sessions.</p>
          ) : null}
          {list.map((row) => {
            if (row.kind === 'project') {
              const count = row.project.sessionCount ?? row.project.sessions?.length ?? 0;
              return (
                <button
                  key={row.key}
                  type="button"
                  className={`project-header${row.collapsed ? ' collapsed' : ''}`}
                  aria-expanded={!row.collapsed}
                  onClick={() => toggleCollapse(row.project.label)}
                >
                  <Chevron collapsed={row.collapsed} />
                  <ProjectIcon label={row.project.label} url={row.iconUrl} />
                  <span className="project-label">{row.project.label}</span>
                  <span className="project-count">{count}</span>
                  {row.project.hasLive ? <span className="project-live">live</span> : null}
                </button>
              );
            }
            if (row.kind === 'older') {
              return (
                <button
                  key={row.key}
                  type="button"
                  className="older-row"
                  onClick={() => setExpandedOlder((prev) => new Set([...prev, row.project.label]))}
                >
                  {row.hiddenCount} older sessions
                </button>
              );
            }
            return (
              <SessionRow
                key={row.key}
                row={row}
                selected={row.session.id === activeSessionId}
                iconUrl={row.iconUrl}
                showProject={showProject}
                profiles={profiles}
                onSelect={(session) => {
                  onPick(session);
                  onClose();
                }}
              />
            );
          })}
        </div>
        </>}
      </div>
    </div>
  );
}
