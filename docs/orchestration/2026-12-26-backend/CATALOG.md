# The session catalog (part B, the engine of Harbor 3)

Third version, 2026-12-26. The second was checked by both (`reviews/catalog-plan-2-astra.md`, `-fable.md`): build it, with the contract for main's rows and the table of outside inputs below. The first (`reviews/catalog-plan-1.md`) was attacked by both reviewers (`reviews/catalog-plan-1-astra.md`, `-fable.md`) before anything was built, and it broke in one place above all: it took machine-made sessions older than two days out of main's memory. Some fourteen readers look through all of them without knowing an id: the link from a dispatch to its Codex run, the prefix of a Codex title, the orchestration join, Files, Cursor's folders, project icons, the team chart's ancestors, the titler, Orch's list, the command line. With rows missing they do not fail, they answer wrongly: a run gets the wrong parent, and a guard lets a message through.

**So no row leaves main. The second copy of each opening prompt does**: a Claude row carries it twice, 300 characters for the lists and up to 1,200 more beside them, 43 million characters for 41,464 sessions, and one reader uses the long one. And each program keeps its own database; nothing is shared, handed over or taken over.

## What is wrong today, and what each part of this does about it

| Today | With the catalog |
|---|---|
| The list is saved as ONE text of 68 MB; a text ends at 537 million characters, about 327,000 sessions | One row per file. No such end. |
| The index thread holds every entry (41,000 objects with their prompts), and main holds every row again | The thread holds none. Main holds every session once, with the 300 characters its lists use. |
| A save writes everything, so it is made every 15 minutes, and a crash costs up to that much reading | A pass writes its changed rows in one transaction, about 20 KB each. |
| The window opens after everything has been looked at | It opens from the database; the look at everything runs behind it. |

## Measured (scratch, real rows; the million is made of copies, file already in memory)

| | 54,357 sessions | 1,000,000 |
|---|---|---|
| Every session from the database into main, in slices | 0.2 s | 1.9 s |
| The typed ones alone, with prompts | 0.08 s | 0.08 s |
| Longest hold on main | 4 ms | 32 ms |
| Main's memory for all of them | 38 MB (74 MB as rows are today) | 494 MB |
| One session by id, with its texts | 0.03 ms | 0.04 ms |
| One changed session saved | 2.5 ms, 20 KB | 15 ms, 20 KB |
| Words over all machine-made ones | 0.28 s | 4.8 s |
| What was known of every file, for the look at everything | 0.09 s | 1.6 s |
| A copy | 0.7 s, 56 MB | 5 s, 895 MB |
| Moving in: fill, then indexes | 0.8 s | 14 s |

Not measured: the first read after the computer starts, when nothing is in memory. It is measured on the real thing in step 2.

## The data brief

Reads: every session once at start; what changed, 3 to 5 times a minute; texts by id, a few at a time; words, when somebody types them in Orch; what was known of a named file, per change; of every file, once per start. Writes: 1 to 60 files a pass. Growth: 6 to 49 typed and 160 to 6,900 machine-made sessions a day; 170,000 to 900,000 in six months. Kept as long as the transcript exists. Everything in it can be read again from the transcripts (180 GB, 15 minutes at least), so it is copied daily.

**Store:** SQLite, a file on the local disk, one program per file (rule M8, checklist L25). It is part of Node: Electron 37 has it, the phone server's Node 24 has it. `engines` goes from 22.12 to 22.13, the first Node that has it without a flag.

## The shape

`catalog-1-<folder>.db` for the desktop, `catalog-1-<folder>-phone.db` for the phone server, in Harbor's cache folder; `<folder>` stands for the transcripts folder. WAL, `synchronous=NORMAL`, foreign keys, 5 s busy wait, 64 MB page memory. Three `STRICT` tables:

- **`transcript`**, one row per transcript file: `id`; `provider`; `path` (unique); `session_id`; what the file was when read: `size` (integer), `mtime` (real, seconds with all their fractions, as every reader compares it today), `ino` (text, because Windows' numbers do not fit JavaScript's); `reader`, the version of the code that read it; `last_ms`; `start`; `cwd`; `title`, the file's own and never a generated one; `entrypoint`; `parent_id`; `facts`, JSON, what only one provider or one reader has: lineage, the place to read titles on from.
- **`prompt`**, the first prompt and the latest three, one row per transcript, deleted with it.
- **`meta`**: format, a random name given anew whenever the file is filled, restored or repaired, and when everything was last looked at.

Indexes: `path`, `session_id`, `last_ms`. The rest is asked of main's rows, which are all there.

**What is not stored, because it is not the file's own fact** (it is worked out when a row is handed out, by today's code): which file of a session counts (each provider's own rule: Claude the newest; Codex a dated copy before an archived one, plain before packed), Gemini's headless mark and its 20 seconds' grace, the plan a session belongs to, whether it is machine-made (`shared/sub-sessions`, with pins and links).

**What stays in its own small files, because nothing can make it again:** generated titles and descriptions, names, pins, links, scheduled messages, notes, tasks, boards. The background scan's list stays its own file too: 48 hours bound it, and its protocol means "these are all rows", which it goes on getting.

## Who does what

**The catalog thread**, one per program, is today's index thread with a database under it instead of an object of all entries. Per pass: the names reported, what was known of those files from the database, read what was added, one short `BEGIN IMMEDIATE` transaction, then the changed rows to main. The provider stores move into the same thread in step 3, with their parsers as they are.

**A second connection, in its own thread, for what is long:** the daily copy, checks, a search through words. The first one answers lookups meanwhile (69,600 of them during a copy, the slowest 5.4 ms).

**Main** holds a map of all sessions and changes only what it is told has changed. A row has everything it has today except the long copy of the opening prompt, for every session alike. Its one reader, the orchestration join (`main/index.js:1728`), asks for it by id, all it needs in one request, and binds the answer to the transcript it asked about. A preview asks the same way.

**Guards** stay as they are, on main's rows, at once and without a question, because every row is there. Two things are new:
- A row may be old: a session can have become a machine's run while Harbor was closed. So the first action on each session asks its own file (`sure` in `sidebar-bridge.js`, a few milliseconds; the desktop's and the phone's handlers and a scheduled message pass through it), whether or not everything was listed. From then on the watch over the files says when one changes. When another thread or another file begins its look at everything, those that run are asked at once and the others at their next action; until then what was known holds, so a message already waiting in line is not refused.
- The look has three answers: known, with the row as the file is now; no file anywhere, a new conversation, whose first message must go through; and "it would not answer". Main says which program runs in the pane, and only that program's files are asked, so a slow Codex folder never holds up a Claude conversation.
- **What stands against a session stands against that one alone.** Its file does not answer (the row says `unread`, also long after the start), its look takes longer than five seconds, the links changed and could not be read: then the program in its pane decides at once, by its own command line (2 to 5 ms). One that a person sits at is a person's, and the session can be written to while its file is asked again behind it. Without that nothing is written, and the next action asks again. There is no switch that opens all sessions at once.
- A session that the whole list knows is written to on that knowledge when a later look takes too long. One that is not in the whole list is not covered by it: it may have begun since. A new pane is asked about too, and once more when its file appears.
- Actions that wait for the same answer go on in the order they came. The keys of one terminal go one after the other (`main/in-turn.js`), and those behind a refused one are refused with it.
- A session whose entry came from the old lists without a file identity, or whose kind an older reader did not write down, is read at that look.
- The guard is asked again right before the first key goes into a pane or a resume is started, inside the pane's lock, so that a pin removed while a message waited in line counts.

**One owner per file.** The owner holds SQLite's own exclusive lock on a small file beside it (`.owner`), which the system drops when the process ends, however it ends. A program that finds the lock taken leaves the file alone and works on a private one in the temp folder, which starts as a copy. The transcripts folder is part of the file's name, so a test pointed at other transcripts never meets the real file. No pipe, no lock file, no taking turns. A program that changes to another file changes its connections and main's rows together, and drops answers still on their way from the old one. In memory there is one connection, and it does the searching too. Private files and files set aside are deleted after 7 days.

## The contract for main's rows

1. **Saved or checked.** Every row is one or the other, and the whole list is "complete" once every file has been asked for once (asked, not answered: one file that never answers must not hold it up). Before that, nothing is DECIDED from the list as a whole: no link by folder and time, no title by an id's prefix, no pane given to a session by its prompt, no paid title. Exact ids may go ahead.
2. **Nothing is missed.** Each answer of the thread carries its number and the database's name. A gap, a new thread or a new name: main takes everything again (0.2 s). There is no table of changes.
3. **What was read reaches main whether or not it could be saved.** The thread keeps rows it could not save, answers from them, and saves them later.
4. **A change replaces the file's facts on the row that is there, never the row.** Pin, parent, background, helper summary, plan and custom name are main's own and stay.
5. **The thread speaks of sessions, not of files**: the session with the file that counts after the pass, or "gone" when it has none left.
6. **A counter says that the rows changed.** Three places take a new array as that sign today (`delegations.js:402`, `sidebar-bridge.js:312`, `:584`); they read the counter.

## What changes a row while its transcript does not

Step 5 may not begin before each line here has its owner in the code and a test.

| Input | Changes | Noticed by | Touches | Until |
|---|---|---|---|---|
| Each plan's `history.jsonl`, `session-env`, `file-history` | the plan a session belongs to | the thread, their stamps, each pass | the ids in what was added | next pass |
| Codex `session_index.jsonl` | its name | the thread, its watch, and its stamp at each refresh | the ids that differ | next pass |
| Gemini's summaries, annotations, history | folder, parent, typed or not | the thread, its watch, and their stamps at each refresh (a program that holds its file open writes to it without Windows telling anybody) | the conversations named | next pass |
| The clock | Gemini's 20 seconds' grace | the row carries the time it is worked out again | itself | that time |
| Another session's folder | a Cursor row's folder | the thread, when Claude's, Codex' or a pane's new folder appears | Cursor rows without one | next pass |
| Generated titles | the title shown | the thread, the file's stamp | the ids that differ | at once |
| Names, pins, links | title, visibility, parent, whether it can be written to | main, its own watches, as today | the ids that differ | at once |
| Panes | whether a machine-made run is now a conversation | main, the daemon's events, as today | the pane's session | at once |

**The command line** reads the file of a running Harbor, or else of a running phone server, and never writes to it: they keep it up to date. With none running it owns the desktop's file for as long as one answer takes, looks at everything, saves and lets go. One session asked for by its id has its own file asked; one that is not where it was, or that nobody knows, is looked for by its name in every folder (0.6 s for 15,000). A list beside a running Harbor is as new as that Harbor's own, which takes up to five seconds (thirty while a session writes without a pause) to hear of a new session.

## What happens when

| Event | Then |
|---|---|
| Harbor is killed, power is lost | The last commits may be missing. Sizes say so; the files are read on. |
| A transcript or a folder will not answer | Rows stay, asked again later each time (part A). A row goes only when its file is known to be gone. An unfinished walk removes nothing. |
| A change is reported while everything is being looked at | It is kept and looked at after the walk. |
| Disk full, or the database busy | Rolled back. The rows are already in main and stay right; the thread keeps the list of files it owes and tries again, later each time. One line in the log. |
| Damaged | Closed; set aside with a date, with its `-wal` and `-shm`; yesterday's copy, checked, takes its place under a new name in `meta`; then the look at everything. No copy: filled from the old lists if they are there, else read newest first behind the open window. If the file cannot be set aside, a private file in the temp folder until the next start. |
| No database can be kept in that folder | A private file in the temp folder; if that fails too, in memory. The same code in all cases. |
| A newer Harbor | A new file name, filled from the older one. |
| The older Harbor is put back | It has its own files from the day of the change, and reads what was added since. |

The copy: daily, with `VACUUM INTO` on the second connection, `quick_check` and `foreign_key_check` on the result, then put in place whole. One day old at worst, at any size.

## Moving in

From `index.json` and `provider-row-facts.json`, once, into a new file: rows, then indexes. An entry whose title is the generated one is marked, and its title is read from the file the next time it is needed. An entry without a file identity is trusted for "unchanged", as part A does, and read from its start when it has grown. No other transcript is read again. The old files are left alone until a restart, a comparison, a checked copy and one rehearsed way back are behind us.

## Built in this order

1. **The store**, by itself (built, `catalog-store.js`; 200 kills in the middle of saving lost nothing, under Node 24 and Electron's Node 22.21; a million rows filled in 14 s, one changed session saved in 0.06 ms, 99 of 100 under 0.4 ms): open, tables, the pass's transaction, the owner's lock, copy, repair, moving in. Its tests at 54,000 and a million rows.
2. **Claude's transcripts on it**, all rows to main as before, with their texts. Start from the database. Now the stop rule is measured, start to a usable window included. (Built: `history-catalog.js`, `catalog-thread.js`.)
3. **The provider stores in the same thread.** (Built: `provider-rows.js`; `provider-history.js` still decides everything about them.)

   Measured on the live store, both builds beside each other, 2026-12-26 (`old` is part A):

   | | old | new |
   |---|---|---|
   | list ready, every saved file out of Windows' memory, 3 times | 12.1, 12.5, 27.5 s | 2.1, 2.2, 2.4 s |
   | processor over 90 s, last run | 16.7% of a core | 14.4% |
   | memory | 1,358 MB | 1,035 MB |
   | calls to the system a minute | 60,493 | 46,302 |

   54,432 rows and 242 groups the same, apart from sessions written to between the two readings and one field (`lineage.forkedFromId`) that the part-A run still showed as an older release had saved it. 4 KB at a time through the virus scan, the rows of a file that Windows no longer held took 11 to 15 s; read once in 8 MB pieces first, under 1 s.
4. **The long copy of the prompt stays in the database.** (Built. Nobody on main read it: the orchestration join puts the short one over it. The rows cost main 103 MB instead of 221, in each program.)
5. **Main keeps a map and takes changes**, by the contract and the table above. This is what makes a refresh cost what changed and not what exists. **Not built, on purpose:** after steps 1 to 4 main is busy about 1 s a minute with 54,000 sessions and never held longer than 0.13 s. It grows with the number of sessions, so it is built when a refresh holds main for 0.3 s, at about 130,000 sessions; the contract and the table are its plan.
6. **The old lists and their code go.** (Built. `history-index.js` is the command line's printing, 137 lines; the icon maker takes the rail's own rows. The same output for 12 kinds of question on the live store, apart from sessions being written to; one session's details in 0.23 s instead of 0.6, a whole list in 7 to 9 s instead of 5 to 7 with no Harbor running.)

After each step the old and the new build answer side by side on the live store, read only, in full: every row, order, plan, link, group, state and guard, the orchestration join, Files, Cursor's folders, icons, the command line's output, ten searches. One difference without a reason and the step is not finished.

**Sharing one database between desktop and phone server is not part of this.** It would save the second scan, and it brings everything that made the first plan long. Part A's 4.2% of a core per program is what it could save; it is looked at again when somebody misses it.

## What must be true before it is used

- From the thread's start to all rows in main: under 0.5 s today, under 3 s at a million. From starting Harbor to a window that can be used: measured before and after, cold and warm.
- An id with its texts: under 5 ms for 99 of 100, also during a copy, a search and the first look at everything.
- One changed session: under 10 ms today, under 50 ms at a million; under 64 KB into the log file, and the log file shrinks again.
- Each program: not more processor time than part A over the same minutes, less memory, and no list in the thread.
- Main's memory and a refresh's time per 100,000 old machine-made sessions are measured after step 3 and after step 5, and the second is smaller.
- Killed in the middle of a commit 200 times; a full disk while transcripts grow; a damaged file; no rights to the folder; two programs on one file; an old and a new version in turns; a restored backup of the transcripts: no lost row, nothing read again that did not change, no message into a machine-made session.
- A guard for a new conversation with no transcript, for every kind of machine-made session, for a pin removed while a message waits, and during the start.
- Windows, macOS and Linux, with Node 22.13, Electron 37 and Node 24.

**Stop rule.** After step 2: if the window does not open sooner, or a program is not lighter than part A on the live store, the catalog is not built further, and version 3 is discussed again.

## The two reviews of the code, first round (steps 1 to 3, `reviews/catalog-code-1-*.md`)

Astra: do not build on it until the guards, the recovery and the outside inputs are repaired. Fable: may be built on, with nine changes. All findings but the ones below are repaired. 32 tests fail on the code before and pass now, and both reviewers' own scripts give the right answer. The heaviest: a session that had become a machine's run while Harbor was closed could be written to for a quarter of a second after the start, and one nobody knew after two minutes; one failed answer took all Codex, Cursor and Gemini rows, and with them their protection, off main; damage met while reading left yesterday's list standing; six pairs of real transcripts share a rounded file number.

After the repairs, beside part A on the live store: 54,467 rows and 237 groups the same; 35 Cursor chats now have their folder and 34 Gemini helpers their parent, which part A lost. Open in 5.7 s against 16.2, 17% of a core against 27, 994 MB against 1,288, longest hold 111 ms against 164.

Not taken, and why:

| Finding | Why |
|---|---|
| The linker matches panes to sessions before the list is complete | It reads Codex', Cursor's and Gemini's own stores, never the list. |
| A full answer is one long call on main (0.15 s for 25,000 rows) | Once per start, before the window, or after damage. Slices come with step 5. |
| An exact file identity for Codex, Cursor and Gemini too | Their logs only grow and carry their id in name and header; a different one of the same name, size and time does not come about. |
| Generated titles written by the other program are not told | They show at the next refresh, within half a minute on a machine in use. A watch would wake for every write in the cache folder. |
| An older Harbor put back, then the newer one again, reads everything twice | Rare, and behind the rows. |
| The look's last step goes through all rows at once (1.6 s at a million) | Once per start, in the thread. |

## The second round (all repairs and steps 4 and 6, `reviews/catalog-code-2-*.md`)

Fable: may be used after three changes, its nine findings are repaired. Astra: hold, with 17 findings, all reproduced. Repaired but for the ones below; 22 new or changed tests fail on the code before and pass now, and the reviewers' own scripts give the right answers.

What was wrong in the design and not only in a line: one look that timed out switched the guard off for every session, a finished list switched it off for files that had been refused, and an older list could undo a newer look. The guard now goes by one session at a time (above), and main builds its rows from what both lists hold at that moment, so the newest answer stands. "Complete" is said only of a listing that came to its end; three failures no longer count as one.

| Repaired | |
|---|---|
| A new Claude conversation refused for five seconds while Codex was listed | only the files of its own program are asked |
| A look at a Codex, Cursor or Gemini session answered from memory | it asks the file, without a listing |
| A thread that replies and never answers | given up after ten minutes with one question |
| A file that opens for nobody asked every 5 s | ever later, up to 10 minutes; a held-back log up to an hour |
| A broken packed log read-only for good | read, and says nothing |
| A store that cannot be watched, a side file that was held | walked every half minute; asked until it was read |
| Every change listed twice on a busy machine | a listing takes the waiting report with it |
| The old list or a second program with the folder spelled another way read everything again | taken as it is |
| The command line made the file without the other providers' sessions, answered with a file that had moved, failed on a damaged lock, waited 0.66 s beside a running Harbor | all four; 0.06 s |
| A home taken out of the settings lost its saved rows | they stay, unseen |

Not taken, and why:

| Finding | Why |
|---|---|
| A transcript replaced by one of the same size, the same time to the last digit, the same beginning and end, and another name in the middle keeps the old name | It does not come about by itself. Reading for it would mean reading all 180 GB again after a restored backup. |
| A pin taken off by the other program counts 0.15 s later | That is the watch's own delay. Reading the file at every key would put keys out of order. |
| The same session id in two folders, the newer one unknown until everything was looked at | A handful of sessions, for the first seconds. The folder the pane runs in is asked. |
| A list beside a running Harbor asks every new file itself | It is said above how new it is; one session by its id is always asked. |
| The ownership check inside a resume waits up to 3 s after the guard | It looks for a living owner itself. |
| Title and icon tests still make files in the old shape | They test the reading of titles and icons, not the list. |

## The third round, on the guard alone (`reviews/catalog-code-3-*.md`)

Fable: may be used after two changes. Astra: not before two races, the order of the keys, sessions missing from a list, the program in the pane and the retries are repaired. All of it is repaired, and nothing was set aside. 16 new or changed tests; the scripts of both reviewers give the right answers.

| Found by | What | Now |
|---|---|---|
| Both | Keys overtook each other while a file did not answer | One after the other for each terminal |
| Both | An answer or a listing that began earlier ended last and put the older row back | Claude's part of an answer is taken again after the slow part; rows asked by themselves during a listing stand over it |
| Both | A Cursor pane was never taken for a person's; `agy --prompt` was | Both command lines are known |
| Both | Files that refuse were asked at every refresh | Only when their time comes: 3 s, doubling, up to 10 minutes |
| Fable | A new look at everything made all older panes read-only until the next action | What was known holds, and those that run are asked at once |
| Fable | A log that was gone and that nobody reported stayed known | The look finds it out |
| Astra | A machine's run that no list had yet could be typed into for some seconds | Its log is asked as soon as it is reported |
| Astra | Links that changed and could not be read counted as read | They count as unknown, and have a clock of their own |
| Astra | A Gemini store that could not be watched was not walked | Walked like the others |
| Astra | One read error put a healthy database aside | Only a name that is missing or makes no sense is damage |

Measured with the final code (2b7a4231) on the live store, 54,540 to 54,567 rows, no row missing and all groups the same:

| | Version before | Catalog |
|---|---|---|
| List there, one after the other, three starts each, PC at about a third of its processor | 8.2, 6.4, 8.6 s | 1.2, 1.3, 1.4 s |
| List there, both at once, PC fully busy with other work | 8.4 and 12.8 s | 6.1 and 6.9 s |
| Processor over 90 s, three runs after the one-time reading | 10.3, 10.0, 9.2% of a core | 6.5, 7.0, 6.9% |
| Memory | 1,306 to 1,364 MB | 962 to 1,011 MB |

In two earlier runs on the busy PC the window opened at the limit of 8 s without the list. The runner prints when the list is there since then, because `started in` does not say it. The first start after a change to the reader reads all Codex and Cursor files once more: about 15 to 30% of a core and 0.8 to 1.5 GB a minute for a few minutes; rows whose kind is not known yet are marked `unread` until then and asked at the first action.
