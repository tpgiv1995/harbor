# Session catalog, second code review — astra

**I would hold the release.** The repairs fix several of the original failures, including the ordinary startup race and the loss of provider rows on a failed request. I found other ways through the write guards, a reproducible five-second lockout of a new conversation, and cases where the catalog stops learning about changes.

I compared `C:\dev\.orch\harbor\scratch\review-s3\` with `C:\dev\.orch\harbor\scratch\review-s4\` and checked both first-round reports against the decisions in `CATALOG.md`.

Source references below are relative to `C:\dev\.orch\harbor\scratch\review-s4\app\src\main\` unless otherwise indicated. My reproduction scripts are in `C:\dev\.orch\harbor\scratch\review-astra-2\`.

## 1. The write guards

### 1. One timed-out lookup gives permission to write to other unchecked sessions.

**Reproduced in `guards.cjs`. Likelihood is moderate during a slow start or a catalog failure.**

I started with two saved conversations and an incomplete catalog. I made the first lookup hang. After the deadline, `sure` returned true and `isDelegated` returned false. I then asked about the second conversation. It was writable without a lookup. The catalog had received one question altogether.

`sidebar-bridge.js:323–328,354–356,383–391` makes `listsDown` a global exception. A failed lookup and a timeout both switch it on. A normal successful history refresh does not switch it off. The next successful lookup does, but the exception removes the reason to ask.

The test at `app\test\main\sidebar-bridge-helpers.test.js:114–134` explicitly requires permission after a failed or silent lookup.

**Smallest change.** Remove the global permission exception. Keep the last confirmed decision for each session. Permit a confirmed new conversation and a known interactive pane. When the evidence for a particular session remains unknown, return the temporary failure for that session alone.

### 2. Completing the walk removes protection from refused files and skips the promised first-action check.

**Reproduced in `guards.cjs` and `checked.cjs`. Likelihood is high for the missing-identity case during migration, lower for a changed and held transcript.**

I saved a typed Claude session, replaced it with a headless transcript and made its stat fail. The completed catalog's own `look` answered `unknown`. The bridge was settled, `sure` returned true and the session was writable.

I also imported a legacy entry without a file identity. The old entry said `cli` and the file said `sdk-cli`. After the walk, the bridge allowed the action and the saved identity was still null. Calling the catalog's `look` directly immediately found `sdk-cli`.

`providers/history-catalog.js:206–215` deliberately trusts an unchanged legacy entry unless `surely` is requested. Nothing tells main that this entry still needs that check. `sidebar-bridge.js:325–328,367,395–409` stops requesting checks once the list is settled. Claude's refused files also have no equivalent of the provider row's `unread` mark.

The migration test at `app\test\providers\history-catalog.test.js:401–414` calls `look` directly. It never tests whether the bridge actually asks.

**Smallest change.** Carry a per-row indication that the file was refused or still lacks its first identity check. Make `unsure` respect it after settlement. Clear it only on a successful check or confirmed removal.

### 3. A late history answer can undo a newer live check. A replacement catalog inherits the old permission decisions.

**Reproduced in `checked.cjs` and `guards.cjs`. Likelihood is moderate during a cold start, worker replacement or repair.**

I delayed the initial history listing past the startup deadline. The live check then returned `sdk-cli` and protected the session. When I released the older listing, the bridge replaced the checked row with `cli`. The next action succeeded without another check.

In a separate run I completed the first listing, then supplied an incomplete replacement listing. The bridge still reported settled and performed zero checks before permitting an action on a changed row.

`sidebar-bridge.js:324–348` records checks by id without a generation or revision. Lines 655–696 rebuild the row collection without reconciling newer checks. Line 408 returns early on an incomplete list without clearing the previous `settled` value. A failed delegation scan sets it true at line 409.

There is also a smaller merge error at line 338. `Object.assign` leaves optional fields from the previous row when the checked row omits them. A removed `entrypoint` remained `sdk-cli` in my test and blocked an ordinary conversation.

**Smallest change.** Give listings and checks a common generation and ordering. Clear settlement and old checks when the generation changes. Keep a newer checked row over an older listing. Replace the complete set of file-derived fields while preserving the bridge's own fields.

### 4. Checking a provider session can return saved facts without checking the file.

**Reproduced in `providers.cjs`. Likelihood is moderate during startup and after a file refusal.**

I saved a Codex `cli` row and changed its transcript to `exec`, with a different size. Before the first walk, `lookAt` returned `known` and `cli`. After the walk it returned `exec`.

I repeated the experiment with the new file held during the walk. The answer remained `known` and `cli`, including after releasing the file and asking again.

At `providers/provider-history.js:948–959`, `readNow` skips a cached entry unless it belongs to migration or `heldBack`. It does not check the current stat. At lines 470–474, a failed read with a cache hit returns the old row without `unread`. `providers/provider-rows.js:148–157` then grants it `known` status.

The new test at `app\test\providers\provider-rows.test.js:185–199` exercises an old-format row without lineage. It misses a current-format row whose file changed.

**Smallest change.** Have the action lookup stat the winning provider file and read changed or previously refused facts. Preserve old facts for display while marking their classification unresolved. Wait for the listing containing the new read, including when another listing was already running.

### 5. A slow Codex listing blocks the first message to a new Claude conversation.

**Reproduced in `first-message.cjs` and `slow-provider.cjs`. Likelihood is moderate on a machine with a slow or unavailable provider store.**

I used the real catalog worker and bridge with an existing Claude pane that had no transcript yet. I delayed only the Codex enumeration.

Claude's listing was complete. Its own lookup confirmed absence. The provider listing was incomplete. The action made 21 lookups including startup, waited **5,016 ms** and refused the message. Releasing the unrelated Codex enumeration made the same conversation writable.

`providers/catalog-thread.js:163–170` asks the other providers about every Claude id that was not found. Their `unknown` answer replaces Claude's `absent` answer. `sidebar-bridge.js:373–390` repeats that question every 250 ms.

Before the Claude walk finishes, the same loop can also repeat the search through the remaining project folders at `providers/history-catalog.js:345–357`.

**Smallest change.** Pass the known provider of the pane or session into the lookup. A Claude pane whose absence has been confirmed needs no Codex, Cursor or Gemini enumeration. Wait for the outstanding piece of evidence instead of repeating the whole lookup.

### 6. Pin changes can still be missed at startup and while an action waits.

**Reproduced in `pins.cjs`. Likelihood is occasional. The consequences run in both directions.**

I refused one read of the pins file and one read of the delegation links file at startup. The pinned conversation stayed read-only through a later normal history refresh. The linked helper was writable until that refresh.

The new pin retry at `sidebar-bridge.js:251–272` covers watcher callbacks. The initial read at line 865 bypasses it. The delegation link read at lines 396–404 proceeds without links on the first failure.

I also removed a pin from another simulated program. The session remained writable until the 150 ms watcher delay expired. The new check inside `session-send.js:3272–3280,5278–5283` reads that same stale bridge state.

Some other actions still have no check inside their lock. Menu answers at `session-send.js:5443–5458,6502–6506` and permission changes at lines 5551–5559 can wait behind another writer. The menu handlers check the requested session id, but the action operates on the supplied pane. Direct resumes at `index.js:1161–1171,1206` and `app\src\server\compose.js:578–585` also await other work after checking permission. The ownership probe in `actions/launch.js:198–204` adds another wait.

**Smallest change.** Use the retrying reader at startup. Refresh a pin exception from its current file before relying on it for a protected session. Recheck the actual target inside each operation's lock and immediately before a resume starts. Make scheduled delivery at `index.js:3609–3616` use the same action lookup.

## 2. Recovery, retries and repeat work

### 7. A worker can answer every heartbeat while permanently blocking history refreshes.

**Reproduced in `hang.cjs` and `responds.cjs`. Likelihood is low, with a lasting effect.**

I supplied a worker that answered the heartbeat and never completed the history requests. Six heartbeats arrived. A subsequent history refresh was still waiting behind the first one.

`providers/catalog-thread.js:36–44,76–92` measures silence from the worker. An asynchronous operation can remain pending while the worker processes other messages. The eight-second limit at `sidebar-bridge.js:892–895` releases startup, but the underlying history refresh still owns the single flight.

The new test at `app\test\providers\catalog-thread.test.js:108–127` hangs the worker in a synchronous infinite loop. That case is repaired.

**Smallest change.** Track the age and progress of individual outstanding requests. Retire a generation whose required request never completes, even if its event loop answers. Reject its outstanding requests so the next bridge refresh can run.

### 8. A transcript that can be stat'ed but cannot be opened is retried every five seconds forever.

**Reproduced in `retries.cjs`. Likelihood is moderate for a persistently held or inaccessible file.**

I let stat succeed and made the transcript open fail with `EBUSY`. The successive waits were 5, 5, 5, 5, 5 and 5 seconds.

`providers/history-catalog.js:208–209` deletes the refusal immediately after stat succeeds. Parsing fails at lines 219–226 and creates a new refusal with zero previous attempts. The independent retry clocks are otherwise a good repair.

**Smallest change.** Clear the previous refusal only after a successful read, a confirmed unchanged file or a confirmed removal.

### 9. Three failed provider listings permanently skip the start of the migration.

**Reproduced in `due.cjs`. Likelihood is low, especially relevant after upgrading.**

I supplied old-format saved rows, failed the first three listings and allowed the fourth to succeed. The client reported complete. All four saved rows remained unread after recovery.

`providers/provider-rows.js:95–104` uses `complete` both to permit degraded operation and to decide whether to start migration. The third failure sets it true. The first successful listing can therefore never enter the branch that starts migration.

The same flag permits Files to prune its cache at line 205 and allows title-prefix matching and inferred links to proceed on an incomplete population.

**Smallest change.** Separate permission to proceed with known rows from a successful enumeration. Start migration once after the first successful listing. Reserve destructive reconciliation and whole-population decisions for a successful enumeration.

### 10. Failed watches and refused side files can still leave rows stale indefinitely.

**Reproduced in `due.cjs` and `providers.cjs`. Likelihood is moderate.**

- With an existing Codex sessions folder whose watcher could not be installed, I added a second transcript. Repeated rearm attempts and main refreshes still returned only the first.
- With only the archive watcher failing, a new archived transcript remained missing through the same sequence.
- I changed a Codex native title and refused its first read. Three further main refreshes returned the old title. There had been only one read attempt.

`providers/provider-history.js:247–259,608–619,807–824,944–945` retries watcher installation, but `isDue` omits the failed existing Codex and Cursor roots and archives. It can prevent the listing that would discover their changes.

Lines 694–718 record the side-file stamp before all the reads succeed. The title reader at lines 339–347 preserves the old map correctly, but the outer listing considers the new stamp consumed. The title test at `app\test\providers\provider-rows.test.js:146–161` calls the underlying listing directly and bypasses `isDue`.

**Smallest change.** Include failed active watches in the decision to enumerate their particular roots. Keep a refused side file due until its read succeeds. Apply this to Gemini metadata and keeper links as well.

### 11. A refresh before the watcher timer causes the same work twice.

**Reproduced in `passes.cjs`. Likelihood is high on a busy machine.**

I made three separate Codex writes. After each report I requested the provider rows before the debounce timer expired. All three titles arrived correctly. The provider performed **six listings**. It performed no additional listings once the machine went quiet.

`providers/provider-rows.js:114,125–135` consumes the pending report immediately. The timer at `providers/provider-history.js:233–239` subsequently emits another change and runs another listing, even when the earlier listing consumed every report.

The Gemini event filter at lines 323–335 also returns `undefined` for unrelated files. The caller at line 268 treats that as a reason to schedule work.

**Smallest change.** Track which reports a listing consumed and cancel the redundant wake-up when there are no later reports. Explicitly ignore Gemini churn that cannot affect the transcript or its outside facts.

### 12. Replacing a transcript can preserve its previous native name permanently.

**Reproduced in `replacement.cjs`. Likelihood is low, chiefly after restoring transcripts.**

I replaced a transcript with another file of identical size and timestamp. The file identity changed. The prompt, folder and conversation times were unchanged. The native title changed from `one` to `two`.

A fresh parse returned `two`. The catalog returned `one`, including after restart.

`providers/history-catalog.js:214–225` detects the new identity but passes the old title offset into the parser because `alike` is true. Its second parse depends on five fields changing. None changed here.

**Smallest change.** When a known file identity differs, parse the replacement without the previous title offset. Reserve the comparison shortcut for the migration of rows that never had an identity.

### 13. Malformed application data can still prevent opening or contaminate a verified backup.

**Reproduced in `rebase.cjs`. Likelihood is low.**

A syntactically valid legacy index containing an object in `cwd` failed SQLite binding during import. The private and memory attempts repeated the failure. Separately, I damaged the JSON value of `meta.root`. The backup passed verification, but the next catalog construction threw.

`providers/catalog-store.js:163–169,243–246` catches seed iteration errors, while binding takes place outside that protection. Lines 190–196 verify SQLite structure and foreign keys. Lines 362–363 parse application metadata without handling bad values. `providers/history-catalog.js:110–116` reads the root outside its recovery path.

**Smallest change.** Validate the types of imported columns before yielding a row. Validate the required metadata on open and when accepting a copy. Treat invalid required metadata as damage. Retain the existing recovery for disposable malformed row facts.

## 3. Step 6 and the command line

### 14. The command line can create the desktop catalog without importing the other providers.

**Reproduced in `command.cjs`. Likelihood is moderate during the first upgrade.**

I supplied valid saved Codex facts and ran the command-line listing before starting the desktop. The desktop subsequently opened the existing database with zero imported Codex rows.

`providers/history-index.js:22–29` can own the desktop file. The provider seed is supplied only by `providers/catalog-thread.js:146`. Once the command has created the database, `providers/catalog-store.js:259–260` never asks for the missing source.

The next desktop start must rediscover those logs and read their heads. Its first saved provider answer is empty.

**Smallest change.** Give every creator of the desktop catalog the same seeds, or record which sources have been imported independently and finish any missing import when the desktop starts.

### 15. A known command-line id can resolve to a transcript that no longer exists.

**Reproduced in `command.cjs`. Likelihood is occasional after a move or restore.**

With Harbor closed, I moved a saved transcript into another project folder. `meta` returned the deleted path and previous cwd. Running a whole listing corrected it.

`providers/history-index.js:32–35` searches the filesystem only when the database does not know the id. `bin\harbor-bin.cjs:1239–1264` uses that answer to choose a home, working folder and transcript. It refuses the resume when the old path is gone.

The guest listing at `history-index.js:26–29` also skips every file check. I confirmed that it omitted a newly created session before the owner processed its event. The test at `app\test\providers\history-index.test.js:53–64` explicitly accepts that omission. This differs from the plan's promise that the command line checks the newest files itself.

**Smallest change.** Check the known winning path for `meta` and `preview`, and search by id when it disappeared. For a guest list, reconcile the recent files in memory or explicitly revise the freshness promise. Keep the running program's database read-only.

### 16. Root spelling is repaired for an established owner, but migration and private copies still reread files.

**Reproduced in `rebase.cjs` and `passes.cjs`. Likelihood is low for spelling changes and higher when configured homes change.**

With a legacy index and the projects directory supplied in uppercase, the importer accepted zero rows. The walk reopened the transcript. A second program using the other spelling then went private. Its one transcript became two database rows and was opened three times. Returning to the owner file correctly restored one row.

`providers/history-catalog.js:48–53` filters legacy paths case-sensitively. The private copy at `providers/catalog-store.js:271–288` copies rows without the original root metadata, so `settleRoot` cannot rebase those rows.

I also removed one Codex home from the configured list. The provider requested deletion of its saved facts even though the transcript still existed. `providers/provider-history.js:703–707` adds the path to `kept` before determining whether it belongs to a configured home. Lines 189–197 delete everything kept but unknown.

**Smallest change.** Normalize the root consistently during import, carry the source root into private copies, and reconcile only the provider roots this program actually enumerated.

### 17. A damaged ownership file defeats the command line's fallback.

**Reproduced in `command.cjs`. Likelihood is low.**

With a sound catalog and damaged `.owner`, the command threw `file is not a database`. The guest probe at `providers/catalog-store.js:293–302` calls `own(name)` outside its catch. `open` calls `visit` at line 310 before entering the fallback block.

**Smallest change.** Include the ownership probe in the per-candidate error handling. Try the phone's file and then the normal private or memory fallback. Do not infer an active owner from a damaged lock database.

## 4. Remaining readers of the old lists

I searched the export's source, scripts, tests, setup files and reference tools for both filenames, the old index APIs and the rebuild option.

| Location under the export | What remains |
|---|---|
| `app\src\main\providers\history-catalog.js:48–58,104–107` | The intended legacy Claude import. |
| `app\src\main\providers\provider-rows.js:29–39` and `catalog-thread.js:146` | The intended legacy provider import. |
| `app\scripts\drive-plan-surfaces-win.js:154–164` | Still copies both old lists to simulate a warm start. This will increasingly simulate an old or empty catalog. |
| `reference\python-oracles\harbor-index.py:46,285,299` | Reads and writes `index.json` for the independent reference implementation. |
| `reference\python-oracles\harbor-titles.py:55,184` | Reads `index.json`. |
| `app\test\providers\titles.test.js:12–30` and `icon-gen.test.js:31–75` | Read legacy-shaped files through injected adapters. |
| `app\test\providers\history-catalog.test.js:288,405` | Intentional migration fixtures. |
| `app\test\bin\resume-model-effort.test.js:84`, `resume-live-guard.test.js:52`, `resume-home.test.js:50`, `resume-already-live.test.js:90`, `ai-launch-argv.test.js:592` | Still create legacy index fixtures for resume tests. |

The product icon generator and titler now receive their intended inputs from main. I found no remaining product caller constructing the old index worker.

Change the warm-start drive to seed a consistent catalog snapshot. Keep the reference implementation independent. The title and icon unit tests can take arrays and maps directly. Add an ordinary catalog-backed resume fixture alongside the intentional migration cases.

## 5. What I checked and found sound

I ran three test files separately under Node 24.19.0.

| Test file | Passed |
|---|---:|
| `app\test\providers\history-catalog.test.js` | 25 |
| `app\test\providers\history-index.test.js` | 5 |
| `app\test\providers\catalog-thread.test.js` | 4 |
| **Total** | **34** |

The ordinary live Claude correction now reaches the guard before startup finishes. A failed provider request retains the preceding rows. Gemini's native parent survives the bridge. The missing-folder queue drains before initial completion. The unsaved-row index, retry of interrupted work, restart after damage, established-owner root rebasing, ordinary guest selection and return from a private file are substantive repairs.

I found no self-sustaining refresh loop on a healthy quiet fixture. The repeat work I reproduced requires either a continuing read failure or a pending watcher timer.

I would remove the obsolete `startBackgroundMigration` forwarding at `sidebar-bridge.js:953–956` and its two composition calls. Migration now starts inside the provider thread. I would also consolidate the two public names for remembering a keeper link and remove the legacy-file adapters from ordinary icon and title unit tests.

I did not repeat the live-store measurements, the process-kill campaign, the million-row trial or the other operating-system and runtime checks. I used no browser, Electron window, real daemon or live Harbor files, and changed nothing in either export.

**No, I would not use this on a real machine until the guards retain per-session evidence across failures and replacements, new conversations can proceed independently of unrelated stores, the retry and recovery paths preserve progress, the command line handles migration and stale paths correctly, and those repairs pass the stated release tests.**