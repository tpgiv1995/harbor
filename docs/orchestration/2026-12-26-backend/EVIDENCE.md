# Harbor's backend: the need and what was measured

2026-12-26, before any change. Everything here is a measurement on the owner's computer, or is marked as an assumption. No cause and no solution is named on purpose: two reviewers find those on their own first.

## What Harbor is

A Windows desktop app (Electron 37.10.3, Node 22.21.1 inside) and a phone server (Node 24.19.0, `app\src\server`), both on one laptop. Both run the same rail pipeline (`app\src\main\sidebar-bridge.js` and `providers\`), each for itself. Up to 16 session windows are open all day. A daemon (`app\src\daemon`) holds the terminals, one keeper process per session. One person uses it. The laptop also runs dozens of agents, their test runs, and games.

The source of truth is other programs' files, which Harbor only reads: Claude's transcripts (`~\.claude\projects\*\*.jsonl`), Codex, Cursor and Gemini logs. Everything Harbor saves about them is derived. Its own truth is small: notes, tasks, boards, session names, settings, waiting messages, what a session put in the side panel.

## Sizes

| What | Now | Notes |
|---|---|---|
| Claude transcripts | 41,435 files, 180.5 GB, 588 over 50 MB | 38,428 are headless runs (`entrypoint` = `sdk-cli`), 2,338 typed sessions |
| Started per month | Aug 624, Sep 917, Oct 6,255, Nov 14,072, Dec 1 to 26: 18,914 | |
| Written in the last 3 days | 11,229 sessions, about 48 GB | nearly all headless |
| Codex, Cursor and Gemini logs | 12,875 files | |
| Changed in the last 10 min, last hour, 48 h (at 3 AM) | 28, 61, 9,935 | |

Growth to plan for (assumption): 170,000 sessions in six months at December's pace, 700,000 at the pace of the last three days; about 1 million in three to four years. Whether every session must be in every list is a question for you, not a given. Nothing may be lost: any session can be found and opened, however old.

## What the running app spends

About 10 sessions alive, at night. Averages since each program started:

| Program | Up | Processor | Read | Written | Memory (commit) |
|---|---|---|---|---|---|
| Desktop, main process | 5.1 h | 8,439 s (46% of one core) | 86.4 GB | 21.1 GB | 2.1 GB |
| Phone server, no phone in use | 32.1 h | 20,750 s (18% of one core) | 187.4 GB | 45.9 GB | 2.0 GB |

A 40 s sample of the desktop: 54% of a core, 152 MB read and 169 MB written a minute. Renderer 10% and 264 MB; session daemon 2.5% and 407 MB; ten keepers 3.7% and 654 MB together.

Processor time by thread in the desktop's main process since start: 2,860 s, 802 s, 737 s, and four threads of about 455 s each. In a 40 s profile the main script thread was 90% idle and its three workers 94 to 99% idle. So most of the processor time is not in the script threads. The profiles are `C:\dev\.orch\harbor\scratch\look\prof\*.cpuprofile` (main, its workers, the phone server, its workers); `node C:\dev\.orch\harbor\scratch\look\fs-callers.cjs <file>` lists which code makes the file calls.

Files saved whole, both programs together, over two minutes:

| File (`~\.cache\harbor`) | Size | Saves a minute | Written a minute |
|---|---|---|---|
| `index.json` | 65 MB (first prompts are 42 of them) | 0.5 | 31 MB |
| `background-fold.json` | 6.1 MB, 9,936 files followed | 3.4 | 20 MB |
| `provider-row-facts.json` | 20 MB | 0.5 | 10 MB |

These add up to 61 of the 169 MB a minute; the rest is not explained yet. `artifacts-index.json` is 14.5 MB. Reading `index.json` back took 16 s once (cold, right after a save) and 0.2 s to parse. Saving it after one change costs 0.66 s on its worker thread.

Building the full session list outside the app (`rail-heap.cjs`): 12.6 s, 41,424 rows, 210 MB in the main thread and 795 MB for the process; as JSON it is 92 MB, 61 of them the `meta` field.

`~\.cache\harbor` is 556 MB: crash dumps 127, pasted pictures 141, previews 53, and 7,033 files in `context\`. Left-over `.tmp` files stand beside `notes.json` and `tasks.json` in `~\.harbor`.

## The branch `side-panel` (this folder), which adds

Thinking and steps folded in the conversation (`providers\transcript.js`), a side panel with files, changes and activity (`main\panel.js`, `shared\panel-store.cjs`), search for everything (Ctrl+K), find in a conversation, messages sent later, a side question, hiding contents. A web previewer (`<webview>`, its own partition) is being built now and is not in this folder yet.

Opening one window, processor time, five real transcripts, today's app and this branch: 0.8 and 1.5 s, 0.7 and 1.2 s, 1.2 and 3.5 s, 2.0 and 4.6 s, 3.1 and 4.4 s. Harbor opens up to 16 at start. The builder has this as its first task now (read backwards from the end). `node C:\dev\.orch\harbor\scratch\look\open-cost.cjs <root> <name> <files>` measures it.

## Rules that stand

- `docs\claude\performance.md` is the record of every earlier performance repair and why. Read it whole: much of what is there was built as an answer to a real failure.
- The rules for data work: `~\.claude\skills\backend-data\references\start-here.md` and its checklists L1, L2, L4, L5 and L25; the chapter `C:\dev\ai-dev\playbook\06-backend-and-data.md`.
- Transcripts belong to other programs: never changed, moved, thinned out or deleted.
- No window on the screen, nothing slower to the eye, no message lost.
- Harbor is public and also runs on macOS and Linux, on computers with 20 sessions as well as 40,000.
- The app must keep working through an update, with an old and a new version of its files, and when a file is damaged.
