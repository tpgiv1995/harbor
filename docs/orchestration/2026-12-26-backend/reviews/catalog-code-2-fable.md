**Second review of the catalog code (reviewer fable, copy `review-s4` against `review-s3`)**

Yes, this may be used on a real machine after the listed tests, with findings 1 to 3 changed first; all nine of my earlier findings are repaired, and the faults left are narrow.

Code paths are under `C:\dev\.orch\harbor\scratch\review-s4\app\src\main\` unless they start with a drive letter. Scripts are in `C:\dev\.orch\harbor\scratch\review-fable-2\`: `t1-catalog.cjs` (cases A to F), `t2-small.cjs` (1 to 4), `t3-stamps.cjs`, and my earlier two run again as `r-s1-owner.cjs` and `r-s4-providers.cjs`.

## Findings, most harmful first

**1. A new Claude conversation in a pane from before the start is refused while the other providers' first listing runs.**
- **What happens:** Claude's look answers "absent" (no file, a new conversation). The thread then asks the other providers. They answer "unknown" until their first listing is complete, and that answer replaces "absent".
- **Order:** a session is opened and not yet written to; Harbor restarts; the first message is typed while the Codex, Cursor and Gemini listing still runs. `sure` asks every 250 ms for 5 s and then refuses with "could not read this session just now".
- **Proof:** `t2-small.cjs` 3: Claude says absent, the others say unknown, the thread answers unknown.
- **How likely:** needs an unwritten conversation across a restart and a first listing slower than about 5 s (a cold disk, large Codex homes). Rare, but it is the case the three answers were made for.
- **Lines:** `providers\catalog-thread.js:163-171` (`:168`); `providers\provider-rows.js` `lookAt`; `sidebar-bridge.js:373-392`.
- **Change:** main says which program the pane runs, and only that store is asked.
- **The same change removes a second cost:** before Claude's list is complete, each look for a session of another provider searches every Claude folder by name (0.6 s by the comment at `providers\history-catalog.js:343-358`), once per turn of that 5 s loop.

**2. Moving in takes no row when the old list spells the folder in another case.**
- **What happens:** entries of `index.json` are kept only if their path starts with the folder exactly as it is spelled now. On Windows a drive letter or folder name in another case is the same folder.
- **Proof:** `t1-catalog.cjs` A2: same spelling takes 5 of 5 rows before any file is read; the drive letter in the other case takes 0, and every transcript is then read from its start.
- **How likely:** not on this machine. `t2-small.cjs` 4 shows the live list's paths match the configured folder, and `t3-stamps.cjs` shows 3,189 of 3,192 sampled files match in size and time (3 had changed in size). On another machine it depends on how the folder was spelled before; the cost there is the whole 180 GB class of reading.
- **Lines:** `providers\history-catalog.js:52`.
- **Change:** compare without case on Windows, and store the row under today's spelling.

**3. Every command-line call beside a running Harbor waits 0.66 s to find the file is held.**
- **What happens:** the guest asks the owner's lock with a 200 ms wait, and SQLite spends it more than once.
- **Proof:** `t2-small.cjs` 1: 660 ms with the 200 ms wait, 28 ms with none. `t1-catalog.cjs` F: `meta` for a known session takes 659 ms beside an owner and 5 ms alone.
- **How likely:** every resume from the window and every picker call.
- **Lines:** `providers\catalog-store.js:223-229`, `:293-297`.
- **Change:** the guest's question waits 0 ms.

**4. A scheduled message that falls due before the first links are drawn becomes a question.**
- **What happens (lines only):** the delivery asks `isDelegated` and never `sure`. Until settled, a session that was not looked at counts as unsure, so the message is refused with "Open the session and check it before sending".
- **Order:** a message is due seconds after a restart, or at any time while the list cannot become complete.
- **How likely:** low; seconds per start.
- **Lines:** `index.js:3608-3614`; `sidebar-bridge.js:324-329`. Waiting sessions are not among those looked at first (`sidebar-bridge.js:366-369`), which the plan lists.
- **Change:** the delivery awaits `sure` first, as `sendCommand` does at `index.js:3443`.

**5. Five seconds still decide in one place.**
- **What happens (lines only):** when a look has not answered in 5 s, `sure` treats the lists as down and lets the action through on what is known.
- **Order:** a headless Claude run begun while Harbor was closed, alive in a pane, with no row yet; the thread is inside one long read. After 5 s it can be typed into.
- **How likely:** rare. The start-time look normally finds such a run by its pane's folder first.
- **Lines:** `sidebar-bridge.js:386-388`.
- **Change:** on a timeout, only sessions that have a row fall back to it; one with no row in a pane from before the start stays read-only.

**6. A log that can never be read keeps its session read-only for good.**
- **What happens (lines only):** a row whose head would not be read is marked `unread`. That holds after settling too, so every action is refused with "try again in a moment", and the file is read again every minute without end.
- **How likely:** only for a broken packed Codex log or a file without rights.
- **Lines:** `providers\provider-history.js:456`, `:474`, `:908-919`; `sidebar-bridge.js:327`.
- **Change:** after some tries, show the row as it is known and say it could not be read.

**7. Small things.**
- A Harbor started while the command line owns the file (it does for as long as its look at everything takes) works on a private copy for up to an hour (`providers\catalog-thread.js:161`). Try to come back after a minute the first time.
- Rows of Codex homes this run does not list are still deleted at the first listing (`providers\provider-history.js:191`).
- `C:\dev\.orch\harbor\scratch\review-s4\app\scripts\drive-plan-surfaces-win.js:161` still seeds a drive from `index.json` and `provider-row-facts.json`, which nothing updates any more, and its pattern no longer matches `background-fold-2.json`.

## Work that goes on for ever

I found no retry, timer or refresh that starts the next one by itself. These run without end, each at a bounded pace:
- a refused file or folder: every 10 minutes at most, each on its own clock;
- a save that fails: every 10 minutes at most;
- a provider listing that fails: every 5 minutes at most, and it counts as asked after three tries;
- a held-back head: every minute (finding 6);
- a private program asking to come back: hourly.

The plan check arms one timer per refresh and tells main only when a plan changed. The side-file check costs about ten stats per refresh.

## Step 6

- The command line reads a running Harbor's or phone server's file as a guest and saves nothing; alone it owns the desktop's file, looks at everything, saves and lets go (`t1-catalog.cjs` F).
- One session is found by id without a look at everything.
- `--rebuild` and `hydrate` are gone, and nothing in the copy calls them. Tools outside the copy were not checked.
- `icon-gen.js` takes the rail's Claude rows once settled. `titles.js` needs its index handed in, and its only caller hands it in.
- `index.json` and `provider-row-facts.json` are read only for moving in. Still naming them: the drive script in finding 7, five tests under `C:\dev\.orch\harbor\scratch\review-s4\app\test\bin\` that write `index.json` as their fixture (they now test moving in), and the icon and titles tests.

## Checked and found sound

- **My nine findings are repaired.**
  - Spelling: 5 rows, no doubles (`t1-catalog.cjs` A); a rebase onto a taken path leaves no orphan prompt (`t2-small.cjs` 2).
  - Retry: a second refused file is asked again in 5 s (C).
  - Slice error: the first file is saved and the second waits its turn (D).
  - Provider rows are kept when a listing fails.
  - Coming back: private, then own, and the session learned meanwhile is found again by the look (E).
  - A remembered link starts a listing (`r-s4-providers.cjs` b).
  - `engines` is 22.13.
  - `r-s4-providers.cjs` (a) is too short to see the three-failures rule; I read that at `providers\provider-rows.js:102-104`.
- **The other reviewer's findings**, the ones I re-read in the code, are repaired: the guard inside the pane's lock, each seed read by itself, the hidden Codex copy, Files waiting for a complete list, complete only after the files of the walk were asked.
- **Exact file numbers:** 893 of 3,192 sampled live files have a number that does not fit a JavaScript number, and the exact time equals the plain one on all of them (`t3-stamps.cjs`).
- **Owner's lock:** unchanged and sound (`r-s1-owner.cjs`).
- **The watch over a silent thread** asks once a minute and gives up only after a second silent minute. I found no ordinary step that long.

## Could be left out

- The look in every Claude folder for ids whose pane runs another provider (finding 1).
- `rememberLink` beside `rememberKeeperIdentity`.
- The 200 ms wait in the guest's question.

Yes, with findings 1 to 3 changed first and 4 to 6 soon after.
