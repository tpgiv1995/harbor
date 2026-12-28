'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const LOCK_WAIT_MS = 4000;
const LOCK_STALE_MS = 15000;
const LOCK_MAX_AGE_MS = 60000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A folder an open file or a virus scan still holds can be removed a moment later.
const removeDir = (dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });

// While one program removes its lock folder, Windows refuses the others that name with
// "access denied" and not with "it exists": measured, 1 to 5 of 1,200 saves under load
// gave up at once instead of waiting. Those answers mean wait, up to the same deadline.
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);

async function ownerGone(dir) {
  let owner;
  try { owner = await fs.readFile(path.join(dir, 'owner'), 'utf8'); }
  catch { return true; }
  const pid = Number(owner);
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  // Signal zero sends no signal. Uncertain liveness delays recovery only
  // until the ceiling; PID reuse or EPERM must not lock the store forever.
  try { process.kill(pid, 0); return false; }
  catch (error) { return error?.code === 'ESRCH'; }
}

// Answers false, or the lock. An owner that outlives the ceiling (its machine slept, say) can
// lose the lock while it still works, so what it is about to save stands in a folder of its
// own inside the lock: a takeover removes that folder, and the late save has nothing to put in place.
async function acquireStoreLock(dir, { waitMs = LOCK_WAIT_MS } = {}) {
  // A store's injected clock dates documents; it must not freeze lock retries.
  const deadline = performance.now() + waitMs;
  try { await fs.mkdir(path.dirname(dir), { recursive: true }); }
  catch { return false; }
  let firstAttempt = true;
  while (firstAttempt || performance.now() < deadline) {
    firstAttempt = false;
    try {
      await fs.mkdir(dir);
    } catch (error) {
      if (waitMs === 0) return false;
      if (HELD.has(error?.code)) { await sleep(25); continue; }
      if (error?.code !== 'EEXIST') return false;
      let stat;
      try { stat = await fs.stat(dir); }
      catch (statError) {
        if (statError?.code === 'ENOENT') continue;
        if (HELD.has(statError?.code)) { await sleep(25); continue; }
        return false;
      }
      const age = Date.now() - stat.mtimeMs;
      if (age > LOCK_MAX_AGE_MS || (age > LOCK_STALE_MS && await ownerGone(dir))) {
        try { await removeDir(dir); }
        catch { return false; }
      } else await sleep(25);
      continue;
    }
    const own = path.join(dir, randomUUID());
    try {
      await fs.mkdir(own);
      await fs.writeFile(path.join(dir, 'owner'), String(process.pid), { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      // Two programs clearing one abandoned lock can meet here: the first to sign has it.
      if (error?.code === 'EEXIST' || error?.code === 'ENOENT' || HELD.has(error?.code)) {
        await removeDir(own).catch(() => {});
        // Not signed: gone again if it is empty, and left alone if another program signed it.
        if (HELD.has(error?.code)) await fs.rmdir(dir).catch(() => {});
        continue;
      }
      await removeDir(dir).catch(() => {});
      return false;
    }
    return {
      temp: path.join(own, 'document'),
      // From the inside out, and never the whole folder at once: this owner may have slept
      // past the ceiling, and what stands at that name now is another program's lock. That
      // its own folder is there to remove is the proof that the lock is still this one.
      async release() {
        try { await fs.rm(own, { recursive: true, maxRetries: 5, retryDelay: 25 }); } catch { return; }
        await fs.rm(path.join(dir, 'owner'), { force: true, maxRetries: 5, retryDelay: 25 }).catch(() => {});
        for (let attempt = 1; attempt <= 6; attempt += 1) {
          try { await fs.rmdir(dir); return; } catch (error) {
            if (!HELD.has(error?.code) && error?.code !== 'ENOTEMPTY') return;
            await sleep(25 * attempt);
          }
        }
      },
    };
  }
  return false;
}

async function textOf(file) {
  try { return await fs.readFile(file, 'utf8'); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}

// Windows refuses to replace a file while another program has it open (EPERM), and these
// documents are read by the desktop, the phone server and the command line tools whenever one
// of them saves. A read lasts milliseconds, so the replacement waits for it. `was` is the text
// the new document was made from (null for no file): when the wait ends on another text, the
// save is refused with STORE_CHANGED, and the caller makes its change again on what is there.
const STORE_CHANGED = 'ESTORECHANGED';
async function replaceStoreFile(temp, file, { rename = fs.rename, was } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      if (attempt > 1 && was !== undefined && await textOf(file) !== was) {
        throw Object.assign(new Error(`${file} was changed by another program while it was being saved; try again`), { code: STORE_CHANGED });
      }
      await rename(temp, file);
      return;
    } catch (error) {
      if (attempt > 12 || !['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) {
        await fs.rm(temp, { force: true }).catch(() => {});
        throw error;
      }
      await sleep(25 * attempt);
    }
  }
}

// Put a document in place as the owner of its lock, and only as its owner.
async function saveUnderLock(lock, file, text, { was, backup = null } = {}) {
  try {
    await fs.writeFile(lock.temp, text, 'utf8');
    if (backup) await backup();
    await replaceStoreFile(lock.temp, file, { was });
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    throw Object.assign(new Error('another program took over this file before it was saved; try again'), { retryable: true });
  }
}

// Make a change again when the document moved underneath it, a few times at most.
async function withFreshDocument(change) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await change(); }
    catch (error) { if (error?.code !== STORE_CHANGED || attempt >= 3) throw error; }
  }
}

module.exports = { acquireStoreLock, replaceStoreFile, saveUnderLock, withFreshDocument, textOf, STORE_CHANGED };
