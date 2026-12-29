# Review: the plan for the session catalog

You know Harbor's backend from the last rounds. Part A is repaired and committed (`bef67f24`, branch `backend`). Now the plan for part B is written and nothing of it is built: `docs/orchestration/2026-12-26-backend/CATALOG.md`. It is meant to be attacked before a line of it is written. The rules it must keep are in `DECISION.md`, section B; the user's playbook for data is `~\.claude\skills\backend-data\references\` (start-here.md, checklists L1, L4, L25).

Work against the code as it is at `bef67f24`, in `C:\dev\.orch\harbor\slot-1`. The other reviewer gets the same brief and you will not see each other's answer first.

Please settle these, most harmful first:

1. **Find what breaks it.** An order of events in which a session is lost from the list, a message reaches a machine-made session, two programs write, nobody writes, or Harbor does not open. Walk it through with the code or a script.
2. **Every reader of the rows today.** Go through main, the phone server, the renderer, `bin/` and the workers. Name each one that needs a row the window will not hold and does not have its id. This is where I expect to have missed something.
3. **The five questions at the end of the plan.**
4. **What is too much.** Which step or part would you leave out of the first release with the catalog in it, and what would be lost? Say it plainly if a smaller design does the same.
5. **What is missing** from the acceptance list.

Prove by running small scripts in your own scratch folder where it is cheap; otherwise walk through line by line. Give each finding: what happens, the order of events, file and line, the smallest change to the plan. No praise, no summary of the plan.

Limits: no window on the screen, no Electron, no builds, no whole test runs (somebody is using the PC). Nothing outside your scratch folder is changed; the live stores in `~\.cache\harbor`, `~\.harbor` and `~\.claude` are read only. Return the whole report as your final message.
