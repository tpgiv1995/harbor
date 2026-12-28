'use strict';

// The table over the side panel's foot lists every provider: Gemini and Cursor stand under the Claude and Codex plans.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { buildSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const SRC = path.resolve(__dirname, '../../src/renderer');
function load(file) {
  const entry = path.join(SRC, file);
  const compiled = buildSync({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react'], loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' }, define: { 'import.meta.url': '"file:///app/src/renderer/x.js"' }, logLevel: 'silent' }).outputFiles[0].text;
  const module = { exports: {} };
  const req = createRequire(entry);
  new Function('require', 'module', 'exports', compiled)((id) => (id === 'react' ? React : req(id)), module, module.exports);
  return module.exports;
}
const { OtherPlanRow } = load('sidebar/PlanRows.jsx');
const row = (plan) => renderToStaticMarkup(React.createElement(OtherPlanRow, { plan }));
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const at = Date.UTC(2027, 0, 2, 18) / 1000;
const gemini = { provider: 'gemini', id: 'gemini:default', label: 'Gemini', updatedAt: ago(1), reason: null,
  windows: [{ kind: 'fiveHour', usedPct: 5.3, resetsAt: at }, { kind: 'weekly', usedPct: 93, resetsAt: at }] };
const cursor = { provider: 'cursor', id: 'cursor:default', label: 'Cursor', email: 'a@example.com', updatedAt: ago(1), reason: null,
  windows: [{ kind: 'monthly', usedPct: 8, includedPct: 8, apiPct: 100, autoPct: 12, resetsAt: at }] };

test('Gemini has the same two windows as a Claude plan', () => {
  const html = row(gemini);
  assert.equal((html.match(/<b>/g) || []).length, 2);
  assert.match(html, /<b>5%<\/b>/);
  assert.match(html, /rm-g max"[^>]*><b>93%<\/b><em>/);
  assert.doesNotMatch(html, /stale/);
});

test('a plan that has spent one pool never reads as room', () => {
  const html = row(cursor);
  assert.equal((html.match(/<b>/g) || []).length, 1, 'one bar over both columns');
  assert.match(html, /rm-g-wide max/);
  assert.match(html, /Frontier spent · Auto 12%/);
  assert.match(html, /width:100%/);
});

test('an older reading is a floor, and a failed one says so', () => {
  assert.match(row({ ...gemini, updatedAt: ago(30) }), /stale[^>]*><b>5%\+<\/b>/);
  assert.match(row({ ...gemini, windows: [], unavailable: true, reason: 'Gemini CLI is signed out.', signedOut: false }), /title="Gemini CLI is signed out\.">No reading</);
  assert.match(row({ ...cursor, windows: [], unavailable: true, signedOut: true }), />Signed out</);
});

test('the last reading stands until the next, over a restart too', async () => {
  const kept = new Map();
  let answer = { plans: [cursor, { provider: 'claude', id: 'x', windows: [] }, gemini] };
  global.localStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
  global.window = { harbor: { usage: { getPlans: async () => answer } } };
  try {
    const first = load('plan-reads.js');
    assert.deepEqual(first.savedOtherPlans(), []);
    await first.readPlans();
    assert.deepEqual(first.savedOtherPlans().map((plan) => plan.id), ['gemini:default', 'cursor:default'], 'Gemini, then Cursor');
    answer = null;
    await assert.rejects(first.readPlans());
    assert.equal(first.knownPlans().plans.length, 3, 'a failed read leaves the numbers');
    assert.deepEqual(load('plan-reads.js').savedOtherPlans().map((plan) => plan.id), ['gemini:default', 'cursor:default'], 'a new start');
    kept.set('harbor-other-plans', '{broken');
    assert.deepEqual(load('plan-reads.js').savedOtherPlans(), []);
  } finally { delete global.localStorage; delete global.window; }
});

test('the table over the foot draws them, and the island shares the read', () => {
  const read = (file) => fs.readFileSync(path.join(SRC, file), 'utf8');
  assert.match(read('sidebar/Sidebar.jsx'), /others\.map\(\(other\) => <OtherPlanRow/);
  assert.match(read('TitleBar.jsx'), /setData\(await readPlans\(\{ manual: true \}\)\)/);
});
