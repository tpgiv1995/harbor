# Research B: how public projects keep background cost low (2026-12-28)

Code and merged changes only, all MIT except Wave (Apache-2.0). The main claims are logged in `sources-B.jsonl` (47 claims, all quotes pass the check). Numbers are the projects' own tests on their machines, not ours.

Links: ORCA = https://github.com/stablyai/orca/blob/db712e2efbe66a8c5879f1616385bcf09f1f3408 (2026-12-28), T3 = https://github.com/pingdotgg/t3code/blob/9bd59df7adba12206d64e5f3c27f755020ac8083 (2026-12-28), AV = https://github.com/kenn-io/agentsview/blob/dfcb53a6771d39912653cbb0f728df00e9815382 (2026-12-29), CODE = https://github.com/microsoft/vscode/blob/5a56265bc564145b0f4ca5a774abff090fe89144 (2026-12-28).

## What they do that we do not, strongest evidence first

**1. Cap V8's young generation in every helper process and worker.** Only Orca does this among those read, in many places, with measurements. We pass no memory flag anywhere (searched `app/src/main`, `daemon`, `server`, `bin`).
- `export const DAEMON_V8_FLAGS = ['--max-semi-space-size=4']`, "so idle polling does not grow into a 32-64 MB semi-space pair". ORCA/src/main/daemon/launch/daemon-launched-child-spawn.ts#L50
- Worker threads get `maxYoungGenerationSizeMb: 8`; without it they grew to 32 MB "and retains the slack indefinitely". https://github.com/stablyai/orca/pull/51781 (11-28)
- Electron `utilityProcess` silently ignores the bare flag; it needs `--js-flags=`. About 55 MB saved per process. https://github.com/stablyai/orca/pull/61668 (12-09)
- Against: on a watcher child, peak fell 31 MB but idle memory did not change. https://github.com/stablyai/orca/pull/71601 (12-16). A tight cap costs processor time where allocation is heavy (AV's comment on its own limit, AV/cmd/agentsview/main.go#L173).

**2. Slow down when nobody is looking.** AgentsView syncs watched changes every 5 s while a page is open and every 10 minutes otherwise; a read switches it back and waits briefly to catch up. AV/internal/config/config.go#L2825, AV/cmd/agentsview/ingestion_reload.go#L59. T3 does not start its port scan loop until a client listens (https://github.com/pingdotgg/t3code/pull/54326, 12-12). Orca ends its history scanner process (0 MB) once indexing settles (https://github.com/stablyai/orca/pull/58198, 12-06).

**3. Check after something happens, not on a timer.** Orca: "a check is armed only by an event, and a pane at rest arms no timer"; the triggers are terminal output, title change, hook report, process exit, with a 15 s fallback where no event exists. https://github.com/stablyai/orca/pull/46045 (11-23). T3 backs a quiet terminal's process check off from 1 s to 5 s; one Windows process-table read cost 17-25 ms (https://github.com/pingdotgg/t3code/pull/32354, 11-24). Orca removed an idle 200 ms wait that caused about 400 wake-ups a second at 80 watches (https://github.com/stablyai/orca/pull/83470, 12-26).

**4. One host for all terminals, not one process each.** VS Code holds them in one map in one pty host (CODE/src/vs/platform/terminal/node/ptyService.ts#L101); Orca, T3 and Wave likewise. Price: when Orca's shared daemon ran out of memory it "took every session it owned with it" (https://github.com/stablyai/orca/issues/13061, 08-13). Orca later added a thin Rust process that keeps the handles alive across daemon upgrades (`native/orca-terminal-host/README.md`).

**5. A smaller or sleeping screen model.** VS Code keeps 100 lines for reconnect (CODE/src/vs/platform/terminal/common/terminalPlatformConfiguration.ts#L405). Orca keeps 1000 rows (measured 0.12 MB a terminal, against 1.02 MB at 5000) and after 60 s idle replaces the model with a compressed snapshot (ORCA/src/main/daemon/sessions/session-emulator-slot.ts#L143). Wave keeps no server-side model: raw output in a 2 MB circular file. T3 keeps raw text, 5000 lines.

**6. Session lists on disk, small workers.** Orca: SQLite in a worker capped at 192 MB old generation (64 for readers), a pass every 20 s over recent files, a full sweep every 15th, files quiet for 24 h not re-stat'ed between sweeps. ORCA/src/main/ai-vault-search/. AgentsView gives SQLite an 8 MB cache.

**7. Watching from a worker thread on Windows.** T3: "libuv on Windows looks the file up on the watching thread, and NTFS holds that lookup while the file is being flushed", so a slow disk stalled all requests for seconds. T3/apps/server/src/process/WatchWorker.ts#L19. This is about freezes, not steady cost.

**8. One hidden waste worth a look.** VS Code cut idle processor use "by ca. 75%" by stopping a hidden caret blinking (https://github.com/microsoft/vscode/pull/338767, 11-11). Theirs was invisible; stopping our visible caret would be a visible change.

## Where they arrived at the same design

- **Watcher plus timed re-check.** Orca re-checks each open transcript every 1 s besides watching (`transcript-watch-scheduler.ts#L3`); AgentsView and Agentboard keep slow full passes; we do the same. AgentsView also notes Windows listings show stale sizes under a writer and reads each file's handle (AV/internal/sync/poll_scan_signature_windows.go#L19). Changing watcher library would not help: @parcel/watcher asks Windows for the same size and last-write notices.
- **Changed rows only.** T3 sends field patches per row and merges live updates over 50 ms; we already send changed rows. Agentboard sends whole lists and warns: "Reduce the size of messages, not their number", because dropping updates loses status changes (sounds, settled actions).
- **SQLite for the session list:** Orca, AgentsView, T3, VS Code.

## Where they differ, and why

- **Background throttling.** T3 turns it off only while a named feature holds it (and for first paint); Orca turns it back on on macOS; we keep it off because restore showed 1 to 1.3 s of black on Windows. Keep ours.
- **Process per session.** Ours survives a daemon swap and contains a crash; theirs saves a runtime per session.
- **Memory limits.** Orca caps tightly; AgentsView sets a high 4 GB soft limit so collection does not run back to back.

## Projects found

Opened: microsoft/vscode, stablyai/orca, pingdotgg/t3code (the three largest, chosen files only); kenn-io/agentsview (Claude and Codex logs at large scale); wavetermdev/waveterm (terminal storage and limits only); xtermjs/xterm.js (cell storage, 12 bytes a cell); parcel-bundler/watcher (Windows backend); microsoft/node-pty (Windows path); gbasin/agentboard (architecture page only; the copy timed out).

Seen in search, not opened: claude-mem and oh-my-pi (poll held-open files, which we do); claude-code-log (a converter that polls size and time); openharness (closing a watch stalled its daemon); ovis (skip unchanged folders); codeman, rudel, relayhistory, plannotator, pixel-agents, pi-desktop, openclaw, ironcurtain, lumabrowser, daintree, kirocrew, claude-auto-retry, claude-code-best (lower in results, no sign of measurements).

For helper A or the lead, not code: a Cursor forum report of 4 cores idle from re-reading Claude transcripts (10-20); anthropics/claude-code issue 103702 (a Windows transcript append that failed and was not retried: a lost-message risk, not cost).

## For the lead

1. **The question poll looks like our clearest processor cut.** `app/src/renderer/stage/AskCard.jsx` still reads the screen every 700 ms (2 s for Codex) per open window: about 23 reads a second at 16 Claude windows, each through main, daemon and keeper. Have the keeper give a screen revision or an "output arrived" event and read only when it moved, with a slow fallback. Nothing visible changes. The screen cannot change without output, but first check what else `menuState` reads (hook answers, transcript) so none of it waits on output. Not measured by me.
2. **Try flags, measure, then keep or drop** (private bytes and processor time, idle and busy): `--max-semi-space-size=4` on keepers (spawned in `daemon.js` with no flags), the phone server and sessiond; `resourceLimits` on the history index worker (`history-index.js`, none set). Expect less for idle keepers than for the two heap-heavy processes.
3. **The 52 MB keeper is mostly the runtime.** node-pty 1.1.0 also starts a worker thread, a second V8 instance, per terminal on Windows (`windowsConoutConnection.ts`). Measure bare node, plus worker, plus model before deciding. Going from 2000 to 1000 rows would save little (our own 46 MB bare figure in `performance.md`, Orca's per-row figure); a shared host saves most and gives up isolation.
4. **Phone server:** with no phone connected, lengthen the refresh interval and keep the index (dropping it made waking slow, per our notes). First check whether it sends anything, such as notifications, that needs current status without a client.
5. **Do not copy:** coalescing that drops status changes; Orca's directory-time shortcut for live files (an in-place write to a file it counts as quiet waits for the next full pass); background throttling on.
6. **Scratch copies:** run `repo.mjs --done stablyai/orca pingdotgg/t3code microsoft/vscode kenn-io/agentsview wavetermdev/waveterm xtermjs/xterm.js parcel-bundler/watcher microsoft/node-pty gbasin/agentboard`. The guard refused sparse checkout, so the large projects' files were downloaded one by one into those folders.
