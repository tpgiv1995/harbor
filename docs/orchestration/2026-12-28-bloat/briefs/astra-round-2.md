# Round 2: attack the other side's findings, and answer the attack on yours

Same limits as round 1, all of them: never touch the running Harbor or its session service, phone server or `~\.harbor`, no change to `C:\dev\harbor`, no window, no agents, write only under `docs\orchestration\2026-12-28-bloat\private\astra\`. This is the last analysis round. Nobody builds before it is settled.

Read, in this run folder:

1. `FINDINGS-claude.md`, written before your report was opened.
2. `reviews\claude-on-astra-round-1.md`, the attack on your report.
3. The evidence behind both, in `private\inputs\round-2\`: `ev-*.txt` (every file call and processor sample of Harbor's processes, 16 seconds, from a Windows trace; process 95132 is the desktop's main process, 116376 the phone server, 65476 the session service, 57828 the window), `files.py` (groups them), `bursts.csv` (once a second: file calls and processor milliseconds of the desktop and the phone server), `watchtest.cjs` and `walktest.cjs` (the day-folder trap), `run.mjs`, `child.cjs`, `refresh.cjs`, `keeper-weight.mjs` (the memory and refresh trials). The scripts may be run on their own as they are; the paths they need are inside them.

## A. Attack C1 to C8

Try to prove each one wrong, too large, or dangerous. Run the trials again if you doubt them. In particular:

- **C1, the phone server resting with no phone connected.** Find everybody who asks this server or needs its list fresh without holding a socket: the HTTP routes, notifications, `link-watchdog.js`, the text line's router, `harbor-msg`, scheduled messages, the desktop. Then the moment of connecting: which answers could go out before the refresh is done, and can an action (send, close, answer a question) be taken on an old row? Say exactly what must be fresh at once and what may be late.
- **C2.** Who needs more than 300 characters of the prompt, and does `--optimize-for-size` or `--max-semi-space-size` cost processor time on this workload? Measure it, with the refresh trial.
- **C3 and C4.** Is there a case where the short way gives a different answer?
- **C5.** What besides terminal output can make a question appear or go away?
- **C6 and your 17.** What is the safest treatment of 19 records that hold only zeros?

## B. Answer the attack on your report

Point by point: accept, or show why it is wrong.

## C. The agreed list

One table, no more than twelve rows, ordered by when to build. For each: what changes, in which files, the saving in percent of a thread and in MB with its kind (measured, derived, guessed), what overlaps with an earlier row (count nothing twice), the risk, and the check that proves nothing broke. The catalog already exists on its branch (19 commits of its own, 102 behind the main line): say what comes before it, what waits for it and what it makes unnecessary. Then the total for processor and for memory, once with the catalog and once without, and how sure you are.

Under it: what both of us should drop, one line each. And every point where you still disagree with me, stated so that a third person could settle it with one measurement.

Return all of it as your final message. Plain sentences.
