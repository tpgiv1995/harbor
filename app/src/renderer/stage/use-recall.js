import { useLayoutEffect, useRef, useState } from 'react';
import recall from './recall.cjs';

async function copyPictures(message) {
  const attachments = [];
  for (const picture of message.images || []) {
    try {
      const response = await fetch('harbor-image://img/' + picture.id);
      if (!response.ok) continue;
      const path = await window.harbor.clipboard.saveImage({
        buffer: await response.arrayBuffer(), ext: picture.mediaType === 'image/jpeg' ? 'jpg' : 'png',
      });
      if (path) attachments.push({ kind: 'image', path });
    } catch { /* A local picture can have gone away since this message. */ }
  }
  return attachments;
}

export function useRecall(id, text, attachments, blocked, patch) {
  const cursor = useRef(null);
  const [notice, report] = useState('');
  const signature = cursor.current ? recall.signature(text, attachments) : null;
  useLayoutEffect(() => {
    if (blocked || cursor.current?.id !== id || signature !== cursor.current?.signature) {
      cursor.current = null;
      report('');
    }
  }, [signature, id, blocked, text]);
  useLayoutEffect(() => () => { cursor.current = null; }, []);

  return { notice, navigate(e) {
    if (!recall.accepts(e, blocked, text, attachments, cursor.current?.signature)) return;
    e.preventDefault();
    if (!cursor.current) cursor.current = { id, signature: recall.signature(text, attachments), at: -1, pending: Promise.resolve() };
    const state = cursor.current;
    const direction = e.key;
    // Serialize quick repeats and discard a late answer after typing or switching.
    state.pending = state.pending.then(async () => {
      if (state !== cursor.current) return;
      const read = window.harbor.transcript.messages;
      if (!state.list) state.list = await read({ sessionId: id });
      if (state !== cursor.current) return;
      if (!state.list.ok) throw new Error();
      const { rows, life } = state.list;
      const at = recall.nextChoice(direction, state.at, rows.length);
      if (at === state.at) {
        if (at < 0) cursor.current = null;
        return;
      }
      let next = { text: '', attachments: [] };
      if (at >= 0) {
        const result = await read({ sessionId: id, life, row: rows[at] });
        if (state !== cursor.current) return;
        if (!result.ok) throw new Error();
        const { message } = result;
        next = { text: message.text, attachments: await copyPictures(message) };
        if (state !== cursor.current) return;
        report(next.attachments.length < message.images?.length ? 'A picture is unavailable' : '');
      }
      state.at = at;
      state.signature = recall.signature(next.text, next.attachments);
      if (at < 0) cursor.current = null;
      patch(next, id);
    }).catch(() => {
      if (state !== cursor.current) return;
      cursor.current = null;
      report('Could not read earlier messages');
    });
  } };
}
