# Find all the fat in Harbor: round 1, your own hunt

You are one of two independent investigators. The other one is Claude, working at the same time. Neither sees the other's findings until both are written; then each attacks the other's. So do your own hunt from the code and the raw measurements, and do not open `FINDINGS-claude.md` in this run folder if it appears.

## The job

Harbor (`C:\dev\harbor`, Windows, Electron 37.10.3 / Chromium 138 / React 19) runs and shows many coding-agent sessions at once. Its owner keeps it as light as possible. Find everything it spends that it does not have to: processor time, memory, wakeups and timers, disk reads and writes, file handles, child processes, copies between processes, start-up work, code and packages that are loaded and not used. Be ruthless: nothing is protected because it is old, clever or documented. A feature may be named as fat too, but then mark it "owner's decision".

The goal is at least 10 to 15% off what Harbor uses today, without losing a feature, changing how it looks, or making an answer wrong or late.

This round is analysis only. Nothing is built, changed or committed.

## Read first

- `C:\dev\harbor\CLAUDE.md` and `docs\claude\performance.md` (what earlier hunts found, fixed and learned; every fix there has a reason, so read the reason before calling it fat)
- `docs\claude\sessiond.md`, `views.md`, `conversation.md`, `providers.md` for the area you are in
- `docs\orchestration\2026-12-26-backend\DECISION.md` and `DESIGN.md` (a session catalog is designed and planned for version 3; say when a finding is already covered by it)
- Code: `app\src\main`, `app\src\daemon`, `app\src\server` (the phone server), `app\src\preload`, `app\src\renderer`, `app\web`, `bin`

## Raw measurements (this evening, the owner's real Harbor, several sessions working, 10 windows open)

In `docs\orchestration\2026-12-28-bloat\private\inputs\`:

- `who1.json`: every related process over 42 seconds from 9:35 PM (`kind`, `cpu` in percent of one processor thread, `ws` and `priv` in MB, `readMB` per second, `reads` per second, handles, threads). `who.ps1` is the script that made it; it only reads and you may run it again. Totals: app main 18.9% and 1,381 MB, app renderer 13% and 326 MB, phone server 8.6% and 1,622 MB, app graphics process 4.5% and 282 MB, session daemon 2.2% and 231 MB, 24 keepers 1.5% and 1,260 MB together. Its `claude`, `codex` and `node other` rows are other programs (agents and their helpers), not Harbor.
- `phone-*.cpuprofile` (20 s) and `app-main`, `app-worker1..3`, `app-renderer` `.cpuprofile` (45 s): processor profiles. `node top.mjs <file> [n]` prints the top functions. `app-renderer.metrics.json`: page metrics before and after.
- Heap at that moment: phone server main thread 463 MB used, its history worker 350 MB, its delegations worker 28 MB; app main thread 368 MB, history worker 273 MB, delegations worker 22 MB, team worker 6 MB; page 44 MB used, 31,411 nodes, 13,746 listeners.

The profiles were taken at one moment and one of them is short. Check whether they support what you want to say, and say so when they do not.

## Limits, all of them hard

- **Never touch the running Harbor**: do not attach a debugger or inspector to it, stop, restart, signal or send it anything, and do not run anything against its session daemon, its phone server or `~\.harbor`. Reading files and process counters is fine.
- Do not change, build, stage or commit anything in `C:\dev\harbor`. The tree holds other people's uncommitted work and a release is going out. Write only under `docs\orchestration\2026-12-28-bloat\private\astra\`.
- You may write small measuring scripts there and run them on their own, in plain Node, against copies or read-only input. Any test that needs a store, a socket or a profile uses its own (`HARBOR_SESSIOND_DIR`, `HARBOR_SESSIOND_SOCKET`, `HARBOR_NO_DAEMON_START=1`). Keep each run near a minute and never near the machine's limits: other work is running.
- No window may appear on the screen: no Electron or browser with a visible window, every spawn with `windowsHide: true`, never `detached: true`. Do not use the browser MCP or god Chrome.
- Never list or search from a drive root. Do not run the full test suite. Do not start agents.
- Session transcripts are private. Do not quote them, and put no person's, client's or company's name in your answer or in a web search.

## What each finding needs

1. What is spent, where (`file:line`), and why it happens, traced through the code from the trigger to the cost.
2. How much: **measured** (say by what), **derived** (show the sum) or **guessed**. Give it per process and for the whole of Harbor. Never present a guess as a measurement.
3. What multiplies it: windows, sessions, transcripts, working agents, both programs (desktop and phone server).
4. The smallest change that removes it, and what it would look like in the code.
5. What could break, which documented reason or test stands in the way, and how to prove nothing broke.
6. Confidence, and what would prove you wrong.

Look hard at the gap between what the JavaScript profiles show and what the processes use: most of the main process's and the phone server's time is not in the main thread's JavaScript. Explain where it is.

## Your answer

Return the full report as your final message (it is saved for you; do not write it to a file yourself). First a table of all findings ranked by saving against risk, with the running total against the 10 to 15% goal for processor and separately for memory. Then each finding with the six points. Then what you looked at and cleared, one line each, so nobody looks again. Then what you could not measure and the exact measurement that would settle it. Plain sentences, no praise, no filler.

**Done when:** every process in the table above has been explained, every finding carries its evidence and its kind of number, and the report would survive somebody who wants to prove it wrong, because that is what happens next.
