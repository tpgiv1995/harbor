# The sweep: what makes sense for 16 sessions open all day

2026-12-26. Read: the 170 or so screen parts in `C:\dev\ai-dev\library`, the parts on `agent-parts`, and today's app (searched for each thing below in `app\src`). A thing goes in when it saves work every day and shows nothing until it is needed.

## Build

| What | Why | Today | Part to look at |
|---|---|---|---|
| **Plan usage folds away** | Asked for by name. The sessions above it get the room | Always open, 12 or more rows | `app-shell-sidebar` |
| **A search button in the title bar** (asked for by name) | Search for everything must be found without knowing its key | Ctrl+K only | A magnifying glass, first in the row of buttons at the right end of the title bar, before plan usage; same size and style as its neighbours; tooltip "Search everything (Ctrl+K)"; opens and closes the same search; there in every view and in the smallest window |
| **Find in a conversation (Ctrl+F)** | The commonest thing one does in a long chat | Nothing: no find anywhere in the app | `search-bar`; must also find in what is not loaded yet, or say how far back it looked |
| **A plan is reviewed in the window** | A session that shows a plan and asks to start is answered in the raw terminal | Drawn only by the terminal (`dialog-state.cjs`) | `plan-review`; `PlanReview.jsx` on `agent-parts`. Notes on a line go back with the answer. Prove the answer path against a recorded screen; if it cannot be proven, the review is read-only and says to answer in the terminal |
| **"New since you looked"** | Coming back to one of 16 windows, one searches for where one stopped | Nothing marks the place | `since-you-looked`: one thin line with those words above the first unseen message, gone when the next message is sent |
| **Back to the latest message** | Scrolled up, there is no way back but the wheel | Nothing | `thread-scroller`: a small round button at the lower right, only while scrolled up, with the count of new messages |
| **Copy or quote a reply** | Replies are pasted into mail and other sessions all day | Select by hand | `answer-actions`; `ReplyTools.jsx` on `agent-parts`. On hover only |
| **A look at a session without opening it** | 500 sessions in the rail, one line each | A click opens a window and moves the others | `peek-card`: resting on a rail row for half a second shows the last prompt, the last reply and the state. `session:preview` is already there |
| **Work on many windows at once, from Ctrl+K** | 16 windows fill up with finished ones | One by one | `bulk-actions`: "Close the windows that are finished", "Open everything that needs you", "Close all but this one". Commands in the search, no new buttons |
| **Send later** | A plan is full until its reset; a job should start when another is done, or in the evening | Only by staying up | `goes-later`: in the message box's menu: at a time, or when this plan resets. It stands with the waiting messages, can be changed or taken back, survives a restart, and never goes out late without saying so |
| **Nothing private in a shared screen** (asked for by name) | The owner shares the screen with Harbor open | Everything is readable | `privacy-blur`, in two ways; see below |
| **Folder facts in the New session form** | One starts in the wrong branch or with somebody's uncommitted work | Not shown | `ready-check`; `folder-facts.js` on `agent-parts`. One quiet line: branch, changes not committed, room on the chosen plan |
| **Names cut in the middle** | "2026-12-26-side-pa…" hides the part that tells files apart | Cut at the end | `middle-cut`: the panel's file names and paths |
| **The guide tells the truth** | It says "the four views" and "up to four sessions"; there are six and sixteen | Out of date | `shortcut-sheet`: F1 shows today's app, keys first |

### Nothing private in a shared screen

Both are off at first, sit in Preferences and in Ctrl+K, and are remembered over a restart.

1. **Hide contents**, on a free key that needs no thinking: first press hides every window but the selected one, second press hides that one too, third press shows all. Hidden means unreadable for good, not only soft: conversations, titles and projects in the rail and the headers, the message box, the tray, the side panel, pictures, the raw terminal, and the Tasks, Notes, Board, Orch and Files views. States, times, models and plan letters stay, so the owner can still work. A notification says only that a session needs an answer, without its name or words. One quiet line in the title bar says that contents are hidden and which key shows them. No blur filter over large areas (`docs/claude/performance.md`, no decorative GPU cost): choose a way that costs nothing, and prove that no text is left readable in the picture, not only that a class is set.
2. **Leave Harbor out of screen shares**: Electron's `setContentProtection(true)` on every Harbor window, pop-out boards included. The owner sees Harbor as always; the people watching do not see it at all. Say in the setting that screenshots of Harbor come out empty while it is on. The title bar shows a quiet mark while it is on.

## Left out, and why

- **Saved sets of windows** ("open my evening set"): useful, but it needs its own rules for sessions that are asleep. A good next step; Ctrl+K's "Open everything that needs you" covers the daily case.
- **The same prompt to two models, side by side** (`compare-attempts`): strong, but a feature of its own.
- **Saved prompts with blanks** (`prompt-blanks`): skills and slash commands do this.
- **What a session read to get there** (`source-funnel`): the step rows already open to it.
- **Assistant faces, orbs, moving titles, counting numbers, bursts**: they decorate, and this app has no moving parts by rule.
- **Bells and inboxes** (`notification-inbox`): the tray is that.
