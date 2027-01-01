'use strict';

const partition = 'persist:harbor-preview';
const widths = [[0, 'Fit'], [390, '390 phone'], [768, '768 tablet'], [1280, '1280 desktop']];
const zooms = [0.5, 0.75, 1, 1.25, 1.5, 2];
const words = {
  back: 'Back', forward: 'Forward', reload: 'Reload', open: 'Open in browser', folder: 'Show in folder',
  picture: 'Picture', point: 'Point at it', errors: 'Send to session', menu: 'Preview options', width: 'Width', zoom: 'Zoom',
  stopped: 'This page stopped', failed: 'This address did not answer', address: 'Enter a web address',
  invalid: 'Enter an http or https address, or a host and port.', fill: 'Fill stage', restore: 'Restore panel width',
};
const shortcut = (event) => (event.ctrlKey || event.control) && (event.shiftKey || event.shift)
  && !event.altKey && !event.alt && event.key?.toLowerCase() === 'p';
const errorCount = (n) => n + (n === 1 ? ' error' : ' errors');
function address(input) {
  let text = String(input || '').trim();
  if (/^(?:file|javascript|data|blob|about):/i.test(text)) return null;
  if (/^(?:[\w.-]+|\[[\da-f:]+\]):\d+(?:[/?#]|$)/i.test(text)) text = 'http://' + text;
  if (!/^https?:\/\//i.test(text)) return null;
  try {
    const url = new URL(text);
    return url.hostname && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
function frame(available, width, zoom) {
  const basis = widths.some(([w]) => w === width) && width ? width : Math.max(1, available);
  const scale = Math.min(1, Math.max(1, available) / basis) * (zooms.includes(zoom) ? zoom : 1);
  return { width: basis, scale, drawn: basis * scale };
}
const clean = (s, max) => String(s ?? '').replace(/[\s\u0000-\u001f\u007f]+/gu, ' ').trim().slice(0, max);
const quote = (s, max) => JSON.stringify(clean(s, max)).replaceAll(']', '\\u005d').replaceAll('[', '\\u005b');
const pct = (n) => Math.round(Math.min(1, Math.max(0, n)) * 100) + ' %';
function spot(a, b) {
  const pair = (x, y) => pct(x) + ', ' + pct(y);
  if (Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) < .005) return 'the spot at ' + pair(a.x, a.y);
  return 'the area from ' + pair(Math.min(a.x, b.x), Math.min(a.y, b.y)) + ' to ' + pair(Math.max(a.x, b.x), Math.max(a.y, b.y));
}
function pictureName(file) {
  const name = String(file).split(/[\\/]/).at(-1);
  return clean(name, 48) || words.picture;
}
// The file and its position are display text only. The composer and
// message bubble still carry the complete original reference.
function caption(point) {
  if (!point.position) {
    const name = point.ordinal ? point.ordinal.toLocaleString() + '. ' + point.name : point.name;
    const clue = point.ordinal && point.heading ? point.heading : point.source;
    return clue && clue !== point.name ? name + ' · ' + clean(clue, 36) : name;
  }
  const place = point.position.replace(/^the (?:area from|spot at) /, '').replaceAll(' %', '%');
  return point.name + ' · ' + place;
}
function reference(path, hit, line) {
  const name = clean(hit.label, 48) || clean(hit.firstCell, 48) || clean(hit.text, 48) || clean(hit.heading, 48) || clean(hit.tag, 48);
  const parts = ['page=' + quote(path, 4096), 'name=' + quote(name, 48), 'tag=' + quote(hit.tag, 48)];
  if (line) parts.push('line=' + quote(line, 12));
  if (hit.area) parts.push('position=' + quote(hit.area, 128));
  else parts.push('selector=' + quote(hit.selector, 4096), 'text=' + quote(hit.text, 120),
    'heading=' + quote(hit.heading, 120), 'opening=' + quote(hit.opening, 200));
  return '[Point ' + parts.join(' ') + ']';
}
function parse(value) {
  if (!value?.startsWith('[Point ') || !value.endsWith(']') || value.length > 60000) return null;
  const result = {};
  let rest = value.slice(7, -1);
  while (rest) {
    const match = /^([a-z]+)=("(?:\\.|[^"\\\r\n\]])*")(?: |$)/.exec(rest);
    if (!match) return null;
    try { result[match[1]] = JSON.parse(match[2]); } catch { return null; }
    rest = rest.slice(match[0].length);
  }
  return result.page && result.name && result.tag && (result.selector || result.position) ? result : null;
}
// Number only ambiguous labels. Keep the counter local to each page,
// in the same order as the pins. Never alter the text we send.
function distinguish(parts) {
  const pages = new Map();
  for (const { point } of parts) {
    if (!point?.page) continue;
    let group = pages.get(point.page);
    if (!group) pages.set(point.page, group = { count: 0, first: new Map() });
    const n = ++group.count;
    if (!point.selector) continue;
    const prior = group.first.get(point.name);
    if (prior) {
      prior.point.ordinal = prior.n;
      point.ordinal = n;
    } else group.first.set(point.name, { point, n });
  }
  if (pages.size > 1) {
    for (const { point } of parts) {
      if (!point?.selector) continue;
      point.source = address(point.page) ? new URL(point.page).hostname : pictureName(point.page);
    }
  }
  return parts;
}
function split(text) {
  const value = String(text || '');
  const out = [];
  let at = 0;
  for (const match of value.matchAll(/\[Point [^\]\r\n]+\]/g)) {
    const point = parse(match[0]);
    if (!point) continue;
    if (at < match.index) out.push({ text: value.slice(at, match.index) });
    out.push({ text: match[0], point });
    at = match.index + match[0].length;
  }
  if (at < value.length) out.push({ text: value.slice(at) });
  return distinguish(out);
}
function queueLabel(item) {
  if (!item.text?.includes('[Point ')) return item.textPreview;
  return split(item.text).map(({ point, text }) => point ? caption(point) : text).join('').replace(/\s+/g, ' ').trim();
}
function sourceLine(source, opening) {
  if (!opening) return null;
  const at = source.indexOf(opening);
  return at < 0 || source.lastIndexOf(opening) !== at ? null : source.slice(0, at).split('\n').length;
}
function reloadFor(files, file) {
  return Boolean(file && files.has(file));
}
function newPage(event) {
  return Boolean(event.isMainFrame && !event.isSameDocument && !event.isInPlace);
}

// Keep the first distinct errors for context and the most recent ones
// for diagnosis. Repeats count even when a whole burst fits in one frame.
function consoleErrors(publish, schedule = setTimeout, cancel = clearTimeout) {
  const first = new Map(), recent = new Map();
  let count = 0, timer = null;
  function flush() {
    timer = null;
    const lines = [...first, ...recent].map(([line, repeats]) => repeats > 1 ? line + ' × ' + repeats : line);
    publish({ count, lines });
  }
  function add(message) {
    const line = clean(message, 2000);
    count++;
    if (first.has(line) || first.size < 20) first.set(line, (first.get(line) || 0) + 1);
    else {
      const repeats = recent.get(line) || 0;
      if (repeats) recent.delete(line);
      recent.set(line, repeats + 1);
      if (recent.size > 80) recent.delete(recent.keys().next().value);
    }
    if (timer === null) timer = schedule(flush, 250);
  }
  function reset() {
    if (timer !== null) cancel(timer);
    timer = null;
    count = 0;
    first.clear();
    recent.clear();
  }
  return { add, reset };
}
module.exports = { caption, distinguish, queueLabel, pictureName, consoleErrors, newPage, partition, widths, zooms, words, shortcut, errorCount, address, frame, clean, spot, reference, parse, split, sourceLine, reloadFor };
