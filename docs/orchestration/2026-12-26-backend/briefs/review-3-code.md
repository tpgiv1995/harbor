# Round 3: break the code

Your attack changed the design; `DECISION.md` is what was decided and why. Part A is now built: `git diff side-panel..HEAD -- app docs/claude CHANGELOG.md` in `C:\dev\.orch\harbor\slot-1`. The other reviewer gets this same page and works alone.

Try to make it lose something or show something wrong: a session, a title, a helper's state, a saved list, a name, a link. Read the callers and the tests that pin the old behaviour, not only the diff. Prove each finding with a small script in your scratch folder on made-up files, or name the exact lines and the sequence that leads there. A finding without a sequence goes under "suspicions".

Look hardest at:

1. `delegations-worker.js`: the file at rest that is asked once a minute; the save between passes; what a pass that fails half way leaves behind.
2. `history-index.js`: kept lines (every way an entry or its line changes without a new entry object), `onStale` (can it run in circles, can it stay silent), rows kept when a file or folder refuses, `findOnDisk`.
3. `history.js`, `provider-history.js`: arming a watch again (twice at once, after closing, a folder that comes and goes), carried rows that should have gone.
4. `titles.js`, `title-candidates.js`, `main/index.js` `scheduleTitler`: a session that should be named and never is, or one that is named again and again.
5. Quit and restart in `main/index.js`: `will-quit`, `window-all-closed`, `listsSaved`, the restart and setup paths; a second Harbor started while the first one leaves; Windows closing the session; macOS, where closing the window does not quit.
6. `session-names.js`, `store-lock.js`, the links in `provider-history.js`: two programs, a sleeping one, a damaged file.
7. `team.js`: what a chart that is opened, closed and opened again shows, and what is noted for nobody.

The owner's installed version will read the saved files this one writes, and the other way round, during the changeover: check that both directions work.

Rules: read only outside your scratch folder, no commit, no other agents, no real Harbor, no server, no window, no whole test suite (single test files are fine), nothing sent anywhere. The machine is in use: keep scripts short.

Final message: findings ranked by harm, each with file and line, the sequence, what a person would see, the proof, and the smallest repair. Then suspicions. Then, in one line each, what you tried to break and could not. No praise.
