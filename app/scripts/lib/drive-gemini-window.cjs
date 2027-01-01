'use strict';

// Steps of drive-gemini-live-win.js for everything a Gemini window does beside a plain message, on the real agy:
//   window   the command menu, the tool servers, what waits, take back, Stop, a side question, the mode, /clear
//   plan     a plan as a card: a remark, and the go-ahead that lets it write
//   nohook   a question in an account without Harbor's hook: a form all the same, one choice and several
const fs = require('node:fs');
const path = require('node:path');

// The smallest tool server: one tool, "ping".
const SERVER = `let buf = '';
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l) continue; const m = JSON.parse(l);
  if (m.method === 'initialize') say({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'tiny', version: '1.0.0' } } });
  else if (m.method === 'tools/list') say({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'ping', description: 'Answers pong', inputSchema: { type: 'object', properties: {} } }] } });
  else if (m.id !== undefined) say({ jsonrpc: '2.0', id: m.id, result: {} }); } });
`;
function seedServers(accountHome) {
  const script = path.join(accountHome, 'tiny-server.cjs');
  fs.writeFileSync(script, SERVER);
  const file = path.join(accountHome, '.gemini', 'config', 'mcp_config.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { tiny: { command: process.execPath, args: [script] }, broken: { command: process.execPath, args: [path.join(accountHome, 'gone.cjs')] } } }));
  return file;
}

function helpers({ page, client, editor, pane, until }) {
  const say = async (text) => { await editor.click(); await editor.pressSequentially(text, { delay: 3 }); await editor.press('Enter'); };
  const said = () => page.evaluate(() => [...document.querySelectorAll('.win2 .conv-assistant')].map((n) => n.textContent).join('\n'));
  const answers = (re, what, ms = 60000) => until(async () => { const text = await said(); return re.test(text) ? text : null; }, what, ms, 250);
  const screen = async () => (await client.request('screen', { id: pane.id, scrollback: 0 })).visible || '';
  const boxEmpty = async () => { const rows = (await screen()).split('\n').map((row) => row.trimEnd()); const at = rows.findLastIndex((row) => /^>/.test(row)); return at >= 0 && /^>\s*(?:(?:Ask|Plan|Auto|Accept-edits) mode:.*|)$/.test(rows[at]); };
  const sessionId = () => page.evaluate(() => document.querySelector('.win2 .model-chip[data-provider="gemini"]')?.closest('[data-session-id]')?.dataset.sessionId || null);
  return { say, said, answers, screen, boxEmpty, sessionId };
}

async function driveWindow(ctx) {
  const { page, editor, pane, shot, until, check, serversFile } = ctx;
  const { say, answers, said, screen, boxEmpty, sessionId } = helpers(ctx);
  await say('Reply with the word ready and nothing else.');
  await answers(/ready/i, 'the first answer');
  const id = await until(async () => { const own = await sessionId(); return /^[0-9a-f-]{36}$/i.test(own || '') ? own : null; }, 'the conversation id', 60000);
  const call = (name, more) => page.evaluate(([method, payload]) => window.harbor.session[method](payload), [name, { sessionId: id, paneId: pane.id, ...more }]);

  // The command menu, and the tool servers behind /mcp.
  await editor.click();
  await editor.pressSequentially('/', { delay: 5 });
  const menu = await until(async () => (await page.locator('.slash-ac').count()) ? page.locator('.slash-ac').first().innerText() : null, 'the command menu', 10000);
  check('a slash lists agy\'s own commands', /\/usage/.test(menu) || /\/agents/.test(menu) || /\/artifact/.test(menu), menu.replace(/\s+/g, ' ').slice(0, 160));
  await shot('30-commands');
  await editor.pressSequentially('mcp', { delay: 5 });
  await editor.press('Enter');
  const panel = page.locator('.conn-panel');
  await panel.waitFor({ timeout: 10000 });
  const row = (name) => panel.locator(`.conn-row[data-server="${name}"]`);
  const reads = (name, re, what) => until(async () => { const text = await row(name).count() ? (await row(name).innerText()).replace(/\s+/g, ' ') : ''; return re.test(text) ? text : null; }, what, 45000, 200).catch(async (error) => { throw new Error(`${error.message}; the panel says: ${(await panel.innerText().catch(() => 'it is closed')).replace(/\s+/g, ' ').slice(0, 900)}`); });
  check('/mcp opens Harbor\'s panel with what each server says in this window', /Connected/.test(await reads('tiny', /Connected/, 'the working server')) && /Failed/.test(await reads('broken', /Failed/, 'the broken one')));
  await shot('31-servers');
  await row('tiny').getByRole('button', { name: 'Disable' }).click();
  await reads('tiny', /Disabled.*Switched off/, 'the server to go off');
  check('switching one off is saved for the account', JSON.parse(fs.readFileSync(serversFile, 'utf8')).mcpServers.tiny.disabled === true);
  await row('tiny').getByRole('button', { name: 'Enable' }).click();
  check('and on again', /Connected/.test(await reads('tiny', /Connected/, 'the server to come back')));
  await shot('32-server-back');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached', timeout: 5000 });
  check('agy\'s own page is closed and its box is empty', await boxEmpty() && !/MCP Servers/.test(await screen()));

  // What waits behind a turn: shown, taken back, and sent on by Stop.
  await say('Write a story of 1,500 words about a lighthouse keeper and a storm. Use no tools.');
  await until(async () => /esc to (?:cancel|interrupt)|working|Generating/i.test(await screen()), 'the turn to run', 20000, 200);
  await say('Reply with the word apple and nothing else.');
  const waits = () => page.evaluate(() => [...document.querySelectorAll('.win2 .conv-user')].filter((n) => /apple|pear/.test(n.innerText)).map((n) => [n.innerText, n.parentElement.querySelector(`[data-anchor="${n.dataset.anchor}:queue"]`)?.textContent || ''].join(' ').replace(/\s+/g, ' ')).join(' | '));
  const shown = await until(async () => { const text = await waits(); return /Waiting: Gemini/.test(text) ? text : null; }, 'the waiting message', 15000, 200);
  check('a message sent during a turn stands in the window and says it waits', /apple/.test(shown), shown);
  await shot('33-waiting');
  await page.locator('.win2 .queue-chip').first().click();
  await shot('33b-waiting-panel');
  await page.locator('.qd-pop').getByRole('button', { name: /^Take back/ }).first().click();
  const back = await until(async () => { const text = await editor.innerText(); return /apple/.test(text) ? text : null; }, 'the words in the message box', 15000, 200);
  check('Take back puts the words in Harbor\'s own box', back.trim() === 'Reply with the word apple and nothing else.', back);
  check('and nothing of it stays in agy', await until(async () => !/apple/.test(await screen()), 'agy to be rid of it', 5000, 200));
  await editor.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await say('Reply with the word pear and nothing else.');
  await until(async () => /pear/.test(await waits()), 'the second waiting message', 15000, 200);
  await page.locator('.send.stop').first().click();
  const after = await answers(/pear/i, 'the answer to what waited', 45000);
  check('Stop ends the turn and what waited is answered', /pear/i.test(after));
  await shot('34-stopped');

  // A question on the side stays out of the conversation.
  const aside = await call('sideQuestion', { text: 'What is two plus three? Answer with the word only.' });
  check('a side question is answered', aside?.ok === true && /five|5/i.test(aside.answer || ''), JSON.stringify(aside).slice(0, 200));
  check('and leaves the conversation and the box alone', !/two plus three/.test(await said()) && await boxEmpty());

  // The permission mode of the running window.
  await page.locator('.win2 .model-chip[data-provider="gemini"]').first().click();
  await page.waitForSelector('.new-session-popover');
  const modeNow = () => page.locator('.new-session-popover .cap-sec', { hasText: 'Permission mode' }).first().innerText().then((text) => text.replace(/\s+/g, ' '));
  const from = await modeNow();
  await page.locator('.new-session-popover .cap-sec', { hasText: 'Permission mode' }).first().locator('button').first().click();
  const to = await until(async () => { const text = await modeNow(); return text !== from && /Accept edits/.test(text) ? text : null; }, 'the next mode', 10000);
  check('the window\'s settings change the permission mode of the running session', true, `${from} -> ${to}`);
  await shot('35-mode');
  await page.keyboard.press('Escape');

  // /clear starts another conversation in the same window.
  await editor.click();
  await say('/clear ');
  await until(async () => await boxEmpty(), 'the box after /clear', 10000);
  await say('Reply with the word fresh and nothing else.');
  await answers(/fresh/i, 'the answer in the new conversation', 60000);
  const now = await sessionId();
  check('after /clear the window follows the new conversation', now !== id && /^[0-9a-f-]{36}$/i.test(now || '') && !/pear/i.test(await said()), `${id.slice(0, 8)} -> ${String(now).slice(0, 8)}`);
  await shot('36-cleared');
}

async function drivePlan(ctx) {
  const { page, shot, until, check, workspace } = ctx;
  const { say } = helpers(ctx);
  await say('Plan how to add a file notes.txt in this folder with the word hi in it. Two numbered steps. Write the plan for my review.');
  const card = page.locator('.plan-review').first();
  await card.waitFor({ timeout: 90000 });
  const first = (await card.innerText()).replace(/\s+/g, ' ');
  check('the plan stands at the end of the conversation with its text', /notes\.txt/.test(first) && /Approve/.test(first), first.slice(0, 220));
  await shot('40-plan');
  await card.getByRole('button', { name: 'Add a remark' }).first().click();
  await card.locator('textarea').first().fill('Use the word hello instead of hi.');
  await shot('41-plan-remark');
  await card.getByRole('button', { name: 'Send the remark' }).click();
  await until(async () => await card.count() === 0, 'the card to go while Gemini works', 20000, 200);
  const again = await until(async () => { const text = await card.count() ? await card.innerText() : ''; return /hello/.test(text) ? text : null; }, 'the changed plan', 90000);
  check('a remark changes the plan, and the card shows the new one', /hello/.test(again) && !fs.existsSync(path.join(workspace, 'notes.txt')));
  await shot('42-plan-changed');
  await card.getByRole('button', { name: 'Approve and accept edits' }).click();
  const file = path.join(workspace, 'notes.txt');
  await until(() => fs.existsSync(file), 'the plan to be carried out', 90000);
  check('approved with "accept edits", the file is written without another question', /hello/i.test(fs.readFileSync(file, 'utf8')) && await page.locator('.permission-prompt').count() === 0, fs.readFileSync(file, 'utf8').trim());
  check('and the card is gone', await until(async () => await card.count() === 0, 'the card to go', 20000));
  await shot('43-plan-done');
}

async function driveNoHook(ctx) {
  const { page, shot, until, check } = ctx;
  const { say, answers, screen } = helpers(ctx);
  const card = page.locator('.win2 .ask').first();
  const opens = (re, what) => until(async () => { const text = await card.count() ? (await card.innerText()).replace(/\s+/g, ' ') : ''; return re.test(text) ? text : null; }, what, 90000, 250);
  await say('Use the ask_question tool once to ask me which color I want, with the options Red, Teal and Gold. Then answer with my color twice, joined by a plus sign.');
  const one = await opens(/Teal/, 'the question');
  check('without the hook the question is a form in the window', /Gemini is asking/.test(one) && /Red/.test(one) && /Gold/.test(one), one.slice(0, 200));
  await shot('50-question-form');
  await card.locator('[data-ask-row]', { hasText: 'Teal' }).first().click();
  check('and its answer reaches Gemini', /teal/i.test(await answers(/teal\s*\+\s*teal/i, 'the color twice')));
  await say('Use the ask_question tool once to ask me which fruits I want, where several can be chosen, with the options Apple, Pear and Fig. Then list exactly what I chose, separated by commas, and say END.');
  await opens(/Pear/, 'the question with several choices');
  for (const name of ['Apple', 'Fig']) await card.locator('[data-ask-row]', { hasText: name }).first().click();
  await card.locator('input.ask-input').first().fill('kiwi');
  await shot('51-question-several');
  await card.getByRole('button', { name: /^Submit/ }).click();
  const chose = await answers(/END/, 'the list of fruits');
  check('several choices and words of one\'s own arrive together', /apple/i.test(chose) && /fig/i.test(chose) && /kiwi/i.test(chose) && !/pear\s*,/i.test(chose.split(/teal\s*\+\s*teal/i).pop()), chose.slice(-120));
  check('no question is left on the screen', !/esc skip/i.test(await screen()) && await card.count() === 0);
  await shot('52-question-done');
}

module.exports = { seedServers, driveWindow, drivePlan, driveNoHook };
