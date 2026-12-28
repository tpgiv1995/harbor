# Round 1: find out for yourself

You are one of two independent reviewers of Harbor's backend. The other works from this same page and you do not see each other's work. The lead has an opinion and keeps it from you; so has the owner, who said not to let it bias you. "Leave it as it is" and "small repairs" are as good an answer as "build it anew", if the evidence says so.

Read `EVIDENCE.md` beside this folder first, then the rules it names, then the code. Your copy of the code is this folder (branch `backend`, made from `side-panel`). Do not look into `reviews\`, into another `scratch\backend-*` folder, or into `docs\orchestration\2026-12-26-side-panel\reviews\`.

## The question

Is Harbor's backend designed and built as efficiently as it should be, for what it has to do now, in six months and in three to four years, and what exactly should change?

Look at all of it: how changes in other programs' files are noticed; what is read again and why; what is kept in memory, how many times and in which thread; what is saved, how often and how much of it changed; what crosses between threads and processes; what the desktop and the phone server both do; opening a window and keeping 16 open; the new parts of this branch (panel, activity, changes, Ctrl+K, find, send later, side question); timers and polls; what grows without end on disk; what happens on a crash, a damaged file, two writers, an update and a step back to the old version.

## How

1. **Explain the numbers first.** Where does the processor time outside the script threads go? What makes up the megabytes read and written a minute? Follow it in the code to the line, and multiply: per file, per pass, passes a minute, per program. Say how much of the measured total your causes explain. An unexplained remainder is said, not hidden.
2. **Measure what you claim**, or call it a hypothesis and name the test. Your own small scripts go in `C:\dev\.orch\harbor\scratch\backend-<your name>\`. They may read Harbor's saved files and the logs; they never write there.
3. **Then design.** For each part you would change: what it costs now, the cause, the smallest change that removes the cause, what else was considered and why not, what it costs at 170,000 and at a million sessions, how it moves over from today's files and back, what breaks if it is wrong, and the test that would prove it. Weigh the risk: this app is in use all day and works.
4. **Say what must not change**, and which earlier repair in `performance.md` a tempting change would undo.
5. Attack your own design before you hand it in, and say what you found.

## Limits

- Read only: no file outside your scratch folder is changed, nothing is committed, no agents are started.
- The computer is in use for a game: no test suite, no build, no browser, no Electron, no server, no attaching to a running process. One script of yours at a time, under a minute, no walk over a whole drive, and no repeated walk over all transcripts.
- No text, name, client or company from a transcript goes into your report. Counts, sizes and code only.

## Your report

Final message and also `C:\dev\.orch\harbor\scratch\backend-<your name>\REPORT.md`, the same text, whole:

1. The verdict in five sentences at most.
2. The numbers explained: a table of causes with file and line, arithmetic, share of the total, and what stays unexplained.
3. Findings, worst first. Each: what happens, file and line, measured or hypothesis, what it costs now and at the growth sizes, the change, the risk.
4. The design you would build, in the order you would build it, with what each step gains by itself, and where you would stop.
5. What must not change.
6. What you are least sure of, and the test that would settle it.
