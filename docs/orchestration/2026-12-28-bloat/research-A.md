# Research A: what the makers and other apps do about steady cost (2026-12-28)

Sources and exact quotes: `sources-A.jsonl` (54 claims, all pass the checker). Our own runs: `private\check-A\`.
Versions here: Electron 37.10.3 (libuv 1.51.0, Node 22.21.1); system Node 24.19.0 (libuv 1.52.1).

## Changes worth making, strongest evidence first

### 1. Stop paying Electron's loop bridge on the main thread
- Electron main runs Node's loop from two threads: a helper thread waits, then wakes the UI thread, which runs one pass. OFFICIAL, [PR 52862](https://github.com/electron/electron/pull/52862), 2026-08-16.
- On top of that, each timer tick caused a spurious extra wake. The fix took a 10 ms interval test from 913 UI wakes to 459 in 5 s. MEASURED on Linux only; Windows was left to CI.
- The fix is in the 42, 43 and 44 lines ([Electron 44 notes](https://electronjs.org/blog/electron-44-0), 2026-08-25). We are on 37, which is out of support. CODE confirms 37 wraps `setTimeout`, `setInterval`, `setImmediate` and `nextTick` to poke the loop ([init.ts](https://github.com/electron/electron/blob/v37.10.3/lib/common/init.ts#L51)).
- Without upgrading: move watchers, stat passes and frequent timers into a `worker_thread`. A worker runs `uv_run(loop, UV_RUN_DEFAULT)` itself (CODE), so it pays no bridge (my inference). A utility process gets the same wrappers as main, so it is not the same thing.
- This may be part of the main thread's non-JavaScript time. Nobody has measured it on Windows; measure per thread before and after.

### 2. The file watchers have three faults an upgrade will not fix
- A recursive watch on Windows has a 4096-byte buffer (CODE, [libuv 1.51](https://github.com/libuv/libuv/blob/v1.51.0/src/win/fs-event.c#L33)). About 13 writes while the loop is busy overflow it, and the callback gets a NULL name. MEASURED in [PR 5345](https://github.com/libuv/libuv/pull/5345), 2026-10-11: with 64 KB, overflows went from 253-254 per 30 s to 0 and CPU from about 370% to 49%.
  - Our code answers a NULL name with a walk of everything. **Count NULL names per hour first.** If it is near zero, do nothing.
- A watched folder that is deleted permanently can report events forever. SAID, [node 61398](https://github.com/nodejs/node/issues/61398): two processes at about 100% of a core for 14 hours. Fixed in libuv 1.53.0; neither our Electron nor our Node has it.
  - Fix in our code: on events (debounced), `fs.promises.stat(dir).catch(() => watcher.close())`. `providers\team.js` keeps its `docs\orchestration` watchers until shutdown, and removed worktrees are exactly this case.
- Libuv also asks for last-access changes, so reading a file idle for over an hour can look like a change, where Windows keeps access times. Fixed 2026-12-01, unreleased.
- The newest Electron carries Node 24.22.0, still libuv 1.52.1. The 64 KB buffer is not in any libuv release.
- The alternative is a native watcher in its own thread or process (VS Code uses `@parcel/watcher` in a utility process, "since file watching is compute intense"). It has an open report of a change lost just after subscribing, so it needs a catch-up read.

### 3. Find the native time before cutting anything
- "(program)" is V8's bucket for samples with no JavaScript frame: parser, compiler, external native code, DOM handler internals (CODE, [symbolizer.cc](https://github.com/v8/v8/blob/13.8-lkgr/src/profiler/symbolizer.cc)). In the page it therefore includes style, layout and paint (inference).
- Renderer: record in the DevTools Performance panel, which names style, layout and paint. A JavaScript profile cannot.
- Main: Electron `contentTracing`. On 37 it writes JSON; only 45 and later write Perfetto. Open either in ui.perfetto.dev.
- Node processes: `--trace-event-categories node.fs.sync,node.fs.async,v8` counts every file call. It does not cover worker threads.
- Native stacks: Windows Performance Recorder or UIforETW, plus `--enable-etw-stack-walking` for JavaScript frames (SAID, [Igalia](https://blogs.igalia.com/dape/2023/03/14/stack-walk-profiling-nodejs-in-windows/), 2023; old, check the flag is accepted). Electron publishes a symbol server.

### 4. Render less, where it is measured to matter
- Discord cut median CPU about 3% by rendering fewer unnecessary elements (MEASURED, [notes](https://discord.com/blog/discord-patch-notes-september-8-2026), 2026-09-08).
- `content-visibility: auto; contain-intrinsic-size: auto 80px` on message blocks skips layout and paint off screen. Content stays in the DOM, so memory stays. Risk: scroll position and scrollbar jumps, which would be a visible change. It helps only if layout shows up in step 3.

### 5. Upgrading Electron
- Discord after Electron 42: about 17% less median CPU, about 4% more memory (MEASURED; their app, their changes too).
- Since 37: V8 profile-guided builds (43, 44) and the wake fix (1 above). Electron 45 (2026-10-21) is newest.
- Cost: breaking changes (the clipboard API became asynchronous in 44, among others).

### 6. Memory
- Private is more than used heap partly because recent Node keeps freed pages until idle or a memory-reducing collection (MEASURED, [Cribl](https://cribl.io/blog/understanding-node-js-22-memory-behavior-and-our-upstream-contribution/), 2025-12-12). Under steady load they stay. So allocating less matters more than flags.
- Terminal holders, our runs of the screen model alone (2,000 lines): plain 32 MB; `--max-semi-space-size=1` 31; `--optimize-for-size` 31; both 30; `--jitless` 31; `--lite-mode` 28. System Node: 31. At 24 holders `--lite-mode` is about 100 MB, but it turns off the optimizing compilers; CPU not measured. Live holders are larger than the bare model, so the rest is the terminal library's native side and the runtime (inference).
- `--max-semi-space-size` up: fewer collections, more memory. `--max-old-space-size` down: more collection time near the limit. Worker `resourceLimits`: the worker is **terminated** at the limit, so never use it to trim. Near-limit heap snapshots are a diagnostic that costs time and memory.

## Advice that is wrong or out of date for us

- "Pointer compression halves Node memory." On our saved session list (mostly strings), Electron run as Node used 335 MB private against 360 MB, heap 242 against 256: about 7%. The 50% figure is for pointer-heavy server data, and its ready builds are Linux Docker images. Moving the phone server onto Electron is a small gain, not a fix.
- "Upgrade Node for the faster Windows stat." Both our runtimes already have it (libuv 1.49.0 and later).
- "Turn off the spare renderer." Already off in our running app.
- "Hide panels with React `<Activity>` to save memory." It keeps the DOM (`display: none`) and still re-renders on new props, at low priority. It saves Effects, not memory.
- "Unthrottled windows can use the Page Visibility API to rest." With `backgroundThrottling: false` the page stays "visible" even minimized.
- "Add timer slack." Chromium already gives its delayed tasks 16 ms leeway on Windows.

## Where sources disagree

- Pointer compression, 50% against our 7%: the shape of the data decides.
- React Compiler: Meta reports some interactions over 2.5 times faster with neutral memory (2025-10-07); one independent test of the beta fixed 1 of 8 needless re-renders (2024, old). How much is already memoized by hand decides. Neither speaks to steady cost with many live panels.

## What nobody answers well

- The Windows saving from the Electron wake fix.
- What one watcher event costs in Electron main.
- Measured structured-clone cost per MB in Electron IPC on current versions.
- React 19 with many live panels, measured.
- What `content-visibility` saves in memory.

## For the lead

- `docs\claude\performance.md` says sessiond and keepers are plain `node.exe`. The running ones are `electron.exe` run as Node; only the phone server is `node.exe`.
- Code checks: NULL-name handling in `history.js` and `provider-history.js`; watcher closing in `team.js`.
- Nothing refused a read. The keyless `fc.mjs` route hit its rate limit; the connector worked. Reddit not opened; one thread seen in results, not needed: https://www.reddit.com/r/programming/comments/1jk7319/introducing_contentvisibility_auto_a_hidden/
