'use strict';

// A message sent right behind a Gemini window's own /clear goes into that window. The stand-in does what agy 1.6.7 does: the
// prompt takes what is typed, /clear gives the window another conversation, agy's record of the window names it a moment later,
// and Harbor's list later still.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { createSessionSend, createLinkRegistry } = require('../../src/main/session-send.js');
const { writeTeeRecord } = require('../../src/main/providers/gemini-status-tee.cjs');

const [OLD, NEW] = ['11111111-aaaa-4aaa-8aaa-111111111111', '22222222-aaaa-4aaa-8aaa-222222222222'];
const THIRD = '33333333-aaaa-4aaa-8aaa-333333333333';
const LAUNCH = '99999999-aaaa-4aaa-8aaa-999999999999';
const RULE = '─'.repeat(100);

function rig(t, { late = 3 } = {}) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-clear-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = path.join(dir, '.gemini', 'antigravity-cli');
  const contextDir = path.join(dir, 'context');
  const record = (id) => path.join(store, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
  for (const id of [OLD, NEW, THIRD]) fs.mkdirSync(path.dirname(record(id)), { recursive: true });
  fs.mkdirSync(contextDir, { recursive: true });
  const history = path.join(store, 'history.jsonl');
  fs.writeFileSync(record(OLD), '');
  fs.writeFileSync(history, '');
  const state = { box: '', holds: OLD, shows: OLD, asked: 0, sent: [], noted: null, naps: 0 };
  const note = () => { state.noted = state.holds; writeTeeRecord(contextDir, { conversation_id: state.holds, launchId: LAUNCH, home: dir }); };
  note();
  const submit = () => {
    const text = state.box;
    state.box = '';
    if (state.lateRecord) { state.sent.push([state.holds, text]); fs.appendFileSync(history, `${JSON.stringify({ display: text, timestamp: Date.now(), conversationId: state.holds })}\n`); return; }
    state.sent.push([state.holds, text]);
    fs.appendFileSync(history, `${JSON.stringify({ display: text, timestamp: Date.now(), conversationId: state.holds })}\n`);
    if (/^\/(clear|fork)$/.test(text)) { state.holds = NEW; state.onClear?.(); } // the list hears of it `late` readings from now
    else fs.appendFileSync(record(state.holds), `${JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', step_index: 0, status: 'DONE', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` })}\n`);
  };
  const send = createSessionSend({
    snapshot: async () => {
      if (state.dark > 0) { state.dark -= 1; throw new Error('snapshot unavailable'); }
      if (state.holds !== state.shows && (state.asked += 1) > late) { state.shows = state.holds; state.onShown?.(); }
      if (state.closed) return { panes: [], workspaces: [] };
      const row = (pane_id, value) => ({ pane_id, workspace_id: 'w', agent: 'gemini', provider_home: dir, agent_session: { kind: 'id', value }, ...(pane_id === 'p' ? { gemini_launch_id: LAUNCH } : {}) });
      return { panes: [row('p', state.shows), ...(state.beside ? [row('q', state.beside)] : [])], workspaces: [] };
    },
    readPane: async () => (state.redraws > 0 && (state.redraws -= 1) === 0 ? 'drawing' : state.redraws < 0 && (state.redraws += 1) === 0 ? `reply\n\n${RULE}\n>\n${RULE}\n? for shortcuts · Gemini Hydrogen (Low)` : `reply\n\n${RULE}\n>${state.box ? ` ${state.box.replace(/\n/g, '\n  ')}` : ''}\n${RULE}\n? for shortcuts · Gemini Hydrogen (Low)`),
    terminalBridge: { getState: () => ({ controlledPaneId: 'p' }), requestFocusPane: async () => ({ ok: true }),
      sendInput: (pane, keys) => { state.typedInto = pane; if (keys === '\r' && state.deaf) return { ok: true }; if (keys === '\r' && state.lost) { state.redraws = state.lost; state.lost = 0; } else if (keys === '\r') submit(); else state.box += keys.replace(/\x1b\[20[01]~/g, ''); return { ok: true }; } },
    launchActions: { resumeProviderSession: async () => { state.opened = (state.opened || 0) + 1; state.closed = false; return { paneId: 'p' }; } }, getSessionMeta: async (id) => ({ cwd: dir, provider: 'gemini', path: record(id) }), links: createLinkRegistry(), projectLabelForCwd: () => 'proof',
    sleep: async () => { if (state.noted !== state.holds && (state.naps += 1) > (state.noteLate ?? 2)) note(); }, captureDir: path.join(dir, 'captures'), sendLogFile: path.join(dir, 'send-log.jsonl'), contextDir, clock: () => Date.now() + (state.later || 0),
  });
  return { state, contextDir, goTo: (id) => { state.holds = id; note(); }, record: record(OLD), say: (text, more) => send.send({ sessionId: OLD, text, pane: { paneId: 'p', workspaceId: 'w' }, provider: 'gemini', ...more }), opened: () => state.opened || 0 };
}

test('what was sent behind /clear goes into the new conversation of that window', async (t) => {
  const r = rig(t);
  const results = await Promise.all([r.say('/clear'), r.say('Reply with fresh')]);
  assert.deepEqual(results.map((result) => result.ok), [true, true]);
  assert.deepEqual(r.state.sent, [[OLD, '/clear'], [NEW, 'Reply with fresh']]);
});

test('another session\'s message for the old conversation, and one sent when somebody else cleared it, stay out', async (t) => {
  const peer = rig(t, { late: 0 });
  await peer.say('/clear');
  await assert.rejects(peer.say('[from: Backend] look', { strictTarget: true }));
  assert.deepEqual(peer.state.sent, [[OLD, '/clear']]);
  const other = rig(t, { late: 0 });
  other.state.holds = NEW; // cleared in the terminal
  await assert.rejects(other.say('Reply with fresh'));
  assert.deepEqual(other.state.sent, []);
});

test('only the first conversation after /clear takes what was sent behind it, and never a go-ahead for a plan', async (t) => {
  const r = rig(t, { late: 0 });
  await r.say('/clear');
  await r.say('Reply with fresh');
  r.goTo(THIRD);
  await assert.rejects(r.say('I approve this plan. Carry it out.'), /could not tell which conversation/);
  assert.deepEqual(r.state.sent, [[OLD, '/clear'], [NEW, 'Reply with fresh']]);
  const plan = rig(t, { late: 0 });
  await plan.say('/clear');
  await assert.rejects(plan.say('I approve this plan. Carry it out.', { planStep: 'gemini-1-0:0:0:0:0' }));
  assert.deepEqual(plan.state.sent, [[OLD, '/clear']]);
});

test('a go-ahead is typed only while its plan waits', async (t) => {
  const r = rig(t);
  const plan = `${JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 1 })}\n`;
  fs.writeFileSync(r.record, plan);
  const planStep = `gemini-1-0:0:${plan.length}:${plan.length}:${plan.length}`;
  const both = await Promise.allSettled([1, 2].map(() => r.say('I approve this plan. Carry it out.', { planStep })));
  assert.deepEqual(both.map((one) => one.status), ['fulfilled', 'rejected']);
  assert.match(both[1].reason.message, /answered or replaced/);
  assert.equal(r.state.sent.length, 1);
});

test('a window that went back to the old conversation takes its own message, wherever the new one is open', async (t) => {
  const r = rig(t, { late: 0 });
  await r.say('/clear');
  await r.say('for the new one');
  r.goTo(OLD);
  Object.assign(r.state, { shows: OLD, beside: NEW });
  assert.equal((await r.say('for the old one')).ok, true);
  assert.deepEqual([r.state.sent.at(-1), r.state.typedInto], [[OLD, 'for the old one'], 'p']);
});

test('two go-aheads for one plan are one, though the record hears of the first one late', async (t) => {
  for (const age of [5000, 0, 999]) await bothApprove(t, age);
});
async function bothApprove(t, age) {
  const r = rig(t);
  const plan = `${JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 1, created_at: new Date(Date.now() - age).toISOString() })}\n`;
  fs.writeFileSync(r.record, plan);
  r.state.lateRecord = true;
  const planStep = `gemini-1-0:0:${plan.length}:${plan.length}:${plan.length}`;
  const both = await Promise.allSettled([1, 2].map(() => r.say('I approve this plan. Carry it out.', { planStep })));
  assert.deepEqual(both.map((one) => one.status), ['fulfilled', 'rejected']);
  assert.match(both[1].reason.message, /answered or replaced/);
  assert.equal(r.state.sent.length, 1);
}

test('a window whose conversation nobody can name for a moment gets the message when it can, or nobody does', async (t) => {
  const r = rig(t, { late: 0 });
  await r.say('/clear');
  await r.say('for the new one');
  Object.assign(r.state, { beside: OLD, dark: 1 });
  assert.equal((await r.say('only for the new chat')).ok, true);
  assert.deepEqual([r.state.sent.at(-1), r.state.typedInto], [[NEW, 'only for the new chat'], 'p']);
  r.state.dark = 1000;
  await assert.rejects(r.say('and this'));
  assert.equal(r.state.sent.length, 3);
});

test('a go-ahead that got lost on its way can be given again, once Harbor has stopped waiting for it', async (t) => {
  for (const [frame, redraws] of [['the box is gone for a frame', 1], ['the box is empty for a frame', -1]]) {
    const r = rig(t);
    const plan = `${JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 1, created_at: new Date(Date.now() - 5000).toISOString() })}\n`;
    fs.writeFileSync(r.record, plan);
    const go = () => r.say('I approve this plan. Carry it out.', { planStep: `gemini-1-0:0:${plan.length}:${plan.length}:${plan.length}` });
    r.state.lost = redraws;
    await go().catch(() => {});
    assert.deepEqual(r.state.sent, [], frame);
    await assert.rejects(go(), /answered or replaced/, 'not while it may still arrive');
    const mark = path.join(r.contextDir, `gemini-plan-${OLD}.json`);
    fs.writeFileSync(mark, JSON.stringify({ ...JSON.parse(fs.readFileSync(mark, 'utf8')), at: Date.now() - 21_000 }));
    assert.equal((await go()).ok, true, frame);
    assert.equal(r.state.sent.length, 1, frame);
  }
});

test('a message written behind /clear or /fork goes into that window or nowhere, whatever Harbor\'s list says', async (t) => {
  for (const command of ['/clear', '/fork']) {
    // The list names the old one for a long time, and by the end that one is open elsewhere.
    const slow = rig(t, { late: 40 });
    slow.state.onShown = () => { slow.state.beside = OLD; };
    await slow.say(command);
    assert.equal((await slow.say('only for the new chat')).ok, true, 'a slow list stops nobody');
    assert.deepEqual([slow.state.sent.at(-1), slow.state.typedInto], [[NEW, 'only for the new chat'], 'p']);
    // Nobody answers for seconds, or ever.
    for (const dark of [24, 1000]) {
      const r = rig(t, { late: 0 });
      r.state.onClear = () => { Object.assign(r.state, { dark, beside: OLD }); };
      await r.say(command).catch(() => {});
      const second = await r.say('only for the new chat').then((result) => result.ok, () => false);
      assert.equal(r.state.sent.some(([id, text]) => id === OLD && text !== command), false, `${dark} lookups failed`);
      assert.equal(second, r.state.sent.length === 2, 'and it is said when it was not sent');
    }
    // Nobody answers before the command alone, and the window is gone, or on to another conversation, by the time of the message.
    for (const sessionId of [OLD, 'pane:p', 'live:p']) {
      for (const dark of [1, 3]) {
        for (const after of ['closed', 'on']) {
          const r = rig(t, { late: 0 });
          r.state.dark = dark;
          r.state.onClear = () => { if (after === 'on') { r.goTo(NEW); r.goTo(THIRD); } else { r.goTo(NEW); r.state.closed = true; } };
          await r.say(command, { sessionId });
          await r.say('only for the new chat', { sessionId }).catch(() => {});
          assert.deepEqual(r.state.sent, [[OLD, command]], `${sessionId}, ${dark} lookups failed, ${after}`);
        }
      }
    }
    // agy's own record says nothing.
    const mute = rig(t, { late: 0 });
    mute.state.noteLate = Infinity;
    await mute.say(command).catch(() => {});
    await assert.rejects(mute.say('only for the new chat'));
    assert.equal(mute.state.sent.length, 1);
  }
});

test('the conversation somebody went on to is not the one the command made, however new it is', async (t) => {
  for (const command of ['/clear', '/fork']) {
    const r = rig(t, { late: 0 });
    // The list never saw the new one.
    r.state.onClear = () => { r.goTo(NEW); r.goTo(THIRD); };
    await r.say(command);
    await assert.rejects(r.say('only for the first new chat'), /could not tell which conversation/);
    assert.deepEqual(r.state.sent, [[OLD, command]]);
  }
});

test('a plan in a closed conversation is approved once too, and not at all when it was answered', async (t) => {
  const planOf = (r) => {
    const plan = `${JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 1, created_at: new Date().toISOString() })}\n`;
    fs.writeFileSync(r.record, plan);
    return () => r.say('I approve this plan. Carry it out.', { planStep: `gemini-1-0:0:${plan.length}:${plan.length}:${plan.length}` });
  };
  const r = rig(t);
  Object.assign(r.state, { closed: true, lateRecord: true });
  const go = planOf(r);
  assert.equal((await go()).resumed, true);
  await assert.rejects(go(), /answered or replaced/);
  assert.equal(r.state.sent.length, 1);
  const answered = rig(t);
  const again = planOf(answered);
  answered.state.closed = true;
  fs.appendFileSync(answered.record, `${JSON.stringify({ type: 'USER_INPUT', step_index: 2 })}\n`);
  await assert.rejects(again(), /answered or replaced/);
  assert.deepEqual([answered.state.sent, answered.state.closed], [[], true], 'and no window is opened for it');
});

test('a corrected message is not taken for the one that still stands in Gemini\'s box', async (t) => {
  // [what stands there, what is sent, whether the box alone tells them apart]
  for (const [standing, corrected, shown] of [
    ['Open ReleaseNotes.docx', 'Open Release Notes.docx', true], ['Open Release Notes.docx', 'Open Release  Notes.docx', true],
    ['Open Release  Notes.docx', 'Open Release Notes.docx', true], ['one two', 'one\ntwo', true], ['one\ntwo', 'one two', false],
    ['one\n\ntwo', 'one\ntwo', true], ['one\ntwo', 'one\n\ntwo', true], ['one\n    two', 'one\n  two', true],
    ['one two', 'one\ttwo', true], ['City State', 'City\t\tState', true], ['one    two', 'one\ttwo', true],
  ]) {
    const what = JSON.stringify([standing, corrected]);
    const r = rig(t);
    // Harbor typed it, and agy missed every Enter.
    r.state.deaf = true;
    await assert.rejects(r.say(standing), what);
    r.state.deaf = false;
    await assert.rejects(r.say(corrected), what);
    assert.deepEqual([r.state.sent, r.state.box], [[], standing], what);
    assert.equal((await r.say(standing)).ok, true, what);
    assert.deepEqual(r.state.sent, [[OLD, standing]], what);
    if (!shown) continue;
    // A quarter of an hour later Harbor still knows what it typed.
    const later = rig(t);
    later.state.deaf = true;
    await assert.rejects(later.say(standing), what);
    Object.assign(later.state, { deaf: false, later: 15 * 60_000 });
    await assert.rejects(later.say(corrected), what);
    assert.deepEqual(later.state.sent, [], what);
    // Somebody else typed it: the phone, or a person in the terminal.
    const other = rig(t);
    other.state.box = standing;
    await assert.rejects(other.say(corrected), what);
    assert.deepEqual(other.state.sent, [], what);
    assert.equal((await other.say(standing)).ok, true, what);
  }
});

test('a message behind two such commands goes to what the second one made', async (t) => {
  const r = rig(t, { late: 40 });
  const made = [NEW, THIRD];
  r.state.onClear = () => { r.state.holds = made.shift(); };
  r.state.beside = OLD;
  const results = await Promise.all(['/clear', '/fork', 'for the newest'].map((text) => r.say(text)));
  assert.deepEqual(results.map((result) => result.ok), [true, true, true]);
  assert.deepEqual(r.state.sent, [[OLD, '/clear'], [NEW, '/fork'], [THIRD, 'for the newest']]);
  assert.equal(r.state.typedInto, 'p');
});

test('a command that opens the window of a closed conversation binds what follows to that window too', async (t) => {
  for (const command of ['/fork', '/clear']) {
    // [the window the screen names: none, or one that is closed; what it names for the next message; when that was written]
    for (const stale of [null, { paneId: 'gone', workspaceId: 'w' }]) {
      const waits = rig(t, { late: 40 });
      waits.state.closed = true;
      const both = await Promise.all([command, 'only for the new chat'].map((text) => waits.say(text, { pane: stale })));
      assert.deepEqual(both.map((result) => result.ok), [true, true]);
      assert.deepEqual([waits.state.sent, waits.opened()], [[[OLD, command], [NEW, 'only for the new chat']], 1], 'written while the command was going');

      const knows = rig(t, { late: 40 });
      knows.state.closed = true;
      const { paneId } = await knows.say(command, { pane: stale });
      assert.equal(paneId, 'p', 'the screen is told which window it was');
      knows.state.later = 1000;
      assert.equal((await knows.say('only for the new chat', { pane: { paneId } })).ok, true);
      assert.deepEqual([knows.state.sent, knows.opened()], [[[OLD, command], [NEW, 'only for the new chat']], 1]);

      const unsure = rig(t, { late: 40 });
      unsure.state.closed = true;
      await unsure.say(command, { pane: stale });
      unsure.state.later = 1000;
      await assert.rejects(unsure.say('for one of them', { pane: stale }), /gave this conversation's window another one/);
      await assert.rejects(unsure.say('for one of them', { pane: null }), /gave this conversation's window another one/, 'the dead window has gone from the screen');
      assert.deepEqual([unsure.state.sent, unsure.opened()], [[[OLD, command]], 1]);
    }
  }
});

test('a window that had held others before is read from the conversation the command left', async (t) => {
  const r = rig(t, { late: 40 });
  r.goTo(THIRD);
  r.goTo(OLD);
  // The screen knows of no window, and Harbor does.
  await r.say('first');
  await Promise.all(['/clear', 'only for the new chat'].map((text) => r.say(text, { pane: null })));
  assert.deepEqual(r.state.sent, [[OLD, 'first'], [OLD, '/clear'], [NEW, 'only for the new chat']]);
});
