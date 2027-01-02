# The computer's gauges in the title bar (2027-01-01)

**Question.** The title bar showed commit only. Which figures belong beside it, and how do good monitors show them?

**Answer.** Processor and RAM. Nearly every menu bar and taskbar monitor leads with those two. People who run many coding agents at once report RAM running out first and the processor second. Built: three gauges, `CPU`, `RAM`, `Commit`, each a ring with its name over its figure. The rules are in `docs/claude/views.md`, "THREE GAUGES".

| | Practice | Here |
|---|---|---|
| R1 | RAM in use leaves out the cache; under 10% available is low | Taken: red at 90% |
| R2 | Commit is a limit of its own: at 100% programs fail | Kept as it was: red and a notice at 85% |
| R3 | The processor figure is the busy share of time, as Task Manager shows it since Windows 11 24H2 | Taken, read with `os.cpus()`, no helper program |
| R4 | The name small above the figure, so several fit | Taken. It is also what lets three stand where one long line stood |
| R5 | Most refresh every second; red from 80% | Changed: every 3 s, and the processor is red only after 30 s at 90%. Agents fill it for moments all day |
| R6 | Graphics chip, temperatures, network speed | Left out. Sessions do not compute on the graphics chip, and reading it takes a helper program |

**Opened under the hood:** `exelban/stats` (macOS), `zhongyang219/TrafficMonitor` and `amnweb/yasb` (Windows). Harbor uses none of their code: the two readings are a few lines on calls Node and Electron already have.

**Measured** (`real.js`, output in `real.txt`): beside Windows' own counters, busy 51.8 against 48.7, 87.1 against 89.6, 100 against 100; available memory within about 1 GB while it was moving fast. A look costs 0.35 ms normally and 2.3 ms with every thread busy, every 3 s.

**A light run.** Threads on Reddit were read as search excerpts, not whole. No video, papers or paid products were opened.

Checks: `drive-island-win.js --bar`, `drive-look-win.js --scenes gauges`, `test/providers/system-load.test.js`. `SOURCES.jsonl` holds each claim with its quote.
