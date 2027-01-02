import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Caret, CloseMark } from '../Marks.jsx';
import { replyStore, useQuestionReply } from './use-question-reply.js';
import { askerOf, frameReply } from './question-reply.cjs';
import { sendNowCount } from './send-now.cjs';
import './question-reply.css';
import { createPortal } from 'react-dom';
import { ProjectIcon } from './ProjectIcon.jsx';
import { providerIdentity, providerModel, ProfileBadge, useProfiles } from '../providers.js';
import attachmentLifecycle from './command-bar-attachments.cjs';
import first from './first-command.cjs';
import { useRecall } from './use-recall.js';
import reference from './session-reference.cjs';
import { SessionLine } from './WindowSwitch.jsx';
import { CommentIcon, useCommentDraft } from '../panel/PointComments.jsx';
import { SharedCommands } from './SharedCommands.jsx';
import { Display, ScreenControl } from './ScreenControl.jsx';
import slashTokens from './slash-tokens.cjs';
import handoffChainLib from './handoff-chain.cjs';
import { ComposeEditor } from './ComposeEditor.jsx';
import { ImagePreview } from './ImagePreview.jsx';
import { ConnectionsPanel } from './ConnectionsPanel.jsx';
import connectionsModel from './connections-model.cjs';
import draftStore from '../draft-store.cjs';
import turnMetaHelpers from './turn-meta.cjs';
import modelNames from '../../shared/model-name.cjs';

const {
  appendTranscription, attachmentsAfterSend, attachmentKind, fileAttachmentsFromPaths, imageAttachment,
  removeAttachmentAt, composeOutgoingText, imageAttachmentPaths, classifyPasteItems,
  attachmentPreviewPlan,
} = attachmentLifecycle;
const {
  parseSlashTokens, activeSlashToken, slashMatchesFor, slashChrome, commandRows, commandNames, commandText, chooseCommand, readyCommand, pickForDraft,
} = slashTokens;
const { describeChain } = handoffChainLib;

const EFFORT_LABEL = { low: 'low', medium: 'med', high: 'high', xhigh: 'xhigh', max: 'max', ultra: 'ultra', persistent: 'persistent' };

const PHASE_TEXT = {
  resuming: 'resuming session…',
  waiting: 'waiting for it to start…',
  sending: 'sending…',
  'taking-over': 'taking over…',
};

// How each slash-command source is tagged in the capability menu.
const SOURCE_LABEL = {
  'built-in': 'built-in',
  user: 'you',
  project: 'project',
  plugin: 'plugin',
  skill: 'skill',
  shared: 'Shared',
};

// Permission-mode display copy lives in shared/perm-mode.cjs so this bar and
// the config popover cannot disagree about it again.
import { offeredWorkflow } from '../../shared/workflow-support.cjs';
import { planInChip, nonClaudeDead as nonClaudeDeadRule } from './provider-rules.cjs';

const PlusIcon = ({ children, ...props }) => (
  <svg className="plus-action-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
    {children}
  </svg>
);

const IconMic = (props) => (
  <PlusIcon {...props}>
    <rect x="9" y="3" width="6" height="10" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0" />
    <line x1="12" y1="18" x2="12" y2="21" />
    <line x1="8" y1="21" x2="16" y2="21" />
  </PlusIcon>
);

// Sound waves, so live voice never reads as a second dictation mic.
const IconWaves = (props) => (
  <PlusIcon {...props}>
    <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
  </PlusIcon>
);

// The two messages to several sessions: the signal struck through, and the signal back.
const IconWifiOff = (props) => (
  <PlusIcon {...props}>
    <path d="M3 9a13.5 13.5 0 0 1 18 0M6.500 13a8.500 8.500 0 0 1 11 0M10 16.800a3.500 3.500 0 0 1 4 0M12 20v.1M4 4l16 16" />
  </PlusIcon>
);

const IconWifi = (props) => (
  <PlusIcon {...props}>
    <path d="M3 9a13.5 13.5 0 0 1 18 0M6.500 13a8.500 8.500 0 0 1 11 0M10 16.800a3.500 3.500 0 0 1 4 0M12 20v.1" />
  </PlusIcon>
);

const IconWorkflow = (props) => (
  <PlusIcon viewBox="0 -1 24 24" {...props}>
    <path d="M6 7h5l2 3h5" />
    <circle cx="6" cy="7" r="2" />
    <circle cx="18" cy="10" r="2" />
    <path d="M6 17h12" />
  </PlusIcon>
);

const IconAttach = (props) => (
  <PlusIcon viewBox="0 -1.88 24 24" {...props}>
    <path d="M8 12l7-7a3 3 0 0 1 4 4l-8 8a4 4 0 0 1-6-6l9-9" />
  </PlusIcon>
);

const IconFolder = (props) => (
  <PlusIcon viewBox="0 0.5 24 24" {...props}>
    <path d="M4 7h6l2 2h8v9H4z" />
  </PlusIcon>
);

const IconHandoff = (props) => (
  <PlusIcon {...props}>
    <path d="M4 9a8 8 0 0 1 14-3l2 2" />
    <path d="M20 4v4h-4" />
    <path d="M20 15a8 8 0 0 1-14 3l-2-2" />
    <path d="M4 20v-4h4" />
  </PlusIcon>
);


// The universal prompt bar: always shows WHERE input goes (status row),
// drives exactly the selected session, and never pretends. A session Harbor
// cannot reach says so instead of eating keystrokes. The ▾ button opens a
// per-session capability menu (models, effort, permission mode, fast mode,
// workflow, plugins, live slash commands) built fresh from the session's own
// config home at open time.
export function CommandBar({
  onSchedule, onSayAll,
  mentionSessions, tiles, stateFor, onSelect, firstTicket, consumeFirst,
  session,
  header,
  pane,
  readOnly,
  externalLive,
  externallyControlled,
  sendState,
  onSend,
  onInterrupt,
  onSendNow,
  liveVoice,
  onResume,
  onTakeover,
  onRunWorkflow,
  onComment,
  onOpenConfig,
  handoffChain,
  onHandoffChain,
  draft,
  onDraftChange,
  onDraftClear,
  appendSessionDraft,
}) {
  const screenSlot = useRef(null);
  const [screenReady, setScreenReady] = useState(false);
  const questionReply = useQuestionReply(session?.id);
  const [questionReplyError, setQuestionReplyError] = useState(null);
  const { profiles, workflows } = useProfiles();
  const text = draft?.text ?? '';
  const attachments = Array.isArray(draft?.attachments) ? draft.attachments : [];
  const setText = (value) => {
    const next = typeof value === 'function' ? value(text) : value;
    onDraftChange?.({ text: next });
  };
  const setAttachments = (value) => {
    const next = typeof value === 'function' ? value(attachments) : value;
    onDraftChange?.({ attachments: next });
  };
  // `setText` is not a React state setter: it reads `text` out of THIS render's
  // closure. That is harmless for a click handler and wrong for anything that
  // outlives the render, which the mic does; a dictation can run for a minute
  // while the user keeps typing. Appending the transcription through the stale
  // closure wrote the draft AS IT WAS WHEN RECORDING STARTED, silently
  // destroying every keystroke since (reproduced live 2026-09-03 by
  // scripts/drive-voice-dictation-win.js, which types while the mic is open:
  // the word typed mid-recording vanished when the transcript landed). Async
  // work goes through this ref, never the closure, and it carries
  // `onDraftChange` too so the text lands in the draft the user is looking at
  // rather than the one selected when they pressed record.
  const liveDraftRef = useRef({ text, onDraftChange });
  liveDraftRef.current = { text, onDraftChange };
  const [attachmentSendState, setAttachmentSendState] = useState(null);
  const [preview, setPreview] = useState(null);
  const [voiceState, setVoiceState] = useState({ phase: 'idle', message: '' });
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusMenuPos, setPlusMenuPos] = useState(null);
  const [plusCmdSearch, setPlusCmdSearch] = useState('');
  const [plusExpanded, setPlusExpanded] = useState({ slash: false, connectors: false, plugins: false });
  const [caps, setCaps] = useState(null);
  // Harbor's own /mcp (ConnectionsPanel.jsx).
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [capsError, setCapsError] = useState(null);
  const [messagePath, pathReady] = useState('');
  const [mention, changeMention] = useState(null);
  const [choice, highlight] = useState(-1);
  const chosenRow = useRef(null);
  useEffect(() => {
    if (mention && !messagePath) window.harbor.session.messagePath?.().then(pathReady).catch(() => {});
  }, [Boolean(mention), messagePath]);
  useEffect(() => { changeMention(null); }, [session?.id]);
  const candidates = useMemo(() => mention && messagePath && mentionSessions
    ? reference.matches(mentionSessions, new Set(tiles.map(t => t.sessionId)), session?.id, mention.query)
    : [], [mention, messagePath, mentionSessions, tiles, session?.id]);
  const pickMention = row => {
    changeMention(null);
    mention.pick(reference.wire(row, messagePath));
  };
  const [slashHighlight, setSlashHighlight] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashPos, setSlashPos] = useState(null);
  const inputRef = useRef(null);
  const attachRef = useRef(null);
  const recorderRef = useRef(null);
  const recordingStreamRef = useRef(null);
  // A monotonic token per record attempt. Unmount, a stop, or a fast restart
  // bumps it, so a getUserMedia() that resolves LATE knows its attempt was
  // abandoned and stops the stream instead of opening a mic nothing tracks
  // (2026-09-03). The session id is captured with it so a transcription lands in
  // the session that was recording, even after the rail switches away.
  const recordAttemptRef = useRef(0);
  const recordSessionIdRef = useRef(null);
  // The editor is shared across windows. One pending acknowledgement
  // guards only its own draft, even while the user visits other windows.
  const sendingDrafts = useRef(new Map());
  const currentWindow = useRef(null);
  useLayoutEffect(() => {
    currentWindow.current = session?.id || null;
    sendingDrafts.current.get(currentWindow.current)?.see(text);
  }, [text, session?.id]);
  const pending = Boolean(sendState && (
    ['resuming', 'waiting', 'sending', 'taking-over'].includes(sendState.phase)
    || sendState.queue?.items?.some((item) => item.status === 'sending')
  ));
  const queuedItem = sendState?.queue?.items?.find((item) => item.status === 'queued') || null;
  const atWork = session?.claudeLine ? ['working', 'blocked'].includes(session.agentStatus) : header?.working;
  const showStop = Boolean(pane?.paneId && (pending || atWork));

  // Retargeting the bar clears menu remnants; each session keeps its own draft.
  useEffect(() => {
    setPlusMenuOpen(false);
    setCaps(null);
    setCapsError(null);
    setSlashDismissed(false);
    setPlusExpanded({ slash: false, connectors: false, plugins: false });
    setConnectionsOpen(false);
  }, [session?.id]);

  useEffect(() => {
    if (!plusMenuOpen) {
      setPlusExpanded({ slash: false, connectors: false, plugins: false });
    }
  }, [plusMenuOpen]);

  useEffect(() => () => {
    recordAttemptRef.current += 1;
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
    recordingStreamRef.current?.getTracks?.().forEach((track) => track.stop());
  }, []);

  // No auto-grow effect and no mirror layer any more: a contenteditable sizes
  // itself, and slash tokens are painted with the CSS Custom Highlight API,
  // which colours ranges without touching the DOM. Both mechanisms existed only
  // because a textarea can neither grow nor colour part of its own text.

  // The format toolbar is a toggle next to the mic (2026-07-26, as in MS
  // Teams), and Teams remembers whether you left it open.
  const [formatOpen, setFormatOpen] = useState(() => {
    try { return window.localStorage.getItem('harbor-compose-format') === '1'; } catch { return false; }
  });
  const toggleFormatBar = () => {
    setFormatOpen((open) => {
      const next = !open;
      try { window.localStorage.setItem('harbor-compose-format', next ? '1' : '0'); } catch { /* private mode */ }
      return next;
    });
    inputRef.current?.focus();
  };

  // Read capabilities for slash autocomplete; refresh when session or a menu opens.
  useEffect(() => {
    if (!session?.id) {
      setCaps(null);
      return undefined;
    }
    let live = true;
    if (plusMenuOpen) {
      setCapsError(null);
      setPlusCmdSearch('');
    }
    // The window says what it is: a new Codex window has no record to read it from.
    window.harbor.capabilities.get({
      sessionId: session.id, provider: session.provider || 'claude', profileId: session.home || null, cwd: session.cwd || null,
    })
      .then((res) => {
        if (!live) return;
        if (res?.ok) setCaps(res.capabilities);
        else setCapsError(res?.reason || 'could not read capabilities');
      })
      .catch((e) => { if (live) setCapsError(String(e?.message || e)); });
    return () => { live = false; };
  }, [plusMenuOpen, session?.id, session?.provider, session?.home, session?.cwd]);



  const availableWorkflows = workflows.filter(preset => offeredWorkflow(preset, session?.provider || 'claude', caps));
  const outsideGemini = externalLive && session?.provider === 'gemini';
  const dead = session && !pane && !externalLive;
  // Dead codex/cursor/gemini sessions resume-on-send like claude (bin/ai --resume-id)
  // EXCEPT when the working folder is unknown (a cursor transcript never
  // records its cwd; an unmatched project cannot be resumed anywhere honest).
  // The rule lives in provider-rules.cjs, shared with the tile header.
  const nonClaudeDead = nonClaudeDeadRule({ dead, session });
  // Settings that TYPE into the pty need a Harbor-controlled pane; lists and
  // current-state reads work for any session.
  const drivable = Boolean(session && pane && !readOnly && !externalLive && !externallyControlled);
  // Typed messages waiting in Claude's queue: Send now, or Stop where Harbor
  // cannot press keys.
  const claudeQueued = onSendNow ? sendNowCount({ header, provider: session?.provider, drivable, pending, queuedItem }) : 0;
  const sendNowHint = showStop ? turnMetaHelpers.queueSendNowHint(header?.queue, { button: claudeQueued > 0, provider: session?.provider }) : null;
  const disabledReason = !session
    ? 'Select a session window first'
    : readOnly
      ? 'Orchestration workers are read-only'
      : externallyControlled
        ? 'Another client controls this terminal'
        : nonClaudeDead
          ? `This ${providerIdentity(session?.provider).label} session's working folder is unknown; its transcript is read-only`
          : null;
  const canType = session && !disabledReason;
  useCommentDraft(session?.id, text, setText, !canType || questionReply || pending);
  const mentionOpen = canType && candidates.length > 0;

  // CLAUDE'S PROMPT SUGGESTION (2026-10-05). After a turn Claude draws a
  // predicted next prompt, dim, in its own composer; the keeper reads it off
  // the modeled cells. While the draft is empty it shows here as the
  // placeholder, Tab fills it in and Enter sends it like any other draft.
  // Polled only for a live Claude pane with an empty draft, so typing stops it.
  const paneId = pane?.paneId || null;
  const wantsSuggestion = Boolean(
    canType && paneId && !text && !questionReply && !dead && !externalLive
    && (session?.provider || 'claude') === 'claude',
  );
  const [suggestion, setSuggestion] = useState(null);
  useEffect(() => {
    setSuggestion(null);
    if (!wantsSuggestion) return undefined;
    let alive = true;
    let timer = null;
    const tick = async () => {
      const next = await window.harbor?.session?.suggestion?.({ pane, sessionId: session?.id }).catch(() => null);
      if (!alive) return;
      setSuggestion(typeof next === 'string' && next.trim() ? next.trim() : null);
      timer = setTimeout(tick, 1500);
    };
    tick();
    return () => { alive = false; if (timer) clearTimeout(timer); };
    // pane is read through paneId; a new pane object for the same id is the same pane.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsSuggestion, paneId, session?.id]);
  const shownSuggestion = wantsSuggestion ? suggestion : null;

  // Selecting a window ARMS the composer: rail click, tile click, Ctrl+digit
  // and Alt+arrows all land ready to type (2026-07-25: no click into the text
  // box needed). Once per selected session,
  // when it first becomes typeable, so a mid-session capability change never
  // re-steals focus from something else.
  const armedForRef = useRef(null);
  useEffect(() => {
    if (!session?.id || !canType) return;
    if (armedForRef.current === session.id) return;
    armedForRef.current = session.id;
    inputRef.current?.focus();
  }, [session?.id, canType]);
  // A window click that must NOT arm the composer (text just highlighted in it,
  // an input inside it, its raw terminal) marks that session armed before it is
  // selected, so the effect above leaves focus and the highlight where they are.
  useEffect(() => {
    const onHold = (event) => { if (event.detail?.sessionId) armedForRef.current = event.detail.sessionId; };
    window.addEventListener('harbor-composer-hold', onHold);
    return () => window.removeEventListener('harbor-composer-hold', onHold);
  }, []);

  // Tile clicks ask for focus explicitly (the selection may not have changed:
  // clicking the already-selected window must still arm the composer).
  useEffect(() => {
    const onFocusRequest = () => { if (canType) inputRef.current?.focus(); };
    window.addEventListener('harbor-focus-composer', onFocusRequest);
    return () => window.removeEventListener('harbor-focus-composer', onFocusRequest);
  }, [canType]);

  const startWith = !questionReply && !externalLive && pane && firstTicket?.command;
  const placeholder = questionReply ? `Reply to ${askerOf(questionReply)}'s questions…` : !session
    ? 'Select a session…'
    : disabledReason
      ? disabledReason
      : outsideGemini ? 'Gemini may be running elsewhere. Close it there before sending here.'
      : externalLive
        ? 'Message this session (Enter ends its outside terminal and continues here)…'
        : dead
          ? 'Message this session (Enter resumes it first)…'
          : shownSuggestion
            ? `${shownSuggestion}   ⇥ Tab`
            : 'Message the selected session…';

  const submit = async () => {
    if (window.__harborUiDebug) console.log('[ui] submit', JSON.stringify({ canType, pending, phase: sendState?.phase, text, dead }));
    // A bare /mcp opens Harbor's own Connections panel instead of the CLI's
    // list, which Harbor can only show as a raw screen (2026-10-24). The CLI's
    // inline forms (/mcp reconnect|enable|disable <server>) still go through.
    if (session && !readOnly && connectionsModel.hasPanel(session.provider) && !questionReply
      && attachments.length === 0 && connectionsModel.isBareMcpCommand(text)) {
      onDraftClear?.(session.id);
      setSlashDismissed(false);
      setConnectionsOpen(true);
      return;
    }
    const earlier = sendingDrafts.current.get(session?.id || null);
    // The next message may already be written while /clear is switching
    // this window. The sender queues it behind the command for that pane.
    if (!canType || (earlier && (!earlier.clearing || /^\s*\/clear\b/.test(text)))) return;
    // Everything this send changes afterwards belongs to the window it was sent
    // FROM. The callbacks below run after an await and resolve to the LATEST
    // render (renderer/use-callback.js), so without this id a window switch
    // mid-send cleared the window switched TO and left the sent text in the box
    // (scripts/drive-draft-clear-win.js, 2026-09-28).
    const sentSessionId = session?.id || null;
    const submittedAttachments = attachments;
    const outgoingText = first.outgoing(startWith, composeOutgoingText(text, submittedAttachments, session?.provider === 'claude'));
    const submittedImages = imageAttachmentPaths(submittedAttachments);
    if (!outgoingText && submittedImages.length === 0) {
      if (dead) { if (firstTicket) consumeFirst(firstTicket); onResume(); }
      return;
    }
    const watch = draftStore.watchSent(sentSessionId, text);
    watch.clearing = Boolean(session?.claudeLine && /^\/clear\s*$/.test(outgoingText));
    sendingDrafts.current.set(sentSessionId, watch);
    // Pat just sent to this window: it goes back to its latest message and
    // follows from there, so he sees his message land and the reply arrive
    // (use-conversation-scroll.js; scrolling up again stops it).
    if (sentSessionId) window.dispatchEvent(new CustomEvent('harbor-conv-follow', { detail: { sessionId: sentSessionId } }));
    setAttachmentSendState(submittedAttachments.length ? 'sending' : null);
    let ok = false;
    try {
      if (questionReply) {
        setQuestionReplyError(null);
        const result = await window.harbor.asks.decline({ id: questionReply.id, reason: frameReply(questionReply, outgoingText, submittedImages) });
        ok = result?.ok === true;
        if (!ok) setQuestionReplyError(result?.reason || 'The reply could not be delivered; your draft is kept');
        if (ok) replyStore.cancel(sentSessionId, questionReply.id);
      } else ok = externalLive && !outsideGemini
        ? Boolean(await onTakeover(outgoingText, submittedImages))
        : Boolean(await onSend(outgoingText, submittedImages));
    } catch {
      ok = false;
      if (questionReply) setQuestionReplyError('The reply could not be delivered; your draft is kept');
    }
    if (sendingDrafts.current.get(sentSessionId) === watch) sendingDrafts.current.delete(sentSessionId);
    const stillHere = currentWindow.current === sentSessionId;
    onDraftChange?.({ attachments: attachmentsAfterSend(attachments, submittedAttachments, ok) }, sentSessionId);
    if (ok) {
      if (firstTicket && !questionReply) consumeFirst(firstTicket);
      onDraftClear?.(sentSessionId, text, watch);
      if (stillHere) setSlashDismissed(false);
    }
    if (stillHere) {
      setAttachmentSendState(ok || submittedAttachments.length === 0 ? null : 'failed');
      if (document.activeElement === document.body || document.activeElement?.closest?.('.ubar')) inputRef.current?.focus();
    }
  };

  const attach = async () => {
    if (!canType) return;
    setPlusMenuOpen(false);
    const files = await window.harbor.session.pickFiles().catch(() => null);
    if (!files?.length) return;
    const picked = fileAttachmentsFromPaths(files);
    setAttachments((current) => [...current, ...picked]);
    setAttachmentSendState(null);
    inputRef.current?.focus();
  };

  const attachFolder = async () => {
    if (!canType) return;
    setPlusMenuOpen(false);
    const folder = await window.harbor.session.pickFolder().catch(() => null);
    if (!folder) return;
    setText((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${folder} `);
    inputRef.current?.focus();
  };

  const stopVoiceRecording = () => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  };

  const startVoiceRecording = async () => {
    setPlusMenuOpen(false);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceState({ phase: 'error', message: 'Microphone recording is unavailable on this device.' });
      return;
    }
    const attempt = (recordAttemptRef.current += 1);
    const recordingSessionId = session?.id || null;
    setVoiceState({ phase: 'requesting', message: 'Requesting microphone…' });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // The bar unmounted (rail switched) or a stop/restart happened while the
      // permission prompt was open: this attempt is stale, so stop the stream
      // rather than open a mic with nothing left to close it.
      if (recordAttemptRef.current !== attempt) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      recordingStreamRef.current = stream;
      recordSessionIdRef.current = recordingSessionId;
      const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
        .find((type) => MediaRecorder.isTypeSupported?.(type));
      const recorder = preferred ? new MediaRecorder(stream, { mimeType: preferred }) : new MediaRecorder(stream);
      const chunks = [];
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => { if (event.data?.size) chunks.push(event.data); };
      // This recorder's own facts, captured so a LATER attempt cannot poison
      // them: its attempt token, the session it is recording, and whether it
      // failed (2026-09-03). `mine()` is true only while THIS attempt is still
      // the current one.
      const mine = () => recordAttemptRef.current === attempt;
      let recorderFailed = false;
      // Only clear the shared refs when they still point at THIS recorder and
      // stream; a late callback from an older recorder must not null the slots a
      // newer one just took.
      const releaseSlots = () => {
        if (recorderRef.current === recorder) recorderRef.current = null;
        if (recordingStreamRef.current === stream) recordingStreamRef.current = null;
      };
      recorder.onerror = () => {
        recorderFailed = true;
        stream.getTracks().forEach((track) => track.stop());
        releaseSlots();
        // A stale recorder's error must not stomp a newer recording's UI.
        if (mine()) setVoiceState({ phase: 'error', message: 'Microphone recording failed.' });
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        releaseSlots();
        // A FAILED or SUPERSEDED recorder does no transcription (so a partial
        // clip never reaches Whisper and never spends) and touches no shared UI:
        // a newer attempt owns the mic, the state, and the draft now (2026-09-03).
        if (recorderFailed || !mine()) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (!blob.size) {
          setVoiceState({ phase: 'error', message: 'Recording was empty; nothing was transcribed.' });
          return;
        }
        setVoiceState({ phase: 'transcribing', message: 'Transcribing recording…' });
        try {
          const result = await window.harbor.whisper.transcribe({
            buffer: await blob.arrayBuffer(),
            mimeType: blob.type,
          });
          if (!result?.ok) throw new Error(result?.reason || 'Whisper transcription failed.');
          // The transcript belongs to the session that was recording, captured in
          // THIS closure (never the shared ref, which a newer attempt may have
          // overwritten), appended to that session's LATEST draft even if the rail
          // has since switched away. appendSessionDraft reads the current text for
          // that id; the liveDraftRef path is the fallback when the prop is absent.
          if (appendSessionDraft && recordingSessionId) {
            appendSessionDraft(recordingSessionId, result.text);
          } else {
            const { text: current, onDraftChange: patchDraft } = liveDraftRef.current;
            patchDraft?.({ text: appendTranscription(current, result.text) });
          }
          if (mine()) { setVoiceState({ phase: 'idle', message: '' }); inputRef.current?.focus(); }
        } catch (error) {
          if (mine()) setVoiceState({ phase: 'error', message: error?.message || 'Whisper transcription failed.' });
        }
      };
      recorder.start();
      setVoiceState({ phase: 'recording', message: 'Recording. Press to stop.' });
    } catch (error) {
      recordingStreamRef.current?.getTracks?.().forEach((track) => track.stop());
      recordingStreamRef.current = null;
      const denied = error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError';
      setVoiceState({
        phase: 'error',
        message: denied ? 'Microphone permission was denied.' : `Microphone unavailable: ${error?.message || 'could not start recording'}`,
      });
    }
  };

  const toggleVoiceRecording = () => {
    // STOPPING is always allowed, starting is not. The composer can become
    // untypeable mid-recording (another client takes terminal control, the
    // session turns read-only), and when that disabled the button it left the
    // microphone open with nothing able to close it.
    if (voiceState.phase === 'recording') stopVoiceRecording();
    else if (canType && !['requesting', 'transcribing'].includes(voiceState.phase)) startVoiceRecording();
  };

  // A recording must never outlive the bar. Switching the rail to Tasks, Notes,
  // Board or Files unmounts the whole Stage, and without this the MediaRecorder
  // and its microphone stream stayed live with the OS recording indicator on and
  // nothing left in the tree that could stop them. Stopping the recorder rather
  // than only its tracks lets the transcription still land in the draft, which
  // is where the user will look for it when they come back.
  useEffect(() => () => {
    recordAttemptRef.current += 1;
    try { if (recorderRef.current?.state === 'recording') recorderRef.current.stop(); } catch { /* already stopped */ }
    for (const track of recordingStreamRef.current?.getTracks?.() || []) {
      try { track.stop(); } catch { /* already stopped */ }
    }
  }, []);

  const paste = async (event) => {
    if (!canType) return;
    const items = Array.from(event.clipboardData?.items || []);
    const { imageItem, readClipboardImage } = classifyPasteItems(items);
    let savedPath = null;
    let thumbDataUri = null;
    if (imageItem) {
      event.preventDefault();
      const file = imageItem.getAsFile();
      if (!file) return;
      const ext = file.type === 'image/jpeg' ? 'jpg' : 'png';
      const buffer = await file.arrayBuffer();
      thumbDataUri = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      });
      savedPath = await window.harbor.clipboard.saveImage({ buffer, ext }).catch(() => null);
    } else if (readClipboardImage) {
      event.preventDefault();
      savedPath = await window.harbor.clipboard.readImage().catch(() => null);
    } else {
      return;
    }
    if (!savedPath) return;
    setAttachments((current) => [...current, imageAttachment(savedPath, thumbDataUri)]);
    setAttachmentSendState(null);
    inputRef.current?.focus();
  };

  // Open a pending attachment to look at it. The data URI captured at paste
  // time IS the full image, so a pasted or dropped file previews with no round
  // trip; an attachment that has none (the Electron clipboard path, and any
  // draft restored from localStorage, which persists paths and not bytes) is
  // read back off disk through the allowlisted channel. An image that cannot be
  // read still OPENS, saying so, rather than the click doing nothing.
  useEffect(() => {
    const start = ({ detail }) => {
      if (session?.id && detail?.src) setPreview({ ...detail, sessionId: session.id });
    };
    window.addEventListener('harbor-mark-picture', start);
    return () => window.removeEventListener('harbor-mark-picture', start);
  }, [session?.id]);

  const openAttachmentPreview = async (attachment, index) => {
    const plan = attachmentPreviewPlan(attachment.markup ? imageAttachment(attachment.markup.source)
      : attachment.kind === 'file' ? imageAttachment(attachment.path) : attachment);
    if (!plan) return;
    setPreview({ ...plan, path: attachment.path, index, sessionId: session.id,
      original: attachment.kind === 'file' ? null : plan.path, initial: attachment.markup?.marks });
    if (!plan.needsFetch) return;
    const src = await window.harbor.clipboard.imageDataUri?.({ path: plan.path }).catch(() => null);
    // Guarded on the path: the user can click a different chip (or send) while
    // this read is in flight, and a late answer must not overwrite what is now
    // on screen.
    setPreview((current) => (current && current.path === attachment.path ? { ...current, src: src || null } : current));
  };

  // A preview must not outlive the thing it is previewing: sending or removing
  // the attachment closes it, so the overlay can never show an image the draft
  // no longer has.
  useEffect(() => {
    if (!preview?.path) return;
    if (!attachments.some((attachment) => attachment.path === preview.path)) setPreview(null);
  }, [attachments, preview]);

  const togglePlusSection = (key) => {
    setPlusExpanded((current) => ({ ...current, [key]: !current[key] }));
  };

  const togglePlusMenu = () => {
    if (!canType && !liveVoice) return;
    if (!plusMenuOpen && attachRef.current) {
      const rect = attachRef.current.getBoundingClientRect();
      setPlusMenuPos({ bottom: window.innerHeight - rect.top + 8, right: window.innerWidth - rect.right });
      setPlusCmdSearch('');
    }
    setPlusMenuOpen((open) => !open);
  };

  // Insert-not-send: slash commands, skills, and the ultracode keyword go into
  // the composer draft for Pat to review; they NEVER auto-send.
  const insertDraft = (snippet) => {
    setText((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${snippet}`);
    setPlusMenuOpen(false);
    inputRef.current?.focus();
  };

  const displayTitle = session
    ? (session.isChildTask && session.childTitle ? session.childTitle : session.title)
    : null;
  const ctxPct = typeof header?.contextPct === 'number' ? Math.round(header.contextPct) : null;
  const phaseText = sendState?.phase === 'error'
    ? `failed: ${sendState.detail || 'send error'}`
    : sendState?.phase === 'cancelled'
      ? sendState.detail || 'Queued message cancelled'
    : pending
      ? sendState.detail || PHASE_TEXT[sendState.phase]
      // A finished resume used to clear the line to nothing, so the only
      // feedback for "Resume" was a flicker and then silence, which reads as a
      // dead button (2026-07-25). A terminal phase that carries a detail
      // says what happened; index.jsx clears it after 2.5s.
      : sendState?.phase === 'sent' && sendState.detail
        ? sendState.detail
        : null;
  // The handoff chain reports through the same status slot; a live send phase
  // (which the chain's own sends produce) outranks the chain summary.
  const chainText = describeChain(handoffChain);
  const chainActive = handoffChain?.status === 'active';
  const handoffDisabledReason = !session ? 'No session selected'
    : (session.provider || 'claude') !== 'claude' ? 'Automatic compaction is available in Claude sessions'
      : !canType ? disabledReason
        : externalLive ? 'This session is running outside Harbor; send it a message to adopt it first'
          : chainActive ? 'A handoff chain is already running in this session'
            // A prompt holds its turn open, so waiting reads as working too;
            // the prompt is the one that needs you.
            : header?.blocked ? 'Answer the question in the window first'
              : header?.working ? 'Wait for the current turn to finish'
                : null;
  const runHandoffChain = () => {
    if (handoffDisabledReason) return;
    onHandoffChain?.();
  };
  // What the Commands list does at once (until 2027-01-01 in the + menu, which is for what goes into a message).
  // The two wifi messages go to other sessions, so they are there whatever the selected one can take.
  const barActions = [
    onSayAll && { id: 'say-wifi', label: 'Losing wifi', icon: <IconWifiOff />, run: () => onSayAll('wifi'),
      title: 'Tell the sessions you tick to get to a safe stopping point' },
    onSayAll && { id: 'say-back', label: "I'm back", icon: <IconWifi />, run: () => onSayAll('back'),
      title: 'Tell the sessions you tick to check what died and carry on' },
    ...(canType && caps ? availableWorkflows : []).map(({ id, label, slash }) => ({ id: 'workflow-' + id, label, icon: <IconWorkflow />,
      run: () => onRunWorkflow(id), title: 'Opens a new window and runs ' + (slash || label) })),
    session && (session.provider || 'claude') === 'claude' && { id: 'handoff', icon: <IconHandoff />, run: runHandoffChain,
      label: chainActive ? 'Handoff running…' : 'Handoff and compact', disabled: Boolean(handoffDisabledReason),
      title: handoffDisabledReason || 'Runs /handoff, then /compact, then /pickup in this session' },
  ].filter(Boolean);
  const projectName = session?.project || '~';
  const provider = providerIdentity(session?.provider);
  const displayModel = header?.model || providerModel(session?.model, session?.modelLabel);
  // The session a message goes to, and the way to another open one without leaving the box.
  const destRef = useRef(null);
  const [destPos, setDestPos] = useState(null);
  useEffect(() => {
    if (!destPos) return undefined;
    const close = (event) => { if (event.type === 'resize' || event.key === 'Escape') { event.stopPropagation(); setDestPos(null); } };
    window.addEventListener('keydown', close, true);
    window.addEventListener('resize', close);
    return () => { window.removeEventListener('keydown', close, true); window.removeEventListener('resize', close); };
  }, [destPos]);
  const toggleDest = () => {
    if (destPos || !mentionSessions || tiles.length < 2) { setDestPos(null); return; }
    const box = destRef.current.getBoundingClientRect();
    setDestPos({ left: Math.max(8, Math.min(box.left, window.innerWidth - 388)), bottom: window.innerHeight - box.top + 8, width: 380 });
  };
  // The session's own effort backs the header up, so a window with no
  // transcript yet still shows what it was launched with (the tile header has
  // always done this; the bar had not).
  const curEffort = header?.effort || session?.effort || null;

  const currentCaps = caps?.sessionId && caps.sessionId !== session?.id ? null : caps;
  const allCommands = useMemo(() => commandRows(currentCaps), [currentCaps]);
  const plusQ = plusCmdSearch.trim().toLowerCase();
  const plusFilteredCommands = plusQ
    ? allCommands.filter((c) => c.name.toLowerCase().includes(plusQ)
      || (c.description || '').toLowerCase().includes(plusQ))
    : allCommands;

  // Recognition runs over the WHOLE draft (see slash-tokens.cjs): the leading
  // token keeps command-intent semantics, a known command later in the text
  // (the /quality-at-the-end pattern) recolors too, and only the token still
  // being typed at the end of the draft drives the popup.
  const knownCommandNames = useMemo(() => commandNames(allCommands), [allCommands]);
  const draftSlashTokens = useMemo(() => parseSlashTokens(text), [text]);
  const activeSlash = useMemo(
    () => activeSlashToken(text, draftSlashTokens),
    [text, draftSlashTokens],
  );
  const chrome = useMemo(
    () => slashChrome(draftSlashTokens, knownCommandNames, text),
    [draftSlashTokens, knownCommandNames, text],
  );
  const slashMatches = useMemo(
    () => slashMatchesFor(activeSlash, allCommands),
    [activeSlash, allCommands],
  );
  // The command is "set" once it is fully recognized with no sibling left to
  // disambiguate; the popup closes (terminal / Claude Code behavior), leaving
  // the recolored, committed command in the input. Typing past the name (a
  // space) ends the active token, which closes the popup the same way.
  const slashSet = readyCommand(activeSlash, slashMatches, text);
  const slashOpen = Boolean(activeSlash && canType && !slashDismissed && slashMatches.length > 0 && !slashSet);
  const recall = useRecall(session?.id, text, attachments,
    Boolean(!canType || questionReply || header?.blocked || plusMenuOpen || preview || slashOpen || mentionOpen || connectionsOpen), onDraftChange);
  // One word at a time, in the room kept for it beside the buttons: never in the text's own row.
  const phaseNote = questionReplyError || phaseText || recall.notice || chainText || sendNowHint?.status || null;
  const noteFailed = Boolean(questionReplyError) || sendState?.phase === 'error' || handoffChain?.status === 'failed';
  const activeSlashKey = activeSlash ? `${activeSlash.start}:${activeSlash.token}` : null;

  useEffect(() => {
    setSlashHighlight(0);
    setSlashDismissed(false);
  }, [activeSlashKey]);

  useEffect(() => {
    // inputRef is the editor's imperative handle, not a DOM node, so the
    // element has to be asked for explicitly (live-caught 2026-07-26: calling
    // getBoundingClientRect straight on the handle threw inside the effect and
    // the slash popup simply never positioned, so it never appeared).
    const element = inputRef.current?.element;
    if ((!slashOpen && !mentionOpen) || !element) {
      setSlashPos(null);
      return;
    }
    const rect = (slashOpen && element.closest('.field') || element).getBoundingClientRect();
    setSlashPos({
      left: Math.min(rect.left, window.innerWidth - 288),
      bottom: window.innerHeight - (element.closest('.field')?.querySelector('.compose-attachments')?.getBoundingClientRect().top || rect.top) + 6,
      width: Math.max(rect.width, 280),
    });
  }, [slashOpen, mentionOpen, text]);
  useEffect(() => { chosenRow.current?.scrollIntoView({ block: 'nearest' }); }, [choice, slashPos]);

  const lastPick = useRef('');
  const applyCommand = (next) => {
    setText(next);
    setSlashDismissed(true);
    setSlashHighlight(0);
    inputRef.current?.focus();
  };

  const completeSlash = command => {
    const next = chooseCommand(text, activeSlash, command);
    const prefix = commandText(command);
    if (next.startsWith(prefix + ' ')) lastPick.current = prefix;
    applyCommand(next);
  };
  return (
    <div className="ubar" data-answering={session?.claudeLine && session.agentStatus === 'blocked' && !text ? 'true' : undefined}>
      {questionReply ? <div className="question-reply-banner" role="status">
        <span>Replying to {askerOf(questionReply)}&apos;s questions</span>
        <button type="button" onClick={() => replyStore.cancel(session.id)}>Cancel reply</button>
      </div> : null}
      <div ref={screenSlot} />
      <div className="ubar-row">
        <div className={`field${canType ? '' : ' off'}`}>
          <div className="compose-stack">
            {attachments.length ? (
              <div className="compose-attachments" aria-label="Pending attachments">
                {attachments.map((attachment, index) => (attachmentKind(attachment) === 'file' ? (
                  <div className="file-chip" key={`${attachment.path}-${index}`} title={attachment.path}>
                    <span className="file-chip-glyph" aria-hidden="true">▤</span>
                    {/\.(png|jpe?g|webp|gif|bmp)$/i.test(attachment.path)
                      ? <button type="button" className="file-chip-name" title="Mark up" onClick={() => openAttachmentPreview(attachment, index)}>{attachment.basename}</button>
                      : <span className="file-chip-name">{attachment.basename || attachment.path}</span>}
                    <button
                      type="button"
                      className="image-chip-remove file-chip-remove"
                      aria-label={`Remove file attachment ${attachment.basename || index + 1}`}
                      title="Remove file"
                      onClick={() => {
                        setAttachments((current) => removeAttachmentAt(current, index));
                        setAttachmentSendState(null);
                      }}
                    >
                      <CloseMark size={10} />
                    </button>
                  </div>
                ) : (
                  <div className="image-chip" key={`${attachment.path}-${index}`}>
                    {/* The thumbnail is the button: a chip whose only control
                        was its '×' meant the sole thing a click could do was
                        delete the image. Nested buttons are invalid, so the
                        remove control stays a sibling on top rather than a
                        child of this one. */}
                    <button
                      type="button"
                      className="image-chip-open"
                      aria-label={`Preview image attachment ${index + 1}`}
                      title="Click to preview"
                      onClick={() => openAttachmentPreview(attachment, index)}
                    >
                      {attachment.thumbDataUri
                        ? <img src={attachment.thumbDataUri} alt="Pending attachment preview" />
                        : <span aria-hidden="true">▧</span>}
                    </button>
                    <button
                      type="button"
                      className="image-chip-remove"
                      aria-label={`Remove image attachment ${index + 1}`}
                      title="Remove image"
                      onClick={() => {
                        setAttachments((current) => removeAttachmentAt(current, index));
                        setAttachmentSendState(null);
                      }}
                    >
                      <CloseMark size={10} />
                    </button>
                  </div>
                )))}
                {attachmentSendState ? (
                  <span className={`attachment-send-state ${attachmentSendState}`} role="status">
                    {attachmentSendState === 'sending' ? 'Sending attachments…' : 'Send failed · attachments kept for retry'}
                  </span>
                ) : null}
              </div>
            ) : null}
            <div className="compose-input-wrap">
              <div className={`ubar-input-stack${chrome.active ? (chrome.valid ? ' slash-valid' : ' slash-invalid') : ''}`}
                onBeforeInputCapture={(event) => sendingDrafts.current.get(session?.id || null)?.over(event.currentTarget)}
                onPasteCapture={(event) => sendingDrafts.current.get(session?.id || null)?.over(event.currentTarget)}>
                <ComposeEditor
                  sessionId={session?.id}
                  ref={inputRef}
                  value={text}
                  onChange={setText}
                  onMention={next => { changeMention(next); highlight(-1); }}
                  onSubmit={submit}
                  onPasteImage={paste}
                  disabled={!canType}
                  placeholder={placeholder}
                  ariaInvalid={chrome.active && !chrome.valid}
                  formatOpen={formatOpen}
                  knownCommandNames={knownCommandNames}
                  onKeyDown={(e) => {
                    recall.navigate(e);
                    if (e.defaultPrevented) return;
                    if (mentionOpen && !e.nativeEvent.isComposing) {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        changeMention(null);
                        return;
                      }
                      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                        e.preventDefault();
                        const delta = e.key === 'ArrowUp' ? -1 : 1;
                        const index = choice < 0 && !mention.query && delta > 0 ? -1 : Math.max(0, choice);
                        highlight((index + delta + candidates.length) % candidates.length);
                        return;
                      }
                      if (e.key === 'Enter' && !e.shiftKey && (mention.query || choice >= 0)) {
                        e.preventDefault();
                        pickMention(candidates[choice] || candidates[0]);
                        return;
                      }
                      if (['Enter', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'].includes(e.key)) changeMention(null);
                    }
                    // Tab on an empty draft takes Claude's suggestion, the same
                    // key the CLI and the desktop app use; Enter then sends it.
                    if (!slashOpen && e.key === 'Tab' && !e.shiftKey && shownSuggestion && !text) {
                      e.preventDefault();
                      setText(shownSuggestion);
                      return;
                    }
                    // The slash popup gets first refusal on these keys; the
                    // editor checks defaultPrevented before doing anything of
                    // its own, so Enter still submits when no popup is open.
                    if (!slashOpen) return;
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setSlashHighlight((current) => (current + 1) % slashMatches.length);
                      return;
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setSlashHighlight((current) => (current - 1 + slashMatches.length) % slashMatches.length);
                      return;
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setSlashDismissed(true);
                      return;
                    }
                    if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey) {
                      e.preventDefault();
                      if (e.repeat || e.nativeEvent?.isComposing) return;
                      const pick = slashMatches[slashHighlight] || slashMatches[0];
                      // Enter on /mcp runs it, and /mcp is Harbor's panel; Tab
                      // still only completes the token.
                      if (pick?.name === '/mcp' && e.key === 'Enter' && connectionsModel.hasPanel(session?.provider) && !readOnly
                        && connectionsModel.isBareMcpCommand(pick.name) && attachments.length === 0 && /^\s*\/[a-z]*\s*$/i.test(text)) {
                        onDraftClear?.(session.id);
                        setConnectionsOpen(true);
                        return;
                      }
                      if (pick) completeSlash(pick);
                    }
                  }}
                />
              </div>
              {/* The VALID/UNKNOWN pill used to sit here. Removed 2026-07-27 at
                  user request (its alignment was broken, and it was not needed
                  anyway): it was a third copy of a signal already carried by the
                  slash token's own colour (the CSS Custom Highlight, green for
                  known, red for unknown) and by the coloured inset line under
                  the input, and its own box was the misalignment, sitting flush
                  to the bottom of a flex-end row whose other controls all ride
                  9px up. The validity signal itself is untouched. */}
            </div>
          </div>
          <div className="compose-acts">
            <button
              ref={attachRef}
              type="button"
              className={`attach${plusMenuOpen ? ' open' : ''}`}
              title="Files, comment, use screen, voice, send later…"
              onClick={togglePlusMenu}
              disabled={!canType && !liveVoice}
              aria-expanded={plusMenuOpen}
              aria-haspopup="menu"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
            </button>
              <button
                type="button"
                className={`compose-format-toggle${formatOpen ? ' on' : ''}`}
                aria-label={formatOpen ? 'Hide formatting options' : 'Show formatting options'}
                aria-pressed={formatOpen}
                title="Format text (bold, lists, quotes, code)"
                onClick={toggleFormatBar}
                disabled={!canType}
              >
                {/* The Teams "Aa with a pen" mark: a formatting affordance
                    reads faster as letterforms than as an abstract glyph. */}
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 17 7 7l4 10M4.2 14h5.6M20.2 11.6V17M20.2 14.3a2.7 2.7 0 1 1-5.4 0 2.7 2.7 0 0 1 5.4 0Z" />
                </svg>
              </button>
          {/* Both buttons draw real icons rather than the bare glyphs they used to
              (↑ and ■). The send glyph inherited a near-black colour on a blue
              gradient, which looked cheap (2026-07-27); a white
              stroked mark reads as a button at 40px and matches the mic and format
              controls, which have been SVGs all along. */}
          {showStop ? (
            <button
              type="button"
              className="send stop"
              aria-label={sendNowHint ? sendNowHint.stopTitle : 'Stop current turn'}
              title={sendNowHint ? sendNowHint.stopTitle : 'Stop current turn (Esc)'}
              onClick={onInterrupt}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
              </svg>
            </button>
          ) : (
            <button
              type="button"
              className="send"
              aria-label="Send"
              title={questionReply ? `Reply to ${askerOf(questionReply)}'s questions (Enter)` : 'Send to the selected session (Enter)'}
              onClick={submit}
              disabled={!canType}
            >
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="12" y1="19.5" x2="12" y2="5.5" />
                <polyline points="5.5,12 12,5.5 18.5,12" />
              </svg>
            </button>
          )}
          </div>
        </div>
      </div>
      {/* Under the box, one thin line: the chat it goes to, a passing note about it, and the model. */}
      <div className="compose-line">
              {session ? <button ref={destRef} type="button" className={`ustat-title${destPos ? ' open' : ''}`} title={`Goes to ${projectName} · ${displayTitle}`}
                aria-haspopup="menu" aria-expanded={Boolean(destPos)} onMouseDown={(event) => event.preventDefault()} onClick={toggleDest}>
                <ProjectIcon label={session.project} iconClass="pj-icon" dotClass="pjdot" />
                <span className="ustat-pj-name">{displayTitle}</span>
                <Caret />
              </button> : <span className="ustat-title">Select a session</span>}
            {/* Whatever comes and goes while a person types stands here, in room that is always kept for it: a
                recording, a word about the last send, the command a new session starts with, Resume. */}
            <div className={`ubar-status${noteFailed ? ' err' : ''}`}>
              {['recording', 'requesting', 'transcribing'].includes(voiceState.phase) ? (
                <button type="button" className={`compose-mic ${voiceState.phase}`} title={voiceState.message}
                  aria-label={voiceState.phase === 'recording' ? 'Stop voice recording' : voiceState.message}
                  onClick={toggleVoiceRecording} disabled={voiceState.phase !== 'recording'}>
                  <IconMic /><span role="status">{{ recording: 'Stop recording', requesting: 'Starting…', transcribing: 'Transcribing…' }[voiceState.phase]}</span>
                </button>
              ) : outsideGemini && !phaseNote ? <span className="ustat-phase" role="status">Gemini may be open elsewhere</span>
                : phaseNote ? <span className="ustat-phase" role="status" title={phaseNote}>{phaseNote}</span>
                : voiceState.message ? (
                  <button type="button" className="compose-mic error" title={`${voiceState.message} Press to close.`}
                    onClick={() => setVoiceState({ phase: 'idle', message: '' })}>
                    <span role="status">{voiceState.message}</span><CloseMark size={10} />
                  </button>
                ) : startWith ? <button type="button" className="first-command"
                  title="Turn off for this session" onClick={() => { consumeFirst(firstTicket); inputRef.current?.focus(); }}>
                  <span>Starts with {startWith}</span> <CloseMark size={10} />
                </button> : null}
            {dead && !nonClaudeDead && canType ? (
              <button
                type="button"
                className="resume-chip"
                onClick={() => { if (firstTicket) consumeFirst(firstTicket); onResume(); }}
                disabled={pending}
                title={ctxPct != null && ctxPct >= 72
                  ? `Context is at ${ctxPct}%: ${(session?.provider || 'claude') === 'claude' ? 'Claude will auto-compact when this resumes (short delay, summarized history)' : 'near its limit, so this session may be summarized soon after it resumes'}`
                  : 'Resume without sending a message'}
              >
                {pending ? PHASE_TEXT[sendState.phase] || 'one moment…' : (ctxPct != null && ctxPct >= 72 && !phaseNote && (session?.provider || 'claude') === 'claude' ? 'Resume · will compact' : 'Resume')}
              </button>
            ) : null}
            </div>
              {session && <ScreenControl key={'screen-' + session.id} session={session} slot={screenSlot} working={pending || atWork} onReady={setScreenReady}
                compact={!canType || !!questionReply || !mentionSessions} micBusy={['recording', 'requesting', 'transcribing'].includes(voiceState.phase)} />}
              <SharedCommands key={session?.id} lastPick={lastPick} commands={canType && !questionReply ? currentCaps?.sharedCommands : undefined}
                byUse={currentCaps?.commandsByUse} actions={barActions} text={text}
                onOpen={() => setSlashDismissed(true)} onPick={applyCommand} />
              {session ? (
                <button
                  type="button"
                  className={`model model-chip mswitch tone-${displayModel?.tone || 'other'}`}
                  onClick={() => onOpenConfig(insertDraft)}
                  title="Model, effort, permissions, plugins, and slash commands for this session"
                >
                  <img className="logomk" src={provider.logo} alt="" aria-hidden="true" />
                  <span className="model-name">{modelNames.besideLogo(displayModel?.name, session.provider) || provider.label}</span>
                  {curEffort ? <span className="eff">{EFFORT_LABEL[curEffort] || curEffort}</span> : null}
                  {planInChip(session.provider) && session.home ? (
                    <ProfileBadge profileId={session.home} profiles={profiles} className="model-acct" />
                  ) : null}
                  <span className="mswitch-caret" aria-hidden="true"><Caret /></span>
                </button>
              ) : null}
      </div>
      {liveVoice && (liveVoice.phase !== 'idle' || liveVoice.activity.length > 0) ? (
        <div className={`live-voice-bar ${liveVoice.phase}`} role="status">
          <span className="live-voice-dot" aria-hidden="true" />
          <span className="live-voice-label">
            {liveVoice.phase === 'connecting' ? 'connecting voice…'
              : liveVoice.phase === 'error' ? (liveVoice.message || 'voice failed')
                : liveVoice.phase === 'live' ? `live · ${liveVoice.voice}` : 'voice ended'}
          </span>
          {['connecting', 'live'].includes(liveVoice.phase) ? <button type="button" className="live-voice-end" onClick={liveVoice.toggle}>End</button> : null}
          {/* What the agent HEARD and DID. A spoken action must never be
              invisible: this is where a mis-hear becomes obvious. */}
          {liveVoice.activity.slice(-3).map((item) => (
            <span key={item.at} className={`live-voice-act ${item.kind}`}>
              <b>{item.kind === 'you' ? 'you' : item.kind === 'voice' ? 'harbor' : item.kind}</b>
              {item.text.slice(0, 120)}
            </span>
          ))}
        </div>
      ) : null}
      {mentionOpen && slashPos && createPortal(
        <div className="slash-ac" style={slashPos} role="listbox" aria-label="Mention a session">
          {candidates.map((row, i) => <button key={row.id} type="button" role="option"
            aria-selected={i === Math.max(0, choice)} ref={i === choice ? chosenRow : null}
            className="switch-line" onMouseDown={e => e.preventDefault()} onClick={() => pickMention(row)}>
            <SessionLine session={row} state={stateFor(row)} age={reference.age(row.lastActiveMs)} />
          </button>)}
        </div>, document.body)}
      {destPos ? createPortal(<>
        <button type="button" tabIndex={-1} className="menu-backdrop" aria-label="Close the list of windows" onClick={() => setDestPos(null)} />
        <div className="slash-ac dest-list" style={destPos} role="menu" aria-label="Send to another window">
          {[...tiles].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0)).map((tile) => mentionSessions?.get(tile.sessionId)).filter(Boolean).map((row) => (
            <button key={row.id} type="button" role="menuitemradio" aria-checked={row.id === session?.id} className="switch-line"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => { setDestPos(null); onSelect?.(row.id); requestAnimationFrame(() => window.dispatchEvent(new Event('harbor-focus-composer'))); }}>
              <SessionLine session={row} state={stateFor(row)} age={reference.age(row.lastActiveMs)} />
            </button>
          ))}
        </div>
      </>, document.body) : null}
      {slashOpen && slashPos ? createPortal(
        <div
          className="slash-ac"
          style={{ left: slashPos.left, bottom: slashPos.bottom, width: slashPos.width }}
          role="listbox"
          aria-label="Slash command suggestions"
        >
          {slashMatches.map((command, index) => (
            <button
              key={`${command.source}:${command.name}`}
              type="button"
              role="option"
              aria-selected={index === slashHighlight}
              className={`slash-ac-row${index === slashHighlight ? ' active' : ''}`}
              title={command.description || command.name}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => completeSlash(command)}
            >
              <span className="slash-ac-name">{commandText(command)}</span>
              <span className="slash-ac-src">{SOURCE_LABEL[command.source] || command.source}</span>
              {command.description ? <span className="slash-ac-desc">{command.description}</span> : null}
            </button>
          ))}
        </div>,
        document.body,
      ) : null}
      {plusMenuOpen ? createPortal(
        <>
          <button type="button" className="menu-backdrop" aria-label="Close add menu" onClick={() => setPlusMenuOpen(false)} />
          <div
            className="plus-menu cap-menu"
            style={plusMenuPos ? { bottom: plusMenuPos.bottom, right: plusMenuPos.right } : undefined}
            role="menu"
            aria-label="Add to message"
          >
            {session && !readOnly && !questionReply && !externalLive && <button type="button" role="menuitem" className="plus-action"
              onClick={() => {
                setPlusMenuOpen(false);
                onSchedule({ sessionId: session.id, provider: session.provider, home: session.home, title: session.title || session.project,
                  text, attachments: attachments.map(({ kind, path }) => ({ kind, path })) });
              }}>Send later</button>}
            <div className="cap-sec">
              {/* Two different things: the first writes what is said into this draft, the second is a spoken
                  conversation with an agent that can read and drive the open sessions. */}
              <button type="button" className="plus-action" role="menuitem" data-act="dictate"
                title="Record voice and insert the transcription into the draft"
                onClick={() => { setPlusMenuOpen(false); toggleVoiceRecording(); inputRef.current?.focus(); }}
                disabled={(voiceState.phase !== 'recording' && !canType)
                  || ['requesting', 'transcribing'].includes(voiceState.phase)}>
                <IconMic />
                <span>{voiceState.phase === 'recording' ? 'Stop voice recording' : 'Record voice to draft'}</span>
              </button>
              {liveVoice ? (
                <>
                  <button type="button" className="plus-action" role="menuitem" data-act="live-voice"
                    title={liveVoice.message || 'Talk to Harbor and drive your sessions by voice'}
                    onClick={() => { setPlusMenuOpen(false); liveVoice.toggle(); }}>
                    <IconWaves />
                    <span>{['connecting', 'live'].includes(liveVoice.phase) ? 'End live voice' : 'Start live voice'}</span>
                  </button>
                  {/* The picker exists because the whole point of the feature was
                      to get better voices than were offered elsewhere. The
                      list is the REALTIME set; a voice cannot change mid-call
                      once audio has been emitted, so a change made while live
                      says it applies to the next one rather than silently not
                      taking. */}
                  <div className="voice-pick">
                    {(liveVoice.voices || []).map((name) => (
                      <button
                        key={name}
                        type="button"
                        role="menuitemradio"
                        aria-checked={liveVoice.voice === name}
                        className={`voice-chip${liveVoice.voice === name ? ' on' : ''}`}
                        title={liveVoice.phase === 'live'
                          ? `${name}: applies the next time you start live voice`
                          : `Use the ${name} voice`}
                        onClick={() => liveVoice.chooseVoice(name)}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  <div className="voice-pick-note">
                    {liveVoice.phase === 'live'
                      ? 'A new voice applies the next time you start live voice.'
                      : 'Talk to Harbor and drive your sessions by voice.'}
                  </div>
                </>
              ) : null}
            </div>
            {canType && ((onComment && !questionReply) || screenReady) ? <div className="cap-sec">
              {onComment && !questionReply ? <button type="button" className="plus-action" role="menuitem" data-act="comment"
                title="Pick a page or picture, mark a spot, and say what to change"
                onClick={() => { setPlusMenuOpen(false); onComment(); }}>
                <CommentIcon size={16} />
                <span>Comment on a page</span>
                <kbd>Ctrl+Shift+P</kbd>
              </button> : null}
              {screenReady ? <button type="button" className="plus-action" role="menuitem" data-act="screen" aria-haspopup="dialog"
                title="Give this agent one task in a window you pick"
                onClick={() => { setPlusMenuOpen(false); window.dispatchEvent(new CustomEvent('harbor-screen', { detail: session.id })); }}>
                <Display size={16} />
                <span>Use screen</span>
                <kbd>F9 to speak</kbd>
              </button> : null}
            </div> : null}
            {!canType ? null : capsError ? (
              <div className="cap-empty">could not read capabilities: {capsError}</div>
            ) : !caps ? (
              <div className="cap-empty">reading capabilities…</div>
            ) : (
              <>
                <div className="cap-sec">
                  <button type="button" className="plus-action" role="menuitem" onClick={attach}>
                    <IconAttach />
                    <span>Add files or photos</span>
                  </button>
                  <button type="button" className="plus-action" role="menuitem" onClick={attachFolder}>
                    <IconFolder />
                    <span>Add folder</span>
                  </button>
                </div>

                <div className={`plus-sec${plusExpanded.slash ? ' open' : ''}`}>
                  <button
                    type="button"
                    className="plus-sec-toggle"
                    aria-expanded={plusExpanded.slash}
                    onClick={() => togglePlusSection('slash')}
                  >
                    <span className="plus-sec-caret" aria-hidden="true"><Caret right={!plusExpanded.slash} /></span>
                    <span className="plus-sec-label">Slash commands</span>
                    <span className="cap-sec-count">{plusFilteredCommands.length}/{allCommands.length}</span>
                  </button>
                  {plusExpanded.slash ? (
                    <>
                      <input
                        type="text"
                        className="cap-search"
                        placeholder="Search commands, skills…"
                        value={plusCmdSearch}
                        onChange={(e) => setPlusCmdSearch(e.target.value)}
                        aria-label="Search slash commands"
                      />
                      <div className="cap-cmds">
                        {plusFilteredCommands.map((c) => (
                          <button
                            key={`plus:${c.source}:${c.name}`}
                            type="button"
                            role="menuitem"
                            className="cap-cmd"
                            title={c.description || c.name}
                            onClick={() => {
                              if (c.source === 'shared') {
                                const next = pickForDraft(text, c, lastPick.current);
                                lastPick.current = next.prefix;
                                applyCommand(next.text);
                                setPlusMenuOpen(false);
                              } else {
                                if (!text) lastPick.current = c.name;
                                insertDraft(`${c.name} `);
                              }
                            }}
                          >
                            <span className="cap-cmd-name">{commandText(c)}</span>
                            <span className="cap-cmd-src">{SOURCE_LABEL[c.source] || c.source}</span>
                            {c.description ? <span className="cap-cmd-desc">{c.description}</span> : null}
                          </button>
                        ))}
                        {plusFilteredCommands.length === 0 ? <div className="cap-note">no match</div> : null}
                      </div>
                    </>
                  ) : null}
                </div>

                <div className={`plus-sec${plusExpanded.connectors ? ' open' : ''}`}>
                  <button
                    type="button"
                    className="plus-sec-toggle"
                    aria-expanded={plusExpanded.connectors}
                    onClick={() => togglePlusSection('connectors')}
                  >
                    <span className="plus-sec-caret" aria-hidden="true"><Caret right={!plusExpanded.connectors} /></span>
                    <span className="plus-sec-label">Connectors</span>
                  </button>
                  {plusExpanded.connectors ? (
                    <>
                      {caps.mcpServers.length ? (
                        <div className="cap-mcp">
                          <span className="cap-mcp-lbl">MCP</span>
                          <span className="cap-mcp-names">{caps.mcpServers.join(', ')}</span>
                        </div>
                      ) : <div className="cap-note">no connectors</div>}
                      {(session?.provider || 'claude') === 'claude' && !readOnly ? (
                        <button type="button" className="plus-action" role="menuitem" onClick={() => { setPlusMenuOpen(false); setConnectionsOpen(true); }}>
                          <span>Manage connections…</span>
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </div>

                <div className={`plus-sec${plusExpanded.plugins ? ' open' : ''}`}>
                  <button
                    type="button"
                    className="plus-sec-toggle"
                    aria-expanded={plusExpanded.plugins}
                    onClick={() => togglePlusSection('plugins')}
                  >
                    <span className="plus-sec-caret" aria-hidden="true"><Caret right={!plusExpanded.plugins} /></span>
                    <span className="plus-sec-label">Plugins</span>
                  </button>
                  {plusExpanded.plugins ? (
                    caps.plugins.length ? (
                      <div className="cap-plugins">
                        {caps.plugins.map((p) => (
                          <div key={`plus:${p.name}@${p.marketplace}`} className={`cap-plugin${p.enabled ? '' : ' off'}`} title={`${p.name}@${p.marketplace}${p.version ? ` (${p.version})` : ''}`}>
                            <span className="cap-plugin-dot" aria-hidden="true" />
                            <span className="cap-plugin-name">{p.name}</span>
                            <span className="cap-plugin-state">{p.enabled ? 'on' : 'off'}</span>
                          </div>
                        ))}
                      </div>
                    ) : <div className="cap-note">No plugins reported</div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </>,
        document.body,
      ) : null}
      {preview ? (
        <ImagePreview {...preview} onSave={picture => onDraftChange(current => ({
          attachments: preview.path ? current.attachments.map((a, i) =>
            i === preview.index && a.path === preview.path ? picture : a) : [...current.attachments, picture],
        }), preview.sessionId)} onClose={() => { setPreview(null); inputRef.current?.focus(); }} />
      ) : null}
      {connectionsOpen && session ? (
        <ConnectionsPanel
          session={session}
          pane={pane}
          planLabel={profiles.find((p) => p.id === session.home)?.label || null}
          onClose={() => { setConnectionsOpen(false); inputRef.current?.focus(); }}
        />
      ) : null}
    </div>
  );
}
