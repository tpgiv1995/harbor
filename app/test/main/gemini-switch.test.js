'use strict';

// Another model or effort in a running Gemini window, and the account's own default as it was (2026-12-31). The screens
// are agy 1.6.7's, measured idle and in the middle of a turn.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { realTmpDir } = require('../support/real-tmpdir.js');
const { geminiSwitch, sameFamily, footerModel, switchAnswer, keepingDefault } = require('../../src/main/providers/gemini-switch.js');
const { createSessionSend, createLinkRegistry } = require('../../src/main/session-send.js');
const { geminiSwitchCommand } = require('../../src/renderer/session-model-options.cjs');
const { currentModel, isReconfigure, pendingSwitch } = require('../../src/renderer/session-config-mode.cjs');

const RULE = '─'.repeat(120);
const set = (label) => `> /model\n  ⎿  Model set to ${label}\n`;

// A window of agy 1.6.7 that takes /model and /effort, and saves the pick as the account's default, as the real one does.
const labelOf = (id) => { const [, , family, level] = id.split('-'); return `Gemini ${family[0].toUpperCase()}${family.slice(1)} (${level[0].toUpperCase()}${level.slice(1)})`; };
function rig(t, { busy = false, silent = false, names = true, settings = '{\n  "model": "Gemini Helium (High)",\n  "theme": "dark"\n}\n' } = {}) {
  const dir = fs.mkdtempSync(path.join(realTmpDir(), 'gemini-switch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const account = path.join(dir, 'second');
  const file = path.join(account, '.gemini', 'antigravity-cli', 'settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (settings !== null) fs.writeFileSync(file, settings);
  const state = { draft: '', above: 'Antigravity CLI 1.6.7\n', model: 'gemini-4-hydrogen-low', keys: [] };
  const save = (model) => { let now = {}; try { now = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ } fs.writeFileSync(file, JSON.stringify({ ...now, model })); };
  const answer = (text) => {
    if (silent) return '';
    const [command, value] = text.slice(1).split(' ');
    if (command === 'effort') { state.model = state.model.replace(/-\w+$/, `-${value}`); save(labelOf(state.model)); state.onSaved?.(save); return `> /effort\n  ⎿  Effort set to ${value}\n`; }
    if (value === 'gemini-9-nothing') return '> /model\n  ⎿  Invalid model "gemini-9-nothing" (available: gemini-4-neon-high,\n     gemini-4-neon-low)\n';
    save(value); state.model = value;
    return set(value);
  };
  const deps = {
    snapshot: async () => ({ panes: [{ pane_id: 'pane-1', workspace_id: 'ws-1', provider_home: account }], workspaces: [] }),
    readPane: async () => `${state.above}${busy ? '⣾ Running command... 1s\n└ Tip: Use @ to mention files.\n' : ''}${RULE}\n>${state.draft ? ` ${state.draft}` : ''}\n${RULE}\n${busy ? 'esc to cancel' : '? for shortcuts'}      auto${names ? ` · ${labelOf(state.model)}` : ''}`,
    terminalBridge: {
      getState: () => ({ controlledPaneId: 'pane-1' }), requestFocusPane: async () => ({ ok: true }),
      sendInput: (_pane, text) => {
        state.keys.push(text);
        if (text !== '\r') state.draft += text;
        else { state.above += answer(state.draft); state.draft = ''; }
        return { ok: true };
      },
    },
    launchActions: {}, getSessionMeta: async () => ({ cwd: dir }), links: createLinkRegistry(), projectLabelForCwd: () => 'proof',
    sleep: async () => {}, captureDir: path.join(dir, 'captures'), sendLogFile: path.join(dir, 'send-log.jsonl'), contextDir: path.join(dir, 'context'),
  };
  const send = createSessionSend(deps);
  return { dir, file, state, settings: () => JSON.parse(fs.readFileSync(file, 'utf8')), type: (text) => send.send({ sessionId: 'pane:pane-1', provider: 'gemini', text, pane: { paneId: 'pane-1', workspaceId: 'ws-1' } }) };
}

test('a switch is a model\'s exact id or a level; everything else of those two commands is not', () => {
  assert.equal(geminiSwitch('/model gemini-4-neon-low'), '/model gemini-4-neon-low');
  assert.equal(geminiSwitch(' /Model  GEMINI-pro-orchestrator-neon '), '/model gemini-pro-orchestrator-neon');
  assert.equal(geminiSwitch('/effort xhigh'), '/effort xhigh');
  // Measured: "/model gemini-4-hydrogen low" went to the model as a message.
  for (const text of ['/model', '/effort', '/model gemini-4-hydrogen low', '/model neon', '/effort bogus', '/modelling gemini-4', 'use /model gemini-4-neon', '/model gemini-4-neon\nand go on']) assert.equal(geminiSwitch(text), null, text);
});

for (const busy of [false, true]) {
  test(`the window changes ${busy ? 'in the middle of a turn' : 'at once'}, and the account's default stays what it was`, async (t) => {
    const r = rig(t, { busy });
    assert.equal((await r.type('/model gemini-4-neon-low')).ok, true);
    assert.deepEqual(r.state.keys, ['/model gemini-4-neon-low', '\r']);
    assert.equal(r.state.model, 'gemini-4-neon-low');
    assert.deepEqual(r.settings(), { model: 'Gemini Helium (High)', theme: 'dark' });
    assert.equal((await r.type('/effort high')).ok, true);
    assert.deepEqual(r.settings(), { model: 'Gemini Helium (High)', theme: 'dark' });
    assert.deepEqual(fs.readdirSync(path.dirname(r.file)), ['settings.json']);
  });
}

test('an account that never had a default has none afterwards', async (t) => {
  const none = rig(t, { settings: null });
  await none.type('/model gemini-4-neon-low');
  assert.deepEqual(none.settings(), {});
  const other = rig(t, { settings: '{"theme":"dark"}' });
  await other.type('/model gemini-4-neon-low');
  assert.deepEqual(other.settings(), { theme: 'dark' });
});

test('a model agy does not have is told in agy\'s words, and no answer is never called done', async (t) => {
  await assert.rejects(rig(t).type('/model gemini-9-nothing'), (error) => {
    assert.equal(error.code, 'GEMINI_SWITCH_REFUSED');
    assert.match(error.message, /Invalid model "gemini-9-nothing" \(available: gemini-4-neon-high, gemini-4-neon-low\)/);
    return true;
  });
  await assert.rejects(rig(t, { silent: true }).type('/model gemini-4-neon-low'), { code: 'GEMINI_SWITCH_UNCONFIRMED' });
});

test('settings Harbor cannot read are not risked: nothing is typed', async (t) => {
  const r = rig(t, { settings: '{ "model": ' });
  await assert.rejects(r.type('/model gemini-4-neon-low'), { code: 'GEMINI_SETTINGS_UNREADABLE' });
  assert.deepEqual(r.state.keys, []);
});

test('two switches on one account at the same moment do not take each other\'s pick for the default', async (t) => {
  const r = rig(t);
  const { withLock } = require('../../src/shared/os-lock.cjs');
  const pick = (model) => keepingDefault(path.dirname(r.file), async () => {
    await new Promise((done) => { setTimeout(done, 20); });
    fs.writeFileSync(r.file, JSON.stringify({ ...r.settings(), model }));
  }, { lock: (name, work) => withLock(name, work, { waitMs: 5000 }) });
  await Promise.all(['one', 'two', 'three'].map(pick));
  assert.equal(r.settings().model, 'Gemini Helium (High)');
});

test('an older answer on the screen is not this switch\'s', () => {
  const box = `${RULE}\n>\n${RULE}\n? for shortcuts`;
  const before = `hello\n${set('Gemini Neon (Low)')}${box}`;
  assert.equal(switchAnswer(before, before), null);
  assert.equal(switchAnswer(before, `hello\n${set('Gemini Neon (Low)')}  A new line of the running answer\n${box}`), null);
  assert.equal(switchAnswer(before, `hello\n${set('Gemini Neon (Low)')}${set('Gemini Neon (Low)')}${box}`).ok, true, 'the same pick again');
  assert.equal(switchAnswer(`x\n${set('A')}${box}`, `${set('B')}${box}`).words, 'Model set to B', 'the first one scrolled away');
  // A reply that quotes the command is not an answer.
  assert.equal(switchAnswer(box, `  Type this:\n  > /model gemini-4-neon-low\n  and press enter\n${box}`), null);
});

test('/logout, /statusline, /resume, and a bare /model are refused with what to do instead', async (t) => {
  const r = rig(t);
  for (const [text, words] of [['/logout', /signs every session/], ['/resume', /from Harbor's list/], ['/switch x', /from Harbor's list/], ['/statusline', /status line Harbor follows/], ['/model', /model button/], ['/effort', /model button/], ['/model gemini-4-neon low', /exact id/]]) {
    await assert.rejects(r.type(text), (error) => { assert.equal(error.code, 'GEMINI_COMMAND_REFUSED'); assert.match(error.message, words); return true; });
  }
  assert.deepEqual(r.state.keys, []);
});

test('the desktop and the phone make one command of a model and an effort', () => {
  const providerOptions = { effortsByModel: { 'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'], 'gemini-4-hydrogen': ['low', 'medium', 'high'], 'gemini-pro-orchestrator-neon': [] } };
  const command = (pick) => geminiSwitchCommand({ providerOptions, ...pick });
  assert.equal(command({ model: 'gemini-4-neon', effort: 'xhigh' }), '/model gemini-4-neon-xhigh');
  assert.equal(command({ model: 'gemini-4-neon', effort: null, current: 'medium' }), '/model gemini-4-neon-medium', 'the effort it has goes along');
  assert.equal(command({ model: 'gemini-4-hydrogen', current: 'xhigh' }), '/model gemini-4-hydrogen', 'a level it does not have is left to agy');
  assert.equal(command({ model: 'gemini-pro-orchestrator-neon', effort: 'high' }), '/model gemini-pro-orchestrator-neon');
  assert.equal(command({ effort: 'low' }), '/effort low');
  assert.equal(command({}), null);
  // The window's header names the model with its effort; the menu's rows are families.
  const header = { model: { id: 'gemini-4-neon-high', tone: 'other' }, effort: 'high' };
  assert.equal(currentModel(header, null, 'default'), 'gemini-4-neon');
  assert.equal(currentModel({ model: { id: 'gemini-pro-orchestrator-neon', tone: 'other' } }), 'gemini-pro-orchestrator-neon');
  assert.deepEqual(pendingSwitch({ provider: 'gemini', header, model: 'gemini-4-neon', effort: 'high', effortPicked: true }), { model: null, effort: null });
  const gemini = { provider: 'gemini', runningProvider: 'gemini', sessionId: '01a14000-0000-7000-8000-000000000001' };
  assert.equal(isReconfigure({ ...gemini, paneId: 'p1', drivable: true }), true);
  assert.equal(isReconfigure({ ...gemini, paneId: 'p1', drivable: false }), false, 'a worker\'s window is not typed into');
  assert.equal(isReconfigure({ ...gemini, paneId: null }), true);
});

test('an old answer that scrolls up is not a new one, and an answer to something else is not this one\'s', () => {
  const box = `${RULE}\n>\n${RULE}\n? for shortcuts`;
  const old = set('Gemini Neon (Low)');
  const more = Array.from({ length: 6 }, (_, i) => `  line ${i}\n`).join('');
  assert.equal(switchAnswer(`x\n${old}${more}${box}`, `${old}${more}  one more line\n${box}`, '/model gemini-4-neon-low'), null, 'a line above it scrolled away');
  const runs = (name) => `${box} · ${name}`;
  assert.equal(switchAnswer(`${old}${more}${runs('Gemini Neon (High)')}`, `${more}${old}${runs('Gemini Neon (Low)')}`, '/model gemini-4-neon-low').ok, true, 'the same pick again, and agy runs it');
  const waiting = '▸ one\n▸ two\n▸ three\n▸ four\n';
  assert.equal(switchAnswer(`${old}${waiting}${runs('Gemini Neon (High)')}`, `${old}${runs('Gemini Neon (High)')}`, '/model gemini-4-neon-low'), null, 'only the rows under it went');
  assert.equal(switchAnswer(box, `${set('Gemini Neon (High)')}${box}`, '/model gemini-4-neon-low'), null, 'somebody else\'s pick');
  assert.equal(switchAnswer(box, `${old}${box}`, '/effort low'), null);
  assert.equal(switchAnswer(box, `${set('Gemini Pro Orchestrator (Neon)')}${box}`, '/model gemini-pro-orchestrator-neon').ok, true);
});

test('only what this switch saved is undone, and a default that could not be put back is told', async (t) => {
  const r = rig(t);
  const lock = (_name, work) => work();
  const pick = (model) => fs.writeFileSync(r.file, JSON.stringify({ ...r.settings(), model }));
  await assert.rejects(keepingDefault(path.dirname(r.file), async () => { pick('Gemini Argon'); throw new Error('the box was busy'); }, { lock, sent: () => false, sleep: async () => {} }), /busy/);
  assert.equal(r.settings().model, 'Gemini Argon', 'another terminal changed it, and nothing was typed here');
  await keepingDefault(path.dirname(r.file), async () => { pick('Gemini Argon (High)'); }, { lock, mine: (model) => /Neon/.test(model), sleep: async () => {} });
  assert.equal(r.settings().model, 'Gemini Argon (High)');
  const failed = [];
  const io = { ...fs.promises, rename: async () => { throw new Error('EPERM'); } };
  await keepingDefault(path.dirname(r.file), async () => { pick('Gemini Neon (Low)'); }, { lock, io, failed: (model) => failed.push(model), sleep: async () => {} });
  assert.deepEqual(failed, ['Gemini Neon (Low)']);
});

test('an effort alone undoes the default only for the model this window runs, and a save in between is kept', async (t) => {
  assert.equal(footerModel('reply\n? for shortcuts · Gemini Hydrogen (Low)'), 'Gemini Hydrogen (Low)');
  assert.equal(footerModel('reply\nesc to cancel'), null);
  const last = (name) => footerModel(fs.readFileSync(path.join(__dirname, '../fixtures', name), 'utf8'));
  assert.equal(last('gemini-167/idle.txt'), 'Gemini Hydrogen (low)', 'as a wide window writes it');
  assert.equal(last('gemini-167/child-command.txt'), 'Gemini Hydrogen (low)', 'with more behind it');
  assert.equal(footerModel('reply\nesc to cancel · Orchestrator (Neon)'), 'Orchestrator (Neon)');
  assert.deepEqual([sameFamily('/effort medium', 'Gemini Hydrogen (Medium)', 'Gemini Hydrogen (Low)'), sameFamily('/effort medium', 'gemini-4-hydrogen-medium', 'Gemini Hydrogen (Low)'),
    sameFamily('/effort medium', 'Gemini Argon (Medium)', 'Gemini Hydrogen (Low)'), sameFamily('/model gemini-4-neon-low', 'Gemini Neon (Low)', 'Gemini Hydrogen (Low)')], [true, true, false, true]);
  const r = rig(t);
  let first = true;
  const io = { ...fs.promises, writeFile: async (file, text) => {
    await fs.promises.writeFile(file, text);
    if (first) { first = false; fs.writeFileSync(r.file, JSON.stringify({ ...r.settings(), theme: 'light' })); }
  } };
  await keepingDefault(path.dirname(r.file), async () => { fs.writeFileSync(r.file, JSON.stringify({ ...r.settings(), model: 'Gemini Neon (Low)' })); }, { lock: (_n, work) => work(), io, sleep: async () => {} });
  assert.deepEqual(r.settings(), { model: 'Gemini Helium (High)', theme: 'light' });
  assert.deepEqual(fs.readdirSync(path.dirname(r.file)), ['settings.json']);
});

test('an effort alone waits until Gemini has named the model it runs', async (t) => {
  const r = rig(t, { names: false });
  await assert.rejects(r.type('/effort medium'), { code: 'GEMINI_MODEL_UNKNOWN' });
  assert.deepEqual([r.state.keys, r.settings().model], [[], 'Gemini Helium (High)']);
  assert.equal((await r.type('/model gemini-4-neon-low')).ok, true, 'a model names itself');
});

test('a default somebody saved in the same moment stays theirs', async (t) => {
  const r = rig(t);
  r.state.onSaved = (save) => save('Gemini Argon (Medium)');
  assert.equal((await r.type('/effort medium')).ok, true);
  assert.equal(r.settings().model, 'Gemini Argon (Medium)');
});
