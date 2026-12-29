# The session catalog (part B, the engine of Harbor 3)

Written 2026-12-26 on top of part A (`backend`, `bef67f24`). It replaces "batch 2" of `DESIGN.md` and works out the nine rules in `DECISION.md`, section B. Nothing here is built yet: this is the version both reviewers attack first.

## What is wrong today

Every program holds every session, and saves them as one text. The numbers, live store, 2026-12-26:

- 54,357 sessions: 3,539 a person typed, 50,818 made by machines (headless runs, helpers, approval reviews). Typed ones grow by 6 to 49 a day, machine-made ones by 160 to 6,900.
- The rail shows typed sessions, and machine-made ones only while they live. Yet main holds all 54,357 rows, copies, sorts and looks through them. The 50,818 are in memory so that a few guards can ask about one id, and so that Orch can list a page.
- `index.json` is 68 MB in one string. A string ends at 536,870,888 characters, about 327,000 sessions. At the pace of the last three days that is 6 to 11 weeks away, at December's 7 to 13 months.
- The desktop and the phone server each do all of it: two lists in memory, two scans, two watchers.
- The window opens only when the first scan of everything is done.

## The data brief

| Question | Asked by | How often | Rows it needs | May be old by |
|---|---|---|---|---|
| All typed sessions, newest first | rail, Ctrl+K, phone | every change, about 3 to 5 a minute | 3,539 (10,000 more a year) | 15 s |
| Machine-made ones of the last 48 hours | background scan, team chart | the same | 9,696 today, 600 to 14,000 | 15 s |
| One session by id | every guard before a send, opening a window, a link, a preview | a few a second at most | 1 | not at all, when it guards |
| The helpers of these sessions | background scan, Orch | per scan | 0 to 60 per session | 15 s |
| A page of machine-made ones, with or without words | Orch, phone | when a person looks | 100 | 15 s |
| What a file held when it was last read | the reader itself | per changed file, all once per start | 1; all once | not at all |
| Which sessions want a name | titler | once a minute | ids only | a minute |

Writes: 1 to 5 changed transcripts per pass, up to 60 when many agents work; one row and its prompts each. Size: 1.06 KB a session, 58 MB today, about 1 GB at a million. Six months: 170,000 to 900,000 sessions. Three years: more than a million if nobody deletes.

Tenancy: one person, one machine. Kept for as long as the transcript is there. Recovery: everything in it can be read again from the transcripts (180 GB, at least 15 minutes), so a daily copy, and at worst a day is read again.

**Store.** SQLite, one file on the local disk: one person, one host, two programs, one writer (rule M8, checklist L25). It is part of the Node both programs already run (Electron 37: 3.50.4; the phone server's Node 24: 3.53), so there is nothing to install. Look again if a second machine ever has to share it.

## The shape

One file, `catalog-1.db`, in Harbor's cache folder, WAL, `synchronous=NORMAL`, foreign keys on, busy wait 5 s, 64 MB of page memory for the writer. `STRICT` tables:

- **`transcript`**, one row per transcript FILE, of every provider: `id`, `provider`, `path` (unique), `session_id`, `size`, `mtime_ms`, `ino`, `reader` (the version of the code that read it), `current` (the newest file of its session), `machine` (machine-made by the file's own evidence), `last_ms`, `start`, `cwd`, `title`, `entrypoint`, `parent_id`, `facts` (what only one provider has: places to read on from, lineage, native titles; JSON).
- **`prompt`**, the long texts, one row per transcript: first prompt, latest three. Apart, because they are most of the bytes and few questions want them.
- **`change`**: revision, session id. Written in the same transaction as the row, for a removal too. Kept for the last 20,000 revisions; `meta` holds the lowest one kept.
- **`meta`**: format, a random name for this database, the revision, when everything was last looked at, and the writer: its random token, process id, address.

Indexes, each for a question above: `(session_id, mtime_ms)`; typed by `last_ms`; machine-made by `last_ms`; `parent_id`.

**Not in it, because nothing can make it again:** generated titles and descriptions, custom names, pins, helper links, provider links, scheduled messages, notes, tasks, boards. They stay the small files they are. Not in it either: the background scan's list (it is bounded by 48 hours) and any conversation text.

## Who does what

**The catalog thread.** Each program has one worker thread that owns its connection. It holds no list. For each pass it takes the names the watcher reported, asks the database what it knew of those files, reads what was added, and writes the changed rows, the prompts, `current`, the changes and the revision in ONE short transaction. The provider stores (Codex, Cursor, Gemini) are read by the same thread instead of on the main thread.

**One writer, by the database's own word.** The writer's token is in `meta`. Every write transaction first checks that the token is still its own; if not, it rolls back and the program becomes a reader. Taking over is one conditional update: "make me the writer if the writer is still the one I saw". Two programs that try at once cannot both succeed, on any system, and one that wakes up after ten minutes asleep cannot write. No file lock and no lock of the operating system decides anything.

**The other program reads.** It opens the same file read-only and connects to the writer's address (a named pipe; a socket file on macOS and Linux). Over it the writer says "revision N", and the reader fetches the rows named in `change` since its own revision, or the whole window if it fell behind the lowest one kept or the database's name changed. The reader watches nothing and scans nothing: that work is done once. It may ask "look now", for a phone that connects or a guard.
- The connection ends: the writer is gone. The reader takes over at once, arms the watches, looks at everything once.
- The connection stands and "look now" gets no answer in 10 s: the writer hangs or sleeps. The reader takes over the same way; the old writer finds its token gone.
- A write transaction that a sleeping writer left open blocks everybody. After 30 s the reader says so in the log and goes on answering from what is there, and tries again.

**Main holds a window, not the history.** All typed sessions; machine-made ones of the last 48 hours; the helpers of both that are not older than their parent's last day; and any id somebody holds: live, asleep, open in a window, pinned, named, waiting for a message. About 13,000 rows today, and it stops growing with the past. The thread sends only what changed.

**Everything else is asked.**
- A guard asks by id and waits: `sessionFacts(id)`, from the window if it is there, else from the database, else by the file's name on the disk. Known and machine-made: refused, as today. Not known anywhere: a new session, allowed, as today. **No answer: refused**, with "Harbor could not check this session. Try again." It is never typed into because a lookup failed.
- Orch's list is a page from the thread. Words are matched by the same JavaScript as today, 2,000 rows at a time, and a newer question ends the older one, so no lookup waits behind a search.
- What only main knows (pins, links, names, who lives) is told to the thread when it changes, so that one piece of code decides who is machine-made: `shared/sub-sessions`, unchanged.

**Start.** The window opens from the database (about 70 ms for both lists), and the look at everything runs behind it, newest first, in slices of 30 ms so that a lookup never waits. Until it is done the thread says "not complete", the titler waits, and a guard that finds nothing looks for the file by name.

## What happens when

| Event | Then |
|---|---|
| Harbor is killed, power is lost | The last commits may be missing. The files' sizes say so, and they are read on from their old places. |
| A transcript will not answer | Its row stays; asked again after 5 s, later each time (part A). |
| A folder will not list | Its rows stay. A row is removed only when its file is known to be gone. |
| The disk is full | The transaction is rolled back, the places stay old, the window keeps what it has, one line in the log and the tray. Next pass tries again. No transcript can grow then either. |
| The file is held (virus scan, backup) | 5 s wait, then the next pass. |
| "Malformed", "not a database" | All handles closed, the other program told to let go, the file set aside with a date, the daily copy taken, then a look at everything. No copy: `index.json`, if it is there; else read newest first while the window already works. |
| It cannot be opened at all (a network folder, no rights) | The same code on a database in memory, private to this program. Slower start, nothing else different. There is no second way to keep the list. |
| A newer format | A new file name, filled from the older file. An older Harbor never opens a newer file. |
| The older Harbor is put back | It finds its own files as they were on the day of the change and reads what was added since. |

A copy a day with `VACUUM INTO` (0.5 s for 56 MB), written beside and put in place whole. Over 1 GB once a week.

## Moving in

First start: rows from `index.json` and `provider-row-facts.json`, in one transaction of its own, indexes made after the fill. No transcript is read again. Then the ordinary look at everything. The old files stay untouched for one release and are deleted in the next.

## Built in steps, each one whole

1. **The store**: `catalog.js` (open, tables, one transaction per pass, writer's token, changes, copy, repair, moving in) with its tests at 54,000 and a million rows. Nothing uses it.
2. **Claude's transcripts on it**: the index thread keeps no list; main gets the window; start from the database.
3. **The provider stores in the same thread.**
4. **The guards, Orch, the team chart, the orchestration page and the titler ask by id or page.** From here main no longer needs all rows.
5. **The phone server reads what the desktop wrote**, with the takeover both ways.
6. The old saved lists and their code go.

After each step the old and the new build answer side by side on the live store, read only: the lists, 500 sessions by id, every guard for 500 ids, ten searches. A step with one unexplained difference is not finished.

## What must be true before it is used

- The window is there within 300 ms of the thread's start at today's size, within a second at a million sessions.
- One changed session: under 5 ms and 64 KB. One id: under 5 ms, never behind a slice longer than 30 ms.
- Both programs together: at most 60% of part A's processor time. Main holds no more rows after a year than after a week of the same work.
- Killed in the middle of a commit 200 times, asleep for ten minutes with and without an open transaction, two programs started together 200 times, a full disk, a damaged file, an old and a new version side by side: no lost row, no late write, no send into a machine-made session.
- macOS and Linux run the same tests in CI.

**Stop rule.** If step 2 is not faster to start and not lighter than part A on the live store, the catalog is not built further, and version 3 is discussed again.

## Where the lead is least sure

1. Is a writer's token plus a pipe enough, or is there an order of events in which nobody writes, or two do?
2. Does anything in main, the renderer or the phone server need a machine-made row older than 48 hours without knowing its id?
3. The reader watches nothing. Which of its answers get older than today, and does anyone notice?
4. Should steps 3 and 5 wait for a later version?
5. Codex logs are linked to their parents by evidence that can be days apart. Is "the helpers of the window" enough for that?
