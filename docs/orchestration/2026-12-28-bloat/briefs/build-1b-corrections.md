# Stage 1, corrections

Check first: `git rev-parse --show-toplevel` says `C:/dev/.orch/harbor/slot-1`, branch `lean`.

Your six commits were read whole and tested from outside. The full suite (4,890) and the daemon suite (206) pass. Your ownership code gave the same answer as the old in 4,000 random cases; your folder code made no wrong list in 903 random rounds with real Windows events, where the old code made 265. Numbers 1 to 5 are accepted as they are.

**Number 6 has to change, because the design was wrong, not your code.** Its premise was that a figure in a log is never newer than the log's last write. Measured on the real logs: a log held open by its program keeps an old write time while lines are added. Ten-minute limit, real stores, endpoint answering: today's code showed one account's own fresh figure from its log, the new code did not see that log (write time 1,451 minutes old, newest line seconds old) and asked the endpoint. The size is current, by name and by handle.

Build what `C:\dev\harbor\docs\orchestration\2026-12-28-bloat\DESIGN.md` now says under number 6:

1. Drop the age limit on candidates. Candidates are the two (after midnight three) day folders, the eight newest by write time that the rail holds for this home, and the logs of live panes. The eight newest of those are read, as today's code does over everything.
2. Keep each read tail's result between calls with size, time and identity, for the logs still among the candidates of that home; forget the rest. A changed size alone must cause a new read. Reset windows still age on every call, and a failed read is never kept.
3. Tests that fail on your present commit: a log with a fresh line and a write time of a day ago (set it with `utimes`) in yesterday's folder is used, and the endpoint is not asked; the same log growing with its write time standing still gives the new figure on the next call; an unchanged log is not opened twice.

Also: two apostrophes became question marks in `docs/claude/views.md` (search `folder?s` and `fallback?s`), and the sentence there about "written within ten minutes" must say the new rule and why. Say the write-time trap once, where the next reader of that file will need it.

New commits on top, not a rewrite of the old ones. Touched suites only. Same rules as before (own files, `--only`, trailer, no push, no window, no agents). Then your final message: what you built, the tests, the counts, and anything in this that you think is still wrong.
