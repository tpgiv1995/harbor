'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { turnsOf, runPulse, pulseLine, spell } = require('../../src/renderer/stage/turn-run.cjs');

const T0 = Date.parse('2026-12-25T18:00:00.000Z');
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const prompt = (key, s, extra) => ({ key, kind: 'user', text: 'go', ts: iso(s), ...extra });
const step = (key, verb, from, to, extra) => ({ key, kind: 'action', verb, chip: key, status: to === null ? 'run' : 'ok', ts: iso(from), ...(to === null ? {} : { endTs: iso(to) }), ...extra });
const words = (key, s) => ({ key, kind: 'assistant', text: 'done', ts: iso(s) });

test('a waiting message opens no turn, and one that waited opens its turn when it was read', () => {
  const at = (sec) => new Date(Date.UTC(2026, 0, 1, 12, 0, sec)).toISOString();
  const blocks = [
    { kind: 'user', key: 'u1', ts: at(0), text: 'go' }, { kind: 'action', key: 's1', verb: 'Read', status: 'done', ts: at(2) },
    { kind: 'user', key: 'u2', ts: at(5), deliveredTs: at(20), queued: true, queueState: 'read', text: 'and this' }, { kind: 'action', key: 's2', verb: 'Ran', status: 'done', ts: at(30) },
    { kind: 'user', key: 'u3', ts: at(31), queued: true, queueState: 'waiting', text: 'later' },
  ];
  const turns = turnsOf(blocks);
  assert.deepEqual(turns.map((turn) => turn.key), ['u1', 'u2']);
  assert.equal(turns[1].startMs, Date.parse(at(20)));
});

const busy = (from) => Array.from({ length: 5 }, (_, i) => step(`s${i}`, 'Read', from + i * 4, from + i * 4 + 2));

test('the pulse: moving while things happen, quiet only after longer than this window ever leaves', () => {
  const blocks = [prompt('p', 0), ...busy(1)];
  assert.equal(runPulse(blocks, T0 + 25_000).state, 'moving');
  assert.equal(runPulse(blocks, T0 + 80_000).state, 'moving', 'a model that thinks for a minute is not stuck');
  const quiet = runPulse(blocks, T0 + 180_000);
  assert.equal(quiet.state, 'quiet');
  assert.equal(pulseLine(quiet), 'Quiet for 2 min 41 s, longer than usual');
});

test('a slow session is judged by its own pace', () => {
  const slow = [prompt('p', 0), ...Array.from({ length: 6 }, (_, i) => step(`s${i}`, 'Read', 1 + i * 100, 2 + i * 100))];
  assert.equal(runPulse(slow, T0 + 700_000).state, 'moving');
  assert.equal(runPulse(slow, T0 + 900_000).state, 'quiet');
});

test('a running command explains the silence until it has run far longer than any before it', () => {
  const blocks = [prompt('p', 0), step('a', 'Ran', 1, 49), step('b', 'Ran', 50, null)];
  const command = runPulse(blocks, T0 + 200_000);
  assert.equal(command.state, 'command');
  assert.equal(command.runningStep.key, 'b');
  assert.equal(pulseLine(command), 'Running for 2 min 30 s');
  const long = runPulse(blocks, T0 + 420_000);
  assert.equal(long.state, 'long');
  assert.equal(pulseLine(long), 'Running for 6 min 10 s. The longest before it took 48 s');
});

test('a helper is never called long: helpers take as long as they take', () => {
  const blocks = [prompt('p', 0), step('a', 'Delegated', 1, null)];
  assert.equal(runPulse(blocks, T0 + 3_600_000).state, 'command');
});

test('the tape covers the last ten minutes at most, with every tick inside it', () => {
  const blocks = [prompt('p', 0), ...busy(1), ...Array.from({ length: 5 }, (_, i) => step(`t${i}`, 'Edited', 1000 + i * 4, 1002 + i * 4))];
  const pulse = runPulse(blocks, T0 + 1_030_000);
  assert.equal(pulse.span, 600_000);
  assert.deepEqual(pulse.ticks.map((tick) => tick.key), ['t0', 't1', 't2', 't3', 't4']);
  assert.ok(pulse.ticks.every((tick) => tick.x >= 0 && tick.x <= 1));
  assert.ok(pulse.quietFrom > 0.97 && pulse.quietFrom < 1);
});

test('no pulse without a time to stand on, and a clock behind the file reads as now', () => {
  assert.equal(runPulse([], T0), null);
  assert.equal(runPulse([{ key: 'p', kind: 'user', text: 'go' }], T0), null);
  assert.equal(runPulse([prompt('p', 0), step('a', 'Ran', 1, 5)], T0).quietMs, 0);
});

test('a length of time in words', () => {
  assert.equal(spell(2805 * 3600000 + 4 * 60000), (2805).toLocaleString() + ' h 04 min');
  assert.equal(spell(1000 * 3600000), (1000).toLocaleString() + ' h');
  assert.deepEqual([40, 400, 4000, 4600, 60_000, 80_000, 7_500_000, 7_200_000].map(spell), ['under 0.1 s', '0.4 s', '4 s', '4.6 s', '1 min', '1 min 20 s', '2 h 05 min', '2 h']);
});

test('thinking is activity but never counted as words spoken', () => {
  const [turn] = turnsOf([prompt('p', 0), { key: 't', kind: 'progress', text: 'Checking', ts: iso(1) }, words('a', 2)]);
  assert.deepEqual(turn.events.map((item) => item.kind), ['message', 'progress', 'words']);
});
