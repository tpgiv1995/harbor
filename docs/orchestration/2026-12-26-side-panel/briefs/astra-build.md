# Harbor: a side panel, search for everything, and the small agent tools, in today's look

You are the engineer and interface designer who builds this. A Claude session leads: it wrote the foundation, photographs your work in the real screen, reviews it and commits it. You cannot ask questions; make a sensible choice and write it down.

## Where you are

- This folder is a git worktree of Harbor (Electron, React 19, plain CSS), branch `side-panel`, made from the update branch `ryan-prs`. Work only here. The app is in `app\`.
- Read first: `CLAUDE.md`, then `docs\claude\views.md`, `docs\claude\conversation.md` and `docs\claude\performance.md` before you touch what each covers. Their rules bind you.
- The branch `agent-parts` in the same repository holds finished, tested functions that were built inside a layout the owner turned down. Read them with git: `git diff ryan-prs...agent-parts -- <path>`, `git show agent-parts:<path>`. **Take the functions, never the layout.**
- Pictures of today's app: `docs\orchestration\2026-12-26-side-panel\private\today-16.png`, `today-4.png`, and the new tray, `tray-open.png`. Open them before you design.
- Parts with working examples: `C:\dev\ai-dev\library\components\<name>` (`node C:\dev\ai-dev\tools\pick.mjs --kind component "<what is needed>"`). Rules for screens: `C:\dev\ai-dev\playbook\08-look-and-feel.md`.

## The decision this rests on (2026-12-26)

**The current look stays.** Layout, colours, photograph, fonts, window headers, left pane and message box stay as they are. Three rounds of new designs were turned down, always for the same reason: too much on the screen, and surfaces that ran into each other. So:

- Everything new is hidden until it is wanted, or replaces something that is there now. Nothing new stands at rest except one small button in the title bar.
- It must look as if it had always been in this app: the tokens in `app\src\renderer\styles.css` (`--glass-panel`, `--glass-2`, `--surface-1..3`, `--ln`, `--tx`, `--sub`, `--ac`, `--live`, `--warn`, `--err`), its corner radii, its type sizes. No new colours, no gradient, glow, blur, or movement.
- No coloured bar at the left of anything, no small capitals with letter-spacing in new parts, no box inside a box, no emoji. Figures use `var(--font-ui)` with `tabular-nums`, never a code font. Code uses `'Lucida Console', 'Courier New', monospace` (its zero is plain).
- Plain words on every label.

## What to build

### 1. The side panel on the right

A panel the owner keeps hidden and opens when wanted. It follows the selected window and gives that session extra tools.

- **Place:** beside the window grid, above the message box, inside `Stage` (a row holding the grid and the panel, the `CommandBar` under both). It never covers the message box. With up to four windows, or on a screen at least 1800 px wide, it takes its width from the grid. With more windows it lies over the right part of the grid instead of squeezing the windows. 420 px wide, drawn wider or narrower at its left edge (320 to 900), remembered with its open or closed state and tab.
- **Opening:** one button at the right end of the title bar, the mirror of the session rail's button; a key (choose a free one, add it to `HelpOverlay.jsx`); the "Review" link on an "Edited N files" card. The same button or key closes it, Escape in it closes it, and the focus goes back to the message box. A small dot on the button when the selected session put something new in it.
- **Head:** the tabs, the session it belongs to in one quiet line, a close button.
- **Tabs:**
  1. **Artifacts**: what this session made to be looked at. First what the session put there itself (`panel-store.cjs`, below), then the pages, pictures, PDFs and videos the artifacts index knows for this session, newest first, each once. A row: small preview, title, when, size. A press opens it in the panel: page, picture, PDF, video, formatted Markdown, text with line numbers, or a diff. Back, Open, Show in folder.
  2. **Changes**: what this session changed, file by file, with notes on lines that are sent back to it. `session-changes.js`, `patch-files.js` and `renderer\review\` are already here (they came from `agent-parts` and still wear its styles and its own header). "Last turn" or "Whole session". A diff an agent put in the panel opens in the same review, with notes.
  3. **Files**: the session's folder as a tree, one level read at a time, and a search by name (`git ls-files` in a git folder; outside git, say that search needs one). A press opens the file in the same viewer.
  4. **Activity**: where its plan stands, what runs in the background, who works for it. The parts are on `agent-parts` (`PlanDock.jsx`, `BackgroundJobs.jsx`, `run-pulse`, `turn-run.cjs`). Choose the best name and leave out what the window already says.
- **Reading is limited** to the session's own folder, the files in its changes, its panel items and the artifacts index, checked in the main process on the real path. Its answers never go to the phone server (`LOCAL_ONLY` in `rpc\channels.js`). "Open" never starts a program or script; those only offer "Show in folder". Text is read up to 1 MB and says when it is cut; a binary file says so.
- **No timers and no polling.** Read when it opens, when the session changes and when the session stops working; the main process watches the panel folder and tells the renderer. A closed panel costs nothing.

**The foundation, done by the lead, do not rewrite:** `app\src\shared\panel-store.cjs` (what a session puts in the panel: one JSON file per session under `~\.harbor\panel`, `HARBOR_PANEL_DIR` for tests), `app\src\main\providers\patch-files.js` (a diff as files), and the command `bin\harbor-panel` with its test (the lead is writing it now). You write the main process side (`app\src\main\panel.js`), the channels, the preload and the screen. Entries older than 30 days go with `prune-old-files.js`, called when the panel is read.

### 2. The tray holds key updates too

`app\src\renderer\needs\` is the tray in the title bar. Today it lists who needs an answer. Add **Updates** under that: sessions that finished and have not been looked at (`attention` already knows them), and what a session put in the side panel and has not been seen. A press opens the window (and the panel, for the second kind) and marks it seen; one quiet "Clear" marks all. The bar speaks of one thing: "2 need you" first; when nobody does, "3 finished"; when nothing is new it is not there. At most eight updates, then "and 5 more". Also a session that is working but has said nothing for longer than usual, if `agent-parts` can tell that without false alarms (`RunPulse`); if it cannot, leave it out and say why.

### 3. Ctrl+K searches everything

`renderer\jump\` on `agent-parts` (model, screen and tests): sessions open and old, files, commands, settings, plans, and a new task typed in. Restyle it to this app. Ctrl+K opens it; the rail keeps its own search field, reached by a click. If the rail's search does something this does not, this must do it too.

### 4. Thinking and steps no longer flood a window

Thinking summaries are switched on for every plan, so a session writes one between nearly every two steps. On `agent-parts`, `transcript.js`, `step-rows.*`, `turn-run.cjs`, `earlier.cjs` and `use-earlier.js` fold thinking and steps into one line that opens, keep prompts and replies from being pushed out, and load earlier messages on scrolling up. Bring that function here, drawn like today's step rows ("Ran 2 commands"). The phone reads the same blocks: check `src\server` and `web\src` still show what they show today, and never less.

### 5. Side question, waiting messages, one-line peer messages

From `agent-parts`: a question beside the conversation that never becomes part of it (`main\side-question.js`, `renderer\side\`), waiting messages that can be edited, moved, removed or taken back (`queue-take-back.js`, `queue-pop.js`, `QueueList.jsx`, `queue-model.cjs`), and a message from another session as one line that opens (`PeerMessage.jsx`). Same function, today's look. The side question may live in the side panel if that is calmer.

### 6. The small things, after a sweep of everything (changed by the owner, 2026-12-26: no fixed number)

1. **The plan usage at the lower left can be collapsed** (asked for by name). Collapsed it is one line that still tells what matters: any plan that is nearly full or full, by its letter and percent, else one quiet word; the sessions above it get the room. The choice is remembered. Opening shows exactly what stands there today.
2. Sweep the whole library in `C:\dev\ai-dev\library`, every part on `agent-parts` and every surface of this app, and build what makes the most sense for a person with 16 sessions open all day. There is no fixed number: a thing goes in when it saves work every day, and it stays out when it only decorates, adds something at rest, or repeats what is there. Write the reason for each one you build and each one you leave out into `IDEAS.md` in the run folder, best first.

## Rules of the work

- Order: 4, 1, 2, 3, 5, 6. After each part the app works and its tests pass.
- Every rule and word a screen needs that can be decided without React sits in a `.cjs` model with tests, as the neighbours do. Tests for every new function; bring the tests of what you take over.
- `.js` and `.cjs` twins in `src\shared` stay identical.
- `App` in `index.jsx` takes `useCallback` from `renderer\use-callback.js`, never from React.
- Every popover goes through a portal to `document.body`.
- No person's words, names or opinions in any file. No client or project names from real transcripts: made-up examples only.
- **Run only the tests your change touches**: from `app\`, `npm test -- <name> <name>`. Never the whole suite, never `npm run build`, no browser, no Electron, no server, no install, no other agents: this computer is in use. The lead looks at the screen.
- Do not touch `C:\dev\harbor` or any other worktree. Do not commit; the lead commits. Leave `bin\harbor-panel` and `test\bin\harbor-panel*.test.js` alone.
- Update `docs\claude\views.md` and `conversation.md` with one bullet per new rule, `CHANGELOG.md` in words a user understands, and `HelpOverlay.jsx`.

## Done when

All six parts work in the code as described, the touched tests pass, and `docs\orchestration\2026-12-26-side-panel\RESULT.md` says for each part: what was built, the files, what you decided and why, what is not proven without the real screen, and what you left out.

Final message: a short summary of the same, with the exact test command you ran and its counts.
