import { runStateCue } from '../../../src/shared/session-run-state.cjs';
import { quietSince, railStatus } from '../../../src/renderer/sidebar/rail-status.cjs';
import { pulse } from '../../../src/renderer/pulse.js';
import React from 'react';
import { ProjectIcon } from './ProjectIcon.jsx';
import { formatRelative } from './format.js';
import { prettyModelId } from '../shell/model-label.js';

export function SessionRow({
  row, selected, onSelect, iconUrl, showProject = false,
}) {
  const { session } = row;
  const cue = runStateCue(session);
  const needsAnswer = cue?.kind === 'blocked';
  const working = cue?.kind === 'running';
  const title = session.childTitle || session.title;
  // What was looked at is known to the computer alone, so here an hour of quiet is enough for grey.
  const light = railStatus({ runState: cue, dormant: session.dormant, sinceMs: quietSince(session) });

  return (
    <button
      type="button"
      className={[
        'session-row',
        selected ? 'selected' : '',
        needsAnswer ? 'needs-answer' : '',
        row.pinned ? 'pinned' : '',
      ].filter(Boolean).join(' ')}
      onClick={() => onSelect(session)}
    >
      <ProjectIcon label={row.project?.label || session.project} url={iconUrl} />
      <span ref={light.kind === 'running' ? pulse : undefined} className={`session-dot ${light.kind}`} aria-hidden="true" />
      {/* ONE encoding of state per row. This said it three times at once: the
          dot, the word "Idle" under the title, and an "Idle" pill on the
          right, so the loudest thing on a row was the least useful fact about
          it. The dot carries the state, the pill carries only a state worth
          acting on, and the meta line is left for the time. */}
      <span className="session-body">
        <span className="session-title">{title}</span>
        <span className="session-meta">
          {showProject ? (
            <span className="session-project">{row.project?.label || session.project}</span>
          ) : session.subproject ? (
            <span className="session-project">{session.subproject}</span>
          ) : null}
          <span className="session-time">{formatRelative(session.lastActiveMs)}</span>
          {/* Live rows only (2026-10-11): how full the context is, from the
              server's statusline-tee stamp (never a guess), and the model. */}
          {session.isLive && typeof session.contextPct === 'number' ? (
            <span className={`session-ctx${session.contextPct >= 90 ? ' warn' : ''}`}>{session.contextPct}% context</span>
          ) : null}
          {session.isLive && session.model && session.model !== 'default' ? (
            <span className="session-model">{prettyModelId(session.model) || session.model}</span>
          ) : null}
        </span>
      </span>
      {needsAnswer ? <span className="session-badge answer">Answer</span> : null}
      {cue?.kind === "background" ? <span className="session-badge background">{cue.label}</span> : null}
      {working ? <span className="session-badge working">Working</span> : null}
    </button>
  );
}
