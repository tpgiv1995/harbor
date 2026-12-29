'use strict';

// WHICH SESSIONS WANT A NAME, AND WHAT THEY ARE NAMED FROM. Pure rules over the index's
// entries, so the index worker can answer them where the entries already are
// (history-catalog.js titleCandidateIds, titleContexts) and the titler (titles.js) asks.

const CHILD_TASK_PREFIX = 'BATCH TITLE:';
const SETTINGS_COMMANDS = new Set([
  '/effort', '/model', '/fast', '/config', '/permissions', '/theme',
  '/statusline', '/compact', '/clear', '/resume',
]);

// A title is minted by spawning `claude -p` (bf8742e), so EVERY title call is
// itself a real session whose transcript lands in the very project dir this
// scanner reads, and its opening prompt IS this SYSTEM instruction. A titler
// that treats those children as candidates titles its own output without end:
// on 2026-08-24 that recursion wrote 4,500 junk sessions into ~/.claude/projects
// in seven hours (before bf8742e a title was a raw HTTP call that wrote no
// transcript, so the loop could not exist). The opening line is the signature
// that stops it, exactly as CHILD_TASK_PREFIX stops a BATCH TITLE worker.
const TITLER_CHILD_SIGNATURE = 'You name terminal coding sessions';

// THE SAME CALL ALSO DESCRIBES A TEAM MEMBER (2026-11-02, the team chart:
// every card says in a sentence or two what that session or agent is working
// on now). A description is a second `claude -p` call with
// its own opening line, and that line is a SECOND child signature: the titler
// must never title a description call, and a description call must never be
// described, for exactly the 2026-08-24 reason above. Both signatures are
// skipped by every candidate scan here and by the team chart's roster.
const DESCRIBER_CHILD_SIGNATURE = 'You describe what a coding agent is working on';
const CHILD_SIGNATURES = [TITLER_CHILD_SIGNATURE, DESCRIBER_CHILD_SIGNATURE];
function isTitlerChildPrompt(prompt) {
  const text = String(prompt || '').trimStart();
  return CHILD_SIGNATURES.some((signature) => text.startsWith(signature));
}

// A SESSION IS NAMED TWICE, because the first name is minted from the only
// thing that exists yet.
//
// A title used to be written once, the first time the titler saw the session,
// and `Object.hasOwn(titles, id)` then made it permanent. That is a snapshot of
// the OPENING PROMPT: a session titled seconds after it started is named for
// the request, and requests routinely open with "look at this" or "the build is
// broken" and end up being something else entirely. The complaint on
// 2026-08-12 was exactly this - the rail still named a session from its first
// message - and the Linux install had a hook that re-named a session
// after a few messages, which did not survive the move to the Legion.
//
// So the sidecar records the DEPTH each title was minted at (1 = opening prompt
// only) beside the title itself, and a session whose depth has grown is titled
// once more. Depth comes from the prompts the index already carries, so nothing
// re-reads a transcript to answer it.
//
// MATURE is where re-naming stops. A title that keeps changing is worse than a
// slightly wrong one - the rail is how Pat finds a session again, and a row that
// renames itself every hour cannot be found by memory. The index caps its
// `recent` list at 3 later prompts, so MATURE is the most it can ever observe: a
// session is named at most four times, all within its first four prompts, and in
// practice twice, because a pass comes later than the next prompt.
const MATURE_DEPTH = 4;

// The sidecar's shape is additive on purpose: `titles` stays a plain id -> string
// map, because bin/, the rail and the history index all read it directly and a
// richer value would have had to be unwrapped in each of them.
function readSidecar(value) {
  const titles = value?.titles && typeof value.titles === 'object' && !Array.isArray(value.titles)
    ? { ...value.titles } : {};
  const depths = value?.depths && typeof value.depths === 'object' && !Array.isArray(value.depths)
    ? { ...value.depths } : {};
  return { titles, depths };
}

// How much of the session the titler can actually see right now: the opener,
// plus the later prompts that say something the opener did not. A resumed
// session whose tail repeats the opening request must not read as growth, or it
// would buy a second identical title.
function contextDepth(entry) {
  const first = normalizeForCompare(entry?.first_prompt || entry?.command || '');
  const later = laterPrompts(entry, first);
  return 1 + later.length;
}

function normalizeForCompare(value) {
  return String(value || '').replace(/\s+/gu, ' ').trim().toLowerCase().slice(0, 240);
}

function laterPrompts(entry, firstNormalized) {
  const recent = Array.isArray(entry?.recent) ? entry.recent.filter(Boolean) : [];
  const seen = new Set([firstNormalized]);
  const later = [];
  for (const item of recent) {
    const key = normalizeForCompare(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    later.push(item);
  }
  return later;
}

function parseTimestamp(value) {
  const time = Date.parse(String(value || ''));
  return Number.isNaN(time) ? null : time;
}

const newerEntry = (a, b) => (!b || Number(a.mt || 0) > Number(b.mt || 0) ? a : b);

// Newest first. `cutoff` null takes every age. Uncut on purpose: see titleCandidateIds.
function titleCandidates(files, { titles = {}, depths = {} } = {}, cutoff = null) {
  const newest = new Map();
  for (const entry of Object.values(files || {})) if (entry?.id) newest.set(entry.id, newerEntry(entry, newest.get(entry.id)));
  const candidates = [];
  for (const [id, entry] of newest) {
    if (entry.delegatedBy || entry.native_title || entry.native_summary) continue;
    const prompt = entry.first_prompt;
    const command = entry.command;
    if (prompt && prompt.trimStart().startsWith(CHILD_TASK_PREFIX)) continue;
    // The titler's own claude -p children (see TITLER_CHILD_SIGNATURE): never
    // title a title call, or the naming process names itself forever.
    if (isTitlerChildPrompt(prompt)) continue;
    if (!prompt && (!command || SETTINGS_COMMANDS.has(String(command).split(/\s+/u)[0]))) continue;
    if (Object.hasOwn(titles, id)) {
      // A pre-existing sidecar has no depth for anything in it, and every one
      // of those titles was minted from the opening prompt alone, so 1 is the
      // truth about them rather than a default.
      const titledAt = Number(depths[id] || 1);
      if (titledAt >= MATURE_DEPTH || contextDepth(entry) <= titledAt) continue;
    }
    const last = parseTimestamp(entry.last);
    if (cutoff != null && (last == null || last < cutoff)) continue;
    candidates.push({ id, last: last ?? Date.now() });
  }
  return candidates.sort((a, b) => b.last - a.last);
}

function titleContext(entry) {
  const prompt = entry.first_prompt;
  const command = entry.command;
  let context = prompt
    ? `Title this session.\n<session-opening-prompt>\n${String(prompt).slice(0, 1200)}\n</session-opening-prompt>`
    : `Title this session.\n<session-opening-command>\n${String(command).slice(0, 200)}\n</session-opening-command>`;
  const later = laterPrompts(entry, normalizeForCompare(prompt || command || ''));
  if (later.length) context += `\n<later-prompts>\n${later.slice(0, 3).map((item) => `- ${String(item).slice(0, 200)}`).join('\n')}\n</later-prompts>`;
  return `${context}\nReply with only the title.`;
}

module.exports = {
  CHILD_TASK_PREFIX, TITLER_CHILD_SIGNATURE, DESCRIBER_CHILD_SIGNATURE,
  contextDepth, isTitlerChildPrompt, readSidecar, titleCandidates, titleContext,
};
