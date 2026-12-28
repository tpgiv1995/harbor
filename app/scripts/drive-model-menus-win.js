'use strict';
// Drive the shipped renderer in the capture harness with a profile-less Codex fixture, and a Claude
// session whose home points Sonnet at 5.6 (2026-12-22: Sonnet 5.6 was
// not in the dropdown picker: the running-session picker still said Sonnet 5.5, and Pinned versions left 5.6 out).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP_DIR = path.resolve(__dirname, '..');
const ELECTRON = path.join(APP_DIR, 'node_modules', 'electron', 'dist', 'electron.exe');
process.env.CAPTURE_OUTSIDE_BASE = fs.realpathSync.native(os.tmpdir());
const { ownedRoot, captureEnv, hiddenMain, stopChild } = require('./lib/capture-runtime.cjs');
const id = '11111111-2222-4333-8444-555555555555';
const claudeId = '22222222-2222-4333-8444-555555555555';
const OUT = path.join(os.tmpdir(), 'harbor-drive-model-menus');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(`page threw: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`);
    }
    return result.result.value;
  }

  async shot(name) {
    const result = await this.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(OUT, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
    return file;
  }
}

async function waitFor(cdp, expression, label, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await cdp.eval(expression);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await sleep(250);
  }
}

const clickBySelector = (selector) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  el.click();
  return true;
})()`;

const clickByText = (selector, text) => `(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((node) => node.textContent.trim() === ${JSON.stringify(text)});
  if (!el) return false;
  el.click();
  return true;
})()`;

const texts = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.textContent.trim())`;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = ownedRoot(fs.mkdtempSync(path.join(process.env.CAPTURE_OUTSIDE_BASE, 'harbor-model-menus-')));
  const env = captureEnv(tmp);
  const day = path.join(env.CODEX_HOME, 'sessions', '2026', '12', '12');
  fs.mkdirSync(day, { recursive: true });
  const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
  const models = [['gpt-6.3-astra', 'GPT-6.3-Astra', levels], ['gpt-6.1-terra', 'GPT-6.1-Terra', levels.slice(0, 4)]]
    .map(([slug, display_name, supported_reasoning_levels], priority) => ({ slug, display_name, supported_reasoning_levels, priority, visibility: 'list' }));
  fs.writeFileSync(path.join(env.CODEX_HOME, 'models_cache.json'), JSON.stringify({ models }));
  const rollout = [
    {type:'session_meta', payload:{id, cwd:'C:/projects/menu-example'}},
    {type:'turn_context', payload:{model:'gpt-6.3-astra',effort:'persistent'}},
    {type:'event_msg',payload:{type:'user_message',message:'Check the model menu.'}},
  ].map(row => JSON.stringify({timestamp:new Date().toISOString(), ...row})).join('\n') + '\n';
  fs.writeFileSync(path.join(day, 'rollout-' + id + '.jsonl.zst'), require('node:zlib').zstdCompressSync(rollout));
  const at = new Date().toISOString();
  const claudeProject = path.join(tmp, '.claude', 'projects', 'C--projects-claude-example');
  fs.mkdirSync(claudeProject, { recursive: true });
  fs.writeFileSync(path.join(claudeProject, `${claudeId}.jsonl`), [
    { type: 'user', uuid: 'u1', parentUuid: null, message: { role: 'user', content: 'Check the Claude model menu.' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { id: 'm1', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Ready.' }], usage: { input_tokens: 10, output_tokens: 2 } } },
  ].map((row) => JSON.stringify({ sessionId: claudeId, cwd: 'C:/projects/claude-example', timestamp: at, ...row })).join('\n') + '\n');
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({
    env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-6', ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5-6' },
    modelPicker: { options: [
      { model: 'claude-opus-5-6', label: 'Opus 5.6', behavesAs: 'claude-opus-5-5' },
      { model: 'claude-sonnet-5-6', label: 'Sonnet 5.6', behavesAs: 'claude-sonnet-5-5' },
    ] },
  }));
  const cacheDir = path.join(tmp, 'cache');
  fs.mkdirSync(path.join(tmp,'.claude','projects'), {recursive:true});
  fs.mkdirSync(cacheDir, { recursive: true });
  const {parseCursorModels} = require('../src/main/providers/cursor-model-catalog.js');
  const cursorModels = parseCursorModels(fs.readFileSync(path.join(APP_DIR,'test/fixtures/cursor-models-2026-09-20.txt'), 'utf8'));
  fs.writeFileSync(path.join(cacheDir, 'cursor-models.json'), JSON.stringify({models:cursorModels}));
  fs.mkdirSync(env.HARBOR_USER_DATA_DIR, { recursive: true });
  fs.writeFileSync(env.HARBOR_CONFIG_FILE, JSON.stringify({version:1, setup:{completed:true}, profiles:[{id:'fixture',provider:'claude',label:'Fixture',letter:'F',color:'#437FFE',email:null,configHome:env.CLAUDE_CONFIG_DIR,isDefault:true}], paths:{cacheDir,projectsDir:path.join(tmp,'.claude','projects')},
    providers:{claude:{enabled:true},codex:{enabled:true},cursor:{enabled:true},gemini:{enabled:false}}}));
  env.HARBOR_E2E_FAKE_DIALOG = APP_DIR;
  const child = spawn(ELECTRON, [hiddenMain, '--remote-debugging-port=0', '--no-focus-steal'], {
    env, windowsHide:true, stdio:'ignore',
  });
  const facts = {};
  const shots = [];
  let failure = '';
  let cdp;
  try {
    let target = null;
    for (let i = 0; i < 90 && !target; i += 1) {
      await sleep(500);
      try {
        const port = Number(fs.readFileSync(path.join(env.HARBOR_USER_DATA_DIR, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]);
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        target = list.find((item) => item.type === 'page' && !/devtools/.test(item.url));
      } catch { /* not listening yet */ }
    }
    if (!target) throw new Error('the isolated Harbor never exposed a page');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    cdp = new Cdp(ws);
    await cdp.send('Page.enable');

    await waitFor(cdp, 'Boolean(document.querySelector(".sidebar-global-new"))', 'the rail new-session button');
    await cdp.eval(clickBySelector('.sidebar-global-new'));
    await waitFor(cdp, 'Boolean(document.querySelector(".new-session-popover"))', 'the Session configuration modal');
    await waitFor(cdp, 'document.querySelectorAll(".new-session-providers button").length >= 3', 'provider buttons');

    // Codex, with no codex profile configured.
    await cdp.eval(clickByText('.new-session-providers button', 'Codex'));
    await waitFor(cdp, `${texts('.model-select-val')}.join("|").includes("Codex default")`, 'codex defaults');
    await cdp.eval(clickBySelector('.model-select'));
    await waitFor(cdp, 'document.querySelectorAll(".model-select-row").length > 0', 'the codex model list');
    facts.codexModels = await cdp.eval(texts('.model-select-row-label'));
    shots.push(await cdp.shot('1-codex-models'));

    await cdp.eval(clickByText('.model-select-row-label', 'GPT-6.1-Terra'));
    await sleep(300);
    facts.effortsForTerra = await cdp.eval(texts('.cap-seg[aria-label="Effort"] button'));
    shots.push(await cdp.shot('2-codex-terra-efforts'));

    await cdp.eval(clickBySelector('.model-select'));
    await waitFor(cdp, 'document.querySelectorAll(".model-select-row").length > 0', 'the codex model list again');
    await cdp.eval(clickByText('.model-select-row-label', 'GPT-6.3-Astra'));
    await sleep(300);
    facts.effortsForAstra = await cdp.eval(texts('.cap-seg[aria-label="Effort"] button'));
    for (const label of facts.effortsForAstra) {
      await cdp.eval(clickByText('.cap-seg[aria-label="Effort"] button', label));
      await waitFor(cdp, texts('.cap-seg[aria-label="Effort"] button[aria-checked="true"]') + '.includes(' + JSON.stringify(label) + ')', label);
    }
    if (await cdp.eval("[...document.querySelectorAll('.cap-seg button')].some(b=>b.scrollWidth>b.clientWidth)")) throw Error('An effort label is clipped');
    shots.push(await cdp.shot('3-codex-astra-efforts'));

    // Cursor, from the discovered catalog.
    await cdp.eval(clickByText('.new-session-providers button', 'Cursor'));
    await sleep(400);
    await cdp.eval(clickBySelector('.model-select'));
    await waitFor(cdp, 'document.querySelectorAll(".model-select-row").length > 0', 'the cursor model list');
    const cursorLabels = await cdp.eval(texts('.model-select-row-label'));
    facts.cursorModelCount = cursorLabels.length;
    facts.cursorFirst = cursorLabels.slice(0, 3);
    facts.cursorList = await cdp.eval(`(() => {
      const list = document.querySelector('.model-select-list');
      const rows = list.querySelectorAll('.model-select-row');
      const last = rows[rows.length - 1];
      const box = list.getBoundingClientRect();
      last.scrollIntoView({ block: 'end' });
      const lastBox = last.getBoundingClientRect();
      return {
        scrolls: list.scrollHeight > list.clientHeight,
        insideViewport: box.top >= 0 && box.bottom <= window.innerHeight,
        lastLabel: last.textContent.trim(),
        lastReachable: lastBox.bottom <= box.bottom + 1 && lastBox.top >= box.top - 1,
      };
    })()`);
    shots.push(await cdp.shot('4-cursor-models-scrolled-to-end'));
    await cdp.eval("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
    await waitFor(cdp, "Boolean(document.querySelector('.sr[data-session-id=\"" + id + "\"]')) || Boolean(document.querySelector('.pg'))", 'fixture in rail');
    await cdp.eval("window.__harborOpenSession(" + JSON.stringify(id) + ")");
    await waitFor(cdp, "document.querySelector('.mswitch')?.textContent.includes('6.3')", 'the command-bar model chip');
    await cdp.eval(clickBySelector('.mswitch'));
    await waitFor(cdp, texts('.cap-seg[aria-label="Effort"] button') + ".includes('persistent')", 'command-bar effort choices');
    facts.commandBarEfforts = await cdp.eval(texts('.cap-seg[aria-label="Effort"] button'));
    for (const label of facts.commandBarEfforts) {
      await cdp.eval(clickByText('.cap-seg[aria-label="Effort"] button', label));
      await waitFor(cdp, texts('.cap-seg[aria-label="Effort"] button.on') + '.includes(' + JSON.stringify(label) + ')', label);
    }
    shots.push(await cdp.shot('5-command-bar-efforts'));

    // A running Claude session: the favourites and the pinned list both offer Sonnet 5.6.
    await cdp.eval("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
    await waitFor(cdp, '!document.querySelector(".new-session-popover")', 'the Codex dialog to close');
    await cdp.eval('window.__harborOpenSession(' + JSON.stringify(claudeId) + ')');
    const chip = `[...document.querySelectorAll('.mswitch')].find((el) => /haiku/i.test(el.textContent))`;
    await waitFor(cdp, `Boolean(${chip})`, 'the Claude session model chip');
    await cdp.eval(`${chip}.click()`);
    await waitFor(cdp, 'document.querySelector(".new-session-popover button[type=submit]")?.textContent.trim() === "Apply"', 'the running-session dialog');
    await cdp.eval(clickBySelector('.model-select'));
    await waitFor(cdp, `${texts('.model-select-row-label')}.includes('Sonnet 5.6')`, 'Sonnet 5.6 in the running-session list', 10_000).catch(() => {});
    facts.claudeRunning = await cdp.eval(texts('.model-select-row-label'));
    shots.push(await cdp.shot('6-claude-running-models'));
    await cdp.eval(clickBySelector('.menu-backdrop'));
    await cdp.eval(clickByText('.cap-more', 'Show pinned versions ▾'));
    await cdp.eval(clickBySelector('.model-select'));
    await waitFor(cdp, 'document.querySelectorAll(".model-select-row").length > 8', 'the pinned versions');
    facts.claudePinned = await cdp.eval(texts('.model-select-row-hint'));
    shots.push(await cdp.shot('7-claude-running-pinned'));
    ws.close();

    const expectFull = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
    const problems = [];
    for (const label of ['Opus 5.6', 'Sonnet 5.6']) if (!facts.claudeRunning.includes(label)) problems.push(`the running-session list is missing ${label}`);
    for (const value of ['claude-opus-5-6', 'claude-sonnet-5-6']) if (!facts.claudePinned.includes(value)) problems.push(`pinned versions are missing ${value}`);
    if (facts.commandBarEfforts.join() !== expectFull.join()) problems.push("command bar effort mismatch");
    for (const label of ['Codex default', 'GPT-6.3-Astra', 'GPT-6.1-Terra']) {
      if (!facts.codexModels.includes(label)) problems.push(`codex list is missing ${label}`);
    }
    if (!facts.effortsForTerra.includes('high')) problems.push(`GPT-6.1-Terra efforts were ${facts.effortsForTerra.join()}`);
    if (facts.effortsForAstra.join() !== expectFull.join()) problems.push(`Astra efforts were ${facts.effortsForAstra.join()}`);
    if (facts.cursorModelCount < 20 || facts.cursorFirst[0] !== 'Default') problems.push(`cursor list was ${facts.cursorModelCount} rows starting ${facts.cursorFirst[0]}`);
    if (!(facts.cursorList.scrolls && facts.cursorList.insideViewport && facts.cursorList.lastReachable)) {
      problems.push(`cursor list geometry: ${JSON.stringify(facts.cursorList)}`);
    }
    failure = problems.join('; ');
  } catch (error) {
    failure = error.message;
    if (cdp) console.log(await cdp.eval('document.body.innerText.slice(-3500)'));
  } finally {
    await stopChild(child);
    await sleep(500);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }

  process.stdout.write(`${failure ? 'FAIL' : 'PASS'}\n\n`);
  for (const [key, value] of Object.entries(facts)) process.stdout.write(`  ${key}: ${JSON.stringify(value)}\n`);
  process.stdout.write(`\nfailure: ${failure || '(none)'}\nscreenshots: ${OUT}\n`);
  for (const shot of shots) process.stdout.write(`  ${shot}\n`);
  process.exit(failure ? 1 : 0);
}

main();
