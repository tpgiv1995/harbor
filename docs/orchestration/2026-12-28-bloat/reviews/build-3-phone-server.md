**Stage 3 is committed locally as `692394ae` on `rest`.** Nothing was pushed. The live checkout, running services and both loose items were left untouched.

**1,547 tests passed, six platform skips, zero failures.** Live CPU savings and the 1.5-second live-store wake target remain unverified.

## Design attack and repairs

**1. What still costs while resting**

| Source | Behavior during rest |
|---|---|
| Claude history watch | Retains filenames before catalog reads and commits. |
| Codex, Cursor and Gemini watches | Retain dirty files and folders. Automatic listings stop. |
| Background evidence scan | Its independent timer stops. The scan runs on wake. |
| Daemon events | Update live pane state. Model merges and publications stop. |
| Sidebar, question, link and launch pushes | Dropped. Current state is published after wake. |

The fake-clock test produced **two refreshes, zero evidence scans and zero pushes in ten minutes**, with continuous reports.

**2. What a hold can lose**

The catalog previously acknowledged a report before reading its files. Wake now waits for the worker to finish processing them.

A nameless event, lost watch or overflow beyond 8,192 distinct paths requires a full reconciliation. Later named events cannot cancel that obligation. Ordinary wakes remain incremental.

I also reproduced a silent append that an ordinary refresh missed. The five-minute refresh and wake now check known live files directly.

**3. Who is a caller**

- Every WebSocket subscribes, including short connections from `harbor-msg` and the text line.
- Session lookups, sends, resumes, transcript opens and question answers share the wake barrier.
- The Files warm-up and asynchronous resume follow-up keep the server awake.
- HTTP artifacts, icons, transcript pictures and image uploads need no session list.
- `daemon:get-banner` returns its existing headless error immediately. The phone accepts that reply as proof of life.
- The command-line history reader can use the phone catalog when the desktop is closed. It now checks files itself for whole-list requests in that case.

## What I built differently

The state machine lives in `C:\dev\.orch\harbor\slot-1\app\src\server\rail-rest.js`, with an injected clock and timers.

I used the existing per-socket queues instead of adding push generations. Every socket must close before rest begins, so its queue cannot survive into the next wake. The separate delayed sidebar snapshot is cancelled explicitly.

Wake always refreshes, even immediately after a periodic refresh. That avoids relying on a ten-second freshness shortcut when an open writer may have reported nothing.

The desktop entry point is unchanged. `HARBOR_SERVER_REST=0` disables resting. Both documentation sections and the tests are in the commit.

## Verification

| Suite | Passed | Skipped |
|---|---:|---:|
| Server | 173 | 3 |
| Main/sidebar | 52 | 0 |
| Providers | 1,322 | 3 |
| **Total** | **1,547** | **6** |

The suites ran serially. I excluded the live Electron export test to honor the no-window instruction.

The simultaneous wake test matched the continuously running bridge's session data, refused the helper send, reassigned the pending question and removed the ended pane. Failure, retry, disconnect, expired sends, stale pushes and disabled resting were also exercised.

The real catalog worker with made-up rollout files and an isolated fake daemon answered the first lookup in **36 ms** on the final run.

## Remaining costs and uncertainty

Existing work continues during rest.

| Work | Cost or cadence |
|---|---|
| Shared daemon snapshot | One request per second |
| Question inbox | One asynchronous directory listing per second, plus watch events |
| Provider linker | Existing five-second tick |
| Dormant ledger | One request every 15 seconds |
| Watch recovery | Existing 30-second retry while missing |
| Watchdog | Existing one-second lag measurement and fault-driven checks |
| History reconciliation | Once every five minutes |
| Catalog maintenance | Existing repair retries and scheduled copy checks |

Those are code-level frequencies. I did not measure their individual CPU costs.

The main uncertainty is wake latency on the live catalog, especially after a lost watch or a large accumulated batch. The command-line fallback also trades additional file checks for freshness when only the phone catalog is available. Both deserve measurement during review.

**Ready for Claude's review.** The local commit has the requested trailer, `git diff --check` passed, and only the two pre-existing untracked items remain.