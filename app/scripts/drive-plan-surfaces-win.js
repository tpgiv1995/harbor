'use strict';

// Windows prod-drive for every surface that lists the plans (2026-10-21: a fifth
// Claude plan, G, was added and every surface in Harbor had to carry it). An
// ISOLATED Harbor (tmp userData and state, no daemon start, born offscreen) runs on a
// COPY of the real ~/.harbor/config.json, so it renders exactly the profile list the
// live app does: five Claude plans and three codex plans, eight in all.
//
// Since 2026-10-29 (a sixth Claude plan, I, and the
// side panel cut to the Claude plan buttons plus one 'o' button for the others, via the modal) the
// rail head and a hovered project row draw one button per Claude plan plus one "+O", and no
// per-project Orch chip; "+O" must open the Session configuration window on the first other
// provider with that provider's plans in its Plan picker.
//
// Since 2026-11-19 (the eleventh and twelfth Claude plans, B and C; one button
// per plan gave way to a picker) the rail head and a hovered project row hold ONE
// split button: "+<letter>" starts the plan picked last and the chevron opens the plan picker, one row
// per Claude plan with its usage, then Other. The drive proves the picker lists every Claude plan in
// config order, fits the window without scrolling, starts a plan from its typed letter (which then
// becomes the "+" plan), and that Other opens the Session configuration window on the other provider.
//
// What it proves, at the rail widths that matter (the default the app picks for this
// profile count, Pat's own 278px at his 120% zoom, and the widest the rail is ever dragged):
//   - the rail head's "+letter" launch row keeps one line, never hangs past the rail,
//     and fits Pat's rail with 8px to spare (at pre-fix HEAD it needed 302px);
//   - the hovered project row's launch buttons stay inside the rail;
//   - the rail meters carry one row per Claude plan, in config order and colour;
//   - the File menu, the Session configuration Plan picker, the empty-stage launch
//     buttons and the title-bar Plan usage menu each name every plan.
// Usage meters read the real homes' usage read-only (no token is refreshed or written).
//
// Usage: node scripts/drive-plan-surfaces-win.js   (from app/)
// Writes screenshots and a verdict to %TEMP%\harbor-drive-plan-surfaces\

const { spawn, execSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP_DIR = path.resolve(__dirname, '..');
const ELECTRON = path.join(APP_DIR, 'node_modules', 'electron', 'dist', 'electron.exe');
const PORT = 9351;
const OUT = path.join(os.tmpdir(), 'harbor-drive-plan-surfaces');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const { railLaunchPlan, railPrimaryPlan, RAIL_DEFAULT_WIDTH } = require('../src/renderer/profiles.cjs');
const { read: readPlanModels } = require('../src/main/providers/plan-models.js');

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

const click = (selector) => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  el.click();
  return true;
})()`;
const texts = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.textContent.trim())`;
const escape = `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`;

// Geometry of the rail head and a hovered project row at a given rail width. The
// width is applied the way the resize handle applies it (the --rail-width custom
// property on the rail), so no reload or stored state is involved.
const railGeometry = (width) => `(() => {
  const rail = document.querySelector('.rail');
  rail.style.setProperty('--rail-width', '${width}px');
  void rail.offsetWidth;
  const railBox = rail.getBoundingClientRect();
  const inner = railBox.right - 1; // the rail's own 1px right border
  const head = [...document.querySelectorAll('.rail-head .launch-split > button')].map((b) => b.getBoundingClientRect());
  const tops = new Set(head.map((b) => Math.round(b.top)));
  const eyebrow = document.querySelector('.rail-eyebrow').getBoundingClientRect();
  const actions = document.querySelector('.sidebar-project-actions');
  let project = null;
  if (actions) {
    actions.style.display = 'flex';
    const boxes = [...actions.querySelectorAll('.launch-split > button')].map((b) => b.getBoundingClientRect());
    project = { count: boxes.length, letters: [...actions.querySelectorAll('.sidebar-proj-new')].map((b) => b.textContent.trim()).join(' ') + (actions.querySelector('.launch-more') ? ' v' : ''),
      orchChip: Boolean(actions.querySelector('.sidebar-orch-btn')) || [...actions.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Orch'), overhang: boxes.length ? Math.round((Math.max(...boxes.map((b) => b.right)) - inner) * 10) / 10 : null,
      oneLine: new Set(boxes.map((b) => Math.round(b.top))).size <= 1 };
    actions.style.display = '';
  }
  return {
    requested: ${width},
    width: Math.round(railBox.width),
    computed: getComputedStyle(rail).width,
    inline: rail.style.getPropertyValue('--rail-width'),
    zoom: getComputedStyle(document.documentElement).zoom + '/' + getComputedStyle(document.body).zoom + '/' + devicePixelRatio,
    firstLeft: head.length ? Math.round(head[0].left) : null,
    buttons: head.length,
    letters: [...document.querySelectorAll('.rail-head .sidebar-global-new')].map((b) => b.textContent.trim()).join(' ') + (document.querySelector('.rail-head .launch-more') ? ' v' : ''),
    oneLine: tops.size === 1,
    overhang: Math.round((Math.max(...head.map((b) => b.right)) - inner) * 10) / 10,
    eyebrowWidth: Math.round(eyebrow.width),
    project,
  };
})()`;

// A shield stands level with the name beside it. Measured on the letters' own box: a pixel does not show in a picture.
const shieldsOff = (where) => `(() => [...document.querySelectorAll(${JSON.stringify(where)} + ' .plan-access')].map((mark) => {
  const label = mark.parentElement.matches('.rm-name, .rail-menu-label') ? mark.parentElement : mark.previousElementSibling;
  const range = document.createRange();
  range.selectNodeContents(label.firstChild);
  const text = range.getBoundingClientRect(), box = mark.firstElementChild.getBoundingClientRect();
  return { off: Math.round((box.top + box.height / 2 - text.top - text.height / 2) * 100) / 100, gap: Math.round((box.left - text.right) * 100) / 100 };
}))()`;

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-plan-surfaces-drive-'));
  const userData = path.join(tmp, 'userData');
  const cacheDir = path.join(tmp, 'cache');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  const realConfig = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.harbor', 'config.json'), 'utf8'));
  // The window opens only after the history bridge has indexed every transcript.
  // From an EMPTY cache that is a full scan of ~10k transcripts, far past any
  // drive's patience (measured 2026-10-21: no page in 75s), while the live app
  // resumes from its saved index in about a second. Seed the drive's cache with
  // copies of the live app's saved indexes so it boots the way the app does. The session
  // catalog comes as its daily copy (a finished file; the live one is being written), which
  // the store takes when there is no catalog yet.
  const realCache = realConfig.paths?.cacheDir || path.join(os.homedir(), '.cache', 'harbor');
  for (const name of fs.readdirSync(realCache)) {
    if (/^(catalog-[\w-]+\.db\.copy|(index|provider-row-facts|background-fold-2|session-titles|cursor-models|claude-models|usage-[\w-]+)\.json)$/.test(name)) {
      fs.copyFileSync(path.join(realCache, name), path.join(cacheDir, name));
    }
  }
  const profiles = realConfig.profiles || [];
  const claudeProfiles = profiles.filter((p) => (p.provider || 'claude') === 'claude');
  // Stale readings (2026-11-23, Pat: the rail said Claude C's week was about 20% while it was
  // at 99%). The copied statusline files are real and mostly old, and E2E mode reads no endpoint,
  // so they show as stale; the FIRST Claude plan with a copied file is re-stamped "now" (in this
  // temp copy only) so step 2c sees a fresh row beside the stale ones.
  const freshPlan = claudeProfiles.find((p) => fs.existsSync(path.join(cacheDir, `usage-${p.id}.json`)));
  if (freshPlan) {
    const file = path.join(cacheDir, `usage-${freshPlan.id}.json`);
    const tee = JSON.parse(fs.readFileSync(file, 'utf8'));
    tee.updated_at = new Date().toISOString();
    fs.writeFileSync(file, JSON.stringify(tee));
  }
  const launch = railLaunchPlan(profiles);
  const primary = railPrimaryPlan(launch.direct, null);
  const otherProfiles = profiles.filter((p) => p.provider === launch.otherProvider);
  realConfig.paths = {
    ...realConfig.paths,
    cacheDir,
    tasksFile: path.join(tmp, 'tasks.json'),
    notesFile: path.join(tmp, 'notes.json'),
    boardsDir: path.join(tmp, 'boards'),
    projectIconsDir: path.join(tmp, 'project-icons'),
  };
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify(realConfig, null, 2));

  const env = {
    ...process.env,
    HARBOR_E2E: '1',
    HARBOR_E2E_USER_DATA: userData,
    HARBOR_E2E_FAKE_DIALOG: APP_DIR,
    HARBOR_NO_DAEMON_START: '1',
    HARBOR_SESSIOND_DIR: path.join(tmp, 'sessiond'),
    HARBOR_CONTEXT_DIR: path.join(tmp, 'context'),
    HARBOR_NO_ICON_GEN: '1',
    HARBOR_NO_TITLER: '1',
    HARBOR_CLI_UPDATES_FILE: path.join(tmp, 'cli-updates.json'),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(ELECTRON, [APP_DIR, `--remote-debugging-port=${PORT}`, '--no-focus-steal'], {
    env, stdio: 'ignore', detached: false,
  });

  const facts = { profiles: profiles.map((p) => p.letter).join(' '), claude: claudeProfiles.map((p) => p.letter).join(' ') };
  const shots = [];
  const problems = [];
  let failure = '';
  try {
    let target = null;
    // An isolated boot took ~40s on this machine (measured 2026-10-21), past the 30s other drives allow;
    // by 2026-10-29 the cold codex/cursor rescan E2E mode forces ran past 120s, so wait up to 6 minutes.
    for (let i = 0; i < 720 && !target; i += 1) {
      await sleep(500);
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        target = list.find((item) => item.type === 'page' && !/devtools/.test(item.url));
      } catch { /* not listening yet */ }
    }
    if (!target) throw new Error('the isolated Harbor never exposed a page');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const cdp = new Cdp(ws);
    await cdp.send('Page.enable');
    // Pat's window (measured 2026-10-21): 1721x1033 device pixels on a 150% display,
    // with Harbor zoomed one step (zoom level 1 = 120%), so 1.8 device pixels per CSS
    // pixel and a 956x574 CSS viewport. His rail is 500 device pixels = 278 CSS.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 956, height: 574, deviceScaleFactor: 1.8, mobile: false });

    await waitFor(cdp, `document.querySelectorAll('.rail-head .launch-split').length === 1`, 'the one rail launch control');
    await waitFor(cdp, "Boolean(document.querySelector('.rail-meters .rm-now'))", 'the plan ring');
    facts.meterShields = [];
    const openMeters = async () => {
      if (!await cdp.eval("Boolean(document.querySelector('.rail-plans'))")) await cdp.eval(click('.rm-now'));
      await waitFor(cdp, `document.querySelectorAll('.rail-plans .rm-row:not(.rm-head)').length >= ${claudeProfiles.length}`, 'one row per plan');
      facts.meterShields = await cdp.eval(shieldsOff('.rail-plans'));
      await cdp.eval(`(() => { window.claudeRows = () => [...document.querySelectorAll('.rail-plans .rm-row:not(.rm-head)')].filter((row) => ${JSON.stringify(claudeProfiles.map((p) => p.id))}.includes(row.dataset.account)); return true; })()`);
    };
    await sleep(2500); // let the first usage read land so the meters show real values

    // 1. Rail head and hovered project row at each width that matters.
    const PAT_RAIL = 278;
    const widths = [...new Set([RAIL_DEFAULT_WIDTH, PAT_RAIL, 420])];
    // The split reads "+<the default plan's letter>" then the chevron (no plan picked yet in this isolated profile).
    const wantLetters = `+${primary.letter} v`;
    facts.rail = [];
    for (const width of widths) {
      const g = await cdp.eval(railGeometry(width));
      facts.rail.push(g);
      // A measurement taken at the wrong width proves nothing (2026-10-29: every width read 340).
      if (Math.abs(g.width - width) > 1) problems.push(`asked for a ${width}px rail, measured ${g.width}px`);
      if (!g.oneLine) problems.push(`rail head wraps at ${width}px`);
      if (g.overhang > 0) problems.push(`rail head launch control hangs ${g.overhang}px past the rail at ${width}px`);
      if (g.letters !== wantLetters) problems.push(`rail head reads "${g.letters}", want "${wantLetters}"`);
      if (g.project && g.project.letters !== wantLetters) problems.push(`project row reads "${g.project.letters}", want "${wantLetters}"`);
      if (g.project?.orchChip) problems.push('the project row still carries an Orch chip');
      if (g.project && (g.project.overhang > 0 || !g.project.oneLine)) problems.push(`hovered project row overflows at ${width}px (${JSON.stringify(g.project)})`);
    }
    // The narrowest width at which the head still fits, for the record.
    let fits = null;
    for (let width = 240; width <= 420 && fits === null; width += 2) {
      const g = await cdp.eval(railGeometry(width));
      if (g.oneLine && g.overhang <= 0) fits = width;
    }
    facts.headFitsFrom = fits;
    // Room to spare at Pat's width, not a knife edge: font rounding moved the fit a
    // pixel or two between captures while this was tuned.
    if (fits === null || fits > PAT_RAIL - 8) problems.push(`the rail head needs ${fits}px; Pat's rail is ${PAT_RAIL}px and wants 8px of slack`);
    await cdp.eval(railGeometry(PAT_RAIL));
    shots.push(await cdp.shot(`1-rail-at-${PAT_RAIL}`));
    const rgbOf = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
    // 1c. The plan picker, opened from the rail head's chevron, at Pat's window (956x574 CSS px).
    const pickerFacts = async (label) => cdp.eval(`(() => {
      const menu = document.querySelector('.plan-picker');
      if (!menu) return null;
      const box = menu.getBoundingClientRect();
      const list = menu.querySelector('.rail-menu-list');
      const rows = [...menu.querySelectorAll('.plan-pick:not(.plan-pick-other)')];
      const rail = document.querySelector('.rail').getBoundingClientRect();
      return {
        label: ${JSON.stringify(label)},
        title: menu.querySelector('.plan-pick-title')?.textContent.trim(),
        letters: rows.map((r) => r.querySelector('.plan-pick-badge').textContent.trim()).join(' '),
        names: rows.map((r) => r.querySelector('.rail-menu-label').textContent.trim()),
        usage: rows.map((r) => [...r.querySelectorAll('.plan-pick-use')].map((u) => u.textContent.trim()).join('/')),
        other: menu.querySelector('.plan-pick-other .rail-menu-label')?.textContent.trim() || null,
        current: menu.querySelector('.plan-pick.current')?.dataset.plan || null,
        focused: document.activeElement?.dataset?.plan || null,
        scrolls: list.scrollHeight > list.clientHeight + 1,
        height: Math.round(box.height), listHidden: list.scrollHeight - list.clientHeight, top: Math.round(box.top), bottom: Math.round(box.bottom),
        footLines: Math.round(menu.querySelector('.rail-menu-foot').getBoundingClientRect().height),
        inView: box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth,
        overRail: Math.round(box.right - rail.right),
        rowsInside: rows.every((r) => { const b = r.getBoundingClientRect(); return b.left >= box.left && b.right <= box.right + 0.5; }),
        clipped: rows.filter((r) => [...r.children].some((c) => c.scrollWidth > c.clientWidth + 1)).map((r) => r.dataset.plan),
      };
    })()`);
    await cdp.eval(click('.rail-head .launch-more'));
    await waitFor(cdp, 'Boolean(document.querySelector(".plan-picker .plan-pick"))', 'the plan picker');
    await sleep(500);
    facts.picker = await pickerFacts('head');
    shots.push(await cdp.shot(`1c-plan-picker-at-${PAT_RAIL}`));
    facts.pickerShields = await cdp.eval(shieldsOff('.plan-picker'));
    const pk = facts.picker;
    if (pk.letters !== facts.claude) problems.push(`the picker lists "${pk.letters}", config says "${facts.claude}"`);
    if (launch.otherProvider && !pk.other) problems.push('the picker has no Other row');
    if (pk.current !== primary.id) problems.push(`the picker checks ${pk.current}, the + plan is ${primary.id}`);
    if (pk.focused !== primary.id) problems.push(`the picker opened with focus on ${pk.focused}, want ${primary.id}`);
    if (pk.scrolls) problems.push('the plan picker scrolls inside Pat\'s 574px-tall window');
    if (!pk.inView) problems.push('the plan picker runs off the window');
    if (pk.overRail > 1) problems.push(`the plan picker runs ${pk.overRail}px past the rail's right edge`);
    if (!pk.rowsInside || pk.clipped.length) problems.push(`picker rows clipped: ${JSON.stringify(pk.clipped)}`);
    // A filled plan (one with a textColor, e.g. the black X plan): its picker badge is filled solid in the
    // plan colour with the letter in the text colour (profileStyle, 2026-11-03).
    for (const p of claudeProfiles.filter((q) => /^#[0-9a-f]{6}$/i.test(String(q.textColor || '')))) {
      const badge = await cdp.eval(`(() => { const b = document.querySelector('.plan-picker .plan-pick[data-plan="${p.id}"] .plan-pick-badge'); if (!b) return null; const st = getComputedStyle(b); return { bg: st.backgroundColor, ink: st.color }; })()`);
      facts[`pickerBadge${p.letter}`] = badge;
      if (!badge || badge.bg !== rgbOf(p.color) || badge.ink !== rgbOf(p.textColor)) problems.push(`the ${p.letter} picker badge is ${badge?.ink} on ${badge?.bg}`);
    }
    // Arrow keys move the focus; the row hovered lightens.
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    await sleep(200);
    const afterArrow = await cdp.eval('document.activeElement?.dataset?.plan || null');
    const wantNext = launch.direct[(launch.direct.findIndex((p) => p.id === primary.id) + 1) % launch.direct.length].id;
    facts.arrowFocus = afterArrow;
    if (afterArrow !== wantNext) problems.push(`ArrowDown moved focus to ${afterArrow}, want ${wantNext}`);
    shots.push(await cdp.shot(`1c2-plan-picker-arrow-at-${PAT_RAIL}`));
    await cdp.eval(escape);
    await sleep(300);
    if (await cdp.eval('Boolean(document.querySelector(".plan-picker"))')) problems.push('Escape did not close the plan picker');
    // The picker at a tall window too.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 956, height: 900, deviceScaleFactor: 1.8, mobile: false });
    await sleep(400);
    await cdp.eval(click('.rail-head .launch-more'));
    await waitFor(cdp, 'Boolean(document.querySelector(".plan-picker .plan-pick"))', 'the plan picker (tall)');
    await sleep(400);
    shots.push(await cdp.shot('1c3-plan-picker-900-tall'));
    await cdp.eval(escape);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 956, height: 574, deviceScaleFactor: 1.8, mobile: false });
    await sleep(300);
    // The hovered project row, held open the way :hover opens it (buttons shown, the age label hidden), so its buttons are seen, not just measured.
    await cdp.eval(`(() => { const a = document.querySelector('.sidebar-project-actions'); if (!a) return false; a.style.display = 'flex'; const m = a.closest('.sidebar-project-wrap')?.querySelector('.pg-meta'); if (m) m.style.display = 'none'; return true; })()`);
    shots.push(await cdp.shot(`1b-project-row-at-${PAT_RAIL}`));
    // Its chevron opens the same picker, titled for that project.
    if (await cdp.eval(click('.sidebar-project-actions .launch-more'))) {
      await waitFor(cdp, 'Boolean(document.querySelector(".plan-picker .plan-pick"))', 'the project row plan picker');
      await sleep(400);
      facts.projectPicker = await pickerFacts('project');
      shots.push(await cdp.shot(`1b2-project-picker-at-${PAT_RAIL}`));
      if (!/^New in /.test(facts.projectPicker.title || '')) problems.push(`the project picker is titled "${facts.projectPicker.title}"`);
      if (facts.projectPicker.scrolls) problems.push(`the project row picker scrolls (${facts.projectPicker.listHidden}px hidden, menu ${facts.projectPicker.top}-${facts.projectPicker.bottom})`);
      if (facts.projectPicker.letters !== facts.claude) problems.push('the project picker does not list every Claude plan');
      if (!facts.projectPicker.inView) problems.push('the project picker runs off the window');
      await cdp.eval(escape);
      await sleep(300);
    } else problems.push('the project row has no plan chevron');
    await cdp.eval(`(() => { const a = document.querySelector('.sidebar-project-actions'); if (!a) return true; a.style.display = ''; const m = a.closest('.sidebar-project-wrap')?.querySelector('.pg-meta'); if (m) m.style.display = ''; return true; })()`);

    // 2. Rail meters: one row per Claude plan, config order, the profile's colour.
    await openMeters();
    facts.meters = await cdp.eval(`window.claudeRows().map((row) => ({
      letter: row.querySelector('.rm-b')?.textContent.trim(),
      color: getComputedStyle(row).color,
      badgeBg: row.querySelector('.rm-b') ? getComputedStyle(row.querySelector('.rm-b')).backgroundColor : null,
      badgeInk: row.querySelector('.rm-b') ? getComputedStyle(row.querySelector('.rm-b')).color : null,
      clipped: row.scrollWidth > row.clientWidth + 1,
    }))`);
    const meterLetters = facts.meters.map((m) => m.letter).join(' ');
    if (meterLetters !== facts.claude) problems.push(`meter rows read "${meterLetters}", config says "${facts.claude}"`);
    for (const m of facts.meters) if (m.clipped) problems.push(`meter row ${m.letter} is clipped`);
    // A plan with a textColor (a dark plan colour, e.g. the black X plan) draws
    // its meter in the TEXT colour and its badge filled solid with the plan
    // colour; every other plan draws in its own colour (profileStyle).
    // Rows are matched by position, not by letter: two Claude plans may share a
    // letter (letters are display-only; the live config has two R plans since
    // 2026-11-22), and the check above already proved the rows follow config order.
    for (const [i, p] of claudeProfiles.entries()) {
      const inked = /^#[0-9a-f]{6}$/i.test(String(p.textColor || ''));
      const expected = rgbOf(inked ? p.textColor : p.color);
      const row = facts.meters[i];
      if (!row || row.color !== expected) problems.push(`the ${p.letter} meter row is ${row?.color}, expected ${expected}`);
      if (row && inked && (row.badgeBg !== rgbOf(p.color) || row.badgeInk !== rgbOf(p.textColor))) {
        problems.push(`the ${p.letter} badge is ${row.badgeInk} on ${row.badgeBg}, expected ${rgbOf(p.textColor)} on ${rgbOf(p.color)}`);
      }
    }

    // 2b. The table opens right above the ring and whole on the screen, on a short and on a tall window, and the
    // ring's words are the numbers of its own row.
    for (const height of [574, 900]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 956, height, deviceScaleFactor: 1.8, mobile: false });
      await sleep(400);
      await openMeters();
      const top = await cdp.eval(`(() => {
        const table = document.querySelector('.rail-plans').getBoundingClientRect(), ring = document.querySelector('.rm-now').getBoundingClientRect();
        const row = document.querySelector('.rail-plans .rm-row.now');
        return { onScreen: table.top >= 0 && table.bottom <= innerHeight, gap: Math.round(ring.top - table.bottom),
          words: document.querySelector('.rm-words').innerText, row: [...row.querySelectorAll('.rm-g b')].map((b) => b.textContent), plan: row.querySelector('.rm-name').textContent };
      })()`);
      facts[`meters${height}`] = top;
      if (!top.onScreen || top.gap < 0 || top.gap > 12) problems.push(`the plan table does not stand right above its ring at ${height}px tall (${JSON.stringify(top)})`);
      if (!top.words.startsWith(top.plan) || !top.row.every((n) => n === '--' || top.words.includes(n))) problems.push(`the ring says "${top.words}", its row ${JSON.stringify(top.row)}`);
      shots.push(await cdp.shot(`1d-meters-${height}-tall`));
    }
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 956, height: 574, deviceScaleFactor: 1.8, mobile: false });
    await sleep(300);

    // 2c. A stale reading draws as a floor: "N%+" (no plus at 100% or more), dimmed, and its
    // tooltip says how old it is and why; a fresh reading draws exactly as before. The plan
    // picker carries the same marks. Checked against the app's own usage read, row by row.
    await openMeters();
    facts.stale = await cdp.eval(`(async () => {
      const usage = await window.harbor.usage.getAll();
      const ids = window.claudeRows().map((row) => row.dataset.account);
      return ids.map((id) => {
        const row = document.querySelector('.rail-plans .rm-row[data-account="' + id + '"]');
        const groups = [...row.querySelectorAll('.rm-g')];
        const d = usage[id] || {};
        return { id, stale: Boolean(d.stale), weeklyPct: d.weeklyPct ?? null, staleReason: d.staleReason || null,
          texts: groups.map((g) => g.querySelector('b').textContent.trim()),
          marked: groups.map((g) => g.classList.contains('stale')),
          fade: groups.map((g) => getComputedStyle(g.querySelector('b')).opacity),
          rowTip: row.title, weekTip: groups[1]?.title || '' };
      });
    })()`);
    const staleRows = facts.stale.filter((r) => r.stale);
    const freshRows = facts.stale.filter((r) => !r.stale && r.weeklyPct != null);
    if (!staleRows.length) problems.push('no stale meter row to check (expected the copied old readings to be stale)');
    if (freshPlan && !freshRows.some((r) => r.id === freshPlan.id)) problems.push(`the re-stamped plan ${freshPlan.id} is not fresh`);
    for (const r of facts.stale) {
      r.texts.forEach((text, i) => {
        const known = text !== '--';
        const wantPlus = r.stale && known && !/^1\d\d%|^[2-9]\d\d%/.test(text);
        if (known && wantPlus !== text.endsWith('+')) problems.push(`${r.id} meter ${i} reads "${text}" (stale: ${r.stale})`);
        if (known && r.marked[i] !== r.stale) problems.push(`${r.id} meter ${i} stale mark is ${r.marked[i]}, data says ${r.stale}`);
        if (known && r.stale && Number(r.fade[i]) >= 1) problems.push(`${r.id} meter ${i} is not dimmed`);
      });
      if (r.stale && !/last read/.test(r.rowTip)) problems.push(`${r.id} row tooltip does not say when it was last read: ${r.rowTip}`);
      if (r.stale && r.weeklyPct != null && !/at least .*last read .* ago, so it may be higher now/.test(r.weekTip)) problems.push(`${r.id} weekly tooltip: ${r.weekTip}`);
      if (!r.stale && /at least|last read/.test(r.weekTip)) problems.push(`${r.id} is fresh but its tooltip reads stale: ${r.weekTip}`);
    }
    shots.push(await cdp.shot('1e-meters-stale-marks'));
    await cdp.eval(click('.rail-head .launch-more'));
    await waitFor(cdp, 'Boolean(document.querySelector(".plan-picker .plan-pick"))', 'the plan picker (stale marks)');
    await sleep(250);
    facts.pickerStale = await cdp.eval(`[...document.querySelectorAll('.plan-picker .plan-pick:not(.plan-pick-other)')].map((row) => ({
      id: row.dataset.plan, uses: [...row.querySelectorAll('.plan-pick-use')].map((u) => u.textContent.trim() + (u.classList.contains('stale') ? ' (dim)' : '')) }))`);
    for (const r of facts.stale) {
      const pick = facts.pickerStale.find((p) => p.id === r.id);
      if (!pick) continue;
      const shown = pick.uses.map((u) => u.replace(' (dim)', ''));
      if (JSON.stringify(shown) !== JSON.stringify(r.texts)) problems.push(`picker row ${r.id} reads ${shown.join('/')} but its meters read ${r.texts.join('/')}`);
      if (r.stale && r.texts.some((t) => t !== '--') && !pick.uses.some((u) => u.endsWith('(dim)'))) problems.push(`picker row ${r.id} is stale but not dimmed`);
    }
    shots.push(await cdp.shot('1f-plan-picker-stale-marks'));
    await cdp.eval(escape);
    await sleep(250);

    // 3. File menu: one "New <plan> session" per profile.
    await cdp.eval(click('.app-menu-btn'));
    await waitFor(cdp, 'Boolean(document.querySelector(".app-menu-dropdown"))', 'the app menu');
    facts.fileMenu = await cdp.eval(texts('.app-menu-item[data-action^="new-session:"]'));
    shots.push(await cdp.shot('2-file-menu'));
    for (const p of profiles) if (!facts.fileMenu.includes(`New ${p.label} session`)) problems.push(`File menu lacks "New ${p.label} session"`);
    await cdp.eval(click('.app-menu-backdrop'));
    await sleep(300);

    // 4. Empty-stage launch buttons.
    facts.stageSlot = await cdp.eval(`(() => {
      const row = document.querySelector('.slot-actions');
      if (!row) return null;
      const boxes = [...row.querySelectorAll('.slot-btn')].map((b) => b.getBoundingClientRect());
      const box = row.getBoundingClientRect();
      return { labels: [...row.querySelectorAll('.slot-btn')].map((b) => b.textContent.trim()),
        lines: new Set(boxes.map((b) => Math.round(b.top))).size,
        inside: boxes.every((b) => b.left >= box.left - 1 && b.right <= box.right + 1) };
    })()`);
    if (facts.stageSlot) {
      shots.push(await cdp.shot('3-empty-stage'));
      if (facts.stageSlot.labels.length !== profiles.length) problems.push(`empty stage shows ${facts.stageSlot.labels.length} launch buttons for ${profiles.length} profiles`);
      if (!facts.stageSlot.inside) problems.push('an empty-stage launch button sits outside its row');
    }

    // 5. Session configuration: the Plan picker lists every Claude plan.
    await cdp.eval(click('.rail-head .sidebar-global-new'));
    await waitFor(cdp, 'Boolean(document.querySelector(".new-session-popover .config-account"))', 'the Session configuration Plan picker');
    facts.planPicker = await cdp.eval(`(() => {
      const box = document.querySelector('.config-account').getBoundingClientRect();
      const buttons = [...document.querySelectorAll('.config-account button')];
      return { labels: buttons.map((b) => b.textContent.trim()),
        inside: buttons.every((b) => { const r = b.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1 && r.bottom <= box.bottom + 1; }),
        truncated: buttons.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent.trim()) };
    })()`);
    shots.push(await cdp.shot('4-session-config-plan-picker'));
    if (facts.planPicker.labels.length !== claudeProfiles.length) problems.push(`Plan picker shows ${facts.planPicker.labels.length} Claude plans, config has ${claudeProfiles.length}`);
    if (!facts.planPicker.inside || facts.planPicker.truncated.length) problems.push(`Plan picker geometry: ${JSON.stringify(facts.planPicker)}`);
    // 5'. The plan its maker verified for security work (2026-12-29): one shield per such plan, one line that says what it
    // means once it is picked, its own models in the list, and Mythos gone again when another plan is picked.
    const verified = (await Promise.all(claudeProfiles.map(async (p) => ({ ...p, own: await readPlanModels(p.configHome) })))).filter((p) => p.own.access);
    if (verified.length) {
      const pickPlan = (label) => cdp.eval(`(() => { const b = [...document.querySelectorAll('.config-account button')].find((x) => x.textContent.trim().endsWith(${JSON.stringify(label)})); b?.click(); return Boolean(b); })()`);
      const [plan] = verified;
      const other = claudeProfiles.find((p) => !verified.some((q) => q.id === p.id));
      await pickPlan(plan.label);
      await sleep(400);
      shots.push(await cdp.shot('4c-verified-plan'));
      facts.access = await cdp.eval(`({ marks: [...document.querySelectorAll('.config-account .plan-access')].map((m) => m.title), note: document.querySelector('.config-account + .cap-note')?.textContent || null })`);
      if (facts.access.marks.length !== verified.length) problems.push(`${facts.access.marks.length} plans carry the shield, ${verified.length} are verified`);
      if (!facts.access.note?.startsWith(plan.own.access)) problems.push(`the verified plan's line reads "${facts.access.note}"`);
      facts.configShields = await cdp.eval(shieldsOff('.config-account'));
      await cdp.eval(click('.model-select'));
      await waitFor(cdp, 'Boolean(document.querySelector(".model-select-row"))', 'the model list');
      shots.push(await cdp.shot('4d-verified-models'));
      facts.accessModels = await cdp.eval(texts('.model-select-row'));
      if (!facts.accessModels.some((row) => /^Mythos/.test(row))) problems.push('the verified plan is not offered Mythos');
      await cdp.eval(`[...document.querySelectorAll('.model-select-row')].find((row) => /^Mythos/.test(row.textContent))?.click(); true`);
      await sleep(200);
      facts.accessPicked = await cdp.eval(texts('.model-select-val'));
      if (other) {
        await pickPlan(other.label);
        await sleep(400);
        facts.accessLeft = await cdp.eval(`({ model: document.querySelector('.model-select-val')?.textContent, note: Boolean(document.querySelector('.config-account + .cap-note')) })`);
        shots.push(await cdp.shot('4e-another-plan'));
        if (/Mythos/.test(facts.accessLeft.model) || facts.accessLeft.note) problems.push(`after picking ${other.label}: ${JSON.stringify(facts.accessLeft)}`);
      }
    }
    await cdp.eval(escape);
    await sleep(300);
    if (await cdp.eval('Boolean(document.querySelector(".new-session-popover"))')) {
      await cdp.eval(click('.new-session-popover .cap-close, .new-session-popover [aria-label="Close"], .menu-backdrop'));
      await sleep(300);
    }

    // 5a. A plan's letter typed in the open picker starts that plan (the rail head is not immediate,
    // so the Session configuration window opens on it), and that plan becomes the "+" plan.
    // The newest plan whose letter no other Claude plan shares: a shared letter
    // starts the FIRST plan that has it (planForKey in renderer/profiles.cjs), by design.
    const letterCount = (l) => claudeProfiles.filter((q) => String(q.letter).toUpperCase() === String(l).toUpperCase()).length;
    const typed = [...claudeProfiles].reverse().find((p) => letterCount(p.letter) === 1) || claudeProfiles[claudeProfiles.length - 1];
    await cdp.eval(click('.rail-head .launch-more'));
    await waitFor(cdp, 'Boolean(document.querySelector(".plan-picker .plan-pick"))', 'the plan picker (letter)');
    await sleep(300);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: typed.letter.toLowerCase(), code: `Key${typed.letter}`, text: typed.letter.toLowerCase(), windowsVirtualKeyCode: typed.letter.charCodeAt(0) });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: typed.letter.toLowerCase(), code: `Key${typed.letter}`, windowsVirtualKeyCode: typed.letter.charCodeAt(0) });
    await waitFor(cdp, 'Boolean(document.querySelector(".new-session-popover .config-account button.active"))', 'the Session configuration window from a typed letter');
    await sleep(500);
    facts.typedLetter = await cdp.eval(`({ typed: ${JSON.stringify(typed.letter)}, active: document.querySelector('.config-account button.active')?.textContent.trim() || null, picker: Boolean(document.querySelector('.plan-picker')) })`);
    shots.push(await cdp.shot(`4a-typed-${typed.letter}-session-config`));
    if (!facts.typedLetter.active || !facts.typedLetter.active.includes(typed.label)) problems.push(`typing ${typed.letter} opened the window on "${facts.typedLetter.active}", want ${typed.label}`);
    if (facts.typedLetter.picker) problems.push('the picker stayed open after a letter started a plan');
    await cdp.eval(escape);
    await sleep(300);
    if (await cdp.eval('Boolean(document.querySelector(".new-session-popover"))')) {
      await cdp.eval(click('.new-session-popover .new-session-close'));
      await sleep(300);
    }
    facts.plusAfterPick = await cdp.eval("document.querySelector('.rail-head .sidebar-global-new')?.textContent.trim() || null");
    if (facts.plusAfterPick !== `+${typed.letter}`) problems.push(`after picking ${typed.letter} the + button reads "${facts.plusAfterPick}"`);
    shots.push(await cdp.shot(`4a2-plus-is-${typed.letter}-after-pick`));

    // 5b. Other (the picker's last row) opens the Session configuration window on the first other
    // provider, whose Plan picker lists that provider's plans.
    if (launch.otherProvider) {
      await cdp.eval(click('.rail-head .launch-more'));
      await waitFor(cdp, 'Boolean(document.querySelector(".plan-picker .plan-pick-other"))', 'the picker Other row');
      await cdp.eval(click('.plan-picker .plan-pick-other'));
      await waitFor(cdp, 'Boolean(document.querySelector(".new-session-popover"))', 'the Session configuration window from Other');
      await sleep(800);
      facts.otherWindow = await cdp.eval(`(() => ({
        provider: document.querySelector('.new-session-providers button.active')?.textContent.trim() || null,
        plans: [...document.querySelectorAll('.config-account button')].map((b) => b.textContent.trim()),
        active: document.querySelector('.config-account button.active')?.textContent.trim() || null,
      }))()`);
      shots.push(await cdp.shot('4b-other-session-config'));
      if (facts.otherWindow.plans.length !== otherProfiles.length) problems.push(`Other window shows ${facts.otherWindow.plans.length} plans, config has ${otherProfiles.length} ${launch.otherProvider} plans`);
      for (const p of otherProfiles) if (!facts.otherWindow.plans.some((label) => label.includes(p.label))) problems.push(`Other window lacks the ${p.label} plan`);
      await cdp.eval(escape);
      await sleep(300);
      if (await cdp.eval('Boolean(document.querySelector(".new-session-popover"))')) {
        await cdp.eval(click('.new-session-popover .new-session-close'));
        await sleep(300);
      }
    }

    for (const [name, marks] of Object.entries({ pickerShields: facts.pickerShields, configShields: facts.configShields || [], meterShields: facts.meterShields })) {
      if (marks.some((mark) => Math.abs(mark.off) > 1 || mark.gap < 3 || mark.gap > 12)) problems.push(`${name} do not stand level with the name: ${JSON.stringify(marks)}`);
    }

    // 6. The island's Plans card: every plan, grouped by provider.
    await cdp.eval("document.querySelector('.menu-backdrop')?.click(); true");
    await cdp.eval(click('[data-card=Plans]'));
    await waitFor(cdp, 'document.querySelectorAll(".plan-usage-row").length > 0', 'the Plan usage menu rows', 60_000);
    facts.planUsage = await cdp.eval(texts('.plan-usage-row .plan-usage-identity strong'));
    shots.push(await cdp.shot('5-plan-usage-menu'));
    for (const p of verified) {
      const line = await cdp.eval(`[...document.querySelectorAll('.plan-usage-row')].find((row) => row.querySelector('strong')?.textContent === ${JSON.stringify(p.label)})?.querySelector('.plan-usage-account')?.textContent || ''`);
      if (!line.endsWith(p.own.access)) problems.push(`the Plans card says "${line}" for ${p.label}`);
    }
    for (const p of claudeProfiles) if (!facts.planUsage.includes(p.label)) problems.push(`Plan usage menu lacks ${p.label}`);
    ws.close();
    failure = problems.join('; ');
  } catch (error) {
    failure = [error.message, ...problems].join('; ');
  } finally {
    try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }); } catch { /* already gone */ }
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
