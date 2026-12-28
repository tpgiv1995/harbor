# Round 3: thinking, done properly

## First: thinking, done properly (asked for by the owner a second time)

The complaint was two things: thinking floods the windows, and messages are cut off because of it. Round one folds the thinking on the desktop, which is right. It does not solve the second part, and the phone has neither.

**Measured on four real sessions**, as a window that stayed open holds them (`node C:\dev\.orch\harbor\scratch\look\thinking.cjs <transcript.jsonl> 40`, prints counts only):

| Session | Written: prompts, replies, thoughts, steps | Held today | Held after round one |
|---|---|---|---|
| 1 | 6, 180, 236, 415 | 2 prompts, 92 replies | 3 prompts, 107 replies |
| 2 | 11, 94, 138, 285 | 9, 56 | 9, 67 |
| 3 | 8, 73, 61, 165 | 8, 64 | 8, 73 |
| 4 | 51, 162, 86, 568 | 28, 75 | 28, 81 |

Thoughts no longer push messages out, but steps still do: they share the 240 rows with prompts and replies.

What is right:

1. **Prompts and replies have an allowance of their own (240). Neither a thought nor a step ever takes one of their places.** Steps have theirs and thoughts have theirs. In the table above every prompt and every reply is then held. Keep the rule that the newest rows are never the ones dropped, and what it protects against (the comment in `push`).
2. **A run of steps that lost its older rows still tells the truth**: its line keeps the right totals ("Ran 14 commands, edited 3 files"), and opening it reads what is missing from the transcript.
3. **A window that stayed open and one that was just opened show the same messages.** Today they differ: a fresh one reads old prompts and replies from the file, an open one has dropped them.
4. **A run that holds only thinking is quieter than one with work in it.** Now "I'm waiting on the helper before committing." stands in the same box and the same white as a step, straight above a reply that says the same. No box, muted colour, one line, opens on a press. Where a run has steps, the steps name the line, never the thought. While the session works, one line shows the newest thought and is replaced in place; it never grows the window.
5. **The phone does the same.** `web\src\conversation\Conversation.jsx` draws every thought in full (`conv-progress`), one after another. It gets the same folding from the same model (share `step-rows.cjs`, no second copy), and its window of messages counts messages only. Send the phone no thought text it does not show: a folded run needs its first line; the rest is read when it is opened. Prove with a test that the first payload does not grow with the number of thoughts.
6. **Every provider**: Codex reasoning summaries, Gemini thoughts and Cursor go the same way. Say in `RESULT.md` which of them write thinking at all and what a window shows for each.
7. **Thinking never counts as something said**: not in the last reply, a notification, the tray, the look at a session, the title maker, Copy, or a message to another session. A test for each place that takes "the last reply".
8. **Cost:** a folded run draws no hidden rows, and an update for a new thought changes one line. `docs\claude\performance.md` rules.

**Tests that must fail before and pass after:** a made-up session in the proportions of row 1 (6 prompts, 180 replies, 236 thoughts, 415 steps, in a real order) replayed line by line holds all 6 prompts and all 180 replies; the same session opened fresh shows the same messages; the phone's payload.

## Then

Rewrite the thinking part of `RESULT.md`, with the table above and the new counts. The lead looks at round two in the real screen while you work; those findings come in a separate round. Same rules: only the tests you touched, no build, no browser, no Electron, no server, no commit.
