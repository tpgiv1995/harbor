'use strict';

const LOCAL_ONLY = new Set([
  'new-session:recent', 'daemon:details',
  // Reads this computer's programs, and closes one.
  'hidden-programs:look', 'hidden-programs:stop',
  'session:message-path', 'session:folder-facts',
  'session:later',
  'session:edit-send', 'session:move-send', 'session:take-back', 'session:side-question', 'session:screen',
  'panel:read',
  'transcript:messages', 'transcript:earlier', 'transcript:step', 'transcript:select',
  // The team chart (2026-11-02): read on the desktop only (the phone has no
  // Orch browser), and its pins are files in this machine's cache dir.
  'orchestration:team', 'orchestration:team-watch', 'orchestration:team-unwatch',
  'orchestration:team-pins', 'orchestration:team-get-pin', 'orchestration:team-pin', 'orchestration:team-unpin',
  // Claude's composer suggestion for the desktop command bar's Tab-to-accept.
  // The phone has no use for it, so it never leaves this machine.
  'session:suggestion',
  // The rail's copied resume command, on this machine's clipboard only.
  'session:resume-mode',
  // Account usage is shown only in the desktop title bar.
  'usage:get-plans',
  // The heavy-lifting setting beside it decides whether Claude sessions may
  // spend GPT seats, so only the desktop reads or changes it.
  'usage:get-lean',
  'usage:set-lean',
  'window:minimize',
  'window:toggle-maximize',
  'window:close',
  'window:is-maximized',
  'window:get-bounds',
  'window:set-bounds',
  'window:menu-action',
  // Opens a board in its own OS window: creates a local BrowserWindow, touches
  // nothing remote, so it is local-only like its window: siblings.
  'window:open-board',
  'taskbar-badge:set',
  // Which windows notify is this desktop's own affair.
  'notify:muted',
  'pick-files',
  'pick-folder',
  'project-icons:reveal',
  'tasks:reveal',
  'artifacts:open-external',
  'artifacts:show-in-folder',
  'clipboard:read-image',
  'clipboard:save-image',
  // Reads a pasted image back off local disk for the composer's preview.
  // Local-only for the same reason its two siblings are: it touches this
  // machine's filesystem and clipboard, and the phone has no composer chip.
  'clipboard:image-data-uri',
  'clipboard:write-formatted',
  // Puts a rendered PNG on THIS machine's clipboard (the board's Copy as PNG and
  // Copy as image). Local-only for the same reason as its siblings: a remote
  // client has no clipboard here to write to.
  'clipboard:write-image',
  'context-menu:add-to-dictionary',
  'context-menu:edit-action',
  'context-menu:replace-misspelling',
  'context-menu:spell-status',
  'setup:login',
  'setup:gemini-hook',
  'setup:pick-folder',
  'setup:save-preferences',
  'setup:symlink-apply',
  // Reclassified 2026-08-30 (same latent shape as the 2026-08-08 terminal:*
  // reclassification). The e2e:* family is only wired under HARBOR_E2E=1 in the
  // Electron app and has no headless handlers, so this was latent rather than
  // live — but remote-safe meant a future "drive the gate from my phone"
  // would have inherited no-auth access to quitting the app and rewriting
  // test fixtures. Local-only: a phone has no e2e surface.
  // Connections (Harbor's own /mcp, 2026-10-24): each one runs the Claude CLI
  // on this machine for one of its config homes, opens this machine's browser,
  // or types into a local session, so none of them leaves this machine.
  'connections:list',
  'connections:sign-in',
  'connections:cancel',
  'connections:sign-out',
  'connections:act',
  'connections:jobs',
  'connections:open-url',
  'e2e:get-launch-calls',
  'e2e:set-link',
  'e2e:set-ask-transcript',
  'e2e:emit-launched',
  'e2e:get-metrics',
  'e2e:mark-interactive',
  'e2e:quit',
  'e2e:session-owner-pid',

  // CLI update checker (2026-09-03). These three act on THIS machine's
  // installed software and its config files, so the phone must not reach them
  // at all rather than reach them with a token: 'install' runs a global package
  // install, 'config-diff' reads ~/.claude.json and friends, and
  // 'restore-config' writes them back. Local-only is the stronger refusal
  // (harbor-server rejects the method outright), and a phone has no install
  // surface to want. The read-only pair and the two state mutators are
  // classified with their own kind below.
  'cli-updates:install',
  'cli-updates:config-diff',
  'cli-updates:restore-config',
]);

const MUTATING = new Set([
  'panel:point',
  // Answering or declining a question writes the file bin/harbor-ask-hook
  // turns into the tool's own input: a state change for that session, and
  // deliberately reachable from the phone (a question that waits is exactly
  // what a phone should be able to answer).
  'ask:answer',
  'ask:decline',
  'resume-session',
  'session:takeover',
  'new-session',
  'workflow:run',
  'session:send',
  'session:menu-answer',
  'session:interrupt',
  // Types the ctrl+x ctrl+s chord into a live pty, so it is authenticated like
  // every other path that reaches a pane's keys.
  'session:send-now',
  'session:rename',
  'session:delete',
  'session:set-rail-promoted',
  'worker:close',
  'terminal:send-input',
  'orchestration:kickoff-research',
  'orchestration:kickoff-execute',
  'tasks:mutate',
  'notes:mutate',
  'whiteboard:write',
  'whiteboard:create',
  'whiteboard:rename',
  'whiteboard:delete',
  'setup:save',
  'voice:token',
  'whisper:transcribe',
  'upload:image',
  // Both were REMOTE_SAFE until 2026-08-07, and both are implemented in the
  // headless composition, so both were reachable over the network with no
  // token at all.
  //
  // 'capabilities:cycle-permission-mode' is the more serious of the two: it
  // ends in terminalBridge.sendInput(paneId, '\x1b[Z'), i.e. it types Shift+Tab
  // into a live session's pty. That is the SAME primitive as
  // 'terminal:send-input', which was correctly authenticated all along. Walking
  // the cycle far enough lands a running session in bypass-permissions mode,
  // which is exactly the confirmation gate a human was relying on. Any RPC path
  // that reaches sendInput, however indirectly, has to be authenticated.
  //
  // 'session:cancel-send' drops a message the user has already queued. Read-only
  // it is not.
  'capabilities:cycle-permission-mode',
  'session:cancel-send',

  // Reclassified 2026-08-08. docs/SECURITY-MOBILE.md described 'remote-safe' as
  // "read-only phone operations", and these were not read-only. The doc was the
  // thing a reader could disprove in one grep, but the classification was the
  // actual defect.
  //
  // Each of these reaches real state:
  //   session:menu-state  -> sessionSend.getMenu -> terminalBridge.ensureDialogSize,
  //                          which attaches a control child and resizes a live
  //                          pty to 120x60 so a dialog fits. Deliberate, and not
  //                          something an unauthenticated caller may trigger.
  //   pane:focus          -> focusWorkspace/focusPane, moving focus in the live
  //                          multiplexer and taking exclusive pane control.
  //   daemon:retry        -> app.relaunch(); app.exit(0). A remote restart.
  //   artifacts:thumb     -> spawns pdftoppm/ffmpeg/an offscreen capture.
  //
  // The phone is unaffected: it never calls three of them, it calls
  // session:menu-state only after connecting with a token, and it already
  // depends on nine other mutating methods, so an unauthenticated phone was
  // never a working configuration.
  'session:menu-state',
  'pane:focus',
  'daemon:retry',
  'artifacts:thumb',

  // Not implemented in the headless composition today, so this is latent rather
  // than live, but every one of them creates or tears down a live pane, tab or
  // workspace. Classified now so a future "close this tab from my phone" cannot
  // silently inherit no-auth access to closing the user's workspaces.
  'terminal:set-visible-panes',
  'terminal:focus-pane',
  'terminal:blur-pane',
  'terminal:resize-pane',
  'terminal:focus-workspace',
  'terminal:create-workspace',
  'terminal:close-workspace',
  'terminal:focus-tab',
  'terminal:create-tab',
  'terminal:close-tab',
  'terminal:rename-tab',

  // Both write state and reach the network: 'check' hits the npm registry,
  // GitHub and the cursor endpoint and rewrites ~/.harbor/cli-updates.json,
  // and 'dismiss' records a skipped version. Neither is read-only.
  'cli-updates:check',
  'cli-updates:dismiss',
]);

// Fail CLOSED. Until 2026-07-31 `capability` was computed with 'remote-safe' as
// the implicit fallback for anything absent from the two sets above, which is
// the wrong polarity for an authentication boundary: a method added later with
// no thought given to it became network-reachable by default. Membership is now
// explicit on all three sides and buildCapability throws on anything that is not
// in exactly one, so the failure mode is a build error rather than a quiet hole.
const REMOTE_SAFE = new Set([
  'sidebar:get-state', 'daemon:get-banner',
  'session:preview', 'session:send-queue',
  'session:workflow-runs', 'new-session:options', 'new-session:folder',
  'transcript:open', 'transcript:close', 'transcript:run', 'transcript:plan', 'links:get', 'usage:get-all',
  // The commit meter: four system-wide numbers, nothing per session.
  'system-memory:get',
  // The pending question set from the hook lane: a read of what is waiting.
  'ask:list',
  'accounts:read-emails', 'artifacts:list',
  'project-icons:list', 'tasks:read', 'notes:read', 'capabilities:get',
  'whiteboard:list', 'whiteboard:read',
  'capabilities:permission-mode',
  // Reads of the already-computed update state and its tagged release notes.
  // No install, no config file, no network of their own.
  'cli-updates:get-state', 'cli-updates:notes',
  'terminal:get-state',
  'orchestration:get-data', 'orchestration:list-runs', 'orchestration:list-delegations', 'orchestration:list-sub-sessions', 'orchestration:get-session', 'orchestration:watch', 'orchestration:unwatch',
  'orchestration:watch-summaries', 'orchestration:unwatch-summaries',
  'orchestration:session-preview', 'perf:stall', 'diag:input',
  'setup:state', 'setup:detect', 'setup:read-home', 'setup:catalog',
  'setup:preview', 'setup:symlink-plan',
  // The window header's live working meter (tokens and elapsed time Claude's
  // status line shows mid-turn), parsed off the pane. Read-only and numbers
  // only; local-only until 2026-10-11, when the phone header began showing it
  // (Pat: the phone was not showing session facts such as context use).
  'session:work-meter',
  // Lists the realtime voice names. Read-only, mints nothing, costs nothing.
  // voice:token and whisper:transcribe are deliberately NOT here: one mints an
  // OpenAI credential and the other spends money, so both are authenticated.
  'voice:voices',
]);

function buildCapability(method) {
  const hits = [
    MUTATING.has(method) && 'mutating',
    LOCAL_ONLY.has(method) && 'local-only',
    REMOTE_SAFE.has(method) && 'remote-safe',
  ].filter(Boolean);
  if (hits.length !== 1) {
    throw new Error(
      `rpc/channels: '${method}' is in ${hits.length} capability sets (${hits.join(', ') || 'none'}). `
      + 'Every method must be in exactly one. Unclassified is not remote-safe.',
    );
  }
  return hits[0];
}

const SEND_METHODS = new Set([
  'window:minimize',
  'window:toggle-maximize',
  'window:close',
  'perf:stall',
  'window:set-bounds',
  'window:menu-action',
  'taskbar-badge:set',
  'diag:input',
]);

const METHOD_NAMES = [
  'panel:point',
  'session:message-path', 'session:folder-facts',
  'session:later',
  'session:edit-send', 'session:move-send', 'session:take-back', 'session:side-question', 'session:screen',
  'panel:read',
  'transcript:messages', 'transcript:earlier', 'transcript:step', 'transcript:select',
  'sidebar:get-state',
  'daemon:get-banner',
  'new-session:recent', 'daemon:details',
  'daemon:retry',
  'window:minimize',
  'window:toggle-maximize',
  'window:close',
  'perf:stall',
  'window:is-maximized',
  'window:get-bounds',
  'window:set-bounds',
  'window:menu-action',
  'window:open-board',
  'taskbar-badge:set',
  'notify:muted',
  'e2e:get-launch-calls',
  'e2e:get-metrics',
  'e2e:mark-interactive',
  'e2e:session-owner-pid',
  'e2e:set-link',
  'e2e:set-ask-transcript',
  'e2e:emit-launched',
  'e2e:quit',
  'pane:focus',
  'resume-session',
  'session:takeover',
  'session:preview',
  'new-session',
  'workflow:run',
  'new-session:options',
  'new-session:folder',
  'transcript:open',
  'transcript:run',
  'transcript:plan',
  'transcript:close',
  'session:send',
  'session:menu-state',
  'session:resume-mode',
  'session:suggestion',
  'session:work-meter',
  'session:menu-answer',
  'session:send-queue',
  'session:cancel-send',
  'session:interrupt',
  'session:send-now',
  'session:rename',
  'session:delete',
  'session:set-rail-promoted',
  'capabilities:get',
  'capabilities:permission-mode',
  'capabilities:cycle-permission-mode',
  'connections:list',
  'connections:sign-in',
  'connections:cancel',
  'connections:sign-out',
  'connections:act',
  'connections:jobs',
  'connections:open-url',
  'cli-updates:get-state',
  'cli-updates:check',
  'cli-updates:notes',
  'cli-updates:install',
  'cli-updates:dismiss',
  'cli-updates:config-diff',
  'cli-updates:restore-config',
  'links:get',
  'diag:input',
  'worker:close',
  'pick-files',
  'usage:get-all',
  'usage:get-plans',
  'usage:get-lean',
  'usage:set-lean',
  'system-memory:get',
  'hidden-programs:look',
  'hidden-programs:stop',
  'ask:list',
  'ask:answer',
  'ask:decline',
  'accounts:read-emails',
  'pick-folder',
  'terminal:get-state',
  'terminal:set-visible-panes',
  'terminal:focus-pane',
  'terminal:blur-pane',
  'terminal:send-input',
  'terminal:resize-pane',
  'terminal:focus-workspace',
  'terminal:create-workspace',
  'terminal:close-workspace',
  'terminal:focus-tab',
  'terminal:create-tab',
  'terminal:close-tab',
  'terminal:rename-tab',
  'orchestration:watch-summaries',
  'orchestration:unwatch-summaries',
  'orchestration:team',
  'orchestration:team-watch',
  'orchestration:team-unwatch',
  'orchestration:team-pins',
  'orchestration:team-get-pin',
  'orchestration:team-pin',
  'orchestration:team-unpin',
  'orchestration:list-runs',
  'orchestration:list-delegations', 'orchestration:list-sub-sessions', 'orchestration:get-session',
  'orchestration:get-data',
  'orchestration:watch',
  'orchestration:unwatch',
  'orchestration:kickoff-research',
  'orchestration:kickoff-execute',
  'orchestration:session-preview',
  'session:workflow-runs',
  'artifacts:thumb',
  'project-icons:list',
  'project-icons:reveal',
  'tasks:read',
  'tasks:mutate',
  'tasks:reveal',
  'notes:read',
  'notes:mutate',
  'whiteboard:list',
  'whiteboard:read',
  'whiteboard:write',
  'whiteboard:create',
  'whiteboard:rename',
  'whiteboard:delete',
  'artifacts:list',
  'artifacts:open-external',
  'artifacts:show-in-folder',
  'clipboard:read-image',
  'clipboard:save-image',
  'clipboard:image-data-uri',
  'clipboard:write-formatted',
  'clipboard:write-image',
  'context-menu:add-to-dictionary',
  'context-menu:edit-action',
  'context-menu:replace-misspelling',
  'context-menu:spell-status',
  'setup:catalog',
  'setup:gemini-hook',
  'setup:detect',
  'setup:login',
  'setup:pick-folder',
  'setup:preview',
  'setup:read-home',
  'setup:save',
  'setup:save-preferences',
  'setup:state',
  'setup:symlink-apply',
  'setup:symlink-plan',
  'voice:token',
  'voice:voices',
  'whisper:transcribe',
  'upload:image',
];

const METHOD_CHANNELS = Object.freeze(METHOD_NAMES.map((method) => Object.freeze({
  method,
  capability: buildCapability(method),
  ipc: SEND_METHODS.has(method) ? 'send' : 'invoke',
})));

const PUSH_CHANNELS = Object.freeze([
  'panel:changed', 'panel:preview',
  'later:changed',
  'preferences:changed',
  'app:update-available',
  'cli-updates:changed',
  'connections:update',
  'provider-models:changed',
  'context-menu:show',
  'daemon:banner',
  'links:update',
  'orchestration:summaries',
  'orchestration:update',
  'orchestration:team-update',
  'project-icons:update',
  'screen:changed',
  'send:status',
  'session:launched',
  'session:reveal',
  'setup:open',
  'sidebar:update',
  'tasks:changed',
  'notes:changed',
  'terminal:backfill',
  'terminal:control-state',
  'terminal:frame',
  'terminal:reset',
  'terminal:update',
  'transcript:update',
  'usage:update',
  'system-memory:update',
  'ask:changed',
  'whiteboard:changed',
  'window:maximize-changed',
]);

function methodChannel(method) {
  return METHOD_CHANNELS.find((entry) => entry.method === method);
}

module.exports = { METHOD_CHANNELS, PUSH_CHANNELS, buildCapability, methodChannel };
