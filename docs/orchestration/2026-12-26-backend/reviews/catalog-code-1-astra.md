# Session catalog, steps 1 to 3 — code review by astra

**I would hold step 4.** I reproduced cases where Harbor permits writing to a machine-made session, loses the protection of a session it already knew, and keeps showing the wrong transcript after a restore. There are also two ways the catalog can stop making progress without another filesystem event.

I reviewed the export at `C:\dev\.orch\harbor\scratch\review-s3\`. The source references below are relative to its `app\src\main\` directory unless otherwise indicated. The reproduction scripts are in `C:\dev\.orch\harbor\scratch\review-astra\`. I ran them with Node 24.19.0 against synthetic transcripts and databases in that folder. I used no live Harbor data, browser, Electron window or running daemon.

## 1. The write guards

### 1. A live session can be writable after the catalog has already identified it as a worker.

**Reproduced in `s3-guard.cjs`.**

I saved two Claude sessions, closed the catalog and replaced their transcripts. The first changed from `cli` to `sdk-cli`. The second changed in the opposite direction. I then started the real bridge with both sessions in a simulated daemon snapshot.

| Session | Catalog after the live check | Bridge at the end of start | Bridge after the next refresh |
|---|---|---|---|
| First | Headless | Writable | Read-only |
| Second | Typed | Read-only | Writable |

Both the session guard and the pane guard gave the wrong answer.

`sidebar-bridge.js:806–815` installs the saved rows before connecting to the daemon. `lookAtLive` at lines 301–307 waits for the catalog but throws away its answer. The catalog commits the corrections and announces them at `providers/history-catalog.js:276–287`. The bridge waits another 250 ms before beginning the refresh at `sidebar-bridge.js:645–652`. Meanwhile `unsure` at line 299 trusts any saved row.

The real send and terminal input handlers use those answers at `index.js:1327–1328,1612–1613`.

**Smallest change.** Return the checked rows and their status together from `look`. Install them before resolving startup. Keep an unchecked saved row read-only until its check returns. Apply the same rule to live provider sessions. The current `look` only knows how to read Claude transcripts.

### 2. Elapsed time decides whether an unknown session can be written to.

**Reproduced in `s3-readiness.cjs`.**

I gave the bridge one explicit `absent` answer and one `unknown` answer. It blocked both. After advancing the clock 121 seconds, it permitted the unknown one without receiving another answer. A new provisional Codex conversation was blocked by its `pane:` session id while its pane guard permitted it.

The causes are `sidebar-bridge.js:297–307,330,912–919,933–941`. A failed delegation scan also sets `settled` to true. That state survives a replacement catalog thread.

The catalog itself cannot reliably supply the three answers yet. At `providers/history-catalog.js:281–285`, it checks refusals before asking the guessed path. A successful check finding no transcript still returns `unknown` until the whole walk finishes.

**Smallest change.** Keep the result of the check by session id and catalog generation. Distinguish a confirmed new conversation from an unchecked session. Resolve provisional ids through the pane. Retry refusals and clear the check on a new generation. Remove the two-minute permission exception.

The test at `app\test\main\sidebar-bridge-helpers.test.js:94–104` currently requires the unsafe timeout behaviour.

### 3. Removing a pin while a send waits still permits delivery.

The desktop checks the pin before calling `sessionSend.send` at `index.js:1327–1328`. The phone does likewise at `app\src\server\compose.js:532`. The message can then wait for another send or another process to release the pane.

Inside the lock, `session-send.js:5268–5273,5824` calls `verifyPaneServes`. Lines 3265–3269 check pane identity and whether the session was cleared. They never check whether the session has become read-only. The resume path at lines 5924–5932 has the same gap. `actions/launch.js:189–204` checks ownership and starts the resume.

A pinned headless worker can therefore have a send accepted, lose its pin, and receive the queued message.

**Smallest change.** Pass the bridge's current write decision into the delivery and resume paths. Ask again inside their locks immediately before the first input or launch. Exercise this with a deliberately occupied lock and an intervening unpin.

### 4. A failed provider request makes previously protected sessions writable.

**Reproduced in `s3-guard.cjs` and `s3-readiness.cjs`.**

I started with a known Codex `exec` row. One failed provider request removed it from the bridge. Its write guard changed from true to false.

`sidebar-bridge.js:584–603` starts with an empty provider array, catches the failure and installs that empty array. It also clears the history retry state. The provider client retains its previous completeness flag at `providers/provider-rows.js:155–166`.

There is a second case. When the first read of an actual Codex `exec` transcript returned `EACCES`, the provider published a row with null lineage, marked the listing complete and allowed writing. A successful retry identified the session as `exec` and blocked it. See `providers/provider-history.js:450–466` and `providers/provider-rows.js:83–99`.

An old saved format has the same exposure during migration. My saved row had no lineage. The first complete answer still lacked it. The migration supplied `exec` afterward.

**Smallest change.** Retain the last successful provider rows when a request fails and schedule another request. Carry an explicit unknown classification for unread or outdated evidence. Check that evidence before permitting an action. Do not turn an unsuccessful read into an ordinary conversation.

### 5. The bridge removes Gemini's own parent information.

**Reproduced in `s3-provider.cjs` with a real SQLite summaries database.**

A recently written Gemini child had a parent in `conversation_summaries`. Provider history returned that parent and `headless: false` during the grace period. After the row passed through the bridge, its parent was null and it was writable.

`providers/provider-history.js:669–678` puts the native parent in `delegatedBy`. `sidebar-bridge.js:323–325,359` replaces it with the Codex lineage parent or Harbor's saved link. Neither contains Gemini's native parent.

**Smallest change.** Preserve the native parent separately and include it whenever the bridge computes the effective parent. Extend the Gemini child test through the bridge and check the write decision during the grace period.

## 2. What main knows, and when

### 6. The list becomes complete while known files are still waiting to be checked.

**Reproduced in `s3-readiness.cjs`.**

I removed a saved session's entire project folder while Harbor was closed. I advanced the walk one operation at a time. At the first complete answer, the deleted session was still present, the catalog said more work remained, and the session was eligible for a paid title. The next part of the walk removed it.

`providers/history-catalog.js:204–208` places the files of missing folders in the work queue and immediately sets `complete`. Lines 195–199 also declare completion after a refused listing of the projects root.

The paid-title check at lines 355–360 sees only Claude's completeness. It knows nothing of the provider listing or whether the first delegation scan has finished. `index.js:2034–2052` and `providers/titles.js:219–225` proceed on that information.

The provider linker also starts before the first history refresh at `sidebar-bridge.js:788–807`. Its independent prompt and folder matching at `providers/provider-session-link.js:653–695` has no completeness check.

**Smallest change.** Complete the first pass after all its queued paths have been attempted. Distinguish a failed enumeration from a completed enumeration. Expose one readiness decision for operations that require the whole population, including paid titles and inferred pane assignments. Exact identities can proceed separately.

### 7. A hidden Codex copy can return with its old classification.

**Reproduced in `s3-winner.cjs`.**

1. An archived Codex conversation was indexed as `cli`.
2. A dated copy appeared and correctly took precedence.
3. The archived file changed into an `exec` transcript. Its watcher reported the change.
4. I removed the dated copy.

The incremental listing returned the old archived prompt and `cli`. A fresh walk returned the new prompt and `exec`.

`providers/provider-history.js:626–637` consumes the changed file's report and obtains its stat. Lines 720–726 skip the hidden copy before updating its cached facts. When it becomes the winner again, the old cache is accepted without a stat. The plain and compressed pair uses the same shortcut.

**Smallest change.** Invalidate a hidden copy whenever it changes, or check it when it becomes the winner. Test both precedence rules with a change to the losing copy before the winner disappears.

### 8. A transcript replacement with the same size and time survives a restart undetected.

**Reproduced in `s3-identity.cjs`.**

I replaced a 183-byte typed Claude transcript with a 183-byte headless transcript and preserved the timestamp. The file identity changed. The watcher reported the folder. The catalog returned zero changes and still said `cli` after restarting.

`providers/history-catalog.js:170–175` compares size and time before considering identity. It also obtains the Windows identity as a JavaScript number before converting it to text. `providers/home-map.js:19–23` already demonstrates how to obtain the exact identity.

I also imported a legacy row without an identity. `look` returned `known`, retained its old classification and left its identity null even after the complete walk.

**Smallest change.** Compare exact file identity when present, including on equal size and time. Force the promised first-action read for imported rows without identity. Apply the replacement check to provider facts too. Their cache currently compares only size and time at `providers/provider-history.js:450–452`.

### 9. An incomplete provider list can discard the Files cache.

**Reproduced in `s3-outside.cjs`.**

I supplied a valid cached Codex log and asked the provider client for its first saved answer before the actual listing completed. `isComplete()` returned false, but `codexLogs()` returned an empty array. One Files collection dropped the cached log from disk.

`providers/provider-rows.js:164–173` treats any answer as a listing. `providers/artifacts.js:494–499,574–589` preserves cached logs only when the answer is null. Both programs warm Files after eight seconds, which a slow first walk can exceed.

**Smallest change.** Return null until the first authoritative provider listing, or distinguish a partial listing from confirmed removals in Files. A partial list must never authorize pruning.

## 3. Opening, saving and recovering the database

### 10. One unreadable legacy list can prevent both providers from starting.

**Reproduced in `s3-files.cjs`.**

I put malformed JSON in `index.json`, then separately in `provider-row-facts.json`. Each prevented catalog construction, including the private-file and memory fallbacks.

`providers/catalog-store.js:228` catches errors when the seed function is called. The actual seeds are generators. Their reads and JSON parsing occur during iteration at lines 151–157, from `providers/history-catalog.js:45–54,99–102` and `providers/provider-rows.js:28–38`. The fallbacks try the same failing generator again.

There is a separate import problem. A valid transcript outside the selected projects root, named in the legacy index, remained in the catalog after a complete walk. The new database name distinguishes roots, but the importer does not. The old index also checked its version at `providers/history-index.js:124–131`.

**Smallest change.** Validate each legacy source independently, inside the iteration. Skip a failed source while retaining the other. Accept supported formats and paths belonging to configured roots only. Log the reason once.

The test at `app\test\providers\catalog-store.test.js:84–86` throws from an ordinary function. Replace it with a generator that throws during iteration and a second, healthy source.

### 11. Repair during a read can leave the catalog on yesterday's rows indefinitely.

**Reproduced in `s3-files.cjs`.**

I made a copy with one session, added a second, finished the walk and injected a damaged-database error into the next full read. Repair restored the copy under a new name. The answer contained one session and `complete: false`. Neither `onWork` nor `onChanged` fired. Manually running the walk recovered both.

`providers/history-catalog.js:131–140` marks a new walk necessary. Only `noteChanged` and the first `changes` start work in `providers/catalog-thread.js:139–140`. The existing repair test at `app\test\providers\history-catalog.test.js:229–249` injects a save failure inside an already running walk and then drives the walk itself.

The other providers have another problem. Their cursor at `providers/provider-rows.js:52,124–129` identifies the thread but omits the database name. Their one-time seed at `providers/provider-history.js:683–695` and the remembered folder set in `providers/history-catalog.js:143–146,348` survive a same-thread repair.

**Smallest change.** Make repair explicitly schedule the walk and notify main. Give both provider families the same database generation. Reset or reseed the provider facts and folder set when that generation changes.

### 12. A failed database read can consume changes permanently.

**Reproduced in `s3-backup.cjs`.**

I reported two new transcripts and injected `SQLITE_BUSY` on the second database lookup. Even after manually resuming work, neither appeared.

`providers/history-catalog.js:234–250` removes each path before asking for it and holds the first successful read in a local batch. An exception loses that batch and the current path. `providers/catalog-thread.js:102–105` logs the exception and stops scheduling work.

There is another failure that SQLite's structural checks miss. I put invalid JSON in a transcript's `facts` column. `copyCatalog` accepted it. Both listing and walking then threw repeatedly because `rowOf` parses the JSON at `providers/catalog-store.js:58–63`, while `faultOf` at lines 71–76 does not recognize that damage. The copy checks at lines 177–184 accept the malformed value.

**Smallest change.** Requeue interrupted work and retry transient database reads with backoff. Validate the application fields when decoding and before accepting a backup. A bad derived row can be rebuilt from its transcript.

### 13. Unsaved rows are missing from some decisions and can outlive their files.

**Reproduced in `s3-files.cjs` and `s3-worker.cjs`.**

With saves reporting a full disk, the catalog correctly showed a newly read session. I deleted its transcript and reported the folder. When saving became possible, it wrote the deleted session into the database.

The folder and walk enumeration at `providers/history-catalog.js:181–189,204–205` considers saved paths only. An unsaved new path belongs to neither list.

I also gave an existing session a native title and added a new session while saves failed. The paid-title candidates still contained the session with its new native title and omitted the new session. The list reversed when the save succeeded. Lines 355–362 select candidates from SQLite and take their context from the newer in-memory facts.

**Smallest change.** Use one effective view of saved and unsaved rows for enumeration, title selection, folder discovery and lookups. Include pending deletions. Ask again about any path that disappears between stat and parse.

### 14. A live but unresponsive thread can keep the window shut.

**Reproduced with a simulated unresponsive worker in `s3-worker.cjs`.**

After 1,750 ms, the two initial history questions were still outstanding and the bridge had not even attempted the daemon connection. There is no deadline on those questions at `providers/catalog-thread.js:62–71`. The 1,500 ms limit applies later, to the live check.

`sidebar-bridge.js:806–815` awaits the initial refresh, and `index.js:3619–3638` awaits the bridge before creating the window. A worker exit is handled. A worker that remains alive inside a long read receives no equivalent treatment.

**Smallest change.** Bound the initial wait independently of the catalog. Let the daemon and window start in degraded mode. Bound outstanding requests, retire a stuck generation and reject its late answers. Keep the last good rows while recovering.

The desktop's outer quit deadline at `leave.js:14–32` is useful and should stay. The thread's own close still waits without a deadline for `terminate()` at `providers/catalog-thread.js:84–89`. The existing thread tests cover death and ordinary close, without exercising a hung worker.

## 4. What changes without a transcript write

I checked every input in the plan's table.

| Input | What I found and the smallest change |
|---|---|
| Claude plan files | `providers/home-map.js:148–165` correctly checks all three inputs when asked after its ten-second floor. There is no follow-up at the floor and no watch for these inputs in `providers/history.js:55–91`. In `s3-outside.cjs` the plan changed from one to two, but the earlier refresh returned one and no notification followed. Schedule the deferred check and report actual changes. |
| Codex native titles | The home watcher handles a normal rename. A successful stat followed by one refused read caches an empty title map under the new stamp at `providers/provider-history.js:333–340` and `providers/native-session-titles.cjs:6–10`. Even another event after the refusal cleared did not recover the title in `s3-provider.cjs`. Retain the last good map and retry the failed read. |
| Gemini summaries, annotations and history | A present, working root watch schedules a listing. A root absent at startup remained invisible through repeated provider requests in `s3-provider.cjs`. A failed Gemini watch was also left unarmed. `providers/provider-history.js:243–255,698–707,824–851,906` omits these roots from the retry decision. `providers/provider-rows.js:114–123` bypasses the checks that used to discover them. Restore discovery of absent roots and retry all failed watches, including the archive watch. Retry refused side-file reads instead of recording empty results under their successful stat at `providers/gemini-store.js:192–219`. |
| Gemini's clock | The grace deadline and wake-up are present at `providers/provider-history.js:675–677` and `providers/provider-rows.js:88–99`. This part is sound. Preserve the native parent through the bridge as described above. |
| Cursor's folder | A new Claude folder can trigger another listing. A matching Codex cwd alone left the Cursor row unplaced in `s3-provider.cjs`. `providers/history-catalog.js:348` supplies only Claude folders. `providers/provider-rows.js:57,77,115–123` accumulates pane folders forever. A new workspace also only publishes the rail at `sidebar-bridge.js:706–724`. Supply the current folder set, including Codex, when it changes, and remove departed sources. |
| Generated titles | `providers/history-catalog.js:77–86,297–298,320–325` notices a new title when another listing asks for it. In `s3-outside.cjs` a sidecar-only change produced zero notifications and metadata retained the old title until an explicit listing. Watch the shared titles file and announce the changed ids. |
| Names, pins and links | The names watcher retries a held read. The pins watcher swallows the same failure at `sidebar-bridge.js:249–263`. In `s3-outside.cjs` one failed read after an unpin left a worker writable. A delegation link written by the other program was also ignored through a refresh because lines 314–319 read it only once. In `s3-provider.cjs` a keeper link was visible by direct lookup while its row stayed unchanged. Watch the shared inputs, retry failures and invalidate affected rows on local writes too. |
| Panes | The interactive classification is cached by pane id at `sidebar-bridge.js:446–470`. An identity-only update reused the previous session's interactive status in `s3-pane.cjs`. The update containing an explicit agent triggered a correct recheck. Invalidate the classification on a resolved session change as well as an agent change. This test injected a partial update. I did not establish how often the current daemon sends that shape. |

## 5. Cost and unnecessary work

**A full answer still makes one long call on main.** In `s3-cost.cjs`, 25,000 synthetic saved Claude rows with 300-character prompts took 404 ms to reach the caller and another 146 ms in the main-side listing after the answer arrived. This was one warm synthetic measurement. It excludes the bridge's joins and publication.

`providers/history-catalog.js:297–317` constructs one answer containing every line. `providers/history.js:140–149` parses and sorts it synchronously. The provider client reconstructs its order, id map and copies at `providers/provider-rows.js:156–166`. The bridge then rebuilds its arrays and maps at `sidebar-bridge.js:573–600`.

Deliver full answers in numbered slices and yield between them. Measure the worst hold on main through the actual provider and bridge at 100,000 and one million rows. The plan's earlier measurement of sliced delivery does not establish the cost of these calls.

**The full-disk path grows quadratically.** `providers/history-catalog.js:108–111` scans all unsaved rows for each session. Lines 150–154 retry the entire accumulated batch on every commit despite the retry timer. My injected 400 successive failed single-row saves offered 80,200 rows to the failing store. A full answer with 500 unsaved synthetic rows took 15 ms and one with 4,000 took 182 ms.

Index unsaved rows by session as well as path. Respect the save retry deadline while continuing to accept newly read rows.

**The first walk and paid-title scan still have unsliced work.** `providers/history-catalog.js:181–189,204–205,355–360` processes a whole folder, enumerates all stored paths at the end of the walk, and constructs an object of every qualifying entry for the titler. `providers/catalog-store.js:323,328` also reads prompt bodies during ordinary unchanged-file lookups. Use the small file facts for comparisons, page the long scans and fetch prompt bodies only where they are consumed.

**The backup schedule can miss the promised day.** `providers/catalog-thread.js:117–126` waits ten minutes on every launch and then checks hourly. Repeated shorter runs can leave a copy indefinitely old. A failed verification returning false also reaches no warning at lines 145–146. Schedule an overdue copy after startup work yields, record the result and retry a failed copy.

## 6. The six promises to main

| Promise | Result |
|---|---|
| Saved or checked, with whole-list decisions deferred | Fails on unfinished removals, incomplete classification and early inference. |
| No missed answer | Ordinary cursor gaps and thread changes recover. Same-thread repair, failed reads and omitted outside events do not. |
| Unsaved reads reach main | Works for ordinary rows. Fails for folder reconciliation and title eligibility. |
| Main's own facts survive | The rename and ordinary pin paths preserve them. The Gemini parent and failed provider refresh cases do not. |
| Tell main which session remains | Claude's ordinary duplicate selection and removal work. A changed hidden Codex copy can return stale. |
| A counter announces changes | The bridge and delegation index still use array identity at `sidebar-bridge.js:323,595` and `providers/delegations.js:402,433–439`. This is work scheduled for step 5. Install the counter before retaining arrays across refreshes. |

## 7. What I would keep and what I would remove

I would keep separate desktop and phone files, SQLite ownership, transactional saves, the private-file fallback, checked replacement of the daily copy, cursor recovery, and the Gemini grace timer. In my scratch checks a second owner left the original alone, the memory fallback rolled a failed transaction back, and a valid copy restored its saved row. The ordinary Claude duplicate and retry paths have useful tests.

I would remove the two-minute write exception, the duplicate startup migration forwarding at `sidebar-bridge.js:869–872` once its callers are updated, and the extra provider `listed` state once completeness governs Files.

I would strengthen three tests. The live-check test at `app\test\providers\history-catalog.test.js:153–169` should inspect the bridge's actual guard before the delayed refresh. The repair test should let the worker recover without a test-driven walk. The link test at `app\test\providers\provider-rows.test.js:134–141` should verify the changed history row and its write decision, including a write from the other program.

I did not run the whole suite, repeat the 200 kills, cold-start the live store or measure a million real rows. The scripts demonstrate the reported failures independently of those checks.

**No, do not build step 4 on this version until the write guards use checked current facts, failed reads and repairs recover without outside help, hidden and unsaved rows reconcile correctly, and every outside input has a tested way to reach main.**