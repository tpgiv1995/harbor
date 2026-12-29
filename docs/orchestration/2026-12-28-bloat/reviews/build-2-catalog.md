**Stage 2 is committed on `engine` at `72a38c62`.** One merge commit, 15 repair commits. All four touched suites passed.

The working copy is `C:\dev\.orch\harbor\slot-1`. Nothing was pushed. The two unrelated paths remain untracked and unstaged. The app version and changelog are unchanged. Stage 3 is untouched.

## 1. Merge

Merge commit `a982d16c` has parents `c6f77e3b` and `c9e16681`.

| Conflict | Resolution |
|---|---|
| `app/src/main/index.js` | Kept the catalog’s `handleSurely` wrapper, the plan-move arguments and operation gate, and the asynchronous interrupt that returns the side-chat keyboard. |
| `app/src/main/providers/provider-history.js` | Kept Stage 1’s directory reconciliation, stamps and root replacement watches alongside the catalog’s retry state and immediate notification of named transcripts. |
| `docs/claude/views.md` | Kept the shared summary clock, command parsing reuse and folder reconciliation, with the catalog’s metadata and replacement test references. |

Git also automatically merged two changelog entries. I excluded those from the merge. The catalog’s Node engine requirement of 22.13.0 remains in both package files.

The merge used Git’s normal merge commit mechanism because Git prohibits `--only` during a merge. Every repair used `--only`. All 16 commits have the requested trailer.

## 2. Commit audit

The requested log returned **37 commits**, including two merges. I read the changes for row consumers, session writes and independent store reads.

| Commit | What it touches | What was needed |
|---|---|---|
| `619bf317` | Codex resume folder documentation | Nothing. Comment only. |
| `aebe6336` | Take back queued pictures | Existing guarded take-back path and pane lock cover it. |
| `0d3e7038` | Step results and task references | Nothing. Reads transcript blocks. |
| `a2b21031` | Split transcript records and page evidence | Nothing. Uses the open transcript parser. |
| `2f06cc61` | Recorded activity and web results | Nothing. Transcript presentation data. |
| `0f3add15` | File previews and test totals | Nothing. Uses session cwd and confirmed file changes. |
| `0d9a6978` | Session service handover | Nothing. Reads daemon records and process identities. |
| `ba744d7a` | Handover recovery | Nothing. Daemon lifecycle only. |
| `ae6b3b77` | Keeper verification and failed launches | Nothing. Daemon records and processes. |
| `1cb303da` | Windows process decoding and recovery | Nothing. No catalog row dependency. |
| `cebd7f7f` | Island merge | Nothing additional beyond the transcript and preview commits above. |
| `3ace6e61` | Editable picture drafts | Nothing. Uses clipboard files. |
| `f24d2816` | Plan moves, recent projects, disk space and daemon details | Retained `meta.start`. Guarded plan exit and resume after waits. |
| `b1f65fb8` | Composer session picker | Nothing. The handler returns the message command path. |
| `fe9fb53b` | Prompt recall by record | Nothing. Reads the selected open transcript by offset. |
| `a6b41663` | First command and capability hints | Checked the fresh pane before preset commands. |
| `5f6b57c6` | Combined daily features and island | No additional writer beyond the plan and command paths already identified. |
| `f9b5633b` | Reply command for managed Codex workers | Nothing. Changes message attribution and reply instructions. |
| `4fd9f17f` | Gemini setup, media, launch and context | Guarded menu polling. Repaired Gemini classification before listing. |
| `74b5f522` | Plan-limit dialog recognition | Covered by guarded menu polling and answers. |
| `ca745b42` | Side chat and keyboard handoff | Retained guarded side questions and asynchronous interrupt. |
| `00b0998d` | Side-chat layout and transcript answers | Retained transcript-path resolution. Checked keyboard ownership again. |
| `b64c8f73` | Cross-process keyboard handoff | Rechecked read-only status inside the handoff lock and before Escape. |
| `34ae5964` | Arrow-shaped answers and unreadable screens | Nothing additional. The handoff and answer guards cover these paths. |
| `4f4dd97c` | Gemini meter names | Nothing. Usage response parsing. |
| `ceeee37a` | Codex usage on desktop and phone | Verified both use the plan provider and rail log hints. |
| `f936cb24` | Data status and transcript cache clearing | No surviving change. Reversed by the following commit. |
| `4b858c47` | Removes those temporary additions | Nothing. No remaining reader or writer. |
| `eda8b9e2` | Markdown comment | Nothing. Comment only. |
| `6214dd91` | Test taskbar isolation | Nothing. Harness-only behavior. |
| `9f48728a` | Delivery confirmation, picture copies and queued words | Nothing. Reads delivery records and sent-message memory. |
| `29fe2d4d` | Shared orchestration summary clock | Preserved the clock and trailing build. The join still uses the short prompt and retained metadata. |
| `6e7722a2` | Delegation ownership scans | Repaired worker invalidation for changed rows and outside links. Preserved one parse per scan. |
| `b5e89891` | Team usage without email reads | Nothing. Usage provider option survives the merge. |
| `56ac87dc` | Incremental Codex and Cursor folders | Integrated folder hints with catalog refreshes, guard lookups, notifications and compatible saved facts. |
| `e7b22e74` | Plan log candidates, shared reads and fallback | Preserved both composition roots’ rail and live-pane inputs. |
| `c6f77e3b` | Old write times, exact file stamps and tail reuse | Preserved candidate selection and fresh file checks. |

The relevant row readers still have `meta.start`, `meta.mt`, cwd, path and the short opening prompt. I found no new consumer requiring the removed long prompt.

The independent reads introduced by these commits are delivery evidence, selected transcript records, attachment files and plan usage tails. None needs a second session index.

## 3. Writing calls

I classified calls that type into a session, answer its hook, or resume or take over its process as session writes. Queue management, pinning, naming, transcript trash, workspace administration and display geometry remain separate operations.

### Desktop

| Call | Guard |
|---|---|
| `session:send` | `handleSurely`, delegated-session check, pane lock and target verification |
| `session:menu-state` | `handleSurely`, session and pane checks before `getMenu` |
| `session:menu-answer` | `handleSurely`, delegated-session check and pane lock |
| `session:interrupt` | `handleSurely`, pane check, guarded keyboard handoff and another pane check before Escape |
| `session:send-now` | `handleSurely`, session and pane checks, pane lock |
| `session:take-back` | `handleSurely`, session and pane checks, pane lock |
| `session:side-question` | `handleSurely`, session and pane checks, `holdPrompt` and pane lock |
| `capabilities:cycle-permission-mode` | `handleSurely`, pane check and pane lock |
| `resume-session`, including plan moves | `handleSurely`, operation gate, delegated-session check, locked exit and launch-time check |
| `session:takeover` | `handleSurely`, delegated-session check, owner probe and checks before termination and resume |
| `terminal:send-input` | Per-pane `keysInTurn`, `sure()` and delegated-pane check |
| `terminal:set-visible-panes` automatic Ctrl+End | `sure()`, delegated-pane check and existing control-lease checks |
| `workflow:run` handoff | `sure()` on the selected session and pane, then normal send guards |
| Preset commands after launch | `sure()` on the fresh session and pane, then normal send guards |
| `connections:act` | `sure()` and delegated-session check in `sendCommand` |
| `session:later` delivery | `sure()` at delivery, current row and delegation checks, normal send guards |
| Control-intent send | `sure()` through the injected delegation check, then strict-target send |
| `ask:answer`, `ask:decline` | Pending request resolves the session and pane, followed by `sure()`, request identity and delegation checks |

### Phone server

| Call | Guard |
|---|---|
| `session:send` | `WRITES`, delegated-session check, pane lock and target verification |
| `session:menu-state` | `WRITES`, session and pane checks before `getMenu` |
| `session:menu-answer` | `WRITES`, delegated-session check and pane lock |
| `session:interrupt` | `WRITES`, pane check, guarded keyboard handoff and another check before Escape |
| `session:send-now` | `WRITES`, session and pane checks, pane lock |
| `capabilities:cycle-permission-mode` | `WRITES`, pane check and pane lock |
| `resume-session`, including plan moves | `WRITES`, operation gate, delegated-session check, locked exit and launch-time check |
| `session:takeover` | `WRITES`, delegated-session check, owner probe and checks before termination and resume |
| `ask:answer`, `ask:decline` | Existing desktop claim and pending-request checks, plus `sure()` and session and pane delegation checks |

The server’s `WRITES` wrapper awaits `sidebar.sure()` after its existing rail readiness barrier. A refused menu poll returns `null` on both programs, preserving the menu response contract.

The phone has no implemented raw terminal input, picture take-back or side-question handler.

## 4. Repairs and failing tests

Each repair was reproduced before its fix.

| Commit | Repair | Regression proof |
|---|---|---|
| `c898d7ae` | Include pending directory changes in catalog refresh decisions. | `provider-rows` missed new Codex and Cursor rows before debounce. |
| `bd949761` | Notify the guard when a Cursor or Gemini conversation folder identifies a new log. | `provider-rows` received neither expected notification. |
| `572d0a1c` | Apply Gemini ownership facts before the first listing. | `provider-rows` returned an undefined headless classification. |
| `79a23136` | Guard menu polling in both programs. | `session-writes` and `compose-providers` returned a card for an uncertain target. |
| `b05a0bef` | Check both sides of a workflow handoff. | `session-writes` sent to both sessions despite a refused target. |
| `5e49a4ab` | Preserve Stage 1 provider fact fingerprints for LF and CRLF. | `startup-scan-caches` unnecessarily migrated an unchanged saved row. |
| `f93465fa` | Check ownership before hook replies. | `compose-providers` accepted a permission answer while ownership was unresolved. |
| `f6b88dae` | Guard automatic terminal scroll keys. | `terminal-live-bottom` recorded two unauthorized Ctrl+End keys. |
| `02436d0c` | Recheck ownership during keyboard handoff and interrupt. | `side-chat`, `session-writes` and `compose-providers` allowed keys after a pin was removed. |
| `5a929532` | Lock plan exit before keyboard handoff and verify its target. | `session-send` allowed exit after a pin was removed. `phone-plan` also covers a changed pane owner. |
| `075f1270` | Recheck after owner probes and before resume or takeover. | `launch-pane-identity` allowed takeover and resume after a pin was removed. |
| `4206a8a6` | Refresh resident delegation evidence after in-place changes and outside link updates. | `sidebar-bridge-helpers` missed changed lineage and then missed an outside parent link. |
| `165d2367` | Resolve pending folders before declaring a new conversation absent. | `provider-rows` reported an existing exec run as absent. |
| `6fc1b634` | Wait for the trailing listing that consumes a pending change. | `provider-rows` returned the previous listing during an overlapping refresh. |
| `72a38c62` | Invalidate cached absence after a folder-only report. | `provider-rows` received no invalidation for the previously absent session. |

## 5. Verification

Final runs used Node 24.19.0, SQLite 3.53.3 and an isolated home, cache, temporary directory and session-service socket under `C:\dev\.harbor-scratch\catalog\engine-a982d16c\`.

| Command | Passed | Failed | Skipped |
|---|---:|---:|---:|
| `npm test -- providers` | 1,327 | 0 | 3 |
| `npm test -- main` | 1,468 | 0 | 6 |
| `npm test -- server` | 168 | 0 | 3 |
| `npm test -- shared` | 308 | 0 | 0 |

The main count includes seven serial tests against an isolated session service. The suite filters overlap, so these counts should not be added as distinct tests.

`git diff --check lean HEAD` passed. Both shared sub-session twins carry the catalog changes.

## 6. What remains uncertain

- **Live-store equivalence and performance remain unverified.** I left the live comparison, folder fuzz run, plan-meter comparison and three 90-second measurements to the designated reviewer.
- The saved-fact compatibility mapping covers the exact merged reader fingerprints. A future reader change gets a new fingerprint and needs its own compatibility decision.
- The skipped tests cover platform-specific behavior and real-transcript fixtures unavailable in the isolated home.
- I did not run the full suite, open a browser, launch the desktop app or touch the running Harbor services.

**Ready for review at `72a38c62`.**