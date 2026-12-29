# Review: the session catalog after your first review of its code

Your findings and the other reviewer's are filed in `docs\orchestration\2026-12-26-backend\reviews\catalog-code-1-astra.md` and `catalog-code-1-fable.md`. What was done about them is in `CATALOG.md`, last section, with the few that were not taken and why. Now check the repairs, and attack what is new.

**Read only this copy; it does not change:** `C:\dev\.orch\harbor\scratch\review-s4\` (a plain export, no git). The state you reviewed before is `C:\dev\.orch\harbor\scratch\review-s3\`; compare the two. The branch is being worked on: do not read or change `slot-1`. Harbor itself runs on this machine: never write to `~\.cache\harbor`, `~\.harbor` or `C:\dev\harbor`, start no Electron window, stop no process you did not start, and run no whole test suite (one test file at a time is fine; `set NODE_PATH=C:\dev\.orch\harbor\slot-1\app\node_modules`, run from `app`, `node --no-warnings --test test\providers\<file>`). Your scripts go to `C:\dev\.orch\harbor\scratch\review-<your name>-2\`.

## What to find

1. Of your findings and the other reviewer's: any that is not repaired, or repaired only for the case in its test.
2. What the repairs broke. The largest changes: `sure`, `unsure`, `takeLooked` and `lookAt` in `sidebar-bridge.js` and every handler that calls them in `main\index.js` and `server\compose.js`; the retry clocks, `look`, `find`, `lookAtAll` and `plans` in `history-catalog.js`; the watch over a silent thread in `catalog-thread.js`; `readNow`, `reseed`, `heldBack` and `isDue` in `provider-history.js`; `comeBack`, `rebase` and the guest in `catalog-store.js`.
3. An order in which a person is kept from writing to their own session, or waits long for it. A guard that locks somebody out is as bad as one that lets something through.
4. Work that goes on for ever: a retry, a timer, a listing or a refresh that starts the next one on a quiet machine, or once more for every write on a busy one.
5. Step 6, which neither of you has seen: `history-index.js` (the command line's list), its callers in `bin\harbor-bin.cjs` and `bin\claude-sessions`, the guest that reads a running Harbor's file, `icon-gen.js` on the rail's rows, `titles.js` with its index handed in. Does any script, tool or test still read `index.json` or `provider-row-facts.json`?
6. What could be left out now.

Prove what you claim with a script or name the lines. Leave out style. For each finding: what happens, the order that leads there, how likely it is on a real machine, the lines, the smallest change. Say what you checked and found sound, in a few lines. End with one sentence: may this be used on a real machine after the tests in "What must be true before it is used", yes or no, and with which changes. Return the whole review as your final message.
