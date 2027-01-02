'use strict';

const { createHash } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const { insist, controls, command, verifyFields, step, checkedArea, sameBox, freshView } = require('./policy.cjs');

const DESKDIVE = '96de540863c14b409aa19baa416d54d327b4364c24f34cf6990cf51af9ae289e';
const APPDESK = '48a53a92809ea506985ae67d3961327474670964899307e0657ca65ae811192c';
const execute = promisify(execFile);
const providers = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', gemini: 'Gemini' };
async function verify(file, expected) {
  const hash = createHash('sha256');
  for await (const b of createReadStream(file)) hash.update(b);
  insist(hash.digest('hex') === expected, 'The screen tool changed. Check the installed version.');
}
function settings(config) {
  return { exclude: config.exclude || [], remote: config.remote || [] };
}
function options(file, signal, home) {
  // Keep local tool state out of other desktops, including appdesk's mine
  // reference cache. No model provider, credentials, or shell environment.
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive', 'ProgramFiles', 'ProgramData', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME', 'LOCALAPPDATA', 'APPDATA']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (home) Object.assign(env, { AGENT_DESKTOP_HOME: path.join(home, 'appdesk'), APPDATA: home, LOCALAPPDATA: home, HOME: home, USERPROFILE: home });
  return { signal, cwd: home || path.dirname(file), env };
}

// One outstanding request per subprocess. Raw input is an unsolicited
// revocation and cancels even an observation in progress.
function channel(file, args, signal, home, ended, onExit) {
  signal.throwIfAborted();
  const child = spawn(file, args, { ...options(file, signal, home), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let awaiting, closed = false;
  const fail = reason => {
    if (closed) return;
    closed = true;
    awaiting?.reject(new Error('Screen process closed.'));
    ended?.(typeof reason === 'string' ? reason : 'lost');
  };
  child.once('error', fail);
  child.once('close', () => { fail(); onExit?.(); });
  child.stdin.on('error', fail);
  const reader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  reader.on('error', fail);
  reader.on('line', line => {
    try {
      const reply = JSON.parse(line);
      if (reply.stopped) return fail(reply.stopped);
      if (awaiting && (awaiting.id === undefined || reply.id === awaiting.id)) awaiting.resolve(reply);
    } catch { fail(); }
  });
  const send = message => {
    signal.throwIfAborted();
    insist(!closed);
    child.stdin.write(JSON.stringify(message) + '\n');
  };
  async function ask(message) {
    insist(!awaiting && !closed);
    const response = Promise.withResolvers();
    awaiting = { ...response, id: message.id };
    const timer = setTimeout(fail, 15000);
    try {
      send(message);
      const result = await response.promise;
      insist(!result.error && result.ok !== false);
      return result;
    } finally {
      awaiting = null;
      clearTimeout(timer);
    }
  }
  return { ask, send };
}

function watch(dive, guard, window, signal) {
  let sequence = 0, serial = 0, frame, scrolled = false;
  const rpc = async (method, params) => (await dive.ask({ jsonrpc: '2.0', id: ++sequence, method, params })).result;
  async function start() {
    const hello = await rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'harbor', version: '1' }, capabilities: {} });
    insist(hello?.capabilities?.tools);
    dive.send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
    const { tools } = await rpc('tools/list', {});
    insist(['desktop_observe', 'desktop_act'].every(name => tools.some(v => v.name === name)));
    await guard.ask({ op: 'check' });
  }
  async function tool(name, args) {
    signal.throwIfAborted();
    const result = await rpc('tools/call', { name, arguments: args });
    insist(result && !result.isError, 'The app could not take this step. Check its window.');
    const text = result.content.find(b => b.type === 'text').text;
    return { info: JSON.parse(text), image: result.content.find(b => b.type === 'image') };
  }
  async function observe() {
    frame = null;
    const { roi, title } = await guard.ask({ op: 'check' });
    const capture = () => tool('desktop_observe', { roi, max_size: [1440, 900] });
    let { info, image } = await capture();
    // Wheel motion can outlive desktop_act. A list must actually settle
    // before the next click. Never schedule another wheel event.
    if (scrolled) {
      let settled = false;
      for (let i = 0; i < 5 && !settled; i++) {
        const previous = image;
        ({ info, image } = await capture());
        settled = image?.data === previous?.data;
      }
      insist(settled, 'The list is still moving. Screen control stopped.');
      scrolled = false;
    }
    insist(image && ['image/jpeg', 'image/png'].includes(image.mimeType));
    insist(sameBox(roi, (await guard.ask({ op: 'check' })).roi));
    frame = checkedArea(window, roi, info);
    frame.pixels = image.data;
    return { title, width: frame.width, height: frame.height,
      ...(window.remote && { actions: 'Click or right-click the text of a navigation control only. Use its exact label.' }),
      image: { data: image.data, mimeType: image.mimeType } };
  }
  async function act(args) {
    const before = frame;
    frame = null;
    insist(before);
    const { check, action } = step(before, args);
    if (window.remote) insist(['click', 'right'].includes(args.action));
    if (['click', 'double', 'right', 'drag'].includes(args.action)) {
      if (!window.remote) {
        const previous = await guard.ask({ op: 'check', ...check });
        insist(sameBox(previous.roi, before.roi));
        verifyFields(previous.fields, args);
      }
      const again = await observe();
      const fresh = frame;
      frame = null;
      insist(sameBox(fresh.roi, before.roi));
      if (before.pixels !== again.image.data) {
        freshView(!window.remote);
        Object.assign(check, { previous: before.pixels, image: again.image.data, pixelY: args.y, pixelToY: args.toY });
      }
      before.view = fresh.view;
      if (window.remote) Object.assign(check, { image: before.pixels, pixelX: args.x, pixelY: args.y });
    }
    const { roi, fields, stable } = await guard.ask({ op: 'check', ...check });
    freshView(stable === true);
    insist(sameBox(roi, before.roi));
    verifyFields(fields, args);
    insist(sameBox(before.roi, (await guard.ask({ op: 'check' })).roi));
    const { info } = await tool('desktop_act', {
      action, request_id: String(++serial), coordinates: { view_normalized: before.view },
    });
    insist(['executed', 'applied_unverified', 'verified'].includes(info.status), 'The app needs your attention. Screen control stopped.');
    scrolled = args.action === 'scroll';
    return { detail: 'One step submitted. Observe the result before proceeding.' };
  }
  return { start, observe, act };
}

// appdesk mine uses this same pinned accessibility engine. Give each job
// private references. No headed flag, mouse, clipboard, or window operations.
function background(file, guard, window, signal, home) {
  let frame;
  async function run(argv) {
    await guard.ask({ op: 'check' });
    signal.throwIfAborted();
    const { stdout } = await execute(file, argv, {
      ...options(file, signal, home), timeout: 26000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
    });
    const result = JSON.parse(stdout);
    insist(result.ok);
    const { frontUnchanged, pointerUnchanged } = await guard.ask({ op: 'check' });
    return { ...result, frontUnchanged, pointerUnchanged };
  }
  async function snapshot() {
    const result = await run(['snapshot', '--window-id', window.id, '--timeout-ms', '15000']);
    return { ...controls(window, result), frontUnchanged: result.frontUnchanged, pointerUnchanged: result.pointerUnchanged };
  }
  async function observe() {
    frame = await snapshot();
    return { title: frame.title, controls: frame.list,
      frontUnchanged: frame.frontUnchanged, pointerUnchanged: frame.pointerUnchanged };
  }
  async function act(args) {
    const before = frame;
    frame = null;
    insist(before);
    const latest = await snapshot();
    let empty;
    if (args.action === 'type') {
      const native = latest.refs.get(args.ref)?.native, row = latest.list[args.ref];
      insist(native?.kind === 'automation_id' && native.value && row.name,
        'Cannot confirm this field is empty. Nothing typed.');
      ({ empty } = await guard.ask({ op: 'check', action: 'type', automationId: native.value, elementName: row.name }));
      insist(empty, 'Background typing needs an empty field. The current text is unchanged.');
    }
    await run(command(before, latest, args, empty));
    return { detail: 'One step submitted. Inspect the window again.' };
  }
  return { observe, act };
}

function createHost(config) {
  async function windows(previous) {
    await verify(config.guard, config.guardHash);
    const cancel = new AbortController();
    try {
      const guard = channel(config.guard, [], cancel.signal);
      const priorThread = Number.isInteger(previous) ? previous : 0;
      const { windows } = await guard.ask({ op: 'list', priorThread, ...settings(config) });
      return windows;
    } finally { cancel.abort(); }
  }
  async function launch({ window, mode, provider, signal: parent, stopped }) {
    insist(Object.hasOwn(providers, provider));
    insist(mode === 'watch' || mode === 'background');
    const visible = mode === 'watch';
    const cancel = new AbortController();
    const signal = AbortSignal.any([parent, cancel.signal]);
    let home, live = false;
    const cleanup = () => {
      const dir = home;
      home = null;
      if (dir && path.dirname(dir) === path.resolve(os.tmpdir()) && /^harbor-screen-[\w-]{6}$/.test(path.basename(dir))) {
        fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      }
    };
    const close = () => {
      cancel.abort();
      if (!live) cleanup();
    };
    const ended = reason => { if (!signal.aborted) { close(); stopped(reason); } };
    try {
      await Promise.all([verify(config.guard, config.guardHash),
        visible ? verify(config.deskdive, DESKDIVE) : verify(config.appdesk, APPDESK)]);
      signal.throwIfAborted();
      home = await fs.mkdtemp(path.resolve(os.tmpdir(), 'harbor-screen-'));
      const guard = channel(config.guard, [], signal, null, ended);
      await guard.ask({ op: 'begin', window, mode, provider: providers[provider], ...settings(config) });
      let driver;
      if (visible) {
        const policy = path.join(home, 'deskdive.toml');
        await fs.writeFile(policy, 'version = 1\n[control]\nexecution_mode = "standard"\nreview_policy = "standard"\n' +
          'unknown_text_focus = "block"\ninterrupt_on_external_input = true\n');
        const dive = channel(config.deskdive, ['mcp', '--headless', '--config', policy], signal, home, ended, cleanup);
        live = true;
        driver = watch(dive, guard, window, signal);
        await driver.start();
      } else driver = background(config.appdesk, guard, window, signal, home);
      signal.throwIfAborted();
      return { observe: driver.observe, act: driver.act, close };
    } catch (error) { close(); throw error; }
  }
  return { windows, launch };
}
module.exports = { createHost, DESKDIVE, APPDESK };
