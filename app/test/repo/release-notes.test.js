'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { answered, downloadPage, files, giveVersion, nextVersion, section, waiting, whatsNew } = require('../../scripts/lib/release-notes.cjs');

const LIST = '# Release notes\n\n## Unreleased\n\n- One.\n- Two, on\n  two lines.\n\n## 0.2.0 (2026-11-27)\n\n- Old.\n';

test('the next version is a small step unless one is named, and never a step back', () => {
  assert.equal(nextVersion('0.2.0'), '0.2.1');
  assert.equal(nextVersion('0.2.9'), '0.2.10');
  assert.equal(nextVersion('0.2.1', '0.3.0'), '0.3.0');
  assert.equal(nextVersion('0.9.4', '1.0.0'), '1.0.0');
  for (const wrong of ['0.2.0', '0.1.9', '0.3', 'v0.3.0', 'next']) assert.throws(() => nextVersion('0.2.0', wrong));
});

test('Unreleased becomes the version and starts empty again', () => {
  const next = giveVersion(LIST, '0.3.0', '2026-12-27');
  assert.equal(waiting(LIST), 2);
  assert.equal(waiting(next), 0);
  assert.equal(section(next, '## 0.3.0'), '- One.\n- Two, on\n  two lines.');
  assert.equal(section(next, '## 0.2.0'), '- Old.');
  assert.throws(() => giveVersion(next, '0.3.1', '2026-12-28'), /nothing stands/);
  assert.throws(() => giveVersion(LIST, '0.2.0', '2026-12-28'), /already has/);
});

test('Windows line endings stay as they are', () => {
  const next = giveVersion(LIST.replace(/\n/g, '\r\n'), '0.3.0', '2026-12-27');
  assert.equal(next.replace(/\r\n/g, '').includes('\n'), false);
  assert.equal(waiting(next), 0);
});

test('a version is found by its whole number', () => {
  assert.equal(section('## 0.2.10 (2026-12-27)\n\n- Ten.\n', '## 0.2.1'), null);
});

test('the download page takes the highlights when there are some, else the whole list', () => {
  assert.equal(whatsNew(LIST, '0.2.0'), '- Old.');
  const marked = '## 0.3.0 (2026-12-27)\n\n### Highlights\n\n- Big.\n\n### Everything\n\n- Small.\n';
  assert.equal(whatsNew(marked, '0.3.0'), '- Big.');
  const page = downloadPage(marked, '0.3.0', 'someone/harbor');
  for (const name of Object.values(files('0.3.0'))) assert.ok(page.includes(name), name);
  assert.ok(page.includes('someone/harbor/blob/v0.3.0/CHANGELOG.md'));
  assert.equal(page.includes('Small.'), false);
});

test('the files on the page are the ones the packager writes', () => {
  const { build } = require('../../package.json');
  const name = (pattern, arch, ext) => pattern.replace('${productName}', build.productName).replace('${version}', '1.2.3').replace('${arch}', arch).replace('${ext}', ext);
  const f = files('1.2.3');
  assert.equal(f.windows, name((build.nsis?.artifactName || build.win?.artifactName), 'x64', 'exe'));
  assert.equal(f.macArm, name((build.dmg?.artifactName || build.mac?.artifactName), 'arm64', 'dmg'));
  assert.equal(f.deb, name(build.linux.artifactName, 'amd64', 'deb'));
});

test('the real change list can be read', () => {
  const real = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'CHANGELOG.md'), 'utf8');
  assert.ok(section(real, '## Unreleased') !== null);
  assert.ok(whatsNew(real, '0.2.0').length > 100);
});

test('a request GitHub does not answer is made again, and a refusal is not', () => {
  const ask = (...answers) => {
    const waits = [];
    let n = 0;
    const got = answered(() => answers[Math.min(n++, answers.length - 1)], { sleep: (ms) => waits.push(ms) });
    return { got, asked: n, waits: waits.length };
  };
  const lost = { status: 1, stderr: 'Get "https://api.github.com/repos/a/b": net/http: TLS handshake timeout' };
  const good = { status: 0, stdout: '[]' };
  assert.deepEqual(ask(lost, lost, good), { got: good, asked: 3, waits: 2 });
  assert.equal(ask(lost).asked, 6, 'and not for ever');
  const refused = { status: 1, stderr: 'HTTP 404: Not Found' };
  assert.deepEqual(ask(refused, good), { got: refused, asked: 1, waits: 0 });
});
