'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const LIVE_METHODS = `accounts:read-emails artifacts:list artifacts:open-external artifacts:show-in-folder artifacts:thumb ask:answer ask:decline ask:list capabilities:cycle-permission-mode capabilities:get capabilities:permission-mode clipboard:image-data-uri clipboard:read-image clipboard:save-image clipboard:write-formatted clipboard:write-image context-menu:add-to-dictionary context-menu:edit-action context-menu:replace-misspelling context-menu:spell-status daemon:details daemon:get-banner daemon:retry diag:input e2e:emit-launched e2e:get-launch-calls e2e:get-metrics e2e:mark-interactive e2e:quit e2e:session-owner-pid e2e:set-ask-transcript e2e:set-link links:get new-session new-session:folder new-session:options new-session:recent notes:mutate notes:read orchestration:get-data orchestration:kickoff-execute orchestration:kickoff-research orchestration:session-preview orchestration:unwatch orchestration:unwatch-summaries orchestration:watch orchestration:watch-summaries pane:focus perf:stall pick-files pick-folder project-icons:list project-icons:reveal resume-session session:cancel-send session:delete session:interrupt session:menu-answer session:menu-state session:message-path session:preview session:rename session:send session:send-queue session:takeover session:workflow-runs setup:catalog setup:detect setup:login setup:pick-folder setup:preview setup:read-home setup:save setup:state setup:symlink-apply setup:symlink-plan sidebar:get-state system-memory:get taskbar-badge:set tasks:mutate tasks:read tasks:reveal terminal:blur-pane terminal:close-tab terminal:close-workspace terminal:create-tab terminal:create-workspace terminal:focus-pane terminal:focus-tab terminal:focus-workspace terminal:get-state terminal:rename-tab terminal:resize-pane terminal:send-input terminal:set-visible-panes transcript:close transcript:messages transcript:open upload:image usage:get-all voice:token voice:voices whisper:transcribe whiteboard:create whiteboard:delete whiteboard:list whiteboard:read whiteboard:rename whiteboard:write window:close window:get-bounds window:is-maximized window:menu-action window:minimize window:open-board window:set-bounds window:toggle-maximize worker:close workflow:run`.split(' ');
const LIVE_PUSH_CHANNELS = `app:update-available ask:changed cli-updates:changed context-menu:show daemon:banner links:update notes:changed orchestration:summaries orchestration:update project-icons:update send:status session:launched setup:open sidebar:update system-memory:update tasks:changed terminal:backfill terminal:control-state terminal:frame terminal:reset terminal:update transcript:update usage:update whiteboard:changed window:maximize-changed`.split(' ');
LIVE_METHODS.push('orchestration:list-runs', 'orchestration:list-delegations', 'orchestration:list-sub-sessions', 'orchestration:get-session', 'usage:get-plans', 'usage:get-lean', 'usage:set-lean');
LIVE_PUSH_CHANNELS.push('provider-models:changed');
LIVE_PUSH_CHANNELS.sort();
// CLI update checker (2026-09-03). Seven methods, split across all three
// capabilities on purpose: two reads, two state mutators, and three that touch
// this machine's installed software or its config files.
LIVE_METHODS.push(
  'cli-updates:get-state', 'cli-updates:check', 'cli-updates:notes',
  'cli-updates:install', 'cli-updates:dismiss',
  'cli-updates:config-diff', 'cli-updates:restore-config',
);
// Connections, Harbor's own /mcp (2026-10-24): seven methods, all local-only
// (each runs the Claude CLI on this machine, opens this machine's browser, or
// types into a local session), and one push.
const CONNECTIONS_METHODS = ['connections:list', 'connections:sign-in', 'connections:cancel', 'connections:sign-out', 'connections:act', 'connections:jobs', 'connections:open-url'];
LIVE_METHODS.push(...CONNECTIONS_METHODS);
LIVE_PUSH_CHANNELS.push('connections:update');
// Notifications (2026-12-25): the muted windows, and the one a click opens.
LIVE_METHODS.push('notify:muted');
LIVE_PUSH_CHANNELS.push('session:reveal');
LIVE_PUSH_CHANNELS.push('panel:changed', 'panel:preview');
LIVE_PUSH_CHANNELS.push('later:changed');
LIVE_PUSH_CHANNELS.push('preferences:changed');
LIVE_PUSH_CHANNELS.sort();
LIVE_METHODS.sort();
const LOCAL_ONLY_METHODS = `artifacts:open-external artifacts:show-in-folder cli-updates:config-diff cli-updates:install cli-updates:restore-config clipboard:image-data-uri clipboard:read-image clipboard:save-image clipboard:write-formatted clipboard:write-image context-menu:add-to-dictionary context-menu:edit-action context-menu:replace-misspelling context-menu:spell-status e2e:emit-launched e2e:get-launch-calls e2e:get-metrics e2e:mark-interactive e2e:quit e2e:session-owner-pid e2e:set-ask-transcript e2e:set-link pick-files pick-folder project-icons:reveal setup:login setup:pick-folder setup:symlink-apply taskbar-badge:set tasks:reveal window:close window:get-bounds window:is-maximized window:menu-action window:minimize window:open-board window:set-bounds window:toggle-maximize`.split(' ');
const MUTATING_METHODS = `artifacts:thumb ask:answer ask:decline capabilities:cycle-permission-mode cli-updates:check cli-updates:dismiss daemon:retry new-session notes:mutate orchestration:kickoff-execute orchestration:kickoff-research pane:focus resume-session session:cancel-send session:delete session:interrupt session:menu-answer session:menu-state session:rename session:send session:set-rail-promoted session:takeover setup:save tasks:mutate terminal:blur-pane terminal:close-tab terminal:close-workspace terminal:create-tab terminal:create-workspace terminal:focus-pane terminal:focus-tab terminal:focus-workspace terminal:rename-tab terminal:resize-pane terminal:send-input terminal:set-visible-panes upload:image voice:token whisper:transcribe whiteboard:create whiteboard:delete whiteboard:rename whiteboard:write worker:close workflow:run`.split(' ');

function mainSources() {
  const root = path.join(__dirname, '../../src/main');
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (entry.isFile() && entry.name.endsWith('.js')) files.push(target);
    }
  };
  visit(root);
  return files.map((file) => ({ file, source: fs.readFileSync(file, 'utf8') }));
}

function registeredMethodChannels() {
  const channels = new Set();
  for (const { source } of mainSources()) {
    for (const match of source.matchAll(/\bipcMain\.(?:handle|on)\(\s*['"]([^'"]+)['"]/g)) {
      channels.add(match[1]);
    }
    for (const match of source.matchAll(/\bhandle(?:Surely)?\(\s*['"]([^'"]+)['"]/g)) channels.add(match[1]);
    for (const match of source.matchAll(/\bregisterIpcHandler\([^,]+,[^,]+,\s*['"]([^'"]+)['"]/g)) {
      channels.add(match[1]);
    }
    if (/Object\.entries\(handlers\)/.test(source)) {
      for (const match of source.matchAll(/^\s*['"]([^'"]+)['"]\s*:/gm)) channels.add(match[1]);
    }
  }
  return [...channels].sort();
}

test('router dispatches payload and context and enumerates registration order', async () => {
  const { createRouter } = require('../../src/main/rpc/router.js');
  const router = createRouter();
  router.register('first', (payload, ctx) => ({ payload, ctx }));
  router.register('second', () => 'second');

  const ctx = { source: 'test' };
  assert.deepEqual(await router.call('first', { value: 7 }, ctx), {
    payload: { value: 7 }, ctx,
  });
  assert.deepEqual(router.methods(), ['first', 'second']);
  assert.throws(() => router.register('first', () => {}), /already registered/);
  await assert.rejects(router.call('missing'), /unknown RPC method/);
});

test('router emits named pushes without a transport dependency', () => {
  const { createRouter } = require('../../src/main/rpc/router.js');
  const router = createRouter();
  const received = [];
  const unsubscribe = router.onPush((channel, payload) => received.push([channel, payload]));
  router.emit('sidebar:update', { ready: true });
  unsubscribe();
  router.emit('sidebar:update', { ready: false });
  assert.deepEqual(received, [['sidebar:update', { ready: true }]]);
});

// Claude's composer suggestion, read for the desktop command bar (2026-10-05).
LIVE_METHODS.push('session:suggestion', 'session:work-meter');
// The Orch view's team chart (2026-11-02): desktop-only reads and pins, plus
// the one push that carries every change.
const TEAM_METHODS = ['orchestration:team', 'orchestration:team-watch', 'orchestration:team-unwatch', 'orchestration:team-pins', 'orchestration:team-get-pin', 'orchestration:team-pin', 'orchestration:team-unpin'];
LIVE_METHODS.push(...TEAM_METHODS);
// The app menu's Preferences: this machine's own config file, so never remote.
LIVE_METHODS.push('setup:save-preferences');
// Adds Harbor's question hook to a Gemini account (2026-12-31): from this machine's Setup only.
LIVE_METHODS.push('setup:gemini-hook');
LOCAL_ONLY_METHODS.push('setup:gemini-hook');
// Types a chord into a live pty (2026-12-25, sessionSend.sendNow).
LIVE_METHODS.push('session:send-now');
MUTATING_METHODS.push('session:send-now');
// A person pins a machine-made session to the rail (2026-10-31): writes the pin file.
LIVE_METHODS.push('session:set-rail-promoted');
// The rail's copied resume command, for this machine's clipboard (2026-12-25).
LIVE_METHODS.push('session:resume-mode');
LIVE_METHODS.push('session:folder-facts');
LOCAL_ONLY_METHODS.push('session:folder-facts');
LIVE_METHODS.push('session:later');
LOCAL_ONLY_METHODS.push('session:later');
LIVE_METHODS.push('session:edit-send', 'session:move-send', 'session:take-back', 'session:side-question');
LOCAL_ONLY_METHODS.push('session:edit-send', 'session:move-send', 'session:take-back', 'session:side-question');
LIVE_METHODS.push('hidden-programs:look', 'hidden-programs:stop');
LOCAL_ONLY_METHODS.push('hidden-programs:look', 'hidden-programs:stop');
LIVE_METHODS.push('panel:read', 'panel:point');
MUTATING_METHODS.push('panel:point');
LIVE_METHODS.push('session:screen');
LOCAL_ONLY_METHODS.push('session:screen');
LIVE_PUSH_CHANNELS.push('screen:changed');
LOCAL_ONLY_METHODS.push('panel:read');
LIVE_METHODS.push('transcript:earlier', 'transcript:step', 'transcript:select', 'transcript:run', 'transcript:plan');
LOCAL_ONLY_METHODS.push('transcript:earlier', 'transcript:step', 'transcript:select');
MUTATING_METHODS.sort();
LIVE_METHODS.sort();
LIVE_PUSH_CHANNELS.push('orchestration:team-update');
LIVE_PUSH_CHANNELS.sort();
test('channel metadata covers exactly the captured 171 methods and 34 pushes', () => {
  const { METHOD_CHANNELS, PUSH_CHANNELS } = require('../../src/main/rpc/channels.js');
  assert.deepEqual([...METHOD_CHANNELS.map(({ method }) => method)].sort(), LIVE_METHODS);
  assert.deepEqual([...PUSH_CHANNELS].sort(), LIVE_PUSH_CHANNELS);
  assert.equal(new Set(METHOD_CHANNELS.map(({ method }) => method)).size, 171);
  assert.equal(new Set(PUSH_CHANNELS).size, 34);
  assert.ok(METHOD_CHANNELS.every(({ capability }) => (
    ['local-only', 'remote-safe', 'mutating'].includes(capability)
  )));
  assert.deepEqual(
    Object.fromEntries(['local-only', 'remote-safe', 'mutating'].map((capability) => [
      capability,
      METHOD_CHANNELS.filter((entry) => entry.capability === capability).length,
    ])),
    // session:work-meter moved local-only -> remote-safe 2026-10-11 (phone header).
    { 'local-only': 77, 'remote-safe': 47, mutating: 47 },
  );
  assert.deepEqual(
    METHOD_CHANNELS.filter(({ capability }) => capability === 'local-only')
      .map(({ method }) => method).sort(),
    [...LOCAL_ONLY_METHODS, ...CONNECTIONS_METHODS, ...TEAM_METHODS, 'daemon:details', 'new-session:recent', 'session:message-path', 'transcript:messages', 'usage:get-plans', 'usage:get-lean', 'usage:set-lean', 'session:suggestion', 'session:resume-mode', 'setup:save-preferences', 'notify:muted'].sort(),
  );
  assert.deepEqual(
    METHOD_CHANNELS.filter(({ capability }) => capability === 'mutating')
      .map(({ method }) => method).sort(),
    MUTATING_METHODS,
  );
});

test('capability classification fails closed for an untagged method', () => {
  const { buildCapability } = require('../../src/main/rpc/channels.js');
  assert.throws(
    () => buildCapability('phone:untagged'),
    /'phone:untagged' is in 0 capability sets \(none\).*Unclassified is not remote-safe/,
  );
});

test('every IPC registration under src/main has channel metadata', () => {
  const { METHOD_CHANNELS, PUSH_CHANNELS } = require('../../src/main/rpc/channels.js');
  const sources = mainSources();
  assert.deepEqual(
    registeredMethodChannels(),
    METHOD_CHANNELS.map(({ method }) => method).filter((method) => !['panel:point', 'upload:image'].includes(method)).sort(),
  );
  // path.join builds these, so the separator is the platform's: matching on a
  // literal '/' found nothing on a Windows runner and this guard threw instead
  // of guarding. A spec that cannot run on the machine the change is being made
  // on is not protecting that change.
  const indexSource = sources.find(({ file }) => file.endsWith(`${path.sep}index.js`)).source;
  const pushed = [...new Set([...indexSource.matchAll(/sendToRenderer\('([^']+)'/g)]
    .map((match) => match[1]))].sort();
  assert.deepEqual(pushed, [...PUSH_CHANNELS].sort());
});

test('IPC transport preserves invoke and one-way registration and forwards pushes', async () => {
  const { createRouter } = require('../../src/main/rpc/router.js');
  const { bindIpcMain } = require('../../src/main/rpc/ipc-transport.js');
  const router = createRouter();
  const registrations = { handle: [], on: [] };
  const ipcMain = {
    handle: (method, handler) => registrations.handle.push([method, handler]),
    on: (method, handler) => registrations.on.push([method, handler]),
  };
  const sent = [];
  const webContents = { send: (...args) => sent.push(args) };
  router.register('sidebar:get-state', (payload, ctx) => ({ payload, source: ctx.source, event: ctx.event }));
  router.register('window:minimize', (payload, ctx) => ({ payload, source: ctx.source, event: ctx.event }));

  bindIpcMain(router, ipcMain, () => webContents);

  const invokeEvent = { id: 'invoke' };
  assert.deepEqual(await registrations.handle[0][1](invokeEvent, { n: 1 }), {
    payload: { n: 1 }, source: 'ipc', event: invokeEvent,
  });
  const sendEvent = { id: 'send' };
  registrations.on[0][1](sendEvent, { n: 2 });
  router.emit('sidebar:update', { ready: true });
  router.emit('usage:update');
  assert.deepEqual(sent, [['sidebar:update', { ready: true }], ['usage:update']]);
});
