# Release notes

## Unreleased

## 0.19.1 (2027-01-02)

- **A message to a working Codex goes out at once.** After every restart of Harbor, the first message to each Codex window that was busy sat on "sending…" for about 17 seconds, and so did the first one from another agent. Harbor was waiting for the screen to stand still, which a working Codex never does. It now takes about one second.
- **The command list opens wherever you type a command.** Typing / in front of words already in the message box showed no list and turned the command red. The list now opens there and on any line, on the desktop and the phone, and choosing a command leaves the rest of your message as it is.
- **Typing no longer stops every few words when many sessions are open.** While Harbor looked for conversations to name, it checked every open window again for each one of thousands, and the message box stood still for up to a second. It now checks them once.
- **A busy conversation no longer reloads itself over and over.** In a session with many steps, a grey "Reading…" box climbed up the window, everything above it was dropped, and it began again. Harbor took the line "Session compacted" for lost messages once many steps had followed it. That line now stays, a window never restarts reading by itself, and the button for earlier messages looks like the rest of the window.

## 0.19.0 (2027-01-01)

- **The phone has the + menu of the desktop.** Tap + beside the message box for photos, a comment on a page, formatting, and voice, each with its name. It opens over the conversation, so nothing you are typing moves. Comment no longer takes room beside Commands.
- **Losing wifi and I'm back work from the phone.** Both are at the top of Commands. Pick the sessions, change the words if you like, and send it to all of them at once.
- **The phone's header says what a session is doing once.** The state was shown twice, with a second light beside the title. Copying the session's id has the same picture as on the desktop.

## 0.18.1 (2027-01-01)

- **Messages between your agents are back in the window, and the "queued" count is right.** In sessions started with the newest Harbor, a message from another agent was counted as waiting long after it had been read, and never appeared in the conversation. Each one now shows with its sender, marked Waiting until the agent reads it.
- **Agents reach each other without the delay.** A message could hold up the next one to the same agent for 15 seconds. It is confirmed in under a second again.

## 0.18.0 (2027-01-01)

- **See which session is using your computer.** On Windows, click the three bars at the top right. The Computer card now lists every session with its share of the CPU and its memory, the biggest first, and under it the scripts that use the most and the hidden browsers. Click a session to open it. Quiet sessions are folded into one line, and the last two lines hold everything else, so the list adds up to the memory in use.

## 0.17.0 (2027-01-01)

- **One small mark for CPU, RAM, and Commit.** Three bars at the top right replace the three gauges, always in that order. When one is nearly full, its bar turns red and its name and figure appear beside it. Point at the mark for every figure, or click it for the Computer card, which shows all three with their amounts.
- **See which hidden browsers nobody is using.** On Windows, the Computer card lists every browser under the session that opened it, with the script, when the agent last used it, its memory, and its own Close. Browsers no agent has used for 10 minutes or more stand first, and one button closes them all. Harbor checks again before it closes them, so one that was just used stays open.
- **Hear about Gemini project rules that are too long.** The notice for a folder whose rules Gemini would cut off was never shown on the desktop. It is now.

## 0.16.0 (2027-01-01)

- **See the browsers your agents run out of sight.** On Windows, click the gauges at the top right, or open Computer in the control center. Each session that has browsers without a window is listed with how many, the script that runs them, their memory and their share of the processor. Click a session to open it, or press Close twice to end its browsers. A browser your agents share shows its open pages, and a running Linux machine, where Android test phones live, is listed too.
- **Commands you use most come first.** The Commands list under the message box stands in the order you typed them over the last 90 days, in Claude and in Codex. A skill you type often joins the list, even if it is not a shared command.
- **What acts at once moved from + to Commands.** Losing wifi, I'm back, your own workflows, and Handoff and compact are buttons above the list. Commands is there without a shared list, too.
- **Comment and Use screen moved into +.** The line under the message box holds the chat's name, Commands, and the model. Ctrl+Shift+P and F9 work as before, and a running screen task keeps its Stop above the message box.

## 0.15.2 (2027-01-01)

- **Read screen tasks on a phone.** The chat now shows the task you typed or spoke. Tap its label to see the instructions Harbor sent with it, just as on the desktop.

## 0.15.1 (2027-01-01)

- **See where your message will go.** With Use screen available, the chat name and send status now have room even when the session list is at its widest in a narrow window.

## 0.15.0 (2027-01-01)

- **Use a window with any agent.** On Windows 11, choose Use screen under a live chat. Pick a window and work in the background, or watch the steps and press Esc to stop. Press F9 to speak a task. Screen control needs the optional local tools and a shared portal.
- **Keep punctuation when you send a message.** On Windows 11, Codex and Gemini can now receive the curly quotes, accented letters, and emoji you typed on a phone or desktop.

## 0.14.0 (2027-01-01)

- **See how busy your computer is.** The top right of the title bar shows CPU and RAM beside Commit, updated every few seconds. RAM turns red when less than 10% is left, and CPU when it has been nearly full for 30 seconds. Point at one for the amounts. On a narrow window the rings make room and the numbers stay.

## 0.13.2 (2027-01-01)

- **A message to Codex no longer comes with a line that looks like an error.** Codex on Windows cannot take the curly apostrophes and quotes a phone types, so Harbor sends plain ones. It said so every time, and on the phone the line stayed above the message box until your next message. Harbor now does that quietly. It still tells you when a change could matter, such as in a file name, a link, or a € sign, and the line starts with "Sent" and goes away by itself.

## 0.13.1 (2027-01-01)

- **Search recovers when another window is busy.** If the search index needs to be rebuilt, Harbor picks up as soon as the desktop or phone lets go of the old file. Your chat logs stay in place.

## 0.13.0 (2027-01-01)

- **Comment on a page or picture.** Choose Comment beside your message on your computer or phone. Pick a page or picture, select a spot, and type what to change. Choose Add to message for each spot. Select a numbered pin to revise the comment, then send the changes together.

## 0.12.0 (2027-01-01)

- **Find an old message.** Choose Search or press Ctrl+K on your computer. On your phone, tap the magnifying glass. Type words from a question or reply to see who wrote it and when. Choose a match to read it in the conversation. If a log has no message time, Saved shows when the file was last saved. Harbor builds the search index on your computer in the background, starting with recent chats.

## 0.11.1 (2027-01-01)

- **Codex sessions show what they are doing, on the phone and in the list.** One that had worked for hours could stand there as hours old, with a grey light and no word that it was busy, below everything you had touched since. It now says Working until Codex ends its turn, and its time is that of its last line. Windows does not update the time of a file that a program keeps open, and that was the time Harbor showed. After the update, the times of older Codex sessions correct themselves over a few minutes.
- On the phone, every session in the list shows its maker's mark and the letter of its plan, as on the computer. A window you have not written in yet is called "New Codex session" instead of "Live session".

## 0.11.0 (2027-01-01)

- **Send directly to Claude.** New and resumed sessions on supported Claude Code installations confirm messages through a local plugin. The status light follows Claude as it works, asks a question, and finishes. Pictures and messages after Stop can still use Claude’s own message box. Older sessions keep using the terminal. To switch back for all sessions, turn off Send directly to Claude in Preferences.

## 0.10.1 (2027-01-01)

- A new Codex or Gemini window keeps the letter of the plan it was started on, with its model and effort. A few seconds after opening it could show the letter of your default Claude plan instead, while the session list had the right one. The session itself always ran on the plan you picked.
- On Windows, a new window is headed by its project's name, not the whole folder path.

## 0.10.0 (2027-01-01)

- **Shared commands.** If you share commands across agents, choose Commands beside the message box on your computer or phone. Pick one to add it to your draft. Claude uses the original slash command. Codex, Gemini, and Cursor see a request such as `Use /brief`. You can edit it before you send.

## 0.9.0 (2027-01-01)

- Going offline, or back again, no longer means typing the same message into every session. The "+" menu beside the message box has "Losing wifi" and "I'm back": tick the sessions, change the words if you like (your edit is kept), and send. Working sessions start ticked, and "I'm back" ticks the ones that were told. A session with an open question or words already in its box is skipped and named with the reason. No session is woken for it.

## 0.8.1 (2027-01-01)

- Approving a Gemini plan goes through when its card is drawn again meanwhile, and when you open another chat right after the click. On a busy computer the approval could get lost without a word.
- On a busy computer Harbor gives Gemini more time to change its permission mode and to switch a tool server on or off.

## 0.8.0 (2027-01-01)

### Highlights

- **Gemini has its command menu.** Type "/" in a Gemini window for its commands and your skills. "/mcp" opens the Connections panel with its servers: what each one offers, and sign in, reconnect, or switch it off there. A side question ("/btw") works as it does with Claude.
- **Another model, effort, or permission mode while it runs.** Pick it from the window's chip, or on the phone. Your account's own default stays what it was.
- **Gemini's plans wait on a card.** Read the plan, put a remark on a step, and approve it, on the desktop or the phone. A plan that changed since you read it is shown again, not approved.
- **What Gemini wrote is in Files,** its helpers' files with it, and its agents stand in the Team chart with what they do, how they ended, and why.
- **Harbor shows when a newer Gemini is out** and installs it on a click: checked against Google's own hash and signature, beside the old one, with a way back.
- **Messages that wait are yours.** What you send while Gemini works shows as waiting. Take it back, or send it now. After Stop, what waited goes in, as it does with Claude.

### Also

- Gemini's questions are a form without the question hook too, and Setup offers the hook. A change Gemini cuts short on its own screen is shown whole.
- An answer goes only to the request it was pressed for. If Gemini has moved on, in the terminal or on the phone, nothing is pressed and the card says so.
- After "/clear" in a Gemini window, what you were writing goes along, and a message sent right behind it goes to the new conversation. That conversation keeps the window's permissions and folders.
- "Use another folder for each Google account" holds everywhere now: sign-in, model list, usage, tasks, the workflow picker, and voice.
- The usage and the cost of a Gemini session are read from its own record, and a failed turn says why.
- For every provider: words typed while a message is still being sent are kept as a new message. They could be lost, be sent together with the one before, or, on the phone, land in the wrong order. What you write in a new chat stays in its box when the chat gets its name, and a draft that waited there stays too.
- On the phone, a command that asks for permission keeps its room above long choices, and the model a session runs is marked in its list.
- The resume command copied from the session list works for a Gemini session on a second account.

## 0.7.0 (2026-12-31)

### Highlights

- **Gemini can ask before it acts.** The New session window has a Permissions choice for Gemini: Auto, Accept edits, Ask, Plan, and Full access. Full access stays the default. A session comes back in the mode it was in, and a closed one can be reopened in another.
- **Its requests stand on a card,** in the window and on the phone: the command, or the file with its changed lines, and Gemini's own choices to press. "Amend" says no and tells Gemini what to do instead. When one of its agents asks, the card names the agent. Gemini drops an agent's request after a minute, and the card says so.
- **A Gemini session that waits for you says so with its window closed,** in the session list and in a notification.

### Also

- More folders can be opened to a Gemini session when it starts, as for Codex.
- In Preferences, new Gemini sessions can start in Auto. The command copied from the session list keeps the mode of the session.
- An account that is set to never ask still asks in the modes that ask, and one that is set to "strict" stays strict.
- A session that has just closed is shown as closed. For some minutes its window could still look open, and a message to a closed Codex, Cursor, or Gemini session could be refused as "running elsewhere".

## 0.6.0 (2026-12-31)

### Highlights

- **Gemini asks you on a card.** Its questions stand in the window and on the phone like Claude's, with the options to press, your own words, and a note. Your answer goes straight back to it. Turn it on once, from the source folder: `node app/scripts/install-ask-hook.js --gemini`. For a second account, name the folder that holds its `.gemini`: `node app/scripts/install-ask-hook.js --gemini <folder>`. The same line with `--remove` takes it out. With Harbor closed, Gemini asks in its terminal as before.
- **Gemini's edits show what changed.** Since the Antigravity CLI renamed what it writes, an edit said "+0 −0" with nothing under it. The lines are back, in the sessions you already have too.
- **You see what a Gemini session still waits for (Windows).** While one of its agents works, the session says "waiting on 1 agent", and Harbor does not put it to sleep. The commands it left running stand in the list of running jobs and keep it awake for up to 9 hours, as with Claude.

### Also

- Plans, questions, server tools, and pictures of a Gemini session have rows of their own. The window says where the conversation was compacted, and a command that went to the background no longer looks finished.
- The session list shows the name Gemini gives a conversation.
- On Windows, the usage under the session list and in the New session window comes from a Gemini session you just used, without starting the CLI. The newest reading always wins.
- Line counts are right for a file that ends with a line break, in every provider's rows and in the summary of a turn: one line says "1 line", where it said "2 lines".
- A question answered on the phone can no longer be answered a second time on the desktop, or the other way around.
- With two Gemini accounts working in one folder, a conversation is no longer linked to the other account's window.

## 0.5.5 (2026-12-31)

- **Several Google accounts for Gemini.** A second Gemini plan stands beside the first: you pick it when you start a session, its sessions carry its badge, and the plan table shows what is left of each. Every account keeps its own sign-in and its own conversations. To add one, put a `gemini` entry with a folder of its own into `profiles` in Harbor's `config.json`, start a session on it and sign in with Google there. A Gemini profile that already named another folder used to share the first account's sign-in; it now asks for its own once.
- **Harbor says when a Gemini plan is signed out.** The plan table used to say that reading its usage timed out.
- **Running the setup again keeps every Gemini plan** you have in the config.

## 0.5.4 (2026-12-30)

- **Project icons have one look, and show what the project does.** A dark tile, white shapes and one color of the project's own, drawn as a vector, so it is sharp at any size. Harbor now reads the project's README or CLAUDE.md before it chooses a symbol; before, it only had the folder's name. Icons you have stay as they are.
- **`harbor-icon`** makes such an icon from a terminal: another one for a project (`harbor-icon make <folder>`), one from your own idea, or one from a drawing you made elsewhere.
- **No more icons for scratch folders.** A project gets one after you have opened a session in it, not when only scripts ran there.
- **Scratch folders no longer stand in the session list as projects.** A Cursor worker's throwaway folder was a project of its own. A search still finds its session, and one that is running is always listed. The same goes for a Cursor project whose folder is deleted.
- **Cursor sessions know their folder,** also when no other agent ever worked there, so their project has its real name.
- **Project icons are a little larger** in the session list, the window headers and the list of what needs you.
- On the phone, a project icon you replaced shows the new picture.
- **A session deep inside a project shows that project's icon.** It took the icon of any project that happened to have its folder's name.

## 0.5.3 (2026-12-30)

- **The message box is one line again, with a thin line under it.** Plus, format and send stand beside your text. Under the box: the chat your message goes to, with its full name, and the model and effort. Harbor's short notes have the space between them.
- **Agents know when you write from your phone.** A message from the phone app tells the agent so, and it can answer to fit: no "open this file" while you are out. You see your own words without the note.
- **Model names are short everywhere.** A new session said "claude-opus-5-6" until its first message; it says "Opus 5.6" from the start. And where a provider's logo already stands, its name is not repeated: "6.3 Astra" beside the OpenAI logo, "4 Hydrogen" beside Gemini's.

## 0.5.2 (2026-12-30)

- **What you type stays where it is.** Harbor's short notes ("sending…", "2 messages wait", an error) used to take room from the message box, so the lines you were typing broke in another place each time one came or went. They now have a place of their own that is always kept free.
- **More room for the text.** The controls beside it stand in two short rows: the window your message goes to and the model above, then plus, format and send. The microphone and live voice moved into the plus menu; while you record, a stop button stands beside the plus.
- **The side panel shows the pictures a session is making.** In a long session it stopped at the first 200 files the session had mentioned, and it only looked again when a turn ended. It now keeps the newest, follows while the session works, and also finds pictures a script wrote without naming them.

## 0.5.1 (2026-12-29)

- **Harbor knows which of your Claude plans is verified for security work.** If Anthropic approved a plan's organization for its Cyber Verification Program, a small shield stands beside that plan wherever you pick one, and the models it covers carry Anthropic's own label. Mythos is offered on that plan, on the desktop and the phone, and on no other. Harbor reads this from Claude Code, so there is nothing to set up, and it goes away if the access does.
- **A message that Claude's security filter stopped says which plan would help.** The line appears only for that kind of block and only if one of your plans has the access.
- **`harbor-lean --task security`** tells an agent which plan to use for security work, on which models, and what the access does not cover.

## 0.5.0 (2026-12-29)

- **Harbor says when a newer version of itself is out.** The title bar names it. A click shows what changed since the version you have and opens the download page. Nothing installs on its own, a version can be skipped, and `HARBOR_NO_UPDATE_CHECK=1` turns the question off.
- **A status light means the same thing everywhere.** Pulsing blue: it works, or waits for its own helpers and jobs. Green: it finished and waits for you. Gold: it asks you something. A grey ring: closed, asleep, or quiet for over an hour. The name of a session that finished while you were away stands out until you look at it.
- **Harbor starts in seconds.** What it knows about your sessions is kept in a small database instead of files that were read and written whole. With 55,000 conversations on disk the window and its list stood after 3 to 7 seconds instead of 13 to 22.
- **The phone server rests when no phone is connected.** It then takes next to no processor time and less than half the memory, and wakes in about half a second when you open the app.
- **Harbor does less in the background.** Summaries of running work are built once instead of twice, a new Codex session no longer makes Harbor look at every older one, and the Codex plan figures come from the newest logs without going through all of them.

## 0.4.2 (2026-12-28)

- **You can see at a glance who wrote what.** Your messages stand in a soft grey pill on the right, the agent's are plain text on the window, and the steps between them are quieter. The phone app shows them the same way.
- **On the phone, a message from another session no longer looks like one you wrote.** It is one line with that session's name, and a tap opens it.
- **Session names have room.** A window's header is two lines: the project with the model, the context and the cache timer at its right, then the session's name, which no longer wraps, with what the session is doing. In a small window the buttons appear when the pointer is on the header. A green dot alone says ready, and a clearer line parts the header from the conversation. The message box shows more of the name too.
- **A draft to paste stands on a neutral dark ground** in place of the blue one.
- **You can see which session needs you.** Its window has a gold border, its header says so in full, and its project in the list, the top bar and the taskbar number are the same gold. The question stands on a panel of its own. The phone app uses the same gold in its list, its header and around the question.
- **Every way to answer is in sight.** The answers, a field for your own, a note and "Chat about this" show at once, with no More button, and a long question scrolls instead of pushing the answers out of a small window.
- **A message's time has one place.** It stands under the message, at the left for the agent's and at the right for yours, and no longer covers words. After a finished answer the same line goes on with how long it took. The phone app shows it the same way.
- **"Could not confirm the message reached the session" no longer appears for messages that arrived.** It showed when a message reached Claude just as it began a turn or while it was compacting, and for every picture sent to a current Codex.
- **A message waiting for Claude shows in its window from the start,** also when Claude has not written its words down yet.

## 0.4.1 (2026-12-28)

- **A draft you will paste somewhere looks like the message it is,** not like code: normal type, whole lines, real bullets. Its Copy button keeps the formatting in Teams, Outlook and Word. It works for drafts already in your conversations.
- **Project, Date and collapse all are one press again,** in a row of their own in the side panel instead of in its menu.
- **Plan usage at the foot of the side panel lists every provider:** Gemini and Cursor stand under the Claude and Codex plans.
- **The phone app has the new look too:** the same colors and type as the desktop, no yellow, quieter lines for what a session did, and the maker's logo and the plan's letter in the header.
- **Plans on the phone is one table,** with the 5 hours and the week in columns and a bar for each, instead of a card for every plan.
- **A new app icon,** the two-stroke lighthouse in silver on black, on the taskbar, in the installers and on the phone's home screen.
- On the phone, a session that is working has a blue dot in the list; a green one is ready.

## 0.4.0 (2026-12-28)

### Highlights

- **A new look, close to the old one.** The same night sky, with calmer panes, one blue for what you are using, and no yellow: a waiting question is white. More of each conversation fits in every window.
- **Four layouts** beside Harbor's name: a grid, one large window with the rest beside it, columns, or by state (needs you, working, finished).
- **Session names in full,** in every window and in the side panel, on two lines when they are long. All six window buttons stay in sight with sixteen windows open.
- **Answer a short question with one press.** The answers are buttons at the foot of the window; More opens notes and details.
- **The message box is one line** until you need more. It says which window the message goes to, and a click on that switches.
- **Plan usage is one ring** at the foot of the side panel: the thin circle is the 5 hours, the bold one the week. A click opens all your plans above it.

### Also

- The control center in the title bar has Harbor's own colors, and the separate plan usage button at the top right is gone, because the control center has one.
- Sorting, grouping, the project filter and the archive stand under one button beside the time ranges. What narrows the list shows under it, with an x to undo.
- A message's time stands on its last line; Copy and Quote take its place under the pointer.
- Permission requests stand at the foot of their window, like questions.
- The plan card no longer cuts off Cursor's usage.

## 0.3.3 (2026-12-28)

- The line and the button to where new messages start stand in every window that got some since you last looked, without a click into it first, and also after you were in another program.
- That button finds the place when more came in than the window holds.

## 0.3.2 (2026-12-27)

- Back in a window with new messages, one click takes you to the line where they start.

## 0.3.1 (2026-12-27)

- Copy and Quote stand under your own messages too, when the pointer is on one.

## 0.3.0 (2026-12-27)

### Highlights

- **The control center** in the middle of the title bar: answer questions, check plans, start sessions, arrange windows, change the screen or check the computer (Ctrl+Period).
- **The side panel** beside a conversation: what the session made, its changes with line notes, files, and work in the background (Ctrl+J). It previews a running site, and you can point at an element to put it in your message.
- **Codex windows work like Claude ones.** Approvals and questions are answered in the window, on the desktop and the phone. Edits, pictures, permission modes, Codex's own commands and a second Codex plan work too.
- **Opus 5.6 and Sonnet 5.6** can be chosen, also with a Claude CLI that does not list them yet.
- **One search** for sessions, files, commands, settings and plans (Ctrl+K).
- **Messages can wait.** Send one later or right after a plan resets, and edit, send or take back what waits.
- **Files open in the conversation.** Click a picture or document, or mark a picture with boxes and arrows before you send it.
- **Sessions sleep on macOS too**, and one command builds and installs Harbor there.
- **Less work for the computer.** The session list needs less than half the processor time, and long conversations open faster.
- **New preferences**, all off until you turn them on: desktop notifications, a task checklist for each turn, auto mode, hiding contents while you share your screen.

Many of these came from Ryan Humphries (rhumphries09).

### Everything in this version

- Opus 5.6 and Sonnet 5.6 are in the model menus and the favorites of New session, on the desktop and the phone, also when the installed Claude CLI does not name them yet.
- New session offers the Codex models and reasoning levels of the plan you picked.
- The plans list says when a Claude login ends, and shows an ended one as signed out.
- Compressed Codex sessions are read, and a working Codex turn keeps its session awake.
- The side panel opens from a window's own buttons, for that session. A blue point there marks a new artifact.
- The control center shows all its buttons at rest. What just happened stands beside them, with Undo where it applies.
- Icons and the words beside them stand on one line, in the title bar, the session list, window headers, tasks, notes, the team chart and every menu.
- The gauge button in the title bar opens every plan's usage, in the order Claude, Codex, Gemini, Cursor. Memory and CLI updates stand top right beside it, and the control center is in the middle of the window.
- A Codex plan shows its usage in the list for choosing a plan and on the phone.
- A long question from Claude Code is shown whole.
- Side questions work with Claude Code 2.1.358, which opens them as a chat in the right half of a wide window. A message, an answer or Stop reaches the conversation while that chat is open.
- An open help, status, settings or resume list in Claude Code keeps its session awake.
- Gemini windows run Google's CLI 1.6: each window has its own service, and its questions, pictures and context meter are read correctly.
- Press Ctrl+Period or a button of the control center to answer questions, check plans, start sessions, arrange windows, change the screen or check the computer. Use the arrows to switch cards. Undo still restores closed or moved windows.
- Set a first command in Preferences and choose Catch up first for each project folder.
- Arrow Up recalls messages in an empty box. Ctrl+F lists your messages across the session.
- Type @ and a session name to include its title and reply command in a message.
- Mark pictures with boxes, arrows and numbers before sending. Reopen a draft picture to change the marks.
- Ctrl+Tab returns to the previous window. Hold Ctrl and press Tab again to choose from open windows.
- Click a picture or document in the conversation to open it. A reply shows the last clear test result, including failures. Long code and command output fold after 24 lines.
- The live voice button stands in line with the other buttons beside the text box, in their size and color.
- On the phone, a long line about what a working session is doing is shortened to the screen, and the chat no longer slides sideways.
- Replacing the background session service finishes even when the window it was started from closes, and returns to the older version by itself when the new one does not answer. A session record that cannot be read for a moment no longer counts as an ended session.
- No zero has a line or a dot through it any more, in windows, menus, the terminal view and on the phone. The code font shipped until now held no digits, so the system filled them in from another one. Times, versions and percents keep their natural spacing, and the updates notice in the title bar reads like the text beside it. In numbered lists the period stands beside its number.
- A waiting message shows at the end of its own conversation and never changes the size of a window. Click the queued count in that window's header to send it now, edit it or take it back, pictures included.
- The title bar speaks up only for a session that needs an answer or an open window that finished, with the first sentence of its reply. Messages between agents have a blue edge and open with their news. A quote in the message box has an x.

- Harbor uses less than half the processor time to keep the session list current, and writes a fraction of what it wrote to disk. Measured with 54,000 sessions.
- A session list survives a folder that is busy for a moment, and a folder watch that stopped comes back by itself. A damaged names file is set aside instead of written over.
- Quit and restart wait up to five seconds for a message on its way and for the lists. A Harbor started meanwhile opens when the first has gone.
- Notes and tasks wait for each other when two programs save at once, instead of now and then refusing.
- Renaming a session no longer unlocks its helpers or drops its pins until the next refresh. A new title shows within seconds.

- Looking at, editing or taking back a scheduled message no longer triggers a send after a failed save. Harbor retries on its own clock, asks about uncertain delivery and keeps a separate copy of each scheduled picture.
- When several windows open together, Harbor gives the selected conversation priority. Switch windows to change which conversation loads next.
- A session’s artifacts stay available even when other sessions made 500 newer files. Pointing at a picture names the chip after its file.

- Reopening a long conversation reuses the last reading. Messages keep their spelling even when a character arrives in two pieces. Step summaries describe the work, with unfamiliar tool names in the tooltip.
- Artifacts start directly below the address field. Pointing at a table row names it by the first cell. Local pages can load nearby data, fonts and audio. Repeated errors share a count and moving within a page keeps the errors and pointer active.
- Artifact badges load together and catch up after a folder watch reconnects. Send later starts at the end of the message, keeps scheduled pictures and asks before sending if an attachment is missing.
- Preview a running site or local page beside its conversation. Follow links, go back and forward, reload, change width or zoom and put console errors in a draft. Saved pages and their loaded files reload in place.
- Press Ctrl+Shift+P to point at a page element or a spot in a picture. Drag to mark an area. Hold Shift to add more references to the same message.
- Drag the panel across the stage or fill and restore it. When space is tight, the selected conversation stays beside it until less than 320 pixels remain.
- Use Ctrl+K to reopen the windows just closed as a group. Rest on a session to read its full title. File changes identify non-text files.

- Press Ctrl+J to see what the selected session made, review changes and send line notes, browse files or check its plan and background work.
- F6 visits the next session that waits for an answer.
- Use the magnifying glass or Ctrl+K to find sessions, files, commands, settings and plans. Type task followed by a title to add it to My Day. Type jobs: for background work or bulk for window commands.
- Fold plan usage to give sessions more room. Rest the pointer on a session for a preview. New session shows the branch, uncommitted changes and room on the plan.
- Press F8 to keep only the selected window and its message box, hide everything, then show everything again. Harbor remembers the last mode. A separate preference leaves Harbor out of screen shares and screenshots.
- Ctrl+F finds text in loaded messages. A line marks the first new message when you return. Quote adds a reply to your draft.
- Schedule a message for a time or one minute after a plan reset. Edit it or take it back while it waits. Harbor asks before sending a message that came due while it was closed or asleep, or more than ten minutes ago.
- Read a proposed plan in the conversation and open the terminal to answer it. F1 lists shortcuts first.
- The side panel keeps the selected window in view. It opens pages with their local pictures and styles, reads PowerShell logs and shows long lists, text and changes in pages. Open file in a review goes to the selected text line.
- Thinking and steps fold into one line on desktop and phone. Long runs keep their totals and leave room for prompts and replies. Open the line to read the details. Scroll up to read earlier messages, jump back to the latest reply or copy a whole reply.
- Ask a running Claude session a separate question with Ctrl+semicolon. Edit or move waiting messages, take back eligible messages and expand a message from another session in place.

The next part, up to the new settings, is mostly Ryan Humphries's work (rhumphries09),
landed from his pull requests.

- Live sessions with no history yet show their real age in the rail instead of
  "just now", and a Claude session the daemon starts is linked to its transcript.
- Plan usage is asked for once at a time, backs off while a plan's reading is
  failing, and is asked less often while Harbor's window is hidden.
- A "needs you" that arrives right after a finish is no longer lost, and
  notifications arrive in order.
- Pressing Execute twice in the Orch view starts one orchestrator, and both Orch
  starts work on Windows.
- The update chip reads how each CLI was installed (npm, Homebrew, Claude's own
  installer) and updates it the same way. It runs nothing for an install it does
  not recognise and says how to update that one.
- Sleep works on macOS: an idle session is put to sleep and wakes on the next
  message. An optional cap on live sessions is in `docs/CONFIGURATION.md`.
- `setup/macos/install.sh` builds and installs Harbor.app on a Mac with one
  command.
- Transcript readers skip the copies of its API requests that Claude Code 2.1.300
  stores, and Files no longer lists paths that only its system prompt mentions.
- The Now card of the control center lists every session that waits for you,
  wherever it runs. Open it to see each question, answer the simple ones with one
  press, or go to the window. A Claude session in a terminal outside Harbor shows whether it
  works, is ready or waits for an answer.
- With many windows open, a window that waits for an answer keeps its state, model,
  plan and context in the header and shows its question; and the header of a working
  session no longer runs past its edge.
- "Send now" hurries a message that waits in Claude's queue (desktop).
- A machine-made session can be kept in the rail with "Show in rail" (desktop).
- An Edit row counts and previews the change Claude Code really applied.
- A resumed Claude session keeps the model and effort it was last running.
- Links in a conversation are links everywhere, in a color that can be read. Before,
  only lists drew them, in a dark blue; paragraphs, headings, tables and bold text
  showed the markdown.
- Saving a note, a task, a board, a setting or a pin no longer fails when another program
  is reading the file at that moment, and never undoes what that program saved.
- Copy resume command gives a Codex or Gemini session its own command. Cursor has none.
- Code such as `arr[0](x)` is no longer drawn as a link, and links in lists keep the
  brackets in their address.
- A Cursor chat whose folder name ends in punctuation is found again.
- The command bar's old model menu is gone. The model chip opens the settings.
- Setup no longer takes one folder in two spellings for two plans.

Phone:

- The phone server answers right after a restart, while it still reads the session list.
- After a launch the phone opens the chat that was started. An answer that did not land
  keeps the card and the words you typed.
- Gemini and Cursor windows have their own cards and commands, and the list shows a
  Gemini session's context.

Claude Code:

- A model change is confirmed on versions that draw key hints under the question.
- A question that waits because the prompt holds unsent text has a card that says so.
- A long prompt with lines out of view is still read as your draft, so nothing is typed
  behind it.
- The context meter stays right on versions that measure their own percentage against the
  auto-compact window.

Gemini:

- The context meter counts the latest request instead of the totals.

Codex:

- Messages reach a Codex window again: Codex 0.177.3 draws lines around its message
  box, and Harbor read them as text already waiting there. The first message sent
  from the phone to a new Codex session goes through too.
- A Codex window answers approvals and questions in the window, on the desktop and
  the phone, with the whole request shown. An answer only goes to the request it was
  made for, and one that Codex cut short has to be read in the terminal first.
- A Codex window shows its edits, its questions, the pictures you attached, how a
  task ended and why a command failed.
- A resumed Codex session keeps the permissions it ran with. It used to come back
  with full access. A new one can start with less than full access, live web search
  and extra folders. Apply on a closed Codex session reopens it with what changed;
  the folders it was given stay open to it.
- A Codex window offers Codex's own commands and skills. A second Codex plan's
  sessions are followed under its own home, and its idle panes can now sleep.
- Codex sessions in Files, archived Codex chats when searched for, and previews of
  Codex, Cursor and Gemini sessions.
- Agents that a Codex session starts are listed under it, and the Team chart and the
  Orch view say when one failed or was stopped, and why.
- Setup names the account of each Codex home and takes any number of them.
- Apply with new settings, or two starts at once, open the session once and with what was
  chosen. Settings that cannot be read start nothing.
- A failed Codex task no longer shows an older answer as its own.
- An open window follows a Codex chat that is archived or restored.
- Harbor reads the screens of Codex up to 0.180.0. For Claude Code, the dialogs were
  checked on 2.1.346, and the model question, the message queue, long prompts and
  questions over unsent text on 2.1.358.

New settings, all off until you turn them on (Preferences in the app menu):

- Desktop notifications when a session finishes or needs you, Gemini windows included,
  with a bell to mute a window.
- A task checklist and an "Edited N files" card for each turn.
- Start Claude, or new Codex sessions, in auto mode; resume a Claude session in the
  mode it was left in; always ask for prompt suggestions; the Reading theme; a usage
  debug log.
- In `config.json` only: `control` lets another program on this computer open Claude
  sessions here, and type into open ones (`docs/CONFIGURATION.md`).

Good to know after updating: the first look at Files and at the Team chart takes a
little longer once, because their indexes are read again.

## 0.2.0 (2026-11-27)

Gemini joins Claude Code, Codex and Cursor as Harbor's fourth provider.
Windows, macOS and Linux installers are attached to the GitHub release, built by
`.github/workflows/build.yml` from the `v0.2.0` tag.

- Gemini is Harbor's fourth provider, beside Claude Code, Codex and Cursor, through
  Google's Antigravity CLI (`agy`). New session has a Gemini tab with its own
  models and effort levels; a Gemini session opens in a conversation window with
  the Gemini mark on its model chip and its rail row, takes messages from the
  command bar, resumes, and sleeps and wakes like the others. Harbor reads
  Antigravity's own records for the conversation and a status line for whether it
  is idle, working or waiting for an approval. The first session in a profile
  that never ran Antigravity shows Google's two first-run pages (a colour
  scheme, then the terms and the data-sharing choice) as a card in the window;
  you make each choice, and Harbor never makes it for you. The setup wizard and
  the phone know Gemini too. Antigravity is installed and updated by hand;
  Harbor's update chip leaves it alone.
- The plans menu shows Gemini beside Claude, Codex and Cursor: the 5-hour and
  weekly windows of Antigravity's Gemini quota, read from the CLI itself with no
  model turn. Cursor's row now shows its two pools separately (Auto and Composer,
  and the named frontier models), so a spent frontier pool no longer hides behind
  a low blended figure.
- The Orch view's Team chart shows every running agent as a card: who launched
  whom, its model, effort and plan, and its sub-workers under the agent that
  started them.
- Rename a session from the pencil on its rail row or window header, or Rename
  in the row's right-click menu. The name is Harbor's own and shows on the rail,
  window headers, notifications and the phone; it is never typed into the
  session, and clearing it brings the automatic title back.
- The rail has one launch button: "+" and a plan letter starts the plan you
  picked last, and its arrow opens a picker listing every Claude plan with its
  5-hour and weekly usage, then the other providers.
- A note or task edited on the phone can no longer overwrite newer text. An edit
  carries the text it started from and merges with changes made meanwhile; an
  edit that cannot merge is kept as a "(conflicting copy)" beside the original.
- A Gemini window no longer refuses messages after Antigravity asks "How's the
  CLI experience so far?". That survey takes the place of the message box until
  it is answered, so every send failed with "Gemini is not showing its prompt
  box". Harbor now starts Gemini sessions with the survey switched off, and a
  send that finds one already open skips it first.
- A message sent to a Gemini window while Gemini is still working no longer
  ends in "could not confirm the message reached the session". Antigravity
  holds such a message and sends it when the current turn ends, together with
  anything else sent meanwhile, so Harbor now checks Antigravity's own record
  of what it took, and the status says the message is queued.
- A Gemini window no longer shows a made-up question while Gemini works. A
  numbered list in Gemini's reply was read as a question, so the window said
  "needs your answer" and offered the list items as answers, under the label
  "Claude is asking". Questions now come only from Gemini's own dialogs, and
  the card names the provider that is asking. This also holds while Gemini runs
  background agents or commands, which it lists under its message box; Harbor
  used to lose track of the box then, and messages sent to the window in that
  state could not find it either.
- A Gemini session started on an Orchestrator model keeps that name on its
  window. The orchestrator runs its own steps on other Gemini models, and the
  window showed whichever one ran last (an "Orchestrator (Neon)" session read
  "Gemini 4 Hydrogen"). Resuming such a session reopened it on that last model
  too; it now reopens on the Orchestrator.
- A Harbor built from this repository starts again: since the session-rename
  change it stopped at launch with "resolveConfigFile is not defined".
- Copy and paste keep their formatting. Pasting from Teams, Outlook, Word,
  Google Docs, a web page or another Harbor window brings real bullets,
  nesting, numbering, bold, italics, links, headings and quotes into the
  message box; plain text and spreadsheet tables paste exactly as before.
  Copying from a conversation window or the message box gives Teams, Outlook
  and Word clean formatting (bullets, bold, tables with borders, a blank line
  between paragraphs) instead of white-on-black text, and plain-text targets
  get real "- " bullets and tab-separated table rows.
- A message copied out of Teams no longer reports "could not confirm the
  message reached the session". Claude Code now removes invisible characters
  (zero-width spaces and similar) from what it receives, so Harbor removes
  them before sending, and a message holding a direction mark is no longer
  left unsent in Claude's box waiting for a second Enter.
- Conversation windows stay where you left them. A window at its latest
  message keeps following new replies through windows opening and closing,
  rearranging, full-stage toggles and minimizing; a window you scrolled up
  holds your place until you scroll back down or send it a message. A
  rearrange no longer sends untouched windows to the top of their chat.
- The mouse wheel scrolls the active conversation from anywhere on the stage,
  including the message box, and PageUp/PageDown scroll it a page while you
  type.
- Every prompt and reply shows the time it was written, in your own time
  zone; hover it for the full date.
- Harbor Mobile gets the same: each chat keeps your place (a fling, a new
  reply or the keyboard never moves it), each session remembers where you
  were, and every prompt and reply shows its time.

- Harbor has a new look on desktop and phone: a dark coastal night scene behind
  the windows (solid panes in the Schibsted Grotesk typeface on desktop, glass
  panels in Inter on the phone), plan usage shown as bars, and a roomier
  message box with its buttons on the right. Everything works the way it did,
  the glass is drawn without a live blur so it costs no more graphics power
  than before, and the whiteboard is now a dark canvas.
- Alt+Enter makes the selected session window fill the stage, and pressing it
  again puts the window back. F11 still takes the whole app full screen.
- A session that is waiting for its own background work (a long command, a
  Monitor, a background agent) is no longer put to sleep for being idle. Harbor
  used to end any session that sat at its prompt for an hour with little CPU,
  which killed the work it was waiting on. A launch with no completion notice
  now keeps the session up for as long as the work runs, up to 9 hours
  (`HARBOR_SESSIOND_DORMANT_BACKGROUND_MAX_MS`).
- The phone app lists Codex sessions from every Codex home, not only the default
  one. A session in a second or third Codex home used to appear on the phone as a
  nameless "Live session" while it ran and not at all once it stopped, with no
  conversation to open. The phone server needs a restart to pick this up.

## 0.1.0 (2026-10-12)

The first packaged release. Windows, macOS and Linux installers are attached to
the GitHub release, built by `.github/workflows/build.yml` from the `v0.1.0` tag.
They are not code-signed, so the OS warns before running them; the release page
says how to get past that. The Windows installer was unpacked and launched in an
isolated profile before release (it opened, started its own session daemon and
rendered every view, `app/scripts/drive-release-win.js`); the macOS and Linux
installers were built by CI and have not been launched on real hardware.

Changes since the notes below were written:

- Typing stays responsive with a large session history. The rail used to resend
  every session ever recorded about once a second; it now sends only what
  changed (about 5.9 MB a second down to about 1 KB in a measured case).
- Sessions that tools start on their own (codex reviews and exec runs, headless
  Claude workers, orchestration batches) live in the Orch view instead of the
  rail. A helper resumed into a live window still behaves like a normal session.
- The phone app reconnects at once when you come back to it, keeps the last
  session list on screen while it does, and its header shows the session's
  context use, whether it is working or waiting, and its model.
- On Windows each Harbor session's processes are held to 32 GB of committed
  memory apiece (a Job Object limit, configurable), so one runaway test cannot
  exhaust the machine.
- Orchestration shows what could start: a pending batch reads "ready, not
  started" or names what it waits on, batches are grouped Running, Error, Not
  started and Done with a colored dot, and the ETA schedules the dependency graph
  at the run's real width instead of assuming one batch at a time. The shipped
  `/orchestrate` commands plan runs for parallel execution.

From the earlier unreleased notes:

- A message whose Enter Claude swallowed is submitted instead of left in the
  composer (2026-09-23). A busy Claude CLI can read the typed text and the Enter
  in one read and take the Enter as text, which stranded the message and showed
  "could not confirm the message reached the session". Harbor now watches the
  composer after Enter and presses it again, at most twice, only while the box
  still ends with the message it just sent.
- A pasted message shows as the words that were pasted (2026-09-20). Claude Code
  2.1.27x wraps a large paste in `<pasted_content id="...">` tags in the transcript,
  and the conversation window was showing the tags.
- Typing in a note or a task no longer flashes the "Unsaved changes" banner on every
  key (2026-09-20). The banner now appears only when a save was refused or an edit
  has stayed unsaved for four seconds after the last change.
- Provider model menus refresh when installed CLI versions change (2026-09-20),
  including updates installed outside Harbor. Codex works without a configured
  profile and offers reasoning levels per model; Cursor discovers its model
  list from the CLI. Open configuration menus refetch after discovery.
- The CLI update chip reconciles installed versions from disk before its first
  response and on throttled state reads or window focus. External installs get
  honest history, and installing an already-present version is a no-op.
- The phone new-session sheet keeps long folder paths within its width
  (2026-09-20). An isolated 390px browser drive verifies discovered models,
  per-model effort submission, the empty-home fallback and Cursor picker reachability.
- Harbor no longer spends the display GPU on decoration. The background glow
  and every frosted-glass blur are gone from the desktop and phone clients, and
  nothing in either client animates in a loop: status is shown by colour and
  shape, and the terminal cursor does not blink. One looping animation makes
  Chromium redraw the whole window at the display's refresh rate for as long as
  it runs. Two diagnostics that woke the app at that rate for a test harness
  are off outside that harness. Measured on a 240 Hz laptop panel driven by an
  integrated GPU, Harbor focused: about 70% of that GPU with the glow, about
  10% with the glow gone and the animations throttled, and under 2% with
  nothing looping (0.0 to 0.2% idle, 0.1 to 1.7% with a session working).
- Claude question forms receive structured `AskUserQuestion` input through a
  hook, with the terminal answer card retained for sessions without it.
- The rich composer supports nested lists, links and quotes, file chips and
  image attachments. Voice dictation and live voice use an optional OpenAI key.
- Notes has groups and topics, and its shared document model now ships with the
  desktop and phone callers. Phone Notes still does not display groups.
- Board offers shapes, stickies, connectors, frames, templates and a CLI.
  Tasks includes Assign to Claude.
- The title bar offers commit/memory information and provider CLI update notices.
  Codex model and reasoning choices use the launch home's cache.
- Session infrastructure includes daemon supervision and keeper-preserving
  handover, Windows Job Objects, dormancy and local crash capture.
- Screenshot tooling uses hidden windows on Windows and retains the Linux Xvfb
  path. The public visual set uses one synthetic corpus.
- Windows development, mobile test and setup-drive wrappers no longer depend
  on directly spawning a command shim or a missing Xvfb executable.
- Setup, configuration and packaging instructions now distinguish current
  behavior from the retired backend. The Node floor is 22.12.0.
- Both bundled font families include their upstream OFL notices. The Claude
  SVG's exact provenance remains unresolved.

Known limits and deferred fixes are in [the backlog](docs/BACKLOG.md).
