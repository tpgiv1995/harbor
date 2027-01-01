'use strict';

// The session popover's codex controls, rendered for real: the four permission
// modes on a launch and on a closed session, and the launch-only extras. Rendered
// through esbuild + react-dom/server like the permission-card spec; the portal
// renders inline because there is no DOM, and no effect runs, so the modes come
// from the shared table and nothing is read from this machine.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const { buildSync } = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function load(source = '../../src/renderer/NewSessionConfig.jsx') {
  const entry = path.resolve(__dirname, source);
  const compiled = buildSync({
    entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs',
    external: ['react', 'react-dom'], loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    // providers.js resolves its logos with new URL(..., import.meta.url).
    define: { 'import.meta.url': '"file:///harbor-fixture/renderer/providers.js"' }, logLevel: 'silent',
  }).outputFiles[0].text;
  const module = { exports: {} };
  const req = createRequire(entry);
  const reactDom = { createPortal: (node) => node };
  new Function('require', 'module', 'exports', compiled)(
    (id) => (id === 'react' ? React : id === 'react-dom' ? reactDom : req(id)),
    module, module.exports,
  );
  return module.exports;
}

global.document = global.document || { body: {} };
const { NewSessionConfig } = load();
const render = (request) => renderToStaticMarkup(React.createElement(NewSessionConfig, {
  request, onClose() {}, onStart() {}, onReconfigure() {},
}));
const MODES = ['Auto', 'Ask', 'Read-only', 'Full access'];
const lit = (html, label) => new RegExp(`aria-checked="true"[^>]*>${label}<`).test(html);
const session = { id: '01a14000-0000-7000-8000-000000000001', provider: 'codex', cwd: '/tmp/fixture' };
const header = { model: { id: 'gpt-6-sol' }, effort: 'high', working: false };

test('a codex launch offers the four modes with full access lit, and web search', () => {
  const html = render({ provider: 'codex', folder: '/tmp/fixture' });
  for (const label of MODES) assert.match(html, new RegExp(`role="radio"[^>]*>${label}<`));
  assert.deepEqual(MODES.filter((label) => lit(html, label)), ['Full access'], 'full access is the launch default');
  assert.match(html, /Live web search/);
  // Full access writes everywhere already, so there is no folder to add.
  assert.doesNotMatch(html, /Add a folder it can change/);
});

test('a claude launch shows none of the codex controls', () => {
  assert.doesNotMatch(render({ provider: 'claude', folder: '/tmp/fixture' }), /Permissions|Live web search|Add a folder/);
});

test('a closed codex session can be reopened in another mode, and lights none it does not know', () => {
  const html = render({ session, header, pane: null, drivable: false, folder: '/tmp/fixture' });
  for (const label of MODES) assert.match(html, new RegExp(`role="radio"[^>]*>${label}<`));
  assert.deepEqual(MODES.filter((label) => lit(html, label)), []);
  assert.match(html, /Keeps the mode it last ran in unless you pick one/);
  assert.match(html, /This session is closed\. Apply reopens it with your changes/);
  assert.match(html, />Apply</);
  assert.doesNotMatch(html, /Live web search/, 'a resume could not keep it');
});

test('an open codex session changes model and effort in place and is never restarted', () => {
  const html = render({ session, header, pane: { paneId: 'p1' }, drivable: true, folder: '/tmp/fixture' });
  assert.doesNotMatch(html, /Permissions|Live web search/);
  assert.match(html, /Changes apply to this session/);
});

test('a window codex has not named yet, with no pane, still launches', () => {
  const html = render({ session: { ...session, id: 'pane:9' }, pane: null, folder: '/tmp/fixture' });
  assert.match(html, /Start in/);
  assert.ok(lit(html, 'Full access'));
});

test('a program that does not know the codex choices is never offered them, nor told a new one was made', () => {
  const { permissionChoices } = require('../../src/renderer/session-config-mode.cjs');
  assert.deepEqual(permissionChoices({ providers: { codex: { models: [] } } }, 'codex'), { offered: false, modes: [] }, 'Harbor was updated and not restarted yet');
  assert.equal(permissionChoices(null, 'codex').offered, true, 'not asked yet: nothing can be started before the answer');
  assert.deepEqual(permissionChoices({ providers: { codex: { permissions: [{ id: 'ask' }] } } }, 'codex'), { offered: true, modes: [{ id: 'ask' }] });
});

test('a gemini launch offers its five modes with full access lit, and a closed session can be reopened in another', () => {
  const own = ['Auto', 'Accept edits', 'Ask', 'Plan', 'Full access'];
  const start = render({ provider: 'gemini', folder: '/tmp/fixture' });
  for (const label of own) assert.match(start, new RegExp(`role="radio"[^>]*>${label}<`));
  assert.deepEqual(own.filter((label) => lit(start, label)), ['Full access']);
  assert.doesNotMatch(start, /Live web search|Add a folder it can change|Read-only/);
  const closed = { ...session, provider: 'gemini' };
  const again = render({ session: closed, header: { model: { id: 'gemini-4-neon' } }, pane: null, drivable: false, folder: '/tmp/fixture' });
  assert.deepEqual(own.filter((label) => lit(again, label)), []);
  assert.match(again, /Keeps the mode it last ran in unless you pick one/);
  assert.match(again, /This session is closed\. Apply reopens it with your changes/);
  const outside = render({ session: closed, outsideGemini: true, pane: null, folder: '/tmp/fixture' });
  assert.match(outside, /Close Gemini in its other terminal/);
  assert.doesNotMatch(outside, /session is closed|adopt/i);
  assert.doesNotMatch(again, /Folders it was given/, 'said of Codex, not known of Gemini');
  const open = render({ session: closed, header: { model: { id: 'gemini-4-neon' } }, pane: { paneId: 'p1' }, drivable: true, folder: '/tmp/fixture' });
  assert.doesNotMatch(open, /starts a NEW session/, 'agy takes another model, effort and mode while it runs');
  assert.match(open, /Cycle mode/);
  assert.match(open, /Changes apply to this session/);
  assert.doesNotMatch(open, /Add a folder it can change/);
});

test('a closed codex session says that folders it was given stay writable', () => {
  assert.match(render({ session, header, pane: null, drivable: false, folder: '/tmp/fixture' }), /folders it was given[^<]*stay/i);
});

test('phone shows the same permission labels, hints, and folder rules as desktop', () => {
  const { AccessFields } = load('../../web/src/newsession/AccessFields.jsx');
  for (const provider of ['codex', 'gemini']) {
    const permissions = require('../../src/shared/' + provider + '-permission.cjs')[provider.toUpperCase() + '_PERMISSIONS'];
    const options = { launchChoices: true, providers: { [provider]: { permissions } } };
    for (const mode of permissions) {
      const html = renderToStaticMarkup(React.createElement(AccessFields, { options, provider, choices: { permission: mode.id }, folders: ['/two'] }));
      assert.ok(html.includes(mode.label) && html.includes(mode.hint));
      assert.equal(html.includes('Add a folder it can change'), mode.writesFolder);
      assert.equal(html.includes('Live web search'), provider === 'codex');
    }
  }
});
