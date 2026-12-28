# Harbor look: closer to today, built into the app (2026-12-28)

Decided by Pat, 2026-12-28, on the mockup "Harbor 5, closer to today": build it into the live app, with the island in the app's own colors and without the separate plan usage button at the top right (the island has one).

Working copy: `C:\dev\.orch\harbor\slot-2`, branch `closer-to-today` off 6214dd91. The mockup and its measurements stay out of git (`docs\orchestration\2026-12-27-island-mockup\private\near\`).

## What changes

1. Island: surfaces, lines and state colors from the app's tokens; at rest it names who waits and never hangs over a window; the answers are in its card. Search stays at its end.
2. Title bar: no plan usage button at the right; four layout icons beside the name; the two-stroke lighthouse.
3. No yellow the app chooses itself: selected window blue, needs-an-answer white, usage and context blue, rose from 90%. Plan letters keep their own color.
4. Window header in two rows, the session name whole; six buttons drawn as icons.
5. Text box: one line at rest, session and model inside it, no status line under it; messages about a send stand inside it, right of the words, only while there is one.
6. Plan usage: a double ring at the foot of the rail, the table of all plans above it on a click.
7. Rail: time range in one row with one button for sort, project filter, grouping and archive; names as written; names in full on up to two lines; no left brackets.
8. Conversation: a run of steps is a quiet line; the time stands on the last line when that is short.
9. A question stands at the foot of its window with its answers and leaves the conversation in sight; own answer, note and chat stay reachable.
10. Layouts: windows, focus (one large, the rest beside it), columns, board (needs you, working, finished).

## Must hold

`docs/claude/views.md` and `conversation.md`: every fact in every header at 16 windows, tiles in a fixed page order, no loops or blur, no polling, buttons never move, everything beside each other on one line (measured), Schibsted figures without tabular punctuation, the Reading theme untouched.
