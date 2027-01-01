'use strict';

// The index and the two renderers use one interpretation of the query.
// Quoted words match in order. A contraction or file name also stays
// together, with a prefix allowed on its last word while it is typed.
const words = /[\p{L}\p{N}\p{M}\p{So}\p{Co}]+/gu;
const groups = /"([^"]*)"|[\p{L}\p{N}\p{M}\p{So}\p{Co}]+(?:[.'’_-][\p{L}\p{N}\p{M}\p{So}\p{Co}]+)*/gu;
const fold = value => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
function parse(query) {
  const parts = [];
  for (const match of String(query ?? '').matchAll(groups)) {
    const keys = (match[1] ?? match[0]).match(words)?.filter(w => fold(w));
    if (keys?.length) parts.push({ keys, prefix: match[1] === undefined });
  }
  return parts;
}

// Only word tokens enter MATCH. Operators and column selectors in
// pasted text cannot change the query.
function matchText(query) {
  return parse(query).map(g => '"' + g.keys.join(' ') + '"' + (g.prefix ? '*' : '')).join(' AND ');
}

function tokens(query) {
  return parse(query).map(group => ({ ...group, keys: group.keys.map(fold) }));
}

function* matches(text, wanted) {
  if (!wanted.length) return;
  const window = [];
  const width = wanted.reduce((n, g) => Math.max(n, g.keys.length), 0);
  for (const { 0: raw, index } of text.matchAll(words)) {
    window.push({ index, value: fold(raw) });
    if (window.length > width) window.shift();
    let start = Infinity;
    for (const { keys, prefix } of wanted) {
      const at = window.length - keys.length;
      if (at < 0) continue;
      if (keys.every((word, i) => i === keys.length - 1 && prefix
        ? window[at + i].value.startsWith(word) : window[at + i].value === word)) start = Math.min(start, window[at].index);
    }
    if (Number.isFinite(start)) yield { start, end: index + raw.length };
  }
}

// Find the longest word with the engine's literal search. Then check the
// short run around it. Walking every word of a pasted manual and folding
// each Unicode character separately can cost more than the index lookup.
function phrase(groups) {
  const keys = groups.flatMap(group => group.keys.map((value, i) =>
    ({ value, prefix: group.prefix && i + 1 === group.keys.length })));
  const anchor = keys.reduce((a, b) => a.value.length >= b.value.length ? a : b);
  const at = keys.indexOf(anchor);
  // Keep the literal small even for a pasted identifier. The actual
  // match below always checks the complete word.
  const first = new RegExp(anchor.value.slice(0, 64), 'giu');
  const word = new RegExp(words.source, 'uy');
  const gap = /[^\p{L}\p{N}\p{M}\p{So}\p{Co}]+/uy;
  const boundary = /(?<![\p{L}\p{N}\p{M}\p{So}\p{Co}])/uy;
  const accepts = (s, i) => keys[i].prefix ? fold(s).startsWith(keys[i].value) : fold(s) === keys[i].value;
  function check(text, start) {
    boundary.lastIndex = start;
    if (!boundary.test(text)) return;
    word.lastIndex = start;
    for (let i = at; i < keys.length; i++) {
      const raw = word.exec(text)?.[0];
      if (!raw || !accepts(raw, i)) return;
      if (i + 1 < keys.length) {
        gap.lastIndex = word.lastIndex;
        if (!gap.test(text)) return;
        word.lastIndex = gap.lastIndex;
      }
    }
    const end = word.lastIndex;
    if (at) {
      // Check preceding tokens backwards only at a possible match.
      const last = /(?<=(([\p{L}\p{N}\p{M}\p{So}\p{Co}]+)[^\p{L}\p{N}\p{M}\p{So}\p{Co}]+))/uy;
      for (let i = at - 1; i >= 0; i--) {
        last.lastIndex = start;
        const prev = last.exec(text);
        if (!prev || !accepts(prev[2], i)) return;
        start -= prev[1].length;
      }
    }
    return { start, end };
  }
  return (text, accents = false) => {
    // A word can match in the index with its diacritics removed.
    // Fold individual words only if neither literal can be located.
    if (accents) {
      for (const { 0: raw, index } of text.matchAll(words)) {
        if (!accepts(raw, at)) continue;
        const result = check(text, index);
        if (result) return result;
      }
    } else {
      first.lastIndex = 0;
      let hit;
      while ((hit = first.exec(text))) {
        const result = check(text, hit.index);
        if (result) return result;
      }
    }
    return null;
  };
}

function finder(query) {
  const wanted = tokens(query);
  if (!wanted.length) return () => null;
  const adjacent = phrase(wanted);
  const key = wanted.reduce((a, b) => a.keys.join('').length >= b.keys.join('').length ? a : b);
  const landmark = wanted.length > 1 ? phrase([key]) : null;
  return text => adjacent(text) || landmark?.(text) || adjacent(text, true) || landmark?.(text, true) || null;
}

function passage(text, query) {
  return finder(query)(text);
}

// Generating a snippet inside SQLite considers a window for every hit
// in the row. Repeated words in a single pasted answer can cost seconds.
// Read a matching row once, and send only the excerpt to the client.
function snippet(text, find) {
  const at = find(text)?.start || 0;
  const left = Math.max(0, at - 42);
  const before = text.slice(left, at);
  let sentence = 0;
  for (const edge of before.matchAll(/[.!?]\s+|\n/g)) sentence = edge.index + edge[0].length;
  const space = before.search(/\s/);
  const from = left + (sentence > 0 ? sentence : left && space >= 0 ? space : 0);
  const end = Math.min(text.length, from + 222);
  const excerpt = text.slice(from, end).replace(/\s+/g, ' ').trim();
  return (left && !sentence ? '… ' : '') + excerpt + (end < text.length ? ' …' : '');
}

module.exports = { terms: tokens, matchText, matches, passage, finder, snippet };
