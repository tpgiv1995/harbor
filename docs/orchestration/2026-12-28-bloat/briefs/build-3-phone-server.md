# Build, stage 3: the phone server rests

You build, Claude reviews. The design is `C:\dev\harbor\docs\orchestration\2026-12-28-bloat\DESIGN.md`, **Stage 3**, with your side's own attack on its first version in `reviews\build-1-small-repairs.md`, "Stage 3 attack". Read both. Stages 1 and 2 are built and accepted; they are in this branch.

**Before anything else:** `git rev-parse --show-toplevel` must say `C:/dev/.orch/harbor/slot-1`, `git branch --show-current` must say `rest`. If not, stop and say so.

**HOLD from the owner: nothing is pushed, to anywhere.** `C:\dev\harbor` is the owner's live checkout: read only. Never touch the running Harbor, its session service, its phone server (port 8787), `~\.harbor` or `~\.cache\harbor`. Two loose things here belong to somebody else and stay unstaged: `app/scripts/_hold.tmp.js` and `docs/orchestration/2026-12-25-mockups/`.

**What it is for.** `node.exe` of the phone server spends about 5 to 7% of a thread on its list all evening, mostly with nobody asking. Measured with the catalog beside the version before, sessions working: 6.7 and 5.0% for the list part alone. When it rests, that part goes to nearly nothing, and nobody notices that it rested.

**First, before code:** break the design once more, against the code as it is now with the catalog in it. Three places to look:
1. What still costs while resting. The history watch hands names to the catalog thread, which reads the files and commits; the provider stores look by themselves; the background scan has its own clock; a daemon event publishes a whole model. Name each one and say whether it is held, dropped or goes on.
2. What a hold can lose. A name that was reported and held is worth nothing if a nameless event, a watcher that died or a full set of names comes in between. The catalog's look at everything must not be needed on each wake.
3. Who is a caller. The socket, the HTTP routes (artifact thumbs, icons, transcript pictures), `harbor-msg`, the text line, the upload, and anything inside the server that reads `sidebar.getState()` by itself on a timer or an event.

If you find a simpler mechanism that keeps the promise (same answers as a server that never rests, first answer under 1.5 s), build that one and say why.

**Rules**
- One small module for the state (ready, resting, waking) with injected clock and timers; the composition only wires it. `sidebar-bridge.js` gets at most a hold and a release for its own refreshes. The desktop never rests in this stage: with nothing passed in, `main/index.js` behaves exactly as before.
- `HARBOR_SERVER_REST=0` turns it off, for a comparison and as a way back.
- One line in the server's log when it goes to rest and when it wakes, with how long it rested, how many names were held and how long the first caller waited. No timer more often than once in five minutes while resting, except those that exist for other reasons.
- Test first, made-up fixtures, twins together, `docs/claude/` (`performance.md` and the phone server's own part) in the same commit. No name, no quote of anybody.
- Touched suites only (`server`, `main/sidebar`, `providers` if touched), one after the other: the machine is needed for other work. No full suite, no window, no `detached: true`, no browser, no agents, no search from a drive root.
- Own files, `git commit --only`, trailer `Co-Authored-By: GPT-6.3 Astra <noreply@openai.com>`.

**The tests that decide**
- Resting for ten minutes of a fake clock with names reported all the time: two refreshes, no push, no scan.
- At one moment: a phone subscribes, a look-up by id comes and a message is sent, while a session became a helper, another was resumed in another pane with a question open, and a pane ended. All three get what a server that never rested would say. The message to the helper is refused.
- A push made before the rest is never delivered after it.
- `daemon:get-banner` answers at once while waking.
- A refresh that fails on waking: the callers hear that nothing was done, and the next call tries again.
- A client that leaves during the wake holds nothing, and the server rests again.
- With `HARBOR_SERVER_REST=0` nothing changes.

**Done when** it is committed, the touched suites pass, and your final message has: the answers to the three places above, what you built and where it differs from the design, the tests, what goes on while resting and what each costs, and what you are not sure of. Return it as your final message; do not write it to a file.
