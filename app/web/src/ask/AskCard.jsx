import React, { useEffect, useRef, useState } from 'react';
import './ask.css';
import { Arrow, Chevron } from '../marks.jsx';
import { CheckMark } from '../../../src/renderer/Marks.jsx';
import { CONNECTION } from '../rpc/client.js';
import { rawNote } from '../../../src/renderer/stage/ask-sheet.cjs';
import { ModelSwitchCard } from '../../../src/renderer/stage/ModelSwitchCard.jsx';
import { GeminiSetupCard } from '../../../src/renderer/stage/GeminiSetupCard.jsx';
import { ScrapedPermissionCard, PermissionFeedbackFailure } from '../../../src/renderer/stage/PermissionCard.jsx';

// The phone's answer card: renders whatever `session:menu-state` returns and
// sends actions back through `session:menu-answer`. Both RPC methods already
// exist server-side (main/session-send.js getMenu/answerMenu, unchanged for
// this batch) and own every parsing decision — parseMenu, normalizeAsk,
// mergeAsk, matchQuestionIndex. This component only renders the result and
// forwards clicks/taps as { type: 'select' | 'toggle' | 'submit' | 'text' |
// 'notes' | 'cancel' | 'key' | 'raw' } actions, exactly the shape the desktop
// TileMenuAsk card uses (src/renderer/stage/SessionTile.jsx).
//
// The authority split is preserved verbatim: the TRANSCRIPT supplies the
// question text and every option (full, unclipped); the PTY stays authority
// on whether the dialog is still up, which row is highlighted, and which
// keys the footer offers. Neither side is asked to do the other's job here.
const ARROWS = new Set(['up', 'down', 'left', 'right']);

export function AskCard({ client, pane, sessionId, provider = 'claude', blockedHint }) {
  const [menu, setMenu] = useState(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [notesFor, setNotesFor] = useState(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [answerError, setAnswerError] = useState(null);
  const [failedFeedback, setFailedFeedback] = useState(null);
  useEffect(() => { setFailedFeedback(null); }, [sessionId, pane?.paneId]);
  const busyRef = useRef(false);
  const blockedRef = useRef(false);
  blockedRef.current = Boolean(blockedHint);
  const paneId = pane?.paneId || null;
  const workspaceId = pane?.workspaceId || null;
  // The poll reads the CURRENT pane through a ref, so the effect never has to
  // depend on the object's identity to stay correct.
  const paneRef = useRef(pane);
  paneRef.current = pane;

  // KEYED ON PRIMITIVES, NEVER ON `pane` OR `blockedHint`.
  //
  // This effect's first act is an immediate `session:menu-state` RPC, so every
  // re-run is a network round trip. It used to list `pane` (an object its
  // parent rebuilt on every render) and `blockedHint` (already mirrored into
  // blockedRef above, so it was never read from the closure), which made the
  // poll restart on re-renders that changed nothing about which pane is being
  // watched. Measured on the real client: 40 identical visualViewport events
  // produced 40 RPCs. Pat's phone drove ~110/s, overflowed the server's
  // per-client queue and got closed 1013 every minute or two (2026-08-08).
  //
  // The parent memoizes `pane` now as well. Both fixes stay: this one is what
  // makes the poll independent of the parent's render discipline, so the next
  // component that rebuilds an object on the way in cannot rebuild the storm.
  useEffect(() => {
    if (!client || !paneId) { setMenu(null); return undefined; }
    let live = true;
    let timer = null;
    // Nothing is asked while the app is hidden or the link is down (2026-10-21
    // review: about 86 calls a minute ran behind a locked screen, and a call
    // that cannot be delivered cleared a question that was still waiting).
    // Coming back to the app reads at once.
    const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const tick = async () => {
      if (!live) return;
      clearTimeout(timer);
      const linked = !client.getState || client.getState() === CONNECTION.connected;
      if (!busyRef.current && !hidden() && linked) {
        try {
          const next = await client.call('session:menu-state', { pane: paneRef.current, sessionId, provider, blockedHint: blockedRef.current });
          if (live && !busyRef.current) setMenu(next && (next.kind === 'model-switch' || next.kind === 'gemini-setup' || next.options?.length || next.fallback) ? next : null);
        } catch (error) {
          if (live && !/not connected|connection dropped/.test(String(error?.message))) setMenu(null);
        }
      }
      if (live) timer = setTimeout(tick, provider === 'codex' ? 2000 : 700);
    };
    const onVisible = () => { if (!hidden()) tick(); };
    tick();
    document.addEventListener?.('visibilitychange', onVisible);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener?.('visibilitychange', onVisible);
    };
  }, [client, paneId, workspaceId, sessionId, provider]);

  const refresh = async () => {
    const next = await client.call('session:menu-state', { pane, sessionId, provider, blockedHint: blockedRef.current });
    setMenu(next && (next.kind === 'model-switch' || next.kind === 'gemini-setup' || next.options?.length || next.fallback) ? next : null);
  };

  // What did not land is said, the card it was typed on comes back, and the
  // words stay in their box: a draft is cleared only once it is confirmed.
  const failed = async (shown, reason) => {
    setAnswerError(reason);
    setMenu(shown);
    await refresh().catch(() => {});
  };

  // Words of one's own, with the choices that stood ticked beside them.
  const ownWords = (option) => ({ type: 'text', index: option.index, text: draft.trim(),
    ...(menu.multiSelect ? { indexes: menu.options.filter((item) => item.checked).map((item) => item.index) } : {}) });
  const answer = async (action) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    // A toggle only ticks a box: the question stays open, so re-read instead
    // of clearing. Everything else ends the question, where clearing
    // optimistically is what makes the card disappear the instant the answer
    // lands rather than one poll later.
    const keepsCardUp = action.type === 'toggle' || action.type === 'gemini-scheme' || action.type === 'gemini-terms' || Boolean(menu?.permission);
    setAnswerError(null);
    if (!keepsCardUp) setMenu(null);
    try {
      const expect = (menu?.codex || menu?.gemini)?.sign;
      const res = await client.call('session:menu-answer', { pane, sessionId, action: expect ? { ...action, expect, ...(menu.gemini ? { gemini: true } : {}) } : action });
      if (res?.ok === false) {
        if (action.type === 'permission-feedback') setFailedFeedback({ text: action.text, reason: res.reason || 'Feedback delivery could not be confirmed.' });
        await failed(menu, res.reason || 'that answer did not land');
        return;
      }
      if (action.type === 'text') setDraft('');
      if (keepsCardUp) await refresh();
    } catch (err) {
      if (action.type === 'permission-feedback') setFailedFeedback({ text: action.text, reason: String(err.message || err) });
      else await failed(menu, String(err.message || err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const sendNote = async (index, text) => {
    if (busyRef.current || !text) return;
    busyRef.current = true;
    setBusy(true);
    setAnswerError(null);
    try {
      const res = await client.call('session:menu-answer', { pane, sessionId, action: { type: 'notes', index, text } });
      if (res?.ok === false) {
        await failed(menu, res.reason || 'that note did not land');
        return;
      }
      setNotesFor(null);
      setNoteDraft('');
      await refresh();
    } catch (err) {
      await failed(menu, String(err.message || err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const pressKey = async (action) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setAnswerError(null);
    try {
      const expect = (menu?.codex || menu?.gemini)?.sign;
      const res = await client.call('session:menu-answer', { pane, sessionId, action: expect ? { ...action, expect } : action });
      if (res?.ok === false) setAnswerError(res.reason || 'that key did not land');
      else if (action.type === 'raw') setDraft('');
      await refresh();
    } catch (err) {
      await failed(menu, String(err.message || err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  if (failedFeedback) return <div className="phone-hook-prompt"><PermissionFeedbackFailure {...failedFeedback} device="phone" onClose={() => setFailedFeedback(null)} /></div>;
  if (!menu) return null;
  if (menu.kind === 'model-switch') return <ModelSwitchCard menu={menu} busy={busy} error={answerError} onAction={answer} />;
  // Gemini's first-run pages, answered from the phone the same way (2026-11-24).
  if (menu.kind === 'gemini-setup') return <GeminiSetupCard menu={menu} busy={busy} error={answerError} onAction={answer} />;
  if (menu.permission) return <div className="phone-hook-prompt"><ScrapedPermissionCard key={`${sessionId}:${menu.gemini?.sign || menu.question}`}
    menu={menu} device="phone" busy={busy} error={answerError} onAction={answer} /></div>;

  // The no-dead-end panel: an unrecognized blocker shows its raw screen tail
  // and direct keys, so any dialog shape is answerable from the phone. Enter
  // is never implied; the keyboard button types bytes only, the Enter key
  // sends Enter.
  // A question that waits over unsent text takes no key: every one would land in that text.
  if (menu.underDraft) {
    return (
      <div className="ask-card" role="group" aria-label="A question is waiting">
        <div className="ask-head">
          <span className="ask-badge" aria-hidden="true" />
          <span className="ask-eyebrow">Needs your answer</span>
        </div>
        <p className="ask-note">Claude is asking this, and waits because there is unsent text in its own prompt box. Send or clear that text in its terminal on the desktop, then answer here.</p>
        <pre className="ask-screen">{menu.screen.join('\n')}</pre>
      </div>
    );
  }
  if (menu.fallback) {
    return (
      <div className="ask-card" role="group" aria-label="Answer this prompt">
        <div className="ask-head">
          <span className="ask-badge" aria-hidden="true" />
          <span className="ask-eyebrow">Needs your answer</span>
        </div>
        <p className="ask-note">
          {menu.codex?.cut
            ? 'Codex cut this request short to fit its window. Read all of it in its terminal on the desktop and answer there, or decline it here.'
            : menu.codex
              ? 'This is Codex\'s own screen. The keys below drive it directly.'
              : menu.gemini ? rawNote(menu.gemini)
              : 'Harbor does not recognize this prompt\'s shape yet (a copy was saved so it can learn it). The live screen below is driven directly by these keys.'}
        </p>
        <pre className="ask-screen">{menu.screen.join('\n')}</pre>
        <div className="ask-keys">
          {(menu.codex?.cut ? [['esc', 'Decline (Esc)']] : [['up', 'Up'], ['down', 'Down'], ['left', 'Left'], ['right', 'Right'], ['space', 'Space'], ['enter', 'Enter'], ['esc', 'Esc']]).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="ask-key"
              disabled={busy}
              aria-label={`Send ${label} to the prompt`}
              onClick={() => pressKey({ type: 'key', key })}
            >
              {ARROWS.has(key) ? <Arrow dir={key} size={14} /> : label}
            </button>
          ))}
        </div>
        {answerError ? <p className="ask-note" role="alert">{answerError}</p> : null}
        {menu.codex?.cut ? null : <div className={`ask-row text${busy ? ' busy' : ''}`}>
          <input
            autoComplete="off"
            className="ask-input"
            type="text"
            value={draft}
            disabled={busy}
            placeholder="Type into the prompt (use the Enter key above to submit)"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && draft) {
                e.preventDefault();
                pressKey({ type: 'raw', text: draft });
              }
            }}
          />
          <button
            type="button"
            className="ask-send"
            disabled={busy || !draft}
            aria-label="Type this into the prompt"
            title="Type this into the prompt (no Enter is sent)"
            onClick={() => pressKey({ type: 'raw', text: draft })}
          >
            <Arrow dir="up" size={16} />
          </button>
        </div>}
      </div>
    );
  }

  const tabs = menu.tabs || null;
  const questionTabs = tabs ? tabs.filter((tab) => !tab.submit) : [];
  const answered = questionTabs.filter((tab) => tab.done).length;
  const batch = menu.batch || null;
  const multi = Boolean(menu.multiSelect);
  const clippedView = menu.ptyClipped ?? menu.clipped;
  const ticked = multi ? menu.options.filter((o) => o.checked).length : 0;

  return (
    <div className="ask-card" role="group" aria-label="Answer this question">
      <div className="ask-head">
        <span className="ask-badge" aria-hidden="true" />
        <span className="ask-eyebrow">Needs your answer</span>
        {batch ? (
          <span className="ask-count">{`Question ${batch.currentIndex + 1} of ${batch.count}`}</span>
        ) : questionTabs.length > 1 ? (
          <span className="ask-count">
            {answered ? `${answered} of ${questionTabs.length} answered` : `${questionTabs.length} questions`}
          </span>
        ) : null}
        {menu.gemini?.of > 1 ? <span className="ask-count">{menu.header}</span> : null}
        {multi ? <span className="ask-count">{`pick any (${ticked} selected)`}</span> : null}
        <button
          type="button"
          className="ask-dismiss"
          disabled={busy}
          title="Dismiss this question (Esc)"
          onClick={() => answer({ type: 'cancel' })}
        >
          Dismiss
        </button>
      </div>
      {batch ? (
        <div className="ask-tabs" aria-label="Questions in this batch">
          {batch.headers.map((tab, i) => (
            <span
              key={`${tab.header}-${i}`}
              className={`ask-tab${tab.current ? ' cur' : ''}`}
              title={tab.current ? 'The question showing now' : `${tab.header}: use Next question to reach it`}
            >
              <span className={`ask-tab-mark${tab.current ? ' full' : ''}`} aria-hidden="true" />
              {tab.header}
            </span>
          ))}
        </div>
      ) : tabs ? (
        <div className="ask-tabs" aria-label="Questions in this batch">
          {tabs.map((tab, i) => (
            <span
              key={`${tab.label}-${i}`}
              className={`ask-tab${tab.submit ? ' submit' : ''}${tab.done ? ' done' : ''}`}
              title={tab.submit ? 'Submits the whole batch' : `${tab.label}: ${tab.done ? 'answered' : 'not answered yet'}`}
            >
              <span className={`ask-tab-mark${tab.submit || tab.done ? ' drawn' : ''}`} aria-hidden="true">{tab.submit ? <Arrow size={9} /> : tab.done ? <CheckMark size={9} /> : null}</span>
              {tab.label}
            </span>
          ))}
        </div>
      ) : null}
      {/* Never fabricate a question heading: if the transcript did not
          supply one, this simply stays empty and the option list below is
          all the card shows, exactly like the desktop card. */}
      {/* A dialog drawn as several paragraphs reads as a title over its
          explanation, not as one bold run-on (2026-10-21). */}
      {menu.questionParagraphs?.length > 1 ? (
        <div className="ask-q-block">
          <div className="ask-q">{menu.questionParagraphs[0]}</div>
          {menu.questionParagraphs.slice(1).map((paragraph, index) => (
            <p key={index} className="ask-q-detail">{paragraph}</p>
          ))}
        </div>
      ) : menu.question ? <div className="ask-q">{menu.question}</div> : null}
      {answerError ? <div className="ask-err">{answerError}</div> : null}
      <div className="ask-list">
        {menu.options.map((option) => (
          <div key={`${option.index}:${option.isText ? 'own' : 'row'}`} className="ask-item">
            {option.isText ? (
              <>
                {option.description ? <p className="ask-desc lead">{option.description}</p> : null}
                <div className={`ask-row text${busy ? ' busy' : ''}`}>
                  <span className="ask-num" aria-hidden="true">{option.index}</span>
                  <input
                    autoComplete="off"
                    className="ask-input"
                    type="text"
                    value={draft}
                    disabled={busy}
                    placeholder={option.label.replace(/[.…]+$/, '')}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && draft.trim()) {
                        e.preventDefault();
                        answer(ownWords(option));
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="ask-send"
                    disabled={busy || !draft.trim()}
                    aria-label="Send this answer"
                    title="Send this answer"
                    onClick={() => answer(ownWords(option))}
                  >
                    <Arrow dir="up" size={16} />
                  </button>
                </div>
              </>
            ) : (
              // Every option is a button, including one the pty has scrolled
              // above its own viewport (offscreen). The walk keys on the
              // option NUMBER and re-reads after every keystroke, so it steps
              // the highlight to a row it cannot currently see and only
              // presses Enter once verified there.
              <button
                type="button"
                className={`ask-row-btn${option.selected ? ' cur' : ''}${option.checked ? ' on' : ''}${option.offscreen ? ' off' : ''}`}
                disabled={busy}
                aria-pressed={multi ? Boolean(option.checked) : undefined}
                title={option.offscreen
                  ? `Option ${option.index} is above the terminal's visible area; Harbor scrolls the highlight to it and confirms before choosing.`
                  : undefined}
                onClick={() => answer(multi
                  ? { type: 'toggle', index: option.index, want: !option.checked }
                  : { type: 'select', index: option.index })}
              >
                <span className={`ask-num${multi ? ' box' : ''}`} aria-hidden="true">
                  {multi ? (option.checked ? <CheckMark size={12} /> : null) : option.index}
                </span>
                <span className="ask-body">
                  <span className="ask-label">
                    {option.label}
                    {option.recommended ? <span className="ask-rec">Recommended</span> : null}
                  </span>
                  {option.description ? <span className="ask-desc">{option.description}</span> : null}
                </span>
                {multi ? null : <span className="ask-go" aria-hidden="true"><Chevron /></span>}
              </button>
            )}
            {menu.keys?.notes && !option.isText ? (
              <button
                type="button"
                className="ask-note-btn"
                disabled={busy}
                title="Add a note to this answer"
                onClick={() => setNotesFor(option.index)}
              >
                note
              </button>
            ) : null}
            {notesFor === option.index && !option.isText ? (
              <div className={`ask-row text${busy ? ' busy' : ''}`}>
                <input
                  autoComplete="off"
                  className="ask-input"
                  type="text"
                  autoFocus
                  value={noteDraft}
                  disabled={busy}
                  placeholder={`Note on "${option.label.slice(0, 28)}"`}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') { setNotesFor(null); setNoteDraft(''); }
                    if (e.key === 'Enter' && noteDraft.trim()) {
                      e.preventDefault();
                      sendNote(option.index, noteDraft.trim());
                    }
                  }}
                />
                <button
                  type="button"
                  className="ask-send"
                  disabled={busy || !noteDraft.trim()}
                  title="Attach this note to the answer"
                  onClick={() => sendNote(option.index, noteDraft.trim())}
                >
                  <Arrow dir="up" size={16} />
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {(multi || clippedView || menu.keys?.switchQuestions) ? (
        <div className="ask-foot">
          {multi ? (
            <button
              type="button"
              className="ask-key primary"
              disabled={busy}
              title="Confirm the selected options (Enter)"
              onClick={() => answer({ type: 'submit', indexes: menu.options.filter((option) => option.checked).map((option) => option.index) })}
            >
              {`Submit ${ticked || 'no'} selected`}
            </button>
          ) : null}
          {menu.keys?.switchQuestions ? (
            <button
              type="button"
              className="ask-key"
              disabled={busy}
              title="Move to the next question in this batch (Tab)"
              onClick={() => pressKey({ type: 'key', key: 'tab' })}
            >
              Next question
            </button>
          ) : null}
          {clippedView ? (
            <>
              {[['up', 'Up'], ['down', 'Down'], ['enter', 'Enter']].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className="ask-key"
                  disabled={busy}
                  title={key === 'enter'
                    ? 'Choose whatever the terminal highlight is on now'
                    : `Move the highlight ${key}`}
                  onClick={() => pressKey({ type: 'key', key })}
                >
                  {ARROWS.has(key) ? <Arrow dir={key} size={14} /> : label}
                </button>
              ))}
              <span className="ask-foot-note">Rows above the view are reachable with these keys.</span>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
