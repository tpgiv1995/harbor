'use strict';

// Processor, RAM and commit as the title bar's mark and the Computer card show them (MachineGauges.jsx).
//
// Commit came first (2026-09-05): Windows kills a session at the COMMIT limit (RAM plus page file, promised not
// touched), and the two disagreed by 30 GB on the night it shipped. But commit can be fine while RAM is nearly full
// and everything crawls, so RAM and the processor stand beside it.
//
// Red: RAM at 90% (Microsoft's own line: under 10% available is a warning), the processor at 90% over the last 30
// seconds (one busy moment is what it is for), commit at 85%, where main sends its notice.

function formatGB(mb) {
  return Number.isFinite(mb) ? `${(mb / 1024).toFixed(mb >= 10 * 1024 ? 0 : 1)} GB` : '?';
}

const amount = (used, total) => (Number.isFinite(used) && Number.isFinite(total) ? `${formatGB(used).replace(/ GB$/, '')} of ${formatGB(total)}` : '');

function levels(sample, load) {
  const ram = Number.isFinite(load?.ramPct) ? load : sample?.physTotalMB
    ? { ramUsedMB: sample.physUsedMB, ramTotalMB: sample.physTotalMB, ramPct: (sample.physUsedMB / sample.physTotalMB) * 100 } : null;
  const commit = sample?.commitPct;
  return [
    { name: 'CPU', pct: load?.cpuPct, tone: load?.cpuSpanPct >= 90 ? 'danger' : 'ok',
      of: Number.isFinite(load?.cpuSpanPct) ? `${Math.round(load.cpuSpanPct)}% over 30 seconds` : '',
      says: 'How busy the processor is.' },
    { name: 'RAM', pct: ram?.ramPct, tone: ram?.ramPct >= 90 ? 'danger' : 'ok', of: amount(ram?.ramUsedMB, ram?.ramTotalMB),
      says: 'When it runs out, programs move to disk and everything slows down.' },
    { name: 'Commit', pct: commit, tone: commit >= 85 ? 'danger' : commit >= 75 ? 'warn' : 'ok', of: amount(sample?.commitUsedMB, sample?.commitLimitMB),
      says: 'Memory promised to programs, in RAM and the page file. At 100% programs fail and sessions stop.' },
  ].filter(({ pct }) => Number.isFinite(pct)).map((level) => ({ ...level, pct: Math.round(Math.max(0, Math.min(100, level.pct))) }));
}

// One name at most beside the bars: what does the most harm first.
function loudest(all) {
  return ['Commit', 'RAM', 'CPU'].map((name) => all.find((level) => level.name === name && level.tone === 'danger')).find(Boolean) || null;
}

module.exports = { formatGB, levels, loudest };
