'use strict';

const { matches, terms, passage } = require('../../shared/message-words.cjs');

function request(query, scope, only) {
  return only || (scope === 'all' && !/^jobs:(?:\s|$)/i.test(query.trim())) ? query.trim() : '';
}

// Leave the best existing rows where they are. When a long group would
// hide the first message below the fold, continue that group afterwards.
function merge(view, rows, query, only, pending = false) {
  if (!rows.length && !only) return view;
  const shown = only ? rows : rows.slice(0, view.flat.length ? 2 : 6);
  const items = shown.map(hit =>
    ({ kind: 'message', key: 'message:' + hit.id, id: hit.sessionId, hit, query, pending }));
  const group = { key: 'messages', label: 'Messages', items };
  const groups = only ? [] : [...view.groups];
  if (groups[0]?.items.length > 3) {
    const first = groups[0];
    groups.splice(0, 1, { ...first, items: first.items.slice(0, 3), note: '' },
      { ...first, key: 'more-' + first.key, items: first.items.slice(3), label: 'More ' + first.label.toLowerCase() });
  }
  if (items.length) groups.splice(groups.length ? 1 : 0, 0, group);
  return { ...view, groups, flat: groups.flatMap(g => g.items).filter(row => !row.pending) };
}

// An excerpt is display text only. Keep paths and URLs if that was
// what matched, and never ask the renderer to execute Markdown or HTML.
function excerpt(raw, query) {
  const wanted = terms(query);
  const text = raw.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (all, title, url) =>
    matches(url, wanted).next().done ? title : all).replace(/(\*\*|~~|`)(.+?)\1/g, '$2').replace(/\s+/g, ' ').trim();
  const first = passage(text, query)?.start || 0;
  const begin = Math.max(0, first - 38);
  const start = begin ? text.lastIndexOf(' ', first) < begin ? begin : text.indexOf(' ', begin) + 1 : 0;
  const body = (start ? '… ' : '') + text.slice(start, start + 184) + (text.length > start + 184 ? '…' : '');
  const parts = [];
  let at = 0;
  for (const range of matches(body, wanted)) {
    if (at < range.start) parts.push({ text: body.slice(at, range.start) });
    if (at < range.end) parts.push({ text: body.slice(Math.max(at, range.start), range.end), hit: true });
    at = Math.max(at, range.end);
  }
  if (at < body.length) parts.push({ text: body.slice(at) });
  return parts;
}

function hint(query) {
  const text = query.trim();
  if (!text) return 'Use quotes to find an exact phrase.';
  if (/"[^"]+"/.test(text)) return 'Try removing the quotes.';
  return /\s/.test(text) ? 'Try fewer words.' : 'Check the spelling or try another word.';
}

module.exports = { merge, request, excerpt, passage, hint };
