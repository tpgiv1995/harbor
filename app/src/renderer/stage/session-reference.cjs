'use strict';
const points = require('../../shared/preview.cjs');
const reachable = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const title = s => s.title || s.childTitle || s.firstPrompt || s.project || s.id;

function token(before) {
  const match = /(?:^|\s)@([\p{L}\p{N}_-]*)$/u.exec(before);
  return match && match[1] !== 'path' ? match[1] : null;
}

function matches(sessions, open, current, query) {
  if (query == null) return [];
  const needle = query.toLowerCase();
  const rows = [];
  for (const s of sessions.values()) {
    if (s.isWindowsEra || current === s.id || !reachable.test(s.id)) continue;
    if (!needle || [title(s), s.id, s.project, s.provider].some(v => v?.toLowerCase().includes(needle))) rows.push(s);
  }
  return rows.sort((a, b) => Number(open.has(b.id)) - Number(open.has(a.id))
    || (b.lastActiveMs || 0) - (a.lastActiveMs || 0)).slice(0, 24);
}

function wire(s, path) {
  if (!reachable.test(s.id) || !path) throw new Error('Missing message destination');
  const name = JSON.stringify(title(s)).replaceAll('@', '\\u0040').replaceAll(']', '\\u005d').replaceAll('[', '\\u005b');
  const file = path.replaceAll('\\', '/');
  const command = 'node ' + (/^[\w./:-]+$/.test(file) ? file : JSON.stringify(file)) + ' send --to ' + s.id;
  return '[Session ' + name + ' (' + (s.provider || 'claude') + ', ' + s.id + ') ' + command + ']';
}

function parse(value) {
  if (!value?.startsWith('[Session ')) return points.parse(value);
  const match = /^\[Session ("(?:\\.|[^"\\\r\n])*") \((\w+), ([\da-f-]+)\) node (.+\/harbor-msg"?) send --to \3\]$/i.exec(value);
  if (!match || !reachable.test(match[3])) return null;
  try { return { name: JSON.parse(match[1]), id: match[3], provider: match[2] }; } catch { return null; }
}

function split(value) {
  const result = [];
  let start = 0;
  for (const match of value.matchAll(/\[(?:Point|Session) [^\]\r\n]+\]/g)) {
    const point = parse(match[0]);
    if (!point) continue;
    if (start < match.index) result.push({ text: value.slice(start, match.index) });
    result.push({ text: match[0], point });
    start = match.index + match[0].length;
  }
  if (start < value.length) result.push({ text: value.slice(start) });
  return points.distinguish(result);
}

function age(ms, now = Date.now()) {
  const minutes = Math.floor((now - ms) / 60000);
  if (!ms || minutes < 1) return 'now';
  return minutes < 60 ? minutes + 'm' : minutes < 1440 ? Math.floor(minutes / 60) + 'h' : Math.floor(minutes / 1440) + 'd';
}

module.exports = { caption: points.caption, distinguish: points.distinguish, token, matches, wire, parse, split, age };
