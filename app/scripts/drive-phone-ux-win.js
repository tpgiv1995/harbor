#!/usr/bin/env node
'use strict';

// The phone UX sweep drive (2026-10-21: while connecting or disconnected, a huge
// pinned header took up over half the screen, and on typing the keyboard took
// up the other half).
//
// Composes harbor-server on loopback with relocated stores, synthetic sessions,
// fake launches and no daemon, serves the SHIPPED bundle (dist-web), and drives
// headless Chromium at iPhone 14 Pro Max size (430x932) with the notch and home
// bar insets an installed iOS web app gets. Every screen and connection state is
// captured to the evidence folder, and the layout is asserted where a number can
// say it: with the keyboard up the text you are typing is on screen and nothing
// covers it, and a dropped connection costs one header row, never half the
// screen.
//
// Keyboard emulation, both ways iOS can do it: RESIZE shrinks the layout and the
// visual viewport together (standalone mode on recent iOS); OVERLAY keeps the
// layout viewport full height and shrinks only window.visualViewport (Safari's
// classic behaviour). The visible area is 552px tall in both, measured off Pat's
// 2026-10-21 screenshot (keyboard plus accessory bar start at 59% of 932). A
// third, PANNED, is overlay plus the visual viewport scrolled down (offsetTop
// 338, Pat's 2026-11-09 screenshot), which is what Safari really does when the
// tapped field sits low on the screen; see typingPanned.
//
// Run from app (needs a built bundle): node scripts/drive-phone-ux-win.js [distDir] [evidenceDir] [--only=a,b]

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, webkit, expect } = require('@playwright/test');

// --engine=webkit drives Safari's engine instead of Chromium (2026-11-01: the
// phone message box became a contenteditable, whose editing rules are the
// engine's own, and the phone is Safari). Needs `npx playwright install webkit`.
const ENGINE = (process.argv.find((arg) => arg.startsWith('--engine=')) || '--engine=chromium').slice(9);
function launchBrowser(env) {
  if (ENGINE === 'webkit') return webkit.launch({ headless: true, env });
  if (ENGINE !== 'chromium') throw new Error(`unknown --engine=${ENGINE} (chromium or webkit)`);
  return chromium.launch({ headless: true, executablePath: chromium.executablePath(), env });
}
const { realTmpDir } = require('../test/support/real-tmpdir.js');
const { createNoteStore } = require('../src/main/providers/notes.js');
const { parseMenu } = require('../src/main/menu-parse.js');

const APP_ROOT = path.resolve(__dirname, '..');
const positional = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const ONLY = (process.argv.find((arg) => arg.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const DIST = path.resolve(positional[0] || path.join(APP_ROOT, 'dist-web'));
const EVIDENCE = path.resolve(positional[1] || path.join(realTmpDir(), 'harbor-drive-phone-ux'));
const PHONE = { width: 430, height: 932 };
const VISIBLE_WITH_KEYBOARD = 552;
// How far Safari scrolled the visual viewport down in Pat's 2026-11-09 screenshot.
const PANNED_OFFSET = 338;
const SAFE = { top: 47, bottom: 34 };
const ACCESS = 'CVP: Defense Access';
const LIVE_ID = '11111111-1111-4111-8111-111111111111';
const ASK_ID = '22222222-2222-4222-8222-222222222222';
// What a pane's screen asks instead of the usual, and what the page answered to it.
const screenAsks = new Map();
const answered = [];
const IDLE_ID = '33333333-3333-4333-8333-333333333333';
const TALL_ID = '55555555-5555-4555-8555-555555555555';
const FALLBACK_ID = '66666666-6666-4666-8666-666666666666';

const LONG_DRAFT = 'On that SSN one-digit-off example: these are exactly the kinds of things we absolutely have to catch before push 17 ships, so add a check that flags any dependent whose SSN differs from the employee record by one digit, and show me three real examples from the last run.';

const ALIGN = require('node:fs').readFileSync(path.join(__dirname, 'lib', 'align.js'), 'utf8').trim();
const slips = new Set();
async function shot(page, name, { clip } = {}) {
  const file = path.join(EVIDENCE, `${name}.png`);
  await page.screenshot({ path: file, ...(clip ? { clip } : {}) });
  console.log(`screenshot: ${file}`);
  // Every picture is measured too: does all that stands side by side stand on one line (lib/align.js)?
  for (const slip of await page.evaluate(`(${ALIGN})()`)) if (!slips.has(slip)) { slips.add(slip); console.log(`OFF THE LINE in ${name}: ${slip}`); process.exitCode = 1; }
  return file;
}

function minutesAgo(minutes) { return Date.now() - minutes * 60_000; }

// A real touch scroll on the chat, through Chromium's own touch input (pointer
// and touch events reach the page as from a finger). A script setting scrollTop
// is not Pat scrolling, and the chat rightly puts that back (2026-11-16,
// use-conversation-scroll.js). Positive dy scrolls toward older messages.
async function touchScroll(page, dy, { fling = false } = {}) {
  const box = await page.locator('.conv').boundingBox();
  const x = Math.round(box.x + box.width / 2);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === null ? [] : [{ x, y: Math.round(y), id: 1, radiusX: 4, radiusY: 4, force: 1 }] });
  try {
    // Finger strokes of at most 360px, inside the chat's own box.
    for (let left = dy; Math.abs(left) > 0;) {
      const stroke = Math.sign(left) * Math.min(360, Math.abs(left));
      left -= stroke;
      const fromY = stroke > 0 ? box.y + box.height * 0.25 : box.y + box.height * 0.75;
      const steps = fling ? 6 : 20;
      await touch('touchStart', fromY);
      for (let i = 1; i <= steps; i += 1) {
        await touch('touchMove', fromY + (stroke * i) / steps);
        await new Promise((resolve) => setTimeout(resolve, fling ? 8 : 16));
      }
      // A plain scroll holds still before lifting, so nothing coasts; a fling lifts at speed.
      if (!fling) await new Promise((resolve) => setTimeout(resolve, 180));
      await touch('touchEnd', null);
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
}

// Where the chat is: distance from the bottom, and the first message at its top edge.
function convPlace(page) {
  return page.locator('.conv').evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const row = [...el.querySelectorAll('.conv-body > [data-anchor]')].find((r) => r.getBoundingClientRect().bottom > top + 1);
    return {
      dist: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
      anchor: row ? row.getAttribute('data-anchor') : null,
      offset: row ? Math.round(row.getBoundingClientRect().top - top) : null,
    };
  });
}
const samePlace = (a, b) => Boolean(a && b && a.anchor && a.anchor === b.anchor && Math.abs(a.offset - b.offset) <= 4);

// A synthetic 320x200 PNG put in the server process's image store, the way the
// transcript provider stores every image since 2026-11-05: blocks carry the
// reference, the phone fetches /transcript-images/<id> when it draws it.
function solidPng(width, height, [r, g, b]) {
  const zlib = require('node:zlib');
  const crc32 = (buf) => { let crc = 0xffffffff; for (const byte of buf) { let c = (crc ^ byte) & 0xff; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}
const PHONE_IMAGE = (() => {
  const { imageStore } = require('../src/main/providers/image-store.js');
  const data = solidPng(320, 200, [235, 140, 40]).toString('base64');
  return { mediaType: 'image/png', ...imageStore.put('image/png', data) };
})();

function transcriptBlocks() {
  const ts = (minutes) => new Date(minutesAgo(minutes)).toISOString();
  // Earlier turns, so the conversation is long enough to scroll well away
  // from the latest message (the "Latest" pill needs a screenful).
  const earlier = Array.from({ length: 10 }, (_, index) => [
    { key: `eu${index}`, kind: 'user', text: `Status on run batch ${index + 1}?`, ts: ts(120 - index * 6) },
    { key: `ea${index}`, kind: 'assistant', text: `Batch ${index + 1} finished: ${8 + index} runs passed, ${index % 3} need a second look. The failures are in Merge, where two dependents share a name with the employee, and in Prep, where one file lists a child twice.`, ts: ts(119 - index * 6) },
  ]).flat();
  return [
    ...earlier,
    { key: 'img1', kind: 'user', text: 'Here is the screenshot of the failing row.', images: [PHONE_IMAGE], ts: ts(60) },
    { key: 'u1', kind: 'user', text: 'Kick off push 16 and tell me what is still open on Prep.', ts: ts(42) },
    { key: 'a1', kind: 'assistant', text: 'Starting push 16. Three things are still open on Prep:\n\n1. **Dependents written only as children.** One run showed it and it never repeated.\n2. **The wage column on Edit.** Fixed in 16h, waiting on a second run.\n3. **Column inventory.** Only matters for parity, not for the release.\n\nI will queue the runs that cover every passing result first.', ts: ts(41) },
    { key: 't1', kind: 'action', verb: 'Read', chip: 'MAP-push16-blast-radius.md', status: 'ok', ts: ts(40) },
    { key: 't2', kind: 'action', verb: 'Ran', chip: 'node scripts/queue-runs.mjs --push 16 --modes prep,edit,merge', status: 'ok', ts: ts(40) },
    { key: 't3', kind: 'action', verb: 'Edited', chip: 'state.md', pill: { text: '+12 −4', tone: 'ok' }, status: 'ok', ts: ts(39) },
    { key: 'a2', kind: 'assistant', text: 'Queued 14 runs. The first results land in about ten minutes.\n\n```\npush 16: 14 runs queued (prep 6, edit 4, merge 4)\n```', ts: ts(38) },
    { key: 'u2', kind: 'user', text: 'Good. When the map lands, check Prep first since it is the only mode still signed off.', ts: ts(12) },
    { key: 'a3', kind: 'assistant', text: 'I ruled on the push 17 risk map. Three changes come out of push 17 and wait for push 18, because each rests on a single run and could break something that passes today. Everything else stays: the fixes with repeated evidence, the Edit wage fix, and the two Merge fixes.\n\nPush 17 ships once those three changes are reverted and the extra runs are queued.', ts: ts(2) },
  ];
}

function headerFor(sessionId) {
  const now = Date.now();
  if (sessionId === LIVE_ID) {
    return { working: false, processAlive: true, contextPct: 21, model: { id: 'claude-opus-5-5', label: 'Opus 5.5' }, effort: 'medium', cacheTouchedMs: minutesAgo(2), cacheTtlMs: 3_600_000, lastWriteMs: minutesAgo(2) };
  }
  if (sessionId === ASK_ID) {
    return { working: false, blocked: true, processAlive: true, contextPct: 64, model: { id: 'claude-opus-5-5', label: 'Opus 5.5' }, effort: 'high', cacheTouchedMs: now - 30_000, cacheTtlMs: 3_600_000, lastWriteMs: now - 30_000 };
  }
  return { working: false, processAlive: false, contextTokens: 48_000, model: { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, lastWriteMs: minutesAgo(300) };
}

async function makeFixture(root) {
  const home = path.join(root, 'home');
  const userDataDir = path.join(root, 'user-data');
  const work = path.join(root, 'work');
  await Promise.all([home, userDataDir, work].map((dir) => fs.mkdir(dir, { recursive: true })));
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('HARBOR_') || key.startsWith('CLAUDE_') || key.startsWith('CODEX_')) delete process.env[key];
  }
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home,
    HARBOR_CONFIG_FILE: path.join(userDataDir, 'config.json'),
    HARBOR_NO_DAEMON_START: '1', HARBOR_NO_USAGE_FETCH: '1',
    HARBOR_NO_MODEL_DISCOVERY: '1', HARBOR_NO_TITLER: '1', HARBOR_NO_VOICE: '1',
    HARBOR_CONTEXT_DIR: path.join(root, 'context'),
    HARBOR_SESSIOND_DIR: path.join(root, 'sessiond'),
    HARBOR_SESSIOND_SOCKET: path.join(root, 'sessiond', 'isolated.sock'),
    HARBOR_ARTIFACTS_ROOTS: path.join(root, 'artifacts'),
    HARBOR_ARTIFACTS_CACHE: path.join(root, 'artifacts.json'),
    HARBOR_TASKS_FILE: path.join(userDataDir, 'tasks.json'),
    HARBOR_NOTES_FILE: path.join(userDataDir, 'notes.json'),
    HARBOR_PROJECT_ICONS_DIR: path.join(root, 'icons'),
    HARBOR_MODEL_CACHE_FILE: path.join(root, 'claude-models.json'),
    HARBOR_ASK_DIR: path.join(root, 'asks'),
    HARBOR_E2E_FAKE_LAUNCH: '1', HARBOR_TAILNET_LOGINS: 'none',
    HARBOR_WEB_DIST: DIST,
  });
  const { composeServer } = require('../src/server/compose.js');
  const capabilities = require('../src/main/providers/capabilities.js').createCapabilitiesProvider({
    accounts: { resolveSession: async (id) => ({ account: 'gordon', home: path.join(home, 'claude-gordon'), meta: { id, cwd: null } }) },
  });
  const profiles = [
    { id: 'personal', label: 'Personal', provider: 'claude', isDefault: true, email: null, configHome: path.join(home, 'claude-personal'), letter: 'P', color: '#437FFE' },
    { id: 'gordon', label: 'Gordon', provider: 'claude', isDefault: false, email: null, configHome: path.join(home, 'claude-gordon'), letter: 'G', color: '#2E8B57' },
  ];
  // The second plan is one its maker verified for security work (plan-models.js): its own list has Mythos and the badge.
  const list = path.join(home, 'claude-gordon', 'cache', 'model-catalog');
  await fs.mkdir(list, { recursive: true });
  const badge = { program_badge: { message: ACCESS } };
  const models = [{ id: 'claude-opus-5-6', ...badge }, { id: 'claude-opus-5-5', ...badge }, { id: 'claude-sonnet-5-5', ...badge }, { id: 'claude-fable-5-2' }, { id: 'claude-mythos-5-2', ...badge }];
  for (const file of ['cc.json', 'cc.badges.json']) {
    await fs.writeFile(path.join(list, `11111111-2222-4333-8444-555555555555-abc-${file}`), JSON.stringify({ catalog: { config: { models } } }));
  }
  await fs.writeFile(process.env.HARBOR_CONFIG_FILE, JSON.stringify({
    setup: { completed: true }, profiles,
    providers: { claude: { enabled: true } },
    paths: { cacheDir: root, projectsDir: path.join(home, 'projects'), projectIconsDir: path.join(root, 'icons') },
  }));
  const now = Date.now();
  await fs.writeFile(process.env.HARBOR_TASKS_FILE, JSON.stringify({
    version: 1,
    lists: [{ id: 'l1', name: 'Work', color: '#437FFE', createdAt: now, order: 0 }, { id: 'l2', name: 'Home', color: '#24B27C', createdAt: now, order: 1 }],
    tasks: [
      ['Review push 17 risk map', 'l1', false, true], ['Send the census fix to the carrier team', 'l1', false, false],
      ['Approve the Prep re-runs', 'l1', true, false], ['Renew the domain', 'l2', false, false], ['Book the dentist', 'l2', false, false],
    ].map(([title, listId, done, starred], order) => ({ id: `t${order}`, listId, parentId: null, depth: 0, title, notes: '', done, completedAt: done ? now : null, completedBy: null, starred, myDayDate: null, dueDate: null, tags: [], createdAt: now, updatedAt: now, order })),
  }));
  await fs.writeFile(process.env.HARBOR_NOTES_FILE, JSON.stringify({
    version: 1,
    groups: [{ id: 'g1', name: 'Drafts', color: null, createdAt: now, order: 0 }],
    notes: [
      { id: 'n1', groupId: 'g1', title: 'Reply to the carrier', body: 'Thanks for the file. The corrected census is attached; two dependents were listed twice.', tags: [], pinned: true, createdAt: now, updatedAt: now },
      { id: 'n2', groupId: 'g1', title: 'Push 17 notes', body: 'Hold 16k, 16h part 2 and 16j for push 18.', tags: [], pinned: false, createdAt: now, updatedAt: now - 3_600_000 },
    ],
  }));

  const sessions = [
    { id: LIVE_ID, project: 'cdt-app', cwd: path.join(work, 'cdt-app'), provider: 'claude', title: 'Orchestrating cdt-app push 16 kickoff', isLive: true, paneId: 'pane-live', workspaceId: 'ws-live', agentStatus: 'idle', home: 'gordon', model: 'claude-opus-5-5', modelLabel: 'Opus 5.5', effort: 'medium', contextPct: 21, lastActiveMs: minutesAgo(2), firstPrompt: 'Kick off push 16' },
    { id: ASK_ID, project: 'cdt-app', cwd: path.join(work, 'cdt-app'), provider: 'claude', title: 'Kill and resume queued Claude sessions', isLive: true, paneId: 'pane-ask', workspaceId: 'ws-ask', agentStatus: 'blocked', needsAnswer: true, home: 'personal', model: 'claude-opus-5-5', effort: 'high', contextPct: 64, lastActiveMs: minutesAgo(1), firstPrompt: 'Kill and resume' },
    { id: TALL_ID, project: 'census-tool', cwd: path.join(work, 'census-tool'), provider: 'claude', title: 'Pick the Prep fix to ship', isLive: true, paneId: 'pane-tall', workspaceId: 'ws-tall', agentStatus: 'blocked', needsAnswer: true, home: 'personal', model: 'claude-opus-5-5', effort: 'high', lastActiveMs: minutesAgo(1), firstPrompt: 'Prep' },
    { id: FALLBACK_ID, project: 'census-tool', cwd: path.join(work, 'census-tool'), provider: 'claude', title: 'Unknown dialog on screen', isLive: true, paneId: 'pane-fallback', workspaceId: 'ws-fallback', agentStatus: 'blocked', needsAnswer: true, home: 'personal', model: 'claude-opus-5-5', effort: 'high', lastActiveMs: minutesAgo(1), firstPrompt: 'x' },
    { id: IDLE_ID, project: 'harbor', cwd: path.join(work, 'harbor'), provider: 'claude', title: 'Phone server keeps restarting', isLive: false, home: 'personal', lastActiveMs: minutesAgo(300), firstPrompt: 'harbor mobile' },
    ...Array.from({ length: 9 }, (_, index) => ({ id: `4444444${index}-4444-4444-8444-444444444444`, project: ['harbor', 'census-tool', 'eb-smart'][index % 3], cwd: path.join(work, ['harbor', 'census-tool', 'eb-smart'][index % 3]), provider: 'claude', title: ['Sidebar typing lag', 'Fix SSN validation in Prep', 'Requests board sync', 'Release v0.2.0 notes', 'Column inventory parity', 'Guide FAQ refresh', 'Daemon stall profile', 'Merge fixes for dependents', 'What is new page'][index], isLive: false, home: index % 2 ? 'gordon' : 'personal', lastActiveMs: minutesAgo(30 + index * 70), firstPrompt: 'x' })),
  ];
  const state = { model: { projects: [] } };
  const byLabel = new Map();
  for (const s of sessions) {
    if (!byLabel.has(s.project)) byLabel.set(s.project, { label: s.project, sessions: [] });
    byLabel.get(s.project).sessions.push(s);
  }
  state.model.projects = [...byLabel.values()];

  const effortScreen = await fs.readFile(path.join(APP_ROOT, 'test/fixtures/effort-switch/claude-2.1.303-effort-xhigh-120.txt'), 'utf8');
  const askMenu = parseMenu(effortScreen);
  // A question whose explanation alone outgrows the card's cap, with ten choices.
  const tallMenu = {
    ...askMenu,
    question: 'Which Prep fix ships in push 17?',
    questionParagraphs: ['Which Prep fix ships in push 17?', ...Array.from({ length: 7 }, (_, i) => `Paragraph ${i + 1} of the explanation: the evidence for each candidate fix is a single run, so the choice decides which passing results could break and which test runs in push 17 would catch that.`)],
    options: Array.from({ length: 10 }, (_, i) => ({ index: i + 1, label: `Choice ${i + 1}`, description: '', recommended: false, selected: i === 0, isText: false })),
    selectedIndex: 0,
  };
  const fallbackMenu = { fallback: true, screen: ['  Some dialog Harbor has not seen before', '  > 1. Keep going', '    2. Stop here'], options: [] };
  const sends = [];
  const transcriptEmitter = new EventEmitter();
  const sendEmitter = new EventEmitter();
  const composed = await composeServer({
    userDataDir, configFile: process.env.HARBOR_CONFIG_FILE, env: process.env,
    skipDaemonStart: true, selfOriginHosts: [],
    sidebar: {
      emitter: new EventEmitter(), async start() {}, close() {},
      getState: () => state,
      getSessionMeta: async (id) => sessions.find((s) => s.id === id) || null,
      getSessionPreview: async () => null, focusLivePane: async () => ({ ok: true }),
      isDelegated: () => false, isDelegatedPane: () => false,
    },
    icons: { async list() { return { icons: {} }; }, watch() {} },
    transcript: {
      emitter: transcriptEmitter,
      async open(sessionId) {
        setTimeout(() => transcriptEmitter.emit('update', { sessionId, replace: transcriptBlocks(), header: headerFor(sessionId) }), 20);
        return { ok: true };
      },
      close() {}, closeAll() {},
    },
    terminalBridge: { emitter: new EventEmitter(), async start() {}, close() {}, async sendInput() { return { ok: true }; } },
    sessionSend: {
      emitter: sendEmitter, getQueueState: () => ({ count: 0, items: [] }), cancelQueued: () => ({ ok: true }),
      async getMenu({ pane } = {}) { return screenAsks.get(pane?.paneId) || { 'pane-ask': askMenu, 'pane-tall': tallMenu, 'pane-fallback': fallbackMenu }[pane?.paneId] || null; },
      async answerMenu({ pane, action } = {}) { if (screenAsks.delete(pane?.paneId)) answered.push(action); return { ok: true }; },
      async getWorkMeter() { return null; },
      async readPermissionMode() { return { mode: 'default' }; },
      // Slow on purpose, so a draft can be typed while a send is in flight.
      async send(payload) { sends.push(payload); await new Promise((resolve) => setTimeout(resolve, 1200)); return { ok: true }; },
    },
    // The real provider on the fixture's own plan: until 2026-12-29 a made-up answer here left the sheet without its models.
    capabilities: { async get(id) { return { ...await capabilities.get(id), commands: [{ name: '/compact', description: 'Compact the conversation' }, { name: '/effort', description: 'Set reasoning effort' }], plugins: [], commandsByUse: true,
      sharedCommands: [{ name: '/handoff', source: 'user', description: 'Write down where the work stands' }, { name: '/pickup', source: 'user', description: 'Go on from the last handoff' }, { name: '/researchbp', source: 'user', description: 'Look online for how the best people do it' }] }; } },
    usage: { async getUsage(id) { return { ok: true, fiveHour: { pct: id === 'gordon' ? 58 : 12 }, weekly: { pct: id === 'gordon' ? 19 : 66 } }; } },
    accounts: { readEmails: async () => ({}) },
  });
  const address = await composed.listen({ host: '127.0.0.1', port: 0 });
  return { composed, sends, sendEmitter, transcriptEmitter, baseUrl: `http://127.0.0.1:${address.port}` };
}

// The insets an installed iOS web app gets on a notched phone. Chromium reports
// env(safe-area-inset-*) as 0, so the tokens are overridden after load.
async function applyInsets(page) {
  await page.addStyleTag({ content: `:root { --safe-top: ${SAFE.top}px !important; --safe-bottom: ${SAFE.bottom}px !important; }` });
}

// One switchable link: while `online` the phone's socket passes through to the
// real server; otherwise every attempt is refused, and drop() closes the live one.
async function routeLink(page) {
  const link = { online: true, current: null };
  await page.routeWebSocket(/\/ws/, (ws) => {
    if (!link.online) { ws.close({ code: 1006, reason: '' }); return; }
    link.current = ws;
    ws.connectToServer();
  });
  link.drop = async () => { link.online = false; await link.current?.close({ code: 1006, reason: '' }).catch(() => {}); };
  link.restore = () => { link.online = true; };
  return link;
}

async function geometry(page) {
  return page.evaluate(() => {
    const box = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const visible = getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' && r.height > 0;
      return visible ? { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) } : null;
    };
    return {
      visibleHeight: Math.round(window.visualViewport?.height || window.innerHeight),
      header: box('.app-header'),
      nav: box('.bottom-nav'),
      composer: box('.composer'),
      textarea: box('.composer-field .composer-input'),
      conversation: box('.conv-scroll') || box('.conversation') || box('.conv-pane'),
      offlinePanel: box('.offline-panel'),
    };
  });
}

// The proof Pat's screenshot failed: with the keyboard up, the box you are
// typing in sits inside the visible area and nothing is drawn over it.
async function assertTypingVisible(page, label) {
  const g = await geometry(page);
  console.log(`${label} geometry: ${JSON.stringify(g)}`);
  assert.ok(g.textarea, `${label}: the text box is on screen`);
  assert.ok(g.textarea.bottom <= g.visibleHeight + 1, `${label}: text box bottom ${g.textarea.bottom} is above the keyboard (${g.visibleHeight})`);
  assert.ok(g.textarea.height >= 40, `${label}: text box shows at least a line (${g.textarea.height}px)`);
  const covered = await page.evaluate(() => {
    const t = document.querySelector('.composer-field .composer-input').getBoundingClientRect();
    const points = [[t.left + 12, t.top + 8], [t.left + t.width / 2, t.top + t.height / 2], [t.right - 12, t.bottom - 8]];
    return points.map(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return hit && (hit.closest('.composer-field') ? null : (hit.className || hit.tagName));
    }).filter(Boolean);
  });
  assert.deepEqual(covered, [], `${label}: nothing is drawn over the text box`);
  return g;
}

// Safari's visual viewport over a full-height layout, scrolled down by `offsetTop`.
async function panKeyboard(page, offsetTop) {
  await page.evaluate(({ visible, top }) => {
    const vv = window.visualViewport;
    Object.defineProperty(vv, 'height', { configurable: true, get: () => visible });
    Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => top });
    vv.dispatchEvent(new Event('resize'));
    vv.dispatchEvent(new Event('scroll'));
  }, { visible: VISIBLE_WITH_KEYBOARD, top: offsetTop });
  await page.waitForTimeout(300);
}

// Each selector must sit inside the visible band [offsetTop, offsetTop + visible]
// and actually be hit at three points down its visible part. Hit-testing honours
// clipping; a bounding box does not.
async function assertPannedVisible(page, label, selectors) {
  const report = await page.evaluate(({ selectors: list, top, visible }) => list.map((selector) => {
    const el = document.querySelector(selector);
    if (!el) return { selector, missing: true };
    const r = el.getBoundingClientRect();
    const from = Math.max(r.top, top) + 6;
    const to = Math.min(r.bottom, top + visible) - 6;
    const xs = r.left + Math.min(24, r.width / 2);
    const misses = [from, (from + to) / 2, to].filter((y) => {
      const hit = document.elementFromPoint(xs, y);
      return !(hit && hit.closest(selector));
    }).map((y) => {
      const hit = document.elementFromPoint(xs, y);
      return `${Math.round(y)}:${hit ? (hit.id ? `#${hit.id}` : hit.className || hit.tagName) : 'nothing'}`;
    });
    return { selector, top: Math.round(r.top), bottom: Math.round(r.bottom), misses };
  }), { selectors, top: PANNED_OFFSET, visible: VISIBLE_WITH_KEYBOARD });
  console.log(`${label} geometry: ${JSON.stringify(report)}`);
  for (const entry of report) {
    assert.ok(!entry.missing, `${label}: ${entry.selector} is on the page`);
    assert.ok(entry.top >= PANNED_OFFSET - 1 && entry.bottom <= PANNED_OFFSET + VISIBLE_WITH_KEYBOARD + 1, `${label}: ${entry.selector} ${entry.top}..${entry.bottom} sits inside the visible band ${PANNED_OFFSET}..${PANNED_OFFSET + VISIBLE_WITH_KEYBOARD}`);
    assert.deepEqual(entry.misses, [], `${label}: ${entry.selector} is drawn, not clipped or covered`);
  }
}

// THE iOS HALF NO DESKTOP ENGINE SHOWS (2026-11-10). Hit-testing above proves the
// layout; it cannot prove what iOS paints. iOS Safari composites every
// position:fixed layer (each glass pane's painted copy) and cuts composited
// layers to the box of any ancestor that is a STACKING CONTEXT and clips, whatever
// their containing block. html, body and #root are --app-h tall and clip, so a
// panned screen below them vanishes on the phone while Chromium and WebKit on
// this machine draw it: `isolation: isolate` on #root passed every check here and
// still cut Pat's chat off. So every ancestor of a screen root must be a plain
// box: no stacking context, no containing block.
async function assertPlainAncestors(page, label, selector) {
  const offenders = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return [`${sel} missing`];
    const bad = [];
    for (let node = el.parentElement; node; node = node.parentElement) {
      const cs = getComputedStyle(node);
      const name = node.id ? `#${node.id}` : node.tagName.toLowerCase();
      const checks = {
        position: cs.position !== 'static',
        zIndex: cs.zIndex !== 'auto',
        isolation: cs.isolation !== 'auto',
        opacity: cs.opacity !== '1',
        transform: cs.transform !== 'none' || (cs.translate && cs.translate !== 'none') || (cs.scale && cs.scale !== 'none') || (cs.rotate && cs.rotate !== 'none'),
        filter: cs.filter !== 'none' || (cs.backdropFilter && cs.backdropFilter !== 'none') || (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== 'none'),
        clipPath: cs.clipPath !== 'none',
        mask: (cs.maskImage && cs.maskImage !== 'none') || (cs.webkitMaskImage && cs.webkitMaskImage !== 'none'),
        contain: cs.contain && cs.contain !== 'none',
        willChange: cs.willChange !== 'auto',
        blend: cs.mixBlendMode !== 'normal',
        perspective: cs.perspective !== 'none',
      };
      for (const [prop, hit] of Object.entries(checks)) if (hit) bad.push(`${name} ${prop}`);
    }
    return bad;
  }, selector);
  console.log(`${label} ancestors of ${selector}: ${offenders.length ? offenders.join(', ') : 'all plain'}`);
  assert.deepEqual(offenders, [], `${label}: every ancestor of ${selector} is a plain box (iOS cuts composited layers to a clipping stacking context)`);
}

async function openChat(page, title) {
  await page.getByRole('button', { name: 'Switch session' }).click();
  await page.locator('.session-row', { hasText: title }).first().click();
  await expect(page.locator('.app-header')).toContainText(title);
  await page.waitForTimeout(400);
}

const STATES = {
  async images(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    const img = page.locator('.conv-img').first();
    // Scroll up to it by touch, as a person would (the image is lazy-loaded).
    for (let i = 0; i < 12 && !(await img.isVisible().catch(() => false) && await img.evaluate((el) => { const r = el.getBoundingClientRect(); const pane = el.closest('.conv').getBoundingClientRect(); return r.top >= pane.top && r.bottom <= pane.bottom; })); i += 1) {
      await touchScroll(page, 300);
    }
    await expect.poll(() => img.evaluate((el) => el.complete && el.naturalWidth), { timeout: 10000 }).toBe(320);
    const src = await img.getAttribute('src');
    assert.ok(src.startsWith('/transcript-images/'), `the phone image loads from the image route (${src})`);
    assert.equal(await page.locator('.conv-img[src^="data:"]').count(), 0, 'no image bytes ride in the page');
    await shot(page, '20-image-in-chat');
    await page.locator('.conv-img-btn').first().click();
    await expect.poll(() => page.locator('.conv-lightbox-img').evaluate((el) => el.complete && el.naturalWidth), { timeout: 10000 }).toBe(320);
    await shot(page, '21-image-full-size');
  },
  async chat(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await expect(page.locator('.conv-pane')).toContainText('Push 17 ships once');
    const g = await geometry(page);
    console.log(`chat geometry: ${JSON.stringify(g)}`);
    await shot(page, '01-chat');
  },
  // Who wrote what (2026-12-28): the person's messages blue on the right, the agent's in a faint bubble on the left, another
  // session's as a named line. A message's time stands on its last line and never on the words, whatever that line is.
  async bubbles(page, { fx }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    const ts = new Date(minutesAgo(9)).toISOString();
    const show = async (blocks) => { fx.transcriptEmitter.emit('update', { sessionId: LIVE_ID, replace: blocks.map((block, i) => ({ key: `b${i}`, ts, ...block })), header: headerFor(LIVE_ID) }); await page.waitForTimeout(500); };
    const line = 'one line after another until the time has no more room beside it and has to go below';
    const ends = [];
    for (let n = 4; n <= line.length; n += 4) for (const kind of ['assistant', 'user']) ends.push({ kind, text: line.slice(0, n).trim() }, { kind, text: `Two things:\n\n- short\n- ${line.slice(0, n).trim()}` });
    const kinds = [
      { kind: 'user', text: 'What would you answer?' },
      { kind: 'action', verb: 'Read', chip: 'notes.md', status: 'ok' },
      { kind: 'assistant', text: 'I would send this:\n\n```message\nThanks for the file. Two things before it goes in:\n\n- the wage column is empty for four people\n- one dependent is listed twice\n```\n\n- **If they push back,** ask for the file from last month.' },
      { kind: 'user', peer: true, peerFrom: 'reviewer', text: 'Round 3 review: the numbers hold on every path, and the empty wage column is the only thing left to ask about.' },
      { kind: 'user', text: 'and what do i run?\n\n```\nnpm test\n```' },
      { kind: 'assistant', text: 'Run:\n\n```bash\nnpm test\n```' },
      { kind: 'assistant', text: '| Plan | Left |\n| --- | --- |\n| Personal | 44% |\n| Team | 12% |' },
      { kind: 'assistant', text: '', images: [PHONE_IMAGE] },
      { kind: 'user', text: 'see [the page](https://example.com/a), ok' },
      { kind: 'assistant', text: 'Done.' },
      { kind: 'user', text: 'go', turnMeta: { outputTokens: 123000, durationMs: 2385000 } },
      { kind: 'action', verb: 'Edit', chip: 'a.js', status: 'ok', changes: [1, 2, 3].map((n) => ({ path: `C:/x/a${n}.js`, added: 1, removed: 0 })) },
      { kind: 'assistant', text: 'All of it is done, and it is live.' },
    ];
    const measure = () => page.evaluate(() => {
      const out = [], conv = document.querySelector('.conv'), body = conv.querySelector('.conv-body'), rects = [];
      const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); let n;
      while ((n = walk.nextNode())) { if (!n.data.trim() || n.parentElement.closest('.conv-time, .turn-clock')) continue; const range = document.createRange(); range.selectNodeContents(n); for (const q of range.getClientRects()) if (q.width) rects.push([q, n.data.trim().slice(-30)]); }
      const times = [...body.querySelectorAll('.conv-time')];
      for (const t of times) { const r = t.getBoundingClientRect(); for (const [q, said] of rects) if (q.left < r.right - 0.5 && q.right > r.left + 0.5 && q.top < r.bottom - 3 && q.bottom > r.top + 3) out.push(`the time on the words ${said}`); }
      // Under the message: at the words' left edge for the agent, at one distance from the bubble's right edge for the person.
      for (const t of times) {
        const r = t.getBoundingClientRect(), reply = t.closest('.conv-assistant'), over = reply || t.closest('.conv-time-row').previousElementSibling, m = over.getBoundingClientRect();
        const off = reply ? r.left - m.left - parseFloat(getComputedStyle(over).paddingLeft) : m.right - r.right - 17;
        const words = reply ? t.previousElementSibling.getBoundingClientRect().bottom : m.bottom;
        if (Math.abs(off) > 0.6 || r.top < words - 0.5 || r.top > words + 9) out.push(`a time is ${off.toFixed(1)} px off its edge and ${(r.top - words).toFixed(1)} px below ${over.innerText.trim().slice(-30)}`);
      }
      if (conv.scrollWidth > conv.clientWidth + 1) out.push('the conversation slides sideways');
      for (const m of body.querySelectorAll('.conv-assistant, .conv-user')) { const r = m.getBoundingClientRect(), c = conv.getBoundingClientRect(); if (r.left < c.left || r.right > c.right) out.push('a message leaves the screen'); }
      return { times: times.length, out };
    });
    for (const width of [PHONE.width, 390, 320]) {
      await page.setViewportSize({ width, height: PHONE.height });
      await show(ends);
      const found = await measure();
      console.log(`bubbles at ${width}: ${found.times} times, ${found.out.length} faults ${found.out[0] || ''}`);
      assert.ok(found.times >= 80, `times to measure at ${width}: ${found.times}`);
      assert.deepEqual(found.out, [], `messages at ${width}`);
      await show(kinds);
      assert.deepEqual((await measure()).out, [], `every kind of message at ${width}`);
      await shot(page, `40-bubbles-${width}`);
    }
    await page.setViewportSize(PHONE);
    assert.equal(await page.locator('.conv-user', { hasText: 'Round 3 review' }).count(), 0, "another session's message is not the person's");
    // By touch, as a person would: the chat goes back to its latest message after any other scroll.
    await touchScroll(page, 420);
    await page.waitForTimeout(700);
    await shot(page, '41-bubbles-top');
    await page.locator('.conv-peer-head').tap();
    await expect(page.locator('.conv-peer-body')).toContainText('the only thing left');
    await shot(page, '42-another-session-open');
  },
  // The + menu (2027-01-01): what goes into a message, in words, over the conversation. Nothing that is being typed moves for it.
  async plusMenu(page, { fx }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    const box = page.locator('.composer-field .composer-input'), plus = page.getByRole('button', { name: 'Add to message' }), menu = page.locator('.composer-menu');
    const places = () => page.evaluate(() => ['.composer-card', '.composer-input', '.composer-send', '.composer-plus'].map((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [sel, r.x, r.y, r.width, r.height].join(' '); }));
    for (const [width, height] of [[PHONE.width, PHONE.height], [390, VISIBLE_WITH_KEYBOARD], [320, 568]]) {
      await page.setViewportSize({ width, height });
      await box.click();
      await box.fill('Look at the wage column');
      await page.waitForTimeout(350);
      const before = await places();
      await plus.click();
      await expect(menu).toBeVisible();
      assert.deepEqual(await places(), before, `nothing in the message box moves at ${width}`);
      assert.equal(await page.evaluate(() => document.activeElement.className.includes('composer-input')), true, 'the keyboard stays');
      assert.deepEqual((await menu.locator('button').allInnerTexts()).map((words) => words.trim()), ['Add photos', 'Comment on a page', 'Formatting', 'Record voice to draft', 'Start live voice']);
      const seen = await menu.evaluate((el) => { const m = el.getBoundingClientRect(), top = document.querySelector('.composer-card').getBoundingClientRect().top;
        return { inside: m.left >= 0 && m.right <= innerWidth && m.top >= 0 && m.bottom <= top, slack: el.scrollHeight - el.clientHeight, low: Math.min(...[...el.children].map((b) => b.getBoundingClientRect().height)),
          cut: [...el.querySelectorAll('span')].filter((s) => s.scrollWidth > s.clientWidth + 1).length }; });
      assert.ok(seen.inside && seen.cut === 0 && seen.low >= 44, `the menu at ${width}x${height}: ${JSON.stringify(seen)}`);
      if (width !== 320) assert.equal(seen.slack, 0, `every line is in sight at ${width}x${height}`);
      await shot(page, `45-plus-${width}x${height}`);
      await page.mouse.click(width - 4, 4);
      await expect(menu).toHaveCount(0);
      await expect(box).toHaveText('Look at the wage column');
    }
    await page.setViewportSize(PHONE);
    await plus.click();
    await menu.locator('[data-act=comment]').click();
    await expect(menu).toHaveCount(0);
    await page.waitForTimeout(500);
    await shot(page, '46-plus-comment');
    await page.keyboard.press('Escape');
    await page.reload();
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), plus.click().then(() => menu.locator('[data-act=photos]').click())]);
    await chooser.setFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
    await expect(page.locator('.attach-chip')).toHaveCount(1, { timeout: 8000 });
    await shot(page, '47-plus-photo');
  },
  // "Losing wifi" and "I'm back" from Commands: one message to the ticked sessions, each with this phone's mark, never to one that waits.
  async sayAll(page, { fx }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await page.locator('.commands-trigger').click();
    await expect(page.locator('.commands-acts button')).toHaveText(['Losing wifi', "I'm back"]);
    await shot(page, '48-commands');
    for (const width of [320, PHONE.width]) {
      await page.setViewportSize({ width, height: PHONE.height });
      if (!await page.locator('.commands-acts').count()) await page.locator('.commands-trigger').click();
      await page.locator('.commands-acts button', { hasText: 'Losing wifi' }).click();
      await expect(page.locator('.say-all')).toBeVisible();
      const wide = await page.locator('.say-all').evaluate((el) => [...el.querySelectorAll('*')].filter((n) => { const r = n.getBoundingClientRect(); return r.width && (r.right > innerWidth + 0.5 || r.left < -0.5); }).map((n) => n.className));
      assert.deepEqual(wide, [], `the sheet stays on the screen at ${width}`);
      await shot(page, `49-losing-wifi-${width}`);
      if (width === 320) { await page.locator('.say-all-x').click(); await expect(page.locator('.say-all')).toHaveCount(0); }
    }
    const before = fx.sends.length;
    const ticked = await page.locator('.say-all-row input:checked').count();
    if (!ticked) await page.locator('.say-all-row', { hasText: 'Orchestrating cdt-app push 16 kickoff' }).click();
    const waits = page.locator('.say-all-row', { hasText: 'Kill and resume queued Claude sessions' });
    if (!await waits.locator('input').isChecked()) await waits.click();
    const many = await page.locator('.say-all-row input:checked').count();
    await page.locator('.say-all-go').click();
    await expect(waits).toContainText('A question is open in its window');
    await expect(page.locator('.say-all-note.sent')).toHaveCount(many - (await page.locator('.say-all-note.skipped').count()), { timeout: 20000 });
    const went = fx.sends.slice(before);
    assert.ok(went.length >= 1 && went.every((one) => one.liveOnly && one.pane?.paneId && /^I'm about to lose wifi/.test(one.text)), JSON.stringify(went.map((one) => [one.sessionId, one.liveOnly, one.text.slice(0, 20)])));
    assert.equal(new Set(went.map((one) => one.sessionId)).size, went.length, 'nobody gets it twice');
    await shot(page, '50-losing-wifi-sent');
  },
  // The header says what the session does once: one light with its word, and the title's own light only while typing.
  async header(page) {
    for (const [title, name] of [['Orchestrating cdt-app push 16 kickoff', 'chat'], ['Kill and resume queued Claude sessions', 'waiting']]) {
      await openChat(page, title);
      for (const width of [PHONE.width, 390, 320]) {
        await page.setViewportSize({ width, height: PHONE.height });
        await page.waitForTimeout(250);
        const lights = await page.evaluate(() => [...document.querySelectorAll('.app-header .hdr-dot, .app-header .hdr-state')].filter((n) => n.getBoundingClientRect().width > 0).length);
        assert.equal(lights, 1, `one light in the header of ${name} at ${width}`);
        await shot(page, `51-header-${name}-${width}`, { clip: { x: 0, y: 0, width, height: 150 } });
      }
      await page.setViewportSize(PHONE);
    }
  },
  async typingResize(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await page.locator('.composer-field .composer-input').click();
    await page.locator('.composer-field .composer-input').fill(LONG_DRAFT);
    await page.setViewportSize({ width: PHONE.width, height: VISIBLE_WITH_KEYBOARD });
    await page.waitForTimeout(300);
    await assertTypingVisible(page, 'keyboard (resize)');
    await shot(page, '02-typing-keyboard-resize');
    await page.setViewportSize(PHONE);
  },
  async typingOverlay(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await page.locator('.composer-field .composer-input').click();
    await page.locator('.composer-field .composer-input').fill(LONG_DRAFT);
    // Shrink only the visual viewport, as Safari does over a full-height layout.
    await page.evaluate((visible) => {
      const vv = window.visualViewport;
      Object.defineProperty(vv, 'height', { configurable: true, get: () => visible });
      vv.dispatchEvent(new Event('resize'));
    }, VISIBLE_WITH_KEYBOARD);
    await page.waitForTimeout(300);
    await assertTypingVisible(page, 'keyboard (overlay)');
    await shot(page, '03-typing-keyboard-overlay', { clip: { x: 0, y: 0, width: PHONE.width, height: VISIBLE_WITH_KEYBOARD } });
  },
  // THE PANNED KEYBOARD (Pat's phone, 2026-11-09 and 2026-11-10). Safari does not
  // only shrink the visual viewport: it also SCROLLS it down the full-height
  // layout so the field you tapped sits above the keyboard. 338 is inferred from
  // Pat's screenshot (552 visible, 214 of it drawn), not measured on the phone.
  // The shell follows it (top: --app-offset-top), below html/body/#root, which
  // are --app-h tall and clip. The reskin made #root positioned (cut by the
  // rules, which the hit-test below catches); the first fix made it
  // `isolation: isolate` (cut by iOS compositing only, which only the ancestor
  // check catches). Neither keyboard mode above pans, which is how it shipped.
  async typingPanned(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await page.locator('.composer-field .composer-input').click();
    await page.locator('.composer-field .composer-input').fill(LONG_DRAFT);
    await panKeyboard(page, PANNED_OFFSET);
    await assertPannedVisible(page, 'keyboard (panned)', ['.composer-field', '.conv-pane']);
    await assertPlainAncestors(page, 'keyboard (panned)', '.app-shell');
    await shot(page, '03b-typing-keyboard-panned', { clip: { x: 0, y: PANNED_OFFSET, width: PHONE.width, height: VISIBLE_WITH_KEYBOARD } });
  },
  async noteEditorPanned(page) {
    await page.getByRole('button', { name: 'Notes' }).click();
    await page.locator('.notes-mobile').getByText('Reply to the carrier').first().click();
    await page.waitForTimeout(400);
    await page.locator('.ne-body').click();
    await panKeyboard(page, PANNED_OFFSET);
    await assertPannedVisible(page, 'note editor (panned)', ['.ne-body', '.ne-tags']);
    await assertPlainAncestors(page, 'note editor (panned)', '.ne-screen');
    await shot(page, '19b-note-editing-keyboard-panned', { clip: { x: 0, y: PANNED_OFFSET, width: PHONE.width, height: VISIBLE_WITH_KEYBOARD } });
  },
  async reconnecting(page, { link }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    const before = await geometry(page);
    await link.drop();
    await page.locator('.app-shell[data-connection="offline"]').waitFor({ timeout: 5000 });
    await page.waitForTimeout(300);
    const after = await geometry(page);
    console.log(`reconnecting geometry: ${JSON.stringify(after)}`);
    assert.ok(after.header.height <= before.header.height + 1, `a drop costs no header height (${before.header.height} -> ${after.header.height})`);
    await shot(page, '04-reconnecting');
  },
  async offline(page, { link }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await link.drop();
    await page.locator('.app-shell[data-connection="offline"]').waitFor({ timeout: 5000 });
    await page.waitForTimeout(6500);
    const g = await geometry(page);
    console.log(`offline geometry: ${JSON.stringify(g)}`);
    assert.equal(g.offlinePanel, null, 'no error card over a conversation the phone already has');
    // Two blocks, session and facts strip. 96 until 2026-10-31, when the project line grew
    // to hold the new-session and copy-id buttons (44px targets on a 36px line) and the
    // title moved to its own row below it: one-line title 105px, two lines 124px.
    assert.ok(g.header.height <= 112, `offline, the header stays two blocks (${g.header.height}px)`);
    await shot(page, '05-offline');
    await page.locator('.composer-field .composer-input').click();
    await page.locator('.composer-field .composer-input').fill(LONG_DRAFT);
    await page.setViewportSize({ width: PHONE.width, height: VISIBLE_WITH_KEYBOARD });
    await page.waitForTimeout(300);
    await shot(page, '06-offline-typing');
    await assertTypingVisible(page, 'offline keyboard (resize)');
    await page.setViewportSize(PHONE);
    link.restore();
    await page.locator('.app-shell[data-connection="online"]').waitFor({ timeout: 15000 });
    await shot(page, '07-reconnected');
  },
  async ask(page) {
    await openChat(page, 'Kill and resume queued Claude sessions');
    await page.waitForTimeout(1500);
    await expect(page.locator('.ask-card')).toBeVisible();
    await shot(page, '08-ask-card');
  },
  // A session that waits is gold wherever the phone says so (2026-12-28): in the list, in the header and on the card,
  // whichever of the kinds it is: the question or the permission that comes through the hook, or the prompt read off
  // the screen. Every answer can be reached inside the card.
  async waiting(page) {
    const proto = require('../src/shared/ask-protocol.cjs');
    const dir = process.env.HARBOR_ASK_DIR, gold = 'rgb(255, 201, 60)';
    const color = (selector, what) => page.locator(selector).first().evaluate((el, name) => getComputedStyle(el)[name], what);
    const put = (id, kind, extra) => {
      const files = proto.filesFor(dir, id, kind);
      proto.writeJsonAtomic(proto.heartbeatPath(dir), { pid: process.pid, at: Date.now(), lanes: proto.LANES });
      proto.writeJsonAtomic(files.claim, { pid: process.pid, at: Date.now() });
      proto.writeJsonAtomic(files.request, { v: 1, id, ...(kind === 'ask' ? {} : { kind }), at: Date.now(), hookPid: process.pid, sessionId: ASK_ID, transcriptPath: null, cwd: 'C:/work', toolUseId: id, toolInput: {}, ...extra });
      return () => Promise.all(Object.values(files).map((file) => fs.rm(file, { force: true })));
    };
    await page.getByRole('button', { name: 'Switch session' }).click();
    await expect(page.locator('.session-browser')).toBeVisible();
    await page.waitForTimeout(300);
    for (const [selector, what] of [['.answer-section-label', 'color'], ['.answer-section-count', 'backgroundColor'], ['.session-dot.blocked', 'backgroundColor'], ['.session-badge.answer', 'color']]) assert.equal(await color(`.session-browser ${selector}`, what), gold, selector);
    await shot(page, '21-waiting-list');
    await page.locator('.session-browser').getByText('Kill and resume queued Claude sessions').first().click();
    await expect(page.locator('.ask-card')).toBeVisible({ timeout: 5000 });
    assert.equal(await color('.ask-card', 'borderTopColor'), gold, 'the card read off the screen');
    assert.equal(await color('.hdr-status-blocked', 'color'), gold, 'the header');
    await shot(page, '21-waiting-screen');
    const options = [{ label: 'Yes, both (Recommended)', description: 'The demos record by themselves, and the text is there the next morning.' }, { label: 'Recording only', description: 'Nothing else is kept.' }, { label: 'Neither', description: 'Somebody presses Record.' }];
    const kinds = [
      ['question', 'ask', '.phone-hook-prompt .askf', '.askf-opt', { toolInput: { questions: [{ question: 'Should the demos record by themselves?', header: 'Demos', multiSelect: false, options }] } }],
      // Gemini sends no heading and plain options (ask-protocol.cjs, fromGemini): the same card, and it says who asks.
      ['gemini-question', 'ask', '.phone-hook-prompt .askf', '.askf-opt', { provider: 'gemini', toolInput: proto.fromGemini({ hookEventName: 'PreToolUse', conversationId: ASK_ID, toolCall: { id: 'c1', name: 'ask_question', args: { questions: [{ question: 'Which color do you want for the header?', options: ['Red', 'Teal', 'Gold'], is_multi_select: false }] } } }).tool_input }],
      ['permission', 'permission', '.phone-hook-prompt .prompt-form', '.prompt-option', { prompt: { toolName: 'Edit', displayTool: 'Edit file', persistent: { label: 'Yes, and allow edits this session' }, toolInput: { file_path: 'src/list.js', old_string: 'send(next);', new_string: 'send(delta);' } } }],
    ];
    for (const [name, kind, card, answers, extra] of kinds) {
      const done = put(`phone-${name}`, kind, extra);
      try {
        await expect(page.locator(card)).toBeVisible({ timeout: 10000 });
        await page.waitForTimeout(300);
        await shot(page, `21-waiting-${name}`);
        assert.equal(await color(card, 'borderTopColor'), gold, `the ${name} card`);
        if (kind === 'ask') assert.match(await page.locator(card).innerText(), name.startsWith('gemini') ? /Gemini asked 1 question/i : /Claude asked 1 question/i);
        const box = await page.locator(card).boundingBox(), found = page.locator(`${card} ${answers}`);
        assert.equal(await found.count(), 3, `the ${name} has its three answers`);
        for (let i = 0; i < 3; i += 1) {
          await found.nth(i).scrollIntoViewIfNeeded();
          const at = await found.nth(i).boundingBox();
          assert.ok(at.x >= box.x && at.x + at.width <= box.x + box.width + 0.5 && at.y + at.height <= box.y + box.height + 0.5, `${name}: answer ${i + 1} is inside the card`);
        }
      } finally { await done(); }
      await expect(page.locator(card)).toBeHidden({ timeout: 10000 });
    }
  },
  // Gemini's own permission requests, read off its screen (main/gemini-screen.js): the change with its colours, every choice
  // inside the card, words for "do this instead", and an answer that names the request.
  async geminiRequests(page) {
    const { parseGeminiMenu } = require('../src/main/gemini-screen.js');
    const read = async (name) => parseGeminiMenu(await fs.readFile(path.join(APP_ROOT, `test/fixtures/gemini-permission/agy-1.6.4-${name}-120.txt`), 'utf8'));
    await openChat(page, 'Kill and resume queued Claude sessions');
    const card = page.locator('.phone-hook-prompt .prompt-form');
    for (const [name, choices, words] of [['run-command', 4, /Bash needs permission/], ['edit-file', 2, /Edit needs permission/], ['connected-tool', 6, /toy\/paint_boat/], ['child-command-long', 2, /painter agent asks/]]) {
      const menu = await read(name);
      screenAsks.set('pane-ask', menu);
      await expect(card).toContainText(words, { timeout: 10000 });
      await page.waitForTimeout(300);
      await shot(page, `22-gemini-${name}`);
      const box = await card.boundingBox(), found = card.locator('.prompt-option');
      assert.equal(await found.count(), choices, name);
      for (let i = 0; i < choices; i += 1) {
        await found.nth(i).scrollIntoViewIfNeeded();
        const at = await found.nth(i).boundingBox();
        assert.ok(at.x >= box.x && at.x + at.width <= box.x + box.width + 0.5, `${name}: choice ${i + 1} is inside the card`);
      }
      if (name === 'edit-file') {
        await card.getByRole('button', { name: 'Amend' }).click();
        await card.getByPlaceholder('Tell Gemini what to do differently').fill('Keep the first line');
        await shot(page, '22-gemini-instead');
        await card.getByRole('button', { name: 'Send feedback' }).click();
      } else await found.first().click();
      await expect(card).toBeHidden({ timeout: 10000 });
      const { expect: sign, gemini, ...rest } = answered.at(-1);
      assert.equal(sign, menu.gemini.sign, `${name}: the answer names the request`);
      assert.equal(gemini, true);
      assert.deepEqual(rest, name === 'edit-file' ? { type: 'notes', index: 2, text: 'Keep the first line' } : { type: 'select', index: 1 });
    }
  },
  // The review's other P0: a question card plus the keyboard pushed the
  // composer under the keyboard even with the frame fixed.
  async askKeyboard(page) {
    await openChat(page, 'Kill and resume queued Claude sessions');
    await expect(page.locator('.ask-card')).toBeVisible({ timeout: 5000 });
    await page.locator('.composer-field .composer-input').click();
    await page.locator('.composer-field .composer-input').fill(LONG_DRAFT);
    await page.setViewportSize({ width: PHONE.width, height: VISIBLE_WITH_KEYBOARD });
    await page.waitForTimeout(300);
    await assertTypingVisible(page, 'question card + keyboard');
    await expect(page.locator('.question-fold')).toBeVisible();
    await expect(page.locator('.ask-card')).toBeHidden();
    await shot(page, '08b-ask-card-keyboard');
    // Answer puts the keyboard away and the whole card, choices included, returns.
    await page.locator('.question-fold-open').click();
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(300);
    await expect(page.locator('.ask-card').getByText('Yes, switch to xhigh')).toBeVisible();
    await expect(page.locator('.question-fold')).toBeHidden();
    await shot(page, '08c-ask-card-after-answer-tap');
  },
  // The review reproduced it: type, switch sessions or tabs, come back, and the
  // draft was gone.
  async draft(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await page.locator('.composer-field .composer-input').fill('half-written thought about push 17');
    await openChat(page, 'Kill and resume queued Claude sessions');
    await expect(page.locator('.composer-field .composer-input')).toHaveText('');
    await page.getByRole('button', { name: 'Tasks' }).click();
    await page.getByRole('button', { name: 'Chat' }).click();
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await expect(page.locator('.composer-field .composer-input')).toHaveText('half-written thought about push 17');
  },
  // Second review, P1: the first tap on Send was lost to a layout jump.
  async sendTap(page, { fx }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await page.locator('.composer-field .composer-input').click();
    await page.locator('.composer-field .composer-input').fill('one tap please');
    await page.setViewportSize({ width: PHONE.width, height: VISIBLE_WITH_KEYBOARD });
    await page.waitForTimeout(300);
    const before = fx.sends.length;
    const send = await page.locator('.composer-send').boundingBox();
    await page.touchscreen.tap(send.x + send.width / 2, send.y + send.height / 2);
    await expect.poll(() => fx.sends.length, { timeout: 4000 }).toBe(before + 1);
    assert.equal(await page.locator('.app-shell').getAttribute('data-typing'), 'true', 'a send keeps the keyboard up');
    await page.setViewportSize(PHONE);
  },
  // A message written on a phone says so to the agent, and a command keeps its own words (2026-12-30).
  async sentFromPhone(page, { fx }) {
    await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' }));
    await page.reload();
    await applyInsets(page);
    for (const [typed, sent] of [['ship it', 'ship it [sent from phone]'], ['/compact', '/compact']]) {
      await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
      const before = fx.sends.length;
      await page.locator('.composer-field .composer-input').fill(typed);
      await page.locator('.composer-send').click();
      await expect.poll(() => fx.sends.length, { timeout: 4000 }).toBe(before + 1);
      assert.equal(fx.sends.at(-1).text, sent);
      await page.waitForTimeout(1400);
    }
  },
  // A line about a message that went through clears itself, and a failure stays (2027-01-01).
  async sentLineClears(page, { fx }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    const line = page.locator('.composer-status');
    const push = (phase, detail) => fx.sendEmitter.emit('status', { sessionId: LIVE_ID, phase, detail, queue: { count: 0, items: [] } });
    push('sent', 'Sent. Codex cannot show some characters, so this went with € as EUR');
    await expect(line).toHaveText(/^Sent\. Codex cannot show/, { timeout: 4000 });
    await shot(page, '22-sent-line');
    await expect(line).toHaveCount(0, { timeout: 9000 });
    await shot(page, '22b-sent-line-gone');
    push('sent', 'an older line');
    await expect(line).toHaveText('an older line');
    push('error', 'Codex did not take it');
    await page.waitForTimeout(7000);
    await expect(line).toHaveText('Codex did not take it');
  },
  // Second review, P1: a late acknowledgment wiped text typed after the send.
  async draftInFlight(page, { fx }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    const box = page.locator('.composer-field .composer-input');
    await box.fill('first message');
    await page.locator('.composer-send').click();
    await expect.poll(() => fx.sends.at(-1)?.text, { timeout: 3000 }).toBe('first message');
    await box.fill('second thought, typed while the first was sending');
    await page.waitForTimeout(1600);
    await expect(box).toHaveText('second thought, typed while the first was sending');
  },
  // 2026-11-01: the message box became a plain-text editable element so Safari
  // stops offering AutoFill Contact (web/src/composer/plain-text.cjs). What goes
  // out must be exactly what was typed, line breaks included, whichever way the
  // engine stored them, and the box must behave like the textarea it replaced.
  async plainBox(page, { fx }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    const box = page.locator('.composer-field .composer-input');
    const sendAndExpect = async (expected, label) => {
      const before = fx.sends.length;
      await page.locator('.composer-send').click();
      await expect.poll(() => fx.sends.length, { timeout: 4000 }).toBe(before + 1);
      assert.equal(fx.sends.at(-1).text, expected, `${label}: the sent text is exactly what was typed`);
      await expect(box).toHaveText('');
      await expect(page.locator('.composer-input[data-empty]')).toHaveCount(1);
    };
    assert.equal(await page.locator('textarea[aria-label="Message"], .composer textarea').count(), 0, 'the message box is not a textarea');
    assert.equal(await box.getAttribute('contenteditable'), 'plaintext-only');
    await expect(page.locator('.composer-input[data-empty]')).toHaveCount(1);
    await shot(page, '21-plain-box-empty', { clip: { x: 0, y: PHONE.height - 260, width: PHONE.width, height: 260 } });

    // Typed with the keyboard: Enter makes a line, a trailing Enter is kept.
    await box.click();
    await page.keyboard.type('first line');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second line');
    await expect(page.locator('.composer-input[data-empty]')).toHaveCount(0);
    await shot(page, '22-plain-box-two-lines', { clip: { x: 0, y: PHONE.height - 300, width: PHONE.width, height: 300 } });
    await sendAndExpect('first line\nsecond line', 'typed lines');
    await box.click();
    await page.keyboard.type('ends on an empty line');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('after two');
    await sendAndExpect('ends on an empty line\n\nafter two', 'blank line kept');

    // Inserted multi-line text (a paste does the same) arrives as blocks.
    await box.fill('alpha\nbeta\ngamma');
    await sendAndExpect('alpha\nbeta\ngamma', 'inserted lines');

    // Formatting a selection works by character offsets, as on the textarea.
    await box.fill('make this bold');
    await page.getByRole('button', { name: 'Add to message' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Formatting' }).click();
    await box.evaluate((el) => {
      const node = el.firstChild;
      const range = document.createRange();
      range.setStart(node, 10);
      range.setEnd(node, 14);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.getByRole('button', { name: 'Bold', exact: true }).click();
    await expect(box).toHaveText('make this **bold**');
    // The selection lands where the format put it (the wrapped word), and the
    // caret carries on from its end.
    await expect.poll(() => page.evaluate(() => getSelection().toString()), { message: 'the formatted text stays selected' }).toBe('**bold**');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type('!');
    await expect(box).toHaveText('make this **bold**!');
    await page.getByRole('button', { name: 'Add to message' }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: 'Formatting' })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('menuitemcheckbox', { name: 'Formatting' }).click();
    await expect(page.locator('.composer-format-bar')).toHaveCount(0);
    await sendAndExpect('make this **bold**!', 'formatted');
  },
  // Second review, P1: focus with no keyboard (hardware keyboard), or a keyboard
  // put away while focus stays, must not hide the tabs.
  async hardwareKeyboard(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await page.locator('.composer-field .composer-input').click();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.app-shell').getAttribute('data-typing'), 'false', 'focus with no keyboard is not typing mode');
    await expect(page.locator('.bottom-nav')).toBeVisible();
    await page.setViewportSize({ width: PHONE.width, height: VISIBLE_WITH_KEYBOARD });
    await page.waitForTimeout(200);
    await expect(page.locator('.bottom-nav')).toBeHidden();
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(200);
    await expect(page.locator('.bottom-nav')).toBeVisible();
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('composer-input')), true, 'focus stayed in the box');
  },
  // Second review, P0: a long explanation left the choices zero pixels tall.
  async tallQuestion(page) {
    await openChat(page, 'Pick the Prep fix to ship');
    const card = page.locator('.ask-card');
    await expect(card).toBeVisible({ timeout: 5000 });
    await card.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(150);
    const last = await card.getByText('Choice 10').boundingBox();
    const cardBox = await card.boundingBox();
    assert.ok(last && last.height > 10 && last.y >= cardBox.y && last.y + last.height <= cardBox.y + cardBox.height + 1, `the last choice can be scrolled into view: ${JSON.stringify(last)} in ${JSON.stringify(cardBox)}`);
    await shot(page, '20-tall-question-scrolled');
  },
  // Second review, P1: folding hid the raw-screen fallback with no way back.
  async fallbackFold(page) {
    await openChat(page, 'Unknown dialog on screen');
    await expect(page.locator('.ask-screen')).toBeVisible({ timeout: 5000 });
    await page.locator('.composer-field .composer-input').click();
    await page.setViewportSize({ width: PHONE.width, height: VISIBLE_WITH_KEYBOARD });
    await page.waitForTimeout(300);
    await expect(page.locator('.question-fold')).toBeVisible();
    await expect(page.locator('.ask-screen')).toBeHidden();
    await page.locator('.question-fold-open').click();
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(300);
    await expect(page.locator('.ask-screen')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send Enter to the prompt' })).toBeVisible();
  },
  async jump(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await expect(page.locator('.conv-jump')).toHaveCount(0);
    await touchScroll(page, 1400);
    await expect(page.locator('.conv-jump')).toBeVisible();
    await shot(page, '17-scrolled-up-latest-pill');
    await page.locator('.conv-jump').click();
    await page.waitForTimeout(300);
    const gap = await page.locator('.conv').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    assert.ok(gap < 60, `Latest returns to the bottom (gap ${gap})`);
    await expect(page.locator('.conv-jump')).toHaveCount(0);
  },
  // Where the chat stays (2026-11-16, the desktop fix carried to the phone).
  async scrollHolds(page, { fx }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    assert.ok((await convPlace(page)).dist <= 2, 'opens at the latest message');
    // A fling up: the glide after the finger lifts is Pat's too, so it is
    // never yanked back while it coasts or after it stops.
    await touchScroll(page, 700, { fling: true, speed: 3000 });
    await page.waitForTimeout(2500);
    const read = await convPlace(page);
    assert.ok(read.dist > 300, `the fling left the chat up in its history (dist ${read.dist})`);
    // A reply lands while reading: the same message stays at the same spot.
    fx.transcriptEmitter.emit('update', { sessionId: LIVE_ID, append: [{ key: 'live1', kind: 'assistant', text: 'A reply that landed while you were reading further up.', ts: new Date().toISOString() }] });
    await expect(page.locator('.conv-pane')).toContainText('A reply that landed while you were reading');
    await page.waitForTimeout(300);
    const afterReply = await convPlace(page);
    assert.ok(samePlace(read, afterReply), `a new reply did not move the reader (${JSON.stringify(read)} -> ${JSON.stringify(afterReply)})`);
    // The keyboard comes up and goes down (the chat's box shrinks and grows).
    await page.setViewportSize({ width: PHONE.width, height: VISIBLE_WITH_KEYBOARD });
    await page.waitForTimeout(300);
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(400);
    const afterKeyboard = await convPlace(page);
    assert.ok(samePlace(read, afterKeyboard), `the keyboard did not move the reader (${JSON.stringify(read)} -> ${JSON.stringify(afterKeyboard)})`);
    await shot(page, '17b-reading-holds');
  },
  async follows(page, { fx }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    for (let n = 1; n <= 3; n += 1) {
      fx.transcriptEmitter.emit('update', { sessionId: LIVE_ID, append: [{ key: `follow${n}`, kind: 'assistant', text: `Streaming reply ${n}. ${'More of the answer arrives here. '.repeat(6)}`, ts: new Date().toISOString() }] });
      await expect(page.locator('.conv-pane')).toContainText(`Streaming reply ${n}.`);
      await page.waitForTimeout(250);
      const place = await convPlace(page);
      assert.ok(place.dist <= 2, `following through reply ${n} (dist ${place.dist})`);
    }
    // The keyboard opening keeps a following chat on its latest message.
    await page.setViewportSize({ width: PHONE.width, height: VISIBLE_WITH_KEYBOARD });
    await page.waitForTimeout(400);
    assert.ok((await convPlace(page)).dist <= 2, 'still at the latest message with the keyboard up');
  },
  // A long line about what a working session is doing stays inside the screen
  // (2026-12-26: it was drawn at its full length, and the whole chat slid
  // sideways under the thumb while a session worked).
  async workingLine(page, { fx }) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    const long = 'The first batch looks promising, with the shapes holding up, so I am measuring how long each run took before the next one starts and comparing it with the last.';
    fx.transcriptEmitter.emit('update', { sessionId: LIVE_ID, append: [], header: { ...headerFor(LIVE_ID), working: true, workingText: long } });
    await expect(page.locator('.live-work')).toContainText('The first batch looks promising');
    const box = await page.locator('.conv').evaluate((el) => {
      const line = el.querySelector('.live-work').getBoundingClientRect();
      const text = el.querySelector('.conv-working-text');
      return { chat: el.clientWidth, content: el.scrollWidth, right: Math.round(line.right), edge: Math.round(el.getBoundingClientRect().right), shortened: text.scrollWidth > text.clientWidth };
    });
    await shot(page, '18-working-line');
    assert.ok(box.right <= box.edge, `the working line ends inside the chat (${JSON.stringify(box)})`);
    assert.ok(box.content <= box.chat, `the chat does not slide sideways (${JSON.stringify(box)})`);
    assert.ok(box.shortened, 'the long line is shortened with an ellipsis');
    const lefts = await page.evaluate(() => ['.conv-assistant .md-p', '.live-work'].map((one) => { const all = document.querySelectorAll(one); const range = document.createRange(); range.selectNodeContents(all[all.length - 1]); return Math.round(range.getBoundingClientRect().left); }));
    assert.equal(lefts[0], lefts[1], `the line starts where the text above it starts (${lefts})`);
  },
  async sessionSwitch(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await touchScroll(page, 900);
    await page.waitForTimeout(900);
    const readA = await convPlace(page);
    assert.ok(readA.dist > 300, `scrolled up in the first session (dist ${readA.dist})`);
    await openChat(page, 'Kill and resume queued Claude sessions');
    await page.waitForTimeout(500);
    const b = await convPlace(page);
    assert.ok(b.dist <= 2, `another session opens at its own latest message, not where the last one was (dist ${b.dist})`);
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await page.waitForTimeout(500);
    const backA = await convPlace(page);
    assert.ok(samePlace(readA, backA), `coming back finds the same message (${JSON.stringify(readA)} -> ${JSON.stringify(backA)})`);
  },
  async times(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    const labels = await page.locator('.conv-time').evaluateAll((els) => els.map((el) => ({ text: el.textContent.trim(), title: el.getAttribute('title') || '', reply: el.classList.contains('conv-time-reply') })));
    const prompts = labels.filter((l) => !l.reply);
    const replies = labels.filter((l) => l.reply);
    assert.ok(prompts.length >= 13 && replies.length >= 13, `every prompt and reply has a time (${prompts.length} prompts, ${replies.length} replies)`);
    const want = new Date(minutesAgo(12)).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' });
    const last = prompts[prompts.length - 1];
    assert.ok([want, `Yesterday ${want}`].includes(last.text), `the latest prompt reads ${want} in Central time (got ${last.text})`);
    assert.match(last.title, /20\d\d.*C[SD]T/, 'the hover title has the date and zone');
    await shot(page, '17c-times');
  },
  async noteEditor(page) {
    await page.getByRole('button', { name: 'Notes' }).click();
    await page.locator('.notes-mobile').getByText('Reply to the carrier').first().click();
    await page.waitForTimeout(400);
    const focused = await page.evaluate(() => document.activeElement?.tagName || '');
    assert.ok(!['TEXTAREA', 'INPUT'].includes(focused), `a saved note opens for reading, not with the keyboard up (focused ${focused})`);
    await shot(page, '18-note-reading');
    await page.locator('.ne-body').click();
    await page.evaluate((visible) => {
      const vv = window.visualViewport;
      Object.defineProperty(vv, 'height', { configurable: true, get: () => visible });
      vv.dispatchEvent(new Event('resize'));
    }, VISIBLE_WITH_KEYBOARD);
    await page.waitForTimeout(300);
    const tags = await page.locator('.ne-tags').boundingBox();
    assert.ok(tags && tags.y + tags.height <= VISIBLE_WITH_KEYBOARD + 1, `the editor's bottom bar stays above the keyboard: ${JSON.stringify(tags)}`);
    await shot(page, '19-note-editing-keyboard', { clip: { x: 0, y: 0, width: PHONE.width, height: VISIBLE_WITH_KEYBOARD } });
  },
  async browser(page) {
    await page.getByRole('button', { name: 'Switch session' }).click();
    await expect(page.locator('.session-browser')).toBeVisible();
    await page.waitForTimeout(300);
    await shot(page, '09-session-browser');
    await page.locator('.session-browser-add').click();
    await expect(page.locator('.newsession-sheet')).toBeVisible();
    await page.waitForTimeout(400);
    await shot(page, '10-new-session');
    const sheet = page.locator('.newsession-sheet');
    const model = sheet.locator('.newsession-select');
    assert.equal(await sheet.locator('.plan-access').count(), 1, 'one plan carries the shield');
    assert.equal(await model.locator('option', { hasText: 'Mythos' }).count(), 0, 'the ordinary plan offers no Mythos');
    await sheet.getByRole('button', { name: /Gordon/ }).click();
    await expect(sheet.locator('.plan-note')).toContainText(ACCESS);
    await model.selectOption('claude-mythos-5-2');
    await page.waitForTimeout(200);
    await shot(page, '10b-new-session-verified-plan');
    await sheet.getByRole('button', { name: /Personal/ }).click();
    await expect(sheet.locator('.plan-note')).toHaveCount(0);
    assert.doesNotMatch(await model.inputValue(), /mythos/, 'Mythos does not follow to a plan without it');
  },
  async sheets(page) {
    await openChat(page, 'Orchestrating cdt-app push 16 kickoff');
    await page.locator('.hdr-model-chip').click();
    await page.waitForTimeout(600);
    await shot(page, '11-capability-sheet');
    const mythos = page.locator('.cap-choice-list button', { hasText: 'Mythos 5.2' }).first();
    await expect(mythos).toContainText(ACCESS);
    await expect(page.locator('.cap-choice-list button', { hasText: 'Opus 5.5' }).first()).toContainText(ACCESS);
    await mythos.scrollIntoViewIfNeeded();
    await shot(page, '11b-capability-sheet-mythos');
    await page.keyboard.press('Escape');
    await page.mouse.click(PHONE.width / 2, 120);
    await page.waitForTimeout(300);
    await page.locator('.hdr-plan-chip').click().catch(() => {});
    await page.waitForTimeout(600);
    await shot(page, '12-plan-sheet');
    await page.keyboard.press('Escape');
    await page.mouse.click(PHONE.width / 2, 120);
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Settings' }).click().catch(() => {});
    await page.waitForTimeout(500);
    await shot(page, '13-settings');
  },
  async tasks(page) {
    await page.getByRole('button', { name: 'Tasks' }).click();
    await page.waitForTimeout(600);
    await shot(page, '14-tasks');
  },
  async notes(page) {
    await page.getByRole('button', { name: 'Notes' }).click();
    await page.waitForTimeout(600);
    await shot(page, '15-notes');
  },

  // The phone notes editor never writes back text it only showed (2026-11-27: mobile
  // Harbor kept overwriting Harbor notes; docs/BACKLOG.md "Notes sync"). A second store on the same file plays the other writer (an agent's
  // board tool, the desktop, the CLI), exactly as on the Legion. Run these against
  // a bundle built before the fix and each one fails on its file check.
  async 'notes-close-keeps-outside-edit'(page) {
    const store = outsideNotes();
    const added = await store.mutate({ type: 'note.add', title: 'Merge A', body: 'Q1: which carrier?\nYour answer:' });
    await openPhoneNote(page, 'Merge A');
    await store.mutate({ type: 'note.update', noteId: added.noteId, patch: { body: 'Q1: which carrier?\nYour answer:\n\nQ2: added by the board tool while the phone had it open' } });
    await page.waitForTimeout(1500);
    const shown = await page.locator('.ne-body').inputValue();
    await shot(page, '17-notes-outside-edit-while-open');
    await page.locator('.ne-back').click();
    await page.locator('.ne-screen').waitFor({ state: 'detached' });
    assert.match(fileNote(added.noteId).body, /Q2: added by the board tool/, 'closing without typing kept the edit made meanwhile');
    assert.match(shown, /Q2: added by the board tool/, 'the open editor showed the edit made meanwhile');
  },

  async 'notes-typing-merges-outside-edit'(page) {
    const store = outsideNotes();
    const loaded = 'Q1: which carrier?\nYour answer:\n\n## Status\nrunning';
    const added = await store.mutate({ type: 'note.add', title: 'Merge B', body: loaded });
    await openPhoneNote(page, 'Merge B');
    await page.locator('.ne-body').evaluate((el) => {
      const at = el.value.indexOf('Your answer:') + 'Your answer:'.length;
      el.focus();
      el.setSelectionRange(at, at);
    });
    await page.keyboard.type(' Carrier A');
    await store.mutate({ type: 'note.update', noteId: added.noteId, patch: { body: `${loaded}\nround 8 started` } });
    await page.waitForTimeout(1500);
    await page.locator('.ne-back').click();
    await page.locator('.ne-screen').waitFor({ state: 'detached' });
    assert.equal(fileNote(added.noteId).body, 'Q1: which carrier?\nYour answer: Carrier A\n\n## Status\nrunning\nround 8 started', 'the typed answer and the edit made meanwhile both landed');
    await shot(page, '18-notes-typed-answer-merged');
  },

  async 'notes-stored-draft-never-overwrites'(page) {
    const store = outsideNotes();
    const added = await store.mutate({ type: 'note.add', title: 'Merge C', body: 'current text from the board tool' });
    // A draft this phone kept in storage before the fix: no base recorded with it.
    await page.evaluate((id) => localStorage.setItem('harbor-pending-note-edits', JSON.stringify({ [id]: { body: 'Nov 23 draft text' } })), added.noteId);
    await page.reload();
    await applyInsets(page);
    await page.locator('.app-shell[data-connection="online"]').waitFor({ timeout: 20000 });
    await openPhoneNote(page, 'Merge C');
    await page.waitForTimeout(1500);
    const shown = await page.locator('.ne-body').inputValue();
    await page.locator('.ne-back').click();
    await page.locator('.ne-screen').waitFor({ state: 'detached' });
    const doc = fileDoc();
    assert.equal(doc.notes.find((n) => n.id === added.noteId).body, 'current text from the board tool', 'the note kept its newer text');
    assert.equal(shown, 'current text from the board tool', 'the editor showed the note, not the stored draft');
    const copy = doc.notes.find((n) => n.title === 'Merge C (conflicting copy)');
    assert.ok(copy, 'the stored draft was kept as its own note');
    assert.equal(copy.body, 'Nov 23 draft text');
    await page.locator('.app-toast').filter({ hasText: 'saved as its own note' }).waitFor({ timeout: 5000 });
    await shot(page, '19-notes-stored-draft-kept-as-copy');
  },
};

function outsideNotes() {
  return createNoteStore({ file: process.env.HARBOR_NOTES_FILE, logger: { error() {}, warn() {}, log() {} } });
}
function fileDoc() {
  return JSON.parse(require('node:fs').readFileSync(process.env.HARBOR_NOTES_FILE, 'utf8'));
}
function fileNote(id) {
  return fileDoc().notes.find((note) => note.id === id);
}
async function openPhoneNote(page, title) {
  await page.getByRole('button', { name: 'Notes' }).click();
  await page.locator('.notes-mobile').getByText(title, { exact: true }).first().click();
  await page.locator('.ne-body').waitFor();
}

async function coldOffline(browser, baseUrl, token) {
  const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.routeWebSocket(/\/ws/, (ws) => ws.close({ code: 1006, reason: '' }).catch(() => {}));
  await page.goto(`${baseUrl}/#token=${token}&url=${encodeURIComponent(baseUrl)}`);
  await applyInsets(page);
  await page.waitForTimeout(7000);
  await shot(page, '16-cold-boot-offline');
  await context.close();
}

async function main() {
  await fs.access(path.join(DIST, 'index.html'));
  const originalEnv = { ...process.env };
  const browserEnv = { ...originalEnv };
  delete browserEnv.ELECTRON_RUN_AS_NODE;
  const root = await fs.mkdtemp(path.join(realTmpDir(), 'harbor-phone-ux-'));
  await fs.mkdir(EVIDENCE, { recursive: true });
  let fx;
  let browser;
  const failures = [];
  try {
    fx = await makeFixture(root);
    console.log(`isolated server: ${fx.baseUrl}; bundle ${DIST}; evidence ${EVIDENCE}`);
    browser = await launchBrowser(browserEnv);
    for (const [name, run] of Object.entries(STATES)) {
      if (ONLY.length && !ONLY.includes(name)) continue;
      // A fresh context per state, so one state's storage, focus and socket can
      // never leak into the next.
      const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce', timezoneId: 'America/Chicago', locale: 'en-US' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const link = await routeLink(page);
      try {
        await page.goto(`${fx.baseUrl}/#token=${fx.composed.token}&url=${encodeURIComponent(fx.baseUrl)}`);
        await applyInsets(page);
        await page.locator('.app-shell[data-connection="online"]').waitFor({ timeout: 20000 });
        await run(page, { link, fx });
        assert.deepEqual(errors, [], `${name}: no browser runtime errors`);
        console.log(`PASS ${name}`);
      } catch (error) {
        failures.push(`${name}: ${error.message.split('\n')[0]}`);
        console.log(`FAIL ${name}: ${error.message}`);
        await shot(page, `FAIL-${name}`).catch(() => {});
      } finally {
        await context.close();
      }
    }
    if (!ONLY.length || ONLY.includes('cold')) await coldOffline(browser, fx.baseUrl, fx.composed.token);
    assert.deepEqual(fx.composed.isolation.signalCalls, [], 'no process signals');
  } finally {
    await browser?.close();
    await fx?.composed.close();
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    await fs.rm(root, { recursive: true, force: true });
  }
  if (failures.length) {
    console.error(`FAIL phone ux drive:\n  ${failures.join('\n  ')}`);
    process.exitCode = 1;
  } else {
    console.log('PASS phone ux drive');
  }
}

main().catch((error) => {
  console.error(`FAIL phone ux drive: ${error.stack || error}`);
  process.exitCode = 1;
});
