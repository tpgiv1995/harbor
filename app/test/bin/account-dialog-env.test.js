'use strict';

// Claude Code 2.1.339 asks before a conversation continues under another account ("This session belongs to
// another account"), and 2.1.341 makes `claude -p` stop there. Harbor's plan change resumes a session under
// another plan's CLAUDE_CONFIG_DIR on purpose, so the resume sets CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG and the
// daemon-side env allowlist must carry it to the pane (the daemon never sees the caller's own environment).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { sessiondChildEnv } = require(path.join(__dirname, '../../../bin/harbor-bin.cjs'));

test('a claude pane receives CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG when the resume set it', () => {
  const env = sessiondChildEnv({ CLAUDE_CONFIG_DIR: 'C:\\x\\.claude-b', CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' }, { agent: 'claude' });
  assert.equal(env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG, '1');
  assert.equal(env.CLAUDE_CONFIG_DIR, 'C:\\x\\.claude-b');
});

test('nothing is added when the resume did not set it, and other agents never get it', () => {
  assert.equal('CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG' in sessiondChildEnv({ CLAUDE_CONFIG_DIR: 'C:\\x' }, { agent: 'claude' }), false);
  for (const agent of ['codex', 'cursor', 'gemini']) {
    assert.equal('CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG' in sessiondChildEnv({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' }, { agent }), false);
  }
});
