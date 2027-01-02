# Harbor

[![CI](https://github.com/tpgiv1995/harbor/actions/workflows/ci.yml/badge.svg)](https://github.com/tpgiv1995/harbor/actions/workflows/ci.yml)

![Harbor: Claude Code, Codex, Cursor and Gemini on one stage, with question forms, a rich composer, Tasks, Notes, whiteboards, file previews and a self-hosted phone client](docs/hero.png)

Harbor runs and monitors **Claude Code**, **OpenAI Codex**, **Cursor**, and
**Gemini** (Google's Antigravity CLI) sessions side by side. Open a session
from the project rail to read its live transcript in a conversation window.
The stage holds up to sixteen windows; one command bar drives the selected
session. Each window also has a `>_` toggle for its real terminal.

Harbor can read sessions started outside the app. It can adopt an outside
Claude session. Close a Gemini conversation in its original terminal before
resuming it in Harbor. If Gemini still has it open, Harbor keeps your draft.

## What it does

- **Questions answered in the session.** With Harbor's Claude hook installed,
  `AskUserQuestion` becomes a form with options, multiple selections, notes,
  free text and one Submit. Sessions without the hook use the terminal answer
  card for supported prompts and a fallback panel for unclassified blockers.
  Gemini's permission requests stand on a card too. Its questions use the same
  form once their hook is on. From the source folder, run
  `node app/scripts/install-ask-hook.js --gemini` once. For a second account, add
  the folder that holds its `.gemini`; `--remove` takes it out again. The
  installers do not carry that script yet.
- **A rich composer.** Write lists, nested lists, links and quotes; Harbor
  sends markdown. Drop files as chips, paste images, and preview attachments.
  Dictation and live voice are optional and use your own OpenAI key.
- **Tasks, Notes and Board.** Organize tasks and subtasks, hand a task to a new
  session with **Assign task**, keep notes in groups with topics, or draw
  a whiteboard. The `harbor-tasks`, `harbor-notes` and `harbor-board` CLIs let
  agents work with the same documents when you ask.
- **Provider and account controls.** Choose a provider, account, model, and
  reasoning effort at launch. On desktop and phone, Codex and Gemini offer
  permission modes and extra folders. Reopen a closed conversation with a
  different model, effort, or mode. Gemini also lets you change its folders.
  Live controls include permission mode, plugins, and slash commands where supported. Claude model discovery supplements
  bundled defaults; Codex models and reasoning levels come from the configured
  CLI home's model cache, with fallback choices when it is unavailable.
- **Files rendered inside Harbor.** Preview HTML, images, PDFs and video, with
  search, filters, sorting, and project grouping. Files finds outputs in
  Claude Code, Codex, and Gemini sessions. Cursor files are not indexed.
- **A phone client you host yourself.** Read and send to provider sessions,
  manage Tasks and edit Notes over loopback or your own tailnet. Phone Notes
  does not yet show desktop groups.

The rail supports search, date and project filters, sorting and folding. It
combines several Claude accounts and shows their usage/reset times. The title
bar shows how busy the processor is and how full RAM and commit are, and says when a newer version of
Harbor or of a provider CLI is out. For that it asks GitHub and the CLIs' own
registries a few times a day; `HARBOR_NO_UPDATE_CHECK=1` turns it off.
Session workflow strips open phase inspectors when run records exist. On
Windows, the taskbar badge draws attention to open sessions needing a response
or with an unseen completion.

![Four synthetic conversations on the current Harbor stage, across Claude Code, Codex, Cursor and Gemini](docs/screenshot.png)

<sub><b>One stage, four providers.</b> Four conversation windows share the current six-view rail. The selected window receives the command bar's draft. The orchestration chip describes the fixture project's queue; it is separate from a session's workflow strip.</sub>

<table>
<tr>
<td width="50%"><a href="docs/screenshots/grid.png"><img src="docs/screenshots/grid.png" alt="Six synthetic conversations in Harbor's adaptive grid"></a><br><sub><b>The adaptive grid.</b> One window fills the stage, two split it, and more use equal cells. Drag headers to reorder, or focus one window within the stage.</sub></td>
<td width="50%"><a href="docs/screenshots/questions.png"><img src="docs/screenshots/questions.png" alt="A hook-delivered Claude question form with single-choice and multiple-choice answers"></a><br><sub><b>Answer in place.</b> The hook supplies the question data. Choose answers, add a note or reply in your own words, then submit the batch.</sub></td>
</tr>
<tr>
<td width="50%"><a href="docs/screenshots/composer.png"><img src="docs/screenshots/composer.png" alt="The rich composer with a nested list, quotation and link"></a><br><sub><b>Compose a useful brief.</b> Lists, quotes and links remain readable while you write and serialize to markdown when sent.</sub></td>
<td width="50%"><a href="docs/screenshots/session-config.png"><img src="docs/screenshots/session-config.png" alt="Launch configuration for provider, account, model and reasoning effort"></a><br><sub><b>Starting a session.</b> Pick the provider, account, model and effort. Available options depend on the configured CLI and account; the live configuration form adds session-specific controls.</sub></td>
</tr>
<tr>
<td width="50%"><a href="docs/screenshots/tasks.png"><img src="docs/screenshots/tasks.png" alt="Tasks with due dates, a starred task and subtasks"></a><br><sub><b>Tasks.</b> Keep lists, due dates, and subtasks. Assign task opens a session with your chosen provider, plan, and model.</sub></td>
<td width="50%"><a href="docs/screenshots/notes.png"><img src="docs/screenshots/notes.png" alt="Notes organized into groups and topics with a formatted release checklist"></a><br><sub><b>Notes.</b> Groups, topics, pins and search organize the scratchpad. Copy the finished note as formatted text or markdown.</sub></td>
</tr>
<tr>
<td width="50%"><a href="docs/screenshots/whiteboard.png"><img src="docs/screenshots/whiteboard.png" alt="An Excalidraw release-workflow board with a flowchart and checklist stickies"></a><br><sub><b>Board.</b> Shapes, stickies, connectors, frames and templates on an Excalidraw canvas. This synthetic scene was written through Harbor's board store and CLI.</sub></td>
<td width="50%"><a href="docs/screenshots/files.png"><img src="docs/screenshots/files.png" alt="Files discovered from synthetic Claude transcripts, with previews and filters"></a><br><sub><b>Files.</b> Preview outputs from recent Claude Code, Codex, and Gemini sessions inside Harbor.</sub></td>
</tr>
<tr>
<td width="50%"><a href="docs/screenshots/orch.png"><img src="docs/screenshots/orch.png" alt="The Orch view's Team chart: each running agent as a card, with who launched whom, its model, effort and plan, and its sub-workers under the agent that started them"></a><br><sub><b>The Team chart.</b> Every running agent is a card showing who launched whom, its model, effort and plan, with sub-workers under the agent that started them; a run's batch list opens from its card. Kickoff needs a companion delegation CLI that this repository does not ship; the wizard disables the view when it finds none.</sub></td>
<td width="50%"><a href="docs/screenshots/mobile.png"><img src="docs/screenshots/mobile.png" alt="The current phone client showing a Codex conversation and session switcher"></a><br><sub><b>The phone client.</b> An installable web app served beside your sessions, with Chat, Tasks and Notes. The two screens use the same synthetic corpus as the desktop.</sub></td>
</tr>
</table>

All published screenshots use the synthetic demo corpus. Capture instructions
and hidden-window rules are in [the visual guide](docs/VISUALS.md).

## Requirements

- **Node.js 22.12.0 or newer.** Earlier Node 22 releases do not meet the Vite
  build requirement. Development and CI currently use Node 24.
- **An installed, signed-in coding-agent CLI.** Configure the providers you use
  in setup. The standard path uses Claude Code; Codex, Cursor and Gemini are optional.
- Harbor's own session daemon, `sessiond`, ships in this repository. It needs
  no separate backend installation.

| Platform | Status |
| --- | --- |
| Windows | Primary development platform. CI runs the unit gate on `windows-latest` for every push; the badge at the top of this page is its current state. |
| Linux | Original development platform. The old desktop E2E harness remains Linux-specific and is not a current release gate. |
| macOS | Not validated on a Mac. [The macOS guide](setup/macos/README.md) is a validation checklist, not a support claim. |

Electron 37 remains a deferred upgrade outside the currently supported majors.
See [the backlog](docs/BACKLOG.md) for limits and follow-up work.

## Install

### Download a build

Installers for Windows (`.exe`), macOS (`.dmg`) and Linux (`.AppImage`, `.deb`)
are on [the releases page](https://github.com/tpgiv1995/harbor/releases). Each
`v*` tag builds them and attaches them to a draft release, which a maintainer
publishes once the files are checked. Manual workflow dispatch builds the same
files as run artifacts without publishing anything.

The installers are unsigned. Windows SmartScreen and macOS Gatekeeper may warn.
Review the source and release provenance before deciding to run an unsigned
build. [Packaging notes](docs/PACKAGING.md) describe the targets and limits.

### Build from source

PowerShell, replacing `C:\src\harbor` with your checkout:

```powershell
Set-Location 'C:\src\harbor\app'
npm ci
npm run build
npm start
```

Bash alternative:

```bash
cd /path/to/harbor/app
npm ci
npm run build
npm start
```

The install hook also installs the daemon's own dependencies. On Windows the
desktop launches the daemon with Electron in Node mode; on POSIX it uses system
Node. Those dependencies live in the daemon package in both cases.

`npm start` loads the built renderer. `npm run dev` starts Vite and Electron
for development without a prior renderer build. The app is single-instance;
a second normal launch activates the existing instance. See the
[platform setup guides](setup/README.md).

## The six views

- **Agents:** the conversation stage, terminal toggles, answer forms and composer.
- **Tasks:** lists, subtasks, due dates, and assignment to a new session.
- **Notes:** a formatted scratchpad with groups, topics, pins and copy controls.
- **Board:** saved whiteboards with drawing tools, templates and board management.
- **Orch:** the Team chart of running agents and project queue kickoff controls, shown only when enabled. It
  requires an external companion; see [Commands](docs/COMMANDS.md).
- **Files:** previews of outputs from Claude Code, Codex, and Gemini sessions.

The chosen view persists across restarts. Agents can use the Tasks, Notes and
Board CLIs on request; those CLIs read and write the same stores as the app.

## Screen control

On Windows 11, choose **+**, then **Use screen**, in a live chat to give its agent one task in an open window. Work in the background, watch the steps, or press **F9** to speak a task. Stop with **Esc**. See [Screen control setup](setup/screen/README.md) for the optional tools and limits.

## The phone client

Build with `npm run build:web` and start its headless server with
`npm run start:server`, from the same checkout's `app` directory. The server
must run on the machine that owns the sessions and code. Add the page to the
phone's home screen; there is no app-store download.

The client is intended for loopback or your own tailnet and uses a bearer token.
Follow [mobile setup](setup/mobile.md) and read the existing
[mobile access documentation](docs/SECURITY-MOBILE.md) before exposing it.
Phone Notes edits the shared document but does not yet present desktop groups.

## Configuration and setup

The seven-step wizard covers the platform, Claude accounts, other providers,
commands, optional shared config, optional orchestration and launch defaults.
It combines detected installations with editable settings and conventional
defaults. Finish writes the config and requests an app restart.

On Windows the normal config is `%USERPROFILE%\.harbor\config.json`, separate
from Electron's `%APPDATA%` user-data directory. Linux uses
`~/.config/harbor/config.json`; macOS uses
`~/Library/Application Support/harbor/config.json`. `HARBOR_CONFIG_FILE` can
override it. The app menu's setup item reopens the wizard without deleting data.

[Configuration](docs/CONFIGURATION.md) lists the stores, overrides, provider
binary precedence, voice key path and signed-in CLI session titling.

## Architecture

Electron main owns processes and providers, preload exposes the `window.harbor`
bridge, and React renders the rail, stage and views. Shared modules carry the
document and transcript logic used across desktop, server and tests.

Conversations come from provider transcripts. Terminal I/O and sends go through
the sole supported backend, `sessiond`. Its keeper processes own session PTYs
separately from the GUI, so an ordinary GUI restart does not end the sessions.
`bin/harbor-sessiond` supplies lifecycle commands, including status, handover
and recovery. [The handbook](docs/HANDBOOK.md) explains the subsystem contracts.

## Testing

PowerShell, from an isolated checkout:

```powershell
Set-Location 'C:\src\harbor\app'
npm run build
npm test -- --exclude daemon --exclude bin
```

This matches the unit families selected by CI. It is not an Electron UI,
installer or real-provider conversation test. `npm test` also includes the
separate daemon and CLI integration families, which need their own prerequisites.

The mobile wrapper uses headless Chromium on Windows. The wizard wrapper has a
hidden Windows lane. The old `test:e2e` and `test:e2e:sessiond` commands retain
Linux display tooling and are not a Windows gate. Existing `drive-*-win` scripts
have different isolation assumptions; inspect each before running one on a live
workstation. [Contributing](CONTRIBUTING.md) gives the safe workflow.

## Troubleshooting

Start with [AGENTS.md](AGENTS.md), the installation and configuration reference.

For a read-only daemon status check in PowerShell:

```powershell
Set-Location 'C:\src\harbor'
$env:ELECTRON_RUN_AS_NODE = '1'
& '.\app\node_modules\electron\dist\electron.exe' '.\bin\harbor-sessiond' status
Remove-Item Env:ELECTRON_RUN_AS_NODE
```

Bash alternative, using system Node:

```bash
cd /path/to/harbor
node bin/harbor-sessiond status
```

For a blank window, a diagnostic launch with software graphics can help:

```powershell
Set-Location 'C:\src\harbor\app'
npm start -- --disable-gpu
```

Reopen setup from the app menu. Do not delete `config.json` to force setup:
existing install markers can trigger migration and skip it. The configuration
guide includes a backup-and-reset procedure if the menu cannot be reached.

Harbor reads provider transcripts for display. Explicit rail deletion moves
selected transcripts to trash, and optional shared-config setup can replace
selected directories with backed-up links. Those are user-requested mutations,
so the transcript stores are not described as universally read-only.

## Contributing and licensing

See [Contributing](CONTRIBUTING.md), [release notes](CHANGELOG.md),
[the backlog](docs/BACKLOG.md) and [reporting a security concern](SECURITY.md).
AI tools helped write this project; maintainers are responsible for reviewing
and verifying contributions.

Harbor's code is MIT licensed. See [LICENSE](LICENSE), [NOTICE](NOTICE) and
[third-party material](docs/THIRD-PARTY.md). The Claude SVG's exact provenance
remains unresolved and is recorded there.
