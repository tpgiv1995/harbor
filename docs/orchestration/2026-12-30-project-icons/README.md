# Project icons in one look, and scratch folders out of the session list (2026-12-30)

Asked for: use the look of an existing logo family for every new project icon, use those logos for the projects that
have one, and keep throwaway folders out of the session list.

## What was wrong

- The image model got the folder's name and nothing else. It drew what the name sounds like, in whatever style it liked that day.
- 63 of the 104 icons paid for since August belonged to scratch folders or to folders only programs had worked in.
- 73 of the 204 projects in the list were scratch folders of Cursor workers.

## What it is now

- `app/src/main/providers/icon-mark.js` is the look: tile, light, colors, tracer. The image model draws a flat mark and nothing more.
- `app/src/main/providers/icon-gen.js` picks who gets an icon and what it shows, after reading the project's own documents.
- `bin/harbor-icon` is the same maker on the command line.
- `isScratchProject` and `isOrchestrationCwd` in `app/src/shared/sidebar-model.*` know scratch folders and run folders.
- `app/src/main/providers/provider-history.js` reads a Cursor project's real folder, and marks one that is deleted.
- `forSmallSizes` (`icon-mark.js`) makes the drawing larger for the list; the tile there stays 22 px (24 and 28 were too big).

## The icons that were there already

- Every project in the list was matched against the apps by what its sessions did (names, first requests, the folder's own
  notes). Matching by folder name alone had missed apps that began in a request's folder and had one folder on the wrong app.
- The rest were drawn new, 82 of them, each from what the project does. Products with a mark of their own keep it on the same tile.
- The old pictures are kept in the icon folder's `replaced` folder.

The rules are in `docs/claude/views.md` ("Project icons are USER data", "A scratch folder is not a project").

## How it was checked

- The tracer ran over the 97 drawings the official logos were made from. Against the official files the median is 0.34% of
  pixels that differ clearly; the one at 9.7% uses a second color, which this prompt never asks for.
- The new rules were replayed over the 104 old icons and over the live catalog of 53,000 sessions: no project with a Claude or
  Codex session of a person left the list.
- Sixty vector icons cost under half a millisecond of drawing for each scroll step.
- Pictures and scripts: `private/` (not in git).
