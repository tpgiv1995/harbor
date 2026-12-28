import React, { useEffect, useState } from 'react';
import plans from './plan-review.cjs';
import { Markdown } from './md.jsx';

export function PlanReview({ sessionId, stepId, onTerminal }) {
  const [text, set] = useState(null);
  useEffect(() => {
    let live = true;
    if (stepId) window.harbor.transcript.step({ sessionId, stepId }).then((data) => {
      if (live && data?.asked?.label === 'Plan') set(data.asked.text);
    }).catch(() => {});
    return () => { live = false; };
  }, [sessionId, stepId]);
  const plan = plans.planSteps(text);
  return <section className="plan-read" aria-label="Plan review">
    <strong>{plan.title || 'Exit plan mode?'}</strong>
    {plan.before && <Markdown text={plan.before} />}
    {plan.steps.map((step) => <div key={step.n}>
      {step.title && <Markdown text={step.n + '. ' + step.title} />}
      {step.detail && <Markdown text={step.detail} />}
    </div>)}
    {plan.after && <Markdown text={plan.after} />}
    <button type="button" onClick={onTerminal}>{plans.terminalHint}</button>
  </section>;
}
