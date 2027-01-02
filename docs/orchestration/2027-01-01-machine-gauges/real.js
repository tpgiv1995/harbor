'use strict';
// The real readers inside Electron's main process, no window: figures beside Windows' own counters, and their cost.
// Run with Node. It starts Electron itself, hidden, and only when everything Electron needs is there: a missing file
// makes Electron show an error box on the screen (2027-01-01).
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const app5 = path.resolve(__dirname, '../../../app');
const out = path.join(__dirname, 'real.txt');
const readers = path.join(app5, 'src/main/providers/system-load.js');

if (!process.versions.electron) {
  const electron = path.join(app5, 'node_modules/electron/dist/electron.exe');
  for (const file of [electron, readers, __filename]) if (!fs.existsSync(file)) throw Error('missing: ' + file);
  fs.writeFileSync(out, '');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const { status } = spawnSync(electron, [__filename], { windowsHide: true, stdio: 'ignore', timeout: 70000, env });
  console.log('exit ' + status + '\n' + fs.readFileSync(out, 'utf8'));
} else {
  const { app, dialog } = require('electron');
  dialog.showErrorBox = (title, text) => { fs.appendFileSync(out, title + ' ' + text + '\n'); app.exit(1); };
  app.setPath('userData', path.join(__dirname, 'profile'));
  const say = (line) => fs.appendFileSync(out, line + '\n');
  app.whenReady().then(async () => {
    const load = require(readers).createLoadReader();
    const script = "$c = Get-Counter '\\Processor Information(_Total)\\% Processor Time','\\Memory\\Available MBytes' -SampleInterval 3 -MaxSamples 7; "
      + "$c | ForEach-Object { '{0:N1} {1}' -f $_.CounterSamples[0].CookedValue, [int]$_.CounterSamples[1].CookedValue }";
    const windows = new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, encoding: 'utf8', timeout: 40000 }, (e, text) => resolve(e ? String(e) : text)));
    const ours = [];
    load.read();
    for (let i = 0; i < 9; i += 1) { await new Promise((r) => setTimeout(r, 3000)); ours.push(load.read()); }
    say('ours (busy %, MB available):    ' + ours.map((o) => o.cpuPct + ' ' + (o.ramTotalMB - o.ramUsedMB)).join(' | '));
    say('Windows (busy %, MB available): ' + (await windows).trim().split(/\r?\n/).join(' | '));
    const t = performance.now();
    for (let i = 0; i < 300; i += 1) load.read();
    say('one look: ' + ((performance.now() - t) / 300).toFixed(3) + ' ms');
    app.exit(0);
  }).catch((e) => { say(e.stack); app.exit(1); });
}
