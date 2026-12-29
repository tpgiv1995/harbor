**Review of the catalog code, steps 1 to 3 (reviewer fable)**

It may be built on: I found no fault that loses rows or sends a message wrongly in ordinary running, but nine things should change, and findings 1 to 5 should be fixed before step 4.

Code paths are under `C:\dev\.orch\harbor\scratch\review-s3\app\src\main\`. Scripts are in `C:\dev\.orch\harbor\scratch\review-fable\`: `s1-owner.cjs`, `s2-catalog.cjs` (cases A to D), `s4-providers.cjs`, `s5-movein.cjs`. They use made-up stores in that folder; only `s5-movein.cjs` reads the live list, read only.

## Findings, most harmful first

**1. The same transcripts folder under another spelling is read again whole, and every session gets two rows.**
- **What happens:** the file's name is made from the real, lower-cased folder, but each row keeps the path as it was spelled. A run with another spelling opens the same file and finds none of its paths.
- **Order:** the folder is given once with one spelling and later with another (drive letter case, a folder name's case, an alias). The walk reads every file under the new paths. The old paths still answer on Windows, so they stay.
- **Proof:** `s2-catalog.cjs` A: same file `catalog-1-37187241.db`, 5 rows become 10, all 5 read again, 5 sessions with two rows.
- **Lines:** `providers\catalog-store.js:81-87`; `providers\history-catalog.js:164-179`, `:205`.
- **Change:** store paths relative to the folder, or always under the real path the name was made from.

**2. A provider listing that fails takes every Codex, Cursor and Gemini row off main for that refresh.**
- **What happens:** the bridge starts from an empty list and keeps it when the listing rejects. A missing row is "not read-only", so a machine-made Codex run can be written to until the next good refresh.
- **Order:** the thread dies after the Claude answer and before the provider answer; that question is rejected. If the thread keeps dying, the next try comes up to 5 minutes later.
- **Lines:** `sidebar-bridge.js:584-593`; `providers\catalog-thread.js:44-57`. The empty start is old; a rejection because the thread ended is new.
- **Change:** on a failed listing keep the rows of the listing before.

**3. An unexpected error in a slice throws away what the slice had read, and those files are not asked again.**
- **What happens:** `work` collects rows in local lists and takes each file off its list before asking. An error that is neither a refusal nor damage leaves `work` before the commit, and the thread only logs it.
- **Proof:** `s2-catalog.cjs` D: two files named, the second throws once. Neither new size is saved, and nothing is left to do.
- **Lines:** `providers\history-catalog.js:230-250`; `providers\catalog-thread.js:103`.
- **Change:** commit in a `finally`, and put the file that threw back on the list.
- **Related:** one cell of bad JSON in `facts` or `recent` makes every full answer throw (`providers\catalog-store.js:58-63`). Treat it as damaged.

**4. One file that never answers holds up every later refusal for up to ten minutes.**
- **What happens:** a new refusal arms nothing while a retry timer is waiting, and the wait doubles to 600 s.
- **Proof:** `s2-catalog.cjs` C: waits of 5, 10, 20, 40, 80, 160, 320, 600 s. A second file refused once during the 600 s wait armed no timer; its new line was known only after that timer fired.
- **Lines:** `providers\history-catalog.js:210-223` (`:212`). Part A had repaired this.
- **Change:** when something new is refused, arm the short wait even if a long one is pending.

**5. The look's three answers are not used, and one of them is wrong.**
- **What happens:** the bridge throws away what `history.look` answers and decides by the pane's age and a two-minute limit. `look` itself answers "unknown" for a new conversation whose folder was just asked and has no file.
- **Proof:** `s2-catalog.cjs` B: "unknown" before the walk is done, "absent" after.
- **Order, locked out:** Harbor restarts; a pane from before holds a conversation with no transcript yet; after a long time closed the walk takes minutes. That conversation is read-only for up to 120 s.
- **Order, let through:** a headless Claude run in a shell pane whose folder is not the pane's start folder is not found by path. After 120 s it can be typed into while the walk still runs.
- **Lines:** `sidebar-bridge.js:299`, `:301-308`; `providers\history-catalog.js:276-288` (`:285`). The test at `app\test\main\sidebar-bridge-helpers.test.js:78` stubs `look` with `{}`.
- **Change:** answer "absent" when the named folder was asked and has no file. The bridge unlocks on "absent" and "known" and stays read-only on "unknown" for a live pane.

**6. A provider listing that keeps failing never becomes "complete", and then the background scan never runs.**
- **What happens:** `complete` is set only after a listing that succeeded. The bridge returns before the scan while the list is not complete, so no helper, group or background state is drawn, for Claude sessions as well.
- **Proof:** `s4-providers.cjs` (a): complete is false in the first answer and later, with a retry every 5 s.
- **Lines:** `providers\provider-rows.js:83-100` (`:87`); `sidebar-bridge.js:329`.
- **Change:** a store that was asked and would not answer counts as asked. The plan's contract says "asked, not answered".
- **Not found:** an input that makes the real listing fail every time.

**7. A program that went private stays private for its whole run.**
- **What happens:** it works on a temp copy that is deleted at close, so nothing it read reaches the real file, and the next start reads it all again.
- **Proof:** `s1-owner.cjs` 4: still private after the owner was killed.
- **Order:** any lasting failure to open (file marked read-only, no rights, held more than 5 s at start) makes every start private, with one log line each time.
- **Lines:** `providers\catalog-store.js:253-288`, `:344-350`. The temp folder is swept only when a program goes private (`:263`).
- **Change:** try to own again once an hour; say it where a person sees it; sweep the temp folder at every open.

**8. After a repair while running, main drops the rows the copy does not have.**
- **What happens (lines only):** a full answer clears main's rows. Yesterday's copy lacks a day of sessions. The guard's "unsure" rule holds only before the first scan, so those sessions are unknown and can be written to until they are read again.
- **Lines:** `providers\history.js:142`; `providers\history-catalog.js:132`.
- **Change:** on a full answer that is not complete, keep the rows main has until it is.

**9. Small things.**
- `engines` is still 22.12 (`C:\dev\.orch\harbor\scratch\review-s3\app\package.json:18`); the plan says 22.13.
- The reader's version is compared for equality (`providers\history-catalog.js:171`), so an older Harbor put back reads everything again, and so does the newer one after it.
- The file's name covers Claude's folder only. A run with other Codex homes deletes the provider rows of homes it does not list (`providers\provider-history.js:187`).
- `endWalk` goes through every row in one go (`providers\history-catalog.js:205`); the plan measures 1.6 s at a million.
- `readAhead` reads the whole file before the first answer at every open (`providers\catalog-store.js:242`).

## What nobody notices any more

- **A remembered link.** After `rememberLink` the rows are placed again only at the next event from a provider store. `s4-providers.cjs` (b): no listing and no row told in three refreshes. The other program's links wait the same way. Lines: `providers\provider-rows.js:120`; `providers\provider-history.js:390`, `:906`. Change: remembering a link makes the list due.
- **Files that are stat'ed less often (suspicion, not shown).** Codex's `session_index.jsonl` and Gemini's summaries database were asked on every refresh. Now they are asked only at a listing. If their writers hold them open, Windows reports nothing until somebody asks.
- The other lines of the plan's table have an owner in the code: the grace timer, new folders for Cursor, generated titles at each answer, plans at each refresh.

## Not built, though the plan lists it under guards

- The guard asked again inside the pane's lock.
- An entry without a file identity read once before the first action. All 403 sampled live entries have none (`s5-movein.cjs`).
- Waiting sessions and the window's open sessions looked at first.

## Checked and found sound

- **Owner's lock:** free after a thread dies of an error, after a terminated thread and after a killed process; a second thread in the same program goes private (`s1-owner.cjs`).
- **Moving in:** 403 of 403 sampled live entries match their files in size and time, so nothing is read again at the first start (`s5-movein.cjs`).
- **Contract 2:** every answer carries a name and a number; a new thread, a repair or another time zone gives everything again.
- **Contract 3:** rows that could not be saved are answered from and saved later.
- **Contract 5:** the thread speaks of sessions, newest file first, and says "gone" when none is left.
- **Contracts 4 and 6** belong to step 5; arrays are still made anew each refresh.
- No paid title, no title by prefix and no link by folder and time before complete.
- The copy runs in its own thread; closing is bounded at 5 s.

## Could be left out

- The answer values of `look`, if finding 5 is not taken.
- `rememberLink` beside `rememberKeeperIdentity`.
- `C:\dev\.orch\harbor\scratch\review-s3\app\scripts\providers-demo.js`.

Yes, this may be built on, with findings 1 to 5 changed before step 4 and 6 to 9 before the old lists go.
