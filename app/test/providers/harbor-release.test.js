'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHarborRelease, releasesIn, changesIn, repoOf } = require('../../src/main/providers/harbor-release.js');

const BODY = (lines) => `## Download\r\n\r\n| Windows | \`Harbor-Setup.exe\` |\r\n\r\n- not a change\r\n\r\n## What's new\r\n\r\n### Highlights\r\n\r\n${lines.join('\r\n')}\r\n\r\n## Thanks\r\n\r\n- neither is this\r\n`;
const release = (version, lines = [`- **Change in ${version}.** More of it.`], more = {}) => ({ tag_name: `v${version}`, draft: false, prerelease: false, published_at: '2026-01-02T03:04:05Z', body: BODY(lines), ...more });

function setup(t, { version = '0.4.2', packaged = true, running = version, answer = [release('0.4.2')], env = {}, saved } = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'harbor-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const appDir = path.join(dir, 'app');
  fs.mkdirSync(appDir);
  const manifest = (at) => fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ version: at, repository: { type: 'git', url: 'git+https://github.com/somebody/harbor.git' } }));
  manifest(version);
  const stateFile = path.join(dir, 'state', 'harbor-release.json');
  if (saved) { fs.mkdirSync(path.dirname(stateFile)); fs.writeFileSync(stateFile, saved); }
  const asked = [];
  const box = { answer };
  const make = () => createHarborRelease({ appDir, packaged, running, stateFile, env, now: () => new Date('2026-01-05T00:00:00Z'),
    fetchImpl: async (url, init) => { asked.push({ url, init }); if (box.answer instanceof Error) throw box.answer; return box.answer.status ? box.answer : { ok: true, json: async () => box.answer }; } });
  return { make, box, asked, manifest };
}

test('a newer version is named with its page and every change since this one', async (t) => {
  const at = setup(t, { answer: [release('0.4.2'), release('0.10.0'), release('0.5.0', ['- **Lights.** Blue works,', '  green waits.', '- See [the guide](https://example.com/x) and `npm ci`.'])] });
  const harbor = at.make();
  assert.equal(await harbor.state(), null, 'nothing is said before anything is known');
  const said = await harbor.check();
  assert.equal(at.asked[0].url, 'https://api.github.com/repos/somebody/harbor/releases?per_page=20');
  assert.deepEqual([said.installed, said.latest, said.skipped, said.fromSource, said.error], ['0.4.2', '0.10.0', false, false, null], '0.10 is newer than 0.5');
  assert.equal(said.url, 'https://github.com/somebody/harbor/releases/tag/v0.10.0');
  assert.deepEqual(said.sections, [
    { version: '0.10.0', lines: ['Change in 0.10.0. More of it.'] },
    { version: '0.5.0', lines: ['Lights. Blue works, green waits.', 'See the guide and npm ci.'] },
  ]);
  assert.equal((await at.make().state()).latest, '0.10.0', 'known again after a restart, without asking');
});

test('nothing about the person or the computer goes along with the question', async (t) => {
  const at = setup(t);
  await at.make().check();
  assert.deepEqual(at.asked[0].init.headers, { accept: 'application/vnd.github+json', 'user-agent': 'harbor' });
});

test('drafts, previews and other tags are not versions to install', () => {
  assert.deepEqual(releasesIn([release('0.6.0', [], { draft: true }), release('0.7.0', [], { prerelease: true }), { tag_name: 'nightly' }, { tag_name: 'v0.8.0-beta.1' }, null, release('0.5.0')]).map((item) => item.version), ['0.5.0']);
  assert.deepEqual(releasesIn({ message: 'rate limit' }), []);
  assert.deepEqual(changesIn('no such part'), []);
});

test('a copy that runs from its folder is as new as the folder', async (t) => {
  const at = setup(t, { packaged: false, running: '0.4.2', answer: [release('0.5.0')] });
  const harbor = at.make();
  assert.deepEqual([(await harbor.check()).installed, (await harbor.state()).fromSource], ['0.4.2', true]);
  at.manifest('0.5.0');
  const fetched = await harbor.state();
  assert.deepEqual([fetched.installed, fetched.sections], ['0.5.0', []], 'only the restart is missing, and that has its own notice');
});

test('a skipped version stays skipped, and the next one is said again', async (t) => {
  const at = setup(t, { answer: [release('0.5.0')] });
  const harbor = at.make();
  await harbor.check();
  assert.deepEqual(await harbor.dismiss('0.5.0'), { ok: true });
  assert.equal((await harbor.dismiss('../x')).ok, false);
  assert.equal((await at.make().state()).skipped, true);
  at.box.answer = [release('0.5.1'), release('0.5.0')];
  const next = await at.make().check();
  assert.deepEqual([next.latest, next.skipped], ['0.5.1', false]);
});

test('no network, a refusal or an empty answer keeps what was known and says so', async (t) => {
  const at = setup(t, { answer: [release('0.5.0')] });
  const harbor = at.make();
  await harbor.check();
  for (const answer of [new Error('getaddrinfo ENOTFOUND'), { ok: false, status: 403 }, []]) {
    at.box.answer = answer;
    const said = await harbor.check();
    assert.equal(said.latest, '0.5.0');
    assert.match(said.error, /^could not ask for the newest version: /);
    assert.equal(said.checkedAt, '2026-01-05T00:00:00.000Z');
  }
  at.box.answer = [release('0.5.0')];
  assert.equal((await harbor.check()).error, null);
});

test('a damaged file is nothing known', async (t) => {
  for (const saved of ['{', 'null', '{"releases":[{"version":"x"},{"version":"0.9.0"}],"skipped":"0.5.0"}']) {
    const at = setup(t, { saved });
    assert.equal(await at.make().state(), null, saved);
  }
});

test('switched off, and in test mode without a prepared file, it asks nobody', async (t) => {
  for (const env of [{ HARBOR_NO_UPDATE_CHECK: '1' }, { HARBOR_E2E: '1' }]) {
    const at = setup(t, { env });
    assert.equal(await at.make().check(), null);
    assert.equal(at.asked.length, 0);
  }
});

test('two checks at once are one question', async (t) => {
  const at = setup(t);
  const harbor = at.make();
  await Promise.all([harbor.check(), harbor.check()]);
  assert.equal(at.asked.length, 1);
});

test('this Harbor knows where it is published', () => {
  assert.match(repoOf(require('../../package.json')) || '', /^[\w.-]+\/harbor$/);
  for (const wrong of [null, {}, { repository: 'https://example.com/a/b' }, { repository: 'https://github.com/a/b?x=1' }]) assert.equal(repoOf(wrong), null);
});
