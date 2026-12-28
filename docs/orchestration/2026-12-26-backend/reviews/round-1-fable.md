# Harbor backend, round 1: reviewer "fable"

2026-12-26, about 03:20 to 04:30 local, about 10 sessions alive. Read only. `SRC` below is `C:\dev\.orch\harbor\slot-1\app\src`. My scripts are in `C:\dev\.orch\harbor\scratch\backend-fable\`: `threads.ps1`, `prof-sum.cjs`, `saves-watch.cjs`, `stat-pass.cjs`, `emit-cost.cjs`, `parse-cost.cjs`, `catalog-bench.cjs`, `io-check.cjs`, `notes-count.cjs`.

Read whole: `EVIDENCE.md`, `docs\claude\performance.md`, the data rules (`start-here.md`, checklists L1, L2, L4, L5, L25, playbook chapter 6), the rail pipeline, the panel, send later and the stores. Not read: `transcript.js` beyond its read loop, the renderer, most of the daemon.

## 1. Verdict

- The parts are well built (incremental reads, changed rows only, one flight at a time), but the centre is wrong for the sizes ahead: every session ever recorded is held in memory several times per program, rebuilt on every refresh and saved as whole files, in two programs.
- Today that costs about 45% of a core for the desktop and 18% for a phone server nobody is using, about 93 MB a minute of file writes, and 2 GB each. It stops working somewhere between about 200,000 and 330,000 sessions, which is six weeks to a year away depending on the pace.
- About half of today's processor cost across both programs can be removed with four small repairs that change when work runs, not where data lives.
- The wall can only be removed by keeping the session catalog in one indexed file with one writer, each program holding a window of it. I would build that next, behind a switch, and I measured it.
- Transcript windows, the daemon and Harbor's own small documents should stay as they are.

## 2. The numbers explained

### Processor time: which thread, then which code

Per-thread times since start, from `threads.ps1` (no attach; two snapshots 40.9 s apart):

| Thread group, desktop main process | Since start | Share | What it is |
|---|---|---|---|
| Main thread | 2,963 s | 34% | script plus window plumbing |
| Two workers | 838 s and 770 s | 19% | session index; delegation scan |
| Four equal threads, 88% user time | 1,852 s | 21% | V8's helper pool: garbage collection and compiling (by signature, not by trace) |
| Four equal threads, 90% kernel time | 1,826 s | 21% | libuv's pool: file calls made with `fs.promises` |
| Everything else | 393 s | 5% | one kernel-heavy thread now idle (191 s, not identified), team worker (112 s) |

All 8,669 s are on threads that still exist, so nothing hides in threads that ended. EVIDENCE listed "four threads of about 455 s"; there are eight, in two groups, and together they are 42% of the process. The phone server has the same shape: three script threads 60%, helper pool 16%, file-call pool 24% of 20,872 s.

| Cause | Where | Arithmetic | Share |
|---|---|---|---|
| "Did it change?" asked of every Claude transcript written in the last 48 h, on every delegation pass | `SRC\main\providers\delegations-worker.js:156`, called per row at `:264`. A pass starts on every history refresh (`SRC\main\sidebar-bridge.js:588`) and every pane going idle (`SRC\main\index.js:3418`) | 9,390 files. One pass measured alone (`stat-pass.cjs`): 0.74 to 1.04 s, 0.56 to 0.64 s of it kernel, to find 8 changed files. 5 passes in 55 s on the desktop, 4 on the phone server (`saves-watch.cjs`). "Other" file operations: 53,719 and 46,059 in 40.9 s | In my 40.9 s: file-call pool 1.69 s plus delegation worker 1.25 s = 36% of the desktop's 8.19 s; 48% of the phone server's 5.83 s |
| Every row's list line rebuilt on every refresh, changed or not | `SRC\main\providers\history-index.js:772-808` (`emitRows`), compared in `:827-841` | Real code, nothing changed (`emit-cost.cjs`): 0.51 to 0.64 s and 120 to 150 MB of garbage a pass at 41,431 rows; about 5 passes a minute | Index worker: 14% (desktop), 21% (phone). Also the main feed of the helper pool |
| Garbage from the line rebuild, from stringifying whole caches, and from copying rows between threads | `history-index.js:554` (68 MB every 2 min), `provider-history.js:260` (21 MB), `delegations-worker.js:218` (6.4 MB a pass), `delegations.js:440-443` (about 22,000 rows to the worker each refresh), `delegations-worker.js:330` (every parent back each pass) | 0.6 GB of garbage a minute from the line rebuild alone | Helper pool: 11% and 13% in my window, 21% and 16% since start. That it is all garbage collection is a hypothesis; test in section 6 |
| Main thread, from the lead's 40 s profile (4.19 s busy) | team chart 1.25 s (`SRC\main\providers\team.js:568`, `:593`, `:86-126`); rail refresh and publish 0.64 s (`sidebar-bridge.js:547-597`, `:469-509`); titler 0.40 s (`titles.js:326`); orchestration joins 0.44 s (`index.js:1665`); rows to the delegation worker 0.26 s | read with `prof-sum.cjs`; the profile's own line numbers are the installed build's | 71% of main's busy time named |

- **Explained:** every thread is identified. By cause I can name about 85% of my own 40.9 s windows.
- **Not explained:** the main thread used 7 to 10% of a core at night but 15.4% on average since start. The other half happened in hours I did not see (start-up, opening windows, daytime).
- **The lead's 54% sample:** only the script threads (8.6 of 21.6 s) are measured; the rest follows the same two pools by inference.

### Megabytes written a minute

| File | Where | Arithmetic |
|---|---|---|
| `background-fold.json`, 6.38 MB, whole, after every pass that saw a change, by both programs | `delegations-worker.js:210-232`; shared path at `SRC\server\compose.js:252` | 9 saves in 55 s = 63 MB a minute tonight (EVIDENCE saw 3.4 a minute = 20 MB) |
| `index.json`, 68.2 MB, every 2 minutes, desktop | `history-index.js:551-563`, `:689-705` | 34 MB a minute |
| `provider-row-facts.json`, 21 MB, every 2 minutes, by both programs | `provider-history.js:251-285`; `compose.js:251` | up to 21 MB a minute |
| `session-descriptions.json`, 1.03 MB, per description | `titles.js:490-501` | 2 saves in 55 s |

- The phone server wrote 32.2 MB in 111 operations in my window: five fold saves and nothing else.
- The "169 MB a minute" was a 40 s window that held one index save, one facts save and three or four fold saves (65 + 20 + about 24 = 109 of 113 MB), scaled to a minute.
- Since start the desktop averaged 69 MB a minute and the phone server 24. The three files explain 95% or more. Both programs together write about 130 GB a day.

### Megabytes read a minute

At night the desktop read 25.9 MB in 40.9 s:
- up to 8.1 MB from the daemon's pipe (that is all the daemon wrote);
- about 4 MB by the index pass. Each transcript that grew costs 328 KB plus its new bytes per pass (`parse-cost.cjs`): `history-index.js:120` reads a 256 KB block for the head, `:219` reads 64 KB for the tail;
- the new bytes read again by the fold, by each open window and by the team worker.

The lead's 152 MB a minute window also held the titler's read of the whole 68 MB index (`titles.js:326`, on the main thread). It repeats after every index save, because the save changes the stamp at `:321`.

**Not explained:** the averages since start, 282 MB a minute (desktop) and 97 (phone server), are 7 and 17 times my night samples. Start-up and daytime were not observed.

## 3. Findings, worst first

**F1. The list of all sessions is held, rebuilt and saved whole.**
- What happens: `history-index.js` keeps every entry (41,434; 93% are headless runs that never appear in the rail), rebuilds every line each pass and saves all of it. The main thread holds every row again and walks all of them in `sidebar-bridge.js:480`, `:483`, `:553`, `:837`, `team.js:86`, `index.js:1665`, `delegations.js:428`.
- Measured now: section 2.
- At 165,748 rows (`emit-cost.cjs`): 2.8 to 3.1 s and 590 MB of garbage per unchanged pass; 1.25 s to stringify 273 M characters.
- Near 326,000 sessions: V8's longest string is 537 M characters, so the save, and the titler's read, fail for good (measured limit, computed size).
- Memory: the list takes 795 MB at 41,424 rows (EVIDENCE), so roughly 3.2 GB at 166,000. That Electron's main process and its workers share about 4 GB is my assumption.
- At a million nothing here works.
- Change: section 4, steps 5 to 7. Risk: the largest in this report, which is why it comes after the repairs and behind a switch.

**F2. The delegation pass ignores what the watcher already knows.**
- The index and the Codex scan were changed on 2026-11-01 to re-check only named files; this third reader was not. Measured: section 2.
- It also saves 6.4 MB after each pass, where its two siblings wait 2 minutes, and sends every parent back each time.
- Cost grows with sessions per 48 hours.
- Change: step 1. Risk: a missed change leaves a background task looking stale, so a named-file pass must fall back to the full one on a nameless event and on a slow clock.

**F3. The phone server does everything a second time, all day.**
- 20,872 s of processor, 187 GB read, 46 GB written and 2 GB held in 32 hours with no phone.
- It also writes two of the three caches from its own memory over the desktop's (`compose.js:251-252`; the comment at `provider-history.js:181` still says it does not).
- Change: step 4, then step 6. Risk: the 2026-12-19 failure was a sleep that tore the rail down; the repair must keep the rail.

**F4. Three places break the 2026-12-06 rule on the main thread.**
- The titler reads and parses the whole index synchronously every 2 minutes (`titles.js:122`, `:326`; 0.3 s warm, 16 s once in EVIDENCE).
- It writes a small file synchronously on every pass (`:317`); that file changed 15 times in 55 s (the describer writes it too, `:518`).
- The describer saves 1 MB with `writeFileSync` and `renameSync` (`:490-501`); the team chart does the same (`team.js:306-311`). A synchronous rename on the main thread is exactly what froze Harbor for 16 s.
- The titler's skip (2026-11-06) is cancelled by the index's 2-minute save (same day): each save changes the stamp.
- Change: step 2. Risk: low.

**F5. The team chart is recomputed on every rail update, open or not.**
- `team.js:667` schedules it for each update; each run walks all 54,000 rows and builds a map of them (`:95`).
- Measured: 1.25 s of main's 4.19 s. Four times that at 170,000.
- Change: step 3. Risk: low. The describer reads the chart's members, so decide whether descriptions should be written while nobody looks (each is a CLI call).

**F6. A lost index is all or nothing.**
- With no usable `index.json`, every transcript is read whole for its names (`native-session-titles.cjs:50-51` starts at 0 without a saved offset), in one synchronous loop (`history-index.js:686-688`), before the first answer; the start waits for it.
- Measured rate on 40 files: 200 MB a second, so 180 GB is at least 15 minutes.
- The fold, the facts and the Files index have the same shape (136 s, 98 s and "tens of gigabytes" in their own comments).
- Change: step 5 rebuilds newest first with the rail in use.

**F7. The side panel's file list for one session runs the Files index for all.**
- `SRC\main\panel.js:106-107` calls `artifacts.list()`. When asked, and at most once a minute, that lists every project folder and stats every transcript (`SRC\main\providers\artifacts.js:517-533`, `:548-550`).
- 41,435 stats at about 85 microseconds is 3.5 s of processor (arithmetic from `stat-pass.cjs`, not run); four times that at 170,000.
- It is the fourth reader that ignores the watcher's names.
- Change: with step 1, give it the same names; the panel asks for one session's mentions.

**F8. Opening a window costs more on this branch.** 1.2 to 4.6 s on the main thread against 0.7 to 3.1 s today (EVIDENCE), sixteen times at start. The builder has it; the branch should not land without it.

**F9. Harbor's own documents.** All by reading the code; how often (a) to (c) happen is not measured.
- (a) `SRC\shared\panel-store.cjs:39-44` answers any read error with "no items", and `change` at `:66-73` then saves the new item alone. A file that could not be read for a moment is replaced. The data rules name this exact fault.
- (b) `SRC\main\send-later.js:11-17` renames once with no retry. A refused rename on the timer path sets `fault`, and `arm` (`:37-39`) then never fires again until restart: messages stay on disk but are not sent.
- (c) No own document is flushed before its rename (only `SRC\shared\lane\store.cjs:13` does), so a power cut can leave an empty file. Notes and tasks have a backup; the panel, names, pins and waiting messages do not.
- (d) Beside `~\.harbor\notes.json` (56 notes) stand two temporary files written 0.3 s apart by two programs at 07:04:02Z today, holding 60 and 59 notes. The lock added on 2026-12-25 addresses the cause. Whether those notes were meant to go is for the owner to check before anything deletes the files.

**F10. Smaller.**
- The fold decodes and parses Claude Code's stored request copies (`delegations-worker.js:76-80` has no skip; they are 14 to 36% of transcript bytes by `claude-request-records.js`). Cost is a hypothesis.
- `sidebar-bridge.js:837-843` copies every row per sub-session request, every 30 s while that view is open.
- `session-changes.js:29` may read 2 GB per refresh on "Whole session" (hypothesis).
- Never removed: `~\.cache\harbor\context\` (7,036 files back to August), a 27 MB index temp from 2026-11-21, 30 title temps, 545 files in `unrecognized-dialogs\`.

## 4. The design, in build order

Data brief in one line: one row per transcript (41,000 Claude and 12,900 others now; 170,000 to 700,000 in six months; a million later), changed one row at a time (tens of rows a minute), read by id, by "newest typed", by "written in the last 6 or 48 hours, 14 or 30 days", and by words in title or first message. That is a keyed, indexed table, not a document.

1. **Delegation pass by name.**
   - Pass it the watcher's names (already collected in `SRC\main\providers\history.js:108-114`) and the live ids; stat only those. Full pass on the first run, on a nameless event and every few minutes.
   - Save on the 2-minute trailing clock; return only parents that changed.
   - Gain: about 30% of the desktop's night processor time, about 40% of the phone server's, and about 55 MB a minute of writes.
   - Proof: `threads.ps1` over equal windows, and a two-sided test that a named pass equals a full pass.
2. **No synchronous file work on main.**
   - The titler takes its candidates from rows already in memory and writes its config file once; describer and team saves go through `fs.promises`, one in flight.
   - Gain: a 0.3 s stall every 2 minutes and 34 MB a minute of reads.
3. **Team chart only when watched or when its members change**, with recent sub-sessions kept from the changed rows. Gain: about 30% of main's busy time.
4. **Phone server rests when no phone is connected.**
   - It keeps its memory, its watchers and the names they report, runs no passes, answers the first request from its last list and catches up by name.
   - Gain: nearly all of its 18% and 24 MB a minute. Memory stays.
5. **The catalog.** One SQLite file in WAL mode, `catalog-v1.db` in the cache folder, opened only inside the index worker (the interface is synchronous, so never on a main thread). A changed transcript updates one row; main asks for rows changed since its cursor.
   - Measured (`catalog-bench.cjs`, Node 24.19's built-in SQLite 3.53.3):

     | What | 41,434 rows | 170,000 rows |
     |---|---|---|
     | File size (2.07 KB a row) | 86 MB | 354 MB |
     | One row updated | 0.06 ms, 16 KB written | the same |
     | A pass of 30 rows | 0.6 ms, 121 KB | 0.5 ms, 117 KB |
     | Newest typed sessions, one session by id, sub-session page | 0.1 to 3 ms | 0.1 to 3 ms |
     | Sessions written in the last 48 h | 57 ms | 64 ms |
     | Words across typed sessions | 44 ms | 58 ms |
     | Words across every session | not a clean run | 0.7 s |

   - At a million: about 2 GB, or 1 GB with headless prompts cut to 300 characters (extrapolated, not run).
   - One run was up to ten times slower just after the file was created, as EVIDENCE saw with `index.json`.
   - Moving in: load the rows from `index.json` (1.5 s); no transcript is re-read.
   - Moving back: a switch returns to the old path for one release. `index.json` is left in place, and an old version re-parses only what changed since.
   - Versions: the number is in the file name and a file is never changed in place, so an old and a new program each keep their own.
   - Damaged: set aside and rebuilt newest first while the rail works; if that fails, the same code on an in-memory database.
   - If wrong: sessions go missing from a list, so a reconcile count (rows equal transcript files) runs daily and on request.
6. **Facts, fold and file mentions move into the same file, with one writer by a lease** (`SRC\shared\os-lock.cjs`). The program that holds it indexes; the other reads and takes over if the holder goes. The phone server then never indexes while the desktop runs.
7. **Main holds a window**: live, pinned, typed sessions of a set period, and the recent machine-made ones the chart and delegations need. Older ones come by query.

**Considered and not chosen**
- Sharded JSON with a journal: no lookup by id or by words without loading everything, and a seventh repair of the same structure (working rule A).
- A native database module: per-platform builds inside Electron.
- A third process, or the daemon, as indexer: another lifecycle, and a stall there would touch the terminals.
- The phone server asking the desktop: version coupling, and the desktop may be closed.

**Where I would stop**
- After step 4 if the owner wants no new structure, knowing the wall stays.
- After step 7 otherwise.
- No full-text index until the 0.7 s search is felt. No change to how the daemon is polled (1.6% of a core).

**Attacking it**
1. I did not run SQLite inside Electron. The names are in the 37.10.3 binary and Node marks the module experimental. If it is absent, step 5 needs a native module and its cost changes.
2. Steps 1 to 4 plus slimmer rows might carry the present design to 170,000. I still would not stop there: the save limit and the memory are within the six-month range at the recent pace, and a rushed rebuild is the riskier one.
3. A lease can strand readers behind a stuck writer; it needs a heartbeat and a takeover test.
4. A start still has to stat every transcript once to see what changed while Harbor was closed: about a minute of background file calls at a million.
5. Step 7 moves "all rows on main" to "all typed rows on main", which is today's size again in three to four years.

## 5. What must not change

- **Reading only what was appended, with identity and head checks**: the pending-question scan, the name scan from an offset, the home map (2026-10-06, 11-06). A catalog must store those offsets, not replace the checks.
- **Changed rows only across threads**, with a cursor and a full answer for any other cursor (11-06). Step 5 keeps that contract.
- **One writer for a cache, and not on every pass** (11-06). SQLite would let both programs write safely; that would bring the double work back.
- **File work on a main thread through `fs.promises`, one in flight** (12-06, 12-19). A database call on main, however fast, waits on the same NTFS locks.
- **The refresh floor and the debounce with a ceiling** (08-30, 10-21), until a pass no longer grows with the corpus.
- **Daemon and polls**: one `list` poll per daemon per process, shared screen reads inside a menu poll, poll dependencies as ids, the keeper's 2,000 lines.
- **The phone rail answers at once**: no sleep that tears it down (12-19).
- **Isolation**: every new file follows the cache folder and the harness relocations; tests never reach the real store.
- **Transcripts are never written.** Notes, tasks, boards, names and pins stay small locked files: at 225 KB, saved on a person's action, they fit the rule for small documents.

## 6. Least sure, and the test

1. **Where the read bytes go by day and at start** (half of 86 GB is unexplained). Test: one working day with reads counted per path class.
2. **SQLite inside Electron's main-process worker on all three systems.** Test: one `require('node:sqlite')` and a WAL open in a worker under the offscreen harness, per system.
3. **The memory wall** (795 MB scaled linearly; 4 GB shared between main and workers is my assumption). Test: `rail-heap.cjs` on a four-times index under Electron as Node, and `heap_size_limit` read in main and in a worker.
4. **That the helper pool is garbage collection.** Test: a sampling heap profile as `performance.md` describes, before and after step 1.
5. **How often a delegation pass comes from a refresh and how often from a pane going idle.** Test: count both for an hour.
6. **Why a file just written is slow to read back** (16 s for the index; my 4 to 10 s scans). Test: a kernel trace of one such read.
