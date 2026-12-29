// What does a pulsing status dot cost? Runs in Harbor's own Electron, in a window that is born
// far off every screen, never focused and never in the taskbar.
//   electron main.js --out=<file.json> [--reverse] [--seconds=5]
// For each way of drawing the pulse: frames drawn per second (from Chromium's own trace), frames
// woken but not drawn, processor time of the page and of the graphics process, and the graphics
// chip's 3D use for that process (sampled by gpu-sample.ps1 for the whole run).
const { app, BrowserWindow, contentTracing } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const OUT = arg('out', path.join(os.tmpdir(), 'pulse.json'));
const SECONDS = Number(arg('seconds', 4));
const REVERSE = process.argv.includes('--reverse');
// What an earlier run could not delete while it was closing.
for (const old of fs.readdirSync(os.tmpdir()).filter((n) => /^pulse-test-\w{6}$/.test(n))) fs.rmSync(path.join(os.tmpdir(), old), { recursive: true, force: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-test-'));
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

// Also there: beat-66, color-8, svg-8, apng-8 (--only=color-8,svg-8).
const VARIANTS = arg('only', 'still,smooth-1,smooth-8,smooth-66,duty-8,steps24-8,steps24-66,steps10-8,beat-8,beatsteps-8,tick12-8,tick24-8,hidden-8').split(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cpu = () => Object.fromEntries(app.getAppMetrics()
  .filter((m) => m.type === 'Tab' || m.type === 'GPU')
  .map((m) => [m.type, m.cpu.cumulativeCPUUsage]));

async function trace(ms) {
  const names = {};
  await contentTracing.startRecording({ included_categories: ['cc', 'viz', 'benchmark', 'blink', 'devtools.timeline'] });
  await sleep(ms);
  const file = await contentTracing.stopRecording(path.join(profile, 'trace.json'));
  for (const e of JSON.parse(fs.readFileSync(file, 'utf8')).traceEvents) {
    if (e.ph === 'E' || e.ph === 'e' || e.ph === 'f') continue;
    names[e.name] = (names[e.name] || 0) + 1;
  }
  fs.rmSync(file, { force: true });
  return names;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    x: -6400, y: 100, width: 2400, height: 1500, show: false, frame: false, skipTaskbar: true, focusable: false,
    backgroundColor: '#0b0e12', webPreferences: { backgroundThrottling: false },
  });
  await win.loadFile(path.join(__dirname, 'page.html'), process.argv.includes('--heavy') ? { search: 'heavy' } : {});
  win.showInactive();
  await sleep(1500);
  const gpuPid = app.getAppMetrics().find((m) => m.type === 'GPU').pid;
  const gpuFile = path.join(profile, 'gpu.txt');
  const sampler = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'gpu-sample.ps1'), '-ProcessId', String(gpuPid), '-Out', gpuFile], { windowsHide: true, stdio: 'ignore' });
  const hz = await win.webContents.executeJavaScript('rate()');
  const reducedMotion = await win.webContents.executeJavaScript("matchMedia('(prefers-reduced-motion: reduce)').matches");
  const rows = [];
  for (const variant of REVERSE ? [...VARIANTS].reverse() : VARIANTS) {
    const running = await win.webContents.executeJavaScript(`show(${JSON.stringify(variant)})`);
    await sleep(500);
    const from = Date.now();
    const before = cpu();
    await sleep(SECONDS * 1000);
    const after = cpu();
    const to = Date.now();
    const names = process.argv.includes('--no-trace') ? {} : await trace(1500);
    const pct = (k) => +(((after[k] - before[k]) / ((to - from) / 1000)) * 100).toFixed(2);
    rows.push({
      variant, running, runningLater: await win.webContents.executeJavaScript('({ animations: document.getAnimations().length, ...pulseState() })'), from, to, pagePct: pct('Tab'), gpuProcessPct: pct('GPU'),
      drawnPerSec: (names['DirectRenderer::DrawFrame'] || 0) / 1.5,
      wokenNotDrawnPerSec: (names.EarlyOut_NoDamage || 0) / 1.5,
      beginImplPerSec: (names['Scheduler::BeginImplFrame'] || 0) / 1.5,
      mainFramesPerSec: (names['WebFrameWidgetImpl::BeginMainFrame'] || names['ThreadProxy::BeginMainFrame'] || names.BeginMainThreadFrame || 0) / 1.5,
    });
  }
  sampler.kill();
  const samples = fs.existsSync(gpuFile) ? fs.readFileSync(gpuFile, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/).map((l) => l.split(' ').map(Number)) : [];
  for (const r of rows) {
    const mine = samples.filter(([t]) => t > r.from + 700 && t <= r.to);
    r.chip3dPct = mine.length ? +(mine.reduce((a, [, v]) => a + v, 0) / mine.length).toFixed(2) : null;
    r.chipSamples = mine.length;
  }
  fs.writeFileSync(OUT, JSON.stringify({ hz, reducedMotion, electron: process.versions.electron, chrome: process.versions.chrome, reverse: REVERSE, seconds: SECONDS, rows }, null, 1));
  win.destroy();
  app.on('quit', () => fs.rmSync(profile, { recursive: true, force: true }));
  app.quit();
});
setTimeout(() => app.exit(9), 170000).unref();
