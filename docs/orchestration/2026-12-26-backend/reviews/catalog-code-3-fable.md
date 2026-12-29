**Yes, after the release tests, with changes 1 and 2 first.** Both are small. I found no way into another agent's run that a real machine takes often; the faults are on the person's side.

Scripts (Node 24, run from the copy):
- `C:\dev\.orch\harbor\scratch\review-fable-3\g1-guard.cjs` runs the real `sidebar-bridge.js` with the lists and the daemon stood in for.
- `C:\dev\.orch\harbor\scratch\review-fable-3\g2-providers.cjs` runs the real `provider-history.js` and `provider-rows.js` over 1,500 logs in a temp folder.

All lines below are under `C:\dev\.orch\harbor\scratch\review-s5\app\src\`.

## Findings

### 1. Keys reach the raw terminal out of order whenever `sure` has to wait
- **What:** each key runs its own wait loop with its own 250 ms sleep. Whichever loop looks first after the answer changes goes first, and a key that arrives after the change passes at once, past keys still asleep.
- **Order:** the session's file refuses (row `unread`), a person types a b c d e 100 ms apart, and the file answers 0.42 s later. They arrive as e c a d b (g1 case 1). When the file refuses for long and the pane vouches after five seconds, they arrive as a b e c d (case 5).
- **How likely:** seldom, because it needs a file that does not answer (a scanner, a backup, a provider session not yet listed at the start). In the long-refusal case it happens on the first burst of typing. By the same code, two messages sent in that time would be swapped (not run).
- **Lines:** `main\sidebar-bridge.js:406-444` (loop 424-436, sleep 435); `main\index.js:1156-1160, 1620`.
- **Change:** in `sure`, keep one promise per session and pane while a wait runs. A call that comes meanwhile returns it, checked before the fast path.

### 2. When another look at everything begins, people's own sessions are read-only until their next action
- **What:** `main\sidebar-bridge.js:449` clears `checks` and `vouched`, so every pane older than this Harbor is `unsure` again. Nobody looks at the running sessions, because `lookAtLive` runs only at the start (`:954`). A new action repairs it through `sure`, but the check inside the pane lock has no `sure`. A message that was waiting in line fails there with the helper's refusal, and the dialog walk and the first-run Enter are refused too.
- **Order:** a person sends and the message waits behind the running turn. The thread is replaced (ended, silent, or a question unanswered for ten minutes), or the real file is taken back 60 s after a start beside the command line. The refresh runs, then the message's turn comes.
- **Proof:** g1 case 2 shows the bridge half: pane read-only false before, true after with no action, false after the next action. The lock half is read from the lines, not run.
- **How likely:** seldom, then every old pane for the whole length of the new look.
- **Lines:** `main\sidebar-bridge.js:334-338, 392-396, 449, 1051-1055`; `main\session-send.js:5262-5263, 3272-3279`; `main\index.js:3059`.
- **Change:** at `:449`, move the known ids into a set that makes `unasked` true and leaves `unsure` false, and call `lookAtLive()` there.

### 3. Five seconds pass after the file has already said it will not answer
- **What:** in g1 case 5 the first key arrives after 5,009 ms, though every look answered at once. It happens once per session; the next key waits 0 ms.
- **Lines:** `main\sidebar-bridge.js:424-436`.
- **Change:** leave the loop once a look has answered and every open id is "unknown". The pane is asked next, and the file again behind it as now.

### 4. A Cursor pane can never be vouched for
- **What:** `interactiveAgentArgv('cursor', …)` is null for any command line, so `somebodySitsAt` is false. In g1 case 4 a Cursor session whose log does not answer gets `sure` false.
- **How likely:** a refused Cursor log, or a Cursor session made while Harbor was closed, until the first listing ends.
- **Lines:** `shared\sub-sessions.cjs:41-51` and its `.js` twin.
- **Change:** a pattern for the Cursor program in both twins.

### 5. Small, in the look without a listing (question 2)
- **An older answer can stand at the end.**
  - Order: a listing passes the file, the look reads it newer and puts its row in `held`, then the listing ends and `take` puts its older row back (`main\providers\provider-rows.js:67-77, 158`).
  - Proof: in g2 Q2 the look answers the file as it is now, the row main gets afterwards is the older one, and it is still so 0.3 s later with no event. The next look repairs it.
  - Effect: what kind of session it is does not change with it; `unread`, time and title can.
  - Change: when a look changed a row while `busy`, set `wanted = true`.
- **A log that is gone and was not reported stays "known".** Every look starts a listing that does not find out (g2 Q2b: known, known, 2 listings). `main\providers\provider-history.js:985`. Change: `dirty.add(file)` before `return null`.
- **"No file" is answered from memory.** An id without a row gets `absent` although its log exists and was reported (g2 Q1a: `absent`, then `known` as an exec run after the listing). `main\providers\provider-rows.js:163`. A run started in an old pane could take a message in that window (5 s, up to 30 s). Seldom. Change: when an id has no row and `list.isDue()`, list first.

## Question 3: what repeats
- **Healthy and quiet:** 0 listings in 1.5 s and five asks from main (g2 Q3a).
- **One log that refuses for ever, by itself:** 4 listings in 2 s with a first wait of 50 ms, doubling (10 s to 10 minutes live). Bounded.
- **Not bounded by that clock:** the refused file stays in `dirty`, so `isDue()` is true and every refresh of main runs a listing that asks it again.
  - Proof: 20 asks, 20 listings, 3 ms each with 1,500 logs.
  - Lines: `main\providers\provider-history.js:480, 661, 976`; `main\providers\provider-rows.js:132`.
  - It was so before and is cheap. Change: keep refused files out of `isDue()`.
- **Links:** the `lookAgain(5000)` after a failed read is replaced by `lookAgain(result.nextMs)` when the scan runs, so they are read again only at the next event or action. Harmless, because `sure` reads them first.
- **Gemini summaries held back by the two-second rule:** one follow-up listing on the same clock. A copy of the live summaries database reads (39 rows).

## Question 4
I found nothing broken beyond finding 2. Read-only windows do not mount the dialog card, so the new lock check takes no first-run Enter away from a helper's pane.

## Question 5
None of the six lines is wrong by an order of events I could produce.

## Checked and found sound
- **Other agents' runs:** the pane's word is the rule that already held (live and interactive). Batch workers stay read-only by their row, and `-p` and `exec` are not vouched for. A list that is down or late opens only the one session (`app\test\main\sidebar-bridge-helpers.test.js`: 15 pass here).
- **`lookIn`:** a Claude pane is asked of Claude only, and every id gets an answer.
- **`takeLooked`:** it keeps the six fields main owns and drops what the file no longer says.
- **A provider row lost to a refresh:** my first script showed one, but that was my stand-in. In the real code the thread hands such a row over in its next answer.
- **`rowFor` beside `askNow`:** the later read stands in the cache (`:486-487`). `known` is cleared and refilled without a wait, so a look cannot delete saved rows.
- **The thread's ten-minute rule:** it counts timer turns, not wall time, so sleep does not end it.
- **Last round's scripts again:** owner cases as before; move-in with the drive letter in the other case takes 5 of 5; the held owner file answers in 29 ms.
