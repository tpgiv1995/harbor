'use strict';

// ONE WAY OUT, FOR QUIT, RESTART, SETUP AND RETRY (2026-12-26). Scheduled messages stop
// first, and one that is on its way is finished and written down; then the lists, which
// are written every 15 minutes while Harbor runs, are saved; then the process goes.
// Usually under a second, never more than `limitMs`. The single-instance lock is held to
// the end, so two Harbors never work on one set of files: one that is started meanwhile
// is opened when this one has gone.
function createLeave({ stopMessages, saveLists, relaunch, exit, limitMs = 5000, now = Date.now }) {
  let closing = null;
  let leaving = null;
  let left = false;
  let openAfter = null; // the arguments of the Harbor to start next
  const within = (work, ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    Promise.resolve().then(work).catch(() => {}).then(() => { clearTimeout(timer); resolve(); });
  });
  // The window can close long before the process goes (macOS), so this part stands alone.
  const closeDown = () => {
    const end = now() + limitMs;
    closing ||= within(stopMessages, limitMs / 2).then(() => within(saveLists, end - now()));
    return closing;
  };
  return {
    closeDown,
    leave({ reopen = null } = {}) {
      if (reopen) openAfter = reopen;
      leaving ||= closeDown().then(() => {
        left = true;
        if (openAfter) relaunch(openAfter);
        exit();
      });
      return leaving;
    },
    // Another Harbor was started. True when this one is leaving and will open it.
    openWhenGone(args) {
      if (leaving) openAfter ||= args;
      return Boolean(leaving);
    },
    hasLeft: () => left,
  };
}

module.exports = { createLeave };
