'use strict';

const { watchPath } = require('../watch-path.js');
const { acquireStoreLock, saveUnderLock, withFreshDocument, STORE_CHANGED } = require('../store-lock.js');
const { readQuarantine } = require('../store-quarantine.js');

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const model = require('../../shared/tasks-model.cjs');
const tasksFile = require('../../shared/tasks-file.cjs');

// The task store's file end. Everything about WHAT a mutation means lives in
// shared/tasks-model.cjs; this module only owns getting a document safely on and
// off disk.
//
// The file is deliberately plain, readable, hand-editable JSON in the user's own
// config directory (the same place project icons live), not a database: a task
// list is the last thing that should need Harbor running to be recoverable, and
// an agent or a script can read it with `jq`.
//
// Three properties this has to hold, because losing a task list is not a bug the
// user forgives:
//   1. A write is ATOMIC. Serialise, write a temp file, rename over the target.
//      A crash mid-write leaves either the old file or the new one, never half.
//   2. The previous good copy survives every write as tasks.json.bak.
//   3. Unreadable JSON is never overwritten. It is moved aside with a timestamp
//      and reported, so the worst case is "your tasks are in this file" rather
//      than "your tasks are gone".

const BACKUP_SUFFIX = '.bak';
const WATCH_DEBOUNCE_MS = 150;
// Cross-PROCESS locking, not just in-process serialising. Harbor is no longer
// the only writer: bin/harbor-tasks lets a Claude session add and edit tasks
// while the app is open, so a read-modify-write that is only safe inside one
// process can lose whichever side finished second. mkdir is the atomic primitive
// every platform agrees on.
const LOCK_SUFFIX = '.lock';

/**
 * Where the document lives. The precedence rule itself lives in
 * shared/tasks-file.cjs, because bin/harbor-tasks (the CLI a Claude session
 * drives) has to resolve the SAME file and a second copy of the rule would
 * eventually point an agent at a different file from the one on screen.
 *
 * Electron's userData is supplied here rather than derived, so a relocated
 * profile relocates the file with it and an isolated harness is already
 * isolated without anyone remembering to set anything.
 */
function resolveTasksFile({ env = process.env, configuredFile = null, app = null } = {}) {
  if (env.HARBOR_TASKS_FILE) return path.resolve(env.HARBOR_TASKS_FILE);
  const electronApp = app || (configuredFile ? null : require('electron').app);
  return tasksFile.resolveTasksFile({
    env,
    configuredFile,
    userDataPath: electronApp ? electronApp.getPath('userData') : undefined,
  });
}

function serialize(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function createTaskStore(options = {}) {
  const file = options.file || resolveTasksFile(options);
  const logger = options.logger || console;
  const now = options.now || (() => Date.now());
  const directory = path.dirname(file);
  const basename = path.basename(file);
  const backupFile = file + BACKUP_SUFFIX;
  const lockDir = file + LOCK_SUFFIX;

  // Every mutation runs on one chain. Two IPC calls landing in the same tick
  // (tick a box, then tick another) would otherwise both read the pre-change
  // document and the second write would erase the first.
  let chain = Promise.resolve();
  let lastWritten = null;
  let watcher = null;
  const listeners = new Set();
  let debounce = null;

  async function readRaw(target) {
    try {
      return await fsp.readFile(target, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function load({ lock = null, state = {} } = {}) {
    state.recovery = null;
    let text = null;
    try {
      text = await readRaw(file);
      state.text = text;
      if (text === null) {
        const quarantined = await readQuarantine(file, model, now());
        if (quarantined) { state.recovery = quarantined.recovery; return quarantined.doc; }
      }
    } catch (error) {
      logger.error(`Harbor tasks: cannot read ${file}:`, error);
      state.recovery = { kind: 'unreadable', detail: String(error?.message || error) };
      return model.emptyDoc(now());
    }
    if (text === null) return model.emptyDoc(now());

    try {
      const parsed = JSON.parse(text);
      const doc = model.normalizeDoc(parsed, { now: now() });
      // A hand-added entry with no id of its own gets a fresh one on every
      // read, so nothing could reference it: ticking that task's box would be
      // told it does not exist. Writing the repaired document back once makes
      // the invented ids real.
      if (lock && model.mintsIds(parsed)) state.text = await save(doc, lock, text).catch(() => text);
      return doc;
    } catch (parseError) {
      if (parseError instanceof SyntaxError) {
        logger.error(`Harbor tasks: ${file} is not valid JSON:`, parseError);
      } else {
        logger.error(`Harbor tasks: could not normalise ${file}:`, parseError);
        throw parseError;
      }
    }

    // Corrupt. Try the backup before doing anything destructive.
    let fromBackup = null;
    try {
      const backupText = await readRaw(backupFile);
      if (backupText !== null) fromBackup = model.normalizeDoc(JSON.parse(backupText), { now: now() });
    } catch { /* the backup is no better than the file */ }

    if (!lock) {
      state.recovery = { kind: fromBackup ? 'backup-read-only' : 'corrupt-read-only', detail: file };
      return fromBackup || model.emptyDoc(now());
    }

    // Never overwrite bytes we could not read. Move them aside under a name
    // that says what they are, so recovery is a text editor away.
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    const quarantine = `${file}.corrupt-${stamp}`;
    try {
      await fsp.rename(file, quarantine);
    } catch (error) {
      logger.error(`Harbor tasks: could not set aside the unreadable file:`, error);
      state.recovery = { kind: 'corrupt-locked', detail: file };
      return fromBackup || model.emptyDoc(now());
    }
    state.recovery = {
      kind: fromBackup ? 'restored-backup' : 'corrupt',
      detail: quarantine,
    };
    return fromBackup || model.emptyDoc(now());
  }

  async function save(doc, lock, was) {
    const text = serialize(doc);
    await fsp.mkdir(directory, { recursive: true }).catch(() => {});
    // Keep the copy we are about to replace. copyFile, not rename: a rename
    // would leave no target for a moment, and a reader in that gap would decide
    // the user has no tasks.
    const backup = () => fsp.copyFile(file, backupFile).catch(() => { /* first write, nothing to back up */ });
    await saveUnderLock(lock, file, text, { was, backup });
    lastWritten = text;
    return text;
  }

  function notify(doc) {
    for (const listener of listeners) {
      try { listener(doc); } catch { /* a bad listener must not break the store */ }
    }
  }

  function startWatch() {
    if (watcher || listeners.size === 0) return;
    try {
      fs.mkdirSync(directory, { recursive: true });
      // Watch the DIRECTORY, not the file: an atomic write replaces the inode,
      // and a file watch would follow the old one into the void after the first
      // save. Filtering on the basename keeps the noise out.
      watcher = watchPath(directory, (_event, filename) => {
        if (filename && filename.toString() !== basename) return;
        clearTimeout(debounce);
        debounce = setTimeout(async () => {
          // Our own writes come back through this watcher; comparing against
          // the exact bytes we last wrote keeps the renderer from repainting
          // for every keystroke it just caused.
          const text = await readRaw(file).catch(() => null);
          if (text !== null && text === lastWritten) return;
          const result = await readDocument();
          if (result.ok) notify(result.doc);
        }, WATCH_DEBOUNCE_MS);
        debounce.unref?.();
      });
      watcher.on('error', () => { /* watcher death costs live refresh, nothing else */ });
    } catch {
      watcher = null;
    }
  }

  // Only a lock owner may repair ids or quarantine corruption. A busy reader
  // still gets a snapshot, without either of those write-side effects.
  function withLock(operation) {
    const run = chain.then(async () => {
      const lock = await acquireStoreLock(lockDir);
      if (!lock) {
        return { ok: false, retryable: true, reason: `could not lock ${file}; retry the change` };
      }
      try { return await withFreshDocument(() => operation(lock)); }
      catch (error) {
        if (error?.code !== STORE_CHANGED) throw error;
        return { ok: false, retryable: true, reason: error.message };
      } finally { await lock.release(); }
    });
    chain = run.catch(() => {});
    return run;
  }

  async function readDocument() {
    const snapshot = async (lock) => {
      const state = {};
      const doc = await load({ lock, state });
      const { recovery } = state;
      const failed = ['unreadable', 'corrupt-locked', 'corrupt-read-only'].includes(recovery?.kind);
      return {
        ok: !failed, doc, recovery,
        ...(!lock ? { repairDeferred: true } : {}),
        ...(failed ? { retryable: true, reason: `tasks file could not be read (${recovery.kind}); retry the read` } : {}),
      };
    };
    // Reads never queue behind a waiting writer. Only an immediate owner may repair.
    const lock = await acquireStoreLock(lockDir, { waitMs: 0 });
    if (!lock) return snapshot(null);
    try { return await snapshot(lock); }
    finally { await lock.release(); }
  }

  return {
    file,

    /** The document as it is on disk right now, plus any recovery news. */
    read: readDocument,

    /** A refused operation leaves the file untouched and answers with a reason. */
    mutate(op) { return withLock((lock) => applyLocked(op, lock)); },

    /** Live updates for edits that did not come from this process. */
    subscribe(listener) {
      listeners.add(listener);
      startWatch();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && watcher) {
          clearTimeout(debounce);
          watcher.close();
          watcher = null;
        }
      };
    },

    close() {
      listeners.clear();
      clearTimeout(debounce);
      if (watcher) { watcher.close(); watcher = null; }
    },
  };


  // The read-modify-write itself. Kept separate so mutate() reads as exactly
  // what it is: take the lock, do this, release.
  async function applyLocked(op, lock) {
    const state = {};
    const doc = await load({ lock, state });
    const { recovery } = state;
    if (['unreadable', 'corrupt-locked', 'corrupt', 'restored-backup'].includes(recovery?.kind)) {
      return {
        ok: false,
        retryable: true,
        reason: `tasks file could not be read (${recovery.kind}); refusing to save over it`,
        recovery,
      };
    }
    const result = model.applyOp(doc, op, { now: now() });
    if (!result.ok) {
      return {
        ok: false, reason: result.reason, doc, recovery,
        ...(result.conflict ? { conflict: true, conflictFields: result.conflictFields } : {}),
      };
    }
    try {
      await save(result.doc, lock, state.text);
    } catch (error) {
      if (error?.code === STORE_CHANGED) throw error; // changed meanwhile: withLock makes the change again on top
      logger.error('Harbor tasks: write failed:', error);
      return {
        ok: false,
        ...(error?.retryable ? { retryable: true } : {}),
        reason: `could not save to ${file}: ${error?.message || error}`,
        doc,
        recovery,
      };
    }
    // `removed` matters as much as the ids: it is how a caller reports "deleted
    // that task and its 2 sub-tasks" instead of silently understating what it
    // just destroyed.
    return {
      ok: true,
      doc: result.doc,
      recovery,
      taskId: result.taskId,
      listId: result.listId,
      removed: result.removed,
      // An edit that carried its base (tasks-model rebaseTaskPatch) says how it
      // landed: merged with an edit made elsewhere, or kept as its own task.
      merged: result.merged,
      conflictCopyId: result.conflictCopyId,
      conflictFields: result.conflictFields,
    };
  }
}

module.exports = { createTaskStore, resolveTasksFile };
