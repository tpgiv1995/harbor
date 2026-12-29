# Build, stage 2: the session catalog brought up to date

You build, Claude reviews. The design is `C:\dev\harbor\docs\orchestration\2026-12-28-bloat\DESIGN.md`, **Stage 2**; the catalog's own record is `docs/orchestration/2026-12-26-backend/CATALOG.md` on the branch `catalog`. Read both whole. Stage 3 is not part of this.

**Before anything else:** `git rev-parse --show-toplevel` must say `C:/dev/.orch/harbor/slot-1`, `git branch --show-current` must say `engine`. If not, stop and say so.

**Where:** this folder. `C:\dev\harbor` is the owner's live checkout: read only. Never touch the running Harbor, its session service, its phone server, `~\.harbor` or `~\.cache\harbor`. A run on the live transcripts is allowed when it only reads and has a cache folder of its own under `C:\dev\.harbor-scratch\catalog\`. Two loose things here belong to somebody else and stay unstaged: `app/scripts/_hold.tmp.js` and `docs/orchestration/2026-12-25-mockups/`.

**Order**

1. `git merge catalog`, as one merge commit. In every conflict keep both intentions, and say in the commit body how each was settled.
2. Read each commit of `git log bef67f24..lean -- app/src/main app/src/server app/src/shared bin` for the three things the design names (a reader of rows, a way to write to a session, a place that reads the store by itself). Give a table: commit, what it touches, what was needed. "Nothing" needs its reason in a few words.
3. Make the lists of writing calls again from the handlers of both programs as they are now. `session:menu-state` belongs in them.
4. Repair what you find, one commit for each cause, each with a test that fails before it.
5. Touched suites only: `npm test -- providers`, `main`, `server`, `shared` as needed. Not the full suite; Claude runs it once.

**Rules** as in stage 1: `CLAUDE.md` and `docs/claude/` bind you; twins change together; made-up fixtures; no name, no quote of anybody in code, tests or messages; own files only, `--only`, trailer `Co-Authored-By: GPT-6.3 Astra <noreply@openai.com>`; no push; no version, no `CHANGELOG.md`; every spawn with `windowsHide: true`, never `detached: true`; no browser; no agents; never search from a drive root.

**Done when** the merge and its repairs are committed, the touched suites pass, and your final message has: how each conflict was settled, the table of commits, the two lists of writing calls with what guards each, what you repaired with its test, and what you are not sure of. Return it as your final message; do not write it to a file.
