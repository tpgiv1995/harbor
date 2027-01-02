'use strict';

// THE WORDS OF A QUEUED MESSAGE CLAUDE DID NOT WRITE DOWN (2026-12-28).
//
// Claude's queue record leaves `content` out while its prompt hooks have not
// seen the message yet: one that arrives as a turn is starting, or during a
// compaction (read in the CLI's own queue-record function; seen in 2.1.321 and
// 2.1.358). The words come with the record that takes it, up to minutes later.
// Until then the only copy outside Claude's memory is what Harbor typed, so the
// send keeps it here and the transcript reader asks for it by session and time.
// In memory, bounded, and per process: a message sent from the phone or before
// a restart is counted as waiting, without its words.
//
// Since 2027-01-01 that is EVERY message in a session with Harbor's own plugin
// (claude-line/mod), other sessions' among them: their words are in
// shared/peer-words.cjs until Claude reads them.

const isTextlessEnqueue = (record) => record?.type === 'queue-operation'
  && record.operation === 'enqueue' && typeof record.content !== 'string';

function createSentWords({ keep = 8, sessions = 100, windowMs = 30_000 } = {}) {
  const sent = new Map();
  return {
    // `at`: just before Enter, once the prompt showed exactly these words.
    note(sessionId, text, at = Date.now()) {
      if (!sessionId || !text) return;
      const rows = [...(sent.get(sessionId) || []), { text, at }].slice(-keep);
      sent.delete(sessionId); // the session last sent to is the last let go
      sent.set(sessionId, rows);
      if (sent.size > sessions) sent.delete(sent.keys().next().value);
    },
    // Once Enter has been taken, a later wordless enqueue belongs to
    // something else, possibly another client. Keep the original interval
    // so a delayed transcript read can still name this entry.
    settle(sessionId, through = Date.now()) {
      const latest = sent.get(sessionId)?.at(-1);
      if (latest && latest.through == null) latest.through = through;
    },
    // The newest words typed before `ts`, unless that was too long before it.
    find(sessionId, ts) { return this.row(sessionId, ts)?.text ?? null; },
    row(sessionId, ts) {
      const when = typeof ts === 'number' ? ts : Date.parse(ts);
      if (!Number.isFinite(when)) return null;
      const row = (sent.get(sessionId) || []).findLast((one) => one.at <= when);
      return row && when - row.at <= windowMs && when <= (row.through ?? Infinity) ? row : null;
    },
  };
}

module.exports = { createSentWords, isTextlessEnqueue, sentWords: createSentWords() };
