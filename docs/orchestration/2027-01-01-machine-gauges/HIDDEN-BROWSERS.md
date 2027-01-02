# The browsers agents run out of sight (2027-01-01)

**Question.** Hidden browsers held 8 GB and nothing on screen said so, or whose they were. What can Harbor show?

**Answer.** The Computer card lists them by session, with memory, processor share, script and a Close button. The gauges open it. The rules are in `docs/claude/views.md`, "THE BROWSERS AGENTS RUN OUT OF SIGHT".

| What was tried | Result |
|---|---|
| Name the owner by the chain of parent processes | Two of three chains were cut: a Git Bash shell ends before its child |
| Name the owner by what the browser inherited | Every one had `CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID`; under 0.2 ms each |
| Playwright's own list of running browsers (`ms-playwright\b`, since 1.59) | Holds only browsers opened through its MCP server or with `browser.bind()`, never a script's |
| One look at the process table | 30 to 70 ms, 57 ms with every thread busy |
| Memory beside Windows' own counter | 1,041 MB against 1,148 MB a few seconds later, in a browser at work |
| When a browser was last used, from its processor time or its files | Would need somebody to watch: a page with an animation works all the time |
| The same from Windows' note of when each thread began to wait | Right to 0.1 s after 3, 6, and 15 s, on an animated page with a timer too; 15 to 24 ms a look |
| The same for WebKit and Firefox | WebKit's threads have no names; Firefox was not tested (its build for this Playwright is not installed). Both say "Open since" |
| A picture from outside | Works in 31 ms when the browser started with `--remote-debugging-port=0` beside its pipe. No agent passes that, so it is not built |

**A test closed another session's browser (9:11 PM).** The drive pressed the button for unused browsers with the card's clock set an hour ahead, to prove that main refuses. Two faults met: the channel between a window and main carries one value, so the ten-minute limit, a second argument, never arrived; and a test copy of Harbor saw every browser on the computer. The other session ran the steps it lost again within half a minute. Now the limit travels inside the one value, `test/main/preload-one-value.test.js` refuses a second one anywhere (it found one more, the Gemini rules notice that had never been shown), and a test copy sees only what its harness started.

**Commands in the order of use.** Nineteen homes hold 17 MB of typed prompts. They are read in 65 ms, and nothing waits longer than 16 ms for it. Four of the six commands typed most were skills that the shared list does not hold.

Checks: `drive-look-win.js --scenes browsers`, `--scenes commands`, `drive-say-all-win.js`, `test/providers/hidden-programs.test.js`, `test/providers/command-uses.test.js`.

## What each session uses (the same night)

**Question.** The computer was at 67% processor and 76% memory, and Task Manager said "Python" thirteen times. Whose was it?

**Answer.** One session's two test batches: 44% of the processor and 7 GB. The card adds this up now. Asking all 1,041 programs which session they inherited took 60 ms once and nothing after, because the answer never changes while a program runs; 188 of them (services) do not answer. On the real computer the rows added up to the memory in use to the megabyte.

What went wrong on the way: counted by what it had inherited alone, a helper's own process went to whoever started it, and its commands to the helper; an agent right under a keeper would go to whichever session last restarted Harbor; and a virtual environment's Python counted twice. Each has a test.
