// node show.mjs <run.json> [<run.json> ...]: the middle of the runs, per way of drawing the pulse.
import fs from 'node:fs';
const runs = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
const mid = (v) => { const s = v.filter((x) => x != null).sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };
console.log(`screen ${runs.map((r) => r.hz).join(', ')} Hz, Electron ${runs[0].electron}, Chrome ${runs[0].chrome}, reduced motion ${runs[0].reducedMotion}, ${runs.length} runs`);
const names = [...new Set(runs.flatMap((r) => r.rows.map((x) => x.variant)))];
const table = Object.fromEntries(names.map((v) => {
  const rows = runs.flatMap((r) => r.rows.filter((x) => x.variant === v && !(v.startsWith('smooth') && x.running === 0)));
  const m = (k) => +mid(rows.map((x) => x[k])).toFixed(1);
  const cores = rows.map((x) => +(x.pagePct + x.gpuProcessPct).toFixed(1));
  return [v, { 'drawn/s': m('drawnPerSec'), 'woken, not drawn/s': m('wokenNotDrawnPerSec'), 'page frames/s': m('mainFramesPerSec'), '% of one core': +mid(cores).toFixed(1), range: `${Math.min(...cores)} to ${Math.max(...cores)}`, 'chip 3D %': +mid(rows.map((x) => x.chip3dPct)).toFixed(2), runs: rows.length }];
}));
if (process.env.MD) for (const [v, r] of Object.entries(table)) console.log(`${v} | drawn/s ${Math.round(r['drawn/s'])} | woken, not drawn/s ${Math.round(r['woken, not drawn/s'])} | page frames/s ${Math.round(r['page frames/s'])} | ${r['% of one core']}% of one core (${r.range}) | chip ${r['chip 3D %']}% | ${r.runs} run${r.runs > 1 ? 's' : ''}`);
else console.table(table);
