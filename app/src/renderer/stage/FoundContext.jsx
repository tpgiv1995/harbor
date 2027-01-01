import React from 'react';
import replyTools from './reply-tools.cjs';

function Step({ hit, next, move, busy }) {
  const action = next ? 'Next message' : 'Previous message';
  return <button type="button" aria-label={action} title={action}
    disabled={busy || !hit} onClick={() => move(hit)}>
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={next ? 'M4 6l4 4 4-4' : 'M4 10l4-4 4 4'} /></svg>
  </button>;
}

export function FoundContext({ archive, loaded, away, working, needsAnswer, rows, latest, problem, retry, move, busy }) {
  const page = archive || (away && loaded);
  const count = page?.latest != null ? replyTools.newMessages(rows, page.latest) : 0;
  const activity = needsAnswer ? 'Needs your answer' : count ? count.toLocaleString() + ' new' : working ? 'Working' : '';
  return <>
    {page && <div className="found-context">
      {page.previous || page.next ? <>
        <Step hit={page.previous} move={move} busy={busy} />
        <Step hit={page.next} next move={move} busy={busy} />
      </> : null}
      <span className="found-label">Earlier<span> messages</span></span>
      {activity && <span role="status" className={needsAnswer ? 'found-activity needs-answer' : 'found-activity'}>
        {activity}
      </span>}
      <button type="button" className="archive-latest" onClick={latest}>Back to latest</button>
    </div>}
    {problem && <div className="found-error" role="alert">{problem}<button type="button" onClick={retry}>Try again</button></div>}
  </>;
}
