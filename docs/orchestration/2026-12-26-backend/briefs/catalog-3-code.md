# Review: the session catalog, steps 1 to 3, as code

You checked the plan twice. Both conditions you named are in its third version. Now attack the code.

**Read only this copy; it does not change:** `C:\dev\.orch\harbor\scratch\review-s3\` (a plain export, no git). The branch it came from is being worked on: do not read or change `slot-1`. Harbor itself runs on this machine: never write to `~\.cache\harbor`, `~\.harbor` or `C:\dev\harbor`, start no Electron window, stop no process you did not start, and run no whole test suite (one test file at a time is fine; `set NODE_PATH=C:\dev\.orch\harbor\slot-1\app\node_modules`, run from `app`, `node --no-warnings --test test\providers\<file>`). Your scripts go to `C:\dev\.orch\harbor\scratch\review-<your name>\`.

## What to read

- The plan: `docs\orchestration\2026-12-26-backend\CATALOG.md`. Steps 4 to 6 are not built.
- New: `app\src\main\providers\catalog-store.js` (the file), `history-catalog.js` (Claude's sessions), `catalog-thread.js` (the thread, both ends), `provider-rows.js` (the other providers, both ends).
- Moved without a change of logic: `claude-transcript.js`, `home-map.js` (out of `history-index.js`).
- Changed: `history.js`, `provider-history.js`, `sidebar-bridge.js`, `main\index.js` and `server\compose.js` (only where they make the history provider).
- Tests: `app\test\providers\catalog-store.test.js`, `history-catalog.test.js`, `catalog-thread.test.js`, `provider-rows.test.js`, `startup-scan-caches.test.js`, `app\test\main\sidebar-bridge-helpers.test.js`.

## What to find

1. An order of events in which main keeps showing something wrong, misses a session, or never hears of a change. The contract for main's rows is in the plan: check each of its six points in the code.
2. An order in which a message reaches a session it must not reach, or a person is locked out of their own (`unsure` in `sidebar-bridge.js`).
3. A failure that costs rows, reads the 180 GB again, fills the disk, or keeps a program from starting or quitting: a held, damaged, full or forbidden file; a second program; a killed one; a thread that dies or hangs; a restored backup.
4. Rows that change while their own file does not: the table in the plan, line by line. For steps 1 to 3 "every refresh" has become "when something was reported" for Codex, Cursor and Gemini. What does nobody notice any more?
5. What is slower than before, or slow with a million sessions, or on a disk that has gone cold.
6. What could be left out: code, options, states, tests that prove nothing.

Prove what you claim with a script or name the lines. Leave out style. For each finding: what happens, the order that leads there, the lines, the smallest change. Say what you checked and found sound, in a few lines. End with one sentence: may this be built on, yes or no, and with which changes. Return the whole review as your final message.
