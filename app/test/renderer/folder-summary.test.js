'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summary, planRowFor } = require('../../src/renderer/folder-summary.cjs');
test('the selected plan and the most used current window decide remaining room', () => {
  const rows = [{ provider: 'claude', id: 'a', windows: [{ usedPct: 90, resetsAt: 1 }, { usedPct: 42 }, { usedPct: 50 }] }];
  assert.equal(summary({ repo: true, branch: 'topic', changed: 2 }, rows, 'claude', { id: 'a' }, 2000), 'topic · 2 uncommitted · 50% left');
  assert.equal(summary({ repo: false }, rows, 'claude', { id: 'b' }, 2000), 'No Git repository · Usage unavailable');
  assert.equal(planRowFor([{ label: 'Work', provider: 'codex' }], 'codex', { configHome: '.codex-work' }).label, 'Work');
  assert.equal(summary(null, [{ provider: 'cursor', signedOut: true }], 'cursor', {}, 1), 'Signed out');
});
