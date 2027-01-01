import React, { createContext, memo, useCallback, useContext, useEffect, useState } from 'react';
import { useRun } from './use-run.js';
import stepRows from './step-rows.cjs';
import turnMeta from './turn-meta.cjs';
import { OutputBlock as StepText, Markdown } from './md.jsx';
import { safeExternalUrl } from '../../shared/elicitation.cjs';
import './step-rows.css';

const { stepLead, stepState, stepIdOf, stepTally, isThought, stepsOf, runLine, runCount, whyNot } = stepRows;
const { subagentLabel } = turnMeta;

// The steps an agent takes, as rows that open: one sentence that says what
// happened, and behind it the whole command and what came back. Loaded on demand.
//
// The value is { load(stepId) } where the session's file keeps each step
// (Claude, Codex, and Gemini) and null where it does not, which leaves the rows as plain text.
export const StepSource = createContext(null);

// Keep the existing status mark beside the verb.
const StepMark = ({ state }) => <span className={'conv-act-k ' + state} aria-hidden="true" />;
export const Caret = () => <svg className="conv-act-caret" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>;

// Read when it opens, and again when the step finishes while it is open.
export function StepDetail({ stepId, status }) {
  const source = useContext(StepSource);
  const [step, setStep] = useState(null);
  useEffect(() => {
    let live = true;
    Promise.resolve(source?.load(stepId)).catch(() => null).then((result) => { if (live) setStep(result || { ok: false }); });
    return () => { live = false; };
  }, [source, stepId, status]);
  if (!step) return <div className="conv-step"><p className="conv-step-note">Reading this step…</p></div>;
  if (!step.ok) return <div className="conv-step"><p className="conv-step-note">{whyNot(step.reason)}</p></div>;
  const { asked, answer } = step;
  const link = asked?.url && safeExternalUrl(asked.url);
  return (
    <div className="conv-step">
      {asked?.text ? <StepText label={asked.label} text={asked.text} cut={asked.cut} /> : null}
      {link ? <a className="conv-step-link" href={asked.url} target="_blank" rel="noopener noreferrer">Open this page</a> : null}
      {answer?.text ? <StepText label={answer.refused ? 'Why it did not run' : answer.label || 'Output'} text={answer.text} cut={answer.cut} failed={answer.failed && !answer.refused} /> : null}
      {answer?.pictures ? <p className="conv-step-note">{answer.pictures === 1 ? 'Its picture is in the conversation.' : `Its ${answer.pictures} pictures are in the conversation.`}</p> : null}
      {answer && !answer.text && !answer.pictures ? <p className="conv-step-note">No output.</p> : null}
      {!answer ? <p className="conv-step-note">{status === 'run' ? 'Still running. Its output shows here when it is done.' : 'No output was saved for this step.'}</p> : null}
    </div>
  );
}

// A row stays a row of text: words in it can still be selected and copied, so a
// drag that selected some does not also open it.
const selectedWithin = (node) => {
  const selection = globalThis.getSelection?.();
  return Boolean(selection && !selection.isCollapsed && node.contains(selection.anchorNode));
};

export const StepRow = memo(function StepRow({ block, anchor, open = false, onToggle }) {
  const source = useContext(StepSource);
  const stepId = stepIdOf(block);
  const canOpen = Boolean(onToggle && (block.images?.length || (source?.load && stepId && block.status !== 'inherited')));
  const sub = subagentLabel(block.sub);
  const toggle = (event) => onToggle(`step:${block.key}`, event.currentTarget);
  const control = canOpen ? {
    role: 'button',
    tabIndex: 0,
    'aria-expanded': open,
    onClick: (event) => { if (!selectedWithin(event.currentTarget)) toggle(event); },
    onKeyDown: (event) => {
      if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      toggle(event);
    },
  } : {};
  const tool = stepRows.toolName(block);
  const lead = !tool && (block.said || block.chip) ? stepLead(block) : stepRows.runLine([block]);
  return (
    <div className={`conv-act status-${block.status}${open ? ' open' : ''}`} data-anchor={anchor}>
      <div className={`conv-act-row${canOpen ? ' can-open' : ''}`} {...control}>
        {stepState(block) === 'ok' ? null : <StepMark state={stepState(block)} />}
        <span className="conv-act-main">
          <span className={block.said ? 'conv-act-said' : 'conv-act-verb'} title={tool || (block.said ? lead : undefined)}>{lead}</span>
          {!tool && block.chip ? <span className="conv-act-chip" title={block.chipTitle || undefined}>{block.chip}</span> : null}
        </span>
        {block.pill ? <span className={`conv-act-pill tone-${block.pill.tone}`}>{block.pill.text}</span>
          : block.cv ? <span className="conv-act-cv">{block.cv}</span> : null}
        {block.images?.length > 0 && <span className="conv-act-pill">Picture</span>}
        {canOpen ? <Caret /> : null}
      </div>
      {/* A sub-agent's own progress, read from its transcript (the terminal
          draws its tool calls under the Agent row; the window had one static
          row for the whole run). */}
      {sub ? <div className={`conv-act-sub${block.sub.running ? ' run' : ''}`} title={sub}>{sub}</div> : null}
      {block.diff ? (
        <div className="conv-act-code">
          {block.diff.map((line, i) => <div key={i} className={`diff-${line.t}`} title={line.s}>{line.s}</div>)}
        </div>
      ) : null}
      {open && block.images?.length > 0 && source?.pictures(block.images)}
      {open && canOpen && source?.load && stepId ? <StepDetail stepId={stepId} status={block.status} /> : null}
    </div>
  );
});

export const StepGroup = memo(function StepGroup({ groupKey, blocks, opened, onToggle }) {
  const expanded = opened.has(groupKey);
  const source = useContext(StepSource);
  const fold = blocks[0]?.kind === 'run' ? blocks[0] : null;
  const detail = useRun(fold, expanded, source?.run);
  const steps = stepsOf(blocks);
  const count = fold?.count ?? steps.length;
  const summary = fold?.summary || runLine(blocks);
  const { failed, skipped } = fold || stepTally(steps);
  const label = fold ? summary : runCount(blocks);
  const isOpen = (block) => opened.has(`step:${block.key}`);
  // A folded run still shows the sub-agents that are working and any step
  // someone opened: neither may vanish because the next step arrived.
  const shown = expanded ? (fold ? detail || [] : blocks) : steps.filter((block) => block.sub?.running || isOpen(block));
  return (
    <div className={`conv-act-group${expanded ? ' expanded' : ''}${count ? '' : ' thought'}`} data-anchor={groupKey} data-group-key={groupKey} data-expanded={expanded ? 'true' : 'false'}>
      <button type="button" className="conv-act-group-toggle" aria-expanded={expanded} title={[summary, !fold && label, fold?.tools || stepRows.toolTip(steps)].filter(Boolean).join('\n')} onClick={(event) => onToggle(groupKey, event.currentTarget)}>
        {/* The summary ellipsizes in a narrow window; the title carries it whole, with the count. */}
        {fold?.running || steps.some((step) => step.status === 'run') ? <StepMark state="run" /> : null}
        <span className="conv-act-group-summary">{summary}</span>
        {failed ? <span className="conv-act-tally err">{`${failed} failed`}</span> : null}
        {skipped ? <span className="conv-act-tally">{`${skipped} not run`}</span> : null}
        <Caret />
      </button>
      {expanded && fold && !detail && <div className="conv-thought">{stepRows.runStatus(detail)}</div>}
      {shown.length ? (
        <div className="conv-act-group-items">
          {shown.map((block) => (isThought(block)
            ? <div key={block.key} className="conv-thought" data-anchor={block.key}><Markdown text={block.text} /></div>
            : <StepRow key={block.key} block={block} open={isOpen(block)} onToggle={onToggle} />))}
        </div>
      ) : null}
    </div>
  );
}, stepRows.sameGroup);

// Which groups and steps are open in one window. A key whose row has left the
// bounded conversation is dropped, or the set would only ever grow (2026-09-06).
export function useOpenRows(blocks, { hold, release } = {}) {
  const [opened, setOpened] = useState(() => new Set());
  const toggle = useCallback((key, element) => {
    setOpened((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
    if (element?.getAttribute('aria-expanded') === 'true') release?.(key);
    else hold?.(key, element);
  }, [hold, release]);
  useEffect(() => {
    setOpened((prev) => {
      if (!prev.size) return prev;
      const live = new Set(blocks.map((block) => block.anchor || block.key));
      const kept = [...prev].filter((key) => {
        if (live.has(typeof key === 'string' && /^(step|run):/.test(key) ? keyOf(key, live) : key)) return true;
        const match = /^step:b(\d+)$/.exec(key);
        return match && blocks.some((block) => block.kind === 'run' &&
          prev.has(block.anchor || block.key) && Number(block.key.slice(1)) <= Number(match[1]) && Number(match[1]) <= block.through);
      });
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [blocks]);
  return { opened, toggle };
}

// Block keys are numbers in some parsers and strings in others.
function keyOf(rowKey, live) {
  const raw = rowKey.slice(rowKey.indexOf(':') + 1);
  return live.has(raw) ? raw : Number(raw);
}
