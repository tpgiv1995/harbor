'use strict';

const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { catalogFile } = require('../providers/catalog-store.js');
const { indexFile } = require('./store.cjs');

// The catalog's own pass names the files it saved. There is no second
// directory walk, and no waiting for the text writer on a catalog request.
function createSearch({ projectsDir, cacheDir, program, log = () => {}, onProgress }) {
  const catalog = catalogFile(cacheDir, projectsDir, program);
  const file = indexFile(cacheDir, projectsDir);
  const requests = new Map();
  let writer, reader, id = 0, closed = false, holding = false, settled = false;
  const live = new Map();
  let choices = new Map(), retiring = null;
  const start = role => {
    const worker = new Worker(__filename, { workerData: { conversationSearch: role, file, catalog, observe: Boolean(onProgress), choices } });
    live.set(worker, new Promise(resolve => worker.once('exit', () => { live.delete(worker); resolve(); })));
    worker.on('message', result => {
      if (result.kind === 'warning') return log('Conversation search: ' + result.code);
      if (result.progress && worker === writer) onProgress(result.progress);
      if (worker !== reader) return;
      const resolve = requests.get(result.id);
      if (!resolve) return;
      requests.delete(result.id);
      if (!requests.size) worker.unref();
      resolve(result.answer);
    });
    worker.on('error', err => log('Conversation search: ' + (err.code || 'worker stopped')));
    worker.on('exit', () => {
      if (worker === writer) writer = null;
      if (worker === reader) {
        reader = null;
        for (const resolve of requests.values()) resolve({ ok: false, rows: [] });
        requests.clear();
      }
    });
    worker.unref();
    return worker;
  };
  function write(event = {}) {
    if (closed || holding || !settled || retiring) return;
    if (!writer) writer = start('write');
    writer.postMessage(event);
  }
  function read(request) {
    if (closed) return Promise.resolve({ ok: false, rows: [] });
    if (!holding) write({ query: true });
    if (!reader) reader = start('read');
    const number = ++id;
    return new Promise(resolve => {
      requests.set(number, resolve);
      reader.ref();
      reader.postMessage({ id: number, ...request });
    });
  }
  function stop(worker) {
    if (!worker) return;
    worker.ref();
    worker.postMessage({ close: true });
    // Never hold a restart open for a blocked disk. Committed positions
    // survive a worker exit, even in the middle of a conversation.
    const timer = setTimeout(() => {
      worker.unref();
      worker.terminate().catch(() => {});
    }, 5000);
    return live.get(worker)?.finally(() => clearTimeout(timer));
  }
  function release() {
    if (writer) {
      retiring = stop(writer).then(() => {
        retiring = null;
        // A phone can reawaken while its writer is still giving up
        // the lock. Reconcile what arrived in that gap just once.
        if (!closed && !holding) write();
      });
      writer = null;
    }
    return retiring;
  }
  return {
    start(next = new Map()) {
      settled = true;
      const ids = [...new Set([...choices.keys(), ...next.keys()])].filter(id => choices.get(id) !== next.get(id));
      choices = next;
      if (!writer || ids.length) write({ choices, ids });
    },
    hold() { holding = true; return release(); },
    wake() { holding = false; write(); },
    changed: write,
    search: (query, before) => read({ query, before }),
    locate: (sessionId, hit) => read({ sessionId, hit }),
    close() {
      if (!closed) {
        closed = true;
        release();
        stop(reader);
      }
      let timer;
      return Promise.race([Promise.all([...live.values()]), new Promise(resolve => { timer = setTimeout(resolve, 7000); })])
        .finally(() => clearTimeout(timer));
    },
  };
}

function readWorker({ file }) {
  const { readSearch } = require('./store.cjs');
  const repair = require('./repair.cjs');
  let index, watch;
  function release() {
    const id = watch?.id;
    watch?.close();
    watch = null;
    index?.close();
    index = null;
    repair.released(file, id);
  }
  parentPort.on('message', ({ id, query, before, sessionId, hit, close }) => {
    if (close) { release(); parentPort.close(); return; }
    try {
      if (!index) {
        watch = repair.observe(file, release);
        if (!watch) { parentPort.postMessage({ id, answer: { ok: false, rows: [], preparing: true } }); return; }
        index = readSearch(file);
      }
      // Read the checkpoint first. A finishing writer must never make an
      // earlier, empty page look like it came from a complete index.
      const progress = hit == null ? index.status() : null;
      const answer = hit != null ? index.locate(hit.id, sessionId, hit.match) :
        { ok: true, progress, preparing: !progress, ...index.search(query, { before }) };
      parentPort.postMessage({ id, answer });
    } catch (err) {
      const key = watch?.id;
      release();
      let preparing = false;
      try { preparing = repair.signal(file, err, key); } catch { /* preserve the original failure */ }
      parentPort.postMessage({ id, answer: { ok: false, rows: [], preparing } });
    }
  });
}

function writeWorker({ file, catalog, observe, choices }) {
  const progress = observe ? state => parentPort.postMessage({ progress: state }) : undefined;
  const { createWriter } = require('./writer.cjs');
  const repair = require('./repair.cjs');
  let owner, watch, reopening, closing = false, retryAt = 0, triedAt = 0;
  const warn = err => parentPort.postMessage({ kind: 'warning', code: err.code || 'could not read a conversation' });
  async function failed(old, err) {
    if (closing || !old || old !== owner) return;
    owner = null;
    retryAt = Date.now() + 30000;
    watch?.close();
    let rebuild = !err;
    if (err) {
      warn(err);
      try { rebuild = repair.signal(file, err, watch?.id); } catch (reason) { warn(reason); }
    }
    await old.close();
    if (rebuild && !closing) {
      retryAt = 0;
      maintain({});
    }
  }
  // Arm before attempting to move anything. A reader may release its
  // lock the instant the last rename fails, even in another process.
  function beforeRepair() {
    reopening?.close();
    const pending = repair.duringRepair(file, () => {
      if (!closing && !owner && pending === reopening) {
        retryAt = 0;
        maintain({});
      }
    });
    reopening = pending;
  }
  function maintain({ ids, gone, query }) {
    if (closing || Date.now() < retryAt) return;
    try {
      if (!owner) {
        // User queries can resume an interrupted first fill after the
        // other application left. No timer probes for that transition.
        if (query && Date.now() - triedAt < 1000) return;
        triedAt = Date.now();
        const made = createWriter({ file, catalog, onError: warn, progress, choices, beforeRepair });
        reopening?.close();
        reopening = null;
        if (!made) return; // the other application is maintaining it
        owner = made;
        watch = repair.observe(file, () => failed(made));
        if (!watch) { failed(made); return; }
        made.reconcile();
        made.run().catch(err => failed(made, err));
      } else if (ids?.length || gone?.length) {
        const current = owner;
        current.changed(ids || [], gone).catch(err => failed(current, err));
      }
    } catch (err) {
      if (owner) failed(owner, err);
      else {
        if (!['EBUSY', 'EPERM', 'EACCES', 'ENOENT'].includes(err.code)) {
          reopening?.close();
          reopening = null;
        }
        warn(err);
        retryAt = Date.now() + 30000;
      }
    }
  }
  parentPort.on('message', async message => {
    if (message.close) {
      closing = true;
      reopening?.close();
      watch?.close();
      try { await owner?.close(); } finally { parentPort.close(); }
      return;
    }
    if (message.choices) {
      choices.clear();
      for (const [id, name] of message.choices) choices.set(id, name);
    }
    maintain(message);
  });
}

if (!isMainThread && workerData?.conversationSearch === 'read') readWorker(workerData);
if (!isMainThread && workerData?.conversationSearch === 'write') writeWorker(workerData);
module.exports = { createSearch };
