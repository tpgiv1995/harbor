'use strict';

// "Edited N files": counted by the parser (main/providers/turn-cards.js), drawn
// where the turn ends (renderer/stage/turn-cards.cjs). The parsed shapes come
// from the REAL parser, so both halves are tested together.

const test = require('node:test');
const assert = require('node:assert/strict');
const { TranscriptParser } = require('../../src/main/providers/transcript.js');
const { TurnCards } = require('../../src/main/providers/turn-cards.js');
const { placeTurnCards, cardsAfterItem, editTotals, fileBadge, filesLabel } = require('../../src/renderer/stage/turn-cards.cjs');

let clock = Date.parse('2026-10-19T15:00:00.000Z');
const ts = () => new Date((clock += 1000)).toISOString();
const user = (text) => ({ type: 'user', timestamp: ts(), message: { role: 'user', content: text } });
const say = (text) => ({ type: 'assistant', timestamp: ts(), message: { id: `s-${text}`, role: 'assistant', content: [{ type: 'text', text }] } });
const use = (id, name, input) => ({ type: 'assistant', timestamp: ts(), message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const res = (id, toolUseResult, isError = false) => ({ type: 'user', timestamp: ts(), toolUseResult, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: isError }] } });
const edit = (id, file, oldS = 'a', newS = 'b') => [use(id, 'Edit', { file_path: file, old_string: oldS, new_string: newS }), res(id)];

function parser(lines, options) {
  const p = new TranscriptParser('claude');
  p.turnCards = new TurnCards(p, options);
  p.seen = [];
  for (const line of lines) p.seen.push(p.applyLine(line));
  return p;
}
const cards = (p) => p.blocks.filter((b) => b.kind === 'edits');
const rowsOf = (card) => card.files.map((r) => `${r.name} +${r.added}${r.removed === null ? '' : ` -${r.removed}`}`);
// What the conversation draws, as text: prose and prompts by their words, a card by its label.
function drawn(p, running) {
  const placed = placeTurnCards(p.blocks, running);
  return placed.blocks.flatMap((b) => [b.text || b.kind, ...cardsAfterItem(placed.cardAfter, [b.key]).map((c) => filesLabel(c.files.length))]);
}

test('one card per turn, one row per file by full path, summed over the turn', () => {
  const p = parser([user('one'), ...edit('a', '/r/x.js', 'a\nb', 'c'), ...edit('b', '/r/x.js'), ...edit('c', '/r/lib/x.js'), say('done')]);
  assert.equal(cards(p).length, 1);
  assert.deepEqual(rowsOf(cards(p)[0]), ['x.js +2 -3', 'x.js +1 -1']);
  assert.equal(cards(p)[0].files[0].edits, 2);
});

test('the card is drawn where its turn ends, and not while that turn runs', () => {
  const p = parser([user('one'), ...edit('a', '/r/x.js'), say('first done'), user('two'), ...edit('b', '/r/y.js'), say('second done')]);
  assert.deepEqual(drawn(p, true), ['one', 'action', 'first done', 'Edited 1 file', 'two', 'action', 'second done']);
  assert.deepEqual(drawn(p, false).slice(-2), ['second done', 'Edited 1 file']);
});

test('a queued message that opens the next turn: its edits are its own, not the earlier turn\'s', () => {
  const queue = (operation, content) => ({ type: 'queue-operation', operation, ...(content ? { content } : {}), timestamp: ts() });
  const p = parser([
    user('one'), ...edit('a', '/r/x.js'), queue('enqueue', 'two, queued'), say('first done'),
    queue('dequeue'), user('two, queued'), ...edit('b', '/r/y.js'), ...edit('c', '/r/z.js'), say('second done'),
  ]);
  assert.deepEqual(cards(p).map(rowsOf), [['x.js +1 -1'], ['y.js +1 -1', 'z.js +1 -1']]);
  assert.deepEqual(drawn(p, false), ['one', 'action', 'two, queued', 'first done', 'Edited 1 file', 'action', 'action', 'second done', 'Edited 2 files']);
});

test('a failed or unfinished edit is not counted, and a result only re-sends the card it changed', () => {
  const p = parser([user('one'), use('a', 'Edit', { file_path: '/r/x.js', old_string: 'a', new_string: 'b' }), res('a', undefined, true), use('b', 'Write', { file_path: '/r/y.js', content: 'x' })]);
  assert.equal(cards(p).length, 0);
  p.applyLine(res('b'));
  const key = cards(p)[0].key;
  const usage = { type: 'assistant', timestamp: ts(), message: { id: 'u', role: 'assistant', usage: { output_tokens: 50 }, content: [{ type: 'text', text: 'more' }] } };
  assert.equal(p.applyLine(usage).includes(key), false, 'token counts never re-send the diffs');
  for (const line of edit('c', '/r/z.js')) p.seen.push(p.applyLine(line));
  assert.ok(p.seen.at(-1).includes(key));
});

test('Write, MultiEdit and NotebookEdit count what they can; an unknown removal stays unknown', () => {
  const p = parser([user('go'),
    use('w', 'Write', { file_path: '/r/new.md', content: 'a\nb\nc' }), res('w', { type: 'create', structuredPatch: [] }),
    use('m', 'MultiEdit', { file_path: '/r/m.js', edits: [{ old_string: 'a', new_string: 'b\nc' }, { old_string: 'd\ne', new_string: 'f' }] }), res('m'),
    use('n', 'NotebookEdit', { notebook_path: '/r/n.ipynb', new_source: 'x\ny' }), res('n'),
  ]);
  assert.deepEqual(rowsOf(cards(p)[0]), ['new.md +3 -0', 'm.js +3 -3', 'n.ipynb +2']);
});

test('a turn that began before a large transcript\'s tail gets no card: its count would be too low', () => {
  const lines = [...edit('a', '/r/x.js'), say('done'), user('two'), ...edit('b', '/r/y.js')];
  assert.deepEqual(cards(parser(lines, { whole: false })).map(rowsOf), [['y.js +1 -1']]);
  assert.equal(cards(parser(lines, { whole: true })).length, 2, 'a file read from its start is complete');
});

test('two edits of one turn that finish either side of the next prompt are one card', () => {
  const call = (id, file) => use(id, 'Edit', { file_path: file, old_string: 'a', new_string: 'b' });
  const p = parser([user('one'), call('a', '/r/x.js'), call('b', '/r/y.js'), res('a'), user('two'), ...edit('c', '/r/z.js'), res('b'), say('done')]);
  assert.deepEqual(cards(p).map(rowsOf), [['x.js +1 -1', 'y.js +1 -1'], ['z.js +1 -1']]);
  assert.equal(p.turnCards.editTurns.size, 1, 'a turn with nothing left to wait for is let go');
});

test('an edit whose row has left the window is still counted, and nothing waits forever', () => {
  const p = parser([user('one'), use('a', 'Edit', { file_path: '/r/x.js', old_string: 'a', new_string: 'b' })]);
  // Messages no longer push a step out; three hundred other steps do.
  for (let i = 0; i < 300; i += 1) { p.applyLine(say(`filler ${i}`)); p.applyLine(use(`r${i}`, 'Read', { file_path: `/r/${i}.js` })); }
  assert.equal(p.blocks.some((b) => b.toolId === 'a'), false);
  p.applyLine(res('a', { structuredPatch: [{ lines: ['-a', '+b', '+c'] }] }));
  assert.deepEqual(rowsOf(cards(p)[0]), ['x.js +2 -1']);
  assert.equal(p.turnCards.pendingEdits.size, 0);
});

test('one Windows file spelled two ways is one row; POSIX paths differ by case', () => {
  const p = parser([user('one'), ...edit('a', 'C:\\Repo\\App.js'), ...edit('b', 'c:/repo/app.js'), ...edit('c', '/r/A.js'), ...edit('d', '/r/a.js')]);
  assert.deepEqual(cards(p)[0].files.map((r) => [r.path, r.edits]), [['C:\\Repo\\App.js', 2], ['/r/A.js', 1], ['/r/a.js', 1]]);
});

test('a bounded amount of diff preview rides on a card', () => {
  const body = (tag) => Array.from({ length: 10 }, (_, j) => `${tag}-${j}`).join('\n');
  const lines = [user('big edit run')];
  for (let i = 0; i < 80; i += 1) lines.push(...edit(`e${i}`, `/r/f${i % 4}.js`, body(`o${i}`), body(`n${i}`)));
  const [card] = cards(parser(lines));
  assert.ok(card.files.length === 4 && card.files.every((r) => r.edits === 20 && r.diffs.length <= 6));
  assert.ok(card.files.reduce((n, r) => n + r.diffs.reduce((m, d) => m + d.lines.length, 0), 0) <= 400);
});

test('without cards the conversation keeps its own array; the phone draws no edits block', () => {
  const plain = [{ key: 'b0', kind: 'user', text: 'x' }];
  assert.equal(placeTurnCards(plain, true).blocks, plain);
  assert.equal(cards(parser([user('one'), ...edit('a', '/r/x.js')], { edits: false })).length, 0);
});

test('only the running turn\'s checklist is live', () => {
  const p = parser([user('one'), say('done'), user('two')]);
  assert.equal(placeTurnCards(p.blocks, true).liveTurn, 2);
  assert.equal(placeTurnCards(p.blocks, false).liveTurn, null);
});

test('labels', () => {
  assert.deepEqual([filesLabel(1), filesLabel(4)], ['Edited 1 file', 'Edited 4 files']);
  assert.deepEqual([fileBadge('C:\\r\\a.TSX'), fileBadge('/r/.gitignore'), fileBadge('/r/x.unknown')], ['TSX', null, null]);
  assert.deepEqual(editTotals([{ added: 2, removed: null }, { added: 1, removed: 4 }]), { added: 3, removed: 4 });
});

// These hold with the cards off too: the row's own count and preview come from
// the patch Claude Code applied.
const rows = (lines) => { const p = new TranscriptParser('claude'); for (const line of lines) p.applyLine(line); return p.blocks.filter((b) => b.kind === 'action'); };

test('an Edit row counts and previews the applied patch, not the context lines the call carried', () => {
  const [row] = rows([user('fix'),
    use('e', 'Edit', { file_path: '/r/x.js', old_string: 'keep\nold', new_string: 'keep\nnew' }),
    res('e', { structuredPatch: [{ lines: [' keep', '-old', '+new'] }] }),
  ]);
  assert.equal(row.pill.text, '+1 −1');
  assert.deepEqual(row.diff, [{ t: 'del', s: 'old' }, { t: 'add', s: 'new' }]);
});

test('a Write over an existing file shows what it removed; a new file keeps its line count', () => {
  const [over, fresh] = rows([user('rewrite'),
    use('w', 'Write', { file_path: '/r/big.js', content: 'x\ny' }), res('w', { type: 'update', structuredPatch: [{ lines: ['-old1', '-old2', '+new1', ' l2'] }] }),
    use('n', 'Write', { file_path: '/r/new.md', content: 'a\nb\nc' }), res('n', { type: 'create', structuredPatch: [] }),
  ]);
  assert.deepEqual([over.pill.text, fresh.pill.text], ['+1 −2', '3 lines']);
});

test('a patch on a record with several results is credited to none of them', () => {
  const [a] = rows([user('go'),
    use('e1', 'Edit', { file_path: '/r/a.js', old_string: 'a\nb', new_string: 'a\nc' }), use('e2', 'Edit', { file_path: '/r/b.js', old_string: 'a', new_string: 'b' }),
    { type: 'user', timestamp: ts(), toolUseResult: { structuredPatch: [{ lines: ['-x', '-y', '-z'] }] }, message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'e1', content: 'ok' }, { type: 'tool_result', tool_use_id: 'e2', content: 'ok' }] } },
  ]);
  assert.equal(a.pill.text, '+2 −2');
});
