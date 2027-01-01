'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { prepareClaudeLine, supported } = require('../../src/main/claude-line/launch.cjs');
const { createClaudeLine } = require('../../src/main/claude-line/client.cjs');
const { openCompanion } = require('../../src/main/claude-line/companion.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-line-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return { HARBOR_SESSIOND_DIR: dir };
}

test('only a supported local Claude in a pane gets a mod, with its files outside the project and profile', () => {
  assert.equal(supported('2.1.335'), false);
  assert.equal(supported('2.1.358'), true);
  assert.equal(supported('unknown'), false);
  assert.equal(supported('2.1.3'), false);
  assert.equal(supported('2.2.0'), true);
  assert.equal(supported('3.0.0'), true);
});

test('launch and resume preserve the command, prompt and permission flags, and leave the source mod alone', t => {
  const env = fixture(t);
  for (const flag of ['--session-id', '--resume']) {
    const argv = ['claude', '--permission-mode', 'auto', flag, randomUUID(), 'keep  these  spaces'];
    const before = [...argv];
    const child = {};
    prepareClaudeLine({ argv, child, env, preferences: { claudeTerminalInput: true }, version: '2.1.358' });
    prepareClaudeLine({ argv, child, env, version: '2.1.335' });
    assert.deepEqual(argv, before);
    assert.deepEqual(child, {});
    prepareClaudeLine({ argv, child, env, version: '2.1.358' });
    const at = argv.indexOf('--plugin-dir');
    assert.equal(at, 1);
    const mod = argv[at + 1];
    assert.equal(path.relative(env.HARBOR_SESSIOND_DIR, mod).startsWith('..'), false);
    for (const file of ['.claude-plugin/plugin.json', 'hooks/hooks.json', 'hooks/register.mjs']) {
      assert.equal(fs.readFileSync(path.join(mod, file), 'utf8'), fs.readFileSync(path.join(__dirname, '../../src/main/claude-line/mod', file), 'utf8'));
    }
    assert.ok(fs.statSync(child.HARBOR_LINE_COMPANION).isFile());
    assert.equal(child.HARBOR_LINE_PROCESS, process.execPath);
    assert.deepEqual([argv[0], ...argv.slice(3)], before);
  }
});

test('an absent line leaves the message entirely to the existing sender', async t => {
  const env = fixture(t);
  const line = createClaudeLine({ env });
  const result = await line.send({ pane: { pid: process.pid }, sessionId: randomUUID(), text: 'hi' });
  assert.equal(result, null);
});

async function boot(t, handler) {
  const env = fixture(t);
  const sessionId = randomUUID(), pid = process.pid;
  const line = createClaudeLine({ env });
  const sent = [];
  const companion = await openCompanion({ env, pid, send: row => {
    sent.push(row);
    handler(row, msg => companion.receive({ id: row.id, ...msg }), companion);
  } });
  t.after(async () => companion.close());
  companion.receive({ type: 'ready', sessionId, status: 'idle' });
  await companion.published();
  const send = (over = {}) => line.send({ pane: { pid }, sessionId, text: 'A  line\n  and another.', ...over });
  return { send, companion, sent, env, sessionId, pid };
}

test('a command accepted before the response was lost is never typed a second time', async t => {
  const { send, sent } = await boot(t, (row, reply, server) => {
    server.disconnect();
    reply({ type: 'delivered' });
  });
  assert.equal((await send()).type, 'delivered');
  assert.equal(sent.length, 1);
});

test('a request id identifies one send, identical text with a new id is sent again', async t => {
  const { send, sent } = await boot(t, (_row, reply) => reply({ type: 'delivered' }));
  const requestId = randomUUID();
  for (const args of [{ requestId }, { requestId }, {}]) assert.equal((await send(args)).type, 'delivered');
  assert.equal(sent.length, 2);
});

test('a stale session cannot use a new conversation on the same process', async t => {
  const { send, sent, companion } = await boot(t, () => assert.fail());
  companion.receive({ type: 'ready', status: 'idle', sessionId: randomUUID() });
  await assert.rejects(send(), { code: 'TARGET_CHANGED' });
  assert.equal(sent.length, 0);
});

test('refusal before entering can switch to the typed path, uncertain results never can', async t => {
  const { send } = await boot(t, (row, reply) => reply({ type: row.text === 'not supported' ? 'fallback' : 'uncertain' }));
  assert.equal(await send({ text: 'not supported' }), null);
  await assert.rejects(send(), { code: 'INPUT_UNCONFIRMED' });
});

test('only the requested image and one Enter can go to the pane', async t => {
  const { send, sent } = await boot(t, (row, reply) => {
    if (row.type === 'send') reply({ type: 'key', kind: 'picture', index: 0 });
    if (row.type === 'written' && row.kind === 'picture') reply({ type: 'key', kind: 'enter' });
    if (row.type === 'written' && row.kind === 'enter') reply({ type: 'delivered' });
  });
  const keys = [];
  const result = await send({ images: ['chosen.png'], write: step => keys.push(step) });
  assert.equal(result.type, 'delivered');
  assert.equal(sent[0].pictures, 1);
  assert.deepEqual(keys, [{ kind: 'picture', path: 'chosen.png' }, { kind: 'enter' }]);
});

test('turning the line off leaves an open session on the terminal path', async t => {
  const { env, sessionId, pid } = await boot(t, () => assert.fail());
  const line = createClaudeLine({ env, enabled: () => false });
  assert.equal(await line.send({ pane: { pid }, sessionId, text: 'Hi' }), null);
});


test('the direct status follows a clear, wins over old transcript activity, and stops with the child', async t => {
  const { createLiveSessions } = require('../../src/main/providers/live-sessions.js');
  const { mergeSidebarModel } = require('../../src/shared/sidebar-model.cjs');
  const { runStateCue } = require('../../src/shared/session-run-state.cjs');
  const { sessionId, pid, companion, env } = await boot(t, () => {});
  let next;
  const live = createLiveSessions({ lineEnv: env, onChange: ids => next?.(ids) });
  t.after(() => live.close());
  const change = (id, act) => new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('no status event')), 3000);
    next = ids => { if (ids.includes(id)) { clearTimeout(deadline); resolve(); } };
    Promise.resolve(act()).catch(reject);
  });
  await change(sessionId, () => live.start());
  const pane = { pane_id: 'window', workspace_id: 'folder', pid, agent: 'claude', agent_session: { kind: 'id', value: sessionId } };
  const project = () => live.withClaudeState(pane);
  assert.equal(project().agent_status, 'idle');
  assert.equal(live.withClaudeState({ ...pane, agent: 'gemini' }).agent_status, undefined);
  const later = randomUUID();
  for (const [status, wanted] of [['busy', 'running'], ['waiting', 'blocked'], ['idle', 'ready']]) {
    await change(later, () => companion.receive({ type: 'state', sessionId: later, status }));
    const p = project();
    assert.equal(p.agent_session.value, later);
    const rail = mergeSidebarModel({ livePanes: [p], workspaces: [{ workspace_id: 'folder', label: 'Sample' }] });
    const row = rail.projects.flatMap(x => x.sessions).find(x => x.id === later);
    assert.ok(row?.claudeLine);
    assert.equal(runStateCue(row, p, { working: true }).kind, wanted);
    if (status === 'idle') {
      const background = { outstanding: [{ kind: 'agent', startedMs: Date.now() }] };
      assert.equal(runStateCue({ ...row, background }, p, { working: true }).kind, 'background');
    }
    assert.doesNotMatch(JSON.stringify(row), /"key"|"channel"/);
  }
  await change(later, () => companion.close());
  assert.equal(project(), pane);
});

test('a direct prompt is mine in the thread and recall, including while queued', () => {
  const { TranscriptParser } = require('../../src/main/providers/transcript.js');
  const { indexer, candidate } = require('../../src/main/providers/own-messages.cjs');
  const { sentWords } = require('../../src/main/providers/sent-words.js');
  const sessionId = randomUUID(), origin = { kind: 'plugin', name: 'harbor-input', asUser: true };
  const make = (time, fields) => ({ timestamp: new Date(time).toISOString(), sessionId, ...fields });
  const mine = make(4400, { type: 'user', uuid: randomUUID(), promptSource: 'system', origin, message: { role: 'user', content: 'second' } });
  const queued = make(5200, { type: 'attachment', uuid: randomUUID(), attachment: { type: 'queued_command', origin, prompt: 'third' } });
  assert.equal(candidate('claude', mine), true);
  assert.equal(candidate('claude', queued), true);
  assert.equal(candidate('claude', { ...mine, origin: { ...origin, name: 'other' } }), false);
  assert.equal(candidate('claude', { ...mine, origin: { ...origin, asUser: false } }), false);
  sentWords.note(sessionId, 'first', 1000);
  sentWords.settle(sessionId, 1100);
  assert.equal(sentWords.find(sessionId, 1050), 'first');
  assert.equal(sentWords.find(sessionId, 4300), null);
  const parser = new TranscriptParser('claude');
  const list = indexer(parser, () => {});
  const q = (operation, time) => make(time, { type: 'queue-operation', operation });
  [q('enqueue', 4300), q('dequeue', 4350), mine, queued].forEach((r, i) => list.accept(r, i, i + 1));
  assert.deepEqual(parser.blocks.filter(b => b.kind === 'user').map(b => b.text), ['second', 'third']);
  assert.deepEqual(list.rows.map(r => r.excerpt), ['second', 'third']);
});

test('a phone light updates only its current pane without replacing the list or another light', () => {
  const { withSessionState } = require('../../web/src/rail/session-state.cjs');
  const { coalesceKey } = require('../../src/server/transport/ws.js');
  const session = { id: 'one', paneId: 'here', isLive: true, provider: 'claude', agentStatus: 'idle' };
  const other = { ...session, id: 'two', paneId: 'there' };
  const model = { projects: [{ sessions: [session, other] }] };
  const change = { sessionId: 'one', paneId: 'here', at: 20, status: 'blocked' };
  const next = withSessionState(model, change);
  assert.equal(next.projects[0].sessions[0].waits, true);
  assert.equal(next.projects[0].sessions[1], other);
  assert.equal(withSessionState(next, { ...change, at: 19, status: 'idle' }), next);
  assert.equal(withSessionState(next, { ...change, at: 21, paneId: 'elsewhere' }), next);
  const key = event => coalesceKey('sidebar:update', [event]);
  assert.notEqual(key({ sessionState: change }), key({ model }));
  assert.notEqual(key({ sessionState: change }), key({ sessionState: { ...change, sessionId: 'two' } }));
  assert.equal(key({ sessionState: change }), key({ sessionState: { ...change, status: 'idle' } }));
});

// Run the shipping hook against the documented event shapes. Let the test
// advance the queue, tool and dialog independently of process timing.
async function hook(t, initial = 'idle') {
  const source = require('node:url').pathToFileURL(path.join(__dirname, '../../src/main/claude-line/mod/hooks/register.mjs'));
  const { register } = await import(source.href + '?' + randomUUID());
  const { EventEmitter, once } = require('node:events');
  const bus = new EventEmitter(), hooks = {}, written = [];
  let status = initial, box = '', fire;
  const sessionId = randomUUID();
  const api = {
    clock: { after(_ms, fn) { fire = fn; return { cancel: () => { fire = null; } }; } },
    env: { get: () => 'test' },
    session: { id: () => sessionId, info: () => ({ state: { status } }) },
    process: {
      open: () => ({ token: 1 }),
      send({ text }) { const msg = JSON.parse(text); written.push(msg); bus.emit(msg.type, msg); },
      async read() { const [m] = await once(bus, 'receive'); return m; },
      close: async () => {},
    },
    prompt: {
      read: () => ({ text: box }),
      fill({ text, mode }) {
        assert.equal(mode, 'append');
        box += text;
        return { text: box, isFilled: true };
      },
      submit: async ({ text, asUser }) => ({ text, origin: { asUser } }),
    },
  };
  const event = (name, data, next = e => e) => hooks[name](api, data, next);
  const change = value => event('session.state', { status: status = value, waitingFor: value === 'waiting' ? 'permission prompt' : null });
  register((name, handler) => { hooks[name] = handler; });
  const ready = once(bus, 'ready');
  event('session.start', { isInteractive: true });
  await ready;
  t.after(() => bus.emit('receive', { exit: true }));
  const input = row => bus.emit('receive', { stream: 'stdout', text: JSON.stringify(row) + '\n' });
  const send = (text, options) => {
    const input = { type: 'send', id: randomUUID(), sessionId, text, pictures: 0, ...options };
    bus.emit('receive', { stream: 'stdout', text: JSON.stringify(input) + '\n' });
    return input;
  };
  const output = async type => written.find(m => m.type === type) || (await once(bus, type))[0];
  return { api, event, change, send, input, output, written, expire: () => fire?.() };
}

test('the busy queue confirms on acceptance without waiting for the running tool', async t => {
  const h = await hook(t, 'busy');
  const original = ' \u200bTo\u0301p  \n' + 'a'.repeat(20000) + '\n ';
  const box = ' Tóp  \n' + 'a'.repeat(20000) + '\n ';
  h.api.prompt.submit = () => assert.fail('a pending tool can hold this call for minutes');
  h.send(original, { box });
  assert.equal((await h.output('key')).kind, 'enter');
  let queued;
  await h.event('prompt.submit', { origin: { kind: 'composer' }, text: box.trimEnd() }, e => (queued = e));
  assert.equal(queued.text, original);
  await h.output('delivered');
  h.change('waiting');
  h.expire();
  assert.deepEqual(h.written.map(m => m.type), ['ready', 'pending', 'key', 'delivered', 'state']);
});

test('a Stop in flight waits for idle, then takes only the matching draft', async t => {
  const h = await hook(t, 'busy');
  h.api.prompt.submit = async () => ({ drop: 'the session was stopped and nobody has sent input since' });
  h.send('after ', { afterStop: true });
  await h.output('pending');
  assert.equal(h.written.some(m => m.type === 'key'), false);
  h.change('idle');
  await h.output('key');
  const response = await h.event('prompt.submit', { origin: { kind: 'composer' }, text: 'changed' }, () => assert.fail());
  assert.ok(response.drop);
  assert.equal((await h.output('refused')).reason, 'draft');
});

test('a command asking for permission frees the pane before the answer', async t => {
  const h = await hook(t);
  const running = Promise.withResolvers(), asked = Promise.withResolvers();
  h.api.command = { run({ command }) { asked.resolve(command); return running.promise; } };
  h.send('/sample');
  assert.equal(await asked.promise, 'sample');
  h.change('waiting');
  assert.equal((await h.output('delivered')).type, 'delivered');
  running.resolve();
  await running.promise;
  assert.equal(h.written.filter(m => m.type === 'delivered').length, 1);
});

test('old Stop from a preceding turn cannot delay the current busy send', async t => {
  const { send, sent, companion, sessionId } = await boot(t, (_row, reply) => reply({ type: 'delivered' }));
  const old = Date.now() - 100;
  companion.receive({ type: 'state', status: 'busy', sessionId });
  await send({ afterStop: old });
  assert.equal(sent[0].afterStop, false);
});

test('during compaction only an acknowledged Enter, cleared draft and a new matching enqueue confirm', async t => {
  const h = await hook(t, 'busy');
  h.event('classic.PreCompact', { trigger: 'manual' });
  const original = 'word  \n';
  const { id } = h.send(original);
  const key = await h.output('key');
  assert.equal(key.kind, 'enter');
  h.event('prompt.change', { origin: { kind: 'clear' }, text: '' });
  assert.equal(h.written.some(r => r.type === 'delivered'), false);
  h.input({ id, type: 'written', kind: 'enter' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.written.some(r => r.type === 'delivered'), false);
  h.input({ id, type: 'enqueued' });
  await h.output('delivered');
  h.event('classic.PostCompact', { trigger: 'manual' });
  const reply = await h.event('prompt.submit', { origin: { kind: 'composer' }, text: 'word' });
  assert.equal(reply.text, original);
  assert.equal(h.written.filter(m => m.type === 'delivered').length, 1);
});

test('a compaction reads only new wordless queue records of the named session', async t => {
  const { watchEnqueue } = require('../../src/main/claude-line/compact-queue.cjs');
  const dir = fixture(t).HARBOR_SESSIOND_DIR;
  const sessionId = randomUUID(), file = path.join(dir, sessionId + '.jsonl');
  const entry = extra => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', sessionId,
    timestamp: new Date().toISOString(), ...extra }) + '\n';
  fs.writeFileSync(file, entry({}));
  assert.equal(watchEnqueue(file, randomUUID(), () => assert.fail()), undefined);
  const result = Promise.withResolvers();
  const close = watchEnqueue(file, sessionId, () => result.resolve(true));
  t.after(close);
  fs.appendFileSync(file, entry({ sessionId: randomUUID() }) + entry({ content: 'different' })
    + entry({ operation: 'remove' }) + entry({ timestamp: new Date(0).toISOString() }));
  const tail = entry({});
  fs.appendFileSync(file, tail.slice(0, 32));
  fs.appendFileSync(file, tail.slice(32));
  const timer = setTimeout(() => result.reject(new Error('missed enqueue')), 3000);
  try { assert(await result.promise); } finally { clearTimeout(timer); }
});

test('a Stop sent on another connection reaches the same waiting turn', async t => {
  const { sent, send, companion, sessionId, env, pid } = await boot(t, (_row, reply) => reply({ type: 'delivered' }));
  companion.receive({ type: 'state', status: 'busy', sessionId });
  await companion.published();
  const other = createClaudeLine({ env });
  await other.stop(pid);
  await send();
  assert.equal(sent[0].afterStop, true);
  await other.stop(pid, false);
  await send();
  assert.equal(sent[1].afterStop, false);
});
