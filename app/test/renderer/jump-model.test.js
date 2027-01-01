'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const jump = require('../../src/renderer/jump/jump-model.cjs');

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

const session = (id, title, extra = {}) => ({
  id, title, project: 'demo', provider: 'claude', isLive: false, state: 'idle', lastActiveMs: NOW - HOUR, isArchived: false, ...extra,
});
const file = (path, extra = {}) => ({ path, name: path.split(/[\\/]/).pop(), project: 'demo', sessionTitle: 'Some work', ms: NOW - HOUR, ...extra });
const command = (id, label, extra = {}) => ({ id, label, words: '', group: 'View', ...extra });

const run = (query, data = {}) => jump.jumpResults(query, { sessions: [], files: [], commands: [], recent: [], now: NOW, ...data });
const ids = (result) => result.flat.map((item) => item.id);
const groupKeys = (result) => result.groups.map((group) => group.key);
const marked = (item) => item.marks.map(([from, to]) => item.title.slice(from, to));

test('every typed word must be found, in any order, across title and project', () => {
  const sessions = [
    session('both', 'Fix the rail refresh', { project: 'harbor' }),
    session('one', 'Fix the phone list', { project: 'harbor' }),
    session('split', 'Refresh the totals', { project: 'rail-reports' }),
  ];
  assert.deepEqual(ids(run('refresh rail', { sessions })), ['both', 'split']);
  assert.deepEqual(ids(run('harbor phone', { sessions })), ['one']);
  assert.deepEqual(ids(run('phone nothing-here', { sessions })), []);
});

test('words are also found in a file name, its project and path, and a command label and words', () => {
  const data = {
    files: [file('C:/dev/site/out/summary.html', { project: 'atlas' })],
    commands: [command('full', 'Toggle full screen', { words: 'maximize whole window' })],
  };
  for (const query of ['summary', 'atlas', 'site summary', 'out']) assert.deepEqual(ids(run(query, data)), [data.files[0].path], query);
  assert.deepEqual(ids(run('maximize', data)), ['full']);
  assert.deepEqual(ids(run('screen whole', data)), ['full']);
});

test('the start of a word beats the middle of one', () => {
  const sessions = [
    session('inside', 'Guardrail notes', { lastActiveMs: NOW }),
    session('start', 'The rail notes', { lastActiveMs: NOW - 9 * DAY }),
  ];
  assert.deepEqual(ids(run('rail', { sessions })), ['start', 'inside']);
});

test('a later occurrence that starts a word is the one that counts and is marked', () => {
  const [row] = run('rail', { sessions: [session('a', 'Guardrail and rail')] }).flat;
  assert.deepEqual(row.marks, [[14, 18]]);
});

test('a title match beats a project match', () => {
  const sessions = [
    session('project', 'Weekly totals', { project: 'ledger', lastActiveMs: NOW }),
    session('title', 'Close the ledger', { project: 'other', lastActiveMs: NOW - 9 * DAY }),
  ];
  assert.deepEqual(ids(run('ledger', { sessions })), ['title', 'project']);
});

test('live beats asleep, then newer beats older', () => {
  const sessions = [
    session('new', 'Ledger one', { lastActiveMs: NOW }),
    session('old', 'Ledger two', { lastActiveMs: NOW - DAY }),
    session('live', 'Ledger three', { isLive: true, lastActiveMs: NOW - 9 * DAY }),
  ];
  assert.deepEqual(ids(run('ledger', { sessions })), ['live', 'new', 'old']);
});

test('archived comes last, whatever else it has going for it', () => {
  const sessions = [
    session('gone', 'Ledger', { isArchived: true, isLive: true, lastActiveMs: NOW }),
    session('kept', 'Old ledgers inside', { project: 'x', lastActiveMs: NOW - 90 * DAY }),
    session('weak', 'Totals', { project: 'ledger', lastActiveMs: NOW - 90 * DAY }),
  ];
  assert.deepEqual(ids(run('ledger', { sessions })), ['kept', 'weak', 'gone']);
  assert.match(run('ledger', { sessions }).flat[2].detail, /archived/);
});

test('letters can be skipped only when nothing holds the words as typed', () => {
  const sessions = [session('rail', 'Fix the rail refresh'), session('other', 'Load the batch')];
  const skipped = run('rlrf', { sessions });
  assert.deepEqual(ids(skipped), ['rail']);
  assert.deepEqual(marked(skipped.flat[0]).join(''), 'rlrf');
  // Beside a word that is there as typed.
  assert.deepEqual(ids(run('demo rlrf', { sessions })), ['rail']);
  // One row holds it as typed, so the skipped-letter row is not offered.
  const exact = run('rlrf', { sessions, commands: [command('c', 'The rlrf report')] });
  assert.deepEqual(ids(exact), ['c']);
});

test('skipped letters start a word and stay close together', () => {
  const sessions = [session('a', 'Fix the rail refresh')];
  assert.deepEqual(ids(run('ailf', { sessions })), [], 'does not start a word');
  const spread = [session('b', 'Alpha one two three four five six seven eight nine ten eleven zq')];
  assert.deepEqual(ids(run('azq', { sessions: spread })), [], 'too far apart to mean anything');
});

test('case and accents do not matter, and marks land on the written letters', () => {
  const sessions = [session('a', 'Révise the Café menu'), session('b', 'Re\u0301sume\u0301 upload')];
  const cafe = run('CAFE', { sessions }).flat[0];
  assert.equal(cafe.id, 'a');
  assert.deepEqual(marked(cafe), ['Café']);
  // Inside a word, so skipped letters cannot find it by another road.
  assert.deepEqual(ids(run('evise', { sessions })), ['a']);
  // Accents typed as separate marks are marked with their letter.
  assert.deepEqual(marked(run('résumé', { sessions }).flat[0]), ['Re\u0301sume\u0301']);
});

test('backslash and slash are the same in a path', () => {
  const files = [file('C:\\dev\\atlas\\out\\chart.png'), file('C:/dev/relay/out/chart.png')];
  assert.deepEqual(ids(run('atlas/out', { files })), [files[0].path]);
  assert.deepEqual(ids(run('relay\\out', { files })), [files[1].path]);
});

test('a leading > searches only commands', () => {
  const data = {
    sessions: [session('s', 'Reload the page')],
    commands: [command('reload', 'Reload'), command('quit', 'Quit Harbor')],
  };
  assert.deepEqual(ids(run('>reload', data)), ['reload']);
  assert.deepEqual(ids(run('> ', data)), ['reload', 'quit']);
  assert.deepEqual(ids(run('reload', data)).sort(), ['reload', 's']);
});

test('a leading / or a query that reads as a path searches only files', () => {
  const data = {
    sessions: [session('s', 'atlas/out cleanup C:/dev/atlas report')],
    files: [file('C:/dev/atlas/out/report.html')],
    commands: [command('c', 'Open atlas/out report')],
  };
  for (const query of ['/report', '\\report', 'atlas/out', 'C:\\dev\\atlas', './atlas/out', 'c:/dev report']) {
    assert.equal(run(query, data).scope, 'files', query);
    assert.ok(run(query, data).flat.every((item) => item.kind === 'file'), query);
    assert.equal(run(query, data).flat.length, 1, query);
  }
  assert.equal(run('a report', data).scope, 'all');
  assert.equal(run('fix and/or report', data).scope, 'all', 'a slash inside a sentence is not a path');
});

test('a slash alone lists files newest first', () => {
  const files = [file('C:/a/old.png', { ms: NOW - DAY }), file('C:/a/new.png', { ms: NOW })];
  assert.deepEqual(ids(run('/', { files })), ['C:/a/new.png', 'C:/a/old.png']);
});

test('at most eight to a group, with how many were left out', () => {
  const sessions = Array.from({ length: 30 }, (_, i) => session(`s${i}`, `Ledger ${i}`, { lastActiveMs: NOW - i * MIN }));
  const [group] = run('ledger', { sessions }).groups;
  assert.equal(group.items.length, 8);
  assert.equal(group.more, 22);
  assert.equal(group.note, '8 of 30');
  assert.deepEqual(group.items.map((item) => item.id), ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7']);
  assert.equal(run('ledger 29', { sessions }).groups[0].note, '');
});

test('the eight kept are the best eight, however late they arrive', () => {
  const sessions = Array.from({ length: 20 }, (_, i) => session(`s${i}`, `Ledger ${i}`, { lastActiveMs: NOW - (20 - i) * MIN }));
  sessions.push(session('best', 'Ledger last', { isLive: true }));
  assert.deepEqual(ids(run('ledger', { sessions })), ['best', 's19', 's18', 's17', 's16', 's15', 's14', 's13']);
});

test('the group holding the best match comes first; a tie keeps sessions, files, commands', () => {
  const sessions = [session('s', 'Totals', { project: 'report' })];
  const files = [file('C:/a/report.html')];
  assert.deepEqual(groupKeys(run('report', { sessions, files })), ['file', 'session']);
  const tied = run('report', { sessions: [session('s', 'Report')], files, commands: [command('c', 'Report a problem')] });
  assert.deepEqual(groupKeys(tied), ['session', 'file', 'command']);
  assert.equal(tied.flat[0].id, 's', 'the first result is the chosen one');
});

test('a group whose best is archived goes after the others', () => {
  const got = run('report', { sessions: [session('s', 'Report', { isArchived: true })], files: [file('C:/a/x.png', { project: 'report' })] });
  assert.deepEqual(groupKeys(got), ['file', 'session']);
});

test('the empty box: who needs you, then the last six opened, then five commands', () => {
  const sessions = [
    ...Array.from({ length: 10 }, (_, i) => session(`r${i}`, `Recent ${i}`)),
    session('wait-old', 'Waiting a while', { state: 'needs', lastActiveMs: NOW - DAY }),
    session('wait-new', 'Waiting now', { state: 'needs', lastActiveMs: NOW - MIN }),
  ];
  const commands = Array.from({ length: 9 }, (_, i) => command(`c${i}`, `Command ${i}`));
  const recent = ['r7', 'wait-new', 'gone-session', 'r7', 'r2', 'r0', 'r1', 'r3', 'r4', 'r5'];
  const got = run('', { sessions, commands, recent });
  assert.deepEqual(groupKeys(got), ['needs', 'recent', 'command']);
  assert.deepEqual(got.groups[0].items.map((item) => item.id), ['wait-new', 'wait-old']);
  assert.deepEqual(got.groups[1].items.map((item) => item.id), ['r7', 'r2', 'r0', 'r1', 'r3', 'r4']);
  assert.deepEqual(got.groups[2].items.map((item) => item.id), ['c0', 'c1', 'c2', 'c3', 'c4']);
  assert.equal(got.groups[2].note, '');
  assert.deepEqual(run('   ', { sessions, commands, recent }).flat.length, got.flat.length);
});

test('the empty box counts the ones waiting past eight and drops empty groups', () => {
  const sessions = Array.from({ length: 11 }, (_, i) => session(`n${i}`, `Ask ${i}`, { state: 'needs' }));
  const got = run('', { sessions });
  assert.deepEqual(groupKeys(got), ['needs']);
  assert.equal(got.groups[0].note, '8 of 11');
  assert.deepEqual(run('').groups, []);
});

test('a session row says its project, plan provider, age and state', () => {
  const sessions = [
    session('a', 'Ledger', { provider: 'codex', state: 'working', lastActiveMs: NOW - 4 * MIN }),
    session('b', '', { project: '', state: 'mystery', lastActiveMs: 0 }),
  ];
  const [a] = run('ledger', { sessions }).flat;
  assert.deepEqual({ ...a, marks: null }, {
    kind: 'session', id: 'a', key: 'session:a', title: 'Ledger', detail: 'demo, Codex', when: '4m', state: 'working', keys: null, marks: null,
  });
  const [b] = run('', { sessions, recent: ['b'] }).flat;
  assert.equal(b.title, 'Untitled session');
  assert.equal(b.detail, 'No project');
  assert.equal(b.when, '', 'an unknown time is not guessed');
  assert.equal(b.state, 'idle');
});

test('a row found only by the first message says so', () => {
  const sessions = [session('a', 'Totals', { firstPrompt: 'why does the chart wobble' })];
  assert.equal(run('wobble', { sessions }).flat[0].detail, 'demo, in your first message');
  assert.equal(run('totals', { sessions }).flat[0].detail, 'demo');
});

test('a file found only by its folder shows the folder from the matching part', () => {
  const files = [file('C:\\dev\\sites\\atlas\\build\\v2\\chart.png', { project: 'web', sessionTitle: 'Draw it' })];
  assert.equal(run('chart', { files }).flat[0].detail, 'web, Draw it');
  assert.equal(run('atlas chart', { files }).flat[0].detail, '…/atlas/build/v2');
});

test('a command row carries its keys and group', () => {
  const [row] = run('quit', { commands: [command('quit', 'Quit Harbor', { keys: 'Ctrl+Shift+Q', group: 'App' })] }).flat;
  assert.deepEqual({ kind: row.kind, keys: row.keys, detail: row.detail, when: row.when, state: row.state }, {
    kind: 'command', keys: 'Ctrl+Shift+Q', detail: 'App', when: '', state: null,
  });
});

test('every word found in a title is marked, merged and in order', () => {
  const [row] = run('refresh rail ref', { sessions: [session('a', 'Rail refresh')] }).flat;
  assert.deepEqual(marked(row), ['Rail', 'refresh']);
});

test('ages read short', () => {
  const at = (ms) => jump.ago(NOW - ms, NOW);
  assert.deepEqual([at(5000), at(4 * MIN), at(3 * HOUR), at(2 * DAY), at(20 * DAY), at(90 * DAY), at(800 * DAY)],
    ['now', '4m', '3h', '2d', '2w', '3mo', '2y']);
});

test('keys: arrows move, Enter opens, Ctrl+Enter beside, Escape closes, Tab stays in', () => {
  assert.deepEqual(jump.keyAction({ key: 'ArrowDown' }), { type: 'move', delta: 1 });
  assert.deepEqual(jump.keyAction({ key: 'ArrowUp' }), { type: 'move', delta: -1 });
  assert.deepEqual(jump.keyAction({ key: 'Enter' }), { type: 'open', beside: false });
  assert.deepEqual(jump.keyAction({ key: 'Enter', ctrlKey: true }), { type: 'open', beside: true });
  assert.deepEqual(jump.keyAction({ key: 'Escape' }), { type: 'close' });
  assert.deepEqual(jump.keyAction({ key: 'Tab', shiftKey: true }), { type: 'stay' });
  assert.equal(jump.keyAction({ key: 'Enter', isComposing: true }), null, 'an input method is still writing');
  assert.equal(jump.keyAction({ key: 'Enter', altKey: true }), null);
  assert.equal(jump.keyAction({ key: 'ArrowDown', shiftKey: true }), null);
  assert.equal(jump.keyAction({ key: 'a' }), null);
});

test('arrows wrap, and the choice holds while it is listed', () => {
  const flat = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
  assert.equal(jump.moveChoice(flat, 'c', 1), 'a');
  assert.equal(jump.moveChoice(flat, 'a', -1), 'c');
  assert.equal(jump.moveChoice(flat, 'a', 1), 'b');
  assert.equal(jump.moveChoice([], 'a', 1), null);
  assert.equal(jump.keepChoice(flat, 'b'), 'b');
  assert.equal(jump.keepChoice(flat, 'gone'), 'a');
  assert.equal(jump.keepChoice(flat, null), 'a');
  assert.equal(jump.keepChoice([], 'b'), null);
});

test('the mouse chooses only when it really moved', () => {
  assert.equal(jump.pointerMoved(null, { x: 1, y: 1 }), false);
  assert.equal(jump.pointerMoved({ x: 1, y: 1 }, { x: 1, y: 1 }), false, 'the list scrolled under it');
  assert.equal(jump.pointerMoved({ x: 1, y: 1 }, { x: 1, y: 2 }), true);
});

test('only a session opens beside', () => {
  assert.deepEqual(jump.openOptions({ kind: 'session' }, true), { beside: true });
  assert.deepEqual(jump.openOptions({ kind: 'file' }, true), { beside: false });
  assert.deepEqual(jump.openOptions({ kind: 'session' }, false), { beside: false });
});

test('the recent list is newest first, without repeats, and short', () => {
  assert.deepEqual(jump.addRecent(['a', 'b'], 'b'), ['b', 'a']);
  assert.deepEqual(jump.addRecent(null, 'a'), ['a']);
  assert.deepEqual(jump.addRecent(['a'], null), ['a']);
  const long = Array.from({ length: 20 }, (_, i) => `s${i}`).reduce((list, id) => jump.addRecent(list, id), []);
  assert.equal(long.length, 12);
  assert.equal(long[0], 's19');
});

test('nothing found says what was searched', () => {
  const words = (query, scope) => jump.emptyWords({ query, scope, files: [] });
  const all = words('zz', 'all');
  assert.equal(all.title, 'Nothing matches');
  assert.match(all.body, /session titles.*file names.*commands/);
  assert.match(all.body, /last 14 days/);
  assert.match(words('/zz', 'files').body, /^Only file names/);
  assert.match(words('>zz', 'commands').body, /Delete the >/);
  assert.equal(words('', 'all').title, 'Search sessions, messages, files, and commands');
});

test('with the files missing, nothing is claimed about them', () => {
  for (const gone of [{ files: null }, { files: null, filesError: 'boom' }]) {
    assert.deepEqual(jump.emptyWords({ query: 'zz', scope: 'all', ...gone }), { title: 'No session, message, or command matches', body: '' });
    assert.equal(jump.emptyWords({ query: '/zz', scope: 'files', ...gone }), null);
    assert.equal(jump.emptyWords({ query: '>zz', scope: 'commands', ...gone }).title, 'Nothing matches');
  }
});

test('a file list still loading, or failed, is said', () => {
  assert.equal(jump.filesNote({ files: null, query: 'x' }), 'Still reading the file list.');
  assert.match(jump.filesNote({ files: null, filesError: 'boom', query: 'x' }), /could not be read.*open it again/);
  assert.equal(jump.filesNote({ files: [], query: 'x' }), '');
  assert.equal(jump.filesNote({ files: null, query: '>x' }), '', 'commands do not care');
  assert.equal(jump.filesNote({ files: null, query: '' }), '', 'the empty box shows no files');
});

test('title parts and icon names', () => {
  assert.deepEqual(jump.titleParts('Rail refresh', [[0, 4], [5, 8]]), [
    { text: 'Rail', hit: true }, { text: ' ', hit: false }, { text: 'ref', hit: true }, { text: 'resh', hit: false },
  ]);
  assert.equal(jump.iconName({ kind: 'session', state: 'needs' }), 'needs');
  assert.equal(jump.iconName({ kind: 'file', state: null }), 'file');
  assert.equal(jump.iconWord({ kind: 'session', state: 'needs' }), 'Needs you');
  assert.equal(jump.iconWord({ kind: 'command' }), 'Command');
});

test('the index reads each row once, and again only when its words change', () => {
  let reads = 0;
  const row = (title) => ({ ...session('a', title), get firstPrompt() { return 'hello'; }, get project() { reads += 1; return 'demo'; } });
  const first = jump.indexJump({ sessions: [row('One')] });
  const same = jump.indexJump({ sessions: [row('One')] }, first);
  assert.equal(same.session.entries[0].fields, first.session.entries[0].fields, 'folded text reused for a fresh row object');
  const changed = jump.indexJump({ sessions: [row('Two')] }, same);
  assert.notEqual(changed.session.entries[0].fields, same.session.entries[0].fields);
  assert.equal(changed.session.entries[0].fields[0], 'two');
  const rows = [row('One')];
  const held = jump.indexJump({ sessions: rows });
  reads = 0;
  assert.equal(jump.indexJump({ sessions: rows }, held).session, held.session, 'the same list is not walked again');
  assert.equal(reads, 0);
});

test('a row with a fresh state is ranked by it though its words did not change', () => {
  const first = jump.indexJump({ sessions: [session('a', 'One'), session('b', 'One')] });
  const next = jump.indexJump({ sessions: [session('a', 'One'), session('b', 'One', { isLive: true })] }, first);
  assert.deepEqual(ids(jump.jumpResults('one', { index: next, now: NOW })), ['b', 'a']);
});

test('30,000 sessions rank fast enough for every keystroke', () => {
  const nouns = ['rail', 'refresh', 'ledger', 'import', 'phone', 'chart', 'report', 'server', 'login', 'batch', 'theme', 'window'];
  const word = (i) => nouns[i % nouns.length];
  const sessions = Array.from({ length: 30_000 }, (_, i) => session(`s${i}`, `Fix the ${word(i)} ${word(i * 7 + 3)} ${i}`, {
    project: `${word(i * 5 + 1)}-tools`,
    lastActiveMs: NOW - i * MIN,
    firstPrompt: `Please look at why the ${word(i * 3)} does not ${word(i * 11)} when I open it. `.repeat(5),
  }));
  const files = Array.from({ length: 500 }, (_, i) => file(`C:/dev/${word(i)}/out/${word(i * 3)}-${i}.html`));
  const index = jump.indexJump({ sessions, files, commands: [command('c', 'Reload')] });
  // Plain, common, no hit anywhere (the skipped-letter pass runs) and skipped letters.
  const queries = ['r', 'rail', 'fix the rail refresh', 'ledger tools 29', 'zzzz', 'qwxk vv', 'rlrf', ''];
  const times = [];
  for (let pass = 0; pass < 4; pass += 1) {
    for (const query of queries) {
      const from = performance.now();
      jump.jumpResults(query, { index, recent: ['s5'], now: NOW });
      // The first pass warms the engine up.
      if (pass) times.push([performance.now() - from, query]);
    }
  }
  times.sort((a, b) => b[0] - a[0]);
  const median = times[Math.floor(times.length / 2)][0];
  console.log(`jump 30k: median ${median.toFixed(1)} ms, worst ${times[0][0].toFixed(1)} ms ("${times[0][1]}")`);
  // The aim is under 20 ms; the limit is generous so a busy machine does not fail the run.
  assert.ok(median < 40, `median ${median} ms`);
  assert.ok(times[0][0] < 150, `worst ${times[0][0]} ms for "${times[0][1]}"`);
});

test('plan and setting choices are searchable and only an explicit task offers creation', () => {
  const commands = jump.commandsFor({ selected: 'session', profiles: [{ id: 'demo', label: 'Studio' }] });
  assert(ids(run('Studio', { commands })).includes('plan-demo'));
  assert(ids(run('notifications', { commands })).some((id) => id.startsWith('pref-')));
  assert(!commands.some((row) => row.id === 'orch'));
  const view = run('task');
  assert.equal(jump.withTask('task', view), view);
  assert.equal(jump.withTask('task Check pages', view).flat[0].text, 'Check pages');
});
test('a path can also find an older session by its opening message', () => {
  const index = jump.indexJump({ sessions: [session('s', 'demo', { firstPrompt: 'Review /out/data' })] });
  const query = '/out/data';
  assert.equal(jump.withTask(query, jump.jumpResults(query, { index }), index).flat[0].id, 's');
});

test('the same project and date labels that surface a rail row are searchable', () => {
  const row = session('worker', 'Background check');
  const labels = jump.railLabels([{ label: 'Workers', sessions: [row] }], [{ label: 'Yesterday', sessions: [row] }]);
  const sessions = [{ ...row, railLabels: labels.get(row.id) }];
  for (const query of ['workers', 'yesterday', 'demo']) assert.deepEqual(ids(run(query, { sessions })), ['worker']);
});

test('jobs filter includes only sessions with background work and accepts search terms', () => {
  const sessions = [session('one', 'Notes'), session('two', 'Notes', { hasJobs: true }), session('three', 'Files', { hasJobs: true })];
  assert.deepEqual(ids(run('jobs: notes', { sessions })), ['two']);
  assert.deepEqual(ids(run('jobs:', { sessions })), ['two','three']);
});

test('the window commands omit the view and the repeated heading, and offer undo when available', () => {
  const options = (canReopen) => jump.commandsFor({ selected: 'one', canReopen });
  const view = run('>windows', { commands: options(true) });
  assert(!ids(view).includes('agents'));
  assert(ids(view).includes('reopen'));
  assert(view.flat.every((item) => item.detail !== 'Commands'));
  assert(!options(false).some((c) => c.id === 'reopen'));
});
