**Stage 1 is built. All six commits are on `lean`, unpushed.** All 384 targeted tests passed across 27 test files. Each repair had a failing test before implementation.

The worktree is `C:\dev\.orch\harbor\slot-1`. Nothing of mine remains uncommitted. Both pre-existing loose items remain untouched and unstaged. No live Harbor component was contacted or restarted.

## Stage 1 results

| # | Commit | Change | Measured before → after |
|---|---|---|---|
| 1 | `29fe2d4d` | Shared orchestration summary clock and debounce | 8 → 4 builds in four ticks |
| 2 | `6e7722a2` | Reuse parsed commands and root indexes across ownership passes | 5 → 2 parses, 6 → 2 root lookups |
| 3 | `b5e89891` | Skip email lookup for Team usage | 20 → 0 account-file reads |
| 4 | `76922024` | Remember stable zero-filled session records | 100 → 1 content reads |
| 5 | `56ac87dc` | Reconcile reported folders locally | 202 → 1 log checks on creation and append |
| 6 | `e7b22e74` | Share plan readings and restrict normal rollout discovery | 630 → 10 log checks, 24 → 8 opens |

These are fixture measurements. Live CPU and memory savings remain unmeasured.

### 1. Orchestration summaries

One subscription owns the clock through its broadcast callback. I also removed the separate fallback timer created when a filesystem watch fails. The shared clock covers that failure.

**Proof.** `delegate.test.js` and `single-flight.test.js`, 33 passing. Ten workspaces produce four scheduled builds, with exactly one additional build for a burst during the third. Closing the subscription stops further builds.

**Uncertainty.** Actual filesystem event timing under load remains unmeasured.

### 2. Helper commands

Each ownership pass receives fresh dispatch objects while sharing parsed commands and the root index. A claim made in one pass cannot survive a conflicting claim in the next.

I also preserved the previous saved-fold fingerprints. Editing the worker would otherwise invalidate its unchanged saved data and cause a cold reread. Verified compatibility with both LF and CRLF checkouts.

**Proof.** The delegation suites and `startup-scan-caches.test.js`, 124 passing. The new counter test exercises three ownership passes. A separate test introduces conflicting exact ownership.

**Uncertainty.** The counter measures the warm ownership scan. Initial ingestion still validates newly encountered commands before retaining them.

### 3. Team usage

Team requests `includeEmail: false`. Other consumers retain their existing behavior. Login, account mismatch and expiry checks remain in place.

**Proof.** Usage suites and `team-sub-sessions.test.js`, 71 passing. Twenty consecutive events checked both percentages and both reset times. The ordinary usage reader subsequently retrieved the email with one read.

**Uncertainty.** No live account or endpoint was queried.

### 4. Zero-filled records

Only complete, nonempty zero-filled records with matching stamps before and after reading qualify. The cache still checks the stamp on every request and retries the contents after one minute.

I included device, creation time and change time in the stamp to help distinguish recycled file identities. Malformed text and refused reads remain immediately retryable. The performance documentation now correctly identifies the Windows service and keepers as Electron running as Node.

**Proof.** `state-cache.test.js`, six passing, including the real isolated daemon test. Covered equal-size repair, replacement, removal, racing writes, refusal, partial contents and unchanged-stamp retry.

**Uncertainty.** An in-place repair preserving every stamp field can wait up to one minute. This change requires a future session-service release.

### 5. Folder reconciliation

Named Codex folders and Cursor projects now reconcile locally. Root replacement also retires the old watch and establishes a new one.

The design needed one qualification. A folder event with unchanged membership and no reported filename cannot identify which existing log grew. Harbor checks that particular folder’s logs in this case. A refusal still triggers the full-walk fallback.

**Proof.** Provider-history suites and `startup-scan-caches.test.js`, 63 passing. Compared against fresh full listings through moves, removal, restoration, missed append, refusal and root replacement. The 200-log fixture required one log check for creation and one for the subsequent named append.

**Uncertainty.** An unexplained folder-only event can still cost a check of every log in that folder. The saving depends on the event mix.

### 6. Plan meter

The desktop and phone supply recent rail logs. Concurrent Team, rail and menu requests share discovery and sampling. A failed or disabled endpoint allows a full walk every fifteen minutes per home and sign-in, retaining the sample’s original timestamp and aging its reset windows.

I found a counterexample to the design. An old resumed log contained **62%**, while another still-fresh log contained **31%**. The latter prevented the endpoint request entirely. Harbor now includes logs belonging to live panes even when the rail’s recorded write time is old. That test returns 62%.

The fallback also reuses unchanged tails already read during the same request. Shared stores discard retained samples.

**Proof.** Plan-usage, Codex usage and server composition/phone plan suites. The new tests cover simultaneous callers, resumed logs, midnight, packed logs, shared stores, endpoint success and failure, offline operation and fallback expiry.

**Uncertainty.** An externally resumed old log with no event, no known live pane and another fresh competing sample can still escape discovery. Exact equivalence for that case requires stronger discovery evidence than the proposed restricted walk supplies.

## Stage 3 attack

I would change the design in four places before building it.

**1. A question can still go out with an old pane identity.**  
`C:\dev\.orch\harbor\slot-1\app\src\server\compose.js:427–435` derives question ownership from the current sidebar and publishes `ask:changed` directly. `C:\dev\.orch\harbor\slot-1\app\src\main\providers\ask-inbox.js:154–156` skips rebuilding an already-pending question. A resumed session can therefore retain its previous pane association. Reconcile pending ownership after wake and before publishing questions.

**2. Dropping the pending sidebar timer is insufficient.**  
Provider-link events publish `session:launched` and `links:update` independently. The WebSocket transport also has its own outbound queue. A message already enqueued before resting can survive cancellation of the producer’s timer. Give session-dependent pushes a generation and discard obsolete generations at delivery.

**3. The 40-second wait exceeds real caller deadlines.**

| Caller | Existing deadline |
|---|---:|
| Phone wake probe | 2.5 seconds |
| Phone heartbeat response | 5 seconds |
| Phone new-session row discovery | 12 seconds |
| `harbor-msg` pane lookup | 20 seconds |
| Ordinary phone RPC | 45 seconds |

The most easily missed caller is the phone’s `daemon:get-banner` probe. It currently passes through the rail barrier. A slow wake could make a healthy socket appear dead and trigger reconnection.

Verified in `C:\dev\.orch\harbor\slot-1\app\web\src\rpc\client.js:142,169–177,337–350`, `C:\dev\.orch\harbor\slot-1\app\web\src\newsession\NewSessionSheet.jsx:52–76` and `C:\dev\.orch\harbor\slot-1\bin\harbor-msg:216–224`.

**4. The catalog’s action check needs broader coverage.**  
The catalog branch’s `compose.js:646` write list omits `session:menu-state`. That call can resize a pane, advance a first-run notice or navigate a question dialog. The code is in `C:\dev\.orch\harbor\slot-1\app\src\main\session-send.js:4663–4673,6597–6639`. It needs current target verification before those effects.

I would also make five-minute reconciliation unconditional while resting. A writer producing no event cannot satisfy a condition requiring reported changes.

## Final verification

- **378 provider, main and server tests passed**, followed by **6 isolated daemon tests**.
- All six commits contain the requested co-author trailer.
- `git diff 9f48728a HEAD --check` passed.
- No version, changelog, catalog or resting-mode changes.
- No push and no full-suite run.

Automatic approval review blocked recursive cleanup of the isolated test directories under `~\AppData\Local\Temp\.lean-test-*`. Those temporary fixtures remain outside the worktree.