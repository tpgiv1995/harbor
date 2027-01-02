'use strict';

// Actual accessible names come from Windows, never from a model's description.
function insist(condition, reason = 'The window or control changed. Screen control stopped.') {
  if (!condition) throw Object.assign(new Error(reason), { userMessage: reason });
}
const clean = label => String(label || '').normalize('NFKC').replace(/[&\p{Cf}]/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
const restricted = /\b(?:password|passcode|passphrase|pin code|login|sign in|log in|verification code|credential|security code|secret|payment|send|forward|email|mail|share|publish|post|upload|transmit|invite|submit|submitter|buy|order|subscribe|checkout|check out|book now|pay|purchase|transfer|approve|confirm|authorize|destroy|delete|clear|trash|empty|discard|remove|wipe|erase|replace|overwrite|close|quit|exit|uninstall|reset|recycle|revoke|unlink|format disk|run as|execute|install)\b/;
const safe = value => !restricted.test(clean(value));
const match = (name, target) => Boolean(clean(name)) && (' ' + clean(target) + ' ').includes(' ' + clean(name) + ' ');
const field = role => /^(?:textfield|edit|textbox)$/.test(role);
const refuse = 'Stopped before a protected action. Finish it yourself.';
function freshView(unchanged) {
  if (unchanged) return;
  const reason = 'That view changed. No action was taken. Observe the window again.';
  throw Object.assign(new Error(reason), { userMessage: reason, refresh: true });
}
const sameBox = (a, b) => a && b && ['x', 'y', 'width', 'height'].every(k => Number.isInteger(a[k]) && a[k] === b[k]);

function controls(chosen, snapshot) {
  const { data } = snapshot || {};
  insist(snapshot?.ok && data.complete && data.window?.id === chosen.id && (!chosen.remote || data.window.title === chosen.title));
  const list = [], refs = new Map(), names = new Map();
  function visit(node, depth, blocked, ancestors, previous) {
    const { role, name, states, ref_id: ref, native_id: native, available_actions: actions = [] } = node;
    const secure = states?.includes('secure') || states?.includes('password') || (depth > 0 && !safe(name));
    const disabled = blocked || secure || states?.includes('disabled') || native?.value === 'TitleBar';
    const row = { depth, role, name, ...(!secure && !blocked && field(role) && { value: node.value }), states };
    const index = list.push(row) - 1;
    const interactive = name && /^(button|checkbox|radiobutton|link|tab|tabitem|listitem|menuitem|treeitem|textfield|edit|textbox)$/.test(role);
    if (interactive) names.set(clean(name), (names.get(clean(name)) || 0) + 1);
    if (!disabled && interactive &&
        /^@s[a-z0-9]+:e\d+$/i.test(ref)) {
      row.ref = String(index);
      const adjacent = /^(statictext|text|label)$/.test(previous?.role) ? previous.name : null;
      refs.set(row.ref, { raw: ref, native, actions, ancestors, adjacent });
    }
    const path = depth ? [...ancestors, { name, role, native }] : ancestors;
    let prior;
    for (const child of node.children || []) {
      visit(child, depth + 1, disabled, path, prior);
      prior = child;
    }
  }
  visit(data.tree, 0, false, []);
  for (const [key, item] of refs) {
    const row = list[key];
    if (names.get(clean(row.name)) > 1) row.row = item.adjacent || '';
  }
  return { list, refs, title: data.window.title };
}

function textLine(text) {
  insist(typeof text === 'string' && text.length > 0 && !/[\p{Cc}\u2028\u2029]/u.test(text), refuse);
  return text;
}
function command(before, fresh, { ref, action, target, text }, verifiedEmpty = false) {
  const was = before.refs.get(ref), item = fresh.refs.get(ref);
  const row = fresh.list[ref];
  insist(was);
  // Changes in a clock or status label elsewhere are harmless. Verify the
  // target, ancestors, and all other actionable rows in order (duplicates).
  const identity = view => JSON.stringify(Array.from(view.refs, ([key, value]) => {
    const { role, name, row } = view.list[key];
    return [key, role, name, row, value.native, value.ancestors];
  }));
  freshView(item && identity(before) === identity(fresh) &&
    JSON.stringify(row) === JSON.stringify(before.list[ref]));
  insist(safe(target) && match(row.name, target), refuse);
  if (row.row !== undefined) {
    insist(safe(row.row) && match(row.row, target) &&
      fresh.list.filter(r => clean(r.name) === clean(row.name) && r.row === row.row).length === 1,
    'The row is missing or ambiguous. Screen control stopped before clicking.');
  }
  if (action === 'click' && item.actions.includes('Click')) return ['click', item.raw];
  if (['check', 'uncheck'].includes(action) && item.actions.includes('Toggle')) return [action, item.raw];
  if (action === 'type' && field(row.role) && item.actions.includes('SetValue')) {
    // SetValue replaces the entire contents. The engine omits empty
    // values, so missing data alone is never evidence of a blank field.
    insist(row.value === '' || (row.value == null && verifiedEmpty),
      'Background typing needs an empty field. The current text is unchanged.');
    insist(!textLine(text).startsWith('-'), refuse);
    return ['set-value', item.raw, text];
  }
  insist(false, 'This control cannot do that in the background.');
}

function verifyFields(fields, { target, action }) {
  insist(typeof target === 'string' && clean(target) && safe(target) && fields?.length, refuse);
  if (fields[0].role === 'RemoteSurface') {
    const item = fields[1];
    insist(item?.role === 'RemoteLabel' && item.labels?.length === 1 && typeof item.context === 'string' &&
      safe(item.context) && fields[0].labels.every(safe) && ['click', 'right'].includes(action), refuse);
    const label = clean(item.labels[0]);
    insist(label === clean(target) && /^(?:preview|view|find|search|show|back|next|previous|filter|sort|expand|collapse|details|reports|help)\b/.test(label), refuse);
    return;
  }
  for (const { labels, name } of fields) {
    insist(Array.isArray(labels) && labels.every(safe) && safe(name), refuse);
  }
  const { name, role, row } = fields[0];
  if (row) insist(safe(row) && match(row, target), 'The row did not match. Screen control stopped before clicking.');
  const mismatch = 'The control does not match the requested action. Screen control stopped.';
  if (action === 'type') {
    insist((role === 'ControlType.Edit' || role === 'ControlType.Document') && clean(name), mismatch);
    if (clean(name) !== clean(target)) {
      const reason = 'Nothing typed. The focused field is “' + name + '”. Observe again and select the intended field first.';
      throw Object.assign(new Error(reason), { userMessage: reason, refresh: true });
    }
    return;
  }
  if (action === 'drag') {
    // A painted canvas exposes one region instead of a name per card.
    if (/^ControlType\.(Pane|Document|Custom)$/.test(role)) return;
    return insist(match(name, target), mismatch);
  }
  if (action === 'key' || action === 'scroll') return;
  insist(/^ControlType\.(Button|CheckBox|RadioButton|TabItem|ListItem|MenuItem|TreeItem|Edit|ComboBox|Hyperlink|Text|DataItem)$/.test(role) &&
    match(name, target), mismatch);
}

function checkedArea(chosen, roi, info) {
  const { viewport: view, width, height } = info;
  insist(view && view.view_id && sameBox(roi, info.roi) && 'w-' + Number(info.active_window?.id) === chosen.id);
  const src = view.source_bounds, crop = view.crop;
  insist(view.source_raster[0] === src.width && view.source_raster[1] === src.height &&
    width > 0 && height > 0 && width === view.delivered_raster[0] && height === view.delivered_raster[1] &&
    sameBox(roi, { ...crop, x: crop.x + src.x, y: crop.y + src.y }));
  return { width, height, roi, view: view.view_id };
}

const keys = new Map([
  ['ctrl+f', ['Ctrl', 'f']], ['ctrl+a', ['Ctrl', 'a']],
  ...['Left', 'Right', 'Up', 'Down', 'Home', 'End', 'PageUp', 'PageDown'].map(name => [name.toLowerCase(), [name]]),
]);
function step({ width, height, roi }, data) {
  const { action: kind, x, y, toX, toY, delta, key, text } = data;
  const check = { action: kind };
  function point(left, top, dest = false) {
    insist(Number.isInteger(left) && left >= 0 && left < width && Number.isInteger(top) && top >= 0 && top < height);
    const nx = left / (width - 1), ny = top / (height - 1);
    check[dest ? 'toX' : 'x'] = roi.x + Math.round(nx * (roi.width - 1));
    check[dest ? 'toY' : 'y'] = roi.y + Math.round(ny * (roi.height - 1));
    return { point: { x: nx, y: ny } };
  }
  let action;
  if (['click', 'double', 'right'].includes(kind)) {
    action = { click: { target: point(x, y), button: kind === 'right' ? 'right' : 'left', count: kind === 'double' ? 2 : 1 } };
  } else if (kind === 'drag') {
    action = { drag: { from: point(x, y), to: point(toX, toY, true) } };
  } else if (kind === 'scroll') {
    insist(Number.isInteger(delta) && Math.abs(delta) <= 10 && delta !== 0);
    action = { scroll: { target: point(x, y), delta: -delta } };
  } else if (kind === 'key') {
    const chord = keys.get(String(key).toLowerCase());
    insist(chord, refuse);
    action = { key: { chord } };
  } else if (kind === 'type') {
    action = { text: textLine(text) };
  } else insist(false, 'Unsupported action.');
  return { action, check };
}
module.exports = { controls, command, step, verifyFields, checkedArea, sameBox, insist, freshView };
