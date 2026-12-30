'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { flatMark } = require('../support/flat-mark.js');

const BIN = path.resolve(__dirname, '../../../bin/harbor-icon');

function run(t, ...args) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-icon-cli-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  // No key and no home of the real user: nothing here may cost a picture.
  const env = { ...process.env, USERPROFILE: home, HOME: home, OPENAI_API_KEY: '', HARBOR_ICON_GEN_KEY: '', HARBOR_PROJECT_ICONS_DIR: path.join(home, 'icons') };
  return { home, call: (...more) => spawnSync(process.execPath, [BIN, ...args, ...more], { encoding: 'utf8', env, windowsHide: true }) };
}

test('a drawing made elsewhere becomes an icon, and its shapes can be had alone', (t) => {
  const { home, call } = run(t, 'trace');
  const drawing = path.join(home, 'flat.png');
  const out = path.join(home, 'new', 'icon.svg');
  fs.writeFileSync(drawing, flatMark('orange'));

  const result = call(drawing, '--color', 'orange', '--out', out, '--mark');

  assert.equal(result.status, 0, result.stderr);
  assert.match(fs.readFileSync(out, 'utf8'), /^<svg .*data-hue="orange"/u);
  const mark = JSON.parse(result.stdout);
  assert.deepEqual([mark.w, mark.hue, mark.l.map(([part]) => part)], [0, 'orange', ['ink', 'main']]);
});

test('the prompt is printed for any image model', (t) => {
  const result = run(t, 'prompt', '--idea', 'a bold navy anchor', '--color', 'azure').call();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /a bold navy anchor/u);
  assert.match(result.stdout, /#179FE3/u);
});

test('what cannot be done is said on stderr, with exit 1 and nothing written', (t) => {
  const { home } = run(t);
  for (const [args, says] of [
    [['trace', path.join(home, 'none.png'), '--color', 'blue', '--out', path.join(home, 'x.svg')], /none\.png/u],
    [['prompt', '--idea', 'a bold navy anchor', '--color', 'beige'], /unknown color "beige"/u],
    [['make', path.join(home, 'gone')], /not found/u],
    [['make', home, '--idea', 'a bold navy anchor'], /go together/u],
    [['make', home, '--idea', 'a bold navy anchor', '--color', 'blue'], /no OpenAI key/u],
    [['paint'], /unknown command/u],
  ]) {
    const result = run(t, ...args).call();
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, says);
  }
  assert.equal(fs.existsSync(path.join(home, 'x.svg')), false);
});
