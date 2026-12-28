# Round 2: breaking the design. Reviewer "fable"

2026-12-26, about 03:50 to 05:00 local. Read only outside my scratch folder; nothing committed, no agents. `SRC` is `C:\dev\.orch\harbor\slot-1\app\src`. New scripts are in `C:\dev\.orch\harbor\scratch\backend-fable\`: `watch-forms.cjs`, `watch-open.cjs`, `watch-stat.cjs`, `watch-live.cjs`, `codex-held.cjs`, `fold-open.cjs`, `emit-stages.cjs`, `titler-cands.cjs`, `later-fault.cjs`, `electron-sqlite.cjs`, `catalog-design.cjs`.

## The one thing that breaks the centre of batch 1

**A writer that keeps its file open is not reported by the watcher until somebody asks about that file.** Measured in my scratch folder, under Node 24.19 and under Electron 37.10.3 run as Node (`watch-open.cjs`, `watch-stat.cjs`):

- Writes through a held-open handle gave no file event: 14 one-second writes, then a 300 KB write, nothing.
- The event came the moment another program called `stat` or `access` on the file, opened and closed it, or the writer flushed or closed.
- A folder listing did not bring it. `stat` itself always saw the true size.

So today's "ask every file" pass is what makes the watcher speak for such writers. Points 1, 2 and 7 together remove the asking. Claude Code closes after each line, so its transcripts are named (events for one file at seconds 4, 9, 15, 21, 24, in `watch-live.cjs`). Whether Codex holds its log open I could not settle: the one working Codex session went quiet during `codex-held.cjs`. It is a hypothesis; the test is a growing Codex log watched with nobody asking.

The repair is small. Besides the named files and the live sessions, each pass also asks every file whose own state is unfinished. Today that is 70 of 9,911 files (`fold-open.cjs`: 48 turns marked working, 9 with a running task, 13 Codex turns working). That keeps about 99% of the gain.

## Batch 1, point by point

### 1. Names passed on and kept until used

- **Does it do what it says?** Partly.
  - Spelling holds on this volume: writes through a junction, in another letter case, and through an 8.3 spelling of a parent folder were all reported under the stored long name (`watch-forms.cjs`). In 55 s of the real store, 45 events over 5 files, none nameless, none differing from the index's keys (`watch-live.cjs`).
  - Not testable here: an 8.3 name of the file itself (this volume makes none for new files), macOS accent forms, Linux's recursive watch.
  - The design names one watcher. The background pass also depends on files outside it: the beacons (`SRC\main\providers\session-owner.js:54`, a `stat` in each of 12 homes, 2,861 files) and the Codex, Cursor and Gemini stores, whose names live in `SRC\main\providers\provider-history.js:311`.
- **How does it fail?**
  - A headless Codex worker runs for an hour with its log held open. No name arrives, nobody asks. Its agent row turns "quiet" after 10 minutes (`delegations.js:268`), flips to "running" after each sweep, then "quiet" again.
  - A Claude session running outside Harbor waits on agents. Its transcript is silent; only its beacon moves, every 3 minutes or so. Ten minutes after its last line it reads as not alive (`SRC\shared\session-run-state.cjs:6`) and its agents show "ended with session", until the next sweep, then again.
- **What does it break?** Nothing in a named test. It breaks the unwritten service the full pass gives the index and the Codex scan since 2026-11-01.
- **Worth it?** Yes; it is the base for point 2. The floor repair and the re-arming watcher are right as written (`history-index.js:668` returns the old answer and arranges nothing; `history.js:145` never re-arms).
- **Missing:** the unfinished-files rule above; the provider stores' names and the beacon folders as sources; a name that matches no listed file counts as "look at this folder"; a measurement of nameless events by day (libuv's buffer is small; night showed none).

### 2. The background pass by name

- **Does it do what it says?** The gain is overstated. The 36% and 48% in the design are the file-call pool plus the whole delegation worker. The pass keeps its reading, folding and linking. What goes is the pool time and roughly 60% of the worker: about 30% of the desktop's night processor time and 40% of the phone server's.
- **How does it fail?** Three traps in the code as it stands:
  - `delegations-worker.js:211` drops every file a pass did not touch. A by-name pass touches a handful, so the other 9,900 lose their offsets and are read again from the first byte (38.6 GiB lie behind those offsets by the other reviewer's count).
  - `SRC\main\sidebar-bridge.js:331` sets a row's evidence from the parents returned. With "only parents that changed come back", every unchanged parent's evidence is wiped. The person sees "waiting on 2 agents" vanish.
  - `delegations.js:449` ends the worker with no save. On the 15-minute clock of point 4, every quit loses up to 15 minutes of reading.
- **What does it break?** The rule "old linked children" (`performance.md`, delegation rows, 2026-11-06) if removed rows drop a Codex child whose parent is still shown. The direct read before a completion toast (`SRC\main\index.js:3412-3418`) must stay a direct ask of the live session and its linked children.
- **Worth it?** Yes, the largest single gain.
- **Missing:** window membership decided from rows, not from "touched"; changed rows used as the names (a changed row carries its new time); evidence kept for parents not returned; a save on close.

### 3. The finished line kept beside the row

- **Does it do what it says?** Yes, for 59% of the pass. Measured with a copy of `history-index.js:763-841` on the real entries (`emit-stages.cjs`):

  | Rows | As now | Line kept | Line, label and date kept |
  |---|---|---|---|
  | 41,438 | 677 ms | 278 ms | 190 ms |
  | 165,752 | 2,955 ms | 1,211 ms | 1,039 ms |

  Garbage per pass falls from about 146 MB to about 25 MB. The pass still visits every row.
- **How does it fail?** Two places change a row in place, so its kept line goes stale:
  - `history-index.js:485` writes a generated title into the entry.
  - `:729` fills in a missing entrypoint during the background migration. On a machine upgrading from an old cache, headless runs would keep an empty entrypoint in their line and stay in the rail as typed sessions.
- **What does it break?** `test/providers/history-list-delta.test.js` holds if lines stay equal by content.
- **Worth it?** Yes: about 0.4 s a pass, five passes a minute, two programs.
- **Missing:** keep label and date too; key the kept line on title and entrypoint.

### 4. Whole-file saves every 15 minutes, desktop only

- **Does it do what it says?** "Only the desktop writes them" is wrong for `index.json`. The command-line tool builds its own index with no save interval and no read-only flag (`C:\dev\.orch\harbor\slot-1\bin\harbor-bin.cjs:1117-1124`) and writes the whole file on any pass that saw a change. Every resume reads the index from disk there (`:1239`).
- **How does it fail?**
  - A person starts a session, and within 15 minutes moves it to another plan or resumes it after a crash. The tool does not find it in the file, walks every folder, parses everything changed since the last save and writes 68 MB before it launches. The click does nothing for several seconds (EVIDENCE: 12.6 s for a full list). Today the exposure is 2 minutes.
  - On quit the index flush is given 2 s (`history-index.js:1138`). A save takes 0.66 s now and about 2.7 s at 170,000 rows; then the worker is ended mid-write and leaves its temp. A 27 MB one from 2026-11-21 is in the cache folder now.
  - The lock in `SRC\shared\os-lock.cjs` is "run this while holding". Used as "who is the writer", a phone server that took it while the desktop was closed keeps it when the desktop returns, and the desktop never saves.
- **Worth it?** For the fold and the facts, yes: after points 2 and 3 the clock alone takes writes from about 48 to about 6 MB a minute, for 2 to 6 s more at a start after a crash. For `index.json` only with the change below.
- **Missing:** save the index within 2 minutes when a session a person can resume first appears (about 16 a day), otherwise every 15; hold the lock only during a save and test the desktop's presence separately; a flush that waits for its write; a sweep of orphan temps.

### 5. Titler from the index worker, no session file

- **Does it do what it says?** The flag exists in the installed CLI (2.1.321) and Harbor already uses it at `SRC\main\providers\usage.js:412`. The candidate list cannot be made in the worker as it is made today: the "delegated" test runs on the main thread (`titles.js:340`, fed from `index.js:2020`) before the cut at 400 (`:369`).
- **How does it fail?** Counted on the real index (`titler-cands.cjs`): without that test there are 21,016 candidates, 21,015 of them headless; the newest 400 are all headless; the newest typed session is at position 12,482.
  - If main filters after the worker's cut, nothing is ever titled, and the person sees first prompts as titles from then on.
  - If the filter is forgotten, the titler names 400 headless runs a pass, a CLI call each.
- **Worth it?** Yes: it removes the 0.3 s stall every 2 minutes and one delete attempt in each of about 14,800 folders per title.
- **Missing:** the worker drops machine-made rows by entrypoint and batch title before the cut, main applies pins and links, and the worker is asked again until 400 remain. A CLI that refuses the flag falls back to today's delete.

### 6. Team chart keeps the last six hours

- **Does it do what it says?** It removes a quarter of what it is credited with. From the saved profile, of 1,251 ms in `recompute`:
  - the walk and its ancestor map: 327 ms;
  - `collectInputs` (`team.js:531`): 587 ms, 453 of it its own. It walks no rows; it builds a table for every launch and delegation on record;
  - deriving and comparing: 294 ms.

  The design followed my round 1 claim here. I was wrong.
- **How does it fail?** A pin or a link changes a row's kind without a refresh (`team.js:590-592`). A kept set that also keeps the kind shows a pinned session in the tray until the next refresh. Keep ids only.
- **Worth it?** As written, 0.3 s in 40. With the change, 1.2 s.
- **Missing:** run the recompute only when the chart is watched or its members change, and keep the session table between runs. That means deciding whether descriptions are written while nobody looks.

### 7. The phone server rests

- **Does it do what it says?** "It runs no pass" is not a bounded state.
- **How does it fail?**
  - The phone connects after eight hours. More than 5,000 names means "everything once": 41,000 stats, every new transcript read whole for its names, and the fold reads everything appended. The first list is hours old and looks current: sessions started overnight are missing and background marks are as of last evening. Nothing says so.
  - A send to a session born during the rest finds no row, falls to the worker's lookup, and that runs the whole catch-up before answering.
  - The desktop was closed overnight while agents ran. Today the phone server keeps the shared fold and facts fresh, and the desktop loads them. Resting, it does not, and the desktop reads the night's growth before its window (the first pass is awaited, `sidebar-bridge.js:588`).
  - With the desktop on names and the phone at rest, nobody asks about held-open files at all.
- **What does it break?** The condition recorded on 2026-12-19 for any rest: the phone connects and works without issue.
- **Worth it?** Yes, with a slow clock: one pass every 15 minutes is 75 times fewer than five a minute.
- **Missing:** a pass by name every 15 minutes and at once on connect; the first list marked with its age until the fresh one lands; no rest before the first pass has finished; bounds on the Codex scan's own name set as well.

### 8. Harbor's own files

- **Does it do what it says?** Yes for names (`SRC\main\session-names.js:46-48` answers any error with "no names"; `:73-84` reads, changes and writes with no lock, and sleeps on the calling thread). The watch path needs the same strict read: today a read that fails during the other program's rename shows every custom name gone until the next change.
- **What is missing, measured:** the scheduled-message store. I ran the branch's `send-later.js` with one refused rename at the moment a message came due (`later-fault.cjs`):
  - that message was not sent;
  - the next one, due a minute later, was not sent either;
  - no timer was armed and a send by hand was refused, until restart;
  - both messages were still on disk.

  The cause is the single rename at `send-later.js:15` and the latch at `:39`. Refused renames happen on this machine: the index has a retry for them, and two notes temps were left today. This is "a message never sent", and it is not in the design.
- **Worth it?** Yes. The attachment rule is cheap and rare (the prune is at 14 days, `SRC\main\prune-old-files.js:19`).
- **Also missing:** the side panel filters a session's files after the global cap of 500 newest (`artifacts.js:688`, `SRC\main\panel.js:106-108`), so an older session's file list is empty. The other reviewer found it; it belongs with the branch.

### 9. Windows open two at a time

- **Does it do what it says?** It changes order, not total: parsing is on one thread either way. The selected window comes first, which is the point.
- **How does it fail?** An open that hangs holds a slot. Two slow opens and the other fourteen windows stay on "Loading". Today they load beside the stuck ones. A window closed while queued must leave the queue, or its open runs after its close.
- **What does it break?** The builder is rewriting the same open path.
- **Missing:** a slot is lent on after a few seconds; closing cancels; done in the renderer (`SRC\renderer\index.jsx:742-756`) after the builder's change.

## Batch 2 as a whole

**What I tried to refute and could not**
- The built-in SQLite works inside Electron 37.10.3's Node, on the main thread and in a worker, with WAL, a second read-only connection and FTS5 (`electron-sqlite.cjs`; SQLite 3.50.4 there, 3.53.3 in Node 24). It prints an "experimental" warning.
- The limits are as stated: 4,096 MB of heap for main and for a worker, strings to 536,870,888 characters.
- The design's own tables, built from the real index (`catalog-design.cjs`): 79 MB, prompts 49.5 MB of it (the "two thirds" is right); one changed session writes about 20 KB in 0.11 ms; the typed window 1.8 ms; the 48-hour machine-made window 27 ms; words over typed sessions 13 ms.

**How it fails**
- **Guards open when a row is not in the window.** `isDelegated` answers "not delegated" for an id it does not hold (`SRC\shared\sub-sessions.cjs:26-27`). Twelve guards rely on it (`index.js:1146`, `1222`, `1316`, `1377`, `1404`, `3380`, `3549` and others). With machine-made sessions older than 48 hours out of memory, a message addressed to an old headless worker is typed into it instead of refused.
- **One offset for several readers.** `source` holds one "how far it was read". Names, fold and file mentions are three readers with their own versions; the fold's format has changed 14 times (`delegations-worker.js:137-141`). One offset means a rule change re-reads for all or for none.
- **"Only from the index worker" against "one transaction holds the background state".** The fold is made in another worker. Either the index worker takes over the fold, or there are two connections.
- **The lock is not a writer's token.**
  - On macOS two starters can both hold it (`os-lock.cjs:16-19`).
  - On every system the lock belongs to the process, so a dead worker thread leaves a holder that writes nothing, and the reader only logs.
- **"Thrown away and built again" stops being true.** A rebuild reads every transcript whole for its names: 180 GB is at least 15 minutes at the 200 MB a second I measured, 565 GB at 170,000 sessions. A new file name per version must import from the last one, never re-read.
- **The fallback keeps the wall.** "The same interface over the files of today" means two implementations for good, and the rarely used one carries the 327,000 limit.
- **Things main does with all rows that a window drops:**
  - folders for Cursor rows (`sidebar-bridge.js:562`);
  - Ctrl+K, which searches rows the renderer holds;
  - the orchestration join (`index.js:1665`);
  - counts.
- **Not rebuildable, and beside the catalog today:** generated titles and descriptions, delegation links, provider session metadata. They must not be folded into a file that may be thrown away.

**Worth it?** Yes; it is the only thing that removes the end.

**Missing:**
- progress per reader;
- guards that ask by id and refuse when unanswered;
- conditional writes (a row is written only if its offset is the one read from);
- a daily copy made with the backup call;
- one code path, with a private database when sharing is not possible;
- the list of files that stay outside.

## The lead's five questions

1. **Unnamed for longer than 10 minutes, or spelled differently?**
   - Spelled differently: not on this volume, by test. Not testable here: 8.3 names of the file itself, macOS, Linux.
   - Unnamed: yes, for as long as nobody asks. A held-open writer, and every file outside the one watched tree (beacons, the other providers' stores). The sweep bounds it at 10 minutes only where a sweep runs; a resting phone server under point 7 runs none.
2. **What else depends on a refresh with no phone?**
   - The shared fold and facts the desktop loads at start.
   - The asking that makes watchers speak.
   - The lookup behind a send to a new session.
   - The truth of the first list a phone is shown.
   - Not dependent: the question inbox, sends, terminals, notes and tasks, the file routes.
3. **Who saves when the desktop closes while the phone rests?** The desktop, once, at close; the fold has no save-on-close today. After that nobody, and the debt grows until one of them wakes. The resting phone server should become the saver when the desktop is gone: one pass by name and a save every 15 minutes.
4. **Small enough?** No.
   - Ride now: 3, 4 (fold and facts; index with the typed-session rule), 5, 8 with the send-later repair, 6 as a gate. They do not change what a status says.
   - Their own update, after a day and a night of running: 1, 2 and 7. They decide statuses, and the held-open finding shows they rest on something nobody had measured.
   - 9 after the builder.
5. **The comparison release?** As written it compares what was stored with what the same parser produced; it cannot fail in the ways batch 2 can (windows, guards, takeover, start). Keep one release only if it compares answers: the window lists, a session by id, the guards, a search, each asked of both. Otherwise it only postpones.

## Where the two reports differ

| Subject | Who is right | Evidence |
|---|---|---|
| Team chart cost | The other reviewer, against me | She said "including descendants"; the walk I blamed is 327 of 1,251 ms |
| Where titler candidates come from | The other reviewer, against me | Rows on main lack the latest prompts the depth rule needs; and the cut-before-filter trap |
| Missed events, the floor, the dead watcher | The other reviewer; I did not find them | `history-index.js:668`, `history.js:145` |
| Resting phone | Neither; the design followed me | "No pass" is unbounded; her "skip work with no subscribers" does not save the passes |
| Share of the stat pass | Me on the threads, against me on the size | The eight pool threads are measured; 36% counted work that stays |
| Longer save interval | Both in part | She is right that it is debt, not repair; the write saving is real once 2 and 3 are in |
| Writer's token | The other reviewer | A fenced epoch against my bare lock: `os-lock.cjs:16-19` |
| Own files first | The other reviewer on order | I ranked the send-later fault low; run, it stops every waiting message |
| Name-driven passes | Neither | Both reports proposed them without testing what a watcher hears |

## Verdicts

| Point | Verdict |
|---|---|
| 1 | **Build with this change:** names are a hint; each pass also asks live sessions and every file with unfinished state; provider stores and beacon folders are name sources; an unknown name means "look at the folder". |
| 2 | **Build with this change:** membership from rows, not from "touched"; evidence kept for parents not returned; save on close; the direct read on idle stays. |
| 3 | **Build with this change:** keep label and date too; key the line on title and entrypoint. |
| 4 | **Build with this change:** fold and facts every 15 minutes; the index within 2 minutes after a resumable session first appears; lock held only while saving; a flush that waits. |
| 5 | **Build with this change:** machine-made rows dropped in the worker before the cut, pins and links on main, ask again until 400 remain; fall back when the flag is refused. |
| 6 | **Build with this change:** recompute only when watched or when members change, and keep the session table; the kept six-hour set alone is a quarter of the gain. |
| 7 | **Build with this change:** a pass by name every 15 minutes and on connect, the first list marked with its age, saver when the desktop is gone. |
| 8 | **Build with this change:** add a retried rename and an un-latched fault for waiting messages, and the strict read in the watch path. |
| 9 | **Later**, after the builder's change, with a lent slot and cancel on close. |
| Batch 2 | **Build with this change:** progress per reader, guards that refuse when unanswered, conditional writes, import between versions, a daily copy, one code path. |

**Order:** 8, 5, 3, 4, 6 in the waiting update. Then 1 and 2 together, then 7, as one update after a day and a night under the test below. Then 9. Then batch 2.

**Three tests without which it does not ship**
1. **A writer that never closes.** With no other reader asking, a file growing through a held-open handle must change its row and its background state within one pass while unfinished or live, and within the sweep otherwise. A by-name pass must equal a full pass over a replayed day with names lost, nameless and out of order.
2. **Waiting messages.** A rename refused at the claim and at the removal: the message is sent once or asked about once, and the next one still goes at its time.
3. **Rest, quit and return.** Kill the desktop between saves, rest the phone server through thousands of changes, then connect a phone and start the desktop. The first list says how old it is, live statuses are right at once, a resume of a five-minute-old session launches without a full walk, and the start reads no more than 15 minutes of debt.

For batch 2 the first test is the guard: a message to a machine-made session older than the window is refused.
