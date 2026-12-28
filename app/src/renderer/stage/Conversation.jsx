import { markPicture } from './ImagePreview.jsx';
import work from './work.cjs';
import { LiveLine, Additions, Evidence } from './Work.jsx';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CloseMark } from '../Marks.jsx';
import { createPortal } from 'react-dom';
import { PeerMessage } from './PeerMessage.jsx';
import tools from './conversation-tools.cjs';
import { Markdown } from './md.jsx';
import turnMeta from './turn-meta.cjs';
import { useEarlier } from './use-earlier.js';
import { EarlierButton } from './EarlierButton.jsx';
import messageTimes from './message-time.cjs';
import turnCards from './turn-cards.cjs';
import { TaskCard } from './TaskCard.jsx';
import { EditsCard } from './EditsCard.jsx';
import points from './session-reference.cjs';
import stepRows from './step-rows.cjs';
import { StepGroup, StepRow, StepSource, useOpenRows } from './StepRows.jsx';
import { CopyMessage, JumpToLatest, useAwayFromLatest, useSinceLine } from './ReplyTools.jsx';
import { useConversationScroll } from './use-conversation-scroll.js';
import { clipboardImageDataURL } from '../image-clipboard.js';
import copyFlavors from './copy-flavors.cjs';
import sinceLine from './since-line.cjs';
import './conversation-image-copy.css';

const { turnMetaLabel, queueStateLabel } = turnMeta;
const { groupSteps } = stepRows;
const { placeTurnCards, cardsAfterItem } = turnCards;
// `currentDay` turns at local midnight (one shared timer), so a time label
// gains its "Yesterday" when the day turns instead of when the session next writes.
const { messageTime, subscribeDay, currentDay } = messageTimes;

// The designed conversation surface (Slate): user bubbles, assistant prose,
// tool-action rows, and the working shimmer. Pure presentation; blocks arrive
// parsed from the main-process transcript tailer. Where the window stays
// scrolled is use-conversation-scroll.js; every top-level row carries a
// `data-anchor` so a window reading history can be put back on its message.

function MessageTime({ ts, className = 'conv-time', spent = null }) {
  const time = messageTime(ts);
  if (!time) return null;
  // data-copy="skip": a copied reply is the reply, not its clock (copy-flavors.cjs).
  return <time className={className} dateTime={time.iso} title={spent ? `${time.title} · ${spent}` : time.title} data-copy="skip">{time.label}</time>;
}

// How much room a message's last line keeps for its time, or for the two buttons that take its place (step-rows.css).
const clock = (ts) => ({ '--clock': `${Math.round(Math.max(40, (messageTime(ts)?.label.length || 0) * 5.6)) + 8}px` });

function ImageLightbox({ src, alt, onClose }) {
  const copyRun = useRef(0);
  const resetTimer = useRef(null);
  const [copyStatus, setCopyStatus] = useState('Copy');
  useEffect(() => () => {
    copyRun.current++;
    clearTimeout(resetTimer.current);
  }, [src]);

  const copyImage = async (event) => {
    event.stopPropagation();
    const run = ++copyRun.current;
    clearTimeout(resetTimer.current);
    setCopyStatus('Copying');
    let label = 'Copy failed';
    try {
      const dataURL = await clipboardImageDataURL(src);
      if (copyRun.current !== run) return;
      const result = await window.harbor?.clipboard?.writeImage?.({ dataURL });
      if (result?.ok) label = 'Copied';
    } catch { /* A decode or clipboard failure is shown on the button. */ }
    if (copyRun.current !== run) return;
    setCopyStatus(label);
    resetTimer.current = setTimeout(() => setCopyStatus('Copy'), 1500);
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="conv-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Image preview"
      onClick={onClose}
    >
      {window.harbor?.clipboard?.saveImage && <button type="button" className="conv-lightbox-copy" style={{ right: 126 }}
        onClick={e => { e.stopPropagation(); onClose(); markPicture(src, alt); }}>Mark up</button>}
      <button type="button" className="conv-lightbox-copy" onClick={copyImage}
        disabled={copyStatus === 'Copying'} aria-live="polite">{copyStatus}</button>
      <img className="conv-lightbox-img" src={src} alt={alt} onClick={(e) => e.stopPropagation()} />
    </div>,
    document.body,
  );
}

// Transcript images arrive as references ({ mediaType, id, size }); the bytes
// come from main through the harbor-image:// protocol only when an image is drawn (src/main/providers/image-store.js).
const transcriptImageSrc = (img) => img?.dataUri || (img?.id ? `harbor-image://img/${img.id}` : '');

// An image the store no longer holds (evicted, or the app restarted under an
// open window) says so instead of drawing a broken-image icon.
const PictureSession = React.createContext(null);
function ConvImage({ img, onImageLoad, onView }) {
  const sessionId = React.useContext(PictureSession);
  const [gone, setGone] = useState(false);
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  if (gone) return <button className="conv-reload" type="button" disabled={busy} onClick={async () => {
    setBusy(true);
    const answer = await window.harbor.panel.read({ action: 'picture', sessionId, id: img.id }).catch(() => null);
    retry((n) => n + 1);
    if (answer?.ok || img.name) setGone(false);
    setBusy(false);
  }}>{busy ? 'Reading…' : attempt ? 'Picture unavailable. Try again' : 'Show picture'}</button>;
  const src = transcriptImageSrc(img) + (attempt ? '?read=' + attempt : '');
  return <button type="button" className="conv-img-btn" onClick={() => onView({ ...img, dataUri: src })} aria-label="View image full size">
    <img className="conv-img" src={src} alt="" loading="lazy" decoding="async" onLoad={onImageLoad} onError={() => setGone(true)} />
  </button>;
}

function ConvImages({ images, onImageLoad }) {
  const [lightbox, setLightbox] = useState(null);
  if (!images?.length) return null;
  return (
    <div className="conv-images">
      {images.map((img, i) => (
        <ConvImage key={img.id || i} img={img} onImageLoad={onImageLoad} onView={setLightbox} />
      ))}
      {lightbox ? (
        <ImageLightbox
          src={transcriptImageSrc(lightbox)}
          alt={lightbox.mediaType || 'Image'}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </div>
  );
}

// `day` is only there to re-render a block's time label when the date turns.
// The rows as drawn: runs of actions grouped, then the opt-in "Edited N files"
// card after the item that ends its turn (turn-cards.cjs).
const waits = (block) => block.kind === 'user' && block.queued && block.queueState === 'waiting';

function conversationItems(blocks, running, joins) {
  const placed = placeTurnCards(stepRows.withPictures(blocks), running);
  const items = [];
  for (const item of groupSteps(placed.blocks, joins)) {
    if (item.type === 'block' && item.block.kind === 'tasks') item.live = item.block.turnNo === placed.liveTurn;
    items.push(item);
    const keys = item.type === 'block' ? [item.block.key] : item.blocks.map((block) => block.key);
    for (const card of cardsAfterItem(placed.cardAfter, keys)) items.push({ type: 'edits', card, since: placed.blocks.find((block) => block.kind === 'user' && block.turnNo === card.turnNo)?.ts || null });
  }
  return items;
}

function PromptText({ text }) {
  if (!text.includes('[Point ') && !text.includes('[Session ')) return <Markdown text={text} preserveBreaks />;
  return <span className="point-message">{points.split(text).map(({ point, text: part }, i) =>
    point ? <span className="point-chip" key={i} data-point={part} title={part}>{point.name}</span>
      : <Markdown key={i} text={part} preserveBreaks />)}</span>;
}

const Block = memo(function Block({ block, onQuote, onImageLoad, day: _day, list, open = false, onToggle }) {
  if (block.kind === 'tasks') return list?.live ? null : <TaskCard tasks={list?.points || block.tasks} anchor={block.key} detail={(steps) => <Evidence steps={steps} />} />;
  if (block.kind === 'note') {
    return <div className={`conv-note${block.tone === 'warn' ? ' warn' : ''}`} data-anchor={block.key}>{block.text}</div>;
  }
  if (block.kind === 'user' && block.peer) {
    return (
      <PeerMessage block={block} open={open} onToggle={onToggle} note={block.queued && block.queueState === 'waiting' ? 'Waiting' : null} noteTitle={queueStateLabel(block)}>
        <ConvImages images={block.images} onImageLoad={onImageLoad} />
      </PeerMessage>
    );
  }
  if (block.kind === 'user') {
    const meta = turnMetaLabel(block.turnMeta);
    const queueLabel = queueStateLabel(block);
    const waiting = block.queued && block.queueState === 'waiting';
    const sent = messageTime(block.ts);
    return (
      <>
      <div className={`conv-user${block.command ? ' command' : ''}${waiting ? ' queued-waiting' : ''}`} style={clock(block.ts)} data-anchor={block.key}>
        {/* Composed formatting reads back formatted (2026-07-26). A command
            block stays verbatim: `/compact` is a literal string the CLI parses,
            and markdown-rendering it would only misrepresent what was sent. */}
        {block.text ? (
          block.command && !block.text.includes('[Session ')
            ? <span className="conv-user-text">{block.text}</span>
            : <span className="conv-user-text"><PromptText text={block.text} /></span>
        ) : null}
        <ConvImages images={block.images} onImageLoad={onImageLoad} />
      </div>
      {/* When it was sent (the machine's time zone), on the bubble's last line. What its task spent, tokens and
          time, is in the time's own tooltip and in the line under the finished answer (Work.jsx). */}
      {sent || block.text ? (
        <div className={`conv-turn-meta${sent ? '' : ' bare'}`} data-anchor={`${block.key}:meta`} data-copy="skip">
          {block.text ? <CopyMessage what="message" when={[sent?.title, meta].filter(Boolean).join(' · ')} onQuote={onQuote ? () => onQuote(tools.quote(block.text)) : null} /> : null}
          {sent ? <MessageTime ts={block.ts} spent={meta} /> : null}
        </div>
      ) : null}
      {/* Whether Claude has read a queued message yet (turn-meta queueStateLabel). */}
      {queueLabel ? <div className={`conv-queue-state${waiting ? ' waiting' : ''}`} data-anchor={`${block.key}:queue`} data-copy="skip">{queueLabel}</div> : null}
      </>
    );
  }
  if (block.kind === 'assistant') {
    return (
      <div className="conv-assistant" style={clock(block.ts)} data-anchor={block.key}>
        {block.text ? <Markdown text={block.text} /> : null}
        <ConvImages images={block.images} onImageLoad={onImageLoad} />
        <div className="conv-reply-foot" data-copy="skip">
          <MessageTime ts={block.ts} className="conv-time conv-time-reply" />
          {block.text && <CopyMessage when={messageTime(block.ts)?.title} onQuote={onQuote ? () => onQuote(tools.quote(block.text)) : null} />}
        </div>
      </div>
    );
  }
  if (block.kind === 'action') return <StepRow block={block} anchor={block.key} open={open} onToggle={onToggle} />;
  return null;
});

function Find({ items, locate, close, sessionId, jump }) {
  const [history, loaded] = useState(null);
  const [warning, warn] = useState('');
  const active = useRef(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    let cancelled = false;
    window.harbor.transcript.messages({ sessionId }).then(answer => {
      if (!cancelled) loaded(answer);
    }).catch(() => { if (!cancelled) loaded({ ok: false }); });
    return () => { cancelled = true; live.current = false; };
  }, [sessionId]);
  const own = history?.rows || [];
  const [query, set] = useState('');
  const [at, choose] = useState(0);
  const found = useMemo(() => tools.matches(items, query), [items, query]);
  const count = query ? found.length : own.length;
  const i = tools.choice(count, at);
  React.useLayoutEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }); }, [history, i]);
  const request = useRef(0);
  async function go(row) {
    if (!row) return;
    const token = ++request.current;
    if (row.key && items.some(item => item.block?.key === row.key)) {
      jump(row.key);
      close();
      return;
    }
    const answer = await window.harbor.transcript.messages({ sessionId, row, life: history.life, context: true }).catch(() => null);
    if (!live.current || token !== request.current) return;
    if (!answer?.ok) return warn('This message changed. Reopen Find to try again.');
    jump('selected-message', answer);
    close();
  }
  const hit = found[i];
  React.useLayoutEffect(() => { if (hit) locate(hit.key); }, [hit?.key, locate, query]);
  const move = by => choose(tools.choice(count, i + by));
  return createPortal(<div className="conv-find" role="dialog" aria-label="Find in conversation" onKeyDown={(event) => {
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
    if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
      event.preventDefault();
      if (query) move(event.shiftKey ? -1 : 1);
      else go(own[i]);
    }
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); move(event.key === 'ArrowUp' ? -1 : 1); }
  }}>
    <input autoFocus value={query} aria-label="Find in conversation" placeholder="Find in conversation" onChange={(e) => { request.current++; set(e.target.value); choose(0); }} />
    <span>{count ? i + 1 + '/' + count : '0'}</span>
    <button type="button" aria-label="Previous result" onClick={() => move(-1)}>↑</button>
    <button type="button" aria-label="Next result" onClick={() => move(1)}>↓</button>
    <button type="button" aria-label="Close search" onClick={close}><CloseMark /></button>
    {query ? <small>Loaded messages only · Scroll up for earlier messages</small> : <>
      <strong>Your messages</strong>
      <div className="own-list" role="listbox" aria-label="Your messages">
        {warning || (!history ? 'Reading…' : !history.ok ? 'Could not read this session' : !count ? 'No messages yet' : null)}
        {own.map((row, n) => <button key={n} type="button" role="option" aria-selected={i === n}
          ref={n === i ? active : null} onClick={() => go(row)}>
          <span>{row.excerpt || 'Picture'}</span><MessageTime ts={row.ts} />
        </button>)}
      </div>
    </>}
    {hit && <span className="conv-hit">{hit.before}<mark>{hit.match}</mark>{hit.after}</span>}
  </div>, document.body);
}

const readEarlier = globalThis.window?.harbor?.transcript?.earlier || null;

export const Conversation = memo(function Conversation({
  sessionId, sinceSeen, looking = false, onQuote, blocks: liveBlocks, header, empty, emptyAction = null, provider, onReview = null, onFile,
}) {
  const [find, setFind] = useState(0);
  useEffect(() => {
    const start = (e) => setFind(n => e.detail === sessionId ? n + 1 : 0);
    window.addEventListener('harbor-find', start);
    return () => window.removeEventListener('harbor-find', start);
  }, [sessionId]);
  const day = useSyncExternalStore(subscribeDay, currentDay);
  const holdBelow = useRef(null);
  const beforeRows = useCallback(() => holdBelow.current?.(), []);
  const earlier = useEarlier({ sessionId, blocks: liveBlocks, completeFrom: header?.completeFrom, read: readEarlier, beforeRows });
  const [archive, display] = useState(null);
  const [target, point] = useState(null);
  const blocks = archive?.blocks || earlier.rows;
  useEffect(() => {
    const resume = e => { if (e.detail?.sessionId === sessionId) display(null); };
    window.addEventListener('harbor-conv-follow', resume);
    return () => window.removeEventListener('harbor-conv-follow', resume);
  }, [sessionId]);
  useEffect(() => { display(null); point(null); }, [sessionId, header?.completeFrom?.life]);
  const { scrollRef, contentRef, onScroll: keepPlace, onImageLoad, locate, follow, hold, holdAt, release } = useConversationScroll({
    sessionId,
    hasBlocks: blocks.length > 0,
    layoutDeps: [blocks, header?.working],
  });
  React.useLayoutEffect(() => {
    if (!target) return;
    locate(target.key);
    const row = [...contentRef.current.children].find(child => child.dataset.anchor === target.key);
    if (row) row.dataset.flash = 'true';
    const timer = setTimeout(() => point(null), 1800);
    return () => { clearTimeout(timer); if (row) delete row.dataset.flash; };
  }, [target, locate, contentRef]);
  const { opened, toggle } = useOpenRows(blocks, { hold, release });
  const latest = useAwayFromLatest({ scrollRef, blocks, follow });
  const { settle } = earlier;
  const steps = useMemo(() => ({
    tile: (path) => window.harbor.panel.read({ action: 'tile', sessionId, path }),
    run: (key) => window.harbor.transcript.run({ sessionId, key }),
    pictures: (images) => <ConvImages images={images} onImageLoad={onImageLoad} />,
    load: stepRows.keepsSteps(provider) && globalThis.window?.harbor?.transcript?.step
      ? (stepId) => window.harbor.transcript.step({ sessionId, stepId }) : null,
  }), [provider, sessionId, onImageLoad]);

  const working = !archive && Boolean(header?.working);
  // A message Claude has not read yet stands last, where it will be read.
  const drawn = useMemo(() => (blocks.some(waits) ? [...blocks.filter((block) => !waits(block)), ...blocks.filter(waits)] : blocks), [blocks]);
  const view = useMemo(() => work.report(blocks, working), [blocks, working]);
  const active = useMemo(() => working ? work.timing(blocks) : null, [blocks, working]);
  const items = useMemo(() => conversationItems(drawn, working, earlier.joins), [drawn, working, earlier.joins]);
  // The button stands above the first row after which nothing is missing.
  holdBelow.current = () => { const item = items[gapItem]; holdAt(item && (item.type === 'edits' ? item.card.key : item.groupKey || item.block.key)); };
  const gapKey = archive || earlier.at < 0 ? null : blocks.slice(earlier.at).find((block) =>
    block.kind !== 'edits' && !waits(block))?.key;
  const gapItem = gapKey === null ? -1 : items.findIndex((item) => (item.type === 'edits' ? false : item.type === 'action-group' ? item.blocks.some((block) => block.key === gapKey) : item.block.key === gapKey));

  const unseenAt = tools.firstUnseen(items, sinceSeen);
  const firstNew = archive ? null : items[unseenAt]?.block;
  const since = useSinceLine({ sessionId, scrollRef, since: sinceSeen, looking, first: firstNew, locate, pages: earlier,
    short: sinceLine.startsEarlier(blocks, firstNew?.key, earlier), arrived: latest.measure });
  // Not while the button reads back to where the new part starts: the window still stands at its end then.
  useEffect(() => { if (!latest.away && !since.seeking) settle(); }, [latest.away, blocks, settle, since.seeking]);
  const onScroll = () => { keepPlace(); latest.measure(); since.measure(); };
  const draw = (item) => {
    if (item.type === 'edits') return <EditsCard key={item.card.key} files={item.card.files} anchor={item.card.key} since={item.since} onReview={onReview} />;
    if (item.type === 'action-group') {
      return (
        <StepGroup
          key={item.groupKey}
          groupKey={item.groupKey}
          blocks={item.blocks}
          opened={opened}
          onToggle={toggle}
        />
      );
    }
    return (
      <Block
        key={item.block.key}
        onQuote={onQuote}
        block={item.block}
        onImageLoad={onImageLoad}
        day={day}
        list={view.lists.get(item.block.key)}
        open={opened.has(`step:${item.block.key}`)}
        onToggle={toggle}
      />
    );
  };

  return (
    <PictureSession.Provider value={sessionId}>
    <StepSource.Provider value={steps}>
    {find > 0 && <Find key={find} sessionId={sessionId} jump={(key, page) => { display(page || null); point({ key }); }} items={items} locate={locate} close={() => { setFind(0); window.dispatchEvent(new Event('harbor-focus-composer')); }} />}
    {/* Ctrl+C and right-click Copy both land here: the clipboard gets clean
        formatting instead of Harbor's dark theme (copy-flavors.cjs). */}
    <div className="conv" ref={scrollRef} onScroll={onScroll} onCopy={(event) => { copyFlavors.writeSelection(event, scrollRef.current); }}>
      <div className="conv-body" ref={contentRef}>
        {blocks.length === 0 ? (
          <div className="conv-empty" data-anchor="empty">
            <span>{empty || 'No conversation yet.'}</span>
            {emptyAction}
          </div>
        ) : (
          items.flatMap((item, i) => [
            i === gapItem && <EarlierButton key="earlier" earlier={earlier} scrollRef={scrollRef} following={!latest.away} />,
            i === unseenAt && <div className="conv-since" key="since" ref={since.line} data-anchor="since" data-copy="skip">New since you looked</div>,
            draw(item),
            item.type !== 'edits' && (view.made.size > 0 || view.after.has(item.block?.key)) && <Additions key={'extra-' + (item.groupKey || item.block.key)} item={item} view={view} onFile={onFile} onReview={onReview} />,
          ])
        )}
        {active && <LiveLine work={active} fallback={stepRows.liveThought(items) || (/^Thinking/i.test(header.workingText || header.text) ? '' : header.workingText || header.text)} />}
      </div>
      {archive ? <button className="archive-latest" onClick={() => { display(null); point(null); follow(); }}>Back to latest</button>
        : <JumpToLatest {...latest} since={since} />}
    </div>
    </StepSource.Provider>
    </PictureSession.Provider>
  );
});
