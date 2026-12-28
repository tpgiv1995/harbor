'use strict';

// The phone's view of the rail: only what its drawer can show.
//
// 2026-10-11: after a few seconds away, returning to the open app reloaded it,
// slowly. Measured on the live
// server that night: every phone (re)connect fetched the WHOLE rail model,
// 3.96 MB covering 4,368 sessions of history, received the same 3.96 MB again
// as a push right after, and re-fetched it every 15 s, while the drawer's
// default window shows the last 48 hours (a few dozen rows). On a phone that is
// a cold download, parse and render of all history on every return.
//
// So the server projects: live sessions, sessions waiting on an answer, and
// sessions inside the window the phone asked for (48 h by default; the drawer's
// Today/7d/30d/All choices ask for theirs), plus search across ALL history
// answered on demand and capped. Projects keep their shape and order, so the
// phone's grouping code runs unchanged on the smaller model.
//
// It also stamps each LIVE row with the context percentage Claude reported in
// its statusline tee (<contextDir>/<sessionId>.json, `used_percentage`), the
// same L1 ground truth the conversation header uses. Never a guess: no tee, no
// number.

const fs = require('node:fs');
const path = require('node:path');
const { contextPercent } = require('../main/providers/context-tee.js');

const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 2;
const SEARCH_LIMIT = 300;

function rowMs(session) {
  if (Number.isFinite(session?.lastActiveMs)) return session.lastActiveMs;
  const parsed = Date.parse(session?.lastActive || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

function alwaysShown(session) {
  return Boolean(session?.isLive || session?.needsAnswer || session?.blocked);
}

// The same fields the phone's own filter matched (title and project), plus the
// first prompt and folder, because a search is the only way to reach an old
// session now that history no longer rides the push.
function matches(session, project, needle) {
  const hay = [
    session.childTitle, session.title, session.firstPrompt, session.project,
    project?.label, session.cwd, session.model, session.id,
  ].filter(Boolean).join('\n').toLowerCase();
  return needle.split(/\s+/).filter(Boolean).every((word) => hay.includes(word));
}

function normalizeDays(days) {
  if (days === 'all') return 'all';
  const n = Number(days);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 3650) : DEFAULT_DAYS;
}

function projectRail(state, request = {}, { now = Date.now(), contextPct = null } = {}) {
  const model = state?.model && typeof state.model === 'object' && !Array.isArray(state.model) ? state.model : { projects: [] };
  const sourceProjects = Array.isArray(model.projects) ? model.projects : [];
  const query = String(request?.query || '').trim().toLowerCase();
  const days = normalizeDays(request?.days);
  const cutoff = days === 'all' ? -Infinity : now - days * DAY_MS;
  const limit = Math.max(1, Math.min(Number(request?.limit) || SEARCH_LIMIT, 1000));
  let totalRows = 0;
  let candidates = [];
  for (let p = 0; p < sourceProjects.length; p += 1) {
    const project = sourceProjects[p];
    for (const session of project?.sessions || []) {
      totalRows += 1;
      const keep = query ? matches(session, project, query) : (alwaysShown(session) || rowMs(session) >= cutoff);
      if (keep) candidates.push({ p, session });
    }
  }
  let truncated = false;
  if (candidates.length > limit && (query || days === 'all')) {
    // Newest first across projects, but a live or waiting row is never the one cut.
    const ranked = [...candidates].sort((a, b) => Number(alwaysShown(b.session)) - Number(alwaysShown(a.session)) || rowMs(b.session) - rowMs(a.session));
    const kept = new Set(ranked.slice(0, limit).map((c) => c.session));
    candidates = candidates.filter((c) => kept.has(c.session));
    truncated = true;
  }
  const byProject = new Map();
  for (const { p, session } of candidates) {
    const stamped = session.isLive && contextPct ? withContext(session, contextPct) : session;
    if (!byProject.has(p)) byProject.set(p, []);
    byProject.get(p).push(stamped);
  }
  const projects = [];
  for (let p = 0; p < sourceProjects.length; p += 1) {
    const sessions = byProject.get(p);
    if (sessions) projects.push({ ...sourceProjects[p], sessions, sessionCount: sessions.length });
  }
  return {
    ...state,
    model: { ...model, projects },
    phone: { days, query: query || null, totalRows, shownRows: candidates.length, truncated },
  };
}

function withContext(session, contextPct) {
  const pct = contextPct(session.id, session.provider);
  return Number.isFinite(pct) ? { ...session, contextPct: pct } : session;
}

// Reads the statusline tee for one session. Small JSON files, a handful of
// live sessions per projection, cached for a few seconds so a burst of pushes
// does not re-read them.
//
// NEVER A SYNCHRONOUS READ (2026-12-19). The projection runs on the server's
// main thread every 2 s while any session is live, and every live session's
// statusline rewrites its tee file every few seconds: the "file replaced over
// and over" whose folder NTFS holds for 5 to 27 s while it flushes a full
// journal (docs/claude/performance.md, 2026-12-06). A readFileSync there froze
// the phone server and dropped every phone with it. So a lookup answers from
// the cache at once and a stale entry is refreshed in the background, one file
// at a time; the next push carries the new number. `settle()` waits for the
// refreshes queued so far (tests).
function createContextReader(contextDir, {
  ttlMs = 5000,
  now = () => Date.now(),
  readFile = (file) => fs.promises.readFile(file, 'utf8'),
} = {}) {
  const cache = new Map();
  const wanted = new Set();
  let pumping = null;
  const pump = () => {
    if (pumping) return pumping;
    pumping = (async () => {
      while (wanted.size) {
        const name = wanted.values().next().value;
        wanted.delete(name);
        let pct = null;
        try {
          const raw = JSON.parse(await readFile(path.join(contextDir, `${name}.json`)));
          const value = contextPercent(raw);
          if (Number.isFinite(value)) pct = Math.max(0, Math.min(100, Math.round(value)));
        } catch (error) {
          // Only a tee that is gone has no number; one being rewritten keeps its last.
          pct = error?.code === 'ENOENT' ? null : cache.get(name)?.pct ?? null;
        }
        cache.set(name, { pct, at: now() });
      }
    })().finally(() => {
      pumping = null;
      if (wanted.size) pump();
    });
    return pumping;
  };
  const reader = (sessionId, provider) => {
    if (!contextDir || !sessionId || /[\\/]/.test(sessionId)) return null;
    // Gemini's status line writes its tee under its own prefix.
    const name = provider === 'gemini' ? `gemini-${sessionId}` : sessionId;
    const hit = cache.get(name);
    if (!hit || now() - hit.at >= ttlMs) {
      wanted.add(name);
      pump();
    }
    return hit ? hit.pct : null;
  };
  reader.settle = async () => { while (pumping) await pumping; };
  return reader;
}

module.exports = { projectRail, createContextReader, DEFAULT_DAYS, SEARCH_LIMIT };
