'use strict';

const assert = require('node:assert/strict');

// A test that sleeps a set time and then looks fails on a busy machine with
// nothing wrong in Harbor, and each such failure is a mail (2026-12-29). Two
// ways out: wait for the thing itself, or hold the clock.

// For work that ends in its own time (files, sockets, threads). The limit is
// only for what never comes.
async function until(check, what, limitMs = 10_000) {
  const end = Date.now() + limitMs;
  while (!await check()) {
    if (Date.now() > end) assert.fail(`never: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// For a rule that IS about time (a gap, a deadline, a backoff): time stands
// still in this test and moves only by the returned function. Timers made
// before the call stay real, so call it first.
function ownClock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  return async (ms) => {
    for (let left = ms; left > 0; left -= 10) {
      t.mock.timers.tick(Math.min(10, left));
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
}

module.exports = { until, ownClock };
