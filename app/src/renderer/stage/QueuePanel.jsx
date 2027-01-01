import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { QueueList } from './QueueList.jsx';
import queueModel from './queue-model.cjs';
import sendNow from './send-now.cjs';
import { providerIdentity } from '../providers.js';

// What waits to be sent to one session, opened from the count in its window's header.
// It lies over the windows and moves nothing (2026-12-26). It holds the messages Harbor still has and the ones already in Claude's or Gemini's own queue (queue-model.cjs).
// Words that come back out of Claude's queue go into the draft, also when the last
// step of taking them back fails: they are in no other place by then.
export function WaitingPanel({
  at, onClose, scheduled = null,
  session, header, pane, blocks, sendState, drivable, draft, onDraftChange, appendSessionDraft, onRemove, onSendNow,
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const items = useMemo(() => queueModel.queueItems({ sendQueue: sendState?.queue, phase: sendState?.phase, blocks }), [sendState?.queue, sendState?.phase, blocks]);
  const api = window.harbor.session;
  const box = useRef(null);
  // Nothing left to show closes it; a refusal stays until it is read.
  const empty = !items.length && !scheduled && !problem && !busy;
  useEffect(() => { if (empty) onClose(); }, [empty, onClose]);
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape' || event.target.closest?.('.qd-field')) return; // Escape in the field leaves the field
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    const onDown = (event) => { if (!box.current?.contains(event.target) && !event.target.closest?.('.queue-chip')) onClose(); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('mousedown', onDown, true); };
  }, [onClose]);
  const run = async (call) => {
    setBusy(true);
    setProblem(null);
    let result;
    try { result = await call(); } catch (error) { result = { ok: false, reason: String(error?.message || error) }; }
    setBusy(false);
    if (result?.ok === false) setProblem(result.reason || 'That did not work. Try again.');
    else if (result?.reason) setProblem(result.reason);
    return result;
  };
  const handsBack = ['claude', 'gemini'].includes(session.provider || 'claude');
  const queued = sendState?.queue?.items?.find((item) => item.status === 'queued') || null;
  const sending = sendState?.queue?.items?.some((item) => item.status === 'sending');
  const now = onSendNow && sendNow.sendNowCount({ header, provider: session.provider, drivable, pending: sending, queuedItem: queued }) > 0;
  return createPortal(
    <div ref={box} className="qd-pop" role="dialog" aria-label="Waiting messages" style={{ left: Math.max(8, Math.min(at.left, window.innerWidth - 528)), top: Math.min(at.top, window.innerHeight - 180) }}>
    <QueueList
      items={items}
      agentName={providerIdentity(session.provider || 'claude').label}
      busy={busy}
      problem={problem}
      // The field shows its own refusal, so this one is not repeated under the list.
      onEdit={async (sendId, text) => {
        const result = await api.editSend({ sessionId: session.id, sendId, text });
        // The box keeps a sent message until it is delivered; the old words must not
        // stay there as if they were still to be sent.
        if (result?.ok && draft?.text && draft.text === result.was) onDraftChange({ text }, session.id, result.was);
        return result;
      }}
      onMove={(sendId, by) => run(() => api.moveSend({ sessionId: session.id, sendId, by }))}
      onRemove={(sendId) => run(() => onRemove(sendId))}
      onTakeBack={handsBack && drivable ? () => run(async () => {
        const result = await api.takeBack({ sessionId: session.id, paneId: pane.paneId, workspaceId: pane.workspaceId });
        const words = (result?.texts || []).filter(Boolean).join('\n\n');
        if (words) appendSessionDraft(session.id, words);
        if (result?.ok && (words || result.images?.length)) window.dispatchEvent(new CustomEvent('harbor-action',
          { detail: { text: 'Message back in draft', label: 'Open', id: session.id } }));
        if (result?.images?.length) onDraftChange({ attachments: [...(draft?.attachments || []), ...result.images.map((path) => ({ kind: 'image', path }))] }, session.id);
        return result;
      }) : null}
      onSendNow={now ? () => run(onSendNow) : null}
    />
    {scheduled}
    </div>,
    document.body,
  );
}
