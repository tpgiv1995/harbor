# Security access per plan (2026-12-29)

The ask: one Claude plan's organization is approved for Anthropic's Cyber Verification Program. Show it in Harbor, offer what it adds, and send security work there.

What was found, on Claude Code 2.1.358:

- Claude Code keeps each plan's own model list and badges in `<plan folder>/cache/model-catalog/`. Only the approved plan's list names Mythos, and its badge file says "CVP: Defense Access" on every covered model.
- `--model claude-mythos-5-2` and `/model claude-mythos-5-2` answered on that plan. An ordinary plan was refused with a 404.
- In 45 days of sessions, 7 were stopped by the cyber safeguards, none of them on the approved plan, and 26 messages were stopped as `reasoning_extraction`, which no plan changes.

What was built: `app/src/main/providers/plan-models.js` and what reads it. The rules are the first three bullets of `docs/claude/providers.md`.

How it was checked:

- `app/test/providers/plan-models.test.js`, and the whole suite (5,507 tests).
- `app/scripts/drive-plan-surfaces-win.js` on the real plan list: one shield, the covered models marked, Mythos offered, gone after another plan is picked, each shield level with its name.
- `app/scripts/drive-phone-ux-win.js --only=browser,sheets`: the same on the phone's New session, Capabilities and Plans sheets.
- The note after a block, on two real transcripts.

Left out: a button on the note that moves the session. The Plan choice and "Move this session here" already do it.
