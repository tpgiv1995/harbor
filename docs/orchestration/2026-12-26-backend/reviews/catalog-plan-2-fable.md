**Second plan for the catalog (reviewer fable, plan `c772fae8`, code `bef67f24`)**

Yes, build it, with one change: before step 4 the plan needs a table of everything that changes a row while its transcript does not, and who tells main. Steps 1 to 3 can go as written.

Code paths are under `C:\dev\.orch\harbor\slot-1\app\src\`. New scripts: `C:\dev\.orch\harbor\scratch\backend-fable\d1-texts.cjs` and `d2-readonly.cjs`.

## 1. Still unanswered from the first round

**1.1 Rows change without their file changing, and main now takes only changes.** (The other reviewer's finding 12; my 1.7.)
- **What happens:** the plan works these facts out "when a row is handed out". Today every refresh works them out for every row. With a map that takes changes, a row is handed out only when its own file changes.
- **Worst case, Gemini:** a headless run ends. The pass comes 5 to 10 s later, inside the 20 s grace, so the row is handed out as typed. Nothing hands it out again, so it stays in the rail and can be written to. Where: `main\providers\provider-history.js:711-730`; `shared\sub-sessions.cjs:16`.
- **The same class:**
  - the plan a session belongs to (`main\sidebar-bridge.js:564-567`, with a 10 s memo at `main\providers\history-index.js:953`);
  - Codex names from `session_index.jsonl` (`main\providers\provider-history.js:381`);
  - Cursor's folder, which depends on other sessions' folders (`:748-751, 779`);
  - Gemini's folder and parent.
- **Change:** a table in the plan with one line per input: who notices it, which ids it touches, who tells main. A fact that depends on the clock carries the time at which it is worked out again.

**1.2 A new conversation cannot be told from one not yet looked at.** (The other reviewer's finding 1.)
- **What happens:** the plan makes a pane read-only when its id is known but its facts are not. A new Claude pane has its id long before any transcript exists (comment at `main\sidebar-bridge.js`, `noteLaunchedHome`). As written, its first message is refused and no transcript is ever written.
- **Change:** the first look gives three answers: known, file not there, not asked yet. Only "not asked yet" is read-only. The look gets a time limit, so the window never waits on a file that is held.

## 2. What the new design breaks

**2.1 Main paints its own fields onto rows, and a changed row would arrive without them.**
- **Fields:** pin (`main\sidebar-bridge.js:213`), whose helper it is (`:313, :344`), owner evidence and background (`:341-343`), helper summary (`:491`), plan (`:566`), custom name (`:583`).
- **Order:** a helper's file changes, the thread sends the row, main puts it in the map, and the helper has no parent until some later pass. Round 3's rename fault was this.
- **Change:** a change replaces the file's facts on the row that is there. It never replaces the row.

**2.2 Three places take "a new array of rows" as the signal that history changed.**
- **Where:** `main\providers\delegations.js:402, 433-439`; `main\sidebar-bridge.js:312`. The Codex title index is also built once per array (`:584`).
- **What happens:** with one map that is changed in place, the background worker is never sent new rows, and new rows are never given their saved parent.
- **Change:** a counter that the map raises on every change, and these three read it.

**2.3 A session can vanish when one of its two files goes.**
- **What happens (plan text):** which file counts is no longer stored. If the thread reports files, "gone" for the old path can arrive after the row for the new one.
- **Order:** a Codex chat is archived. The archived path is handed out, then the dated path is reported gone, and main drops the id.
- **Change:** the thread tells main about sessions, with the winning file after the pass. It never reports single files.

**2.4 The owner's token lets a wrong program empty the real file.**
- **Order:** a test or a drive script uses the real cache folder with its own transcript folder. It becomes the owner. Its look at everything finds none of the real files. The real Harbor is meanwhile on an empty temp file.
- **Change:** `meta` holds the transcript roots the file was filled from. A program with other roots takes a private file and leaves the token alone. A private file starts as a copy of the one that was lost. Temp files and set-aside files get a keep-time.

**2.5 The command line on a machine where the desktop never ran.**
- **What happens:** with no desktop file it builds its list in memory on every call, which is the whole read each time. Today it saves once.
- **Checked:** a closed or killed owner's file opens read-only from another process and reads all rows (`d2-readonly.cjs`). It writes `-shm` and `-wal` beside it, which is why a set-aside can be refused while it runs.
- **Change:** with no desktop file, read the phone server's; with neither, own a file like any program.

**2.6 The titler during the start.** The first plan made it wait until everything was looked at. This one does not say, so it can pay for a name from old text. One line in the plan.

## 3. What could be left out

**The 48-hour rule for texts.** Each Claude row carries its first prompt twice: 300 characters on the row and up to 1,200 in `meta` (`main\providers\history.js:22-33`; `main\providers\history-index.js:253`).

| On Claude rows (`d1-texts.cjs`) | Characters |
|---|---|
| Full copy, all 41,464 sessions | 42.7 M |
| First 300, all sessions | 11.6 M |
| Both texts of the 29,360 old machine-made sessions (what step 4 removes) | 39.7 M |

- Dropping only the full copy, for every row, saves more than step 4 does.
- It needs no 48-hour sweep, no "batch worker" mark and no fetching texts back after a pin.
- The readers of lists already use the 300 characters and stay unchanged; I checked the guard's rule, Orch's list and search, the candidate filter of the orchestration join, and the background scan's prompt.
- I found one reader of the full copy: the orchestration join gets it by spreading `meta` (`main\index.js:1728-1730`). It would ask by id. Callers of `getSessionMeta` that pass the object on were not all traced.
- Not measured: provider rows, and the bytes this frees in main.

**Split step 4.** "Main takes changes" is the half that removes work per refresh. The texts are a separate, later step, taken only if memory shows the need.

## 4. Build it or not

Yes: steps 1 to 3 as written, with the stop rule after step 2. Step 4 only once the table from 1.1 is in the plan, together with the rules in 2.1 to 2.3. Without them, "main takes changes" gives wrong answers on a healthy database, the Gemini case first.
