# Design: items 1 to 4 (2026-12-31)

Approved 2026-12-31. Branch `gemini-upgrade`. Items and evidence: `README.md` beside this file.

Who builds: Claude. Two full reviews: a fresh Claude reviewer, then Astra on the work plan's credits (the weekly windows of
all five GPT plans were used up). Astra also checks the fixes. What the reviews changed is at the end of this page.

## 1. Tools by the names Gemini uses now (`transcript.js`, `geminiToolUse` and `applyGeminiLine`)

- `edit_file`: `Target` and `Replacement`, or a list under `Edits`; the retired names keep working for old conversations.
- `ask_question` draws the question; `enter_plan_mode` and `exit_plan_mode` draw as the plan rows Claude has;
  `call_mcp_tool` draws server and tool; `generate_image` names the picture.
- `CHECKPOINT` draws the compaction note. Its text is the model's own summary and is never shown as a message.
- A `GENERIC` record with status `RUNNING` means the command went to the background: the call is settled (the model goes on),
  and the row must not claim that the command finished.
- `INVALID` is a failed row.

Check: the saved conversations replayed before and after. Every edit that has text shows its lines.

## 2. The setup of every Gemini account (this machine only, `C:\tools\claude-sync`)

A new `sync-gemini-setup.mjs`, called from `sync-plans.mjs` beside the Codex one, for each account folder:

- `.gemini\AGENTS.md` and `.gemini\config\rules\harbor-rules-2.md`, generated from the global instructions, each under
  24,000 bytes, cut only between sections or list items, with a marker line that says where to edit.
- Skills as junctions in `.gemini\config\skills`, with the same rules as the Codex homes.
- The portal in `.gemini\config\mcp_config.json`, added when absent, everything else in the file untouched.

| What can go wrong | What happens |
|---|---|
| The instructions outgrow the files | A third file; the script fails loudly if a single section is over the limit, and never cuts text |
| A rules file was written or changed by hand | Copied to the backup folder each time before it is replaced or removed (the script remembers what it wrote) |
| `mcp_config.json` cannot be parsed | Left as it is, and reported |
| The worker homes (`C:\tools\gemini-worker`) | Never touched: they have their own sealed setup |

## 3. Questions on Harbor's card

`bin/harbor-ask-hook` gets a second entry shape. agy's payload is translated at the door into the request the inbox already
knows, and the answer is translated back on the way out. The inbox, the card and the phone need no second system.

- In: `hookEventName`, `toolCall.{id,name,args}`, `conversationId`, `rootConversationId`. Only `ask_question`.
- The card belongs to `rootConversationId`: a child agent's question appears in the window the person has open.
- Out: `{"decision":"deny","reason":"..."}`. The reason says that the person already answered in Harbor, lists each question
  with its answer, and says not to ask again. A decline says that the person did not want to answer.
- Installed as ONE entry named `harbor` in `<account>\.gemini\config\hooks.json`, through a `.cmd` wrapper on a path without
  spaces (agy runs hooks through `cmd /c`, where a quoted path with a space fails).

One mechanism covers every failure: **no output and exit 0**, after which agy draws its own dialog, as today.

| What can go wrong | What the person sees |
|---|---|
| Harbor is closed, or does not show this session | Gemini's own dialog, at once or within 3 seconds |
| Harbor closes while a question waits | Gemini's own dialog, within 30 seconds |
| The hook crashes or passes its time limit | Gemini's own dialog |
| The turn is interrupted or agy is closed while a question waits | The card goes away: the hook must end with its agy |
| Desktop and phone answer at the same moment | The first answer counts (exclusive file creation, already there) |
| `hooks.json` has the user's own hooks, or cannot be parsed | Theirs stay; a broken file is reported and not written |

Approvals: panes start with full access, so agy asks for none. They come with item 6 (modes), not here.

## 4. The rest of the status feed

`gemini-status-tee.cjs` keeps, besides what it kept: how much is left of the two windows the Gemini models share, with their
reset times, and what still runs (child agents by role, and the number of background commands). Each field is copied by
name, so a new field from Google is never recorded by accident, and never the email. The plan's name and the mode wait
for item 6, which is their first reader.

- Usage: the plans menu takes a record of the last 3 minutes for that account and starts no `agy`. A refresh by hand asks.
- Title: agy's own name for a conversation, from `conversation_summaries.db`, which Harbor already reads.
- Child agents: the session reads "waiting on 1 agent", through the pass that carries Claude's and Codex's work.
- Background commands are listed with the other running jobs and are not waited for. Measured on 1.6.4: agy counts a
  server that is meant to stay up like a test run, so waiting could keep a finished session from ever reading as finished.
- A session with either is not put to sleep: both die with their agy.

## 5. Permission modes and approvals (item 6)

Measured on `agy` 1.6.4, 2026-12-31, in throwaway sign-ins. Five modes: Auto, Accept edits, Ask, Plan, and Full access, which
stays the default. They are chosen in the New session window, for a closed session when it is reopened, or with
`bin/ai --provider gemini --permission`.

**The request is read off the screen, not taken from a hook.** agy's own prompt decides when to ask, and its layout is
regular. A `PreToolUse` hook fires for every call and is not told whether agy would ask, so it would ask twice or ask for
nothing. The prompt stays up until it is answered (70 seconds measured, no limit seen).

| What can go wrong | The one rule |
|---|---|
| The account's own settings say "never ask" (`toolPermission: always-proceed`). "Ask" then asked nothing | The launch settings name `toolPermission: request-review` for every mode but Full access. Measured: that wins. An account's own `strict` asks for more, and stands |
| No flag, or `--mode default`, does not mean "ask": agy starts in Auto | The launch settings carry `agentMode: ""` for Ask; the other modes have their flag |
| Two launches in one folder in different modes | The settings file is named by the mode |
| Auto is not available on a computer | agy runs its asking mode, and the record says so |
| A resume is wider than the session was | The status record names the mode, Shift+Tab included. A record of any mode but Full access outlives the two weeks after which records are cleared. Where no status line runs (macOS, Linux, a cache folder with a space), a small file keeps the mode of the launch. Nothing kept: the mode new sessions start in |
| An answer reaches another request | The card sends back the request it was drawn from, whole. Another one on the screen: nothing is typed |
| The same request twice in a row | One key for one click, never repeated by Harbor |
| Esc does not close an edit, and stops the turn on a command | Decline presses the prompt's own "No" |
| "No, do this instead" lands somewhere else | Tab on the No row, read back; the text, read back; then Enter. A line left open, by Harbor or in the terminal, is closed with Tab before the next answer |
| A child agent asks: a notice over the message box, keys of its own | Approve is Ctrl+K. Deny opens the agent's page (Alt+J), answers only if the page shows the same agent and the same request, and goes back to the conversation in every case |
| agy drops a child agent's request after 60 seconds | The card says so |
| A long change is cut ("... 57 more lines") | The card shows agy's own line and says where the rest is |
| A prompt with another layout | The panel with the raw screen and its keys, as before |
| Nobody has the window open | The status record says that a request waits: the row and the notification say "needs you". The folder is watched, nothing is polled |
| The first request of a session makes no notification: the notifier speaks up only for a pane it has seen at work | "Working" is said before "needs you" |
| A session that just closed looks open, so its settings start another session; or it looks like one that runs outside Harbor, so a message is refused | When a pane closes, the link registry notes the time (`ended`, `main/session-send.js`). Until something writes to the conversation again, the session is closed. All providers |

## Order and proof

1, then 3, then 4 in this branch, each with a failing test first; 2 is outside the repo and goes live after a backup.
Before the review: a real Gemini session on each account, driven through Harbor's own launch, for the question card, the
edit rows and the setup. Then one full review, one verification round, the whole suite once, and the release.

## What the two reviews changed

| Cause | The one rule that covers it |
|---|---|
| Answers that reached nobody, or came twice | The answer file is the lock: the first to create it has the question, and it outlives the question by a minute. An answer also needs the same window, asked at the press |
| Old state shown as new | A status record counts only for the launch that wrote it, and carries nothing over from another one; each usage window keeps its own newest reading |
| Work that began or ended unseen | A window that did something in the last minute, or waits for an agent, is looked at again after 10 seconds |
| One account taken for the other | One comparison of folders (`folderKey`); a conversation is linked only to a window of its own provider and account |
| Hand edits lost by the sync, half a set of rules | The script remembers what it wrote; anything else is copied right before it is replaced; all parts are put in place or none |
| A mistyped install command | The whole line is read before anything is touched |
| Line counts one too high | One function for the lines of a text, in the count and in the preview |

Not taken, with the reason:

- A refresh of its own for Gemini's status: one pass costs 34 ms here over 1,684 recent sessions.
- Server tools, batches of questions, and plans are worded like Claude's and Codex's; changing that is a change for all.
- `node` by name on macOS and Linux, as the Claude hook has it: a full path from Homebrew ends at its next update.
- The status line on macOS and Linux: not built, and the release notes say Windows.
- A rules source that is cut short while an editor saves it: only text this script wrote itself is replaced, and the next
  session start writes the whole text again.
