# Stage 3, one correction

Check first: `git rev-parse --show-toplevel` says `C:/dev/.orch/harbor/slot-1`, branch `rest`, head `692394ae`. **Nothing is pushed, to anywhere.**

Your change was read whole and run on the live store beside a copy that never rests: 1.9% of a thread while resting against 6.0%, the five-minute look 179 ms, waking 371, 281, 258 and 243 ms, and after it 55,510 rows with the same rows, order, groups, searches, plans, panes and read-only marks. Waking always, the queue per socket and the wait for the thread's slices are better than what the design said. Accepted, except for this:

**The 1.5 seconds were the bar for shipping, not a limit for a caller.** `run()` refuses a call when the wake takes longer (`budget = ... 1500`). On a computer that is fully busy, a wake of two or three seconds would refuse a message that today is simply sent a little later. So a call waits for a wake as long as it waits for the start: 40 seconds (`waitMs` stays for the tests), and hears "nothing was done" only when the refresh failed or that time is over. A call that was refused never runs later, as now.
- Test: a wake that takes 5 seconds of the fake clock answers its callers with the fresh list; one that takes longer than the limit refuses them and nothing runs later.
- One line in the log, as a warning, when a wake took longer than 1,500 ms, so that a slow one is seen without anybody being refused.
- The sentences in `docs/claude/conversation.md` and in the module that name the 1.5 seconds.

Touched suite only (`server`). Own files, `--only`, trailer, no push, no window, no agents. Final message: what changed and the tests.
