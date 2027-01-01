'use strict';

// Another permission mode in a running Gemini window (2026-12-31). Shift+Tab goes Ask, Accept edits, Auto, Plan, and
// around, and agy names the mode in its status line 160 to 450 ms later (measured on 1.6.7).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createSessionSend, createLinkRegistry } = require('../../src/main/session-send.js');

const ID = '11111111-aaaa-4aaa-8aaa-111111111111';
const RULE = '─'.repeat(120);
const ROUND = ['ask', 'accept-edits', 'auto', 'plan'];

function rig(t, { mode = 'ask', asking = false, deaf = false } = {}) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-mode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = { mode, keys: [] };
  const say = () => { if (state.mode) fs.writeFileSync(path.join(dir, `gemini-${ID}.json`), JSON.stringify({ provider: 'gemini', conversation_id: ID, agent_state: 'idle', permission: state.mode, writtenAtMs: Date.now(), writtenAt: new Date().toISOString() })); };
  say();
  const send = createSessionSend({
    snapshot: async () => ({ panes: [{ pane_id: 'pane-1', workspace_id: 'ws-1', agent: 'gemini' }], workspaces: [] }),
    readPane: async () => (asking ? 'Do you want to proceed?\n> 1. Yes, run once\n  2. No\n' : `Antigravity CLI 1.6.7\n${RULE}\n>\n${RULE}\n? for shortcuts`),
    terminalBridge: {
      getState: () => ({ controlledPaneId: 'pane-1' }), requestFocusPane: async () => ({ ok: true }),
      sendInput: (_pane, keys) => { state.keys.push(keys); if (!deaf) { state.mode = ROUND[(ROUND.indexOf(state.mode) + 1) % 4]; say(); } return { ok: true }; },
    },
    launchActions: {}, getSessionMeta: async () => ({ cwd: dir, provider: 'gemini' }), links: createLinkRegistry(), projectLabelForCwd: () => 'proof',
    sleep: async () => {}, captureDir: path.join(dir, 'captures'), sendLogFile: path.join(dir, 'send-log.jsonl'), contextDir: dir,
  });
  return { state, cycle: () => send.cyclePermissionMode('pane-1', 'ws-1', { sessionId: ID }) };
}

test('one press is the next mode, and the answer is what agy says it is in', async (t) => {
  const r = rig(t);
  assert.deepEqual([(await r.cycle()).mode, (await r.cycle()).mode, (await r.cycle()).mode, (await r.cycle()).mode], ['Accept edits', 'Auto', 'Plan', 'Ask']);
  assert.deepEqual(r.state.keys, Array(4).fill('\x1b[Z'));
});

test('nothing is pressed where it would change nothing, or answer a request', async (t) => {
  for (const [options, words] of [[{ mode: 'full' }, /Full access is set when a session starts/], [{ mode: null }, /after the first message/], [{ asking: true }, /asking something/]]) {
    const r = rig(t, options);
    await assert.rejects(r.cycle(), words);
    assert.deepEqual(r.state.keys, []);
  }
});

test('a press agy says nothing about is not reported as a change', async (t) => {
  await assert.rejects(rig(t, { deaf: true }).cycle(), /did not say that its mode changed/);
});
