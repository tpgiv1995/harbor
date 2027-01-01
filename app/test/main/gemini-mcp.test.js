'use strict';

// Gemini's tool servers in the Connections panel. The stand-in page does with each key what agy 1.6.7 did (2026-12-31).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseGeminiMcpPage, configuredServers, createGeminiConnections } = require('../../src/main/providers/gemini-mcp.js');
const { runAgyCommand } = require('../../src/main/providers/gemini-config.js');
const { statusView, hasPanel } = require('../../src/renderer/stage/connections-model.cjs');

const RULE = '─'.repeat(60);
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-mcp-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function account(name, servers) {
  const root = path.join(tmp, name);
  const file = path.join(root, '.gemini', 'config', 'mcp_config.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ mcpServers: servers }));
  return { root, file, ctx: { account: root, geminiDir: path.join(root, '.gemini'), cwd: null, plugins: [] } };
}

// agy's box and its /mcp page over these servers.
function agy(servers, { opens = true, deaf = false, late = 0, takes = Infinity } = {}) {
  const state = { box: '', open: false, at: 0, buttons: null, button: 0, keys: [] };
  const draw = () => (state.open ? ['MCP Servers', '', 'Plugins (C:\\acc\\.gemini\\config\\plugins)', ...servers.flatMap((server, i) => [
    `${i === state.at ? '>' : ' '}  ${{ connected: '✓', failed: '✗', disabled: '-' }[server.status]} ${server.name}  ${{ connected: 'Tools: ping', failed: 'error: node threw err;....0 : connection closed', disabled: 'disabled' }[server.status]}`,
    ...(i === state.at && state.buttons ? [`    ${state.buttons.map((word, n) => (n === state.button ? `[${word}]` : ` ${word} `)).join('  ')}`] : [])]),
    '', `Keyboard: ↑/↓ navigate  ${state.buttons ? '←/→ action  enter select  esc cancel' : 'enter actions  esc exit'}`, 'status'].join('\n')
    : [RULE, `>${state.box ? ` ${state.box}` : ''}`, RULE, 'status'].join('\n'));
  const type = async (keys) => {
    state.keys.push(keys);
    if (!state.open) {
      if (keys === '\r') { if (state.box === '/mcp' && opens) { state.open = true; state.box = ''; } return; }
      if (keys === '\x1b') { state.stopped = true; return; }
      state.box = keys === '\x7f' ? state.box.slice(0, -1) : state.box + keys;
      return;
    }
    if (deaf && keys !== '\x1b') return;
    if (state.buttons) {
      if (keys === '\x1b') state.buttons = null;
      else if (keys === '\x1b[C') state.button = Math.min(state.button + 1, state.buttons.length - 1);
      else if (keys === '\x1b[D') state.button = Math.max(state.button - 1, 0);
      else if (keys === '\r') {
        const row = servers[state.at];
        const word = state.buttons[state.button];
        row.status = word === 'Disable' ? 'disabled' : row.broken ? 'failed' : 'connected';
        state.buttons = null;
        state.at = 0;
      }
      return;
    }
    if (keys === '\x1b') state.open = false;
    else if (keys === '\x1b[B') state.at = Math.min(state.at + 1, servers.length - 1);
    else if (keys === '\x1b[A') state.at = Math.max(state.at - 1, 0);
    else if (keys === '\r') { state.buttons = ['Restart', servers[state.at].status === 'disabled' ? 'Enable' : 'Disable']; state.button = 0; }
  };
  // `late`: how many reads the old page stays up after an Escape took it away. `takes`: how many letters the box takes.
  let stale = null;
  const screen = async () => { if (stale && (stale.left -= 1) >= 0) return stale.page; stale = null; return draw(); };
  const press = async (keys) => {
    if (keys === '\x1b' && late) { const page = draw(); await type(keys); stale = { page, left: late }; return; }
    await type(state.open || keys.length === 1 ? keys : keys.slice(0, takes));
    if (keys.length > 1) state.keys[state.keys.length - 1] = keys;
  };
  const io = { screen, type: press, sleep: async () => {}, holds: (screen, line) => !/MCP Servers/.test(screen) && screen.split('\n')[1] === `>${line && ` ${line}`}` };
  return { state, holdPrompt: async (at, work, options) => { state.owns = options.owns; return work(io); } };
}
const rows = (data) => data.groups.flatMap((group) => group.servers.map((server) => [server.name, server.status, server.actions.join(' ')]));

test('the page is read with its rows, its pointer, and its open buttons, and a quoted page is none', () => {
  const page = ['MCP Servers', 'Plugins (C:\\x)', '   ✗ broken  error: node threw err;....0 : connection closed', '>  ✓ tiny  Tools: ping, pong', '     Restart   [Disable]', '   - resting  disabled', '   ✗ mail  [Auth Needed]', 'Keyboard: ↑/↓ navigate  ←/→ action  enter select  esc cancel', 'status'].join('\n');
  const read = parseGeminiMcpPage(page);
  assert.deepEqual(read.servers.map((server) => [server.name, server.status, server.at]), [['broken', 'failed', false], ['tiny', 'connected', true], ['resting', 'disabled', false], ['mail', 'needs-auth', false]]);
  assert.deepEqual(read.buttons, [{ label: 'Restart', chosen: false }, { label: 'Disable', chosen: true }]);
  assert.equal(parseGeminiMcpPage(`${page}\n${RULE}\n>\n${RULE}`), null);
  assert.equal(parseGeminiMcpPage('MCP Servers\nnothing'), null);
});

test('servers are listed by the file that holds them, and nothing that could be a key is shown', async () => {
  const { ctx } = account('files', { mail: { command: 'C:\\node.exe', args: ['C:\\srv\\mail.mjs', '--token=abc', 'sk-live-1'], env: { KEY: 'abc' } }, web: { serverUrl: 'https://user:pw@example.com/mcp?key=abc', headers: { Authorization: 'Bearer abc' } }, off: { command: 'x', disabled: true }, ghost: { disabled: true } });
  const cwd = path.join(tmp, 'work');
  fs.mkdirSync(path.join(cwd, '.agents'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers: { mail: { command: 'y' }, here: { command: 'z' } } }));
  const groups = await configuredServers({ ...ctx, cwd });
  assert.deepEqual(groups.map((group) => [group.key, group.servers.map((server) => [server.name, server.target, server.status])]), [
    ['account', [['mail', 'node mail.mjs', 'configured'], ['web', 'https://example.com/mcp', 'configured'], ['off', 'x', 'disabled']]], ['project', [['here', 'z', 'configured']]]]);
  assert.doesNotMatch(JSON.stringify(groups), /abc|sk-live|user:pw/);
});

test('a running window is asked on its own page, which is closed again', async () => {
  const { ctx } = account('live', { broken: { command: 'a' }, resting: { command: 'a', disabled: true }, tiny: { command: 'a' }, gone: { command: 'a' } });
  const window = agy([{ name: 'broken', status: 'failed' }, { name: 'resting', status: 'disabled' }, { name: 'tiny', status: 'connected' }]);
  const panel = createGeminiConnections({ resolveContext: async () => ctx, holdPrompt: window.holdPrompt, sleep: async () => {} });
  const data = await panel.list({ sessionId: 'a', pane: { paneId: 'p' } });
  assert.deepEqual([data.live, data.note], [true, null]);
  assert.deepEqual(rows(data), [['broken', 'failed', 'reconnect disable'], ['resting', 'disabled', 'enable'], ['tiny', 'connected', 'reconnect disable'], ['gone', 'unknown', '']]);
  assert.deepEqual([window.state.open, window.state.box, window.state.stopped], [false, '', undefined], 'Escape never reached the box');
  assert.equal(window.state.owns('MCP Servers\n>  ✓ a  Tools: b\nKeyboard: ↑/↓ navigate  enter actions  esc exit'), true, 'no card is drawn for Harbor\'s own page');
});

test('each button does what it says in the window, and a server that fails says why', async () => {
  const servers = [{ name: 'broken', status: 'failed', broken: true }, { name: 'resting', status: 'disabled' }, { name: 'tiny', status: 'connected' }];
  const window = agy(servers);
  const panel = createGeminiConnections({ resolveContext: async () => null, holdPrompt: window.holdPrompt, sleep: async () => {} });
  const act = (name, action) => panel.act({ sessionId: 'a', pane: { paneId: 'p' }, name, action });
  assert.match((await act('tiny', 'disable')).message, /^Switched off in this session/);
  assert.equal(servers[2].status, 'disabled');
  assert.deepEqual(await act('resting', 'enable'), { ok: true, message: 'resting is ready. Tools: ping' });
  const failed = await act('broken', 'reconnect');
  assert.deepEqual([failed.ok, /^broken did not start: node threw/.test(failed.message)], [false, true]);
  assert.match((await act('nobody', 'enable')).message, /does not show nobody/);
  assert.match((await act('resting', 'sign-in')).message, /does not offer that/);
  assert.deepEqual([window.state.open, window.state.stopped], [false, undefined]);
});

test('a page that does not open leaves the box empty and the list says what it is', async () => {
  const { ctx } = account('shut', { tiny: { command: 'a' } });
  const window = agy([], { opens: false });
  const data = await createGeminiConnections({ resolveContext: async () => ctx, holdPrompt: window.holdPrompt, sleep: async () => {} }).list({ sessionId: 'a', pane: { paneId: 'p' } });
  assert.equal(window.state.box, '');
  assert.match(data.note, /did not open its server page.*what is set up, not what answers/);
  assert.deepEqual(rows(data), [['tiny', 'configured', 'disable']]);
  const refused = await createGeminiConnections({ resolveContext: async () => ctx, holdPrompt: async () => ({ ok: false, reason: 'A question is waiting' }) }).act({ pane: { paneId: 'p' }, name: 'tiny', action: 'disable' });
  assert.deepEqual(refused, { ok: false, message: 'A question is waiting' });
});

test('with no window the account\'s own file is changed through agy, only for a name it holds', async () => {
  const { ctx, file } = account('closed', { tiny: { command: 'a' } });
  const ran = [];
  const run = async (at, args) => { ran.push([at.account, args]); const held = JSON.parse(fs.readFileSync(file)); if (args[1] === 'disable') held.mcpServers.tiny.disabled = true; else delete held.mcpServers.tiny.disabled; fs.writeFileSync(file, JSON.stringify(held)); return { ok: true }; };
  const panel = createGeminiConnections({ resolveContext: async () => ctx, run, holdPrompt: async () => { throw new Error('no window'); } });
  assert.deepEqual(rows(await panel.list({ sessionId: 'a' })), [['tiny', 'configured', 'disable']]);
  assert.deepEqual(await panel.act({ name: 'tiny', action: 'disable' }), { ok: true, message: 'Switched off for the next sessions of this account' });
  assert.deepEqual(rows(await panel.list({ sessionId: 'a' })), [['tiny', 'disabled', 'enable']]);
  assert.equal((await panel.act({ name: 'typo', action: 'disable' })).ok, false);
  assert.equal((await panel.act({ name: 'tiny', action: 'reconnect' })).ok, false);
  assert.deepEqual(ran, [[ctx.account, ['mcp', 'disable', 'tiny']]], 'agy adds a name it does not know, so it never gets one');
  const same = createGeminiConnections({ resolveContext: async () => ctx, run: async () => ({ ok: false, reason: 'no' }) });
  assert.match((await same.act({ name: 'tiny', action: 'enable' })).message, /did not change it: no/);
});

test('agy\'s command gets the account\'s folder before the command', async () => {
  const calls = [];
  const execFile = async (file, args, options) => { calls.push([args, options.windowsHide]); return { stdout: '' }; };
  await runAgyCommand({ bin: 'C:\\agy.exe', account: 'C:\\acc', args: ['mcp', 'disable', 'tiny'], env: {}, platform: 'win32', execFile });
  await runAgyCommand({ bin: 'C:\\agy.exe', args: ['mcp', 'list'], env: {}, platform: 'win32', execFile });
  assert.deepEqual(calls, [[[`--gemini_dir=${path.join('C:\\acc', '.gemini')}`, 'mcp', 'disable', 'tiny'], true], [['mcp', 'list'], true]]);
  assert.equal((await runAgyCommand({ bin: 'x', args: [], env: {}, execFile: async () => { throw Object.assign(new Error('e'), { stderr: 'a\nno such server\n' }); } })).reason, 'no such server');
});

test('the panel opens for Claude and Gemini, and names a server that waits for its session', () => {
  assert.deepEqual(['claude', undefined, 'gemini', 'codex', 'cursor'].map(hasPanel), [true, true, true, false, false]);
  assert.equal(statusView({ status: 'configured' }).label, 'Starts with the session');
});

test('a page drawn late gets one Escape: in the conversation a second one would stop the turn', async () => {
  const { ctx } = account('late', { tiny: { command: 'a' } });
  for (const late of [3, 60]) {
    const window = agy([{ name: 'tiny', status: 'connected' }], { late });
    const data = await createGeminiConnections({ resolveContext: async () => ctx, holdPrompt: window.holdPrompt, sleep: async () => {} }).list({ sessionId: 'a', pane: { paneId: 'p' } });
    assert.deepEqual([window.state.keys.filter((key) => key === '\x1b').length, window.state.stopped], [1, undefined], String(late));
    if (late === 60) assert.match(data.note, /page is still open/); else assert.deepEqual(rows(data), [['tiny', 'connected', 'reconnect disable']]);
  }
});

test('a command the box took half of is taken out again, and nothing else is', async () => {
  const { ctx } = account('half', { tiny: { command: 'a' } });
  const window = agy([{ name: 'tiny', status: 'connected' }], { takes: 3 });
  const data = await createGeminiConnections({ resolveContext: async () => ctx, holdPrompt: window.holdPrompt, sleep: async () => {} }).list({ sessionId: 'a', pane: { paneId: 'p' } });
  assert.deepEqual([window.state.box, window.state.open], ['', false]);
  assert.match(data.note, /did not take \/mcp/);
  assert.doesNotMatch(data.note, /still stands/);
});
