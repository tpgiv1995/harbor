'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { sessionChanges, writesFiles, lineDiff } = require('../../src/main/providers/session-changes.js');

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'harbor-changes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    file(name, lines, eol = '\n') {
      const at = path.join(dir, name);
      fs.writeFileSync(at, lines.length ? lines.join(eol) + eol : '');
      return at;
    },
  };
}

// An invented Claude transcript: each call chains onto the record before it,
// the way the CLI writes them.
function claude(box) {
  const records = [];
  let last = null;
  let n = 0;
  const at = () => new Date(Date.UTC(2026, 0, 5, 14, 0, records.length)).toISOString();
  const push = (record, parent = last) => {
    const uuid = `u-${(n += 1)}`;
    records.push({ uuid, parentUuid: parent, isSidechain: false, timestamp: at(), cwd: box.dir, ...record });
    last = uuid;
    return records[records.length - 1];
  };
  const api = {
    prompt(text, { parent } = {}) {
      return push({ type: 'user', message: { role: 'user', content: text } }, parent === undefined ? last : parent);
    },
    call(name, input, result, { error = false } = {}) {
      const id = `toolu_${(n += 1)}`;
      push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
      return push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...(error ? { is_error: true } : {}) }] }, ...(result ? { toolUseResult: result } : {}) });
    },
    say(text) { return push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }); },
    edit(filePath, hunks, extra) {
      return api.call('Edit', { file_path: filePath, old_string: 'x', new_string: 'y' }, { filePath, originalFile: null, structuredPatch: hunks }, extra);
    },
    create(filePath, content) {
      return api.call('Write', { file_path: filePath, content }, { type: 'create', filePath, content, originalFile: null, structuredPatch: [] });
    },
    raw(record) { records.push(record); },
    write(name = 'session.jsonl') {
      const file = path.join(box.dir, name);
      fs.writeFileSync(file, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
      return file;
    },
  };
  return api;
}

const hunk = (oldStart, newStart, lines) => ({ oldStart, newStart, oldLines: lines.filter((l) => l[0] !== '+').length, newLines: lines.filter((l) => l[0] !== '-').length, lines });
const signed = (file) => file.hunks.flatMap((h) => h.lines).filter((l) => l.t !== 'ctx').map((l) => `${l.t === 'add' ? '+' : '-'}${l.t === 'add' ? l.new : l.old} ${l.s}`);
const numbers = (count, from = 1) => Array.from({ length: count }, (_, i) => `line ${i + from}`);

test('two edits of one file become one change numbered as the file is now', async (t) => {
  const box = sandbox(t);
  // line 10 became TEN, then two lines were added near the top, which pushed it down.
  const now = [...numbers(2), 'new a', 'new b', ...numbers(7, 3), 'TEN', ...numbers(10, 11)];
  const target = box.file('rail.js', now);
  const chat = claude(box);
  chat.prompt('change it');
  chat.edit(target, [hunk(7, 7, [' line 7', ' line 8', ' line 9', '-line 10', '+TEN', ' line 11', ' line 12', ' line 13'])]);
  chat.edit(target, [hunk(1, 1, [' line 1', ' line 2', '+new a', '+new b', ' line 3', ' line 4', ' line 5'])]);
  const got = await sessionChanges({ file: chat.write() });
  assert.equal(got.ok, true);
  assert.equal(got.files.length, 1);
  const [file] = got.files;
  assert.equal(file.note, null);
  assert.deepEqual(signed(file), ['+3 new a', '+4 new b', '-10 line 10', '+12 TEN']);
  assert.deepEqual([file.added, file.removed, file.status], [3, 1, 'edited']);
  assert.equal(file.hunks.every((h) => h.at === null), true);
  assert.equal(got.root, box.dir);
});

test('a line another session added is never listed, and numbers stay true', async (t) => {
  const box = sandbox(t);
  const now = ['their new first line', ...numbers(4), 'FIVE', ...numbers(4, 6)];
  const target = box.file('shared.js', now);
  const chat = claude(box);
  chat.prompt('go');
  chat.edit(target, [hunk(2, 2, [' line 2', ' line 3', ' line 4', '-line 5', '+FIVE', ' line 6', ' line 7', ' line 8'])]);
  const [file] = (await sessionChanges({ file: chat.write() })).files;
  // Today's numbers: the removed line is where it would be with only this session's change undone.
  assert.deepEqual(signed(file), ['-6 line 5', '+6 FIVE']);
  assert.equal(file.note, null);
});

test('when the file has changed since, each edit is shown on its own with its time', async (t) => {
  const box = sandbox(t);
  const target = box.file('gone.js', ['entirely different']);
  const chat = claude(box);
  chat.prompt('go');
  chat.edit(target, [hunk(1, 1, [' a', '-b', '+B', ' c'])]);
  chat.edit(target, [hunk(5, 5, [' e', '-f', '+F', ' g'])]);
  const [file] = (await sessionChanges({ file: chat.write() })).files;
  assert.match(file.note, /changed since/);
  assert.deepEqual(file.hunks.map((h) => h.part), [1, 2]);
  assert.equal(file.hunks.every((h) => Number.isFinite(Date.parse(h.at))), true);
  assert.ok(file.hunks[0].at < file.hunks[1].at, 'in the order they were made');
  assert.deepEqual(signed(file), ['-2 b', '+2 B', '-6 f', '+6 F']);
});

test('a new file, later edited, reads as one new file; CRLF and a mark at the start do not matter', async (t) => {
  const box = sandbox(t);
  const target = box.file('note.md', ['﻿one', 'TWO', 'three'], '\r\n');
  const chat = claude(box);
  chat.prompt('make it');
  chat.create(target, 'one\ntwo\nthree\n');
  chat.edit(target, [hunk(1, 1, [' one', '-two', '+TWO', ' three'])]);
  const [file] = (await sessionChanges({ file: chat.write() })).files;
  assert.equal(file.status, 'new');
  assert.equal(file.note, null);
  assert.deepEqual(signed(file), ['+1 one', '+2 TWO', '+3 three']);
});

test('a change taken back again is no change', async (t) => {
  const box = sandbox(t);
  const target = box.file('same.js', ['a', 'b', 'c']);
  const chat = claude(box);
  chat.prompt('try it');
  chat.edit(target, [hunk(1, 1, [' a', '-b', '+B', ' c'])]);
  chat.edit(target, [hunk(1, 1, [' a', '-B', '+b', ' c'])]);
  assert.deepEqual((await sessionChanges({ file: chat.write() })).files, []);
});

test('a refused edit, a failed edit and another chat branch are not changes', async (t) => {
  const box = sandbox(t);
  const kept = box.file('kept.js', ['KEPT']);
  const dropped = box.file('dropped.js', ['DROPPED']);
  const chat = claude(box);
  chat.prompt('first');
  const fork = chat.say('ready');
  chat.prompt('the thing I took back');
  chat.edit(dropped, [hunk(1, 1, ['-old', '+DROPPED'])]);
  chat.say('done');
  chat.prompt('the thing I meant', { parent: fork.uuid });
  chat.edit(kept, [hunk(1, 1, ['-old', '+KEPT'])]);
  chat.call('Edit', { file_path: path.join(box.dir, 'no.js'), old_string: 'a', new_string: 'b' }, 'Error: refused', { error: true });
  // A failed edit whose result still carries a patch.
  chat.edit(path.join(box.dir, 'half.js'), [hunk(1, 1, ['-a', '+b'])], { error: true });
  const got = await sessionChanges({ file: chat.write() });
  assert.deepEqual(got.files.map((f) => f.name), ['kept.js']);
  assert.ok(got.missing.includes('Edits from a rewound part of this chat are left out.'));
});

test('a rewind that reaches back through attachment records is still seen', async (t) => {
  const box = sandbox(t);
  const dropped = box.file('dropped.js', ['DROPPED']);
  const chat = claude(box);
  chat.prompt('first');
  const fork = chat.say('ready');
  chat.prompt('taken back');
  chat.edit(dropped, [hunk(1, 1, ['-old', '+DROPPED'])]);
  // The new branch starts with an attachment on the old point; the prompt hangs off it.
  chat.raw({ type: 'attachment', uuid: 'att-1', parentUuid: fork.uuid, isSidechain: false, timestamp: '2026-01-05T15:00:00.000Z' });
  chat.prompt('again', { parent: 'att-1' });
  assert.deepEqual((await sessionChanges({ file: chat.write() })).files, []);
});

test('a prompt pointing at a record that is not there drops nothing', async (t) => {
  const box = sandbox(t);
  const target = box.file('a.js', ['A']);
  const chat = claude(box);
  chat.prompt('first');
  chat.edit(target, [hunk(1, 1, ['-old', '+A'])]);
  chat.prompt('next', { parent: 'no-such-record' });
  const got = await sessionChanges({ file: chat.write() });
  assert.deepEqual(got.files.map((f) => f.name), ['a.js']);
  assert.deepEqual(got.missing, []);
});

test('sinceKey limits the answer to the one turn that began then', async (t) => {
  const box = sandbox(t);
  const one = box.file('one.js', ['ONE']);
  const two = box.file('two.js', ['TWO', 'mid', 'x', 'x', 'x', 'x', 'x', 'x', 'LATER']);
  const three = box.file('three.js', ['THREE']);
  const chat = claude(box);
  chat.prompt('turn one');
  chat.edit(one, [hunk(1, 1, ['-old', '+ONE'])]);
  const second = chat.prompt('turn two');
  chat.edit(two, [hunk(1, 1, ['-old', '+TWO', ' mid', ' x', ' x'])]);
  chat.prompt('turn three');
  chat.edit(three, [hunk(1, 1, ['-old', '+THREE'])]);
  chat.edit(two, [hunk(6, 6, [' x', ' x', ' x', '-was', '+LATER'])]);
  const file = chat.write();
  const got = await sessionChanges({ file, sinceKey: second.timestamp });
  assert.deepEqual(got.files.map((f) => f.name), ['two.js']);
  assert.deepEqual(signed(got.files[0]), ['-1 old', '+1 TWO']);
  assert.match(got.files[0].note, /changed again later/);
  assert.equal((await sessionChanges({ file })).files.length, 3);
});

test('a result with no patch gives the change with no line numbers', async (t) => {
  const box = sandbox(t);
  const target = path.join(box.dir, 'plain.js');
  const chat = claude(box);
  chat.prompt('go');
  chat.call('Edit', { file_path: target, old_string: 'a\nb', new_string: 'a\nc' }, null);
  const [file] = (await sessionChanges({ file: chat.write() })).files;
  assert.deepEqual(file.hunks[0].lines.map((l) => [l.t, l.old, l.new]), [['ctx', null, null], ['del', null, null], ['add', null, null]]);
  assert.equal(file.hunks[0].header, '');
  assert.match(file.note, /line numbers/);
});

test('commands that write files and helper agents are named as not listed', async (t) => {
  const box = sandbox(t);
  const chat = claude(box);
  chat.prompt('go');
  chat.call('Bash', { command: 'ls -la && cat a.js' }, null);
  assert.deepEqual((await sessionChanges({ file: chat.write('quiet.jsonl') })).missing, []);
  chat.call('Bash', { command: 'sed -i s/a/b/ a.js' }, null);
  chat.call('Agent', { description: 'look around' }, null);
  assert.deepEqual((await sessionChanges({ file: chat.write('loud.jsonl') })).missing, [
    'Files changed by commands are not listed.', 'Changes made by helper agents are not listed.',
  ]);
});

test('which commands count as writing', () => {
  for (const command of ['echo hi > out.txt', 'cat a >> b.log', 'sed -i s/a/b/ x', 'rm -rf dist', 'cd app && git checkout -- a.js', 'npm install left-pad', 'Set-Content -Path a -Value b', "node -e \"require('fs').writeFileSync('a','b')\""]) {
    assert.equal(writesFiles(command), true, command);
  }
  for (const command of ['ls -la', 'npm test 2>&1', 'node x.js > /dev/null', 'git status && git diff', 'grep -n "a => b" x.js', 'node -e "const f = (a) => a"', 'rg "x -> y" src', '']) {
    assert.equal(writesFiles(command), false, command);
  }
});

test('the limits stop the read, newest first, and say what is left out', async (t) => {
  const box = sandbox(t);
  const chat = claude(box);
  chat.prompt('many');
  for (let i = 1; i <= 5; i += 1) chat.create(box.file(`f${i}.js`, ['a', 'b']), 'a\nb\n');
  const file = chat.write();
  const byFiles = await sessionChanges({ file, limits: { maxFiles: 2 } });
  assert.deepEqual(byFiles.files.map((f) => f.name), ['f4.js', 'f5.js']);
  assert.equal(byFiles.tooBig, true);
  assert.deepEqual(byFiles.missing, ['Older changes are left out: the list stops at 2 files.']);
  const byLines = await sessionChanges({ file, limits: { maxLines: 4 } });
  assert.deepEqual(byLines.files.map((f) => f.name), ['f4.js', 'f5.js']);
  assert.match(byLines.missing[0], /stops at 4 lines/);
  const cutFile = await sessionChanges({ file, limits: { maxFileLines: 1, maxFiles: 1 } });
  assert.equal(cutFile.files[0].truncated, true);
  assert.equal(cutFile.files[0].hunks[0].lines.length, 1);
  // A cut file spends only what it shows of the line budget.
  const spent = await sessionChanges({ file, limits: { maxFileLines: 1, maxLines: 5 } });
  assert.equal(spent.files.length, 5);
  const byBytes = await sessionChanges({ file, limits: { maxBytes: 900, chunkBytes: 128 } });
  assert.ok(byBytes.files.length < 5);
  assert.equal(byBytes.tooBig, true);
});

test('records that straddle the read pieces are read whole, and request copies are passed over', async (t) => {
  const box = sandbox(t);
  const target = box.file('big.js', ['é'.repeat(3000)]);
  const chat = claude(box);
  chat.prompt('go');
  chat.create(target, `${'é'.repeat(3000)}\n`);
  chat.raw({ type: 'api-request', messages: [{ type: 'tool_use', structuredPatch: [] }] });
  const got = await sessionChanges({ file: chat.write(), limits: { chunkBytes: 101 } });
  assert.equal(got.files.length, 1);
  assert.equal(got.files[0].status, 'new');
  assert.equal(got.files[0].hunks[0].lines[0].s.length, 2001, 'a very long line is cut, with a mark');
  // What the copy of a request holds is never read as something the session did.
  chat.raw({ type: 'api-request', messages: [{ type: 'tool_use', name: 'Agent', input: {} }], structuredPatch: [] });
  assert.deepEqual((await sessionChanges({ file: chat.write() })).missing, []);
});

const codexLog = (box, events) => {
  const file = path.join(box.dir, 'rollout.jsonl');
  fs.writeFileSync(file, `${events.map((payload, i) => JSON.stringify({ timestamp: new Date(Date.UTC(2026, 0, 5, 9, 0, i)).toISOString(), type: payload.kind || 'event_msg', payload })).join('\n')}\n`);
  return file;
};
const fileChange = (changes, status = 'completed') => ({ type: 'item_completed', item: { type: 'FileChange', status, changes } });

test('Codex: numbered patches, new and deleted files, a rename and a rolled back turn', async (t) => {
  const box = sandbox(t);
  const kept = box.file('kept.py', ['a', 'B', 'c']);
  const moved = box.file('renamed.py', ['z']);
  const fresh = box.file('fresh.py', ['hello']);
  const gone = path.join(box.dir, 'old.py');
  const file = codexLog(box, [
    { kind: 'turn_context', cwd: box.dir },
    { type: 'task_started' },
    fileChange({ [kept]: { type: 'update', unified_diff: '@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n' } }),
    fileChange({ [fresh]: { type: 'add', content: 'hello\n' } }),
    fileChange({ [gone]: { type: 'delete', content: 'bye\n' } }),
    fileChange({ [path.join(box.dir, 'was.py')]: { type: 'update', move_path: moved, unified_diff: '@@ -1 +1 @@\n-y\n+z\n' } }),
    fileChange({ [path.join(box.dir, 'failed.py')]: { type: 'add', content: 'x\n' } }, 'failed'),
    { type: 'task_started' },
    fileChange({ [path.join(box.dir, 'rolled.py')]: { type: 'add', content: 'x\n' } }),
    { type: 'thread_rolled_back', num_turns: 1 },
  ]);
  const got = await sessionChanges({ file, provider: 'codex' });
  assert.deepEqual(got.files.map((f) => [f.name, f.status]), [['kept.py', 'edited'], ['fresh.py', 'new'], ['old.py', 'deleted'], ['renamed.py', 'edited']]);
  assert.deepEqual(signed(got.files[0]), ['-2 b', '+2 B']);
  assert.deepEqual(signed(got.files[2]), ['-1 bye']);
  assert.match(got.files[3].from, /was\.py$/);
  assert.equal(got.root, box.dir);
  assert.ok(got.missing.includes('Edits from a rewound part of this chat are left out.'));
});

test('Codex: one turn is found by the time of its prompt, which follows task_started', async (t) => {
  const box = sandbox(t);
  const one = box.file('one.py', ['1']);
  const two = box.file('two.py', ['2']);
  const three = box.file('three.py', ['3']);
  const add = (target, content) => fileChange({ [target]: { type: 'add', content } });
  const events = [
    { type: 'task_started' }, { type: 'user_message', message: 'a' }, add(one, '1\n'),
    { type: 'task_started' }, { type: 'user_message', message: 'b' }, add(two, '2\n'),
    { type: 'task_started' }, { type: 'user_message', message: 'c' }, add(three, '3\n'),
  ];
  const file = codexLog(box, events);
  const since = new Date(Date.UTC(2026, 0, 5, 9, 0, 4)).toISOString();
  assert.deepEqual((await sessionChanges({ file, provider: 'codex', sinceKey: since })).files.map((f) => f.name), ['two.py']);
});

test('Gemini: a line number is used only when the result counts agree with the call', async (t) => {
  const box = sandbox(t);
  const sure = box.file('sure.py', ['a', 'b', 'NEW', 'd']);
  const unsure = box.file('unsure.py', ['q']);
  const step = (i, type, extra) => JSON.stringify({ step_index: i, type, status: 'DONE', created_at: new Date(Date.UTC(2026, 0, 5, 8, 0, i)).toISOString(), ...extra });
  const file = path.join(box.dir, 'transcript_full.jsonl');
  fs.writeFileSync(file, [
    step(0, 'USER_INPUT', { content: '<USER_REQUEST>go</USER_REQUEST>' }),
    step(1, 'PLANNER_RESPONSE', { tool_calls: [
      { name: 'edit_file', args: { Path: sure, Target: 'old', Replacement: 'NEW' } },
      { name: 'edit_file', args: { Path: unsure, Target: 'p', Replacement: 'q' } },
    ] }),
    step(2, 'GENERIC', { content: `Made 1 replacement in ${sure} starting at line 3 (+1/-1 lines).` }),
    step(3, 'GENERIC', { content: `Made 1 replacement in ${unsure} starting at line 9 (+4/-4 lines).` }),
  ].join('\n') + '\n');
  const got = await sessionChanges({ file, provider: 'gemini' });
  assert.deepEqual(got.files.map((f) => f.name), ['sure.py', 'unsure.py']);
  assert.deepEqual(signed(got.files[0]), ['-3 old', '+3 NEW']);
  assert.deepEqual(got.files[1].hunks[0].lines.map((l) => l.new), [null, null]);
});

test('a chat that cannot be read says why, and Cursor says it keeps no record', async (t) => {
  const box = sandbox(t);
  assert.equal((await sessionChanges({ file: path.join(box.dir, 'nope.jsonl') })).reason, 'gone');
  const cursor = await sessionChanges({ file: path.join(box.dir, 'nope.jsonl'), provider: 'cursor' });
  assert.equal(cursor.ok, true);
  assert.match(cursor.missing[0], /do not record/);
});

test('the line diff keeps what did not change', () => {
  assert.deepEqual(lineDiff(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e']), [' a', '-b', '+x', ' c', ' d', '+e']);
});
