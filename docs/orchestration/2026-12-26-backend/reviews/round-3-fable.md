# Round 3: the code of commit b2600657. Reviewer "fable"

Reviewed: commit `b2600657` only, extracted to `C:\dev\.orch\harbor\scratch\backend-fable\b2600657\`. Every proof below was run against that copy, on made-up files unless marked "real store, read only". Nothing outside my scratch folder was changed. `SRC` is `C:\dev\.orch\harbor\slot-1\app\src` at that commit. Scripts are in `C:\dev\.orch\harbor\scratch\backend-fable\`.

## Findings, by harm

### 1. Every lookup of an id the index does not hold walks all project folders

- **Where:** `SRC\main\providers\history-index.js:1083` calls `findOnDisk` (`:1062`) on every miss, in the long-lived index worker as well as in the command line.
- **Sequence:**
  1. A new Claude session is launched. Harbor mints its id (`SRC\main\actions\launch.js:276`); there is no transcript until the first prompt.
  2. Its window retries the open every 3 s (`SRC\renderer\index.jsx:819`).
  3. Each retry asks for the session's facts (`SRC\main\providers\transcript.js:3957`), which falls through to the worker (`SRC\main\sidebar-bridge.js:918`).
  4. The worker lists the projects folder and stats one name in each folder, then fails as before.
- **Seen:** each untyped new window takes about 0.5 s of the index worker every 3 s. Six of them fill it. Rail refreshes and lookups behind a send wait in the same queue.
- **Proof:**
  - `r3-find-on-disk.cjs` (real store, read only): 14,862 folders, 464, 521 and 555 ms per miss.
  - `r3-meta-miss.cjs`: 300 folders, 300 stats and 1 listing on each of three retries.
- **Repair:** do it only where the caller asks for it (an option the command line passes), never in the worker.

### 2. The installed version cannot read the background list this one saves

- **Where:** `SRC\main\providers\delegations-worker.js:224`. The format is a hash of the file itself, and the installed worker has the same test with its own list.
- **Sequence:**
  1. This version starts once. It reads the installed format as an alias, which marks the list dirty (`:226`), and saves it at once in format `a5b9e080cf4c3e10`.
  2. The update is undone, or any older copy of Harbor starts against the same cache.
  3. The older worker rejects the file and reads every transcript in the list from the first byte, inside the pass the start waits for.
- **Seen:** no window for minutes. The saved list holds 9,813 files with 37.8 GiB behind their places (`r3-fold-size.cjs`, real store, read only). At the rate the worker's own comment records (1.4 GB in 13 s) that is about 6 minutes; I did not time it.
- **Proof:** `r3-fold-format.cjs`.
  - Installed format `db4abacd852d7248` is accepted by the new worker.
  - No spelling of the new format is accepted by the installed one, so DECISION's "readable both ways" holds in one direction only.
  - Side-panel's own formats (`4d49db398de81a22`, `8bac0f20bbca180e`) are not in the new list either. That costs one full read if side-panel ever saves before this lands.
- **Repair:** a new format writes its own file name, seeded from the old file, and leaves the old file alone. Add side-panel's two hashes to the list.

### 3. One failed read of the titles file replaces every saved title

- **Where:** `SRC\main\providers\titles.js:225` (any read error becomes an empty list), then the save at `:155-165`.
- **Sequence:** the worker names one candidate, the main thread's read of `session-titles.json` fails once, the session is named, and the save writes only what this run made.
- **Seen:** every generated name is gone (990 KB on this machine). Sessions of the last 30 days are named again, 400 a run, each a paid call, with new wording. Older ones keep their first prompt for good.
- **Proof:** `r3-titles-wipe.cjs`: 500 names before, 1 after, with one injected "busy" answer.
- **Not proven:** the failed read itself. `r3-read-during-replace.cjs` gave 0 failures in 855 reads against 2,562 replaces, so the trigger would have to come from outside Harbor.
- **Same class, other side:** `history-index.js:476-478` takes a failed read for "no titles", so the worker then offers every recent session as a candidate.
- **Repair:** read it as the names file is read: not there is empty, unreadable stops the run, damaged is set aside.

### 4. The titler pays for names it should not make

- **a. Machine-made runs the rail has not listed yet.**
  - **Where:** `titles.js:221`. The rule answers "not a helper" for an id with no row (`SRC\shared\sub-sessions.cjs:33`, through `sidebar-bridge.js:877-879`).
  - **Sequence:** the worker finishes a pass that holds a new headless run. The titler's question is answered before the main thread has put that pass's rows in place (it still awaits the provider list, `sidebar-bridge.js:548-574`). The run gets a paid name.
  - **Proof:** `r3-titler.cjs`, run 4. How often this happens on the real store is not measured.
  - **Repair:** an id with no row is skipped until it has one.
- **b. The same session named twice.**
  - **Where:** `history-index.js:465`. The worker rechecks the titles file at most every 10 s, and the main thread does not check its own fresh read against the candidates.
  - **Sequence:** a run saves a name, and the next queued run asks within 10 s of the worker's last check.
  - **Seen:** a second paid call, and the name changes a few seconds after it appeared.
  - **Proof:** `r3-titler.cjs`, run 2: two calls, "renamed 1".
  - **Repair:** stat the titles file on every candidate question.

### 5. A name made inside the 10 s floor is not shown until some transcript changes

- **Where:** `history-index.js:693` returns the earlier pass unchanged and arms nothing, because no file is dirty. The 2-minute "saved" signal that used to cause one more refresh is removed (`:724-728`).
- **Sequence:** a pass runs 0 to 10 s before the titler saves a name, the titler's own refresh lands inside the floor, and the machine is otherwise quiet.
- **Seen:** the rail keeps the first prompt as the title until the person's next message. Before this change it showed within 2 minutes.
- **Proof:** `r3-title-in-floor.cjs`: 0 lines changed at the refresh, nobody told, and the name appears only at the next question.
- **Repair:** apply the titles on the in-floor answer too.

### 6. A worker that lives a few seconds is never noted while the chart is closed

- **Where:** `SRC\main\providers\team.js:320-325`. A launch record (`:688`) waits up to 10 s like any rail update, and a launch that has already ended is never a member (`SRC\shared\team-model.cjs:287-288`), so it never reaches the ended strip.
- **Sequence:** chart closed, last recompute under 10 s ago (always true on a busy machine). A worker starts and exits with code 1 after 3 s.
- **Seen:** opening the chart shows nothing about it.
- **Proof:** `r3-team-short-worker.cjs`: chart open gives 1 entry, "exited with code 1"; chart closed gives 0 entries and no saved file.
- **Repair:** launch records, panes and the process list recompute at once. Only rail updates wait.

### 7. Leaving (named lines, not run)

- **Windows ends the session:** there is no `session-end` handler in `SRC\main\index.js`, and Electron does not raise `will-quit` then. Nothing is saved, so the next start reads up to 15 minutes again. This is bounded; before it was 2 minutes for the index and seconds for the background list.
- **Restart clicked twice:** `index.js:1053` calls `app.relaunch` on each click, and the exit now waits up to 5 s. Electron's documentation says several relaunch calls start several instances.
- **Restart and reconnect paths** (`:972`, `:1053`, `:2837`): the bridge is closed while the window lives for up to 5 s more, and waiting messages are not stopped there (only at `:3666`). A message that comes due in that gap is sent by a process about to exit.

### 8. Custom names missing after one failed read at start

- **Where:** `sidebar-bridge.js:186`. An unreadable file at start becomes "no names". The watch (`:743`) only reads again when the file changes.
- **Seen:** no custom names for the whole run, until somebody renames something. Nothing is lost on disk.
- **Repair:** read again on the first refresh while the answer is "unreadable".

## Suspicions

- **Half-read file:** `delegations-worker.js:191` onward applies lines into the held entry before the place is moved. A read that fails half way would leave state ahead of its place, to be applied again and saved. Not run.
- **Close during a save:** the close message is answered "saved" when nothing is dirty (`:362`), while an earlier pass's write may still be on its way (`:363` does not chain passes). Terminating then cuts that write.
- **"Within a minute":** there is no clock behind it. A held-open writer on a machine where nothing else asks for a pass is not asked.
- **Titles save:** `titles.js:165` renames once. With a reader on the file, 398 of 2,562 replaces were refused (`r3-read-during-replace.cjs`). A refusal throws out of the run and loses up to 25 paid names. 34 leftover `.session-titles-*` files sit in the real cache folder, the last from 2026-09-09.
- **The no-file flag:** `titles.js:99` falls back only on "unknown option". I did not run the CLI with `--session-id` and `--no-session-persistence` together; any other refusal would mean no session is named.
- **Refused stat in the background pass** (`delegations-worker.js:306`): the parent is left out of that pass, so its helpers vanish for one pass. A7's rule is not applied here, nor at `provider-history.js:785`.
- **Links file:** when it cannot be read, `provider-history.js:449` reads it again for every row built (`:486`). A reader never sees links the other program wrote later.
- **Refused file in the index:** it is asked again only when some request arrives. There is no timer for it in this commit.
- **Chart subscription:** it outlives a window reload (`index.js:1843`), after which the chart counts as watched for good.
- **Outside the commit:** in the working copy at 05:17 a long retry timer for a refused file blocked the floor's own timer (`r3-stale-blocked.cjs`).

## Tried and could not break

- **Kept lines:** label and date are pure functions; only title and entrypoint change in place, and both are compared.
- **The file at rest:** by reading, every order I could construct is asked within 60 s once a pass runs.
- **Beacon shortcut on Windows:** same answer as the full read.
- **Rows sent to the worker:** every field `delegations.js` reads is in the new projection.
- **"Refused is kept" keeping a deleted session:** a file deleted while held open answers "gone" at once (`r3-delete-held.cjs`).
- **Unlistable folders on the real store:** none in 14,864 (`r3-unlisted.cjs`).
- **Arming a watch twice or after closing:** the guards hold in `history.js` and `provider-history.js`.
- **`onStale` in circles:** no self-sustaining loop in this commit.
- **`index.json` and the facts file, both directions:** version and fields unchanged; facts accept any format.
- **Resume of a young session:** the live guard stats the file itself (`C:\dev\.orch\harbor\slot-1\bin\harbor-bin.cjs:1259-1260`).
- **`batchTitled`:** same answers as the old pattern.
- **Two programs renaming at once:** the rename is read, changed and written under one lock.
