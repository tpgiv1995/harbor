# Round 2: break the design

`DESIGN.md` was made from both reports of round 1 and the lead's own notes. Now read, in this order: `DESIGN.md`, the other reviewer's report in `reviews\`, then the code each point would change. Your job is to break the design, not to improve its wording. Agreeing is worth something only where you tried to refute it and could not; say how you tried.

For every numbered point of batch 1, and for batch 2 as a whole:

- **Does it do what it says?** Follow the code. Where a claim of the design is wrong, give file and line.
- **How does it fail?** The exact order of events, with what the person at the screen would see. A stale status, a session missing from a list, a message sent twice or never, a note lost and a stopped terminal are the failures that matter.
- **What does it break that works?** Name the test or the rule in `performance.md`, `sessiond.md`, `views.md`, `conversation.md` or `providers.md`.
- **Is it worth it?** What it gains by itself, measured or worked out. Name the points you would drop.
- **What is missing** that must be there before it ships?

Answer the lead's five open questions. Then the places where the two reports of round 1 differ, or where the design followed one against the other: say who is right, with evidence, including against yourself.

Where a small script settles a question, write it and run it (same limits as in `review-1-find.md`: read only outside your scratch folder, one script at a time, under a minute, no suite, no build, no browser, no Electron window, no server, no agents). Running `electron.exe` as plain Node (`ELECTRON_RUN_AS_NODE=1`) for a small script is allowed.

End with a verdict for each point: **build as written**, **build with this change** (say it in one or two sentences), **drop**, or **later**. Then the order you would build in, and the three tests without which you would not let it ship.

The report is your final message, whole.
