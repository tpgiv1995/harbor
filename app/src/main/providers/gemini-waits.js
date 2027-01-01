'use strict';

// A closed tile has no transcript subscriber. The pane still reports foreground work,
// tool confirmations, and the end of a turn through its status command. The folder is
// watched, so nothing is asked on a clock; while agy works the line is redrawn about three
// times a second, and a burst of writes is read once. The folder also holds thousands of
// Claude's records, which are passed over by name.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { geminiForeground } = require('./gemini-status-tee.cjs');

const FILE = /^gemini-([0-9a-f-]{36})\.json$/i;

const geminiAgentStatus = status => status?.waits ? 'blocked' : status?.working ? 'working' : status?.idle ? 'idle' : null;

function createGeminiWaits({ contextDir, onChange = () => {}, watch = fs.watch, readFile = (file) => fsp.readFile(file, 'utf8'), readdir = fsp.readdir, everyMs = 300, retryMs = 30_000 } = {}) {
  const known = new Map(); // conversation id -> { waits, idle, atMs }
  const pending = new Set();
  let watcher = null;
  let retry = null;
  let onLaunch = null;
  let timer = null;
  let closed = false;
  let flushing = Promise.resolve();

  const read = async (id) => {
    try {
      const record = JSON.parse(await readFile(path.join(contextDir, `gemini-${id}.json`)));
      const working = geminiForeground(record);
      return { waits: record.tool_confirmation_pending === true, idle: !working && record.agent_state === 'idle',
        ...(working ? { working } : {}), ...(record.launchId ? { launchId: record.launchId } : {}),
        atMs: Number(record.writtenAtMs) || 0 };
    } catch (error) {
      return error.code === 'ENOENT' ? { waits: false, idle: false, atMs: 0 } : null; // null: not readable just now, so nothing changes
    }
  };
  const flush = async () => {
    const ids = [...pending];
    pending.clear();
    const changed = [];
    for (const id of ids) {
      const now = await read(id);
      if (!now) continue;
      const old = known.get(id);
      if (geminiAgentStatus(old) !== geminiAgentStatus(now) || old?.launchId !== now.launchId) changed.push(id);
      known.set(id, now);
    }
    if (changed.length && !closed) onChange(changed);
  };
  const soon = () => {
    if (timer || closed) return;
    timer = setTimeout(() => { timer = null; flushing = flushing.then(flush, flush); }, everyMs);
    timer.unref?.();
  };
  const note = (name) => {
    const id = FILE.exec(String(name || ''))?.[1];
    if (id) { pending.add(id); soon(); }
  };

  // A watch can disappear with its folder or overflow. Reinstall before listing, so a change
  // during recovery is either in the listing or queued. Retry only while the watch is down.
  const rearm = () => {
    if (closed || retry) return;
    retry = setTimeout(() => { retry = null; start(); }, retryMs);
    retry.unref?.();
  };
  async function start() {
    if (closed || watcher) return;
    try {
      await fsp.mkdir(contextDir, { recursive: true });
      if (closed) return;
      watcher = watch(contextDir, { persistent: false }, (_event, name) => {
        if (/^gemini-launch-[0-9a-f-]{36}\.json$/i.test(String(name))) onLaunch?.();
        else note(name);
      });
      watcher.on?.('error', () => { watcher?.close?.(); watcher = null; rearm(); });
      for (const id of known.keys()) pending.add(id);
      for (const name of await readdir(contextDir)) note(name);
      if (pending.size) soon();
      onLaunch?.();
    } catch { watcher?.close?.(); watcher = null; rearm(); }
  }

  return {
    start,
    onLaunch(fn) { onLaunch = fn; },
    get: (id) => known.get(id) || null,
    settled: () => flushing,
    close() {
      closed = true;
      clearTimeout(timer);
      clearTimeout(retry);
      onLaunch = null;
      watcher?.close?.();
    },
  };
}

module.exports = { createGeminiWaits, geminiAgentStatus };
