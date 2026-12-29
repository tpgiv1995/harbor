| Rank | Finding | Potential CPU saving¹ | Potential private memory saving | Running CPU saving | Running memory saving | Risk |
|---:|---|---:|---:|---:|---:|---|
| 1 | Finish the version 3 catalog already built on its branch | 6.07 points | 590–804 MiB | 12.5% | 11.4–15.6% | Medium |
| 2 | Stop the duplicate orchestration summary builds | 0.40 points | Small | 13.3% | 11.4–15.6% | Low |
| 3 | Parse each delegation command once per pass | 0.12 points | Small | 13.5% | 11.4–15.6% | Low |
| 4 | Stop reading account configuration for team events that need only usage figures | 0.07 points | Small | 13.7% | 11.4–15.6% | Low |
| 5 | Send changes to the delegation worker instead of replacing its input | 0.2–0.6 points | Unmeasured | 13.7% | 11.4–15.6% | Medium |
| 6 | Stop rebuilding the entire attention map on a single conversation update | 0.2–0.4 points | Unmeasured | 13.7% | 11.4–15.6% | Medium |
| 7 | Stop invalidating every window's component memoization | 0.1–0.5 points | Unmeasured | 13.7% | 11.4–15.6% | Medium |
| 8 | Remove redundant conversation geometry reads and layout work | 0.2–1.0 points | Unmeasured | 13.7% | 11.4–15.6% | Medium |
| 9 | Return only the terminal text the caller requested | 0.1–0.5 points | Small | 13.7% | 11.4–15.6% | Medium |
| 10 | Eliminate the full transcript-store walk behind Files | Workload dependent | Unmeasured | 13.7% | 11.4–15.6% | Medium |
| 11 | Avoid sending the complete home map and complete ordering on every refresh | 0.1–0.4 points | Unmeasured | 13.7% | 11.4–15.6% | Medium |
| 12 | Stop rebuilding history-derived indexes for every consumer | 0.1–0.5 points | Unmeasured | 13.7% | 11.4–15.6% | Medium |
| 13 | Stop the workflow strip's unnecessary reads and empty renders | Workload dependent | Small | 13.7% | 11.4–15.6% | Low–medium |
| 14 | Skip phone payload construction when nobody can receive it | Small when disconnected | Small | 13.7% | 11.4–15.6% | Low |
| 15 | Suppress inbox scans caused by Harbor's own heartbeat | Small | Negligible | 13.7% | 11.4–15.6% | Low |
| 16 | Remove duplicate background and provider cache saves | Mostly disk and allocation | Unmeasured | 13.7% | 11.4–15.6% | Medium |
| 17 | Stop repeatedly opening permanently damaged daemon records | Conditional | Negligible | 13.7% | 11.4–15.6% | Medium |
| 18 | Reduce unnecessary process-table snapshots | Up to about 0.65 points from the timer | Small | 13.7% | 11.4–15.6% | Medium–high |
| 19 | Load the browser terminal package on first use | Startup only | Unmeasured | 13.7% | 11.4–15.6% | Low–medium |
| 20 | Avoid rewriting unchanged phone caches | Phone and network dependent | Small | 13.7% | 11.4–15.6% | Low |
| 21 | Run keepers with a lighter compatible runtime | Unmeasured | Possibly 240–480 MiB | 13.7% | 11.4–15.6% | High |
| 22 | Share the expensive history and background work between programs | Possibly 2–5 points | Possibly 100–300 MiB | 13.7% | 11.4–15.6% | High |
| 23 | Remove the separate watcher process or relax session survival requirements | Near zero | 26 MiB or more | 13.7% | 11.4–15.6% | Owner's decision |

¹ One CPU point means 1% of one processor thread. The running totals are a **planning estimate**, not an achieved result. Row 1 extrapolates a previous measured comparison to two programs. Rows 2–4 are conservative guesses from distinct sampled costs. I have credited nothing else because of overlap, uncertain workload or missing measurements. All unqualified potential CPU savings in the table are guesses.

**The target is plausible. It is not proved.** The catalog is the only existing comparison large enough to support both targets. Without it, this investigation has found worthwhile work but has not established another 10–15% reduction.

## Baseline and the missing processor time

I summed the individual records in `C:\dev\harbor\docs\orchestration\2026-12-28-bloat\private\inputs\who1.json`. I used private committed memory for the memory goal. Summing working sets would count shared pages repeatedly.

| Process | CPU points | Private MiB | Working set MiB | Read operations/s | Read MiB/s | Handles | Threads |
|---|---:|---:|---:|---:|---:|---:|---:|
| Desktop main | 18.86 | 1,381 | 1,215 | 212.2 | 1.351 | 1,149 | 52 |
| Renderer | 13.02 | 326 | 402 | 228.2 | 0.065 | 488 | 39 |
| Phone server | 8.65 | 1,622 | 1,328 | 8.2 | 0.285 | 282 | 15 |
| Graphics | 4.49 | 282 | 205 | 120.7 | 0.253 | 884 | 119 |
| Session daemon | 2.21 | 231 | 174 | 137.7 | 0.328 | 303 | 14 |
| 24 keepers | 1.50 | 1,260 | 2,363 | 135.5 | 0.007 | 5,544 | 266 |
| Daemon watcher | 0 | 26 | 96 | 0.1 | 0 | 206 | 10 |
| Network utility | 0 | 14 | 99 | 0 | 0 | 349 | 18 |
| Crash handler | 0 | 11 | 94 | 0 | 0 | 216 | 6 |
| **Total, 32 processes** | **48.73** | **5,153** | **5,977** | **842.7** | **2.289** | **9,421** | **539** |

The 10–15% targets are **4.87–7.31 CPU points** and **515–773 MiB**.

I excluded agent executables, their helpers and console hosts. The capture does not establish which of the 265 console hosts belong exclusively to Harbor. The read counters include pipes and other I/O. They cannot be reported as physical disk traffic.

### Where the processor time goes

The supplied profiles and the process snapshot were taken at different times. Subtracting one from the other would give a misleading answer.

I collected two additional read-only Windows thread counter samples, lasting 44.08 and 51.03 seconds. The second also read thread descriptions, context-switch counters and process I/O counters. Neither sample attached an inspector, opened a Harbor socket or requested anything from Harbor.

| Process | Original CPU | Later 44 s | Later 51 s | Significant thread costs in the 51 s sample |
|---|---:|---:|---:|---|
| Desktop main | 18.86 | 11.20 | 12.00 | Browser main 6.19, four similarly started unnamed threads 2.54, three other substantial unnamed threads 1.99, file pool 0.74 |
| Phone server | 8.65 | 5.71 | 7.20 | Main 2.76, two application workers 2.05, four V8 workers 2.24, file pool 0.15 |
| Renderer | 13.02 | 4.18 | 4.38 | Renderer main 2.27, compositor 0.71, child I/O 0.34, foreground workers about 1.0 |
| Graphics | 4.49 | 1.17 | 1.38 | Compositor 0.46, vertical synchronization 0.37, child I/O 0.24, remaining threads about 0.31 |
| Daemon | 2.21 | 2.48 | 2.02 | One thread 1.87, of which 1.26 was kernel time |

**The phone measurement settles a substantial part of the question.** Of its 7.20 CPU points, 4.44 were outside its main thread. Its V8 workers consumed about as much processor time as its two application workers together. File-pool work was small during this sample. Allocating, copying and collecting large object graphs is a stronger lead than another blanket effort to replace asynchronous file calls.

The desktop's four similar threads consumed 1,298 ms in 51 seconds. They began together about 100 ms after the process started. Their behavior resembles the phone server's V8 workers, but their Windows thread descriptions were empty. I cannot assign them conclusively to garbage collection, compilation or another engine service. The desktop's named file workers made about 7,100 context switches, despite consuming only 376 ms of CPU.

The daemon's kernel time is consistent with frequent pipe connections, state-file queries and process-table snapshots. I measured one of those costs independently in finding 18.

### What the supplied profiles actually establish

I reconstructed the call trees and summed the sample intervals. I also examined the first interval separately.

| Profile | Reported non-idle | Non-idle after excluding first sample | Interpretation |
|---|---:|---:|---|
| Desktop main | 5.25% | 4.80% | Genuine recurring orchestration and history work |
| Team worker | 0.10% | 0.07% | Small during capture |
| Delegation worker | 0.95% | 0.90% | Repeated command parsing and linking |
| History worker | 1.15% | 0.91% | Whole-list operations survive the delta protocol |
| Renderer | 14.88% | 14.68% | Most non-idle samples are native or unattributed |
| Phone main | 1.02% | 0.12% | Almost no useful application work sampled |
| Phone worker 1 | 0.54% | About 0.005% | No application frames |
| Phone worker 2 | 0.14% | About 0.005% | No application frames |

The desktop main's first sample charges **204 ms to `listSessions`**. That single sample accounts for most of its apparent dominance in `top.mjs`. The phone's first intervals were 183, 108 and 28 ms. Both phone worker profiles have only three nodes. Treating these intervals as ordinary execution would put the cost of starting the profiler against whichever frame happened to be sampled first.

The renderer supplies an independent check. Its own metrics over 45.584 seconds show:

- 12.285 seconds of process CPU, or **26.95 points**.
- 7.439 seconds of main-thread CPU, or **16.32 points**.
- 1.707 seconds of script execution.
- 968 ms of layout and 180 ms of style recalculation.
- 356 layouts and 343 style recalculations.
- 4.231 seconds in other task work.
- 4,989 more event listeners, 792 more nodes, and 2.03 MiB less used JavaScript heap at the end.

The renderer was much busier during profiling than during the original process snapshot. Its 10.19% `(program)` samples are not proof that a particular React component or animation caused the expense. The listener increase deserves a repeat measurement. The falling used heap makes a leak diagnosis from this capture premature.

### What the memory numbers establish

| Process | Supplied used heaps | Total used heap | Private memory | Difference |
|---|---|---:|---:|---:|
| Desktop main | 368 + 273 + 22 + 6 | 669 MiB | 1,381 MiB | 712 MiB |
| Phone server | 463 + 350 + 28 | 841 MiB | 1,622 MiB | 781 MiB |
| Renderer | About 44 MiB | 44 MiB | 326 MiB | 282 MiB |

The difference includes unused committed heap space, native allocations, backing stores, stacks, engine data and other process memory. The measurements are also separated in time. None of these differences is a measured leak or a recoverable amount.

The two history workers alone held **623 MiB of used JavaScript heap**. The two main threads held **831 MiB**. Those are the strongest memory leads.

## Findings

All source locations below are relative to `C:\dev\harbor\`. The checkout identified itself as `9f48728a` during the investigation. I inspected the catalog branch separately with read-only Git commands. The source references describe the checkout unless explicitly marked otherwise.

### 1. The catalog is already the largest demonstrated saving

**Cost and cause.** `app/src/main/sidebar-bridge.js:558–598` requests the history list and home map, makes new rows, lists the other providers, joins everything and rebuilds the lookup map. `app/src/main/providers/history-index.js:811–850,904–917` retains serialized rows alongside the index and constructs the complete winning order. `history.js:19–34,179–197` retains parsed rows including the long prompt in `meta`. The phone server starts the same pipeline in `app/src/server/compose.js:208–256,754–759`.

Every retained transcript contributes to this expense, whether its conversation is open or closed.

**Amount.** Measured previously on the same machine, recorded in `catalog:docs/orchestration/2026-12-26-backend/CATALOG.md:218–227`, final implementation `2b7a4231`.

| Measurement | Existing engine | Catalog |
|---|---:|---:|
| Three CPU readings | 10.3, 10.0, 9.2 | 6.5, 7.0, 6.9 |
| Memory | 1,306–1,364 MiB | 962–1,011 MiB |
| Three list-ready times | 8.2, 6.4, 8.6 s | 1.2, 1.3, 1.4 s |

The mean processor difference is 3.03 points per tested engine. The conservative memory difference is 1,306 − 1,011 = 295 MiB, with an outer difference of 402 MiB.

**Derived scenario:** two comparable engines save 6.07 points and 590–804 MiB. The desktop and server have different runtime overheads and workloads. The prior report labels its measure “memory” without specifying the counter in that final table. This extrapolation must be checked against private bytes before accepting it.

**Smallest change.** Finish the existing catalog work and its comparison gate. Do not implement a competing intermediate index. Its long-prompt change alone previously reduced the main row footprint from 221 to 103 MiB per program (`CATALOG.md:133`).

**Breakage and proof.** Preserve lookup by ID, unseen machine-made session protection, titles, links, provider ancestry, refused-read recovery, ordering and live status. Compare the same frozen store through both programs. Measure first usable list, first selected conversation, warm refreshes and memory after a long run. The first migration has a documented temporary cost of 15–30 CPU points and 0.8–1.5 GB read per minute.

**Confidence: high** in the earlier comparison, medium in the two-process saving. A paired current workload showing less than 295 MiB per program, substantially lower CPU savings, or changed answers would disprove the estimate.

**Version 3 coverage.** Directly covered. There is an important difference between the supplied design and the later branch. The implemented catalog uses separate databases, deliberately postpones the incremental main-thread map, and does not eliminate the second scan (`CATALOG.md:134,139`, `catalog:app/src/server/compose.js:228`).

### 2. The orchestration summary timer does the work twice

**Cost and cause.** `app/src/renderer/index.jsx:1091–1107` requests summaries for the open workspaces. `app/src/main/index.js:1833–1854` attaches one queue watcher per workspace. `providers/delegate.js:631–648,698–711` gives each watcher its own ten-second interval and two-second debounce. All call the same producer.

`app/src/shared/single-flight.cjs:17–43` deliberately schedules a trailing run when another request arrives during the first. Timers created together therefore cause a second complete build. Each build calls `listQueues`, filters the history, joins candidates and reads events (`main/index.js:1669–1782,1815–1830`).

**Amount.** Measured in the desktop profile. The history lookups came in pairs starting at approximately:

| First call | Second call |
|---:|---:|
| 8.512 s | 8.575 s |
| 18.519 s | 18.591 s |
| 28.518 s | 28.577 s |
| 38.582 s | 38.666 s |

The second sets of sampled orchestration work account for about 209 ms in 45.37 seconds, or 0.46 CPU points. All sampled orchestration work together accounts for about 537 ms, or 1.18 points. I also drove the existing single-flight function in isolation with four bursts of ten simultaneous requests. It ran the producer eight times.

With ten distinct workspaces, the existing arrangement schedules 60 interval callbacks and as many debounce callbacks per minute, before file events. Desktop only. Planning credit 0.40 points.

**Smallest change.** Give the summary subscription one periodic refresh and one shared debounce. Keep the workspace filename filters. Use one directory watch for queue files when they share a directory. Retain the trailing run for a genuine mutation during a build. Remove the duplicate initial delivery through both broadcast and the invocation result. Compute `needsFinished(session)` once at `main/index.js:1736,1742`.

**Breakage and proof.** The trailing run protects changes that arrive during an asynchronous read. The summary also has an independent completion-expiry deadline. Test ten workspaces over four ticks, expecting four scheduled builds, then change a queue during the third build and require another build. Exercise lane reuse, prefix-matching titles, late completion and watcher failure. Relevant tests include `app/test/providers/delegate.test.js`, `delegate-title-claim.test.js` and `delegate-codex-workers.test.js`.

**Confidence: high.** If independent queue writes caused those four precisely repeated pairs, the timer saving would be smaller. Count timer-originated and file-originated requests separately.

**Version 3 coverage.** No. The catalog can reduce the cost per build but does not remove duplicate scheduling.

### 3. The delegation worker reparses the same commands

**Cost and cause.** `app/src/main/providers/delegations-worker.js:315–319,365–394` first establishes claims by one provider's parents, then establishes combined claims and sometimes repeats the combined pass. `delegations.js:152–199,204–217` tokenizes commands and reconstructs indexes on each pass. `delegations.js:289–296` also filters the whole dispatch list for each parent.

**Amount.** Desktop worker measured 184 ms under `linkDispatches` in 45 seconds, including 82 ms in `shellWords`. That is 0.41 points, with 0.18 in tokenization. These numbers overlap. The phone worker uses the same implementation, but its sample caught no passes.

An isolated generated case with 12,000 provider roots and 2,000 commands took 11.6–21.9 ms per link pass. That is a scale experiment, not the measured live row distribution. Planning credit 0.12 desktop points, none for the phone.

**Smallest change.** Build the root indexes and an immutable parsed-command map once per `scanRows`. Key parsed commands by task and effective working directory. Clone only the mutable matching result for each ownership pass. Group dispatches by parent once before building groups.

**Breakage and proof.** The multiple ownership passes have a purpose. A claimed child must cease to be a parent when the evidence changes. Preserve exact-ID precedence, ambiguous dispatch windows, nested command shells, fork identity and thread ownership. Instrument `shellWords` in `app/test/providers/delegations.test.js`; require the same groups and links with one parse per identical input within a pass.

**Confidence: high** that the repeated parsing occurs, medium on savings. A count showing almost every parsed command belongs solely to the final pass would lower the estimate.

**Version 3 coverage.** No. The catalog branch still calls the delegation scanner.

### 4. Team activity repeatedly parses configuration to obtain an unused email

**Cost and cause.** `app/src/main/providers/team-worker.js:164–165` emits completed-step and completed-turn events. `team.js:534–540,701–706` refreshes usage on these events and on usage-file changes. `team.js:439–450` keeps percentages, reset times and timestamps. `usage.js:792–804` first calls `readEmail`, which reads and parses the whole account configuration at `usage.js:66–72`.

The team calculation discards the email.

**Amount.** Measured 63.5 ms under `readEmail` in 45 seconds, about 0.14 desktop points. Activity appeared in many separate seconds, inconsistent with a once-per-minute refresh alone. This does not establish the share attributable exclusively to the team path. Planning credit 0.07 points.

**Smallest change.** Let the team request usage figures without display identity. Share an in-flight usage read per account where the manual-refresh policy agrees. Alternatively cache the extracted identity against the correct configuration file stamp.

**Breakage and proof.** Keep the account mismatch and sign-in checks. Test account changes, refreshing tokens, unavailable usage, plan switches and simultaneous activity. Count configuration reads during twenty events from one home. The team ratios and the displayed login must remain correct.

**Confidence: medium–high.** A caller-tagged measurement showing that most reads were legitimate plan-menu or rail reads would reduce the saving.

**Version 3 coverage.** No.

### 5. The delegation worker's resident list is discarded on every history refresh

**Cost and cause.** `app/src/main/sidebar-bridge.js:564–598` creates a new `historySessions` array even when only one file changed. `providers/delegations.js:426–448` uses array identity to decide whether to resend all eligible rows. Every eligible provider log plus the recent or live rows of the other provider are filtered and mapped again. `delegations-worker.js:397–420` replaces its resident array and map.

On the way back, `delegations.js:253–254,330` includes dispatch objects carrying their linked child in the result. The bridge uses dispatch IDs, parent IDs and resume IDs at `sidebar-bridge.js:320–345`, while discarding much of the detailed parent task payload.

**Amount.** Desktop main measured 179 ms under the scan submission path, including 91 ms in worker `postMessage`, during four bursts. That is 0.39 points before receiving, rebuilding maps and collecting garbage.

In a generated 12,000-row input matching the transmitted field shape, serialization occupied 7,620,009 bytes and same-process structured cloning took 15.8–23.2 ms. Ten rows occupied 6,357 bytes. These are illustrative, not actual captured payload sizes.

Potential whole-Harbor saving 0.2–0.6 points across both programs, guessed. No additional credit in the table.

**Smallest change.** Send changed rows, removed IDs, membership changes and a monotonically increasing generation. Reuse the resident map. Fall back to a full input on restart or a generation gap. Send compact dispatch identifiers separately from the already-computed display groups.

**Breakage and proof.** Preserve the complete output, the 48-hour boundary, a previously old session becoming live, a provider reassignment, disappearing files, recovery after a failed pass and linked children outside the time window. `app/test/providers/delegations.test.js` and `delegations-rest.test.js` are the starting points. Measure serialized bytes in both directions.

**Confidence: high** on the identity problem, medium on transferable savings. Low row counts or a profile dominated by compulsory initial population would reduce it.

**Version 3 coverage.** Partly contemplated in the original design. Still present at `catalog:app/src/main/sidebar-bridge.js:511,762–791`.

### 6. One conversation update rebuilds attention for every session

**Cost and cause.** `app/src/renderer/index.jsx:842–852` makes a new transcripts map for every update. The memo at `index.jsx:1009–1045` depends on that whole map. It reconstructs every descriptor and rechecks session classification, paths, working status and seen state.

**Amount.** I matched the captured `main-Bvoa-WqN.js` against the installed bundle. The function at line 135, column 8577 is this calculation. Its sampled inclusive time was 259 ms, or 0.57 renderer points, over 45.6 seconds. The function itself took about 119 ms.

The cost scales with rail entries multiplied by transcript updates. A ten-window stage can receive many updates that affect just one descriptor. Guessed recoverable cost 0.2–0.4 points.

**Smallest change.** Keep the stable classification and path facts with each row revision. Recompute attention for changed transcript headers, changed rows, previously and newly selected sessions, changed seen records and expiring working evidence. Preserve the existing attention function as the reference implementation.

**Breakage and proof.** Closed sessions can finish while another is selected. A blocked outside session must remain visible. Time-dependent working evidence must expire without a new message. Compare the incremental result against the full calculation through generated event sequences and fake-clock advances.

**Confidence: high** on attribution, medium on savings. If most updates change the complete rail, the incremental path saves less.

**Version 3 coverage.** No.

### 7. Window memoization is defeated by new callback and style objects

**Cost and cause.** `app/src/renderer/stage/SessionTile.jsx:201` wraps the tile in `memo`. `Stage.jsx:474–529` supplies new closures for quoting, selecting, opening files, toggling the panel and reviewing changes, together with layout and waiting-message values. A fresh callback suffices to invalidate shallow comparison.

The tile already protects certain callbacks passed down to `Conversation` at `SessionTile.jsx:307–309`. That is valuable and should stay.

**Amount.** The captured tile function at bundle line 104, column 14353 accounts for approximately 82 ms inclusively. This excludes much subsequent React reconciliation and browser work. React's parent rendering stacks include substantially more time but cannot all be assigned to tile churn. Guessed 0.1–0.5 renderer points.

**Smallest change.** Pass stable action functions and the session ID. Bind handlers inside the memoized tile. Reuse stable layout values and empty arrays for unchanged tiles. Preserve the project's ref-based callback implementation.

**Breakage and proof.** Old closures must never target an earlier session after a provisional ID changes, drag rearranges the grid or selection changes. Count renders of unchanged sibling tiles under eighty transcript pushes. Verify all actions, then check retained render contexts using the existing renderer leak harness.

**Confidence: high** that memoization is invalidated, medium that the redundant renders are expensive enough to matter. A render count already limited to changed tiles would disprove the premise.

**Version 3 coverage.** No.

### 8. Conversation positioning and reply controls repeatedly force geometry reads

**Cost and cause.** `app/src/renderer/stage/use-conversation-scroll.js:74–118,251–285` reads box dimensions, locates the anchor and potentially writes the scroll position. `Conversation.jsx:316–330` restores on block or working changes. `ReplyTools.jsx:57–69,91–101` has two layout effects that measure after every render. Resize observation can request the same work again.

**Amount.** The bundle's `clientHeight` visibility check alone was charged 198 ms, and the away-from-latest measurement 78 ms. The page recorded another important figure, 1.147 seconds of total layout and style work. These figures overlap and cannot be added.

The profiles also show concentrated bursts around particular seconds. There is no evidence that every open tile was doing this continuously. Guessed 0.2–1.0 renderer points under similar activity. No separate graphics saving credited.

**Smallest change.** Share geometry within a single layout pass. Skip extra measurements when the inputs, dimensions and scroll position are unchanged. Read dimensions before writing positions. Keep the synchronous restoration needed to avoid a visible jump.

**Breakage and proof.** `docs\claude\conversation.md:32` explains the prior scroll failures. Test following the latest reply, holding a reading anchor, first wheel notch during streaming, minimized restoration, loading images, earlier pages, resizing and focus changes. Use `app/test/renderer/conversation-scroll.test.js` plus a real rendering trace. Require equal positions and fewer forced layouts.

**Confidence: medium.** The sampled time could be legitimate first access to a layout already invalidated by necessary content. A trace attributing most layout to unrelated work would reduce the saving.

**Version 3 coverage.** No.

### 9. Terminal requests carry surplus scrollback and duplicate visible text

**Cost and cause.** Desktop question cards poll every 700 ms or 2 seconds (`app/src/renderer/stage/AskCard.jsx:219,242–258`). A working terminal-backed tile can also poll its meter every second (`SessionTile.jsx:163–188`). The phone has corresponding paths in `app/web/src/ask/AskCard.jsx:79` and `shell/SessionMeta.jsx:31–49`.

`app/src/main/session-daemon/client.js:398–402` requests the desired line count as scrollback. `app/src/daemon/screen.js:99–121` renders that much scrollback **plus** the visible grid, returns the combined text and the visible text separately, and computes suggestion and terminal modes. The client then trims both strings.

For a 60-row terminal and a 90-line request, it can render 150 rows and transmit another 60 rows of duplicate text. A 16-line meter read follows the same mechanism.

**Amount.** An isolated real `ScreenModel`, 120 columns by 60 rows with generated 80-character lines, returned a 17,318-byte JSON screen response. The two trimmed views occupied 12,240 bytes. That is a 29% reduction in this fixture, before envelope overhead. Text-only meter reads can save considerably more.

Ten eligible 700 ms cards request up to 14.3 polls/s, excluding time waiting for responses and extra meter requests. The daemon read 0.328 MiB/s in the original capture. The proportion attributable to this path is unknown.

**Smallest change.** Add optional screen request fields for the required view, trimmed line count and whether suggestion or modes are needed. Trim at the keeper using the existing trailing-blank semantics. Preserve the original response for older callers. A subsequent experiment could memoize rendered text until the modeled screen actually changes.

**Breakage and proof.** Preserve paired views from the same screen, modes on raw-terminal entry, dim suggestions, blank-line trimming and invalidation after input. Do not cache across a send based solely on time. Run `menu-poll-reads.test.js`, the answer-sheet tests, screen-mode tests and raw-terminal backfill tests. Compare complete text results over resize and Unicode fixtures.

**Confidence: high** on surplus bytes. Medium on guessed 0.1–0.5 CPU points across keepers, daemon and clients. Short or mostly blank terminal buffers reduce the opportunity.

**Version 3 coverage.** No.

### 10. Files still walks every transcript directory and stats every transcript

**Cost and cause.** `app/src/main/providers/artifacts.js:443–448` synchronously reads the saved index on construction. `listTranscripts` at lines 518–534 walks project directories. `collectFiles` at 543–590 stats every transcript, including those outside the time window, then serializes the full cache after changes.

Both programs warm this index eight seconds after startup (`main/index.js:3435–3441`, `server/compose.js:764–771`). Subsequent `list()` calls can trigger another collection after 60 seconds. Files polls every five seconds while mounted, and the side panel also calls the provider.

**Amount.** Derived from `docs\orchestration\2026-12-26-backend\EVIDENCE.md:15,44`. At that earlier count, one collection asks about 41,435 transcript files plus the project directories. Two warm-ups mean approximately 82,870 file-stat requests. The reported cache was 14.5 MB, so a changed collection in each program could rewrite about 29 MB.

The current profiles do not establish an active Files sweep. This is startup and open-view expense, not a standing 82,870-stat-per-minute claim.

**Smallest change.** Feed the Files reader the existing history inventory and changed paths, with its own progress, retries and missing-event reconciliation. Preserve fresh existence checks on displayed artifacts. Make loading the cache asynchronous and share the initial load promise.

**Breakage and proof.** The saved list accelerates first use. Removing warm-up without a replacement risks a slow first opening. A held-open log can change without a watcher event. Test cold and warm launches, new artifacts, deleted files, displaced transcripts, archived logs and the side-panel allowlist. Count filesystem calls and bytes written in `app/test/providers/artifacts.test.js` and `artifacts-codex.test.js`.

**Confidence: high** on the walk, unknown on steady CPU. A trace showing Files is never requested after startup would limit the gain to startup.

**Version 3 coverage.** File mentions were explicitly planned in `DECISION.md:61`. The inspected catalog branch still constructs and warms the existing artifacts provider separately.

### 11. History deltas still transport complete ordering and home assignments

**Cost and cause.** `app/src/main/providers/history-index.js:845–850,904–917` produces the entire sorted ID sequence and a new lines map. `history.js:179–197` copies the previous map and builds another map in order. `sidebar-bridge.js:560–567` separately requests every home assignment. The worker's internal memo at `history-index.js:950–968` avoids rebuilding an unchanged home map but `history-index.js:1285–1299` still sends it.

**Amount.** Desktop history worker measured 225 ms in `emitDelta`, about 0.50 points. `buildHomeMap` accounted for another 0.16 points in the supplied summary, including genuine changes.

A generated 41,435-ID array serialized to 1,574,541 bytes. A generated home map with the same number of keys serialized to 1,752,113 bytes. Median clone time in plain Node was approximately 2.3 ms and 14.3 ms respectively. The actual home map may contain fewer keys.

**Smallest change.** Start with a home-map revision and return an unchanged marker for an accepted revision. Then introduce ordered additions, moves and removals with a full-reset path. Avoid making both `next` and `kept` full-sized maps during an ordinary delta.

**Breakage and proof.** Preserve exact ordering on equal timestamps, duplicate transcript winners, home changes, title changes, time-zone changes and failed reads. Test stale cursors, worker restart and changed identity. Relevant tests are `history-list-delta.test.js`, `history-home-map-incremental.test.js` and `history-index-meta-memo.test.js`.

**Confidence: high.** Potential 0.1–0.4 points across both programs, guessed. Small home maps and infrequent refreshes reduce that amount.

**Version 3 coverage.** Partial. The catalog changes history representation. Incremental main-thread maps were explicitly postponed at `CATALOG.md:134`.

### 12. Several consumers build their own full-history indexes

**Cost and cause.**

- `app/src/main/sidebar-bridge.js:489–518` walks all rows to assign summaries and filter the rail during a full publish.
- `providers/team.js:87–119,609` examines all history for the six-hour group and builds another full ID map when an ancestor is needed.
- `sidebar-bridge.js:860–865` copies and decorates all rows for a sub-session request.
- `app/src/shared/sub-sessions.cjs:56–75` builds another ID map, filters and sorts before selecting 100 results.
- `renderer/orchestration/SubSessions.jsx:21–34` requests the page on search changes and every 30 seconds while mounted.

**Amount.** The sampled full-publish path took about 123 ms across four bursts, or 0.27 desktop points. The team recompute path was roughly 0.14 points. These include necessary work.

An isolated generated 54,540-row sub-session request took 13.4–21 ms in plain Node, including row decoration, excluding IPC and the bridge's full timestamp parsing. The supplied profile did not establish that this view was open.

**Smallest change.** Reuse the bridge's `historyById`. Keep stable row classifications, sorted IDs and last-write timestamps per history revision. Apply live and dormant decoration to the selected page when possible. Update summary membership using prior and current summary IDs.

**Breakage and proof.** A new helper can have an old ancestor. A live old session belongs in recent results. Pins and renamed sessions can change classification. Compare all pages, counts, grouping and parent names on the same inputs, including rollover and record deletion.

**Confidence: high** on repeated work, medium on guessed 0.1–0.5 aggregate points. The cost depends on full publishes and mounted views.

**Version 3 coverage.** The underlying map and paging plan would help. The team chart and consumer-specific repeated work remain independent.

### 13. Workflow polling performs synchronous filesystem work for empty windows

**Cost and cause.** `app/src/renderer/stage/SessionTile.jsx:506` mounts `WorkflowStrip` for every writable tile. `WorkflowStrip.jsx:122–143` polls every four seconds and calls `setRuns` even for another empty array.

`app/src/main/providers/workflow-runs.js:282–334` resolves metadata and synchronously lists two directories for a JSONL transcript. Completed records are read again. A live journal is read in full at lines 120–135. The identity and prompt caches at lines 176–177 have no explicit eviction.

**Amount.** Ten eligible windows generate 150 requests per minute and up to 300 directory listings with no workflows. Sixteen generate 240 requests and up to 480 listings. Every live journal adds its entire size per poll, and agent files add stats and tail reads. Desktop only. CPU was too small to isolate in the profile.

**Smallest change.** Skip providers known not to support this workflow format, after verifying the provider contract. Use asynchronous directory reads, one in-flight operation per session, an unchanged-result marker and incremental journal offsets. Drop completed-run cache entries when the corresponding runs disappear.

**Breakage and proof.** `docs\claude\views.md:102` requires a killed workflow to be distinguished from a completed workflow. Keep the four-second freshness bound and the completion record's authority. Test a workflow appearing after the window opens, a half-written journal, replacement, missing metadata and a stopped worker. Use `app/test/providers/workflow-runs.test.js` and `app/test/main/workflows.test.js`.

**Confidence: high** on the repeated empty work, low on substantial CPU savings. Count calls by provider and workflow status to settle it.

**Version 3 coverage.** No.

### 14. The phone server prepares pushes without recipients

**Cost and cause.** `app/src/server/compose.js:715–733` schedules a two-second trailing projection whenever the sidebar changes. `phone-rail.js:59–100` iterates projects and sessions, constructs candidates and output projects, and asks for live context percentages. `main/rpc/router.js:28–35` then iterates its listeners. An empty set discards the result. WebSocket connections register listeners at `server/transport/ws.js:533`.

The context reader at `phone-rail.js:120–157` can also queue file reads during projection.

**Amount.** Up to thirty unnecessary projections per minute if the sidebar keeps moving with no subscriber. Actual frequency and the number of connected phones were not captured. The short phone profile contains no material projection samples.

**Smallest change.** Expose the router's interested-listener count. Check it both before scheduling and before projecting. Keep the freshest snapshot available and retain the first explicit state request on connection.

**Breakage and proof.** Do not pause history tracking or live ownership. The earlier backend review rejected putting the server to sleep because a returning phone could act on obsolete state. Test an empty listener set, connection during a pending update, reconnect and a changed live row while disconnected. Require zero projections without consumers and a current first response.

**Confidence: high** on the unnecessary path, low on size. A permanently connected subscriber makes this saving zero.

**Version 3 coverage.** No. This can be removed independently of shared history.

### 15. Harbor's heartbeat wakes both inbox watchers

**Cost and cause.** `app/src/shared/ask-protocol.cjs:42,69,102–114` publishes the heartbeat every five seconds, using a temporary name and replacement. `app/src/main/providers/ask-inbox.js:76–83,134–143,325–336` watches the whole directory and schedules a directory listing for any event. It also has a one-second fallback poll. The phone server observes the same requests at `server/compose.js:423,751`.

`scanNames` at `ask-inbox.js:145–157` considers only request, permission and elicitation files. Heartbeat names cannot introduce any of them.

**Amount.** Derived 12 heartbeat writes per minute and 60 fallback ticks per process per minute. Each heartbeat can produce additional temporary-file and rename notifications in both processes. Coalescing and the filesystem determine the actual number of extra reads.

**Smallest change.** Ignore only positively identified heartbeat and heartbeat-temporary filenames in the watcher when the notification cannot change a pending observer's heartbeat decision. Keep unnamed notifications, claim changes and the fallback poll. Preserve heartbeat freshness checks for pending phone requests.

**Breakage and proof.** Verify that a stale heartbeat still withdraws an observable request, that a new claim appears, and that a missed watcher event is repaired by the poll. Drive repeated heartbeat-only events with filesystem counters in `app/test/providers/ask-inbox.test.js`.

**Confidence: medium.** The saving disappears if the filesystem coalesces every heartbeat with an already scheduled scan.

**Version 3 coverage.** No.

### 16. Two processes still write some of the same derived caches

**Cost and cause.** The phone correctly passes `indexReadOnly: true` for the main history index. It also passes `providerFactsCacheFile` and `delegationScanCacheFile` at `app/src/server/compose.js:225–255`. Desktop supplies the same two files at `main/index.js:2991–2992`.

`providers/provider-history.js:208–240` stringifies all saved facts when dirty. `delegations-worker.js:270–299` stringifies the whole background map. Both have fifteen-minute policies and closing behavior. The Files cache has its own separate whole-file writer.

**Amount.** Using the previous 21 MiB provider cache and 6.4 MiB background cache sizes, a duplicate dirty save every fifteen minutes costs approximately **1.83 MiB/minute**, or 2.57 GiB/day if active continuously. That is an extrapolation. The original `who1.json` has no write counters. My later phone counter window showed almost no writes, which is entirely compatible with fifteen-minute saves.

**Smallest change.** Elect a writer for each shared derived cache, with takeover when the other program exits. Alternatively skip a save when the same validated generation was already persisted. Keep independent progress for each reader until equivalence has been measured.

**Breakage and proof.** Verify closing either process, interrupted saves, one process lagging behind, a refused read and a restart with the other process absent. Keep the format migration and retry protections. A saved cold-start cache must never replace a newer result with an older interpretation.

**Confidence: high** on the two writer paths, medium on redundant bytes. Distinct changed inputs or the catalog replacing the facts store lower the saving.

**Version 3 coverage.** Partial. The earlier proposal envisioned one writer. The later implementation explicitly chose separate catalogs.

### 17. Damaged daemon records can be opened and parsed indefinitely

**Cost and cause.** `app/src/daemon/daemon.js:207–215,260–275,658–660` enumerates state files for lists and health requests. `state-cache.js:42–50` caches valid text but deliberately discards malformed input. The next list tries that file again.

`docs\orchestration\2026-12-26-backend\DESIGN.md:62` recorded 19 damaged records out of 30 two days earlier.

**Amount.** Conditional on those 19 records still existing, two one-second list streams produce at least 38 failed opens per second, or 2,280 per minute, before other requests. I reproduced exactly 2,280 reads and parse failures in the existing cache using an injected in-memory filesystem and 120 list-equivalent passes. I did not inspect the live store. The current damaged count is unknown.

**Smallest change.** First distinguish malformed JSON from temporary read errors. Record the failed file stamp and a retry deadline, check the stamp on every pass, and immediately retry a replaced file. Keep bounded rechecks for an unchanged bad record. Do not delete it or present an earlier state as live.

**Breakage and proof.** `app/test/daemon/state-cache.test.js:73–89` explicitly requires malformed text to be reread on consecutive calls. The change needs a reviewed adjustment to that contract. Test same-stamp repair, replacement with a new file ID, access refusal, rapid writes and successful keeper recovery.

**Confidence: high** in the mechanism, low in the current value. A fresh count of zero malformed files removes this opportunity.

**Version 3 coverage.** No. The design deferred it to the daemon release.

### 18. The daemon samples the entire process table every two seconds

**Cost and cause.** `app/src/daemon/process-intel.js:6–10,22–54,96–116,161` takes a whole-system snapshot and builds a new map every two seconds. `daemon.js:664–666` answers process questions from it. The orphan and fallback dormancy paths request fresh snapshots independently at lines 1147 and 1329.

**Amount.** I ran the existing snapshot function in an isolated Node process without starting its timer. Twelve reads over roughly 1,177 processes took 161.6 ms elapsed and about 140 ms of process CPU. At thirty reads per minute, that implies roughly 0.58–0.67 of one CPU point. The original daemon cost 2.21 points. Its later sample showed 1.26 points of kernel work on the leading thread.

The standalone timing is a measured operation cost, not proof that all those cycles can be removed.

**Smallest change.** Record which consumers actually ask between snapshots. Reuse a sufficiently fresh mandatory snapshot when the periodic timer becomes due. Build the parent-to-child lookup once per snapshot instead of once per `tree()` call at `process-intel.js:126–140`. Consider demand-driven refreshing only if query latency and identity freshness remain within the existing contract.

**Breakage and proof.** Incorrect process identity can send input to the wrong program or produce a false orphan decision. Keep PID-plus-creation identity, stale refusal, job accounting and explicit decision-boundary snapshots. Use `app/test/daemon/process-intel.test.js` and isolated process-tree fixtures with PID reuse.

**Confidence: high** on the timer cost, low on its removable share. Continuous demand would justify most of the current cadence.

**Version 3 coverage.** No.

### 19. The browser terminal package loads before a terminal is opened

**Cost and cause.** `app/src/renderer/stage/SessionTile.jsx:9` statically imports `XtermPane`. `renderer/terminal/XtermPane.jsx:3–6` imports the terminal, fitting addon and stylesheet. The actual component is conditional at `SessionTile.jsx:507–529`.

**Amount.** Installed source distributions measured 289,441 bytes of terminal JavaScript, 1,497 bytes of fitting code and 5,559 bytes of CSS. The current main application chunk is 1,249,378 bytes. The installed package sizes are not a measured change in bundled size or heap.

**Smallest change.** Split the terminal into a lazy chunk. Preload on intent or when restoring a tile already configured for terminal mode. Preserve input ownership until mounting is complete.

**Breakage and proof.** A delayed import must not lose initial frames, backfill, keyboard focus or terminal input modes. Compare cold startup compilation and first-terminal latency. Test rapid terminal toggles and a build replacement while the chunk is loading.

**Confidence: high** on eager loading. Savings are likely modest and confined to startup and sessions that never open the terminal.

**Version 3 coverage.** No.

### 20. The phone rewrites unchanged local state

**Cost and cause.** `app/web/src/rail/useSidebar.js:17–29,41–59` accepts pushes and also refreshes once a minute. Every accepted model schedules a cache write. `rpc/local-cache.js:29–47` stringifies it with a fresh timestamp. Transcript updates call the debounced writer at `conversation/use-transcript.js:88–99`; `local-cache.js:81–99` rewrites the transcript and rereads and rewrites the four-entry index.

**Amount.** Derived limits are 900,000 characters for a rail document and 350,000 for a transcript. The transcript writer can flush once per 1.2 seconds during sustained updates. Four saved transcripts are the cap. Actual sizes, unchanged rates and phone CPU were not measured. This is outside the desktop process denominator.

**Smallest change.** Compare semantic revisions before scheduling a write. Update the transcript index only when its ordering changes. Keep a separate freshness indication where needed. Preserve the minute reconciliation request unless a reliable version check can replace its full reply.

**Breakage and proof.** Test offline reopening, suspended connections, failed local storage, identical pushes, cache eviction and replacement followed by duplicate appends. Count calls to `setItem`, bytes serialized and RPC bytes while comparing rendered conversations.

**Confidence: medium.** A stream of genuinely changed payloads would leave little redundant work beyond the index updates.

**Version 3 coverage.** No.

### 21. Keeper runtime overhead is a larger memory target than scrollback

**Cost and cause.** `app/src/daemon/daemon.js:488–492` starts each keeper with the daemon's executable. `keeper.js:21–45` loads the native terminal, screen model, identity handling, persistence, socket and job support. All 24 captured keeper IDs that I checked were running under the desktop executable.

**Amount.** Measured 1,260.4 MiB total private memory, 52.5 MiB on average per keeper. The smallest was about 49 MiB. Fourteen had zero read operations in the capture. They still held their runtime allocations.

I loaded the corresponding modules in plain Node 24 in isolation, without launching a terminal child or creating a keeper. Private memory, after subtracting my 8 MiB counter buffer, was about 30.7 MiB with the modules loaded, 30.9 MiB with a 120×60 screen and 36.7 MiB after filling its 2,000-line history. The backing buffers grew by roughly 3.1 MiB.

**Guessed opportunity:** 10–20 MiB per compatible lighter runtime, or 240–480 MiB across 24 keepers. The experiment omits a native PTY, job object, active server, live output and long-term allocations. It does not prove that difference.

**Smallest change.** Benchmark a compatible plain Node keeper entry point while retaining one process per session, the same protocol, native dependencies and survival guarantees. Only make it selectable after proving packaging and ABI compatibility.

**Breakage and proof.** Verify native terminal loading, Windows job containment, hidden child launch, terminal exit, daemon replacement, Unicode widths, raw modes, other-provider identity and disconnected survival. Compare identical synthetic terminal output after an hour and after garbage collection.

**Confidence: medium–low.** If a fully functioning plain Node keeper approaches 49–53 MiB, abandon the runtime change.

**Version 3 coverage.** No.

### 22. Desktop and phone server still maintain independent copies of the expensive work

**Cost and cause.** Both programs own history, provider history, background evidence, watcher networks and rail construction. The independent server startup at `app/src/server/compose.js:203–256,754–759` duplicates the desktop pipeline. The latest inspected catalog branch explicitly keeps separate databases.

**Amount.** The phone process alone used 8.65 CPU points and 1,622 MiB in the original sample. Its main and history worker used 813 MiB of JavaScript heap together. The later counter sample attributed 4.29 points to application workers plus V8 workers.

Those are upper bounds on the relevant process expense. A shared reader still needs phone-specific live state, filtering, networking and a resilient fallback. The additional **2–5 points and 100–300 MiB** are guesses, with substantial overlap with finding 1.

**Smallest change.** Following catalog parity, evaluate a shared derived catalog with a single fenced writer and independent readers. Share discovery and fold progress before attempting to consolidate whole processes. A reader catching up from a revision gap must rebuild its state before authorizing an action.

**Breakage and proof.** Test owner death, sleeping ownership, simultaneous startup, differing configuration roots, stale readers, mismatched versions, lost notifications and phone operation while the desktop is closed. Preserve the existing rule that an uncertain session identity prevents an action. The relevant design constraints are in `DECISION.md:59–69`.

**Confidence: high** that work is duplicated, low–medium on incremental savings after the catalog. If the new engine leaves the second scan below the cost of coordination, keep the two databases.

**Version 3 coverage.** Intended in the original design. Explicitly excluded from the current catalog implementation.

### 23. The watcher and session-survival architecture are an owner's decision

**Cost and cause.** `bin/harbor-sessiond:12,52–101` starts the daemon supervision chain. `app/src/daemon/daemon-watch.js:59–68,170–175` checks health and distinguishes intentional exits from failures. `keeper.js:336–358` checks for a lost terminal exit every five seconds.

**Amount.** The watcher used 26.1 MiB private, 206 handles and ten threads, with zero measurable CPU in the original interval. Twenty-four keeper exit watches imply 288 timer callbacks per minute. Consolidating keepers could save more memory, but it would also change the failure boundary for every active session.

**Smallest change.** Retain the architecture unless the owner explicitly accepts a different failure contract. A smaller independent watcher executable could be investigated without changing that contract.

**Breakage and proof.** The watcher exists because the daemon has died silently before. Keeper independence exists so daemon replacement does not end terminal sessions. A replacement must survive crashes, distinguish clean shutdown and handle wedged services without stopping healthy sessions.

**Confidence: high** on measured watcher cost. Low value as an optimization under the current requirements.

**Version 3 coverage.** No.

## What I checked and cleared

- **The old continuous 16 ms main lag monitor.** `app/src/main/index.js:2696–2699` enables it only for terminal verification.
- **The renderer's former continuous animation-frame monitor.** `app/src/renderer/index.jsx:369` gates the test monitor. `perf-watch.js:79–99` requests one outstanding probe per tick.
- **An application-wide permanent CSS animation.** The renderer stylesheet search found the static-status rule at `styles.css:237–240` and no recurring animation declaration explaining the graphics load.
- **Live full-window glass blur.** The withdrawn design and current solid-pane styling agree. The supplied metrics give no reason to revive that explanation.
- **A second full browser rail subscription.** The preload exposes one update mechanism at `app/src/preload/index.js:31–34`. The current sidebar publisher already handles row patches.
- **The obsolete per-subscriber daemon list poll.** `app/src/main/session-daemon/client.js:22–90` shares the ordinary one-second fetch within each process.
- **The old five- or six-read question poll.** `app/src/main/session-send.js:1344–1386` shares paired screen views and invalidates on input.
- **The old pane-object dependency bug.** `AskCard.jsx:234–258` reads the current pane through a ref and uses stable dependencies.
- **The ordinary pending-question tail scan.** `providers/pending-ask.js:282–308` shares in-flight work and reads appended data under its file-identity checks.
- **The previous 10,000-line keeper history.** `app/src/daemon/screen.js:80–84` uses 2,000. The isolated full-buffer experiment does not support treating scrollback as hundreds of MiB of easy savings.
- **Frame encoding for idle observers.** The keeper's observer guard already avoids constructing its base64 frame copy when there is no observer.
- **A permanent dialog resize storm.** `main/terminal-bridge.js:765–817` remembers successful sizing, respects raw-terminal ownership and throttles retries.
- **Ordinary transcript updates resending every block and picture.** `providers/transcript.js:3846–3881` distinguishes replacements, appends, changes, removals and image-preserving patches.
- **Unbounded closed conversation snapshots.** The documented limits and last-reference release address this. The supplied heap measurements cannot establish retained-size distribution inside those limits.
- **The old 68 MB index rewrite every two minutes.** `providers/history.js:55–65` now sets the fifteen-minute interval and the server uses read-only mode.
- **Whole-store rediscovery on every ordinary history event.** The changed-name pipeline and provider dirty sets are present. This does not clear the separate Files walk.
- **Dropping all background stats in favor of watchers.** The earlier held-open-writer measurements establish that this would lose changes on this machine.
- **Continuous cold model binary scanning.** `providers/model-catalog.js:295–340` checks the saved scan format and executable stamp before reading the binary.
- **The large board and diagram chunks as normal startup expense.** `renderer/whiteboard/WhiteboardView.jsx:7` lazy-loads the canvas. Large files in the build directory alone do not establish loaded code.
- **Continuous process creation by the memory meter.** `providers/system-memory.js:50–53,186–223` uses native desktop memory information and a ten-minute pagefile-layout refresh. The phone's memory provider is constructed without a periodic start at `server/compose.js:380,570`.
- **A second normal startup pipeline in the command-line scripts.** The inspected `bin` launch and control commands are invocation-driven. The independent daemon watcher is already counted.
- **A runaway phone push queue as the cause of the current server memory.** `server/transport/ws.js:123–173,533–546` has bounded per-client queues and coalescing. No supplied capture establishes an active backlog.
- **A proven renderer leak from the listener increase.** The two endpoint measurements are insufficient. Used JavaScript heap fell during the same interval.
- **The graphics process's entire private memory as recoverable.** Its allocations are unattributed. The thread counters show real compositor and synchronization work.
- **A 1.5 GiB native leak in the two main programs.** Private memory minus used JavaScript heap cannot establish that conclusion.
- **Existing fixes as fresh savings.** The November and December before-and-after results in `docs\claude\performance.md` are historical comparisons. I did not add them to the current target.

## Measurements that would settle the remaining questions

All of the following are proposed for an isolated reproduction or a later explicitly authorized measurement round. None requires experimenting on the running application during this round.

| Unknown | Exact measurement |
|---|---|
| Whether the catalog actually reaches the goal | Run the existing engine and `2b7a4231` against identical frozen inputs in separate isolated stores. Replay identical changes. Perform three alternating five-minute runs for desktop and server separately, then together. Capture private bytes, working set, CPU by thread, reads, writes, other I/O and first usable conversation. Compare every row, order, title, parent, status and action guard. |
| How much V8 worker time is collection | Collect native sampled stacks with thread names and engine garbage-collection events in an isolated replay. Measure marking, sweeping, compilation and allocator stacks separately. Correlate them with each history and delegation pass. |
| Which desktop threads account for the remaining CPU | Capture named native thread stacks for the four simultaneously started threads and the three later application workers. Record CPU and context switches at one-second resolution alongside refresh timestamps. |
| What occupies the 712 and 781 MiB heap-to-private differences | Record used and committed heap, heap spaces, external memory, array buffers, private bytes and resident private pages per isolate before initial listing, after listing, after collection, and after 30 minutes. Use retained-object snapshots only on the reproduction. |
| Whether duplicate summary builds actually return identical answers | Tag every trigger as timer, filename change, manual refresh or expiry. Record build generation, input revisions, output digest, elapsed CPU and bytes read. Drive ten workspaces for 60 seconds, then introduce mutations during builds. |
| Real worker copy sizes | Wrap both sides of worker messaging in the reproduction. Count rows, changed IDs, removed IDs, serialized bytes, serialization CPU and receiving allocations. Record history order, home map, delegation input and delegation output separately. |
| Whether the renderer is spending on layout, painting or native events | Capture a rendering trace with script, style, layout invalidations, paint, raster and compositor work. Replay identical updates with 1, 4, 10 and 16 open tiles. Count renders of unchanged siblings, forced layouts, dropped frames and input-to-paint latency. |
| Whether listeners accumulate | Repeat the same open, switch, close and reopen sequence 30 times. Capture listener counts, connected and detached nodes, layout objects and retained handlers after a settled collection at each cycle. |
| Which screen bytes can be removed | Log request shape, requested lines, actual visible rows, returned bytes, encoded bytes, keeper CPU and daemon relay CPU for a minute. Compare full and compact responses byte-for-byte after the existing client transformation. |
| Current damaged state records | In a copy of the daemon store, count successful parses, malformed JSON, refused reads, cache hits, changed stamps and actual reads per verb. Replay two list clients and realistic screen polling. |
| Whether process snapshots are necessary every two seconds | Count snapshot consumers, snapshot age, explicit refreshes, fallback invocations, table size and CPU for 60 seconds. Run again with no process questions, then with continuous questions. Preserve freshness and identity checks in both cases. |
| Actual Files and workflow disk cost | Count directory listings, stats, opened files, bytes read and written by call site during startup, closed Files, open Files, a side panel, empty workflows and active workflows. Include one held-open writer. |
| Actual cache write volume | Measure filesystem writes over at least one full fifteen-minute save interval and closing. Attribute by file and process. Record saved generation and content digest to distinguish duplicate saves from different work. |
| Keeper runtime saving | Start equivalent isolated keepers under both compatible runtimes with identical PTYs, terminal sizes, output traces, observer counts and job settings. Measure at birth, ten minutes, one hour and after disconnect. Include all native child processes. |
| Phone idle cost | Repeat five-minute samples with zero, one and two connected clients. Count projections, context-file reads, socket bytes, queue occupancy and cache writes. Test immediate reconnect after an unseen active-session change. |
| First-use cost of lazy terminal loading | Compare renderer code coverage, compiled script bytes, first paint, private memory and first raw-terminal frame under cold and warm launch. Require identical terminal behavior. |
| Short-lived helpers missing from the process snapshot | Capture process-start and exit events for five minutes, grouped by Harbor parent and executable. Include CPU over the entire child lifetime. The original two-snapshot script cannot count a child born and exited between snapshots. |

## Recommended order

1. **Establish the paired catalog result.** Its earlier figures justify testing it before spending engineering time on smaller history optimizations.
2. **Remove duplicate orchestration scheduling, delegation parsing and unnecessary account reads.** These have direct evidence and comparatively small correctness risks.
3. **Measure and reduce worker copies.** The independent thread counters make allocation and engine background work a priority.
4. **Address renderer invalidation and terminal reply size together with real rendering and protocol comparisons.**
5. **Measure keeper runtime alternatives before considering any change to session independence.**

I searched the project instructions, performance record, relevant session, conversation, view and provider records, the December 26 backend decisions and evidence, the later catalog branch, and the project's performance-related memory records. I checked the supplied process counters and every supplied CPU profile, including their timing intervals.

No source, configuration, store or report file was changed. No application was built, restarted, queried or attached to. No other investigator's findings were opened. No savings have been claimed as achieved.