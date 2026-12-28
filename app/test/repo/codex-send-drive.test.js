'use strict';

// The Codex send drive is a gate before a Codex install, so what it runs and
// what it says it proved are checked here, without Codex: it has to start a
// JavaScript entry point, read the newer footer spelling, and name only the
// cases it ran.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DRIVE = path.join(__dirname, '../../scripts/drive-codex-send-win.js');

function load() {
  // Asked of the source first: a drive with no such guard would start Codex.
  assert.match(fs.readFileSync(DRIVE, 'utf8'), /require\.main === module/, 'requiring the drive must not run it');
  return require(DRIVE);
}

test('both footer spellings read as idle, and as the changed effort', () => {
  const { IDLE_FOOTER_RE, HIGH_EFFORT_RE } = load();
  for (const model of ['GPT-6.1-Sol', 'GPT-6.1 Sol', 'GPT-6.3 Astra']) {
    assert.match(`› \n  ${model} low · C:\\work`, IDLE_FOOTER_RE, model);
    assert.match(`  ${model} high · C:\\work`, HIGH_EFFORT_RE, model);
    assert.doesNotMatch(`  ${model} low · C:\\work`, HIGH_EFFORT_RE, model);
  }
  assert.doesNotMatch('  Starting GPT session', IDLE_FOOTER_RE);
});

test('a JavaScript entry point is run through node, with its package version', (t) => {
  const { codexEntry } = load();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-drive-entry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pkg = path.join(root, 'node_modules', '@openai', 'codex');
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@openai/codex', version: '0.180.0' }));
  fs.writeFileSync(path.join(pkg, 'bin', 'codex.js'), '');
  const node = path.join(root, process.platform === 'win32' ? 'node.exe' : 'node');
  fs.writeFileSync(node, '');
  const entry = codexEntry(path.join(pkg, 'bin', 'codex.js'), { PATH: root });
  assert.deepEqual(entry, { argv: [node, path.join(pkg, 'bin', 'codex.js')], version: [0, 180, 0] });
});

test('a selection that matches no case is refused, and the effort change is a case like the rest', () => {
  const { selectCases, SCENARIOS } = load();
  assert.throws(() => selectCases('no such case', 0), /no case/i);
  assert.deepEqual(selectCases('short message', 0).map((c) => c.name), ['a short message (40 characters)']);
  assert.deepEqual(selectCases('effort', 0).map((c) => c.effort), [true]);
  assert.equal(selectCases('', 0).length, SCENARIOS.length);
  assert.equal(selectCases('', 2).length, 2);
});

test('the result names the cases that ran and claims nothing else', () => {
  const { summary, SCENARIOS } = load();
  const one = summary({ version: [0, 180, 0], load: 0, ran: ['a short message (40 characters)'], failures: [] });
  assert.match(one, /^PROOF OK/);
  assert.match(one, new RegExp(`1 of ${SCENARIOS.length} cases`));
  assert.match(one, /codex 0\.180\.0, 0 load worker\(s\)/);
  assert.match(one, /a short message \(40 characters\)/);
  assert.doesNotMatch(one, /image|effort|placeholder|multi-line/);
  assert.match(summary({ version: null, load: 4, ran: ['x'], failures: ['x: refused'] }), /^PROOF FAILED[\s\S]*x: refused/);
});
