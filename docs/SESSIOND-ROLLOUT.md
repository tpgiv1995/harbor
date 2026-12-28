# Sessiond rollout runbook: replacing the live daemon with zero session drop

The only sanctioned path for replacing Pat's running sessiond with new code
(2026-08-30, r2-selfheal item 3). The "binary" is source on disk: replacing it
means new code at `C:\dev\harbor` plus a daemon restart that loads it, through
`bin/harbor-sessiond handover`. **Keepers keep running the OLD keeper.js until
each session naturally ends**; the daemon swap never touches them.

**Precondition 0 (protocol):** the new daemon must speak the old keepers'
protocol (verbs unchanged: observe/input/resize/screen/process/terminate/
annotate) and read their state schema. A change that needs new keeper behavior
on LIVE sessions is a session-drain operation, out of scope for zero-drop, and
is planned separately with Pat.

## Preconditions

1. Full unit suite green locally on the Legion, twice consecutively, including
   the `daemon` and `bin` families CI cannot run:
   `cd app && npm test` (or `node scripts/test.js`), twice.
2. The self-heal/handover suites green at the same HEAD, twice:
   `node scripts/test.js daemon/handover`, `daemon/self-heal`,
   `daemon/gate-verdicts`, `bin/handover`.
3. The live isolated dress rehearsal green: `node scripts/drive-selfheal-win.js`
   (from `app/`). It runs BOTH lanes against a throwaway store with a real
   ConPTY session and fails loudly on any pid churn. Zero risk to the real
   store; do not proceed until it prints `BOTH LANES OK`.
4. Work committed; record the commit the live daemon runs as `ROLLBACK_REV`: the
   checkout's HEAD when that daemon started (`owner.json` has the start time,
   `git reflog` the HEAD of that moment).
5. **The way back, made before it is needed.** A folder of its own with the running
   version, never files put back into the checkout: the app and the phone server of
   today load modules from `app/src/daemon`, and an old copy of those lacks exports
   they use.

   ```
   git archive ROLLBACK_REV app/src/daemon app/src/shared bin/harbor-sessiond | tar x -C <folder>
   cp -r app/src/daemon/node_modules <folder>/app/src/daemon/node_modules
   node scripts/drive-swap-versions-win.js <folder>      # from app/
   ```

   The last line rehearses the real thing in a store of its own: five sessions held by
   the OLD version's keepers, one in the middle of a command, swapped to this version,
   back, and to this version again. Do not proceed until it prints `BOTH WAYS OK`.
6. Timing judgment: the control plane blips for a few seconds during the swap
   (sends fail honestly and the app banner may flash "connection lost");
   prefer a quiet moment. Harbor does NOT need to be closed: the gate makes
   app races safe, and the app watchdog now heals in place without a relaunch.

## Sequence

In PowerShell end each line with `| Out-Host`: it does not wait for a program with a window
of its own otherwise, and Electron counts as one.

From `C:\dev\harbor`, with `ELECTRON_RUN_AS_NODE=1` (use `electron` =
`app\node_modules\electron\dist\electron.exe`):

```
electron bin/harbor-sessiond status --json      # before-picture: pid, sessions
electron bin/harbor-sessiond list --json        # before-list: save it
electron bin/harbor-sessiond spawn --cwd %USERPROFILE% -- %COMSPEC% /k echo canary-ready   # canary (absolute path: spawn hands the keeper an EMPTY env, so a bare `cmd` has no PATH and fails "File not found")
electron bin/harbor-sessiond handover --json --back <folder>/bin/harbor-sessiond    # THE SWAP
electron bin/harbor-sessiond status --json      # healthy, NEW pid
electron bin/harbor-sessiond list --json        # same ids as before, plus the canary
```

The `handover --json` verdict must print `"identical": true` and
`"healthy": true`, with `sessions` equal to the before-list's live count and an
empty `mismatches`. It refuses (nonzero exit, incumbent left running) when the
incumbent is mute (`run: harbor-sessiond recover`), dead (`start`), or when the
yield/release/verify chain cannot complete.

**First rollout note:** the current live daemon predates the `yield` verb.
`handover` detects that ("unsupported verb") and swaps it through its
`shutdown` verb instead, with the same release-wait and parity verification;
the verdict then carries `"yielded": false`. That is expected ONLY on the first
swap; every later handover against new-code daemons must say `"yielded": true`.
The first swap also upgrades the watcher chain: the successor runs under the
new supervising daemon-watch (wedge detection + crash respawn), and it writes
owner.json, which arms the `recover` lane.

Then drive the canary (input -> screen round trip) and kill it. The CLI has no
input verb; drive it through `src/daemon/client.js` `SessionClient` against
`resolvePaths().socket`: `request('input', { id, text: 'echo marker\r' })`
(the field is `text`, or `base64`; `data` is refused), then
`request('screen', { id })` until the marker shows twice. Run the drive and the
kill as separate steps, so a failed drive cannot remove the canary before it
was checked (2026-10-06, the sleep-ledger rollout lost one canary that way and
spawned a second).

```
# through the app, or:
electron bin/harbor-sessiond kill <canary-id>
```

The canary makes sends into Pat's real sessions unnecessary by default; whether
to also send into one of his real idle sessions is the operator's judgment
call at execution time, stated in the record either way.

**Idle sleeps are not drops (2026-11-06).** Dormancy keeps running across the swap: a session idle for 60 minutes with no CPU is ended cleanly and resumes from the rail. On 2026-11-06 two such sessions slept five minutes after a clean handover, and a keeper comparison counted them as missing. Before promising Pat that no session ends, list the sessions whose `last_activity_at` is near the 60-minute line and say they may sleep on schedule; afterwards, check the daemon log's `dormant <id>` lines before calling any missing keeper a drop. A fresh daemon needs two sweeps before it can sleep anything, so a handover delays a sleep, never brings it forward.

**App check:** the Harbor banner may flash "connection lost" and must return
to ok within ~30s with NO app relaunch (the terminal bridge reconnects on
close; the watchdog's wedge path no longer relaunches).

**Logged evidence** (paste all three JSON outputs plus these lines into the
orchestration record): the `yield:` line, the `daemon exit ... kind=clean`
line, the new `daemon listening` line, and NO `reconciled` line (a clean
handover reconciles zero sessions).

## Verification failure and abort

Sessions are safe throughout: keepers are independent pipe servers holding the
ptys, and no lane signals them. The worst reachable state is "no control
plane" until a daemon binds. **Never touch keepers.**

- Successor never becomes healthy after yield: with `--back` the older version is
  started by the swap itself (`"wentBack": true`). Without it:
  `electron <folder>/bin/harbor-sessiond start --json`. Then re-verify `list --json`
  against the before-picture.
- Healthy but `identical: false`, or it misbehaves later while it answers `status`:
  `electron <folder>/bin/harbor-sessiond handover --json`. `start` refuses there,
  because a daemon that answers is never replaced by a start. Then bring the mismatch
  back to the bench. Never fix forward against the live store.
- Keep the folder while its daemon runs: its watcher starts the daemon from there.
- Never put back old copies of the store's own files (sessions, `dormant.json`,
  `owner.json`): they describe what runs now.
- `start` reports `{ started: false, wedgedOwner: true }`: a mute owner holds
  the pipe; run `electron bin/harbor-sessiond recover --json` (two spaced mute
  strikes, identity-verified kill via owner.json, then start). Recover REFUSES
  on any identity mismatch; a refusal means find the holder by hand
  (Process Explorer or Sysinternals handle.exe on the pipe name; a mute daemon answers no verbs, proc-find included), never blind-kill.

## What protects the swap

- The swap runs in a process of its own, detached, windowless and in no Windows job
  (2026-12-26). The command that was typed only waits for its answer, so a closed
  window or an ended session cannot leave the store without a daemon. Where such a
  process cannot start, nothing is touched. It tries the new daemon three times, then
  the one named with `--back`. A new daemon that holds the pipe and answers nothing is
  ended by the swap itself first; the older version is only ever asked to start.
- The answer names the daemon that serves from its own process, so `handover: true`
  means this version, `wentBack: true` the older one.
- `identical` means more than equal records: every session answered through the new
  daemon with the pid it had before, and none was added. Nothing is touched when the
  record of a running session cannot be read beforehand.
- While it hands over, a daemon refuses new input, spawns and closes with "nothing was
  done", so a sender knows. Its answers to what it had begun still go out.
- A session is written off only when nothing is at its keeper's address. A record that
  cannot be read for a moment, or a connection that breaks, changes nothing
  (`app/src/daemon/keeper-verdict.js`).
- The gate's verdict split: a healthy owner exits the successor 3 (never
  fought); a mute owner exits 4 (never unlinked, never bound over).
- `yield` closes the server FIRST (the successor's bind window opens while the
  incumbent drains), exits through the clean-shutdown IPC, so the incumbent's
  daemon-watch records `kind=clean` and retires instead of respawning.
- The successor's startup reconcile asks every keeper a real request and
  writes only to sessions proven dead; live keepers (and their Windows job
  handles, reacquired by name) are untouched.
- Unattended wedges and crashes are the supervisor's job now (daemon-watch
  probes health, kills a wedged child, respawns with a give-up cap), so this
  runbook is only for DELIBERATE code rollouts.
