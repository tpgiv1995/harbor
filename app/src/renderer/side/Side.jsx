import React, { useSyncExternalStore } from 'react';
import { SideQuestion } from './SideQuestion.jsx';
import side from './side-model.cjs';

const makeStore = (value) => {
  const listeners = new Set();
  return {
    get: () => value,
    set: (next) => { value = typeof next === 'function' ? next(value) : next; for (const listener of listeners) listener(); },
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
  };
};
const threads = makeStore({}); // session id -> its side questions (side-model.cjs)
let asked = 0;
export function moveQuestions(from, to) {
  const next = side.moveThread(threads.get(), from, to);
  if (next !== threads.get()) threads.set(next);
}

export function Side({ session, pane, onQuote, onClose }) {
  const all = useSyncExternalStore(threads.subscribe, threads.get);
  const thread = side.threadFor(all, session.id);
  const support = side.supportFor(session.provider);
  const paneId = pane?.paneId || null;
  const onAsk = async (text) => {
    const id = `side-${(asked += 1)}`;
    threads.set((now) => side.askStarted(now, session.id, text, id));
    const result = await window.harbor.session.sideQuestion({ sessionId: session.id, paneId, text })
      .catch((error) => ({ ok: false, reason: String(error?.message || error) }));
    threads.set((now) => side.askEnded(now, session.id, id, result));
  };
  return (
    <SideQuestion
      thread={thread}
      busy={thread.some((entry) => entry.state === 'asking')}
      supported={support.supported && Boolean(paneId)}
      reason={support.reason || (paneId ? '' : 'This session is asleep. Send it a message first.')}
      onAsk={onAsk}
      onCancel={() => window.harbor.session.sideQuestion({ sessionId: thread.find((entry) => entry.state === 'asking')?.sessionId || session.id, paneId, cancel: true })}
      onQuote={onQuote}
      onClose={onClose}
    />
  );
}

