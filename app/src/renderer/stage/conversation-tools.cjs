'use strict';

function matches(items, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const found = [];
  for (const item of items) {
    const blocks = item.blocks || [item.block || item.card];
    for (const row of blocks) {
      const text = [row.text, row.said, row.chipTitle || row.chip, row.peerFrom,
        ...(row.tasks || []).map((task) => task.subject), ...(row.files || []).map((file) => file.path),
        ...(row.diff || []).map((line) => line.s)].filter(Boolean).join(' ');
      const at = text.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      found.push({ key: item.groupKey || row.key, before: text.slice(Math.max(0, at - 38), at),
        match: text.slice(at, at + needle.length), after: text.slice(at + needle.length, at + needle.length + 65) });
    }
  }
  return found;
}
function choice(count, index) {
  return count ? (index % count + count) % count : 0;
}
function firstUnseen(items, since) {
  if (!Number.isFinite(since)) return -1;
  return items.findIndex(({ block }) => block && (block.kind === 'user' || block.kind === 'assistant')
    && !block.pictureOf && Date.parse(block.ts) > since);
}
function appendQuote(current, quote) {
  return current ? current.trimEnd() + '\n\n' + quote : quote;
}
function quote(text) {
  return String(text).split(/\r?\n/).map((line) => '> ' + line).join('\n') + '\n\n';
}
module.exports = { appendQuote, firstUnseen, quote, matches, choice };
