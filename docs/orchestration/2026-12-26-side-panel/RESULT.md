# Side panel and session tools, rounds one through six

Round six supersedes the earlier notes. Source paths start at `C:\dev\.orch\harbor\images-ondemand\app\src`.

## Round six

1. **Waiting messages.** In `main/send-later.js`, listing, editing and taking back never run the delivery loop. The three reproductions each ended with **0 deliveries** after a refused claim. One timer tracks the earliest deadline, including independent claim retries after 5, 10, 20, 40 and then 60 seconds. Only a waiting message within the ten-minute awake window can retry automatically. Startup, missed wake deadlines and uncertain deliveries ask for a decision. A sleep during a pending claim also stops the send.

   The file write requests a flush before rename. Delivery waits for the claim. A successful delivery records a sent marker before cleanup, so an unsuccessful removal cannot replay on restart. An outcome write failure retries the write alone. If the process stops before it can persist the acknowledgement, the durable claim remains uncertain and asks on restart. Tests exercise the three write failures followed separately by list, edit, take-back, restart and sleep, plus an independent second deadline and idle recovery.
2. **Pictures.** Each paste from Harbor’s paste directory gets a separate flushed copy in `scheduled-attachments` beside the schedule. Take back makes a fresh paste for the draft before removing the row. Failed changes roll back new copies. Delivery and removal release them, and startup collects abandoned copies. Outside files keep their paths and are checked at delivery. The regression test paused cleanup after its keep check, scheduled the picture, let cleanup delete the original and recovered the intact picture into the draft.
3. **Sixteen windows.** `main/providers/cold-reads.js` and `transcript.js` admit two cold prefix reads at a time. Selection changes reorder the waiting work through the desktop-only `transcript:select` channel. After three seconds a slow read lends its place once. Closing releases a pending reference immediately. File discovery, validated cache hits and live tails continue independently. The controlled test held both places, changed selection, closed a queued window, opened a cached session and applied a live append. With the barrier removed and snapshots cleared, 16 generated files of about 4–8 MiB took **32 ms for the selected session and 109 ms for all 16** in the final run. These are provider timings with generated records, excluding screen painting.
4. **Session files.** `main/panel.js` asks `main/providers/artifacts.js` for the session before the 500-item cut. The panel and Files share the index pass. A page older than 501 other sessions’ files appeared in the requested panel while Files kept its 500 results. A Files refresh kept the panel thumbnail available and deletion removed it.
5. **Picture chips.** `shared/preview.cjs`, `main/preview.cjs` and `renderer/panel/Preview.jsx` use the file name for spots and areas and retain the full quoted path and percentages. The tests include both path separators and brackets in the name.

### Round six verification

From `C:\dev\.orch\harbor\images-ondemand\app` the seven touched test files passed **121 tests**, with zero failures, skips or cancellations.

```
npm test -- main/send-later main/prune-old-files providers/transcript-perf main/rpc-router providers/artifacts.test main/panel.test main/preview.test
```

Still to check in the app are live send and power transitions, crash recovery on the actual filesystem, picture preview after take-back, selected-window paint time on real logs, older-session thumbnails and the picture chip in the composer and sent message. Failure tests use controlled refusals and a simulated delivery target. The write test checks the flush option and rename order. It cannot prove physical persistence during a power loss.

Updated the conversation, view and performance rules and release notes. The lead’s backend files were untouched. No build, browser, Electron, server or commit.

## Round five

1. **Artifacts.** In `renderer/panel/preview.css` only the toolbar lets the address stretch. The address above the list keeps its own height. The other shared controls are buttons in horizontal rows.
2. **Point at it.** `main/preview-probe.cjs` and `shared/preview.cjs` use the element’s label, its own words and then its heading. A row takes its first cell. Separate rendered lines and cells get commas in the quoted reference.
3. **Console errors.** The preview counts every error and keeps the first 20 distinct lines and the latest 80 others. Repeats increment one line’s count. One pending callback batches the display at 250 ms intervals. The draft includes the total and the grouped lines.
4. **In-page navigation.** `renderer/panel/Preview.jsx` preserves errors and pointing for same-document moves and subframes. The tests cover both navigation flags.
5. **Reopening.** `main/providers/transcript.js` releases watchers and live parsers on close. It serializes the prefix as a single graph to preserve queue, turn and tool references and retains only a compressed buffer plus validation metadata. The least recently used snapshot goes first above 16 entries or 24 MiB of packed data. The measured snapshot occupied **30,311 bytes** of buffer space. Map entries, paths and validation metadata are additional. Heap and process memory were not measured.
6. **No typed prompts.** A reverse probe without a typed marker stops after 1 + 2 MiB and the parser reads forward once. On a generated 105,340,745-byte program-led session with 1,024 tool results, the old code scanned the prefix twice across an explicit close and reopen. It took 133 ms to open and 121 ms to reopen. In the final run it took 135 ms and **9 ms** respectively. The reverse probe read 3,145,728 bytes. One forward prefix scan covered 104,209,284 bytes. Reopening hit the snapshot and returned identical rows. These are individual timings from `app/test/providers/transcript-perf.test.js`, not measurements of the lead’s real sessions.
7. **Step summaries.** Desktop and phone use `renderer/stage/step-rows.cjs` for plain action names, including trimmed runs. Looking up tools is distinct from performing the actions. Unrecognized tools get a count and their names in the tooltip.
8. **UTF-8.** The main and subagent readers now retain partial records as bytes. A regression test checks all five boundaries of one four-byte character, including all three interior splits. It verifies the live text and byte positions of subsequent records.
9. **Local page assets.** `main/panel.js` and `main/index.js` allow JSON, CSV, TXT, ICO, AVIF, TTF, OTF, WASM, MAP, MP3 and WAV with their media types. Requested and resolved paths must stay inside the authorized folder with no dot names below it.
10. **Badges.** `renderer/panel/panel-model.cjs` builds one map per full answer. Applying 3,000 generated badges took **1.59 ms** in the final test, excluding disk reads, IPC and painting. Intervening updates and removals win. After a watch error, main reattaches and requests one reconciliation read. The test adds an item while the watch is down and verifies recovery.
11. **Send later.** The editor uses the composer’s focus style and puts the caret at the end. Paste cleanup keeps attachments named in scheduled messages, including during saves and across restart. A missing or unreadable attachment holds the entire message for a decision, including on manual retry. Tests cover a shared picture, cleanup after the last reference, removal before delivery and a successful retry after restoration.

### Round five verification

From `C:\dev\.orch\harbor\images-ondemand\app`, 224 tests passed in 10 files, with no failures, skips or cancellations.

```
npm test -- main/preview.test main/panel.test main/prune-old-files main/send-later providers/thinking-replay providers/transcript-perf providers/transcript.test renderer/panel-model renderer/session-tools renderer/step-rows
```

The remaining real-window checks are list height, row names and separators in rendered pages, console flooding and in-page navigation, file loading in Chromium, desktop and phone tooltips, badge repaint after a real watcher failure, editor focus and actual scheduled delivery. Recheck warm opens and memory with the live session mix. No build, browser, Electron, server or commit. The history, delegation, title and store files were left alone.

## Round four, opening cost

The counts-only `C:\dev\.orch\harbor\scratch\look\open-cost.cjs` comparison used the same five files, in brief order, with `C:\dev\harbor today` followed by `C:\dev\.orch\harbor\images-ondemand new`. Two logs grew from 108 and 281 MB to 111 and 286 MB. Each pair gives today’s app followed by this worktree. Times are milliseconds. These are individual runs, so disk contention and other work affect elapsed time.

| MB | Processor | First open | Longest hold | Open again after close | Rows returned |
|---:|---:|---:|---:|---:|---:|
| 111 | 828 → 672 | 4072 → 373 | 21 → 15 | 15 → 306 | 201 → 751 |
| 129 | 874 → 531 | 714 → 291 | 23 → 12 | 19 → 286 | 175 → 634 |
| 286 | 1594 → 984 | 1461 → 630 | 22 → 12 | 31 → 626 | 204 → 755 |
| 341 | 2047 → 1703 | 1809 → 972 | 31 → 13 | 15 → 868 | 204 → 717 |
| 267 | 3828 → 2203 | 9710 → 1745 | 21 → 14 | 20 → 1751 | 240 → 600 |

All five first opens and processor times were below both the paired measurements and the targets in the brief. The longest hold was 15 ms. **Opening again after an explicit close is slower.** The last close releases the prefix parser and its run index. The replay checks zero prefix cache entries after close. The existing renderer reload cache remains bounded at 16 entries and an estimated 24 MiB. The timing tool does not measure retained heap or process memory. Sixteen simultaneous restores still need measurement in the app.

`main/providers/transcript.js` checks plain Claude logs backwards in growing chunks up to 4 MiB. It seeks a typed turn boundary, reads the opening prompt separately and verifies the three 240-row allowances with the forward parser. It streams forward if the cut cannot be verified, including when an allowance never fills. Other provider formats and compressed logs use the forward path. It skips request copies and avoids parsing redundant large tool output. Earlier messages and pictures still come from the original file.

`test/providers/thinking-replay.test.js` compares 19 record splits with a whole reading, including queue state, pending tools, turns and clipped runs. A separate long-turn test exercises an actual backwards cut and reads the earlier answer. Generated live and fresh prompt/reply counts agree at 6/180, 11/94, 8/73 and 51/162. No private transcript content is included here.

## Round four, preview

- `main/index.js`, `main/panel.js`, `main/preview.cjs`, preload and RPC wiring give a visible desktop page its own sandboxed guest in `persist:harbor-preview`. Main denies Node, preloads, permissions, file URLs and downloads. Refusing downloads avoids another save dialog. A disk page has a stable origin based on its canonical path. Relative links get their own origin. Asset requests repeat the real-path check. Same-site popup links stay in the pane and other web popups go to the default browser.
- `renderer/panel/Preview.jsx`, `SidePanel.jsx`, `use-panel.js`, Stage and the panel styles implement Back, Forward, Reload, address entry, browser and folder actions, fit and three device widths, zoom, error counts, recovery and separate pane widths. The edge drags from 320 px to the stage width. Double-click resets it. Fill and restore keep the composer. The guest has a drag cover. A local page has one folder watch, restricted to the page and loaded assets. A burst of saves reloads once and restores scroll. Sites use their own server. Stored URL items use the existing panel list and tray.
- `shared/preview.cjs`, `main/preview-probe.cjs`, Preview, ComposeEditor, compose-doc, CommandBar and Conversation implement Point at it. Ctrl+Shift+P toggles the tool. The host draws the crosshair, label and outline. Up and Down walk the ancestry. Escape stops and Shift keeps pointing. An isolated query checks the selector against the picked node, including escaped IDs, repeated rows, open shadow roots and same-origin frames. Main requires a matching native press and release on the armed host. Images use percentages for a spot or rectangle.
- Each reference is one composer chip with a quoted, bounded, single-line tooltip and wire value. Disk line numbers require one exact opening-tag match. Drafts, cut and paste, Backspace, sent display and hover reuse the reference. Console errors go into the draft without submission.

## Round four, eleven findings

1. Sidebar, usage-reset and styles keep the fold arrow visible and carry warning colours into the folded line.
2. The stylesheet test limits tabular figures to numeric selectors. Prose, titles and fields use normal punctuation.
3. SessionTile and sharing styles keep the selected header and composer in the first F8 mode. The next press conceals them.
4. Renderer preferences restore the last mode before paint, default to off and keep that choice on a failed read.
5. Send later delivers up to ten minutes late while awake. Restart, wake and longer delays require confirmation. The scheduler uses the panel store’s replacement helper and recovers failed writes on the next event. Later offers an At field, three quick times and reset plus one minute. Escape and switching sessions close it.
6. Artifact rows use line icons for pages, documents, pictures, film, PDFs and changes.
7. FileName preserves the full name for assistive technology and copying. Human titles stay in one piece.
8. The rail preview leads with the title, then state, prompt and reply.
9. Stage shifts the grid when it fits, gives all free height and width to one selected window when necessary and covers the grid below 320 px free. The grid keeps its slots. The wordmark appears whole or hides.
10. Jump and stage-resolve remove repeated command labels and the unwanted Agents match. Open the windows just closed merges the last bulk close with windows opened since.
11. Review labels binary changes Not text and keeps picture labels.

Updated the F1 guide, release notes and the view, conversation and performance rules.

## Round four, review fixes

Reviewed the branch difference against `ryan-prs`, the working changes and new files. Five focused regression tests failed before their fixes and passed afterwards.

- A side question could type after a pane closed. Recheck ownership before typing and before accepting an answer. A take-back could lose the returned words when the next screen read failed. Keep confirmed pops in the draft and recheck before clearing. A late queue edit now checks the current draft.
- A second opener could receive an empty transcript during the first read. Wait for initialization and release each reference once. Ignore stale opens and updates after closure or renderer reload. Resolve duplicate tiles once, including when undoing a bulk close.
- A same-size replacement could reuse old row numbers. Check file identity, size and modification time. Reject a stale page or run after closing or replacing a transcript. Compaction changes the lifetime used by earlier pages. The renderer clears old cursors and ignores late answers.
- A preference broadcast from another window could lose to an older save reply. Retain the latest broadcast during a pending save and apply stricter hiding immediately.
- Both session ID upgrade paths carry draft routing, focus, review notes and side questions forward. Cancellation still addresses the original question. Archiving the selected session closes its panel. The save watcher compares file paths so refreshing metadata does not break reload.

## Round four, verification

From `C:\dev\.orch\harbor\images-ondemand\app` the final run covered 29 files and 513 tests. 511 passed, 0 failed and 2 skipped. Both skips require the optional 108 MB transcript fixture for paging and payload size.

```
npm test -- providers/thinking-replay providers/transcript.test providers/transcript-earlier providers/transcript-audit providers/transcript-perf providers/transcript-tasks providers/transcript-images main/transcript-window main/no-whole-transcript-read main/panel.test main/preview.test main/rpc-router renderer/panel-model renderer/compose-doc renderer/compose-keys renderer/session-tools renderer/command-bar-attachments renderer/no-decorative-gpu-cost renderer/usage-reset renderer/rail-meter-layout renderer/app-preferences main/send-later renderer/jump-model renderer/stage-resolve renderer/review-model main/queue-take-back main/side-question renderer/side-model renderer/earlier
```

No build, browser, Electron, server, install or commit. The offscreen drive `C:\dev\.orch\harbor\images-ondemand\app\scripts\drive-preview-win.js` was written and left unrun. It uses temporary app data, a local fixture, native mouse events through the debugging protocol and a fake send.

### What needs a real window

- Run the drive for the local link, Back and Forward, separate page storage, console error, refused file navigation and permission, outline and click suppression, chip, focus and exact sent line, stylesheet save and restored scroll, localhost with framing denied and guest teardown.
- Check restart persistence, new-window routing, refused downloads, unreachable addresses, Reload and guest crash recovery. Inspect watch and process release after changing tab, closing the panel, archiving or closing a window. Save HTML, script and picture files in bursts. Check that an unrelated save and a site cause no reload. Put errors into a draft without sending.
- Check every width and zoom, drag capture, reset, fill, restore, tray and search layering. Check pointer precision, keyboard entry from the page and composer, Up, Down, Shift, Escape, chip hover, selection, editing, clipboard, saved drafts, sent chips and image spots and rectangles.
- Inspect 1422 × 848 and 956 × 574 with four and sixteen windows. Check the selected tile and grid restoration, wordmark, arrow, colours, punctuation, icons, full titles, copying, binary labels, command results and undo. Check both F8 modes, first paint, capture protection and two-window preference changes.
- Verify actual awake delays, wake, restart, reset timing, Windows rename contention and delivery. Exercise pane closure and ID changes during real side questions and take-backs, two windows on one session, earlier reads during compaction and sixteen-window startup time and memory.

## Previous rounds

## 4. Conversation, round three

`main/providers/transcript.js` holds 240 messages, 240 steps and 240 thoughts independently. The newest 120 messages are protected even when old pictures and prompts fill the window. Reopening resumes the same parser across the cached prefix and tail. A trimmed run keeps its counts and file positions. Expanding it reads the missing work. Earlier pages still join at record boundaries.

The first three numeric columns come from the lead's measurements in `briefs/astra-round-3.md`. The last two are new measurements from generated JSONL with those proportions, including tool results and a split across the 1 MiB tail. They are separate from the original sessions. Pairs are prompts and replies.

| Session | Written prompts, replies, thoughts, steps | Before round one | After round one | Round three live replay | Round three fresh open |
|---|---|---|---|---|---|
| 1 | 6, 180, 236, 415 | 2, 92 | 3, 107 | 6, 180 | 6, 180 |
| 2 | 11, 94, 138, 285 | 9, 56 | 9, 67 | 11, 94 | 11, 94 |
| 3 | 8, 73, 61, 165 | 8, 64 | 8, 73 | 8, 73 | 8, 73 |
| 4 | 51, 162, 86, 568 | 28, 75 | 28, 81 | 51, 162 | 51, 162 |

- All eight original checks in `app/test/providers/thinking-replay.test.js` failed before the change. The generated first session kept 6 prompts and 71 replies then. Now all 17 replay tests pass. Applying incremental updates, reopening twice and expanding the first session recovers all 415 steps and 236 thoughts in order.
- Desktop and phone share `renderer/stage/step-rows.cjs` and `use-run.js`. Thinking alone has one muted line. In a mixed run the steps supply the label and the latest thought uses the working line. Closed runs mount no detail rows. The phone and its offline cache count 60 messages. `transcript:run` reads only a displayed fold of an open session.
- The phone's first update with a prompt and one or 2,000 thoughts measured 491 bytes either way. With a trailing reply, one and 200 thoughts measured 547 and 549 bytes. The reply key grew by two digits. Both sent three rows with no hidden body. Before the change those sizes were 532 and 18,139 bytes. Twelve successive thoughts each changed one folded row.
- Claude writes thinking parts. Codex can write reasoning summaries and matching events, which fold once. Gemini's recorded planner steps include a thinking field. The Cursor examples reviewed contain text and tools. No native Cursor thought was verified. A generated Cursor thinking part follows the same progress path. Empty or encrypted reasoning has no text to show.
- Only answer text supplies reply actions, voice, session previews and returned worker results. Tests cover those paths, team title context, tray and notification labels. Tool pictures stay with their step. The desktop can restore an evicted picture from its transcript.
- Real-screen checks remain for scroll anchoring, opening a long run, picture recovery, the active thought line and phone reconnect. No live transcript was replayed in this round.

Round three ran 367 tests across 25 files from `app`. 365 passed, none failed and two optional tests skipped because the 108 MB transcript was absent.

```
npm test -- providers/thinking-replay providers/transcript-earlier providers/transcript-audit providers/transcript.test providers/transcript-tail providers/transcript-perf providers/transcript-images providers/transcript-codex.test providers/transcript-gemini providers/transcript-tasks main/transcript-window main/rpc-router renderer/step-rows renderer/session-tools renderer/turn-run renderer/earlier shared/transcript-blocks providers/provider-preview providers/team-fold renderer/needs-tray main/notify.test renderer/reply-tools renderer/copy-flavors web/phone-return providers/codex-inherited-history
```

## 1. Side panel

- `main/panel.js`, the main, RPC and preload wiring, `renderer/panel/`, `renderer/review/`, Stage, TitleBar and EditsCard implement Artifacts, Changes, Files, Activity and Ask. Ctrl+J toggles the panel. Width, tab and open state persist. The panel stays above the composer. Overlay and shift the grid when more than four windows share a viewport below 1800 px or a column would fall below 300 px.
- Local real-path checks cover the session folder, changes and listed items. External pages use their own folder for assets and a white background. Detect text byte order marks before checking for binary data. Limit text to 1 MiB. Scripts only offer Show in folder. Page file matches, text and diffs in groups of 200.
- Use file icons, picture or page previews, short times and aligned carets. Omit `.git` and picture line totals. Share line notes between recorded changes and saved patches. Open file can jump to a selected text line. Activity reuses reported plans, jobs and helpers without a second clock.
- Check 956 × 574, four and sixteen windows, the rightmost selection, resizing and closing, composer focus, raw terminal keys, large files, page assets, media and sending notes.

## 2. Updates

- `renderer/needs/`, `renderer/index.jsx` and `panel/use-panel.js` merge unseen finishes and panel items by session below questions. The tray drops the title when narrow. Clear includes updates beyond the first eight. One watch covers receipts, which expire after 30 days. Quiet commands make silence an unreliable alert, so it stays out.
- Check narrow counts, quick answers, opening an artifact and clearing updates across restart.

## 3. Search

- `renderer/jump/`, TitleBar, index, Sidebar, TasksView and `stage/stage-resolve.cjs` connect Ctrl+K and the magnifying glass to sessions, files, plans, settings and commands. Keep the rail filter independent. Require an explicit task prefix to create a task. The jobs: filter finds background work. Bulk commands gather up to 16 waiting sessions, close finished windows or keep one. Sessions continue running.
- Check pointer and keyboard use in all six views, focus return, task persistence and a full grid.

## 5. Messaging

- `main/{side-question,session-send,queue-take-back,send-later}.js`, `main/providers/queue-pop.js`, `renderer/side/` and `renderer/stage/` (CommandBar, QueueList, QueuePanel, PeerMessage and Later) support separate Claude questions, editable waiting messages and expandable peer messages. Ask keeps answers in memory. CLI take-back requires verifiable text and excludes pictures.
- Send later stores text, attachment paths, session and time in `scheduled-messages.json` beside the desktop config. One timer tracks the next local time or plan reset. Persist a claim before sending to prevent replay. Missed times at startup or wake, callbacks over ten minutes late, failures and interrupted deliveries ask for a decision.
- Check live CLI echo and cancellation, draft restoration, plan resets, delivery with attachments and actual sleep and restart.

## 6. Daily use and sharing

- `renderer/sidebar/` folds plan usage into one remembered line at the 75% warning threshold. A 500 ms hover reads recent prompt, reply and state without opening a window. A bounded transcript tail can miss older text. `main/providers/folder-facts.js`, NewSessionConfig and folder-summary show branch, local changes and plan room. FileName preserves suffixes. HelpOverlay and guide put shortcuts before the six views.
- `shared/sharing.cjs`, preferences, main/index, notify, renderer/index, sharing.css, TitleBar, Sidebar and SessionTile implement F8 and separate capture protection. Hide other windows, hide all, then show all. Hidden surfaces do not paint. Search offers only sharing controls and Preferences. Notifications omit private text. Apply protection to all windows including new boards. Both choices start off and persist.
- Conversation, conversation-tools, ReplyTools, AskCard and PlanReview add Ctrl+F over loaded messages, a return marker, Latest, Copy, Quote and read-only review. F6 visits the next question. Double-click the panel edge to reset width. Neither recorded exit prompt (2.1.321 or 2.1.346) proves a route for notes with an answer. Answer in the terminal. See `IDEAS.md` for the remaining decisions.
- Check rail space and previews, clipboard, navigation, live plans and folder changes. Inspect pictures of both F8 modes in every view including open menus, pictures, raw terminals and popped-out boards. Confirm a separate viewer and screenshots show no protected window content. Unit tests cover state, output markup and protection calls. They cannot prove the captured pixels.

## Verification

Round one passed 826 targeted tests in 34 files. Round two passed 507 in 32 files, with zero failures, skips or cancellations. The runs overlap. Updated the view and conversation rules and release notes. No build, browser, Electron, server, install or commit. Left the panel CLI and its tests alone.

Round two from `app`

```
npm test -- main/panel.test renderer/panel-model renderer/review-model renderer/step-rows renderer/session-tools providers/transcript-earlier providers/transcript.test renderer/needs-tray renderer/usage-reset renderer/rail-meter-layout renderer/app-preferences shared/preferences renderer/wizard-model setup/ipc.test main/notify.test main/rpc-router renderer/jump-model renderer/no-decorative-gpu-cost renderer/conversation-tools renderer/plan-review main/session-send-key-hint-case renderer/earlier renderer/unseen-completions renderer/conversation-scroll renderer/rail-clock renderer/stage-resolve main/send-later renderer/queue-model renderer/command-bar-attachments providers/folder-facts renderer/folder-summary renderer/new-session-codex
```
