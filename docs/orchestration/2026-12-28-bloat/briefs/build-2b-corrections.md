# Stage 2, corrections

Check first: `git rev-parse --show-toplevel` says `C:/dev/.orch/harbor/slot-1`, branch `engine`, head `72a38c62`. **Nothing is pushed, to anywhere. That is a hold from the owner.**

Your merge and its repairs were read, and both versions ran beside each other on the live store: 55,508 rows, the same rows in the same order, the same groups, searches, plans and panes. Two settled starts of 75 s: 6.7 and 5.0% of a thread against 8.2 and 15.5%, 665 and 611 MB against 981 and 959 MB. The list is there after 1.3 s instead of 6. The folder fuzz and the plan meter hold on the merged code.

**1. The `bin` suite was not run, and 19 tests of it fail.** `npm test -- bin`, in four files: `resume-live-guard`, `resume-already-live`, `resume-home`, `resume-model-effort`. All say `session ... not found in index`. The cause as read: the fixtures name a transcript in an old `index.json` that lies outside the configured `projectsDir`. The catalog looks a session up by its own file inside that folder. Four real sessions resume correctly with an empty cache, up to the missing socket, in about 2.4 s each.
- Prove or disprove that cause first. If a real user could have such a transcript, say how, and repair the product instead.
- If it is the fixture: put the transcript where Claude Code puts it, `projectsDir/<folder>/<id>.jsonl`, with a real first line where the test needs one. **Change no assertion, no expected text, no argument.** I compare every changed line of these four files.
- Let the fixtures stand without `index.json` where the test is not about moving in from it, so that they test today's path and not yesterday's.

**2. `--rebuild` is gone from `claude-sessions`.** Name every caller in this repository (`bin`, scripts, docs, help texts). One that still passes it gets an unknown option error. Repair those, or say there are none.

**3. Two questions, answered from the code, no change unless you find a fault:**
- `isDue()` now counts `changedDirs`, and a Codex day folder reports a change with nearly every line written in it. When a folder event comes alone, how many log checks can one request cost on a day with 300 logs, and how often, with ten sessions writing? If it is more than once for each refresh, propose the smallest bound.
- During the first start after moving in, about 600 Cursor and Gemini rows are `unread` for some minutes. What does a person see who opens one of them and types: the text, the wait, the end result?

Touched suites only (`bin`, and `providers` if you change it), one after the other, because the machine is needed for other work. Own files, `--only`, trailer, no window, no agents. Then your final message: cause with proof, what changed, the callers of `--rebuild`, both answers, and what you are not sure of.
