import React, { useEffect, useReducer, useRef, useState } from 'react';
import plans from './plan-review.cjs';
import { Markdown } from './md.jsx';
import './plan-card.css';

// Remarks outlive the window they were typed in: a closed and reopened window still has them.
const kept = new Map();
// So does an answer on its way, and why one did not go: the card can be drawn anew in between, and until 2027-01-01 that dropped
// the approval without a word. Whether the plan still waits is looked at where it is sent, under the window's lock.
const answers = new Map(); // place -> { busy, error }
const cards = new Set(); // the cards on screen, by what draws them again
const say = (place, state) => { if (state) answers.set(place, state); else answers.delete(place); for (const draw of cards) draw(); };

// A PLAN THAT WAITS FOR A GO-AHEAD (Gemini), at the end of its conversation: it scrolls with it and takes no room from the
// window. Each step takes a remark; with one written the button sends the remarks, and the agent changes the plan and asks
// again. Used by the desktop and the phone: `load`, `send`, and `cycle` are each side's own calls.
export function PlanCard({ sessionId, stepId, load, send, cycle = null, who = 'Gemini' }) {
  const place = `${sessionId}:${stepId}`;
  const [text, setText] = useState(null);
  const [cut, setCut] = useState(0);
  const [notes, setNotes] = useState(() => kept.get(place) || {});
  const [open, setOpen] = useState(null);
  const [, draw] = useReducer((n) => n + 1, 0);
  useEffect(() => { cards.add(draw); return () => { cards.delete(draw); }; }, []);
  const { busy = false, error = null } = answers.get(place) || {};
  const calls = useRef({});
  calls.current = { load, send, cycle };
  useEffect(() => {
    let live = true;
    calls.current.load(stepId).then((data) => {
      if (live) { setText(data?.asked?.label === 'Plan' ? data.asked.text : ''); setCut(data?.asked?.cut || 0); }
    }).catch(() => { if (live) setText(''); });
    return () => { live = false; };
  }, [stepId]);
  if (!text) return null;
  const plan = plans.planSteps(text);
  const count = plans.noteCount(notes);
  const write = (n, words) => setNotes((old) => { const next = { ...old, [n]: words }; kept.set(place, next); return next; });
  // Why an answer to what stands here would be for another plan, or null.
  const changed = async () => {
    const now = await calls.current.load(stepId);
    if (!now?.ok || !now.waits) return 'This plan was answered or replaced meanwhile, so nothing was sent';
    if (now.asked.text === text && (now.asked.cut || 0) === cut) return null;
    setText(now.asked.text);
    setCut(now.asked.cut || 0);
    return 'The plan changed since you read it, so nothing was sent. This is how it reads now';
  };
  const answer = async (work) => {
    say(place, { busy: true });
    const result = await Promise.resolve().then(work).catch((failure) => ({ ok: false, reason: String(failure?.message || failure) }));
    if (result?.ok !== false) kept.delete(place);
    say(place, result?.ok === false ? { error: result.reason || 'That was not sent' } : null);
  };
  return (
    <section className="plan-review" aria-label={`${who}'s plan`} data-anchor="plan">
      <div className="plan-review-head">{plan.title || `${who}'s plan`}</div>
      {plan.before ? <div className="plan-review-part"><Markdown text={plan.before} /></div> : null}
      {plan.steps.map((step) => (
        <div key={step.n} className="plan-review-part">
          {step.title ? <div className="plan-review-step">{plan.steps.length > 1 ? <span>{step.n}.</span> : null}<div><Markdown text={step.title} /></div></div> : null}
          {step.detail ? <Markdown text={step.detail} /> : null}
          {open === step.n || notes[step.n]?.trim() ? (
            <textarea rows={2} value={notes[step.n] || ''} disabled={busy} autoFocus={open === step.n} placeholder="What should change here?"
              aria-label={`Remark on step ${step.n}`} onChange={(event) => write(step.n, event.target.value)}
              onBlur={() => setOpen((now) => (now === step.n ? null : now))} />
          ) : <button type="button" className="plan-review-note" disabled={busy} onClick={() => setOpen(step.n)}>Add a remark</button>}
        </div>
      ))}
      {plan.after ? <div className="plan-review-part"><Markdown text={plan.after} /></div> : null}
      {error ? <div className="plan-review-error" role="alert">{error}</div> : null}
      <div className="plan-review-foot">
        {cut ? <div className="plan-review-cut">{cut.toLocaleString('en-US')} more characters of this plan are not shown here. Read and answer it in the &gt;_ terminal.</div> : count ? (
          <>
            <button type="button" className="plan-review-go" disabled={busy} onClick={() => answer(async () => { const why = await changed(); return why ? { ok: false, reason: why } : calls.current.send(plans.notesMessage(plan, notes)); })}>{busy ? 'Sending…' : count === 1 ? 'Send the remark' : `Send ${count} remarks`}</button>
            <button type="button" className="plan-review-also" disabled={busy} onClick={() => { kept.delete(place); setNotes({}); setOpen(null); }}>Clear</button>
          </>
        ) : (
          <>
            <button type="button" className="plan-review-go" disabled={busy} onClick={() => answer(() => plans.approvePlan({ ...calls.current, stepId, changed }))}>{busy ? 'Sending…' : 'Approve'}</button>
            {cycle ? <button type="button" className="plan-review-also" disabled={busy} title={`${who} then writes files without asking about each one`}
              onClick={() => answer(() => plans.approvePlan({ ...calls.current, stepId, changed, accept: true }))}>Approve and accept edits</button> : null}
          </>
        )}
      </div>
    </section>
  );
}
