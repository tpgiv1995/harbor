'use strict';
const { createdTaskId } = require('./turn-cards.js');
const { partsText, testTotals, runsTests } = require('./step-detail.js');

function page(url, title) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return null;
    return { url: parsed.href, title: typeof title === 'string' ? title : '' };
  } catch { return null; }
}

// Keep only the inputs needed to pair a successful result with its call.
function describe(row, input) {
  if (!input) return row;
  if (row.verb === 'Fetched') {
    const pages = (Array.isArray(input.open) ? input.open : [{ ref_id: input.url }])
      .map((item) => page(item?.ref_id)).filter(Boolean);
    if (pages.length) row.pages = pages;
  }
  if (['Wrote', 'Edited', 'Deleted', 'Renamed'].includes(row.verb)) {
    const file = input.file_path || input.path || input.notebook_path;
    if (typeof file === 'string') row.changes = [{ path: file, created: row.verb === 'Wrote' && input.created !== false }];
  }
  if (row.verb === 'Updated todos' && (input.taskId || input.subject)) {
    row.task = { id: input.taskId, subject: input.subject, status: input.status, activeForm: input.activeForm };
  }
  const list = row.verb === 'Updated todos' && (input.plan || input.todos);
  if (Array.isArray(list) && list.length && list.every((item) => typeof (item?.step ?? item?.content) === 'string')) {
    row.plan = list.map((item, i) => ({ id: String(item.id ?? i + 1), subject: item.step ?? item.content,
      activeForm: item.activeForm, status: item.status }));
  }
  return row;
}

function result(row, content, meta, tests) {
  if (row.verb === 'Ran') {
    const command = row.chipTitle;
    const text = typeof content === 'string' ? content : partsText(content);
    const totals = tests === undefined ? testTotals(command, text) : tests;
    // null means a test invocation with no reliable total.
    if (totals || runsTests(command)) row.tests = totals;
    if (/\bgit\s+(?:-C\s+\S+\s+)?commit\b/.test(command)) {
      const commits = [...text.matchAll(/^\[[^\]\r\n]+ ([a-f0-9]{7,64})\] .+/gm)].map((m) => m[1]);
      if (commits.length) row.commits = commits;
    }
  }
  if (row.status !== 'ok') return;
  if (row.task && !row.task.id) row.task.id = createdTaskId({ content }, { toolUseResult: meta }, true);
  if (row.task && (meta?.success === false || /^Task #\S+ not found/.test(partsText(content)))) delete row.task;
  if (row.verb === 'Fetched' && row.pages) {
    if (meta?.code >= 400 || meta?.status >= 400 || /^(?:error|failed to fetch|HTTP [45]\d\d)/i.test(partsText(content))) delete row.pages;
    else if (row.pages.length === 1 && typeof meta?.title === 'string') row.pages[0].title = meta.title;
  }
  if (row.verb === 'Searched web') {
    const links = [];
    for (const group of Array.isArray(meta?.results) ? meta.results : []) {
      for (const hit of Array.isArray(group?.content) ? group.content : [group]) {
        const link = page(hit?.url, hit?.title);
        if (link) links.push(link);
      }
    }
    for (const m of partsText(content).matchAll(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g)) {
      const link = page(m[2], m[1]);
      if (link) links.push(link);
    }
    if (links.length) row.hits = links;
  }
}
module.exports = { describe, result, page };
