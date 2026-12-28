# Harbor's backend: the first design, as it was attacked

**Superseded the same day by `DECISION.md`.** Kept because both second reports answer it point by point.

2026-12-26. Two reviewers worked from `EVIDENCE.md` without seeing each other (`reviews\round-1-astra.md`, `reviews\round-1-fable.md`), and the lead's notes were written down before they answered. This page is the one design made from the three. Nothing in it is built.

## What was found

All three came to the same centre on their own: **one change to one file costs work on everything ever recorded, in two programs.** The daemon, the keepers, the parsers, the transcript windows and Harbor's own small files are sound.

| Finding | Evidence | Checked again by the lead |
|---|---|---|
| A background pass asks the file system about every transcript of the last 48 h to find a handful that changed | 9,390 questions, 5 passes a minute in each program; about 36% of the desktop's processor time at night and 48% of the phone server's | Three passes: 9,385 questions, 0.95 to 1.0 s of processor time each, 4 or 5 files changed |
| Every line of the session list is built again on every refresh | 0.5 s and 120 to 150 MB of garbage a pass with nothing changed | 0.43 to 0.48 s, 121 to 151 MB |
| Whole files are saved for one change | 68 MB, 21 MB, 6.4 MB; about 95% of all writes, 130 GB a day for both programs | 61 MB a minute counted at the files |
| The phone server does it all a second time with no phone | 18% of a core, 24 MB written a minute, 2 GB | yes |
| The design has an end | One save must fit in one string: 537 million characters, reached near 327,000 sessions; memory (4 GB for a program) ends near 200,000 | limits read inside Electron 37.10.3 |
| Work can be lost or a wrong answer can stay | A name changed by two writers at once; a damaged file answered with "empty" and then written over; a change that falls into the 10 s floor waits for the next change; a watcher that failed is never armed again | read in the code; the panel's own list is repaired already (`478405e2`) |

At the pace of December the end is 7 to 13 months away, at the pace of the last three days 6 to 11 weeks.

## The decision

Two batches. The first changes **when** work runs and nothing about where data lives. The second changes where the lists live.

### Batch 1: do only what changed (rides in the update that is waiting)

1. **What changed is passed on by name, and kept until it was used.** The watcher's names go to every reader that asks "did it change": the index (has them), the background pass, the Files index. Each reader keeps its own set of names and drops a name only after it has read that file. A nameless event, a watcher error, a wake from sleep, the first pass and every 10th minute mean "look at everything once". A refresh inside the 10 s floor arranges the next one instead of forgetting. A watcher that fails is armed again, first after 1 s, then up to once a minute.
2. **The background pass** looks at the named files and the live sessions. Rows go to its worker as changed and removed rows, not as the whole list; only parents that changed come back. Its file is saved on the clock of point 4.
3. **The session list** keeps each row's finished line beside the row and builds a line again only when the row, its title or its project label changed.
4. **Whole-file saves every 15 minutes instead of 2** (index, provider facts, background pass) and on closing. What a crash costs is reading again what changed in that time, 330 KB a file. Only the desktop writes them; the phone server writes them only when no desktop runs (one lock owned by the operating system, `os-lock.cjs`).
5. **The titler gets its candidates from the index worker**, which has them in memory, instead of reading 68 MB on the main thread. Its own runs, and the describer's, are started with `--no-session-persistence` so that there is nothing to delete afterwards (today: one try in each of 14,852 folders per title). Its files, the describer's and the team chart's are written through `fs.promises`, one at a time.
6. **The team chart** keeps the sessions of the last six hours from one refresh to the next and looks up ancestors by id, instead of walking all 54,000 rows for every update.
7. **The phone server rests while no phone is connected**: it keeps its list, its watchers and the names; it runs no pass. A phone that connects gets the last list at once and the refreshed one after. Status of live sessions goes on as now. Two minutes after the last phone left it rests again. The names it collects are bounded: above 5,000 it notes "everything once".
8. **Harbor's own files**: session names are read strictly (only "not there" means empty), changed under the lock, written without blocking. A file attached to a waiting message is not pruned.
9. **Windows open two at a time**, the selected one first.

Expected, to be measured after each step and not claimed before: about half of the processor time of both programs, and writes from about 95 MB a minute to under 15.

### Batch 2: the catalog (its own update, started as soon as this one has landed)

One SQLite file, `catalog-v1.db`, in the cache folder. It is a derived copy: the transcripts stay the source, and it can be thrown away and built again.

- **Reached only from the index worker of each program**, never on a main thread. One writer, chosen by the operating system's lock, so it ends with its process. The other program reads. It takes over when the lock is free. A heartbeat row says when the writer last finished; a reader that sees it stand still for five minutes says so in the log and goes on with what it has.
- **Tables**: `source` (a file: root, relative path, provider, session id, size, time, identity, how far it was read, by which reader version); `session` (what a list shows: typed or machine-made, project, titles, start, last written); `prompt` (first prompt and the latest three, apart, because they are two thirds of the size); `fold` (background state of a file); `mention` (files a session made); `meta` (format, revision). Integer keys, foreign keys with a delete rule, one revision number raised by each commit.
- **Indexes from the questions asked**: typed by time; by session id; by time; by revision; mentions by session. Words are searched by reading titles and prompts in the worker (44 ms over typed sessions, 0.7 s over 170,000 of all kinds); no full-text index until that is felt.
- **One transaction holds** the row, how far its file was read, the background state and the revision. A commit is about 16 KB for one changed session.
- **The main thread holds a window**: live, pinned, waiting and open sessions, all typed ones of the chosen period, machine-made ones of the last 48 hours. Everything older is asked for by page or by id. Every session stays findable.
- **Moving in**: rows come from `index.json` in 1.5 s, no transcript is read again. For one release both run: the old way answers, the catalog is filled and compared once a day and on request (rows, titles, order, background state). Then a switch turns it round; the old files stay for one more release. The version is part of the file's name; an old program never opens a newer file.
- **Damaged**: set aside, built again newest first while the rail works.
- **Not possible** (no `node:sqlite`, a network folder): the same interface over the files of today.

**Tested before it is trusted**: 41,000, 170,000 and 1,000,000 rows with real text; two programs starting at once; the writer killed in the middle of a commit; the writer suspended for ten minutes; a full disk; old and new version side by side; macOS and Linux in CI.

## Not doing, and why

- **No separate service, and nothing in the session daemon.** A stall there would reach the terminals.
- **No PostgreSQL.** One person, one machine, a copy that can be rebuilt (rule M8 of `backend-data`; revisit if a second machine shares it).
- **No full-text search over whole conversations.** Nobody asked, and it would copy 180 GB of text.
- **Notes, tasks, boards, names, waiting messages stay small files.** They are saved when a person does something.
- **Headless sessions are not dropped from Harbor.** They stop costing on every refresh.
- **Nothing in the daemon now**, although 19 of its 30 state files are damaged and read again and again: a change there needs all sessions to be restarted. It goes on the list for the next daemon release.

## Where the lead is least sure

1. Point 1: is there a way for a change to a file to go unnamed for longer than the 10 minutes, or for a name to arrive for a path spelled differently (junctions between homes, 8.3 names, case)?
2. Point 7: what else in the phone server depends on a refresh while no phone is there?
3. Point 4 with point 7: who saves what, when the desktop closes while the phone server rests?
4. Is batch 1 small enough for an update that is already large, or should any point wait for batch 2?
5. Is the comparison release in batch 2 worth its cost, or does it only postpone finding out?
