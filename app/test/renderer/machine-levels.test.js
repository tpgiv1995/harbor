'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { levels, loudest } = require('../../src/renderer/machine-levels.cjs');

const SAMPLE = { commitPct: 61, commitUsedMB: 32800, commitLimitMB: 54000, physUsedMB: 21000, physTotalMB: 32000 };

test('three levels in one order, with their amounts', () => {
  const all = levels(SAMPLE, { cpuPct: 27.6, cpuSpanPct: 31, ramPct: 64.4, ramUsedMB: 42100, ramTotalMB: 65400 });
  assert.deepEqual(all.map(({ name, pct, tone, of }) => [name, pct, tone, of]),
    [['CPU', 28, 'ok', '31% over 30 seconds'], ['RAM', 64, 'ok', '41 of 64 GB'], ['Commit', 61, 'ok', '32 of 53 GB']]);
  assert.equal(loudest(all), null);
});

test('a figure nobody has is left out, and RAM falls back to the slower sample', () => {
  assert.deepEqual(levels(null, null), []);
  assert.deepEqual(levels(SAMPLE, null).map(({ name, pct }) => [name, pct]), [['RAM', 66], ['Commit', 61]]);
});

test('red is RAM at 90, commit at 85, and a processor busy for 30 seconds; one name is said, the worst first', () => {
  const red = (sample, load) => {
    const all = levels({ ...SAMPLE, ...sample }, load);
    return [all.filter((level) => level.tone === 'danger').map((level) => level.name).join(), loudest(all)?.name];
  };
  assert.deepEqual(red({}, { cpuPct: 100, cpuSpanPct: 41, ramPct: 89.9 }), ['', undefined]);
  assert.deepEqual(red({}, { cpuPct: 97, cpuSpanPct: 93, ramPct: 40 }), ['CPU', 'CPU']);
  assert.deepEqual(red({}, { cpuPct: 97, cpuSpanPct: 93, ramPct: 93 }), ['CPU,RAM', 'RAM']);
  assert.deepEqual(red({ commitPct: 86 }, { cpuPct: 97, cpuSpanPct: 93, ramPct: 93 }), ['CPU,RAM,Commit', 'Commit']);
  assert.equal(levels({ commitPct: 78 }, null)[0].tone, 'warn');
});
