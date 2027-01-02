'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { createScreen } = require('../../src/main/screen/service.cjs');
const { listen } = require('../../src/main/screen/peer.cjs');
const { request, handle } = require('../../src/shared/screen-mcp.cjs');

function make(t, options = {}) {
  const rows = new Map([['a', 'pane-a'], ['b', 'pane-b']]);
  const log = { opened: [], actions: [], ended: [], notices: [], messages: [], lists: 0 };
  const events = new EventEmitter();
  let now = 1;
  const control = createScreen({
    configured: true,
    stateChanged: info => log.notices.push(info),
    now: () => now,
    target: async sessionId => {
      const paneId = rows.get(sessionId);
      return paneId && { sessionId, provider: sessionId === 'a' ? 'claude' : 'cursor', paneId };
    },
    fromPane: paneId => [...rows].find(([, pane]) => pane === paneId)?.[0],
    deliver: async (row, words) => { log.messages.push([row.sessionId, words]); return true; },
    windows: async () => {
      log.lists++;
      return [{ id: 'w-4', pid: 53, title: 'Work queue', app: 'Schedule', preferred: true }];
    },
    launch: async ({ window, mode, provider, stopped }) => {
      log.opened.push({ window, mode, provider });
      events.once('stop', stopped);
      return {
        observe: async () => ({ title: window.title, controls: ['Preview'] }),
        act: async action => { log.actions.push(action); return { detail: 'Changed' }; },
        close: () => { log.ended.push(mode); },
      };
    },
    ...options,
  });
  t.after(() => control.close());
  const owner = (action, opts) => control.owner({ sessionId: 'a', action, ...opts });
  const agent = (tool, args = {}, pane = 'pane-a') => control.agent(pane, tool, args);
  const start = async (opts = {}) => {
    const choice = await owner('choose');
    const target = choice.windows[0].id;
    const pressed = await owner('start', {
      choice: choice.id, window: target, mode: 'watch', task: 'Preview the cover.', ...opts,
    });
    assert.ok(pressed.ok, pressed.reason);
    return log.messages.at(-1)[1].match(/job ([a-f0-9]{24})/)[1];
  };
  return { control, owner, agent, rows, start, log, events, advance: ms => { now += ms; } };
}

test('a request shows a card only in its own chat and cannot open or start a window', async t => {
  const f = make(t);
  assert.ok((await f.agent('request', { task: 'Move this card', app: 'Schedule' })).ok);
  const { pending } = await f.owner('get');
  assert.equal(pending.task, 'Move this card');
  assert.ok(!(await f.owner('get', { sessionId: 'b' })).pending);
  assert.equal((await f.agent('allow', { id: pending.id })).ok, false);
  assert.equal((await f.agent('observe', { job: pending.id })).ok, false);
  assert.equal((await f.owner('decline', { request: pending.id })).ok, true);
  assert.equal(f.log.lists, 0);
  assert.equal(f.log.opened.length, 0);
  assert.equal(f.log.actions.length, 0);
});

test('a trusted press binds a job to one pane, one selection, and the exact task once', async t => {
  const f = make(t);
  const original = '  Keep “this” the same.\nThen move it.  ';
  const choice = await f.owner('choose');
  const start = { choice: choice.id, window: choice.windows[0].id, mode: 'watch', task: original, spoken: true };
  assert.equal((await f.owner('start', { ...start, sessionId: 'b' })).ok, false);
  const attempts = await Promise.all([f.owner('start', start), f.owner('start', start)]);
  assert.equal(attempts.filter(v => v.ok).length, 1);
  assert.equal(f.log.opened.length, 1);
  assert.equal(f.log.messages.length, 1);
  const [id, message] = f.log.messages[0];
  assert.equal(id, 'a');
  assert.ok(message.endsWith('\n' + original));
  const job = message.match(/job ([a-f0-9]{24})/)[1];
  assert.equal((await f.agent('observe', { job }, 'pane-b')).ok, false);
  const frame = await f.agent('observe', { job });
  assert.equal(frame.ok, true);
  const action = { job, frame: frame.frame, action: 'click', x: 12, y: 28, target: 'Preview' };
  assert.equal((await f.agent('act', action, 'pane-b')).ok, false);
  const results = await Promise.all([f.agent('act', action), f.agent('act', action)]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(f.log.actions.length, 1);
  assert.equal((await f.agent('act', action)).ok, false);
  assert.equal((await f.agent('finish', { job })).ok, true);
  assert.ok(!(await f.owner('start', start)).ok);
  assert.ok(!(await f.agent('observe', { job })).ok);
  assert.equal(f.log.ended.length, 1);
});

test('an allowed request is frozen to what the person saw on the card', async t => {
  const f = make(t);
  await f.agent('request', { task: 'Preview the summary', app: 'Schedule' });
  const old = (await f.owner('get')).pending;
  assert.equal((await f.agent('request', { task: 'Change the summary', app: 'Other' })).ok, false);
  assert.equal((await f.owner('decline', { request: 'wrong' })).ok, false);
  await f.start({ request: old.id, task: 'Substituted text' });
  assert.ok(f.log.messages.at(-1)[1].endsWith('\nPreview the summary'));
  assert.equal((await f.owner('get')).pending, null);
});

test('physical input, Stop, target loss, and expiry revoke the active pass', async t => {
  for (const reason of ['keyboard', 'escape', 'stop', 'changed', 'closed', 'expired']) {
    const f = make(t);
    const job = await f.start();
    const frame = (await f.agent('observe', { job })).frame;
    if (reason === 'changed') f.rows.set('a', 'new-pane');
    else if (reason === 'closed') f.control.drop('pane-a');
    else if (reason === 'expired') f.advance(3600000);
    else if (reason === 'stop') await f.owner('stop');
    else f.events.emit('stop', reason);
    assert.equal((await f.agent('act', { job, frame, action: 'click', target: 'Preview', x: 5, y: 2 })).ok, false, reason);
    assert.equal(f.log.actions.length, 0);
    assert.equal(f.log.ended.length, 1, reason);
  }
});

test('a cancelled launch cannot become a late permission or deliver stale work', async t => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  let ended = false;
  const f = make(t, { launch: async () => { started.resolve(); await gate.promise; return { close: () => { ended = true; } }; } });
  const choice = await f.owner('choose');
  const opening = f.owner('start', { choice: choice.id, window: choice.windows[0].id, mode: 'background', task: 'Preview' });
  await started.promise;
  await f.owner('stop');
  gate.resolve();
  assert.equal((await opening).ok, false);
  assert.equal(ended, true);
  assert.equal(f.log.messages.length, 0);
});

test('a rejected send closes the job without retrying or changing targets', async t => {
  let calls = 0;
  const f = make(t, { deliver: async () => { calls++; return false; } });
  const choice = await f.owner('choose');
  assert.equal((await f.owner('start', { choice: choice.id, window: choice.windows[0].id, mode: 'watch', task: 'Try' })).ok, false);
  assert.equal(calls, 1);
  assert.equal(f.log.ended.length, 1);
});

test('the portal exposes no grant, script, raw key stream, or application launcher', async () => {
  const list = await handle({ id: 'a', method: 'tools/list' });
  assert.deepEqual(list.result.tools.map(v => v.name), ['request', 'observe', 'act', 'finish']);
  const denial = await handle({ id: 1, method: 'tools/call', params: { name: 'start', arguments: {} } });
  assert.ok(denial.result.isError);
});

test('Windows supplies the caller identity. Claimed pane ids are ignored', { skip: process.platform !== 'win32' }, async t => {
  const name = 'test-' + randomUUID();
  const notices = [];
  const server = await listen({
    name, paneFor: pid => { notices.push(pid); return pid === process.pid ? 'right' : null; },
    invoke: (paneId, tool, args) => ({ ok: true, paneId, tool, n: args.n }),
  });
  t.after(() => server.close());
  const response = await request('observe', { paneId: 'wrong', n: 4 }, name);
  assert.equal(response.paneId, 'right');
  assert.deepEqual(notices, [process.pid]);
});

test('stop while confirming never describes a submitted step as rejected or invites a repeat', async t => {
  const issued = Promise.withResolvers(), ack = Promise.withResolvers();
  const f = make(t, { launch: async () => ({
    observe: async () => ({ controls: [] }), close() {},
    act: async () => { issued.resolve(); return ack.promise; },
  }) });
  const job = await f.start();
  const { frame } = await f.agent('observe', { job });
  const sent = f.agent('act', { job, frame, action: 'click', target: 'Preview page 1', x: 23, y: 50 });
  await issued.promise;
  await f.owner('stop');
  ack.resolve({ detail: 'Step submitted.' });
  const reply = await sent;
  assert.match(reply.reason, /may have completed/i);
  assert.match(reply.reason, /do not repeat/i);
  assert.equal((await f.agent('observe', { job })).ok, false);
});

test('a failed Allow leaves the original request on its card until delivered', async t => {
  for (const fail of ['launch', 'send']) {
    const f = make(t, fail === 'send' ? { deliver: async () => false } :
      { launch: async () => { throw Error('unavailable'); } });
    await f.agent('request', { task: 'Review the dates', app: 'Schedule', mode: 'watch' });
    const card = (await f.owner('get')).pending;
    const choice = await f.owner('choose');
    const result = await f.owner('start', { choice: choice.id, request: card.id, window: choice.windows[0].id, mode: 'watch' });
    assert.equal(result.ok, false);
    assert.deepEqual((await f.owner('get')).pending, card, fail);
    assert.equal((await f.owner('get')).running, null);
  }
});

test('Stop explains the interruption in that chat only and can be dismissed', async t => {
  const f = make(t);
  await f.start();
  f.events.emit('stop', 'mouse');
  const state = await f.owner('get');
  assert.equal(state.running, null);
  assert.match(state.ended.reason, /mouse/);
  assert.ok(!(await f.owner('get', { sessionId: 'b' })).ended);
  await f.owner('dismiss', { id: state.ended.id });
  assert.equal((await f.owner('get')).ended, null);
});

test('the pass ends with the receiving turn, or immediately on interrupt', async t => {
  for (const by of ['interrupt', 'idle', 'done', 'unknown']) {
    const f = make(t);
    const job = await f.start();
    f.control.interrupt('pane-b');
    f.control.status('pane-a', 'idle');
    assert.ok((await f.owner('get')).running);
    f.control.status('pane-a', 'working');
    if (by === 'interrupt') f.control.interrupt('pane-a');
    else f.control.status('pane-a', by);
    assert.equal((await f.owner('get')).running, null);
    assert.equal((await f.agent('observe', { job })).ok, false);
  }
});

test('a stale view rejected before dispatch costs a frame, never a second action', async t => {
  const f = make(t, { launch: async () => ({
    observe: async () => ({}), close() {},
    act: async () => { throw Object.assign(Error(), { refresh: true, userMessage: 'Observe again.' }); },
  }) });
  const job = await f.start();
  const { frame } = await f.agent('observe', { job });
  const args = { job, frame, action: 'click', target: 'Preview' };
  assert.equal((await f.agent('act', args)).ok, false);
  assert.equal((await f.agent('act', args)).ok, false);
  assert.ok((await f.agent('observe', { job })).ok);
});


test('a different message cannot inherit an unfinished pass even without a live status feed', async t => {
  const f = make(t);
  const job = await f.start();
  const { frame } = await f.agent('observe', { job });
  f.control.submitted('b', 'pane-b');
  assert.ok((await f.owner('get')).running);
  f.control.submitted('a', null);
  assert.ok(!(await f.owner('get')).running);
  assert.equal((await f.agent('act', { job, frame, action: 'click', target: 'Preview' })).ok, false);
  assert.equal(f.log.actions.length, 0);
});

test('no desktop listener returns an ordinary failure and leaves the portal client usable', { skip: process.platform !== 'win32' }, async () => {
  const gone = 'gone-' + randomUUID();
  const answer = await request('observe', {}, gone);
  assert.equal(answer.ok, false);
  assert.match(answer.reason, /Open the Harbor desktop/);
  const again = await handle({ id: 2, method: 'tools/list' });
  assert.equal(again.result.tools.length, 4);
});

test('a provisional job follows only the first real conversation of its original pane', async t => {
  let id = 'live:p';
  const f = make(t, { target: async key => key === id || key === 'live:p' ? { sessionId: id, paneId: 'p', provider: 'codex' } : null,
    fromPane: pane => pane === 'p' && id });
  const owner = args => f.control.owner({sessionId: 'live:p', ...args});
  const choice = await owner({action:'choose'});
  assert.ok((await owner({ action:'start', choice:choice.id, window:'w-4', mode:'watch', task:'Preview' })).ok);
  const job = f.log.messages[0][1].match(/job ([0-9a-f]+)/)[1];
  id = 'first';
  assert.ok((await f.control.agent('p','observe',{job})).ok);
  id = 'second';
  assert.equal((await f.control.agent('p','observe',{job})).ok, false);
  assert.equal((await owner({action:'get'})).running, null);
});

test('a new pane key resolves only to its own live row, with or without a real id yet', () => {
  const { screenSession } = require('../../src/main/screen/desktop.cjs');
  const row = { id: 'live:xy', paneId: 'xy', provider:'cursor', isLive:true };
  const other = { id:'other', paneId:'ab', isLive:true };
  const rail = {getState: () => ({model:{projects:[{sessions:[other,row]}]}})};
  assert.equal(screenSession(rail, 'pane:xy'), row);
  assert.equal(screenSession(rail, 'pane:gone'), null);
  row.id='real';
  assert.equal(screenSession(rail, 'pane:xy'), row);
  assert.equal(screenSession(rail, 'live:xy'), row);
  assert.equal(screenSession(rail, 'other'), other);
  row.isLive=false;
  assert.equal(screenSession(rail, 'real'), null);
});

test('the last window is chosen by its handle, never its Z order or a matching title', () => {
  const { windowsForVoice } = require('../../src/main/screen/desktop.cjs');
  const all = [{id:'w-4',title:'Budget',app:'Sheet',pinned:true},{id:'w-7',title:'Budget',app:'Sheet'}];
  assert.deepEqual(windowsForVoice(all,'w-7').filter(w=>w.preferred).map(w=>w.id),['w-7']);
  assert.equal(windowsForVoice(all,null).some(w=>w.preferred),false);
  assert.equal(windowsForVoice(all,'w-99').some(w=>w.preferred),false);
  assert.equal(windowsForVoice([{...all[1],remote:true}],'w-7').some(w=>w.preferred),false);
});

test('a busy turn cannot take a new pass or lose the outstanding request', async t => {
  const f = make(t,{target:async id=>({sessionId:id,paneId:'pane-a',provider:'claude',working:true})});
  await f.agent('request',{mode:'watch',task:'Preview the prices',app:'Schedule'});
  const request=(await f.owner('get')).pending;
  const list=await f.owner('choose');
  const result=await f.owner('start',{request:request.id,mode:'watch',choice:list.id,window:'w-4'});
  assert.equal(result.ok,false);
  assert.match(result.reason,/turn|finish/);
  assert.equal(f.log.opened.length,0);
  assert.deepEqual((await f.owner('get')).pending,request);
});

test('a cross-process activation can omit its handle without selecting the first listed app', () => {
  const { lastWindow, windowsForVoice } = require('../../src/main/screen/desktop.cjs');
  const listener = new Map();
  const last = lastWindow({ hookWindowMessage: (id, fn) => listener.set(id, fn) });
  const data = value => { const b = Buffer.alloc(8); b.writeUInt32LE(value); return b; };
  const all = [{ id:'w-44', pinned:true }, { id:'w-81', previous:true }];
  listener.get(28)(data(1), data(6830));
  listener.get(6)(data(1), data(0));
  assert.equal(last(), 6830);
  assert.deepEqual(windowsForVoice(all, last()).filter(w=>w.preferred).map(w=>w.id), ['w-81']);
  listener.get(6)(data(0), data(0));
  assert.equal(last(), null);
  assert.ok(windowsForVoice(all,last()).every(w=>!w.preferred));
  listener.get(6)(data(2),data(44));
  assert.equal(last(),'w-44');
  assert.deepEqual(windowsForVoice(all,last()).filter(w=>w.preferred).map(w=>w.id), ['w-44']);
});

test('a speech ticket cannot start an unselected app or a remote window', async t => {
  const f = make(t, { windows: async () => [{ id:'w-4', app:'Sheet', title:'Roster', preferred:false },
    {id:'w-5', app:'Viewer', title:'Sample', remote:true, preferred:true}] });
  for (const window of ['w-4','w-5']) {
    const c = await f.owner('choose');
    const r = await f.owner('start', { window, mode:'watch', spoken:true, choice:c.id, task:'Preview' });
    assert.equal(r.ok,false);
  }
  assert.equal(f.log.opened.length,0);
});
