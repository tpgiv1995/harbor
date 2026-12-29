'use strict';

// WHICH PLAN A SESSION BELONGS TO, from what each config home recorded about it. Moved out
// of history-index.js as it was (2026-12-26), for the catalog to share.

const fs = require('node:fs');
const path = require('node:path');
const { discoverProfiles } = require('../config/homes.js');
const { jsonObject, splitLines } = require('./claude-transcript.js');

const UUID_BARE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
// Everything buildHomeMap reads under a config home, and therefore everything
// whose on-disk stamp invalidates its memo.
const HOME_MAP_INPUTS = ['history.jsonl', 'session-env', 'file-history'];

// What a file or folder was when it was last looked at; '-' when it does not answer.
function inputStampWith(fsImpl) {
  return function inputStamp(target) {
    try {
      // Identity too (bigint, exact): a file swapped in with the same size and
      // mtime is another input (Astra review round 3).
      const stat = fsImpl.statSync(target, { bigint: true });
      return `${stat.mtimeNs ?? stat.mtimeMs}:${stat.size}:${stat.dev}:${stat.ino}`;
    } catch {
      return '-';
    }
  };
}

function createHomeMap({ home, profiles = null, fs: fsImpl = fs, now: nowMs = Date.now, refreshFloorMs = 10_000 }) {
  const inputStamp = inputStampWith(fsImpl);
  let homeMapMemo = null;
  // EACH HOME'S INPUTS ARE READ ONLY AS FAR AS THEY CHANGED (2026-11-06). Any
  // prompt in any session appends to its home's history.jsonl, which changed
  // the memo stamp below, and the rebuild re-parsed every home's history.jsonl
  // (4.2 MB across seven homes on Pat's machine) and re-listed every
  // session-env and file-history folder (about 19,000 names) on almost every
  // rail refresh, in the app and in the phone server. Per home now: the
  // history file's complete lines are counted once and a grown file is read
  // from where the last read stopped (the bytes after its last newline are
  // re-read each time, exactly as a full read sees them); a folder is listed
  // again only when its own stamp changed. Anything else (a shorter file, a
  // changed first line, a read error) reads that input whole, as before.
  const homeInputs = new Map(); // `${root}\n${name}` -> cached contribution
  let homeMapRetry = false; // an input failed to read: the built map must not be memoized
  function historyCounts(root) {
    const file = path.join(root, 'history.jsonl');
    const key = `${root}\nhistory.jsonl`;
    // Per session: how many prompts this home recorded, and when the latest
    // one was. The value is replaced, never mutated, because the cached map is
    // copied shallowly on every read.
    const countLines = (text, into) => {
      for (const line of splitLines(text)) {
        const obj = jsonObject(line);
        if (!obj || !obj.sessionId) continue;
        const prev = into.get(obj.sessionId);
        const at = Number.isFinite(obj.timestamp) ? obj.timestamp : 0;
        into.set(obj.sessionId, { count: (prev?.count || 0) + 1, last: Math.max(prev?.last || 0, at) });
      }
    };
    let fd = null;
    try {
      fd = fsImpl.openSync(file, 'r');
      const info = fsImpl.fstatSync(fd, { bigint: true });
      const size = Number(info.size);
      const identity = `${info.dev}:${info.ino}`; // exact: bigint (Astra review round 3)
      const mtime = String(info.mtimeNs ?? info.mtimeMs);
      let cached = homeInputs.get(key);
      const headLength = Math.min(256, size);
      const head = Buffer.alloc(headLength);
      fsImpl.readSync(fd, head, 0, headLength, 0);
      const headText = head.toString('latin1');
      // The same file, grown: no shorter than what was counted, and its first
      // bytes unchanged. Anything else is a new file and is read whole.
      // Also a new file: another identity, or the same size as last read with a
      // different mtime (rewritten in place; Astra review round 2).
      if (!cached || size < cached.completeTo || headText.length < cached.head.length || !headText.startsWith(cached.head)
        || cached.identity !== identity || (size === cached.size && mtime !== cached.mtime)) {
        cached = { head: headText, completeTo: 0, counts: new Map() };
      }
      const length = size - cached.completeTo;
      const buffer = Buffer.alloc(Math.max(0, length));
      if (length > 0) fsImpl.readSync(fd, buffer, 0, length, cached.completeTo);
      const lastNewline = buffer.lastIndexOf(0x0a);
      const complete = lastNewline >= 0 ? buffer.subarray(0, lastNewline + 1) : buffer.subarray(0, 0);
      const counts = new Map(cached.counts);
      if (complete.length) countLines(complete.toString('utf8'), counts);
      const next = { head: headText, completeTo: cached.completeTo + complete.length, counts, identity, size, mtime };
      homeInputs.set(key, next);
      // The unfinished last line counts exactly as a whole-file read counts it.
      const tail = buffer.subarray(complete.length);
      if (!tail.length) return counts;
      const withTail = new Map(counts);
      countLines(tail.toString('utf8'), withTail);
      return withTail;
    } catch (error) {
      // No history file is an empty contribution (a profile need not have
      // one). A file that would not read right now is not: keep the last good
      // counts and leave the map unmemoized so the next call reads it again
      // (Astra review round 3).
      if (error?.code === 'ENOENT') { homeInputs.delete(key); return new Map(); }
      homeMapRetry = true;
      return homeInputs.get(key)?.counts || new Map();
    } finally {
      if (fd !== null) try { fsImpl.closeSync(fd); } catch { /* already closed */ }
    }
  }
  function folderIds(root, directory) {
    const target = path.join(root, directory);
    const key = `${root}\n${directory}`;
    const stamp = inputStamp(target);
    const cached = homeInputs.get(key);
    if (cached && cached.stamp === stamp && stamp !== '-') return cached.ids;
    let ids = [];
    try {
      ids = fsImpl.readdirSync(target).filter((name) => UUID_BARE_RE.test(name)).map((name) => name.slice(0, 36));
    } catch (error) {
      // A folder that is not there is an empty contribution. One that would not
      // list right now is not: keep the last good answer and ask again next
      // time, never cache the failure as "empty" (Astra review round 2).
      if (error?.code !== 'ENOENT') {
        homeMapRetry = true;
        return cached ? cached.ids : [];
      }
    }
    homeInputs.set(key, { stamp, ids });
    return ids;
  }
  // When a session first started in this home: Claude Code creates the empty
  // `session-env/<id>` folder at startup and never touches it again. Asked only
  // for a session found in SEVERAL homes (235 of 28,238 on Pat's machine,
  // 2026-11-15) with prompts in at least one, and only for a home whose
  // history has no prompt of it yet, and remembered until that home's
  // session-env listing changes,
  // because folderIds replaces the entry (and so drops these answers) whenever
  // it re-lists the folder.
  function sessionEnvStartMs(root, id) {
    const entry = homeInputs.get(`${root}\nsession-env`);
    if (entry && !entry.starts) entry.starts = new Map();
    if (entry?.starts.has(id)) return entry.starts.get(id);
    let ms = 0;
    try { ms = Number(fsImpl.statSync(path.join(root, 'session-env', id)).mtimeMs) || 0; } catch { ms = 0; }
    entry?.starts.set(id, ms);
    return ms;
  }
  let homesCheckedAt = -Infinity;

  function buildHomeMap(force = false) {
    // Metadata bursts share the refresh floor. Fresh attribution is checked
    // at most once per floor, never once per Orch candidate or send lookup.
    if (!force && homeMapMemo && nowMs() - homesCheckedAt < refreshFloorMs) return homeMapMemo.map;
    homesCheckedAt = nowMs();
    // With no configured profiles, the homes are DISCOVERED from the machine
    // rather than assumed. This used to be a literal three-entry list ending in
    // a `.claude-<person's-name>` directory nobody else owns, which meant an
    // unconfigured index scored every session against one specific person's
    // account layout and attributed nothing on anybody else's.
    const homes = profiles && profiles.length
      ? profiles.filter((profile) => profile && profile.configHome && profile.id).map((profile, index) => [index, profile.configHome, profile.id])
      : discoverProfiles(home).map((profile, index) => [index, profile.configHome, profile.id]);
    // The memo key names every input the map is built from, so a home that
    // appears or disappears, an appended history.jsonl, or a new session-env /
    // file-history entry each invalidate it, and nothing else does.
    const stamp = homes.map(([, root, id]) => [id, root, ...HOME_MAP_INPUTS.map((name) => inputStamp(path.join(root, name)))].join('|')).join('\n');
    if (homeMapMemo && homeMapMemo.stamp === stamp) return homeMapMemo.map;
    homeMapRetry = false;
    // A SESSION BELONGS TO THE HOME IT RAN IN MOST RECENTLY, not the one with
    // the most traces (2026-11-15). A session can move between plans (Harbor's
    // plan move, or a resume on another home), and every home it ever ran in
    // keeps its traces. Scoring by count kept a session on the plan where it
    // had MORE prompts: Vox ran on work from 04:07Z to 11:11Z (31 prompts),
    // was relaunched on personal at 16:56Z, and the rail badge still said S
    // for five hours while every turn billed personal. The same map answers
    // `meta.home`, which is what an unattributed resume launches on, so a
    // count winner could also put a session that had moved OFF a plan back
    // onto it. Recency is the latest prompt in that home's history.jsonl or
    // the session's first start there (its session-env folder), whichever is
    // later; the count rule stands only when no home has a time to offer.
    const scores = new Map();
    const lasts = new Map();
    const score = (id, index, amount) => {
      if (!scores.has(id)) scores.set(id, Array(homes.length).fill(0));
      scores.get(id)[index] += amount;
    };
    const envHomes = new Map();
    for (const [index, root] of homes) {
      for (const [id, { count, last }] of historyCounts(root)) {
        score(id, index, 2 * count);
        if (last > 0) {
          if (!lasts.has(id)) lasts.set(id, Array(homes.length).fill(0));
          lasts.get(id)[index] = last;
        }
      }
      for (const directory of ['session-env', 'file-history']) {
        for (const id of folderIds(root, directory)) {
          score(id, index, 1);
          if (directory === 'session-env') {
            if (!envHomes.has(id)) envHomes.set(id, []);
            envHomes.get(id).push(index);
          }
        }
      }
    }
    const uniqueTop = (values) => {
      const top = Math.max(...values);
      return top > 0 && values.filter((value) => value === top).length === 1 ? values.indexOf(top) : -1;
    };
    const result = {};
    for (const [id, values] of scores) {
      let winner = -1;
      // Only a session with prompts somewhere is compared by time. Headless
      // runs write no history at all, and they are most of the sessions found
      // in several homes (about 490 stats a cold build would spend on them,
      // measured 2026-11-15); they keep the count rule.
      if (lasts.has(id) && values.filter((value) => value > 0).length > 1) {
        const recency = [...lasts.get(id)];
        // A start only says something about a home with no prompt yet (a
        // relaunch whose first prompt has not landed): anywhere else the
        // latest prompt already comes after the start, so no stat is spent.
        for (const index of envHomes.get(id) || []) {
          if (!recency[index]) recency[index] = sessionEnvStartMs(homes[index][1], id);
        }
        winner = uniqueTop(recency);
      }
      if (winner < 0) winner = uniqueTop(values);
      if (winner >= 0) result[id] = homes[winner][2];
    }
    // A map built while an input would not read is served, but not memoized:
    // the next call reads that input again.
    homeMapMemo = homeMapRetry ? null : { stamp, map: result };
    return result;
  }
  return buildHomeMap;
}

module.exports = { createHomeMap, inputStampWith };
