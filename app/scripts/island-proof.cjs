'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cards = ['Now', 'Plans', 'New', 'Windows', 'Screen', 'Computer'];
const pictures = new Map([[956, []], [1422, []]]);
const frames = [];

function contactSheet({ nativeImage, out }, name, files, cols, width, height) {
  const stride = cols * (width + 4);
  const rows = Math.ceil(files.length / cols) * (height + 4);
  const pixels = Buffer.alloc(stride * rows * 4, 255);
  for (const [i, file] of files.entries()) {
    const image = nativeImage.createFromBuffer(fs.readFileSync(path.join(out, file + '.jpg')));
    assert.ok(!image.isEmpty(), file);
    const bitmap = image.resize({ width, height, quality: 'best' }).toBitmap();
    assert.equal(bitmap.length, width * height * 4);
    const left = i % cols * (width + 4);
    const top = Math.floor(i / cols) * (height + 4);
    for (let y = 0; y < height; y++) bitmap.copy(pixels, 4 * ((top + y) * stride + left), 4 * y * width, 4 * (y + 1) * width);
  }
  const sheet = nativeImage.createFromBitmap(pixels, { width: stride, height: rows });
  fs.writeFileSync(path.join(out, name + '.jpg'), sheet.toJPEG(94));
}

function sheets(h) {
  const prefix = process.argv.includes('--reading') ? 'reading-' : '';
  for (const [width, names] of pictures) {
    assert.equal(names.length, 16);
    const pairs = names.slice(0, 8).flatMap((name, i) => [name, names[i + 8]]);
    contactSheet(h, prefix + 'island-' + width, pairs, 2, width, width === 956 ? 574 : 889);
  }
  contactSheet(h, prefix + 'island-frames', frames, 8, 346, 270);
}

// Seek the real CSS and Web Animations timelines. Capturing a frame is
// slower than a display tick and must never be in the timing measurement.
async function strip({ run, send, out, prefix, nativeImage }, name, action) {
  await run('(async () => {' + action + '; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));' +
    'window.transitions = document.querySelector(".island-body").getAnimations({subtree:true});' +
    'for(const a of transitions) a.pause() })()');
  assert.ok(await run('transitions.length'), name + ' missing motion');
  const x = await run('Math.round(document.querySelector(".island-slot").getBoundingClientRect().left + document.querySelector(".island-slot").offsetWidth/2 - 270)');
  for (let time = 0; time <= 280; time += 40) {
    await run('for(const a of transitions) a.currentTime=' + time + ';void 0');
    const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 94,
      clip: { x, y: 0, width: 540, height: 422, scale: 1 } });
    const file = prefix + name + '-' + time;
    assert.ok(!nativeImage.createFromBuffer(Buffer.from(data, 'base64')).isEmpty());
    fs.writeFileSync(path.join(out, file + '.jpg'), Buffer.from(data, 'base64'));
    frames.push(file);
  }
  await run('for(const a of transitions) a.finish(); delete window.transitions; void 0');
}

async function exercise(h) {
  const { width, height, count, prefix, run, send, call, check, setup } = h;
  const ok = async code => assert.ok(await run(code), prefix + code);
  const card = name => call("press('[data-card=" + name + "]')");
  const click = selector => call('press(' + JSON.stringify(selector) + ')');
  const word = text => call('word(' + JSON.stringify(text) + ')');
  const escape = () => call("key('Escape')");
  const open = async name => { await call("key('.',true)"); await card(name); };
  const expect = async name => assert.equal(await run("document.querySelector('.needs-panel')?.ariaLabel"), name);
  const capture = async name => {
    await check(name);
    pictures.get(width).push(prefix + name);
    await ok("Array.from(document.querySelectorAll('.island-body button')).every(b => b.ariaLabel || b.textContent.trim())");
  };
  await call("document.querySelector('.ubar-input').focus();feed(0,'live')");
  await capture('rest');
  // At rest every button is there, nothing to close, and pressing one opens its card where it stands.
  await ok("document.querySelectorAll('.island-row [data-card]').length >= 6 && !document.querySelector('[aria-label=\"Close island\"]')");
  const place = () => run("document.querySelector('[data-card=Now]').getBoundingClientRect().left");
  const stood = await place();
  // The pointer goes along the row: every button stays exactly where it is.
  const spots = () => run("[...document.querySelectorAll('.island-row [data-card]')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.left * 10), Math.round(r.width * 10)]; })");
  const spread = await spots();
  for (const [left, wide] of spread) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (left + wide / 2) / 10, y: 28 });
    await h.pause(60);
    assert.deepEqual(await spots(), spread, 'the row moved under the pointer');
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: width / 2, y: height - 200 });
  await card('Now');
  await expect('Now');
  assert.ok(Math.abs(await place() - stood) < 1, 'the buttons moved when a card opened');
  await ok("document.activeElement.matches('.ubar-input')");
  await escape();
  await ok("!document.querySelector('.needs-panel') && !document.querySelector('[aria-label=\"Close island\"]')");
  await call("key('.',true)");
  await capture('row');
  await escape();
  await ok("document.activeElement.matches('.ubar-input')");
  // A question is said in the same row, and its answers stand in the Now card.
  await call("ask(1)");
  assert.match(await run("document.querySelector('.island-row').innerText + document.querySelector('[data-card=Now]').title"), /needs you/i);
  for (const name of cards) {
    await card(name);
    await expect(name);
    await capture(name);
    await ok("document.activeElement.matches('.ubar-input')");
  }
  await call("disk(58);ask(0)");
  await expect('Computer');
  await ok("document.querySelector('.island-pending').textContent.includes('58 GB')");
  await click('[aria-label="Next card"]');
  await expect('Now');
  await click('[aria-label="Previous card"]');
  await expect('Computer');
  await call("document.querySelector('.island-row').dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaX:-60}))");
  await expect('Screen');
  await call("for(const x of [50,120]) document.querySelector('.island-row').dispatchEvent(new PointerEvent(x===50?'pointerdown':'pointermove',{buttons:1,bubbles:true,clientX:x}))");
  await expect('Windows');
  await click('[aria-label="Close island"]');
  await ok("document.querySelector('.island-row').innerText.includes('58 GB')");
  await word('Computer');
  await expect('Computer');
  await ok("document.querySelector('.needs-panel').innerText.includes('16 sessions')");
  await ok("document.querySelector('.needs-panel').innerText.includes('Running since')");
  await word('Updates');
  await ok("!!document.querySelector('.updates-menu')");
  await click('[aria-label="Close CLI updates"]');
  await call("disk(88);feed(0);document.querySelector('.ubar-input').focus();key('.',true)");
  await ok("document.activeElement.dataset.card==='Computer'");
  await call("key('ArrowRight')");
  await ok("document.activeElement.dataset.card==='Now'");
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
    ...(type === 'keyDown' && { text: '\r' }) });
  await h.pause(350);
  await expect('Now');
  await call("key('ArrowLeft')");
  await expect('Computer');
  await escape();
  await ok("!!document.querySelector('.island-row') && !document.querySelector('.needs-panel')");
  await escape();
  await ok("document.activeElement.matches('.ubar-input')");
  await call("ask(1)");
  await call("key('.',true)");
  await ok("document.activeElement.dataset.card==='Now'");
  await card('Now');
  await click('.needs-panel .needs-answers button:last-child');
  await ok("answer.id==='ask-0'");
  await call("ask(0);document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
  await ok("!document.querySelector('.needs-panel') && !document.querySelector('[aria-label=\"Close island\"]')");

  // A card opens, slides and closes, at each window count. The taller viewport
  // uses the same short Screen card so the crop includes the full shape.
  await call("key('.',true)");
  await strip(h, 'down', "press('[data-card=Screen]')");
  await strip(h, 'slide', "press('[data-card=Windows]')");
  await strip(h, 'up', "key('Escape')");
  await escape();
  // Both heights are read in the page, two frames apart: a busy machine must not decide this.
  const [halfway, resumed] = await run("(async()=>{const w=()=>document.querySelector('.island-body').offsetHeight,f=()=>new Promise(requestAnimationFrame);" +
    "press('[data-card=Screen]');await new Promise(r=>setTimeout(r,80));const a=w();key('Escape');await f();await f();return [a,w()]})()");
  assert.ok(halfway > 50 && resumed > 50 && Math.abs(halfway - resumed) < 90, 'an interrupted card must continue from its current size: ' + halfway + ' ' + resumed);
  await h.pause(340);
  await open('New');
  await call("press('[data-card=Screen]')", 70);
  await card('Windows');
  await expect('Windows');
  await ok("!document.querySelector('.island-body [inert]')");
  await click('[aria-label="Close island"]');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await call("key('.',true)", 60);
  await call("press('[data-card=Screen]')", 60);
  await ok("document.querySelector('.island-body').getAnimations({subtree:true}).length===0");
  await click('[aria-label="Close island"]');
  await send('Emulation.setEmulatedMedia', { features: [] });

  await click('.search-toggle');
  await ok("!!document.querySelector('.jp-panel')");
  await escape();
  await open('Plans');
  await ok("document.querySelectorAll('.plan-usage-window').length===4 && [...document.querySelectorAll('.plan-usage-reset')].every(e=>e.textContent.includes('resets'))");
  const before = await run('refreshes');
  await word('Refresh');
  assert.equal(await run('refreshes'), before + 1);
  for (const mode of await run("[...document.querySelectorAll('[data-lean]')].map(b=>b.dataset.lean)")) {
    await click('[data-lean="' + mode + '"]');
    assert.equal(await run('lean'), mode);
    assert.equal(await run("document.querySelector('[data-lean][aria-checked=true]').dataset.lean"), mode);
  }
  await click('.plan-usage-row:last-child .island-plan-hit');
  await word('Move this session here');
  await word('Confirm move');
  await ok("moved.id==='example-0' && moved.movePlan.confirmed && moved.detectedHome==='second' && moved.movePlan.fromHome==='test'");
  const launch = async (folder, account) => {
    const item = await run('launches.at(-1)');
    assert.deepEqual([item.folder, item.account, item.model], [folder, account, 'standard']);
    await ok("document.querySelector('.win2.sel').dataset.sessionId==='pane:started-'+launches.length");
  };
  await open('Plans');
  await click('.plan-usage-row:last-child .island-plan-hit');
  await word('New session here');
  await launch('C:/example', 'second');
  await setup(width, height, count);
  for (const project of ['Maps', 'Harbor', 'Routes', 'Drawing', 'Guide', 'Labels']) {
    await open('New');
    const folder = 'C:/example/' + project;
    await click('.island-command[title="' + folder + '"]');
    await launch(folder, 'test');
  }
  await open('New');
  await word('Choose');
  await ok("!!document.querySelector('.config-modal')");
  await setup(width, height, count);
  await open('Windows');
  for (const n of [1, 2, 4, 9, 16]) {
    await click('[aria-label="Grid of ' + n + '"]');
    assert.equal(await run("document.querySelectorAll('.grid4 .win2').length && [...document.querySelectorAll('.grid4 .win2')].filter(e=>e.offsetWidth).length"), n);
    assert.equal(await run("document.querySelectorAll('.win2[data-session-id]').length"), count);
  }
  await word('Fit open windows');
  assert.equal(await run("document.querySelectorAll('.grid4 .win2').length"), count);
  for (const layout of ['focus', 'columns', 'board', 'tiles']) {
    await click('.needs-panel [data-layout=' + layout + ']');
    assert.equal(await run("document.querySelector('.grid4').dataset.layout"), layout);
    assert.equal(await run("document.querySelectorAll('.win2[data-session-id]').length"), count, 'every window stays open');
  }
  const windows = () => run("[...document.querySelectorAll('.win2[data-session-id]')].map(e=>e.dataset.sessionId).sort()");
  const original = await windows();
  await word('Keep only');
  assert.deepEqual(await windows(), ['example-0']);
  await open('Windows');
  await word('Bring back');
  assert.deepEqual(await windows(), original);
  await call("feed(0,'live');for(let i=1;i<" + count + ";i++)feed(i)");
  await open('Windows');
  await word('Close finished');
  assert.deepEqual(await windows(), ['example-0']);
  await call("ask(1)");
  await open('Windows');
  await word('Open all');
  assert.deepEqual(await windows(), ['example-0', 'example-1']);
  await call('ask(0)');
  await open('Screen');
  for (const theme of ['reading', 'default']) {
    await click('[data-look=' + theme + ']');
    assert.equal(await run('document.documentElement.dataset.harborTheme || "default"'), theme);
    assert.equal(await run('window.saved.theme'), theme);
  }
  for (const text of ['Smaller', 'Larger', 'Normal']) await word(text);
  assert.deepEqual(await run('changes'), ['zoom-out', 'zoom-in', 'zoom-reset']);
  for (const state of [true, false]) {
    await word('Leave Harbor');
    assert.equal(await run('saved.contentProtection'), state);
  }
  await word('Preferences');
  await ok("!!document.querySelector('.prefs-panel')");
  await click('.prefs-panel .help-close');
  await open('Screen');
  await word('Quick guide');
  await ok("!!document.querySelector('[aria-label=\"Quick guide\"] .help-panel')");
  await click('.help-close');
  await open('Screen');
  await word('Hide contents');
  await ok("!document.querySelector('.island-body') && document.documentElement.dataset.hide==='others'");
  await call("key('F8')");
  await call("key('F8')");
  await call("connection({error:'offline'})");
  await open('Computer');
  await word('Reconnect');
  await ok("retried && !document.querySelector('[data-degraded]')");
  await call("clearUpdates()");
  await ok("!document.querySelector('.updates-chip')");
  await word('Updates');
  await ok("checkedForUpdates && document.querySelector('.needs-panel').innerText.includes('Last checked')");
  await card('Screen');
  await call('window.failDetails=true');
  await card('Computer');
  await ok("document.querySelector('.needs-panel').innerText.includes('Service unavailable')");
  await call('window.failDetails=false');
  await word('Service unavailable');
  await ok("document.querySelector('.needs-panel').innerText.includes('16 sessions')");
  await card('Now');
  await call('window.hasWorker=true;model(16)');
  await click('.workers-menu-close');
  await click('.workers-menu-close');
  await ok('!closedWorker.force');
  await word('Force close');
  await ok("closedWorker.force && !document.querySelector('.workers-menu-close')");
  await call('window.hasWorker=true;model(16)');
  await click('.workers-menu-open');
  await ok("document.querySelector('.win2.sel').dataset.sessionId==='example-15'");
  await open('Now');
  await click('.needs-open');
  await ok("!document.querySelector('.needs-panel')");
}

// Only the renderer changes in this comparison. Both builds use the same
// transcript provider and a fresh parser. No capture or text logging here.
async function measure({ run, call, setup, out }, dist) {
  const baseline = dist === 'dist-island-5c084978';
  for (const [width, height] of [[956, 574], [1422, 889]]) {
    await setup(width, height, 16, 3500);
    await call("for(let i=0;i<4;i++)feed(i,'live')");
    const timing = await run('(' + frameCost.toString() + ')(' + baseline + ')');
    assert.equal(timing.windows, 16);
    assert.ok(timing.writes >= 16 && timing.samples > 10);
    console.log('motion', dist, width, timing);
    if (!baseline && timing.max > 32) process.exitCode = 1;
  }
  const file = process.env.HARBOR_ISLAND_LARGEST;
  if (!file) throw Error('Set HARBOR_ISLAND_LARGEST to the same large transcript for each paired run');
  await setup(1422, 889, 2);
  const { createTranscriptProvider, clearPrefixSeedCache } = require('../src/main/providers/transcript.js');
  clearPrefixSeedCache();
  const provider = createTranscriptProvider({
    contextCacheDir: out, getSessionMeta: async () => ({ path: file }),
    watchFactory: () => ({ on() {}, close() {} }),
  });
  try {
    let data;
    provider.emitter.on('update', update => {
      if (update.replace) data = { blocks: update.replace, header: update.header };
    });
    const start = performance.now();
    assert.ok((await provider.open('example-0')).ok && data?.blocks.length);
    const parsed = performance.now();
    const painted = await run('(' + showTranscript.toString() + ')(' + JSON.stringify(data) + ')');
    assert.ok(painted);
    console.log('largest open', dist, { bytes: fs.statSync(file).size, parseMs: parsed - start, openMs: performance.now() - start });
  } finally {
    provider.closeAll();
  }
}

async function showTranscript(data) {
  const node = document.querySelector('.win2.sel');
  const before = node.innerText;
  window.__setTranscriptForTest('example-0', data);
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  return node.innerText !== before;
}

async function frameCost(baseline) {
  const intervals = [];
  const steps = baseline ? [() => key('.', true), () => key('Escape')] : [
    () => key('.', true), () => press('[data-card=Now]'), () => press('[data-card=Plans]'),
    () => press('[data-card=New]'), () => press('[data-card=Windows]'), () => press('[data-card=Screen]'),
    () => press('[data-card=Computer]'), () => key('Escape'), () => key('Escape'),
  ];
  let previous, writes = 0;
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  let writeAt = 0;
  previous = await frame();
  for (const act of steps) {
    const start = previous;
    act();
    do {
      if (previous >= writeAt) {
        window.streaming = ++writes;
        for (let i = 0; i < 4; i++) feed(i, 'live');
        writeAt = previous + 75;
      }
      const now = await frame();
      intervals.push(now - previous);
      previous = now;
    } while (previous - start < 340);
  }
  return { windows: document.querySelectorAll('.win2[data-session-id]').length,
    writes: writes * 4, max: Math.max(...intervals), samples: intervals.length, over32: intervals.filter(ms => ms > 32).length };
}

module.exports = { exercise, sheets, measure };
