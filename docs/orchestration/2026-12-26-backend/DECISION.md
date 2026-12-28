# Harbor's backend: what is built, and in which order

2026-12-26, after two rounds with two reviewers (`reviews\`). This page holds; `DESIGN.md` is what was attacked.

## What the attack changed

- **Files are not told apart by the watcher alone.** On Windows a program that keeps its file open is not reported until somebody asks about that file (measured twice: 14 writes and 300 KB with no event, the event came with the first question). Today's pass, which asks every file, is what makes the watcher speak. The first design took that question away. **The question stays; it becomes cheap and is put less often where nothing happens.**
- **No partial answers between the worker and the rail yet.** Leaving a parent out would have erased its running helpers from the screen, and the files not touched by a pass would have lost their place and been read again from the start.
- **The phone server does not rest.** A phone coming back could act on an old list. Once a pass is cheap there is little left to save; the catalog removes the double work.
- **The update that is waiting takes only what cannot change what a status says.**

## A. Now, in the update that is waiting

| # | Change | Costs today (measured) | How |
|---|---|---|---|
| A1 | The background pass asks cheaply | 1.5 s of processor time a pass, 5 passes a minute, in each program | `statSync` inside the worker (0.45 s for the same 9,366 files, same answers). A file that is not live, has nothing unfinished, was last written over an hour ago and whose row has not moved is asked once a minute; every other file on every pass. The whole answer comes back as now |
| A2 | Its file is saved every 15 minutes and on closing | 6.4 MB, 3.4 to 9 times a minute | Files leave the list as now, after a whole pass; only the writing waits. The format hash keeps the older formats readable both ways |
| A3 | A list line is built again only when its row changed | 0.45 to 0.68 s and about 146 MB of garbage a pass | The line, label and date are kept beside the entry, keyed on title, entrypoint, folder and times |
| A4 | The index is saved every 15 minutes, and within 2 when a session a person can resume first appears | 68 MB every 2 minutes | The command line reads this file to resume, so typed sessions stay quick to find. Provider facts: every 15 minutes |
| A5 | The titler asks the index worker | 68 MB read and parsed on the main thread every 2 minutes, 0.3 s | The worker drops machine-made runs before the cut at 400, the main thread applies pins and links, and asks again until 400 remain. Title and description runs leave no session file behind; a program that refuses the flag falls back to deleting |
| A6 | The team chart is worked out at most every 10 s while nobody looks at it | 1.25 s in 40 s of main-thread time | At once when it is on the screen; what ended is still noted |
| A7 | Two repairs of missed changes | A change inside the 10 s floor waits for the next change; a watcher that failed stays silent | The floor arranges the next pass; the watcher is armed again and everything is looked at once. A file that cannot be asked is kept; only one that is gone is dropped |
| A8 | Harbor's own files | Two writers can lose a name; a damaged file is answered with "empty" | Session names and provider links: strict read, lock, no blocking write. Waiting messages: see the side panel's sixth round |
| A9 | Two cold windows are read at a time, the selected one first | The selected window came after 446 to 559 ms among 16, alone after 78 | Only the expensive reading waits, not the lookups; a slot is lent on after 3 s; closing cancels |

Measured again after each step with the same scripts, in equal windows, both programs. **Stop and undo a step that changes an answer**: old and new code are run over the same saved data and must give the same rows, order, links and statuses.

### A as built (branch `backend`)

Old and new code side by side on the live store, 54,327 sessions: 34.5% of a core and 15.7%, 84 MB a minute written and none between the saves, the same rows, helpers and states. `docs\claude\performance.md` holds the rules. Three things came out differently:

- A4: no early save for a new session. The command line finds one session's file by its name.
- A5: the worker does not judge who is machine-made. It gives all ids, uncut, and main applies the one rule it already has.
- A8: the stress test for the names found the store lock giving up at once when Windows answers "access denied" for a lock folder that is being removed (1 to 5 of 1,200 saves under load). Notes, tasks and helper links use that lock; it now waits.

### Round 3: what the review of the code found, and what was done

Both reviewers read commit `b2600657` (`reviews/round-3-astra.md`, 25 findings; `reviews/round-3-fable.md`, 8 findings and 9 suspicions, 5 of the 8 the same as Astra's). Each was checked against the code; the ones with a script were run again after the repair.

- **Leaving.** One way out (`main/leave.js`). Before, a Harbor that was closing could still send a scheduled message the next one had taken back.
- **Rename.** Titles are swapped on the rows as they are. Before, the rows were made again without whose helper a session is, and a helper could be written to until the next refresh.
- **Refused reads.** A read that fails is never kept as an answer: Codex parents, titles, names, links, an append read half way.
- **Saves.** One write at a time per file, retried, and still owed when it failed. The background list has a new file name, so the version before can be put back.
- **Asked again without an event.** Refused files and folders, lost watches, unfinished background work.
- **Titler.** Unknown ids are skipped, titles are merged into the file as it is, a sign-in error ends the pass, a request during a pass is kept.
- **Store lock.** An owner that slept past the ceiling cannot remove its successor's lock.
- **Team chart.** A short-lived session or worker is noted with the chart closed.

**Round 4** (`reviews/round-4-fable.md`, the repairs alone): no message sent twice or lost, no names, titles or links destroyed by one bad read. Five faults in the repairs, repaired: a log that never answers was asked every 5 s for good; a walk owed to a refused folder was forgotten by the next listing; a restored store was read again whole; the lists got half the closing time; a failed save dropped titles already paid for. A second start in the milliseconds between "Quit" and the last window closing is still handed to the Harbor that goes.

Kept as it is: the desktop and the phone server are changed over together, because the installed writers of names and links take no lock. Known and older than this work: on macOS, closing the last window stops the services while the app stays in the dock. Not proven here, because it needs a real sign-out: the save on Windows' `session-end`.

## Harbor 3 (decided 2026-12-26)

The new engine is what makes the release version 3, so 3.0.0 is not released without part B. It reaches the owner's machine in two steps, A with the side panel first and B after it, so that a fault has one possible cause. The public release and its installers come once, as 3.0.0, when both have run there.

## B. The catalog, built on top of A, landed after it

As in `DESIGN.md`, batch 2, with these changes:

1. **Progress per reader** (names, background, file mentions), each with its own version and place, written only if the place is the one it read from.
2. **A writer's number** in the database, checked inside every commit; the operating system's lock alone is not enough (a sleeping holder, macOS).
3. **A list of changes with removals**, a lower bound, and a fresh start for a reader that fell behind.
4. **Guards ask by id and refuse when nobody answers.** A message to an old machine-made session is refused, never typed.
5. **Versions import from the one before**; a rebuild from 180 GB of transcripts is the last resort. A daily copy.
6. **One way in for every machine**; where sharing is not possible the same database is private to the program.
7. **Titles, descriptions, names, pins and links stay outside**: they cannot be built again.
8. **The comparison compares answers** (lists, one session by id, guards, a search), on matched data, before the switch; not a release of doing everything twice.
9. Named passes, the rest of the phone server and partial answers are looked at again here, where the reasons against them end.

Why not in this update: the present design ends near 327,000 sessions, 6 to 11 weeks away at the pace of the last three days and 7 to 13 months at December's. That is time enough to do it properly and too little to forget it.

## Tests without which A does not ship

1. **The same answers**: the rail's rows, order, titles, links, helpers and statuses, old code against new, on the saved data of the owner's machine and on made-up data with replaced, removed, refused and held-open files.
2. **A writer that never closes**: its row and its background state change within one pass while it is live or unfinished, within a minute otherwise.
3. **Waiting messages**: a refused write before and after the claim, then looking, editing and taking back: nothing is sent by looking or taking back, a message goes once or is asked about once, and the next one goes at its time.
4. **Closing and coming back**: closed between two saves, the next start reads no more than what was added since, and a five-minute-old session resumes without a walk through everything.
