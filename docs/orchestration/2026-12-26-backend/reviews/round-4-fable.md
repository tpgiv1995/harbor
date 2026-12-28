# Round 4: the repairs in 79ee57cd. Reviewer "fable"

Read `git diff b2600657 79ee57cd`; proofs ran against a copy of 79ee57cd in `C:\dev\.orch\harbor\scratch\backend-fable\79ee57cd\`, on made-up files unless marked. `SRC` is that copy's `app\src`. Scripts are in `C:\dev\.orch\harbor\scratch\backend-fable\` (`r4-*.cjs`). Nothing outside my scratch folder was changed.

Three things matter (two under question 2, one under question 5); the rest is small or held.

## 2. Retries without an event

### 2a. A log that can never be read asks for a background pass every 5 s, for good

- **Where:** `SRC\main\providers\delegations-worker.js:193`. Any refusal that is not "gone" sets the next pass to 5 s (`:170`), with no count and no growing wait; `SRC\main\sidebar-bridge.js:318` arms it every time.
- **Sequence:** a compressed Codex rollout is cut off, or a log is denied by its permissions. It stays in the scanned set for 48 hours after its last write, or for as long as it is a linked helper. Every pass meets it and asks for the next one 5 s later, in the desktop and in the phone server.
- **Seen:** nothing on the screen; a full background pass every 5 s on a machine that is otherwise idle.
- **Proof:** `r4-scan-never-rests.cjs`: a broken `.zst` gives "next pass after" 5000 on eight passes in a row; without it, none is asked.
- **Repair:** count refusals per file and double the wait up to 10 minutes, as the other two retries do.

### 2b. The walk that is owed is cancelled by the next ordinary listing

- **Where:** `SRC\main\providers\provider-history.js:450-452`. Every listing ends in `settleOwed` (`:804`), which clears the timer first. "A walk is owed" lives only in that timer (`:537`).
- **Sequence:** a walk meets a folder that will not list and owes a walk in 10 s. Any rail refresh inside those 10 s lists the providers, owes nothing itself, and clears the timer.
- **Seen:** sessions in that folder that nobody had listed yet stay out of the rail until some later walk. On a busy machine a rail refresh comes about every 12 s, so this is the usual order.
- **Proof:** `r4-owed-walk.cjs`. Without a listing in between, the retry fires at 316 ms and both sessions list. With one listing in between, no retry fires, and one session is still missing after 5.5 s and five more listings.
- **Repair:** keep "walk owed" as a flag that only a walk without refusals clears.

**Held:** the index's `answerLater` (one timer, the nearer time wins, grows to 10 minutes), `lookAgain` (one timer, cleared on close), the names retry (six tries, then stops). I found no circle and no pile in them.

## 5. What the repairs broke

### 5a. After a restore or a move to another disk, the first start reads everything again before its window

- **Where:** file identity is now part of "unchanged" in three places:
  - `SRC\main\providers\history-index.js:714`
  - `delegations-worker.js:201` (then `:223` starts from byte 0)
  - `provider-history.js:466`
- **Sequence:** the transcripts come back with the same sizes and times but new identities (a machine move, a restore from backup, the profile on another volume). The first pass, which the start waits for, treats every file as another file.
- **Seen:** no window while the store is read again. On this machine that is 180 GB of transcripts for the index and 37.8 GiB for the background list. Before the repair such a start read nothing.
- **Proof:** `r4-restored-store.cjs`: 200 transcripts, same sizes and times, new identities. b2600657 opens 0 of them; 79ee57cd opens all of them (600 opens).
- **Not a problem at the changeover:** today's `index.json` has no identity and is accepted; the saved background list has one for all 9,741 files, and it matched on 1,499 of 1,499 unchanged files (`r4-fold-ino.cjs`, real store, read only).
- **Repair:** use identity only where it decides something — reading on from an old place — and leave it out of the "unchanged" test when size and time agree. That gives up the same-size replacement check; if you want both, at least do not make the start wait for it.

### 5b. The lists get 2.5 s to save, not 5

- **Where:** `SRC\main\leave.js:20` gives each half its own 2.5 s; time the messages did not use is not passed on. The index and the background list each bound themselves at 5 s.
- **Today:** the index save took 0.66 s in round 2, so it fits. At about 150,000 sessions it will not; the exit would then cut the write on every quit and leave its temp file.
- **Repair:** give the lists whatever remains of the 5 s.

## 1. Leaving

I could not make a message go twice or get lost, by reading `leave.js`, `send-later.js` and every caller. A claim is written before each send; after `stop` nothing is claimed; a delivery cut by the exit comes back as one question.

Not run, because no Electron may start here: that the lock survives a prevented `will-quit`, and `session-end`.

Two small things, walked through:

- **On quit, "finished and written down" does not hold.** `shutdownApp` closes the transcripts (`SRC\main\index.js:3679`) and the terminals (`:3693`) in the same tick as `closeDown` (`:3692`), and `stop` only starts in a later microtask (`leave.js:14`). A delivery on its way is cut by Harbor's own teardown and ends as "Delivery was interrupted", never as a second send. On restart it does finish. Repair: close the terminals after `closeDown` settles.
- **A second start between "quit" in the menu and the last window closing is not caught.** `leaving` is set only at `will-quit` (`index.js:2540`), so that start is handed to a Harbor that then goes. The gap is milliseconds.

## 3. Reads kept or refused

No way found for one bad read to destroy names, titles or links.

- `small-doc.cjs` keeps its three answers apart at every caller.
- The titles file under constant replacement gave 0 failed reads in 855 in round 3.
- `loadMetadata` keeps what it knew, and no longer reads once per row.

One small loss: a save that fails inside a titler run throws out of the run (`SRC\main\providers\titles.js:233`), and up to 25 names already paid for are dropped and made again. Repair: keep them and try once more at the end.

## 4. Names on named rows, and copy-then-replace

Nothing wrong found.

- **`applySessionNames`:** walked rename, change of name, removal, a batch row, and a rename during a refresh. What the bridge put on a row survives, and the automatic title comes back on removal.
- **The scan:** an entry is replaced whole, the save is serialized, and a refused read returns the entry as it was.
