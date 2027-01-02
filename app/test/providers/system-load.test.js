'use strict';
// Processor and RAM for the title bar (2027-01-01): commit can be fine while RAM is nearly full and everything crawls,
// and the title bar showed only commit.
const test = require('node:test');
const assert = require('node:assert/strict');

const { SPAN, busyPct, createLoadReader, ramFrom, shown } = require('../../src/main/providers/system-load.js');
const { createSystemMemoryProvider } = require('../../src/main/providers/system-memory.js');

// Two threads whose clocks a test moves on by hand.
function machine() {
  const threads = [0, 1].map(() => ({ times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }));
  return {
    cpus: () => structuredClone(threads),
    pass(busy, ms = 3000) {
      for (const { times } of threads) { times.user += (ms * busy) / 100; times.idle += ms - (ms * busy) / 100; }
    },
    threads,
  };
}
const ram = () => ({ ramPct: 64, ramUsedMB: 41700, ramTotalMB: 65400 });

test('the processor figure is the busy share of all threads since the last look', () => {
  const pc = machine();
  const load = createLoadReader({ cpus: pc.cpus, ram });
  assert.equal(load.read().cpuPct, null, 'one look alone says nothing');
  pc.pass(25);
  assert.equal(load.read().cpuPct, 25);
  pc.threads[0].times.user += 3000;
  pc.threads[1].times.idle += 3000;
  assert.equal(load.read().cpuPct, 50, 'one of two threads busy is half');
});

test('the 30 second figure comes only after 30 seconds, and one busy moment does not fill it', () => {
  const pc = machine();
  const load = createLoadReader({ cpus: pc.cpus, ram });
  load.read();
  for (let i = 1; i < SPAN; i += 1) { pc.pass(10); assert.equal(load.read().cpuSpanPct, null); }
  pc.pass(100);
  const spike = load.read();
  assert.equal(spike.cpuPct, 100);
  assert.equal(spike.cpuSpanPct, 19);
  for (let i = 0; i < SPAN; i += 1) { pc.pass(95); load.read(); }
  pc.pass(95);
  assert.equal(load.read().cpuSpanPct, 95);
});

test('a counter that ran backwards gives no figure, and the next look starts fresh', () => {
  assert.equal(busyPct({ idle: 50, all: 100 }, { idle: 50, all: 100 }), null);
  assert.equal(busyPct({ idle: 50, all: 100 }, { idle: 20, all: 200 }), null);
  const pc = machine();
  const load = createLoadReader({ cpus: pc.cpus, ram });
  pc.pass(50); load.read();
  for (const { times } of pc.threads) { times.user = 0; times.idle = 0; }
  assert.equal(load.read().cpuPct, null);
  pc.pass(30);
  assert.equal(load.read().cpuPct, 30);
});

test('RAM in use leaves out what the system can hand back at once', () => {
  // A real reading on the day this was built (KB, Electron's shape): Task Manager said 40.6 GB of 63.8 GB, 64%.
  const windows = ramFrom({ total: 66896000, free: 24322000 });
  assert.equal(Math.round(windows.ramPct), 64);
  assert.equal(Math.round(windows.ramUsedMB / 1024), 41);
  assert.equal(ramFrom({ total: 16000, free: 1000, fileBacked: 5000, purgeable: 2000 }).ramPct, 50, 'the macOS cache is not use');
  assert.equal(ramFrom({ total: 16000 }, 8000).ramPct, 50, 'Linux gives the available figure itself');
  assert.equal(ramFrom(null), null);
  assert.equal(ramFrom({ total: 16000 }), null);
});

test('figures go out with the commit sample, only when one on screen changed and only while somebody can see them', async () => {
  const pc = machine();
  let seen = true;
  const heard = [];
  const provider = createSystemMemoryProvider({
    read: () => ({ total: 66347960, free: 32049180, swapTotal: 108291000, swapFree: 19545316 }),
    load: createLoadReader({ cpus: pc.cpus, ram }), watched: () => seen,
  });
  provider.subscribe((sample) => heard.push(sample));
  await provider.tick();
  provider.loadTick();
  pc.pass(20); provider.loadTick();
  assert.equal(heard.length, 3);
  assert.equal(heard[2].load.cpuPct, 20);
  assert.equal(heard[2].commitPct, 82, 'the commit sample travels along');
  assert.equal(heard[2].at, heard[0].at, 'and keeps its own time, so the title bar need not be drawn again');
  pc.pass(20); provider.loadTick();
  assert.equal(heard.length, 3, 'the same figures are not sent twice');
  seen = false;
  pc.pass(90); provider.loadTick();
  assert.equal(heard.length, 3, 'nobody looks');
  seen = true;
  provider.loadTick();
  pc.pass(40); provider.loadTick();
  assert.equal(heard.at(-1).load.cpuPct, 40, 'the hidden time is not averaged in');
});

test('without a commit figure (macOS) processor and RAM still arrive, and without a reader nothing changes', async () => {
  const heard = [];
  const mac = createSystemMemoryProvider({ read: () => ({ total: 16000000, free: 4000000 }), load: createLoadReader({ ram }) });
  mac.subscribe((sample) => heard.push(sample));
  assert.equal(await mac.tick(), null);
  mac.loadTick();
  assert.equal(heard[0].load.ramPct, 64);
  assert.equal(heard[0].commitPct, undefined);
  const phone = createSystemMemoryProvider({ read: () => ({ total: 66347960, free: 32049180, swapTotal: 108291000, swapFree: 19545316 }) });
  phone.loadTick();
  assert.equal((await phone.tick()).load, undefined);
});

test('a missing figure is written as nothing, never as zero', () => {
  assert.equal(shown(null), '');
  assert.equal(shown({ cpuPct: null, cpuSpanPct: null, ramPct: 63.6, ramUsedMB: 41700 }), ',,64,41');
});
