'use strict';

// CLI update checker: "an update is available" for the four provider CLIs
// (claude, codex, cursor, gemini), the way the Claude desktop app does it. Built
// 2026-09-03 to one rule: check automatically, NEVER install on its own, and
// show what an update changes and what it may break in Harbor BEFORE the click.
//
// The fear this exists to answer: an update that reverts a change made to a
// CLI, then wasted effort and burned usage chasing what the update changed.
// So the checker does three things a version number
// alone cannot:
//
//   1. It reads the release notes for exactly the versions being crossed
//      (installed exclusive, latest inclusive), not "the latest release".
//   2. It tags every note line that touches a Harbor contract with WHY Harbor
//      cares and WHICH proof re-runs it. That list lives in IMPACT_FLAGS below
//      and is derived from docs/claude/*.md, so it grows with the doctrine.
//   3. It snapshots the CLI's config files before an install, and can diff or
//      restore them at any time afterwards. Config drift usually happens on
//      the CLI's FIRST RUN after an update, not at install time, which is why
//      configDiff() is a standing command and not a step in install().
//
// Shape mirrors model-catalog.js: discovered at boot plus every six hours,
// off under HARBOR_E2E and behind an env kill switch, every failure honest,
// per provider, and non-fatal. Everything is injected so the suite runs with
// no network, no npm, and no real home directory.

const path = require('node:path');
const { cliCommand } = require('./cli-command.js');
const { cursorAuthEnv } = require('../../shared/cursor-auth.cjs');
const { createGeminiRelease, TRIED_ON: GEMINI_TRIED_ON } = require('./gemini-release.js');

const NPM_REGISTRY = 'https://registry.npmjs.org';
const CLAUDE_CHANGELOG_URL = 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md';
const CODEX_RELEASES_URL = 'https://api.github.com/repos/openai/codex/releases';
// Unauthenticated Connect-RPC unary call, verified 2026-09-03: the cursor agent
// CLI has no npm package and no plain "latest version" file, but its own
// `update` command asks this endpoint (src/commands/update-core.ts in the
// bundle) and it answers { version, url } with no credential.
const CURSOR_LATEST_URL = 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCliDownloadUrl';

// Gemini (agy) joined on 2026-12-31. Where it lives, how a version is fetched, checked and switched to: gemini-release.js.
const PROVIDER_IDS = ['claude', 'codex', 'cursor', 'gemini'];

const PROVIDERS = {
  claude: { id: 'claude', label: 'Claude Code', pkg: '@anthropic-ai/claude-code', source: 'npm' },
  codex: { id: 'codex', label: 'Codex', pkg: '@openai/codex', source: 'npm' },
  cursor: { id: 'cursor', label: 'Cursor Agent', pkg: null, source: 'cursor-agent' },
  gemini: { id: 'gemini', label: 'Gemini (Antigravity CLI)', pkg: null, source: 'antigravity' },
};

// A version we are willing to hand to a shell as part of a package spec. Every
// install argument is checked against this first: the version comes off the
// network, and "npm install -g pkg@<whatever the registry said>" is not a place
// to trust a remote string.
const SAFE_VERSION_RE = /^[0-9][0-9A-Za-z.+-]{0,63}$/;

// ---------------------------------------------------------------------------
// Version comparison
// ---------------------------------------------------------------------------

// Compare two version strings. Handles both shapes Harbor meets: npm semver
// (2.1.258, 0.154.0-alpha.3) and the cursor agent's date build
// (2026.08.31-4057e58). The numeric dot segments before the first '-' decide
// it; a suffix only matters on a tie, where an ABSENT suffix ranks higher
// (1.0.0 beats 1.0.0-alpha.1) and two different build hashes on the same core
// compare equal, so a same-day cursor rebuild never nags as "newer".
function compareVersions(a, b) {
  const parse = (value) => {
    const text = String(value || '').trim();
    const dash = text.indexOf('-');
    const core = dash < 0 ? text : text.slice(0, dash);
    const suffix = dash < 0 ? '' : text.slice(dash + 1);
    return { core: core.split('.').map((part) => Number.parseInt(part, 10) || 0), suffix };
  };
  const va = parse(a);
  const vb = parse(b);
  const len = Math.max(va.core.length, vb.core.length);
  for (let i = 0; i < len; i += 1) {
    const d = (va.core[i] ?? 0) - (vb.core[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  if (va.suffix === vb.suffix) return 0;
  // A prerelease suffix ranks below the bare release. Two different suffixes on
  // one core are builds of the same version, not an upgrade path.
  if (!va.suffix) return 1;
  if (!vb.suffix) return -1;
  return 0;
}

function isNewer(latest, installed) {
  if (!latest || !installed) return false;
  return compareVersions(latest, installed) > 0;
}

// ---------------------------------------------------------------------------
// Impact flags: the Harbor contracts an update can break
// ---------------------------------------------------------------------------
//
// Each flag is { id, re, why, verify }. A release-note line matching `re`
// renders with `why` under "may affect Harbor", and `verify` names the command
// that re-proves that contract after the install. Seeded from docs/claude/
// (conversation.md for the ask sheet and transcript, providers.md for launch,
// homes and the model catalog, sessiond.md for the screen model).
//
// REVERTED is deliberately provider-independent and listed first: an update
// that undoes an earlier change is the exact failure feared, and a
// revert can appear in any CLI's notes.
const REVERTED_FLAG = {
  id: 'reverted',
  // "revert" plus the words a changelog actually uses for the same act: roll
  // back / rollback, back out / backout, reinstate. This is the failure feared
  // most, so the net is wide.
  re: /\brevert(s|ed|ing)?\b|\broll(s|ed|ing)?[\s-]?back\b|\brollback\b|\bback(s|ed|ing)?[\s-]?out\b|\bbackout\b|\bre-?instate(s|d)?\b/i,
  why: 'This line UNDOES an earlier change. If Harbor was built against the behaviour being reverted, the update silently takes it back.',
  verify: 'npm test -- --exclude daemon --exclude bin',
};

// USAGE and FOOTPRINT are provider-independent for the same reason (2026-10-31):
// one CLI update can raise plan usage or disk use on every config home at once,
// and a cost line rarely says "usage". Claude 2.1.316 dropped the server gate on
// idle compaction and added a subagent effort switch, and the chip tagged
// neither as a cost. A [bracketed] line is another product.
const USAGE_FLAG = {
  id: 'usage',
  // Token counts only ("200K+ token", "reasoning-token", "token usage"): a
  // sign-in token or a token endpoint is not spend. A subagent line counts when
  // its model or effort moves, not when a header merely names the model. Env
  // names sit inside longer ones (CLAUDE_CODE_SUBAGENT_MODEL_FORCE), where \b
  // never matches, so they carry no word boundary.
  re: /^(?!\[)(?=.*(?:\bidle compaction\b|\bfile unchanged since\b|\bsummariz(?:ed|es|ing|ation)\b|\bextra requests?\b|\bmodel calls?\b|\bAPI calls?\b|\b\d+[KkMm]?\+? tokens?\b|\b(?:reasoning|output|input|thinking)[- ]tokens?\b|\btoken (?:usage|accounting|counts?|budget|spend)\b|\bprompt cache\b|\bcache (?:TTL|lifetime|writes?|reads?)\b|SUBAGENT_(?:EFFORT|MODEL)|PROMPT_CACHE_TTL|IDLE_COMPACT|\beffort level subagents\b|\bsub-?agents?\b.*\b(?:inherit\w*|mov(?:e|es|ing) to|switch\w*)\b.*\bmodel\b|\bcontinu(?:e|es|ing) automatically\b|\bauto-?continue\b|\bretr(?:y|ies) on another model\b|\breviewers?\b|\bguardian\b))/i,
  why: 'This line changes how many model calls, tokens, summaries or retries a session, subagent or worker spends, which is plan usage on every plan at once. Measure it before installing: read the gate in the new binary, read each config home\'s settings and flags, and replay a week of real transcripts to count how often it would have fired.',
  verify: 'read the gate in the scratch binary; replay a week of transcripts (docs/claude/providers.md, newest CLI review)',
};

const FOOTPRINT_FLAG = {
  id: 'footprint',
  // A worktree line counts when worktrees are made, left or cleaned (the
  // October sprawl), not when a sandbox merely applies inside one; "on disk"
  // alone is where a file sits, not how much of the disk it takes. A time limit
  // on background commands is how long leftover processes may live.
  re: /^(?!\[)(?=.*(?:\bdisk (?:space|usage|use)\b|\b(?:fill(?:s|ed|ing)?|free(?:s|d|ing)?) (?:up )?(?:the )?disk\b|\bstorage\b|\bgrow(?:s|ing)? without (?:limit|bound)\b|\.trash\b|\bfile ?system load\b|\bcleanupPeriodDays\b|\bmemory (?:use|usage|leaks?)\b|\bleak(?:s|ed|ing)?\b|\bleft running\b|\borphan(?:ed|s)?\b|\bzombies?\b|\b(?:does|did) not exit\b|\btime limits?\b.*\bbackground\b|\bbackground\b.*\btime limits?\b|\brun until they exit\b|\bworktrees?\b.*\b(?:left|leav\w*|creat\w*|remov\w*|clean\w*|prun\w*|cop(?:y|ies)|duplicat\w*)\b|\b(?:left|leav\w*|creat\w*|remov\w*|clean\w*|prun\w*|duplicat\w*)\b.*\bworktrees?\b|\bpackage size\b|\bstandalone executor\b|\bprun(?:e|es|ed|ing)\b|\blog files?\b))/i,
  why: 'This line changes what the CLI writes to disk, keeps in memory or leaves running: caches, logs, worktrees, package copies, leftover processes. Harbor runs dozens of sessions and workers at once, so a small per-session cost multiplies. Measure the config home, the installed package and the process tree before and after one scratch launch, resume and worker run.',
  verify: 'size the config home and package, and list the process tree, before and after a scratch launch, resume and worker run',
};

const IMPACT_FLAGS = {
  // Google's list is long (2,324 lines from 1.0 to 1.6.7) and most of it is the desktop app's or the web's, so each of these
  // wants a word of the terminal beside its subject. 1.6.7 put the key hints in lowercase, which no permission card survived.
  gemini: [
    {
      id: 'permission-card',
      re: /\b(?:tool-)?approval (?:prompts?|dialogs?|cards?|notifications?)\b|\bpermission (?:prompts?|dialogs?|requests?)\b|\bapproval overlay\b|\bCtrl\+K\b/i,
      why: 'Harbor reads Gemini\'s permission requests off its screen and answers them with its own keys. Other words, rows or keys there and the card is missing, or its answer goes nowhere.',
      verify: 'node --test test/main/gemini-167.test.js test/main/gemini-screen.test.js; HARBOR_GEMINI_LIVE_ONLY=modes node scripts/drive-gemini-live-win.js',
    },
    {
      id: 'message-box',
      re: /\b(?:lowercase|sentence case|key hints?|keyboard hints?|shortcut hints?|footers?|prompt (?:box|panel|bar|input)|input (?:box|field|prompt)|composer|typeahead|slash command menu|bracketed paste|past(?:e|ed|ing))\b/i,
      why: 'Harbor sees by the message box, its lines and its hints whether a message was typed whole and sent, and whether a dialog has the keys instead.',
      verify: 'node --test test/main/session-send-gemini.test.js; node scripts/drive-gemini-live-win.js',
    },
    {
      id: 'status-line',
      re: /\bstatus ?line\b|\bstatusLine\b/i,
      why: 'Gemini\'s status line tells Harbor which conversation a window holds, whether it works, what still runs, its model, its context and its plan.',
      verify: 'npm test -- gemini-status-tee; node scripts/drive-gemini-live-win.js',
    },
    {
      id: 'hooks',
      re: /\bhooks?\b/i,
      why: 'Questions are answered on Harbor\'s card through a hook that runs before the tool.',
      verify: 'HARBOR_GEMINI_LIVE_ONLY=question node scripts/drive-gemini-live-win.js',
    },
    {
      id: 'record',
      re: /\btranscript(?:s|_full)?\b|\.jsonl\b|conversation_summaries|\bbrain\b|\bconversation (?:store|database|files?|history|logs?)\b|\bsubagent (?:logs?|state)\b/i,
      why: 'The window, the list, Files and the team chart read each conversation\'s record and Gemini\'s own database.',
      verify: 'npm test -- gemini',
    },
    {
      id: 'settings',
      re: /\bsettings\.json\b|--settings\b|\bagentMode\b|\btoolPermission\b|\bconfig\/(?:skills|hooks|mcp_config)|\bshared (?:local )?(?:CLI )?server\b|--no-server\b/i,
      why: 'Harbor starts each session with a settings file of its own: the permission mode, the status line, no shared server.',
      verify: 'npm test -- gemini-launch; HARBOR_GEMINI_LIVE_ONLY=modes node scripts/drive-gemini-live-win.js',
    },
    {
      id: 'resume',
      re: /--conversation\b|--resume\b|--continue\b|\bresum(?:e|es|ed|ing) (?:a |the |past |an? \w+ )?(?:conversations?|sessions?)\b|\/(?:clear|fork|rewind|resume)\b/i,
      why: 'A closed conversation is opened again by its id, and a command that begins another one inside a window must not leave the window on the old one.',
      verify: 'HARBOR_GEMINI_LIVE_ONLY=reopen node scripts/drive-gemini-live-win.js',
    },
    {
      id: 'model',
      re: /\/(?:model|effort)\b|--(?:model|effort)\b|\bagy models\b|\bmodel picker\b|\bGemini \d[\w. ]*(?:Neon|Hydrogen|Flash|Pro)\b/i,
      why: 'The model list comes from `agy models`, and the window\'s model button types /model.',
      verify: 'npm test -- gemini-model-catalog; npm test -- gemini-switch',
    },
    {
      id: 'sign-in',
      re: /\bgemini_dir\b|\bSSH_CONNECTION\b|\b(?:keyring|keychain|Credential Manager)\b|\bagy log(?:in|out)\b|\bsign(?:ed|ing)?[- ](?:in|out)\b.*\b(?:account|session|credential|token)/i,
      why: 'Each Google account has a folder and a sign-in file of its own. A change here can start the second account\'s session on the first.',
      verify: 'npm test -- gemini-launch',
    },
    {
      id: 'auto-update',
      re: /\bauto-?updat|\bself-?updat|AGY_CLI_DISABLE_AUTO_UPDATE|\bagy update\b/i,
      why: 'Harbor starts Gemini with its own updater off, so a program never changes under an open window.',
      verify: 'npm test -- gemini-release',
    },
  ],
  claude: [
    {
      id: 'ask-dialog',
      // `rm prompts` (2026-10-15, 2.1.299): the CLI's rm check is a permission
      // prompt with no "permission" in the changelog line.
      // 2026-10-24 (2.1.304 to 2.1.310): "PowerShell permission checks
      // auto-approving some `Set-Location` ... these now prompt", "Bash
      // permission checks not prompting for some compound commands", "`sed -i`
      // ... the standard Bash prompt" and "auto mode's prompt before the first
      // read outside the working directories" all matched nothing, and each one
      // changes WHEN a permission card appears. Any permission CHECK line
      // counts: each one moves a command between asking and not asking
      // (measured over 2.1.250 to 2.1.310: 26 lines, all of that kind). A
      // permission RULE line counts only when it also says prompt, because a
      // rule-syntax line draws nothing (that clause also catches 2.1.307's
      // OpenTelemetry safety_event line, which is harmless). The adversarial
      // review of the same cycle found more dialog lines: the rm "safety
      // prompt" for mounted drives, the Consumer Terms notice (a startup screen
      // Harbor has no handling for) and the numbered /artifacts delete
      // "confirmation" (3 and 8 lines over the same range). A bracketed
      // [VSCode] or [Claude Tag] line is not this terminal.
      // 2026-10-28 (2.1.312): "the `/model` and `/effort` cache warning saying
      // the re-read waits for your next message" raised only `model`, and it
      // reworded the very dialog session-send answers after a /model or
      // /effort send. "cache warning" is in 2 lines of the whole changelog,
      // both this dialog.
      re: /AskUserQuestion|permission prompt|permission dialog|\bdialog\b|approval prompt|\brm prompts?\b|^(?!\[).*\bpermission checks?\b|^(?!\[)(?=.*\bpermission rules?\b)(?=.*\bprompt)|^(?!\[).*\b(?:Bash|PowerShell) prompt\b|auto mode's prompt|^(?!\[).*\bsafety prompt\b|Consumer Terms|^(?!\[).*\bconfirmation\b|cache warning|^(?!\[).*\bprotected-file prompts?\b|^(?!\[).*\basking for permission\b|^(?!\[).*\bsame path checks\b/i,
      why: 'Harbor answers AskUserQuestion, permission and resume dialogs, and the /model and /effort cache warning, by WALKING THE PTY SCREEN, not the transcript. A change to how a dialog is drawn breaks the ask sheet.',
      verify: 'node scripts/drive-ask-sheet-win.js',
    },
    {
      id: 'claude-json',
      // `config file` (2026-11-09, 2.1.319): the warning that a home holds two config
      // files never says the file's name, and Harbor discovers homes by that file.
      re: /\.claude\.json|claude\.json|(?<!\bMCP )\bconfig files?\b(?! passed with)/i,
      why: 'Harbor reads ~/.claude.json for the account email, the per-folder trust markers bin/ai pre-accepts, and installMethod/autoUpdates.',
      verify: 'npm test -- providers',
    },
    {
      id: 'settings',
      re: /settings\.json|managed settings|settings file/i,
      why: 'Each config home\'s settings.json carries Harbor\'s hooks, permissions and statusline wiring across three plans.',
      verify: 'npm test -- providers',
    },
    {
      id: 'trust',
      re: /\btrust(ed|s)?\b|workspace trust/i,
      why: 'bin/ai pre-accepts the per-folder trust marker in BOTH path spellings (CLI 2.1.229 respelled project keys with forward slashes). A trust change makes every launch stop at a prompt.',
      verify: 'npm test -- bin/ai-launch-argv',
    },
    {
      id: 'hooks',
      re: /\bhooks?\b/i,
      why: 'Pat\'s guard, style-lint and doctrine-reinjection hooks run from settings.json in all three homes.',
      verify: 'powershell ~/.claude/hooks/test-hooks.ps1',
    },
    {
      id: 'plugins',
      re: /plugin|marketplace|skill/i,
      why: 'capabilities.js enumerates plugins and live slash commands for the command-bar capability menu; the three homes share a junctioned plugins/ dir.',
      verify: 'npm test -- capabilities',
    },
    {
      id: 'transcript',
      // "resumed" too (2026-10-09): 2.1.295 "the removed turns coming back,
      // when the session was ... resumed after being killed" matched nothing,
      // and dormancy kills and Harbor resumes sessions every day.
      // 2026-10-24 (2.1.310): "background cleanup deleting some recent files
      // ... when `cleanupPeriodDays` is set to a very large value" matched
      // nothing, and every home sets cleanupPeriodDays to 36500; the retention
      // sweep is what deletes files under ~/.claude, transcripts included.
      // "session file size" (2.1.304) is the transcript's own size.
      re: /transcript|\.jsonl|jsonl|projects director|session id|--session-id|\bresum(?:e|ed|es|ing)\b|--continue|\B-p\b|cleanupPeriodDays|session file size/i,
      why: 'The history index, the transcript parser, resume and the minted --session-id all read ~/.claude/projects. A transcript or session-id change is felt by every rail row and every conversation window.',
      verify: 'npm test -- transcript',
    },
    // 2026-10-15 (2.1.299): "Added idle compaction in the terminal: a 200K+
    // token conversation left idle for about 54 minutes is compacted" matched
    // nothing. A bare adjective "compact" (a compact layout) is not a compaction.
    {
      id: 'compaction',
      re: /\bcompact(?:ion|ions|ed|ing)\b|auto-?compact|\/compact\b/i,
      why: 'A compaction replaces the session\'s earlier context with a summary. The window draws a compaction note from the transcript, a send is refused while compaction is on screen, and the handoff chain drives /compact. A new trigger changes what an idle session holds when its user comes back.',
      verify: 'npm test -- transcript',
    },
    {
      id: 'statusline',
      re: /status ?line/i,
      why: 'The statusline tee is how Harbor learns usage, the context gauge denominator, and the takeover owner pid.',
      verify: 'npm test -- usage',
    },
    {
      id: 'screen',
      // Deliberately narrower than "anything about the terminal": a bare
      // "render" or "terminal" matched 43 percent of a real four-version
      // changelog, and a flag that fires on everything says nothing. A resize
      // or blank-row line IS a screen line when it is about the terminal
      // (2.1.269 "rows ... going blank in fullscreen after resizing the
      // terminal" matched nothing here, while ensureDialogSize live-resizes
      // the pty on purpose; 2026-09-14), so those two words are anchored to a
      // terminal/fullscreen/pty word on the same line: an image "resized" or a
      // VSCode tab "going blank" must not fire it.
      // 2026-10-09 (2.1.295): a new terminal protocol ("Program Status
      // Protocol (OSC 7501)", a query written into every pane at startup), tab
      // stops and bidirectional text "drawing over nearby rows" all matched
      // nothing; the last is the same overdraw class as the emoji width bug.
      // 2026-10-18 (2.1.302): "the whole URL is now one link in terminals that
      // support hyperlinks" matched nothing, and an OSC 8 link spanning wrapped
      // rows is escape bytes the headless screen must parse without leaking.
      // Anchored to a row or wrap word on the same line, like resize above: a
      // hyperlink line about a reply's content (2.1.295 "raw terminal hyperlink
      // bytes ... drawn as a clickable link") is not a screen-geometry line, and
      // a bracketed [VSCode] or [Claude Tag] line is not this terminal. Measured
      // over 2.1.250 to 2.1.303: 4 lines, including 2.1.295's "link address ...
      // where it wraps in a table or a question preview".
      // 2026-10-24 (2.1.305): "startup warnings printing as raw text above the
      // logo ... show as warning rows under the banner" matched nothing, and
      // the startup screen is what Harbor's readiness wait and prompt gate
      // read before the first send. Measured over 2.1.250 to 2.1.310: 9
      // startup-warning lines, all drawn around the banner.
      re: /emoji|wrap(ped|ping)? line|word wrap|alternate screen|\bANSI\b|\bcolumns?\b|repaint|redraw|terminal (width|size|render)|^(?=.*\b(?:terminal|fullscreen|pty)\b).*(?:resiz(?:e|ed|es|ing)\b|\bblank\b)|\bOSC ?\d+\b|\btab stops?\b|\bbidirectional\b|^(?!\[)(?=.*\b(?:hyperlinks?|links?|URLs?)\b)(?=.*\b(?:rows?|wrap(?:s|ped|ping)?)\b)|^(?!\[).*\bstart-?up warnings?\b/i,
      why: 'The daemon models the pty SCREEN. Width, emoji width and alternate-screen changes desync that model, which is exactly what broke the ask card on 2026-09-03.',
      verify: 'node scripts/drive-ask-sheet-win.js',
    },
    {
      id: 'model',
      // A family name with a version (2026-10-07): "Added Claude Haiku 5.5
      // (`claude-haiku-5-5`)" matched nothing here, and a new model is the
      // line that most needs the seed, the menus and the worker recipes.
      // 2026-10-15 (2.1.301): "switching to a model with a smaller context
      // window ... summarized by the previous model first" matched nothing, and
      // the capability menu's model choice is exactly such a switch.
      re: /\/model\b|model id|model picker|\beffort\b|--effort|\bclaude-(?:opus|sonnet|haiku|fable|mythos)-\d|\b(?:Opus|Sonnet|Haiku|Fable|Mythos) \d+(?:\.\d+)?\b|\bswitch(?:es|ed|ing)? (?:to )?(?:a |the |another )?(?:different )?models?\b/i,
      why: 'model-catalog.js scans the installed binary for launchable ids and bin/ai forwards --effort at launch. A renamed id or dropped flag empties the capability menu.',
      verify: 'npm test -- model-catalog',
    },
    {
      id: 'auto-update',
      // claude.exe added 2026-09-25: 2.1.281 "Fixed a race in which Claude Code
      // sessions updating at the same moment could delete each other's claude.exe
      // backup" matched nothing, and it is the file the out-of-band install chain
      // exists to replace.
      re: /auto ?-? ?update|installMethod|install method|self-?update|claude\.exe/i,
      // 2026-10-15: the per-home `autoUpdates: false` in .claude.json is a legacy
      // key the CLI migrates into settings env as DISABLE_AUTOUPDATER, and a
      // config home created later never had it, so its sessions installed three
      // releases unreviewed. The env in settings.json is the switch that holds.
      why: 'The CLI\'s own background updater must stay off (DISABLE_AUTOUPDATER=1 in every config home\'s settings env) so only a reviewed version is installed, through the update chip, which can replace Claude while existing sessions keep their loaded version until resumed. Changes to self-updating or executable replacement need verification.',
      verify: 'node -e "console.log(require(process.env.USERPROFILE+\'/.claude/settings.json\').env?.DISABLE_AUTOUPDATER)"',
    },
    {
      id: 'mcp',
      re: /\bMCP\b/,
      why: 'The MCP server list feeds the capability menu, and Pat\'s three homes are reconciled to one MCP union by claude-sync.',
      verify: 'node C:/tools/claude-sync/sync-plans.mjs',
    },
    // 2026-09-25 (2.1.281): "the dangerous `rm` prompt in
    // --dangerously-skip-permissions ... wait 2 minutes, then deny" matched no
    // flag, yet it is a NEW dialog in the exact mode every Harbor launch uses.
    // 2026-10-09 (2.1.296): "`rm -rf ...` ... not asking in bypass permissions
    // mode" matched nothing either; the changelog spells the mode with a space.
    // 2026-10-15 (2.1.299): "because bypass permissions is available" has no
    // "mode" after it, so the name alone counts.
    {
      id: 'bypass-mode',
      re: /dangerously-skip-permissions|bypass[ _-]?permissions?\b|bypass mode|permission mode|defaultMode/i,
      why: 'Harbor launches every claude session with --dangerously-skip-permissions. A prompt that appears in that mode is a dialog the ask card must surface, and a mode change alters what every pane does unattended.',
      verify: 'node scripts/drive-ask-sheet-win.js',
    },
    // Same review: "queued messages show ... above the spinner" (2.1.281) and
    // "pasted multi-line text ... bracketed paste" (2.1.282) matched nothing.
    // 2026-10-07: neither did "pasted text ... sent as if it had been typed"
    // (2.1.290, 2.1.292, 2.1.293), which is how the CLI classifies every
    // multi-line Harbor send.
    // 2026-10-09: the left-arrow "backgrounding" messages draw next to the
    // composer box that delivery confirmation reads (2.1.295 "Backgrounding
    // cancelled"), and matched nothing. 2.1.296 named the key instead ("a
    // prompt sent just after `←` being run twice"): `←` at an empty prompt opens
    // the sessions view session-send refuses to type into (FLEET_VIEW). Only
    // the key cited alone in backticks: "effort ←/→" is the /model slider.
    // 2026-10-28 (2.1.311): "pasting text that mentions an image file ...
    // attaching the image" matched nothing, and the phone server delivers an
    // image exactly that way (its path typed on an "Image:" line, which
    // 2.1.299 drew as an [Image #N] chip). An unbracketed line that pastes an
    // image counts.
    {
      id: 'composer',
      re: /queued messages?|messages? queued|bracketed paste|send now|type-?ahead|keys typed|pasted text|\bpastes\b|as typed|typed text|\bslash commands? typed\b|\bbackgrounding\b|`←`|^(?!\[).*\bpast(?:e|es|ed|ing)\b.*\bimages?\b|^(?!\[).*\bimages?\b.*\bpast(?:e|es|ed|ing)\b/i,
      why: 'session-send confirms a delivery by reading the composer box and the echo above it, sends every message as a bracketed paste plus Enter, and attaches images by paste (Alt+V on the desktop, the file path from the phone) before waiting for the [Image #N] chip. A change to any of it is felt by every send.',
      verify: 'node_modules/electron/dist/electron.exe scripts/drive-resume-hooks-win.js, then scripts/drive-prompt-gate-win.js (it sends a phone image)',
    },
    // 2026-10-18 (2.1.302): "the `← for agents` footer hint ... hide 10 seconds
    // after a session opens" and "rows in the agents view staying blank"
    // matched nothing. Measured over 2.1.250 to 2.1.303: "agent(s) view" and
    // "dispatch input" hit 21 lines, every one about this terminal view; a bare
    // "footer" hits 26, most of them VSCode and Slack, so it is not used.
    {
      id: 'agents-view',
      re: /\bagents? view\b|\bsessions view\b|← for agents|\bdispatch input\b/i,
      why: '`←` at an empty prompt opens Claude\'s agents view, whose input creates a NEW background session. session-send refuses to type there: isFleetView recognizes the view by its own input box ("describe a task for a new session") and key hints. A change to that box or its hints can make the refusal miss and a send create a session. The specs replay captured screens, so a changed view needs a fresh capture too.',
      verify: 'npm test -- session-send',
    },
    // 2026-10-07 (2.1.292): "Changed usage limit messages to write claude.ai
    // settings links with https://" matched nothing, and model-switch.js reads
    // that screen.
    {
      id: 'usage-limit',
      re: /usage limits?\b|usage credits|extra usage|rate limit/i,
      why: 'model-switch.js recognizes the usage-limit, checking-credits and session-paused screens by their title lines and draws the CLI\'s own choices as a card. A wording or layout change sends them back to the raw fallback panel.',
      verify: 'npm test -- model-switch',
    },
    // 2026-10-09 (2.1.295): the /loop wakeup notice, the cancelled-wakeup
    // notice and the stopped-MCP-call notice matched no flag, and the first
    // was a notice background-tasks.js did not match. Narrow on purpose:
    // `claude agents` background sessions and services are not this fold.
    {
      id: 'background-tasks',
      re: /\bbackground (?:tasks?|agents?(?!')|subagents?|workflows?|shells?|commands?)\b|\/loop\b|\bwakeups?\b|\btask[- ]notifications?\b|\bTaskStop\b|\bscheduled tasks?\b|\btasks panel\b|\btask ids?\b/i,
      why: 'background-tasks.js folds the whole transcript for background work: launch results, the CLI\'s task notifications, TaskStop, /loop wakeups and the stopped-on-resume notices. A notice it does not match leaves a finished task counted as running, and the session stays in the light-blue background state instead of ready.',
      verify: 'npm test -- delegations',
    },
    // 2026-10-09 (2.1.295): "Fixed `--tools` ... not applying to built-in
    // tools that register after launch" matched nothing, and the titler's
    // empty room is built from exactly these flags.
    // 2026-11-09 (2.1.317 to 2.1.321): three kinds of line no flag named. The
    // account email check denies a tool call outright with no one to approve it in a
    // headless worker; how the CLI finds git and other programs decides whether hooks
    // and worker shells start at all; and Harbor's Files view hides scratchpads by the
    // shape of their folder path.
    {
      id: 'tool-refusal',
      re: /\baccount email\b/i,
      why: 'A built-in check can refuse a shell or web call that holds the signed-in email. In a headless worker nobody can approve it, so the call just fails (2.1.317 asked on every network word; 2.1.321 refuses only with a User-Agent).',
      verify: 'Read the check in the binary (cc-plugin-privacy), then run one headless worker job.',
    },
    {
      id: 'windows-launch',
      re: /^Windows: .*\b(?:PATH|programs it starts|git\.exe|working-directory check)\b/,
      why: 'How the CLI finds programs on Windows decides whether git, hooks and worker shells start. Harbor launches it with the PATH of the app that started it.',
      verify: 'Check the PATH for relative, UNC and network-link entries, then run a hook and a git command on the new CLI.',
    },
    {
      id: 'temp-paths',
      re: /\bscratchpad\b|\btemporary paths?\b/i,
      why: 'artifacts.js hides scratchpad files from the Files view by folder shape (WIN_SCRATCHPAD_RE), and lean-watch finds task output under the same temp root.',
      verify: 'npm test -- artifacts',
    },
    {
      id: 'titler',
      re: /--tools\b|--setting-sources\b|--disable-slash-commands\b|--strict-mcp-config\b|--system-prompt\b|--max-turns\b|\bMAX_THINKING_TOKENS\b/,
      why: 'titles.js mints every rail title with claude -p in an empty room: no tools, no setting sources, no slash commands, a strict empty MCP config and zero thinking. A change to any of those flags changes what each title call loads and costs.',
      verify: 'npm test -- titles',
    },
    // Added after the 2.1.341 to 2.1.346 review (2026-12-12): twelve lines that touch a Harbor contract carried no flag
    // at all, among them "Changed key hints in dialogs to lower case", the one change that broke dialog detection.
    {
      id: 'key-hints',
      re: /\bkey hints?\b|\bshortcut hints?\b|\bdialog (?:footers?|hints?)\b/i,
      why: 'session-send, menu-parse, model-switch, generic-list and the daemon prompt veto read dialogs by the words of their footer hints ("Esc to cancel", "Enter to confirm"). 2.1.341 lower-cased them, which silently stopped isBlockedScreen from seeing a dialog.',
      verify: 'node --test test/main/session-send-key-hint-case.test.js, then capture one dialog of each kind from the new build',
    },
    {
      id: 'auth-cli',
      re: /\bclaude (?:login|logout|auth)\b|\brun `\/(?:login|logout)`|\bsigned? ?in (?:prompt|dialog)\b/i,
      why: 'titles.js reads a "not logged in" reply as an auth error, setup/auth.js and harbor-mcp-login call the login commands, and the account dialog decides whether a plan move resumes or stops.',
      verify: 'run `claude auth status` and a `-p` call with a logged-out scratch home; re-read titles.js auth regex',
    },
    {
      id: 'slash-rename',
      re: /^(?!\[).*\b(?:Changed|Renamed|Replaced|Removed)\b[^.]*`\/[\w-]+`[^.]*`\/[\w-]+`/,
      why: 'capabilities.js BUILTIN_COMMANDS lists the slash commands Harbor offers and sends; a renamed command is a menu row that no longer exists.',
      verify: 'node --test test/providers/capabilities.test.js; diff the registered commands of the old and new binary',
    },
    {
      id: 'input-keys',
      re: /\bafter Claude asks you a question\b|\bacting as keys\b|\btyping while "[^"]+" is selected\b|\bignoring your next message\b/i,
      why: 'The ask hook lane, typeInto and MENU_KEYS decide what a typed word or the next message does around a dialog. A change to what happens after a question, or to words read as keys, changes what Harbor must send and wait for.',
      verify: 'drive one AskUserQuestion batch and one plan approval on the new build (drive-ask-sheet-win.js)',
    },
    {
      id: 'print-mode',
      re: /`claude -p`|\bprint mode\b|\bnon-interactive (?:mode|runs?)\b/i,
      why: 'titles.js, usage.js, plan-usage.js and C:\\tools\\claude-worker call `claude -p` and read its exit status, blank lines and JSON. Exit status, an account stop, or an empty stdout changes what each of them concludes.',
      verify: 'run each caller once against a scratch home on the new build (titles, usage, claude-worker --resume)',
    },
    {
      id: 'install-script',
      re: /\bnpm \d+ installs?\b|\binstall script\b|\bpostinstall\b/i,
      why: 'cli-updates.js installs with `npm install -g`; a package manager that skips the install script leaves a launcher that does not run.',
      verify: 'install into a scratch prefix and run `claude --version` before touching the live prefix',
    },
    {
      id: 'shell-prompts',
      re: /\b(?:Bash|PowerShell) (?:commands? )?(?:to )?ask before\b|\.lnk\b|\bshortcuts?\b.*\bask\b/i,
      why: 'A shell command that now asks is a permission card the headless lanes must answer: the PermissionRequest auto-allow lane and claude-worker have no human to click it.',
      verify: 'replay the command on the new build with the hook lane on and off',
    },
    {
      id: 'mcp-cli',
      re: /\bclaude mcp (?:get|add|list|remove)\b/i,
      why: 'mcp-connections.js parses `claude mcp get` output (the Status line only) and harbor-mcp-login drives the add/auth commands.',
      verify: 'node --test test/providers/mcp-connections.test.js, then `claude mcp get <server>` on the new build',
    },
    {
      id: 'worktree-bash',
      re: /\bworktree sessions?\b[^.]*\bBash\b|\bBash\b[^.]*\bworktree\b/i,
      why: 'Lane workspaces are git worktrees; a Bash refusal inside one stops a lane worker.',
      verify: 'run one loop and one `source` command in a leased lane on the new build',
    },
    {
      id: 'session-titles',
      re: /\bautomatic session titles?\b|\bsession titles?\b/i,
      why: 'The rail reads ai-title transcript records and titles.js mints titles of its own; a change to how the CLI names sessions can duplicate or replace them.',
      verify: 'node --test test/providers/titles.test.js; compare an ai-title record from the new build',
    },
  ],
  codex: [
    { id: 'provider-limits', re: /API spend limit|monthly spend(?:ing)?|spending limit|rate limits reported by custom model providers/i,
      why: 'Compare provider-reported limits with the plan usage response.', verify: 'npm test -- plan-usage' },
    {
      id: 'rollout',
      re: /reasoning summaries in new chats|rollout|session_meta|item_completed|event_msg|response_item|compressed histor|\bcompaction\b|save completed speech to chat history/i,
      why: 'transcript.js applyCodexLine parses the rollout item stream. 0.147.0 moved the conversation once already and Harbor rendered empty windows over live sessions until it was found.',
      verify: 'npm test -- transcript',
    },
    {
      id: 'resume',
      re: /\bresum(?:e|ed|es|ing)\b|\bfork\b|--output-last-message|\bexec\b/i,
      why: 'bin/ai composes "codex resume ... <id>" for dead sessions and orchestration workers launch through codex exec.',
      verify: 'npm test -- providers',
    },
    {
      id: 'sandbox',
      re: /directories supplied with .?--add-dir|sandbox|approval|dangerously-bypass|permission/i,
      why: 'Each codex launch and resume passes a permission mode, the one picked or the one the session ran in (shared/codex-permission.cjs: --approve-for-me, -a and -s with approvals_reviewer=user, or the bypass flag), and any --add-dir. A renamed or gated flag or key stops the pane, or runs it with other permission than was chosen.',
      verify: 'npm test -- ai-launch-argv',
    },
    {
      id: 'config-toml',
      re: /config\.toml|CODEX_HOME|\bprofiles?\b|thread settings|configuration overrides|system proxy settings|--config\b|(?:^|\s|`)-c(?:\s|`|$)/i,
      why: 'A codex profile travels as CODEX_HOME, and ~/.codex/config.toml is the file that decides model, approvals and MCP for that home.',
      verify: 'npm test -- providers',
    },
    {
      id: 'models',
      re: /model providers under Sessions|Persistent reasoning options|models_cache|model picker|model catalog|model (list|id|name|slug)|default model|reasoning effort|model (?:was )?not found|\/model\b|\bGPT-\d/i,
      why: 'Harbor discovers codex models from models_cache.json for the new-session popover.',
      verify: 'npm test -- capabilities',
    },
    {
      id: 'visibility',
      // "Enabled fullscreen transcripts by default" (0.157.0) matched nothing
      // here, and it moved the whole pane onto the alternate screen.
      re: /features\.tui_workspace|terminal workspace|MCP status line selection|follow thread links|submit answer choices|custom status lines|review `\/diff` beside|configure Unicode keyboard shortcuts|search archived chats from the Agents overview|reopen saved local Codex conversations|switch between conversations, side chats|numeric counts .* in Vim mode|visibilit|\bTUI\b|session picker|agent command center|alternate screen|alt[- ]screen|full-?screen|scrollback|repaint|redraw|leader key|shortcut hints|transcript selection|Markdown.*async questions|\/keymap\b|\/presets\b|keyboard menu|\b(?:Kitty|Sixel)\b|inline image previews?|preview local image attachments|clickable transcript paths|Ctrl\+[LT]|\/agents\b|\bCloud (?:chats?|threads?|tasks?)\b|MCP footer|\/statusline\b|\bsidebars?\b|\bselect mode\b|Vim-style motions/i,
      why: 'The codex pane is read through the same pty screen model as claude; a TUI rewrite changes what Harbor sees. bin/ai pins tui.fullscreen_transcript=false so panes keep the inline transcript Harbor was proven against.',
      verify: 'npm test -- screen',
    },
    {
      id: 'memory',
      re: /\bmemory v\d|\bmemories\b|memory (?:import|consolidation|summary)/i,
      why: 'Codex memory generation can run background model work and write files in CODEX_HOME. Check feature and profile defaults, plan usage, and any import prompt before accepting a change.',
      verify: 'npm test -- plan-usage',
    },
    // 2026-09-25: codex 0.157.0 "Enabled automatic background-server startup"
    // and "migration prompts for older models" both matched NO flag, and they
    // were the two lines that mattered most in that release.
    {
      id: 'daemon',
      re: /background[- ]server|\bdaemon\b|app-server|auto-?start|self-?update|in-app update/i,
      why: 'Every Harbor codex pane runs --no-daemon: one pane, one process, one thread. The shared server copies codex into CODEX_HOME/packages, outlives the pane, keeps that copy after npm moves on, and can update itself.',
      verify: 'npm test -- ai-launch-argv',
    },
    {
      id: 'startup-screen',
      re: /migration (prompt|notice)|model migration|startup (prompt|screen|dialog)|onboarding|setup wizard|gcp_setup_wizard|Sign in another way|chat can.t resume|\brecovery (choice|prompt)s?\b|\bmodal\b/i,
      why: 'Harbor types into a codex pane once its screen settles. A startup screen that takes Enter eats that message: the model-migration screen also writes model = ... into config.toml. bin/ai acknowledges every migration models_cache.json lists; a new startup screen needs the same treatment.',
      verify: 'npm test -- ai-launch-argv',
    },
    {
      id: 'daybreak',
      re: /\bDaybreak\b|cyber[- ](?:policy|access)/i,
      why: 'Daybreak can open an enable picker after a cyber-policy refusal. Harbor sends pasted text followed by Enter, so launches and resumes pin its CLI controls off from 0.163.0.',
      verify: 'npm test -- ai-launch-argv',
    },
    {
      id: 'runtime',
      re: /attach recordings when using an audio-capable model|features\.image_generation_animation|(?:local|optional stdio|legacy) MCP servers|features\.multi_agent|waiting for MCP servers|plugin marketplace upgrades|identically named MCP servers|MCP OAuth credential races|enterprise MCP sign-in|code mode now uses gRPC|shares MCP connections|PreToolUse|smaller npm packages|plugin installs and updates|ships with ripgrep|Windows plugin installations|loading configured plugins|loading project instructions|standalone executor|release builds.*(?:Node\.js|Rust)|DotSlash manifests|Cargo packages shipped/i,
      why: 'Harbor launches the npm entry point under Node. Check package contents and disk growth, engine requirements, extra processes, hidden Windows launches and cleanup before installing.',
      verify: 'npm test -- cli-updates',
    },
    {
      id: 'composer',
      re: /clear context and implement|complete arguments for supported slash commands|restore Ctrl\+C and Ctrl\+D|switching between threads.*pending input|plugin mentions when recalling|\bsteer(?:s|ed|ing)?\b|follow-up.*responding|selectable safer follow-up|transcript selection|local image attachments.*compos|keep your drafts|leading `!`|\binterrupt(?:s|ed|ing)?\b|\bpast(?:e|es|ed|ing)\b|Ctrl\+V|Shift\+Insert|\/presets\b|keyboard menu|queued prompts?|\bselect mode\b/i,
      why: 'Harbor sends Codex text through bracketed paste then Enter, including during a working turn. Input routing, paste and interrupt changes can alter what that send does.',
      verify: 'npm test -- session-send',
    },
  ],
  cursor: [
    {
      id: 'resume',
      re: /--resume|--force|--trust|--print|\B-p\b|\byolo\b|workspace trust|auto-?update/i,
      why: 'bin/ai composes "cursor-agent --force --trust --disable-auto-update" (plus "--resume <id>"). --trust keeps the interactive Workspace Trust screen, whose first option takes Enter, from eating Harbor\'s first send; --disable-auto-update keeps a pane from installing the next build itself. An unknown option makes the pane exit on open.',
      verify: 'npm test -- ai-launch-argv',
    },
    {
      id: 'transcripts',
      re: /agent-transcripts|transcript|chat history|\bchats?\b/i,
      why: 'provider-history.js scans ~/.cursor/projects/*/agent-transcripts, and a durable id-to-cwd sidecar is the only thing that makes a dormant cursor session resumable.',
      verify: 'npm test -- provider-history',
    },
    {
      id: 'install-layout',
      re: /versions director|install (path|layout|location)|\.local\/bin|cursor-agent\.(cmd|ps1)/i,
      why: 'Harbor reads the installed version from the newest folder under cursor-agent/versions/, and on Windows bin/ai launches that folder\'s node.exe index.js directly (sessiond cannot run the .cmd/.ps1 handoff). A layout change breaks both.',
      verify: 'npm test -- ai-launch-argv',
    },
  ],
};

// ---------------------------------------------------------------------------
// Install method: HOW each CLI got onto this machine
// ---------------------------------------------------------------------------
//
// 2026-10-15 (the first macOS seat): the checker assumed every claude and codex
// was the npm package, so on a Mac whose codex is a Homebrew CASK
// (/opt/homebrew/bin/codex -> Caskroom/codex/<version>/bin/codex) Install would
// have run `npm install -g @openai/codex` and left a SECOND codex beside the one
// PATH actually runs, while the chip read a package.json nobody launches. The
// method is now read off the binary PATH resolves (realpath'd, the file a launch
// really execs), and the version read, the latest check and the upgrader all
// follow that method. A method Harbor cannot upgrade safely (Claude's native
// installer, anything unrecognised) is described, never "fixed" with npm.

const BIN_NAMES = { claude: 'claude', codex: 'codex', cursor: 'cursor-agent', gemini: 'agy' };
// The same exact pins model-catalog.js and codex-model-catalog.js honour.
// bin/harbor-bin.cjs providerBin() honours HARBOR_<PROVIDER>_BIN for every
// provider, so cursor's pin is read here too.
const BIN_PIN_ENV = { claude: 'HARBOR_CLAUDE_BIN', codex: 'HARBOR_CODEX_BIN', cursor: 'HARBOR_CURSOR_BIN' };

// Where `npm install -g` puts packages under a prefix: <prefix>\node_modules on
// win32, <prefix>/lib/node_modules everywhere else. Reading the win32 layout on
// macOS found nothing, so a Mac's npm claude always read as "not installed".
function npmModulesDir(prefix, platform = process.platform) {
  return platform === 'win32'
    ? path.join(prefix, 'node_modules')
    : path.join(prefix, 'lib', 'node_modules');
}

// cmd.exe reads these even in an argument Node passes through `cmd.exe /c`,
// and Node quotes an argument only when it holds a space or a quote, so a
// prefix like C:\Users\R&D\AppData\Roaming\npm split into a second command.
const WIN_CMD_META_RE = /[&|^<>()%"]/;

// Classify a resolved binary by its path alone (pure, so every shape is testable
// on any OS). `real` is the realpath of `bin`; both are consulted because a
// Homebrew or native-installer symlink names the method in its TARGET while a
// win32 npm shim names it in its own directory.
//
// THE PATH DECIDES WHAT HARBOR RUNS, SO A PATH IT DOES NOT KNOW RUNS NOTHING.
// `brew` is started from the prefix in the path, so only Homebrew's own three
// prefixes (and HOMEBREW_PREFIX) count, and a cask or formula must be a plain
// name, never something brew would read as an option.
const BREW_PREFIXES = new Set(['/opt/homebrew', '/usr/local', '/home/linuxbrew/.linuxbrew']);
const BREW_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9@._+-]*$/;
function classifyInstall(id, { bin = '', real = '', brewPrefix = process.env.HOMEBREW_PREFIX || null } = {}) {
  const pkg = PROVIDERS[id]?.pkg;
  const target = String(real || bin).replace(/\\/g, '/');
  const link = String(bin).replace(/\\/g, '/');
  // Homebrew is tested BEFORE the npm marker (2026-10-16): a formula that wraps
  // an npm package (Cellar/codex/<v>/libexec/lib/node_modules/@openai/codex/...)
  // read as npm with its keg's libexec as the prefix, and Install then ran
  // `npm install -g --prefix <keg>` straight over Homebrew's files. A Caskroom
  // path is always Homebrew's. A Cellar path is Homebrew's unless the keg is
  // node itself: a package `npm install -g` put under Homebrew node's own prefix
  // belongs to npm, which is what installed it. The same regexes match
  // /opt/homebrew, /usr/local and /home/linuxbrew/.linuxbrew.
  const cask = /^(.*)\/Caskroom\/([^/]+)\/([^/]+)\//.exec(target);
  const ours = (prefix, name) => (BREW_PREFIXES.has(prefix) || prefix === String(brewPrefix || '').replace(/\\/g, '/')) && BREW_NAME_RE.test(name);
  if (cask && !ours(cask[1], cask[2])) return { method: 'unknown' };
  if (cask) return { method: 'homebrew-cask', brewPrefix: cask[1], token: cask[2], version: cask[3] };
  const formula = /^(.*)\/Cellar\/([^/]+)\/([^/]+)\//.exec(target);
  if (formula && !/^node(@\d+)?$/.test(formula[2])) {
    if (!ours(formula[1], formula[2])) return { method: 'unknown' };
    // Cellar folders carry the formula revision (25.9.0_2); the version is the part before it.
    return { method: 'homebrew-formula', brewPrefix: formula[1], formula: formula[2], version: formula[3].replace(/_\d+$/, '') };
  }
  if (pkg) {
    const marker = `/node_modules/${pkg}/`;
    const at = target.indexOf(marker);
    if (at >= 0) {
      let prefix = target.slice(0, at);
      let layout = 'win32';
      if (prefix.endsWith('/lib')) { prefix = prefix.slice(0, -4); layout = 'posix'; }
      return { method: 'npm', prefix, layout, fromBin: true };
    }
  }
  if (id === 'claude') {
    // Claude's native installer: ~/.local/bin/claude -> ~/.local/share/claude/versions/<version>.
    const versioned = /\/\.local\/share\/claude\/versions\/([^/]+)$/.exec(target);
    if (versioned) return { method: 'native', version: versioned[1] };
    if (/\/\.local\/bin\/claude(\.exe)?$/i.test(link)) return { method: 'native', version: null };
  }
  return { method: 'unknown' };
}

// The serializable description the chip renders: what installed it, and either
// the exact upgrader Harbor will run or, when Harbor will not run one, how to.
const sameInstall = (a, b) => Boolean(a && b) && a.method === b.method && a.label === b.label && (a.back || null) === (b.back || null);

function describeInstall(id, how) {
  const label = PROVIDERS[id]?.label || id;
  if (!how) return null;
  if (how.method === 'antigravity') {
    return {
      method: 'antigravity',
      label: how.root,
      manual: how.pinned || !how.present,
      hint: how.pinned ? `HARBOR_AGY_BIN names the copy Harbor starts (${how.bin}). Change it there.`
        : how.present ? `Each version has a folder of its own in ${how.root}. Open Gemini windows keep the version they started with.` : null,
      back: how.back || null,
    };
  }
  if (how.method === 'npm') {
    return { method: 'npm', label: how.prefix ? `npm global (${how.prefix})` : 'npm global', manual: false, hint: null };
  }
  if (how.method === 'homebrew-cask' || how.method === 'homebrew-formula') {
    const cask = how.method === 'homebrew-cask';
    const name = cask ? how.token : how.formula;
    return {
      method: how.method,
      label: `Homebrew ${cask ? 'cask' : 'formula'} ${name}`,
      manual: false,
      hint: `Updates through Homebrew (brew upgrade ${cask ? '--cask ' : ''}${name}), never a second copy from npm.`,
    };
  }
  if (how.missing) {
    return {
      method: 'unknown',
      label: 'not found',
      manual: true,
      hint: `Harbor is set to launch ${label} from ${how.bin}, and nothing is there. Install it there, or choose another path in setup.`,
    };
  }
  if (how.method === 'cursor-agent') return { method: 'cursor-agent', label: 'cursor-agent installer', manual: false, hint: null };
  if (how.versionLocal) {
    return {
      method: 'unknown',
      label: 'one pinned build',
      manual: true,
      hint: `Harbor launches ${label} from ${how.bin}, one build inside cursor-agent's versions folder, which no update changes. Choose the cursor-agent launcher in setup to update it from here.`,
    };
  }
  if (how.method === 'native') {
    return {
      method: 'native',
      label: 'Claude native installer',
      manual: true,
      hint: `${label} is managed by its native installer${how.bin ? ` (${how.bin})` : ''}. Update it with "claude update" in a terminal; Harbor will not install a second copy with npm.`,
    };
  }
  return {
    method: 'unknown',
    label: 'unrecognised install',
    manual: true,
    hint: `Harbor cannot tell how ${label}${how.real || how.bin ? ` at ${how.real || how.bin}` : ''} was installed, so it will not install a second copy. Update it the way it was installed.`,
  };
}

function flagsFor(provider) {
  return [REVERTED_FLAG, USAGE_FLAG, FOOTPRINT_FLAG, ...(IMPACT_FLAGS[provider] || [])];
}

// Tag one note line with every flag it matches. Returns the flag descriptors
// without their regexes so the payload is structured-clonable over IPC.
function tagLine(provider, line) {
  const hits = flagsFor(provider).filter((flag) => flag.re.test(line));
  return {
    text: line,
    flags: hits.map(({ id, why, verify }) => ({ id, why, verify })),
  };
}

// ---------------------------------------------------------------------------
// Release-note parsing
// ---------------------------------------------------------------------------

// The claude CHANGELOG.md is "## <version>" sections, newest first, with "- "
// bullets. Returns [{ version, lines }] in file order.
function parseClaudeChangelog(markdown) {
  const sections = [];
  let current = null;
  for (const raw of String(markdown || '').split(/\r?\n/)) {
    const heading = /^##\s+v?([0-9][0-9A-Za-z.+-]*)\s*$/.exec(raw.trim());
    if (heading) {
      current = { version: heading[1], lines: [] };
      sections.push(current);
      continue;
    }
    if (!current) continue;
    const bullet = /^\s*[-*]\s+(.*\S)\s*$/.exec(raw);
    if (bullet) current.lines.push(bullet[1]);
  }
  return sections;
}

// GitHub releases for openai/codex. Tags are rust-v<version>; prereleases
// (0.154.0-alpha.N) and drafts are dropped because Harbor never installs one.
function parseCodexReleases(releases) {
  if (!Array.isArray(releases)) return [];
  return releases
    .filter((release) => release && !release.prerelease && !release.draft)
    .map((release) => {
      const tag = String(release.tag_name || '');
      const version = /^rust-v(.+)$/.exec(tag)?.[1] || null;
      if (!version) return null;
      const lines = [];
      for (const raw of String(release.body || '').split(/\r?\n/)) {
        const bullet = /^\s*[-*]\s+(.*\S)\s*$/.exec(raw);
        if (!bullet) continue;
        const text = bullet[1];
        // The auto-appended commit roll-up under "## Changelog" repeats every
        // bullet as "#42632 Fix ... @author"; it is noise beside the real notes.
        if (/^#\d+\s/.test(text)) continue;
        lines.push(text);
      }
      if (/^\s*Full Changelog:/m.test(release.body || '') && !lines.length) {
        lines.push('No release notes were published for this version.');
      }
      return { version, lines };
    })
    .filter(Boolean)
    .sort((a, b) => compareVersions(b.version, a.version));
}

// The sections strictly ABOVE installed and up to and including latest: the
// versions this click would actually cross. Newest first.
function sectionsBetween(sections, installed, latest) {
  return (sections || []).filter((section) => {
    if (!section?.version) return false;
    if (installed && compareVersions(section.version, installed) <= 0) return false;
    if (latest && compareVersions(section.version, latest) > 0) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Config snapshot and diff
// ---------------------------------------------------------------------------

// The files an update can quietly rewrite, per provider. The config HOMES are
// DISCOVERED on disk, never hardcoded: every `.claude*` directory beside the
// user's home is a claude config home and every `.codex*` a codex one, so the
// real set of profiles is found rather than named (which also keeps any one
// operator's private profile names out of the product source). Absent files are
// skipped by the caller; this is the CONFIG surface only, not the whole home
// (transcripts and caches are not settings).
// `named` is the homes Harbor itself is configured with for this provider: one
// can sit anywhere, under any folder name.
async function configTargets(provider, home, env, readdir, named = []) {
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  // One folder once, however it was spelled.
  const unique = (dirs) => [...new Map(dirs.filter(Boolean).map((dir) => {
    const resolved = path.resolve(dir);
    return [process.platform === 'win32' ? resolved.toLowerCase() : resolved, resolved];
  })).values()];
  const homeDirs = async (re) => {
    try {
      return (await readdir(home))
        .map((entry) => (typeof entry === 'string' ? entry : entry.name))
        .filter((name) => re.test(name));
    } catch {
      return [];
    }
  };
  if (provider === 'claude') {
    const out = [path.join(home, '.claude.json')];
    const found = (await homeDirs(/^\.claude(-[\w.-]+)?$/)).map((dir) => path.join(home, dir));
    for (const dir of unique([...found, ...named])) {
      out.push(path.join(dir, '.claude.json'));
      out.push(path.join(dir, 'settings.json'));
    }
    return out;
  }
  if (provider === 'codex') {
    const found = (await homeDirs(/^\.codex(-[\w.-]+)?$/)).map((dir) => path.join(home, dir));
    return unique([...found, env.CODEX_HOME, ...named]).map((dir) => path.join(dir, 'config.toml'));
  }
  if (provider === 'gemini') {
    return [path.join(home, '.harbor', 'gemini.json'), ...unique([home, ...named]).flatMap((dir) => [
      path.join(dir, '.gemini', 'antigravity-cli', 'settings.json'),
      ...['hooks.json', 'mcp_config.json', 'config.json'].map((name) => path.join(dir, '.gemini', 'config', name)),
    ])];
  }
  if (provider === 'cursor') {
    return [
      path.join(home, '.cursor', 'cli-config.json'),
      path.join(home, '.cursor', 'hooks.json'),
      path.join(home, '.cursor', 'argv.json'),
      path.join(local, 'cursor-agent', 'cursor-agent.ps1'),
    ];
  }
  return [];
}

// A snapshot copy is flattened to one filename per source so the directory is
// readable by eye; the manifest keeps the real path.
function snapshotName(source) {
  return source.replace(/[\\/:]+/g, '_').replace(/^_+/, '');
}

// Credential-shaped key names only. A bare "key" substring is too wide to be
// useful: half the interesting keys in a settings file end in "Key" and
// redacting them would turn the diff into a wall of "(redacted)".
const SECRET_KEY_RE = /^key$|^auth$|token|secret|password|passwd|credential|cookie|authorization|authentication|oauth|bearer|apikey|accesskey|privatekey|secretkey|clientsecret/;
// Whole objects that hold credentials even when their OWN key name does not read
// as one: an OAuth account, an env block, an MCP server definition. These are
// redacted wholesale so a nested token cannot ride out inside a truncated dump.
const SECRET_CONTAINER_RE = /^(oauthaccount|env|mcpservers?|apikeyhelper)$/;

const normalizeKey = (key) => String(key).toLowerCase().replace(/[^a-z]/g, '');

// Redact by key name at EVERY depth. The diff is a UI payload and .claude.json
// holds an OAuth account and MCP env blocks; before 2026-09-03 only the TOP
// level key was checked, so a top-level object whose own name was innocuous
// (oauthAccount, env) had its nested token JSON-dumped straight into the UI.
function redactDeep(key, value) {
  const normalized = normalizeKey(key);
  if (SECRET_KEY_RE.test(normalized) || SECRET_CONTAINER_RE.test(normalized)) return '(redacted)';
  if (Array.isArray(value)) return value.map((item) => redactDeep('', item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(k, v);
    return out;
  }
  return value;
}

function truncate(value, limit = 120) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text == null) return 'null';
  return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

// Values are redacted by KEY NAME at every depth before truncation. A config
// comparison must not become a credential viewer.
function renderValue(key, value) {
  return truncate(redactDeep(key, value));
}

function diffJson(beforeText, afterText) {
  let before;
  let after;
  try {
    before = JSON.parse(beforeText);
    after = JSON.parse(afterText);
  } catch {
    return null;
  }
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return null;
  const added = [];
  const removed = [];
  const changed = [];
  for (const key of Object.keys(after)) {
    if (!(key in before)) added.push({ key, value: renderValue(key, after[key]) });
    else if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      changed.push({ key, from: renderValue(key, before[key]), to: renderValue(key, after[key]) });
    }
  }
  for (const key of Object.keys(before)) {
    if (!(key in after)) removed.push({ key, value: renderValue(key, before[key]) });
  }
  return { kind: 'json', added, removed, changed };
}

function diffText(beforeText, afterText) {
  const lines = (text) => String(text).split(/\r?\n/).length;
  return {
    kind: 'text',
    changed: beforeText !== afterText,
    lineDelta: lines(afterText) - lines(beforeText),
  };
}

// ---------------------------------------------------------------------------
// The checker
// ---------------------------------------------------------------------------

function emptyProviderState(id) {
  return {
    id,
    label: PROVIDERS[id]?.label || id,
    installed: null,
    latest: null,
    source: PROVIDERS[id]?.source || null,
    checkedAt: null,
    dismissed: [],
    notes: null,
    flags: [],
    history: [],
    error: null,
  };
}

function emptyState() {
  const providers = {};
  for (const id of PROVIDER_IDS) providers[id] = emptyProviderState(id);
  return { checkedAt: null, providers };
}

/**
 * @param {object} options
 * @param {Function} [options.fetchImpl]  global fetch by default
 * @param {Function} [options.execFile]   promisified execFile(file, args, opts)
 * @param {Function} [options.readFile]   fsp.readFile
 * @param {Function} [options.writeFile]  fsp.writeFile
 * @param {Function} [options.mkdir]      fsp.mkdir
 * @param {Function} [options.readdir]    fsp.readdir (snapshot listing)
 * @param {object}   [options.env]
 * @param {Function} [options.configuredBin] (id) => config.providers.<id>.bin,
 *                                        read per resolve so a wizard save is
 *                                        seen; the launcher's own choice.
 * @param {Function} [options.configuredHomes] (id) => the config homes of that
 *                                        provider's profiles, for snapshots.
 * @param {Function} [options.homedir]
 * @param {Function} [options.now]
 * @param {string}   [options.stateFile]  defaults to ~/.harbor/cli-updates.json
 * @param {string}   [options.fixtureFile] HARBOR_CLI_UPDATES_FIXTURE, a prepared
 *                                        state used INSTEAD of the network so a
 *                                        drive can see the chip without one.
 * @param {Function} [options.log]
 * @param {string}   [options.execPath]   this process's binary (process.execPath)
 * @param {Function} [options.isFile]     sync path -> boolean, for the node.exe lookup
 */
function createCliUpdateChecker(options = {}) {
  const env = options.env || process.env;
  const homedir = options.homedir || (() => require('node:os').homedir());
  const fetchImpl = options.fetchImpl === undefined ? globalThis.fetch : options.fetchImpl;
  const now = options.now || (() => new Date());
  const log = options.log || (() => {});
  const fsp = require('node:fs/promises');
  const readFile = options.readFile || fsp.readFile;
  const writeFile = options.writeFile || fsp.writeFile;
  const mkdir = options.mkdir || fsp.mkdir;
  const readdir = options.readdir || fsp.readdir;
  const rename = options.rename || fsp.rename;
  const rmTree = options.rmTree || ((dir) => fsp.rm(dir, { recursive: true, force: true }));
  const parkedInUse = options.parkedInUse || (async (dir) => {
    const walk = async (d) => {
      for (const e of await fsp.readdir(d, { withFileTypes: true })) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) { if (await walk(f)) return true; continue; }
        if (!/\.(exe|dll|node)$/i.test(e.name)) continue;
        try { await (await fsp.open(f, 'r+')).close(); } catch (error) { if (error.code !== 'ENOENT') return true; }
      }
      return false;
    };
    return walk(dir);
  });
  const execFile = options.execFile || require('node:util').promisify(require('node:child_process').execFile);
  const execPath = options.execPath || process.execPath;
  const isFile = options.isFile || ((file) => { try { return require('node:fs').statSync(file).isFile(); } catch { return false; } });

  // The interpreter for a JavaScript bin entry (codex.js). Under Electron it is
  // NOT this process's own binary when a real node is on PATH (2026-10-24):
  // Electron is a GUI program, so run as Node it has no console, and the native
  // codex.exe that codex.js starts got a NEW, VISIBLE console window on Pat's
  // screen at the end of every Codex install (ConsoleSentinel logged it, chain
  // codex.exe <- electron.exe codex.js --version <- Harbor). A console node.exe
  // started with windowsHide gets a hidden console its child inherits. Electron
  // stays the last resort for a machine with no Node, as in bin/harbor-mcp-login.
  const jsRunner = () => {
    if (!/electron/i.test(path.basename(execPath))) return execPath;
    const exe = process.platform === 'win32' ? 'node.exe' : 'node';
    for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) {
      if (dir && isFile(path.join(dir, exe))) return path.join(dir, exe);
    }
    return execPath;
  };
  const platform = options.platform || process.platform;
  const realpath = options.realpath || fsp.realpath;

  // Shared app state lives at ~/.harbor on win32, deliberately outside
  // %APPDATA% (the MSIX virtualization rule); same home as config.json.
  const home = homedir();
  const stateFile = options.stateFile
    || env.HARBOR_CLI_UPDATES_FILE
    || path.join(home, '.harbor', 'cli-updates.json');
  const snapshotRoot = options.snapshotRoot
    || path.join(path.dirname(stateFile), 'cli-updates', 'snapshots');
  const fixtureFile = options.fixtureFile || env.HARBOR_CLI_UPDATES_FIXTURE || null;

  let state = emptyState();
  let loaded = false;
  let loading = null;
  const listeners = new Set();
  const installedListeners = new Set();
  const installOwners = new Set();
  const provisionalMissing = new Set();
  const installedRevisions = Object.fromEntries(PROVIDER_IDS.map((id) => [id, 0]));

  const emit = () => { for (const listener of listeners) { try { listener(state); } catch { /* a listener must not break a check */ } } };

  let persistence = Promise.resolve();
  const persist = () => {
    const content = `${JSON.stringify(state, (key, value) => (key === 'progress' ? undefined : value), 2)}\n`;
    persistence = persistence.then(async () => {
      try {
        await mkdir(path.dirname(stateFile), { recursive: true });
        await writeFile(stateFile, content);
      } catch (error) {
        log(`cli-updates: state write failed: ${error.message}`);
      }
    });
    return persistence;
  };

  const load = async () => {
    if (loaded) return state;
    if (loading) return loading;
    loading = (async () => {
      try {
        const parsed = JSON.parse(await readFile(stateFile, 'utf8'));
        const merged = emptyState();
        merged.checkedAt = parsed?.checkedAt || null;
        for (const id of PROVIDER_IDS) {
          const provider = { ...merged.providers[id], ...(parsed?.providers?.[id] || {}), id };
          // A persisted file can carry `dismissed: null` (or a non-array), which
          // would throw the moment dismiss() called .includes on it; coerce the
          // list-shaped fields back to arrays here (2026-09-03).
          provider.dismissed = Array.isArray(provider.dismissed) ? provider.dismissed : [];
          provider.history = Array.isArray(provider.history) ? provider.history : [];
          merged.providers[id] = provider;
        }
        state = merged;
      } catch {
        // No state yet, or a corrupt file. An empty state is always answerable.
        state = emptyState();
      }
      // 2026-09-20: persisted installed versions are evidence of a previous read,
      // not current truth. No caller or subscriber can see them before this read.
      await reconcileLocal(true);
      loaded = true;
      return state;
    })().finally(() => { loading = null; });
    return loading;
  };

  // Every network call gets a deadline. Without one, a single endpoint that
  // accepts the connection and never sends a body would hang the whole check
  // forever (the Promise.all below waits for every provider), so a wedged
  // registry could pin the checker on "Checking..." with no way out (2026-09-03).
  const FETCH_TIMEOUT_MS = 15_000;
  // The deadline covers fetching AND consuming the body. Clearing the timer once
  // headers arrive left a stalled body read hanging forever, pinning check() on
  // "Checking..." (2026-09-03 round-2 fix), so the consumer runs inside the
  // deadline and the timer is cleared only after the body is read.
  const fetchWithTimeout = async (url, init, consume) => {
    if (!fetchImpl) throw new Error('no fetch implementation');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      return await consume(response);
    } finally {
      clearTimeout(timer);
    }
  };

  const okOrThrow = (response) => {
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response;
  };

  const getJson = async (url, headers = {}) => fetchWithTimeout(
    url, { headers }, (response) => okOrThrow(response).json(),
  );

  const getText = async (url, headers = {}) => fetchWithTimeout(
    url, { headers }, (response) => okOrThrow(response).text(),
  );

  // npm global prefix. On win32 the answer is %APPDATA%\npm and asking npm
  // costs a process spawn for a constant, so the constant is used first and
  // `npm prefix -g` is only the fallback.
  const npmPrefix = async () => {
    if (env.HARBOR_NPM_PREFIX) return env.HARBOR_NPM_PREFIX;
    if (platform === 'win32' && env.APPDATA) return path.join(env.APPDATA, 'npm');
    try {
      const { stdout } = await execFile('npm', ['prefix', '-g'], { windowsHide: true, timeout: 20_000 });
      return String(stdout).trim();
    } catch {
      return null;
    }
  };

  // The binary a launch would actually exec, chosen in the order
  // bin/harbor-bin.cjs providerBin() chooses it: the HARBOR_<PROVIDER>_BIN pin,
  // then the path the setup wizard saved (config.providers.<id>.bin), then the
  // bare name on PATH (PATHEXT on win32). Before 2026-10-16 the configured path
  // was skipped, so with the wizard's ~/.npm-global/bin/codex saved and a cask
  // first on PATH, Install upgraded the cask and the npm copy Harbor launches
  // never moved. Realpath'd so a Homebrew or native-installer symlink reveals
  // what it points at. A file stat and a realpath, never a CLI start.
  const configuredBin = typeof options.configuredBin === 'function' ? options.configuredBin : () => null;
  const namedBin = (id) => {
    const pinned = BIN_PIN_ENV[id] ? String(env[BIN_PIN_ENV[id]] || '').trim() : '';
    if (pinned) return pinned;
    let configured = null;
    try { configured = configuredBin(id); } catch { /* an unreadable config is no configured path */ }
    configured = typeof configured === 'string' ? configured.trim() : '';
    return configured && configured !== BIN_NAMES[id] ? configured : null; // the bare name names no copy
  };
  const launchBinName = (id) => namedBin(id) || BIN_NAMES[id];
  const resolveBin = options.resolveBin || (async (id) => {
    const { executablePath } = require('../setup/executables.js');
    const bin = await executablePath(launchBinName(id), { env, platform });
    if (!bin) return null;
    let real = bin;
    try { real = await realpath(bin); } catch { /* a dangling link still names its method */ }
    return { bin, real };
  });

  const exists = async (file) => {
    try { await readFile(file, 'utf8'); return true; } catch { return false; }
  };

  // A launcher npm wrote is a small script that names its package. A package
  // that merely sits in the folder beside a program does not make npm its owner:
  // a standalone claude.exe next to an npm package would be left as it is while
  // the other copy was updated.
  const isNpmLauncher = async (bin, pkg) => {
    try {
      const text = String(await readFile(bin, 'utf8'));
      return text.length < 16 * 1024 && text.replace(/\\/g, '/').includes(`node_modules/${pkg}/`);
    } catch { return false; }
  };

  // Cursor's launcher is in its install folder on win32 and a link into it
  // elsewhere. Any other copy, whatever folder it sits in, is not one its
  // updater here moves.
  const ownCursor = (found) => {
    const flat = (file) => { const p = path.resolve(file); return platform === 'win32' ? p.toLowerCase() : p; };
    const root = `${flat(cursorRoot())}${path.sep}`;
    return [found.bin, found.real].some((file) => file && flat(file).startsWith(root));
  };

  // A launcher inside versions/<build>/ runs the node beside it (the first
  // branch of cursor-agent.ps1): it is that build whatever else the folder
  // holds, and Cursor's updater moves nothing it runs. Only the file that was
  // named or found is judged: the usual ~/.local/bin link resolves into a
  // version folder too.
  const pinnedCursor = (bin) => {
    const parts = path.relative(path.join(cursorRoot(), 'versions'), path.resolve(bin)).split(path.sep);
    return parts.length > 1 && CURSOR_VERSION_RE.test(parts[0]) ? parts[0] : null;
  };

  const gemini = createGeminiRelease({ env, home, platform, fsp: options.fsImpl || fsp, execFile, fetchImpl, configuredBin, log,
    arch: options.arch || process.arch, getJson: (url, headers) => getJson(url, headers), ...options.geminiRelease });

  // How this provider is installed, from the binary PATH resolves. The last
  // answer per provider is kept for installCommand(), which is synchronous.
  const lastHow = {};
  const detectInstall = async (id) => {
    let how;
    if (id === 'gemini') {
      how = await gemini.detect();
    } else if (id === 'cursor') {
      const named = namedBin(id);
      const found = await resolveBin(id).catch(() => null);
      const pinned = found ? pinnedCursor(found.bin) : null;
      // Nothing named and nothing on PATH: its install folder speaks for itself.
      how = pinned ? { method: 'unknown', bin: found.bin, real: found.real, version: pinned, versionLocal: true }
        : (!named && !found) || (found && ownCursor(found)) ? { method: 'cursor-agent', ...(found ? { bin: found.bin } : {}) } : { method: 'unknown', bin: found?.bin || named, real: found?.real, missing: !found };
    } else if (env.HARBOR_NPM_PREFIX) {
      // An explicit prefix pin (harnesses, and an operator who means it).
      how = { method: 'npm', prefix: env.HARBOR_NPM_PREFIX, pinned: true };
    } else {
      const found = await resolveBin(id).catch(() => null);
      if (!found && namedBin(id)) {
        // The copy Harbor was told to launch is not there. Another copy npm may
        // have is not it, so nothing is offered for that one.
        how = { method: 'unknown', bin: namedBin(id), missing: true };
      } else if (!found) {
        // Nothing on PATH: the pre-2026-10-15 answer, the npm global prefix.
        how = { method: 'npm', prefix: await npmPrefix() };
      } else {
        how = { ...classifyInstall(id, { ...found, brewPrefix: env.HOMEBREW_PREFIX || null }), bin: found.bin, real: found.real };
        // A copy inside a PROJECT's node_modules (its .bin folder first on PATH)
        // is that project's dependency: a global install would never update it.
        if (how.method === 'npm' && ((platform !== 'win32' && how.layout === 'win32')
          || (platform === 'win32' && await exists(path.join(how.prefix, 'package.json'))))) {
          how = { method: 'unknown', bin: found.bin, real: found.real };
        } else if (how.method === 'npm') {
          how.prefix = platform === 'win32' ? how.prefix.replace(/\//g, '\\') : how.prefix;
        } else if (how.method === 'unknown') {
          // A win32 npm shim (%APPDATA%\npm\codex.cmd) is a file, not a link,
          // and a POSIX one can be a copy: a script that names the package beside
          // its prefix is what proves npm owns it.
          const dir = path.dirname(found.bin);
          const prefix = platform === 'win32' ? dir : path.dirname(dir);
          if (await exists(path.join(npmModulesDir(prefix, platform), ...PROVIDERS[id].pkg.split('/'), 'package.json'))
            && await isNpmLauncher(found.bin, PROVIDERS[id].pkg)) {
            how = { method: 'npm', prefix, fromBin: true, bin: found.bin, real: found.real };
          }
        } else if (how.method === 'native' && !how.version) {
          how.version = await newestNativeClaude();
        }
      }
    }
    lastHow[id] = how;
    return how;
  };

  // A native claude whose binary is a copy, not a link (win32): the installer's
  // newest versions/ entry is the one ~/.local/bin was refreshed from.
  const newestNativeClaude = async () => {
    try {
      const names = (await readdir(path.join(home, '.local', 'share', 'claude', 'versions')))
        .map((entry) => (typeof entry === 'string' ? entry : entry.name))
        .filter((name) => SAFE_VERSION_RE.test(name))
        .sort(compareVersions);
      return names.length ? names[names.length - 1] : null;
    } catch {
      return null;
    }
  };

  // Installed version WITHOUT running the CLI: the package.json the global
  // install left on disk. Spawning `claude --version` at boot costs seconds
  // and starts the very process Harbor is trying not to disturb.
  const installedNpm = async (pkg, knownPrefix) => {
    const prefix = knownPrefix || await npmPrefix();
    if (!prefix) return null;
    const file = path.join(npmModulesDir(prefix, platform), ...pkg.split('/'), 'package.json');
    try {
      return JSON.parse(await readFile(file, 'utf8'))?.version || null;
    } catch {
      return null;
    }
  };

  // NPM PARKS A REPLACED PACKAGE IT CANNOT DELETE, ALWAYS UNDER THE SAME NAME
  // (2026-10-31). On Windows a running pane holds files inside the old package,
  // so npm renames it to @scope/.<name>-<8 characters> and never comes back for
  // it (452 MB of an old Codex sat there for days). That name is derived, not
  // random: the next install parks the current package under the SAME name,
  // finds it taken by files still in use, and fails EBUSY (the 2026-10-31 Codex
  // install failed twice that way until the old copy was renamed). So this runs
  // BEFORE every npm install, and again after it. A parked copy no running
  // program uses is deleted. One still in use (an .exe, .dll or .node inside
  // cannot be opened for writing) is never touched inside, because its pane may
  // still start programs from it; it is only renamed to a fresh parked name,
  // which frees npm's name, and is named in the history entry until a later
  // install finds it free. Only that exact shape in the package's own scope
  // folder is touched.
  const sweepParkedPackages = async (id, how) => {
    const out = { removed: [], kept: [] };
    if (how && how.method !== 'npm') return out;
    const prefix = how?.prefix || await npmPrefix();
    const [scope, name] = String(PROVIDERS[id]?.pkg || '').split('/');
    if (!prefix || !scope?.startsWith('@') || !name) return out;
    const dir = path.join(npmModulesDir(prefix, platform), scope);
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const parked = new RegExp(`^\\.${escaped}-[A-Za-z0-9]{8}$`);
    let names = [];
    try { names = await readdir(dir); } catch { return out; }
    for (const entry of names.filter((n) => parked.test(n))) {
      const full = path.join(dir, entry);
      try {
        if (await parkedInUse(full)) {
          const fresh = `.${name}-${require('node:crypto').randomBytes(6).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x').slice(0, 8)}`;
          await rename(full, path.join(dir, fresh));
          out.kept.push(fresh);
          continue;
        }
        await rmTree(full);
        out.removed.push(entry);
      } catch {
        out.kept.push(entry);
      }
    }
    return out;
  };

  // What `<bin> --version` must answer for the install to count: the provider's
  // own signature AND the exact target (the 2026-10-03 contract).
  const versionMatches = (id, stdout, expected) => {
    const output = String(stdout || '').trim();
    const match = id === 'claude'
      ? /^(\S+) \(Claude Code\)$/.exec(output)
      : /^codex-cli (\S+)$/.exec(output);
    return match?.[1] === expected;
  };

  // Only an explicit install probes the executable. Package metadata can be
  // current while a failed native download leaves an unusable placeholder.
  // Follow this package's bin entry, never an older executable found on PATH.
  const verifyNpmExecutable = async (id, expected, knownPrefix) => {
    try {
      const prefix = knownPrefix || await npmPrefix();
      if (!prefix) throw new Error('npm prefix unavailable');
      const root = path.resolve(npmModulesDir(prefix, platform), ...PROVIDERS[id].pkg.split('/'));
      const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
      const entry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[id];
      if (!entry) throw new Error('package has no bin entry');
      const binary = path.resolve(root, entry);
      if (!binary.startsWith(root + path.sep)) throw new Error('bin entry is outside its package');
      const javascript = /\.[cm]?js$/i.test(binary);
      const runner = javascript ? jsRunner() : binary;
      const asNode = javascript && runner === execPath;
      const result = await execFile(runner,
        javascript ? [binary, '--version'] : ['--version'], {
          windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024,
          env: { ...env, ...(asNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
        });
      if (!versionMatches(id, result?.stdout, expected)) throw new Error(`version response did not identify ${id} ${expected}`);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `${id} executable verification failed: ${error.message}` };
    }
  };

  // A Homebrew install has no package bin entry: probe the binary PATH resolves
  // NOW (the upgrade relinks it), under the same deadline and hidden window.
  const verifyBinaryExecutable = async (id, expected) => {
    try {
      const found = await resolveBin(id);
      if (!found) throw new Error(`${BIN_NAMES[id]} is no longer on PATH`);
      const result = await execFile(found.real || found.bin, ['--version'], {
        windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024, env,
      });
      if (!versionMatches(id, result?.stdout, expected)) throw new Error(`version response did not identify ${id} ${expected}`);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `${id} executable verification failed: ${error.message}` };
    }
  };

  const verifyExecutable = (id, expected, how) => {
    if (!how || how.method === 'npm') return verifyNpmExecutable(id, expected, how?.prefix);
    if (how.method === 'homebrew-cask' || how.method === 'homebrew-formula') return verifyBinaryExecutable(id, expected);
    return Promise.resolve({ ok: true });
  };

  const CURSOR_VERSION_RE = /^\d{4}\.\d{1,2}\.\d{1,2}(-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/;

  // Cursor's installer keeps its builds under %LOCALAPPDATA%\cursor-agent on
  // win32 and ~/.local/share/cursor-agent elsewhere (its install.sh).
  const cursorRoot = () => env.HARBOR_CURSOR_AGENT_DIR
    || (platform === 'win32'
      ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'cursor-agent')
      : path.join(home, '.local', 'share', 'cursor-agent'));

  // The cursor launcher picks the newest folder under versions/, so that IS the
  // installed version (see cursor-agent.ps1).
  const installedCursor = async () => {
    try {
      const entries = await readdir(path.join(cursorRoot(), 'versions'));
      const names = entries
        .map((entry) => (typeof entry === 'string' ? entry : entry.name))
        .filter((name) => CURSOR_VERSION_RE.test(name))
        .sort(compareVersions);
      return names.length ? names[names.length - 1] : null;
    } catch {
      return null;
    }
  };

  // The installed version, read the way its install method lays it out.
  // Homebrew and the native installer name the version in the path itself.
  const installedFor = async (id, how) => {
    if (how.method === 'cursor-agent') return installedCursor();
    if (how.method === 'npm') return installedNpm(PROVIDERS[id].pkg, how.prefix);
    if (how.version && SAFE_VERSION_RE.test(how.version)) return how.version;
    return null;
  };

  const readInstalled = async (id) => installedFor(id, await detectInstall(id));

  // Keep the chip's description of the install method current. Returns true
  // when it changed, so a reconcile knows to push.
  const recordInstallMethod = (id) => {
    const next = describeInstall(id, lastHow[id]);
    const provider = state.providers[id];
    // Same method and location: keep what the last check added (the upstream note).
    if (!next || sameInstall(provider.install, next)) return false;
    provider.install = next;
    return true;
  };

  const clearSettledNotes = (provider) => {
    if (!isNewer(provider.latest, provider.installed)) {
      provider.notes = null;
      provider.flags = [];
    } else if (provider.notes?.sections) {
      provider.notes = { ...provider.notes, sections: sectionsBetween(provider.notes.sections, provider.installed, provider.latest) };
      const matched = new Set();
      for (const section of provider.notes.sections) {
        for (const line of section.lines || []) {
          for (const flag of flagsFor(provider.id)) if (flag.re.test(line)) matched.add(flag.id);
        }
      }
      provider.flags = [...matched];
    }
  };

  const installedChanged = (id, installed, source = 'external') => {
    if (installed !== null) provisionalMissing.delete(id);
    const provider = state.providers[id];
    const from = provider.installed;
    if (from === installed) return;
    installedRevisions[id] += 1;
    provider.installed = installed;
    clearSettledNotes(provider);
    // An initial discovery or an unreadable installation is not an install.
    if (source === 'external' && from && installed) {
      provider.history = [{ from, to: installed, at: now().toISOString(), ok: true,
        source, snapshot: null }, ...provider.history].slice(0, 20);
    }
    for (const listener of installedListeners) {
      try { listener({ provider: id, from, installed, source }); }
      catch (error) { log(`cli-updates: installed listener failed: ${error.message}`); }
    }
  };

  let lastReconcile = -Infinity;
  let reconciling = null;
  const reconcileLocal = async (force = false) => {
    // Fixtures are complete simulated installations; never mix in real homes.
    if (fixtureFile || env.HARBOR_E2E === '1') return state;
    if (reconciling) return reconciling;
    if (!force && now().getTime() - lastReconcile < 30000) return state;
    reconciling = (async () => {
      const revisions = { ...installedRevisions };
      const versions = await Promise.all(PROVIDER_IDS.map((id) => installOwners.has(id) ? undefined : readInstalled(id)));
      let changed = false;
      for (let i = 0; i < PROVIDER_IDS.length; i += 1) {
        const id = PROVIDER_IDS[i];
        // 2026-09-20: a slow sibling read must not commit a sample taken before
        // an install. Its owner records the final disk version and attribution.
        if (versions[i] === undefined || installOwners.has(id) || revisions[id] !== installedRevisions[id]) continue;
        // 2026-09-20: npm briefly removes package.json while replacing a global
        // install. Preserve its version until a separate reconcile also misses
        // it; a successful read, even unchanged, breaks the missing-read streak.
        if (versions[i] === null && state.providers[id].installed) {
          if (!provisionalMissing.has(id)) {
            provisionalMissing.add(id);
            continue;
          }
        }
        provisionalMissing.delete(id);
        // Beside its version, never ahead of it: a new way of installing with the
        // old version still shown would describe a copy that is not there.
        if (recordInstallMethod(id)) changed = true;
        if (state.providers[id].installed !== versions[i]) {
          installedChanged(id, versions[i]);
          changed = true;
        }
      }
      lastReconcile = now().getTime();
      if (changed) { await persist(); emit(); }
      return state;
    })().finally(() => { reconciling = null; });
    return reconciling;
  };

  const reconcile = async ({ force = false } = {}) => {
    await load();
    return reconcileLocal(force);
  };

  const latestNpm = async (pkg) => {
    const body = await getJson(`${NPM_REGISTRY}/${pkg}/latest`);
    // A 200 with no usable version is a FAILED check, not "no update": throwing
    // lets checkProvider preserve the last-known latest instead of dropping it.
    if (!body?.version) throw new Error(`npm returned no version for ${pkg}`);
    return body.version;
  };

  const latestCursor = async () => {
    const body = await fetchWithTimeout(
      CURSOR_LATEST_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1' },
        body: JSON.stringify({ channel: 'prod' }),
      },
      (response) => okOrThrow(response).json(),
    );
    if (!body?.version) throw new Error('cursor endpoint returned no version');
    return body.version;
  };

  // Homebrew's own answer, from its LOCAL index: the version `brew upgrade`
  // would install right now, which is the only honest install target for a
  // brew-owned CLI. HOMEBREW_NO_AUTO_UPDATE keeps a check from turning into a
  // `brew update` (network, minutes, and it rewrites the user's taps); the
  // index refreshes whenever the user runs brew themselves. Same deadline and
  // hidden-window posture as every other spawn here.
  const brewEnv = () => ({
    ...env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ENV_HINTS: '1', HOMEBREW_NO_COLOR: '1',
  });
  const brewBin = (how) => path.join(how.brewPrefix, 'bin', 'brew');
  const latestBrew = async (how) => {
    const cask = how.method === 'homebrew-cask';
    const { stdout } = await execFile(brewBin(how), ['info', '--json=v2', ...(cask ? ['--cask', how.token] : [how.formula])], {
      windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, env: brewEnv(),
    });
    const body = JSON.parse(String(stdout || '{}'));
    const version = cask ? body?.casks?.[0]?.version : body?.formulae?.[0]?.versions?.stable;
    if (!version) throw new Error(`Homebrew returned no version for ${cask ? how.token : how.formula}`);
    return String(version);
  };

  const latestFor = (id, how) => {
    if (id === 'gemini') return gemini.latest();
    if (id === 'cursor') return latestCursor();
    if (how.method === 'homebrew-cask' || how.method === 'homebrew-formula') return latestBrew(how);
    return latestNpm(PROVIDERS[id].pkg);
  };

  // Release notes are BEST EFFORT and never hide an update: a GitHub rate limit
  // (403/429) or an unreachable changelog answers "notes unavailable" while the
  // version comparison stands on its own.
  const fetchNotes = async (id, installed, latest) => {
    if (!installed || !latest || !isNewer(latest, installed)) return null;
    try {
      if (id === 'claude') {
        const markdown = await getText(CLAUDE_CHANGELOG_URL);
        const sections = sectionsBetween(parseClaudeChangelog(markdown), installed, latest);
        return { fetchedFor: latest, sections };
      }
      if (id === 'gemini') return { fetchedFor: latest, sections: sectionsBetween(await gemini.notes(installed), installed, latest) };
      if (id === 'codex') {
        const versions = new Map();
        for (let page = 1; ; page++) {
          const url = CODEX_RELEASES_URL + '?per_page=40' + (page === 1 ? '' : '&page=' + page);
          const releases = await getJson(url, { Accept: 'application/vnd.github+json' });
          const parsed = parseCodexReleases(releases);
          for (const section of sectionsBetween(parsed, installed, latest)) versions.set(section.version, section);
          if (releases.length < 40 || parsed.some(section => compareVersions(section.version, installed) <= 0)) break;
        }
        // GitHub omitted the published 0.176.0 even from a complete traversal.
        // Check holes below each known patch against the release's own endpoint.
        const latestPatch = new Map();
        for (const version of [...versions.keys(), latest]) {
          const match = /^(\d+\.\d+)\.(\d+)$/.exec(version);
          if (match) latestPatch.set(match[1], Math.max(latestPatch.get(match[1]) || 0, Number(match[2])));
        }
        let complete = true;
        for (const [minor, highest] of latestPatch) {
          const first = installed.startsWith(minor + '.') ? Number.parseInt(installed.split('.')[2], 10) : 0;
          for (let patch = first; patch <= highest; patch++) {
            const version = minor + '.' + patch;
            if (versions.has(version) || !isNewer(version, installed)) continue;
            try {
              const release = await getJson(CODEX_RELEASES_URL + '/tags/rust-v' + version);
              const [section] = parseCodexReleases([release]);
              if (section?.version === version) versions.set(version, section);
            } catch (error) {
              if (error.status === 404) continue;
              complete = false;
              break;
            }
          }
          if (!complete) break;
        }
        const sections = [...versions.values()].sort((a, b) => compareVersions(b.version, a.version));
        return { fetchedFor: latest, sections, paginated: complete };
      }
      return {
        fetchedFor: latest,
        sections: [],
        unavailable: 'Cursor publishes no machine-readable release notes for the agent CLI.',
      };
    } catch (error) {
      const rateLimited = error.status === 403 || error.status === 429;
      return {
        fetchedFor: latest,
        sections: [],
        unavailable: rateLimited
          ? 'Release notes are rate limited right now; the version difference above is still real.'
          : `Release notes could not be fetched: ${error.message}`,
      };
    }
  };

  const checkProvider = async (id) => {
    const previous = state.providers[id] || emptyProviderState(id);
    const provider = PROVIDERS[id];
    const next = { ...previous, id, label: provider.label, source: provider.source, error: null };
    let how = { method: id === 'cursor' ? 'cursor-agent' : id === 'gemini' ? 'antigravity' : 'npm' };
    try {
      how = await detectInstall(id);
      next.installed = await installedFor(id, how);
    } catch (error) {
      next.installed = null;
      next.error = `installed version unreadable: ${error.message}`;
    }
    next.install = describeInstall(id, how);
    try {
      next.latest = await latestFor(id, how);
      next.latestStale = false;
      // Harbor reads Gemini's screen for its cards and for the message box, and Google redraws it often.
      if (id === 'gemini' && next.install?.hint && isNewer(next.latest, GEMINI_TRIED_ON) && isNewer(next.latest, next.installed)) {
        next.install = { ...next.install, untried: `Harbor's cards for Gemini were tried on versions up to ${GEMINI_TRIED_ON}. On ${next.latest} a card may be missed.${next.install.manual ? '' : ' You can switch back here while the previous copy is installed.'}` };
      }
      // Brew's index can trail the upstream release by hours. Say so instead of
      // offering a target brew cannot install yet (best effort, never fatal).
      if ((how.method === 'homebrew-cask' || how.method === 'homebrew-formula') && provider.pkg) {
        const upstream = await latestNpm(provider.pkg).catch(() => null);
        if (upstream && isNewer(upstream, next.latest) && next.install) {
          next.install = {
            ...next.install,
            upstream,
            hint: `${next.install.hint} ${upstream} is released upstream but Homebrew's index lists ${next.latest}; running "brew update" refreshes it.`,
          };
        }
      }
    } catch (error) {
      // Keep the last KNOWN latest so an offline or rate-limited check does not
      // erase an update the user already saw and make the chip vanish; mark it
      // stale rather than dropping the signal (2026-09-03).
      next.latest = previous.latest || null;
      next.latestStale = Boolean(previous.latest);
      next.error = `latest version unknown: ${error.message}`;
    }
    next.checkedAt = now().toISOString();
    // Only refetch notes when the target version moved; the changelog for a
    // version already described has not changed.
    if (isNewer(next.latest, next.installed)) {
      if (previous.installed !== next.installed || previous.notes?.fetchedFor !== next.latest || (id === 'codex' && !previous.notes?.paginated) || !previous.notes?.sections?.length) {
        next.notes = await fetchNotes(id, next.installed, next.latest);
      }
    } else {
      next.notes = null;
    }
    const matched = new Set();
    for (const section of next.notes?.sections || []) {
      for (const line of section.lines) {
        for (const flag of flagsFor(id)) if (flag.re.test(line)) matched.add(flag.id);
      }
    }
    next.flags = [...matched];
    return next;
  };

  // Every provider is checked independently and one failure never sinks the
  // others; this is the model-catalog posture, per provider.
  const runCheck = async () => {
    await load();
    // Kill switch and E2E isolation are hard, on the on-demand IPC too, not just
    // at boot: a disabled checker must never reach the network, and under E2E the
    // only network-shaped path is a prepared fixture (2026-09-03).
    if (env.HARBOR_NO_UPDATE_CHECK === '1') return state;
    if (fixtureFile) {
      try {
        const parsed = JSON.parse(await readFile(fixtureFile, 'utf8'));
        const merged = emptyState();
        for (const id of PROVIDER_IDS) {
          merged.providers[id] = { ...merged.providers[id], ...(parsed?.providers?.[id] || {}), id };
        }
        merged.checkedAt = parsed?.checkedAt || now().toISOString();
        state = merged;
        await persist();
        emit();
        return state;
      } catch (error) {
        // Fail CLOSED: a bad fixture path must not silently become a real network
        // check (that is how an E2E run reaches the internet by accident).
        log(`cli-updates: fixture unreadable (${error.message}); not falling through to the network`);
        return state;
      }
    }
    if (env.HARBOR_E2E === '1') return state;
    const results = await Promise.all(PROVIDER_IDS.map(async (id) => {
      try {
        return await checkProvider(id);
      } catch (error) {
        log(`cli-updates: ${id} check failed: ${error.message}`);
        return { ...(state.providers[id] || emptyProviderState(id)), error: error.message, checkedAt: now().toISOString() };
      }
    }));
    // A network request can span an external install or a click. Re-read local
    // truth at commit time so its old installed snapshot can never win.
    await reconcileLocal(true);
    const providers = {};
    for (const result of results) {
      // Preserve any install history or dismissal that landed WHILE the check was
      // in flight: the fetched result carries only the version, notes and flags
      // fields, and replacing the whole provider would regress a concurrent
      // install() or dismiss() (2026-09-03 round-2 fix).
      const live = state.providers[result.id] || emptyProviderState(result.id);
      providers[result.id] = {
        ...result, installed: live.installed, history: live.history, dismissed: live.dismissed, install: sameInstall(result.install, live.install) ? result.install : live.install ?? result.install,
      };
      clearSettledNotes(providers[result.id]);
    }
    state = { checkedAt: now().toISOString(), providers };
    await persist();
    emit();
    return state;
  };

  // Coalesce concurrent checks: the boot timer, the 6-hour interval and a manual
  // "Check now" can overlap, and running them at once wastes calls and lets a
  // slower one's earlier snapshot overwrite a newer result (2026-09-03).
  let inFlightCheck = null;
  const check = async () => {
    if (inFlightCheck) return inFlightCheck;
    inFlightCheck = runCheck().finally(() => { inFlightCheck = null; });
    return inFlightCheck;
  };

  const dismiss = async (id, version) => {
    await load();
    const provider = state.providers[id];
    if (!provider) return { ok: false, reason: `unknown provider: ${id}` };
    if (!version) return { ok: false, reason: 'no version to skip' };
    const dismissed = Array.isArray(provider.dismissed) ? provider.dismissed : [];
    if (!dismissed.includes(version)) provider.dismissed = [...dismissed, version];
    await persist();
    emit();
    return { ok: true, dismissed: provider.dismissed };
  };

  // ---- config snapshot / diff / restore -----------------------------------

  const targetsFor = (id) => configTargets(id, home, env, readdir, options.configuredHomes?.(id) || []);

  const snapshotConfig = async (id, { from, to } = {}) => {
    await load();
    if (!PROVIDERS[id]) return { ok: false, reason: `unknown provider: ${id}` };
    const stamp = now().toISOString().replace(/[:.]/g, '-');
    const label = `${stamp}-${from || 'unknown'}-to-${to || 'unknown'}`;
    const dir = path.join(snapshotRoot, id, label);
    // 0700/0600: a config file can hold OAuth material, so its copy must be no
    // more readable than the original. Windows ignores the POSIX bits (the
    // profile ACL already contains this), but the copy is correct if the code
    // ever runs on POSIX.
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const files = [];
    for (const source of await targetsFor(id)) {
      let content;
      try {
        content = await readFile(source, 'utf8');
      } catch (error) {
        // Only a genuinely ABSENT file is skipped. A permission or I/O failure
        // means we could NOT capture a config that exists, so it must fail the
        // whole snapshot (and abort the install), never pass as "no config yet"
        // and leave that file with no rollback point (2026-09-03 round-2 fix).
        if (error && error.code === 'ENOENT') continue;
        throw error;
      }
      const name = snapshotName(source);
      await writeFile(path.join(dir, name), content, { mode: 0o600 });
      files.push({ source, name });
    }
    await writeFile(
      path.join(dir, 'manifest.json'),
      `${JSON.stringify({ provider: id, id: label, from: from || null, to: to || null, at: now().toISOString(), files }, null, 2)}\n`,
      { mode: 0o600 },
    );
    return { ok: true, id: label, dir, files: files.map((entry) => entry.source) };
  };

  const listSnapshots = async (id) => {
    try {
      const entries = await readdir(path.join(snapshotRoot, id));
      return entries
        .map((entry) => (typeof entry === 'string' ? entry : entry.name))
        .sort();
    } catch {
      return [];
    }
  };

  // Runnable AT ANY TIME, on purpose: a CLI usually rewrites its config on the
  // FIRST RUN after an update, not during the install, so "did this update
  // change my settings" is a question asked hours later.
  const configDiff = async (id, snapshotId) => {
    if (!PROVIDERS[id]) return { ok: false, reason: `unknown provider: ${id}` };
    const snapshots = await listSnapshots(id);
    const chosen = snapshotId || snapshots[snapshots.length - 1];
    if (!chosen) return { ok: false, reason: 'no config snapshot has been taken for this CLI yet' };
    // A snapshot id names a directory under snapshotRoot/<id>; a caller-supplied
    // id with ".." or a separator would escape the store, so it must be a plain
    // basename that is actually in the listing (2026-09-03).
    if (path.basename(chosen) !== chosen || !snapshots.includes(chosen)) {
      return { ok: false, reason: `unknown config snapshot: ${chosen}` };
    }
    const dir = path.join(snapshotRoot, id, chosen);
    let manifest;
    try {
      manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
    } catch (error) {
      return { ok: false, reason: `snapshot manifest unreadable: ${error.message}` };
    }
    const files = [];
    for (const entry of manifest.files || []) {
      let before;
      let after;
      // A manifest is written by snapshotConfig, but a tampered one must not let
      // entry.name escape the snapshot dir with ".." (2026-09-03 round-2).
      if (path.basename(String(entry.name || '')) !== entry.name) {
        files.push({ source: entry.source, error: 'refused an out-of-bounds snapshot entry' });
        continue;
      }
      try {
        before = await readFile(path.join(dir, entry.name), 'utf8');
      } catch (error) {
        files.push({ source: entry.source, error: `snapshot copy unreadable: ${error.message}` });
        continue;
      }
      try {
        after = await readFile(entry.source, 'utf8');
      } catch {
        files.push({ source: entry.source, missing: true });
        continue;
      }
      const json = entry.source.endsWith('.json') ? diffJson(before, after) : null;
      files.push({ source: entry.source, diff: json || diffText(before, after) });
    }
    const changedCount = files.filter((file) => (
      file.missing
      || (file.diff?.kind === 'text' && file.diff.changed)
      || (file.diff?.kind === 'json' && (file.diff.added.length || file.diff.removed.length || file.diff.changed.length))
    )).length;
    return { ok: true, snapshotId: chosen, takenAt: manifest.at || null, from: manifest.from || null, to: manifest.to || null, files, changedCount };
  };

  // Explicit only. Nothing calls this on its own, and the UI confirms first.
  const restoreConfig = async (id, snapshotId) => {
    if (!PROVIDERS[id]) return { ok: false, reason: `unknown provider: ${id}` };
    const snapshots = await listSnapshots(id);
    const chosen = snapshotId || snapshots[snapshots.length - 1];
    if (!chosen) return { ok: false, reason: 'no config snapshot to restore' };
    if (path.basename(chosen) !== chosen || !snapshots.includes(chosen)) {
      return { ok: false, reason: `unknown config snapshot: ${chosen}` };
    }
    const dir = path.join(snapshotRoot, id, chosen);
    let manifest;
    try {
      manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
    } catch (error) {
      return { ok: false, reason: `snapshot manifest unreadable: ${error.message}` };
    }
    const restored = [];
    const failed = [];
    const homeRoot = path.resolve(home) + path.sep;
    const known = new Set((await targetsFor(id)).map((file) => path.resolve(file)));
    for (const entry of manifest.files || []) {
      // Restore WRITES to entry.source, so a tampered manifest is a write-anywhere
      // primitive unless both the snapshot copy name is a basename and the
      // destination stays inside the user home (2026-09-03 round-2) or is one of
      // the config files a snapshot reads now.
      const dest = path.resolve(String(entry.source || ''));
      if (path.basename(String(entry.name || '')) !== entry.name || !(dest.startsWith(homeRoot) || known.has(dest))) {
        failed.push({ source: entry.source, reason: 'refused an out-of-bounds snapshot entry' });
        continue;
      }
      try {
        const content = await readFile(path.join(dir, entry.name), 'utf8');
        // 0600 so a restored credential-bearing file (a deleted .claude.json
        // recreated here) is never world-readable on POSIX (2026-09-03).
        await writeFile(entry.source, content, { mode: 0o600 });
        restored.push(entry.source);
      } catch (error) {
        failed.push({ source: entry.source, reason: error.message });
      }
    }
    return { ok: failed.length === 0, snapshotId: chosen, restored, failed };
  };

  // ---- install ------------------------------------------------------------

  // The argv for a manual install. Exposed so the UI can SHOW the command it is
  // about to run, and so the test can assert on it without spawning anything.
  // The argv follows the install METHOD (detectInstall): npm for an npm
  // package, `brew upgrade` for a Homebrew one, cursor's own updater for
  // cursor. A method Harbor will not upgrade answers null; runInstall then says
  // how instead of installing a second copy.
  const installCommand = (id, version, how = lastHow[id]) => {
    const provider = PROVIDERS[id];
    if (!provider) return null;
    const method = how?.method || (id === 'cursor' ? 'cursor-agent' : id === 'gemini' ? 'antigravity' : 'npm');
    if (method === 'antigravity') {
      if (!how?.present || how.pinned) return null;
      return { file: 'Harbor', args: ['puts', version, 'in', path.join(how.root, version)], run: (onProgress) => gemini.install(version, { onProgress }) };
    }
    if (method === 'npm') {
      const spec = `${provider.pkg}@${version}`;
      // The prefix that was inspected is always named, so the new version lands
      // in the copy that was read and will be verified, whatever prefix the npm
      // on PATH is set to (Homebrew's node keeps its own; a user can move theirs).
      const prefixDir = how?.prefix || null;
      // A folder holding a character cmd.exe acts on (a user folder like R&D)
      // cannot go on its command line, so npm is handed it in its environment,
      // which outranks every .npmrc.
      if (prefixDir && platform === 'win32' && WIN_CMD_META_RE.test(prefixDir)) {
        return { file: 'cmd.exe', args: ['/c', 'npm', 'install', '-g', spec], env: { npm_config_prefix: prefixDir } };
      }
      const prefix = prefixDir ? ['--prefix', prefixDir] : [];
      // execFile cannot launch npm.cmd directly on win32 (Node refuses .cmd
      // without a shell), and shell:true would put a remote version string
      // through a command line. cmd.exe /c with an argv array is neither.
      return platform === 'win32'
        ? { file: 'cmd.exe', args: ['/c', 'npm', 'install', '-g', ...prefix, spec] }
        : { file: 'npm', args: ['install', '-g', ...prefix, spec] };
    }
    if (method === 'homebrew-cask') return { file: brewBin(how), args: ['upgrade', '--cask', how.token] };
    if (method === 'homebrew-formula') return { file: brewBin(how), args: ['upgrade', how.formula] };
    if (method === 'cursor-agent') {
      // Cursor is not on npm; its own `update` subcommand IS its installer.
      // Its launcher sits in the install root on win32 and in ~/.local/bin elsewhere.
      const launcher = platform === 'win32'
        ? path.join(cursorRoot(), 'cursor-agent.cmd')
        : how?.bin || path.join(home, '.local', 'bin', 'cursor-agent');
      return cliCommand(launcher, ['update'], platform);
    }
    return null;
  };

  // Never called by a timer, a boot path, or a check. Only ever by an explicit
  // click, which is the whole point of this feature.
  const runInstall = async (id, version) => {
    await load();
    const provider = PROVIDERS[id];
    if (!provider) return { ok: false, reason: `unknown provider: ${id}` };
    const target = version || state.providers[id]?.latest;
    if (!target) return { ok: false, reason: 'no target version' };
    if (!SAFE_VERSION_RE.test(target)) return { ok: false, reason: `refusing an unsafe version string: ${target}` };
    // Ignore the throttle at a click: the watcher may have installed seconds ago.
    await reconcileLocal(true);
    const how = await detectInstall(id);
    const observedFrom = await installedFor(id, how);
    const from = observedFrom || state.providers[id].installed || null;
    const changedBeforeClick = observedFrom !== null && state.providers[id].installed !== observedFrom;
    if (observedFrom !== null) installedChanged(id, observedFrom);
    if (changedBeforeClick) { await persist(); emit(); }
    if (observedFrom === target) {
      const verified = await verifyExecutable(id, target, how);
      if (verified.ok) {
        await persist();
        emit();
        return { ok: true, alreadyInstalled: true, installed: from, target, output: 'Already installed' };
      }
      // A retry repairs a partial install instead of trusting the same metadata.
    }

    // A copy Harbor cannot upgrade in place is described, never duplicated:
    // `npm install -g` beside a native or unrecognised install leaves two CLIs
    // and a chip that reads the one nobody launches (2026-10-15).
    const command = installCommand(id, target, how);
    if (!command) {
      const described = describeInstall(id, how);
      return { ok: false, manual: true, target, installed: from, reason: described?.hint || `Harbor cannot upgrade this ${provider.label} install.` };
    }
    // `brew upgrade` takes whatever the local index names and cannot pin a
    // version, so the click must still be for exactly that version: a target
    // reviewed against another source (or an index refreshed since) is refused.
    if (how.method === 'homebrew-cask' || how.method === 'homebrew-formula') {
      const brewTarget = await latestBrew(how).catch((error) => ({ error }));
      if (typeof brewTarget !== 'string') {
        return { ok: false, target, reason: `Homebrew could not say what it would install: ${brewTarget.error?.message || 'unknown'}` };
      }
      if (compareVersions(brewTarget, target) !== 0) {
        return { ok: false, target, reason: `Homebrew would install ${brewTarget}, not the reviewed ${target}. Check again, then install.` };
      }
    }

    const snapshot = await snapshotConfig(id, { from, to: target }).catch((error) => (
      { ok: false, reason: error.message }
    ));
    // No rollback point, no install. The entire reason this feature exists is so
    // an update that rewrites a config can be undone; installing without a good
    // snapshot would remove exactly that safety (2026-09-03). A snapshot of a CLI
    // that has no config yet still succeeds with zero files, so this only stops a
    // genuine snapshot failure.
    if (!snapshot?.ok) {
      return {
        ok: false,
        target,
        reason: `config snapshot failed, so the install was not run (no rollback point): ${snapshot?.reason || 'unknown'}`,
      };
    }

    // Free npm's parking name first (see sweepParkedPackages).
    const parkedBefore = provider.source === 'npm' ? await sweepParkedPackages(id, how).catch(() => null) : null;
    let output = '';
    let ok = false;
    let error = null;
    // A download of 330 MB: how far it is, once a second, for whoever is looking. Never saved.
    let toldAt = 0;
    const onProgress = ({ received, total }) => {
      if (Date.now() - toldAt < 1000) return;
      toldAt = Date.now();
      state.providers[id] = { ...state.providers[id], progress: { received, total } };
      emit();
    };
    try {
      const result = command.run ? await command.run(onProgress).then(() => null) : await execFile(command.file, command.args, {
        windowsHide: true,
        timeout: 10 * 60 * 1000,
        maxBuffer: 8 * 1024 * 1024,
        // cursor-agent deletes an API-key sign-in on any run that does not pass the key.
        // No `brew update` mid-install: it could move the target past the review.
        ...(id === 'cursor' ? { env: cursorAuthEnv(env, { home, platform }) }
          : how.method === 'homebrew-cask' || how.method === 'homebrew-formula' ? { env: brewEnv() }
            : command.env ? { env: { ...env, ...command.env } } : {}),
      });
      output = `${result?.stdout || ''}${result?.stderr || ''}`;
      ok = true;
    } catch (spawnError) {
      output = `${spawnError?.stdout || ''}${spawnError?.stderr || ''}`;
      error = spawnError?.message || String(spawnError);
    }

    let installed = null;
    try {
      // Re-detect: an upgrade relinks the binary (a new Caskroom folder).
      installed = await readInstalled(id);
    } catch { /* the re-read is best effort; the history entry still lands */ }
    // The install "worked" when the version on disk actually moved to the target.
    // npm can exit 0 and leave the old tree (a shim, a permission fault), and
    // cursor's own updater can install a version OTHER than the one reviewed; the
    // disk is the honest answer for every provider (2026-09-03). compareVersions
    // treats two same-day cursor builds as equal, so a rebuild is never a false
    // failure. An updater that exited 0 but whose on-disk version cannot even be
    // READ is a failure too, not a silent success on the stale cached version.
    if (ok && !installed) {
      ok = false;
      error = error || 'the updater exited cleanly but the installed version could not be read from disk';
    } else if (ok && installed && compareVersions(installed, target) !== 0) {
      ok = false;
      error = error || `the updater exited cleanly but ${installed} is installed, not ${target}`;
    }
    if (ok && id !== 'cursor') {
      const verified = await verifyExecutable(id, target, lastHow[id] || how);
      ok = verified.ok;
      if (!ok) error = verified.error;
    }
    const parkedAfter = ok && provider.source === 'npm' ? await sweepParkedPackages(id, how).catch(() => null) : null;
    const parked = parkedBefore || parkedAfter ? { removed: [...(parkedBefore?.removed || []), ...(parkedAfter?.removed || [])], kept: parkedAfter ? parkedAfter.kept : (parkedBefore?.kept || []) } : null;

    // A successful entry names the build actually on disk. cursor-agent update
    // always takes Cursor's newest build, so a same-day rebuild published after
    // the review lands instead of the reviewed one (2026-10-01: 14929f9 reviewed,
    // e373342 installed); the entry keeps the request beside it, never in place of it.
    const entry = {
      from, to: ok && installed ? installed : target, at: now().toISOString(), ok, source: 'harbor', error: error || null, snapshot: snapshot?.id || null,
      ...(ok && installed && installed !== target ? { requested: target } : {}),
      ...(parked && (parked.removed.length || parked.kept.length) ? { parked } : {}),
    };
    installedChanged(id, installed, 'harbor');
    recordInstallMethod(id);
    const { progress: _done, ...current } = state.providers[id] || emptyProviderState(id);
    state.providers[id] = {
      ...current,
      installed,
      history: [entry, ...(current.history || [])].slice(0, 20),
      error: ok ? null : (error || current.error),
    };
    await persist();
    emit();

    const tail = String(output).split(/\r?\n/).filter(Boolean).slice(-12).join('\n');
    return {
      ok,
      installed: state.providers[id].installed,
      target,
      error: error || null,
      snapshotId: snapshot?.id || null,
      output: tail,
      command: `${command.file} ${command.args.join(' ')}`,
    };
  };

  const install = async (id, version) => {
    await load();
    if (installOwners.has(id)) return { ok: false, reason: 'an install is already in progress for this provider' };
    installOwners.add(id);
    // Invalidate any local read sampled before this install acquired ownership.
    installedRevisions[id] = (installedRevisions[id] || 0) + 1;
    try { return await runInstall(id, version); }
    finally { installOwners.delete(id); }
  };

  // The note lines this update would cross, each already tagged with the Harbor
  // contracts it touches.
  const releaseNotes = async (id) => {
    await load();
    const provider = state.providers[id];
    if (!provider) return { ok: false, reason: `unknown provider: ${id}` };
    const sections = (provider.notes?.sections || []).map((section) => ({
      version: section.version,
      lines: section.lines.map((line) => tagLine(id, line)),
    }));
    const verify = [];
    for (const section of sections) {
      for (const line of section.lines) {
        for (const flag of line.flags) if (!verify.some((v) => v.id === flag.id)) verify.push(flag);
      }
    }
    return {
      ok: true,
      provider: id,
      installed: provider.installed,
      latest: provider.latest,
      unavailable: provider.notes?.unavailable || null,
      sections,
      verify,
    };
  };

  return {
    check,
    reconcile,
    state: async () => {
      await load();
      await reconcileLocal();
      return state;
    },
    dismiss,
    install,
    installCommand,
    releaseNotes,
    snapshotConfig,
    listSnapshots,
    configDiff,
    restoreConfig,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    onInstalledChanged: (listener) => { installedListeners.add(listener); return () => installedListeners.delete(listener); },
    stateFile,
    snapshotRoot,
  };
}

// Which providers have an update the user has not skipped. The chip's count.
function pendingUpdates(state) {
  const providers = state?.providers || {};
  return PROVIDER_IDS
    .map((id) => providers[id])
    .filter((provider) => (
      provider
      && isNewer(provider.latest, provider.installed)
      && !(provider.dismissed || []).includes(provider.latest)
    ));
}

module.exports = {
  createCliUpdateChecker,
  compareVersions,
  isNewer,
  parseClaudeChangelog,
  parseCodexReleases,
  sectionsBetween,
  tagLine,
  flagsFor,
  configTargets,
  classifyInstall,
  describeInstall,
  npmModulesDir,
  diffJson,
  diffText,
  pendingUpdates,
  PROVIDER_IDS,
  PROVIDERS,
  IMPACT_FLAGS,
  REVERTED_FLAG,
};
