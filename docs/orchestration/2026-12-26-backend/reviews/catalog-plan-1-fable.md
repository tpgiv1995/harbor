**Review of the catalog plan (reviewer fable, against `bef67f24`, plan `4cd0dab2`)**

The plan breaks in eight places I can show or walk through; the worst is that steps 2 and 4 cannot land separately, because the guards stop refusing old machine-made sessions in between.

Code paths are under `C:\dev\.orch\harbor\slot-1\app\src\` unless they start with a drive letter. Scripts are in `C:\dev\.orch\harbor\scratch\backend-fable\` (`c1-shapes.cjs` to `c6-files.cjs`). Counts are from the live store today, read only: 54,376 sessions, 3,574 typed, 50,802 machine-made, 41,158 of those older than 48 hours.

## 1. What breaks it, most harmful first

**1.1 Between step 2 and step 4 the guards allow sends into old machine-made sessions.**
- **What happens:** every guard reads main's own list, and a missing row means "not read-only".
- **Order:** step 2 lands and main holds the window. Someone resumes or sends to a headless run from last week. `isDelegated` finds no row and returns false, so the message is typed.
- **Where:** `shared\sub-sessions.cjs:33` (`if (!row) return false`); `main\sidebar-bridge.js:899-905`; guards at `main\index.js:1155, 1231, 1327, 1370, 1388, 3429` and `server\compose.js:526, 531, 582, 608`.
- **Proof:** `c4-starved.cjs` line 3: with the row `true`, without it `false`.
- **Also:** the stop rule is judged at step 2, which is exactly the state with the guards open.
- **Change:** reorder. First the thread answers by id and by page while main still holds everything, one reader at a time, each compared. Then main shrinks to the window in one switch, and the stop rule is measured there.

**1.2 Guards by pane are synchronous and are not in the plan.**
- **What happens:** `isDelegatedPane` answers from main's list at once. At start the window opens before the look is done, and sessiond keeps worker panes alive while Harbor is closed.
- **Order:** workers run overnight with Harbor closed. Harbor starts and the window opens from the database. A worker's row is not there yet (written since the last commit, or older than 48 hours and not yet asked for). Typing in that pane's terminal view passes.
- **Where:** `main\index.js:1415, 1422, 1428, 1435, 1502, 1612`; `server\compose.js:439, 546, 550, 576`; `main\control-intent.js:393`. Today both programs wait for the first full scan, so this state does not exist.
- **Change:** a pane whose session id is known but whose facts have not arrived is read-only. Main hands the thread its held ids (live, asleep, open, pinned, waiting) before it asks for the first window.

**1.3 Taking over after 10 seconds without an answer will fire on a healthy writer.**
- **What happens:** the thread is synchronous, so one long statement or one slow file call makes it silent.
- **Measured:** the daily copy on the answering connection took 1,636 ms for 254 MB, which is 6.4 s at 1,000 MB (the plan's own figure gives 9 s). On a second connection in its own thread, 69,600 lookups ran meanwhile, worst 5.4 ms (`c5-copy.cjs`). One plain read of the 21 MB provider file took 7.0 s in `c1-shapes.cjs` and 0.18 s on the next run.
- **Precedent:** the project's memory notes record a 5 s health budget stopping a slow but healthy daemon twice (2026-10-14), and lags of 1 to 15 s dozens of times an hour, 40 s at most (2026-10-20).
- **Order:** the writer stalls 11 s. The reader takes over, arms watches and looks at everything. The old writer wakes, loses its token and becomes the reader. The new writer stalls and it flips back.
- **Change:** take over only when the connection ends. If a time limit stays, make it at least 60 s and let main answer the pipe and say what the thread is doing. Run the copy, index builds and checks on a second connection. Listen on the address before writing it into `meta`.

**1.4 The command line is a third program, and today it scans and saves.**
- **What happens:** `claude-sessions` builds its own index in process, and an unsaved pass is written at once.
- **Where:** `C:\dev\.orch\harbor\slot-1\bin\harbor-bin.cjs:1117-1129, 1239, 1287`; `main\providers\history-index.js:738-741` (save), `:1103-1110` (`meta`). Every GUI resume goes through `meta`.
- **Order:** after step 2 its `index.json` is frozen, so every picker call reads everything added since. After step 6 it has no list at all.
- **Not run here:** it starts with `node` from PATH. By Node's changelog `node:sqlite` needs a flag below 22.13, and `app\package.json` allows 22.12.
- **Change:** name it as a reader that opens read-only, never creates, moves in or takes over, and says how old its list is when no Harbor runs. Raise the floor to 22.13.

**1.5 Two long-lived programs with different reading code can read everything again, in turns.**
- **What happens (plan text, no code yet):** the `reader` column marks which code read a file. The phone server keeps running old code after the desktop restarts on new code.
- **Order:** each takeover treats the other's rows as stale and reads 180 GB again.
- **Change:** a row is read again only when its `reader` is older than mine. A program whose reading code is older than the newest in `meta` never becomes the writer.

**1.6 The link by folder and time saves a wrong parent at the 48-hour edge.**
- **What happens:** `linkDispatches` gives each Codex run to the earliest unclaimed start within 30 s in the same folder, and the bridge saves any changed link.
- **Order:** two parents start a run in one folder 10 s apart. The first run's log passes 48 hours and leaves the window while the second is still in it and the first parent is still active. The first parent's task then claims the second run.
- **Where:** `main\providers\delegations.js:205, 243-251`; `main\sidebar-bridge.js:320-327`.
- **Proof:** `c4-starved.cjs` line 2: all rows give `{"r1":"parentA","r2":"parentB"}`, the window gives `{"r2":"parentA"}`.
- **On the live store:** 8,714 exec roots; 717 neighbour pairs started 1 to 30 s apart in one folder; 9 of them with different saved parents; last writes up to 9.9 h apart.
- **Change:** the background scan takes its Codex rows (id, folder, lineage, start, last write) straight from the database, at any age, not from main's window.

**1.7 Three stored facts are not "the file's own evidence".**
- `current` as "the newest file" is not today's Codex rule: a dated copy beats an archived one, and `.jsonl` beats `.jsonl.zst` (`main\providers\provider-history.js:753-757`).
- Gemini's headless mark and folder come from other files and the clock on every listing (`:711-730`, 20 s grace).
- The plan a session belongs to comes from each home's `history.jsonl` (`main\providers\history-index.js:950-978`) and has no place in the plan at all.
- **Change:** do not store these; work them out when a row is handed out. Add a test that removes the current file of a session that has two.

**1.8 The lookup "by the file's name" costs half a second and can become permanent.**
- **Measured in round 3:** one miss walks 14,862 folders in 464 to 555 ms.
- **Order:** the first message to every new session misses the window and the database, so it pays the walk inside the one thread. That breaks "one id under 5 ms".
- **Suspicion:** if "complete" means every file was read, one log that never answers keeps the titler waiting for good.
- **Change:** an unknown id is allowed only when a live pane holds it. Stat the one path its folder gives; never walk. "Complete" means every file was asked once. Answers for one id come back in the order asked.

## 2. Readers of the rows

Readers that need rows the window will not hold and do not have the id:

| Reader | Where | What it needs | What a person sees | Change |
|---|---|---|---|---|
| Orchestration join by title or lane | `main\index.js:1659-1680`, `main\providers\delegate.js:459-481` | Batch workers back to the oldest unfinished dispatch. All 984 batch workers are older than 48 h; 78 finished batches have no exact id; 4 unfinished ones were sent out over 48 h ago | "no signal" instead of "quiet", no session to open (`c4-starved.cjs` line 1) | A query by title prefix and by folder since the floor |
| Background scan | `main\providers\delegations.js:428-442` | Codex rows of any age (11,792 machine-made Codex rows older than 48 h) | 1.6; a long-running parent's older helpers turn into plain commands | As in 1.6 |
| Files, Codex part | `main\providers\artifacts.js:41, 463, 496-502` | Every Codex log of the last 14 days | By the code, files from Codex runs 2 to 14 days old leave the view. The saved Files index here holds no Codex entry, so I could not count it | A query by provider and write time |
| Cursor folders | `main\sidebar-bridge.js:560-566`, `main\providers\provider-history.js:748-751, 779` | Every folder any Claude session ran in: 14,833; the window knows 1,682 | 97 of 556 Cursor transcripts lose their folder and project | Distinct folders from the database |
| Project icons | `main\providers\icon-gen.js:146, 213-218` | `index.json` whole | No new icons after step 2, none at all after step 6 | A count per folder from the database |
| Orch's default list | `shared\sub-sessions.cjs:56-61` | 7 days, not 48 h (5,354 rows in between), plus a total, parent titles, live and asleep | `c4-starved.cjs` line 4: 5 rows against 2 | The page needs main's live, asleep, pins, links and both kinds of titles |
| Command line picker | 1.4 | All rows | 1.4 | 1.4 |

Readers that have the id but answer synchronously or are not in step 4's list:
- **Pane guards:** 1.2.
- **Opening an Orch session:** `getSession` returns null and the click does nothing (`renderer\index.jsx:1757-1758`).
- **Files labels:** up to 1,000 ids a request (`main\providers\artifacts.js:735-737`). 6,230 sessions in the saved Files index would be outside the window.
- **Exact batch ids:** 193 `last_session_id` values in 25 queues, of any age.
- **Team chart ancestors:** `main\providers\team.js:86-102`. Today 0 of 179 chains reach a row outside the window.
- **Codex pane titles:** looked up by a 29-character id prefix (`main\providers\provider-session-link.js:345`).

## 3. The five questions

1. **Token plus pipe.** I found no order in which two write, provided every writing statement goes through the check (creating tables, moving in, checkpoints included). The orders in which nobody writes, or a third does, are 1.3, 1.4 and 1.5. One more: a writer that answers but whose watcher is dead looks healthy to the reader.
2. **Yes.** Seven readers, in the table above.
3. **What gets older on the reader:**
   - Generated titles and the plan of a session. Today both are checked every pass in each program; the plan gives the reader no pass.
   - Anything the writer's watcher misses. Today the second program finds it on its own.
   - Files held open: the plan never says who asks them. Today the background pass does, and after the window it is given fewer Codex rows.
   - Nobody notices, unless the reader compares the sizes of the transcripts it tails with the catalog and asks for that file by name.
4. **Step 3 should not wait:** step 4 over two sources would be built twice. **Step 5 should land separately.** Until then each program uses a private file, which rule B6 already requires. The double scan stays for one landing, and the token, pipe, takeover and `change` table are not built yet.
5. **No.** See 1.6, and the parent's older helpers in the table.

## 4. What is too much for the first release

- Takeover on a timer (1.3). Lost: a writer that hangs without dying shows an old list until it is restarted.
- The `change` table and its lower bound, until step 5.
- "Helpers not older than their parent's last day": 315 rows that I found no reader for. The upward chain of parents by id, plus 1.6, does the same job.
- The in-memory database for anything but "this folder cannot hold a database". Never for "busy".

## 5. Missing from the acceptance list

- Guards during the start and by pane; 500 ids that cover every kind of machine-made session, pinned ones, unknown ones, and ones on disk but not yet in the database.
- The same answers for helpers and their states, the orchestration join, Files, Cursor folders, icons and the command line's output.
- Number of takeovers while the writer lives: zero, under injected stalls of 15 s and during the copy.
- Old and new reading code taking turns: no file is read twice.
- The log file stays bounded while a reader pages a search; no read transaction spans two slices.
- The copy passes a check before it replaces yesterday's.
- The old Harbor opens within a stated time after seven days on the new one.
- The socket path length on macOS.
- A purge of half the store.

## 6. Tried and could not break

- Sessions that are machine-made only through a saved link: 0 today, so the `machine` column is a safe first cut.
- The titler: ids outside the window are skipped before the guard is asked.
- The renderer's own search and stage: they hold only typed and live rows today.
