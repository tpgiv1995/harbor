import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useRpc } from '../rpc/rpc-context.jsx';
import { useSend } from './use-send.js';
import { AttachChips } from '../attach/AttachChips.jsx';
import { useAttachments } from '../attach/use-attachments.js';
import { useCapabilities } from '../capability/use-capabilities.js';
import { FormatToolbar } from './FormatToolbar.jsx';
import { useVoiceDraft } from '../voice/use-voice-draft.js';
import { LiveVoiceBar } from '../voice/LiveVoiceBar.jsx';
import { SharedCommands } from '../../../src/renderer/stage/SharedCommands.jsx';
import { commandRows, chooseCommand, commandAtCaret, commandText } from '../../../src/renderer/stage/slash-tokens.cjs';
import { SlashPalette, useSlashState } from '../slash/SlashPalette.jsx';
import { useComposerLiveVoice } from './use-composer-live-voice.js';
import { composerActions, hasDraft } from './composer-actions.cjs';
import onTheirWay from './on-their-way.cjs';
import { getSelectionOffsets, readPlain, setSelectionOffsets, writePlain } from './plain-text.cjs';
import './composer.css';
import points from '../../../src/shared/preview.cjs';
import { MobileComments } from './MobileComments.jsx';
import { useCommentDraft, CommentIcon } from '../../../src/renderer/panel/PointComments.jsx';
import { PlusMenu } from './PlusMenu.jsx';
import { IconAttach, IconFormat, IconMic, IconWaves, IconWifi, IconWifiOff } from '../../../src/renderer/stage/PlusIcons.jsx';
import { replyStore, useQuestionReply } from '../../../src/renderer/stage/use-question-reply.js';
import { askerOf } from '../../../src/renderer/stage/question-reply.cjs';
import draftStore from '../../../src/renderer/draft-store.cjs';
import '../slash/slash.css';
import '../voice/voice.css';

// A draft outlives the screen (2026-10-21). iOS ends a backgrounded web app
// whenever it likes, and a reconnect or a session switch remounts this
// component, so a message typed on a bad connection was simply gone. One draft
// per session, cleared when it is sent.
const draftKey = (id) => `harbor-draft:${id}`;
function readDraft(id) {
  if (!id) return '';
  try { return localStorage.getItem(draftKey(id)) || ''; } catch { return ''; }
}
function writeDraft(id, text) {
  if (!id) return;
  try {
    if (text) localStorage.setItem(draftKey(id), text);
    else localStorage.removeItem(draftKey(id));
  } catch { /* storage full or blocked: the draft lives only in memory */ }
}

export function Composer({
  sessionId,
  paneId,
  disabled,
  working = false,
  onSent,
  // While the link is down the box stays open for typing (Pat typed a whole
  // message during the 2026-10-21 outage); only the send waits, and says so.
  offline = false,
  // Which program and plan the window runs: a new chat has no record yet, and
  // its command menu must not default to Claude's.
  provider,
  home,
  // "Losing wifi" and "I'm back", one message to several sessions (shell/SayAllSheet.jsx).
  onSayAll,
}) {
  const questionReply = useQuestionReply(sessionId);
  const currentSession = useRef(sessionId);
  currentSession.current = sessionId;
  const [text, setText] = useState(() => readDraft(sessionId));
  const draftSession = useRef(sessionId);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    // The same box under another session is a Gemini window that went on to another conversation, one without a draft of its own
    // (session-follow.cjs chatMount): what stands in the box goes along. Every other switch builds a new box.
    if (draftSession.current !== sessionId) {
      writeDraft(draftSession.current, '');
      draftSession.current = sessionId;
    }
    writeDraft(sessionId, text);
  }, [sessionId, text]);
  const [focused, setFocused] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [formatOpen, setFormatOpen] = useState(() => {
    try { return localStorage.getItem('harbor-compose-format') === '1'; } catch { return false; }
  });
  const [slashHighlight, setSlashHighlight] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  // The message box is a plain-text editable element, not a textarea: Safari's
  // AutoFill offers contact details only in input/textarea/select (plain-text.cjs).
  const boxRef = useRef(null);
  const fileRef = useRef(null);
  const plusRef = useRef(null);
  const [following, setFollowing] = useState(false); // a message sent from this conversation's box before this one is still on its way
  const onItsWay = useRef(null); // the message on its way out of this box, with the box as it changes since (draft-store watchSent)
  useLayoutEffect(() => {
    const left = onTheirWay.take(currentSession.current);
    if (left) { left.box = setText; left.over = () => setFollowing(false); onItsWay.current = left; setFollowing(true); }
    return () => {
      const own = onItsWay.current;
      if (own && !own.done) { own.box = null; own.over = null; onTheirWay.leave(currentSession.current, own); }
    };
  }, []);
  // Where the caret goes after code (not typing) changes the draft.
  const pendingCaret = useRef(null);
  useEffect(() => { const focus = () => boxRef.current?.focus(); window.addEventListener('harbor-focus-composer',focus); return () => window.removeEventListener('harbor-focus-composer',focus); }, []);
  const client = useRpc();
  const { capabilities, error: capsError } = useCapabilities(
    client,
    sessionId ? { id: sessionId, paneId, provider, home } : null,
  );
  const { addFiles, attachments, clearPaths, error: attachmentError, remove, uploading } = useAttachments();
  const { cancel, interrupt, queue, send, sending: sendingHere, status } = useSend({
    sessionId,
    paneId,
    onSent,
  });
  const sending = sendingHere || following; // its words stand in the box until the answer comes: a second Send would take them along

  const [commenting, comment] = useState(null);
  useCommentDraft(sessionId, text, setText, disabled || questionReply || sending);
  const currentCaps = capabilities?.sessionId && capabilities.sessionId !== sessionId ? null : capabilities;
  const commands = useMemo(() => commandRows(currentCaps), [currentCaps]);
  const [caret, setCaret] = useState(null);
  const slash = useSlashState(text, commands, caret);
  const slashOpen = slash.open && !slashDismissed;

  const onTranscribed = useCallback((append, transcription) => {
    pendingCaret.current = { start: Infinity };
    setText((prev) => append(prev, transcription));
    boxRef.current?.focus();
  }, []);

  const { voiceState, toggle: toggleVoice } = useVoiceDraft({
    disabled,
    onTranscribed: (append, transcription) => onTranscribed(append, transcription),
  });
  const liveVoice = useComposerLiveVoice();
  useLayoutEffect(() => { onItsWay.current?.watch.see(text); }, [text]);

  // Copy the actual reference. The few visible words on a chip
  // alone cannot tell the receiving agent which element to edit.
  const copyPoints = event => {
    const box = event.currentTarget;
    if (!event.clipboardData || !box.querySelector('[data-point]')) return;
    const range = getSelectionOffsets(box);
    if (!range || range.start === range.end) return;
    const value = readPlain(box);
    const selection = value.slice(range.start, range.end);
    if (!selection.includes('[Point ')) return;
    event.clipboardData.setData('text/plain', selection);
    event.preventDefault();
    if (event.type === 'cut' && !disabled) {
      pendingCaret.current = { start: range.start };
      setText(value.slice(0, range.start) + value.slice(range.end));
    }
  };

  // The box shows the draft. Typing flows the other way (onInput reads the box),
  // so this writes only when the draft changed somewhere else: a saved draft, a
  // session switch, a slash pick, a format button, voice, a send clearing it.
  // Writing while the box already matches would move the caret and break iOS
  // text composition (autocorrect, dictation, CJK input) mid-word.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const shown = readPlain(box);
    if (shown !== text) {
      // Somebody is writing behind words that just went out: the caret keeps its place, counted from the end. At the start, the
      // rest of the sentence landed in front of its beginning (2026-12-31).
      const at = !pendingCaret.current && document.activeElement === box ? getSelectionOffsets(box) : null;
      writePlain(box, text);
      if (at) pendingCaret.current = { start: Math.max(0, at.start + text.length - shown.length), end: Math.max(0, at.end + text.length - shown.length) };
    }
    const caret = pendingCaret.current;
    if (caret) {
      pendingCaret.current = null;
      setSelectionOffsets(box, caret.start, caret.end ?? caret.start);
    }
  }, [text, sessionId]);

  // Budget against the visible viewport, including tools and attachments.
  useLayoutEffect(() => {
    const node = boxRef.current;
    if (!node) return undefined;
    const composer = node.closest('.composer');
    const resize = () => {
      const viewport = window.visualViewport?.height || window.innerHeight;
      const style = getComputedStyle(composer);
      const extras = composer.querySelector('.composer-extras').scrollHeight;
      const chrome = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + 1;
      // The card around the text box (border, attachment chips, the toolbar) is
      // part of the budget too; the box's own height cancels out, so the answer
      // does not depend on what was typed. The box grows with its text up to the
      // cap and scrolls inside itself past it.
      const card = composer.querySelector('.composer-card');
      const cardChrome = Math.max(0, (card?.offsetHeight || 0) - (node.offsetHeight || 0));
      const cap = Math.max(44, Math.min(150, viewport * .4 - extras - chrome - cardChrome));
      node.style.maxHeight = cap + 'px';
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(composer.querySelector('.composer-extras'));
    // The box's own width can change under a draft (a turn starting or ending, a
    // rotation, a different card), and what wraps changes with it: remeasure, so
    // a multi-line draft never clips its last line. Width only, so the height the
    // measure itself sets does not loop back.
    let lastWidth = node.offsetWidth;
    const widthObserver = new ResizeObserver(() => {
      if (node.offsetWidth === lastWidth) return;
      lastWidth = node.offsetWidth;
      resize();
    });
    widthObserver.observe(node);
    window.visualViewport?.addEventListener('resize', resize);
    window.addEventListener('resize', resize);
    return () => { observer.disconnect(); widthObserver.disconnect(); window.visualViewport?.removeEventListener('resize', resize); window.removeEventListener('resize', resize); };
  }, [text, formatOpen, attachments, sessionId, working]);

  useEffect(() => {
    setSlashDismissed(false);
    setSlashHighlight(0);
  }, [sessionId]);

  // The toolbar's right end (composer-actions.cjs): [Send] while idle, [Stop]
  // [Send] while a turn runs. Send never moves; Send is muted without a draft.
  const actions = composerActions({
    canStop: Boolean(paneId && working),
    hasDraft: hasDraft(text, attachments.length),
  });

  if (!sessionId) return null;

  const submit = async () => {
    if (disabled || offline || sending || uploading || !actions.sendReady) return;
    const images = attachments.map((attachment) => attachment.path);
    const own = { watch: draftStore.watchSent(sessionId, text), box: setText, over: null, done: false };
    onItsWay.current = own;
    const result = await send(text, images);
    // Clear only what was sent: anything typed while the send was in flight
    // is a new draft, and wiping it (and its saved copy) lost words that
    // were never sent (2026-10-21, second review).
    // At once: a key pressed before the next draw would put the sent words back (src/renderer/index.jsx onDraftClear).
    // That draw can take this box down, and put another one up that has the message now.
    for (let cleared = null; result.ok && own.box && own.box !== cleared;) {
      cleared = own.box;
      flushSync(() => cleared(own.watch.left));
    }
    own.done = true;
    own.over?.();
    if (onItsWay.current === own) onItsWay.current = null;
    // No box of this conversation is open: the sent words leave its saved draft, or they would stand in the next one again.
    const at = onTheirWay.end(own);
    if (at && result.ok) writeDraft(at, own.watch.left(readDraft(at)));
    if (result.ok && mounted.current) {
      clearPaths(images);
      setSlashDismissed(false);
    }
  };

  // A tap on the composer's own buttons leaves focus in the text box: moving it
  // to the button ended typing mode mid-tap, the tabs came back, the layout
  // jumped 90px and the first tap on Send was lost (2026-10-21, second review).
  // It also keeps the keyboard up for the next message.
  const keepFocus = (event) => {
    if (document.activeElement === boxRef.current) event.preventDefault();
  };

  const lastPick = useRef('');
  const applyCommand = (next, at = Infinity) => {
    pendingCaret.current = { start: at };
    setText(next);
    setSlashDismissed(true);
    setSlashHighlight(0);
    boxRef.current?.focus();
  };

  const pickSlash = command => {
    if (slash.atCaret) {
      const put = commandAtCaret(text, slash.active, command);
      if (!put.start) lastPick.current = commandText(command);
      applyCommand(text.slice(0, put.start) + put.insert + text.slice(put.end), put.start + put.insert.length);
      return;
    }
    const next = chooseCommand(text, slash.active, command, false);
    const prefix = commandText(command);
    if (next === prefix || next.startsWith(prefix + ' ')) lastPick.current = prefix;
    applyCommand(next);
  };
  const first = slash.classified?.[0];
  const needsUse = first?.kind === 'bad' && slash.knownNames.shared.has(first.token);

  const toggleFormat = () => {
    setFormatOpen((open) => {
      const next = !open;
      try { localStorage.setItem('harbor-compose-format', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
    boxRef.current?.focus();
  };

  // What goes into the message; what acts at once stands above the list of commands. The same split as on the desktop.
  const plus = [
    { id: 'photos', label: 'Add photos', icon: <IconAttach />, run: () => fileRef.current.click(), disabled: disabled || uploading },
    !questionReply && !offline && { id: 'comment', label: 'Comment on a page', icon: <CommentIcon size={16} />, disabled,
      run: () => { setSlashDismissed(true); comment(sessionId); } },
    { id: 'format', label: 'Formatting', icon: <IconFormat />, on: formatOpen, disabled, run: toggleFormat },
    { id: 'dictate', label: voiceState.phase === 'recording' ? 'Stop voice recording' : 'Record voice to draft', icon: <IconMic />, run: toggleVoice,
      disabled: disabled || ['requesting', 'transcribing'].includes(voiceState.phase) },
    liveVoice && { id: 'live-voice', label: ['connecting', 'live'].includes(liveVoice.phase) ? 'End live voice' : 'Start live voice', icon: <IconWaves />, run: liveVoice.toggle },
  ].filter(Boolean);
  const acts = onSayAll && !offline ? [
    { id: 'say-wifi', label: 'Losing wifi', icon: <IconWifiOff />, run: () => onSayAll('wifi'), title: 'Tell your open sessions to save their work and stop safely' },
    { id: 'say-back', label: "I'm back", icon: <IconWifi />, run: () => onSayAll('back'), title: 'Tell your open sessions to check what died and carry on' },
  ] : undefined;

  const placeholder = questionReply ? `Reply to ${askerOf(questionReply)}'s questions` : 'Message this session';

  // Slash validity colours the card's border (it was an inset bar down the text
  // box's left edge, which a rounded card cannot hold cleanly).
  const cardClass = [
    'composer-card',
    slash.chrome.active ? (slash.chrome.valid ? 'slash-valid' : 'slash-invalid') : '',
  ].filter(Boolean).join(' ');

  return (
    <section
      className={`composer${focused ? ' is-focused' : ''}`}
      data-pane={paneId || ''}
    >
      <div className="composer-extras">
      {questionReply ? <div className="question-reply-banner" role="status"><span>Replying to {askerOf(questionReply)}&apos;s questions</span><button type="button" onClick={() => replyStore.cancel(sessionId)}>Cancel reply</button></div> : null}
      {queue.count > 0 ? (
        <div className="composer-queue" aria-live="polite">
          {queue.items.map((item) => (
            <div className="composer-queue-item" key={item.id}>
              <span>{item.status}: {points.queueLabel(item)}</span>
              {item.status === 'queued' ? (
                <button type="button" onClick={() => cancel(item.id)}>Cancel queued</button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {status?.detail ? (
        <p className={`composer-status ${status.phase === 'error' ? 'error' : ''}`} role={status.phase === 'error' ? 'alert' : 'status'}>
          {status.detail}
        </p>
      ) : null}
      {offline && (text.trim() || attachments.length) ? (
        <p className="composer-status waiting" role="status">Waiting for the connection. Your message stays here; send it once Harbor is back.</p>
      ) : null}
      {needsUse && !slashOpen && !questionReply && <p className="composer-status" role="status">
        Start with <strong>Use {first.token}</strong> to run this shared command.
      </p>}
      {attachmentError ? <p className="composer-status error" role="alert">{attachmentError}</p> : null}
      {capsError && !offline ? <p className="composer-status error" role="alert">{capsError}</p> : null}
      {voiceState.message ? (
        <p className={`voice-status ${voiceState.phase === 'error' ? 'error' : ''}`} role="status"><span>{voiceState.message}</span>
          {voiceState.phase === 'recording' && <button type="button" onPointerDown={keepFocus} onClick={toggleVoice}>Stop</button>}</p>
      ) : null}
      <LiveVoiceBar liveVoice={liveVoice} />
      {formatOpen ? (
        <FormatToolbar
          editorRef={boxRef}
          text={text}
          onChange={setText}
          disabled={disabled}
        />
      ) : null}
      </div>
      {/* Always here: a picker that left the page with its menu would never report what was chosen. */}
      <input ref={fileRef} className="composer-file" type="file" accept="image/*" multiple tabIndex={-1} aria-hidden="true"
        onChange={(event) => { addFiles(event.target.files); event.target.value = ''; }} />
      {/* ONE CARD holds the whole composer (2026-10-31): attachment chips on top,
          the text box at the card's full width, a toolbar along the bottom edge
          with the tools toggle on the left and Stop / Send on the right. */}
      <div className={cardClass}>
        {attachments.length ? (
          <div className="composer-strip">
            <AttachChips attachments={attachments} onRemove={remove} />
          </div>
        ) : null}
        <div className="composer-field">
          {/* A plain-text editable box, not a textarea (2026-11-01): Safari raised
              "AutoFill Contact" and offered home and work addresses on a textarea
              whatever its autoComplete, label or name said, and its AutoFill does
              not look at editable elements at all. plain-text.cjs is its text model. */}
          <div
            ref={boxRef}
            className="composer-input"
            contentEditable={disabled ? 'false' : 'plaintext-only'}
            role="textbox"
            aria-multiline="true"
            aria-label="Message"
            aria-disabled={disabled ? 'true' : undefined}
            aria-placeholder={placeholder}
            data-placeholder={placeholder}
            data-empty={text ? undefined : ''}
            spellCheck
            autoCorrect="on"
            autoCapitalize="sentences"
            inputMode="text"
            onCopy={copyPoints}
            onCut={copyPoints}
            onBeforeInputCapture={(event) => onItsWay.current?.watch.over(event.currentTarget)}
            onPasteCapture={(event) => onItsWay.current?.watch.over(event.currentTarget)}
            onInput={(event) => {
              // Typing owns the caret: a pick that left the draft unchanged must
              // not move it on the next keystroke.
              pendingCaret.current = null;
              const next = readPlain(event.currentTarget);
              const at = getSelectionOffsets(event.currentTarget);
              setText(next);
              setCaret(at && at.start === at.end ? { text: next, at: at.end } : null);
              setSlashDismissed(false);
            }}
            onClick={() => setCaret(null)}
            onFocus={() => setFocused(true)}
            onBlur={(event) => {
              if (!event.currentTarget.closest('.composer')?.contains(event.relatedTarget)) setFocused(false);
            }}
            onKeyDown={(event) => {
              if (!slashOpen) return;
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setSlashHighlight((current) => (current + 1) % slash.matches.length);
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setSlashHighlight((current) => (current - 1 + slash.matches.length) % slash.matches.length);
              } else if (event.key === 'Enter' && !event.shiftKey) {
                const pick = slash.matches[slashHighlight] || slash.matches[0];
                if (pick) {
                  event.preventDefault();
                  pickSlash(pick);
                }
              } else if (event.key === 'Escape') {
                event.preventDefault();
                setSlashDismissed(true);
              }
            }}
          />
        </div>
        <div className="composer-bar">
          <button
            type="button"
            ref={plusRef}
            className={`composer-plus${toolsOpen ? ' on' : ''}`}
            onPointerDown={keepFocus}
            aria-label="Add to message"
            aria-haspopup="menu"
            aria-expanded={toolsOpen}
            onClick={() => setToolsOpen((v) => !v)}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
              <path d="M10 4.4v11.2M4.4 10h11.2" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
            </svg>
          </button>
          {toolsOpen && <PlusMenu button={plusRef.current} items={plus} keepFocus={keepFocus} close={() => setToolsOpen(false)} />}
          {!disabled && !questionReply && <SharedCommands key={sessionId} lastPick={lastPick} phone actions={acts} commands={currentCaps?.sharedCommands} byUse={currentCaps?.commandsByUse} text={text} keepFocus={keepFocus}
            onOpen={() => { setSlashDismissed(true); setToolsOpen(false); }} onPick={next => applyCommand(next)} />}
          {commenting && commenting === sessionId && !disabled && !questionReply &&
            <MobileComments client={client} sessionId={sessionId} count={points.split(text).filter(part => part.point).length} close={() => comment(null)} />}
          <div className="composer-actions">
            {actions.stop ? (
              <button
                type="button"
                className="composer-stop"
                onPointerDown={keepFocus}
                onClick={interrupt}
                aria-label="Stop"
                title="Stop this turn"
              >
                <span className="composer-stop-glyph" aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              className="composer-send"
              onPointerDown={keepFocus}
              disabled={disabled || offline || sending || uploading || !actions.sendReady}
              onClick={submit}
              aria-label={sending ? 'Sending' : questionReply ? `Reply to ${askerOf(questionReply)}'s questions` : 'Send'}
              title={questionReply ? `Reply to ${askerOf(questionReply)}'s questions` : 'Send to this session'}
            >
              {sending ? (
                <span className="composer-send-spinner" aria-hidden="true" />
              ) : (
                <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
                  <path
                    d="M10 16V4.8M10 4.4 5.2 9.2M10 4.4 14.8 9.2"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </button>
          </div>
        </div>
      </div>
      <SlashPalette
        open={slashOpen}
        matches={slash.matches}
        highlight={slashHighlight}
        onHighlight={setSlashHighlight}
        onPick={pickSlash}
        onDismiss={() => setSlashDismissed(true)}
      />
    </section>
  );
}
