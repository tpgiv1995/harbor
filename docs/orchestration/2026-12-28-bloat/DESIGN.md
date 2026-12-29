# How each piece is built

2026-12-28. Claude designs and reviews, Astra builds. Work copy: `C:\dev\.orch\harbor\slot-1`. Three stages, each reviewed and tested by itself, so that a wrong answer has one possible cause. Nothing here may change what a person sees, or make an answer wrong or later than today.

| Stage | Branch | What | Lands |
|---|---|---|---|
| 1 | `lean`, from the main line | The small repairs, 1 to 6 below | With the next version after 0.4.2 |
| 2 | `engine`, from the end of `lean`, with `catalog` merged in | The session catalog, brought up to date | By itself, after stage 1 has run a while |
| 3 | on `engine` | The phone server works out its list when asked | With or after stage 2 |

One commit for each numbered change, with its tests in the same commit.

## Stage 1

**1. Orchestration summaries, one clock.** Today each open workspace has its own ten-second timer and two-second debounce, all calling one producer, and the second call of a tick queues a whole second build. The subscription gets one timer and one debounce for all its workspaces; the file watches stay and feed the same debounce. The trailing build stays for a change that arrives in the middle of a build.
*Fails when* a watch dies: the ten-second timer still builds. *Proof:* ten workspaces, four ticks, four builds; a change in the third build gives one more.

**2. Helper commands parsed once a pass.** In `delegations.js` and `delegations-worker.js` the parsed command and the root index are made once for each `scanRows` and handed to the two or three ownership passes; what a pass changes, it changes on its own copy. *Proof:* same groups, links and doubtful cases on the existing fixtures; a counter shows one parse for each input.

**3. Team usage without the account's e-mail.** `team.js` asks the usage provider for figures alone; the account file is not read for that. The account mismatch and sign-in checks stay. *Proof:* twenty events, no read of the account file for an e-mail; same figures.

**4. Session records that hold only zeros.** `daemon/state-cache.js`: a non-empty file whose bytes are all zero, with the same size, time and identity before and after the read, is remembered as unreadable together with that stamp. While the stamp stands it is not read again, but its stamp is still asked on every pass, and it is read again once a minute all the same. A changed stamp, a replacement or a removal forgets it at once. Other damaged text and refused reads stay exactly as they are. Nothing is deleted, ended or reported as ended. *Proof:* repaired in place with the same size, replaced, refused, half written, a writer that comes back; the existing test for malformed text stays as it is. This commit goes live only with a new session service, so it must be safe beside the running one.

**5. A changed day folder is compared by itself.** `provider-history.js`: an event that names a year, month or day folder marks that folder, whatever the event's type. The next listing reads that folder's names, compares them with what is known under it, asks the new ones, drops the gone ones, and goes down only into child folders that came or changed. A name that is missing, a lost watch, a replaced root and a refused read still walk everything, as today. The same for a Cursor project folder. *Proof:* against the full walk as the judge, the same list after create, append, remove, a filled folder moved in, a folder removed, an old session restored, a missed file event with only a folder event, and one refusal. In a store of 200 a new session and its next line cost no more than a handful of checks.

**6. The plan meter asks fewer logs which is newest.** The first version of this number was wrong. It said that a figure in a log is never newer than the log's last write, and looked only at logs written in the last ten minutes. On Windows a log that a program holds open keeps an old write time: measured on 2026-12-28, four of five accounts had a log with a line seconds to minutes old and a write time 23 to 1,451 minutes old. The size is right all the same. So:
- **Candidates:** every log in today's and yesterday's day folders (and the day before in the first minutes after midnight), the eight newest by write time that the rail's list holds for this home, and the logs of sessions open in a pane. No limit by age.
- Of these the eight newest by write time are read, as today. **What a log's tail said is kept with its size, time and identity**, so a log that has not changed is not opened again; the size changes with every line, also when the time does not.
- Nothing fresh in them: the endpoint, as today. Endpoint silent and nothing fresh: the full walk, at most once in fifteen minutes for a home and sign-in, with the figure's own time.
- Callers that ask at the same time share one reading. A store shared by two accounts is never sampled.
*Proof:* the figures of today's code in every case, also for a log with a fresh line and an old write time; a count of file calls; the real logs of all homes, read only and without network, by Claude.

## Stage 2, the session catalog

Merge `catalog` (its own record: `docs/orchestration/2026-12-26-backend/CATALOG.md`; three review rounds, all repaired) into `engine`, which starts from the end of `lean`. A trial merge shows three conflicts: `main/index.js`, `provider-history.js` (stage 1's folder reconciliation against the catalog's version of the same file) and `docs/claude/views.md`. The conflicts are the small part. The main line has 24 commits since `bef67f24` in the files the catalog cares about, and each is read for three things the catalog does not know:

- **a reader of rows** that expects something a catalog row no longer carries (the long opening prompt, `row.meta`), or that takes a new array as the sign of a change;
- **a way to write to a session** that does not pass `sure()`: the side chat, answers by arrow, moving a session to another plan, taking back pictures, picking a session in the composer, and **`session:menu-state`**, which can resize a pane, dismiss a first-run notice or move in a question. Both programs' lists of writing calls are made again from the handlers as they are now, not from memory;
- **a new place that reads the store by itself.**

Stage 1's numbers 5 and 6 stay as good as they are: the fuzz test for the folders and the comparison of the plan meter are run again on the merged code by Claude.

*Gate, run by Claude with tools of its own:* old and new beside each other on the live store, read only, in separate cache folders: every row, order, link, group, state and guard, the orchestration join, Files, the command line's output, ten searches. Then start time, processor time over 90 s three times, and private memory, for both programs, with sessions working. **A difference without a reason stops the stage. So does a program that is not lighter than stage 1.**

## Stage 3, the phone server

Today it works out the whole list every 10 to 20 seconds, asked or not. People, `harbor-msg` and the text line ask it all evening, some for less than a second.

**One mechanism: the barrier that is there.** Since 2026-12-25 every call that needs the list waits for `railReady`, and no push goes out while `railState` is not `ready`. Resting is a third state of the same barrier, not a new path.

- **Ready to resting.** No client connected for longer than 15 seconds, and nothing under way: no send, no queued message, no resume, no transcript open, no question being answered.
- **While resting.** Every watch, the session service's events, questions, links and the watchdog go on. Reported names are collected. No listing, no background scan, no publishing. **Every five minutes one refresh, always**, because a program that holds its file open tells nobody.
- **Resting to ready.** The first call that needs the list, or a client that subscribes, sets `railReady` to a new promise: hand over the collected names at once, refresh without the ten-second floor, **work out again which session owns each open question**, then `ready`, then publish. Later calls wait on the same promise. A refresh that ended less than ten seconds ago with nothing reported since is good enough.
- **Nothing made before the rest goes out after it.** While the state is not `ready`, every push that names a session or a pane is held or dropped (the list, questions, links, launched sessions), not only the list. A client that comes gets a queue of its own; what is still queued for one that left is thrown away with it.
- **What needs no list does not wait for it:** `daemon:get-banner` (the phone's sign of life, which gives up after 2.5 s) joins tasks, notes and boards.
- **Too long.** The first answer is under 1.5 s on the live store, or the stage does not ship: the phone gives a new session's row 12 s and `harbor-msg` a pane 20 s. A refresh that fails answers as at the start (nothing was done, try again), never from the old list.
- **Actions** go through `sure()`, `session:menu-state` included.

*Proof:* nothing listed in ten idle minutes but the two refreshes; a text look-up, a phone and a send at the same moment while an old session became a helper, another was resumed in another pane with a question open, and a pane ended: same answers as a server that never rests; no push from before the refresh; a phone that connects during the wake-up is not told the line is dead.

## What is not done

Memory settings for Node, another runtime for the keepers, question cards that wait for output, a shared database, heartbeats, loading the terminal later. The reasons are in `README.md`.
