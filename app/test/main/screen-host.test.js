'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { controls, command, step, verifyFields, checkedArea } = require('../../src/main/screen/policy.cjs');
const window = { id: 'w-6', title: 'Period' }, roi = { x: -1100, y: 20, width: 900, height: 608 };
function snapshot({ name = 'Next week', states = [], ref_id = '@s1:e1', role = 'button' } = {}) {
  return { ok: true, data: { window, complete: true, tree: { role: 'window', children: [
    { role, name, states, available_actions: ['Click', 'SetValue'], ref_id, value: 'example', native_id: { value: 'a' } },
    { name: 'Protected', role: 'textfield', states: ['secure'], ref_id: '@s1:e2', value: 'never pass through' },
  ] } } };
}
test('a background action uses the same accessible control and cannot select another window', () => {
  const before = controls(window, snapshot()), next = controls(window, snapshot({ ref_id: '@s3:e1' }));
  const act = { action: 'click', target: 'Next week', ref: before.list[1].ref };
  assert.deepEqual(command(before, next, act), ['click', '@s3:e1']);
  assert.throws(() => controls({ ...window, id: 'w-4' }, snapshot()));
  assert.throws(() => command(before, controls(window, snapshot({ name: 'Last week' })), act));
  assert.throws(() => command(before, next, { ...act, action: 'key', key: 'Tab' }));
  assert.throws(() => command(before, next, { ...act, ref: '--headed' }));
  assert.ok(!JSON.stringify(before.list).includes('never pass through'));
  assert.equal(before.list[2].ref, undefined);
});
test('actual control labels decide even with a misleading target', () => {
  for (const name of ['Send now', 'Delete forever', 'Buy', 'Place order', 'Submit', 'Password', 'Move to Trash',
    'Send & close', 'P&ay', 'Email report', 'Remove account', 'Publish', 'Checkout', 'Confirm purchase']) {
    assert.throws(() => verifyFields([{ labels: [name], role: 'ControlType.Button' }], { target: 'Next week', action: 'click' }), name);
    const tree = controls(window, snapshot({ name }));
    assert.equal(tree.list[1].ref, undefined, name);
  }
  assert.throws(() => verifyFields([{ labels: ['Preview page 2'], role: 'ControlType.Button' }], { target: 'Preview page 1', action: 'click' }));
});
test('input is one bounded step with no command, submit, destructive shortcut, or flag', () => {
  const size = { width: 450, height: 304, roi };
  for (const [action, options] of [['key', { key: 'Alt+F4' }], ['key', { key: 'Enter' }], ['type', { text: 'abc\n' }],
    ['click', { x: -1, y: 0 }], ['drag', { x: 10, y: 20, toX: 450, toY: 60 }], ['key', { key: 'Ctrl+Enter' }],
    ['scroll', { x: 15, y: 15, delta: 0 }], ['run', {}]]) {
    assert.throws(() => step(size, { action, target: 'Preview', ...options }), action);
  }
  const drag = step(size, { action: 'drag', x: 10, y: 10, toX: 140, toY: 200, target: 'Draft' });
  assert.ok(drag.action.drag);
  assert.equal(drag.check.x, -1080);
  assert.equal(drag.check.y, 40);
  assert.deepEqual(step(size, { action: 'key', key: 'Ctrl+F', target: 'Find' }).action, { key: { chord: ['Ctrl', 'f'] } });
});
test('only a cropped view of the chosen, unchanged foreground window can be returned', () => {
  const meta = { active_window: { id: '0x6' }, roi, width: 450, height: 304, viewport: { view_id: '1',
    source_bounds: { x: -1920, y: 0, width: 3840, height: 1080 }, source_raster: [3840, 1080],
    crop: { ...roi, x: 820 }, delivered_raster: [450, 304] } };
  assert.doesNotThrow(() => checkedArea(window, roi, meta));
  assert.throws(() => checkedArea(window, { ...roi, x: -1090 }, meta));
  assert.throws(() => checkedArea({ id: 'w-10' }, roi, meta));
  assert.throws(() => checkedArea(window, roi, { ...meta, viewport: { ...meta.viewport, crop: { ...roi, width: 3840 } } }));
});

test('an approved remote surface requires a fresh, readable navigation label', () => {
  const surface = { labels: [], role: 'RemoteSurface' };
  const label = { role: 'RemoteLabel', labels: ['Preview costs'], context: 'Monthly report Preview costs' };
  const action = { action: 'click', target: 'Preview costs' };
  assert.doesNotThrow(() => verifyFields([surface, label], action));
  assert.throws(() => verifyFields([surface], action));
  assert.throws(() => verifyFields([surface, { ...label, context: 'Password Preview costs' }], action));
  assert.throws(() => verifyFields([surface, { ...label, labels: ['Preview payroll'] }], action));
  assert.throws(() => verifyFields([surface, label], { ...action, action: 'type' }));
});

test('a parent name cannot turn an unnamed icon into a known button', () => {
  const fields = [{ role: 'ControlType.Button', name: '', labels: ['Renewal estimates'] }];
  assert.throws(() => verifyFields(fields, { action: 'click', target: 'Renewal estimates' }));
  assert.throws(() => verifyFields([{ ...fields[0], name: 'Delete' }], { action: 'click', target: 'Renewal estimates' }));
  assert.doesNotThrow(() => verifyFields([{ ...fields[0], name: 'Preview' }], { action: 'click', target: 'Preview' }));
});
test('the actual text field and drag source must agree with the target', () => {
  const notes = { name: 'Notes', labels: ['Notes'], role: 'ControlType.Edit' };
  assert.throws(() => verifyFields([notes], { action: 'type', target: 'Find office' }));
  assert.throws(() => verifyFields([{ ...notes, name: '' }], { action: 'type', target: 'Notes' }));
  assert.doesNotThrow(() => verifyFields([notes], { action: 'type', target: 'Notes' }));
  const card = { name: 'Budget table', labels: ['Budget table'], role: 'ControlType.ListItem' };
  const column = { name: 'In review', labels: ['In review'], role: 'ControlType.Pane' };
  assert.throws(() => verifyFields([card, column], { action: 'drag', target: 'Cover sheet' }));
  assert.doesNotThrow(() => verifyFields([card, column], { action: 'drag', target: 'Budget table' }));
  assert.throws(() => verifyFields([card, { ...column, labels: ['Trash'] }], { action: 'drag', target: 'Budget table' }));
  assert.doesNotThrow(() => verifyFields([{ name: 'Pages', labels: ['Pages'], role: 'ControlType.Document' }], { action: 'scroll', target: 'Pages' }));
});
test('an unrelated changing label does not make an unchanged background button unusable', () => {
  const changing = n => {
    const result = snapshot();
    result.data.tree.children.push({ role: 'statictext', name: 'Elapsed ' + n });
    return controls(window, result);
  };
  const press = { action: 'click', ref: '1', target: 'Next week' };
  assert.deepEqual(command(changing(1), changing(2), press), ['click', '@s1:e1']);
  const other = snapshot();
  other.data.tree.children[0].native_id.value = 'b';
  assert.throws(() => command(changing(1), controls(window, other), press));
  const retitled = snapshot();
  retitled.data.window = { ...window, title: '*Period' };
  assert.doesNotThrow(() => controls(window, retitled));
  assert.throws(() => controls({ ...window, remote: true }, retitled));
});


test('a duplicate button with an adjacent row label requires both names', () => {
  const fields = [{ name: 'Preview', row: 'New requests', role: 'ControlType.Button', labels: ['Preview'] }];
  assert.throws(() => verifyFields(fields, { action: 'click', target: 'Preview Renewal estimates' }));
  assert.throws(() => verifyFields(fields, { action: 'click', target: 'Preview' }));
  assert.doesNotThrow(() => verifyFields(fields, { action: 'click', target: 'Preview New requests' }));
});

test('a background step never replaces existing text, even when the field looks empty', () => {
  for (const value of ['one\ntwo\nthree', 'A previous note', ' ', undefined, '']) {
    const s = snapshot({ name: 'Notes', role: 'textfield' });
    s.data.tree.children[0].value = value;
    const view = controls(window, s);
    const set = () => command(view, view, { action: 'type', ref: '1', target: 'Notes', text: 'Call Friday' });
    if (value === '') assert.deepEqual(set(), ['set-value', '@s1:e1', 'Call Friday']);
    else assert.throws(set);
  }
});

test('a document title is not an action and does not disable its controls', () => {
  const s = snapshot();
  s.data.tree.name = 'Order 1234';
  const view = controls(window, s);
  assert.equal(view.list[1].ref, '1');
  assert.equal(view.list[2].ref, undefined);
});

test('duplicate controls in separate table rows must match their own row name', () => {
  for (const role of ['button', 'checkbox', 'link']) {
    const s = snapshot();
    s.data.tree.children = ['Sales', 'Reports'].map((name, i) => ({
      role: 'group', children: [
        { name, role: 'statictext', bounds: { x: 10, y: i * 60, width: 150, height: 42 } },
        { name: 'Details', role, ref_id: '@s1:e' + i, available_actions: ['Click', 'Toggle'],
          bounds: { x: 320, y: i * 60, width: 160, height: 42 } },
      ],
    }));
    const view = controls(window, s);
    const go = n => command(view, view, { action: role === 'checkbox' ? 'check' : 'click', ref: String(n), target: 'Details Reports' });
    assert.throws(() => go(3), role);
    assert.equal(go(6)[1], '@s1:e1', role);
  }
});
