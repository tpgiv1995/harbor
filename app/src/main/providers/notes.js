'use strict';

const { watchPath } = require('../watch-path.js');
const { acquireStoreLock, saveUnderLock, withFreshDocument, STORE_CHANGED } = require('../store-lock.js');
const { readQuarantine } = require('../store-quarantine.js');

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const model = require('../../shared/notes-model.cjs');
const notesFile = require('../../shared/tasks-file.cjs');

const BACKUP_SUFFIX = '.bak';
const WATCH_DEBOUNCE_MS = 150;
const LOCK_SUFFIX = '.lock';

function resolveNotesFile({ env = process.env, configuredFile = null, app = null } = {}) {
  if (env.HARBOR_NOTES_FILE) return path.resolve(env.HARBOR_NOTES_FILE);
  const electronApp = app || (configuredFile ? null : require('electron').app);
  return notesFile.resolveNotesFile({
    env,
    configuredFile,
    userDataPath: electronApp ? electronApp.getPath('userData') : undefined,
  });
}

function serialize(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function createNoteStore(options = {}) {
  const file = options.file || resolveNotesFile(options);
  const logger = options.logger || console;
  const now = options.now || (() => Date.now());
  const directory = path.dirname(file);
  const basename = path.basename(file);
  const backupFile = file + BACKUP_SUFFIX;
  const lockDir = file + LOCK_SUFFIX;

  let chain = Promise.resolve();
  let lastWritten = null;
  let watcher = null;
  const listeners = new Set();
  let debounce = null;

  async function readRaw(target) {
    try {
      return await fsp.readFile(target, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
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
      logger.error(`Harbor notes: cannot read ${file}:`, error);
      state.recovery = { kind: 'unreadable', detail: String(error?.message || error) };
      return model.emptyDoc();
    }
    if (text === null) return model.emptyDoc();

    try {
      const parsed = JSON.parse(text);
      const doc = model.normalizeDoc(parsed, { now: now() });
      if (lock && model.mintsIds(parsed)) state.text = await save(doc, lock, text).catch(() => text);
      return doc;
    } catch (parseError) {
      if (parseError instanceof SyntaxError) {
        logger.error(`Harbor notes: ${file} is not valid JSON:`, parseError);
      } else {
        logger.error(`Harbor notes: could not normalise ${file}:`, parseError);
        throw parseError;
      }
    }

    let fromBackup = null;
    try {
      const backupText = await readRaw(backupFile);
      if (backupText !== null) {
        fromBackup = model.normalizeDoc(JSON.parse(backupText), { now: now() });
      }
    } catch { /* the backup is no better than the file */ }

    if (!lock) {
      state.recovery = { kind: fromBackup ? 'backup-read-only' : 'corrupt-read-only', detail: file };
      return fromBackup || model.emptyDoc();
    }

    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    const quarantine = `${file}.corrupt-${stamp}`;
    try {
      await fsp.rename(file, quarantine);
    } catch (error) {
      logger.error('Harbor notes: could not set aside the unreadable file:', error);
      state.recovery = { kind: 'corrupt-locked', detail: file };
      return fromBackup || model.emptyDoc();
    }
    state.recovery = { kind: fromBackup ? 'restored-backup' : 'corrupt', detail: quarantine };
    return fromBackup || model.emptyDoc();
  }

  async function save(doc, lock, was) {
    const text = serialize(doc);
    await fsp.mkdir(directory, { recursive: true }).catch(() => {});
    const backup = () => fsp.copyFile(file, backupFile).catch(() => { /* first write, nothing to back up */ });
    await saveUnderLock(lock, file, text, { was, backup });
    lastWritten = text;
    return text;
  }

  function notify(doc) {
    for (const listener of listeners) {
      try { listener(doc); } catch { /* one listener cannot break the store */ }
    }
  }

  function startWatch() {
    if (watcher || listeners.size === 0) return;
    try {
      fs.mkdirSync(directory, { recursive: true });
      watcher = watchPath(directory, (_event, filename) => {
        if (filename && filename.toString() !== basename) return;
        clearTimeout(debounce);
        debounce = setTimeout(async () => {
          const text = await readRaw(file).catch(() => null);
          if (text !== null && text === lastWritten) return;
          const result = await readDocument();
          if (result.ok) notify(result.doc);
        }, WATCH_DEBOUNCE_MS);
        debounce.unref?.();
      });
      watcher.on('error', () => {});
    } catch {
      watcher = null;
    }
  }

  async function applyLocked(op, lock) {
    const state = {};
    const doc = await load({ lock, state });
    const { recovery } = state;
    // A file the store could not READ must never be saved over: with a
    // transient EPERM/EBUSY (a scanner holding the file) load() answers the
    // fallback doc, and applying a mutation on top of it would rename an
    // almost-empty document over every note on disk. Refusing keeps the disk
    // untouched and surfaces the reason. A quarantined file also needs an
    // explicit restoration before a mutation may create a new main document.
    if (['unreadable', 'corrupt-locked', 'corrupt', 'restored-backup'].includes(recovery?.kind)) {
      return {
        ok: false,
        reason: `notes file could not be read (${recovery.kind}); refusing to save over it`,
        doc,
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
      logger.error('Harbor notes: write failed:', error);
      return {
        ok: false,
        ...(error?.retryable ? { retryable: true } : {}),
        reason: `could not save to ${file}: ${error?.message || error}`,
        doc,
        recovery,
      };
    }
    return {
      ok: true,
      doc: result.doc,
      recovery,
      noteId: result.noteId,
      groupId: result.groupId,
      removed: result.removed,
      movedNotes: result.movedNotes,
      // An edit that carried its base (notes-model updateFromBase) says how it
      // landed: merged with an edit made elsewhere, or kept as its own note.
      merged: result.merged,
      conflictCopyId: result.conflictCopyId,
      conflictFields: result.conflictFields,
    };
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
        ...(failed ? { retryable: true, reason: `notes file could not be read (${recovery.kind}); retry the read` } : {}),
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
    read: readDocument,
    mutate(op) { return withLock((lock) => applyLocked(op, lock)); },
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
      if (watcher) {
        watcher.close();
        watcher = null;
      }
    },
  };
}

module.exports = { createNoteStore, resolveNotesFile };
