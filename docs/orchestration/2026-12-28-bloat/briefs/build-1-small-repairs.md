# Build, stage 1: the small repairs

The owner has said yes to the plan, the catalog included. You build, Claude reviews. The design is `C:\dev\harbor\docs\orchestration\2026-12-28-bloat\DESIGN.md`; read all of it, then build **stage 1, numbers 1 to 6**, and nothing of stages 2 and 3.

**Before anything else:** run `git rev-parse --show-toplevel` and `git branch --show-current`. They must say `C:/dev/.orch/harbor/slot-1` and `lean`. If not, stop and say so.

The hunt behind this is in the same folder: `README.md` (the settled list), `reviews\astra-round-2.md` (the evidence for each number, with file and line). Read both.

**Where:** this folder, `C:\dev\.orch\harbor\slot-1`, branch `lean`, which stands on the main line at `9f48728a`. You may write and commit here. `C:\dev\harbor` is the owner's live checkout: read it, never write to it, and never touch the running Harbor, its session service, its phone server or `~\.harbor`. Two loose things in this folder belong to somebody else and stay as they are, unstaged: `app/scripts/_hold.tmp.js` and `docs/orchestration/2026-12-25-mockups/`.

**First, before code:** try to break the design. If a number is wrong, does not fit the code or has a simpler form, say so in your final message and build the better form when it is clearly within the design's promise; when it changes the promise, leave that number and explain. Look at stage 3 too and attack it on paper: which answer could still go out from an old list, and which caller would wait too long?

**How**
- `CLAUDE.md` and the file in `docs/claude/` for each area bind you. A `.js` file in `app/src/shared` and its `.cjs` twin change together.
- Test first: for each number a test that fails on today's code for the reason in the design, then the change. Fixtures are made up; nothing from a real session, no name of a person, client or company, no quote of anybody, in code, tests or commit messages.
- One commit for each number, only your own files (`git commit --only -- <paths>`), a plain message that says what changes for the person using Harbor and why, ending with a line `Co-Authored-By: GPT-6.3 Astra <noreply@openai.com>`. Do not push.
- Sharpen the matching bullet in `docs/claude/performance.md` (or the area's file) in the same commit when a rule there changes; do not add a second bullet for the same thing. It says the session service and keepers are plain `node.exe`; they are Electron run as Node: correct that.
- Do not touch `CHANGELOG.md` or version numbers.
- Run the tests that touch your change (`npm test -- <path part>`, from `app`). **Do not run the full suite**; Claude runs it once. Tests get their own `HARBOR_SESSIOND_DIR` and socket.
- No window on the screen: every spawn with `windowsHide: true`, never `detached: true`; no browser MCP. No agents. Never search from a drive root.

**Done when** all six are built or explained, each has a test that fails without it, the touched suites pass, the tree holds nothing uncommitted of yours, and your final message gives for each number: the commit, what was built, where it differs from the design and why, the test that proves it, the count or time before and after, and what you are not sure of. Then your attack on stage 3. Return that as your final message; do not write it to a file.
