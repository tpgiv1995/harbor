'use strict';

// Exercise the actual JSX as isolated React components. No app, DOM or IPC.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { transformSync } = require('esbuild');
const dir = path.resolve(__dirname, '../../src/renderer');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const source = fs.readFileSync(file, 'utf8');
  const code = transformSync(source, { loader: 'jsx', format: 'cjs', sourcefile: file }).code;
  const mod = { exports: {} };
  const local = (id) => {
    if (id.endsWith('.css')) return {};
    if (id === 'react') return { ...React, useSyncExternalStore: (_, read) => read() };
    if (!id.startsWith('.')) return require(id);
    const dep = path.resolve(path.dirname(file), id);
    return id.endsWith('.cjs') ? require(dep) : load(dep);
  };
  new Function('require', 'module', 'exports', 'window', code)(local, mod, mod.exports, {});
  cache.set(file, mod.exports);
  return mod.exports;
}
const draw = (file, name, props) => renderToStaticMarkup(React.createElement(load(path.join(dir, file))[name], props));

test('session tools show the selected session, plan, jobs and question availability', () => {
  const session = { id: 'test-one', title: 'Window one', background: { outstanding: [{ id: 'job', kind: 'command', description: 'Checking links' }] } };
  const data = { blocks: [{ kind: 'tasks', tasks: [{ id: 'task', subject: 'Check pages', status: 'completed' }] }] };
  const show = (tab, pane) => draw('panel/SidePanel.jsx', 'SidePanel', { session, data, pane, panel: { tab, items: {}, notes: { current: new Map() } } });
  const active = show('Activity');
  assert.match(active, /Window one/);
  assert.match(active, /Check pages/);
  assert.match(active, /Checking links/);
  assert.match(show('Ask'), /asleep/);
  assert.match(show('Ask', { paneId: 'p' }), /Ask about this session/);
  assert.match(show('Changes'), /Last turn/);
  assert.match(show('Artifacts'), /Reading/);
  assert.match(show('Files'), /Search by file name/);
});

test('the desktop folds the steps, preserves replies, exposes review and keeps a peer on one line', () => {
  const blocks = [
    { key: 'b1', kind: 'user', peer: true, peerFrom: 'Runner', text: 'Latest change.\nLonger note.' },
    { key: 'b2', kind: 'action', verb: 'Ran', status: 'ok' },
    { key: 'b3', kind: 'progress', text: 'A thought.' },
    { key: 'b4', kind: 'action', verb: 'Ran', status: 'ok' },
    { key: 'b5', kind: 'assistant', text: 'Finished work', turnNo: 1 },
    { key: 'b6', kind: 'edits', files: [{ name: 'one.js', path: 'one.js', added: 1, removed: 0, diffs: [] }], turnNo: 1 },
  ];
  const html = draw('stage/Conversation.jsx', 'Conversation', { blocks, sessionId: 'sample', onReview() {} });
  assert.match(html, /Ran 2 commands/);
  assert.doesNotMatch(html, /conv-thought|conv-peer-body/);
  assert.match(html, /conv-peer-head/);
  assert.match(html, /Finished work/);
  assert.match(html, /Copy this reply/);
  assert.match(html, />Review</);
});
test('the waiting list is absent at rest and distinguishes the two queues', () => {
  const show = (items) => draw('stage/QueueList.jsx', 'QueueList', { items, onTakeBack() {} });
  assert.equal(show([]), '');
  const html = show([{ where: 'agent', text: 'One', id: 'one' }, { where: 'harbor', state: 'queued', text: 'Two', id: 'two' }]);
  assert.match(html, /Take back/);
  assert.match(html, /Edit: Two/);
  assert.doesNotMatch(html, /Edit: One/);
});
test('search draws the chosen result and allows a new task', () => {
  const html = draw('jump/Jump.jsx', 'JumpPanel', { sessions: [], files: [], commands: [], initialQuery: 'task Review the file' });
  assert.match(html, /aria-selected="true"/);
  assert.match(html, /Review the file/);
  assert.match(html, /Add task to My Day/);
});

test('the guide starts with shortcuts and describes all six views and the window limit', () => {
  const guide = require('../../src/renderer/guide.cjs');
  assert.deepEqual(guide.views.map(([name]) => name), ['Agents','Tasks','Notes','Board','Orch','Files']);
  assert.match(guide.views[0][1], /16 sessions/);
  assert(guide.keys.some(([key]) => key === 'F8'));
  assert(guide.keys.some(([key]) => key === 'Ctrl+Shift+P'));
  assert.match(guide.topics.flat(2).join(' '), /Point at it/);
  assert(guide.keys.some(([key]) => key === 'Ctrl+F'));
});

test('the hidden search renders only public sharing controls even with private sources passed in', () => {
  const html = draw('jump/Jump.jsx', 'JumpPanel', { concealed: true, sessions: [{ id: 'x', state: 'needs', title: 'Private title' }],
    files: [{ path: 'Private file' }], commands: [{ id: 'p', label: 'Private plan' }], recent: ['x'] });
  assert.doesNotMatch(html, /Private/);
  assert.match(html, /Hide contents/);
  assert.match(html, /Leave Harbor out of screen shares/);
});
test('a tool picture stays off the page until its step opens, and a new reply can be quoted', () => {
  const blocks = [
    { kind: 'action', verb: 'Read', key: 'b1', status: 'ok', toolId: 'one' },
    { kind: 'assistant', pictureOf: 'one', images: [{ id: 'test-image' }], key: 'b2' },
    { kind: 'assistant', text: 'A reply', key: 'b3', ts: '2026-12-26T00:00:00Z' },
  ];
  const html = draw('stage/Conversation.jsx', 'Conversation', { blocks, sessionId: 'test', sinceSeen: 1, onQuote() {} });
  assert.doesNotMatch(html, /harbor-image|test-image/);
  assert.match(html, /Picture/);
  assert.match(html, /New since you looked/);
  assert.match(html, /data-tool="quote"/);
});
test('the way to the New since you looked line is offered while the line is out of sight, and Latest keeps its place', () => {
  const { lineSide } = require('../../src/renderer/stage/reply-tools.cjs');
  const view = { top: 100, bottom: 300 };
  assert.equal(lineSide({ top: 80, bottom: 95 }, view), 'above');
  assert.equal(lineSide({ top: 310, bottom: 325 }, view), 'below');
  for (const top of [95, 100, 200, 290]) assert.equal(lineSide({ top, bottom: top + 15 }, view), null);
  const pills = (props) => draw('stage/ReplyTools.jsx', 'JumpToLatest', { away: false, unseen: 0, jump() {}, ...props });
  assert.equal(pills({}), '');
  assert.equal(pills({ since: { side: null } }), '');
  assert.match(pills({ since: { side: 'above', jump() {} } }), /New<span class="conv-jump-more"> since you looked/);
  assert.doesNotMatch(pills({ since: { side: 'above', jump() {} } }), /Latest/);
  assert.match(pills({ away: true, since: { side: 'below', jump() {} } }), /conv-jump-since[^]*Latest/);
  assert.notEqual(pills({ since: { side: 'above' } }), pills({ since: { side: 'below' } }));
});
test('every window keeps when it was last looked at, and only a selected window with the keyboard counts as looked at', () => {
  const line = require('../../src/renderer/stage/since-line.cjs');
  const none = new Set(), open = new Set(['a']);
  let state = line.start({ seen: { a: 10, b: 20 } });
  assert.equal(line.sinceFor(state, 'a'), 10, 'a window nobody has clicked has its line');
  assert.equal(line.sinceFor(state, 'never opened'), undefined, 'and a session never looked at has none');
  state = line.look(state, 'a', 100, { waiting: none });
  assert.equal(line.sinceFor(state, 'a'), 10, 'the place stays while it is being read');
  assert.equal(line.look(state, 'a', 101), state);
  const other = line.look(state, 'b', 200, { waiting: open });
  assert.deepEqual([line.sinceFor(other, 'a'), line.sinceFor(other, 'b')], [200, 20]);
  // Another program in front: what was not reached yet stays, what was reached counts as read until now.
  assert.equal(line.sinceFor(line.look(state, null, 300, { away: true, waiting: open }), 'a'), 10);
  assert.equal(line.sinceFor(line.look(state, null, 300, { away: true, waiting: none }), 'a'), 300);
  // A message went out: no line in the window being read, and the others start from now.
  const sent = line.answered(state, ['a', 'b'], 400);
  assert.deepEqual([line.sinceFor(sent, 'a'), line.sinceFor(sent, 'b')], [undefined, 400]);
  assert.equal(line.sinceFor(line.look(sent, null, 500, { away: true, waiting: open }), 'a'), 500);
});
test('the new part starts before the loaded rows only when all of them are new and the file holds more', () => {
  const { startsEarlier } = require('../../src/renderer/stage/since-line.cjs');
  const rows = [{ key: 'b1' }, { key: 'b2' }, { key: 'b3' }];
  assert.equal(startsEarlier(rows, 'b1', { at: 0, more: true }), true);
  assert.equal(startsEarlier(rows, 'b2', { at: 1, more: true }), true, 'below a gap');
  assert.equal(startsEarlier(rows, 'b3', { at: 1, more: true }), false);
  assert.equal(startsEarlier(rows, 'b1', { at: 0, more: false }), false);
  assert.equal(startsEarlier(rows, 'b1', { at: -1, more: true }), false, 'a session that is loaded whole');
  assert.equal(startsEarlier(rows, undefined, { at: 0, more: true }), false);
});
test('read-only review and an empty schedule never offer a live answer', () => {
  assert.match(draw('stage/PlanReview.jsx', 'PlanReview', { sessionId: 'test' }), /Read only/);
  assert.equal(draw('stage/Later.jsx', 'LaterEditor', { editor: null }), '');
});

test('the island search follows Ctrl+K in every view', () => {
  const bar = fs.readFileSync(path.join(dir, 'TitleBar.jsx'), 'utf8');
  assert.match(bar, /<SearchButton open=\{jumpOpen\} onToggle=\{onToggleJump\}/);
  assert.doesNotMatch(bar, /<PlanUsageButton/);
  for (const open of [true, false]) {
    const html = draw('jump/Jump.jsx', 'SearchButton', { open });
    assert.match(html, /title="Search everything \(Ctrl\+K\)"/);
    assert.ok(html.includes('aria-expanded="' + open + '"'));
  }
});

test('desktop and phone fold a thought to one quiet line and mount no hidden detail or reply actions', () => {
  for (const file of ['stage/Conversation.jsx', '../../web/src/conversation/Conversation.jsx']) {
    const drawChat = (blocks, working = false) => draw(file, 'Conversation', { sessionId: 'example', blocks, header: { working } });
    const thoughts = [
      { key: 'b0', kind: 'progress', text: 'Older thought' },
      { key: 'b1', kind: 'progress', text: 'Latest thought\nHidden body' },
    ];
    const html = drawChat(thoughts, true);
    assert.match(html, /conv-act-group thought/);
    assert.equal(html.split('>Latest thought<').length - 1, 1);
    assert.doesNotMatch(html, /Older thought|Hidden body|conv-assistant|conv-act-group-items|Copy this reply/);
    const mixed = drawChat([...thoughts, { key: 'b2', kind: 'action', verb: 'Ran', status: 'ok' }], true);
    assert.match(mixed, /conv-act-group-summary"[^>]*>Ran a command</);
    assert.match(mixed, /conv-working-text">Latest thought</);
    assert.doesNotMatch(mixed, /Older thought|Hidden body|conv-act-group-items/);
    const wire = drawChat([{ kind: 'run', key: 'b0', summary: 'Ran 250 commands', count: 250 }]);
    assert.match(wire, /Ran 250 commands/);
    assert.doesNotMatch(wire, /conv-act-group-items|conv-assistant/);
  }
});
test('Copy and Quote belong only to the real reply after thinking', () => {
  const html = draw('stage/Conversation.jsx', 'Conversation', { sessionId: 'example', onQuote() {}, blocks: [
    { key: 'b0', kind: 'progress', text: 'Thinking' }, { key: 'b1', kind: 'assistant', text: 'Answer' },
  ] });
  assert.equal(html.split('aria-label="Copy this reply"').length - 1, 1);
  assert.equal(html.split('data-tool="quote"').length - 1, 1);
  assert.match(html, /conv-assistant[^]*Answer[^]*Copy this reply/);
});

test('a prompt can be copied and quoted too, a waiting one and a command included, a note from another session not', () => {
  const html = draw('stage/Conversation.jsx', 'Conversation', { sessionId: 'example', onQuote() {}, blocks: [
    { key: 'b0', kind: 'user', text: 'First', ts: '2026-12-27T20:00:00Z' }, { key: 'b1', kind: 'user', text: '/compact', command: true },
    { key: 'b2', kind: 'user', text: 'Waits', queued: true, queueState: 'waiting' },
  ] });
  assert.equal(html.split('aria-label="Copy this message"').length - 1, 3);
  assert.equal(html.split('data-tool="quote"').length - 1, 3);
  assert.match(html, /First[^]*Copy this message[^]*Quote this message[^]*<time/);
  // A prompt with a time has a line to stand on; one without must not get an empty one.
  assert.match(html, /"conv-turn-meta" data-anchor="b0:meta"/);
  assert.match(html, /"conv-turn-meta bare" data-anchor="b1:meta"/);
  const sheet = fs.readFileSync(path.join(__dirname, '../../src/renderer/stage/step-rows.css'), 'utf8');
  assert.match(sheet, /\.conv-tools \{ position: absolute;/, 'the buttons take no room: they stand where the time is');
  assert.match(sheet, /\.conv-tools \{[^}]*pointer-events: none/, 'out of sight they take no click from what stands over them, the way to the new messages');
  const picture = draw('stage/Conversation.jsx', 'Conversation', { sessionId: 'example', onQuote() {}, blocks: [
    { key: 'b0', kind: 'user', text: '', images: [], ts: '2026-12-27T20:00:00Z' },
  ] });
  assert.doesNotMatch(picture, /Copy this message|Quote this/);
});

test('what a finished answer took runs on from the time under it', () => {
  const turn = (changes) => draw('stage/Conversation.jsx', 'Conversation', { sessionId: 'example', blocks: [
    { key: 'b0', kind: 'user', text: 'Go', ts: '2026-12-27T20:00:00Z', turnMeta: { durationMs: 83000, outputTokens: 601 } },
    { key: 'b1', kind: 'action', verb: 'Edit', chip: 'a', status: 'ok', ts: '2026-12-27T20:01:00Z', changes },
    { key: 'b2', kind: 'assistant', text: 'Done', ts: '2026-12-27T20:01:23Z' },
  ] });
  const html = turn([{ path: 'C:/x/a.js' }]);
  assert.match(html, /"conv-reply-foot"[^]*<time[^>]*>([^<]+)<\/time>[^]*"turn-work timed[^]*"turn-clock" aria-hidden="true">\1<\/span>[^]*601 tokens/);
  // The time stands under the answer itself, never in a line that only shows room for it.
  assert.equal(html.split('<time').length - 1, 2);
});

test('one short question shows every way to answer at once', () => {
  const html = draw('stage/AskForm.jsx', 'AskForm', { ask: { id: 'a', sessionId: 's', questions: [{ question: 'Which one?', header: 'Pick', multiSelect: false, options: [{ label: 'This' }, { label: 'That' }] }] }, onAnswer() {} });
  for (const part of ['This', 'That', 'Or type your own answer', 'Add a note', 'Chat about this']) assert.ok(html.includes(part), part);
  assert.doesNotMatch(html, />More</);
});

test('an answer without a time gets no line for one', () => {
  const html = draw('stage/Conversation.jsx', 'Conversation', { sessionId: 'example', onQuote() {}, blocks: [{ key: 'b0', kind: 'assistant', text: 'Answer' }] });
  assert.match(html, /"conv-reply-foot bare"/);
});

test('tabular figures stay off the new text, input and container styles', () => {
  const sheets = ['panel/panel.css', 'panel/preview.css', 'sharing.css', 'stage/later.css', 'stage/peer-message.css',
    'stage/step-rows.css', 'stage/queue-list.css', 'jump/jump.css', 'review/review.css', 'side/side.css', 'needs/needs-tray.css', 'styles.css'];
  const numbers = ['.jp-count', '.sp-code span', '.rv-counts', '.rv-num', '.conv-peer-time'];
  for (const file of sheets) {
    let css = fs.readFileSync(path.join(dir, file), 'utf8');
    if (file === 'styles.css') css = css.slice(css.indexOf('.rail-peek {'));
    for (const match of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^{}]*tabular-nums[^{}]*\}/g)) {
      assert.ok(numbers.includes(match[1].trim()), file + ' ' + match[1]);
    }
  }
});
test('sent references display their original chip label and the wire text remains in the tooltip', () => {
  const { reference } = require('../../src/shared/preview.cjs');
  const wire = reference('https://example.test/', { selector: '#box', tag: 'button', text: 'Box' });
  const html = draw('stage/Conversation.jsx', 'Conversation', { sessionId: 'x', blocks: [{ key: 'u', kind: 'user', text: wire + ' change' }] });
  assert.match(html, /point-chip[^>]*title="\[Point .*?>Box<\/span>/);
  assert.match(html, /change/);
});

test('the address grows only across the toolbar and keeps its own height above artifacts', () => {
  const css = fs.readFileSync(path.join(dir, 'panel/preview.css'), 'utf8');
  assert.match(css, /\.pv-bar > \.pv-address\s*\{[^}]*flex: 1/);
  assert.match(css, /\.pv-address\s*\{[^}]*flex: none/);
});

test('unknown tools appear in the title and stay out of the run text', () => {
  const html = draw('stage/Conversation.jsx', 'Conversation', { sessionId: 'test', blocks: [
    { key: 'b1', kind: 'action', status: 'ok', verb: 'ExtraTool', chip: 'input' },
    { key: 'b2', kind: 'action', status: 'ok', verb: 'Messaged' },
  ] });
  assert.match(html, /title="[^"]*ExtraTool"/);
  assert.match(html, />Sent a message, used 1 other tool</);
  assert.doesNotMatch(html.replace(/<[^>]*>/g, ''), /ExtraTool/);
});
