'use strict';

// The transport subscribes once per socket. Each queue dies with its socket,
// so no queue can span a rest. The delayed sidebar snapshot CAN span one.
const independent = /^(?:(?:tasks|notes|whiteboard|project-icons|upload|voice|whisper|system-memory):|daemon:get-banner$|artifacts:thumb$|new-session:options$|accounts:read-emails$)/;
const systemClock = { now: Date.now, setTimeout, clearTimeout };
const retry = 'Harbor could not refresh the session list, so nothing was done. Try again in a moment';

function createRailRest({ sidebar, clock = systemClock, enabled = true, logger, waitMs,
  links, hasTranscripts, reconcile, publish, pushSidebar }) {
  let state = 'starting';
  let ready;
  let timer, throttle, latest;
  let closed = false;
  let work = 0;
  let since, periodic, names;
  let settling = false;
  function listed() {
    if (sidebar.settled?.() === false) return;
    settling = false;
    sidebar.emitter.off('history-refreshed', listed);
    idle();
  }
  const clients = new Set();

  function later(fn, ms) {
    const handle = clock.setTimeout(fn, ms);
    handle?.unref?.();
    return handle;
  }

  function idle() {
    if (!enabled || closed || work || clients.size || hasTranscripts() || state !== 'ready') return;
    clock.clearTimeout(timer);
    timer = later(() => {
      // A wake drains pending file reports. During the initial catalog
      // walk that would wait behind every log on disk, even with the
      // saved list already visible. Keep serving it through that walk.
      if (sidebar.settled?.() === false && sidebar.emitter?.on) {
        if (!settling) sidebar.emitter.on('history-refreshed', listed);
        settling = true;
        return;
      }
      state = 'resting';
      since = clock.now();
      names = 0;
      clock.clearTimeout(throttle);
      latest = throttle = null;
      sidebar.holdRefreshes();
      logger.info?.('harbor-server: rail resting');
      schedule();
    }, 15000);
  }

  // One timer per server. A silent writer still gets a pass every five
  // minutes. A wake behind a pass must include reports received during it.
  function schedule() {
    if (closed) return;
    timer = later(() => {
      if (periodic) { schedule(); return; }
      periodic = sidebar.refreshHistory().then(count => { names += count || 0; })
        .catch(error => logger.warn?.('harbor-server: resting refresh failed', error))
        .finally(() => { periodic = null; });
      schedule();
    }, 300000);
  }

  function wake() {
    if (state !== 'resting') return ready;
    state = 'waking';
    const start = clock.now();
    clock.clearTimeout(timer);
    ready = (async () => {
      try {
        if (periodic) await periodic;
        if (closed) throw new Error('server closed');
        names += (await sidebar.releaseRefreshes()) || 0;
        if (closed) throw new Error('server closed');
        await reconcile();
        if (closed) throw new Error('server closed');
        // An ended pane or a changed owner invalidates even a link whose
        // ordinary expiry is still minutes away.
        const panes = sidebar.getLivePanes?.();
        if (panes) {
          const owners = new Map(panes.map(p => [p.pane_id, typeof p.agent_session === 'string' ? p.agent_session : p.agent_session?.value]));
          for (const [id, { paneId }] of Object.entries(links.all())) {
            const owner = owners.get(paneId);
            if (!owners.has(paneId) || (owner && owner !== id)) links.dropPane(paneId);
          }
        }
      } catch (error) {
        state = 'resting';
        if (!closed) { sidebar.holdRefreshes(); schedule(); }
        logger.warn?.('harbor-server: wake failed', error);
        throw new Error(retry, { cause: error });
      }
      state = 'ready';
      if (clients.size) {
        pushSidebar(sidebar.getState());
        publish();
      }
      // The 1.5-second release target sets the log level. Callers get the same wait as at boot.
      const elapsed = clock.now() - start;
      const level = elapsed > 1500 ? 'warn' : 'info';
      logger[level]?.(`harbor-server: rail ready restMs=${start - since} names=${names} waitMs=${elapsed}`);
      idle();
    })();
    return ready;
  }

  async function run(fn) {
    if (state === 'ready') clock.clearTimeout(timer);
    work++;
    try {
      if (state !== 'ready') {
        let deadline;
        const budget = waitMs ?? 40000;
        const end = clock.now() + budget;
        const message = state === 'starting' ? 'Harbor on the computer is still starting, so nothing was done. Try again in a moment' : retry;
        const timeout = new Promise((_, reject) => {
          deadline = clock.setTimeout(() => reject(new Error(message)), budget);
        });
        try { await Promise.race([wake(), timeout]); } finally { clock.clearTimeout(deadline); }
        // A synchronous merge can finish before its overdue timer runs.
        if (clock.now() >= end) throw new Error(message);
      }
      if (closed) throw new Error(retry);
      return await fn();
    } finally { work--; idle(); }
  }

  function update(payload) {
    if (closed || (state !== 'ready' && state !== 'starting')) return;
    latest = payload;
    if (state !== 'ready' || throttle) return;
    throttle = later(() => {
      throttle = null;
      pushSidebar(latest);
      latest = null;
    }, 2000);
  }

  return {
    get state() { return state; },
    get canPush() { return !closed && (!enabled || state === 'ready'); },
    start(boot) {
      ready = boot.then(() => { state = 'ready'; if (latest) update(latest); idle(); },
        error => { state = 'failed'; throw error; });
      return ready;
    },
    connected(id) {
      clients.add(id);
      if (state === 'ready') clock.clearTimeout(timer);
      if (state === 'resting') wake().catch(() => {});
    },
    gone(id) { clients.delete(id); idle(); },
    call(method, handler, args) {
      const bypass = enabled ? independent.test(method) : state === 'ready' || /^(?:tasks|notes|whiteboard):/.test(method);
      if (bypass) return handler(...args);
      return run(() => {
        const ctx = args[1];
        if (method === 'transcript:open' && ctx?.source === 'ws' && !clients.has(ctx.clientId)) {
          return { ok: false, reason: 'The phone left' };
        }
        return handler(...args);
      });
    },
    update, run,
    close() {
      closed = true;
      if (settling) sidebar.emitter.off('history-refreshed', listed);
      clock.clearTimeout(timer);
      clock.clearTimeout(throttle);
    },
  };
}

module.exports = { createRailRest };
