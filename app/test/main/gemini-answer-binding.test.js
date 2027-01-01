'use strict';

// A click answers the conversation and the change its window showed. The terminal may have gone on to another one meanwhile.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createSessionSend, createLinkRegistry } = require('../../src/main/session-send.js');

const [A, B] = ['11111111-aaaa-4aaa-8aaa-111111111111', '22222222-aaaa-4aaa-8aaa-222222222222'];
const shot = (name) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8');

function rig(t, { screen, shows = A, permission = 'ask' }) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-binding-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const contextDir = path.join(dir, 'context');
  fs.mkdirSync(contextDir);
  for (const id of [A, B]) fs.writeFileSync(path.join(contextDir, `gemini-${id}.json`), JSON.stringify({ provider: 'gemini', conversation_id: id, permission, permission_mode: permission, mode: permission }));
  const state = { screen, shows, keys: [], record: path.join(dir, 'r.jsonl') };
  const send = createSessionSend({
    snapshot: async () => (state.list ? state.list() : { panes: [{ pane_id: 'p', workspace_id: 'w', agent: 'gemini', agent_session: { kind: 'id', value: state.shows } }], workspaces: [] }),
    readPane: async () => { state.reads = (state.reads || 0) + 1; state.onRead?.(state); return state.screen; },
    terminalBridge: { getState: () => ({ controlledPaneId: 'p' }), requestFocusPane: async () => ({ ok: true }), sendInput: (_pane, keys) => { if (state.refuse?.(state)) return { ok: false, reason: 'not the controlling client' }; state.keys.push(keys); if (/^[1-4]$/.test(keys)) state.screen = shot('gemini-permission/agy-1.6.4-answered-120.txt'); return { ok: true }; } },
    launchActions: {}, getSessionMeta: async () => ({ cwd: dir, provider: 'gemini', path: state.record }), links: createLinkRegistry(), projectLabelForCwd: () => 'proof',
    sleep: async () => {}, captureDir: path.join(dir, 'captures'), sendLogFile: path.join(dir, 'send-log.jsonl'), contextDir,
  });
  const pane = { paneId: 'p', workspaceId: 'w' };
  return { state, send, menu: () => send.getMenu({ pane, sessionId: A }), answer: (action, sessionId = A) => send.answerMenu({ pane, sessionId, action }) };
}

test('an answer, a change of permissions, and Stop leave another conversation alone', async (t) => {
  const r = rig(t, { screen: shot('gemini-167/question-one.txt') });
  const expect = (await r.menu()).gemini.sign;
  r.state.shows = B;
  assert.match((await r.answer({ type: 'select', index: 1, expect, gemini: true })).reason, /another Gemini conversation/);
  await assert.rejects(r.send.cyclePermissionMode('p', 'w', { sessionId: A }), /another Gemini conversation/);
  assert.match((await r.send.interrupt('p', null, { sessionId: A })).reason, /another Gemini conversation/);
  assert.deepEqual(r.state.keys, []);
  r.state.shows = A;
  await r.answer({ type: 'select', index: 1, expect, gemini: true });
  assert.deepEqual(r.state.keys, ['1'], 'and its own takes it');
});

test('a click on a change shown whole answers that change, not one that starts like it', async (t) => {
  const r = rig(t, { screen: shot('gemini-permission/agy-1.6.4-create-file-cut-120.txt') });
  const write = (last, step_index) => `${JSON.stringify({ type: 'PLANNER_RESPONSE', step_index, tool_calls: [{ name: 'write_file', args: { Path: 'C:/work/demo/long.txt', Content: [...Array.from({ length: 89 }, (_, i) => `row ${i + 1}`), last].join('\n') } }] })}\n`;
  fs.writeFileSync(r.state.record, write('row 90', 4));
  const shown = await r.menu();
  assert.match(shown.permission.blocks.find((block) => block.type === 'diff').text, /row 90$/);
  fs.appendFileSync(r.state.record, `${JSON.stringify({ type: 'CODE_ACTION', step_index: 5, status: 'ERROR' })}\n${write('something else', 6)}`);
  assert.match((await r.answer({ type: 'select', index: 1, expect: shown.gemini.sign, gemini: true })).reason, /another change now/);
  assert.deepEqual(r.state.keys, []);
  const now = await r.menu();
  assert.match(now.permission.blocks.find((block) => block.type === 'diff').text, /something else$/);
  assert.equal((await r.answer({ type: 'select', index: 1, expect: now.gemini.sign, gemini: true })).ok, true);
  assert.deepEqual(r.state.keys, ['1']);
});

test('the window goes to another conversation while Harbor reads the page: nothing is pressed there', async (t) => {
  for (const [what, act] of [
    ['an answer', (r, expect) => r.answer({ type: 'select', index: 1, expect, gemini: true })],
    ['a change of permissions', (r) => r.send.cyclePermissionMode('p', 'w', { sessionId: A })],
    ['Stop', (r) => r.send.interrupt('p', null, { sessionId: A })],
  ]) {
    const r = rig(t, { screen: shot(what === 'an answer' ? 'gemini-167/question-one.txt' : 'gemini-permission/agy-1.6.4-answered-120.txt') });
    const expect = (await r.menu())?.gemini?.sign;
    r.state.onRead = (state) => { state.shows = B; };
    const result = await act(r, expect).catch((error) => ({ ok: false, reason: error.message }));
    assert.match(result.reason, /another Gemini conversation/, what);
    assert.deepEqual(r.state.keys, [], what);
  }
});

test('a change that is replaced between the check and the key is not approved', async (t) => {
  const r = rig(t, { screen: shot('gemini-permission/agy-1.6.4-create-file-cut-120.txt') });
  const write = (last, step_index) => `${JSON.stringify({ type: 'PLANNER_RESPONSE', step_index, tool_calls: [{ name: 'write_file', args: { Path: 'C:/work/demo/long.txt', Content: [...Array.from({ length: 89 }, (_, i) => `row ${i + 1}`), last].join('\n') } }] })}\n`;
  fs.writeFileSync(r.state.record, write('row 90', 4));
  const shown = await r.menu();
  r.state.reads = 0;
  r.state.onRead = (state) => { if (state.reads === 2) fs.appendFileSync(r.state.record, `${JSON.stringify({ type: 'CODE_ACTION', step_index: 5, status: 'ERROR' })}\n${write('something else', 6)}`); };
  const result = await r.answer({ type: 'select', index: 1, expect: shown.gemini.sign, gemini: true });
  assert.ok(r.state.reads >= 2);
  assert.equal(result.ok, false);
  assert.deepEqual(r.state.keys, []);
});

test('a refused key is tried again only on the page it was for', async (t) => {
  const r = rig(t, { screen: shot('gemini-167/question-one.txt') });
  const expect = (await r.menu()).gemini.sign;
  let tries = 0;
  r.state.refuse = (state) => { tries += 1; state.screen = shot('gemini-167/run-command.txt'); return tries === 1; };
  const result = await r.answer({ type: 'select', index: 1, expect, gemini: true });
  assert.deepEqual([result.ok, tries, r.state.keys], [false, 1, []]);
});

test('a click is checked though nobody has asked yet what runs in the window', async (t) => {
  const first = rig(t, { screen: shot('gemini-167/question-one.txt') });
  const expect = (await first.menu()).gemini.sign;
  const fresh = rig(t, { screen: shot('gemini-167/question-one.txt'), shows: B });
  assert.match((await fresh.answer({ type: 'select', index: 1, expect, gemini: true })).reason, /another Gemini conversation/);
  assert.deepEqual(fresh.state.keys, []);
});

test('without the list of windows nobody can say whose page it is, so nothing is answered', async (t) => {
  for (const name of ['gemini-167/question-one.txt', 'gemini-permission/agy-1.6.4-run-command-120.txt']) {
    const unnamed = { pane_id: 'p', workspace_id: 'w', agent: 'gemini', agent_session: null };
    for (const list of [() => { throw new Error('snapshot unavailable'); }, () => ({ panes: [], workspaces: [] }), () => ({ panes: [unnamed], workspaces: [] })]) {
      const r = rig(t, { screen: shot(name) });
      const expect = (await rig(t, { screen: shot(name) }).menu()).gemini.sign;
      r.state.list = list;
      const result = await r.answer({ type: 'select', index: 1, expect, gemini: true });
      assert.equal(result.ok, false, name);
      assert.match(result.reason, /could not check|another Gemini conversation/);
      assert.deepEqual(r.state.keys, [], name);
    }
  }
});
