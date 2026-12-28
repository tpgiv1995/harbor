# Program updates, 2026-12-27

| Program | From | To | Installed | How |
|---|---|---|---|---|
| Codex | 0.177.3 | 0.180.0 | 11:15Z | Harbor's own installer |
| Cursor | 2026.11.05-86047df | 2026.12.23-045d656 | 11:16Z | copied in as a new version folder (its own updater opens console windows) |
| Claude Code | 2.1.321 | 2.1.358 | 11:40Z | Harbor's own installer |
| Antigravity CLI (Gemini) | 1.5.14 | 1.6.4 | 13:00Z, Harbor's windows only | pinned folder, `gemini.json` |

Harbor restarted at 13:00Z; every running session stayed.

A running session keeps the version it started with.

## What Harbor needed

- Gemini windows get their own service (`--no-server`) and settings file; questions, pictures and the context meter are read in the new forms.
- The plan-limit question of Claude Code has new titles.
- `/btw` in a wide window is a side chat with its own keyboard (`app/src/main/side-chat.js`, `docs/claude/conversation.md`). Every flow that types hands the keyboard back first.
- Help, status, settings and the resume list keep their session awake while they are open.
- The live checks for questions and Send now read today's screens, and the side question has one: `app/scripts/drive-side-question-win.js`.
- The side chat fix went through three review rounds. The last left one open point on purpose: when the screen stays unreadable for more than half a second, Stop still presses Escape, because a Stop that does nothing is worse. The lock between desktop and phone was tried by the reviewer and has no test of its own.
- agy 1.6.4 shows its models without the 4 ("Gemini Neon"); the ids kept it.
- A test copy of a program must keep its file name: Harbor knows a pane's program by it, and `old321.exe` was refused as not Claude.

## Decisions

- The Gemini worker stays on 1.5.14. On 1.6.4 a file lock on its guard lets a write through that 1.5.14 refuses. Look again when that test fails closed.
- The settings lines that point `sonnet` and `opus` to 5.6 stay until no session from before 11:40Z runs any more. On 2.1.358 they change nothing.
- The session service still runs the older sleep rules. It takes the new ones when it is replaced, which its owner decides.

## Proof

Before and after the install, against the real programs: sends (late start, long line, paste, pictures, a model switch, a prompt that takes nothing), Send now, question sheet, question and permission hook in both modes, side question in a wide and a narrow window and on the old version, eleven Codex sends, a Cursor worker job, a Gemini window (start, reply, resume, usage). Unit suites: see the commit messages.

## Going back

Codex: `npm.cmd install -g --prefix "%APPDATA%\npm" @openai/codex@0.177.3`. Claude Code: the same with `@anthropic-ai/claude-code@2.1.321`. Cursor: move the version folder `2026.12.23-045d656` out of `versions`. Gemini: point `bin` in Harbor's `gemini.json` at the 1.5.14 folder.
