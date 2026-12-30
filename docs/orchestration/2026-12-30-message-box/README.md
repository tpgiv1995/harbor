# The message box, redrawn from what others do (2026-12-30)

**Turned down and undone the same night, on the real screen.** What is described under "What was built" is not in Harbor. What is: the text with plus, format and Send on one line, and a thin line under the box with the chat at the left and the model at the right, as Claude has it. The readings of other apps below still hold. What the first drawing got wrong: it kept two rows beside the text, and it was judged on crops with test data instead of the whole window with the format strip open and a note showing.

**Question.** How do the good chat and agent apps lay out and style the box people type in, and what does Harbor's need to change to look finished, with the text standing still and two short rows of controls at its right?

**Read.** Live: claude.ai, chatgpt.com. Code at one commit each: T3 Code, OpenCode, Muster, Vercel AI Elements, assistant-ui, LibreChat, Bike4Mind, genoffice, Cloudscape, Lobe UI (Agentloft opened, its box is drawn in Rust and gave no sizes). Two studies of December 2026, three issue threads, one Reddit thread, Vercel's design guidelines. Our own chapter 15 of the toolkit, section 9. The sentence behind each rule is in `SOURCES.jsonl`.

## What they share, and what ours did instead

| Rule | They | Harbor until today |
|---|---|---|
| One surface: a control has no box of its own at rest, a faint fill when pointed at | Claude, ChatGPT, T3 Code, OpenCode, AI Elements | seven boxes: purple chip with an edge, grey effort pill, outlined plan letter, blue format square, red stop square |
| One height | 28 px at Claude, OpenCode and Muster | 16, 22 and 28 |
| One filled thing: Send, round, white when there is something to send | ChatGPT, Muster; T3 Code round in its own color | a blue square, and a red one most of the day |
| Model bright, effort dimmer, both plain text | Claude, ChatGPT, Codex, Muster | nested pills in the model's color |
| Edges line up | plus at one end, Send at the other | nothing stood under anything |
| Focus is quiet, because the box nearly always has it | Genspark's note says why | a blue line with a glow |

## What was built

Two rows of 24 and 28 px, one block. **The session's icon stands over plus, the plan's letter over Send.** The upper row says who gets the message and on what model; the lower one has plus, format, the room for a passing note, and Send. The box's corner is 19 px: Send's 14 and the 5 px it stands in, so both curves run side by side. Format open is a grey fill, and its strip has no line under it, so it opens without the box growing.

## Not for us

- **The controls in a full row under the text** (all of them do this): it costs a line of conversation in every layout. Beside the text the box stays at 64 px.
- **The model behind plus:** ChatGPT did it in July and people could not find it.
- **Stop in red:** sessions work most of the day, so it was a warning light that never went out. It turns red when pointed at.

## Checked

`scripts/drive-look-win.js --scenes steady,windows,states`: in 17 states, with the strip open and closed, short and long text, at 1707x1019 and 956x574, neither the box nor a word moved, no two controls touched, and nothing stood off its line.
