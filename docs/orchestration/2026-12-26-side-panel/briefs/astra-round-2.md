# Round 2: the rest of the sweep, and what the lead found

Your first round is in this worktree. Read `SWEEP.md` in the run folder: the owner took the limit of four away and asked for a sweep of everything. Compare it with what you built and with your own `IDEAS.md`.

1. **Build every row of its "Build" table that is not there yet**, in that order. The rules of the first brief hold: today's look, nothing new at rest, words and decisions in `.cjs` models with tests, no timers that poll. Where your own idea for a row is better, take yours and say so.
2. If you see something with more daily worth than a row in the table, build it and say why. If a row is worth less than it costs, leave it out and say why.
3. **Send later** is the only one with a clock. It uses one timer set for the next due message, in the main process, re-set at start and after the machine wakes. A message whose time passed while Harbor was closed is not sent by itself: it asks.
4. **Review of a plan** changes what a key press answers in a live session. Use the recorded screens in `app\test\fixtures`; when there is none for a case, do not guess.

The lead's findings from the real screen, if there are any, stand below this line. Do those first.

---

## A. Findings from the first round (all seen in the real screen or in the code; do these first)

1. **A page put in the panel from outside the session's folder loses its styles and pictures** (most finished pages live outside it). Its own folder is the root for its assets, by the same real-path test.
2. **Pages without a background of their own are black on black.** A page frame has a white ground, as in a browser.
3. **A log written by PowerShell is called binary.** Read a byte order mark: UTF-16 LE and BE, and UTF-8 with a mark. Binary is what still holds zero bytes after that.
4. **Ctrl+J is a new line in Claude's and Codex's own prompt.** When the raw terminal has the focus, that key belongs to it. Check every key you added (Ctrl+J, Ctrl+;, F6) against the terminal, the message box, the notes editor and the board.
5. **A long answer can freeze the window.** A search for one letter in a folder of 30,000 files draws a button for every hit, a text of 1 MB draws a row for every line, and a large diff every line at once. Draw the first 200 hits and say how many more there are; let the browser skip what is out of view (`content-visibility`) or draw in pages. Give each a test on the model.
6. **With more than four windows the panel can lie over the very window it speaks of.** When the selected window is under it, the grid moves left by what is needed so that window stands beside the panel, without movement effects, and goes back when the panel closes. No window changes its size.
7. **In a small app window (956 x 574) four windows shrink to about 110 px each.** The panel takes room from the grid only while every window keeps at least 300 px; otherwise it lies over it, by rule 6.
8. **The focus leaves the message box when the panel opens**, so the next words typed go nowhere. It stays in the message box; only Ask takes it (its field), and a tab takes it when it is pressed or used.
9. **A single command without a description reads only "Ran".** It says "Ran a command". Look for the other verbs that can stand alone.
10. **The artifact rows look rough:** the words "text" and "html" in a box, and a picture of tiny text. Use the app's own file icons by type, and a preview only for pictures and for pages that have a thumbnail. The time reads as elsewhere in the app ("4m", "1:36 AM", "Dec 24"), never with seconds and the year.
11. **Tree:** `.git` does not belong in it. The carets are characters that sit too low; use the caret the step rows have, and line folders and files up.
12. **A picture in a diff reads "+0 -0"**; it says "Picture", "New picture" or nothing.
13. **"Image no longer loaded. Reopen this window to see it."** stands in a dashed box after nearly every step of a session that looks at pictures. A picture a session read to itself belongs into its step line; one that is no longer in memory is a quiet "Show picture" that reads it again from the transcript.
14. **In a small window the tray shows one cut letter of the title.** Without room for at least a few words it shows only the count.

## B. The table in `SWEEP.md`

"Back to the latest message" and "Copy" are there from round one; add "Quote" beside Copy (it goes into the message box as a quotation). Build the rest of the table in its order, with "Nothing private in a shared screen" straight after the plan usage.

## C. When you are done

Rewrite `RESULT.md` for both rounds, short: for each part what it does, where, and what only the real screen can prove. Same tests rule: only what you touched. No build, no browser, no commit.
