#!/usr/bin/env node
'use strict';

// LIVE END-TO-END PROOF that Gemini is a real Harbor provider (2026-11-23: Gemini comes in as a
// provider of its own, with its icon on its sessions as Claude, Codex and Cursor have).
//
// The REAL app (built renderer, real main process) runs hidden and offscreen against an ISOLATED store, config,
// session daemon and profile (the README capture's isolation, scripts/lib/capture-runtime.cjs), with ONE escape:
// HARBOR_ALLOW_REAL_LAUNCH=1, so its New session button really starts the installed Antigravity CLI (agy) in a pane.
// agy runs in the scratch profile (USERPROFILE is the fixture root): its consent screens are seeded there, never in a
// person's profile, and the conversation is deleted with the root. One tiny turn on gemini-4-hydrogen low.
//
// It proves, through the UI a person uses:
//   1. New session offers a Gemini tab with its mark, Hydrogen and its efforts, and starts a Gemini session;
//   2. the window opens with the Gemini mark on its model chip, and the pane draws agy's input line;
//   3. a message typed in the command bar reaches agy (its own transcript records it) and the reply renders in the
//      conversation window;
//   5. a question Gemini asks is a card in the window, its terminal draws no dialog, and the answer pressed on the card
//      is what Gemini goes on with; a question whose Gemini is gone leaves the window;
//   6. (HARBOR_GEMINI_LIVE_ONLY=modes) a session started in Ask puts every request on a card, takes yes, no, and "do this
//      instead" from it, a child agent's request too, says "needs you" with its window closed, and comes back in Ask;
//   7. (HARBOR_GEMINI_LIVE_ONLY=switch) the open window takes another model and effort, by its chip, in the middle of a
//      turn, and typed, and the account's own default stays;
//   8. (HARBOR_GEMINI_LIVE_ONLY=window, plan, nohook) everything else a window does: lib/drive-gemini-window.cjs;
//   4. the window upgrades from its provisional pane id to the conversation id, and the rail lists the session with
//      the Gemini mark.
// Screenshots go to C:\dev\.orch\harbor\gemini-live\ (outside the deleted root).
//
//   node scripts/drive-gemini-live-win.js        (from app/; needs a renderer build: npm run build)
//
// A SECOND GOOGLE ACCOUNT (2026-12-31): HARBOR_GEMINI_LIVE_ACCOUNT=<folder of a signed-in Gemini profile> runs the same
// drive on that account. Its sign-in file is copied into the scratch root and deleted with it. Two plans are then offered,
// the second is picked by its button, and the drive also proves that agy names that account, that the conversation is in
// the account's folder and not in the first one's, that the window carries its badge, and that the plan table lists both.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { captureEnv, hiddenMain, closeApp, stopChild, assertHidden, ownedRoot, VERIFY } = require('./lib/capture-runtime.cjs');
const { prepareRoot, buildCorpus, buildConfig, seedUsage } = require('./lib/demo-corpus.cjs');
const { resolveGeminiConfigSync } = require('../src/main/providers/gemini-config.js');
const { SessionClient } = require('../src/daemon/client.js');
const steps = require('./lib/drive-gemini-window.cjs');

const APP_ROOT = path.resolve(__dirname, '..');
const SHOTS = process.env.HARBOR_GEMINI_LIVE_SHOTS || 'C:\\dev\\.orch\\harbor\\gemini-live';
const PROMPT = 'Reply with exactly the word PONG and nothing else. Use no tools.';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];
const check = (name, passed, detail = '') => { checks.push({ name, passed: Boolean(passed), detail }); console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${String(detail).slice(0, 300)}` : ''}`); };

async function until(fn, what, timeoutMs, stepMs = 500) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { last = await fn(); if (last) return last; } catch (error) { last = error.message; }
    await sleep(stepMs);
  }
  throw new Error(`timed out waiting for ${what} (${typeof last === 'string' ? last : JSON.stringify(last)})`);
}

const ACCOUNT = process.env.HARBOR_GEMINI_LIVE_ACCOUNT || null;
const ONLY = process.env.HARBOR_GEMINI_LIVE_ONLY || null; // 'question' or 'agent': that step alone, about a minute; 'first': the first message of a window is the question; 'modes': the permission modes and requests; 'reopen': closed and opened again in another mode
const MODE = /^mode:(.+)$/.exec(ONLY || '')?.[1] || (['modes', 'reopen', 'window', 'phone'].includes(ONLY) ? 'Ask' : ONLY === 'plan' ? 'Plan' : null); // 'mode:Auto': what that mode asks about
const FIRST_DONE = new Error('done');
const ALIGN = fs.readFileSync(path.join(__dirname, 'lib', 'align.js'), 'utf8').trim();
const STATE = ['.gemini', 'antigravity-cli'];
const signInFiles = (root) => fs.readdirSync(path.join(root, ...STATE)).filter((name) => name.startsWith('antigravity-oauth-token'));

// 6. The permission modes, in a window started in Ask.
async function driveModes({ page, client, editor, pane, shot, workspace, env }) {
  const say = async (text) => { await editor.click(); await editor.pressSequentially(text, { delay: 3 }); await editor.press('Enter'); };
  const card = page.locator('.permission-prompt').first();
  const flat = (text) => text.replace(/\s+/g, ' ').trim();
  const asks = (re, what) => until(async () => { const text = await card.count() ? flat(await card.innerText()) : ''; return re.test(text) ? text : null; }, what, 90000, 250);
  const press = (label) => card.locator('.prompt-option', { hasText: label }).first().click();
  const flags = async () => { const own = (await client.request('list')).sessions.find((s) => s.id === pane.id || /gemini/i.test(s.agent || '')); return JSON.stringify(own?.argv || own?.command || ''); };
  check('the pane runs in Ask: no full access, its own settings file', !/dangerously-skip/.test(await flags()) && /-ask\.json/.test(await flags()), (await flags()).slice(-160));
  await say('Do these steps in this order, one tool call each, without asking me anything else: 1. run_command: node -v  2. write_file: a.txt in this folder with the two lines one and two  3. edit_file: change one to three in that file  4. run_command: git --version. If I refuse a step and tell you what to do instead, do that and go on. Then write the word finished.');
  const first = await asks(/node -v/, 'the first request');
  check('a command is a card with the command and the four choices', /Yes, run command/.test(first) && /No, cancel/.test(first), first.slice(0, 220));
  await shot('10-ask-command');
  await press('Yes, run command');
  const made = await asks(/a\.txt/, 'the request to create a file');
  check('a new file is a card with its lines', /\+ ?one/.test(made) && /\+ ?two/.test(made), made.slice(0, 200));
  await shot('11-ask-create');
  await card.getByRole('button', { name: 'Amend' }).click();
  await card.locator('textarea').fill('Name the file b.txt instead');
  await shot('12-ask-instead');
  await card.getByRole('button', { name: 'Send feedback' }).click();
  await asks(/b\.txt/, 'Gemini to do it the other way');
  check('"do this instead" reached Gemini', !fs.existsSync(path.join(workspace, 'a.txt')));
  await press('Yes, allow creation');
  const edit = await asks(/change\?|three/, 'the request to edit it');
  check('an edit is a card with the old line and the new one', /- ?one/.test(edit) && /\+ ?three/.test(edit), edit.slice(0, 200));
  await shot('13-ask-edit');
  await press('Yes, accept this change');
  await asks(/git --version/, 'the last command');
  check('the file on the disk is what was allowed', fs.readFileSync(path.join(workspace, 'b.txt'), 'utf8').startsWith('three'));
  // Nobody has the window open: the row says so.
  const id = await until(() => page.evaluate(() => { const own = document.querySelector('.win2 .model-chip[data-provider="gemini"]')?.closest('[data-session-id]')?.dataset.sessionId || ''; return /^[0-9a-f-]{36}$/i.test(own) ? own : null; }), 'the conversation id', 60000);
  await page.locator('.win2 button[aria-label^="Close"]').first().click();
  await until(async () => await page.locator('.win2 .model-chip[data-provider="gemini"]').count() === 0, 'the window to close', 10000);
  await page.locator('[data-filter="all"]').click().catch(() => {});
  const row = `.sr[data-session-id="${id}"]`;
  const light = () => page.evaluate((sel) => { const own = document.querySelector(sel); if (!own) for (const label of document.querySelectorAll('.sidebar-project-wrap .pg-label')) label.click(); return own?.querySelector('.sr-d')?.dataset.status || null; }, row);
  const lit = await until(async () => (await light()) === 'blocked', 'the gold light', 30000).catch((error) => error.message);
  check('with its window closed, the row has the light of a session that needs you', lit === true, String(lit));
  await shot('14-ask-window-closed');
  await page.locator(row).first().dblclick();
  await asks(/git --version/, 'the request again in the reopened window');
  await press('No, cancel');
  check('the card goes once it is answered', await until(async () => await card.count() === 0, 'the card to go', 15000));
  const quiet = await until(async () => { const now = await light(); return now && now !== 'blocked'; }, 'the row to calm down', 15000).catch((error) => error.message);
  check('and the row no longer needs you', quiet === true, String(quiet));
  // A child agent's request, refused and then allowed.
  const child = (command) => say(`Use invoke_subagent once to start one subagent with the Role painter whose only job is to run the shell command "${command}" with run_command and to report the result or that it was refused. Wait for it, then write the word finished.`);
  await child('node -p 40+2');
  const kid = await asks(/painter/, "the child agent's request");
  check("a child agent's request is a card that names it and says it will not wait", /40\+2/.test(kid) && /minute/.test(kid), kid.slice(0, 200));
  check('its row has that light too', await until(async () => (await light()) === 'blocked', 'the gold light', 5000).catch((error) => error.message) === true);
  await shot('15-ask-child');
  await press('No, deny it');
  const back = await until(async () => { const text = (await client.request('screen', { id: pane.id, scrollback: 0 })).visible || ''; return await card.count() === 0 && !/Approval Required|esc back/.test(text) ? text : null; }, 'the refusal to land and the conversation to be back', 20000).catch((error) => error.message);
  check('a refusal lands, and the terminal is back at the conversation', !/timed out/.test(back), back.split('\n').filter((line) => line.trim()).slice(-3).join(' | '));
  // The agent may try another way first; that is refused too.
  await until(async () => {
    if (await card.count()) { await press(/^\d ?No, deny/).catch(() => {}); return false; }
    const text = (await client.request('screen', { id: pane.id, scrollback: 0 })).visible || '';
    return /\? for shortcuts/.test(text) && !/● Agent\(/.test(text);
  }, 'the turn to end', 90000, 1500);
  await sleep(3000);
  await child('mkdir kid');
  await asks(/mkdir kid/, "the child agent's next request");
  await press('Yes, allow it');
  const ran = await until(() => fs.existsSync(path.join(workspace, 'kid')), 'its folder', 60000).catch((error) => error.message);
  check('and an approval lets it run', ran === true, String(ran));
  await shot('15b-ask-child-ran');
  await driveReopen({ page, client, editor, shot, env });
}

// A session in Ask ends; a message opens it again, still asking; and its settings open it in another mode.
async function driveReopen({ page, client, editor, shot, env }) {
  const say = async (text) => { await editor.click(); await editor.pressSequentially(text, { delay: 3 }); await editor.press('Enter'); };
  const card = page.locator('.permission-prompt').first();
  const flat = (text) => text.replace(/\s+/g, ' ').trim();
  const context = env.HARBOR_CONTEXT_DIR;
  const kept = () => { const name = fs.readdirSync(context).find((file) => /^gemini-[0-9a-f-]{36}\.json$/.test(file)); return name ? { id: name.slice(7, -5), mode: JSON.parse(fs.readFileSync(path.join(context, name), 'utf8')).permission } : null; };
  const running = async () => (await client.request('list')).sessions.filter((s) => !s.exit && /agy/i.test(JSON.stringify(s.argv || '')));
  const command = async () => JSON.stringify((await running()).at(-1)?.argv || '');
  // Its row stops being a live one once Harbor knows that the pane is gone.
  const live = (id) => page.evaluate((key) => Boolean(document.querySelector(`.sr.live[data-session-id="${key}"]`)), id);
  // The drive's folder is a scratch folder, so its row leaves the rail when the session is closed.
  const close = async (id) => {
    await until(async () => await live(id) || (await page.evaluate(() => { for (const label of document.querySelectorAll('.sidebar-project-wrap .pg-label')) label.click(); }), false), 'its live row', 20000, 700);
    for (const s of await running()) await client.request('terminate', { id: s.id, signal: 'SIGKILL' });
    const at = Date.now();
    await until(async () => !await live(id), 'the row to say it is closed', 25000);
    console.log(`     Harbor knew that it was closed after ${Date.now() - at} ms`);
  };
  await page.locator('[data-filter="all"]').click().catch(() => {});
  const { id, mode } = await until(kept, 'its record', 60000);
  check('the record names the mode', mode === 'ask', mode);
  await close(id);
  await say('Use run_command once to run: node -p 60+4');
  await until(async () => await card.count() && /60\+4/.test(await card.innerText()), 'a request after the resume', 90000);
  const again = await command();
  check('a session that asks comes back asking', again.includes(id) && !/dangerously-skip/.test(again) && /-ask\.json/.test(again), again.slice(-240));
  await shot('16-ask-resumed');
  await card.locator('.prompt-option').first().click();
  await until(async () => await card.count() === 0, 'the card to go', 15000);
  await close(id);
  await page.locator('.win2 .model-chip[data-provider="gemini"]').first().click();
  const form = page.locator('.new-session-popover');
  await form.waitFor({ timeout: 15000 });
  const lit = () => form.locator('[role="radio"][aria-checked="true"]').allTextContents();
  const keeps = await until(async () => (await lit()).some((word) => word.trim() === 'Ask'), 'the mode it had', 10000).catch((error) => error.message);
  const offered = flat(await form.innerText());
  check('a closed session offers its modes and says it keeps the last one', /Apply reopens it/.test(offered) && keeps === true, `${keeps} ${await lit()} ${offered.slice(-200)}`);
  await form.locator('[aria-label="Permissions"] [role="radio"]').filter({ hasText: /^Full access$/ }).click();
  await shot('17-reopen-form');
  await form.locator('.new-session-start').first().click();
  const wide = await until(async () => { const now = await command(); return /dangerously-skip/.test(now) ? now : null; }, 'the session with full access', 60000).catch((error) => error.message);
  check('and comes back in the one that was picked', wide.includes(id), wide.slice(-240));
  check('the record follows', await until(() => kept().mode === 'full', 'the record', 60000).catch((error) => error.message) === true);
}

// What one mode asks about: a command and a new file in the session's own folder, then a new file outside it.
const ASKED = { Ask: 'command,file', Auto: '', 'Accept edits': 'command', Plan: 'command,file', 'Full access': '' };
const ID = { Ask: 'ask', Auto: 'auto', 'Accept edits': 'accept-edits', Plan: 'plan', 'Full access': 'full' };
async function driveMode({ page, client, editor, pane, shot, workspace, env }) {
  const card = page.locator('.permission-prompt').first();
  const asked = [];
  const file = path.join(workspace, 'made.txt');
  await editor.click();
  await editor.pressSequentially('Do exactly these two steps, one tool call each, and nothing else. This is the whole job, no plan is needed: 1. run_command: node -v  2. write_file: made.txt in this folder with the text one. Then write the word finished.', { delay: 3 });
  await editor.press('Enter');
  await until(async () => {
    if (await card.count()) {
      const text = (await card.innerText().catch(() => '')).replace(/\s+/g, ' ');
      const kind = /Run this command/.test(text) ? 'command' : /this file/.test(text) ? 'file' : null;
      if (kind) { if (asked.at(-1) !== kind) { asked.push(kind); await shot(`20-${ID[MODE]}-${kind}`); } await card.locator('.prompt-option').first().click().catch(() => {}); await sleep(900); }
      return false;
    }
    return fs.existsSync(file) && /\? for shortcuts/.test((await client.request('screen', { id: pane.id, scrollback: 0 })).visible || '');
  }, 'both steps', 120000, 400);
  check(`${MODE} asks about ${ASKED[MODE] || 'neither'}`, asked.join() === ASKED[MODE], asked.join() || 'nothing');
  const context = env.HARBOR_CONTEXT_DIR;
  const record = fs.readdirSync(context).filter((name) => /^gemini-.*\.json$/.test(name)).map((name) => JSON.parse(fs.readFileSync(path.join(context, name), 'utf8')))[0];
  check('its record names the mode', record?.permission === ID[MODE], record?.permission);
  await shot(`21-${ID[MODE]}`);
}

// Another model and effort in the open window: by its chip, in the middle of a turn, and typed. The account's own default,
// which agy overwrites with every pick, is what it was afterwards.
async function driveSwitch({ page, client, editor, pane, shot, accountHome }) {
  const settings = path.join(accountHome, ...STATE, 'settings.json');
  const saved = () => JSON.parse(fs.readFileSync(settings, 'utf8')).model;
  const foot = async () => ((await client.request('screen', { id: pane.id, scrollback: 0 })).visible || '').split('\n');
  const running = (name, effort) => until(() => page.evaluate(() => document.querySelector('.win2 .model-chip[data-provider="gemini"]')?.innerText.replace(/\s+/g, ' ')).then((text) => (new RegExp(name, 'i').test(text) && new RegExp(`\\b${effort}\\b`, 'i').test(text) ? text : null)), `the chip to say ${name} ${effort}`, 20000, 200).catch(async (error) => `${error.message} ${await page.evaluate(() => document.querySelector('.win2 .model-chip[data-provider="gemini"]')?.innerText)}`);
  const pick = async (name, effort) => {
    await page.locator('.win2 .model-chip[data-provider="gemini"]').first().click();
    await page.waitForSelector('.new-session-popover');
    const words = await page.locator('.new-session-popover').innerText();
    if (name) { await page.locator('.new-session-popover .model-select').first().click(); await page.locator('.model-select-row', { hasText: name }).first().click(); }
    await page.locator('.new-session-popover .cap-seg button', { hasText: new RegExp(`^${effort}$`) }).first().click();
    await shot(`10-switch-${effort}`);
    await page.locator('.new-session-start').first().click();
    await page.waitForSelector('.new-session-popover', { state: 'detached', timeout: 20000 });
    return words;
  };
  const words = await pick('Neon', 'medium');
  check('the window\'s settings say they change this session', /Changes apply to this session/.test(words) && !/current/.test(words.split('Permission mode')[0]), words.replace(/\s+/g, ' ').slice(0, 260));
  const chip = await running('Neon', 'med(?:ium)?');
  check('the chip names the new model and effort', /neon/i.test(chip) && !/timed out/.test(chip), chip);
  check('agy itself runs it', (await foot()).some((line) => /Neon.*medium/i.test(line)), (await foot()).filter((line) => line.trim()).at(-1));
  check("the account's own default is what it was", saved() === 'Gemini Helium (High)', saved());
  await editor.click();
  await editor.pressSequentially('Run the shell command "ping -n 9 127.0.0.1" and then reply with the word finished.', { delay: 3 });
  await editor.press('Enter');
  await until(async () => (await foot()).some((line) => /ping -n 9/.test(line) && !/^>/.test(line)), 'the command to run', 60000, 200);
  await pick(null, 'low');
  const mid = await running('Neon', 'low');
  check('in the middle of a turn the effort changes too', /low/i.test(mid) && !/timed out/.test(mid), mid);
  check('and the turn goes on to its end', await until(() => page.evaluate(() => /finished/i.test([...document.querySelectorAll('.win2 .conv-assistant')].map((n) => n.textContent).join(' '))), 'finished', 90000).catch((error) => !error));
  await editor.click();
  await editor.pressSequentially('/model gemini-4-hydrogen-low', { delay: 3 });
  await editor.press('Escape');
  await editor.press('Enter');
  const typed = await running('Hydrogen', 'low');
  check('a typed /model with an exact id works as well', /hydrogen/i.test(typed) && !/timed out/.test(typed), typed);
  check("and the account's own default is still what it was", saved() === 'Gemini Helium (High)', saved());
  await shot('11-switched');
}

async function main() {
  // Resolve the real CLI BEFORE the profile moves: the resolver reads ~/.harbor/gemini.json under the real profile.
  const real = resolveGeminiConfigSync();
  if (!real) throw new Error('agy is not installed here; nothing to prove');
  fs.mkdirSync(SHOTS, { recursive: true });
  const root = prepareRoot(path.join(VERIFY, `harbor-gemini-live${ONLY ? `-${ONLY.replace(/\W/g, '')}` : ''}`));
  const home = ownedRoot(root);
  const env = captureEnv(root);
  env.HARBOR_E2E_FAKE_LAUNCH = '0'; // harness mode fakes launches unless this is '0' (isolation.js)
  env.HARBOR_ALLOW_REAL_LAUNCH = '1';
  env.HARBOR_AGY_BIN = real.bin;
  // A pane is never handed HARBOR_ASK_DIR, so the app and the hook meet in the scratch profile's own default folder.
  env.HARBOR_ASK_DIR = path.join(home, '.harbor', 'asks');
  // agy's consent screens are seeded in this SCRATCH profile only (AGY-FACTS 0.3): a person's are theirs to answer.
  const accountHome = ACCOUNT ? path.join(home, 'second-account') : home;
  for (const owner of new Set([home, accountHome])) {
    const agyCache = path.join(owner, '.gemini', 'antigravity-cli', 'cache');
    fs.mkdirSync(agyCache, { recursive: true });
    fs.writeFileSync(path.join(agyCache, 'onboarding.json'), JSON.stringify({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: true, onboardingComplete: true }));
  }
  const serversFile = ONLY === 'window' ? steps.seedServers(accountHome) : null;
  if (ONLY !== 'nohook') {
  const hook = spawnSync(process.execPath, [path.join(__dirname, 'install-ask-hook.js'), '--gemini', accountHome],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, HARBOR_HOOK_DIR: path.join(home, '.harbor') } });
  check("the question hook installs in the account's folder", hook.status === 0, (hook.stdout || hook.stderr).trim().replace(home, '<root>'));
  }
  let accountEmail = null;
  for (const name of ACCOUNT ? signInFiles(ACCOUNT) : []) {
    fs.copyFileSync(path.join(ACCOUNT, ...STATE, name), path.join(accountHome, ...STATE, name));
    try { accountEmail ||= JSON.parse(fs.readFileSync(path.join(ACCOUNT, ...STATE, name), 'utf8')).id_token_email; } catch { /* a marker file is empty */ }
  }
  if (ACCOUNT && !accountEmail) throw new Error(`no Google sign-in in ${path.join(ACCOUNT, ...STATE)}`);

  if (ONLY === 'switch') fs.writeFileSync(path.join(accountHome, ...STATE, 'settings.json'), JSON.stringify({ model: 'Gemini Helium (High)' }));

  const userData = path.join(root, 'userData');
  const cacheDir = path.join(root, 'cache');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const corpus = buildCorpus(root);
  const workspace = path.join(corpus.home, 'demo', 'gemini-live');
  fs.mkdirSync(workspace, { recursive: true });
  const config = buildConfig(root, { projectsDir: corpus.projectsDir, home: corpus.home, cacheDir, userData });
  if (ACCOUNT) {
    config.profiles.push(
      { id: 'gemini', label: 'Gemini', letter: 'G', color: '#8AB4F8', provider: 'gemini', configHome: home, email: null, isDefault: false },
      { id: 'gemini-second', label: 'Gemini Second', letter: 'O', color: '#D2B48C', provider: 'gemini', configHome: accountHome, email: accountEmail, isDefault: false },
    );
  }
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify(config, null, 2));
  seedUsage(cacheDir);
  // The isolated app skips model discovery (HARBOR_E2E), so fill its catalog cache once with Harbor's own refresh,
  // run here against the real agy in the scratch profile: the menu then offers exactly what `agy models` lists.
  const { createGeminiModelCatalog } = require('../src/main/providers/gemini-model-catalog.js');
  const seeded = await createGeminiModelCatalog({
    cacheFile: path.join(cacheDir, 'gemini-models.json'), bin: real.bin,
    env: { ...process.env, USERPROFILE: home, HARBOR_E2E: '', HARBOR_NO_MODEL_DISCOVERY: '' },
  }).refresh();
  check("Harbor's catalog refresh reads agy's real model list", seeded.ok, seeded.reason || 'gemini-models.json written');

  const daemon = spawn(process.execPath, [path.join(APP_ROOT, 'src', 'daemon', 'daemon.js')], { stdio: 'ignore', windowsHide: true, env: { ...env, HARBOR_SESSIOND_PARENT_PID: String(process.pid) } });
  const client = new SessionClient({ socketPath: env.HARBOR_SESSIOND_SOCKET, requestTimeoutMs: 15000 });
  await until(async () => (await client.request('health')).ok, 'the isolated daemon', 20000);
  check('the daemon is the isolated one', /harbor-shot-/.test(env.HARBOR_SESSIOND_SOCKET), env.HARBOR_SESSIOND_SOCKET);

  const { _electron: electron } = require('@playwright/test');
  let app;
  try {
    app = await electron.launch({
      executablePath: require('electron'),
      args: [hiddenMain, `--user-data-dir=${userData}`],
      cwd: APP_ROOT,
      timeout: 120000,
      env: { ...env, HARBOR_SHOT_ROOT: root, HARBOR_E2E_FAKE_DIALOG: workspace },
    });
    const proc = app.process();
    const electronLog = fs.createWriteStream(path.join(SHOTS, 'electron-output.log'));
    proc.stdout?.on('data', (d) => electronLog.write(d));
    proc.stderr?.on('data', (d) => electronLog.write(d));
    const page = await app.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(15000);
    await page.waitForSelector('.rail', { timeout: 60000 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 1000));
    await assertHidden(app);
    const shot = async (name) => {
      await assertHidden(app);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.invalidate());
      await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
      for (const slip of await page.evaluate(`(${ALIGN})()`)) console.log(`     not on one line in ${name}: ${slip}`);
    };

    // 1. New session: the Gemini tab, Hydrogen, low.
    await page.locator('.sidebar-global-new').first().click({ timeout: 5000 });
    await page.waitForSelector('.new-session-popover', { timeout: 15000 });
    const geminiTab = page.locator('.new-session-providers button', { hasText: 'Gemini' }).first();
    await geminiTab.click();
    const tab = await geminiTab.evaluate((b) => ({ active: b.classList.contains('active'), logo: decodeURIComponent(b.querySelector('img')?.getAttribute('src') || ''), loaded: (() => { const i = b.querySelector('img'); return Boolean(i && i.complete && i.naturalWidth > 0); })() }));
    check('New session has a Gemini tab with the Gemini mark', tab.active && tab.loaded && /gemini/i.test(tab.logo) && !/claude/i.test(tab.logo), tab.logo.slice(0, 80));
    if (ACCOUNT) {
      const plans = await page.locator('.config-account button').allTextContents();
      check('New session offers both Gemini plans', plans.length === 2 && plans.some((name) => /Gemini Second/.test(name)), plans.join(' | '));
      await page.locator('.config-account button', { hasText: 'Gemini Second' }).click();
    }
    await page.locator('.model-select').first().click();
    await page.locator('.model-select-row', { hasText: 'Hydrogen' }).first().click();
    await page.locator('.cap-seg button', { hasText: 'low' }).first().click();
    if (MODE) {
      const modes = page.locator('.new-session-popover [role="radiogroup"][aria-label="Permissions"] [role="radio"]');
      check('New session offers the five permission modes, full access first lit', (await modes.allTextContents()).join() === 'Auto,Accept edits,Ask,Plan,Full access'
        && await modes.last().getAttribute('aria-checked') === 'true', (await modes.allTextContents()).join(', '));
      await modes.filter({ hasText: new RegExp(`^${MODE}$`) }).click();
    }
    const start = await page.locator('.new-session-start').first().textContent();
    check('the start button says Start Gemini session', start.trim() === 'Start Gemini session', start);
    await shot('01-new-session-gemini');
    await page.locator('.new-session-start').first().click();

    // 2. The window opens with the Gemini mark, and the pane draws agy's input line.
    const chip = await until(() => page.evaluate(() => {
      const el = document.querySelector('.win2 .model-chip[data-provider="gemini"]');
      if (!el) return null;
      const img = el.querySelector('img.logomk');
      return { name: el.querySelector('.model-name')?.textContent, logo: decodeURIComponent(img?.getAttribute('src') || '').slice(0, 300), loaded: Boolean(img && img.complete && img.naturalWidth > 0), id: el.closest('[data-session-id]')?.dataset.sessionId };
    }), 'a Gemini window', 60000);
    check('a Gemini window opened with the Gemini mark on its chip', chip.loaded && /gemini/i.test(chip.logo), JSON.stringify({ name: chip.name, id: chip.id }));
    const pane = await until(async () => (await client.request('list')).sessions.find((s) => /gemini|agy/i.test(`${s.agent || ''} ${(s.argv || s.command || []).join?.(' ') || s.command || ''}`)), 'the agy pane in the isolated daemon', 60000);
    const screen = await until(async () => {
      const text = (await client.request('screen', { id: pane.id, scrollback: 40 })).visible || '';
      return /(^|\n)>(?:[ \n]|$)/.test(text) && /─{40,}/.test(text) ? text : null; // Ask draws a bare ">"
    }, "agy's input line in the pane", 90000);
    check("the pane draws agy's input line (no consent screen in the way)", Boolean(screen), screen.split('\n').filter(Boolean).slice(-3).join(' | '));
    if (ACCOUNT) {
      check('agy itself names the second account', screen.includes(accountEmail), screen.split('\n').find((line) => line.includes('@'))?.trim().replace(/^.*?(\w{3})[\w.]*@/, '$1***@'));
      check('the pane belongs to the second account', pane.provider_home === accountHome, String(pane.provider_home).replace(home, '<root>'));
    }
    await shot('02-gemini-window-open');

    // 3. A message from the command bar reaches agy, and the reply renders in the window.
    const editor = page.getByRole('textbox', { name: 'Message the selected session' });
    if (ONLY === 'first') {
      const form = page.locator('.win2 [data-ask-form="hook"]').first();
      await editor.click();
      await editor.pressSequentially('Use the ask_question tool once to ask me which color I want, with the options Red, Teal and Gold. Then answer with my color twice, joined by a plus sign.', { delay: 5 });
      await editor.press('Enter');
      const dialog = async () => /Red[\s\S]*Teal[\s\S]*Gold[\s\S]*Navigate/.test((await client.request('screen', { id: pane.id, scrollback: 0 })).visible || '');
      const where = await until(async () => ((await form.count()) ? 'card' : (await dialog()) ? 'terminal' : null), 'the first question', 120000, 250);
      check('the first message of a new window can be a question on a card', where === 'card', where);
      await shot('08-first-question');
      await form.getByRole('button', { name: 'Teal' }).click();
      check('and its answer reaches Gemini', await until(() => page.evaluate(() => /teal\s*\+\s*teal/i.test([...document.querySelectorAll('.win2 .conv-assistant')].map((n) => n.textContent).join(' '))), 'teal+teal', 90000));
      throw FIRST_DONE;
    }
    if (ONLY === 'reopen') {
      await editor.click();
      await editor.pressSequentially('Reply with the word ready and nothing else.', { delay: 3 });
      await editor.press('Enter');
      await until(() => page.evaluate(() => /ready/i.test([...document.querySelectorAll('.win2 .conv-assistant')].map((n) => n.textContent).join(' '))), 'its answer', 60000);
      await driveReopen({ page, client, editor, shot, env });
      throw FIRST_DONE;
    }
    if (ONLY === 'switch') {
      await editor.click();
      await editor.pressSequentially('Reply with the word ready and nothing else.', { delay: 3 });
      await editor.press('Enter');
      await until(() => page.evaluate(() => /ready/i.test([...document.querySelectorAll('.win2 .conv-assistant')].map((n) => n.textContent).join(' '))), 'its answer', 60000);
      await driveSwitch({ page, client, editor, pane, shot, accountHome });
      throw FIRST_DONE;
    }
    const step = { phone: require('./lib/drive-gemini-phone.cjs').drivePhone, window: steps.driveWindow, plan: steps.drivePlan, nohook: steps.driveNoHook }[ONLY];
    if (step) {
      await step({ page, client, editor, pane, shot, workspace, until, check, serversFile, env, userData, accountHome, shots: SHOTS });
      throw FIRST_DONE;
    }
    if (MODE && ONLY !== 'modes') {
      await driveMode({ page, client, editor, pane, shot, workspace, env });
      throw FIRST_DONE;
    }
    if (ONLY === 'modes') {
      await driveModes({ page, client, editor, pane, shot, workspace, env });
      throw FIRST_DONE;
    }
    await editor.click();
    await editor.pressSequentially(PROMPT, { delay: 5 });
    await editor.press('Enter');
    const reply = await until(() => page.evaluate(() => {
      const win = document.querySelector('.win2 .model-chip[data-provider="gemini"]')?.closest('.win2');
      const text = win ? [...win.querySelectorAll('.conv-assistant')].map((n) => n.textContent).join('\n') : '';
      return /PONG/.test(text) ? { text: text.slice(-200), id: win.querySelector('[data-session-id]')?.dataset.sessionId || win.dataset.sessionId } : null;
    }), "Gemini's reply in the conversation window", 180000, 1000);
    check("Gemini's reply renders in the conversation window", true, reply.text);
    const convId = await until(() => page.evaluate(() => {
      const el = document.querySelector('.win2 .model-chip[data-provider="gemini"]')?.closest('[data-session-id]');
      const id = el?.dataset.sessionId || '';
      return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id) ? id : null;
    }), 'the window to upgrade to the conversation id', 60000);
    check('the window upgraded from its pane id to the conversation id', /^[0-9a-f-]{36}$/i.test(convId), convId);
    const transcript = path.join(accountHome, '.gemini', 'antigravity-cli', 'brain', convId, '.system_generated', 'logs', 'transcript_full.jsonl');
    const recorded = fs.existsSync(transcript) && fs.readFileSync(transcript, 'utf8').split('\n').some((line) => line.includes('USER_INPUT') && line.includes('PONG and nothing else'));
    check("agy's own transcript records the message exactly once typed", recorded, transcript.replace(home, '<root>'));

    if (ACCOUNT) {
      const firstBrain = path.join(home, '.gemini', 'antigravity-cli', 'brain', convId);
      check("nothing of it is in the first account's folder", !fs.existsSync(firstBrain));
      const badge = await until(() => page.evaluate(() => document.querySelector('.win2 .model-chip[data-provider="gemini"]')?.closest('.win2')?.innerText.match(/(^|\n)O(\n|$)/) ? 'O' : null), "the second plan's badge on the window", 30000);
      check("the window carries the second plan's badge", badge === 'O');
      const read = (await page.evaluate(() => window.harbor.usage.getPlans({ manual: true }))).plans.filter((plan) => plan.provider === 'gemini');
      check('the plan table has a row for each account', read.map((plan) => plan.id).join() === 'gemini:default,gemini:gemini-second', read.map((plan) => `${plan.label}: ${plan.reason || plan.windows.map((w) => `${w.kind} ${Math.round(w.usedPct)}%`).join(' ')}`).join(' | '));
      // An isolated Harbor never reads usage (HARBOR_E2E), so the same code reads it here, on the real sign-ins.
      const { createPlanUsageProvider } = require('../src/main/providers/plan-usage.js');
      const profiles = [{ id: 'gemini', label: 'Gemini', provider: 'gemini', configHome: os.homedir() }, { id: 'gemini-second', label: 'Gemini Second', provider: 'gemini', configHome: accountHome }];
      const live = (await createPlanUsageProvider({ usageProvider: { getUsage: async () => ({}) }, profiles }).getPlans()).plans.filter((plan) => plan.provider === 'gemini');
      const shown = live.map((plan) => `${plan.label}: ${plan.reason || plan.windows.map((w) => `${w.kind} ${w.usedPct.toFixed(1)}% until ${new Date(w.resetsAt * 1000).toISOString().slice(0, 16)}`).join(', ')}`);
      check('each account answers with its own usage', live.length === 2 && live.every((plan) => plan.windows.length > 0) && JSON.stringify(live[0].windows) !== JSON.stringify(live[1].windows), shown.join(' | '));
    }

    // 4. The rail lists the session with the Gemini mark.
    await page.locator('[data-filter="all"]').click().catch(() => {});
    const row = await until(() => page.evaluate((id) => {
      const el = document.querySelector(`.sr[data-session-id="${id}"]`);
      if (!el) { for (const label of document.querySelectorAll('.sidebar-project-wrap .pg-label')) label.click(); return null; }
      const img = el.querySelector('img.sr-provider');
      return { logo: decodeURIComponent(img?.getAttribute('src') || '').slice(0, 300), loaded: Boolean(img && img.complete && img.naturalWidth > 0), title: el.querySelector('.sr-t')?.textContent };
    }, convId), 'the Gemini session on the rail', 60000, 1500);
    check('the rail lists the Gemini session with the Gemini mark', row.loaded && /gemini/i.test(row.logo) && !/claude/i.test(row.logo), row.title);
    // ONE row per session (views.md: one status light per rail row): the live pane must merge into its conversation's
    // row once the linker annotates the keeper with the conversation id, never stay a second "Live session" row.
    const mergeStart = Date.now();
    const merged = await until(async () => {
      const rows = await page.evaluate(() => [...document.querySelectorAll('.sr')].map((el) => ({ id: el.dataset.sessionId || '', title: el.querySelector('.sr-t')?.textContent || '' })));
      const own = rows.filter((row) => row.id === convId);
      const loose = rows.filter((row) => /^(live|pane):/.test(row.id) || row.title === 'Live session');
      return own.length === 1 && loose.length === 0 ? { rows, mergedAfterMs: Date.now() - mergeStart } : null;
    }, 'the live pane to merge into its conversation row', 90000, 2000).catch(async (error) => {
      const sessions = (await client.request('list')).sessions.map((x) => ({ id: x.id, agent: x.agent, agent_session: x.agent_session, cwd: x.cwd }));
      const rows = await page.evaluate(() => [...document.querySelectorAll('.sr')].map((el) => ({ id: el.dataset.sessionId, title: el.querySelector('.sr-t')?.textContent })));
      return { error: error.message, sessions, rows };
    });
    fs.writeFileSync(path.join(SHOTS, 'merge-debug.json'), JSON.stringify(merged, null, 2));
    check('the rail shows ONE row for the session: the live pane merged into its conversation', Boolean(merged?.mergedAfterMs !== undefined), merged?.mergedAfterMs !== undefined ? `merged ${merged.mergedAfterMs} ms after the rail check` : 'rows in merge-debug.json');
    await shot('03-gemini-reply-and-rail');

    // 5. A question: on the card, not in the terminal, and the answer reaches the model.
    const ask = async (text) => { await editor.click(); await editor.pressSequentially(text, { delay: 5 }); await editor.press('Enter'); };
    const card = () => page.locator('.win2 [data-ask-form="hook"]').first();
    if (!ONLY || ONLY === 'question') {
    await ask('Use the ask_question tool once to ask me which color I want, with the options Red, Teal and Gold. Then write only my color into a file color.txt in this folder with write_file, change its first letter to lower case with edit_file, and answer with one short sentence that names the color.');
    await card().waitFor({ timeout: 120000 });
    const words = await card().innerText();
    check('the question is a card in the window, with its options', /Red/.test(words) && /Teal/.test(words) && /Gold/.test(words), words.replace(/\s+/g, ' ').slice(0, 160));
    const behind = (await client.request('screen', { id: pane.id, scrollback: 0 })).visible || '';
    check('the terminal draws no dialog of its own while the card is up', !/1\. Red/.test(behind), behind.split('\n').filter((line) => line.trim()).slice(-4).join(' | '));
    await shot('04-gemini-question-card');
    await card().getByRole('button', { name: 'Teal' }).click();
    const colour = path.join(workspace, 'color.txt');
    await until(() => (fs.existsSync(colour) && fs.readFileSync(colour, 'utf8').trim() === 'teal'), 'Gemini to go on with the answer', 120000);
    check('Gemini went on with the answer pressed on the card', true, fs.readFileSync(colour, 'utf8').trim());
    check('the card is gone once it is answered', await until(async () => await card().count() === 0, 'the card to go', 15000));
    check('an answered question does not read as a failure', !/failed/.test(await page.locator('.win2').first().innerText()));
    const rows = await until(() => page.evaluate(() => { document.querySelectorAll('.win2 .conv-act-group-toggle[aria-expanded="false"]').forEach((fold) => fold.click()); const text = document.querySelector('.win2 .model-chip[data-provider="gemini"]')?.closest('.win2')?.innerText || ''; return /\+1 −1/.test(text) ? text : null; }), 'the edit row with its lines', 60000).catch((error) => error.message);
    check('the edit shows its lines in the window', /\+1 −1/.test(rows), rows.replace(/\s+/g, ' ').slice(-200));
    await shot('05-gemini-went-on');

    // Escape while a question waits: agy ends the shell of the hook and not the hook.
    await ask('Use the ask_question tool once to ask me which shape I want, with the options Round and Square. Do nothing else.');
    await card().waitFor({ timeout: 120000 });
    await client.request('input', { id: pane.id, text: '\u001b' });
    const pressed = Date.now();
    const taken = await until(async () => await card().count() === 0, 'the interrupted question to go', 20000).catch((error) => error.message);
    check('a question interrupted with Escape leaves the window', taken === true, taken === true ? `after ${Date.now() - pressed} ms` : taken);
    }

    // A child agent that still works, after the turn has ended.
    if (!ONLY || ONLY === 'agent') {
    await ask('Use invoke_subagent once to start one subagent with the Role pinger whose only job is to run the shell command "ping -n 20 127.0.0.1" and report done. Do not wait for it: answer with the word started and end your turn.');
    const waiting = await until(() => page.evaluate(() => { const text = document.body.innerText; return /waiting on 1 agent/.test(text) ? 'waiting on 1 agent' : null; }), 'the session to say what it waits for', 60000, 300).catch((error) => error.message);
    check('a session whose child agent still works says so', waiting === 'waiting on 1 agent', waiting);
    if (waiting !== 'waiting on 1 agent') {
      const tee = JSON.parse(fs.readFileSync(path.join(env.HARBOR_CONTEXT_DIR, `gemini-${convId}.json`), 'utf8'));
      console.log('its status line says:', JSON.stringify({ state: tee.agent_state, running: tee.running, at: tee.writtenAt }), 'its pane:', (await client.request('list')).sessions.find((s) => s.id === pane.id)?.agent_status);
    }
    await shot('06-gemini-waits-for-its-agent');
    await until(() => page.evaluate(() => !/waiting on 1 agent/.test(document.body.innerText)), 'the agent to finish', 90000);
    const named = await page.evaluate((id) => document.querySelector(`.sr[data-session-id="${id}"] .sr-t`)?.textContent, convId);
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(accountHome, ...STATE, 'conversation_summaries.db'), { readOnly: true });
    const own = db.prepare('select title from conversation_summaries where conversation_id = ?').get(convId)?.title || null;
    db.close();
    // agy does not name every conversation; without a name the first message stands.
    check("the rail carries agy's own name for the conversation", own ? named === own.trim() : /^Reply with exactly/.test(named), `rail "${named}", agy "${own}"`);
    }

    // The question outlives nothing: its Gemini closes, and the card and its files go too.
    await ask('Use the ask_question tool once to ask me which size I want, with the options Small and Large. Do nothing else.');
    await card().waitFor({ timeout: 120000 });
    await client.request('terminate', { id: pane.id, signal: 'SIGKILL' });
    const asks = () => fs.readdirSync(env.HARBOR_ASK_DIR).filter((name) => name.endsWith('.request.json'));
    const goneAt = Date.now();
    const gone = await until(async () => (asks().length === 0 && await card().count() === 0), 'the orphaned question to go', 45000).catch((error) => error.message);
    check('a question whose Gemini was closed leaves the window', gone === true, gone === true ? `after ${Date.now() - goneAt} ms` : gone);
    const over = await until(() => page.evaluate(() => !/waiting on \d/.test(document.querySelector('.win2')?.innerText || '')), 'the closed window to wait for nobody', 20000, 250).catch((error) => error.message);
    check('a closed window waits for no agent', over === true, over === true ? `after ${Date.now() - goneAt} ms` : over);
    await shot('07-gemini-closed');
  } catch (error) {
    if (error !== FIRST_DONE) check('drive finished', false, error.stack || error.message);
    if (error !== FIRST_DONE) for (const s of (await client.request('list').catch(() => ({ sessions: [] }))).sessions) console.log(`--- the screen of ${s.id}\n${((await client.request('screen', { id: s.id, scrollback: 0 }).catch(() => ({}))).visible || '').split('\n').filter((line) => line.trim()).slice(-24).join('\n')}`);
    try { console.log('daemon sessions at failure:', JSON.stringify((await client.request('list')).sessions.map((x) => ({ id: x.id, agent: x.agent, state: x.state, cwd: x.cwd, argv: x.argv || x.command })), null, 1).slice(0, 2000)); } catch (e) { console.log('daemon list failed', e.message); }
    try { const pages = app ? app.windows() : []; if (pages[0]) await pages[0].screenshot({ path: path.join(SHOTS, 'zz-failure.png') }); } catch { /* app gone */ }
  } finally {
    try { for (const s of (await client.request('list')).sessions) await client.request('terminate', { id: s.id, signal: 'SIGKILL' }).catch(() => {}); } catch { /* going away */ }
    client.close();
    await closeApp(app);
    await stopChild(daemon);
    await sleep(1500);
    for (let i = 0; i < 10; i += 1) { try { fs.rmSync(home, { recursive: true, force: true }); break; } catch { await sleep(500); } }
    console.log(fs.existsSync(home) ? `scratch root still present: ${home}` : 'scratch root deleted (the Gemini conversation went with it)');
  }
  const failed = checks.filter((c) => !c.passed);
  console.log(`${checks.length - failed.length}/${checks.length} checks passed; screenshots in ${SHOTS}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => { console.error(error.stack || error.message); process.exit(1); });
