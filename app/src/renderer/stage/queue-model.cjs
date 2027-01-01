'use strict';

// WHAT WAITS TO BE SENT, as one list (2026-12-25). Two queues feed it: Claude's
// own (messages Harbor already typed; the transcript shows them waiting) and
// Harbor's (not typed yet). Claude's go first: it already has them. Every rule
// and every word of QueueList.jsx is decided here.

const FOLD_AT = 3;
const CHIP_RE = /\[Image #\d+\]\s*/g;
// The line the typer opens another session's message with.
const TAG_RE = /^\s*\[from: ([^\]]+)\]\s*/;

const flat = (text) => String(text || '').replace(CHIP_RE, '').replace(/\s+/g, ' ').trim();
const countOf = (images) => (Array.isArray(images) ? images.filter(Boolean).length : Number(images) || 0);
const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);

// The items, from what the window already holds: Harbor's `sendState.queue` and
// the transcript's blocks.
// Gemini's waiting messages are in no record, so its header carries them (main/providers/gemini-queue.js); the window
// draws them as it draws Claude's.
function withWaiting(blocks, items) {
  return items?.length ? [...blocks, ...items.map((item) => ({ ...item, kind: 'user', queued: true, queueState: 'waiting' }))] : blocks;
}

function queueItems({ sendQueue = null, blocks = [], phase } = {}) {
  const held = (blocks || [])
    .filter((block) => block?.kind === 'user' && block.queued && block.queueState === 'waiting')
    .map((block) => ({
      id: block.key,
      where: 'agent',
      text: String(block.text || ''),
      images: countOf(block.images),
      state: 'waiting',
      fromPeer: Boolean(block.peer),
      peerName: block.peerFrom || null,
    }));
  // The message being typed can already show in Claude's queue: list it once.
  const have = new Set(held.map((item) => flat(item.text)).filter(Boolean));
  const own = (sendQueue?.items || [])
    .filter((item) => item.status !== 'sending' || !['sent', 'error'].includes(phase))
    .map((item) => ({
      id: item.id,
      where: 'harbor',
      text: String(item.text ?? item.textPreview ?? ''),
      images: countOf(item.images),
      state: item.status,
      fromPeer: Boolean(item.peer),
      peerName: null,
    }))
    // A Resume waits in the same queue and is not a message.
    .filter((item) => item.text.trim() || item.images)
    .filter((item) => !(item.state === 'sending' && have.has(flat(item.text))));
  return [...held, ...own];
}

function describe(item) {
  const text = String(item.text || '');
  const tagged = TAG_RE.exec(text)?.[1]?.trim() || null;
  const chips = (text.match(CHIP_RE) || []).length;
  const pictures = Math.max(countOf(item.images), chips);
  const body = text.replace(TAG_RE, '').replace(CHIP_RE, '');
  const first = body.split('\n').find((line) => line.trim())?.trim() || '';
  const peer = Boolean(item.fromPeer || tagged);
  const name = item.peerName || tagged;
  return {
    line: first || (pictures > 1 ? 'Pictures, no words' : pictures ? 'A picture, no words' : 'Empty message'),
    full: body.trim() || text,
    pictures,
    pictureText: pictures ? `${pictures} ${pictures === 1 ? 'picture' : 'pictures'}` : null,
    peer,
    from: peer ? (name ? `From ${name}` : 'From another session') : null,
  };
}

// items in either order; agentName is the program ('Claude', 'Codex', ...).
// editing: { id, draft } while a row is open as a field. Null draws nothing.
function queueView({
  items = [], expanded = false, editing = null, agentName = 'Claude', canTakeBack = true, canSendNow = false,
} = {}) {
  const list = [...items.filter((item) => item.where === 'agent'), ...items.filter((item) => item.where !== 'agent')];
  const gone = Boolean(editing) && !list.some((item) => item.id === editing.id);
  if (!list.length && !gone) return null;

  const held = list.filter((item) => item.where === 'agent');
  const mixed = held.length > 0 && held.length < list.length;
  const described = list.map((item) => ({ item, ...describe(item) }));
  const mine = described.filter((row) => row.item.where === 'agent' && !row.peer);
  // The programs that hand a waiting message back.
  const handsBack = ['Claude', 'Gemini'].includes(agentName);
  const offerable = canTakeBack && handsBack && mine.length > 0;

  const hints = [];
  if (held.length && !handsBack) hints.push(`To change a message ${agentName} holds, open the >_ terminal.`);

  const takeBack = offerable
    ? (mine.length === 1 ? { label: 'Take back', id: mine[0].item.id } : { label: 'Take all back', id: null })
    : null;

  const rows = described.map((row, index) => {
    const { item } = row;
    const waiting = item.where === 'harbor' && item.state === 'queued';
    const above = list[index - 1];
    const actions = [];
    if (waiting && !row.peer) actions.push('edit');
    if (waiting && above?.where === 'harbor' && above.state === 'queued') actions.push('up');
    if (takeBack && takeBack.id === item.id) actions.push('takeback');
    if (waiting && !row.peer) actions.push('remove');
    const open = editing?.id === item.id;
    return {
      id: item.id,
      line: row.line,
      full: row.full,
      pictureText: row.pictureText,
      tag: item.state === 'sending' ? 'being sent' : index === 0 ? 'goes next' : null,
      held: mixed && item.where === 'agent' ? `${agentName} has it` : null,
      from: row.from,
      actions: open ? [] : actions,
      edit: open ? {
        draft: editing.draft,
        pictures: row.pictures,
        locked: waiting ? null : 'This one is already being sent, so it cannot be changed. Your new words are kept here.',
      } : null,
    };
  });
  // The message went out while it was open: the typed words stay on screen.
  if (gone) {
    rows.push({
      id: editing.id, line: '', full: '', pictureText: null, tag: null, held: null, from: null, actions: [],
      edit: { draft: editing.draft, pictures: 0, locked: 'This one already went out, so it cannot be changed. Your new words are kept here.' },
    });
  }

  const openAt = rows.findIndex((row) => row.edit);
  const all = expanded || openAt >= FOLD_AT;
  const shown = rows.length > FOLD_AT && !all ? rows.slice(0, FOLD_AT) : rows;
  const count = list.length;
  return {
    title: count ? `${count} waiting` : 'Nothing waiting',
    note: count && held.length === count ? `${agentName} has ${count === 1 ? 'it' : 'them'}` : null,
    takeBackAll: takeBack && takeBack.id === null ? takeBack.label : null,
    takeBackLabel: takeBack?.label || null,
    sendNow: canSendNow && held.length > 0,
    rows: shown,
    fold: rows.length > FOLD_AT && openAt < FOLD_AT
      ? { label: all ? 'Show fewer' : `Show ${rows.length - FOLD_AT} more`, open: all }
      : null,
    hint: hints[0] || null,
  };
}

// Enter saves, Shift+Enter is a new line, Escape leaves the field.
function editKey({ key, shiftKey = false, isComposing = false } = {}) {
  if (isComposing) return null;
  if (key === 'Escape') return 'cancel';
  if (key === 'Enter' && !shiftKey) return 'save';
  return null;
}

// What pressing Save does with the draft.
function editVerdict({ original, draft, pictures = 0 }) {
  if (draft === original) return { action: 'close' };
  if (!String(draft).trim() && !pictures) return { action: 'stay', problem: 'Type something, or press Escape and use Remove.' };
  return { action: 'save', text: draft };
}

module.exports = { withWaiting, queueItems, queueView, editKey, editVerdict, FOLD_AT };
