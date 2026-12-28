'use strict';

// Claude Code 2.1.341 lower-cased every dialog's key hints ("Changed key hints in
// dialogs to lower case, such as `enter to confirm`"). Until then a dialog drew
// "Esc to cancel" and the usage-limit auto-continue line drew "esc to cancel", and
// session-send told them apart by the capital E. Real screens from 2.1.321 and
// 2.1.346 (captured 2026-12-12 in a scratch home against a local stand-in server;
// test/fixtures/cli-2.1.346/) must read as dialogs on both, and a usable composer
// beside a lower-case "esc to cancel" line must still take a send.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionSend, createLinkRegistry } = require('../../src/main/session-send.js');
const { parseModelSwitch } = require('../../src/main/model-switch.js');

// The trust dialog is a generic list (generic-list.test.js walks every other fixture to prove none is claimed), so it lives there.
const fixture = (name) => fs.readFileSync(path.join(__dirname, '../fixtures', name.startsWith('trust-') ? 'generic-list' : 'cli-2.1.346', `${name}.txt`), 'utf8');

function sender(screen) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-keyhint-test-'));
  test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } });
  const deps = {
    snapshot: async () => ({ panes: [{ pane_id: 'pane-1', workspace_id: 'ws-1' }], workspaces: [{ workspace_id: 'ws-1', label: 'x' }] }),
    terminalBridge: { getState: () => ({ controlledPaneId: 'pane-1' }), requestFocusPane: async () => ({ ok: true }), sendInput: () => ({ ok: true }), ensureDialogSize: async () => ({ ok: true }) },
    launchActions: { resumeSession: async () => {} },
    getSessionMeta: async () => ({ cwd: '/x' }),
    links: createLinkRegistry(),
    projectLabelForCwd: () => 'x',
    sleep: async () => {},
    captureDir: path.join(dir, 'cap'),
    sendLogFile: path.join(dir, 'log.jsonl'),
    imageFileReady: async () => true,
    readPane: async () => screen,
  };
  return createSessionSend(deps);
}
const pane = { paneId: 'pane-1', workspaceId: 'ws-1' };

// Built-in dialogs that Harbor shows as a card: neither build may leave them a dead end.
for (const name of ['config-search', 'help', 'resume-list', 'status', 'exit-plan', 'trust', 'ask-batch', 'ask-multiselect', 'bash-permission']) {
  for (const version of ['2.1.321', '2.1.346']) {
    test(`${name} on ${version} raises a card (the footer's key case does not decide)`, async () => {
      const menu = await sender(fixture(`${name}-${version}`)).getMenu({ pane });
      if (name === 'exit-plan') assert(require('../../src/renderer/stage/plan-review.cjs').exitReview(menu, 'claude'));
      assert.ok(menu, `${name}-${version} drew no card`);
    });
  }
}

// A usable prompt box with the auto-continue line beside it is NOT a dialog, in either case.
const BOX = ['─'.repeat(60), '❯ ', '─'.repeat(60)];
const usageLine = (word) => `Usage limit reached · continuing automatically at 3:00 PM · ${word} to cancel`;
for (const [label, screen] of [
  ['lower-case line above the box', ['● Working on it', usageLine('esc'), ...BOX, '  ⏸ manual mode on · ? for shortcuts'].join('\n')],
  ['lower-case line under the box', ['● Working on it', ...BOX, `  ${usageLine('esc')}`].join('\n')],
]) {
  test(`${label} still takes a send`, async () => {
    const send = sender(screen);
    assert.equal(await send.getMenu({ pane }), null);
    assert.equal(await send.waitForClaudeReady('pane-1', { timeoutMs: 5000 }), true);
  });
}

// The same line with NO prompt box is a screen a person has to look at, in either case.
test('a lower-case hint with no prompt box is blocked', async () => {
  const send = sender(['  Some dialog body Harbor has never seen', '', '  esc to cancel'].join('\n'));
  assert.ok(await send.getMenu({ pane }));
});

// The usage-limit model switch dialog draws its footer with the same hint component.
test('the model-switch dialog is read with lower-case key hints too', () => {
  const screen = [
    "You've reached your Fable limit", '  Included usage is exhausted.', '',
    '❯ 1. Switch to Opus Test and continue', '  2. Continue with Fable Test', '', 'enter to confirm · esc to cancel',
  ].join('\n');
  const parsed = parseModelSwitch(screen);
  assert.ok(parsed);
  assert.equal(parsed.canCancel, true);
  assert.equal(parsed.options.length, 2);
  assert.equal(parsed.footer, 'enter to confirm · esc to cancel');
});
