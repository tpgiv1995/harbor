'use strict';
// What counts as work once the turn is over (shared/session-run-state.cjs, 2026-12-29).
const test = require('node:test');
const assert = require('node:assert/strict');
const { awaitsWork, backgroundBusy, neverEnds, runStateCue } = require('../../src/shared/session-run-state.cjs');
const { planMoveReason } = require('../../src/shared/plan-options.cjs');

const NOW = Date.UTC(2026, 11, 29, 12), MIN = 60_000;
const command = (text) => ({ kind: 'command', command: text });

test('a command that never ends by itself is told by the last thing it does', () => {
  for (const text of ['npm run dev', 'cd app && npm run dev', 'npm run build && npm start > out.log 2>&1', 'pnpm dev', 'npx vite', 'npx vite --port 5174', 'node_modules/.bin/vite > v.log',
    'next dev -p 3001', 'python -m http.server 8080', 'uvicorn app:api --reload', 'docker compose up', 'tail -f server.log', 'tail -n 50 -F server.log', 'Get-Content app.log -Tail 5 -Wait',
    'node --test --watch', 'npx tsc -p . --watch', 'node "C:/tools/watch.mjs" wait --session 1', 'node watch.mjs quiet 1; node watch.mjs wait --session 1']) assert.equal(neverEnds(command(text)), true, text);
});

test('a job somebody waits for is not mistaken for one', () => {
  for (const text of ['npm test', 'npm run build', 'npx vite build', 'npx vite --version', 'npm start & sleep 5 && npm test', 'npm run dev > d.log & sleep 3; curl localhost:5173', 'docker compose up -d', 'docker compose up --wait db',
    'tail -f build.log | grep -m1 done', 'timeout 60 tail -f build.log', 'tail -n 20 server.log', 'node watch.mjs status', 'node scripts/release.js', 'until curl -s site; do sleep 5; done', 'python train.py']) assert.equal(neverEnds(command(text)), false, text);
  assert.equal(neverEnds({ kind: 'agent', command: 'npm run dev' }), false);
  assert.equal(neverEnds({}), false);
});

const session = (background) => ({ isLive: true, background });
const kindOf = (background) => runStateCue(session(background), null, {}, NOW).kind;
const job = (over) => ({ kind: 'command', description: 'Job', startedMs: NOW - 5 * MIN, ...over });

test('helpers, workflows, monitors, wakeups and awaited commands are work', () => {
  for (const kind of ['agent', 'workflow', 'monitor', 'wakeup', 'command', 'mcp']) assert.equal(kindOf({ outstanding: [job({ kind })] }), 'background', kind);
  assert.equal(kindOf({ outstanding: [job({ startedMs: NOW - 170 * MIN })], lastTurnEndMs: NOW - MIN }), 'background', 'turns that came and went since do not matter');
});

test('a server, a job nobody hears of any more and an answer that did not come are not', () => {
  assert.equal(kindOf({ outstanding: [job({ standing: true })] }), 'ready');
  assert.equal(kindOf({ outstanding: [job({ kind: 'mcp', startedMs: NOW - 393 * MIN })] }), 'ready');
  assert.equal(kindOf({ outstanding: [job({ startedMs: NOW - 10 * 60 * MIN })] }), 'ready');
  assert.equal(kindOf({ outstanding: [], awaitingFinal: true, lastSignalMs: NOW - MIN }), 'background');
  assert.equal(kindOf({ outstanding: [], awaitingFinal: true, lastSignalMs: NOW - 11 * MIN }), 'ready');
});

test('only what counts is counted in the words', () => {
  const cue = runStateCue(session({ outstanding: [job({ standing: true, description: 'Server' }), job({ description: 'Tests' })] }), null, {}, NOW);
  assert.equal(cue.label, '1 task running');
  assert.equal(cue.tooltip, 'Tests (command, 5m)');
});

test('the marks for finished sessions and the notices go by the same rule', () => {
  assert.equal(awaitsWork(null), false);
  assert.equal(awaitsWork({ outstanding: [job({ standing: true })] }, NOW), false);
  assert.equal(backgroundBusy(session({ outstanding: [job()] }), null, null, NOW), true);
  assert.equal(backgroundBusy({ ...session({ outstanding: [job()] }), isLive: false, ownerEvidence: { processAlive: false } }, null, null, NOW), false);
});

test('a plan move still waits for a server: it would end it', () => {
  const row = { id: 's', provider: 'claude', isLive: true, paneId: 'p' };
  assert.equal(planMoveReason(row, { working: false }), '');
  assert.match(planMoveReason({ ...row, background: { outstanding: [job({ standing: true })] } }, { working: false }), /idle/);
});
