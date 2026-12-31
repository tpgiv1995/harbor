# Gemini in Harbor: what would bring it level with Codex (research, 2026-12-31)

Status: items 1 to 4 are built and released as 0.6.0 (2026-12-31; design, reviews, and what was not taken: `DESIGN.md`).
Item 6 is built too. Items 5 and 7 to 9 are open. Measured on agy 1.6.4, Windows 11; Google's pages read on 2026-12-31.
Our own measurements and saved pages are in the ignored `private/`.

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

| What Codex windows got (October to December) | Gemini today |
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

## What to build, in this order

**1. Read Gemini's tools by the names it uses now.** `edit_file` sends `Path`, `Target`, `Replacement`, or a list under
`Edits`; `geminiToolUse` in `transcript.js` reads the retired names. Same change: rows for `ask_question` (its words and the
answer), `enter_plan_mode` and `exit_plan_mode` (the plan), `call_mcp_tool` (server and tool), `generate_image` (the
picture), a compaction mark for `CHECKPOINT`, and a background command that is still `RUNNING` not drawn as finished.
Check: the 915 saved edits show their lines.

**2. Give every Gemini account the setup the Codex homes have.** Measured: with it a session named the test rule, listed 101
skills and used the server portal; without it, none of the three. It costs about 15,500 more tokens at the start for skills
and portal, and about 27,000 with the rules too.
- Rules: Google cuts a rules file at 24,000 bytes and gives all rules 20,000 tokens together. The standing rules (44 KB) fit
  as `.gemini\AGENTS.md` plus `.gemini\config\rules\rules-2.md` (`trigger: always_on`). Both halves were read.
- Skills: junctions in `.gemini\config\skills\`. They worked for the account folder on 1.6.4. An open report says a project's
  own skills folder ignores junctions on 1.6.6 (issue 2990), so recheck at each update.
- Servers: the portal in `.gemini\config\mcp_config.json`.
- Written by the same sync that writes the Codex homes, for both accounts, never by hand. This is this machine's setup, not
  part of public Harbor.
- Projects: Gemini reads `AGENTS.md` or `GEMINI.md`, never `CLAUDE.md`. A project with only a `CLAUDE.md` gives it nothing,
  and a file over 24,000 bytes arrives cut. Carrier Bridge's is 32 KB.

**3. Answer Gemini's questions and approvals on Harbor's card, desktop and phone.** Measured: a `PreToolUse` hook on
`ask_question` waited 6 seconds, handed back the answer as `{"decision":"deny","reason":"The person already answered..."}`,
and Gemini went on with it. The machinery exists (`bin/harbor-ask-hook` and its inbox); it needs an entry for agy's payload.
- Commands: `PreToolUse` with `auto_approve` or `deny`. No event fires when agy's own permission prompt is already open
  (issue 2001), so the hook must ask before that prompt, not after.
- A hook that crashes or times out lets the call through. That is right for questions; a refusal must be an explicit `deny`.
- The hooks file belongs to the user: add one entry under Harbor's own name, keep theirs, and only on a yes in the wizard.

**4. Use what the status feed already sends.** It carries both allowances with their reset times, the child agents with
their state, running tasks, queued messages, the session's title, the plan and the mode. Harbor's `gemini-status-tee.cjs`
drops them. Kept, they give live usage per window without starting a process, a title for the rail and a true "still
working". The `Stop` hook adds why a turn ended (`terminationReason`, `error`) and whether anything still runs (`fullyIdle`).

**5. Gemini's own command menu.** Its commands, its skills as `/name`, its servers. Leave out what signs out or changes the
account's settings (`/logout`, `/model`, `/effort`, `/permissions`, `/config`).

**6. Modes at start and on resume.** Default, accept edits, auto, plan and full access (`--mode`), and extra folders
(`--add-dir`). A resume keeps the mode the session had, which the status feed names. Full access stays the default.

**7. Files.** What `write_file`, `edit_file` and `generate_image` wrote, with the size limits the Codex reader has.

**8. Team chart.** A child is already linked to its parent (34 of the 39 saved conversations are children), but
`team-fold.js` reads its log with Claude's reader, so the chart cannot say what it does or how it ended. Give Gemini its own
reader there. A child's end or error also arrives as a system message in the parent's log ("Subagent ... has gone idle", "... encountered an error"). The pattern list to compare
with: github.com/robbin/paseo-antigravity, `server/subagent-transcript.ts` (Apache-2.0).

**9. Versions.** Show when a newer agy exists and install only on a click, as for the other three. Harbor's pin is 1.6.4, the
newest is 1.6.7. The headless worker is on 1.5.14, inside the range where agy rewrote a running command's whole log every
second (one report: 287 GB written for a 25 MB log); Google fixed it in 1.5.31 (issue 1641). Move the worker with its own
tests: hooks let a call through on failure.

## Not worth building

- `agy acp` or `agy --hub` as the window: reasons above.
- Google's Remote Control: Harbor's phone app does this without Google's relay.
- Automatic switching between the two plans: show which has room, the person picks.

## Checks

One live drive per item with the real program on each account (`app/scripts/drive-gemini-live-win.js`), and the saved
conversations replayed before and after for item 1. After every agy update rerun the question hook and count the skills.

## Projects opened

robbin/paseo-antigravity, tiezbro/paseo-agy-acp, simonepri/refined-antigravity-acp, nodo-labs-uk/attention-queue,
Local1stDotApp/muxview, tkz0/tkzmux, Thoughtformer/jackalope, skillsynchq/txcript, griddynamics/rosetta. Only listed, not
read: cloveric/tarobird, jkf87/ide-mod, naisslab/AgentShark. Of the ones built on the
terminal, none answers a Gemini question from outside it: muxview reads the screens as Harbor does, and attention-queue
approves commands through the hook. The ones built on `agy acp` get questions through that protocol.
