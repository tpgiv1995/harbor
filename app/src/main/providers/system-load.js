'use strict';

// PROCESSOR AND RAM FOR THE TITLE BAR (2027-01-01). Commit (system-memory.js) says when allocations fail; these two
// say why the machine is slow. Both come from calls this process makes itself: os.cpus() takes about 0.35 ms on 32
// threads and the memory call less, so no helper program is ever started for them.
//
// Processor: time the threads were busy between two looks, over all threads. That is "% Processor Time", what Task
// Manager shows on every page since Windows 11 24H2. The older "Processor Utility" weighs in the clock speed and read
// 52% where this read 24% on the same machine in the same second.
//
// RAM: in use = total minus what Windows can hand out at once (ullAvailPhys: free, zeroed and standby pages), so the
// file cache never counts as full. macOS reports its cache apart (fileBacked, purgeable); Node already counts it as
// free on Linux, where Electron does not.

const os = require('node:os');

const LOAD_INTERVAL_MS = 3000;
const SPAN = 10; // looks behind the "last 30 seconds" figure

function cpuTotals(cpus) {
  let idle = 0;
  let all = 0;
  for (const { times } of cpus || []) {
    idle += times.idle;
    all += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, all };
}

// null when no time has passed or a counter ran backwards (a thread taken away): no figure beats a wrong one.
function busyPct(from, to) {
  const all = to.all - from.all;
  const idle = to.idle - from.idle;
  if (!(all > 0) || idle < 0 || idle > all) return null;
  return Math.round((1 - idle / all) * 1000) / 10;
}

// KB in, as Electron reports it.
function ramFrom(info, availableKB) {
  const total = info?.total;
  if (!(total > 0)) return null;
  const available = Number.isFinite(availableKB) ? availableKB
    : info.free + (info.fileBacked || 0) + (info.purgeable || 0);
  if (!Number.isFinite(available)) return null;
  const used = Math.min(total, Math.max(0, total - available));
  return {
    ramUsedMB: Math.round(used / 1024),
    ramTotalMB: Math.round(total / 1024),
    ramPct: Math.round((used / total) * 1000) / 10,
  };
}

function readRam() {
  if (process.platform !== 'linux' && typeof process.getSystemMemoryInfo === 'function') {
    return ramFrom(process.getSystemMemoryInfo());
  }
  return ramFrom({ total: os.totalmem() / 1024 }, os.freemem() / 1024);
}

function createLoadReader({ cpus = os.cpus, ram = readRam } = {}) {
  let looks = [];
  return {
    read() {
      const now = cpuTotals(cpus());
      const last = looks[looks.length - 1];
      const cpuPct = last ? busyPct(last, now) : null;
      if (last && cpuPct === null) looks = [];
      const first = looks.length === SPAN ? looks[0] : null;
      looks = [...looks, now].slice(-SPAN);
      return { cpuPct, cpuSpanPct: first ? busyPct(first, now) : null, ...ram() };
    },
    // Nobody looks: the next figure starts fresh instead of averaging over the pause.
    rest() { looks = []; },
  };
}

// What the title bar writes. Two readings with the same text need no redraw.
function shown(load) {
  if (!load) return '';
  return [load.cpuPct, load.cpuSpanPct, load.ramPct, load.ramUsedMB / 1024]
    .map((n) => (Number.isFinite(n) ? Math.round(n) : '')).join();
}

module.exports = { LOAD_INTERVAL_MS, SPAN, busyPct, cpuTotals, createLoadReader, ramFrom, shown };
