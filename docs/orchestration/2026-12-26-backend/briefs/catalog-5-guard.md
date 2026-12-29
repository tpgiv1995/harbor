# Third and last round: the new guard and what changed around it

You are one of two reviewers; the other reads the same. Work alone. Read only in this copy: `C:\dev\.orch\harbor\scratch\review-s5\` (commit 47c865e8). What you reviewed last is `C:\dev\.orch\harbor\scratch\review-s4\`. Compare the two; do not read the whole again.

Read first: `docs\orchestration\2026-12-26-backend\CATALOG.md`, the part "Guards" and the last section, "The second round", with its list of what was not taken and why.

## What to answer

1. **The guard** (`app\src\main\sidebar-bridge.js`: `unsure`, `unasked`, `takeLooked`, `lookAt`, `somebodySitsAt`, `sure`, and `refreshDelegations`, `refreshHistory`, `readLinks`; `withPaneLock` in `session-send.js`; `lookIn` in `providers\catalog-thread.js`). Two ways to be wrong, equally bad:
   a. something is typed into a session that is another agent's run;
   b. a person cannot type into their own session, or waits, or keys arrive out of order (the raw terminal sends every key through `sure`).
   Give the order of events for each fault you claim, and show it with a script.
2. **The look without a listing** (`askNow` in `providers\provider-history.js`, `lookAt` in `provider-rows.js`) beside a listing that runs at the same time: can an older answer stand at the end?
3. **What repeats.** With files, side files or stores that refuse for ever: is every retry bounded, and does a healthy, quiet machine do nothing?
4. **The rest of the change**: anything broken by it that worked before.
5. **Is one of the "not taken" lines wrong?** Only with an order of events that a real machine produces.

## Rules

- Only what you can show. A finding is: what happens, the order of events, how likely on a real machine, the lines, the smallest change. Most harmful first. No style, no wishes, nothing already in "not taken" unless question 5 applies.
- Scripts in your own folder only: `C:\dev\.orch\harbor\scratch\review-<your name>-3\`. Change nothing else. Run them with Node 24 and set `cwd` to the copy. No whole test runs, no builds, no browser, no Electron, no running Harbor, no live files under `~\.harbor` or `~\.cache\harbor`. Single test files may be run. Do not start agents.
- No names of people, no quotes of anybody.
- Give the whole review as your final message, in Markdown, at most 1,200 words. First line: may this be used on a real machine after the release tests, yes or no, and with which changes first. A short list of what you checked and found sound at the end.
