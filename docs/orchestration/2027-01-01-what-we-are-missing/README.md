# What we have, what we lack, and what others built, 2027-01-01

Question: which features of the four makers' apps, and which things other people have built around coding agents, are worth having here? It starts
from our own tools and from what was really asked for, not from feature lists.

Read: 13,129 typed requests (60 days), 16,303 sessions (14 days), 133 outside pages, 27 Reddit threads opened, and 647 public projects listed, with code
read in 22 of them. 161 quoted claims passed the quote check. Evidence is in `private/`, which git ignores.

## Answers

| Question | Answer |
|---|---|
| Windows programs in the background | Yes, and built: `appdesk` (`C:\tools\app-desk\README.md`). No maker's own version can be used from a Harbor session |
| Skydive | Worth using by hand on this computer. No program can call it, so Harbor cannot |
| Pictures, sound, and video | We have all of it. The table below names the tool |
| Always-on cloud assistants | Left out by decision: they cannot see local files |
| What we lack most | A direct line between Harbor and a running Claude session. Tested today, and it works |

## Ours beside theirs

| Feature | Who sells it | Ours | Verdict |
|---|---|---|---|
| Many sessions, phone, approvals, handoff, "send later" | All four | Harbor | Have it |
| Signed-in browser that works unseen | ChatGPT, Claude, Antigravity | The shared Chrome, off screen (239 sessions in 14 days) | Have it, stronger |
| Windows programs, unseen | Claude's desktop app only | `appdesk` | Built today |
| Whole screen, live, by voice | Skydive | The takeover pass, slower, screenshot by screenshot | Skydive by hand now; [Opensky](https://github.com/saadkamal/opensky) (MIT) has a command line Harbor can call |
| A desktop behind a remote viewer | Skydive, by reports | `gold-desk` on the second computer | Have it |
| Making pictures | Codex, Antigravity, Grok | `gpt-image`, `nanobanana`, `image-gen` | Have it |
| Making video | Grok | `hyperframes`, `cinetic-studio`, `launch-film`, `tool-demo-video`; a pay-per-use key for generated footage | Have it |
| Voice and sound | ChatGPT, Antigravity | `vox`, `memo-ingest`, `speech-clean`, dictation in Harbor | Have it |
| Watching and hearing files | Antigravity, GPT | `gemini-worker`, `video-analysis` | Have it |
| Memory across sessions | All four | Memory folders, the vault, the journals | Have it |
| Starting work on a clock or an event | All four, in their clouds | Scheduled tasks here | Have it |
| A phone call from the agent | None of the four; an open project does it | Texts both ways, no calls | Lack it |
| Pointing at an element on a page and commenting | Cursor, ChatGPT | The side panel, Ctrl+Shift+P, since December 26 | Have it on the desktop, not on the phone; hard to find |
| Messages and status straight from the session | Claude mods, Codex app-server | Harbor types into the terminal and reads the screen | Lack it |

## Worth building in Harbor, in this order

1. **A Harbor mod inside each Claude session.** A mod is a small program Claude Code itself loads. Tested on 2.1.358 on Windows with 20 lines: a message put in from outside
   arrived letter for letter, curly quotes and a `/` included, and was confirmed in 0.3 s. Claude reported `busy`, `idle`, and `waiting` itself. This removes the cause
   of the "could not confirm" and "box already holds text" faults. Still to check: a message during a running turn, all our hooks together, resume, and a popup probe.
   Then the same for Codex through `codex app-server`, which its maker still calls experimental on one of its connections.
2. **Phone calls.** An agent rings, asks its question, hears the answer, and goes on. We have texts both ways and no calls. [yap-fc](https://github.com/Aayush-683/yap-fc) (MIT, Windows,
   made December 5, 22 stars) does it with speech on this computer and a free phone account in the Linphone app. One session at a time has the line. Read in its code later the same
   day: it reports an id and a call count to its author's server, so it is not installed. Ours could ring through the phone lines we already have, in our own voice. Its way of taking turns in a call is worth borrowing.
3. **Pointing at a page, made easy to find.** It exists on the desktop (Ctrl+Shift+P in the side panel), and the first version of this page wrongly called it missing. No message in
   60 days used it, the help screen and Ctrl+K do not name it, and the phone lacks it. 671 of the 13,129 requests carried a picture instead.
4. **Search what was said, in Ctrl+K.** Today it finds titles, projects, and first messages. 86 requests were about finding or continuing another session.

## Looked at and left

| Not this | Because |
|---|---|
| A warning when two sessions change one file | Measured: 15 times in 14 days across 16,291 sessions, by their edit tools. Too rare |
| Hermes, OpenClaw, and other second assistants | Messaging, skills, memory, and schedules are here already; their users report much upkeep |
| Other apps for many agents (paseo, t3code, vibe-kanban) | The same job as Harbor |
| headroom, which shortens what goes to the model | Its maintainer says 15 to 20% on coding agents, and it sits between the program and its maker |
| Plugins that put old memory into every prompt | One project measured that 26% of what was put in carried a decision |
| cua-driver, Windows-MCP, FlaUI-MCP, terminator, UFO | They take the focus or the real mouse, or refuse less clearly than agent-desktop |
| Claude's advisor | It is turned off on January 5, 2027 |

## Skydive: what to know

- Ctrl+Shift+Space in the ChatGPT app. Typing works as well as talking.
- It uses the plan's Codex allowance, also while it only listens. A week's allowance is about 5 hours on the $100 plan.
- **Quit it before a restart, a shutdown, or a sign-out.** [openai/codex#69557](https://github.com/openai/codex/issues/69557) is open: it can stay half closed, and the next Windows sign-in then
  opens an empty temporary profile. Reports of December 29 and 30 name the version installed here. Most are on Windows build 26300, which is the second computer's build. This computer is on
  26200, its event log shows no such failure in 14 days, and Skydive was not running when checked. So use it here, not on the second computer.

## Not checked

Skydive was not run. Claude's desktop app and its background mode were read in the installed code, not tried. agent-desktop was not tried with Java programs or through a remote viewer.
