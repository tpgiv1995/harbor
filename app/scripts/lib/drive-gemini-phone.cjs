'use strict';

// The phone against the real agy, for drive-gemini-live-win.js (HARBOR_GEMINI_LIVE_ONLY=phone): the shipped phone pages in a
// headless 390x844 browser, served by Harbor's own phone server over the drive's isolated daemon and account. What a person
// does from a phone: read, send, approve a command, answer a question, see what waits, Stop, change the model and the mode,
// take a plan, start over with /clear, and start a session on the second account.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const APP_ROOT = path.resolve(__dirname, '..', '..');
const DIST = process.env.HARBOR_PHONE_DIST || path.join(APP_ROOT, 'dist-web');
const ALIGN = fs.readFileSync(path.join(__dirname, 'align.js'), 'utf8').trim();
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function startServer({ env, userData, until, log }) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(APP_ROOT, 'src', 'server', 'index.js')], {
    cwd: APP_ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, HARBOR_USER_DATA_DIR: userData, HARBOR_CONFIG_FILE: path.join(userData, 'config.json'), HARBOR_SERVER_PORT: String(port), HARBOR_SERVER_HOST: '127.0.0.1',
      HARBOR_WEB_DIST: DIST, HARBOR_TAILNET_LOGINS: 'none', HARBOR_NO_VOICE: '1', HARBOR_NO_TITLER: '1' },
  });
  const out = fs.createWriteStream(log);
  child.stdout.pipe(out);
  child.stderr.pipe(out);
  const token = path.join(userData, 'server-token');
  await until(() => fs.existsSync(token) && fs.readFileSync(log, 'utf8').includes('listening on'), 'the phone server', 60000);
  return { base: `http://127.0.0.1:${port}`, token: fs.readFileSync(token, 'utf8').trim(), stop: () => child.kill() };
}

async function drivePhone(ctx) {
  const { page: desk, editor: deskEditor, client, pane, shots, until, check, env, userData, workspace, accountHome } = ctx;
  await deskEditor.click();
  await deskEditor.pressSequentially('Reply with the word ready and nothing else.', { delay: 3 });
  await deskEditor.press('Enter');
  const sessionId = () => desk.evaluate(() => document.querySelector('.win2 .model-chip[data-provider="gemini"]')?.closest('[data-session-id]')?.dataset.sessionId || null);
  const id = await until(async () => { const own = await sessionId(); return /^[0-9a-f-]{36}$/i.test(own || '') ? own : null; }, 'the conversation id', 90000);

  const server = await startServer({ env, userData, until, log: path.join(shots, 'phone-server.log') });
  const browserEnv = { ...process.env };
  delete browserEnv.ELECTRON_RUN_AS_NODE;
  const { chromium } = require('@playwright/test');
  const browser = await chromium.launch({ headless: true, env: browserEnv });
  const errors = [];
  try {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, reducedMotion: 'reduce' })).newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    const shot = async (name) => {
      await page.screenshot({ path: path.join(shots, `${name}.png`) });
      for (const slip of await page.evaluate(`(${ALIGN})()`)) console.log(`     not on one line in ${name}: ${slip}`);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(`${name} fits the phone's width`, wide <= 0, `${wide}px over`);
    };
    await page.goto(`${server.base}/#token=${server.token}&url=${encodeURIComponent(server.base)}`);
    await page.locator('.app-shell[data-connection="online"]').waitFor({ timeout: 30000 });
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    const send = async (text) => { await box.tap(); await box.pressSequentially(text, { delay: 2 }); await page.getByRole('button', { name: 'Send', exact: true }).tap(); };
    const said = () => page.evaluate(() => [...document.querySelectorAll('.conv-assistant')].map((n) => n.textContent).join('\n'));
    const answers = (re, what, ms = 90000) => until(async () => { const text = await said(); return re.test(text) ? text : null; }, what, ms, 250);
    const words = async (at) => (await at.count() ? (await at.first().innerText()).replace(/\s+/g, ' ').trim() : '');
    const agy = async () => (await client.request('screen', { id: pane.id, scrollback: 0 })).visible || '';

    // The phone opens on the newest session.
    await answers(/ready/i, 'the conversation on the phone');
    const head = (await page.locator('.app-shell').innerText()).replace(/\s+/g, ' ');
    check('its model button names the model once and the effort once', (await words(page.locator('.hdr-model-chip'))) === 'Hydrogen low', await words(page.locator('.hdr-model-chip')));
    check('the phone shows the conversation, its model, and no other program\'s name', /Hydrogen/.test(head) && !/Claude|Codex/.test(head), head.slice(0, 160));
    check('the account\'s own plan stands in the header', /Gemini Second/.test(await page.locator('.hdr-plan-chip').getAttribute('aria-label')), await page.locator('.hdr-plan-chip').getAttribute('aria-label'));
    await shot('60-phone-open');

    // HARBOR_GEMINI_PHONE_FROM=plan goes straight to the plan.
    if (process.env.HARBOR_GEMINI_PHONE_FROM !== 'plan') {
    // A command that asks.
    await send('Use run_command once to run: node -p 6*7  Then write the result and the word finished.');
    const dock = page.locator('.question-dock');
    const asks = (re, what) => until(async () => { const text = await words(dock); return re.test(text) ? text : null; }, what, 90000, 250);
    const card = await asks(/6\*7/, 'the request');
    check('a command that asks is a card with its choices', /Yes/.test(card) && /No/.test(card), card.slice(0, 200));
    await shot('61-phone-command');
    await dock.getByRole('button', { name: /Yes, run command/ }).first().tap();
    check('and the answer runs it', /42/.test(await answers(/42[\s\S]*finished/i, 'the result')));

    // A question, with the hook's form.
    await send('Use the ask_question tool once to ask me which color I want, with the options Red, Teal and Gold. Then answer with my color twice, joined by a plus sign.');
    await asks(/Teal/, 'the question');
    await shot('62-phone-question');
    await dock.getByRole('radio', { name: /Teal/ }).first().tap();
    await dock.getByRole('button', { name: /^Submit/ }).first().tap();
    check('a question is answered from the phone', /teal/i.test(await answers(/teal\s*\+\s*teal/i, 'the color twice')));

    // What waits behind a turn.
    await send('Write a story of 1,500 words about a lighthouse keeper and a storm. Use no tools.');
    await until(async () => /esc to (?:cancel|interrupt)/i.test(await agy()), 'the turn to run', 20000, 200);
    await send('Reply with the word pear and nothing else.');
    const label = await until(async () => { const text = await words(page.locator('.conv-queue-state')); return text || null; }, 'the word that it waits', 20000, 200);
    check('a message sent during a turn says that it waits', label === 'Waiting: Gemini reads this when its turn ends', label);
    await shot('63-phone-waiting');
    await page.getByRole('button', { name: 'Stop', exact: true }).tap();
    check('Stop ends the turn and what waited is answered', /pear/i.test(await answers(/pear/i, 'the answer to what waited', 60000)));
    check('and nothing says it waits any more', await until(async () => await page.locator('.conv-queue-state').count() === 0, 'the label to go', 15000, 200));

    }

    // The model and the mode of the running session.
    await page.locator('.hdr-model-chip').tap();
    const sheet = page.locator('.capability-sheet');
    await sheet.waitFor();
    await until(async () => await sheet.locator('.cap-efforts [role="radio"]').count() > 1, 'the efforts', 15000);
    check('the model it runs is marked, and only that one', await sheet.locator('.cap-choice-list button.on').count() === 1 && /Hydrogen/i.test(await words(sheet.locator('.cap-choice-list button.on'))), await words(sheet.locator('.cap-choice-list button.on')));
    await sheet.locator('.cap-efforts [role="radio"]', { hasText: 'medium' }).first().tap();
    const apply = sheet.getByRole('button', { name: /^(Apply|Switch|Change)/ });
    if (await apply.count()) await apply.first().tap();
    check('another effort is taken by the running session', /medium/i.test(await until(async () => { const text = (await agy()).trimEnd().split('\n').slice(-4).join(' '); return /medium/i.test(text) ? text : null; }, 'agy to name it', 20000)));
    const mode = sheet.locator('.cap-permission');
    for (let press = 0; press < 4 && !/Plan/.test(await words(mode)); press += 1) {
      const before = await words(mode);
      await mode.tap();
      await until(async () => await words(mode) !== before && !/…$/.test(await words(mode)), 'the next mode', 10000, 200);
    }
    check('the permission mode goes around to Plan', /Plan/.test(await words(mode)), await words(mode));
    await shot('64-phone-capabilities');
    await sheet.getByRole('button', { name: 'Close' }).first().tap();

    // A plan.
    await send('Plan how to add a file notes.txt in this folder with the word hi in it. Two numbered steps. Write the plan for my review.');
    const plan = page.locator('.plan-review');
    // It may want to look at the folder first, which asks.
    let looked = 0;
    const allowing = (done, what, ms) => until(async () => {
      if (await done()) return true;
      const yes = page.locator('.question-dock').getByRole('button', { name: /Yes, run command/ });
      if (!await yes.count()) return false;
      const detail = page.locator('.question-dock .prompt-detail');
      const room = await detail.evaluate((node) => ({ shown: node.clientHeight, whole: node.scrollHeight }));
      check('the command it asks for is shown, not squeezed', room.shown >= Math.min(room.whole, 100), JSON.stringify(room));
      await shot(`65-phone-plan-asks-${looked += 1}`);
      await yes.first().tap();
      await until(async () => !await yes.count(), 'the answer to be taken', 15000, 200);
      return false;
    }, what, ms, 300);
    await allowing(async () => await plan.count() > 0, 'the plan card', 180000);
    await plan.scrollIntoViewIfNeeded();
    check('nothing says the message may not have arrived', !/could not confirm/.test(await words(page.locator('.composer'))), await words(page.locator('.composer-status')));
    check('a plan is a card at the end of the conversation', /notes\.txt/.test(await words(plan)) && /Approve/.test(await words(plan)), (await words(plan)).slice(0, 200));
    const shape = await plan.evaluate((node) => ({ width: Math.round(node.getBoundingClientRect().width), head: Math.round(node.querySelector('.plan-review-head').getBoundingClientRect().width), display: getComputedStyle(node).display }));
    check('it has the width of the conversation', shape.display === 'block' && shape.head > 250, JSON.stringify(shape));
    await shot('65-phone-plan');
    await plan.getByRole('button', { name: 'Approve and accept edits' }).tap();
    const file = path.join(workspace, 'notes.txt');
    await allowing(() => fs.existsSync(file), 'the plan to be carried out', 90000);
    check('approved on the phone, the file is written', /hi/i.test(fs.readFileSync(file, 'utf8')));
    await allowing(async () => /\? for shortcuts/.test(await agy()), 'the turn to end', 60000);
    check('and nothing says it is still being sent', await until(async () => !/sending:/.test(await words(page.locator('.composer'))), 'the sending line to go', 8000, 200).catch(() => false), await words(page.locator('.composer')));

    // Another conversation in the same window.
    await send('/clear');
    await until(async () => !/notes\.txt/.test(await agy()), 'agy to clear', 20000, 200);
    await send('Reply with the word fresh and nothing else.');
    await answers(/fresh/i, 'the answer in the new conversation', 90000).catch(async (error) => { await page.screenshot({ path: path.join(shots, '66-phone-cleared-failed.png') }); throw new Error(`${error.message}; the box says: ${await words(page.locator('.composer'))}`); });
    check('after /clear the phone follows the new conversation', !/pear/i.test(await said()));
    const own = await page.evaluate(() => [...document.querySelectorAll('.conv-user')].map((n) => n.innerText.trim()).join(' | '));
    check('words typed while /clear was still going arrive whole and in order', /Reply with the word fresh and nothing else\./.test(own), own);
    await shot('66-phone-cleared');

    // Its window is closed, and /fork opens it again. What is written next goes to the branch, in that window.
    const running = async () => (await client.request('list')).sessions.filter((s) => !s.exit && /agy/i.test(JSON.stringify(s.argv || '')));
    const left = await page.evaluate(() => localStorage.getItem('harbor-web-active'));
    for (const one of await running()) await client.request('terminate', { id: one.id, signal: 'SIGKILL' });
    await until(async () => !(await running()).length, 'the window to close', 15000);
    await page.evaluate(([id, cwd]) => localStorage.setItem('harbor-picked-session', JSON.stringify({ id, cwd, provider: 'gemini', title: 'Closed', paneId: null })), [left, workspace]);
    await page.reload();
    await page.locator('.app-shell[data-connection="online"]').waitFor({ timeout: 30000 });
    await send('/fork');
    await until(async () => !(await box.innerText()).trim() && await page.getByRole('button', { name: 'Send', exact: true }).count(), 'the command to go through', 90000);
    await send('Reply with the word branch and nothing else.');
    await answers(/branch/i, 'the answer in the branch', 90000).catch(async (error) => { throw new Error(`${error.message}; the box says: ${await words(page.locator('.composer'))}`); });
    const record = (id) => { try { return fs.readFileSync(path.join(accountHome, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'), 'utf8'); } catch { return ''; } };
    const branch = await page.evaluate(() => localStorage.getItem('harbor-web-active'));
    check('a message behind /fork in a closed conversation goes to the branch', branch !== left && /word branch/.test(record(branch)) && !/word branch/.test(record(left)), `${left} ${branch}`);
    check('and one window was opened for both', (await running()).length === 1, String((await running()).length));
    await shot('66b-phone-branch');

    // The plans, and a new session on the second account.
    await page.locator('.hdr-plan-chip').tap();
    const plans = page.locator('.plan-list');
    await plans.waitFor();
    const named = (await words(plans)).match(/Gemini Second|Gemini/g) || [];
    check('the Plans sheet lists both Gemini accounts', named.includes('Gemini Second') && named.includes('Gemini'), (await words(plans)).slice(0, 220));
    await shot('67-phone-plans');
    await page.getByRole('button', { name: 'Close' }).first().tap();
    const before = (await running()).length;
    const tools = await page.locator('.hdr-tools button').evaluateAll((list) => list.map((b) => b.getAttribute('aria-label')));
    check('the button for a session here names Gemini', /Gemini/.test(tools.join(' | ')), tools.join(' | '));
    await page.locator('.hdr-tools button').first().tap();
    const fresh = page.getByRole('dialog', { name: 'New session' });
    await fresh.waitFor();
    await until(async () => /Hydrogen|Neon|Carbon|Helium/.test(await fresh.innerText()), 'the models on the sheet', 15000, 200);
    await shot('68-phone-new');
    await fresh.getByRole('button', { name: /^Start/ }).last().tap();
    const started = await until(async () => { const all = await running(); return all.length > before ? all.at(-1) : null; }, 'the new session', 60000);
    check('a new session from the phone runs on that account', started.provider_home === accountHome, JSON.stringify(started.argv).slice(0, 260));
    await sessionsLeft(client, running, started);
    check('no error on the phone\'s page', errors.length === 0, errors.join(' | '));
    return id;
  } catch (error) {
    const page = browser.contexts()[0]?.pages()[0];
    await page?.screenshot({ path: path.join(shots, 'zz-phone-failure.png') }).catch(() => {});
    const held = await page?.evaluate(() => ({ drafts: Object.entries(localStorage).filter(([key]) => key.startsWith('harbor-draft:')), composer: document.querySelector('.composer')?.innerText })).catch(() => null);
    const sends = path.join(env.USERPROFILE, '.cache', 'harbor', 'send-log.jsonl');
    fs.writeFileSync(path.join(shots, 'phone-failure.json'), JSON.stringify({ held, screen: (await client.request('screen', { id: pane.id, scrollback: 0 }).catch(() => ({}))).visible, log: fs.existsSync(sends) ? fs.readFileSync(sends, 'utf8').split('\n').slice(-12) : sends }, null, 1));
    const logs = path.join(accountHome, '.gemini', 'antigravity-cli', 'brain', id);
    fs.cpSync(logs, path.join(shots, 'phone-record'), { recursive: true });
    fs.copyFileSync(path.join(accountHome, '.gemini', 'antigravity-cli', 'history.jsonl'), path.join(shots, 'phone-record', 'history.jsonl'));
    if (errors.length) console.log('page errors:', errors.join(' | '));
    throw error;
  } finally {
    await browser.close();
    server.stop();
  }
}
const sessionsLeft = async (client, running, started) => { await client.request('terminate', { id: started.id, signal: 'SIGKILL' }).catch(() => {}); };

module.exports = { drivePhone };
