#!/usr/bin/env node
'use strict';

// 2026-09-20: prove the shipped phone bundle through its real WebSocket RPCs.
// Like drive-mobile-win.js: composeServer on loopback, fully relocated stores,
// headless Chromium at 390x844, fake launches, no daemon or visible window.
// CODEX_HOME is a fixture because model discovery must work without this
// machine's Codex login, profiles or cache. The empty-home pass is the control.
// Only Cursor's public model cache is copied read-only, falling back to the
// captured CLI fixture. Everything written stays in the temporary directory.
// Run from app: npm run drive:mobile-newsession-win (requires built dist-web).

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');
const { realTmpDir } = require('../test/support/real-tmpdir.js');

const APP_ROOT = path.resolve(__dirname, '..');
// Optional: node scripts/drive-mobile-newsession-win.js [distDir] [evidenceDir]. A built
// bundle in a scratch folder can be driven without touching dist-web, which the live
// phone server serves (2026-10-31).
const DIST = path.resolve(process.argv[2] || path.join(APP_ROOT, 'dist-web'));
const EVIDENCE = path.resolve(process.argv[3] || path.join(realTmpDir(), 'harbor-drive-mobile-newsession'));
const VIEWPORT = { width: 390, height: 844 };
const OLD_ID = '11111111-1111-4111-8111-111111111111';
const NEW_ID = '22222222-2222-4222-8222-222222222222';
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const LISTED = ['gpt-6.3-astra', 'gpt-5.6-sol', 'gpt-5.6-luna', 'gpt-5.5'];

async function screenshot(page, name) {
  const file = path.join(EVIDENCE, `${name}.png`);
  await page.screenshot({ path: file });
  console.log(`screenshot: ${file}`);
}

async function makeFixture(root, realHome) {
  const home = path.join(root, 'home');
  const cacheDir = path.join(root, 'cache');
  const codexHome = path.join(home, 'codex-fixture');
  const emptyCodexHome = path.join(home, 'codex-empty');
  const userDataDir = path.join(root, 'user-data');
  const folders = Array.from({ length: 5 }, (_, index) => path.join(root, `project-${index + 1}`));
  await Promise.all([home, cacheDir, codexHome, emptyCodexHome, userDataDir, ...folders]
    .map((dir) => fs.mkdir(dir, { recursive: true })));

  // Relocate before importing server modules: several providers initialize
  // default caches at require time, and config-load forensics uses os.homedir.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('HARBOR_') || key.startsWith('CLAUDE_') || key.startsWith('CODEX_')) delete process.env[key];
  }
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, CODEX_HOME: codexHome,
    HARBOR_CONFIG_FILE: path.join(userDataDir, 'config.json'),
    HARBOR_NO_DAEMON_START: '1', HARBOR_NO_USAGE_FETCH: '1',
    HARBOR_NO_MODEL_DISCOVERY: '1', HARBOR_NO_TITLER: '1', HARBOR_NO_VOICE: '1',
    HARBOR_CONTEXT_DIR: path.join(root, 'context'),
    HARBOR_SESSIOND_DIR: path.join(root, 'sessiond'),
    HARBOR_SESSIOND_SOCKET: path.join(root, 'sessiond', 'isolated.sock'),
    HARBOR_ARTIFACTS_ROOTS: path.join(root, 'artifacts'),
    HARBOR_ARTIFACTS_CACHE: path.join(cacheDir, 'artifacts.json'),
    HARBOR_TASKS_FILE: path.join(userDataDir, 'tasks.json'),
    HARBOR_PROJECT_ICONS_DIR: path.join(root, 'icons'),
    HARBOR_MODEL_CACHE_FILE: path.join(cacheDir, 'claude-models.json'),
    HARBOR_E2E_FAKE_LAUNCH: '1', HARBOR_TAILNET_LOGINS: 'none',
    HARBOR_WEB_DIST: DIST,
  });
  assert.equal(os.homedir(), home, 'all default-home reads must be relocated');
  const { composeServer } = require('../src/server/compose.js');
  const { parseCursorModels, cursorModelOptions } = require('../src/main/providers/cursor-model-catalog.js');
  const cursorCache = path.join(cacheDir, 'cursor-models.json');
  let cursorSource = 'real cache (read-only copy)';
  try {
    await fs.copyFile(path.join(realHome, '.cache', 'harbor', 'cursor-models.json'), cursorCache);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    cursorSource = 'captured CLI fixture';
    const text = await fs.readFile(path.join(APP_ROOT, 'test/fixtures/cursor-models-2026-09-20.txt'), 'utf8');
    await fs.writeFile(cursorCache, JSON.stringify({ models: parseCursorModels(text) }));
  }
  const cursorModels = cursorModelOptions(cursorCache);
  assert.ok(cursorModels.length > 80, 'the Cursor drive must exercise a long list');
  const models = [...LISTED, 'hidden-drive-model'].map((slug, index) => ({
    slug, display_name: slug === 'gpt-6.3-astra' ? 'GPT-6.3-Astra' : slug, priority: index,
    visibility: index === LISTED.length ? 'hide' : 'list',
    supported_reasoning_levels: LEVELS.slice(0, slug === 'gpt-5.5' ? 4 : slug === 'gpt-5.6-luna' ? 5 : slug === 'gpt-6.3-astra' ? 7 : 6)
      .map((effort) => ({ effort, description: effort })),
  }));
  await fs.writeFile(path.join(codexHome, 'models_cache.json'), JSON.stringify({ client_version: '0.155.1', models }));
  // Same profile shape as the user's setup, with generic fixture identities.
  const profiles = ['personal', 'team', 'third'].map((id, index) => ({
    id, label: `Fixture ${index + 1}`, provider: 'claude', isDefault: index === 0, email: null,
    configHome: path.join(home, `claude-${id}`), letter: String(index + 1), color: '#437FFE',
  }));
  const config = {
    setup: { completed: true }, profiles,
    providers: { claude: { enabled: true }, codex: { enabled: true }, cursor: { enabled: true }, gemini: { enabled: false } }, // Gemini is drive-mobile-gemini-win.js's; off here so the count below holds on any machine
    paths: { cacheDir, projectsDir: path.join(home, 'projects'), projectIconsDir: path.join(root, 'icons') },
  };
  await fs.writeFile(process.env.HARBOR_CONFIG_FILE, JSON.stringify(config));
  const sessions = folders.map((cwd, index) => ({
    id: index === 0 ? OLD_ID : `fixture-${index}`, cwd, provider: 'claude',
    title: `Fixture project ${index + 1}`, isLive: false, lastActiveMs: 100 - index,
  }));
  const state = { model: { projects: [{ label: 'Model menu drive', sessions }] } };
  const sidebar = {
    emitter: new EventEmitter(), async start() {}, close() {},
    getState: () => state,
    getSessionMeta: async (id) => sessions.find((session) => session.id === id) || null,
    getSessionPreview: async () => null, focusLivePane: async () => ({ ok: true }),
  };
  const launches = [];
  const sends = { take: null }; // what answers a message, set by namesArrive
  const composed = await composeServer({
    userDataDir, configFile: process.env.HARBOR_CONFIG_FILE, env: process.env,
    skipDaemonStart: true, selfOriginHosts: [], sidebar,
    // composeServer does not own the icon watch's unsubscribe. This drive does
    // not test icons, so omit that watch instead of leaving a live test handle.
    icons: { async list() { return { icons: {} }; }, watch() {} },
    transcript: { emitter: new EventEmitter(), async open() { return { ok: true }; }, close() {}, closeAll() {} },
    terminalBridge: { emitter: new EventEmitter(), async start() {}, close() {} },
    sessionSend: {
      emitter: new EventEmitter(), getQueueState: () => ({ count: 0, items: [] }),
      async getMenu() { return null; }, async send(args) {
        if (sends.take) return sends.take(args);
        if (args.provider !== 'codex' || !/^\/(?:effort|model) /.test(args.text)) throw Error('unexpected session send');
        return {ok:true};
      },
    },
    tasks: { read: async () => ({ lists: [], tasks: [], version: 1 }), subscribe() {}, close() {} },
    onFakeLaunch: (record) => {
      launches.push(record);
      sessions.unshift({ id: NEW_ID, cwd: record.options.cwd, provider: 'codex',
        model: record.options.model || 'gpt-5.5', effort: record.options.effort || 'medium',
        title: 'Fake Codex launch', isLive: true, paneId: 'fixture-pane', lastActiveMs: Date.now() });
      sidebar.emitter.emit('update', state);
    },
  });
  const address = await composed.listen({ host: '127.0.0.1', port: 0 });
  assert.equal(address.address, '127.0.0.1');
  const list = (rows) => { sessions.splice(0, sessions.length, ...rows); state.model = { projects: [{ label: 'Model menu drive', sessions: [...rows] }] }; sidebar.emitter.emit('update', state); };
  return { composed, launches, sends, list, sessions, cursorModels, cursorSource, emptyCodexHome,
    baseUrl: `http://127.0.0.1:${address.port}` };
}

async function openSheet(page) {
  if (!await page.locator('.session-browser-add').isVisible()) {
    await page.getByRole('button', { name: 'Switch session' }).click();
  }
  await page.getByRole('button', { name: 'New session', exact: true }).click();
  await expect(page.locator('.newsession-provider')).toHaveCount(3);
  // The plan picker is chips since 2026-10-03 (it was an Account select).
  await expect(page.locator('.plan-choices button')).toHaveCount(3);
}

async function assertLayout(page, label) {
  const geometry = await page.locator('.newsession-panel').evaluate((panel) => {
    const body = panel.querySelector('.newsession-body');
    const bounds = panel.getBoundingClientRect();
    const buttons = [...panel.querySelectorAll('.newsession-effort')].map((button) => {
      const rect = button.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width, height: rect.height };
    });
    return { left: bounds.left, right: bounds.right, width: bounds.width,
      bodyWidth: body.clientWidth, contentWidth: body.scrollWidth, buttons };
  });
  assert.ok(geometry.left >= 0 && geometry.right <= VIEWPORT.width, `${label}: panel outside viewport: ${JSON.stringify(geometry)}`);
  assert.ok(geometry.contentWidth <= geometry.bodyWidth + 1, `${label}: sheet scrolls horizontally: ${JSON.stringify(geometry)}`);
  assert.ok(geometry.buttons.every((button) => button.left >= 0 && button.right <= VIEWPORT.width && button.height >= 40), `${label}: clipped effort buttons`);
  console.log(`PASS layout ${label}: body ${geometry.bodyWidth}px, content ${geometry.contentWidth}px, panel ${geometry.width}px`);
}

async function drive(page, fx) {
  await page.goto(`${fx.baseUrl}/#token=${fx.composed.token}&url=${encodeURIComponent(fx.baseUrl)}`);
  await page.locator('.app-shell[data-connection="online"]').waitFor({ timeout: 20000 });
  await openSheet(page);
  const model = page.getByRole('combobox', { name: 'Model', exact: true });
  // The shipped seed's flagship reaches the phone's Claude list as the family row
  // (2026-11-09, Fable 5.2), with discovery off, the path a failed scan takes.
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  const fable = require('../src/main/providers/capabilities.js').MODEL_VERSION_SEED.find((row) => row.family === 'fable');
  // The family's own row, and the pinned version under its own heading.
  await expect(model.locator('option', { hasText: new RegExp(`^${fable.label.replace('.', '\\.')}$`) }).first()).toBeAttached();
  await screenshot(page, '00-claude-models');
  console.log(`PASS Claude: the phone offers ${fable.label}`);
  await page.getByRole('button', { name: 'Codex', exact: true }).click();
  const values = () => model.locator('option').evaluateAll((options) => options.map((option) => option.value));
  assert.deepEqual(await values(), ['default', ...LISTED]);
  await model.selectOption('gpt-6.3-astra');
  await expect(model.locator('option:checked')).toHaveText('GPT-6.3-Astra');
  await expect(page.locator('.newsession-effort')).toHaveText(LEVELS);
  for (const button of await page.locator('.newsession-effort').all()) {
    await button.click();
    await expect(button).toHaveClass(/\bon\b/);
  }
  await screenshot(page, '01-astra-persistent');
  await assertLayout(page, 'Astra');
  await model.selectOption('gpt-5.5');
  await expect(page.locator('.newsession-effort')).toHaveText(LEVELS.slice(0, 4));
  await expect(page.locator('.newsession-effort.on')).toHaveText(/^(low|medium|high|xhigh)$/);
  const submittedEffort = await page.locator('.newsession-effort.on').textContent();
  await screenshot(page, '02-gpt55-coerced');
  await assertLayout(page, 'GPT-5.5');
  await page.getByRole('button', { name: 'Start session', exact: true }).click();
  await expect.poll(() => fx.launches.length).toBe(1);
  const argv = fx.launches[0].argv;
  const arg = (flag) => argv[argv.indexOf(flag) + 1];
  assert.equal(arg('--provider'), 'codex');
  assert.equal(arg('--model'), 'gpt-5.5');
  assert.equal(arg('--effort'), submittedEffort);
  assert.ok(LEVELS.slice(0, 4).includes(arg('--effort')));
  await expect(page.locator('.newsession-sheet')).toHaveCount(0);
  await page.locator('.hdr-model-chip').click();
  const capability = page.locator('.capability-sheet');
  await capability.getByRole('button', {name:'GPT-6.3-Astra', exact:true}).click();
  const radios = capability.getByRole('radio');
  await expect(radios).toHaveText(['Low','Medium','High','X-high','Max','Ultra','Persistent']);
  for (const radio of await radios.all()) {
    await radio.click();
    await expect(radio).toHaveAttribute('aria-checked', 'true');
  }
  await expect(capability.locator('.cap-current strong')).toHaveText('GPT-6.3-Astra');
  assert.ok(await radios.evaluateAll(nodes => nodes.every(b => b.scrollWidth <= b.clientWidth)), 'capability labels fit');
  await screenshot(page, '02a-live-astra-persistent');
  await capability.getByRole('button', {name:'Close', exact:true}).click();
  console.log(`PASS Codex: all four visible fixture models plus Default; hidden row absent; Astra Persistent; GPT-5.5 stops at XHIGH; fake launch submitted gpt-5.5/${submittedEffort}`);

  await openSheet(page);
  await page.getByRole('button', { name: 'Cursor', exact: true }).click();
  assert.deepEqual(await values(), fx.cursorModels.map((row) => row.value));
  await expect(model.locator('option').first()).toHaveText('Default');
  await model.scrollIntoViewIfNeeded();
  await screenshot(page, '03-cursor-before-scroll');
  await assertLayout(page, 'Cursor');
  // Real wheel input into the sheet, not assigning scrollTop. The native select
  // owns its option popup; End scrolls it to the final entry without changing
  // the production control into a test-only listbox.
  const body = page.locator('.newsession-body');
  // The folder list collapsed into groups (2026-10), so at full height the sheet
  // can fit with nothing to scroll; a short viewport keeps this a real wheel test.
  await page.setViewportSize({ width: VIEWPORT.width, height: 520 });
  await body.evaluate((element) => { element.scrollTop = 0; });
  await body.hover();
  await page.mouse.wheel(0, 1800);
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.setViewportSize(VIEWPORT);
  await model.click();
  await screenshot(page, '03a-cursor-picker');
  // Chromium's native popup is outside the page DOM. Open it by keyboard and
  // use End to scroll to the last entry, without selectOption bypassing it.
  await model.press('Escape');
  await model.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await page.keyboard.press('End');
  await screenshot(page, '03b-cursor-picker-end');
  await page.keyboard.press('Enter');
  await expect(model).toHaveValue(fx.cursorModels.at(-1).value);
  await screenshot(page, '04-cursor-last-model');
  await assertLayout(page, 'Cursor last model');
  console.log(`PASS Cursor: ${fx.cursorModels.length} rows from ${fx.cursorSource}; Default first; sheet wheel scroll; native picker final row reachable: ${fx.cursorModels.at(-1).value}`);

  await page.getByRole('button', { name: 'Close', exact: true }).click();
  process.env.CODEX_HOME = fx.emptyCodexHome;
  await openSheet(page);
  await page.getByRole('button', { name: 'Codex', exact: true }).click();
  // The no-cache floor has been gpt-6-sol since 2026-09-30 (CODEX_MODEL_FALLBACK).
  assert.deepEqual(await values(), ['default', 'gpt-6-sol']);
  await model.selectOption('gpt-6-sol');
  await expect(page.locator('.newsession-effort')).toHaveText(LEVELS.slice(0, 4));
  await page.locator('.newsession-effort').last().scrollIntoViewIfNeeded();
  await screenshot(page, '05-empty-home-fallback');
  await assertLayout(page, 'empty-home fallback');
  console.log('PASS empty Codex home: Default plus Sol only, low through xhigh; same server and three Claude-only profiles');

  // Offering a row proves nothing about what picking it launches. Last on purpose:
  // a Claude launch answers with its own session id and the app moves to it.
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  const fableValue = await model.locator('option', { hasText: new RegExp(`^${fable.label.replace('.', '\\.')}$`) }).first().getAttribute('value');
  await model.selectOption(fableValue);
  await page.getByRole('button', { name: 'Start session', exact: true }).click();
  await expect.poll(() => fx.launches.length).toBe(2);
  const claudeArgv = fx.launches[1].argv;
  assert.equal(claudeArgv[claudeArgv.indexOf('--model') + 1], fableValue);
  assert.match(fableValue, /fable/);
  console.log(`PASS Claude launch: picking ${fable.label} submitted ${fableValue}`);
}

// A new chat goes by its window until its program has written a record (`pane:`, then `live:`), and is renamed under the hands of
// whoever is writing in it. 2026-12-31: its message box was taken down for one draw, the words stayed under the old name, and a
// message on its way went out a second time inside the next one.
async function namesArrive(page, fx) {
  const others = [...fx.sessions];
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  const words = async () => (await box.innerText()).replace(/\u00a0/g, ' ').replace(/\n+/g, '\n').trim();
  let n = 0;
  for (const provider of ['claude', 'codex', 'gemini']) {
    const open = async (names, drafts = {}) => {
      n += 1;
      const [paneId, real] = [`w${n}`, `${String(n).padStart(8, '0')}-3333-4333-8333-333333333333`];
      const row = (id) => ({ id: id === 'real' ? real : `${id}:${paneId}`, cwd: others[0].cwd, provider, title: `Chat ${n}`, isLive: true, paneId, lastActiveMs: Date.now() });
      const closed = () => ({ ...row('real'), isLive: false, paneId: null, title: `Chat ${n} before` });
      const list = (id, more = []) => fx.list([...(id ? [row(id)] : []), ...more, ...others]);
      // Until the phone shows it: the next name, or no chat at all while the list has neither.
      const show = async (id) => {
        list(id);
        if (!id) return page.locator('.warm-empty').waitFor();
        await expect.poll(() => page.evaluate(() => localStorage.getItem('harbor-web-active'))).toBe(row(id).id);
        return box.waitFor();
      };
      if (names[0] === 'real') fx.list([closed(), ...others]); else list(names[0]);
      const sent = [];
      fx.sends.take = (args) => new Promise((done) => { sent.push({ text: args.text, sessionId: args.sessionId, pane: args.pane?.paneId || null, done }); });
      await page.evaluate(([active, saved]) => {
        localStorage.setItem('harbor-web-active', active);
        for (const [id, text] of saved) localStorage.setItem(`harbor-draft:${id}`, text);
      }, [row(names[0]).id, Object.entries(drafts).map(([id, text]) => [row(id).id, text])]);
      await page.reload();
      await page.locator('.app-shell[data-connection="online"]').waitFor({ timeout: 20000 });
      await box.click();
      const saved = (id) => page.evaluate((key) => localStorage.getItem(key) || '', `harbor-draft:${row(id).id}`);
      // To another chat, and back, by the list.
      const pick = async (title) => {
        await page.getByRole('button', { name: 'Switch session' }).click();
        await page.locator('.session-browser').getByText(title).first().click();
      };
      const leave = async () => { await pick(others[1].title); await expect.poll(words).toBe(''); };
      const back = () => pick(`Chat ${n}`);
      const away = async () => { await leave(); await back(); };
      const press = async () => { const had = sent.length; await page.getByRole('button', { name: 'Send', exact: true }).click(); await expect.poll(() => sent.length).toBe(had + 1); return sent.at(-1); };
      return { paneId, closed, show, list, sent, saved, away, leave, back, press, real };
    };
    const type = (text) => page.keyboard.type(text, { delay: 2 });

    for (const names of [['live', 'real'], ['pane', 'live', 'real'], ['live', null, 'real']]) {
      const gap = names.includes(null);
      // Nothing sent yet: the words, the caret, and the keyboard stay.
      const a = await open(names);
      await type('Check the');
      for (const name of names.slice(1)) await a.show(name);
      if (gap) await box.click();
      await type(gap ? ' and more' : ' totals.');
      assert.equal((await words()).replace(/\s+/g, ' '), gap ? await words() : 'Check the totals.', `${provider} ${names}`);
      assert.match(await words(), /Check the/, `${provider} ${names}`);
      await a.away();
      assert.match(await words(), /Check the/, `${provider} ${names}: still there on coming back`);
      assert.equal(await a.saved(names[0]), '', `${provider} ${names}: nothing is left under the old name`);

      // A message on its way, and the next one being written.
      for (const ok of [true, false]) {
        const b = await open(names);
        await type('Review the release.');
        const first = await b.press();
        await type(' Send me the list.');
        for (const name of names.slice(1)) await b.show(name);
        first.done(ok ? { ok: true } : { ok: false, reason: 'no' });
        await expect.poll(words).toBe(ok ? 'Send me the list.' : 'Review the release. Send me the list.');
        await b.away();
        assert.equal(await words(), ok ? 'Send me the list.' : 'Review the release. Send me the list.', `${provider} ${names} ${ok}`);
        if (!ok) continue;
        const second = await b.press();
        assert.match(second.text, /^Send me the list\./, `${provider} ${names}: the first one goes out once`);
        assert.equal(second.sessionId, b.real);
        second.done({ ok: true });
      }

      // The lasting name has a draft already.
      const c = await open(names, { real: 'Keep the old copy.' });
      await type('Review the release.');
      const first = await c.press();
      await type(' Send me the list.');
      for (const name of names.slice(1)) await c.show(name);
      assert.equal(await words(), 'Review the release. Send me the list.\nKeep the old copy.');
      await expect(page.locator('.composer-send')).toBeDisabled(); // the first is not through yet
      first.done({ ok: true });
      await expect.poll(words).toBe('Send me the list.\nKeep the old copy.');
      const second = await c.press();
      assert.match(second.text.replace(/\n+/g, '\n'), /^Send me the list\.\nKeep the old copy\./);
      second.done({ ok: true });
      await expect.poll(words).toBe('');
    }
    // The name comes while another chat is open.
    for (const drafts of [{}, { real: 'Keep the old copy.' }]) {
      const old = drafts.real ? `\n${drafts.real}` : '';
      for (const [early, ok] of [[true, true], [false, true], [true, false]]) { // the answer comes before the return, or after
        const d = await open(['live', 'real'], drafts);
        await type('Review the release.');
        const first = await d.press();
        await type(' Send me the list.');
        await d.leave();
        d.list('real');
        const rest = `${ok ? '' : 'Review the release. '}Send me the list.${old}`;
        const answer = () => first.done(ok ? { ok: true } : { ok: false, reason: 'no' });
        if (early) { answer(); await page.waitForTimeout(100); }
        await expect.poll(() => d.saved('real')).toMatch(/Send me the list\./);
        await d.back();
        if (!early) { await expect.poll(words).toBe(`Review the release. Send me the list.${old}`); answer(); }
        await expect.poll(words).toBe(rest);
        assert.equal(await d.saved('live'), '', `${provider}: nothing is left under the old name`);
        const second = await d.press();
        assert.equal(second.text.startsWith('Review the release.'), !ok, `${provider}: what went in goes out once`);
        second.done({ ok: true });
        await expect.poll(words).toBe('');
      }
    }
    // A Gemini window rewound to its beginning goes by its pane again, and then has another conversation.
    if (provider === 'gemini') {
      const e = await open(['live', 'real']);
      await e.show('real');
      await e.show('live');
      await box.click();
      await type('Review the release.');
      const first = await e.press();
      await type(' Send me the list.');
      await e.leave();
      first.done({ ok: true });
      await expect.poll(() => e.saved('live')).toBe('Send me the list.');
      await e.back();
      await e.show('real');
      assert.equal(await words(), 'Send me the list.');
    }
    // /fork in a closed conversation: Harbor opens it, and the list, late, names only what that window went on to.
    if (provider === 'gemini') {
      for (const early of [true, false]) { // the next message is sent before the list comes, or after
        const f = await open(['real']);
        await type('/fork ');
        const command = await f.press();
        assert.equal(command.pane, null);
        await type('Only in the new chat.');
        command.done({ ok: true, paneId: f.paneId });
        await expect.poll(words).toBe('Only in the new chat.');
        await expect(page.locator('.composer-send')).toBeEnabled();
        if (!early) {
          f.list('live', [f.closed()]); // what it went on to, under any other name
          await expect.poll(() => page.evaluate(() => localStorage.getItem('harbor-web-active'))).toBe(`live:${f.paneId}`);
          assert.equal(await words(), 'Only in the new chat.');
        }
        const next = await f.press();
        assert.deepEqual([next.sessionId, next.pane], [early ? f.real : `live:${f.paneId}`, f.paneId], 'it names the window the command opened');
        next.done({ ok: true, paneId: f.paneId });
        await expect.poll(words).toBe('');
      }
      // The list names what the window went on to before the command is answered.
      for (const behind of ['Only in the new chat.', '']) {
        const g = await open(['real']);
        await type('/fork ');
        const command = await g.press();
        await type(behind);
        g.list('live', [g.closed()]);
        // The phone has it: its own copy of the list names it.
        await expect.poll(() => page.evaluate((id) => Object.entries(localStorage).some(([key, value]) => !key.startsWith('harbor-draft:') && value.includes(id)), `live:${g.paneId}`), { timeout: 15000 }).toBe(true);
        command.done({ ok: true, paneId: g.paneId });
        await expect.poll(() => page.evaluate(() => localStorage.getItem('harbor-web-active'))).toBe(`live:${g.paneId}`);
        await expect.poll(words).toBe(behind);
        await expect.poll(() => g.saved('real')).toBe(''); // the command is not written again in the old one
        if (!behind) continue;
        await type(' And more.'); // the keyboard has not gone anywhere
        const next = await g.press();
        assert.match(next.text, /^Only in the new chat\. And more\./);
        assert.deepEqual([next.sessionId, next.pane], [`live:${g.paneId}`, g.paneId]);
        next.done({ ok: true, paneId: g.paneId });
        await expect.poll(words).toBe('');
      }
    }
    console.log(`PASS ${provider}: a chat that gets its name keeps its words, and sends each of them once`);
  }
  await screenshot(page, '06-renamed-chat');
  fx.sends.take = null;
  fx.list(others);
}

async function main() {
  await fs.access(path.join(DIST, 'index.html'));
  const originalEnv = { ...process.env };
  const realHome = os.homedir();
  const executablePath = chromium.executablePath();
  const browserEnv = { ...originalEnv };
  delete browserEnv.ELECTRON_RUN_AS_NODE;
  const root = await fs.mkdtemp(path.join(realTmpDir(), 'harbor-mobile-model-fixture-'));
  await fs.mkdir(EVIDENCE, { recursive: true });
  let fx;
  let browser;
  let page;
  try {
    fx = await makeFixture(root, realHome);
    console.log(`isolated server: ${fx.baseUrl}; viewport 390x844; stores: ${root}`);
    browser = await chromium.launch({ headless: true, executablePath, env: browserEnv });
    const context = await browser.newContext({ viewport: VIEWPORT, reducedMotion: 'reduce' });
    page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await drive(page, fx);
    await namesArrive(page, fx);
    assert.deepEqual(errors, [], 'no browser runtime errors');
    assert.deepEqual(fx.composed.isolation.signalCalls, [], 'no process signals');
    console.log('PASS mobile new-session drive: no real launches, no daemon, no process signals');
  } catch (error) {
    if (page) await screenshot(page, 'FAIL').catch(() => {});
    throw error;
  } finally {
    await browser?.close();
    await fx?.composed.close();
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`FAIL mobile new-session drive: ${error.stack || error}`);
  process.exitCode = 1;
});
