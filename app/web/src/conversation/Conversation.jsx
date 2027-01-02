import { screenMessage } from '../../../src/renderer/stage/ScreenMessage.jsx';
import work from '../../../src/renderer/stage/work.cjs';
import { LiveLine, Additions, Evidence } from '../../../src/renderer/stage/Work.jsx';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Markdown } from '../md/index.jsx';
import { FoundContext } from '../../../src/renderer/stage/FoundContext.jsx';
import points from '../../../src/shared/preview.cjs';
import { useFoundMessage, useFoundPlace } from '../../../src/renderer/stage/use-found-message.js';
import { useConversationScroll } from '../../../src/renderer/stage/use-conversation-scroll.js';
import messageTimes from '../../../src/renderer/stage/message-time.cjs';
import turnMeta from '../../../src/renderer/stage/turn-meta.cjs';
import { TaskCard } from '../../../src/renderer/stage/TaskCard.jsx';
import { PeerMessage } from '../../../src/renderer/stage/PeerMessage.jsx';
import replyTools from '../../../src/renderer/stage/reply-tools.cjs';
import stepRows from '../../../src/renderer/stage/step-rows.cjs';
import { useRun } from '../../../src/renderer/stage/use-run.js';
import './conversation.css';

const { messageTime, subscribeDay, currentDay } = messageTimes;

function MessageTime({ ts, className = 'conv-time' }) {
  const time = messageTime(ts);
  if (!time) return null;
  return <time className={className} dateTime={time.iso} title={time.title}>{time.label}</time>;
}

// The phone's conversation surface: prompt bubbles, assistant prose, and
// tool-action rows, parsed by the server's transcript provider and delivered
// over `transcript:update` pushes. This mirrors the desktop's
// src/renderer/stage/Conversation.jsx (same block shapes, same grouping
// rules) but drops the per-account ProfileBadge chrome the desktop needs and
// nothing here does, and is laid out for a single 430px-wide column instead
// of a resizable grid tile. Where it stays scrolled is the desktop's own rule
// (use-conversation-scroll.js): only Pat's own scrolling moves it, a touch
// fling included, and every other movement puts it back; each top-level row
// carries `data-anchor` for that. Each prompt and reply shows its time in the
// phone's own zone (message-time.cjs), as on the desktop.
// How far above the tail before the "Latest" pill appears: about a screenful
// of reading, so it never flickers in for a small nudge.
const JUMP_SHOW_PX = 480;

// A TAP ANYWHERE CLOSES IT, and there is a real close button (2026-10-06, the
// app had to be force-quit to get out). Closing used to take a tap on the
// backdrop only, and the image swallowed its own taps; a phone screenshot
// scaled to fit covers nearly the whole screen, so the only "backdrop" left was
// a few pixels of margin, and on a phone there is no Escape key.
function ImageLightbox({ src, alt, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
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
      <img className="conv-lightbox-img" src={src} alt={alt} />
      <button type="button" className="conv-lightbox-close" aria-label="Close image" onClick={onClose}>
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      </button>
    </div>,
    document.body,
  );
}

// Transcript images arrive as references ({ mediaType, id, size }); the bytes
// come from the phone server's /transcript-images/ route only when an image is drawn (src/main/providers/image-store.js).
const transcriptImageSrc = (img) => img?.dataUri || (img?.id ? `/transcript-images/${img.id}` : '');

// An image the store no longer holds (evicted, or the app restarted under an
// open window) says so instead of drawing a broken-image icon.
function ConvImage({ img, onImageLoad }) {
  const [gone, setGone] = useState(false);
  if (gone) return <span className="conv-img-gone">{img.name ? `${img.name} is no longer where it was attached from.` : 'Image no longer loaded. Reopen this window to see it.'}</span>;
  return <img className="conv-img" src={transcriptImageSrc(img)} alt="" loading="lazy" decoding="async" onLoad={onImageLoad} onError={() => setGone(true)} />;
}

function ConvImages({ images, onImageLoad }) {
  const [lightbox, setLightbox] = useState(null);
  if (!images?.length) return null;
  return (
    <div className="conv-images">
      {images.map((img, i) => (
        <button
          key={i}
          type="button"
          className="conv-img-btn"
          onClick={() => setLightbox(img)}
          aria-label="View image full size"
        >
          <ConvImage img={img} onImageLoad={onImageLoad} />
        </button>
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

const ActionBlock = memo(function ActionBlock({ block, anchor }) {
  const tool = stepRows.toolName(block);
  return (
    <div className={`conv-act status-${block.status}`} data-anchor={anchor}>
      <div className="conv-act-row">
        <span className={`conv-act-k ${block.status}`} aria-hidden="true" />
        {/* A described command reads as Claude's own sentence, the command
            beside it (desktop twin: renderer/stage/Conversation.jsx). */}
        {block.said ? (
          <span className="conv-act-said">{block.status === 'run' ? block.saying || block.said : block.said}</span>
        ) : (
          <span className="conv-act-verb" title={tool || undefined}>{!tool && block.chip ? stepRows.stepLead(block) : stepRows.runLine([block])}</span>
        )}
        {!tool && block.chip ? (
          <span className="conv-act-chip" title={block.chipTitle || undefined}>{block.chip}</span>
        ) : null}
        {block.pill ? (
          <span className={`conv-act-pill tone-${block.pill.tone}`}>{block.pill.text}</span>
        ) : block.cv ? (
          <span className="conv-act-cv">{block.cv}</span>
        ) : null}
      </div>
      {block.diff ? (
        <div className="conv-act-code">
          {block.diff.map((line, i) => (
            <div key={i} className={`diff-${line.t}`} title={line.s}>{line.s}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
});

const ActionGroup = memo(function ActionGroup({ groupKey, blocks, expanded, onToggle, load, onImageLoad }) {
  const fold = blocks[0]?.kind === 'run' ? blocks[0] : null;
  const detail = useRun(fold, expanded, load);
  const running = fold?.running ?? blocks.some((block) => block.status === 'run');
  const summary = fold?.summary || stepRows.runLine(blocks);
  const count = fold?.count ?? stepRows.stepsOf(blocks).length;
  const shown = fold ? detail : blocks;
  return (
    <div
      className={`conv-act-group${expanded ? ' expanded' : ''}${count ? '' : ' thought'}`}
      data-anchor={groupKey}
      data-group-key={groupKey}
      data-expanded={expanded ? 'true' : 'false'}
    >
      <button
        type="button"
        className="conv-act-group-toggle"
        aria-expanded={expanded}
        onClick={() => onToggle(groupKey)}
      >
        <span className={`conv-act-group-caret${running ? ' run' : ''}`} aria-hidden="true" />
        <span className="conv-act-group-summary" title={[summary, fold?.tools || stepRows.toolTip(blocks)].filter(Boolean).join('\n')}>{summary}</span>
        {count > 1 && <span className="conv-act-group-count">{count}</span>}
      </button>
      {expanded ? (
        <div className="conv-act-group-items">
          {!shown ? <div className="conv-progress">{stepRows.runStatus(shown)}</div> :
            shown.map((block) => stepRows.isThought(block)
              ? <div className="conv-progress" key={block.key}><Markdown text={block.text} /></div>
              : <React.Fragment key={block.key}><ActionBlock block={block} />
                  <ConvImages images={block.images} onImageLoad={onImageLoad} />
                </React.Fragment>)}

        </div>
      ) : null}
    </div>
  );
}, stepRows.sameGroup);

// `day` is only there to re-render a block's time label when the date turns.
const Block = memo(function Block({ block, provider = 'claude', onImageLoad, day: _day, list, open, onToggle }) {
  if (block.kind === 'tasks') return list?.live ? null : <TaskCard tasks={list?.points || block.tasks} anchor={block.key} detail={(steps) => <Evidence steps={steps} />} />;
  if (block.kind === 'note') {
    return <div className={`conv-note${block.tone === 'warn' ? ' warn' : ''}`} data-anchor={block.key}>{block.text}</div>;
  }
  if (block.kind === 'user' && block.peer) {
    return (
      <PeerMessage block={block} open={open} onToggle={onToggle} note={block.queued && block.queueState === 'waiting' ? 'Waiting' : null}>
        <ConvImages images={block.images} onImageLoad={onImageLoad} />
      </PeerMessage>
    );
  }
  if (block.kind === 'user') {
    const waiting = block.queued && block.queueState === 'waiting';
    return (
      <>
      <div className={`conv-user${block.command ? ' command' : ''}${waiting ? ' queued-waiting' : ''}`} data-anchor={block.key}>
        {screenMessage(block.text) || (block.text ? (
          block.command
            ? <span className="conv-user-text">{block.text}</span>
            : <span className="conv-user-text">{block.text.includes('[Point ') ?
              points.split(block.text).map((part, i) => part.point ?
                <span className="point-chip" key={i} title={part.text}>{points.caption(part.point)}</span> :
                <Markdown key={i} text={part.text} preserveBreaks />) :
              <Markdown text={block.text} preserveBreaks />}</span>
        ) : null)}
        <ConvImages images={block.images} onImageLoad={onImageLoad} />
      </div>
      {messageTime(block.ts) ? (
        <div className="conv-time-row" data-anchor={`${block.key}:time`}><MessageTime ts={block.ts} /></div>
      ) : null}
      {waiting ? <div className="conv-queue-state" data-anchor={`${block.key}:queue`}>{turnMeta.queueStateLabel(block, provider)}</div> : null}
      </>
    );
  }
  if (block.kind === 'assistant') {
    // No name line above a reply (2026-11-09: the window header already names
    // the model). This supersedes the 2026-10 rule
    // that drew the attribution once per turn: it is drawn nowhere now.
    return (
      <div className="conv-assistant" data-anchor={block.key}>
        {block.text ? <Markdown text={block.text} /> : null}
        <ConvImages images={block.images} onImageLoad={onImageLoad} />
        <MessageTime ts={block.ts} className="conv-time conv-time-reply" />
      </div>
    );
  }
  if (block.kind === 'action') return <ActionBlock block={block} anchor={block.key} />;
  return null;
});

export const Conversation = memo(function Conversation({
  client, sessionId, provider, blocks: liveBlocks, ready = true, header, empty, waiting = false, emptyAction = null, topAction = null, tail = null,
}) {
  const day = useSyncExternalStore(subscribeDay, currentDay);
  const found = useFoundMessage({
    sessionId, ready, life: header?.completeFrom?.life, rows: liveBlocks,
    read: payload => client.call('transcript:open', payload),
  });
  const { archive, display, target, point } = found;
  const blocks = archive?.blocks || liveBlocks;
  const { scrollRef, contentRef, onScroll: keepPlace, onImageLoad, follow, locate } = useConversationScroll({
    sessionId,
    hasBlocks: blocks.length > 0,
    layoutDeps: [blocks, header?.working],
  });
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());

  const toggleGroup = useCallback((groupKey) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }, []);

  useFoundPlace({ target, point, locate, contentRef, opened: expandedGroups, toggle: toggleGroup });
  const loadRun = useCallback((key) => client.call('transcript:run', { sessionId, key }), [client, sessionId]);
  const working = !archive && Boolean(header?.working);
  const view = useMemo(() => work.report(blocks, working), [blocks, working]);
  const active = useMemo(() => working ? work.currentWork(blocks) : null, [blocks, working]);
  const items = useMemo(() => stepRows.groupSteps(stepRows.withPictures(blocks)), [blocks]);

  // A WAY BACK TO THE LATEST (2026-10-21 review). A reader scrolled up is left
  // in place, which is right, but nothing offered the way back down through a
  // long coding run. Well above the tail, a "Latest" pill appears with how many
  // blocks arrived since, and one tap returns to the bottom and resumes following.
  const [away, setAway] = useState(false);
  const awayBaseRef = useRef(0);
  const onScroll = () => {
    keepPlace();
    const node = scrollRef.current;
    if (!node || node.clientHeight === 0) return;
    const nextAway = node.scrollHeight - node.scrollTop - node.clientHeight > JUMP_SHOW_PX;
    if (nextAway !== away) {
      if (nextAway) awayBaseRef.current = blocks.at(-1)?.key;
      setAway(nextAway);
    }
  };
  const jumpToLatest = useCallback(() => {
    display(null);
    point(null);
    setAway(false);
    follow();
  }, [display, point, follow]);
  const unseen = away && !archive ? replyTools.newMessages(blocks, awayBaseRef.current) : 0;

  return (
    <div className="conv-glass">
      <FoundContext {...found} rows={liveBlocks} working={header?.working} away={away} needsAnswer={Boolean(tail)} latest={jumpToLatest} />
      <div className="conv" ref={scrollRef} onScroll={onScroll} role="log" aria-label="Conversation transcript" aria-live={header?.working ? 'polite' : 'off'} aria-relevant="additions text">
        <div className="conv-body" ref={contentRef}>
          {topAction}
          {blocks.length === 0 ? (
            <div className="conv-empty" data-anchor="empty">
              <span>{empty || 'No conversation yet.'}</span>
              {emptyAction}
            </div>
          ) : (
            items.map((item) => {
              const extra = <Additions item={item} view={view} />;
              if (item.type === 'action-group') {
                return (
                  <React.Fragment key={item.groupKey}><ActionGroup
                    key={item.groupKey}
                    groupKey={item.groupKey}
                    blocks={item.blocks}
                    expanded={expandedGroups.has(item.groupKey)}
                    onToggle={toggleGroup}
                    load={loadRun} onImageLoad={onImageLoad}
                  />{extra}</React.Fragment>
                );
              }
              return (
                <React.Fragment key={item.block.key}><Block
                  key={item.block.key}
                  block={item.block}
                  provider={provider}
                  onImageLoad={onImageLoad}
                  day={day}
                  list={view.lists.get(item.block.key)}
                  open={expandedGroups.has(`step:${item.block.key}`)}
                  onToggle={toggleGroup}
                />{extra}</React.Fragment>
              );
            })
          )}
          {header?.rewindWarning && <div className="conv-note warn">{header.rewindWarning}</div>}
          {!archive && tail}
          {active && !waiting && <LiveLine work={active} fallback={stepRows.liveThought(items) || (/^Thinking/i.test(header.workingText || header.text) ? '' : header.workingText || header.text)} />}
          {!archive && !found.loaded && away ? (
            <div className="conv-jump-dock" data-lint="ok: floats over whatever scrolls under it">
              <button type="button" className="conv-jump" onClick={jumpToLatest} aria-label={unseen ? `Jump to latest, ${unseen} new` : 'Jump to latest'}>
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 3v9.5M3.5 8.5 8 13l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                {unseen ? `${unseen} new` : 'Latest'}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
});
