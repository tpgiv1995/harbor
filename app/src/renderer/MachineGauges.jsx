import React, { useEffect, useState } from 'react';
import { levels, loudest } from './machine-levels.cjs';

// HOW FULL THE COMPUTER IS, IN ONE SMALL MARK, TOP RIGHT: three bars for processor, RAM and commit, always in that
// order. Three rings with three names and three figures stood here for half a day and took too much of the bar
// (2027-01-01). Bars and not nested rings: at this size rings take several times as long to read. What is nearly full
// turns red and says its name and figure beside the bars; everything else is in the tooltip and in the Computer card,
// which a click opens. Main samples commit every 30 s and the other two every 3 s (providers/system-memory.js,
// system-load.js).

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

function useLevels(sample) {
  const [load, setLoad] = useState(null);
  useEffect(() => subscribe((s) => { if (s.load) setLoad(s.load); }), []);
  return levels(sample, load);
}

const Bar = ({ level }) => <i className={`tone-${level.tone}`} data-gauge={level.name} data-pct={level.pct} style={{ '--at': `${level.pct}%` }} />;

export function MachineGauges({ sample }) {
  const all = useLevels(sample);
  if (!all.length) return null;
  const loud = loudest(all);
  return (
    <button type="button" className="machine" aria-label={`This computer: ${all.map(({ name, pct }) => `${name} ${pct} percent`).join(', ')}`}
      title={[...all.map(({ name, pct, of }) => `${name} ${pct}%${of ? `, ${of}` : ''}`), 'Click for the browsers your agents opened.'].join('\n')}
      onClick={() => window.dispatchEvent(new Event('harbor-open-computer'))}>
      {loud && <b>{loud.name} {loud.pct}%</b>}
      <span className="machine-bars" aria-hidden="true">{all.map((level) => <Bar key={level.name} level={level} />)}</span>
    </button>
  );
}

// The same three in the Computer card, with room for their figures.
export function MachineLevels({ sample }) {
  return <div className="machine-levels">
    {useLevels(sample).map((level) => <div key={level.name} title={level.says}>
      <span>{level.name}</span>
      <Bar level={level} />
      <strong className={`tone-${level.tone}`}>{level.pct}%</strong>
      <small>{level.of}</small>
    </div>)}
  </div>;
}
