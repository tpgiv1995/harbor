# Taking weight out of Harbor

2026-12-28. The goal: 10 to 15% less of what Harbor uses, with every feature, the same look and the same answers. Two hunts were made apart (Claude, and Astra on GPT-6.3), then each attacked the other's. Percent means percent of one of 32 processor threads.

**Where it stands:** the owner said yes to all of it on 2026-12-28 at 22:12, the catalog included: Astra builds, Claude designs and reviews (`DESIGN.md`). Stage 1 is built, reviewed and pushed as branch `lean` (seven commits, `29fe2d4d` to `c6f77e3b`; not merged). Stage 2 is being built on `engine`. Nothing goes into the live Harbor before 0.4.2 is public.

**Landed 2026-12-29 at 00:36:** stage 1 (`c6f77e3b`), after 0.4.2 was public. It takes effect with the next start of Harbor; number 4 with the next session service. Stages 2 and 3 are pushed as `engine` and `rest` and land after stage 1 has run a while.

**Stage 1 as reviewed.** Whole suite 4,897, session service 206, `bin` 338, none failed. Ownership of helpers: 4,000 random cases, same answers. Folders: 903 random rounds with real Windows events, no wrong list (265 before the change). Plan meter on the real logs without network: same figures for all five accounts, 157 file checks instead of 9,410, also under Electron. Not measured yet: processor time and memory of the whole program.

**Stage 2 so far** (branch `engine`, `72a38c62`, local only). Old and new beside each other on the live store (`tools/run.mjs`, `tools/diff.cjs`; read only, caches of their own, made-up panes): 55,508 rows, same rows, order, groups, searches, plans, panes. Differences with a reason: 35 Cursor chats have their folder and 34 Gemini helpers their parent, which the old one lacked; Cursor and Gemini rows are `unread` until the one-time read is through (596, then 343, then 11 over the first two starts).

| List part alone, both at once | Before | Catalog |
|---|---|---|
| List there, settled start | 6.0 and 6.2 s | 1.3 and 1.3 s |
| Processor over 75 s, settled | 8.2 and 15.5% | 6.7 and 5.0% |
| Memory | 981 and 959 MB | 665 and 611 MB |
| Processor during the one-time read | 37.6 and 20.7% | 23.6 and 34.1% |

The 19 `bin` tests that failed put their made-up transcript outside the projects folder; only those fixtures changed (`9a5ebd06`), `bin` passes 337. The guards were read on every way of writing to a session. Open for stage 2: one full run of all suites, after the hold.

**Stage 3** is built on `rest` (`692394ae`, from the end of `engine`), local only, read whole, accepted; corrected in `54ca579b` (a caller waits up to 40 s for a slow wake, a wake over 1.5 s is a warning in the log). On the live store beside a copy that never rests (`tools/rest.mjs`): 1.9% of a thread while resting against 6.0%; the five-minute look 179 ms; waking 371, 281, 258, 243 ms; the same 55,510 rows and answers after it.

**All suites on `rest` (`54ca579b`), 2026-12-29 00:19:** 4,994, session service 206, `bin` 338, none failed. Version 0.4.2 is public since then. 

**The whole of Harbor, 9f48728a and `rest` beside each other** (`tools/whole.mjs`: desktop off-screen and phone server, isolated, on the real store, both windows open, no live sessions; four settled minutes, 2026-12-29):

| | Before | After |
|---|---|---|
| Desktop main | 7.8 to 12.5%, 1,122 to 1,172 MB | 6.0 to 7.7%, 745 to 778 MB |
| Phone server | 4.2 to 8.2%, 1,243 to 1,307 MB | 1.0 to 2.2%, 487 to 636 MB |
| Window and graphics | 10.1 to 15.6% | 10.5 to 15.5% |
| All | 27.3 to 33.8%, about 2,700 MB | 19.4 to 22.6%, about 1,600 MB |

About 8% of a thread and 1,100 MB less. Against the evening's baseline of 48.7% and 5,153 MB that is about 16% and 21%, if it carries over to a Harbor with live sessions; that is measured after landing.

**No next candidate in the window:** the 7 to 12% of a thread it took in both versions here came from a frame loop that only test mode runs (`startLagMonitor`). Without it the idle window takes 1.5 to 5%.


## Measured in daily use, 2026-12-29

The Harbor that was in use, counters only, with stage 1, the lights and the pulse before (one minute at 3:10 AM, seven minutes of the main process and the phone server), and everything after (six minutes from 3:35 AM). The same twelve windows were open; the sessions wrote about a quarter fewer lines a minute in the second stretch, so part of the processor difference is theirs.

| | Before | After |
|---|---|---|
| All of Harbor, processor (percent of one thread) | 59.2 | 44.1 (37.1 to 50.2) |
| Phone server alone | 8.0 | 1.5 |
| Main process alone | 22.3 | 17.8 |
| Memory held | 4,549 MB | 3,319 MB |
| Bursts of over 8,000 file calls in a second, 7 minutes | 3 | 0 |
| Window with its list after a start | 13 and 22 s | 7 and 3 s |

The phone server's part does not depend on how much the sessions write, and is 11% of the whole by itself.

## What Harbor uses (evening of 2026-12-28, ten windows, several sessions working)

48.7% of one thread and 5,153 MB of private memory: desktop main 18.9% and 1,381 MB, window 13.0% and 326 MB, phone server 8.6% and 1,622 MB, graphics 4.5% and 282 MB, session service 2.2% and 231 MB, 24 keepers 1.5% and 1,260 MB. Over a quieter ten minutes: desktop main 11.5%, phone server 6.1%.

## The list, in building order

| # | Change | Saves | Kind of number | Proof before it ships |
|---|---|---|---|---|
| 1 | Orchestration summaries: one timer and one debounce, not one for each workspace | 0.4% | measured pairs, cautious guess | Four builds in four ticks, and one more after a change in the middle of a build |
| 2 | Helper commands read once in each pass, not two or three times | 0.1% | guess | Same groups, links and doubtful cases |
| 3 | Team usage without reading the whole account file for an e-mail address nobody shows | 0.1% | guess | Same account, figures and resets |
| 4 | Session records that hold only zeros (19 of 31) are not read again while size and time stand still | not counted | 797 reads in 16 s measured | A repaired, replaced or refused record is seen at once. Nothing is deleted. Goes with a session service release |
| 5 | A "changed" day folder is compared by itself, not every log of every plan | not counted | 202 checks to 2, measured on a made-up store | Same list after moves, held-open files, refusals and lost watches |
| 6 | The plan meter: callers share one reading, and the newest eight logs are found without asking about 9,400 | up to 1.3% | cost measured, saving not | Same eight files and same figures, also when an old session is resumed |
| 7 | The session catalog (branch `catalog`), brought up to date | 3% in the desktop, 295 to 402 MB in each program | measured 2026-12-26 on that branch, 102 commits ago | Same rows, order, links and guards, both programs, start, crash, refused files. |
| 8 | The phone server works out its list when somebody asks and rarely otherwise | 4% while nobody asks | derived from 4.6 to 5.0% measured | No old list, no message to the wrong session, no late first answer |
| 9 to 12 | What is left of full sorts and copies; the window's drawing; the Files list; smaller screen replies | not counted | must be measured first | One cause named by a recording before a line changes |

With 7 and 8: about 7.6% of a thread (15.6% of Harbor) and 590 to 804 MB (11 to 16%). Reaching 10% is likely, 15% is not sure. Without 7: about 4.6% of a thread (9.4%), and the memory hardly moves. Rows 1 to 3 alone: 0.6%.

8 comes after 7, because the catalog already has the check that refuses an action on a session it is not sure of. Session messages (`harbor-msg`) and the text line ask this server all evening, so "no phone" is not the same as "nobody".

## Settled against Claude's first list

- **`--optimize-for-size` is out.** It saves memory and makes each refresh take about three times the processor time.
- **Smaller memory limits for the keepers are out.** The 4 MB each came from a test that ended before the screen model was full; with a full one it is about 1 MB.
- **"Ignore the folder event" is out.** It can be the only news of a new session. Compare that one folder.
- **"Take the newest eight from the list Harbor holds" is out.** A resumed old session would show an old figure.
- **The plan meter asks about 9,400 logs, not 16,000.** Windows names compressed files twice.
- **The short copy of the rows as tried would have broken** the recent projects and the team's times. The catalog does it properly.

## Settled against Astra's first list

- "No walk of the whole store happens any more" was wrong (5 and 6).
- A lighter runtime for the keepers, and the saving it named, are withdrawn.
- The catalog's processor saving is counted once, in the desktop; in the phone server it is part of 8.
- Heartbeats, loading the terminal later and phone cache writes: too small to carry.

## Worth knowing

- About half of the main process's and most of the phone server's time is outside their main thread's JavaScript: file calls in sweeps, and the engine's own threads clearing up after large lists.
- Electron 37 wakes its main thread twice for each timer; repaired from version 42 (measured by its makers on Linux only). An upgrade is its own piece of work.
- Windows' watch buffer is 4 KB in our versions; when it runs over, an event without a name arrives and Harbor walks everything. Count those events before doing anything about them.
- `docs/claude/performance.md` says the session service and the keepers are plain `node.exe`. They are Electron run as Node. Correct it with the build.

## Files

`FINDINGS-claude.md`, `reviews/` (both of Astra's rounds, Claude's attack), `briefs/`, `research-A.md` (makers and measurements), `research-B.md` (code of nine public projects), `SOURCES.jsonl` (101 claims, every quote found on its page), `private/` (profiles, trace extracts, trials; not in git).
