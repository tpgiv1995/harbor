# Gemini in Harbor, level with Codex (2026-12-31)

Status: everything here is built. Nothing is open. Design and reviews: `DESIGN.md`. Measured on agy 1.6.4 and 1.6.7, Windows 11;
Google's pages, its tracker, and the public projects read on 2026-12-31. The list of sources, each claim with its page and line, and our own
measurements stay out of the repository.

## The decision

Keep the design Harbor has: the real `agy` in a pane, its conversation file for the window. Add two channels Google supports
and Harbor does not use yet: **hooks** (`<gemini folder>\config\hooks.json`) and the rest of the **status line feed** Harbor
already receives. Do not move to `agy acp`. One public project exists only to repair that server and carries about 20 separate
fixes for it (github.com/simonepri/refined-antigravity-acp), among them turns that never end and no sign of background work;
moving would also give up the terminal view and the session service's restart safety.

Google's terms allow this. Since 2026-12-01 they name wrapping the unmodified program in a third-party interface, headless
use from another tool, and hooks, skills and servers as permitted. Not permitted: using its sign-in outside the program, or
sharing plans among several people (antigravity.google/docs/faq.md, section on third-party software). This replaces the note
of 2026-11-22 that wrapping was unsupported. Neither page says anything about one person holding two plans.

## Side by side

| What Codex windows got (October to December) | Gemini before this work |
|---|---|
| Edits with their lines and a preview | **Broken:** every edit reads "+0 -0". 915 of 915 in the saved conversations |
| The home carries rules, skills and servers | **Nothing:** no rules, 6 built-in skills, no servers |
| Questions and approvals answered on a card | The raw terminal panel |
| Why a task failed, what runs in the background | Only a stopped or a running look |
| Its own command menu, skills and servers listed | Empty menu |
| Start with less than full access; resume in the same mode | Always full access |
| Files it wrote, in the Files view | Not listed |
| Its child agents under it, in the Team chart | Linked, but read with Claude's reader: no state, no result, no reason |
| Update notice for the program | None (pinned by hand) |

## Built

All nine items, in 0.6.0, 0.7.0, and 0.8.0. A second reading of Harbor against its other providers (77 points) went in with them.

| Item | Where |
|---|---|
| 1. Tools by the names Gemini uses now | `providers/transcript.js`, `providers/gemini-turns.js` |
| 2. Rules, skills, and servers for every account | this machine's own sync, not part of Harbor |
| 3. Questions on a card, without the hook too | `bin/harbor-ask-hook`, `main/gemini-question.js` |
| 4. Usage, agents, commands, and the title off the status line | `providers/gemini-status-tee.cjs`, `providers/gemini-waits.js` |
| 5. The command menu, servers, side questions | `providers/gemini-commands.js`, `providers/gemini-mcp.js`, `main/gemini-side.js` |
| 6. Permission modes, and another model, effort, or mode in a running window | `shared/gemini-permission.cjs`, `main/gemini-screen.js`, `providers/gemini-switch.js` |
| 7. Files | `providers/gemini-files.js` |
| 8. Team chart | `providers/gemini-store.js`, `delegations-worker.js`, `team-worker.js` |
| 9. Versions | `providers/gemini-release.js`, `cli-updates.js` |
| What waits, Stop, take back, send now | `providers/gemini-queue.js` |
| Plans to approve | `renderer/stage/PlanCard.jsx`, `providers/gemini-plan-open.js` |

## Rules for work on Gemini

Each one cost a fault, or stands on a page of Google's or a public project's code. Measured on agy 1.6.7 unless it says otherwise.

**A key goes to the page it was for.** A digit that answers a question approves a command on the next page. So every key is checked
on the last frame before it goes out, and again before a second try: the same request, the same conversation, and, for a change Harbor
shows whole, the same change in the record. One key at a time, and never an Escape on the conversation itself: there it stops the turn.

**The account is a switch before the subcommand.** `agy --gemini_dir=<folder>\.gemini mcp list`. Every subcommand ignores the
environment variables, so without the switch a test changes the settings of the first account. `agy mcp disable <name>` writes an entry for
a name that does not exist and reports success, as `enable` does.

**Compare to the letter, and keep what came first.** Six of the last nine review points were comparisons that dropped the spaces, took any
beginning for the whole, or looked again at a box somebody had changed meanwhile. Remember the frame you acted on, and act only on that one.

**Ask the one who knows.** Three rounds tried to tell from Harbor's session list which conversation `/clear` had made: the first other one,
the first one seen there, the first one younger than the command. Each had a slow list that beat it. agy names it itself, three times a second.

**A rule holds on every way in.** A check put on the send into an open window was missing on the send that opens the window first, and the
spaces kept in an answer were dropped in the message box. Look for the second way before calling a point closed.

**A window is not a conversation.** `/clear`, `/fork`, and `/resume` give a pane another one, a second later. Everything that is kept by
conversation (permissions, folders, drafts, an answer, a plan's go-ahead) asks which one the pane holds at that moment.
One born in a pane takes that pane's permissions; one that was there before keeps its own.

**What Gemini writes is not always what was typed.** In Plan mode it puts "/plan " in front. A paste is recorded with a NUL where it
began. Long pastes stand in the box as "[Pasted text #1 1336 chars]", up to 1% longer than they are.

**What waits is in agy's own queue.** The count (`pending_input_count`) can be a moment behind the rows. Up puts all of it in the box at
once, another session's messages too. Escape ends the turn and leaves what waited in the box, unsent.

**A child agent ends by its own record.** "ALIVE" in its file says only that nobody stopped it; "KILLED" can come after it ended well.
A refused command ends its turn as "user denied permission". Its request is dropped after 60 seconds.

**The record is appended to, rewinds included.** A rewind writes the same step numbers again, and what stood under them no longer
counts: not for Find, not for Files, not for the picture beside them. Read on from the byte where the last reading ended, one
reader at a time. The result of a call is `step_index + 1 + its place in the call list`.

**A new version is installed beside the old one, never by `agy update`.** SHA-512 from Google's manifest, then the signature, then
`--version`, then the switch. Running sessions stay on the one they started with, and "go back" needs the old folder.

**Unit tests are not enough here.** Four faults of this round stood on the phone's screen while every test passed: a plan that did
not appear, a message said to be lost, words in the wrong order, a command squeezed to a line and a half. Run
`drive-gemini-live-win.js` for the area you changed, `phone` included, and look at its pictures.

## Decided, not built

| What | Why |
|---|---|
| `agy acp` or `agy --hub` as the window | one public project exists only to repair it; no terminal view, no restart safety |
| Google's Remote Control | Harbor's phone app does this without Google's relay |
| Moving a conversation to the other account | agy has no export and keeps it in files of the account that owns it |
| Switching accounts by itself | the person picks; the plan table shows which has room |
| Letter shortcuts for Gemini plans in the session list | that list is for Claude's plans by design; Other holds the rest |
| Claude's handoff chain | Gemini has `/compact` with a follow-up, in its menu |
| A live strip for `/run-workflow` and swarms | their files are undocumented, and their agents stand in the Team chart already |
| Opening and typing into Gemini panes through the control server | that server acts for Claude sessions only |
| A cache chip and a suggested next prompt | agy reports neither |
| Telling the spaces at the end of a row apart | agy pads a wrapped row itself, by one on the notice and by two on the agent's page |
| Telling whether a space stood where agy ended a row | it is not drawn, and agy breaks long words, behind hyphens, and between wide letters too; a rule for it refused a Japanese sentence |
| Recognizing a paste of the same size | the box shows a size and nothing else, so what stands there after Stop is taken for the queue's when the size fits |

## Checks

`app/scripts/drive-gemini-live-win.js` runs the real program in the real app, hidden, on a second account
(`HARBOR_GEMINI_LIVE_ACCOUNT=<folder>`), one area at a time with `HARBOR_GEMINI_LIVE_ONLY`: `first`, `question`, `nohook`, `modes`,
`mode:<name>`, `switch`, `window`, `plan`, `agent`, `reopen`, `phone`, or all of the basics without it. After every agy update run them all
with `HARBOR_AGY_BIN` on the new program before it is switched in.

## Projects opened

robbin/paseo-antigravity, tiezbro/paseo-agy-acp, simonepri/refined-antigravity-acp, nodo-labs-uk/attention-queue,
Local1stDotApp/muxview, tkz0/tkzmux, Thoughtformer/jackalope, skillsynchq/txcript, griddynamics/rosetta. Only listed, not
read: cloveric/tarobird, jkf87/ide-mod, naisslab/AgentShark. Of the ones built on the
terminal, none answers a Gemini question from outside it: muxview reads the screens as Harbor does, and attention-queue
approves commands through the hook. The ones built on `agy acp` get questions through that protocol.
