'use strict';

// A change agy cut short is shown whole from the conversation's own record, and answered as it stands on the screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseGeminiMenu } = require('../../src/main/gemini-screen.js');
const { wholeChange, createCutChanges } = require('../../src/main/providers/gemini-cut-change.js');

const menu = parseGeminiMenu(fs.readFileSync(path.join(__dirname, '../fixtures/gemini-permission/agy-1.6.4-create-file-cut-120.txt'), 'utf8'));
const file = menu.permission.blocks[0].text.replace(/\s+\+\d+.*$/, '');
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-cut-')));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const record = (...rows) => {
  const at = path.join(dir, 'r.jsonl');
  fs.writeFileSync(at, rows.map((row) => `${typeof row === 'string' ? row : JSON.stringify(row)}\n`).join(''));
  return at;
};
const call = (name, args) => ({ type: 'PLANNER_RESPONSE', step_index: 4, tool_calls: [{ name, args }] });
const content = Array.from({ length: 90 }, (_, i) => `row ${i + 1}`).join('\n');
const diffOf = (shown) => shown.permission.blocks.filter((block) => block.type === 'diff');
// The same request for an edit, as agy draws one: what goes, what comes, and the rest left out.
const edited = { ...menu, permission: { ...menu.permission, toolName: 'Edit', blocks: [{ type: 'path', text: `${file}  +1 -3` }, { type: 'diff', text: '1 -a\n2 -b' }, menu.permission.blocks.at(-1)] } };

test('the whole file stands in the card in the place of the first lines and the note', async () => {
  assert.equal(menu.gemini.cut, true);
  const whole = await wholeChange(menu, record({ type: 'USER_INPUT' }, call('write_file', { Path: file.replace(/\\/g, '/'), Content: `${content}\n` })));
  assert.deepEqual([diffOf(whole).length, diffOf(whole)[0].text.split('\n').length, diffOf(whole)[0].text.split('\n').at(-1)], [1, 90, '+row 90']);
  assert.doesNotMatch(JSON.stringify(whole.permission.blocks), /not shown here/);
  assert.ok(whole.gemini.sign.startsWith(`${menu.gemini.sign}#`), 'the answer names what is on the screen, and the change that was shown');
});

test('an edit shows what goes and what comes', async () => {
  const whole = await wholeChange(edited, record(call('edit_file', { Path: file, Edits: [{ Target: 'a\nb', Replacement: 'c' }, { Target: 'd', Replacement: '' }] })));
  assert.equal(diffOf(whole)[0].text, '-a\n-b\n+c\n\n-d');
  assert.equal(await wholeChange(edited, record(call('edit_file', { Path: file, Edits: [{ Target: 'x\nb', Replacement: 'c' }] }))), edited, 'another edit of that file');
});

test('a call that is not certainly the one on the screen leaves the card as agy drew it', async () => {
  const args = { Path: file, Content: content };
  const mine = call('write_file', args);
  const twice = { type: 'PLANNER_RESPONSE', step_index: 4, tool_calls: [{ name: 'write_file', args }, { name: 'write_file', args: { ...args, Content: content.replace('row 90', 'other') } }] };
  for (const [why, rows] of Object.entries({
    'another file': [call('write_file', { Path: 'C:\\other.txt', Content: content })],
    'an older turn': [mine, { type: 'USER_INPUT' }],
    'a later step': [mine, call('run_command', { CommandLine: 'x' })],
    'fewer lines than agy counted': [call('write_file', { Path: file, Content: content.split('\n').slice(0, 70).join('\n') })],
    'other first lines': [call('write_file', { Path: file, Content: content.replace('row 2', 'line 2') })],
    'an edit': [call('edit_file', { Path: file, Edits: [{ Target: 'a', Replacement: 'b' }] })],
    'already answered': [mine, { type: 'CODE_ACTION', step_index: 5, status: 'DONE' }],
    'two that look alike': [twice],
    'a broken record': ['{broken'],
  })) assert.equal(await wholeChange(menu, record(...rows)), menu, why);
  // An edit never fills in the card of a new file, though its text fits.
  const added = await wholeChange({ ...menu, permission: { ...menu.permission, toolName: 'Write' } }, record(call('edit_file', { Path: file, Edits: [{ Target: '', Replacement: content }] })));
  assert.ok(!added.gemini.sign.includes('#'));
  // The first of the two is done, so the second is the one that asks.
  assert.match(diffOf(await wholeChange(menu, record(twice, { type: 'CODE_ACTION', step_index: 5, status: 'DONE' })))[0].text, /\+other$/);
  assert.equal(await wholeChange(menu, path.join(dir, 'none.jsonl')), menu);
  assert.equal(await wholeChange(menu, null), menu);
  const short = { ...menu, gemini: { ...menu.gemini, cut: undefined } };
  assert.equal(await wholeChange(short, 'x'), short);
});

test('a file longer than the card holds says how much is left', async () => {
  const rows = content.split('\n').map((line, i) => (i < 33 ? line : line.padEnd(1200, 'x')));
  const whole = await wholeChange(menu, record(call('write_file', { Path: file, Content: rows.join('\n') })));
  assert.match(whole.permission.blocks.at(-1).text, /^[\d,]+ more characters are not shown here/);
});

test('sixteen windows with such a card read their records once, and a request that looks the same is read again', async () => {
  let reads = 0;
  const cards = createCutChanges({ whole: (...args) => { reads += 1; return wholeChange(...args); } });
  const records = Array.from({ length: 16 }, (_, i) => {
    const at = path.join(dir, `w${i}.jsonl`);
    fs.writeFileSync(at, `${JSON.stringify(call('write_file', { Path: file, Content: content }))}\n`);
    return at;
  });
  const unknown = record(call('run_command', { CommandLine: 'x' }));
  let first;
  for (let pass = 0; pass < 3; pass += 1) {
    for (const [i, at] of records.entries()) first = await cards.show(`p${i}`, menu, at);
    assert.equal(await cards.show('odd', menu, unknown), pass ? await cards.show('odd', menu, unknown) : menu);
  }
  assert.equal(reads, 17, 'a request its record does not explain is remembered too');
  assert.match(diffOf(first)[0].text, /row 90$/);
  fs.appendFileSync(records[0], `${JSON.stringify({ type: 'CODE_ACTION', step_index: 5, status: 'ERROR' })}\n${JSON.stringify({ ...call('write_file', { Path: file, Content: content.replace('row 90', 'row X') }), step_index: 6 })}\n`);
  const again = await cards.show('p0', menu, records[0]);
  assert.match(diffOf(again)[0].text, /row X$/);
  assert.notEqual(again.gemini.sign, first.gemini.sign, 'so a click on the first card is not an answer to this one');
  for (let i = 0; i < 16; i += 1) cards.forget(`p${i}`);
  assert.equal(cards.size(), 1);
});
