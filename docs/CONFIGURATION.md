# Configuration

Harbor keeps one JSON file. The setup wizard writes it, and hand-editing it is
supported: everything below is a real key with a real consumer, and Harbor
validates the file on load rather than trusting it.

## Where it lives

| Platform | Path |
| --- | --- |
| Linux | `~/.config/harbor/config.json` (or `$XDG_CONFIG_HOME/harbor/config.json`) |
| Windows | `%USERPROFILE%\.harbor\config.json` (deliberately outside `%APPDATA%`, which MSIX-containerised launchers virtualize per-launcher, so a file there is not one file for every reader) |
| macOS | `~/Library/Application Support/harbor/config.json` |

`HARBOR_CONFIG_FILE` overrides the path entirely. The desktop app and the
command line tools in `bin/` resolve it through the same rule, on purpose: two
copies of that logic would eventually disagree, and the failure mode is a CLI
confidently editing a different file from the one the app is showing.

If the file cannot be parsed, Harbor does **not** overwrite it. It copies the
unreadable file aside as `config.json.corrupt-<timestamp>`, falls back to
derived defaults in memory, and logs where the copy went.

## Top-level shape

```jsonc
{
  "version": 1,
  "setup":     { "completed": true, "completedAt": "...", "appVersion": "..." },
  "platform":  { "os": "linux", "shell": "..." },
  "profiles":  [ /* see below, at least one */ ],
  "providers": { "claude": {...}, "codex": {...}, "cursor": {...}, "gemini": {...} },
  "paths":     { /* all optional, all derived when null */ },
  "workflows": [ /* quick commands, ships empty */ ],
  "orchestration": { "enabled": false, "launcher": "...", "researchCommand": "...", "executionCommand": "...", "stateDir": null },
  "newSessionDefaults": { "provider": "claude", "model": "opus", "effort": "xhigh" },
  "sessiond": { "dormantAfterMinutes": 60, "maxLiveSessions": 0 },
  "preferences": { "claudeAutoMode": false, "claudeTerminalInput": false, "codexAutoMode": false, "geminiAutoMode": false, "resumeKeepsMode": false, "turnCards": false, "promptSuggestions": false, "notifications": false, "hideContents": "off", "contentProtection": false, "theme": "default", "usageDebugLog": false, "firstCommand": "" }
}
```

## `profiles`: your plans and accounts

A profile is one account. For Claude that means one **config home**: a directory
holding that account's `.claude.json`, conventionally `~/.claude` plus any
`~/.claude-<suffix>`. Harbor discovers these by scanning; it ships no account
list of anybody's.

```jsonc
{
  "id": "personal",              // config key and rail selector: [a-z0-9][a-z0-9-]*
  "label": "Personal",           // display only
  "letter": "P",                 // rail badge, must be unique across profiles
  "color": "#6fa8d8",            // rail badge colour, #rrggbb
  "provider": "claude",          // claude | codex | cursor | gemini
  "configHome": "/home/you/.claude",
  "email": null,                 // read back from the account, display only
  "isDefault": false             // exactly one profile should be true
}
```

The `id` is derived from the directory name (`.claude` becomes `personal`,
`.claude-work` becomes `work`), but it is yours to rename in the wizard and
nothing about the rest of Harbor depends on a particular value. Renaming a
profile does not move any files; it only changes what Harbor calls that account.

An account travels to the launcher as its **config home**, which becomes
`CLAUDE_CONFIG_DIR` on the child process. There are no per-account command line
flags.

## `providers`

```jsonc
"providers": {
  "claude": { "enabled": true, "bin": "claude" },
  "codex":  { "enabled": true, "bin": "codex" },
  "cursor": { "enabled": true, "bin": "cursor-agent" },
  "gemini": { "enabled": false, "bin": null }
}
```

`bin` may be a bare name resolved on `PATH` or an absolute path. Precedence at
launch is `HARBOR_CLAUDE_BIN` / `HARBOR_CODEX_BIN` / `HARBOR_CURSOR_BIN` /
`HARBOR_AGY_BIN`, then this value, then the conventional name (Gemini resolves
its own, below). Setting `enabled: false` removes that
provider from every menu.

### `gemini`: Google's Antigravity CLI (`agy`)

Gemini is the one provider that ships **off**: Harbor turns it on only when it
finds the CLI and the config has not already said either way, so a machine
without `agy` never shows a Gemini tab. Its `bin` is `null` until resolved. The
lookup starts with `HARBOR_AGY_BIN` or `HARBOR_GEMINI_BIN`, then the
`bin` in `~/.harbor/gemini.json`, a path in `providers.gemini.bin`, and the installer's own default location
(`%LOCALAPPDATA%\agy\bin\agy.exe` on Windows, `~/.local/bin/agy` elsewhere). The
setup wizard's Gemini card shows what it found and lets you point at another
copy.

- **Sign-in.** `agy` signs in through Google in its own flow. Harbor never
  handles that credential and no key or token appears in the config.
- **First run.** The first time `agy` runs on a machine it shows Google's own
  colour-scheme and terms screens. Answer them on the setup card in the
  session or use the terminal button.
- **Where its state lives.** By default, the CLI uses the Google sign-in under
  your own profile. Set a Gemini profile's `configHome` to a different folder
  to use a separate sign-in and conversation history there.
- **Reopening a conversation.** Harbor checks whether the conversation is
  open elsewhere before resuming it. The copied command runs `bin/ai --here`
  from the project folder with Node. Use PowerShell on Windows. It reads
  the saved mode and folders when you run it. Auto, Ask, and Accept edits
  support extra folders. Full access and Plan drop those grants.
- **Archive.** Hiding the rail row leaves the original conversation in Gemini.
- **Models and effort.** The model list is `agy`'s own, read from `agy models`
  and kept as a cache beside the others: each model family appears once, with
  the effort levels that family has. A launch passes the family and the effort
  together; `default` omits the model and lets `agy` choose.
- **Updates.** Harbor lists Gemini updates. Choosing Install puts the new
  version in a separate folder. Existing windows keep their version.
  Harbor sets `AGY_CLI_DISABLE_AUTO_UPDATE` on every launch.

## `paths`

Every entry may be `null`, in which case Harbor derives it. Set one only to move
something.

| Key | Default | What it is |
| --- | --- | --- |
| `projectsDir` | `~/.claude/projects` | Where Claude Code writes transcripts. Explicit rail deletion moves selected transcripts to trash; optional shared-config setup can replace a backed-up directory with a link. |
| `cacheDir` | `~/.cache/harbor` | Session index, titles, model catalog, artifact thumbnails. Safe to delete. |
| `delegateStateDir` | `~/.local/state/claude-delegate` | Where a delegation queue CLI keeps its queues. Only used by the Orch view. |
| `binDir` | `~/.local/bin` | Where Harbor looks for user-installed helpers. |
| `projectIconsDir` | `<userData>/project-icons` | Drop an image named after a project label to replace its coloured dot. |
| `tasksFile` | `<userData>/tasks.json` | The Tasks view's document, also driven by `bin/harbor-tasks`. |

| `notesFile` | `<userData>/notes.json` | Notes, shared with `bin/harbor-notes`. |
| `boardsDir` | `<userData>/boards` | Whiteboards, shared with `bin/harbor-board`. |

## Shared commands

To offer the same commands in several agents, put a file named
`shared-commands.json` beside `config.json`. For example, if your Claude
home has a command named `brief.md`, the list can contain this entry.

```json
{
  "version": 1,
  "commands": [
    { "name": "brief", "description": "Read the project notes" }
  ]
}
```

Give your other agents a standing instruction to look up the name in this
list when you explicitly ask them to use a command, read the corresponding
Markdown file in your Claude commands folder, and follow it with the rest of
the message as its arguments. The agents need read access to that folder.
Keep commands that require a particular CLI out of the list.

Open a session and choose **Commands** by the message box. The picker puts
`/brief` at the start of the draft for Claude and `Use /brief` for Codex,
Gemini, or Cursor. Review the text and press Send. You can also type the
start of the name with a slash and choose the suggestion. Native commands
keep their places in autocomplete. On Claude the picker shows only commands
found in that session's own home. Without a list, the picker stays hidden.

## `workflows`: quick commands

Ships **empty**, and that is deliberate: a workflow is a slash command that
exists in your config home, so there is no default that is right for two
different people. The wizard's Commands step reads your real skills and slash
commands and lets you pick which appear as quick commands.

```jsonc
{
  "id": "acclimate",
  "label": "/acclimate",
  "command": "/acclimate",
  "cwd": "current",       // "current" or an absolute path
  "profile": "current",   // "current" or a profile id
  "provider": "current",
  "model": "current",     // "current", or a model id to pin
  "effort": "current"
}
```

Pin `model` on anything that fans work out to sub-agents. `"current"` means the
session's own model, which for a bulk job is usually the expensive one.

A quick command follows the selected provider when `provider` is `current`.
For Gemini, Harbor checks for the command in the chosen plan and project
before starting a session. Handoff and pickup require Claude.

## `orchestration`

Optional. The schema default is enabled, while the first-run wizard enables it
only when it detects the companion CLI. The Orch view needs a **delegation queue
CLI that Harbor does not ship** (see [`COMMANDS.md`](COMMANDS.md)); the wizard
looks for one on `PATH` and defaults the view off when it finds none.

| Key | Meaning |
| --- | --- |
| `enabled` | Whether the Orch tab appears at all. |
| `launcher` | The command that starts an agent session for a kickoff. Defaults to Harbor's own `bin/ai`. |
| `researchCommand` | The slash command sent into the research pane. |
| `executionCommand` | The slash command sent into the execution pane. |
| `stateDir` | Where the queue CLI keeps its queues; defaults to `paths.delegateStateDir`. |

The two commands ship in this repository under `.claude/commands/`. Rename them
here if yours are called something else.

## `newSessionDefaults`

What a fresh session launches with, before you change it in the popover.

```jsonc
{ "provider": "claude", "model": "opus", "effort": "xhigh" }
```

For Claude, prefer a family alias such as `opus`, `sonnet` or `haiku` so the
CLI resolves the current family version. Codex, Cursor and Gemini use their own
model identifiers (for Gemini, a model family such as the ones `agy models` lists). `"default"` selects the provider default and omits the model flag.

## `sessiond`: when idle sessions are put to sleep

Optional. The session daemon reads this block itself (it is not part of the
setup wizard), re-reading it on every sweep, about once a minute, so an edit
takes effect without restarting anything.

```jsonc
{ "dormantAfterMinutes": 240, "maxLiveSessions": 32 }
```

| Key | Default | Meaning |
| --- | --- | --- |
| `dormantAfterMinutes` | `60` | A session nobody has typed into for this long, with no pty output in the last 10 minutes (on Windows: in that whole time), no cpu, no fresh transcript writes and nothing on screen waiting for an answer, is ended cleanly and can be resumed from the rail. `0` turns dormancy off entirely, including the cap. For hours, multiply: 4 hours is `240`. |
| `maxLiveSessions` | `0` (off) | When more sessions than this are live, the longest-idle ones beyond the most recent `maxLiveSessions` are put to sleep the same way, once they have been idle for 30 minutes (or the threshold, if lower) and are at least an hour old, and only under the same safety checks. A session that is in use is never ended to meet the number. |

The environment variables `HARBOR_SESSIOND_DORMANT_AFTER_MS` and
`HARBOR_SESSIOND_MAX_LIVE_SESSIONS` outrank these keys. Each sweep writes a
one-line summary to `sessiond.log` (`dormancy sweep: live=... slept=...`).

## `preferences`

Change these in **Preferences** in the app menu, in the setup wizard's Defaults
step, or by hand. The launcher reads them on every launch. The theme changes
at once. The usage debug log starts with the next Harbor start.

| Key | Default | When on |
| --- | --- | --- |
| `claudeAutoMode` | `false` | New and resumed Claude sessions start with `--permission-mode auto --allow-dangerously-skip-permissions` instead of `--dangerously-skip-permissions`, so bypass stays one Shift+Tab away. A model without auto mode starts in manual. The copy-paste resume command follows. Where `auto-allow.json` is on, Harbor still answers permission prompts for a session in auto or manual mode. |
| `resumeKeepsMode` | `false` | A Claude session comes back in the permission mode it was left in (plan, manual, accept edits, auto), with bypass one Shift+Tab away, on every resume: the rail, a send to a closed session, a wake from sleep, a move to another plan. Off, every resume starts in the launch mode. |
| `codexAutoMode` | `false` | New Codex sessions run with `--approve-for-me` instead of `--dangerously-bypass-approvals-and-sandbox`. A resumed session keeps the mode it ran in. |
| `geminiAutoMode` | `false` | New Gemini sessions run with `--mode auto` instead of `--dangerously-skip-permissions`. A resumed session keeps the mode it was in. |
| `turnCards` | `false` | A Claude window draws one task checklist per turn in place of a row per task call, and "Edited N files" where a finished turn ends. Windows and phone conversations opened after the change follow it. The phone draws the checklist only. In a transcript over 1 MB, a turn that began before its last 1 MB has no edited-files card, and older pages keep the plain rows. |
| `claudeTerminalInput` | `false` | Turn off **Send directly to Claude** in Preferences to use terminal input for every Claude message. Otherwise new and resumed sessions on a supported Claude Code install load a local plugin with `--plugin-dir`. It runs only in the session, has no network service, and leaves the Claude configuration alone. A session without it uses terminal input. |
| `promptSuggestions` | `false` | Claude sessions get `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1`. Each suggestion is an extra model request per turn. A value already in Harbor's environment wins. |
| `notifications` | `false` | A desktop notification when a session ends its turn or waits for an answer while you are not looking at it: any Claude session in Harbor, and a Codex or Gemini one while its window is open. Clicking it opens the window, and the bell on a window mutes it. |
| `hideContents` | `"off"` | `"others"` covers what every window but the one you are in says, `"all"` covers all of them: for a shared screen or somebody beside you. F8 goes from one to the next, and notifications then say only that something is ready. It covers, it does not lock. |
| `contentProtection` | `false` | Windows is asked to leave Harbor's window out of screen shares and recordings. Not every program that records the screen keeps to it: look at what the others see before you rely on it. |
| `theme` | `"default"` | `"reading"`: a brighter neutral palette, system fonts, and larger, looser conversation text. |
| `usageDebugLog` | `false` | Claude usage fetch attempts and unavailable answers are appended to `<cacheDir>/usage-debug.log`, rotated to `.1` past 256 KB. No token or response body is written. |
| `firstCommand` | `""` | The name of one command, such as `prepare`. The new-session window then offers "Catch up first" where the provider knows it, remembered for each project folder: the first message of that session goes out behind the command. |

## Settings that are environment variables, not config keys

These overrides are environment variables. The only supported backend is
Harbor's own session daemon, `sessiond`.

| Variable | Meaning |
| --- | --- |
| `HARBOR_SESSION_BACKEND` | Unset or `sessiond`. Any other value is rejected. |
| `HARBOR_CONFIG_FILE` | Use this config file instead of the platform default. |
| `HARBOR_CLAUDE_BIN` / `HARBOR_CODEX_BIN` / `HARBOR_CURSOR_BIN` / `HARBOR_AGY_BIN` | Pin a provider binary, outranking `providers.<id>.bin`. |
| `HARBOR_AGY_HOME` | Override the first account folder for reads. To launch on a separate account, set the profile’s `configHome`. |
| `HARBOR_NO_TRUST_PREACCEPT` | Set to `1` to stop Harbor pre-accepting Claude Code's per-folder trust dialog, and answer it by hand instead. |
| `HARBOR_PROJECT_ICONS_DIR`, `HARBOR_TASKS_FILE`, `HARBOR_NOTES_FILE`, `HARBOR_BOARDS_DIR` | Relocate the corresponding store, outranking `paths.*`. |
| `HARBOR_SESSIOND_DORMANT_AFTER_MS` | Idle threshold in milliseconds, outranking `sessiond.dormantAfterMinutes`; `0` turns dormancy off. |
| `HARBOR_SESSIOND_MAX_LIVE_SESSIONS` | Live-session cap, outranking `sessiond.maxLiveSessions`; `0` is off. |

There is no backend-switching procedure. An ordinary GUI restart leaves the
separate session keeper processes running.

The phone server's own variables are in [`../setup/mobile.md`](../setup/mobile.md).

## `~/.config/harbor/.env`: the two optional OpenAI features

Live voice mode and voice-to-draft dictation call OpenAI, because Anthropic
publishes no speech API. Both are **off unless you supply a key**, and neither
is needed for anything else in Harbor.

The key is read from `OPENAI_API_KEY` in the environment, and failing that from
the following home-relative `.env` file on every OS (it is not beside the
normal Windows config):

```
~/.config/harbor/.env
# Windows: %USERPROFILE%\.config\harbor\.env
```

```sh
OPENAI_API_KEY=sk-...
```

That is the whole format: `KEY=value` lines, and only `OPENAI_API_KEY` is read
from it. With no key, the mic and the live-voice bar report "OpenAI key
unavailable" and everything else works normally. `HARBOR_NO_VOICE=1` disables
live voice outright regardless of the key, and is set automatically under the
test harness so a suite can never open a real (billable) voice call.

Session titling uses the signed-in Claude CLI with the `haiku` alias and
consumes that account's plan usage. The child strips API-key variables; it does
not need `ANTHROPIC_API_KEY` or a `titler.env` file. Set `HARBOR_NO_TITLER=1`
to disable automatic titles.

## Driving Harbor from a local agent: `bin/harbor-control-mcp.cjs`

**Off unless you switch it on.** With it on, another program on this computer (an
agent, a script) can ask the running Harbor to open a Claude pane, through the
single-instance channel (no network listener; the phone server is not involved).
In `config.json`, then restart Harbor. Switching either off again also takes a
restart: the running Harbor keeps the settings it loaded at start. The MCP server
below reads the file on every call and refuses at once, but a request made on the
command line is still honoured until then.

```json
"control": { "enabled": true, "allowTyping": false }
```

`enabled` allows listing panes and opening new ones. `allowTyping` also allows
typing into panes that are already open. Before you switch either on, know what it
means:

- An agent reads web pages and files that other people wrote. Text in one of them can
  try to talk the agent into opening a session with instructions of its own, on your
  plan's usage. A new pane runs with the permissions Harbor gives every new session
  (see "Start Claude sessions in auto mode" in the Preferences), also when the agent that asked was
  limited to less.
- Every prompt and message starts with a line, written by Harbor, that says a program
  sent it and you did not type it, and each line of it is quoted with `>`. It is never
  run as a slash command or a shell line, and control characters are taken out of it.
- An agent that may list sees every session Harbor has open: its folder, its account
  and whether it works. The title, which is the first thing written in it, it sees only
  for sessions of its own account.
- A window opened this way appears beside yours. It never takes the window you are
  typing in, and Harbor is never started or brought to the front.
- The limits below are guard rails for an agent, not a wall against a program that
  already runs as you.

```
Harbor --new-session --home=<profile id> --cwd=<absolute folder> [--model=<m>] [--effort=<e>] [--prompt-file=<file>] [--expires-at=<ms>] --intent-id=<id> --no-focus-steal
Harbor --send --session=<claude session uuid> --text-file=<file> [--expires-at=<ms>] --intent-id=<id> --no-focus-steal
```

Text never travels on the command line: the prompt or message is a `.txt` file in
`~/.local/state/harbor/control/` (owner-only on macOS and Linux, at most 64 KB),
which Harbor reads once and deletes. The profile must be a Claude profile by
its exact id (no fallback to the default profile), and the folder must exist.
Harbor writes the outcome to `control/results/<intent-id>.json` after the
opening prompt has been typed in (at most 180 s). It opens one session at a time, turns
an eleventh waiting request away, and drops one it could not begin before
`--expires-at` (a time in milliseconds). A plain `--new-session` with only `--home` and
`--cwd` is the keyboard shortcut's, not a control request: the switch does not cover it,
and it types nothing.

`bin/harbor-control-mcp.cjs` wraps that as a stdio MCP server with three tools:
`harbor_list_sessions` (read-only), `harbor_new_session(profile, cwd?, prompt?,
model?, effort?)` and `harbor_send(session, text, as_user=false)`. By default
`harbor_send` sends nothing and points the agent at Claude Code's own
SendMessage; `as_user=true` types into the pane. It has no dependencies
and runs under Harbor's own binary. `--setup` prints the `claude mcp add` command that
registers it, one per Claude profile, for you to run (`--setup --remove` prints the ones
that take it out again). It edits no Claude file itself.

```sh
# macOS
ELECTRON_RUN_AS_NODE=1 /Applications/Harbor.app/Contents/MacOS/Harbor /Applications/Harbor.app/Contents/Resources/bin/harbor-control-mcp.cjs --setup
```

```powershell
# Windows: $dir is the folder Harbor is installed in (the one holding Harbor.exe)
$dir = 'C:\path\to\Harbor'
$env:ELECTRON_RUN_AS_NODE = '1'
& "$dir\Harbor.exe" "$dir\resources\bin\harbor-control-mcp.cjs" --setup | Out-String
Remove-Item Env:ELECTRON_RUN_AS_NODE
```

Before calling Harbor the server checks: the profile is a Claude profile in
`config.json`; the folder is on this computer (a network path is refused by its name,
without looking at it), exists after resolving symlinks, and is allowed; no more than
`maxLive` panes it opened are alive, no more than `maxPerHour` were opened and no more
than `maxSendsPerHour` messages were typed in the last hour (ledger
`~/.local/state/harbor/control/ledger.jsonl`, where a request takes its place before
Harbor is called, and one that fails still counts for the hour; a ledger that cannot be
read refuses everything); and the calling session
is known and was not itself opened by it (one level deep, for typing too). Model and
effort values cannot start with `-`. Prompts and text are not written to a log or the
ledger. As with a message you send yourself, the conversation holds the text, and one
that could not be delivered can stay in Harbor's own send records for diagnosis.

An optional policy file beside `config.json`, `control-policy.json`, tightens
this:

```json
{
  "expectedOrgs": { "work": { "equals": "Example Org" }, "personal": { "notStartsWith": "Example" } },
  "cwdAllow": ["/home/you/notes"],
  "cwdAllowTrees": ["/home/you/projects"],
  "maxLive": 4,
  "maxPerHour": 10,
  "maxSendsPerHour": 30
}
```

`expectedOrgs` compares `oauthAccount.organizationName` in the profile's
`<configHome>/.claude.json` and refuses a launch on a
mismatch or when it cannot be read, which catches a profile that was signed in
to the wrong account. `cwdAllow` folders match exactly; `cwdAllowTrees` allow
any folder strictly below them. Without either list, a folder has to be strictly
inside your home directory and one that account has opened before: Harbor answers
Claude's "do you trust this folder?" for the folders it launches in, and a trusted
project runs its own hooks at once, so a project somebody made an agent download is
refused. A folder you name in a list is one you vouch for. Without the file: no
organization check, 4 live, 10 launches and 30 messages an hour. A policy file that
exists but is invalid refuses every launch.
`--write-policy-from-current` writes one that pins each Claude profile's
current organization (`--force` to replace an existing file). `HARBOR_BIN`
names the Harbor binary when the script is not run from an installed copy.

## Validation

On load Harbor asserts: the file is an object, `version` is 1, `profiles` is a
non-empty list, every profile has a unique non-empty `id` plus `label`,
`letter`, `color`, `provider` and `configHome`, `email` is a string or null,
`isDefault` is a boolean, and `workflows` is a list whose entries have ids. A
failure names the field.

Anything not listed above is merged over the shipped defaults, so an older file
missing new keys keeps working.

## Reopen or reset setup

Use **Setup wizard** in the app menu. Deleting config alone is unreliable:
existing install markers can cause migration to mark setup complete.

If the menu is unreachable, close Harbor normally, back up the resolved config
and set `setup.completed` to `false`. Keep the profiles and paths. For the
normal Windows location, in PowerShell:

```powershell
$configPath = Join-Path $env:USERPROFILE ".harbor\config.json"
Copy-Item -LiteralPath $configPath -Destination ($configPath + ".backup-" + (Get-Date -Format yyyyMMdd-HHmmss))
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$config.setup.completed = $false
[System.IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json -Depth 30), (New-Object System.Text.UTF8Encoding($false)))
```

Use your `HARBOR_CONFIG_FILE` path instead if configured, then reopen Harbor.
This resets setup state without deleting session histories or documents.
