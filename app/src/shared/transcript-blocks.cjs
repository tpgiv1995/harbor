'use strict';

// ONE BLOCK KEY IS ONE BUBBLE (2026-10-06: on the phone, messages appeared to
// send and arrive twice, one queued message rendered twice).
//
// `transcript:update` carries a full `replace` or a delta (`append` new blocks,
// `changed` earlier ones). Every consumer applied an append by concatenating,
// so a block that was ALREADY on screen came back as a second copy whenever an
// append repeated it. The transcript itself was clean (its parser yields one
// bubble per message); the repeat happens in delivery: the phone's send queue
// lets a newer `replace` take an older one's slot, ahead of appends queued
// after that slot, so the client receives the full list (already holding the
// new message) and THEN the append that minted it. The phone opens every chat
// twice and each open broadcasts a replace, so this ordering was routine, not
// rare. server/transport/ws.js now drops the redundant appends at the source;
// this is the consumer-side half, so no ordering of pushes can ever draw one
// block twice: an appended key that is already present updates in place.
//
// A PATCH KEEPS WHAT IT DOES NOT NAME (2026-10-21 audit). `changed` replaces a
// held block whole, so a token tick on a screenshot prompt used to resend the
// screenshot every time (1.57 MB for twelve short replies). `patched` carries
// such a block WITHOUT its images and is merged over the held one, so the
// images stay. A patch for a block not held is dropped, like a changed one;
// order is removed, changed, patched, append.
function applyTranscriptUpdate(blocks, update) {
  if (Array.isArray(update?.replace)) return update.replace;
  let next = Array.isArray(blocks) ? blocks : [];
  if (update?.removed?.length) {
    const removed = new Set(update.removed);
    next = next.filter((block) => !removed.has(block.key));
  }
  if (update?.changed?.length) {
    const byKey = new Map(update.changed.map((block) => [block.key, block]));
    next = next.map((block) => byKey.get(block.key) || block);
  }
  if (update?.patched?.length) {
    const byKey = new Map();
    for (const patch of update.patched) byKey.set(patch.key, { ...byKey.get(patch.key), ...patch });
    next = next.map((block) => {
      const patch = byKey.get(block.key);
      return patch ? { ...block, ...patch } : block;
    });
  }
  if (update?.append?.length) {
    const at = new Map(next.map((block, index) => [block.key, index]));
    const merged = next.slice();
    for (const block of update.append) {
      const index = at.get(block.key);
      if (index === undefined) {
        at.set(block.key, merged.length);
        merged.push(block);
      } else {
        merged[index] = block;
      }
    }
    next = merged;
  }
  return next;
}

module.exports = { applyTranscriptUpdate };
