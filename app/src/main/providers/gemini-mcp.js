'use strict';

// GEMINI'S TOOL SERVERS IN HARBOR'S CONNECTIONS PANEL (measured on agy 1.6.7, 2026-12-31).
//
//     MCP Servers
//     Plugins (<folder>)
//     >  ✗ broken  error: ...
//         [Restart]   Disable
//        - resting  disabled
//        ✓ tiny  Tools: ping
//     Keyboard: ↑/↓ navigate  ←/→ action  enter select  esc cancel
//
// agy's own /mcp page is the only place that says whether a server of a RUNNING window answers, so Harbor opens it on a
// window whose box is empty, reads it, and closes it. A click there takes effect in that window at once and is saved for the
// account. With no window the configured servers are listed from their files, and `agy mcp enable|disable` writes them.
//
// `agy mcp` takes its account from --gemini_dir BEFORE the word mcp, and from no environment variable: without it the
// person's first account is changed. And it says "Enabled" or "Disabled" for a name that does not exist, which it then adds
// to the file, so a name is looked up first.
const fs = require('node:fs/promises');
const path = require('node:path');
const { SCREEN_CHANGED } = require('../gemini-screen.js');

const PAGE_RE = /^\s*MCP Servers\s*$/;
const PAGE_FOOT_RE = /^\s*Keyboard: .*\besc (?:exit|cancel)\s*$/u;
const ROW_RE = /^(>| )\s{1,4}(✓|✗|-|[^\w\s[\]])\s+(\S+)(?:\s{2,}(.*?))?$/u;
const BUTTONS_RE = /^\s{3,}(?=.*\[[^\]]+\])(?:\[[^\]]+\]|[A-Z][\w ]*?)(?:\s{2,}(?:\[[^\]]+\]|[A-Z][\w ]*?))*$/;
const BUTTON = { reconnect: /^restart$/i, enable: /^enable$/i, disable: /^disable$/i, 'sign-in': /auth|sign in|log ?in/i };

// agy's page: its rows, which one the pointer is on, and the buttons open under it. Null when it is not on the screen.
function parseGeminiMcpPage(screen) {
  const lines = String(screen || '').split('\n').map((line) => line.trimEnd());
  const foot = lines.findLastIndex((line) => PAGE_FOOT_RE.test(line));
  const top = lines.slice(0, Math.max(foot, 0)).findLastIndex((line) => PAGE_RE.test(line));
  // With the message box under it, it is a page somebody quoted.
  if (top < 0 || lines.slice(foot + 1).some((line) => /^>(?:\s|$)/.test(line))) return null;
  const servers = [];
  let buttons = null;
  for (const line of lines.slice(top + 1, foot)) {
    if (servers.length && BUTTONS_RE.test(line)) {
      buttons = line.trim().split(/\s{2,}/).map((word) => ({ label: word.replace(/^\[|\]$/g, ''), chosen: word.startsWith('[') }));
      continue;
    }
    const row = ROW_RE.exec(line);
    if (!row) continue;
    const said = row[4] || '';
    const status = /auth needed/i.test(said) ? 'needs-auth' : row[2] === '✓' ? 'connected' : row[2] === '✗' ? 'failed' : said === 'disabled' ? 'disabled' : 'connecting';
    servers.push({ name: row[3], status, statusText: said, at: row[1] === '>' });
  }
  return { servers, buttons };
}

const readJson = async (file) => { try { return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')); } catch { return null; } };

// What a server is, without what it must not show: no variable, header, or argument that could carry a key.
function targetOf(server) {
  const address = server.serverUrl || server.httpUrl || server.url;
  if (address) { try { const url = new URL(address); return `${url.origin}${url.pathname}`; } catch { return 'an address'; } }
  const script = (server.args || []).map(String).find((arg) => /\.(?:[cm]?js|py)$/i.test(arg));
  return [path.basename(String(server.command)).replace(/\.exe$/i, ''), script ? path.basename(script) : null].filter(Boolean).join(' ');
}

// The configured servers by the file that holds them, the account's first. `plugins` are the folders of the ones switched on.
async function configuredServers({ geminiDir, cwd = null, plugins = [] }) {
  const files = [
    { key: 'account', label: 'This account', file: path.join(geminiDir, 'config', 'mcp_config.json') },
    ...(cwd ? [{ key: 'project', label: 'This folder', file: path.join(cwd, '.agents', 'mcp_config.json') }] : []),
    ...plugins.map((dir) => ({ key: `plugin:${path.basename(dir)}`, label: `Plugin ${path.basename(dir)}`, file: path.join(dir, 'mcp_config.json') })),
  ];
  const groups = [];
  const taken = new Set();
  for (const { key, label, file } of files) {
    const held = (await readJson(file))?.mcpServers;
    if (!held || typeof held !== 'object' || Array.isArray(held)) continue;
    const servers = [];
    for (const [name, server] of Object.entries(held)) {
      if (taken.has(name) || !(server?.command || server?.serverUrl || server?.httpUrl || server?.url)) continue;
      taken.add(name);
      servers.push({ name, target: targetOf(server), transport: server.command ? 'stdio' : 'http',
        ...(server.disabled === true ? { status: 'disabled', statusText: 'Switched off' } : { status: 'configured', statusText: 'It starts with the session' }) });
    }
    if (servers.length) groups.push({ key, label: `${label} (${file})`, servers });
  }
  return groups;
}

const owns = (screen) => Boolean(parseGeminiMcpPage(screen));
const STEP_MS = 120;
// How long agy may take for one key. Every wait ends with its answer, so only a busy computer ever gets this far.
const KEY_MS = 3000;
// Opens the page in a lent box, runs `work` on it, and closes it again. Escape goes only to the page: in the box it stops a turn.
async function onPage(io, work) {
  const until = async (test, ms) => {
    for (let waited = 0; ; waited += STEP_MS) {
      const found = test(parseGeminiMcpPage(await io.screen()));
      if (found) return found;
      if (waited >= ms) return null;
      await io.sleep(STEP_MS);
    }
  };
  const inBox = async (text, ms = 0) => {
    for (let waited = 0; ; waited += STEP_MS) {
      if (io.holds(await io.screen(), text)) return true;
      if (waited >= ms) return false;
      await io.sleep(STEP_MS);
    }
  };
  // Takes Harbor's own word out of the box again, as much of it as stands there, and only that.
  const clear = async (why) => {
    for (let left = '/mcp'; left; left = left.slice(0, -1)) if (await inBox(left, left === '/mcp' ? 600 : 0)) { await io.type('\x7f'); await inBox(left.slice(0, -1), 600); }
    return { ok: false, reason: await inBox('', 600) ? why : `${why}. Something still stands in its box: clear it in the >_ terminal` };
  };
  await io.type('/mcp');
  if (!await inBox('/mcp', KEY_MS)) return clear('Gemini did not take /mcp in its box, so nothing was opened');
  await io.type('\r');
  const page = await until((now) => now, 10_000);
  if (!page) return clear('Gemini did not open its server page');
  // One Escape for one layer: the open buttons, then the list. Until the layer is seen to go no other follows, because in the
  // box an Escape stops a running turn.
  const close = async () => {
    for (let layer = 0; layer < 3; layer += 1) {
      const now = parseGeminiMcpPage(await io.screen());
      if (!now) return true;
      // Never on the conversation: there it stops a running turn.
      try { await io.type('\x1b', owns); } catch (error) { if (error.code !== SCREEN_CHANGED) throw error; continue; }
      let gone = false;
      for (let waited = 0; waited < 4000 && !gone; waited += STEP_MS) {
        await io.sleep(STEP_MS);
        const screen = await io.screen();
        const next = parseGeminiMcpPage(screen);
        gone = next ? Boolean(now.buttons) && !next.buttons : Boolean(String(screen || '').trim());
      }
      if (!gone) return false;
    }
    return !owns(await io.screen());
  };
  let done;
  try { done = await work(page, until); } catch (error) { await close(); throw error; }
  return await close() ? done : { ...done, ok: false, reason: OPEN, message: done.message ? `${done.message}. ${OPEN}` : OPEN };
}
const OPEN = 'Gemini\'s server page is still open in the >_ terminal. Press Esc there before you send anything';

// Servers start with the window: a page with one still starting is looked at a little longer.
const readPage = (io) => onPage(io, async (page, until) => ({ ok: true, page: await until((now) => now && !now.servers.some((server) => server.status === 'connecting') && now, 4000) || page }));

// Walks to where `want` is, one key at a time, and reads after each.
async function walk(until, type, { at, want, back, on, steps }) {
  for (let step = 0; step <= steps; step += 1) {
    const from = await until((now) => { const place = now ? at(now) : -1; return place >= 0 && { place }; }, KEY_MS);
    if (!from) return false;
    if (from.place === want) return true;
    await type(from.place < want ? on : back);
    await until((now) => now && at(now) !== from.place, KEY_MS);
  }
  return false;
}

const actOnPage = (io, { name, action }) => onPage(io, async (page, until) => {
  const want = page.servers.findIndex((server) => server.name === name);
  if (want < 0) return { ok: false, message: `Gemini's page does not show ${name}. Open /mcp in the >_ terminal` };
  const unchanged = (why) => ({ ok: false, message: `${why}, so nothing was changed` });
  if (!await walk(until, io.type, { at: (now) => now.servers.findIndex((server) => server.at), want, back: '\x1b[A', on: '\x1b[B', steps: page.servers.length })) return unchanged('Gemini did not go to that server');
  const there = (now) => now?.servers.find((server) => server.at)?.name === name;
  if (!await until(there, KEY_MS)) return unchanged('Gemini\'s list moved');
  await io.type('\r');
  const open = await until((now) => there(now) && now.buttons, KEY_MS);
  const button = open ? open.findIndex(({ label }) => BUTTON[action].test(label)) : -1;
  if (button < 0) return unchanged(open ? `Gemini does not offer that for ${name} now` : 'Gemini did not show what it can do with that server');
  const chosen = (now) => (now.buttons || []).findIndex((one) => one.chosen);
  if (!await walk(until, io.type, { at: chosen, want: button, back: '\x1b[D', on: '\x1b[C', steps: open.length })
    || !await until((now) => there(now) && chosen(now) === button, KEY_MS)) return unchanged('Gemini did not go to that button');
  await io.type('\r');
  const after = await until((now) => {
    const row = now && !now.buttons && now.servers.find((server) => server.name === name);
    return row && row.status !== 'connecting' && (row.status === 'disabled') === (action === 'disable') && row;
  }, action === 'disable' ? 10_000 : 20_000);
  if (!after) return { ok: false, message: 'Gemini has not shown a result yet. Check again in a moment' };
  if (after.status === 'failed') return { ok: false, message: `${name} did not start: ${after.statusText.replace(/^error:\s*/, '')}` };
  if (after.status === 'needs-auth') return { ok: false, message: `${name} still needs a sign-in. Finish it in the browser, then restart it` };
  return { ok: true, message: after.status === 'disabled' ? 'Switched off in this session, and for the next ones of this account' : `${name} is ready. ${after.statusText}`.trim() };
});

// `resolveContext` names { account, geminiDir, cwd, plugins }, and `run(context, args)` starts agy for that account.
function createGeminiConnections({ resolveContext, run, holdPrompt, sleep = (ms) => new Promise((done) => { setTimeout(done, ms); }), now = Date.now }) {
  const lend = ({ sessionId, pane }, work) => holdPrompt({ sessionId, paneId: pane.paneId }, (io) => work({ sleep, ...io }), { owns });
  const offered = (server, live, group) => {
    if (!live) return group.key === 'account' ? [server.status === 'disabled' ? 'enable' : 'disable'] : [];
    if (server.status === 'unknown') return [];
    return server.status === 'disabled' ? ['enable'] : [...(server.status === 'needs-auth' ? ['sign-in'] : []), 'reconnect', 'disable'];
  };
  const list = async (payload = {}) => {
    const ctx = await resolveContext(payload);
    const groups = await configuredServers(ctx);
    const servers = groups.flatMap((group) => group.servers);
    let note = null;
    let live = false;
    if (payload.pane?.paneId && groups.length) {
      const seen = await lend(payload, readPage);
      live = Boolean(seen?.ok);
      if (!live) note = `${String(seen?.reason || 'The running session could not be asked').replace(/\.$/, '')}. Until then this shows what is set up, not what answers.`;
      else for (const server of servers) {
        const row = seen.page.servers.find((one) => one.name === server.name);
        Object.assign(server, row ? { status: row.status, statusText: row.statusText } : { status: 'unknown', statusText: 'Gemini\'s own page does not show it' });
      }
    }
    for (const group of groups) for (const server of group.servers) server.actions = offered(server, live, group);
    return { provider: 'gemini', home: ctx.account || null, account: ctx.account || null, cwd: ctx.cwd || null, live, checkedAt: now(), empty: !groups.length,
      note: groups.length ? note : 'No tool servers are set up for this Gemini account and folder.', groups };
  };
  const act = async (payload = {}) => {
    const { pane, name, action } = payload;
    if (!BUTTON[action]) throw new Error(`unknown action: ${action}`);
    if (pane?.paneId) { const done = await lend(payload, (io) => actOnPage(io, { name, action })); return { ok: Boolean(done.ok), message: done.message || done.reason }; }
    if (!['enable', 'disable'].includes(action)) return { ok: false, message: 'This session is not running, so there is nothing to restart' };
    const ctx = await resolveContext(payload);
    const own = (await configuredServers(ctx)).find((group) => group.key === 'account');
    if (!own?.servers.some((server) => server.name === name)) return { ok: false, message: `${name} is not one of this account's own servers` };
    const done = await run(ctx, ['mcp', action, name]);
    const off = (await readJson(path.join(ctx.geminiDir, 'config', 'mcp_config.json')))?.mcpServers?.[name]?.disabled === true;
    return off === (action === 'disable') ? { ok: true, message: `Switched ${off ? 'off' : 'on'} for the next sessions of this account` }
      : { ok: false, message: `Gemini's CLI did not change it${done?.reason ? `: ${done.reason}` : ''}` };
  };
  // A server's sign-in is agy's own: its button opens the page in the browser.
  return { list, act, signIn: (payload) => act({ ...payload, action: 'sign-in' }), signOut: async () => ({ ok: false, message: 'Gemini has no sign-out for a tool server' }) };
}

module.exports = { parseGeminiMcpPage, configuredServers, createGeminiConnections };
