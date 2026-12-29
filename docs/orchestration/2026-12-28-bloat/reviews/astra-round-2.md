# Round 2 — findings and settlement

**The 10–15% goal is credible with the catalog. Without it, the processor goal is within reach, but the memory goal is unproved.**

The strongest independent finding is the phone server's repeated history work. The strongest correction to both reports is that several apparently cheaper ways of discovering changed files can return a different answer.

I would build the small, demonstrated fixes first, bring the catalog current, then introduce the phone server's idle mode using the catalog's action checks. I would reject the global memory flags.

I used the original baseline of **48.73% of one processor thread and 5,153 MiB of private memory** throughout. One CPU point below means 1% of one processor thread.

All source references are relative to `C:\dev\harbor\` unless otherwise specified.

## A. Attack on C1 through C8

### C1. Rest the phone server while nobody is connected

**Verdict: keep the idea. Change the implementation and reduce the saving.**

#### The size

I recalculated the supplied `bursts.csv` independently.

| Measurement | Result |
|---|---:|
| Samples | 436 |
| Elapsed time between first and last timestamps | 448 seconds |
| Phone processor time | 25.891 seconds |
| Phone CPU, using elapsed time | 5.78 points |
| Samples costing at least 200 ms | 35 |
| Processor time in those samples | 20.844 seconds |
| Average cost of the other 401 samples | 12.59 ms |
| Excess processor time in the large samples | 20.403 seconds |
| Excess over elapsed time | 4.55 points |

The first 375 samples also reproduce the other report's approximate result. They contain 21.063 seconds of phone CPU, of which 16.734 seconds fall in samples costing at least 200 ms.

These are observed bursts. Attribution of every excess millisecond to history remains an inference.

The Windows trace supports that inference. Of 494 recorded phone processor samples, 466 fall in the second beginning at trace time 7. Its main thread, application workers and V8 workers all contribute.

The claim of **5–7 points saved** is too large for the longer counter record. One cannot save seven points from a process averaging under six without specifying a different workload.

I would budget **4.0 points while disconnected**, guessed from the observed 4.55-point excess, allowing for occasional maintenance and mandatory catch-up. The actual daily saving depends on how long the server has no clients.

#### Who depends on the phone server

| Consumer | What the code actually does | Freshness required |
|---|---|---|
| HTTP health and identity | `app/src/server/compose.js:835–881` serves `/health`, `/whoami` and static content independently | Immediate. Neither requires a complete history refresh |
| HTTP artifacts | `server/http/artifacts.js:10–27` checks the existing serving allowlist, real path and current file | Keep serving and validating existing resources. An HTTP request can arrive without a socket |
| Icons and transcript pictures | `server/compose.js:774–776,860–862` and `server/http/transcript-images.js:17–22` use independent providers | Existing resources remain available |
| Notifications | `app/src/main/index.js:3485–3514` owns desktop notifications. I found no independent notification producer in the phone server or web client | Desktop must keep tracking. Phone history does not drive these notifications |
| Link watchdog | `server/link-watchdog.js:41–166`, `server/compose.js:681–704` observes daemon-link errors and distinguishes them from event-loop stalls | Keep daemon subscriptions, error reporting, fresh control probes and lag monitoring |
| Text router | `C:\tools\claw-text\route.mjs:105–124,214,433` opens a WebSocket for a request and closes it afterward. Lookup and send can use different connections | Current list for routing, current target for delivery |
| `bin/harbor-msg` | Lines 188–224 open a connection, request the list with a 20-second deadline, then send with a 60-second deadline. Native inbox delivery is separate | Current pane identity and writable status before delivery |
| Scheduled messages | `app/src/main/index.js:3645–3687` starts and operates the desktop scheduler | Independent of phone history |
| Desktop | Own sidebar bridge, provider linker, notification feed and send engine | Independent list, with shared durable files and daemon state |
| Phone client | `app/web/src/rail/useSidebar.js:19–59`, `conversation/use-transcript.js:84–108` issue requests immediately on connection or reconnection | Current answers before displaying a refreshed list or acting on a session |

The text router is particularly important. Its lookup failure can change its routing decision. A stale or empty list could send work to the wrong destination even if Harbor subsequently refuses to type into the wrong pane.

#### What could go wrong at connection time

The current startup barrier is insufficient for a new idle mode.

- `server/compose.js:647–660` waits on the initial `railReady` promise. That promise has already resolved after the first startup.
- `server/transport/ws.js:533–560` subscribes the client to pushes and dispatches incoming RPCs independently. An old push can beat a fresh lookup.
- `server/compose.js:715–733` retains the previous sidebar payload and can have an outstanding two-second timer.
- `main/providers/history.js:108–125` can still hold changed names inside its debounce.
- `main/providers/history-index.js:702–705` can answer from the earlier list during its ten-second refresh floor.
- `main/sidebar-bridge.js:577–583` can swallow a provider-list failure and proceed without those rows.
- `main/sidebar-bridge.js:898–905` currently decides delegated status using the rows it holds. A missing classification can therefore weaken the decision.

Calling `refreshHistory()` once when a socket connects does not establish that all these sources have caught up.

There is another subtlety. `session:menu-state` sounds like a read. At `main/session-send.js:4632–4675,6597–6639`, it can advance a first-run notice, resize a pane or walk a multi-question dialog. It belongs with operations requiring a current target.

#### The implementation I would accept

1. Keep the server listening, the file watchers, accumulated changed names, daemon links, live pane identity, provider-link bookkeeping, inbox ownership checks, existing file-serving ability and watchdog.
2. Suspend expensive history reconstruction and background scans during a genuinely idle period. A connected client, outstanding send, queued operation, resume follow-up or active resource requiring current state prevents entry into that period.
3. Give the transition back to active operation a new generation and one shared refresh promise. Flush outstanding watcher names first. Reconcile missing watches, failed reads and held-open files. Do not let the refresh floor return the previous generation as a successful catch-up.
4. Invalidate the old pending sidebar push. Suppress session-dependent pushes until the current generation has completed.
5. Allow Notes, Tasks, Board, health, identity and unrelated static requests immediately.
6. Require current session identity, ownership, links, live pane mapping and delegated classification before session-dependent answers. Revalidate the actual target at the point of action. If the target is uncertain, refuse that action without guessing.
7. Reconcile the question inbox after ownership becomes current. Observe the existing desktop claim and hook-liveness checks in `providers/ask-inbox.js:88–92,237–243`.
8. If the client leaves during catch-up, release its pending opens and subscriptions. Keep enough state to finish already accepted sends exactly once.

The catalog has useful groundwork at `catalog:app/src/main/sidebar-bridge.js:445–485` and `catalog:app/src/server/compose.js:645–650`. Its `sure()` path checks uncertain targets. It does not remove the need to handle questions, menu discovery, queued operations and pushes explicitly.

I found no implemented phone handler for `worker:close` or terminal workspace/tab closure. They are registered channel names, but the generic unavailable-handler path applies in the inspected server. Desktop closure is at `main/index.js:1558–1560,1648–1651`. Any future phone closure must pass the same target check.

**Proof required:** no session refreshes during a controlled idle interval except the retained reconciliation policy. Then connect a text lookup, a phone and a direct send concurrently after an old session becomes delegated, a different session is resumed, an approval arrives and a pane exits. The first usable list must match a continuously active control. No stale push, misdirected action, duplicate delivery or missed question is acceptable. Compare first-answer latency, including the 20-second lookup deadline and the ordinary warm connection time.

This is worth doing. I would put it behind the catalog's correctness work.

### C2. Short prompts, duplicate metadata and memory flags

**Verdict: accept the shorter transferred prompt. Reject the temporary implementation as production code. Reject global `--optimize-for-size`.**

#### Who needs more than 300 characters

I searched `firstPrompt`, `first_prompt`, `row.meta`, `getSessionMeta`, the preview path and their consumers in the application, shared modules and command-line scripts.

| Consumer | Finding |
|---|---|
| Session rail and its search | `providers/history.js:19–34,199–207` already use the first 300 code points |
| Orchestration matching | `main/index.js:1703–1729,1759–1769` uses the short prompt and overwrites the metadata prompt with it during the join |
| Session descriptions and team activity | `providers/team.js:105–121,523–531,556–559` use the displayed prompt |
| Automatic titles | `providers/title-candidates.js:135–143` deliberately supplies up to 1,200 characters to title generation |
| Session preview | `providers/history-index.js:1143–1155` displays the full stored opening prompt |
| Direct metadata lookup | `providers/history-index.js:1102–1114` returns the long prompt |
| Recent projects | `shared/recent-projects.cjs:5–15` uses `row.meta.start` |
| Team timing and ancestry | `providers/team.js:105,121,573` use `row.meta.mt` and `row.meta.start` |

The lean experiment changes the bulk line to 300 code points and replaces `meta` with top-level `start`, `mt` and `titled`.

That second change breaks existing consumers. It can remove projects from the recent-project picker, change team timestamps and send normal metadata requests back to the index worker. The latter risks recreating an earlier performance failure.

The correct change keeps the long prompt in the index for titles, previews and explicit metadata reads. It transfers the short version in bulk. It preserves the timing fields and reconstructs frequently requested metadata locally without a worker round trip per candidate.

The catalog already implements the prompt split at `catalog:app/src/main/providers/history-catalog.js:398–405,450–456`.

The earlier finding of 39,123 machine-made rows identifies the scale of the issue. It does not establish that nobody opens those rows.

#### My refresh trials

I inspected `run.mjs`, `child.cjs`, `refresh.cjs` and the lean source differences. The supplied scripts directly read the live Harbor configuration. I used the same provider calls and copied cache inputs with profile directories discovered independently, temporary storage under the permitted investigation folder and no daemon access.

I ran the four-refresh, 10.5-second cadence trial in separate plain Node processes.

| Row implementation | Runtime setting | First refresh CPU ms | Next three refreshes, CPU ms | Later private-memory sample, MiB |
|---|---|---:|---|---:|
| Current | Default | 6,000 | 313, 359, 297 | 984 |
| Current | Optimize for size | 5,703 | 579, 452, 624 | 696 |
| Short rows | Default | 4,719 | 703, 562, 578 | 539 |
| Short rows | Optimize for size | 6,407 | 563, 609, 469 | 493 |
| Short rows | Semi-space 4 MiB | 4,985 | 547, 546, 562 | 522 |
| Short rows | Semi-space 1 MiB | 4,874 | 2,328, 531, 516 | 499 |

These are measurements, not matched-memory comparisons. The store changed from 55,506 to 55,507 rows during the runs. The 2,328 ms sample included 1,968 ms in the other-provider listing. Differences in file activity and collection timing are substantial.

I then ran a controlled repeat on the short-row implementation. I suppressed external watcher events in the measuring harness, supplied an empty changed-name set, removed the ten-second floor in the isolated process and timed twelve refreshes of the same 55,508-row list. I excluded the first two from the mean.

| Runtime setting | Mean CPU per warm pass |
|---|---:|
| Default, first run | 189.2 ms |
| Optimize for size | 586.1 ms |
| Semi-space 4 MiB | 214.0 ms |
| Semi-space 1 MiB | 204.7 ms |
| Default, repeat | 176.6 ms |

The two default runs average **182.9 ms**. Optimize-for-size took **3.2 times as much CPU** in this repeat. Four-MiB semi-space cost about 17% more, and one-MiB about 12% more. The small differences need longer confirmation. The optimize-for-size result is large enough to reject as a general default.

At four comparable passes per minute, an additional 403 ms per pass would cost about **2.69 CPU points per program**. That is a derived warning from the controlled workload, not a forecast of production behavior.

There is also a weakness in the original memory trial. `child.cjs` does not start the provider watchers. `provider-history.js:655–668` performs a full walk when there are no watchers. Its three 2.5-second refreshes interact differently with the other index's ten-second floor. Its total processor figures cannot answer what a normal warm refresh costs.

**Conclusion:** the earlier 893-to-640 MiB comparison supports the direction of the data representation change. The saving cannot be assigned entirely to removing `meta`, because both representation changes were made together. Preserve the catalog's implementation and leave runtime tuning out of the main applications.

### C3. Plan usage walks all rollout files

**Verdict: confirmed expense. Neither proposed shortcut is correct as stated.**

The trace is stronger evidence of the file-call burst than of its exact file count.

I regrouped the four `ev-*.txt` files by operation, path and thread. During trace seconds 7–9, desktop main produced:

- 59,312 calls under the rollout stores.
- 52,274 calls ending in ordinary `.jsonl` paths.
- 6,632 calls naming the compressed-data stream.
- **9,401 distinct ordinary rollout paths**, across five homes.
- 16,094 ordinary rollout opens on the four file-pool threads.

Repeated operations on the same path and compression-related stream names explain why a count of around 16,000 cannot be presented as distinct transcripts.

The desktop recorded 2,417 processor samples in trace second seven alone. Its four file-pool threads accounted for 1,393 samples in the two-second burst. This is direct evidence that file-pool work becomes important during a sweep, even though the quieter thread samples in round 1 showed little of it.

`providers/plan-usage.js:109–130` walks dated directories, stats every matching ordinary rollout and sorts by modification time. `readRolloutSample:133–168` then compares usage event timestamps across the newest eight.

There are three separate routes to this work:

- The desktop usage meters, with their five-minute interval in `providers/codex-usage.js:13,40–54`.
- Team usage refreshes, independently timed at `providers/team.js:34,454–456`.
- The explicit plans request at `providers/plan-usage.js:693,697–724`.

The supplied counter log contains large desktop bursts at 21:51:14–15 and 21:51:23. It does not prove which caller caused each.

**Counterexample:** I created nine isolated rollout files. Eight were in a newer day directory. I appended the newest valid usage event to the oldest file, without delivering a watcher notification.

The cached eight excluded the resumed file. The actual `readRolloutSample` returned its newly written usage figure. Both walking from the latest day and trusting the unchanged held list would have returned an older answer.

Other differences matter:

- `provider-history.js:43,550–574,822–823` includes a different filename grammar, archived sessions and packed logs.
- The usage reader accepts ordinary `rollout-*.jsonl` files without requiring a valid session UUID.
- The usage reader discovers additional homes and refuses to sample a store shared by two accounts (`plan-usage.js:73–104,697–709`).
- A still-open writer can change without a watcher notification.

**Build first:** share concurrent identical usage requests across the desktop's callers. Reuse the existing authoritative eligibility, home separation, sampling and freshness rules.

**Investigate next:** a cheaper authoritative modification-time enumeration. Keep the existing reader as the comparison oracle. Do not substitute a history snapshot unless its completeness and timestamps have been established for the requested reading.

One 1.5–2.4 second sweep every five to six minutes costs roughly **0.42–0.80 points**. Two independent sweeps can cost more. The measured opportunity is substantial, but I would award no guaranteed processor saving before proving how many calls overlap and which replacement produces identical answers.

### C4. The day-folder trap

**Verdict: confirmed. Replace the full walk with a targeted folder reconciliation. Do not ignore `change`.**

I reran both supplied trials with temporary directories redirected into the permitted investigation folder.

| Operation | Rollout-related stat calls in my 200-file trial |
|---|---:|
| No change | 1 |
| Append to an existing session | 2 |
| Create a new session | 2 |
| Append to that new session | 202 |

The separate watcher test reported a day-folder `change` during an append. A new day produced a `rename` for the day and a `change` for its parent month.

This disproves the stronger claim that the expensive walk happens exactly when every new session is created. The collateral directory notification can arrive later.

The code discards `eventType` at `providers/provider-history.js:305–310`. `noteCodexEvent:327–332` marks every short folder path as requiring complete rediscovery. `refreshKnown:653–668` then walks every configured provider root.

I also injected a single folder-change notification into a small isolated provider. With no file notification, the provider returned nine rows. After the folder notification it returned ten. Ignoring that event would have lost the new row.

**Smallest correct change:** retain the directory path and reconcile its own membership.

- For a day folder, list that day, compare filenames and stat new or changed candidates.
- For month and year changes, compare child folder membership and descend only into affected branches.
- Process both event types.
- Retain the complete fallback for nameless events, lost watches, root replacement and refused reads.
- Preserve the previous rows on temporary refusal and retry.

A populated directory moved into place, a directory disappearing, a restored older session, a missed filename notification and a transient refusal must all produce the same list as the complete walk. The normal append and ordinary new-file cases must avoid inspecting unrelated roots.

**Amount:** measured amplification from 2 to 202 checks in the fixture. No reliable events-per-hour count was obtained. During my refresh trials a provider listing cost 1.968 seconds as the row count changed, consistent with the problem but insufficient to identify its cause conclusively.

The catalog branch still contains the folder-event logic. This repair survives the catalog.

### C5. Question polling

**Verdict: reject replacement with terminal-output-only notification. Keep the existing answer deadlines.**

The current intervals are 700 ms for two terminal providers and 2,000 ms for the other (`renderer/stage/AskCard.jsx:219,242–258`, `web/src/ask/AskCard.jsx:70–89`).

Ten eligible 700 ms windows generate at most 14.3 ordinary question polls per second. Actual rates fall with slower responses, different providers, hook-owned forms and read-only windows. The 23-per-second figure corresponds approximately to sixteen eligible windows, or additional screen consumers.

A question's state can change through all of these:

- A request file, desktop claim, answer file, decline, hook exit or request expiry.
- The desktop's heartbeat expiring or returning.
- A transcript append, replacement or previously incomplete question record becoming readable.
- A different pane or session being linked, a session being cleared, or a provider identity becoming known.
- A working or blocked hint changing independently of terminal output.
- A terminal resize or raw-terminal ownership change.
- A key sent by the desktop, phone, another session or an answer-sheet walk.
- A previous failed discovery becoming eligible for another attempt after ten seconds.
- A notice that requires the existing poll to advance it.
- A missed event, disconnection or lost observer.

The relevant paths are `providers/ask-inbox.js:88–92,145–220,237–243`, `main/index.js:1369–1386`, `main/session-send.js:1344–1386,4632–4675,6248,6534,6597–6639`.

Opening an observer for every normally unobserved terminal can also introduce a new expense. The keeper currently avoids encoding output frames when nobody observes them.

**Better experiment:** maintain a screen revision in the keeper, increment it on output and resize, and allow the ordinary poll to request a compact unchanged-screen response. Retain independent transcript, hook, identity and retry checks. Preserve the existing two-view read and invalidation after input.

The old screen-payload experiment supports smaller responses. It does not establish a worthwhile processor saving. Give this zero budget credit until measured.

### C6 and round-one finding 17. The zero-filled daemon records

**Verdict: the repeated reads are real. The proposed watch-only state cache is unsafe.**

I independently regrouped the trace by complete state-file path.

| Group | Distinct records | Opens | Read events | Query-information events |
|---|---:|---:|---:|---:|
| Records that repeatedly produced content reads | 19 | 738 | 797 | 369 |
| Records with no captured content reads | 24 | 607 | 0 | 606 |
| Total | 43 | 1,345 | 797 | 975 |

This corrects two points in the attack.

First, the trace covers 43 distinct state-file paths, with 24 in the healthy-looking group. I cannot reproduce the reported 358 opens on readable records.

Second, the 84-per-second figure is a rate of **opens**, counting the 1,345 state-path `FileIoCreate` events over the nominal sixteen seconds. It is not 84 content reads per second. The trace contains 797 state-file read events, roughly 50 per second. Some files produce more than one read event per open.

The trace does not contain the file contents. I accept the independent observation that the 19 records contain zeros. I did not inspect the running service's store.

`daemon/daemon.js:207–215,260–275,658–660` enumerates the records. `daemon/state-cache.js:42–50` caches valid text but deliberately discards failed parses.

**Safest treatment:** preserve every original record and the valid-record cache. Add a narrowly scoped negative result for confirmed all-zero contents.

- Only recognize a nonempty file whose complete contents are zero.
- Obtain a stable identity, size and write-time stamp. A changed file during the read remains unclassified.
- Return the same invalid-record result while that exact stamp remains unchanged.
- Continue checking the stamp on every existing read path.
- Retry periodically even with the same stamp, so an unusual in-place repair cannot be forgotten.
- Invalidate immediately on replacement, removal or a changed stamp.
- Leave arbitrary malformed text, partial writes and access failures on their present retry path.
- Never invent an exit, terminate a keeper, delete a file or remove a session based on the failed parse.

A separate maintenance operation could preserve and quarantine independently verified abandoned records. I would not make that a prerequisite for the optimization.

`app/test/daemon/state-cache.test.js:73–89` explicitly expects ordinary malformed text to be reread. Preserve that test and add fixtures for zero-filled records, repaired contents, same-size replacement, a recycled file ID, denied access and a resumed writer.

The 19 records account for all captured state-file content reads and about 55% of opens. Their recoverable processor share remains unmeasured. The daemon's entire 2.21 points cannot be charged to them.

### C7. Smaller keeper heaps

**Verdict: withdraw both published savings estimates pending a complete keeper trial.**

I repeated the memory experiment using the installed Electron 37.10.3 runtime in Node mode, the same terminal modules, a 200×50 model and 4,000 generated lines.

The existing `keeper-weight.mjs` queues 4,000 individual asynchronous writes and samples after fifteen seconds. `daemon/screen.js:90–92` serializes those writes. The trial never awaits completion.

On this machine the writes were still pending at fifteen seconds.

| Trial | Default private MiB | Semi-space 1 MiB | Difference |
|---|---:|---:|---:|
| Fifteen seconds, first pair | 33.89 | 30.15 | 3.74 |
| Fifteen seconds, second pair | 32.96 | 30.01 | 2.95 |
| Confirmed full model, first pair | 34.61 | 33.18 | 1.43 |
| Confirmed full model, second pair | 33.46 | 33.38 | 0.08 |

For the completed-model comparison I batched twenty generated lines per write, awaited the write chain, confirmed 2,000 scrollback lines and confirmed that the final generated line was present. Both variants then waited the same additional interval.

The smaller semi-space also used more CPU in both completed-model pairs, although the intervals were too short to quantify a production penalty.

The evidence supports neither my earlier 240–480 MiB alternative-runtime estimate nor a dependable 100 MiB flag saving. The completed screen-model difference averaged only 0.755 MiB, equivalent to roughly 18 MiB across 24 keepers in that fixture.

The unexplained difference between the model-only process and the roughly 52.5 MiB live keeper remains important. The trial lacked a real PTY, active pipe clients, the job object, persisted configuration and an extended output history.

I would leave the runtime and flags unchanged.

### C8. Full session-list reconstruction

**Verdict: real expense. The catalog reduces it but does not end it.**

The current bridge at `main/sidebar-bridge.js:558–598` builds new arrays and maps. The two-list trial does not include the whole bridge, all background linking, display publication or rendering. It also cannot establish that every millisecond in a list call belongs to copying and sorting.

My controlled short-row trial measured approximately 183 ms per warm list pass. The ordinary cadence trial showed substantial variation. At four or six passes per minute, 183 ms represents 1.22 or 1.83 CPU points in one program.

I checked the actual catalog branch.

- `providers/history-catalog.js:398–432` sends changed and removed rows with a revision.
- `providers/history.js:146–164` updates the resident row map, then `currentRows()` sorts all retained rows.
- `sidebar-bridge.js:762–791` asks for the home map, calls `currentRows()` again after the other provider returns, copies rows with home assignments, applies names and rebuilds `historyById`.
- `sidebar-bridge.js:511` still asks the separate delegation worker to scan the resulting list.

The second `currentRows()` protects against a newer individual lookup arriving while the other provider was being read. Simply deleting it could return older results.

**Smallest subsequent change:** cache the ordered rows by actual row revision, reuse the same order when no intervening lookup changed it, and version the home map. Then measure the remaining merge and delegation traffic before introducing a larger incremental structure.

The catalog's own `CATALOG.md:134` deliberately deferred the full incremental main-thread implementation. Its decision to defer was reasonable at the measured duration. Recheck the duration after bringing the branch current.

Do not build a competing full incremental list on the current branch.

## B. Answers to the attack on round 1

| Point | Answer |
|---|---|
| Catalog figures | **Accept.** The old comparison is genuine. The short-row experiments support the direction. Applying the same processor saving to two programs after resting the phone server was too optimistic. |
| Duplicate orchestration builds | **Confirmed.** The four pairs remain direct evidence. Preserve the trailing refresh for genuine changes and replace per-workspace timers with one shared schedule. |
| Damaged records | **Accept with corrections.** The 19 repeatedly read records are visible in the trace. My regrouping finds 24 other state paths and 607 opens, with no captured content reads on those paths. |
| 1. Whole-store rediscovery | **Accept.** My clearance was too broad. I verified the ordinary named-history path but missed the independent plan-usage sweep and the directory event that requests complete rediscovery. Both are real. |
| 2. Phone-server idle work | **Accept the larger opportunity.** Keeping watchers while suppressing repeated reconstruction is viable. The original backend decision also warned explicitly about stale actions. Retaining names alone does not resolve that danger. |
| 3. Double-counted catalog saving | **Accept.** I now count one desktop processor saving after the phone server rests. Its memory comparison remains relevant to both resident programs. |
| 4. Lighter keeper runtime | **Accept and withdraw my estimate.** The same-runtime comparison is better evidence than my module-only runtime estimate. My completed-screen trials also weaken the proposed one-MiB semi-space saving. |
| 5. Findings 5, 11 and 12 overlap the catalog | **Accept in part.** The catalog removes the complete history-ID transfer. Full home-map transfer, repeated sorting, the delegation-worker input replacement, team ancestry indexing and sub-session decoration survive. Their separate savings remain unproved. |
| 6. Findings 13, 15, 19 and 20 are too small | **Accept for this build.** I would retain the workflow concern as a conditional reliability issue because it performs synchronous filesystem operations on desktop main. It has no demonstrated place in the savings total. Drop the other three from the current plan. |
| 7. Renderer attribution | **Accept the measurement objection.** I also retain finding 6, the measured attention calculation. The component and geometry findings require a rendering trace before implementation. |

The renderer experiment that settles findings 6–8 is an isolated replay of identical timestamped transcript updates at 1, 4, 10 and 16 tiles. Record browser main-thread tasks, React commits, renders by tile ID, forced-layout call sites, style, layout, paint invalidation rectangles, raster work, compositor work and process CPU. Repeat with only the proposed callback changes, then only the geometry changes. Compare reply visibility, scroll positions, input delay and the cumulative processor difference.

A JavaScript sample attributed to `clientHeight` establishes where the browser was asked for geometry. It does not establish which earlier operation made the layout necessary.

## C. The agreed build list

I verified the branch separation with `git rev-list --left-right --count HEAD...catalog`. The inspected main line is `9f48728a`. It has 102 commits absent from the catalog branch, which has 19 absent from the main line.

The catalog requires integration and renewed comparison before its earlier measurements become a release claim.

**M** means measured cost or measured comparison. **D** means a saving derived from those figures. **G** means a planning guess. A zero means zero credit, even where an opportunity exists.

| Order | Change and files | CPU points saved | Private MiB saved | Overlap | Risk and proof |
|---:|---|---:|---:|---|---|
| 1 | One orchestration summary timer and debounce. `main/index.js`, `providers/delegate.js` | 0.40 G, 0.46 M candidate | 0 credited | Independent scheduling cost | Low. Four scheduled builds in four ticks, plus a genuine mid-build mutation |
| 2 | Parse delegation commands and build root indexes once per pass. `providers/delegations.js`, `delegations-worker.js` | 0.12 G | 0 credited | Repeated matching survives catalog | Low. Identical ownership, groups and ambiguity results |
| 3 | Avoid unused configuration reads for team usage. `providers/team.js`, `usage.js` | 0.07 G | 0 credited | Independent of rollout discovery | Low. Same account, percentages, expiry and reset behavior |
| 4 | Special-case confirmed zero-filled records while retaining stamp checks. `daemon/state-cache.js`, `daemon.js` | 0 credited, 797 read events M | 0 | Separate daemon release | Medium. No stale answer after repair, replacement or refusal |
| 5 | Reconcile reported day folders locally. `providers/provider-history.js` | 0 credited, 202-to-2 checks M in fixture | 0 | Repair must survive branch integration | Medium. Same inventory through moves, held-open writes, refusal and lost watches |
| 6 | Share equivalent plan-usage requests and prove a cheaper complete enumeration. `providers/plan-usage.js`, `codex-usage.js`, `team.js` | 0 credited, 0.42–0.80 D per sweep cadence available | 0 | Independent of ordinary history refresh, shares some folder work with row 5 | Medium. Exact newest eight, old resumed files, compressed and shared stores, identical usage answers |
| 7 | Bring the catalog current, preserve long prompts at source and adopt compact bulk rows. `providers/history-catalog.js`, `catalog-thread.js`, `catalog-store.js`, `history.js`, `sidebar-bridge.js` | 3.03 D desktop, conditional on row 8 | 590–804 D across two programs | Includes C2 and much of C8. No separate prompt credit | Medium–high. Same answers and guards, two programs, startup, migration, crash and refused-read comparison |
| 8 | Rest expensive phone work with no dependent clients, then complete a fresh generation before session answers. `server/compose.js`, `transport/ws.js`, `main/sidebar-bridge.js`, history providers | 4.00 G during disconnected operation | 0 credited | Counted against the original phone workload. Includes the phone share of catalog CPU and unused projections | High. Reconnect race, direct send, text routing, prompt ownership, stale panes, simultaneous clients and no late first answer |
| 9 | Measure remaining full sorts, home-map copies and delegation transfers on the integrated engine. Change only demonstrated repeats. `providers/history.js`, `sidebar-bridge.js`, `delegations.js` | 0 credited | 0 credited | Residual work after rows 7–8 | Medium. Same revision, order, row membership, previous-generation recovery and link results |
| 10 | Measure browser rendering under repeated updates. Fix the dominant confirmed cause. `renderer/index.jsx`, `stage/Stage.jsx`, `SessionTile.jsx`, `ReplyTools.jsx`, `use-conversation-scroll.js` | 0 credited | 0 credited | Separate renderer workload | Medium. Equal appearance, anchoring, input and reply latency with less CPU |
| 11 | Reuse history discovery for Files and retain current existence checks. `providers/artifacts.js`, desktop and server composition | 0 credited, about 82,870 historical startup checks D | 0 credited | Wait for catalog inventory and reader progress | Medium. Same artifacts, deletion visibility, first window latency and allowlist |
| 12 | Measure compact screen replies at the existing question cadence. `daemon/screen.js`, `keeper.js`, `main/session-daemon/client.js` | 0 credited | 0 credited | Replaces C5's output-only proposal | Medium. Byte-equivalent requested views, suggestion modes, notice advancement and no late question |

Rows 1–6 can be developed independently of the catalog. Row 4 belongs in the next controlled daemon release. Rows 7–8 should retain separate comparison gates so that a wrong answer has one identifiable cause.

Rows 9–12 are conditional on measurement. They are not commitments to introduce additional machinery.

### Totals with the catalog

Using the original ten-window baseline and a disconnected phone server:

| Component | CPU points | Private MiB |
|---|---:|---:|
| Three small independent fixes | 0.59 | 0 credited |
| Desktop catalog saving | 3.03 | 295–402 |
| Phone server resting, including its overlapping catalog CPU benefit | 4.00 | 295–402 from its catalog |
| **Planning total** | **7.62** | **590–804** |
| **Share of original Harbor** | **15.6%** | **11.4–15.6%** |

**Confidence: medium on reaching approximately 10%, lower on reaching 15%.** The catalog comparison predates the 102 intervening main-line commits. The phone saving is an estimate of removable recurring work, and the original catalog memory report needs renewed private-byte measurements.

For a phone server active half the time, the corresponding arithmetic is different. If the active phone gets the earlier 3.03-point catalog benefit and the idle phone saves 4.00 points overall, its average benefit is 3.52 points. The whole-program estimate becomes 7.14 points, or 14.6%. This assumes comparable application activity during both periods.

### Totals without the catalog

There are two distinct cases.

| Case | CPU points | CPU reduction | Private MiB | Memory reduction |
|---|---:|---:|---:|---:|
| Independent fixes plus a separately proven safe idle mode | 4.59 | 9.4% | 0 credited | 0 credited |
| Same, plus a temporary correct implementation of C2 | 4.59 | 9.4% | About 506 D | 9.8% |

The 506 MiB figure comes from the earlier same-runtime short-row comparison, 253 MiB in each program. The temporary change would need to preserve metadata consumers and demonstrate the result separately.

I would **not** build that temporary implementation if catalog integration proceeds now. It duplicates work and still leaves the old storage limit.

If idle mode waits for the catalog as recommended, the earlier independently credited processor savings are only **0.59 points, or 1.2%**. C3, C4 and the damaged records may move that number further, but the current evidence does not establish by how much.

Neither no-catalog case permits an honest announcement that both targets have been reached.

## What both investigators should drop

- **Global optimize-for-size.** The controlled repeat made the short-row refresh substantially more expensive.
- **Global smaller semi-spaces.** The measured memory benefit does not yet justify the processor and latency tradeoff.
- **Switching keeper runtimes.** No matched full-keeper experiment supports the proposed savings.
- **A guaranteed 100 MiB from keeper flags.** The original test sampled unfinished writes.
- **Trusting the cached eight rollout timestamps.** A resumed older file can displace them without the cache knowing.
- **Walking only recent day directories.** The same resumed-file counterexample defeats it.
- **Ignoring directory `change` events.** A folder event can be the only evidence of membership changes.
- **Terminal-output-only question discovery.** Questions and their ownership change independently of terminal output.
- **Watch-only daemon state.** An unreported change can leave a wrong answer.
- **Deleting zero-filled records automatically.** File contents alone do not establish process death or safe removal.
- **Another independent incremental history engine.** The catalog already contains the substantial storage and row-transfer work.
- **Separate credit for every history optimization.** Their costs overlap each other and the catalog.
- **Skipping phone payload construction as a standalone project.** Include it in idle mode.
- **Heartbeat filtering, terminal package splitting and phone cache rewrites in this release.** Their demonstrated savings are too small.
- **Removing the daemon watcher or combining keepers.** These change the failure behavior for little evidenced return.
- **Calling the private-memory difference a leak.** The available captures do not establish retained ownership.
- **Calling all unattributed browser time rendering waste.** The native work has not been sufficiently identified.

## Remaining disagreements and the measurement that settles each

| Disagreement | My position | Decisive measurement |
|---|---|---|
| C1 saves 5–7 points | Four points is a reasonable disconnected planning figure. Seven is unsupported by the longer record | Two otherwise identical servers on the same replay, one resting, with connected time and catch-up CPU included |
| C1 can precede the catalog safely | Possible with a separate complete action barrier, but implementing it twice is avoidable | Connect during an incomplete refresh with an old session newly delegated. Attempt direct send, resume, menu action and hook answer. Compare every result and first-answer time |
| C2 saves exactly 253 MiB per program | Direction credible. Exact amount depends on runtime, metadata representation and heap collection | Four isolated variants separating prompt length and metadata shape, same input and elapsed workload, private bytes recorded after each collection |
| C3 touches 16,000 distinct logs | The supplied burst contains 9,401 distinct ordinary rollout paths | Count unique normalized file paths separately from opens, information queries and compressed-data streams during the next sweep |
| C3 can use the held list directly | The current held list can be stale or have different eligibility | Append a valid newer usage event to an old open log with watcher delivery withheld. Compare selected eight and final plan figures |
| C4 occurs once per creation | The directory event timing varies. My full walk occurred on the next append | Repeat 100 create, append, remove and populated-folder-move sequences while recording event type, filename and resulting stat count |
| C6's readable-record count | The trace contains 24 state paths without content reads and 607 opens on those paths | Group the supplied trace by complete filename and operation, then compare the groups with a contemporaneous copied-store inventory |
| C7 saves four MiB per keeper | The fifteen-second difference is not a settled full-screen measurement | Matched real isolated keepers with identical PTY output, confirmed pending-write completion and one hour of screen requests |
| C8 ends with the catalog | The catalog still reconstructs ordered rows and merged maps | Count sorts, rows copied and bytes transferred during a single changed-session refresh on the integrated branch |
| Renderer callbacks and layout are worth changing | Plausible, still unproved | Identical rendering replay with per-component commit counts and native task attribution, followed by separately measured candidate changes |

The investigation used the supplied reports, trace exports, counters and trial sources, the current checkout, the separate catalog branch and the relevant text-routing source. The real session contents were not quoted. I did not attach to, signal, restart or query any running Harbor component.

Only isolated measurement scripts were written under `C:\dev\harbor\docs\orchestration\2026-12-28-bloat\private\astra\`. The copied trial caches were removed. No product source was built, edited, staged or committed.