'use strict';

// THE BROWSERS AGENTS RUN OUT OF SIGHT (2027-01-01). Agents test pages in browsers that have no window, several at a
// time: 8 GB of them with nothing on screen to say so, or whose they were. This finds each one, its memory and its
// share of the processor, the session it belongs to and the script that drives it, and can close it.
//
// Whose: an agent's commands inherit CLAUDE_CODE_SESSION_ID or CODEX_THREAD_ID, and a browser inherits it from the
// script that started it. The chain of parents alone is not enough: Git Bash leaves gaps in it on Windows.
//
// Last used: Windows notes when each thread began to wait, and the thread that reads an agent's commands waits from
// one command to the next. So one look says when the last command came, to a tenth of a second, without anybody
// having watched, and a page that animates or runs a timer does not count as use. Chromium names that thread;
// Firefox and WebKit do not, and for them nothing is claimed.
//
// What it costs: one look is a copy of the process table, 57 ms on a machine with every thread busy, so it runs in a
// thread of its own. Nobody asks unless the Computer card is open, and the thread ends a minute after the last question.

const http = require('node:http');
const path = require('node:path');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { sessionUse } = require('./session-use.js');

const REST_MS = 60_000;
const SPAN_MS = 30_000; // two looks further apart than this say nothing about the processor now
const FIRST_MS = 900; // the first look waits this long for a second one, so the card opens with the processor's figures
const TABS_MAX = 60;
const NAMES = ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID'];
const OWN = 'HARBOR_E2E_USER_DATA'; // a test copy of Harbor sees only what its harness started (isolation.js)
// Playwright and Puppeteer talk over a pipe; a browser opened with a port has only the second thread, which also
// wakes for what the browser sends back.
const LISTENERS = ['DevToolsPipeHandlerReadThread', 'Chrome_DevToolsHandlerThread'];

const BROWSER = /^(chrome|chromium|chrome-headless-shell|headless_shell|msedge|brave|firefox|camoufox|playwright)\.exe$/i;
const EMULATOR = /^qemu-system-[\w-]+\.exe$/i;
const LINUX = /^vmmem\w*$/i;
const DRIVEN = /(?:^|[\s"])--?(?:headless|remote-debugging-(?:pipe|port)|juggler|inspector-pipe)/i;
const NO_WINDOW = /(?:^|[\s"])--?headless(?![\w-])/i;
const RUNTIME = /^(node|python[\w.]*|py|bun|deno|tsx)\.exe$/i;
const LABELS = { chrome: 'Chrome', msedge: 'Edge', brave: 'Brave', firefox: 'Firefox', camoufox: 'Camoufox', playwright: 'WebKit' };

const EPOCH_MS = 11644473600000;
const keyOf = (row) => `${row.pid}:${row.created}`;
const words = (command) => [...String(command || '').matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);

// The script a command runs: a file of ours, or the package it belongs to when it is somebody's tool.
function scriptOf(command) {
  for (const word of words(command).slice(1)) {
    if (word.startsWith('-') || !/\.(?:[cm]?[jt]sx?|py)$/i.test(word)) continue;
    const at = word.match(/^.*(?:node_modules|site-packages)[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/i);
    return at ? { tool: at[1].replace('\\', '/') } : { file: word.split(/[\\/]/).pop() };
  }
  return null;
}

// Everything started by `root`, itself included. A process id is used again after its owner is gone, so a child that
// is older than its parent is somebody else's.
function treeOf(root, children) {
  const tree = [];
  const queue = [root];
  const seen = new Set();
  while (queue.length) {
    const row = queue.pop();
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    tree.push(row);
    for (const child of children.get(row.pid) || []) if (child.created >= row.created) queue.push(child);
  }
  return tree;
}

function parentsOf(row, table) {
  const parents = [];
  let at = row;
  while (parents.length < 12) {
    const next = table.get(at.ppid);
    if (!next || next.pid === at.pid || next.created > at.created) break;
    parents.push(next);
    at = next;
  }
  return parents;
}

// Both can be set: a Codex job started by a Claude session has its caller's id too. The nearest agent among the
// parents decides; with a gap in the chain Codex does, because Claude starts Codex far more often than the reverse.
function sessionsOf(env, parents) {
  const near = parents.find((row) => /^(claude|codex)\b/i.test(row.name));
  const order = near && /^claude/i.test(near.name) ? NAMES : [...NAMES].reverse();
  return order.map((name) => env?.[name]).filter((id) => /^[\w-]{6,80}$/.test(id || ''));
}

// One look. `before` is what the last one returned as `used`; without it nothing is said about the processor.
function gather({ table, commandLine, origin, waited = () => null, own = null, now = Date.now(), before = null, threads = 1 }) {
  const rows = [...table.values()];
  const children = new Map();
  for (const row of rows) {
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row);
  }
  const span = before ? now - before.at : 0;
  const used = { at: now, cpu: new Map(rows.map((row) => [keyOf(row), row.cpuUsec])) };
  const items = [];
  const listed = new Set(); // what has a line of its own in the card
  const apart = new Set(); // and of that, what belongs to no session
  const add = (row, kind, facts) => {
    const tree = kind === 'linux' ? [row] : treeOf(row, children);
    let busy = 0;
    for (const member of tree) {
      listed.add(member.pid);
      busy += Math.max(0, member.cpuUsec - (before?.cpu.get(keyOf(member)) ?? 0));
    }
    // A browser the last look did not have is younger than the span: all its work falls inside it.
    const known = span > 500 && span < SPAN_MS;
    // The linux machine's memory belongs to its guest, so Windows calls none of it private.
    const bytes = tree.reduce((sum, member) => sum + (kind === 'linux' ? member.workingSet : member.privateSet), 0);
    if (!facts.sessions.length && !facts.pane) for (const member of tree) apart.add(member.pid);
    items.push({ id: keyOf(row), kind, hidden: true, startedAt: Number(row.created) / 10000 - EPOCH_MS,
      memoryMB: Math.round(bytes / 1024 ** 2), cpuPct: known ? Math.round((busy / 10 / span / threads) * 10) / 10 : null, ...facts });
  };
  const roots = new Set();
  for (const row of rows) {
    const browser = BROWSER.test(row.name);
    if (!browser && !EMULATOR.test(row.name)) continue;
    const command = commandLine(row.pid);
    if (browser && (/\s"?--type=/.test(command) || !DRIVEN.test(command))) continue;
    roots.add(row.pid);
    row.command = command;
  }
  for (const pid of roots) {
    const row = table.get(pid);
    const parents = parentsOf(row, table);
    if (parents.some((parent) => roots.has(parent.pid))) continue; // Firefox starts itself a second time
    const from = origin(pid, own ? [...NAMES, OWN] : NAMES);
    if (own && (!from?.env?.[OWN] || path.resolve(from.env[OWN]) !== own)) continue;
    let script = null;
    let tool = null;
    let folder = null;
    for (const parent of parents) {
      if (!RUNTIME.test(parent.name)) continue;
      const found = scriptOf(commandLine(parent.pid));
      if (found?.tool) tool ||= found.tool;
      if (!found?.file) continue;
      script = found.file;
      folder = origin(parent.pid, [])?.folder;
      break;
    }
    const pane = parents.map((parent) => (/^(electron|harbor|node)/i.test(parent.name)
      ? commandLine(parent.pid).match(/keeper\.js.*[\\/]sessions[\\/]([\w-]{8,80})/)?.[1] : null)).find(Boolean) || null;
    const bare = row.name.replace(/\.exe$/i, '').toLowerCase();
    const browser = BROWSER.test(row.name);
    const hidden = !browser || /headless/.test(bare) || NO_WINDOW.test(row.command);
    // Only for a browser out of sight: one that agents share is talked to all the time.
    const quiet = browser && hidden ? waited(pid, LISTENERS) : null;
    add(row, browser ? 'browser' : 'emulator', {
      name: browser ? LABELS[bare] || 'Chromium' : 'Android emulator',
      hidden,
      usedAt: Number.isFinite(quiet) ? Math.max(now - quiet, Number(row.created) / 10000 - EPOCH_MS) : null,
      sessions: sessionsOf(from?.env, parents), pane, script: script || tool,
      folder: (folder || from?.folder || '').replace(/[\\/]+$/, '') || null,
      port: Number(row.command.match(/--remote-debugging-port=(\d+)/)?.[1]) || null,
    });
  }
  const linux = own ? [] : rows.filter((row) => LINUX.test(row.name));
  if (linux.length) {
    // The Linux machine is Windows' own; the wsl commands still running in it say who uses it.
    const users = new Set();
    for (const row of rows) {
      if (/^wsl\.exe$/i.test(row.name)) for (const id of sessionsOf(origin(row.pid, NAMES)?.env, parentsOf(row, table)).slice(0, 1)) users.add(id);
    }
    for (const row of linux) add(row, 'linux', { name: 'Linux (WSL)', sessions: [...users], pane: null, script: null, folder: null, port: null });
  }
  items.sort((a, b) => b.memoryMB - a.memoryMB);
  return { items, used, listed, apart, span: span > 500 && span < SPAN_MS ? span : 0 };
}

// The pages open in a browser that listens on a port of this computer. Titles and sites only: the rest of an
// address can hold a key.
function readTabs(port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/json/list', timeout: timeoutMs }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (part) => { text += part; if (text.length > 4 * 1024 * 1024) request.destroy(); });
      response.on('end', () => {
        try {
          const pages = JSON.parse(text).filter((tab) => tab.type === 'page' && /^(https?|file):/i.test(tab.url || ''));
          resolve({ count: pages.length, tabs: pages.slice(0, TABS_MAX).map((tab) => {
            const site = /^file:/i.test(tab.url) ? 'a file' : new URL(tab.url).host;
            return { title: String(tab.title || site).slice(0, 200), site };
          }) });
        } catch { resolve(null); }
      });
      response.on('error', () => resolve(null));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(null));
  });
}

function serve() {
  const { loadNative } = require('../../daemon/process-intel.js');
  const os = require('node:os');
  const threads = os.availableParallelism();
  const native = loadNative();
  const commands = new Map();
  const births = new Map(); // what a program inherited never changes, so each is asked once
  const known = { selves: new Map(), starters: new Map() };
  let before = null;
  const look = (whole) => {
    const table = native.snapshot();
    // The table's layout is not documented: this process must find itself in it, or nothing is claimed.
    if (table.get(process.pid)?.ppid !== process.ppid) throw new Error('the process table does not read as expected');
    const live = new Set([...table.values()].map(keyOf));
    for (const map of [commands, births, known.selves]) for (const key of map.keys()) if (!live.has(key)) map.delete(key);
    const commandLine = (pid) => {
      const key = keyOf(table.get(pid));
      if (!commands.has(key)) { const answer = native.commandLine(pid); commands.set(key, answer?.ok ? answer.cmdline : ''); }
      return commands.get(key);
    };
    const found = gather({ table, commandLine, origin: native.origin, waited: native.waited, own: workerData.own, before, threads });
    if (!whole) return found;
    const birth = (row) => {
      const key = keyOf(row);
      if (!births.has(key)) births.set(key, native.origin(row.pid, workerData.own ? [...NAMES, OWN] : NAMES));
      return births.get(key);
    };
    const mine = (row) => !workerData.own || Boolean(birth(row)?.env?.[OWN] && path.resolve(birth(row).env[OWN]) === workerData.own);
    const use = sessionUse({ table, commandLine, listed: found.listed, apart: found.apart, known, only: mine, before: before?.cpu, span: found.span, threads,
      idsOf: (row, parents) => sessionsOf(birth(row)?.env, parents), folderOf: (row) => birth(row)?.folder });
    return { ...found, use: { ...use, ramUsedMB: Math.round((os.totalmem() - os.freemem()) / 1024 ** 2), ramTotalMB: Math.round(os.totalmem() / 1024 ** 2) } };
  };
  parentPort.on('message', async ({ id, tabs }) => {
    try {
      if (tabs && !(before && Date.now() - before.at < SPAN_MS)) {
        before = look().used;
        await new Promise((resolve) => { setTimeout(resolve, FIRST_MS); });
      }
      const { items, used, use } = look(tabs);
      if (tabs) {
        before = used;
        await Promise.all(items.filter((item) => item.port).map(async (item) => Object.assign(item, { open: await readTabs(item.port) })));
      }
      parentPort.postMessage({ id, items, use });
    } catch (error) { parentPort.postMessage({ id, error: error.message }); }
  });
}

function createHiddenPrograms({ own = null, platform = process.platform, kill = process.kill.bind(process), restMs = REST_MS, threadFile = __filename, log = () => {} } = {}) {
  let worker = null;
  let rest = null;
  let nextId = 1;
  let looking = null;
  const waiting = new Map();

  function end() {
    clearTimeout(rest);
    const made = worker;
    worker = null;
    for (const { reject } of waiting.values()) reject(new Error('stopped'));
    waiting.clear();
    return made?.terminate();
  }
  function ask(question) {
    if (!worker) {
      const made = new Worker(threadFile, { workerData: { hiddenPrograms: true, own } });
      worker = made;
      made.unref();
      made.on('message', ({ id, items, use, error }) => {
        const asked = waiting.get(id);
        waiting.delete(id);
        if (error) asked?.reject(new Error(error)); else asked?.resolve({ items, use });
      });
      const gone = (why) => { if (worker !== made) return; log(`hidden programs: the reader ended (${why})`); end(); };
      made.on('error', (error) => gone(error.message));
      made.on('exit', (code) => gone(`code ${code}`));
    }
    clearTimeout(rest);
    rest = setTimeout(end, restMs);
    rest.unref?.();
    return new Promise((resolve, reject) => {
      const id = nextId;
      nextId += 1;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, ...question });
    });
  }

  return {
    async look() {
      if (platform !== 'win32') return { supported: false, items: [] };
      looking ||= ask({ tabs: true }).finally(() => { looking = null; });
      try { return { supported: true, ...await looking }; } catch (error) { return { supported: true, failed: error.message, items: [] }; }
    },
    // Only what a fresh look still finds: a browser without a window, the same one by its number AND its birth, and,
    // when they go because nobody used them for `unusedMs`, still unused now.
    async stop(ids, unusedMs = 0) {
      if (platform !== 'win32' || !Array.isArray(ids)) return { ok: false, reason: 'not on this computer' };
      try {
        const items = (await ask({})).items.filter((item) => ids.includes(item.id) && item.kind === 'browser' && item.hidden
          && !(unusedMs > 0 && !(Date.now() - (item.usedAt ?? Infinity) >= unusedMs)));
        for (const item of items) {
          try { kill(Number(item.id.split(':')[0]), 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
        log(`hidden programs: closed ${items.length} of ${ids.length}`);
        return { ok: true, closed: items.length };
      } catch (error) { return { ok: false, reason: error.message }; }
    },
    close: end,
  };
}

if (!isMainThread && workerData?.hiddenPrograms) serve();

module.exports = { createHiddenPrograms, gather, readTabs, scriptOf };
