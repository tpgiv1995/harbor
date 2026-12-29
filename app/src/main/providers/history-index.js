'use strict';

// THE COMMAND LINE'S LIST: what `claude-sessions` and the daily picker print. It comes out
// of the session catalog (history-catalog.js). A guest never saves. The desktop
// keeps its file current. With only the phone server, reports may still be
// held in memory, so a whole-list command checks the files in its own process.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { projectLabelForCwd } = require('../../shared/project-label.cjs');
const { catalogFile } = require('./catalog-store.js');
const { createHistoryCatalog } = require('./history-catalog.js');
const { PROJECT_LABEL_WIDTH, codePointSlice, padCodePoints, formatDate, entryLastDate, metaLine } = require('./claude-transcript.js');

function createHistoryIndex(options = {}) {
  const home = path.resolve(options.home || os.homedir());
  const projectsDir = options.projectsDir || path.join(home, '.claude', 'projects');
  const cacheDir = options.cacheDir || path.join(home, '.cache', 'harbor');
  const projectLabel = (cwd) => projectLabelForCwd(cwd, home) || '(unknown)';

  const using = (work) => {
    const catalog = createHistoryCatalog({ ...options, home, projectsDir, cacheDir,
      // If this makes the file, Harbor's next start finds the other providers' sessions in it too.
      seedMore: () => require('./provider-rows.js').rowsOfFacts(path.join(cacheDir, 'provider-row-facts.json')),
      guestOf: [null, 'phone'].map((program) => catalogFile(cacheDir, projectsDir, program)) });
    try { return work(catalog); } finally { catalog.close(); }
  };
  const lookAtAll = (catalog) => {
    if (catalog.store.kind === 'guest' && (process.env.HARBOR_SERVER_REST === '0'
      || catalog.store.file !== catalogFile(cacheDir, projectsDir, 'phone'))) return;
    while (catalog.work(1000)) { /* on */ }
  };
  const listed = (work) => {
    if (!fs.existsSync(projectsDir)) throw new Error(`harbor-index: there is no folder ${projectsDir}`);
    return using((catalog) => { lookAtAll(catalog); return work(catalog.entries()); });
  };
  // One session does not need a look at everything: its own file is asked, and one that is
  // not where it was, or that nobody knows, is found by its name.
  const one = (id, work) => using((catalog) => { catalog.look([id]); return work(catalog); });

  function flagValue(args, flag) {
    const index = args.indexOf(flag);
    if (index + 1 >= args.length || args[index + 1].startsWith('--')) throw new Error(`harbor-index: ${flag} requires a value`);
    return args[index + 1];
  }

  function parseSince(spec) {
    const now = new Date();
    if (spec === 'today') {
      const start = new Date(now);
      start.setHours(6, 0, 0, 0);
      if (now < start) start.setDate(start.getDate() - 1);
      return start;
    }
    const relative = String(spec).match(/^(\d+)([dhw])$/u);
    if (relative) {
      const scales = { d: 86_400_000, h: 3_600_000, w: 604_800_000 };
      return new Date(now.getTime() - Number(relative[1]) * scales[relative[2]]);
    }
    const absolute = String(spec).match(/^(\d{4})-(\d{2})-(\d{2})$/u);
    if (absolute) {
      const result = new Date(Number(absolute[1]), Number(absolute[2]) - 1, Number(absolute[3]));
      if (!Number.isNaN(result.getTime())) return result;
    }
    throw new Error(`harbor-index: bad --since value: '${spec}' (use today, 7d, 36h, 2w, or YYYY-MM-DD)`);
  }

  function emit(entries, args) {
    const since = args.includes('--since') ? parseSince(flagValue(args, '--since')) : null;
    const projectFilter = args.includes('--project') ? flagValue(args, '--project').toLowerCase() : null;
    const showAll = args.includes('--all');
    const withFirstPrompt = args.includes('--with-first-prompt');
    const withCwd = args.includes('--with-cwd');
    const withMeta = args.includes('--with-meta');
    const rows = [];
    for (const { file, entry } of entries) {
      const label = projectLabel(entry.cwd);
      if (projectFilter && !label.toLowerCase().includes(projectFilter) && !String(entry.cwd || '').toLowerCase().includes(projectFilter)) continue;
      const last = entryLastDate(entry);
      if (since && last < since) continue;
      let title = entry.title;
      if (!title && !showAll) continue;
      if (!title) title = '(no user messages)';
      rows.push([last, entry.id, label, title, entry.first_prompt, entry.cwd, file, entry.entrypoint, entry]);
    }
    rows.sort((a, b) => b[0] - a[0]);
    const out = rows.map(([last, id, label, title, firstPrompt, cwd, file, entrypoint, entry]) => {
      if (withMeta) return metaLine(entry, file, last, label);
      const shownLabel = withFirstPrompt ? label : padCodePoints(codePointSlice(label, PROJECT_LABEL_WIDTH), PROJECT_LABEL_WIDTH);
      let line = `${id}\t${formatDate(last)}\t${shownLabel}\t${title}`;
      if (withFirstPrompt) line += `\t${codePointSlice(String(firstPrompt || '').replace(/[\t\n]/g, ' '), 300)}`;
      if (withCwd) line += `\t${String(cwd || '').replace(/[\t\n]/g, ' ')}`;
      if (args.includes('--with-path')) line += `\t${file}`;
      if (args.includes('--with-entrypoint')) line += `\t${entrypoint || ''}`;
      return line;
    });
    return out.length ? `${out.join('\n')}\n` : '';
  }

  function tree(entries, args, env) {
    const showAll = args.includes('--all');
    const expanded = new Set(String(env.HIST_EXPANDED || '').split('\n').filter(Boolean));
    const groups = new Map();
    for (const { entry } of entries) {
      if (!entry.title && !showAll) continue;
      const label = projectLabel(entry.cwd);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push([entryLastDate(entry), entry.id, entry.title || '(no user messages)', entry.cwd]);
    }
    const ordered = [...groups.entries()].sort((a, b) => Math.max(...b[1].map((row) => row[0])) - Math.max(...a[1].map((row) => row[0])));
    const out = [];
    for (const [label, sessions] of ordered) {
      sessions.sort((a, b) => b[0] - a[0]);
      const caret = expanded.has(label) ? '▾' : '▸';
      const count = sessions.length;
      out.push(`P:${label}\t${caret} ${padCodePoints(label, 28)} ${String(count).padStart(4)} session${count !== 1 ? 's' : ''}   last ${formatDate(sessions[0][0])}`);
      if (expanded.has(label)) {
        const cwd = sessions[0][3];
        if (cwd && !cwd.includes('\\')) out.push(`N:${cwd}\t      +  new session here`);
        for (const [last, id, title] of sessions.slice(0, 12)) out.push(`S:${id}\t      └ ${formatDate(last)}  ${title}`);
        const hidden = sessions.length - 12;
        if (hidden > 0) out.push(`M:${label}\t      … ${hidden} more session${hidden !== 1 ? 's' : ''} (enter: full list)`);
      }
    }
    out.push('F:-\t+  new session in any folder...');
    return `${out.join('\n')}\n`;
  }

  function run(argv, env = process.env) {
    const [command, ...args] = argv;
    if (command === 'emit') return listed((entries) => emit(entries, args));
    if (command === 'tree') return listed((entries) => tree(entries, args, env));
    if (command === 'meta' && args.length) return one(args[0], (catalog) => `${JSON.stringify(catalog.meta(args[0]))}\n`);
    if (command === 'preview' && args.length) return one(args[0], (catalog) => catalog.preview(args[0]));
    throw new Error('harbor-index: invalid command');
  }

  return { run };
}

module.exports = { createHistoryIndex };
