import React, { useEffect, useState } from 'react';

// THE COMPUTER'S THREE GAUGES, TOP RIGHT: processor, RAM and commit.
//
// Commit came first (2026-09-05): Windows kills a session at the COMMIT limit (RAM plus page file, promised not
// touched), and the two disagreed by 30 GB on the night it shipped. But commit can be fine while RAM is nearly full
// and everything crawls, so RAM and the processor stand beside it since 2027-01-01. Main samples commit every 30 s
// and the other two every 3 s (providers/system-memory.js, system-load.js).
//
// Red: RAM at 90% (Microsoft's own line: under 10% available is a warning), the processor at 90% over the last 30
// seconds (one busy moment is what it is for), commit at 85%, where main sends its notice.

export function formatGB(mb) {
  return Number.isFinite(mb) ? `${(mb / 1024).toFixed(mb >= 10 * 1024 ? 0 : 1)} GB` : '?';
}

function subscribe(listener) {
  let alive = true;
  const hear = (s) => { if (alive && s) listener(s); };
  window.harbor.systemMemory?.get?.().then(hear).catch(() => {});
  const off = window.harbor.systemMemory?.onUpdate?.(hear) || (() => {});
  return () => { alive = false; off(); };
}

// The 30 s sample (commit, disk). A push that only moved processor or RAM keeps the one we have, so the title bar
// and its cards are not drawn again for it.
export function useMemory() {
  const [sample, setSample] = useState(null);
  useEffect(() => subscribe((s) => {
    if (s.commitLimitMB) setSample((was) => (s.at && was?.at === s.at ? was : s));
  }), []);
  return sample;
}

function useLoad() {
  const [load, setLoad] = useState(null);
  useEffect(() => subscribe((s) => { if (s.load) setLoad(s.load); }), []);
  return load;
}

function Gauge({ name, pct, tone = 'ok', says }) {
  if (!Number.isFinite(pct)) return null;
  const whole = Math.round(pct);
  return (
    <span className={`mem-chip tone-${tone}`} title={[...says, 'Click to see what your agents have running.'].filter(Boolean).join('\n')} role="img" aria-label={`${name} ${whole} percent`} data-gauge={name}>
      <span className="mem-donut" style={{ background: `conic-gradient(currentColor ${Math.max(2, Math.min(100, pct))}%, rgba(255,255,255,.12) 0)` }}><span /></span>
      <span className="mem-label"><em>{name}</em><b>{whole}%</b></span>
    </span>
  );
}

export function MachineGauges({ sample }) {
  const load = useLoad();
  const ram = Number.isFinite(load?.ramPct) ? load : sample?.physTotalMB
    ? { ramUsedMB: sample.physUsedMB, ramTotalMB: sample.physTotalMB, ramPct: (sample.physUsedMB / sample.physTotalMB) * 100 } : null;
  const span = load?.cpuSpanPct;
  const commit = sample?.commitPct;
  return (
    <button type="button" className="machine" aria-label="What is using this computer"
      onClick={() => window.dispatchEvent(new Event('harbor-open-computer'))}>
      <Gauge name="CPU" pct={load?.cpuPct} tone={span >= 90 ? 'danger' : 'ok'} says={[
        `Processor: ${Math.round(load?.cpuPct)}% busy`,
        Number.isFinite(span) && `Last 30 seconds: ${Math.round(span)}%`,
      ]} />
      <Gauge name="RAM" pct={ram?.ramPct} tone={ram?.ramPct >= 90 ? 'danger' : 'ok'} says={[
        `RAM: ${formatGB(ram?.ramUsedMB)} of ${formatGB(ram?.ramTotalMB)} in use`,
        'When it runs out, programs move to disk and everything slows down.',
      ]} />
      <Gauge name="Commit" pct={commit} tone={commit >= 85 ? 'danger' : commit >= 75 ? 'warn' : 'ok'} says={[
        `Commit: ${formatGB(sample?.commitUsedMB)} of ${formatGB(sample?.commitLimitMB)}`,
        'Memory promised to programs, in RAM and the page file.',
        'At 100% programs fail and sessions stop.',
      ]} />
    </button>
  );
}
