'use strict';

// THE CATALOG'S THREAD, both ends of it. Questions go in and answers come out in order;
// between two questions the thread looks at files, 30 ms at a time. When there is
// something new it says only that, and main asks what changed.

const fs = require('node:fs');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

const ASKED = ['hold', 'drain', 'changes', 'look', 'meta', 'preview', 'buildHomeMap', 'noteChanged', 'titleCandidateIds', 'titleContexts', 'providers', 'rememberedLink', 'rememberLink'];
const SOON_MS = 60 * 1000;
const COPY_EVERY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const STUCK_MS = 60 * 1000;
const PATIENCE = 10; // of those, for one question
const bounded = (promise, ms) => { let timer = null; return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer)); };

function createCatalogThread({ onChanged, onNamed, onSaved, onLog, stuckMs = STUCK_MS, threadFile = __filename, ...options } = {}) {
  const log = onLog || ((line) => console.warn(line));
  let worker = null;
  let nextId = 1;
  let closed = false;
  let deaths = 0;
  let bornAt = 0;
  let again = null;
  const waiting = new Map();

  function start() {
    if (closed) throw new Error('the session catalog is closed');
    if (worker) return worker;
    // Only plain data crosses.
    const plain = Object.fromEntries(Object.entries(options).filter(([, value]) => typeof value !== 'function'));
    const made = new Worker(threadFile, { workerData: { catalogThread: true, options: plain } });
    worker = made;
    bornAt = Date.now();
    made.unref();
    made.on('message', (message) => {
      if (worker === made) silent = false;
      if (message.changed) { if (!closed) onChanged?.(); return; }
      if (message.named) { if (!closed) onNamed?.(message.named); return; }
      if (message.saved) { if (!closed) onSaved?.(message.saved); return; }
      if (message.log) { log(message.log); return; }
      const request = worker === made ? waiting.get(message.id) : null;
      if (!request) return;
      waiting.delete(message.id);
      if (!waiting.size) made.unref();
      if (message.error) request.reject(Object.assign(new Error(message.error.message), { code: message.error.code })); else request.resolve(message.result);
    });
    let reason = null;
    made.on('error', (error) => { reason = error; });
    made.on('exit', (code) => ended(made, `code ${code}`, reason));
    return made;
  }

  // A thread that ended, or that was given up on: its late answers are nobody's.
  function ended(made, how, reason = null) {
    if (worker !== made) return;
    worker = null;
    clearTimeout(stuck);
    stuck = null;
    const error = new Error(`the session catalog's thread ended (${reason?.message || how})`);
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
    if (closed) return;
    log(error.message);
    // What it had read and not told is not known to anybody: main asks a new one, soon
    // the first time and ever later when they keep ending.
    deaths = Date.now() - bornAt > 10 * 60_000 ? 1 : deaths + 1;
    clearTimeout(again);
    again = setTimeout(() => { if (!closed) onChanged?.(); }, Math.min(5 * 60_000, 1000 * 2 ** (deaths - 1)));
    again.unref?.();
  }

  // While a question waits, the thread is spoken to once a minute. One that says nothing
  // for a whole minute after that is caught in something that does not come back (a disk, a
  // share), and another takes its place. A long answer is not that: it still replies. But a
  // question it has not answered in ten minutes waits for something that will not come.
  let stuck = null;
  let silent = false;
  const watch = () => {
    if (stuck || !waiting.size || closed) return;
    stuck = setTimeout(() => {
      stuck = null;
      const made = worker;
      if (!made || !waiting.size) { silent = false; return; }
      let longest = 0;
      for (const item of waiting.values()) { item.turns += 1; longest = Math.max(longest, item.turns); }
      if (silent || longest >= PATIENCE) {
        ended(made, silent ? `it said nothing for ${Math.round(stuckMs / 1000)} s` : 'a question was not answered');
        silent = false;
        made.terminate().catch(() => {});
        return;
      }
      silent = true;
      made.postMessage({ method: 'alive' });
      watch();
    }, stuckMs);
    stuck.unref?.();
  };

  function ask(method, args) {
    const target = start();
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject, turns: 0 });
      watch();
      target.ref();
      target.postMessage({ id, method, args });
    });
  }

  return {
    ...Object.fromEntries(ASKED.map((method) => [method, async (...args) => ask(method, args)])),
    async close() {
      if (closed) return;
      clearTimeout(again);
      const target = worker;
      // Saved and closed by the thread itself; a stuck one never holds up a quit.
      const done = target ? ask('close', []).catch(() => {}) : null;
      closed = true;
      if (!target) return;
      clearTimeout(stuck);
      await bounded(done, 5000);
      worker = null;
      for (const { reject } of waiting.values()) reject(new Error('the session catalog is closed'));
      waiting.clear();
      await bounded(target.terminate(), 2000); // it does not come back from a disk that does not answer
    },
  };
}

// Main says which program a session runs (`programs`, by id), and only that one's files are
// asked: a new Claude conversation does not wait for a slow Codex folder. Without that
// Claude's sessions come first, and those it has not are asked of the others.
async function lookIn(catalog, others, ids, cwds, { programs = {}, ...how } = {}) {
  const claudes = ids.filter((id) => !programs[id] || programs[id] === 'claude' || !others);
  const answer = claudes.length ? catalog.look(claudes, cwds, how) : {};
  const open = ids.filter((id) => others && programs[id] !== 'claude' && answer[id]?.state !== 'known');
  if (!open.length) return answer;
  const theirs = await others.lookAt(open);
  // The others may have taken their time. What is sent is what is so now: main takes the
  // later message for the newer one.
  if (claudes.length) Object.assign(answer, catalog.look(claudes, cwds, how));
  for (const [id, found] of Object.entries(theirs)) {
    if (found.state === 'known' || !answer[id] || answer[id].state === 'absent') answer[id] = found;
  }
  return answer;
}

function runThread() {
  const { createHistoryCatalog } = require('./history-catalog.js');
  const { createProviderRows, rowsOfFacts } = require('./provider-rows.js');
  const { copyOf } = require('./catalog-store.js');
  const log = (line) => parentPort.postMessage({ log: String(line) });
  let busy = false;
  let catalog = null;
  let others = null;
  const drains = [];
  const step = () => {
    try { busy = catalog.work(30); } catch (error) {
      busy = false;
      log(`harbor-catalog: ${error.stack || error.message}`);
      for (const waiter of drains.splice(0)) waiter.reject(error);
    }
    if (busy) setImmediate(step);
    else for (const waiter of drains.splice(0)) waiter.resolve();
  };
  // The files are looked at when the first answers are out, or after 3 s if nobody asks.
  let begun = false;
  const go = () => { if (begun && !busy) { busy = true; setImmediate(step); } };
  const begin = () => { if (!begun) { begun = true; go(); } };
  setTimeout(begin, 3000);
  const { providers, ...options } = workerData.options;
  const onChanged = () => parentPort.postMessage({ changed: true });
  const onNamed = (id) => parentPort.postMessage({ named: id });
  const onSaved = options.search ? saved => parentPort.postMessage({ saved }) : null;
  catalog = createHistoryCatalog({ ...options, log, onChanged, onSaved, onWork: go, onFolders: () => others?.folders(), onOther: () => others?.reseed(), seedMore: () => rowsOfFacts(providers?.factsFile) });
  others = providers ? createProviderRows({ ...providers, home: options.home, profiles: options.profiles, log, onChanged, onNamed,
    rows: catalog.otherRows, save: catalog.keepOthers, knownCwds: catalog.knownCwds }) : null;

  // Join the normal sliced work loop, including a pass already in progress.
  // An ordinary wake adds only named files, never a request to walk the store.
  const control = {
    hold: value => others?.hold(value),
    async drain(names, wake) {
      catalog.noteChanged(names);
      begun = true;
      await new Promise((resolve, reject) => { drains.push({ resolve, reject }); go(); });
      const count = others?.pendingNames() || 0;
      if (wake) others?.hold(false);
      return count;
    },
  };

  // The daily copy, made by a thread of its own; one that failed is tried in an hour.
  const copyEvery = () => {
    const { store } = catalog;
    if (store.kind !== 'own' || !catalog.complete) return;
    let age = Infinity;
    try { age = Date.now() - fs.statSync(copyOf(store.file)).mtimeMs; } catch { /* none yet */ }
    if (age < COPY_EVERY_MS) return;
    const copying = new Worker(__filename, { workerData: { copyCatalog: store.file } });
    copying.on('error', (error) => log(`harbor-catalog: the daily copy was not made (${error.message})`));
  };
  // The command line holds the file for as long as one answer takes, so it is asked for soon.
  const now = () => { try { catalog.comeBack(); copyEvery(); } catch (error) { log(`harbor-catalog: ${error.message}`); } };
  setTimeout(now, SOON_MS).unref();
  setInterval(now, HOUR_MS).unref();

  const failed = (id, error) => parentPort.postMessage({ id, error: { message: error.message, code: error.code } });
  parentPort.on('message', ({ id, method, args }) => {
    if (method === 'alive') { parentPort.postMessage({}); return; }
    if (method === 'close' && others) {
      others.close().catch((error) => log(`harbor-catalog: ${error.message}`)).then(() => { catalog.close(); parentPort.postMessage({ id }); });
      return;
    }
    try {
      const receiver = Object.hasOwn(control, method) ? control : (others?.[method] ? others : catalog);
      const result = method === 'look' ? lookIn(catalog, others, ...args) : receiver[method](...args);
      if (typeof result?.then === 'function') result.then((value) => parentPort.postMessage({ id, result: value })).catch((error) => failed(id, error));
      else parentPort.postMessage({ id, result });
    } catch (error) { failed(id, error); }
    if (method === 'noteChanged') go();
    if (method === 'changes' && !begun) { if (others) others.start().then(begin); else begin(); }
  });
}

if (!isMainThread && workerData?.catalogThread) runThread();
if (!isMainThread && workerData?.copyCatalog && !require('./catalog-store.js').copyCatalog(workerData.copyCatalog)) throw new Error('it did not pass its checks');

module.exports = { createCatalogThread, lookIn };
