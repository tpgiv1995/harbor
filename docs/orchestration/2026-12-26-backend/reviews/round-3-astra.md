# Round 3 code review by astra

**I would hold part A.** I reproduced a scheduled message reaching the send function after it was taken back, a helper losing its read-only status, saved titles disappearing, and a worker reporting that it had saved a file before that file existed. The changeover also fails in one direction for the background cache.

I reviewed the complete diff from `c423272a` to `0fb6f437` in `C:\dev\.orch\harbor\slot-1`. I checked the installed source at `C:\dev\harbor`, revision `b407ebbb`. I read the callers, existing tests, the decision, and the performance rules.

The proof scripts named below are in `C:\dev\.orch\harbor\scratch\backend-astra`. They use made-up files. I used fake delivery functions, clocks, watchers and lifecycle events where necessary. I substituted a local function for the operating-system socket lock in the names and metadata experiments. I did not start Harbor, a server, a browser, another agent or the test suite. No message was sent.

Some failures already existed in the code that part A changes. I include them where they defeat the stated release tests.

## Findings, ranked by harm

### 1. A quitting Harbor can send a message that the next Harbor has taken back.

**Files.** `app/src/main/index.js:1059,3569–3586,3647–3667,3688–3696` and `app/src/main/send-later.js:103–113,173–205,209–218,244–250`.

Choose Quit from the menu. Electron goes through `will-quit` without emitting `window-all-closed`. Its installed type declarations document that sequence at `app/node_modules/electron/electron.d.ts:969–973`.

The new handler releases the single-instance lock and waits for the lists. The old scheduled-message timer is still armed because the only ordinary call to `sendLater.stop()` is in `shutdownApp()`, reached through `window-all-closed`.

Start Harbor again during that wait. Both copies have the same waiting message in memory. Take it back in the new copy. The old copy still claims it from its own memory, writes it back as sending and calls the delivery function.

**Proof.** `r3-quit.cjs` ran the actual quit handler and scheduled-delivery callback with a fake Electron application and send function. The second copy returned success and its saved list was empty. The first copy subsequently called the send function with the original text and put the message back on disk as `sending`.

**Smallest repair.** Stop accepting scheduled-message changes and disarm delivery before releasing the instance lock. Drain any claim or outcome write already under way before another desktop can own the file. Use the same shutdown operation for Quit, restart, setup completion and daemon retry.

### 2. Renaming an unrelated session can make a helper writable and hide a pinned conversation.

**Files.** `app/src/main/sidebar-bridge.js:210–211,303,327–336,483,572–576,727–731,856–861,877–880`, `app/src/main/session-names.js:88–94` and `app/src/main/index.js:1321`.

Start with a named Codex helper whose parent is recorded in the durable delegation links, and a named headless Claude session that the user pinned.

A history refresh makes copies of the named rows. The bridge puts the parent link, pin and background evidence on those copies. A subsequent rename rebuilds the named rows from `baseHistory` and publishes them without restoring those facts.

The helper appears as an ordinary conversation. The pinned conversation disappears. The same `isDelegated()` decision that guards sending now permits the helper.

**Proof.** `r3-bridge.cjs` started with the helper read-only and the pinned session writable. Renaming a third session reversed both answers. The saved pin was still present. A full history refresh restored both answers.

**Smallest repair.** Change the title on the current enriched rows while preserving their other fields. If rebuilding from the original rows, restore links, pins and background evidence before publishing. Add a test that changes a third session's name and checks both the rail and the send guard.

### 3. One refused Codex metadata read can permanently remove the evidence that a session is machine-made.

**Files.** `app/src/main/providers/provider-session-link.js:163–187`, `app/src/main/providers/provider-history.js:116–138,498–532` and `app/src/shared/sub-sessions.cjs:17–35`.

A Codex execution session initially has `originator: codex_exec`. Append to its rollout. Refuse the first open of the metadata record, then allow the conversation-head reader to succeed.

The metadata reader converts the refusal to `null`. The other reader recovers the prompt and folder, but the resulting facts have no lineage. Harbor saves them against the new size and time. The read-only rule subsequently treats the session as an ordinary conversation.

**Proof.** `r3-helper.cjs` refused exactly one open. The read-only answer went from true to false. A second listing and a new provider reading the saved facts both returned false. A cold read without those facts returned true.

**Smallest repair.** Distinguish an unreadable metadata record from a successfully read record with no lineage. Keep the previous facts on refusal, retain the path for retry and never advance the saved stamp on an incomplete read.

### 4. A single failed read can erase every other generated title.

**Files.** `app/src/main/providers/titles.js:33–35,155–166,220–253` and `app/src/main/providers/history-index.js:464–481`.

The worker finds a session that wants a title. Before the main process reads the existing titles file, another program briefly holds it. `loadJson()` converts the refusal to `null`. The titler starts with empty maps, adds its new title and replaces the whole file.

The worker has a related problem. If it can obtain the file's stamp but cannot read its contents, it remembers an empty answer under the healthy stamp. The next successful opportunity to read the same file is skipped.

**Proof.** `r3-titles.cjs` started with an existing title and depth. One injected `EACCES` left only the newly generated title on disk. In the separate worker experiment, the file became readable again, but the worker made no second read and continued to offer the already named session for naming.

This matters because the decision explicitly lists titles among the things that cannot be rebuilt.

**Smallest repair.** Only a missing file should start an empty title map. Abort a write on any other read failure. Preserve damaged bytes before replacing them. Keep the worker's last good answer and retry failed reads. Merge the new results into a fresh successful read immediately before saving.

### 5. A failed background pass can save half of a change and apply it twice.

**Files.** `app/src/main/providers/delegations-worker.js:59–69,190–217,239–252,306,316,375–377`.

An existing rollout grows. The first 64 KB of new material contains a completed dispatch. The next read fails. The line reader has already added the command to the existing object's signal, but the byte offset still points to the beginning of the append.

The failed file is skipped for that pass. Its mutated object remains eligible for saving. On retry, Harbor applies the same dispatch again. With the 50-command limit, this can displace a different helper.

**Proof.** `r3-fold.cjs` started with 49 dispatches and added the fiftieth before the refused read. After saving and reopening, the list contained dispatch 49 twice and had lost dispatch 0. The resulting delegation group had 49 distinct tasks. A clean read had 50.

**Smallest repair.** Apply an append to a private copy of the entry. Replace the stored entry only after all reads and the offset update succeed. Treat an unexpected zero-byte read before the announced end as an incomplete read too.

### 6. The changeover can lose names and provider links.

**Files.** `app/src/main/session-names.js:69–81`, `app/src/main/providers/provider-history.js:448–480` and the installed versions of those files at `C:\dev\harbor\app\src\main\session-names.js:74–85` and `C:\dev\harbor\app\src\main\providers\provider-history.js:392–419`.

The installed provider writer keeps its previously read map. Let it save link 1. Let the new writer save link 2. Then let the installed writer save link 3. Its whole-file replacement contains 1 and 3.

The installed names writer also does not participate in the new lock. An installed rename between the new writer's read and replacement disappears.

**Proof.** `r3-links.cjs` demonstrated both losses. Fresh readers understood the files in both directions. The installed writer subsequently erased link 2, and the overlapping rename erased the third name.

The new lock cannot exclude an installed writer that never takes it.

**Smallest repair.** Change over the two writers together, or put the compatible writer in the installed release first. During coexistence, check whether the document changed before replacing it and repeat the merge where possible. Do not claim mixed-version concurrent writes are safe until both writers cooperate.

### 7. The background worker can acknowledge a close before its last save exists.

**Files.** `app/src/main/providers/delegations-worker.js:239–267,358–377` and `app/src/main/providers/delegations.js:411,455–464`.

Pass A posts its answer and starts writing. The caller receives the answer and starts pass B. Pass B replaces the `pass` promise. If B finds nothing new, it does not write because A already cleared `dirty`.

A close now waits for B, finds nothing dirty and reports `saved: true`. The caller terminates the worker even though A is still writing.

If B did find something new, the close-time write can instead finish first and A's older rename can land afterward.

**Proof.** `r3-save.cjs` used the worker's actual message handler. After two answered passes it received the saved acknowledgment while the output file did not exist. The file appeared only when I allowed the original write to finish.

`r3-fold.cjs` also delayed the older rename. The close-time file contained a finished turn at byte 189. The older rename changed it back to a working turn at byte 94.

**Smallest repair.** Keep one chain of outstanding writes. A close must await that chain and then save the newest dirty generation. Do not acknowledge a failed write as saved. The provider facts writer already has a generation check worth following.

### 8. The installed background reader rejects the new cache. The new reader can also display an old, incorrect outcome during migration.

**Files.** `app/src/main/providers/delegations-worker.js:127–147,173–185,221–232` and `C:\dev\harbor\app\src\main\providers\delegations-worker.js:86`.

The installed fingerprint is `db4abacd852d7248`. The reviewed checkout writes `a5b9e080cf4c3e10`. The new reader recognizes the installed fingerprint. The installed reader rejects the new one.

There is a second problem in the accepted direction. The installed Codex reader recorded a failed completion as done. The new reader marks that entry old, but deliberately spends no reread budget on the first pass. A quiet machine may never supply the next pass.

**Proof.** `r3-fold.cjs` measured zero bytes read for an unchanged installed cache opened by the new scanner. In the other direction the installed scanner reread all 189 bytes of the fixture.

`r3-rest.cjs` showed the installed cache's failed turn as `done` on the first new pass, `failed` on a cold read and `failed` on the second new pass.

**Smallest repair.** Keep the new Codex evidence in a separately versioned file during coexistence, or teach the installed reader the compatible subset before changing writers. Arrange a bounded continuation for old Codex entries independently of another filesystem event. Prioritize evidence that affects visible outcomes.

### 9. A minute is only a condition on the next pass. Nothing guarantees that pass.

**Files.** `app/src/main/providers/delegations-worker.js:160–187,295–305`, `app/src/main/sidebar-bridge.js:588,622–630,715–719,753–757` and `app/src/main/index.js:3442–3445`.

A program keeps an old transcript open and appends without a watcher notification. Harbor's background check could discover the append, but the check runs when a history refresh or certain status events ask for it. The one-minute constant schedules no work.

There is another boundary. If the transcript crosses the 48-hour discovery limit before the next question, the stale row can be excluded before Harbor asks the file.

**Proof.** `r3-quiet.cjs` advanced the bridge clock by 90 seconds with a held-open writer and no notification. The scan count stayed at one. An explicit refresh immediately found the new request. `r3-rest.cjs` moved a row across the 48-hour boundary. The parent disappeared while a cold read found a working turn.

The test in `app/test/providers/delegations-rest.test.js:50–63` explicitly calls the next pass itself. It therefore cannot prove the deadline.

**Smallest repair.** Give the owner of the scan a deadline for outstanding checks. Arrange one follow-up when that deadline arrives, cancel it on close, and ask a tracked file once before dropping it at the age boundary. Measure the resulting cost with both programs running.

### 10. A parent waiting for its final answer is incorrectly allowed to rest.

**Files.** `app/src/main/providers/delegations-worker.js:162–163,179–180,187` and `app/src/main/providers/background-tasks.js:131–135`.

A parent ends its turn while a background command is running. A later completion notice ends the command. The background snapshot correctly reports `awaitingFinal`, but the rest decision checks only working flags, pending notices and running tasks.

The parent can therefore wait a minute for the final answer to be recognized even when a pass runs sooner.

**Proof.** `r3-rest.cjs` appended the final answer through an open handle. Twelve seconds later the next pass still reported `awaitingFinal: true` without asking the file. A cold read returned false. The answer changed at 60 seconds.

**Smallest repair.** Include the same unfinished-final-answer condition used by `backgroundSnapshot()` in the rest decision.

### 11. A replaced transcript can retain the previous session's title and state.

**Files.** `app/src/main/providers/history-index.js:643–647,699–715`, `app/src/main/providers/native-session-titles.cjs:45–55`, `app/src/main/providers/delegations-worker.js:181–199` and `app/src/main/providers/provider-history.js:486–502`.

Replace a transcript with a different file of the same length and modification time. The history and provider caches reuse their old answers. The background scanner also returns the old answer because it checks the inode only after deciding that size or time changed.

A larger replacement has a further failure. The Claude reader resumes the native-title scan from the old file's offset and carries forward its custom title.

**Proof.** `r3-replace.cjs` observed a changed file identity. A live scan still reported working while a cold scan reported finished. The Codex title stayed `old` while a cold scan returned `new`.

`r3-history.cjs` reproduced both the same-size Claude replacement and a larger replacement that inherited `Old name`.

**Smallest repair.** Save and compare the file identity alongside size and modification time. Use exact device and inode values where available, as the home-map reader already does. Resume reading only when the identity matches.

### 12. The titler can repeatedly pay for the same unchanged conversation.

**Files.** `app/src/main/index.js:2027–2051,2907–2912,2970`, `app/src/main/providers/history.js:55–63`, `app/src/main/providers/history-index.js:280,1109–1116` and `app/src/main/providers/titles.js:168–177`.

Set `HARBOR_TITLES_FILE` to a file outside the ordinary cache. The titler writes there. The worker judges eligibility against `session-titles.json` inside the rail's cache directory.

Every successful title requests a history refresh. That refresh schedules another title pass. The worker still sees an unnamed conversation.

**Proof.** `r3-titles.cjs` ran three passes 16 seconds apart. All three generated a title for the same unchanged session. The rail continued to show the opening prompt. The repository's own `app/scripts/verify-titles-proof.js:113–115` uses this override.

**Smallest repair.** Resolve the titles file once in the composition root and pass that exact path to both readers and the writer. Recheck eligibility against the successfully loaded file before buying a title.

### 13. A generated title can miss the rail indefinitely, and a busy titler can drop its next request.

**Files.** `app/src/main/providers/history-index.js:464–481,486–496,685–694`, `app/src/main/index.js:2035–2051` and `app/src/main/providers/titles.js:266–279`.

Let a rail refresh complete shortly before the titler saves a new name. The requested refresh falls inside the ten-second floor. No transcript is dirty, so `answerLater()` schedules nothing. The next titler pass can see the saved title, find zero candidates and request no refresh.

Separately, a scheduled pass that fires while the titler is busy clears `titlerQueued` and returns. If the running pass produces no successful titles, the request that arrived during it has no successor.

**Proof.** `r3-titles.cjs` saved a title, observed the old rail line, received zero stale callbacks and then found zero title candidates. A forced refresh showed the new name. It also showed that removing a generated title leaves the old name on the warm entry while a cold read restores the opening prompt.

`r3-timer.cjs` ran the actual scheduler with a delayed unsuccessful title call. The busy callback left zero timers waiting.

**Smallest repair.** Mark title changes explicitly dirty, including removals, and arrange a refresh after the floor. Keep the underlying transcript title separately from its generated overlay. Preserve a pending request while a title pass is busy and service it when that pass finishes.

### 14. A failed boot refresh can send machine-made sessions to the titler.

**Files.** `app/src/main/index.js:2030,2969–2971,3621`, `app/src/main/sidebar-bridge.js:179–180,777–782,877–880` and `app/src/main/providers/title-candidates.js:107–125`.

Start from a saved index containing a headless Claude session. Refuse the projects-directory listing. The bridge proceeds with startup and schedules a retry. Its history map is still empty.

The independent boot titler asks the worker for candidates from the saved index. The bridge answers that the unknown session is not delegated because it has no row from which to decide.

**Proof.** `r3-timer.cjs` produced one failed history refresh, zero bridge rows and one title call for an `sdk-cli` session.

The new candidate path intentionally depends on the main process to decide which sessions are machine-made. That decision is unavailable here.

**Smallest repair.** Start automatic titling only after a successful history and delegation refresh. Distinguish an unknown id from an ordinary conversation when filtering candidates.

### 15. A refused provider folder can hide new sessions permanently.

**Files.** `app/src/main/providers/provider-history.js:545–558,664–702,744–785`.

Start with one known rollout. Create a second one. Request a full walk while its day folder refuses listing. The carry logic preserves the known rollout and queues that individual path for another check. It forgets the refused directory.

After access returns, ordinary incremental listings keep checking only the known file. They never discover the new one until another event forces a walk.

**Proof.** `r3-watch.cjs` returned one row during refusal and one row on each of two recovered listings. A forced walk returned both.

The same script refused a changed rollout's conversation head. Its title became `(codex session)` and remained that way through a subsequent full walk. A fresh provider recovered the actual title.

**Smallest repair.** Retain the refused directory or root rank for another walk. Preserve the old row when head extraction fails and retry without recording the unread version's stamp as successful.

### 16. Some failed watches never return. A closing provider can also arm new watches.

**Files.** `app/src/main/providers/provider-history.js:335–369,744–752,842–880,883–904,942–953`.

A synchronous failure of the initial `watchFactory()` call returns false without scheduling `rearm()`. A Cursor root that existed at startup has no parent watch. If its watcher dies and the folder is absent at the retry, the missing folder falls out of the retry condition. Returning it alone wakes nobody.

There is also a close race. `listSessions()` checks `watchersStarted`, awaits the existence checks and then calls `armWatchers()` without checking again.

**Proof.** `r3-watch.cjs` observed zero replacement watches after the initial failure and zero changes when a missing Cursor root returned. In a separate run, I paused the existence check, closed the provider, then resumed it. Three watches were created after close.

**Smallest repair.** Put failed initial watches and lost watches through one recovery path. Include each watched root, archive, home and necessary parent in the accounting. Check the current lifetime after every asynchronous gap and immediately before installing a watch.

### 17. A refused Claude file can exhaust its only scheduled retry.

**Files.** `app/src/main/providers/history-index.js:650–679,685–694,711–716` and `app/src/main/providers/history.js:67–68`.

A new transcript is reported inside the refresh floor. The worker correctly asks for a later pass. The file refuses its stat on that pass. The path remains dirty, but the completed pass does not arrange another attempt. A refused parse has a similar problem.

If the folder then goes quiet, the new conversation stays absent.

**Proof.** `r3-history.cjs` received exactly one stale callback. I restored access and waited through more than two additional floor intervals. No callback followed. An explicit refresh found the session immediately.

**Smallest repair.** Keep refused reads pending and give them a bounded retry with backoff. Clear that retry once the paths answer or are confirmed gone. Keep ordinary successful passes free of repeated callbacks.

### 18. The new metadata fallback bypasses the question card's scan limit.

**Files.** `app/src/main/providers/history-index.js:1062–1087`, `app/src/main/ask-transcript-path.js:33–63`, `app/src/main/sidebar-bridge.js:910–919` and `app/src/main/index.js:1340–1353`.

The question card asks for session metadata before applying its 30-second limit on whole-store searches. An unknown UUID now makes `meta()` list the projects root and try that filename in every project folder. A second miss does exactly the same work.

**Proof.** `r3-history.cjs` used 25 project folders and five lookups 700 milliseconds apart, matching the interval test in `app/test/main/ask-transcript-path.test.js:119–135`. The guarded fallback scanned once. The metadata reader listed the root five times and made 125 candidate-file probes.

The new path is useful for a one-shot resume. It is expensive on a repeating miss in the shared worker.

**Smallest repair.** Give the one-shot CLI the direct disk lookup. In the long-lived worker, reuse the known directory list and apply the same per-id search limit, invalidated immediately by a relevant file event.

### 19. Closing can lose a rename or skip a failed save, and the five-second limit does not cover all the work.

**Files.** `app/src/main/sidebar-bridge.js:800–825,856–861`, `app/src/main/index.js:3647–3652`, `app/src/main/providers/history-index.js:536–557` and `app/src/main/providers/provider-history.js:232–249,281–286,942–947`.

Start a rename and delay its final replacement. Close the bridge. The close promise does not include the pending rename. If the process exits, the old name remains. If the rename finishes afterward, it can arm the names watcher again.

A failed index write with no waiting timer is also skipped on close. The provider facts writer similarly returns early when no timer or write is in flight, even if its last write failed.

Finally, `listsSaved()` calls `sidebarBridge.close()` before constructing the five-second timer. That operation can synchronously serialize and replace the provider facts file on the main thread.

**Proof.** `r3-bridge.cjs` observed the old name after the close promise settled and a second watcher after the rename was released. `r3-exit.cjs` refused one replacement for each cache. Neither file existed after close. With a simulated 6.1-second synchronous facts write, the five-second deadline was registered at 11.1 seconds.

**Smallest repair.** Track pending durable changes separately from cache saves and drain them on close. Track unsaved generations independently of timers. Move the synchronous facts flush off the main thread and start the deadline before invoking asynchronous shutdown work.

### 20. A sleeping lock holder can remove its successor's lock.

**Files.** `app/src/main/store-lock.js:55–76,113–121`.

The old owner checks that its private folder exists and then pauses before removing the shared lock directory. After the 60-second ceiling, another owner takes over. The old release resumes and recursively removes the new owner's directory.

There is a second failure in the new access-denied retry. If creating the owner file fails once with `EPERM`, the code removes the private folder but leaves the newly created shared directory empty. The writer then waits on its own abandoned lock.

**Proof.** `r3-store.cjs` paused the old release after its successful ownership check. The replacement owner acquired its lock and lost it when the old release resumed. Its save failed. A separate one-time owner-file refusal left an empty lock directory and refused the next acquisition too.

The normal stale-owner save protection did prevent the old owner from overwriting a newer document.

**Smallest repair.** Make release and takeover operate on an ownership-specific directory that cannot become another owner's directory between the check and removal. Clean up an incomplete acquisition without leaving an unsigned lock. Use the operating-system mutex for cooperating processes where available.

### 21. The hidden team chart misses short-lived members.

**Files.** `app/src/main/providers/team.js:316–324,613–632,668–673,725–733`.

Open the chart and close it. Start a pane and close it again before the ten-second hidden recomputation. Reopen the chart.

The ended list compares the previous computed membership with the current membership. Neither snapshot contains that pane, so no ending is recorded. Reopening cannot recover it.

A separate reopening while a changed chart is pending sends the same new snapshot twice. The new subscriber is added before `recompute()` broadcasts and then receives the explicit initial call too.

**Proof.** `r3-team.cjs` ran the same short pane lifetime with the chart hidden and visible. The hidden run recorded zero endings. The visible run recorded one. Reopening with a pending member produced two callbacks.

**Smallest repair.** Record membership departures from pane and launch events independently of the expensive chart layout. Recompute pending work before adding a new subscriber, then send its initial snapshot once.

### 22. A damaged names document can still be overwritten without a recovery copy.

**Files.** `app/src/main/session-names.js:35–44,53–56,69–80`.

The strict reader checks the outer object but accepts an invalid `names` collection. The permissive display parser then interprets an array as numeric session ids or a damaged collection as empty. The next rename replaces the original document.

**Proof.** `r3-links.cjs` supplied a valid JSON document whose `names` field was an array containing a named session. After one rename the saved ids were `0` and `bbb`. There was no damaged-file copy. Invalid JSON, by comparison, was backed up.

**Smallest repair.** Validate the names collection and supported entry shapes in the writer's strict reader. Keep the more forgiving display parser separate.

### 23. A running reader can keep an obsolete name or provider link after the file has recovered.

**Files.** `app/src/main/providers/provider-history.js:448–450,477–479,774–779,958`, `app/src/main/sidebar-bridge.js:735–745` and `app/src/main/session-names.js:49–51`.

Two new providers read the same metadata file. One saves a link. The other continues returning its initial map because `loadMetadata()` never checks the file again.

For names, a watch notification can arrive while the reader temporarily lacks access. The bridge keeps the old names, but it arranges no retry. Even a later ordinary history refresh uses those old names.

**Proof.** `r3-links.cjs` got `null` from the existing reader and the saved link from a newly created reader. `r3-bridge.cjs` retained the previous name after a refused watch read, restored access and a successful history refresh.

**Smallest repair.** Invalidate the metadata map on replacement and retry a failed names read after a short backoff. A successful read or close should cancel the retry.

### 24. The title limit and fatal-error behavior do not match their stated rules.

**Files.** `app/src/main/providers/title-candidates.js:37–59,120–125` and `app/src/main/providers/titles.js:198–200,234–258`.

Add one distinct request between successive title passes. The stored depth advances from one to two, three and four. All four depths can generate a different title. The existing test jumps directly from one to four and misses the intermediate calls.

A fatal authentication result also sets a variable without stopping the outer batch loop. The remaining sessions still get attempted.

**Proof.** `r3-titles.cjs` generated four names before a no-growth pass stopped further calls. `r3-auth.cjs` supplied five candidates and a fatal login error on every call. All five were attempted.

**Smallest repair.** Record whether the one allowed retitle has already occurred. Stop scheduling additional batches after a fatal response, while preserving successful results already obtained.

### 25. The kept date can survive a time-zone change incorrectly.

**File.** `app/src/main/providers/history-index.js:815–827`.

The time-zone key compares January and July offsets for 2026. Two zones can agree on both dates and disagree on another date.

**Proof.** `r3-history.cjs` changed its own Node process from `Africa/Casablanca` to `Africa/Lagos`. Both keys were identical. The cached February 25 row remained at 17:00. A fresh index displayed 18:00.

**Smallest repair.** Include the resolved time-zone name in the invalidation key.

## Suspicions

- **Windows shutdown and sign-out.** `app/node_modules/electron/electron.d.ts:957–960` says that `will-quit` is skipped in these cases. I found no `query-session-end` or `session-end` handler in the main application. The ordinary closing guarantee cannot be assumed for these paths. I did not initiate a Windows session end.

- **Closing the last window on macOS.** `app/src/main/index.js:3693–3696` calls `shutdownApp()` even when `app/src/main/platform/darwin.js:142` says to keep the application running. That closes the providers, stops scheduled messages and leaves the saved-list promise permanently settled. I found no application activation handler that recreates those services. I did not run a Mac.

- **Repeated restart requests.** The restart, setup and daemon-retry handlers call `app.relaunch()` before sharing `listsSaved()`. Electron documents that multiple relaunch calls start multiple instances at `app/node_modules/electron/electron.d.ts:1467–1468`. The longer exit interval makes that race easier to reach. I did not drive the real restart controls.

- **Phone renaming.** `CHANGELOG.md:6` claims simultaneous phone and desktop renaming. `app/src/main/rpc/channels.js:117,312` declares the method, but I found no `session:rename` handler in `app/src/server/compose.js:430–629`. Its registration fallback at line 647 rejects unavailable methods. The names test constructs two bridges directly. I did not run the phone client.

- **Concurrent desktop and phone cache replacement.** `app/src/server/compose.js:251–252` gives the phone server the same facts and background files as the desktop. The write generations belong to individual processes. I did not establish the frequency of an older snapshot from one process replacing a newer snapshot from the other.

## What I tried to break and could not

- A successful delayed Claude refresh produced exactly one callback, caught up and stopped. `r3-controls.cjs`.
- A missing Claude projects folder recovered, and duplicate errors from its old watcher did not create duplicate live watches. `r3-controls.cjs`.
- Closing the Claude provider while its rearm timer was waiting prevented another watch from being created. `r3-controls.cjs`.
- Adding a generated title and filling in a missing entrypoint both changed the kept line when the refresh was outside the floor. `r3-controls.cjs`.
- A known provider row survived a refused directory listing and disappeared once its removal was confirmed. `r3-watch.cjs`.
- A young session absent from the saved index was found directly by its filename. `r3-history.cjs`.
- Filtering 450 helpers before the title limit still allowed the ordinary conversation behind them to receive a title. `r3-controls.cjs`.
- With one desktop, looking at a refused scheduled claim, editing it or taking it back did not send the original message. The next message kept its deadline. `r3-claim.cjs`.
- A sleeping owner's ordinary late save could not replace the successor's saved document. `r3-store.cjs`.
- Sequential installed and new readers understood each other's names, provider links, generated titles, history index and provider facts. `r3-links.cjs` and `r3-compat.cjs`.
- An invalid JSON names file was preserved beside the replacement. `r3-links.cjs`.
- Opening the team chart with a pending change showed the current membership immediately. `r3-team.cjs`.