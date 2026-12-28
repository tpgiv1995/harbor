'use strict';

// Only prefix scans compete for the two places. Keep a place for the
// selected window while its path is being resolved, but never indefinitely.
function createColdReads({ schedule = setTimeout, cancel = clearTimeout } = {}) {
  const waiting = [];
  const finding = new Map();
  let selected = null, active = 0;

  function drain() {
    while (waiting.length && active < (finding.has(selected) ? 1 : 2)) {
      const preferred = waiting.findIndex((job) => job.id === selected);
      const [job] = waiting.splice(Math.max(0, preferred), 1);
      job.signal.removeEventListener('abort', job.abort);
      active++;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        cancel(timer);
        active--;
        drain();
      };
      const timer = schedule(release, 3000);
      timer?.unref?.();
      Promise.resolve().then(() => {
        job.signal.throwIfAborted();
        return job.read();
      }).then(job.resolve, job.reject).finally(release);
    }
  }

  function begin(id, signal) {
    const done = () => {
      if (finding.get(id) !== done) return;
      finding.delete(id);
      signal.removeEventListener('abort', done);
      cancel(timer);
      drain();
    };
    const timer = schedule(done, 3000);
    timer?.unref?.();
    finding.set(id, done);
    signal.addEventListener('abort', done, { once: true });
    return done;
  }

  function run(id, signal, read) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const job = { id, signal, read, resolve, reject };
      job.abort = () => {
        const index = waiting.indexOf(job);
        if (index >= 0) waiting.splice(index, 1);
        reject(signal.reason);
      };
      signal.addEventListener('abort', job.abort, { once: true });
      waiting.push(job);
      finding.get(id)?.();
      drain();
    });
  }
  return { begin, run, select(id) { selected = id; drain(); } };
}
module.exports = { createColdReads };
